'use strict';

// Shared mute engine for image, video, audio, and voice-note mutes.
// It mirrors the sticker mute commands: one specific item ban per group
// and a full per-user mute with optional duration.

const fs = require('fs');
const path = require('path');
const { participantJids, identityVariants } = require('./identityUtils');
const { getMessageMedia } = require('../Utils/media-message');

const DB_DIR = path.join(__dirname, '../../database');

function readDb(file) {
    try {
        if (!fs.existsSync(file)) return {};
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return {};
    }
}

function saveDb(file, data) {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function findAudioNode(target, seen = new WeakSet()) {
    if (!target || typeof target !== 'object' || seen.has(target)) return null;
    seen.add(target);
    // Serialized quoted audio/voice media is the inner message object itself.
    if (target.msg && typeof target.msg === 'object' && !Array.isArray(target.msg) &&
        (target.msg.ptt !== undefined || target.msg.fileSha256 || target.msg.mediaKey)) {
        const voice = target.msg.ptt === true || /voice/i.test(String(target.mtype || target.type || ''));
        return { media: target.msg, voice };
    }
    if (target.audioMessage && typeof target.audioMessage === 'object') {
        return { media: target.audioMessage, voice: target.audioMessage.ptt === true };
    }
    if (target.voiceMessage && typeof target.voiceMessage === 'object') {
        return { media: target.voiceMessage, voice: true };
    }
    const mtype = String(target.mtype || target.type || '').toLowerCase();
    if ((mtype === 'audiomessage' || mtype === 'voicemessage') &&
        (target.ptt !== undefined || target.fileSha256 || target.mediaKey || target.url)) {
        return { media: target, voice: target.ptt === true || mtype === 'voicemessage' };
    }
    for (const [key, child] of Object.entries(target)) {
        if (key === 'quotedMessage' || key === 'quoted' || key === 'contextInfo') continue;
        if (child && typeof child === 'object') {
            const found = findAudioNode(child, seen);
            if (found) return found;
        }
    }
    return null;
}

function mediaEntry(target, kind) {
    if (!target) return null;
    if (kind === 'image' || kind === 'video') {
        const descriptor = getMessageMedia(target, kind);
        if (!descriptor) return null;
        const messageType = String(target.mtype || target.type || '').toLowerCase();
        if (kind === 'image' && messageType.includes('sticker')) return null;
        return descriptor.media;
    }
    const audio = findAudioNode(target);
    if (!audio) return null;
    if (kind === 'voice') return audio.voice ? audio.media : null;
    if (kind === 'audio') return audio.voice ? null : audio.media;
    return null;
}

function normalizeHash(raw) {
    if (!raw) return null;
    if (Buffer.isBuffer(raw)) return raw.toString('hex');
    if (raw instanceof Uint8Array) return Buffer.from(raw).toString('hex');
    if (Array.isArray(raw?.data)) return Buffer.from(raw.data).toString('hex');
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    return null;
}

function getMediaHash(target, kind) {
    const media = mediaEntry(target, kind);
    if (!media) return null;
    return normalizeHash(
        media.fileSha256 || media.file_sha256 || media.sha256 ||
        target?.fileSha256 || target?.msg?.fileSha256
    );
}

function isMediaKind(target, kind) {
    return Boolean(mediaEntry(target, kind));
}

const parseTime = str => {
    const match = str?.match(/^(\d+)(s|m|h|d|w|mo)$/i);
    if (!match) return null;
    const num = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();
    const map = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000, mo: 2592000000 };
    return num * map[unit];
};

const formatTime = ms => {
    if (!ms) return '∞ (forever)';
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const d = Math.floor(h / 24);
    if (d > 0) return `${d}d ${h % 24}h`;
    if (h > 0) return `${h}h ${m % 60}m`;
    if (m > 0) return `${m}m ${s % 60}s`;
    return `${s}s`;
};

const getUserName = (sock, jid) => {
    try {
        const contact = sock.store?.contacts?.get?.(jid);
        if (contact?.notify) return contact.notify;
        if (contact?.name) return contact.name;
        if (contact?.verifiedName) return contact.verifiedName;
    } catch {}
    return String(jid || '').split('@')[0];
};

const findMuteKey = async (sock, records, candidates) => {
    const wanted = new Set();
    for (const candidate of candidates.filter(Boolean)) {
        const variants = await identityVariants(sock, candidate).catch(() => [candidate]);
        for (const variant of variants) wanted.add(String(variant).toLowerCase());
    }
    return Object.keys(records || {}).find(key => wanted.has(String(key).toLowerCase())) || null;
};

