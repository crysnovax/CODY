'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
    if (request === 'gitplog') {
        return {
            downloadContentFromMessage: async function* () { yield Buffer.from('view-once-bytes'); },
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};
const vv = require('../src/Commands/Converter/view-once');
Module._load = originalLoad;

async function invoke(message, command = '.vv', useSocketDownloader = false) {
    const sent = [];
    const cards = [];
    const replies = [];
    let socketDownloads = 0;
    const sock = {
        sendMessage: async (...args) => { sent.push(args); return {}; },
        sendInteractiveContactCard: async (...args) => { cards.push(args); return {}; },
        ev: { on() {} },
    };
    if (useSocketDownloader) {
        sock.downloadMediaMessage = async () => {
            socketDownloads += 1;
            return Buffer.from('socket-downloaded-bytes');
        };
    }
    const m = {
        body: command,
        chat: 'test-group@g.us',
        sender: 'user@s.whatsapp.net',
        key: { id: 'command-1', remoteJid: 'test-group@g.us' },
        quoted: { message },
    };
    await vv.execute(sock, m, {
        args: [], prefix: '.', reply: async text => replies.push(text),
    });
    return { sent, cards, replies, socketDownloads };
}

test('vv unlocks a view-once text message', async () => {
    const { sent, replies } = await invoke({ viewOnceMessageV2: { message: { conversation: 'private text' } } });
    assert.deepEqual(sent[0][1], { text: 'private text' });
    assert.equal(sent[0][0], 'test-group@g.us');
    assert.equal(replies.length, 0);
});

test('vv resends voice-note audio without a caption and preserves ptt metadata', async () => {
    const { sent, replies } = await invoke({ viewOnceMessage: { message: {
        messageContextInfo: {}, audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true },
    } } });
    assert.deepEqual(sent[0][1], { audio: Buffer.from('view-once-bytes'), mimetype: 'audio/ogg; codecs=opus', ptt: true });
    assert.equal(replies.length, 0);
});

test('vv resends view-once documents with filename and MIME type', async () => {
    const { sent, replies } = await invoke({ viewOnceMessageV2: { message: {
        documentMessage: { mimetype: 'application/pdf', fileName: 'notice.pdf' },
    } } });
    assert.equal(sent[0][1].document.toString(), 'view-once-bytes');
    assert.equal(sent[0][1].fileName, 'notice.pdf');
    assert.equal(sent[0][1].mimetype, 'application/pdf');
    assert.equal(replies.length, 0);
});

test('vv uses interactive contact cards for images and videos in the source chat', async () => {
    for (const [key, expectedKey] of [['imageMessage', 'image'], ['videoMessage', 'video']]) {
        const { cards } = await invoke({ viewOnceMessageV2: { message: { [key]: { mimetype: 'application/octet-stream' } } } });
        assert.equal(cards.length, 1);
        assert.equal(cards[0][0], 'test-group@g.us');
        assert.equal(cards[0][1][expectedKey].toString(), 'view-once-bytes');
        assert.equal(cards[0][1].title, 'CODY AI V2.0');
        assert.equal(cards[0][1].body, 'View-once unlocked.');
        assert.equal(cards[0][1].footer, key === 'videoMessage' ? 'vv • video' : 'vv • img');
        assert.equal(cards[0][2].quoted.body, '.vv');
    }
});

test('vv uses the socket-level downloader for media envelopes', async () => {
    const { cards, socketDownloads } = await invoke(
        { viewOnceMessageV2: { message: { imageMessage: {} } } },
        '.vv',
        true
    );
    assert.equal(socketDownloads, 1);
    assert.equal(cards[0][1].image.toString(), 'socket-downloaded-bytes');
});

