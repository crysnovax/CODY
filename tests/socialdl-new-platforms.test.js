'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { writeFile } = require('node:fs/promises');
const Module = require('node:module');
const { fromBuffer } = require('file-type');
const socialDl = require('../src/Plugin/socialDl');
const carouselMessage = require('../src/Plugin/socialDlCarousel');

function loadWithStub(file, method, stub) {
    const commandPath = require.resolve(file);
    const sharedFactoryPath = require.resolve('../src/Plugin/socialVideoCommand');
    const original = socialDl[method];
    socialDl[method] = stub;
    delete require.cache[commandPath];
    delete require.cache[sharedFactoryPath];
    const command = require(commandPath);
    return {
        command,
        restore() {
            socialDl[method] = original;
            delete require.cache[commandPath];
        }
    };
}

function mockSock() {
    const sent = [];
    return {
        sent,
        sock: {
            user: { id: 'bot@s.whatsapp.net' },
            waUploadToServer: async () => {},
            sendPresenceUpdate: async () => {},
            sendMessage: async (...args) => { sent.push(args); return { key: { id: `sent-${sent.length}` } }; },
            relayMessage: async (...args) => { sent.push(args); return { key: { id: `card-${sent.length}` } }; }
        }
    };
}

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

test('new platform command URL parsers recognize their provider links', () => {
    const apple = require('../src/Commands/Downloader/applemusic');
    const threads = require('../src/Commands/Downloader/threads');
    const rednote = require('../src/Commands/Downloader/rednote');
    const audiomack = require('../src/Commands/Downloader/audiomack');
    const snapchat = require('../src/Commands/Downloader/snapchat');
    const appleSearch = require('../src/Commands/Search/applemusic');
    assert.equal(apple.name, 'applemusic');
    assert.equal(appleSearch.name, 'applemusicsearch');
    assert.equal(apple.findUrl('try https://music.apple.com/us/song/example/123?i=456'), 'https://music.apple.com/us/song/example/123?i=456');
    assert.equal(threads.findUrl('https://www.threads.net/@user/post/abc'), 'https://www.threads.net/@user/post/abc');
    assert.equal(rednote.findUrl('https://www.xiaohongshu.com/explore/abc?xsec_token=x'), 'https://www.xiaohongshu.com/explore/abc?xsec_token=x');
    assert.equal(audiomack.findUrl('https://audiomack.com/user/song/test'), 'https://audiomack.com/user/song/test');
    assert.equal(snapchat.name, 'snapchat');
    assert.equal(snapchat.findUrl('download https://www.snapchat.com/spotlight/abc123?share_id=x.'), 'https://www.snapchat.com/spotlight/abc123?share_id=x');
    const capcut = require('../src/Commands/Downloader/Capcut');
    assert.equal(capcut.findUrl('https://www.capcut.com/tv2/ZSGGSQqYV/'), 'https://www.capcut.com/tv2/ZSGGSQqYV/');
});

test('Snapchat downloader resolves through social-dl and delegates delivery to the shared sender', async () => {
    const commandPath = require.resolve('../src/Commands/Downloader/snapchat');
    const originalDownload = socialDl.downloadUniversal;
    const originalSender = socialDl.sendDownloadedMedia;
    const url = 'https://www.snapchat.com/spotlight/abc123';
    const media = { mediaType: 'photo', title: 'Snapchat story', images: [{ buffer: Buffer.from('snap-image'), mimetype: 'image/jpeg' }] };
    const downloads = [];
    const deliveries = [];
    socialDl.downloadUniversal = async suppliedUrl => { downloads.push(suppliedUrl); return media; };
    socialDl.sendDownloadedMedia = async (...args) => { deliveries.push(args); return { sent: 1, total: 1, failed: 0 }; };
    delete require.cache[commandPath];
    const command = require(commandPath);
    const { sock } = mockSock();
    try {
        await command.execute(sock, { chat: 'chat', key: {} }, { args: [url], reply: async () => {} });
        assert.deepEqual(downloads, [url]);
        assert.equal(deliveries.length, 1);
        assert.equal(deliveries[0][2], media);
        assert.equal(deliveries[0][3], '👻 *Snapchat Downloader*');
    } finally {
        socialDl.downloadUniversal = originalDownload;
        socialDl.sendDownloadedMedia = originalSender;
        delete require.cache[commandPath];
    }
});