function createItemMute({ command, aliases, label, article = 'a', kind, dbFile, handlerName }) {
    const dbPath = path.join(DB_DIR, dbFile);
    const mod = {
        name: command,
        alias: aliases,
        category: 'Group',
        desc: `Ban one specific ${label} — only that ${label} gets deleted`,
        reactions: { start: '🗯️', success: '🚫' },

        execute: async (sock, m, { args = [], reply, prefix = '.', isGroup }) => {
            if (!isGroup) return reply('✘ _*This command works only in groups*_');

            const db = readDb(dbPath);
            const chatId = m.chat;
            if (!db[chatId]) db[chatId] = { enabled: true, hashes: {} };
            const cfg = db[chatId];
            if (!cfg.hashes) cfg.hashes = {};
            if (typeof cfg.enabled === 'undefined') cfg.enabled = true;

            const sub = String(args[0] || '').toLowerCase();

            if (sub === 'list') {
                const entries = Object.entries(cfg.hashes);
                if (!entries.length) return reply(`_No banned ${label}s in this group_`);
                const lines = entries.map(([hash, info], i) =>
                    `${i + 1}. \`${hash.slice(0, 12)}…\`${info?.reason && info.reason !== `banned ${label}` ? ' — ' + info.reason : ''}`
                ).join('\n');
                return reply(`*Banned ${label}s (${entries.length})*\n\n${lines}\n\n${prefix}${command} remove <number>`);
            }
            if (sub === 'remove' && args[1]) {
                const entries = Object.keys(cfg.hashes);
                const idx = parseInt(args[1], 10) - 1;
                if (isNaN(idx) || idx < 0 || idx >= entries.length) return reply('_✘ Invalid number_');
                delete cfg.hashes[entries[idx]];
                saveDb(dbPath, db);
                return reply(`_✓ ${label[0].toUpperCase()}${label.slice(1)} un-banned_`);
            }
            if (sub === 'clear') {
                cfg.hashes = {};
                saveDb(dbPath, db);
                return reply(`_✓ All ${label} bans cleared_`);
            }

            const target = m.quoted || m;
            const hash = getMediaHash(target, kind);
            if (!hash) {
                return reply(
                    `✘ Reply to ${article} ${label} you want to ban\n\nUsage:\n` +
                    `${prefix}${command} (reply to ${article} ${label})\n` +
                    `${prefix}${command} list\n` +
                    `${prefix}${command} remove <n>\n` +
                    `${prefix}${command} clear`
                );
            }
            if (cfg.hashes[hash]) return reply(`_✘ That ${label} is already banned_`);

            cfg.hashes[hash] = { addedBy: m.sender, time: Date.now(), reason: `banned ${label}` };
            saveDb(dbPath, db);
            return reply(`_✓ ${label[0].toUpperCase()}${label.slice(1)} banned — it gets deleted the moment anyone sends it_`);
        }
    };

    mod[handlerName] = async (sock, m, isGroup) => {
        if (!isGroup) return false;
        const db = readDb(dbPath);
        const chatId = m.chat;
        const cfg = db[chatId];
        if (!cfg || !cfg.enabled || !cfg.hashes) return false;
        const hash = getMediaHash(m, kind);
        if (!hash || !cfg.hashes[hash]) return false;
        try {
            await sock.sendMessage(chatId, { delete: m.key });
            return true;
        } catch (err) {
            console.error(`[${command.toUpperCase()} DELETE ERROR]`, err.message);
            return false;
        }
    };

    return mod;
}

