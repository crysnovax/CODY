'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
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

test('YouTube commands send buffers returned by social-dl', async () => {
    const original = socialDl.downloadYouTube;
    const calls = [];
    const cards = [];
    const sent = [];
    const sock = {
        sendMessage: async (...args) => sent.push(args),
        sendInteractiveContactCard: async (...args) => { cards.push(args); return { key: { id: `card-${cards.length}` } }; }
    };
    socialDl.downloadYouTube = async (url, options = {}) => {
        calls.push({ url, options });
        return { buffer: Buffer.from(options.audioOnly ? 'audio' : 'video'), mimetype: options.audioOnly ? 'audio/mp4' : 'video/mp4' };
    };
    try {
        const message = { chat: 'x', key: {} };
        await youtube.sendFromSocialDl(sock, message, 'https://youtu.be/abc12345678');
        assert.deepEqual(cards[0][1].video, Buffer.from('video'));
        assert.equal(cards[0][1].title, 'ⓘ YouTube');

        await youtube.sendFromSocialDl(sock, message, 'https://youtu.be/abc12345678', true);
        assert.deepEqual(sent[0][1].audio, Buffer.from('audio'));

        await youtubeStream.execute(sock, message, { args: ['https://youtu.be/abc12345678'], reply: async () => {} });
        assert.deepEqual(cards[1][1].video, Buffer.from('video'));

        await youtubeAudio.execute({ ...sock, sendPresenceUpdate: async () => {} }, message, { args: ['https://youtu.be/abc12345678'], reply: async () => {} });
        assert.deepEqual(sent[1][1].audio, Buffer.from('audio'));
        assert.equal(cards.length, 2);
        assert.equal(calls.length, 4);
    } finally {
        socialDl.downloadYouTube = original;
    }
});


test('TikTok commands send the buffer returned by social-dl', async () => {
    const tiktok = require('../src/Commands/Downloader/Tikd');
    const ttld = require('../src/Commands/Downloader/ttld');
    const original = socialDl.downloadTikTok;
    const calls = [];
    socialDl.downloadTikTok = async url => {
        calls.push(url);
        return { buffer: Buffer.from('tiktok-video'), mimetype: 'video/mp4' };
    };
    try {
        const sent = [];
        const cards = [];
        const sock = {
            sendMessage: async (...args) => {
                sent.push(args);
                return { key: { id: 'progress' } };
            },
            sendInteractiveContactCard: async (...args) => { cards.push(args); return { key: { id: `card-${cards.length}` } }; }
        };
        await tiktok.execute(sock, { chat: 'x', key: {} }, { args: ['https://www.tiktok.com/@user/video/123456789'], reply: async () => {} });
        await ttld.execute(sock, { chat: 'x', key: {} }, { args: ['https://www.tiktok.com/@user/video/123456789'], prefix: '.', reply: async () => {} });
        assert.equal(calls.length, 2);
        assert.equal(sent.filter(args => args[1]?.video).length, 0);
        assert.equal(cards.length, 2);
        assert.ok(cards.every(args => Buffer.isBuffer(args[1]?.video)));
        assert.ok(cards.every(args => args[1].title === 'ⓘ TikTok'));
        assert.deepEqual(cards[0][1].video, Buffer.from('tiktok-video'));
    } finally {
        socialDl.downloadTikTok = original;
    }
});
