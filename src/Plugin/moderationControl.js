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
    if (['secret', 'stealth', '-s', 's'].includes(value)) return 'secret';
    if (['none', 'silent', '-n', 'n'].includes(value)) return 'none';
    if (['print', '-p', 'p'].includes(value)) return 'print';
    return null;
}

function groupMode(config) {
    if (MODES.has(config?.mode)) return config.mode;
    if (config?.silent === true) return 'none';
    return 'print';
}

function getModerationMode(group, feature) {
    const config = read()[group] || {};
    if (feature && MODES.has(config.featureModes?.[feature])) return config.featureModes[feature];
    if (feature && config.silentFeatures?.[feature] === true) return 'none';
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
    const mode = enabled ? 'none' : 'print';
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

function formatModerationOutputHelp(group, feature, prefix = '.') {
    const config = read()[group] || {};
    const mode = config.silent === true
        ? 'SILENT (group-wide)'
        : config.silentFeatures?.[feature] === true
            ? 'SILENT (this system)'
            : 'PRINT';
    const commandPrefix = String(prefix || '.');
    return `• Notice mode : ${mode}\n` +
        `• This system : ${commandPrefix}${feature} -s | -p\n` +
        `• Whole group : ${commandPrefix}antimode silent | print | status`;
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
    const add = jid => {
        const normalized = normalizeJid(jid);
        if (!normalized || seen.has(normalized) || selfIds.has(normalized)) return;
        seen.add(normalized);
        recipients.push(normalized);
    };

    for (const participant of participants) {
        if (participant?.admin !== 'admin' && participant?.admin !== 'superadmin') continue;
        add(participant.lid || participant.id);
    }

    const baseContent = typeof content === 'string' ? { text: content } : content;
    const flagged = [
        ...(Array.isArray(options.flaggedJids) ? options.flaggedJids : []),
        ...(Array.isArray(baseContent?.mentions) ? baseContent.mentions : []),
        ...(Array.isArray(options.mentions) ? options.mentions : []),
    ];

    for (const target of flagged) {
        const normalized = normalizeJid(target);
        if (!normalized) continue;
        const record = participants.find(participant =>
            participantJids(participant).map(normalizeJid).includes(normalized)
        );
        if (record) add(record.lid || record.id);
        else add(normalized);
    }

    if (!recipients.length) return null;
    const routedContent = quotedContext(group, baseContent, options);
    const routeOptions = { ...options };
    delete routeOptions.flaggedJids;
    delete routeOptions.modeOverride;
    try {
        return await sock.route(group, { include: recipients, self: false }, routedContent, routeOptions);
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
    return mode === 'secret' ? { silent: true, mode } : { silent: mode !== 'print' };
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
