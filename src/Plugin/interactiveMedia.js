'use strict';

// Send an image or video as the native interactiveMessage payload.
// Text sits in header.title, body.text and footer.text. The media is
// uploaded first, then placed in header.imageMessage/videoMessage.
// Falls back to a plain sendMessage when relay is unavailable.

function buildFallbackPayload({ type, media, mimetype, fallbackCaption, fallbackExtra }) {
    return {
        [type]: media,
        ...(mimetype ? { mimetype } : {}),
        ...(fallbackCaption ? { caption: fallbackCaption } : {}),
        ...(fallbackExtra && typeof fallbackExtra === 'object' ? fallbackExtra : {}),
    };
}

async function sendInteractiveMedia(sock, jid, options = {}) {
    const { type, media, mimetype, title, body, footer, quoted, fallbackCaption, fallbackExtra } = options;
    if (!jid) throw new Error('Interactive media requires a target JID.');
    if (type !== 'image' && type !== 'video') {
        throw new Error('Interactive media supports image and video only.');
    }
    if (media == null) throw new Error('Interactive media requires media data.');

    const fallback = () => {
        if (typeof sock?.sendMessage !== 'function') {
            throw new Error('This build cannot send interactive media.');
        }
        const payload = buildFallbackPayload({ type, media, mimetype, fallbackCaption, fallbackExtra });
        return sock.sendMessage(jid, payload, quoted ? { quoted } : undefined);
    };

    try {
        if (typeof sock?.relayMessage !== 'function') {
            throw new Error('relayMessage is not available.');
        }

        const plogme = require('gitplog');
        const generateWAMessageContent = plogme?.generateWAMessageContent;
        const generateWAMessageFromContent = plogme?.generateWAMessageFromContent;
        if (typeof generateWAMessageContent !== 'function') {
            throw new Error('generateWAMessageContent is not available.');
        }

        const uploaded = await generateWAMessageContent(
            { [type]: media, ...(mimetype ? { mimetype } : {}) },
            { logger: sock.logger, upload: sock.waUploadToServer }
        );
        const mediaField = `${type}Message`;
        const mediaMessage = uploaded?.[mediaField];
        if (!mediaMessage) throw new Error('Media upload did not return a media message.');

        const titleText = String(title || '').trim();
        const bodyText = String(body || '').trim();
        const footerText = String(footer || '').trim();
        const interactiveMessage = {
            header: {
                ...(titleText ? { title: titleText } : {}),
                hasMediaAttachment: true,
                [mediaField]: mediaMessage,
            },
            ...(bodyText ? { body: { text: bodyText } } : {}),
            ...(footerText ? { footer: { text: footerText } } : {}),
            nativeFlowMessage: { buttons: [] },
        };

        const content = { interactiveMessage };
        const wrapped = typeof generateWAMessageFromContent === 'function'
            ? generateWAMessageFromContent(jid, content, {
                userJid: sock.user?.id,
                ...(quoted ? { quoted } : {}),
            })
            : { key: {}, message: content };
        const relayContent = wrapped?.message || content;
        await sock.relayMessage(jid, relayContent, {
            ...(wrapped?.key?.id ? { messageId: wrapped.key.id } : {}),
        });
        return wrapped;
    } catch (error) {
        console.warn('[INTERACTIVE MEDIA FALLBACK]', error?.message || error);
        return fallback();
    }
}

module.exports = { sendInteractiveMedia };