test('Audiomack album extraction keeps public song links and excludes the album canonical slug', () => {
    const albumUrl = 'https://audiomack.com/officialcorneliusben/album/mmiri-ndu-vol-2';
    const html = [
        '<a href="/officialcorneliusben/song/first-track">first</a>',
        '<a href="https://www.audiomack.com/officialcorneliusben/song/second-track">second</a>',
        '<a href="/officialcorneliusben/album/mmiri-ndu-vol-2">album</a>',
        '<a href="https://example.com/song/not-audiomack">external</a>'
    ].join(' ');
    assert.deepEqual(socialDl.extractAudiomackTrackUrls(html, albumUrl), [
        'https://audiomack.com/officialcorneliusben/song/first-track',
        'https://www.audiomack.com/officialcorneliusben/song/second-track'
    ]);
});

test('Apple Music downloader sends audio and identifies a preview fallback clearly', async () => {
    const { command, restore } = loadWithStub('../src/Commands/Downloader/applemusic', 'downloadAppleMusic', async () => ({
        buffer: Buffer.from('preview-audio'), title: 'Example track', artist: 'Example artist', thumbnail: 'https://example.com/cover.jpg',
        isPreviewFallback: true, mimetype: 'audio/mp4', extension: 'm4a', mediaType: 'audio'
    }));
    const { sock, sent } = mockSock();
    const replies = [];
    try {
        await command.execute(sock, { chat: 'chat', key: {} }, { args: ['https://music.apple.com/us/song/example/123?i=456'], reply: async value => replies.push(value) });
        const audioMessage = sent.find(([, payload]) => payload.audio);
        assert.ok(audioMessage);
        assert.equal(audioMessage[1].mimetype, 'audio/mp4');
        assert.match(audioMessage[1].fileName, /\.m4a$/);
        assert.ok(sent.some(([, payload]) => payload.image && /official preview/i.test(payload.caption)));
        assert.deepEqual(replies, []);
    } finally { restore(); }
});

test('Threads, RedNote, and Pinterest route multi-image posts through the shared carousel function', async () => {
    const images = [
        { buffer: Buffer.from('image-one'), mimetype: 'image/jpeg' },
        { buffer: Buffer.from('image-two'), mimetype: 'image/png' }
    ];
    const originalCarousel = carouselMessage.sendImageCarousel;
    const carouselCalls = [];
    carouselMessage.sendImageCarousel = async options => { carouselCalls.push(options); return { key: { id: `carousel-${carouselCalls.length}` } }; };
    try {
    for (const [file, provider, url] of [
        ['../src/Commands/Downloader/threads', 'threads', 'https://threads.net/@user/post/abc'],
        ['../src/Commands/Downloader/rednote', 'rednote', 'https://www.xiaohongshu.com/explore/abc'],
        ['../src/Commands/Downloader/Pinterest', 'pinterest', 'https://www.pinterest.com/pin/123456/']
    ]) {
        const { command, restore } = loadWithStub(file, 'downloadUniversal', async () => ({ mediaType: 'photo', images, title: `${provider} post`, platform: provider }));
        const { sock, sent } = mockSock();
        const replies = [];
        try {
            await command.execute(sock, { chat: 'chat', key: {} }, { args: [url], reply: async value => replies.push(value) });
            const call = carouselCalls.at(-1);
            assert.deepEqual(call.images, images);
            assert.equal(call.query, `${provider} post`);
            assert.equal(sent.some(([, payload]) => payload.image), false);
            assert.deepEqual(replies, []);
        } finally { restore(); }
    }
    } finally {
        carouselMessage.sendImageCarousel = originalCarousel;
    }
});

