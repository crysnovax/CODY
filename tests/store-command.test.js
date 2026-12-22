'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { makeInMemoryStore } = require('gitplog');
const command = require('../src/Commands/Owner/store');
const { bindMessageCache } = require('../src/Plugin/messageCache');

test('.store sends a detailed current-chat media inventory to the owner DM with secrets redacted', async () => {
    const chat = '120363000000000000@g.us';
    const otherChat = '120363999999999999@g.us';
    const owner = '2348000000000@s.whatsapp.net';
    const ev = new EventEmitter();
    const store = makeInMemoryStore();
    store.bind(ev);
    ev.emit('messages.upsert', {
        type: 'notify',
        messages: [
            {
                key: { remoteJid: chat, id: 'STORE-IMAGE-1', fromMe: false, participant: '2348111111111@s.whatsapp.net' },
                messageTimestamp: 1764780000,
                message: {
                    viewOnceMessageV2: { message: { imageMessage: {
                        mimetype: 'image/jpeg',
                        viewOnce: true,
                        url: 'https://media.example/image.jpg?token=private-token',
                        directPath: '/media/view-once/image',
                        mediaKey: Buffer.alloc(32, 29),
                        fileLength: 12345,
                        caption: 'diagnostic sample',
                    } } },
                },
            },
            {
                key: { remoteJid: chat, id: 'STORE-VIDEO-2', fromMe: false, participant: '2348222222222@s.whatsapp.net' },
                message: { videoMessage: { mimetype: 'video/mp4', directPath: '/media/video', fileLength: 9876 } },
            },
            {
                key: { remoteJid: chat, id: 'STORE-TEXT-3', fromMe: false, participant: '2348333333333@s.whatsapp.net' },
                message: { extendedTextMessage: { text: 'ordinary text', contextInfo: {
                    quotedMessage: { imageMessage: { url: 'https://media.example/quoted.jpg', mimetype: 'image/jpeg' } },
                } } },
            },
            {
                key: { remoteJid: chat, id: 'STORE-STUB-4', fromMe: false, participant: '2348444444444@s.whatsapp.net' },
                messageTimestamp: 1764780004,
                messageStubType: 7,
                messageStubParameters: ['redacted participant'],
                message: { protocolMessage: { type: 0 } },
            },
            {
                key: { remoteJid: otherChat, id: 'OTHER-CHAT-IMAGE', fromMe: false },
                message: { imageMessage: { mimetype: 'image/jpeg', directPath: '/private/other-chat' } },
            },
        ],
    });

    const sent = [];
    const replies = [];
    const sock = { sendMessage: async (...args) => { sent.push(args); } };
    await command.execute(sock, { chat, sender: owner, isGroup: true, key: { remoteJid: chat } }, {
        store,
        reply: async text => { replies.push(text); },
    });

    assert.equal(command.ownerOnly, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], owner);
    const report = sent[0][1].text;
    assert.match(report, /STORE-IMAGE-1/);
    assert.match(report, /STORE-VIDEO-2/);
    assert.match(report, /imageMessage/);
    assert.match(report, /videoMessage/);
    assert.match(report, /viewOnce: true/);
    assert.match(report, /STORE-TEXT-3/);
    assert.match(report, /STORE-STUB-4/);
    assert.match(report, /messageStubType: 7/);
    assert.match(report, /messageStubParameters: 1 item\(s\)/);
    assert.match(report, /nestedMessageKeys: protocolMessage/);
    assert.match(report, /directPath: \/media\/view-once\/image/);
    assert.match(report, /fileLength: 12345/);
    assert.match(report, /mediaKey: <redacted, 32 bytes, sha256:[a-f0-9]{12}>/);
    assert.match(report, /\?\[query\/fragment redacted\]/);
    assert.doesNotMatch(report, /private-token/);
    assert.doesNotMatch(report, /OTHER-CHAT-IMAGE/);
    assert.doesNotMatch(report, /quoted\.jpg/);
    assert.equal(report.includes(Buffer.alloc(32, 29).toString('base64')), false);
    assert.match(replies[0], /Sent 2 media item\(s\)/);
});

test('.store can inventory the flat CODY Map-backed Store shape', async () => {
    const chat = 'flat-store@g.us';
    const store = {
        messages: new Map([[`${chat}:FLAT-1`, {
            message: {
                key: { remoteJid: chat, id: 'FLAT-1', fromMe: false },
                message: { documentMessage: { mimetype: 'application/pdf', fileName: 'report.pdf' } },
            },
            timestamp: Date.now(),
        }]]),
    };
    const sent = [];
    const sock = { sendMessage: async (...args) => { sent.push(args); } };
    await command.execute(sock, { chat, sender: 'owner@s.whatsapp.net' }, {
        store,
        reply: async () => {},
    });

    assert.match(sent[0][1].text, /FLAT-1/);
    assert.match(sent[0][1].text, /documentMessage/);
    assert.match(sent[0][1].text, /fileName: report\.pdf/);
});

test('.store includes a short-lived deleted view-once snapshot after Baileys removes the active record', async () => {
    const chat = '120363000000000000@g.us';
    const id = 'STORE-DELETED-VIEW-ONCE';
    const ev = new EventEmitter();
    const store = makeInMemoryStore();
    store.bind(ev);
    const unbindCache = bindMessageCache(store, ev);
    const envelope = {
        key: { remoteJid: chat, id, fromMe: false, participant: '2348999999999@s.whatsapp.net' },
        message: {
            viewOnceMessageV2: { message: { imageMessage: {
                mimetype: 'image/jpeg', viewOnce: true,
                directPath: '/media/deleted-view-once', mediaKey: Buffer.alloc(32, 8),
            } } },
        },
    };
    try {
        ev.emit('messages.upsert', { type: 'notify', messages: [envelope] });
        ev.emit('messages.delete', { keys: [envelope.key] });
        assert.equal(store.messages[chat].get(id), undefined);

        const report = await command._inspectStore({ store, chat });
        const text = report.chunks.join('\n');
        assert.equal(report.messagesScanned, 0);
        assert.equal(report.deletedSnapshots, 1);
        assert.equal(report.mediaCount, 1);
        assert.match(text, /recently deleted snapshot \(messages\.delete\)/);
        assert.match(text, /STORE-DELETED-VIEW-ONCE/);
        assert.match(text, /viewOnce: true/);
        assert.match(text, /directPath: \/media\/deleted-view-once/);
        assert.match(text, /15 minutes/);
    } finally {
        unbindCache();
    }
});
