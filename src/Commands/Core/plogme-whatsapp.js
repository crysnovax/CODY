'use strict';

const fs = require('fs');
const path = require('path');
const { getMessageMedia, downloadMessageMedia } = require('../../Utils/media-message');

const ROOT = process.cwd();
const MAX_OUTPUT = 12000;

function clean(value, max = 500) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalizeJid(value) {
    const jid = clean(value, 160);
    return jid || '';
}

function methodNames(sock) {
    if (!sock || typeof sock !== 'object') return [];
    return Object.keys(sock).filter(key => typeof sock[key] === 'function').sort().slice(0, 160);
}

function participantFor(metadata, jid) {
    const target = normalizeJid(jid).split(':')[0];
    return (metadata?.participants || []).find(item => normalizeJid(item.id || item.jid).split(':')[0] === target) || null;
}

function groupState(metadata, jid, botJid = '') {
    const bot = participantFor(metadata, botJid);
    const participants = Array.isArray(metadata?.participants) ? metadata.participants : [];
    return {
        source: 'live WhatsApp groupMetadata',
        jid: normalizeJid(jid),
        subject: clean(metadata?.subject || jid),
        owner: clean(metadata?.owner || ''),
        description: clean(metadata?.desc || '', 1400),
        participantCount: participants.length,
        settings: {
            settingsLocked: metadata?.restrict === true,
            announcementOnly: metadata?.announce === true,
            ephemeralExpiration: metadata?.ephemeralDuration ?? null
        },
        bot: bot ? { jid: clean(bot.id || bot.jid), role: bot.admin || 'member', isAdmin: Boolean(bot.admin) } : null,
        fetchedAt: new Date().toISOString()
    };
}

async function getGroupState(sock, jid, botJid = '') {
    if (!sock || typeof sock.groupMetadata !== 'function') throw new Error('The active WhatsApp socket does not expose groupMetadata.');
    const target = normalizeJid(jid);
    if (!/@g\.us$/i.test(target)) throw new Error('Live group inspection requires a WhatsApp group JID.');
    const metadata = await sock.groupMetadata(target);
    return groupState(metadata, target, botJid || sock.user?.id || '');
}

function liveSocketState(sock) {
    const ws = sock?.ws;
    const store = sock?.store;
    const user = sock?.user || {};
    const storeSummary = store && typeof store === 'object' ? Object.fromEntries(
        ['messages', 'contacts', 'groupMetadata', 'presences'].map(key => [key, store[key] instanceof Map ? store[key].size : Array.isArray(store[key]) ? store[key].length : store[key] ? 'available' : 0])
    ) : {};
    return {
        source: 'active Baileys socket',
        connectedIdentity: user.id ? { jid: clean(user.id), name: clean(user.name || '') } : null,
        connection: clean(sock?.connection || sock?.ws?.readyState || ''),
        websocketReadyState: typeof ws?.readyState === 'number' ? ws.readyState : null,
        availableMethods: methodNames(sock),
        store: storeSummary,
        capabilities: {
            groupMetadata: typeof sock?.groupMetadata === 'function',
            groupParticipantsUpdate: typeof sock?.groupParticipantsUpdate === 'function',
            groupSettingUpdate: typeof sock?.groupSettingUpdate === 'function',
            sendMessage: typeof sock?.sendMessage === 'function',
            downloadMediaMessage: typeof sock?.downloadMediaMessage === 'function',
            onWhatsApp: typeof sock?.onWhatsApp === 'function',
            profilePictureUrl: typeof sock?.profilePictureUrl === 'function',
            presence: typeof sock?.sendPresenceUpdate === 'function'
        },
        inspectedAt: new Date().toISOString()
    };
}

function messageState(message, chat = '') {
    const key = message?.key || {};
    return {
        source: 'live message context',
        chat: clean(chat || key.remoteJid || ''),
        id: clean(key.id || ''),
        sender: clean(key.participant || key.remoteJid || message?.sender || ''),
        fromMe: key.fromMe === true,
        type: clean(message?.mtype || message?.message ? Object.keys(message.message || {})[0] || message?.mtype || '' : ''),
        text: clean(message?.text || message?.body || message?.message?.conversation || message?.message?.extendedTextMessage?.text || '', 1800),
        quoted: message?.quoted ? {
            id: clean(message.quoted.key?.id || message.quoted.id || ''),
            sender: clean(message.quoted.sender || message.quoted.key?.participant || ''),
        type: clean(getMessageMedia(message.quoted)?.messageType || message.quoted.mtype || Object.keys(message.quoted.message || {})[0] || ''),
            text: clean(message.quoted.text || message.quoted.body || '', 1200)
        } : null
    };
}