test('Audiomack command sends M4A audio with the track metadata', async () => {
    const { command, restore } = loadWithStub('../src/Commands/Downloader/audiomack', 'downloadAudiomack', async () => ({
        buffer: Buffer.from('audiomack-audio'), title: 'Example song', artist: 'Artist', thumbnail: 'https://example.com/cover.jpg', mimetype: 'audio/mp4', extension: 'm4a', mediaType: 'audio'
    }));
    const { sock, sent } = mockSock();
    const replies = [];
    try {
        await command.execute(sock, { chat: 'chat', key: {} }, { args: ['https://audiomack.com/user/song/test'], reply: async value => replies.push(value) });
        const audioMessage = sent.find(([, payload]) => payload.audio);
        assert.ok(audioMessage);
        assert.equal(audioMessage[1].mimetype, 'audio/mp4');
        assert.match(audioMessage[1].fileName, /\.m4a$/);
        assert.ok(sent.some(([, payload]) => payload.image && /Example song/.test(payload.caption)));
        assert.deepEqual(replies, []);
    } finally { restore(); }
});

test('Audiomack audio/mp4 container passes the type check only when the response declares audio', async () => {
    const fixture = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex');
    const detected = await fromBuffer(fixture);
    assert.deepEqual(detected, { ext: 'mp4', mime: 'video/mp4' });

    const accepted = await socialDl.saveToBuffer(async file => {
        await writeFile(file, fixture);
        return { contentType: 'audio/mp4; charset=binary' };
    }, { extension: 'm4a', audio: true });
    assert.deepEqual(accepted, fixture);

    await assert.rejects(() => socialDl.saveToBuffer(async file => {
        await writeFile(file, fixture);
        return { contentType: 'video/mp4' };
    }, { extension: 'm4a', audio: true }), error => error.message === 'MEDIA_TYPE_MISMATCH');
});

test('generic sender sends photo results as images instead of video buffers', async () => {
    const { sent, sock } = mockSock();
    const result = await socialDl.sendDownloadedMedia(sock, { chat: 'chat', key: {} }, {
        mediaType: 'photo', title: 'Pinterest pin', images: [{ buffer: Buffer.from('jpeg'), mimetype: 'image/jpeg' }]
    }, 'Pinterest');
    assert.deepEqual(result, { sent: 1, total: 1, failed: 0, album: false });
    assert.ok(sent[0][1].image);
    assert.equal(sent[0][1].video, undefined);
});

test('generic sender sends downloaded MP4s with the interactive provider and username card', async () => {
    const restorePlogme = installPlogmeMock();
    const message = { chat: 'chat', key: { id: 'quoted-video' } };
    const media = { buffer: Buffer.from('mp4-bytes'), mimetype: 'video/mp4', mediaType: 'video', author: 'creator' };
    const relayed = [];
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        waUploadToServer: async () => {},
        relayMessage: async (...args) => { relayed.push(args); return { key: { id: 'interactive-video' } }; },
        sendMessage: async () => { throw new Error('MP4 should use the interactive media card'); }
    };
    try {
        const result = await socialDl.sendDownloadedMedia(sock, message, media, '🎵 *TikTok Downloader*');
        assert.deepEqual(result, { sent: 1, total: 1, failed: 0, interactive: true });
        assert.equal(relayed.length, 1);
        assert.equal(relayed[0][0], message.chat);
        const interactive = relayed[0][1].interactiveMessage;
        assert.equal(interactive.header.hasMediaAttachment, true);
        assert.equal(interactive.header.title, 'ⓘ TikTok');
        assert.equal(interactive.header.videoMessage.mimetype, 'video/mp4');
        assert.equal(interactive.body.text, '@creator');
        assert.equal(interactive.footer.text, 'Cody AI ⚉ • crysnovax.com');
        assert.deepEqual(interactive.nativeFlowMessage, { buttons: [] });
        assert.equal(interactive.contextInfo.stanzaId, 'quoted-video');
        assert.equal(relayed[0][2].messageId, 'interactive-media-id');
    } finally {
        restorePlogme();
    }
});

