'use strict';

const { getBestMessage, unwrapStoredMessage } = require('../../Plugin/messageCache');
const { isViewOnce } = require('../../Plugin/viewOnce');

const MEDIA_TYPES = new Map([
    ['imageMessage', 'image'],
    ['videoMessage', 'video'],
    ['audioMessage', 'audio'],
    ['documentMessage', 'document'],
    ['stickerMessage', 'sticker'],
]);
const SKIP_KEYS = new Set(['contextInfo', 'quotedMessage']);
const SECRET_HASH_FIELDS = new Set(['mediaKey', 'fileSha256', 'fileEncSha256', 'midQualityFileSha256']);
const MAX_OUTPUT_CHARS = 3200;

function asEnvelope(record) {
    return unwrapStoredMessage(record);
}

function getChatRecords(store, chat) {
    const collection = store?.messages;
    if (!collection || !chat) return [];
    const records = [];
    const add = value => {
        const envelope = asEnvelope(value);
        if (envelope?.key?.id && envelope?.message
            && (envelope.key.remoteJid === chat || envelope.key.remoteJidAlt === chat)) {
            records.push(envelope);
        }
    };

    try {
        if (typeof collection.entries === 'function') {
            for (const [key, value] of collection.entries()) {
                if (String(key).startsWith(`${chat}:`)) add(value);
            }
        }
    } catch {}

    const chatCollection = collection[chat];
    try {
        if (Array.isArray(chatCollection?.array)) {
            for (const message of chatCollection.array) add(message);
        } else if (typeof chatCollection?.all === 'function') {
            for (const message of chatCollection.all()) add(message);
        } else if (Array.isArray(chatCollection)) {
            for (const message of chatCollection) add(message);
        } else if (chatCollection && typeof chatCollection.values === 'function') {
            for (const message of chatCollection.values()) add(message);
        }
    } catch {}

    // Compatibility with object-backed flat caches keyed by "jid:id".
    if (typeof collection === 'object' && typeof collection.entries !== 'function') {
        for (const [key, value] of Object.entries(collection)) {
            if (key.startsWith(`${chat}:`)) add(value);
        }
    }

    const unique = new Map();
    for (const envelope of records) {
        const id = envelope.key.id;
        const best = getBestMessage(store, chat, id) || envelope;
        unique.set(id, best);
    }
    return [...unique.values()];
}

function collectMedia(envelope) {
    const found = [];
    const seen = new WeakSet();
    function visit(value, path = []) {
        if (!value || typeof value !== 'object' || Buffer.isBuffer(value)
            || value instanceof Uint8Array || seen.has(value)) return;
        seen.add(value);
        for (const [messageKey, type] of MEDIA_TYPES) {
            if (value[messageKey] && typeof value[messageKey] === 'object') {
                found.push({ type, path: [...path, messageKey].join('.'), media: value[messageKey] });
            }
        }
        for (const [key, child] of Object.entries(value)) {
            if (SKIP_KEYS.has(key) || MEDIA_TYPES.has(key)) continue;
            if (child && typeof child === 'object') visit(child, [...path, key]);
        }
    }
    visit(envelope?.message || envelope, ['message']);
    return found;
}

function byteLength(value) {
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return value.byteLength;
    if (typeof value === 'string') return Buffer.byteLength(value);
    if (Array.isArray(value)) return value.length;
    return undefined;
}

function shortFingerprint(value) {
    try {
        const crypto = require('node:crypto');
        const bytes = Buffer.isBuffer(value) || value instanceof Uint8Array
            ? Buffer.from(value)
            : Buffer.from(String(value));
        return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    } catch {
        return 'unavailable';
    }
}

