'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const CASES = [
    ['image', 'imageMessage', { mimetype: 'image/jpeg' }],
    ['video', 'videoMessage', { mimetype: 'video/mp4' }],
    ['gif', 'videoMessage', { mimetype: 'video/mp4', gifPlayback: true }],
    ['audio', 'audioMessage', { mimetype: 'audio/ogg; codecs=opus', ptt: true }],
    ['sticker', 'stickerMessage', { mimetype: 'image/webp' }],
    ['document', 'documentMessage', { mimetype: 'application/pdf', fileName: 'file.pdf' }],
];

function fullMedia(base) {
    return {
        ...base,
        mediaKey: Buffer.from('media-key'),
        directPath: '/media/original',
        url: 'https://mmg.whatsapp.net/original',
        fileLength: 128,
    };
}

function quotedTarget(type, media, id, chat = 'chat@s.whatsapp.net') {
    return {
        mtype: type,
        key: { remoteJid: chat, fromMe: false, id },
        chat,
        caption: media.caption || '',
        text: media.caption || '',
        mimetype: media.mimetype,
        fakeObj: {
            key: { remoteJid: chat, fromMe: false, id },
            message: { [type]: media },
        },
    };
}

function makeSock() {
    const calls = { downloads: [], updates: [], sends: [] };
    const sock = {
        downloadMediaMessage: async envelope => {
            calls.downloads.push(envelope);
            const media = Object.values(envelope.message || {})[0];
            if (!media?.mediaKey || (!media.url && !media.directPath)) {
                throw new Error('No valid media URL or directPath present in message');
            }
            return Buffer.from('decoded-media');
        },
        updateMediaMessage: async envelope => {
            calls.updates.push(envelope);
            const media = Object.values(envelope.message || {})[0];
            if (!media?.mediaKey) throw new Error('missing media key');
            media.directPath = '/media/reuploaded';
            media.url = 'https://mmg.whatsapp.net/reuploaded';
            return envelope;
        },
        sendMessage: async (...args) => {
            calls.sends.push(args);
            return { key: { id: 'sent' } };
        },
    };
    return { sock, calls };
}

const { downloadQuotedMedia } = require('../src/Utils/media-message');
const { storeBestMessage } = require('../src/Plugin/messageCache');
const savestatus = require('../src/Commands/Owner/savestatus');

for (const [label, type, stripped] of CASES) {
    test(`quoted ${label} media recovers the stored original when the quote has no path`, async () => {
        const id = `stored-${label}`;
        const chat = 'chat@s.whatsapp.net';
        const original = {
            key: { remoteJid: chat, fromMe: false, id },
            message: { [type]: fullMedia(stripped) },
        };
        const store = { messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]) };
        const target = quotedTarget(type, { ...stripped }, id, chat);
        const { sock, calls } = makeSock();
        const command = {
            chat,
            key: { id: `cmd-${label}`, remoteJid: chat },
            message: { extendedTextMessage: { text: '.savestatus' } },
            quoted: target,
        };

        const buffer = await downloadQuotedMedia(sock, target, { store, requestEnvelope: command });
        assert.equal(buffer.toString(), 'decoded-media');
        assert.equal(calls.downloads.length, 2);
        assert.equal(calls.downloads[1].message[type].url, 'https://mmg.whatsapp.net/original');
    });

    test(`quoted ${label} media asks the phone to re-upload when mediaKey exists but path is missing`, async () => {
        const target = quotedTarget(type, { ...stripped, mediaKey: Buffer.from('media-key') }, `retry-${label}`);
        const { sock, calls } = makeSock();
        const command = {
            chat: target.chat,
            key: { id: `cmd-retry-${label}`, remoteJid: target.chat },
            message: { extendedTextMessage: { text: '.sticker' } },
            quoted: target,
        };

        const buffer = await downloadQuotedMedia(sock, target, { requestEnvelope: command });
        assert.equal(buffer.toString(), 'decoded-media');
        assert.equal(calls.updates.length, 1);
        assert.ok(calls.updates[0].message[type]);
        assert.equal(calls.updates[0].message[type].mediaKey.toString(), 'media-key');
    });

    test(`savestatus saves ${label} media without the missing URL error`, async () => {
        const id = `save-${label}`;
        const chat = 'chat@s.whatsapp.net';
        const caption = label === 'image' || label === 'video' || label === 'document' ? 'caption' : '';
        const strippedMedia = { ...stripped, ...(caption ? { caption } : {}) };
        const original = {
            key: { remoteJid: chat, fromMe: false, id },
            message: { [type]: fullMedia(strippedMedia) },
        };
        const store = { messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]) };
        const { sock, calls } = makeSock();
        const replies = [];
        const target = quotedTarget(type, strippedMedia, id, chat);
        const command = {
            chat,
            key: { id: `save-cmd-${label}`, remoteJid: chat },
            message: { extendedTextMessage: { text: '.savestatus' } },
            quoted: target,
        };

        await savestatus.execute(sock, command, {
            store,
            reply: async value => replies.push(value),
        });

        assert.deepEqual(replies, []);
        const sent = calls.sends.find(([, content]) => content?.image || content?.video || content?.audio || content?.sticker || content?.document);
        assert.ok(sent, `expected media send for ${label}`);
        assert.equal(sent[1][label === 'gif' ? 'video' : label].toString(), 'decoded-media');
    });
}

