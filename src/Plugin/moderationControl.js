'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeJid, participantJids } = require('./identityUtils');

const DB_PATH = path.join(process.cwd(), 'database', 'antis.json');
const MODES = new Set(['print', 'secret', 'none']);

function read() {
    try {
        return fs.existsSync(DB_PATH) ? JSON.parse(fs.readFileSync(DB_PATH, 'utf8')) : {};
    } catch {
        return {};
    }
}

function write(data) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

function normalizeMode(mode) {
    const value = String(mode || '').toLowerCase();
    if (['secret', 'stealth', 'silent', '-s', 's'].includes(value)) return 'secret';
    if (['none', '-n', 'n'].includes(value)) return 'none';
    if (['print', '-p', 'p'].includes(value)) return 'print';
    return null;
}

function modeFlag(mode) {
    if (mode === 'secret') return '-s';
    if (mode === 'none') return '-n';
    return '-p';
}

function groupMode(config) {
    if (MODES.has(config?.mode)) return config.mode;
    if (config?.silent === true) return 'secret';
    return 'print';
}

function getModerationMode(group, feature) {
    const config = read()[group] || {};
    if (feature && MODES.has(config.featureModes?.[feature])) return config.featureModes[feature];
    if (feature && config.silentFeatures?.[feature] === true) return 'secret';
    return groupMode(config);
}

function isModerationEnabled(group) {
    const config = read()[group];
    return config?.enabled !== false;
}

function isModerationSilent(group, feature) {
    return getModerationMode(group, feature) !== 'print';
}

function setModerationMode(group, mode, feature) {
    const normalized = normalizeMode(mode);
    if (!normalized) throw new Error('Invalid moderation mode');
    const data = read();
    data[group] = { ...(data[group] || {}) };
    if (feature) {
        data[group].featureModes = { ...(data[group].featureModes || {}), [feature]: normalized };
        data[group].silentFeatures = { ...(data[group].silentFeatures || {}), [feature]: normalized !== 'print' };
    } else {
        data[group].mode = normalized;
        data[group].silent = normalized !== 'print';
    }
    write(data);
    return data[group];
}

function setModerationSilent(group, enabled, feature) {
    const data = read();
    data[group] = { ...(data[group] || {}) };
    const mode = enabled ? 'secret' : 'print';
    if (feature) {
        data[group].featureModes = { ...(data[group].featureModes || {}), [feature]: mode };
        data[group].silentFeatures = { ...(data[group].silentFeatures || {}), [feature]: Boolean(enabled) };
    } else {
        data[group].mode = mode;
        data[group].silent = Boolean(enabled);
    }
    write(data);
    return data[group];
}

function formatModerationOutputHelp(group, feature) {
    return `• Mode : ${modeFlag(getModerationMode(group, feature))}`;
}

function quotedContext(group, content, options) {
    const quoted = options?.quoted;
    if (!quoted) return content;
    const key = quoted.key || {};
    const stanzaId = key.id || quoted.id;
    if (!stanzaId) return content;
    const quotedMessage = quoted.fakeObj?.message || quoted.message || quoted.rawMessage;
    const participant = key.participant || quoted.sender || quoted.participant;
    const remoteJid = key.remoteJid || quoted.chat || group;
    return {
        ...content,
        contextInfo: {
            ...(content?.contextInfo || {}),
            stanzaId,
            ...(participant ? { participant } : {}),
            ...(remoteJid ? { remoteJid } : {}),
            ...(quotedMessage ? { quotedMessage } : {}),
        },
    };
}

