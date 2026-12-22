'use strict';

const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'gitplog') {
        return {
            downloadContentFromMessage: async function* () { yield Buffer.from('status-image'); },
            jidNormalizedUser: jid => jid,
            areJidsSameUser: (left, right) => left === right,
            getContentType: message => Object.keys(message || {})[0],
            proto: { WebMessageInfo: { fromObject: value => value } },
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};
global.prefix = '.';
const { smsg } = require('../library/serialize');
const command = require('../src/Commands/Admin/qt');
const vv = require('../src/Commands/Converter/view-once');

after(() => {
    Module._load = originalLoad;
    delete global.prefix;
});

function makeSock() {
    const sent = [];
    return { sent, async sendMessage(chat, content, options) { sent.push({ chat, content, options }); } };
}
function invocation({ quoted, store = null } = {}) {
    const sock = makeSock();
    const replies = [];
    const m = { chat: 'reply-chat@g.us', key: { id: 'request-1' }, quoted };
    return {
        sock,
        replies,
        run: () => command.execute(sock, m, { reply: text => replies.push(text), store, prefix: '.' }),
    };
}

const targetMessage = (chat, id, quotedMessage) => ({
    key: { remoteJid: chat, id },
    message: {
        extendedTextMessage: {
            text: 'outer reply text',
            contextInfo: { quotedMessage },
        },
    },
});

test('.quoted gets nested content directly from the quoted envelope without relying on volatile store state', async () => {
    const inner = { conversation: 'the original content survives restart' };
    const target = targetMessage('reply-chat@g.us', 'outer-1', inner);
    const context = invocation({ quoted: { id: 'outer-1', chat: 'reply-chat@g.us', fakeObj: target } });
    await context.run();
    assert.deepEqual(context.replies, []);
    assert.ok(context.sock.sent.some(({ content }) => content?.text === 'the original content survives restart'));
});

test('.quoted loads by message key when the direct quoted envelope is absent and the store contains noisy entries', async () => {
    const target = targetMessage('reply-chat@g.us', 'outer-from-store', { conversation: 'recovered through store lookup' });
    const messages = new Map([
        ['reply-chat@g.us:noise-1', { message: { key: { remoteJid: 'reply-chat@g.us', id: 'noise-1' }, message: { conversation: 'unrelated' } } }],
        ['reply-chat@g.us:outer-from-store', { message: target, timestamp: Date.now() }],
    ]);
    const context = invocation({
        quoted: { id: 'outer-from-store', chat: 'reply-chat@g.us' },
        store: { messages },
    });
    await context.run();
    assert.deepEqual(context.replies, []);
    assert.ok(context.sock.sent.some(({ content }) => content?.text === 'recovered through store lookup'));
});

test('.quoted prefers a stored complete reply over an incomplete embedded copy', async () => {
    const originalText = 'the original link message from the complete cached notice';
    const direct = {
        key: { remoteJid: 'reply-chat@g.us', id: 'outer-incomplete' },
        message: {
            extendedTextMessage: {
                text: 'Link detected',
                contextInfo: { participant: 'bot@s.whatsapp.net' },
            },
        },
    };
    const stored = targetMessage('reply-chat@g.us', 'outer-incomplete', { conversation: originalText });
    const context = invocation({
        quoted: { id: 'outer-incomplete', chat: 'reply-chat@g.us', fakeObj: direct },
        store: {
            async loadMessage() { return direct; },
            messages: new Map([['reply-chat@g.us:outer-incomplete', { message: stored, timestamp: Date.now() }]]),
        },
    });
    await context.run();
    assert.deepEqual(context.replies, []);
    assert.ok(context.sock.sent.some(({ content }) => content?.text === originalText));
});

test('.quoted returns yes for the serialized chain yes → y → .quoted', async () => {
    const chat = 'reply-chat@g.us';
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    sock.groupMetadata = async () => ({ participants: [] });
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id: 'command-2' },
        message: {
            extendedTextMessage: {
                text: '.quoted',
                contextInfo: {
                    stanzaId: 'reply-y',
                    participant: 'user@s.whatsapp.net',
                    remoteJid: chat,
                    quotedMessage: {
                        extendedTextMessage: {
                            text: 'y',
                            contextInfo: {
                                stanzaId: 'original-yes',
                                participant: 'user@s.whatsapp.net',
                                remoteJid: chat,
                                quotedMessage: { conversation: 'yes' },
                            },
                        },
                    },
                },
            },
        },
    }, null);
    const replies = [];
    await command.execute(sock, commandMessage, { reply: text => replies.push(text), store: null, prefix: '.' });
    assert.deepEqual(replies, []);
    assert.ok(sock.sent.some(({ content }) => content?.text === 'yes'));
});

