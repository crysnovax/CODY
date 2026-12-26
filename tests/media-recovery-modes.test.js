'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { smsg } = require('../library/serialize');

const MEDIA_CASES = [
    ['image', 'imageMessage', { mimetype: 'image/jpeg' }, {}],
    ['video', 'videoMessage', { mimetype: 'video/mp4' }, {}],
    ['gif', 'videoMessage', { mimetype: 'video/mp4', gifPlayback: true }, {}],
    ['sticker', 'stickerMessage', { mimetype: 'image/webp' }, {}],
    ['audio', 'audioMessage', { mimetype: 'audio/ogg', ptt: true }, { ptt: true }],
];

function fullMedia(base, extra) {
    return {
        ...base,
        ...extra,
        mediaKey: Buffer.from('media-key'),
        directPath: '/media/original',
        url: 'https://mmg.whatsapp.net/original',
        fileLength: 128,
    };
}

function makeMediaSocket(expected) {
    const calls = [];
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        decodeJid: jid => jid,
        groupMetadata: async () => ({ participants: [] }),
        downloadMediaMessage: async envelope => {
            calls.push(envelope);
            const media = Object.values(envelope.message || {})[0];
            if (!media?.directPath && !media?.url) {
                throw new Error('No valid media URL or directPath present in message');
            }
            return Buffer.from(expected);
        },
    };
    return { sock, calls };
}

for (const [label, messageType, stripped, extra] of MEDIA_CASES) {
    test(`direct ${label} media recovers the original when the direct path is missing`, async () => {
        const chat = 'media@g.us';
        const id = `direct-${label}`;
        const original = {
            key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id },
            message: { [messageType]: fullMedia(stripped, extra) },
        };
        const { sock, calls } = makeMediaSocket(label);
        const store = { messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]) };
        const m = await smsg(sock, {
            key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id },
            message: { [messageType]: { ...stripped, ...extra } },
        }, store);
        assert.equal(typeof m.download, 'function');
        assert.deepEqual(await m.download(), Buffer.from(label));
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1].message, original.message);
    });

    test(`quoted ${label} media recovers the original when the direct path is missing`, async () => {
        const chat = 'media@g.us';
        const id = `quoted-${label}`;
        const original = {
            key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id },
            message: { [messageType]: fullMedia(stripped, extra) },
        };
        const { sock, calls } = makeMediaSocket(label);
        const store = { messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]) };
        const m = await smsg(sock, {
            key: { remoteJid: chat, participant: 'user@s.whatsapp.net', fromMe: false, id: `cmd-${label}` },
            message: {
                extendedTextMessage: {
                    text: '.cmd',
                    contextInfo: {
                        remoteJid: chat,
                        participant: 'user@s.whatsapp.net',
                        stanzaId: id,
                        quotedMessage: { [messageType]: { ...stripped, ...extra } },
                    },
                },
            },
        }, store);
        assert.equal(typeof m.quoted.download, 'function');
        assert.deepEqual(await m.quoted.download(), Buffer.from(label));
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1].message, original.message);
    });
}

const originalCwd = process.cwd();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-modes-'));
process.chdir(tempDir);
const control = require(path.join(originalCwd, 'src/Plugin/moderationControl.js'));
const antimode = require(path.join(originalCwd, 'src/Commands/Admin/antimode.js'));
const GROUP = '120363000000000099@g.us';
const ADMIN = { id: 'admin@s.whatsapp.net', lid: 'admin@lid', admin: 'superadmin' };
const FLAGGED = { id: '15550001@s.whatsapp.net', lid: 'flagged@lid', phoneNumber: '15550001@s.whatsapp.net', admin: null };
const MEMBER = { id: '15550002@s.whatsapp.net', lid: 'member@lid', admin: null };

function modeSocket({ failRoute = false } = {}) {
    const sent = [];
    const routed = [];
    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        groupMetadata: async () => ({ participants: [ADMIN, FLAGGED, MEMBER] }),
        sendMessage: async (...args) => { sent.push(args); return { key: { id: 'sent' } }; },
        route: async (...args) => {
            routed.push(args);
            if (failRoute) throw new Error('route failed');
            return [{ jid: 'x', id: 'routed' }];
        },
    };
    return { sock, sent, routed };
}

test.after(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
});

test('moderation response modes route, print, and suppress independently per feature', async () => {
    control.setModerationMode(GROUP, 'print');
    let socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'public' });
    assert.equal(socket.sent.length, 1);
    assert.equal(socket.routed.length, 0);

    control.setModerationMode(GROUP, 'secret');
    socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', {
        text: 'restricted',
        mentions: [FLAGGED.id],
    }, { quoted: { key: { id: 'q1', remoteJid: GROUP, participant: FLAGGED.id } } });
    assert.equal(socket.sent.length, 0);
    assert.equal(socket.routed.length, 1);
    const [chat, scope, content] = socket.routed[0];
    assert.equal(chat, GROUP);
    assert.deepEqual(scope, { include: ['admin@lid', 'flagged@lid'], self: false });
    assert.equal(content.text, 'restricted');
    assert.equal(content.contextInfo.stanzaId, 'q1');

    control.setModerationMode(GROUP, 'none');
    socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'none' });
    assert.equal(socket.sent.length, 0);
    assert.equal(socket.routed.length, 0);

    control.setModerationMode(GROUP, 'secret');
    control.setModerationMode(GROUP, 'print', 'antiword');
    socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'public override' });
    assert.equal(socket.sent.length, 1);
    assert.equal(socket.routed.length, 0);

    socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antilink', { text: 'secret inherit' });
    assert.equal(socket.sent.length, 0);
    assert.equal(socket.routed.length, 1);

    control.setModerationMode(GROUP, 'none', 'antiword');
    socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'none override' });
    assert.equal(socket.sent.length, 0);
    assert.equal(socket.routed.length, 0);
});

test('restricted moderation delivery is deduplicated, admins only without a flagged user, and fails closed', async () => {
    control.setModerationMode(GROUP, 'secret');
    let socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antigm', { text: 'admin is flagged', mentions: [ADMIN.id] });
    assert.deepEqual(socket.routed[0][1], { include: ['admin@lid'], self: false });

    socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiraid', { text: 'admins only' });
    assert.deepEqual(socket.routed[0][1], { include: ['admin@lid'], self: false });

    socket = modeSocket({ failRoute: true });
    const result = await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'fail closed', mentions: [FLAGGED.id] });
    assert.equal(result, null);
    assert.equal(socket.sent.length, 0);
});

test('global /antimode accepts -s, -p, and -n', async () => {
    const replies = [];
    const reply = async text => replies.push(text);
    await antimode.execute({}, { chat: GROUP }, { args: ['-s'], reply, prefix: '.' });
    assert.equal(control.getModerationMode(GROUP), 'secret');
    await antimode.execute({}, { chat: GROUP }, { args: ['-n'], reply, prefix: '.' });
    assert.equal(control.getModerationMode(GROUP), 'none');
    await antimode.execute({}, { chat: GROUP }, { args: ['-p'], reply, prefix: '.' });
    assert.equal(control.getModerationMode(GROUP), 'print');
});
