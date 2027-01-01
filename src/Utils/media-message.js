'use strict';

const { recoverMessageByKey } = require('../Plugin/messageRecovery');
const { mediaPayloadScore } = require('../Plugin/messageCache');

// Keep message-type compatibility in one place. Add future WhatsApp media
// wrappers here instead of teaching every command their serialized shape.
const MESSAGE_MEDIA_KEYS = Object.freeze({
    imageMessage: 'image',
    instantImageMessage: 'image',
    videoMessage: 'video',
    ptvMessage: 'video',
});
const ANY_MEDIA_KEYS = Object.freeze({
    imageMessage: ['image', 'imageMessage'],
    instantImageMessage: ['image', 'imageMessage'],
    videoMessage: ['video', 'videoMessage'],
    ptvMessage: ['video', 'videoMessage'],
    gifMessage: ['video', 'videoMessage'],
    stickerMessage: ['sticker', 'stickerMessage'],
    audioMessage: ['audio', 'audioMessage'],
    documentMessage: ['document', 'documentMessage'],
});
const HEADER_MEDIA_KEYS = Object.freeze({
    image: ['image', 'imageMessage'],
    video: ['video', 'videoMessage'],
    gif: ['video', 'videoMessage'],
    sticker: ['sticker', 'stickerMessage'],
    audio: ['audio', 'audioMessage'],
    document: ['document', 'documentMessage'],
});
const SKIP_KEYS = new Set([
    'contextInfo', 'quotedMessage', 'quoted', 'externalAdReply', 'thumbnail',
    'jpegThumbnail', 'imageThumbnail', 'videoThumbnail', 'thumbnailDirectPath',
]);
const pendingResends = new Map();

function contentRoots(value) {
    if (!value || typeof value !== 'object') return [];
    const roots = [value];
    if (value.message && typeof value.message === 'object') roots.push(value.message);
    if (value.msg && typeof value.msg === 'object') roots.push(value.msg);
    if (value.fakeObj?.message && typeof value.fakeObj.message === 'object') roots.push(value.fakeObj.message);
    return roots;
}

function mediaKindFromMime(mime) {
    const normalized = String(mime || '').split(';')[0].trim().toLowerCase();
    if (normalized.startsWith('image/')) return 'image';
    if (normalized.startsWith('video/')) return 'video';
    if (normalized.startsWith('audio/')) return 'audio';
    return null;
}

function isStickerMessage(value) {
    if (!value || typeof value !== 'object') return false;
    const type = String(value.mtype || value.type || '');
    if (/sticker/i.test(type)) return true;
    return contentRoots(value).some(root =>
        Object.keys(root).some(key => /sticker/i.test(key) && root[key] && typeof root[key] === 'object')
    );
}

function getMessageMedia(value, requestedKind, seen = new WeakSet()) {
    if (requestedKind && !['image', 'video'].includes(requestedKind)) return null;
    if (isStickerMessage(value)) return null;

    function visit(node, parentKey = '', depth = 0) {
        if (!node || typeof node !== 'object' || Buffer.isBuffer(node) || depth > 24 || seen.has(node)) return null;
        seen.add(node);

        for (const [key, child] of Object.entries(node)) {
            if (SKIP_KEYS.has(key) || /sticker/i.test(key) || !child || typeof child !== 'object') continue;
            const mappedKind = MESSAGE_MEDIA_KEYS[key];
            const mimeKind = mediaKindFromMime(child.mimetype || child.mimeType || child.mime_type);
            const documentKind = key === 'documentMessage' ? mimeKind : null;
            const interactiveHeaderMedia = parentKey === 'header' && ['image', 'video'].includes(key)
                ? (mimeKind || (key === 'image' ? 'image' : 'video'))
                : null;
            const kind = mappedKind || documentKind || interactiveHeaderMedia;

            if (kind && (!requestedKind || requestedKind === kind)) {
                const canonicalType = mappedKind || interactiveHeaderMedia
                    ? (kind === 'image' ? 'imageMessage' : 'videoMessage')
                    : key;
                return {
                    kind,
                    messageType: canonicalType,
                    media: child,
                    container: node,
                    mimetype: child.mimetype || child.mimeType || child.mime_type || null,
                };
            }

            const found = visit(child, key, depth + 1);
            if (found) return found;
        }

        const ownMimeKind = mediaKindFromMime(node.mimetype || node.mimeType || node.mime_type);
        if (ownMimeKind && (!requestedKind || requestedKind === ownMimeKind) &&
            (node.mediaKey || node.directPath || node.url || node.fileLength || node.stream)) {
            return {
                kind: ownMimeKind,
                messageType: ownMimeKind === 'image' ? 'imageMessage' : 'videoMessage',
                media: node,
                container: node,
                mimetype: node.mimetype || node.mimeType || node.mime_type,
            };
        }
        return null;
    }

    for (const root of contentRoots(value)) {
        const result = visit(root);
        if (result) return result;
    }
    return null;
}