test('interactive downloader video does not duplicate an existing @ prefix', async () => {
    const restorePlogme = installPlogmeMock();
    let card;
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        waUploadToServer: async () => {},
        relayMessage: async (_chat, content) => { card = content.interactiveMessage; }
    };
    try {
        await socialDl.sendInteractiveDownloaderVideo(sock, { chat: 'chat' }, {
            buffer: Buffer.from('mp4-bytes'), author: '@creator'
        }, { provider: 'TikTok' });
        assert.equal(card.body.text, '@creator');
        assert.equal(card.footer.text, 'Cody AI ⚉ • crysnovax.com');
    } finally {
        restorePlogme();
    }
});

test('YouTube URL downloader delegates MP4 delivery to the shared sender', async () => {
    const commandPath = require.resolve('../src/Commands/Downloader/Stream YouTube');
    const originalDownload = socialDl.downloadYouTube;
    const originalSender = socialDl.sendDownloadedMedia;
    const url = 'https://youtu.be/abc12345678';
    const media = { buffer: Buffer.from('youtube-mp4'), mimetype: 'video/mp4', author: '@channel' };
    const downloads = [];
    const deliveries = [];
    const replies = [];
    socialDl.downloadYouTube = async suppliedUrl => { downloads.push(suppliedUrl); return media; };
    socialDl.sendDownloadedMedia = async (...args) => { deliveries.push(args); return { sent: 1, total: 1, failed: 0, interactive: true }; };
    delete require.cache[commandPath];
    const command = require(commandPath);
    const sock = {};
    const message = { chat: 'chat', key: { id: 'youtube-request' } };
    try {
        await command.execute(sock, message, { args: [url], reply: async text => replies.push(text) });
        assert.deepEqual(downloads, [url]);
        assert.equal(deliveries.length, 1);
        assert.equal(deliveries[0][0], sock);
        assert.equal(deliveries[0][1], message);
        assert.deepEqual(deliveries[0][2], { ...media, platform: 'youtube', originalUrl: url });
        assert.equal(deliveries[0][3], '🎬 *YouTube Downloader*');
        assert.deepEqual(replies, []);
    } finally {
        socialDl.downloadYouTube = originalDownload;
        socialDl.sendDownloadedMedia = originalSender;
        delete require.cache[commandPath];
    }
});

test('generic sender uses the shared pintsearch-style interactive carousel for multiple images', async () => {
    const images = [
        { buffer: Buffer.from('one'), mimetype: 'image/jpeg', url: 'https://cdn.example.com/one.jpg' },
        { buffer: Buffer.from('two'), mimetype: 'image/jpeg', url: 'https://cdn.example.com/two.jpg' }
    ];
    const originalCarousel = carouselMessage.sendImageCarousel;
    let carouselCall;
    carouselMessage.sendImageCarousel = async options => { carouselCall = options; };
    try {
        const result = await socialDl.sendDownloadedMedia({ sendMessage: async () => { throw new Error('separate images should not be sent'); } }, { chat: 'chat', key: {} }, {
            mediaType: 'photo', title: 'Carousel', platform: 'threads', originalUrl: 'https://threads.net/@user/post/abc', images
        }, 'Threads');
        assert.equal(result.carousel, true);
        assert.equal(result.sent, 2);
        assert.equal(carouselCall.from, 'chat');
        assert.deepEqual(carouselCall.images, images);
        assert.equal(carouselCall.buttonUrl, 'https://threads.net/@user/post/abc');
        assert.match(carouselCall.bodyText, /Swipe through 2 images below/);
        assert.equal(carouselCall.cardFooterText, 'threads · CODY AI');
    } finally { carouselMessage.sendImageCarousel = originalCarousel; }
});

