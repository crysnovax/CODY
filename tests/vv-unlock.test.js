'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const uploadedMedia = [];
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
    if (request === 'gitplog') {
        return {
            downloadContentFromMessage: async function* () { yield Buffer.from('view-once-bytes'); },
            generateWAMessageContent: async ({ image, video, mimetype }) => {
                const type = image !== undefined ? 'image' : 'video';
                const media = image !== undefined ? image : video;
                uploadedMedia.push({ type, media, mimetype });
                return { [type + 'Message']: { uploaded: Buffer.from(media).toString('base64'), mimetype } };
            },
            generateWAMessageFromContent: (jid, content, options = {}) => {
                const message = options.quoted && content.interactiveMessage
                    ? { interactiveMessage: { ...content.interactiveMessage, contextInfo: { stanzaId: options.quoted.key?.id } } }
                    : content;
                return { key: { id: 'interactive-media-id' }, message };
            },
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};
const vv = require('../src/Commands/Converter/view-once');

async function invoke(message, command = '.vv', useSocketDownloader = false) {
    const sent = [];
    const relayed = [];
    const replies = [];
    let socketDownloads = 0;
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        waUploadToServer: async () => {},
        sendMessage: async (...args) => { sent.push(args); return {}; },
        relayMessage: async (...args) => { relayed.push(args); return { key: { id: 'interactive-media-id' } }; },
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
    return { sent, relayed, replies, socketDownloads };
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

test('vv sends interactive media cards for images and videos in the source chat', async () => {
    for (const [key, expectedKey] of [['imageMessage', 'image'], ['videoMessage', 'video']]) {
        const { relayed, sent } = await invoke({ viewOnceMessageV2: { message: { [key]: { mimetype: 'application/octet-stream' } } } });
        assert.equal(sent.length, 0);
        assert.equal(relayed.length, 1);
        assert.equal(relayed[0][0], 'test-group@g.us');
        const interactive = relayed[0][1].interactiveMessage;
        assert.equal(interactive.header.hasMediaAttachment, true);
        assert.equal(interactive.header.title, 'ⓘ CODY AI V2.0');
        assert.equal(Buffer.from(interactive.header[`${expectedKey}Message`].uploaded, 'base64').toString(), 'view-once-bytes');
        assert.equal(interactive.body.text, 'View-once unlocked.');
        assert.equal(interactive.footer.text, key === 'videoMessage' ? 'vv • video' : 'vv • img');
        assert.deepEqual(interactive.nativeFlowMessage, { buttons: [] });
        assert.equal(interactive.contextInfo.stanzaId, 'command-1');
        assert.equal(relayed[0][2].messageId, 'interactive-media-id');
    }
});

test('vv uses the socket-level downloader for media envelopes', async () => {
    const { relayed, socketDownloads } = await invoke(
        { viewOnceMessageV2: { message: { imageMessage: {} } } },
        '.vv',
        true
    );
    assert.equal(socketDownloads, 1);
    const interactive = relayed[0][1].interactiveMessage;
    assert.equal(Buffer.from(interactive.header.imageMessage.uploaded, 'base64').toString(), 'socket-downloaded-bytes');
});

test('vv uses getQuotedMessage download for stripped direct view-once media', async () => {
    const relayed = [];
    const original = { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } };
    const recovered = {
        message: original,
        download: async () => Buffer.from('recovered-bytes')
    };
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        waUploadToServer: async () => {},
        sendMessage: async () => {},
        relayMessage: async (...args) => { relayed.push(args); },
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

    assert.equal(relayed[0][0], 'test-group@g.us');
    const interactive = relayed[0][1].interactiveMessage;
    assert.equal(Buffer.from(interactive.header.imageMessage.uploaded, 'base64').toString(), 'recovered-bytes');
});

test('vvp sends recovered view-once text directly to the requester', async () => {
    const { sent } = await invoke({ viewOnceMessageV2Extension: { message: { extendedTextMessage: { text: 'secret note' } } } }, '.vvp');
    assert.deepEqual(sent[0], ['user@s.whatsapp.net', { text: 'secret note' }]);
});

test('vvp sends the original downloaded image/video card to the requester DM, not the source chat', async () => {
    for (const [key, field] of [['imageMessage', 'image'], ['videoMessage', 'video']]) {
        const { relayed, sent } = await invoke(
            { viewOnceMessageV2: { message: { [key]: { mimetype: 'application/octet-stream' } } } },
            '.vvp'
        );
        assert.equal(relayed.length, 1);
        assert.equal(relayed[0][0], 'user@s.whatsapp.net');
        const interactive = relayed[0][1].interactiveMessage;
        assert.equal(Buffer.from(interactive.header[`${field}Message`].uploaded, 'base64').toString(), 'view-once-bytes');
        assert.equal(interactive.footer.text, key === 'videoMessage' ? 'vv • video' : 'vv • img');
        assert.equal(interactive.contextInfo, undefined);
        assert.equal(sent[0][0], 'test-group@g.us');
        assert.equal(sent[0][1].react.text, '✅');
    }
});

test('vvp puts the recovered media bytes into the requester DM card', async () => {
    const relayed = [];
    const sent = [];
    const source = { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } };
    const recovered = {
        message: source,
        download: async () => Buffer.from('actual-recovered-image-bytes'),
    };
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        waUploadToServer: async () => {},
        sendMessage: async (...args) => { sent.push(args); return {}; },
        relayMessage: async (...args) => { relayed.push(args); return {}; },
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

    assert.equal(relayed.length, 1);
    assert.equal(relayed[0][0], 'user@s.whatsapp.net');
    const interactive = relayed[0][1].interactiveMessage;
    assert.equal(Buffer.from(interactive.header.imageMessage.uploaded, 'base64').toString(), 'actual-recovered-image-bytes');
    assert.equal(interactive.contextInfo, undefined);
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