test('.quoted.download passes the complete envelope for direct view-once media', async () => {
    const chat = 'reply-chat@g.us';
    let downloadedEnvelope;
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    sock.downloadMediaMessage = async envelope => {
        downloadedEnvelope = envelope;
        return Buffer.from('view-once-image');
    };
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id: 'command-vv' },
        message: {
            extendedTextMessage: {
                text: '.vv',
                contextInfo: {
                    stanzaId: 'view-once-image-id',
                    participant: 'user@s.whatsapp.net',
                    remoteJid: chat,
                    quotedMessage: {
                        imageMessage: {
                            mimetype: 'image/jpeg',
                            directPath: '/media/direct-path',
                            mediaKey: Buffer.alloc(32),
                            viewOnce: true,
                        },
                    },
                },
            },
        },
    }, null);

    const result = await commandMessage.quoted.download();

    assert.deepEqual(result, Buffer.from('view-once-image'));
    assert.equal(downloadedEnvelope.message.imageMessage.viewOnce, true);
    assert.equal(downloadedEnvelope.key.remoteJid, chat);
    assert.equal(downloadedEnvelope.key.participant, 'user@s.whatsapp.net');
    assert.equal(downloadedEnvelope.key.id, 'view-once-image-id');
});

test('.getQuotedMessage unwraps CODY store records before serializing the original media', async () => {
    const chat = 'reply-chat@g.us';
    const original = {
        key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id: 'stored-view-once-id' },
        message: {
            imageMessage: {
                mimetype: 'image/jpeg',
                url: 'https://media.example/view-once',
                mediaKey: Buffer.alloc(32),
                viewOnce: true,
            },
        },
    };
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, participant: 'bot@s.whatsapp.net', fromMe: false, id: 'command-stored' },
        message: {
            extendedTextMessage: {
                text: '.vv',
                contextInfo: {
                    stanzaId: original.key.id,
                    participant: original.key.participant,
                    remoteJid: chat,
                    quotedMessage: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
                },
            },
        },
    }, {
        async loadMessage() {
            return { message: original, timestamp: Date.now() };
        },
    });

    const recovered = await commandMessage.getQuotedMessage();
    let downloadedEnvelope;
    sock.downloadMediaMessage = async envelope => {
        downloadedEnvelope = envelope;
        return Buffer.from('stored-view-once-image');
    };

    assert.equal(recovered.message.imageMessage.url, 'https://media.example/view-once');
    assert.equal(recovered.message.imageMessage.viewOnce, true);
    assert.deepEqual(await recovered.download(), Buffer.from('stored-view-once-image'));
    assert.equal(downloadedEnvelope.message.imageMessage.viewOnce, true);
});

test('.getQuotedMessage attaches download to stripped top-level direct view-once media', async () => {
    const chat = 'reply-chat@g.us';
    const original = {
        key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id: 'stored-direct-vv' },
        message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
    };
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    sock.downloadMediaMessage = async envelope => {
        assert.equal(envelope.message.imageMessage.viewOnce, true);
        return Buffer.from('direct-recovered-image');
    };
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, participant: 'bot@s.whatsapp.net', fromMe: false, id: 'command-direct-vv' },
        message: {
            extendedTextMessage: {
                text: '.vv',
                contextInfo: { stanzaId: original.key.id, participant: original.key.participant, remoteJid: chat, quotedMessage: { imageMessage: original.message.imageMessage } },
            },
        },
    }, { async loadMessage() { return { message: original, timestamp: Date.now() }; } });

    const recovered = await commandMessage.getQuotedMessage();
    assert.equal(typeof recovered.download, 'function');
    assert.deepEqual(await recovered.download(), Buffer.from('direct-recovered-image'));
});

