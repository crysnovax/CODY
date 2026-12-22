'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { makeInMemoryStore } = require('gitplog');
const { bindMessageCache, mediaPayloadScore, storeBestMessage } = require('../src/Plugin/messageCache');
const { recoverMessageByKey } = require('../src/Plugin/messageRecovery');

test('a sparse view-once update does not replace the cached full media envelope', () => {
    const chat = 'chat@g.us';
    const id = 'view-once-cache-key';
    const full = {
        key: { remoteJid: chat, id },
        message: {
            imageMessage: {
                mimetype: 'image/jpeg',
                url: 'https://media.example/image',
                directPath: '/media/image',
                mediaKey: Buffer.alloc(32, 9),
                viewOnce: true,
            },
        },
    };
    const sparse = {
        key: { remoteJid: chat, id },
        message: { imageMessage: { viewOnce: true } },
    };
    const messages = new Map();
    const store = { messages };

    assert.equal(storeBestMessage(store, full), true);
    assert.ok(mediaPayloadScore(full) > mediaPayloadScore(sparse));
    assert.equal(storeBestMessage(store, sparse), false);
    assert.deepEqual(messages.get(`${chat}:${id}`).message, full);
});

test('a newer full media envelope may replace an older cached envelope', () => {
    const chat = 'chat@g.us';
    const id = 'view-once-cache-upgrade';
    const sparse = { key: { remoteJid: chat, id }, message: { videoMessage: { viewOnce: true } } };
    const full = {
        key: { remoteJid: chat, id },
        message: { videoMessage: { mimetype: 'video/mp4', mediaKey: Buffer.alloc(32, 3), directPath: '/video' } },
    };
    const messages = new Map([[`${chat}:${id}`, { message: sparse, timestamp: 1 }]]);
    const store = { messages };

    assert.equal(storeBestMessage(store, full, 2), true);
    assert.equal(messages.get(`${chat}:${id}`).message, full);
    assert.equal(messages.get(`${chat}:${id}`).timestamp, 2);
});

test('Baileys Store preserves a rich view-once envelope after a sparse message update', async () => {
    const chat = '120363000000000000@g.us';
    const id = 'view-once-baileys-store-rich-then-sparse';
    const ev = new EventEmitter();
    const store = makeInMemoryStore();
    store.bind(ev);
    const unbindCache = bindMessageCache(store, ev);
    const rich = {
        key: { remoteJid: chat, id, fromMe: false, participant: '123456789@s.whatsapp.net' },
        message: {
            imageMessage: {
                mimetype: 'image/jpeg',
                viewOnce: true,
                url: 'https://media.example/view-once.jpg',
                directPath: '/v/t62.7118-24/view-once',
                mediaKey: Buffer.alloc(32, 12),
            },
        },
    };
    const sparse = {
        imageMessage: { mimetype: 'image/jpeg', viewOnce: true },
    };

    try {
        ev.emit('messages.upsert', { messages: [rich], type: 'notify' });
        assert.equal(store.messages[chat].get(id).message.imageMessage.directPath, '/v/t62.7118-24/view-once');

        ev.emit('messages.update', [{
            key: rich.key,
            update: { message: sparse },
        }]);

        const stored = store.messages[chat].get(id);
        assert.equal(stored.message.imageMessage.directPath, '/v/t62.7118-24/view-once');
        assert.deepEqual(stored.message.imageMessage.mediaKey, Buffer.alloc(32, 12));
        assert.deepEqual(await recoverMessageByKey({ store, remoteJids: [chat], id }), rich);
    } finally {
        unbindCache();
    }
});