test('TikTok downloader sends a multi-image result through the shared carousel sender', async () => {
    const images = [
        { buffer: Buffer.from('tiktok-image-one'), mimetype: 'image/jpeg' },
        { buffer: Buffer.from('tiktok-image-two'), mimetype: 'image/jpeg' }
    ];
    const { command, restore } = loadWithStub('../src/Commands/Downloader/Tikd', 'downloadTikTok', async () => ({ mediaType: 'photo', images, title: 'TikTok carousel' }));
    const originalCarousel = carouselMessage.sendImageCarousel;
    let carouselCall;
    carouselMessage.sendImageCarousel = async options => { carouselCall = options; };
    const { sock, sent } = mockSock();
    const replies = [];
    try {
        await command.execute(sock, { chat: 'chat', key: {} }, { args: ['https://www.tiktok.com/@user/photo/123'], reply: async value => replies.push(value) });
        assert.deepEqual(carouselCall.images, images);
        assert.equal(sent.some(([, payload]) => payload.image), false);
        assert.equal(sent.some(([, payload]) => payload.video), false);
        assert.deepEqual(replies, []);
    } finally { restore(); carouselMessage.sendImageCarousel = originalCarousel; }
});

test('CapCut tv2, X, and the Facebook share carousel delegate photo results to the shared media sender', async () => {
    const commands = [
        ['../src/Commands/Downloader/Capcut', 'downloadUniversal', 'https://www.capcut.com/tv2/ZSGGSQqYV/', '⬇️ *CapCut Downloader*'],
        ['../src/Commands/Downloader/X', 'downloadUniversal', 'https://x.com/user/status/123', '⬇️ *X/Twitter Downloader*'],
        ['../src/Commands/Downloader/FB streaming', 'downloadFacebook', 'https://www.facebook.com/share/19K3iUgUis/', '📘 *Facebook Downloader*']
    ];
    const images = [{ buffer: Buffer.from('photo-one'), mimetype: 'image/jpeg' }, { buffer: Buffer.from('photo-two'), mimetype: 'image/png' }];
    for (const [file, downloadMethod, url, caption] of commands) {
        const originalDownload = socialDl[downloadMethod];
        const originalSender = socialDl.sendDownloadedMedia;
        const downloaded = [];
        socialDl[downloadMethod] = async suppliedUrl => { downloaded.push(suppliedUrl); return { mediaType: 'photo', images }; };
        const delivered = [];
        socialDl.sendDownloadedMedia = async (...args) => { delivered.push(args); return { sent: 2, total: 2, failed: 0, carousel: true }; };
        const commandPath = require.resolve(file);
        delete require.cache[commandPath];
        const command = require(commandPath);
        const { sock } = mockSock();
        try {
            await command.execute(sock, { chat: 'chat', key: {} }, { args: [url], reply: async () => {} });
            assert.deepEqual(downloaded, [url]);
            assert.equal(delivered.length, 1);
            assert.equal(delivered[0][2].mediaType, 'photo');
            assert.equal(delivered[0][3], caption);
        } finally {
            socialDl[downloadMethod] = originalDownload;
            socialDl.sendDownloadedMedia = originalSender;
            delete require.cache[commandPath];
        }
    }
});

const shortDramaCommands = [
    ['dramabox', 'DramaBox', 'https://sharet.dramabox.com/play?bid=42000021648&cid=701326021&cindex=23&lan=en'],
    ['dramafren', 'DramaFren', 'https://dramafren.org/watch/example/'],
    ['goodshort', 'GoodShort', 'https://www.goodshort.com/episode/example-31001365025/067-17989995'],
    ['flextv', 'FlexTV', 'https://www.flextv.cc/episodes/episode-1-a-pinch-of-little-witch-A3zjDM5ZXY'],
    ['moboreels', 'MoboReels', 'https://www.moboreels.com/episode/daddy-will-you-love-me-112418322-01'],
    ['reelshort', 'ReelShort', 'https://www.reelshort.com/en/embed/6aafa7fc530d47585a054f74-aqthox3d16'],
    ['anydrama', 'AnyDrama', 'https://any-drama.com/en/watch/shortmax-mommy-im-not-lyingupdating-18550'],
    ['shortmax', 'ShortMax', 'https://www.shorttv.live/episode/mommy-im-not-lying-18550-1'],
    ['flickreels', 'FlickReels', 'https://www.flickreels.net/playlist/drama/12345/episode-1']
];

