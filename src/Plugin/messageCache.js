'use strict';

const { isViewOnce } = require('./viewOnce');

const MEDIA_FIELDS = new Set([
    'url',
    'directPath',
    'mediaKey',
    'fileSha256',
    'fileEncSha256',
    'fileLength',
    'mimetype',
    'mediaKeyTimestamp',
    'scansSidecar',
    'midQualityFileSha256',
]);

const MAX_CACHED_MESSAGES = 5000;
const CACHE_TTL_MS = 60 * 60 * 1000;
const DELETED_VIEW_ONCE_TTL_MS = 15 * 60 * 1000;
const MAX_DELETED_VIEW_ONCE_MESSAGES = 250;
const bestMessagesByStore = new WeakMap();
const deletedViewOnceByStore = new WeakMap();

function unwrapStoredMessage(record) {
    let current = record;
    const seen = new Set();
    while (current && typeof current === 'object' && !current.key && current.message && !seen.has(current)) {
        seen.add(current);
        current = current.message;
    }
    return current;
}

function cloneSnapshot(value, seen = new Map()) {
    if (!value || typeof value !== 'object') return value;
    if (Buffer.isBuffer(value)) return Buffer.from(value);
    if (value instanceof Uint8Array) return new value.constructor(value);
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (seen.has(value)) return seen.get(value);
    if (Array.isArray(value)) {
        const copy = [];
        seen.set(value, copy);
        for (const child of value) copy.push(cloneSnapshot(child, seen));
        return copy;
    }
    const copy = Object.create(Object.getPrototypeOf(value));
    seen.set(value, copy);
    for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor && Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
            descriptor.value = cloneSnapshot(descriptor.value, seen);
        }
        try { Object.defineProperty(copy, key, descriptor); } catch {}
    }
    return copy;
}

function mediaPayloadScore(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return 0;
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return 0;
    seen.add(value);

    let score = 0;
    for (const [key, child] of Object.entries(value)) {
        if (MEDIA_FIELDS.has(key) && child !== undefined && child !== null) {
            const size = child?.byteLength || child?.length || 0;
            score += key === 'mediaKey' || key.endsWith('Sha256') ? (size ? 4 : 1) : 1;
        }
        score += mediaPayloadScore(child, seen);
    }
    return score;
}

function cacheKey(remoteJid, id) {
    return `${remoteJid}:${id}`;
}

function getSidecar(store, create = false) {
    if (!store || (typeof store !== 'object' && typeof store !== 'function')) return null;
    let cache = bestMessagesByStore.get(store);
    if (!cache && create) {
        cache = new Map();
        bestMessagesByStore.set(store, cache);
    }
    return cache || null;
}

function rememberDeletedViewOnce(store, remoteJid, id, reason) {
    const message = getBestMessage(store, remoteJid, id);
    if (!message || !isViewOnce(message)) return false;
    let cache = deletedViewOnceByStore.get(store);
    if (!cache) {
        cache = new Map();
        deletedViewOnceByStore.set(store, cache);
    }
    const key = cacheKey(remoteJid, id);
    cache.delete(key);
    cache.set(key, {
        message: cloneSnapshot(message),
        remoteJid,
        id,
        reason,
        cachedAt: Date.now(),
    });
    const cutoff = Date.now() - DELETED_VIEW_ONCE_TTL_MS;
    for (const [entryKey, entry] of cache) {
        if (entry.cachedAt < cutoff) cache.delete(entryKey);
    }
    while (cache.size > MAX_DELETED_VIEW_ONCE_MESSAGES) {
        cache.delete(cache.keys().next().value);
    }
    return true;
}

function getRecentlyDeletedViewOnceMessages(store, remoteJid) {
    const cache = deletedViewOnceByStore.get(store);
    if (!cache) return [];
    const cutoff = Date.now() - DELETED_VIEW_ONCE_TTL_MS;
    const results = [];
    for (const [key, entry] of cache) {
        if (entry.cachedAt < cutoff) {
            cache.delete(key);
            continue;
        }
        if (!remoteJid || entry.remoteJid === remoteJid) {
            results.push({
                ...entry,
                message: cloneSnapshot(entry.message),
            });
        }
    }
    return results;
}

function getNativeMessage(store, remoteJid, id) {
    const messages = store?.messages;
    const key = cacheKey(remoteJid, id);
    try {
        if (typeof messages?.get === 'function') {
            const flatRecord = messages.get(key);
            if (flatRecord) return unwrapStoredMessage(flatRecord);
        }
        const chatMessages = messages?.[remoteJid];
        if (typeof chatMessages?.get === 'function') {
            return unwrapStoredMessage(chatMessages.get(id));
        }
    } catch {}
    return null;
}

function writeNativeMessage(store, message, timestamp) {
    const remoteJid = message?.key?.remoteJid;
    const id = message?.key?.id;
    if (!remoteJid || !id) return false;
    const messages = store?.messages;
    const key = cacheKey(remoteJid, id);
    try {
        if (typeof messages?.set === 'function') {
            messages.set(key, { message, timestamp });
            return true;
        }
        const chatMessages = messages?.[remoteJid];
        if (typeof chatMessages?.upsert === 'function') {
            chatMessages.upsert(cloneSnapshot(message), 'append');
            return true;
        }
    } catch {}
    return false;
}

