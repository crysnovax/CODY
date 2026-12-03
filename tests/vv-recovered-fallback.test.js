'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
let downloadedEnvelope;
let reuploadCallback;
let mediaDownloadError = null;

Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'plogme') {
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
