'use strict';

const { getVar, setVar } = require('./configManager');

const MODE_KEY = 'MEDIA_CLIENT_MODE';
const GATE_INSTALLED = Symbol.for('cody.clientModeSendGate');

function normalizeMode(value) {
    return String(value || '').trim().toLowerCase() === 'ios' ? 'ios' : 'android';
}

function getClientMode() {
    return normalizeMode(getVar(MODE_KEY, 'android'));
}

function setClientMode(mode) {
    const next = normalizeMode(mode);
    setVar(MODE_KEY, next);
    return next;
}

function isIOSMode() {
    return getClientMode() === 'ios';
}

function mediaCaption(content) {
    const title = typeof content?.title === 'string' ? content.title.trim() : '';
    const body = typeof content?.body === 'string' ? content.body.trim() : '';
    return [title, body].filter(Boolean).join('\n');
}

// Convert a contact-card payload into the ordinary media payload that
// iOS clients can display. Returns null when nothing plain can be built.
// Text-only contact cards are NOT converted: iOS mode must not change text
// cards. Only image/video contact cards are rewritten.
function toPlainContent(content) {
    if (!content || typeof content !== 'object') return null;
    const caption = mediaCaption(content);
    if (content.image) {
        return {
            image: content.image,
            ...(content.mimetype ? { mimetype: content.mimetype } : {}),
            ...(caption ? { caption } : {}),
        };
    }
    if (content.video) {
        return {
            video: content.video,
            ...(content.mimetype ? { mimetype: content.mimetype } : {}),
            ...(content.gifPlayback ? { gifPlayback: true } : {}),
            ...(caption ? { caption } : {}),
        };
    }
    return null;
}

function isMediaContactCard(content) {
    return Boolean(content && typeof content === 'object' && (content.image || content.video));
}

function installClientModeSendGate(sock) {
    if (!sock || typeof sock.sendInteractiveContactCard !== 'function' || sock[GATE_INSTALLED]) return false;
    const original = sock.sendInteractiveContactCard.bind(sock);
    sock.sendInteractiveContactCard = async (jid, content, options) => {
        if (isIOSMode() && isMediaContactCard(content)) {
            const plain = toPlainContent(content);
            if (plain) return sock.sendMessage(jid, plain, options);
        }
        return original(jid, content, options);
    };
    Object.defineProperty(sock, GATE_INSTALLED, { value: true });
    return true;
}

module.exports = {
    MODE_KEY,
    getClientMode,
    setClientMode,
    isIOSMode,
    isMediaContactCard,
    toPlainContent,
    installClientModeSendGate,
};
