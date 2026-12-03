'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { makeInMemoryStore } = require('plogme');
const command = require('../src/Commands/Owner/store');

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
