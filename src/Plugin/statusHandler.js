/**
 * CODY status automation. Plogme owns status detection, author resolution,
 * comment construction, media download, and status reaction delivery.
 */
const chalk = require('chalk');
const fs = require('fs');
const path = require('path');
const { getVar } = require('./configManager');
const { storeBestMessage } = require('./messageCache');

// WhatsApp may emit a sparse view-once envelope followed by an enriched
// envelope with the same status ID. Track each action independently so a
// sparse update cannot consume SAVE/ACS, and failed actions remain retryable.
const actionState = new Map();
const ASS_CONFIG_PATH = path.join(process.cwd(), 'database', 'autosavestatus.json');
const ACS_CONFIG_PATH = path.join(process.cwd(), 'database', 'autocommentstatus.json');
const ACS_STICKER_PATH = path.join(process.cwd(), 'database', 'autocommentstatus-sticker.webp');
const defaultAssConfig = { enabled: false, mode: 'dm', target: null };
const defaultAcsConfig = { enabled: false, mode: 'text', text: '💚' };
const MEDIA_FIELDS = new Set(['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage']);
const WRAPPER_FIELDS = new Set([
    'deviceSentMessage', 'documentWithCaptionMessage', 'editedMessage', 'ephemeralMessage',
    'groupMentionedMessage', 'groupStatusMessage', 'groupStatusMessageV2', 'message',
    'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'
]);

function jidKind(jid) {
    if (typeof jid !== 'string' || !jid) return 'missing';
    if (jid === 'status@broadcast') return 'status-broadcast';
    const server = jid.split('@')[1]?.split(':')[0];
    if (server === 's.whatsapp.net') return 'pn';
    if (server === 'lid') return 'lid';
    if (server === 'g.us') return 'group';
    return server ? 'other' : 'unknown';
}

function payloadKinds(message) {
    const root = message?.message || message?.fakeObj?.message || {};
    return Object.keys(root).slice(0, 8).join(',') || 'none';
}

function isStatusInteraction(message) {
    const queue = [message?.message, message?.fakeObj?.message, message?.message?.message]
        .filter(value => value && typeof value === 'object');
    const visited = new WeakSet();
    let inspected = 0;
    while (queue.length && inspected < 160) {
        const current = queue.shift();
        if (!current || typeof current !== 'object' || visited.has(current)) continue;
        visited.add(current);
        inspected += 1;
        if (Object.hasOwn(current, 'reactionMessage') || Object.hasOwn(current, 'protocolMessage')) return true;
        for (const [field, value] of Object.entries(current)) {
            if (WRAPPER_FIELDS.has(field) && value && typeof value === 'object') queue.push(value);
        }
    }
    return false;
}

function hasResolvedStatusAuthor(event) {
    return Boolean(getStatusAuthorJid(event));
}

function getStatusAuthorJid(event) {
    const key = event?.message?.key || event?.message?.fakeObj?.key || {};
    const candidates = key.remoteJid === 'status@broadcast'
        ? [
            event?.authorJid,
            key.participant,
            key.participantAlt,
            key.senderPn,
            key.senderLid,
            key.remoteJidAlt,
            key.remoteJid,
            key.sender,
            key.from,
            event?.message?.sender,
            event?.message?.from,
            event?.sender,
            event?.from
        ]
        : [
            event?.authorJid,
            key.participant,
            key.remoteJid,
            key.participantAlt,
            key.senderPn,
            key.senderLid,
            key.remoteJidAlt,
            key.sender,
            key.from,
            event?.message?.sender,
            event?.message?.from,
            event?.sender,
            event?.from
        ];
    // WhatsApp identifies status authors with PN or LID JIDs. Keep this check
    // aligned with Plogme so CODY does not report a status as ready when
    // Plogme would still be unable to resolve its author.
    return candidates.find(jid => ['pn', 'lid'].includes(jidKind(jid)));
}

function hasGroupStatus(message) {
    const queue = [message?.message, message?.fakeObj?.message].filter(value => value && typeof value === 'object');
    const visited = new WeakSet();
    let inspected = 0;
    while (queue.length && inspected < 100) {
        const current = queue.shift();
        if (!current || typeof current !== 'object' || visited.has(current)) continue;
        visited.add(current);
        inspected += 1;
        for (const [field, value] of Object.entries(current)) {
            if (field === 'groupStatusMessage' || field === 'groupStatusMessageV2') return true;
            if (WRAPPER_FIELDS.has(field) && value && typeof value === 'object') {
                queue.push(value.message || value);
            }
        }
    }
    return false;
}

