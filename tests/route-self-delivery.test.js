'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { loadRoute } = require('../lib/bridge');
const { sendModerationNotice } = require('../src/Plugin/moderationControl');

const nativeSource = fs.readFileSync(path.join(__dirname, 'fixtures', 'route-bundle-native.js'), 'utf8');
const packedBundle = zlib.gzipSync(Buffer.from(nativeSource, 'utf8')).toString('base64').split('').reverse().join('');

const GROUP = '120363000000000000@g.us';
const SELF = '5559999@lid';
const TARGET = '1111111@lid';
const ADMIN = '2222222@lid';
const OTHER = '3333333@lid';

const PARTICIPANTS = [
    { id: SELF, phoneNumber: '15559999@s.whatsapp.net', admin: 'admin' },
    { id: TARGET, phoneNumber: '15551111@s.whatsapp.net', admin: null },
    { id: ADMIN, phoneNumber: '15552222@s.whatsapp.net', admin: 'admin' },
    { id: OTHER, phoneNumber: '15553333@s.whatsapp.net', admin: null },
];

const LID_FOR_PN = {
    '15559999@s.whatsapp.net': SELF,
    '15551111@s.whatsapp.net': TARGET,
    '15552222@s.whatsapp.net': ADMIN,
    '15553333@s.whatsapp.net': OTHER,
};

function createSocket() {
    const encrypted = [];
    const nodes = [];
    const publicSent = [];
    const sock = {
        user: { id: '15559999:12@s.whatsapp.net', lid: '5559999:12@lid' },
        groupMetadata: async () => ({ participants: PARTICIPANTS.map(participant => ({ ...participant })) }),
        signalRepository: {
            lidMapping: {
                getLIDForPN: async jid => LID_FOR_PN[jid] || null,
            },
            encryptMessage: async ({ jid }) => {
                encrypted.push(jid);
                return { type: 'msg', ciphertext: Buffer.from('encrypted') };
            },
        },
        sendNode: async node => {
            nodes.push(node);
        },
        sendMessage: async (...args) => {
            publicSent.push(args);
            return { key: { id: `public-${publicSent.length}` } };
        },
    };
    return { sock, encrypted, nodes, publicSent };
}

function createGitplog() {
    let seq = 0;
    return {
        generateMessageID: () => `route-test-${++seq}`,
        encodeWAMessage: raw => Buffer.from(JSON.stringify(raw)),
    };
}

async function loadTestRoute() {
    const originalFetch = global.fetch;
    global.fetch = async () => ({ ok: true, text: async () => packedBundle });
    const state = createSocket();
    try {
        await loadRoute(state.sock, createGitplog(), { url: 'https://route.test', key: 'test' });
    } finally {
        global.fetch = originalFetch;
    }
    return state;
}

test('ptag loop delivers to target and sender primary device without other participants', async () => {
    const { sock, encrypted, nodes } = await loadTestRoute();
    const targets = [TARGET, ADMIN, OTHER];

    for (const jid of targets) {
        const text = `⚉ ptag @${jid.split('@')[0]}`;
        await sock.route(GROUP, { include: [jid, SELF], self: true }, { text, mentions: [jid] }, { delay: 0 });
    }

    assert.equal(nodes.length, 6);
    assert.equal(encrypted.length, 6);
    assert.equal(encrypted.some(jid => jid.includes(':12@')), false);
    assert.equal(encrypted.filter(jid => jid === SELF).length, 3);
    for (let index = 0; index < targets.length; index++) {
        const pair = nodes.slice(index * 2, index * 2 + 2).map(node => node.attrs.participant);
        assert.deepEqual(new Set(pair), new Set([SELF, targets[index]]));
    }
});

test('automatic self copy uses the primary device identity', async () => {
    const { sock, encrypted, nodes } = await loadTestRoute();

    await sock.route(GROUP, { include: [TARGET], self: true }, { text: 'notice' }, { delay: 0 });

    assert.deepEqual(nodes.map(node => node.attrs.participant).sort(), [SELF, TARGET].sort());
    assert.equal(encrypted.includes('5559999:12@lid'), false);
    assert.equal(encrypted.filter(jid => jid === SELF).length, 1);
});

test('explicit sender include works with sender pin and self disabled', async () => {
    const { sock, nodes } = await loadTestRoute();

    await sock.route(GROUP, { include: ['15551111@s.whatsapp.net', '15559999@s.whatsapp.net'], self: false }, { text: 'notice' }, { delay: 0 });
    assert.deepEqual(nodes.map(node => node.attrs.participant).sort(), [SELF, TARGET].sort());

    const second = await loadTestRoute();
    await second.sock.route(GROUP, { include: [TARGET], self: false }, { text: 'notice' }, { delay: 0 });
    assert.deepEqual(second.nodes.map(node => node.attrs.participant), [TARGET]);
});

test('sender gets the secret moderation notice copy without a public duplicate', async () => {
    const { sock, encrypted, nodes, publicSent } = await loadTestRoute();

    await sendModerationNotice(sock, GROUP, 'antilink', {
        text: '@1111111 link removed',
        mentions: [TARGET],
    }, { modeOverride: 'secret' });

    const recipients = nodes.map(node => node.attrs.participant).sort();
    assert.deepEqual(recipients, [ADMIN, TARGET, SELF].sort());
    assert.equal(publicSent.length, 0);
    assert.equal(encrypted.some(jid => jid.includes(':12@')), false);
});