function rememberBest(store, remoteJid, id, message, timestamp) {
    const cache = getSidecar(store, true);
    if (!cache) return;
    const key = cacheKey(remoteJid, id);
    if (cache.has(key)) cache.delete(key);
    cache.set(key, { message: cloneSnapshot(message), timestamp, cachedAt: Date.now() });

    const cutoff = Date.now() - CACHE_TTL_MS;
    for (const [entryKey, entry] of cache) {
        if (entry.cachedAt < cutoff) cache.delete(entryKey);
    }
    while (cache.size > MAX_CACHED_MESSAGES) {
        cache.delete(cache.keys().next().value);
    }
}

function getBestMessage(store, remoteJid, id) {
    if (!remoteJid || !id) return null;
    const key = cacheKey(remoteJid, id);
    const cache = getSidecar(store);
    const entry = cache?.get(key);
    if (entry && Date.now() - entry.cachedAt <= CACHE_TTL_MS) {
        const cached = unwrapStoredMessage(entry.message);
        const native = getNativeMessage(store, remoteJid, id);
        if (!native || mediaPayloadScore(cached) >= mediaPayloadScore(native)) return cached;
    } else if (entry) {
        cache.delete(key);
    }
    return getNativeMessage(store, remoteJid, id);
}

function findBestMessagesById(store, id) {
    if (!id) return [];
    const cache = getSidecar(store);
    if (!cache) return [];
    const cutoff = Date.now() - CACHE_TTL_MS;
    const results = [];
    for (const [key, entry] of cache) {
        if (entry.cachedAt < cutoff) {
            cache.delete(key);
            continue;
        }
        if (String(key).endsWith(`:${id}`)) {
            const message = unwrapStoredMessage(entry.message);
            if (message) results.push(message);
        }
    }
    return results;
}

function clearBestMessage(store, remoteJid, id) {
    const cache = getSidecar(store);
    if (!cache) return;
    if (remoteJid && id) {
        cache.delete(cacheKey(remoteJid, id));
        return;
    }
    if (remoteJid) {
        const prefix = `${remoteJid}:`;
        for (const key of cache.keys()) {
            if (key.startsWith(prefix)) cache.delete(key);
        }
        return;
    }
    cache.clear();
}

function storeBestMessage(store, message, timestamp = Date.now()) {
    const remoteJid = message?.key?.remoteJid;
    const id = message?.key?.id;
    if (!remoteJid || !id || !store || typeof store !== 'object') return false;

    const previousMessage = getBestMessage(store, remoteJid, id);
    const incomingScore = mediaPayloadScore(message);
    const previousScore = mediaPayloadScore(previousMessage);
    if (isViewOnce(message) && isViewOnce(previousMessage) && previousScore > incomingScore) {
        rememberBest(store, remoteJid, id, previousMessage, timestamp);
        writeNativeMessage(store, previousMessage, timestamp);
        return false;
    }

    rememberBest(store, remoteJid, id, message, timestamp);
    writeNativeMessage(store, message, timestamp);
    return true;
}

function bindMessageCache(store, ev) {
    if (!store || !ev?.on) return () => {};

    const onUpsert = ({ messages = [] } = {}) => {
        for (const message of messages) storeBestMessage(store, message);
    };
    const onUpdate = updates => {
        for (const { key, update } of updates || []) {
            if (!key?.remoteJid || !key?.id || !update || !Object.hasOwn(update, 'message')) continue;
            if (update.message === null) {
                rememberDeletedViewOnce(store, key.remoteJid, key.id, 'message-null update');
                if (key.remoteJidAlt && key.remoteJidAlt !== key.remoteJid) {
                    rememberDeletedViewOnce(store, key.remoteJidAlt, key.id, 'message-null update');
                }
                clearBestMessage(store, key.remoteJid, key.id);
                if (key.remoteJidAlt && key.remoteJidAlt !== key.remoteJid) {
                    clearBestMessage(store, key.remoteJidAlt, key.id);
                }
                continue;
            }
            const updatedEnvelope = {
                key,
                message: update.message,
                ...(update.messageTimestamp ? { messageTimestamp: update.messageTimestamp } : {}),
            };
            if (isViewOnce(updatedEnvelope)) {
                storeBestMessage(store, updatedEnvelope);
            } else {
                clearBestMessage(store, key.remoteJid, key.id);
            }
        }
    };
    const onDelete = deletion => {
        if (deletion?.all) {
            clearBestMessage(store, deletion.jid);
            return;
        }
        for (const key of deletion?.keys || []) {
            const remoteJids = [...new Set([key.remoteJid, key.remoteJidAlt].filter(Boolean))];
            for (const remoteJid of remoteJids) {
                rememberDeletedViewOnce(store, remoteJid, key.id, 'messages.delete');
                clearBestMessage(store, remoteJid, key.id);
            }
        }
    };

    ev.on('messages.upsert', onUpsert);
    ev.on('messages.update', onUpdate);
    ev.on('messages.delete', onDelete);
    return () => {
        ev.off?.('messages.upsert', onUpsert);
        ev.off?.('messages.update', onUpdate);
        ev.off?.('messages.delete', onDelete);
    };
}

module.exports = {
    bindMessageCache,
    clearBestMessage,
    findBestMessagesById,
    getBestMessage,
    getRecentlyDeletedViewOnceMessages,
    mediaPayloadScore,
    storeBestMessage,
    unwrapStoredMessage,
};