async function deliverRestricted(sock, group, content, options = {}) {
    if (typeof sock?.route !== 'function') return null;
    let metadata = null;
    try {
        metadata = typeof sock.groupMetadata === 'function'
            ? await sock.groupMetadata(group)
            : null;
    } catch {}
    const participants = metadata?.participants || [];
    const recipients = [];
    const seen = new Set();
    const selfIds = new Set([sock.user?.id, sock.user?.lid].filter(Boolean).map(normalizeJid));
    const selfRecord = participants.find(participant =>
        participantJids(participant).some(jid => selfIds.has(normalizeJid(jid)))
    );
    const selfRecipient = selfRecord ? normalizeJid(selfRecord.lid || selfRecord.id) : null;
    const add = (jid, { allowSelf = false } = {}) => {
        const normalized = normalizeJid(jid);
        if (!normalized || seen.has(normalized)) return;
        if (!allowSelf && selfIds.has(normalized)) return;
        seen.add(normalized);
        recipients.push(normalized);
    };

    const baseContent = typeof content === 'string' ? { text: content } : content;
    const quotedKey = options?.quoted?.key || {};
    const flagged = [
        ...(Array.isArray(options.flaggedJids) ? options.flaggedJids : []),
        ...(Array.isArray(baseContent?.mentions) ? baseContent.mentions : []),
        ...(Array.isArray(options.mentions) ? options.mentions : []),
        options.sender,
        options.participantAlt,
        quotedKey.participant,
        quotedKey.participantAlt,
    ].filter(Boolean);

    let selfFlagged = false;
    const flaggedRecipients = [];
    for (const target of flagged) {
        const normalized = normalizeJid(target);
        if (!normalized) continue;
        const record = participants.find(participant =>
            participantJids(participant).map(normalizeJid).includes(normalized)
        );
        if (selfIds.has(normalized) || (selfRecord && record === selfRecord)) {
            selfFlagged = true;
            continue;
        }
        const recipient = record ? normalizeJid(record.lid || record.id) : normalized;
        if (!recipient || selfIds.has(recipient) || flaggedRecipients.includes(recipient)) continue;
        flaggedRecipients.push(recipient);
    }

    for (const participant of participants) {
        if (participant?.admin !== 'admin' && participant?.admin !== 'superadmin') continue;
        const recipient = normalizeJid(participant.lid || participant.id);
        if (!recipient || selfIds.has(recipient)) continue;
        add(recipient);
    }
    for (const recipient of flaggedRecipients) add(recipient);

    const selfEligible = selfFlagged || selfRecord?.admin === 'admin' || selfRecord?.admin === 'superadmin';
    if (!recipients.length && !selfEligible) return null;
    const routedContent = quotedContext(group, baseContent, options);
    try {
        const results = [];
        for (const recipient of recipients) {
            results.push(await sock.route(group, { include: [recipient], self: false }, routedContent, { delay: 0 }));
        }
        if (selfEligible) {
            const selfJid = selfRecipient || normalizeJid([...selfIds][0] || '');
            results.push(await sock.route(group, { include: [selfJid], self: true }, routedContent, { delay: 0 }));
        }
        return results;
    } catch {
        return null;
    }
}

async function sendModerationNotice(sock, group, feature, content, options = {}) {
    const mode = options?.modeOverride && MODES.has(options.modeOverride)
        ? options.modeOverride
        : getModerationMode(group, feature);
    if (mode === 'none') return null;
    if (mode === 'print') {
        const sendOptions = { ...options };
        delete sendOptions.flaggedJids;
        delete sendOptions.modeOverride;
        return sock.sendMessage(group, content, sendOptions);
    }
    if (mode === 'secret') return deliverRestricted(sock, group, content, options);
    return null;
}

function moderationDeliveryOptions(group, feature) {
    const mode = getModerationMode(group, feature);
    return { silent: mode !== 'print', mode };
}

function setModerationEnabled(group, enabled) {
    const data = read();
    data[group] = { ...(data[group] || {}), enabled: Boolean(enabled) };
    write(data);
    return data[group];
}

module.exports = {
    DB_PATH,
    MODES,
    read,
    write,
    modeFlag,
    normalizeMode,
    isModerationEnabled,
    setModerationEnabled,
    getModerationMode,
    setModerationMode,
    isModerationSilent,
    setModerationSilent,
    moderationDeliveryOptions,
    formatModerationOutputHelp,
    sendModerationNotice,
};