test('new social-dl platform commands recognize their provider links', () => {
    for (const [name, , url] of shortDramaCommands) {
        const command = require(`../src/Commands/Downloader/${name}`);
        assert.equal(command.name, name);
        assert.equal(command.findUrl(`download this: ${url}`), url);
    }
    const dramabox = require('../src/Commands/Downloader/dramabox');
    assert.equal(dramabox.findUrl('https://sharet.dramabox.com/play?bid=42000021648&cid=701326021&cindex=23&lan=en'), shortDramaCommands[0][2]);
    assert.equal(dramabox.findUrl('https://www.dramaboxdb.com/ep/42000021648_title/701326021_Episode-24'), 'https://www.dramaboxdb.com/ep/42000021648_title/701326021_Episode-24');
});

test('new social-dl platform commands use universal save and deliver video media', async () => {
    const restorePlogme = installPlogmeMock();
    try {
        for (const [name, label, url] of shortDramaCommands) {
            const { command, restore } = loadWithStub(`../src/Commands/Downloader/${name}`, 'downloadUniversal', async (suppliedUrl, options) => {
                assert.equal(suppliedUrl, url);
                assert.deepEqual(options, { quality: 'best', lan: 'en' });
                return { buffer: Buffer.from(`${name}-video`), title: `${label} episode`, author: `@${name}`, platform: name === 'reelshort' ? 'anydrama' : name, mimetype: 'video/mp4', extension: 'mp4', mediaType: 'video' };
            });
            const { sock, sent } = mockSock();
            const replies = [];
            try {
                await command.execute(sock, { chat: 'chat', key: {} }, { args: [url, '--best', '--lan', 'en'], reply: async value => replies.push(value) });
                const video = sent.find(([, payload]) => payload.interactiveMessage?.header?.videoMessage);
                assert.ok(video, `${name} should send an interactive video payload`);
                const interactive = video[1].interactiveMessage;
                assert.equal(interactive.header.videoMessage.mimetype, 'video/mp4');
                assert.equal(interactive.header.title, `ⓘ ${name === 'reelshort' ? 'AnyDrama' : label}`);
                assert.equal(interactive.body.text, `@${name}`);
                assert.deepEqual(replies, []);
            } finally { restore(); }
        }
    } finally {
        restorePlogme();
    }
});

test('short-drama commands support quality/lang aliases and reject unsupported flags', async () => {
    const url = shortDramaCommands[0][2];
    const calls = [];
    const { command, restore } = loadWithStub('../src/Commands/Downloader/dramabox', 'downloadUniversal', async (suppliedUrl, options) => {
        calls.push({ suppliedUrl, options });
        return { buffer: Buffer.from('video'), title: 'DramaBox episode', platform: 'dramabox', mimetype: 'video/mp4', extension: 'mp4', mediaType: 'video' };
    });
    const { sock } = mockSock();
    const replies = [];
    try {
        await command.execute(sock, { chat: 'chat', key: {} }, { args: [url, '--quality', '720p', '--lang', 'id', '--no-watermark'], reply: async value => replies.push(value) });
        assert.deepEqual(calls, [{ suppliedUrl: url, options: { quality: '720p', lan: 'id', noWatermark: true } }]);

        await command.execute(sock, { chat: 'chat', key: {} }, { args: [url, '--unknown'], reply: async value => replies.push(value) });
        assert.equal(calls.length, 1);
        assert.match(replies[0], /Unsupported option: --unknown/);
        assert.match(replies[0], /--best/);
    } finally { restore(); }
});


test('HLS and MPD source metadata use an MP4 output extension', () => {
    assert.equal(socialDl.universalOutputExtension({ downloadExtension: 'm3u8' }), 'mp4');
    assert.equal(socialDl.universalOutputExtension({ downloadExtension: 'mpd' }), 'mp4');
    assert.equal(socialDl.universalOutputExtension({ downloadExtension: 'm4v' }), 'm4v');
    assert.equal(socialDl.universalOutputExtension({ downloadExtension: 'm3u8' }, true), 'm3u8');
});