function getAnyMessageMedia(value, seen = new WeakSet()) {
    const sticker = isStickerMessage(value);

    function visit(node, parentKey = '', depth = 0) {
        if (!node || typeof node !== 'object' || Buffer.isBuffer(node) || depth > 24 || seen.has(node)) return null;
        seen.add(node);

        for (const [key, child] of Object.entries(node)) {
            if (SKIP_KEYS.has(key) || !child || typeof child !== 'object') continue;
            const mapped = ANY_MEDIA_KEYS[key] || (parentKey === 'header' ? HEADER_MEDIA_KEYS[key] : null);
            if (mapped) {
                return {
                    kind: mapped[0],
                    messageType: mapped[1],
                    media: child,
                    container: node,
                    mimetype: child.mimetype || child.mimeType || child.mime_type || null,
                };
            }
            const found = visit(child, key, depth + 1);
            if (found) return found;
        }

        const mime = node.mimetype || node.mimeType || node.mime_type;
        const normalizedMime = String(mime || '').split(';')[0].trim().toLowerCase();
        let kind = mediaKindFromMime(mime);
        if (kind === 'image' && sticker && (normalizedMime === 'image/webp' || node.stickerMessage)) kind = 'sticker';
        if (node.fileName && !kind) kind = 'document';
        if (kind && (node.mediaKey || node.directPath || node.url || node.fileLength || node.stream)) {
            const type = kind === 'image' ? 'imageMessage'
                : kind === 'video' ? 'videoMessage'
                    : kind === 'audio' ? 'audioMessage'
                        : kind === 'sticker' ? 'stickerMessage'
                            : 'documentMessage';
            return { kind, messageType: type, media: node, container: node, mimetype: mime || null };
        }
        return null;
    }

    for (const root of contentRoots(value)) {
        const result = visit(root);
        if (result) return result;
    }
    return null;
}

function isImageMessage(value) { return Boolean(getMessageMedia(value, 'image')); }
function isVideoMessage(value) { return Boolean(getMessageMedia(value, 'video')); }

function normalizeMediaMessage(target, sock) {
    const descriptor = getMessageMedia(target);
    if (!descriptor) return target;
    const currentType = target?.mtype || target?.type || '';
    if (currentType === descriptor.messageType) return target;

    const normalized = Object.create(target || null);
    Object.defineProperties(normalized, {
        mtype: { value: descriptor.messageType, enumerable: true, configurable: true },
        type: { value: descriptor.messageType, enumerable: true, configurable: true },
        msg: { value: descriptor.media, enumerable: true, configurable: true },
        mimetype: { value: descriptor.mimetype || target?.mimetype, enumerable: true, configurable: true },
        download: {
            value: () => downloadMessageMedia(sock, target, descriptor, true),
            enumerable: true,
            configurable: true,
        },
    });
    return normalized;
}

function normalizeQuotedMedia(target, sock) {
    return normalizeMediaMessage(target, sock);
}

function normalizeQuotedMediaMessage(message, sock) {
    if (!message?.quoted) return message;
    const quoted = normalizeQuotedMedia(message.quoted, sock);
    if (quoted === message.quoted) return message;

    const normalized = Object.create(Object.getPrototypeOf(message) || null);
    const descriptors = Object.getOwnPropertyDescriptors(message);
    delete descriptors.quoted;
    Object.defineProperties(normalized, descriptors);
    Object.defineProperty(normalized, 'quoted', {
        value: quoted,
        enumerable: true,
        configurable: true,
        writable: true,
    });
    return normalized;
}

async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
}