function sanitizeUrl(value) {
    const text = String(value);
    try {
        const url = new URL(text);
        if (url.search || url.hash) return `${url.origin}${url.pathname}?[query/fragment redacted]`;
        return url.toString();
    } catch {
        return text.replace(/[?#].*$/, '?[query redacted]');
    }
}

function formatValue(key, value) {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (SECRET_HASH_FIELDS.has(key)) {
        if (!value) return '<absent>';
        const length = byteLength(value);
        const size = length === undefined ? '' : `, ${length} bytes`;
        return `<redacted${size}, sha256:${shortFingerprint(value)}>`;
    }
    if (/url$/i.test(key) || key === 'url') return sanitizeUrl(value);
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return `<binary ${value.byteLength} bytes>`;
    if (Array.isArray(value)) return `<array ${value.length} items>`;
    if (typeof value === 'object') {
        if (typeof value.toString === 'function' && value.toString !== Object.prototype.toString) {
            return String(value).slice(0, 200);
        }
        return `<object fields:${Object.keys(value).slice(0, 20).join(',')}>`;
    }
    const text = String(value).replace(/[\r\n\t]+/g, ' ');
    return text.length > 400 ? `${text.slice(0, 397)}...` : text;
}

function describeMedia(media) {
    const entries = Object.entries(media || {});
    if (!entries.length) return ['  fields: (none)'];
    return entries.map(([key, value]) => `  ${key}: ${formatValue(key, value)}`);
}

function messageTimestamp(envelope) {
    const timestamp = envelope?.messageTimestamp;
    return timestamp === undefined || timestamp === null ? 'unknown' : String(timestamp);
}

function makeChunks(lines) {
    const chunks = [];
    let current = '';
    for (const line of lines) {
        const next = current ? `${current}\n${line}` : line;
        if (next.length > MAX_OUTPUT_CHARS && current) {
            chunks.push(current);
            current = line;
        } else {
            current = next;
        }
    }
    if (current) chunks.push(current);
    return chunks;
}

async function inspectStore({ store, chat }) {
    const messages = getChatRecords(store, chat);
    const mediaRecords = [];
    for (const envelope of messages) {
        for (const media of collectMedia(envelope)) mediaRecords.push({ envelope, ...media });
    }

    const lines = [
        '*CODY Store media diagnostic*',
        `Chat: ${chat}`,
        `Stored messages scanned: ${messages.length}`,
        `Media items found: ${mediaRecords.length}`,
        'Media-key/hash values are redacted; URL query/fragment tokens are redacted.',
        '',
    ];
    if (!mediaRecords.length) {
        lines.push('No stored media objects were found for this chat.');
    }

    mediaRecords.forEach(({ envelope, type, path, media }, index) => {
        const key = envelope.key || {};
        lines.push(
            `#${index + 1} ${type}`,
            `  messageId: ${key.id || 'unknown'}`,
            `  sender: ${key.participant || key.participantAlt || key.remoteJid || 'unknown'}`,
            `  fromMe: ${Boolean(key.fromMe)}`,
            `  timestamp: ${messageTimestamp(envelope)}`,
            `  path: ${path}`,
            `  viewOnce: ${Boolean(media?.viewOnce || isViewOnce(envelope.message))}`,
            ...describeMedia(media),
            '',
        );
    });
    return { messagesScanned: messages.length, mediaCount: mediaRecords.length, chunks: makeChunks(lines) };
}

module.exports = {
    name: 'store',
    desc: 'Temporarily inspect every media object in the current chat Store',
    category: 'Owner',
    ownerOnly: true,
    usage: '.store',
    execute: async (sock, m, { store, reply }) => {
        const activeStore = store || sock?.store || global.__codyMessageStore;
        const chat = m?.chat || m?.key?.remoteJid;
        const recipient = m?.sender || m?.key?.participant;
        if (!activeStore?.messages || !chat) return reply('Store or current chat is unavailable.');
        if (!recipient) return reply('Could not determine your DM JID for the diagnostic report.');

        const report = await inspectStore({ store: activeStore, chat });
        for (const chunk of report.chunks) {
            await sock.sendMessage(recipient, { text: chunk });
        }
        return reply(`Sent ${report.mediaCount} media item(s) from this chat’s Store (${report.messagesScanned} message(s) scanned) to your DM.`);
    },
    _inspectStore: inspectStore,
    _getChatRecords: getChatRecords,
    _collectMedia: collectMedia,
};
