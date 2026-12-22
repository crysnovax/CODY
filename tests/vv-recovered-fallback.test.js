'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { bindMessageCache } = require('../src/Plugin/messageCache');

const originalLoad = Module._load;
let downloadedEnvelope;
let reuploadCallback;
let mediaDownloadError = null;

Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'gitplog') {
        return {
            downloadContentFromMessage: async function* () {
                yield Buffer.from('direct-path-fallback');
            },
            downloadMediaMessage: async (envelope, type, options, context) => {
                downloadedEnvelope = envelope;
                assert.equal(type, 'buffer');
                reuploadCallback = context?.reuploadRequest;
                if (reuploadCallback) await reuploadCallback(envelope);
                if (mediaDownloadError) throw new Error(mediaDownloadError);
                return Buffer.from('fallback-view-once-bytes');
            },
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[require.resolve('../src/Commands/Converter/view-once')];
const vv = require('../src/Commands/Converter/view-once');
Module._load = originalLoad;

test('vv falls back to full-envelope downloader when recovered quote download throws', async () => {
    mediaDownloadError = null;
    const sent = [];
    const chat = '120363409335395422@g.us';
    const id = 'AC3D661C6A690538B532805A60C62ADA';
    const media = {
        mimetype: 'image/jpeg',
        url: 'https://media.example/view-once',
        directPath: '/v/t62.7118-24/view-once',
        mediaKey: Buffer.alloc(32, 7),
        viewOnce: true,
    };
    const envelope = {
        key: { remoteJid: chat, id, fromMe: false, participant: '176734297129201@lid' },
        message: { imageMessage: media },
    };
    const recovered = {
        ...envelope,
        fakeObj: envelope,
        download: async () => { throw new Error('recovered download failed'); },
    };
    const sock = {
        sendMessage: async (...args) => { sent.push(args); },
        ev: { on() {} },
        updateMediaMessage: async message => message,
    };
    const message = {
        body: '.vv',
        chat,
        sender: 'bot@s.whatsapp.net',
        key: { remoteJid: chat, id: 'command-id' },
        quoted: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
        getQuotedMessage: async () => recovered,
    };

    await vv.execute(sock, message, {
        args: [],
        prefix: '.',
        reply: async text => { throw new Error(text); },
    });

    assert.equal(downloadedEnvelope, envelope);
    assert.equal(typeof reuploadCallback, 'function');
    assert.equal(sent[0][1].image.toString(), 'fallback-view-once-bytes');
});

test('vv requests a missing view-once envelope from the linked phone before reporting failure', async () => {
    mediaDownloadError = null;
    const sent = [];
    const chat = '120363409335395422@g.us';
    const id = 'VV-PLACEHOLDER-RESEND-1';
    const sparse = {
        key: { remoteJid: chat, id, fromMe: false, participant: '176734297129201@lid' },
        message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
    };
    const full = {
        key: sparse.key,
        message: { imageMessage: {
            mimetype: 'image/jpeg', viewOnce: true,
            url: 'https://media.example/resend',
            directPath: '/v/t62.7118-24/resend',
            mediaKey: Buffer.alloc(32, 14),
        } },
    };
    const store = { messages: new Map([[`${chat}:${id}`, { message: sparse, timestamp: Date.now() }]]) };
    const ev = new EventEmitter();
    const unbindCache = bindMessageCache(store, ev);
    const previousGlobalStore = global.__codyMessageStore;
    global.__codyMessageStore = store;
    const sock = {
        store,
        ev,
        sendMessage: async (...args) => { sent.push(args); },
        updateMediaMessage: async message => message,
        requestPlaceholderResend: async resendKey => {
            assert.equal(resendKey.remoteJid, chat);
            assert.equal(resendKey.id, id);
            setImmediate(() => ev.emit('messages.upsert', { messages: [full], type: 'notify' }));
            return 'placeholder-resend-request-id';
        },
    };
    const message = {
        body: '.vv',
        chat,
        sender: 'bot@s.whatsapp.net',
        key: { remoteJid: chat, id: 'vv-command-resend' },
        quoted: { ...sparse.message.imageMessage, key: sparse.key, id, chat },
        getQuotedMessage: async () => ({ ...sparse, fakeObj: sparse }),
    };

    try {
        await vv.execute(sock, message, {
            args: [],
            prefix: '.',
            reply: async text => { throw new Error(text); },
        });
        assert.equal(downloadedEnvelope.message.imageMessage.directPath, '/v/t62.7118-24/resend');
        assert.equal(sent[0][1].image.toString(), 'fallback-view-once-bytes');
    } finally {
        unbindCache();
        if (previousGlobalStore === undefined) delete global.__codyMessageStore;
        else global.__codyMessageStore = previousGlobalStore;
    }
});

test('AutoVV defaults to OFF for a chat and globally without explicit overrides', async () => {
    const replies = [];
    await vv.execute({ sendMessage: async () => {} }, {
        body: '.autovv status',
        chat: 'auto-vv-default-status@g.us',
        sender: 'owner@s.whatsapp.net',
    }, {
        args: ['status'],
        prefix: '.',
        reply: async text => { replies.push(text); },
    });

    assert.match(replies[0], /AutoVV is OFF/);
    assert.match(replies[0], /All PMs\/groups: OFF/);
    assert.equal(vv.isAutoVVEnabled('auto-vv-default-status@g.us'), false);
    assert.equal(vv.getAutoVVAll(), false);
});

test('AutoVV recovers a richer original envelope from Store and sends it to the sender DM', async () => {
    mediaDownloadError = null;
    const sent = [];
    const loads = [];
    const chat = '120363409335395422@g.us';
    const sender = '2349122083563@s.whatsapp.net';
    const id = 'AUTOVV-STORE-RECOVERY-1';
    const original = {
        key: { remoteJid: chat, id, fromMe: false, participant: '176734297129201@lid' },
        message: { imageMessage: {
            mimetype: 'image/jpeg',
            viewOnce: true,
            url: 'https://media.example/autovv',
            directPath: '/v/t62.7118-24/autovv',
            mediaKey: Buffer.alloc(32, 11),
        } },
    };
    const sparse = {
        key: original.key,
        message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
    };
    const store = {
        async loadMessage(jid, messageId) {
            loads.push([jid, messageId]);
            return sparse;
        },
        messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]),
    };
    const sock = {
        sendMessage: async (...args) => { sent.push(args); },
        updateMediaMessage: async message => message,
    };
    const m = {
        chat,
        sender,
        key: { ...sparse.key },
        message: sparse.message,
        msg: sparse.message.imageMessage,
    };

    vv.setAutoVV(chat, true);
    const handled = await vv.handleAutoVV(sock, m, sparse, store);
    vv.setAutoVV(chat, false);

    assert.equal(handled, true);
    assert.deepEqual(loads, [[chat, id]]);
    assert.equal(downloadedEnvelope, original);
    assert.equal(sent[0][0], sender);
    assert.equal(sent[0][1].image.toString(), 'fallback-view-once-bytes');
});

