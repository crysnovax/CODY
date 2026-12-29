'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const socialDl = require('../src/Plugin/socialDl');
const unid = require('../src/Commands/Downloader/unid');
const facebook = require('../src/Commands/Downloader/Facebook');
const instagram = require('../src/Commands/Downloader/Instagram');
const youtube = require('../src/Commands/Downloader/ytd');
const youtubeStream = require('../src/Commands/Downloader/Stream YouTube');
const youtubeAudio = require('../src/Commands/Downloader/Yturl');

test('media download errors keep provider details out of public messages', () => {
    const error = socialDl.safeDownloadError(new Error('upstream provider returned 502 for https://example.test/private-token'));
    assert.equal(error.message, 'media download failed (provider 1)');
});

test('universal parser reads Facebook fb_bos audio/video entries', () => {
    const data = {
        platform: 'Facebook',
        result: { fb_bos: [
            { type: 'm4a', url: 'https://api.example/audio-token', original_url: 'https://cdn.example/audio.m4a' },
            { type: 'mp4', url: 'https://api.example/video-token', original_url: 'https://cdn.example/video.mp4' },
            { type: 'mp4', url: 'https://cdn.example/video-sd.mp4' }
        ] }
    };
    const parsed = unid.normalizeResult(data);
    assert.equal(parsed.platform, 'Facebook');
    assert.equal(parsed.audio, 'https://cdn.example/audio.m4a');
    assert.equal(parsed.video, 'https://cdn.example/video.mp4');
    assert.equal(parsed.media.length, 3);
});

test('Facebook and Instagram commands expose clean URL extraction', () => {
    assert.equal(facebook.findUrl('try https://www.facebook.com/share/r/abc/'), 'https://www.facebook.com/share/r/abc/');
    assert.equal(instagram.findUrl('try https://www.instagram.com/reel/abc/'), 'https://www.instagram.com/reel/abc/');
});

function installPlogmeMock() {
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
        if (request === 'gitplog') {
            return {
                generateWAMessageContent: async ({ image, video, mimetype }) => {
                    const type = image !== undefined ? 'image' : 'video';
                    return { [type + 'Message']: { uploaded: true, mimetype } };
                },
                generateWAMessageFromContent: (jid, content, options = {}) => ({
                    key: { id: 'interactive-media-id' },
                    message: options.quoted && content.interactiveMessage
                        ? { interactiveMessage: { ...content.interactiveMessage, contextInfo: { stanzaId: options.quoted.key?.id } } }
                        : content
                })
            };
        }
        return originalLoad.call(this, request, parent, isMain);
    };
    return () => { Module._load = originalLoad; };
}

test('YouTube commands send buffers returned by social-dl', async () => {
    const original = socialDl.downloadYouTube;
    const restorePlogme = installPlogmeMock();
    const calls = [];
    const relayed = [];
    const sent = [];
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        waUploadToServer: async () => {},
        sendMessage: async (...args) => sent.push(args),
        relayMessage: async (...args) => { relayed.push(args); return { key: { id: `card-${relayed.length}` } }; }
    };
    socialDl.downloadYouTube = async (url, options = {}) => {
        calls.push({ url, options });
        return { buffer: Buffer.from(options.audioOnly ? 'audio' : 'video'), mimetype: options.audioOnly ? 'audio/mp4' : 'video/mp4' };
    };
    try {
        const message = { chat: 'x', key: {} };
        await youtube.sendFromSocialDl(sock, message, 'https://youtu.be/abc12345678');
        assert.equal(relayed[0][0], 'x');
        assert.equal(relayed[0][1].interactiveMessage.header.videoMessage.mimetype, 'video/mp4');
        assert.equal(relayed[0][1].interactiveMessage.header.title, 'ⓘ YouTube');

        await youtube.sendFromSocialDl(sock, message, 'https://youtu.be/abc12345678', true);
        assert.deepEqual(sent[0][1].audio, Buffer.from('audio'));

        await youtubeStream.execute(sock, message, { args: ['https://youtu.be/abc12345678'], reply: async () => {} });
        assert.equal(relayed[1][0], 'x');
        assert.equal(relayed[1][1].interactiveMessage.header.videoMessage.mimetype, 'video/mp4');

        await youtubeAudio.execute({ ...sock, sendPresenceUpdate: async () => {} }, message, { args: ['https://youtu.be/abc12345678'], reply: async () => {} });
        assert.deepEqual(sent[1][1].audio, Buffer.from('audio'));
        assert.equal(relayed.length, 2);
        assert.equal(calls.length, 4);
    } finally {
        socialDl.downloadYouTube = original;
        restorePlogme();
    }
});


test('TikTok commands send the buffer returned by social-dl', async () => {
    const tiktok = require('../src/Commands/Downloader/Tikd');
    const ttld = require('../src/Commands/Downloader/ttld');
    const original = socialDl.downloadTikTok;
    const restorePlogme = installPlogmeMock();
    const calls = [];
    socialDl.downloadTikTok = async url => {
        calls.push(url);
        return { buffer: Buffer.from('tiktok-video'), mimetype: 'video/mp4' };
    };
    try {
        const sent = [];
        const relayed = [];
        const sock = {
            user: { id: 'bot@s.whatsapp.net' },
            waUploadToServer: async () => {},
            sendMessage: async (...args) => {
                sent.push(args);
                return { key: { id: 'progress' } };
            },
            relayMessage: async (...args) => { relayed.push(args); return { key: { id: `card-${relayed.length}` } }; }
        };
        await tiktok.execute(sock, { chat: 'x', key: {} }, { args: ['https://www.tiktok.com/@user/video/123456789'], reply: async () => {} });
        await ttld.execute(sock, { chat: 'x', key: {} }, { args: ['https://www.tiktok.com/@user/video/123456789'], prefix: '.', reply: async () => {} });
        assert.equal(calls.length, 2);
        assert.equal(sent.filter(args => args[1]?.video).length, 0);
        assert.equal(relayed.length, 2);
        assert.ok(relayed.every(args => args[1].interactiveMessage?.header?.videoMessage));
        assert.ok(relayed.every(args => args[1].interactiveMessage.header.title === 'ⓘ TikTok'));
        assert.equal(relayed[0][1].interactiveMessage.header.videoMessage.mimetype, 'video/mp4');
    } finally {
        socialDl.downloadTikTok = original;
        restorePlogme();
    }
});
