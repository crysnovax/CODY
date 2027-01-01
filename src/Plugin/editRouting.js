/**
 * Helpers for routing a human edit through the full message pipeline.
 *
 * An edit is treated as a fresh logical message, but it keeps the target
 * message key for quoting, deletion, and replies.
 */

const DEFAULT_EDIT_MARKER = '\u200E';

function createEditRouteId(key, sequence) {
    return `${key?.id || 'edit'}:edit:${sequence}`;
}

function shouldRouteEditedMessage(key, edited, marker = DEFAULT_EDIT_MARKER) {
    if (!key?.remoteJid || key.remoteJid === 'status@broadcast') return false;
    // Edits that are clearly CODY's own rich output must not loop back as
    // commands or AI prompts. A human edit in self-chat stays routable.
    const editedText = String(edited?.conversation || edited?.extendedTextMessage?.text || '');
    if (key.fromMe && (
        editedText.includes(marker) ||
        edited?.richResponseMessage ||
        edited?.botForwardedMessage ||
        edited?.cards
    )) return false;
    return true;
}

function buildEditedRouteEnvelope(key, edited, routeId) {
    return {
        key: { ...key },
        message: edited,
        __rawMessage: edited,
        __codyEditRouted: true,
        __codyEditRouteId: routeId
    };
}

function stableEditSignature(value, seen = new WeakSet()) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Buffer.isBuffer(value)) return `Buffer(${value.toString('base64')})`;
    if (seen.has(value)) return '"[Circular]"';
    seen.add(value);
    if (Array.isArray(value)) {
        return '[' + value.map(item => stableEditSignature(item, seen)).join(',') + ']';
    }
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stableEditSignature(value[key], seen)).join(',') + '}';
}

function createEditSignature(key, edited) {
    let content = '';
    try {
        content = stableEditSignature(edited);
    } catch {
        content = String(edited || '');
    }
    return `${key?.remoteJid || ''}:${key?.id || ''}:${content}`;
}

module.exports = {
    DEFAULT_EDIT_MARKER,
    createEditRouteId,
    shouldRouteEditedMessage,
    buildEditedRouteEnvelope,
    createEditSignature
};
