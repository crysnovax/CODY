/**
 * Normalize WhatsApp/plogme edit notifications.
 *
 * plogme 2.0.5 processes a human edit into messages.update as:
 *   update.message.editedMessage.message
 * Older/raw events may still expose:
 *   message.protocolMessage.editedMessage
 * or the equivalent bot-forwarded wrapper.
 */

const EDITED_MESSAGE_PATHS = [
    ['protocolMessage', 'editedMessage'],
    ['editedMessage', 'message'],
    ['editedMessage'],
    ['message', 'protocolMessage', 'editedMessage'],
    ['message', 'editedMessage', 'message'],
    ['message', 'editedMessage'],
    ['botForwardedMessage', 'message', 'protocolMessage', 'editedMessage'],
    ['message', 'botForwardedMessage', 'message', 'protocolMessage', 'editedMessage'],
    ['message', 'botForwardedMessage', 'message', 'editedMessage', 'message']
];

const readPath = (value, path) => path.reduce((node, key) => node?.[key], value);

function mergeEditAuthorKey(editKey, originalKey) {
    if (!editKey || !originalKey) return editKey || originalKey || {};
    const sameTarget = (!editKey.remoteJid || !originalKey.remoteJid || editKey.remoteJid === originalKey.remoteJid)
        && (!editKey.id || !originalKey.id || editKey.id === originalKey.id);
    if (!sameTarget) return editKey;

    // The cached original key is authoritative for participant/fromMe. The
    // edit transport envelope may be bot-authored even when a group member
    // performed the edit, which makes moderation mention/delete the bot.
    return {
        ...editKey,
        ...originalKey,
        remoteJid: editKey.remoteJid || originalKey.remoteJid,
        id: editKey.id || originalKey.id
    };
}

function extractEditedMessage(value) {
    for (const path of EDITED_MESSAGE_PATHS) {
        const candidate = readPath(value, path);
        if (candidate && typeof candidate === 'object') {
            return candidate;
        }
    }
    return null;
}

function normalizeEditUpdate(entry) {
    const update = entry?.update || {};
    const editedMessage = extractEditedMessage(update) || extractEditedMessage(entry?.message);
    if (!editedMessage) return entry;

    // Keep the chat and author from the outer (receiving-side) message key.
    // A human edit's protocol key is built on the editor's device, so its
    // remoteJid/fromMe describe the sender's view of the chat. In a private
    // chat that remoteJid is the bot's own JID, which would route the edited
    // command into self-chat instead of the real conversation. Only the
    // target message id is safe to take from the protocol/nested key.
    const protocol = update?.protocolMessage || update?.message?.protocolMessage || entry?.message?.protocolMessage;
    const protocolKey = protocol?.key || {};
    const outerKey = entry?.key;
    const updateKey = update?.key;
    let targetKey;
    if (!outerKey && !protocolKey.id) {
        targetKey = updateKey || {};
    } else if (!updateKey && !protocolKey.id) {
        targetKey = outerKey || {};
    } else {
        const targetId = protocolKey.id || updateKey?.id || outerKey?.id;
        targetKey = {
            ...(protocolKey.remoteJid ? { remoteJid: protocolKey.remoteJid } : {}),
            ...(updateKey || {}),
            ...(outerKey || {}),
            ...(targetId ? { id: targetId } : {})
        };
    }
    return {
        ...entry,
        key: targetKey,
        // antiedit consumes the edited payload from entry.message.editedMessage.
        // Keep that compatibility envelope while also exposing the direct
        // message under update.message for newer consumers.
        message: { ...(entry?.message || {}), editedMessage },
        update: {
            ...update,
            ...targetKey,
            message: editedMessage
        }
    };
}

function normalizeEditUpdates(updates) {
    return (Array.isArray(updates) ? updates : []).map(normalizeEditUpdate);
}

module.exports = {
    EDITED_MESSAGE_PATHS,
    extractEditedMessage,
    mergeEditAuthorKey,
    normalizeEditUpdate,
    normalizeEditUpdates
};
