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

function modeSocket({ failRoute = false, participants = [ADMIN, FLAGGED, MEMBER], user = { id: 'bot@s.whatsapp.net' } } = {}) {
    const sent = [];
    const routed = [];
    const sock = {
        user,
        groupMetadata: async () => ({ participants }),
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
    assert.equal(socket.routed.length, 2);
    const included = socket.routed.map(([, scope]) => scope.include[0]);
    assert.deepEqual(included, ['admin@lid', 'flagged@lid']);
    assert.equal(included.includes('member@lid'), false);
    for (const [chat, scope, content, options] of socket.routed) {
        assert.equal(chat, GROUP);
        assert.equal(scope.self, false);
        assert.deepEqual(options, { delay: 0 });
        assert.equal(content.text, 'restricted');
        assert.equal(content.contextInfo.stanzaId, 'q1');
    }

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
    assert.equal(socket.routed.length, 1);
    assert.deepEqual(socket.routed[0][1], { include: ['admin@lid'], self: false });

    socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiraid', { text: 'admins only' });
    assert.equal(socket.routed.length, 1);
    assert.deepEqual(socket.routed[0][1], { include: ['admin@lid'], self: false });

    socket = modeSocket({ failRoute: true });
    const result = await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'fail closed', mentions: [FLAGGED.id] });
    assert.equal(result, null);
    assert.equal(socket.sent.length, 0);
});

test('legacy silent maps to restricted delivery, not delete-only', async () => {
    control.setModerationSilent(GROUP, true, 'antiword');
    assert.equal(control.getModerationMode(GROUP, 'antiword'), 'secret');
    let socket = modeSocket();
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', {
        text: 'legacy',
        mentions: [FLAGGED.id],
    });
    assert.equal(socket.sent.length, 0);
    assert.deepEqual(socket.routed.map(([, scope]) => scope.include[0]), ['admin@lid', 'flagged@lid']);

    control.setModerationSilent(GROUP, true);
    assert.equal(control.getModerationMode(GROUP), 'secret');
    control.setModerationSilent(GROUP, false);
    assert.equal(control.getModerationMode(GROUP), 'print');
});

test('the bot receives a self copy only when it is an admin or flagged', async () => {
    const BOT_ADMIN = { id: 'bot@s.whatsapp.net', lid: 'bot@lid', admin: 'admin' };
    const botUser = { id: 'bot@s.whatsapp.net', lid: 'bot@lid' };

    control.setModerationMode(GROUP, 'secret');
    let socket = modeSocket({ participants: [BOT_ADMIN, FLAGGED, MEMBER], user: botUser });
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'self admin', mentions: [FLAGGED.id] });
    assert.deepEqual(socket.routed.map(([, scope]) => ({ include: scope.include, self: scope.self })), [
        { include: ['flagged@lid'], self: false },
        { include: ['bot@lid'], self: true },
    ]);

    socket = modeSocket({ user: botUser });
    await control.sendModerationNotice(socket.sock, GROUP, 'antiword', { text: 'no self', mentions: [FLAGGED.id] });
    assert.equal(socket.routed.some(([, scope]) => scope.self === true), false);
    assert.deepEqual(socket.routed.map(([, scope]) => scope.include[0]), ['admin@lid', 'flagged@lid']);
});

test('global /antimode accepts -s, -p, and -n with minimal output', async () => {
    const replies = [];
    const reply = async text => replies.push(text);
    await antimode.execute({}, { chat: GROUP }, { args: ['-s'], reply, prefix: '.' });
    assert.equal(control.getModerationMode(GROUP), 'secret');
    assert.equal(replies.at(-1), 'Mode: -s');
    await antimode.execute({}, { chat: GROUP }, { args: ['-n'], reply, prefix: '.' });
    assert.equal(control.getModerationMode(GROUP), 'none');
    assert.equal(replies.at(-1), 'Mode: -n');
    await antimode.execute({}, { chat: GROUP }, { args: ['-p'], reply, prefix: '.' });
    assert.equal(control.getModerationMode(GROUP), 'print');
    assert.equal(replies.at(-1), 'Mode: -p');
    await antimode.execute({}, { chat: GROUP }, { args: ['silent'], reply, prefix: '.' });
    assert.equal(control.getModerationMode(GROUP), 'secret');
    assert.equal(replies.at(-1), 'Mode: -s');
    await antimode.execute({}, { chat: GROUP }, { args: ['status'], reply, prefix: '.' });
    assert.equal(replies.at(-1), 'Mode: -s');
    assert.doesNotMatch(replies.join('\n'), /whisper|secret delivery|antimode silent|Per-system|Notice mode/i);
});
