'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getMessageMedia,
    isImageMessage,
    isVideoMessage,
    normalizeQuotedMediaMessage,
    mediaDownloadEnvelope,
} = require('../src/Utils/media-message');
const antiimage = require('../src/Commands/Admin/antiimage');
const antivideo = require('../src/Commands/Admin/antivideo');
const antilink = require('../src/Commands/Admin/antilink');
const { smsg } = require('../library/serialize');

function contactCardMedia(kind) {
    const messageType = kind === 'video' ? 'videoMessage' : 'imageMessage';
    return {
        interactiveMessage: {
            header: {
                title: 'ⓘ Media',
                hasMediaAttachment: true,
                [messageType]: {
                    mimetype: kind === 'video' ? 'video/mp4' : 'image/jpeg',
                    mediaKey: Buffer.from(`${kind}-key`),
                    directPath: `/media/${kind}`,
                    fileLength: 123,
                },
            },
            body: { text: 'View-once unlocked.' },
            footer: { text: 'vv • media' },
            nativeFlowMessage: { buttons: [] },
        },
    };
}

test('shared media resolver recognizes image/video inside interactive contact-card headers', () => {
    const image = contactCardMedia('image');
    const video = contactCardMedia('video');
    assert.equal(getMessageMedia(image)?.kind, 'image');
    assert.equal(getMessageMedia(video)?.kind, 'video');
    assert.equal(getMessageMedia(video)?.messageType, 'videoMessage');
    assert.equal(isImageMessage(image), true);
    assert.equal(isVideoMessage(video), true);
});

test('shared media resolver can classify header.image/header.video aliases by location and MIME', () => {
    const aliasVideo = {
        interactiveMessage: {
            header: { video: { mimetype: 'video/mp4', directPath: '/media/video' } },
            body: { text: 'card' },
        },
    };
    assert.equal(getMessageMedia(aliasVideo, 'video')?.messageType, 'videoMessage');
    assert.equal(getMessageMedia(aliasVideo, 'image'), null);
});

test('media resolver and moderation ignore image/video that exists only in a quoted subtree', () => {
    const reply = {
        extendedTextMessage: {
            text: 'ordinary reply',
            contextInfo: { quotedMessage: contactCardMedia('video') },
        },
    };
    assert.equal(getMessageMedia(reply), null);
    assert.equal(antiimage.hasMessageType(reply), false);
    assert.equal(antivideo.hasMessageType(reply), false);
});

test('image and video moderation detect the interactive contact-card media payloads', () => {
    assert.equal(antiimage.hasMessageType(contactCardMedia('image')), true);
    assert.equal(antivideo.hasMessageType(contactCardMedia('video')), true);
});

test('legacy command message normalization exposes canonical mtype and downloader without mutating the original', async () => {
    const mediaMessage = contactCardMedia('video');
    const originalQuote = {
        mtype: 'interactiveMessage',
        fakeObj: { key: { id: 'quoted-message' }, message: mediaMessage },
    };
    const original = { chat: 'group@g.us', quoted: originalQuote, body: '.nosound' };
    let receivedEnvelope;
    const socket = {
        downloadMediaMessage: async envelope => {
            receivedEnvelope = envelope;
            return Buffer.from('video-bytes');
        },
    };

    const normalized = normalizeQuotedMediaMessage(original, socket);
    assert.notEqual(normalized, original);
    assert.notEqual(normalized.quoted, originalQuote);
    assert.equal(normalized.quoted.mtype, 'videoMessage');
    assert.equal(normalized.quoted.msg, mediaMessage.interactiveMessage.header.videoMessage);
    assert.equal(originalQuote.mtype, 'interactiveMessage');
    assert.deepEqual(await normalized.quoted.download(), Buffer.from('video-bytes'));
    assert.notEqual(receivedEnvelope, originalQuote.fakeObj);
    assert.deepEqual(receivedEnvelope.message, {
        videoMessage: mediaMessage.interactiveMessage.header.videoMessage,
    });
});

test('interactive media downloads use a canonical media envelope', async () => {
    const mediaMessage = contactCardMedia('image');
    const originalQuote = {
        mtype: 'interactiveMessage',
        fakeObj: { key: { id: 'interactive-image' }, message: mediaMessage },
    };
    const descriptor = getMessageMedia(originalQuote);
    const envelope = mediaDownloadEnvelope(originalQuote, descriptor);

    assert.deepEqual(envelope.message, {
        imageMessage: mediaMessage.interactiveMessage.header.imageMessage,
    });
    assert.equal(envelope.key.id, 'interactive-image');
});