test('vv uses getQuotedMessage download for stripped direct view-once media', async () => {
    const cards = [];
    const original = { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } };
    const recovered = {
        message: original,
        download: async () => Buffer.from('recovered-bytes')
    };
    const sock = {
        sendMessage: async () => {},
        sendInteractiveContactCard: async (...args) => { cards.push(args); },
        ev: { on() {} }
    };
    const m = {
        body: '.vv',
        chat: 'test-group@g.us',
        sender: 'user@s.whatsapp.net',
        key: { id: 'command-recovered', remoteJid: 'test-group@g.us' },
        quoted: { imageMessage: original.imageMessage },
        getQuotedMessage: async () => recovered
    };

    await vv.execute(sock, m, { args: [], prefix: '.', reply: async text => { throw new Error(text); } });

    assert.equal(cards[0][0], 'test-group@g.us');
    assert.equal(cards[0][1].image.toString(), 'recovered-bytes');
});

test('vvp sends recovered view-once text directly to the requester', async () => {
    const { sent } = await invoke({ viewOnceMessageV2Extension: { message: { extendedTextMessage: { text: 'secret note' } } } }, '.vvp');
    assert.deepEqual(sent[0], ['user@s.whatsapp.net', { text: 'secret note' }]);
});

test('vvp sends the original downloaded image/video card to the requester DM, not the source chat', async () => {
    for (const [key, field] of [['imageMessage', 'image'], ['videoMessage', 'video']]) {
        const { cards, sent } = await invoke(
            { viewOnceMessageV2: { message: { [key]: { mimetype: 'application/octet-stream' } } } },
            '.vvp'
        );
        assert.equal(cards.length, 1);
        assert.equal(cards[0][0], 'user@s.whatsapp.net');
        assert.equal(cards[0][1][field].toString(), 'view-once-bytes');
        assert.equal(cards[0][1].footer, key === 'videoMessage' ? 'vv • video' : 'vv • img');
        assert.deepEqual(cards[0][2], {});
        assert.equal(sent[0][0], 'test-group@g.us');
        assert.equal(sent[0][1].react.text, '✅');
    }
});

test('vvp puts the recovered media bytes into the requester DM card', async () => {
    const cards = [];
    const sent = [];
    const source = { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } };
    const recovered = {
        message: source,
        download: async () => Buffer.from('actual-recovered-image-bytes'),
    };
    const sock = {
        sendMessage: async (...args) => { sent.push(args); return {}; },
        sendInteractiveContactCard: async (...args) => { cards.push(args); return {}; },
        ev: { on() {} },
    };
    const m = {
        body: '.vvp',
        chat: 'test-group@g.us',
        sender: 'user@s.whatsapp.net',
        key: { id: 'command-vvp-recovered', remoteJid: 'test-group@g.us' },
        quoted: { imageMessage: source.imageMessage },
        getQuotedMessage: async () => recovered,
    };

    await vv.execute(sock, m, { args: [], prefix: '.', reply: async text => { throw new Error(text); } });

    assert.equal(cards.length, 1);
    assert.equal(cards[0][0], 'user@s.whatsapp.net');
    assert.equal(cards[0][1].image.toString(), 'actual-recovered-image-bytes');
    assert.deepEqual(cards[0][2], {});
    assert.equal(sent[0][0], 'test-group@g.us');
});

test('image/video unlock falls back to ordinary media send when interactive cards are unavailable', async () => {
    const sent = [];
    const sock = {
        sendMessage: async (...args) => { sent.push(args); return {}; },
        ev: { on() {} },
    };
    const m = {
        body: '.vvp', chat: 'test-group@g.us', sender: 'user@s.whatsapp.net',
        key: { id: 'command-fallback', remoteJid: 'test-group@g.us' },
        quoted: { message: { viewOnceMessageV2: { message: { imageMessage: {} } } } },
    };
    await vv.execute(sock, m, { args: [], prefix: '.', reply: async text => { throw new Error(text); } });
    assert.equal(sent[0][0], 'user@s.whatsapp.net');
    assert.equal(sent[0][1].image.toString(), 'view-once-bytes');
});