function mediaDownloadEnvelope(target, descriptor) {
    let envelope = target?.fakeObj?.message
        ? target.fakeObj
        : (target?.message && target?.key ? target : null);
    if (!envelope && target?.msg && target?.key && descriptor?.media) {
        envelope = { key: target.key, message: { [descriptor.messageType]: descriptor.media } };
    }
    if (!envelope || !descriptor?.media) return envelope;
    return canonicalMediaEnvelope(envelope, descriptor);
}

function canonicalMediaEnvelope(envelope, descriptor) {
    if (!envelope || !descriptor?.media || !descriptor?.messageType) return envelope;
    const message = envelope.message || {};
    // Wrappers such as viewOnceMessageV2, groupStatusMessageV2 and
    // documentWithCaptionMessage must be flattened for Baileys download and
    // media-retry helpers, which inspect the top-level message content type.
    if (message[descriptor.messageType] === descriptor.media) return envelope;
    return {
        ...envelope,
        message: { [descriptor.messageType]: descriptor.media },
    };
}

function hasDownloadablePath(descriptor) {
    const media = descriptor?.media;
    return Boolean(media && media.mediaKey && (media.url || media.directPath));
}

function isStatusEnvelope(envelope) {
    const key = envelope?.key || {};
    if (key.remoteJid === 'status@broadcast' || key.remoteJidAlt === 'status@broadcast') return true;
    const message = envelope?.message || {};
    return Boolean(message.groupStatusMessage || message.groupStatusMessageV2);
}

async function refreshMediaWithReupload(sock, envelope, descriptor) {
    if (typeof sock?.updateMediaMessage !== 'function') return null;
    const media = descriptor?.media;
    if (!media?.mediaKey || !envelope?.key) return null;
    try {
        const target = canonicalMediaEnvelope(envelope, descriptor);
        const updated = await sock.updateMediaMessage(target);
        const next = updated?.key && updated?.message ? updated : target;
        const nextDescriptor = envelopeDescriptor(next);
        if (nextDescriptor && hasDownloadablePath(nextDescriptor)) {
            if (nextDescriptor.media !== media) {
                if (nextDescriptor.media.url) media.url = nextDescriptor.media.url;
                if (nextDescriptor.media.directPath) media.directPath = nextDescriptor.media.directPath;
                if (nextDescriptor.media.mediaKey) media.mediaKey = nextDescriptor.media.mediaKey;
            }
            descriptor.media = media;
            return next;
        }
    } catch {}
    return null;
}

function envelopeDescriptor(envelope) {
    return getAnyMessageMedia(envelope);
}

function richestEnvelope(candidates) {
    let best = null;
    let bestScore = -1;
    for (const candidate of candidates) {
        if (!candidate || !envelopeDescriptor(candidate)) continue;
        const score = mediaPayloadScore(candidate.message || candidate);
        if (score > bestScore) {
            best = candidate;
            bestScore = score;
        }
    }
    return best;
}

function mediaKeyOf(target, envelope) {
    const key = target?.key || target?.fakeObj?.key || envelope?.key || {};
    const id = key.id || target?.id;
    if (!id) return null;
    const remoteJid = key.remoteJid || target?.chat || envelope?.key?.remoteJid;
    if (!remoteJid) return null;
    const participant = key.participant || target?.sender || envelope?.key?.participant;
    return {
        ...key,
        id,
        remoteJid,
        ...(participant ? { participant } : {}),
    };
}

