'use strict';

const { getBestMessage, findBestMessagesById, mediaPayloadScore, unwrapStoredMessage } = require('./messageCache');

function candidateKeys(remoteJids, id) {
    return [...new Set((remoteJids || []).filter(Boolean).map(jid => `${jid}:${id}`))];
}

/**
 * Recover the richest complete WebMessageInfo for a quoted message.
 * WhatsApp can expose a LID participant and a stripped inner message while
 * the local store retains the original envelope under the chat JID + stanza ID.
 */
async function recoverMessageByKey({ store, sock, remoteJids = [], id }) {
    if (!id) return null;

    const candidates = [];
    const seen = new Set();
    const add = value => {
        const envelope = unwrapStoredMessage(value);
        if (!envelope?.key?.id || !envelope?.message) return;
        const identity = envelope;
        if (seen.has(identity)) return;
        seen.add(identity);
        candidates.push(envelope);
    };

    for (const jid of [...new Set(remoteJids.filter(Boolean))]) {
        try { add(getBestMessage(store, jid, id)); } catch {}
        if (typeof store?.loadMessage === 'function') {
            try { add(await store.loadMessage(jid, id, sock)); } catch {}
        }
        if (typeof store?.messages?.get === 'function') {
            try { add(store.messages.get(`${jid}:${id}`)); } catch {}
        }
        if (typeof sock?.loadMessage === 'function') {
            try { add(await sock.loadMessage(jid, id)); } catch {}
        }
    }

    // Some stores normalize group/LID JIDs differently. The message ID is
    // unique enough within the short-lived in-memory cache, so inspect entries
    // with the same stanza ID before giving up.
    if (typeof store?.messages?.entries === 'function') {
        try {
            for (const [key, value] of store.messages.entries()) {
                if (String(key).endsWith(`:${id}`)) add(value);
            }
        } catch {}
    }
    try {
        for (const value of findBestMessagesById(store, id)) add(value);
    } catch {}

    // Object-keyed stores may nest a per-chat map instead of a flat Map.
    // Status messages are commonly stored under status@broadcast or the
    // author JID, so a suffix search catches both shapes.
    const messageStore = store?.messages;
    if (messageStore && typeof messageStore === 'object' && typeof messageStore.entries !== 'function') {
        try {
            for (const [key, value] of Object.entries(messageStore)) {
                if (String(key).endsWith(`:${id}`)) {
                    add(value);
                    continue;
                }
                if (typeof value?.get === 'function') {
                    try { add(value.get(id)); } catch {}
                }
                if (typeof value?.entries === 'function') {
                    try {
                        for (const [entryKey, entryValue] of value.entries()) {
                            if (String(entryKey).endsWith(`:${id}`) || String(entryKey) === String(id)) add(entryValue);
                        }
                    } catch {}
                }
            }
        } catch {}
    }

    candidates.sort((a, b) => mediaPayloadScore(b) - mediaPayloadScore(a));
    return candidates[0] || null;
}

module.exports = { candidateKeys, recoverMessageByKey };