test('.getQuotedMessage falls back to CODY messages map when loadMessage misses', async () => {
    const chat = 'reply-chat@g.us';
    const id = 'stored-map-vv';
    const original = {
        key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id },
        message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true, url: 'https://media.example/map' } },
    };
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, participant: 'bot@s.whatsapp.net', fromMe: false, id: 'command-map-vv' },
        message: { extendedTextMessage: { text: '.vv', contextInfo: {
            stanzaId: id, participant: original.key.participant, remoteJid: chat,
            quotedMessage: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
        } } },
    }, {
        async loadMessage() { return undefined; },
        messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]),
    });

    const recovered = await commandMessage.getQuotedMessage();
    assert.equal(recovered.message.imageMessage.url, 'https://media.example/map');
});

test('.getQuotedMessage uses the messages map when loadMessage is unavailable', async () => {
    const chat = 'reply-chat@g.us';
    const id = 'map-only-vv';
    const original = { key: { remoteJid: chat, id }, message: { imageMessage: { viewOnce: true } } };
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, participant: 'bot@s.whatsapp.net', id: 'command-map-only' },
        message: { extendedTextMessage: { text: '.vv', contextInfo: {
            stanzaId: id, participant: 'user@s.whatsapp.net', remoteJid: chat,
            quotedMessage: { imageMessage: { viewOnce: true } },
        } } },
    }, { messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]) });

    const recovered = await commandMessage.getQuotedMessage();
    assert.equal(recovered.message.imageMessage.viewOnce, true);
});

test('.getQuotedMessage rejects malformed loadMessage results in favor of the map envelope', async () => {
    const chat = 'reply-chat@g.us';
    const id = 'map-after-malformed-load';
    const original = { key: { remoteJid: chat, id }, message: { imageMessage: { viewOnce: true, url: 'https://media.example/fallback' } } };
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, participant: 'bot@s.whatsapp.net', id: 'command-malformed-load' },
        message: { extendedTextMessage: { text: '.vv', contextInfo: {
            stanzaId: id, participant: 'user@s.whatsapp.net', remoteJid: chat,
            quotedMessage: { imageMessage: { viewOnce: true } },
        } } },
    }, {
        async loadMessage() { return { message: { conversation: 'not an envelope' } }; },
        messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]])
    });

    const recovered = await commandMessage.getQuotedMessage();
    assert.equal(recovered.message.imageMessage.url, 'https://media.example/fallback');
});

test('.vv prefers the cached full media envelope when WhatsApp returns a stripped view-once quote', async () => {
    const chat = 'reply-chat@g.us';
    const id = 'stripped-quoted-view-once';
    const original = {
        key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id },
        message: {
            imageMessage: {
                mimetype: 'image/jpeg',
                url: 'https://media.example/full-view-once',
                directPath: '/media/full-view-once',
                mediaKey: Buffer.alloc(32, 7),
                viewOnce: true,
            },
        },
    };
    const sparse = {
        key: original.key,
        message: { imageMessage: { viewOnce: true } },
    };
    const messages = new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]);
    const store = {
        async loadMessage() { return sparse; },
        messages,
    };
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    sock.groupMetadata = async () => ({ participants: [] });
    sock.ev = { on() {} };
    sock.downloadMediaMessage = async envelope => {
        assert.equal(envelope.message.imageMessage.directPath, '/media/full-view-once');
        assert.deepEqual(envelope.message.imageMessage.mediaKey, Buffer.alloc(32, 7));
        return Buffer.from('recovered-view-once-bytes');
    };

    const message = await smsg(sock, {
        key: { remoteJid: chat, participant: 'owner@s.whatsapp.net', fromMe: false, id: 'vv-command' },
        message: {
            extendedTextMessage: {
                text: '.vv',
                contextInfo: {
                    stanzaId: id,
                    participant: original.key.participant,
                    remoteJid: chat,
                    quotedMessage: { imageMessage: { viewOnce: true } },
                },
            },
        },
    }, store);

    const replies = [];
    await vv.execute(sock, message, {
        args: [],
        prefix: '.',
        reply: async text => replies.push(text),
    });

    assert.equal(replies.length, 0);
    const sentMedia = sock.sent.find(({ content }) => content?.image);
    assert.ok(sentMedia);
    assert.equal(sentMedia.content.image.toString(), 'recovered-view-once-bytes');
});