test('vv replies with the underlying media download error', async () => {
    mediaDownloadError = 'No valid media URL or directPath present in message';
    const replies = [];
    const chat = '120363409335395422@g.us';
    const id = 'AC3D661C6A690538B532805A60C62ADA';
    const envelope = {
        key: { remoteJid: chat, id, fromMe: false, participant: '176734297129201@lid' },
        message: { imageMessage: {
            mimetype: 'image/jpeg',
            viewOnce: true,
            url: 'https://media.example/view-once',
            directPath: '/v/t62.7118-24/view-once',
            mediaKey: Buffer.alloc(32, 7),
        } },
    };
    const recovered = {
        ...envelope,
        fakeObj: envelope,
        download: async () => { throw new Error('recovered download failed'); },
    };
    const sock = {
        sendMessage: async () => {},
        ev: { on() {} },
        updateMediaMessage: async message => message,
    };
    const message = {
        body: '.vv',
        chat,
        sender: 'bot@s.whatsapp.net',
        key: { remoteJid: chat, id: 'command-error' },
        quoted: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
        getQuotedMessage: async () => recovered,
    };

    await vv.execute(sock, message, {
        args: [],
        prefix: '.',
        reply: async text => { replies.push(text); },
    });

    assert.match(replies[0], /Reason: No valid media URL or directPath present in message/);
    assert.doesNotMatch(replies[0], /Error unlocking view-once\.\n╰/);
    mediaDownloadError = null;
});