async function downloadQuoted(sock, quoted) {
    if (!quoted) throw new Error('Reply to or quote a media message first.');
    const resolvedMedia = getMessageMedia(quoted);
    if (resolvedMedia) return downloadMessageMedia(sock, quoted, resolvedMedia);
    if (typeof quoted.download === 'function') return Buffer.from(await quoted.download());
    if (typeof sock?.downloadMediaMessage === 'function') return Buffer.from(await sock.downloadMediaMessage(quoted, 'buffer'));
    let downloadContentFromMessage;
    try { ({ downloadContentFromMessage } = require('@whiskeysockets/baileys')); } catch {}
    const message = quoted.message || {};
    const type = message.stickerMessage ? 'sticker' : message.imageMessage ? 'image' : message.videoMessage ? 'video' : message.audioMessage ? 'audio' : message.documentMessage ? 'document' : null;
    if (!type || typeof downloadContentFromMessage !== 'function') throw new Error('No Baileys media downloader is available for the quoted message.');
    const stream = await downloadContentFromMessage(message[`${type}Message`], type);
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
}

function safeLocalPath(raw) {
    const requested = clean(raw, 500).replace(/^\.?[\\/]/, '');
    if (!requested) return null;
    const abs = path.resolve(ROOT, requested);
    if (abs !== ROOT && !abs.startsWith(`${ROOT}${path.sep}`)) return null;
    if (/(^|[\\/])(node_modules|sessions|\.git)([\\/]|$)/i.test(path.relative(ROOT, abs))) return null;
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : null;
}

async function resolveBuffer(source, options = {}) {
    if (Buffer.isBuffer(source)) return source;
    if (source && typeof source === 'object' && source.type === 'Buffer' && Array.isArray(source.data)) return Buffer.from(source.data);
    const value = clean(source, 2000);
    if (!value) throw new Error('No media source was provided.');
    if (/^data:[^;]+;base64,/i.test(value)) return Buffer.from(value.split(',')[1], 'base64');
    const local = safeLocalPath(value);
    if (local) return fs.readFileSync(local);
    if (/^https?:\/\//i.test(value)) {
        const response = await fetch(value);
        if (!response.ok) throw new Error(`Media URL returned HTTP ${response.status}.`);
        return Buffer.from(await response.arrayBuffer());
    }
    throw new Error('Media source must be a safe workspace file, data URL, or HTTPS URL.');
}

async function sendVerified(sock, jid, payload, options = {}) {
    if (typeof sock?.sendMessage !== 'function') throw new Error('The active WhatsApp sender is unavailable.');
    const sent = await sock.sendMessage(normalizeJid(jid), payload, options);
    const messageId = sent?.key?.id || sent?.messageId || sent?.id || null;
    if (!messageId) throw new Error('WhatsApp returned no delivery key; delivery was not verified.');
    return { ok: true, messageId, jid: normalizeJid(jid), source: 'active WhatsApp socket', deliveredAt: new Date().toISOString() };
}

async function sendSticker(sock, input = {}) {
    const buffer = input.quoted ? await downloadQuoted(sock, input.quoted) : await resolveBuffer(input.source || input.path || input.url || input.sticker);
    return sendVerified(sock, input.jid, { sticker: buffer }, input.quoted ? { quoted: input.quoted } : {});
}

async function sendStickerPack(sock, input = {}) {
    const stickers = Array.isArray(input.stickers) ? input.stickers.map(url => clean(url, 2000)).filter(Boolean).slice(0, 30) : [];
    if (!stickers.length) throw new Error('Provide at least one sticker URL or stored sticker source for the pack.');
    const pack = {
        cover: { url: clean(input.cover || stickers[0], 2000) },
        stickers: stickers.map(url => ({ data: { url } })),
        name: clean(input.name || 'CODY AI Sticker Pack', 80),
        publisher: clean(input.publisher || 'CRYSN⚉VA AI', 100),
        description: clean(input.description || 'Created through CODY AI', 200)
    };
    return sendVerified(sock, input.jid, pack, input.quoted ? { quoted: input.quoted } : {});
}

async function lookupContact(sock, jid) {
    const target = normalizeJid(jid);
    if (!target) throw new Error('Provide a WhatsApp contact JID or phone number.');
    let result = null;
    if (typeof sock?.onWhatsApp === 'function') result = await sock.onWhatsApp(target);
    const profile = typeof sock?.profilePictureUrl === 'function' ? await sock.profilePictureUrl(target, 'image').catch(() => null) : null;
    return { source: 'active WhatsApp socket', jid: target, registered: Array.isArray(result) ? result.some(item => item.exists !== false) : null, records: Array.isArray(result) ? result.slice(0, 5) : [], profilePictureUrl: profile || null, checkedAt: new Date().toISOString() };
}

module.exports = { getGroupState, groupState, liveSocketState, messageState, downloadQuoted, resolveBuffer, sendVerified, sendSticker, sendStickerPack, lookupContact };