async function recoverOriginalEnvelope(sock, target, descriptor, requestEnvelope, store) {
    const activeStore = store || sock?.store || global.__codyMessageStore;
    const key = mediaKeyOf(target, requestEnvelope);
    const remoteJids = [...new Set([
        key?.remoteJid,
        key?.remoteJidAlt,
        key?.participant,
        key?.participantAlt,
        target?.chat,
        target?.from,
        target?.sender,
        target?.key?.remoteJid,
        target?.key?.remoteJidAlt,
        target?.fakeObj?.key?.remoteJid,
        target?.fakeObj?.key?.remoteJidAlt,
        requestEnvelope?.key?.remoteJid,
        requestEnvelope?.key?.remoteJidAlt,
        requestEnvelope?.chat,
        requestEnvelope?.from,
        requestEnvelope?.sender,
        'status@broadcast',
    ].filter(Boolean))];

    const candidates = [];
    const add = value => {
        if (!value) return;
        const envelope = value.key && value.message ? value : null;
        if (envelope && envelopeDescriptor(envelope)) candidates.push(envelope);
    };
    add(requestEnvelope);
    add(target?.fakeObj);
    add(target?.message && target?.key ? target : null);

    const recover = async () => {
        if (key?.id) {
            try {
                const recovered = await recoverMessageByKey({
                    store: activeStore,
                    sock,
                    remoteJids,
                    id: key.id,
                });
                add(recovered);
            } catch {}
        }
        return richestEnvelope(candidates);
    };

    let best = await recover();
    if (best && hasDownloadablePath(envelopeDescriptor(best))) return best;

    if (!key?.id || typeof sock?.requestPlaceholderResend !== 'function') return best;

    const now = Date.now();
    for (const [id, requestedAt] of pendingResends) {
        if (now - requestedAt > 20_000) pendingResends.delete(id);
    }
    if (pendingResends.has(key.id)) return best;
    pendingResends.set(key.id, now);

    let onUpdate;
    let timer;
    let resolveResponse;
    const response = new Promise(resolve => { resolveResponse = resolve; });
    const check = async () => {
        const recovered = await recover();
        if (recovered && hasDownloadablePath(envelopeDescriptor(recovered))) {
            resolveResponse(recovered);
        }
    };
    onUpdate = event => {
        try {
            for (const message of event?.messages || []) add(message);
            for (const entry of event?.updates || []) {
                if (!entry?.key || !entry?.update?.message) continue;
                add({
                    key: entry.key,
                    message: entry.update.message,
                    ...(entry.update.messageTimestamp ? { messageTimestamp: entry.update.messageTimestamp } : {}),
                });
            }
        } catch {}
        void check();
    };
    sock.ev?.on?.('messages.upsert', onUpdate);
    sock.ev?.on?.('messages.update', onUpdate);
    timer = setTimeout(() => resolveResponse(null), 15_000);

    try {
        const resendKey = {
            remoteJid: key.remoteJid,
            id: key.id,
            fromMe: Boolean(key.fromMe),
            ...(key.participant ? { participant: key.participant } : {}),
            ...(key.remoteJidAlt ? { remoteJidAlt: key.remoteJidAlt } : {}),
            ...(key.participantAlt ? { participantAlt: key.participantAlt } : {}),
        };
        await sock.requestPlaceholderResend(resendKey, {
            key: resendKey,
            messageTimestamp: requestEnvelope?.messageTimestamp || target?.messageTimestamp,
            participant: requestEnvelope?.participant || target?.participant,
        });
        const immediate = await recover();
        if (immediate && hasDownloadablePath(envelopeDescriptor(immediate))) return immediate;
        const waited = await response;
        if (waited) return waited;
    } catch {
        return await recover();
    } finally {
        clearTimeout(timer);
        pendingResends.delete(key.id);
        sock.ev?.off?.('messages.upsert', onUpdate);
        sock.ev?.off?.('messages.update', onUpdate);
        sock.ev?.removeListener?.('messages.upsert', onUpdate);
        sock.ev?.removeListener?.('messages.update', onUpdate);
    }

    return await recover();
}

async function downloadEnvelope(sock, envelope, fallbackDescriptor) {
    let descriptor = envelopeDescriptor(envelope) || getAnyMessageMedia(envelope) || fallbackDescriptor;
    if (!descriptor) return null;
    let downloadTarget = canonicalMediaEnvelope(envelope, descriptor);
    const errors = [];
    let attempted = false;

    // A stripped quote/forward can keep mediaKey while dropping url and
    // directPath. ask the phone to re-upload the media before giving up.
    if (!hasDownloadablePath(descriptor)) {
        const refreshed = await refreshMediaWithReupload(sock, downloadTarget, descriptor);
        if (refreshed) {
            downloadTarget = refreshed;
            descriptor = envelopeDescriptor(refreshed) || descriptor;
        }
    }

    if (typeof sock?.downloadMediaMessage === 'function' && downloadTarget) {
        attempted = true;
        try {
            const buffer = await sock.downloadMediaMessage(downloadTarget, 'buffer');
            if (buffer?.length) return Buffer.from(buffer);
        } catch (error) {
            errors.push(error);
        }
    }

    let plogme;
    try {
        plogme = require('gitplog');
    } catch {}

    if (typeof plogme?.downloadMediaMessage === 'function' && downloadTarget) {
        attempted = true;
        try {
            const buffer = await plogme.downloadMediaMessage(downloadTarget, 'buffer', undefined, {
                logger: console,
                reuploadRequest: typeof sock?.updateMediaMessage === 'function'
                    ? message => sock.updateMediaMessage(message)
                    : undefined,
            });
            if (buffer?.length) return Buffer.from(buffer);
        } catch (error) {
            errors.push(error);
        }
    }

    if (typeof plogme?.downloadContentFromMessage === 'function' && hasDownloadablePath(descriptor)) {
        attempted = true;
        try {
            const protocolType = descriptor.kind === 'document' ? 'document' : descriptor.kind;
            const buffer = await streamToBuffer(
                await plogme.downloadContentFromMessage(descriptor.media, protocolType)
            );
            if (buffer?.length) return buffer;
        } catch (error) {
            errors.push(error);
        }
    }

    if (isStatusEnvelope(downloadTarget) && typeof sock?.downloadStatus === 'function') {
        attempted = true;
        try {
            const buffer = await sock.downloadStatus(downloadTarget, 'buffer');
            if (buffer?.length) return Buffer.from(buffer);
        } catch (error) {
            errors.push(error);
        }
    }

    if (!attempted) {
        throw new Error(`No media downloader is available for ${descriptor.kind} media`);
    }
    const error = errors[errors.length - 1];
    throw new Error(`Unable to download ${descriptor.kind} media: ${error?.message || error || 'no media path found'}`);
}