test('.quoted chooses the text message context over an outer stale quote', async () => {
    const target = targetMessage('reply-chat@g.us', 'outer-conflict', { conversation: 'yes' });
    target.message.contextInfo = { quotedMessage: { conversation: 'u' } };
    const context = invocation({
        quoted: { id: 'outer-conflict', chat: 'reply-chat@g.us', fakeObj: target },
    });
    await context.run();
    assert.deepEqual(context.replies, []);
    assert.ok(context.sock.sent.some(({ content }) => content?.text === 'yes'));
    assert.ok(!context.sock.sent.some(({ content }) => content?.text === 'u'));
});

test('.quoted passes the socket to loadMessage for persistent stores', async () => {
    const target = targetMessage('reply-chat@g.us', 'persistent-lookup', { conversation: 'persistent store lookup works' });
    const context = invocation({
        quoted: { id: 'persistent-lookup', chat: 'reply-chat@g.us' },
        store: {
            async loadMessage(chat, id, sock) {
                assert.equal(chat, 'reply-chat@g.us');
                assert.equal(id, 'persistent-lookup');
                assert.equal(sock, context.sock);
                return target;
            },
        },
    });
    await context.run();
    assert.deepEqual(context.replies, []);
    assert.ok(context.sock.sent.some(({ content }) => content?.text === 'persistent store lookup works'));
});

test('.quoted unwraps groupStatusMessageV2 text before resending it', async () => {
    const groupStatus = { groupStatusMessageV2: { message: { conversation: 'group status text' } } };
    const target = targetMessage('reply-chat@g.us', 'outer-status-text', groupStatus);
    const context = invocation({ quoted: { id: 'outer-status-text', chat: 'reply-chat@g.us', fakeObj: target } });
    await context.run();
    assert.deepEqual(context.replies, []);
    assert.ok(context.sock.sent.some(({ content }) => content?.text === 'group status text'));
});

test('.quoted unwraps groupStatusMessageV2 image media and returns the media', async () => {
    const groupStatus = { groupStatusMessageV2: { message: { imageMessage: { caption: 'group status image' } } } };
    const target = targetMessage('reply-chat@g.us', 'outer-status-image', groupStatus);
    const context = invocation({ quoted: { id: 'outer-status-image', chat: 'reply-chat@g.us', fakeObj: target } });
    await context.run();
    assert.deepEqual(context.replies, []);
    assert.ok(context.sock.sent.some(({ content }) => Buffer.isBuffer(content?.image) && content.caption === 'group status image'));
});

test('.quoted returns the inner message for a DM chain without participant metadata', async () => {
    const chat = 'user@s.whatsapp.net';
    const sock = makeSock();
    sock.user = { id: 'bot@s.whatsapp.net' };
    sock.decodeJid = jid => jid;
    const commandMessage = await smsg(sock, {
        key: { remoteJid: chat, fromMe: false, id: 'dm-command' },
        message: { extendedTextMessage: { text: '.quoted', contextInfo: {
            stanzaId: 'dm-b', remoteJid: chat,
            quotedMessage: { extendedTextMessage: { text: 'b', contextInfo: {
                stanzaId: 'dm-a', remoteJid: chat,
                quotedMessage: { conversation: 'a' },
            } } },
        } } },
    }, null);
    const replies = [];
    await command.execute(sock, commandMessage, { reply: text => replies.push(text), store: null, prefix: '.' });
    assert.deepEqual(replies, []);
    assert.ok(sock.sent.some(({ content }) => content?.text === 'a'));
    assert.ok(!sock.sent.some(({ content }) => content?.text === 'b'));
});