function getStatusEventKind(event) {
    if (event?.kind === 'group' || hasGroupStatus(event?.message)) return 'group';
    const key = event?.message?.key || event?.message?.fakeObj?.key || {};
    if (event?.kind === 'status'
        || key.remoteJid === 'status@broadcast'
        || key.remoteJidAlt === 'status@broadcast') return 'status';
    return null;
}

function readConfig(filePath, defaults) {
    try {
        if (fs.existsSync(filePath)) {
            return { ...defaults, ...JSON.parse(fs.readFileSync(filePath, 'utf8')) };
        }
    } catch (error) {
        console.error(`[STATUS CONFIG] ${error.message}`);
    }
    return { ...defaults };
}

function getAssConfig() {
    return readConfig(ASS_CONFIG_PATH, defaultAssConfig);
}

function getAcsConfig() {
    return readConfig(ACS_CONFIG_PATH, defaultAcsConfig);
}

function getOwnerJid(sock) {
    const number = (process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
    if (number) return `${number}@s.whatsapp.net`;

    const connectedJid = sock?.user?.id || sock?.user?.jid || sock?.user?.lid;
    if (!connectedJid) return null;
    const decoded = typeof sock.decodeJid === 'function' ? sock.decodeJid(connectedJid) : connectedJid;
    return String(decoded || connectedJid).replace(/:\d+(?=@)/, '');
}

function findStatusMedia(message) {
    const queue = [message?.message, message?.fakeObj?.message].filter(value => value && typeof value === 'object');
    const visited = new WeakSet();
    let inspected = 0;
    while (queue.length && inspected < 160) {
        const current = queue.shift();
        if (!current || typeof current !== 'object' || visited.has(current)) continue;
        visited.add(current);
        inspected += 1;
        for (const [field, payload] of Object.entries(current)) {
            if (MEDIA_FIELDS.has(field) && payload && typeof payload === 'object') {
                return { field, payload };
            }
            if (WRAPPER_FIELDS.has(field) && payload && typeof payload === 'object') {
                const nested = payload.message || payload;
                if (nested && typeof nested === 'object') queue.push(nested);
            }
        }
    }
    return undefined;
}

function mediaToSendContent(field, media, buffer) {
    const caption = media?.caption || '';
    if (field === 'imageMessage') return { image: buffer, ...(caption ? { caption } : {}) };
    if (field === 'videoMessage') return { video: buffer, ...(caption ? { caption } : {}), mimetype: media?.mimetype || 'video/mp4' };
    if (field === 'audioMessage') return { audio: buffer, mimetype: media?.mimetype || 'audio/mpeg', ptt: false };
    if (field === 'stickerMessage') return { sticker: buffer };
    if (field === 'documentMessage') {
        return {
            document: buffer,
            mimetype: media?.mimetype || 'application/octet-stream',
            fileName: media?.fileName || 'status_file',
            ...(caption ? { caption } : {})
        };
    }
    return undefined;
}

function findStatusText(message) {
    const queue = [message?.message, message?.fakeObj?.message]
        .filter(value => value && typeof value === 'object');
    const visited = new WeakSet();
    let inspected = 0;
    while (queue.length && inspected < 160) {
        const current = queue.shift();
        if (!current || typeof current !== 'object' || visited.has(current)) continue;
        visited.add(current);
        inspected += 1;
        const text = typeof current.conversation === 'string'
            ? current.conversation
            : typeof current.extendedTextMessage?.text === 'string'
                ? current.extendedTextMessage.text
                : '';
        if (text.trim()) return text.trim();
        for (const [field, payload] of Object.entries(current)) {
            if (WRAPPER_FIELDS.has(field) && payload && typeof payload === 'object') {
                queue.push(payload.message || payload);
            }
        }
    }
    return '';
}

async function autoSaveStatus(sock, event) {
    const config = getAssConfig();
    if (!config.enabled) return false;
    const targetJid = config.mode === 'dm' ? getOwnerJid(sock) : config.target;
    if (!targetJid) {
        console.warn('[STATUS] SAVE skipped: no destination available; configure OWNER_NUMBER or set an ASS target');
        return false;
    }
    const media = findStatusMedia(event.message);
    if (!media) {
        const text = findStatusText(event.message);
        if (!text) {
            console.log('[STATUS] SAVE skipped: status has no supported text or media payload');
            return false;
        }
        await sock.sendMessage(targetJid, { text });
        return true;
    }

    // The first view-once notification can contain only `viewOnce: true`.
    // It is not downloadable yet; wait for the enriched media update instead
    // of marking ASS as successful with an incomplete payload.
    if (media.payload?.viewOnce === true
        && !media.payload.url
        && !media.payload.directPath
        && !media.payload.mediaKey
        && !media.payload.fileLength) {
        console.log('[STATUS] SAVE waiting: view-once media payload is sparse');
        return false;
    }

    let buffer;
    let downloadError;
    if (typeof sock.downloadStatus === 'function') {
        try {
            buffer = await sock.downloadStatus(event.message, 'buffer');
        } catch (error) {
            downloadError = error;
        }
    } else {
        downloadError = new TypeError('This Plogme version lacks downloadStatus() for auto-saving status media');
    }
    if (!buffer?.length) {
        try {
            const { downloadMessageMedia, getAnyMessageMedia } = require('../Utils/media-message');
            const descriptor = getAnyMessageMedia(event.message);
            if (descriptor) {
                buffer = await downloadMessageMedia(sock, event.message, descriptor, true, {
                    store: sock.store || global.__codyMessageStore,
                    requestEnvelope: event.message,
                });
            }
        } catch (error) {
            downloadError = error;
        }
    }
    if (!buffer?.length) {
        if (downloadError) throw downloadError;
        return false;
    }
    const content = mediaToSendContent(media.field, media.payload, buffer);
    if (!content) return false;
    await sock.sendMessage(targetJid, content);
    return true;
}

async function markStatusViewed(sock, event) {
    if (getStatusEventKind(event) === 'group') return sock.viewGroupStatus(event.message);
    return sock.viewStatus(event.message);
}

async function sendStatusReaction(sock, event) {
    const emoji = getVar('STATUS_EMOJI', '💚');
    if (getStatusEventKind(event) === 'group') return sock.likeGroupStatus(event.message, emoji);

    return sock.likeStatus(event.message, emoji);
}

async function autoCommentStatus(sock, event) {
    if (getStatusEventKind(event) !== 'status') return false;
    if (!hasResolvedStatusAuthor(event)) return false;
    const config = getAcsConfig();
    if (!config.enabled) return false;
    let comment;
    if (config.mode === 'sticker') {
        if (!fs.existsSync(ACS_STICKER_PATH)) return false;
        comment = { sticker: fs.readFileSync(ACS_STICKER_PATH), mimetype: 'image/webp' };
    } else {
        comment = String(config.text || '').trim();
        if (!comment) return false;
    }
    const authorJid = getStatusAuthorJid(event);
    if (!authorJid) return false;
    const content = typeof comment === 'string' ? { text: comment } : comment;
    if (typeof sock.sendMessage !== 'function') {
        if (typeof sock.commentStatus !== 'function') return false;
        await sock.commentStatus(event.message, comment);
    } else {
        // A normal quoted reply is rendered as a status reply across Android,
        // iOS, and Web. Plogme's native CommentMessage envelope is currently
        // experimental and is not consistently displayed by Android clients.
        await sock.sendMessage(authorJid, content, { quoted: event.message });
    }
    return true;
}

function eventLogContext(event) {
    const key = event?.message?.key || event?.message?.fakeObj?.key || {};
    return `kind=${event?.kind || 'unknown'} type=${event?.type || 'unknown'} ` +
        `fromMe=${Boolean(key.fromMe)} author=${jidKind(event?.authorJid || key.participant || key.participantAlt)} ` +
        `payload=${payloadKinds(event?.message)}`;
}

async function runAction(label, action, event) {
    const context = eventLogContext(event);
    console.log(chalk.cyan(`[STATUS] ${label} start ${context}`));
    try {
        const result = await action();
        console.log(chalk.green(`[STATUS] ${label} ${result === false ? 'skipped' : 'ok'} ${context}`));
        return result;
    } catch (error) {
        const code = error?.output?.statusCode || error?.statusCode || error?.code || 'unknown';
        console.error(chalk.red(`[STATUS] ${label} failed code=${code} error=${error?.message || error} ${context}`));
        return false;
    }
}

async function runStatusActionOnce(statusKey, actionName, action, event) {
    let state = actionState.get(statusKey);
    if (!state) {
        state = new Map();
        actionState.set(statusKey, state);
    }
    if (state.has(actionName)) return false;

    // Reserve before network I/O so duplicate callback deliveries cannot send
    // duplicate reactions or comments while the first call is in flight.
    state.set(actionName, 'pending');
    const result = await runAction(actionName, action, event);
    if (result === false) state.delete(actionName);
    else state.set(actionName, 'done');
    return result;
}

const setupStatusHandler = (sock) => {
    console.log('[STATUS] Baileys status handler attached; waiting for status updates');

    if (typeof sock.ws?.on === 'function') {
        sock.ws.on('CB:message', node => {
            if (node?.attrs?.from === 'status@broadcast') {
                console.log('[STATUS] WhatsApp delivered a raw status stanza');
            }
        });
    }

    // This observer is diagnostic only. The Baileys subscription below owns
    // status classification and actions. No message text, IDs, or full JIDs log.
    const upsertObserver = ({ messages = [], type } = {}) => {
        for (const message of messages) {
            const key = message?.key || message?.fakeObj?.key || {};
            const personal = key.remoteJid === 'status@broadcast' || key.remoteJidAlt === 'status@broadcast';
            const group = hasGroupStatus(message);
            if (!personal && !group) continue;
            console.log(`[STATUS] decoded candidate kind=${group ? 'group' : 'personal'} type=${type || 'unknown'} ` +
                `fromMe=${Boolean(key.fromMe)} remote=${jidKind(key.remoteJid)} remoteAlt=${jidKind(key.remoteJidAlt)} ` +
                `participant=${jidKind(key.participant)} participantAlt=${jidKind(key.participantAlt)} payload=${payloadKinds(message)}`);
        }
    };
    if (typeof sock.ev?.on === 'function') {
        sock.ev.on('messages.upsert', upsertObserver);
        console.log('[STATUS] Decoded message observer attached');
    } else {
        console.warn('[STATUS] Socket has no event emitter; decoded status diagnostics unavailable');
    }

    const cleanup = () => sock.ev?.off?.('messages.upsert', upsertObserver);
    if (typeof sock.onStatusMessage !== 'function') {
        console.error('[STATUS] This Plogme version lacks onStatusMessage(); install plogme@2.2.7 or newer');
        return cleanup;
    }

    const unsubscribe = sock.onStatusMessage(async event => {
        const message = event?.message;
        const key = message?.key || message?.fakeObj?.key || {};
        const kind = getStatusEventKind(event);
        console.log(`[STATUS] Baileys callback ${eventLogContext(event)} idPresent=${Boolean(key.id)}`);
        if (isStatusInteraction(message)) {
            console.log(`[STATUS] ignored status interaction ${eventLogContext(event)}`);
            return;
        }
        if (!key.id || !kind) {
            console.warn(`[STATUS] Ignored malformed/unsupported event ${eventLogContext(event)}`);
            return;
        }

        // Statuses do not always pass through messages.upsert, so keep the
        // richest status envelope in the shared store for later recovery by
        // savestatus, sscmd, and any quoted media command.
        try {
            const activeStore = sock.store || global.__codyMessageStore;
            if (activeStore) storeBestMessage(activeStore, message);
        } catch {}

        const author = getStatusAuthorJid(event) || 'unknown';
        const normalizedEvent = { ...event, kind };
        const statusKey = `${kind}:${author}:${key.id}`;
        const authorResolved = hasResolvedStatusAuthor(event);

        if (getVar('AUTO_STATUS_VIEW', true)) {
            if (authorResolved) {
                await runStatusActionOnce(statusKey, 'VIEW', () => markStatusViewed(sock, normalizedEvent), normalizedEvent);
            }
            else console.warn(`[STATUS] VIEW skipped: status author unresolved ${eventLogContext(event)}`);
        } else {
            console.log(`[STATUS] VIEW disabled ${eventLogContext(event)}`);
        }
        if (getVar('AUTO_STATUS_LIKE', true)) {
            if (authorResolved) {
                await runStatusActionOnce(statusKey, 'LIKE', async () => {
                    await new Promise(resolve => setTimeout(resolve, 1000));
                    return sendStatusReaction(sock, normalizedEvent);
                }, normalizedEvent);
            } else console.warn(`[STATUS] LIKE skipped: status author unresolved ${eventLogContext(event)}`);
        } else {
            console.log(`[STATUS] LIKE disabled ${eventLogContext(event)}`);
        }
        await runStatusActionOnce(statusKey, 'SAVE', () => autoSaveStatus(sock, normalizedEvent), normalizedEvent);
        await runStatusActionOnce(statusKey, 'COMMENT', () => autoCommentStatus(sock, normalizedEvent), normalizedEvent);
    }, { from: 'all', includeGroupStatus: true });

    console.log('[STATUS] Subscribed through Baileys onStatusMessage()');
    return () => {
        if (typeof unsubscribe === 'function') unsubscribe();
        cleanup();
    };
};

setInterval(() => actionState.clear(), 30 * 60 * 1000).unref?.();

module.exports = {
    setupStatusHandler,
    getAssConfig,
    getAcsConfig,
    findStatusMedia,
    findStatusText,
    autoSaveStatus,
    autoCommentStatus,
    markStatusViewed,
    sendStatusReaction
};