async function downloadMediaWithRecovery(sock, target, descriptor, skipTargetDownload, context = {}) {
    descriptor = descriptor || getAnyMessageMedia(target);
    if (!descriptor) throw new Error('No supported media payload found');

    if (!skipTargetDownload && typeof target?.download === 'function' && !target.download.__codyMediaDownload) {
        try {
            const buffer = await target.download();
            if (buffer?.length) return Buffer.from(buffer);
        } catch {}
    }

    const store = context.store || sock?.store || global.__codyMessageStore;
    const current = mediaDownloadEnvelope(target, descriptor)
        || (target?.key && target?.message ? target : null);
    const envelopes = [];
    const addUnique = envelope => {
        if (envelope && !envelopes.includes(envelope)) envelopes.push(envelope);
    };
    addUnique(current);
    let recoveryAttempted = false;

    if (!current || !hasDownloadablePath(envelopeDescriptor(current) || descriptor)) {
        recoveryAttempted = true;
        const recovered = await recoverOriginalEnvelope(
            sock, target, descriptor, context.requestEnvelope || current || target, store
        ).catch(() => null);
        addUnique(recovered);
    }

    let lastError;
    for (const envelope of envelopes) {
        try {
            const buffer = await downloadEnvelope(sock, envelope, descriptor);
            if (buffer?.length) return buffer;
        } catch (error) {
            lastError = error;
        }
    }

    if (!recoveryAttempted) {
        recoveryAttempted = true;
        const recovered = await recoverOriginalEnvelope(
            sock, target, descriptor, context.requestEnvelope || current || target, store
        ).catch(() => null);
        if (recovered && !envelopes.includes(recovered)) {
            try {
                const buffer = await downloadEnvelope(sock, recovered, descriptor);
                if (buffer?.length) return buffer;
            } catch (error) {
                lastError = error;
            }
        }
    }

    throw lastError || new Error(`Unable to download ${descriptor.kind} media: no media path found`);
}

async function downloadMessageMedia(sock, target, descriptor = getAnyMessageMedia(target), skipTargetDownload = false) {
    return downloadMediaWithRecovery(sock, target, descriptor, skipTargetDownload);
}

async function downloadQuotedMedia(sock, target, context = {}) {
    if (!target) throw new Error('No supported media payload found');
    const descriptor = getAnyMessageMedia(target);
    if (!descriptor) {
        if (typeof target.download === 'function' && !target.download.__codyMediaDownload) {
            return target.download();
        }
        throw new Error('No supported media payload found');
    }
    const fn = () => downloadMediaWithRecovery(sock, target, descriptor, true, context);
    return fn();
}

module.exports = {
    MESSAGE_MEDIA_KEYS,
    mediaKindFromMime,
    getMessageMedia,
    getAnyMessageMedia,
    isImageMessage,
    isVideoMessage,
    normalizeQuotedMedia,
    normalizeMediaMessage,
    normalizeQuotedMediaMessage,
    downloadMessageMedia,
    downloadQuotedMedia,
    mediaDownloadEnvelope,
};