test('global serializer canonicalizes interactive media for root and quoted messages', async () => {
    const chat = 'room@g.us';
    const imageMessage = contactCardMedia('image');
    const envelopes = [];
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        decodeJid: jid => jid,
        downloadMediaMessage: async envelope => {
            envelopes.push(envelope);
            return Buffer.from('image-bytes');
        },
    };

    const root = await smsg(sock, {
        key: { remoteJid: chat, id: 'root-interactive', fromMe: false, participant: 'user@s.whatsapp.net' },
        message: imageMessage,
    });
    assert.equal(root.mtype, 'imageMessage');
    assert.equal(root.msg, imageMessage.interactiveMessage.header.imageMessage);
    await root.download();

    const quoted = await smsg(sock, {
        key: { remoteJid: chat, id: 'command', fromMe: false, participant: 'user@s.whatsapp.net' },
        message: {
            extendedTextMessage: {
                text: '.sticker',
                contextInfo: {
                    stanzaId: 'interactive-quote',
                    participant: 'user@s.whatsapp.net',
                    remoteJid: chat,
                    quotedMessage: imageMessage,
                },
            },
        },
    });
    assert.equal(quoted.quoted.mtype, 'imageMessage');
    assert.equal(quoted.quoted.msg, imageMessage.interactiveMessage.header.imageMessage);
    await quoted.quoted.download();

    assert.equal(envelopes.length, 2);
    for (const envelope of envelopes) {
        assert.deepEqual(envelope.message, {
            imageMessage: imageMessage.interactiveMessage.header.imageMessage,
        });
    }
});

test('sticker messages stay stickerMessage and are not reclassified as images', async () => {
    const chat = 'room@g.us';
    const stickerMessage = {
        stickerMessage: {
            mimetype: 'image/webp',
            fileSha256: Buffer.from('sticker-hash'),
            mediaKey: Buffer.from('sticker-key'),
            directPath: '/media/sticker',
            url: 'https://mmg.whatsapp.net/sticker',
        },
    };
    const sock = { user: { id: 'bot@s.whatsapp.net' }, decodeJid: jid => jid };

    assert.equal(getMessageMedia(stickerMessage), null);

    const root = await smsg(sock, {
        key: { remoteJid: chat, id: 'sticker-root', fromMe: false, participant: 'user@s.whatsapp.net' },
        message: stickerMessage,
    });
    assert.equal(root.mtype, 'stickerMessage');
    assert.equal(root.message.stickerMessage.fileSha256.toString(), 'sticker-hash');

    const quoted = await smsg(sock, {
        key: { remoteJid: chat, id: 'setcmd-command', fromMe: false, participant: 'owner@s.whatsapp.net' },
        message: {
            extendedTextMessage: {
                text: '.setcmd ping',
                contextInfo: {
                    stanzaId: 'sticker-root',
                    participant: 'user@s.whatsapp.net',
                    remoteJid: chat,
                    quotedMessage: stickerMessage,
                },
            },
        },
    });
    assert.equal(quoted.quoted.mtype, 'stickerMessage');
    assert.equal(quoted.quoted.fileSha256.toString(), 'sticker-hash');
});

test('AntiLink still extracts links from interactive contact-card body text', () => {
    const message = contactCardMedia('video');
    message.interactiveMessage.header.title = 'CODY';
    message.interactiveMessage.body.text = 'Open https://example.org/offer';
    message.interactiveMessage.nativeFlowMessage = { buttons: [] };
    const text = antilink.getMessageText(message).join(' ');
    assert.match(text, /https:\/\/example\.org\/offer/);
    assert.equal(antilink.hasLink(text), true);
});

test('/2mp3 accepts a quoted video nested in an interactive contact card', async () => {
    const Module = require('node:module');
    const fs = require('node:fs');
    const originalLoad = Module._load;
    const nativeChildProcess = originalLoad('node:child_process', module, false);
    const commandPath = require.resolve('../src/Commands/Converter/2mp3');
    const sent = [];
    const replied = [];

    Module._load = function (request, parent, isMain) {
        if (request === 'ffmpeg-static') return '/mock/ffmpeg';
        if (request === 'child_process') {
            return {
                ...nativeChildProcess,
                exec(command, callback) {
                    const outputPath = command.match(/-q:a 4 "([^"]+)"$/)?.[1];
                    if (!outputPath) return callback(new Error('Unexpected ffmpeg command'));
                    fs.writeFileSync(outputPath, Buffer.from('mock-mp3'));
                    return callback(null, '', '');
                },
            };
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    let command;
    try {
        delete require.cache[commandPath];
        command = require(commandPath);
    } finally {
        Module._load = originalLoad;
    }

    const quoted = {
        mtype: 'interactiveMessage',
        fakeObj: { key: { id: 'interactive-video' }, message: contactCardMedia('video') },
        download: async () => Buffer.from('mock-video'),
    };
    const sock = {
        sendMessage: async (_chat, payload) => { sent.push(payload); return {}; },
    };

    try {
        await command.execute(sock, {
            chat: 'test@g.us',
            key: { id: 'command-id' },
            quoted,
        }, { reply: async text => replied.push(text) });

        assert.ok(sent.some(payload => payload.audio && payload.mimetype === 'audio/mpeg'));
        assert.deepEqual(replied, []);
    } finally {
        delete require.cache[commandPath];
    }
});
