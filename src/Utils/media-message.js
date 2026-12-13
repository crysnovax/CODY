'use strict';

// Keep message-type compatibility in one place. Add future WhatsApp media
// wrappers here instead of teaching every command their serialized shape.
const MESSAGE_MEDIA_KEYS = Object.freeze({
    imageMessage: 'image',
    instantImageMessage: 'image',
    videoMessage: 'video',
    ptvMessage: 'video',
});
const SKIP_KEYS = new Set([
    'contextInfo', 'quotedMessage', 'quoted', 'externalAdReply', 'thumbnail',
    'jpegThumbnail', 'imageThumbnail', 'videoThumbnail', 'thumbnailDirectPath',
]);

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
    return null;
}

/**
 * Find the actual image/video payload in a serialized WhatsApp message or a
 * quoted-message object. We inspect content wrappers (including
 * interactiveMessage.header), but never contextInfo/quotedMessage or preview
 * thumbnails, which avoids treating somebody else's quoted media as new media.
 */
function getMessageMedia(value, requestedKind, seen = new WeakSet()) {
    if (requestedKind && !['image', 'video'].includes(requestedKind)) return null;

    function visit(node, parentKey = '', depth = 0) {
        if (!node || typeof node !== 'object' || Buffer.isBuffer(node) || depth > 24 || seen.has(node)) return null;
        seen.add(node);

        for (const [key, child] of Object.entries(node)) {
            if (SKIP_KEYS.has(key) || !child || typeof child !== 'object') continue;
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

        // Some parsers expose only the media MIME on the quoted object rather
        // than the original imageMessage/videoMessage key.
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

function isImageMessage(value) { return Boolean(getMessageMedia(value, 'image')); }
function isVideoMessage(value) { return Boolean(getMessageMedia(value, 'video')); }

// Legacy commands expect m.quoted.mtype to name the underlying media message
// and call quoted.download(). Present a compatible view only when the quoted
// type is a wrapper; keep the original object and serialized envelope intact.
function normalizeQuotedMedia(target, sock) {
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
            value: () => downloadMessageMedia(sock, target, descriptor),
            enumerable: true,
            configurable: true,
        },
    });
    return normalized;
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

/** Download media from a quoted-parser object or a full WebMessageInfo. */
async function downloadMessageMedia(sock, target, descriptor = getMessageMedia(target)) {
    if (!descriptor) throw new Error('No supported image or video payload found');

    // Prefer the parser's method when present; it may know how to recover its
    // underlying WebMessageInfo and refresh expired media URLs.
    if (typeof target?.download === 'function') {
        try {
            const buffer = await target.download();
            if (buffer?.length) return Buffer.from(buffer);
        } catch {}
    }

    const envelope = target?.fakeObj?.message
        ? target.fakeObj
        : (target?.message && target?.key ? target : null);
    if (typeof sock?.downloadMediaMessage === 'function' && envelope) {
        try {
            const buffer = await sock.downloadMediaMessage(envelope, 'buffer');
            if (buffer?.length) return Buffer.from(buffer);
        } catch {}
    }

    // plogme exposes the same transport helpers used by the view-once command.
    try {
        const { downloadMediaMessage, downloadContentFromMessage } = require('plogme');
        if (typeof downloadMediaMessage === 'function' && envelope) {
            const buffer = await downloadMediaMessage(envelope, 'buffer', undefined, {
                logger: console,
                reuploadRequest: typeof sock?.updateMediaMessage === 'function'
                    ? message => sock.updateMediaMessage(message)
                    : undefined,
            });
            if (buffer?.length) return Buffer.from(buffer);
        }
        if (typeof downloadContentFromMessage === 'function') {
            const protocolType = descriptor.messageType === 'documentMessage'
                ? 'document'
                : descriptor.kind;
            return await streamToBuffer(await downloadContentFromMessage(descriptor.media, protocolType));
        }
    } catch (error) {
        throw new Error(`Unable to download ${descriptor.kind} media: ${error.message || error}`);
    }

    throw new Error(`No media downloader is available for ${descriptor.kind} media`);
}

module.exports = {
    MESSAGE_MEDIA_KEYS,
    mediaKindFromMime,
    getMessageMedia,
    isImageMessage,
    isVideoMessage,
    normalizeQuotedMedia,
    normalizeQuotedMediaMessage,
    downloadMessageMedia,
};