function createUserMute({ command, aliases, label, singular, kind, dbFile, handlerName, unmuteName }) {
    const dbPath = path.join(DB_DIR, dbFile);
    const mod = {
        name: command,
        alias: aliases,
        category: 'Group',
        desc: `Delete every ${singular} from a user — a full ${singular} mute`,
        reactions: { start: '🗯️', success: '🚫' },

        execute: async (sock, m, { args = [], prefix = '.', reply, isGroup, isAdmin, sender, mentionedJid, command: invokedCommand }) => {
            if (!isGroup) return reply('✘ _*This command works only in groups*_');

            const db = readDb(dbPath);
            const chatId = m.chat;
            if (!db[chatId]) db[chatId] = {};

            const textLower = (m.text || '').toLowerCase();
            const invoked = String(invokedCommand || '').toLowerCase();
            const isUnmute = invoked === unmuteName
                || invoked.startsWith('unmuteall')
                || textLower.startsWith(prefix + unmuteName)
                || textLower.startsWith(prefix + 'unmuteall');

            let targetJid = null;
            if (mentionedJid?.length) targetJid = mentionedJid[0];
            else if (m.quoted?.sender) targetJid = m.quoted.sender;
            else {
                const match = (m.text || '').match(/@(\d+)/);
                if (match) targetJid = match[1] + '@s.whatsapp.net';
            }
            if (!targetJid && /^\d+$/.test(args[0])) targetJid = args[0] + '@s.whatsapp.net';

            if (!targetJid) {
                return reply(`✘ Specify user\nExample:\n${prefix}${command} @user 30m reason`);
            }

            const meta = await sock.groupMetadata(chatId);
            const targetParticipant = (meta.participants || []).find(p => participantJids(p).includes(targetJid));
            const isTargetAdmin = targetParticipant?.admin === 'admin' || targetParticipant?.admin === 'superadmin';
            const targetName = getUserName(sock, targetJid);

            if (isUnmute) {
                const muteKey = await findMuteKey(sock, db[chatId], [targetJid]);
                if (!muteKey) return reply(`✘ ${targetName} is not ${singular}-muted`);
                delete db[chatId][muteKey];
                saveDb(dbPath, db);
                await sock.sendMessage(chatId, {
                    text: ` 𓄄 @${targetJid.split('@')[0]} *${singular} unmuted*`,
                    mentions: [targetJid]
                }, { quoted: m });
                return;
            }

            if (targetJid === sender) return reply(`✘ _*Cannot ${singular}-mute yourself*_`);
            if (targetJid === meta.owner) return reply(`✘ _*Cannot ${singular}-mute group owner*_`);
            if (isTargetAdmin && !isAdmin) return reply(`✘ _*Only admins can ${singular}-mute admins*_`);

            let timeMs = null;
            const timeArg = args.find(a => /^\d+(s|m|h|d|w|mo)$/i.test(a));
            if (timeArg) timeMs = parseTime(timeArg);

            const reason = args.filter(a =>
                !a.includes('@') && !a.match(/^\d+(s|m|h|d|w|mo)$/i)
            ).join(' ') || 'No reason';

            const until = timeMs ? Date.now() + timeMs : null;
            db[chatId][targetJid] = {
                mutedBy: sender,
                reason,
                time: Date.now(),
                until,
                duration: timeMs || null
            };
            saveDb(dbPath, db);

            if (timeMs) {
                setTimeout(async () => {
                    const latest = readDb(dbPath);
                    if (latest[chatId]?.[targetJid]) {
                        delete latest[chatId][targetJid];
                        saveDb(dbPath, latest);
                        await sock.sendMessage(chatId, {
                            text: `🔊 @${targetJid.split('@')[0]} *auto ${singular}-unmuted*`,
                            mentions: [targetJid]
                        }).catch(() => {});
                    }
                }, timeMs);
            }

            await sock.sendMessage(chatId, {
                text:
                    `_*𓉤 ALL ${label.toUpperCase()} MUTED*_\n\n` +
                    `✦ Target: @${targetJid.split('@')[0]}\n` +
                    `⚉ Reason: ${reason}\n` +
                    `⏱️ Duration: ${formatTime(timeMs)}`,
                mentions: [targetJid]
            }, { quoted: m });
        }
    };

    mod[handlerName] = async (sock, m, isGroup) => {
        if (!isGroup) return false;
        const db = readDb(dbPath);
        const chatId = m.chat;
        if (!db[chatId] || !Object.keys(db[chatId]).length) return false;
        if (!isMediaKind(m, kind)) return false;

        const senderCandidates = [m.sender, m.key?.participant, m.key?.participantAlt];
        const muteKey = await findMuteKey(sock, db[chatId], senderCandidates);
        if (!muteKey) return false;

        const muteInfo = db[chatId][muteKey];
        if (muteInfo?.until && Date.now() > muteInfo.until) {
            delete db[chatId][muteKey];
            saveDb(dbPath, db);
            return false;
        }

        try {
            await sock.sendMessage(chatId, { delete: m.key });
            return true;
        } catch (err) {
            console.error(`[ALL ${singular.toUpperCase()} MUTE DELETE ERROR]`, err.message);
            return false;
        }
    };

    return mod;
}

module.exports = {
    createItemMute,
    createUserMute,
    mediaEntry,
    getMediaHash,
    isMediaKind,
    readDb,
    saveDb,
    parseTime,
    formatTime,
};