test('status payload stored only in the sidecar is recoverable for savestatus', async () => {
    const id = 'status-image-1';
    const original = {
        key: { remoteJid: 'status@broadcast', participant: 'author@s.whatsapp.net', fromMe: false, id },
        message: { imageMessage: fullMedia({ mimetype: 'image/jpeg', caption: 'my status' }) },
    };
    const store = {};
    storeBestMessage(store, original);

    const target = quotedTarget(
        'imageMessage',
        { mimetype: 'image/jpeg' },
        id,
        'author@s.whatsapp.net',
    );
    const { sock, calls } = makeSock();
    const command = {
        chat: 'author@s.whatsapp.net',
        key: { id: 'status-cmd-1', remoteJid: 'author@s.whatsapp.net' },
        message: { extendedTextMessage: { text: '.savestatus' } },
        quoted: target,
    };

    const buffer = await downloadQuotedMedia(sock, target, { store, requestEnvelope: command });
    assert.equal(buffer.toString(), 'decoded-media');
    assert.equal(calls.downloads.at(-1).message.imageMessage.caption, 'my status');
});

test.after(() => {
    Module._load = originalLoad;
    if (tempRoot) {
        process.chdir(previousCwd);
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});

const previousCwd = process.cwd();
let tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-media-global-'));
fs.mkdirSync(path.join(tempRoot, 'database'), { recursive: true });
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'chalk') {
        return { cyan: value => value, green: value => value, magenta: value => value, red: value => value };
    }
    if (request === './configManager' && parent?.filename?.endsWith('/src/Plugin/statusHandler.js')) {
        return { getVar: (_key, fallback) => fallback };
    }
    return originalLoad.call(this, request, parent, isMain);
};
let statusHandler;
try {
    process.chdir(tempRoot);
    const handlerPath = require.resolve('../src/Plugin/statusHandler.js');
    delete require.cache[handlerPath];
    statusHandler = require(handlerPath);
} finally {
    process.chdir(previousCwd);
    Module._load = originalLoad;
}

test('status handler stores status media and auto-save falls back when downloadStatus loses the path', async () => {
    fs.writeFileSync(
        path.join(tempRoot, 'database', 'autosavestatus.json'),
        JSON.stringify({ enabled: false, mode: 'chat', target: 'archive@g.us' }),
        'utf8',
    );
    const id = 'status-fallback-1';
    const full = {
        key: { remoteJid: 'status@broadcast', participant: 'author@s.whatsapp.net', fromMe: false, id },
        message: { imageMessage: fullMedia({ mimetype: 'image/jpeg', caption: 'stored status' }) },
    };
    const sparse = {
        key: { remoteJid: 'status@broadcast', participant: 'author@s.whatsapp.net', fromMe: false, id },
        message: { imageMessage: { mimetype: 'image/jpeg', caption: 'stored status' } },
    };
    const store = {};
    const { sock, calls } = makeSock();
    sock.store = store;
    sock.downloadStatus = async () => {
        throw new Error('No valid media URL or directPath present in message');
    };
    sock.sendMessage = async (...args) => {
        calls.sends.push(args);
        return { key: { id: 'sent' } };
    };

    // Simulate the status callback storing the original envelope.
    const originalLoadNow = Module._load;
    let listener;
    Module._load = function load(request, parent, isMain) {
        if (request === 'chalk') {
            return { cyan: value => value, green: value => value, magenta: value => value, red: value => value };
        }
        if (request === './configManager' && parent?.filename?.endsWith('/src/Plugin/statusHandler.js')) {
            return { getVar: (_key, fallback) => fallback };
        }
        return originalLoadNow.call(this, request, parent, isMain);
    };
    const handlerPath = require.resolve('../src/Plugin/statusHandler.js');
    delete require.cache[handlerPath];
    let handler;
    try {
        process.chdir(tempRoot);
        handler = require(handlerPath);
    } finally {
        process.chdir(previousCwd);
        Module._load = originalLoadNow;
    }
    const unsub = handler.setupStatusHandler({
        ws: { on() {} },
        ev: { on() {}, off() {} },
        store,
        onStatusMessage: fn => {
            listener = fn;
            return () => {};
        },
        viewStatus: async () => {},
        likeStatus: async () => {},
    });
    assert.equal(typeof listener, 'function');
    await listener({ message: full, authorJid: 'author@s.whatsapp.net', kind: 'status' });
    unsub?.();

    // A later sparse quote/update can now recover the stored original.
    fs.writeFileSync(
        path.join(tempRoot, 'database', 'autosavestatus.json'),
        JSON.stringify({ enabled: true, mode: 'chat', target: 'archive@g.us' }),
        'utf8',
    );
    calls.sends.length = 0;
    const saved = await handler.autoSaveStatus(sock, {
        kind: 'status',
        message: sparse,
    });
    assert.equal(saved, true);
    const archived = calls.sends.find(([jid, content]) => jid === 'archive@g.us' && content?.image);
    assert.ok(archived, 'expected archive media message');
    assert.equal(archived[1].image.toString(), 'decoded-media');
});
