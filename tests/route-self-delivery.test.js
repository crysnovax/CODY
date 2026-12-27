'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { loadRoute, patchRouteSource, ROUTE_MARK, ROUTE_PATCH_VERSION } = require('../lib/bridge');
const { sendModerationNotice } = require('../src/Plugin/moderationControl');

const nativeSource = fs.readFileSync(path.join(__dirname, 'fixtures', 'route-bundle-native.js'), 'utf8');
const packedBundle = zlib.gzipSync(Buffer.from(nativeSource, 'utf8')).toString('base64').split('').reverse().join('');

const GROUP = '120363000000000000@g.us';
const SELF = '5559999@lid';
const SELF_PN = '15559999@s.whatsapp.net';
const SELF_SENDER_DEVICE = '5559999:12@lid';
const TARGET = '1111111@lid';
const TARGET_DEVICE = '1111111:4@lid';
const ADMIN = '2222222@lid';
const OTHER = '3333333@lid';

const PARTICIPANTS = [
    { id: SELF, phoneNumber: SELF_PN, admin: 'admin' },
    { id: TARGET, phoneNumber: '15551111@s.whatsapp.net', admin: null },
    { id: ADMIN, phoneNumber: '15552222@s.whatsapp.net', admin: 'admin' },
    { id: OTHER, phoneNumber: '15553333@s.whatsapp.net', admin: null },
];

const LID_FOR_PN = {
    [SELF_PN]: SELF,
    '15551111@s.whatsapp.net': TARGET,
    '15552222@s.whatsapp.net': ADMIN,
    '15553333@s.whatsapp.net': OTHER,
};

const DEVICES = {
    '5559999': [{ jid: SELF }, { jid: SELF_SENDER_DEVICE }],
    '1111111': [{ jid: TARGET }, { jid: TARGET_DEVICE }],
    '2222222': [{ jid: ADMIN }],
    '3333333': [{ jid: OTHER }],
};

function createSocket({ oldRoute = null } = {}) {
    const encrypted = [];
    const nodes = [];
    const publicSent = [];
    const sessionChecks = [];
    const sock = {
        user: { id: '15559999:12@s.whatsapp.net', lid: SELF_SENDER_DEVICE },
        authState: { creds: {} },
        groupMetadata: async () => ({
            addressingMode: 'lid',
            participants: PARTICIPANTS.map(participant => ({ ...participant })),
        }),
        getUSyncDevices: async jids => {
            const result = [];
            for (const jid of jids) {
                const user = String(jid).split('@')[0].split(':')[0];
                result.push(...(DEVICES[user] || []));
            }
            return result;
        },
        assertSessions: async jids => {
            sessionChecks.push(jids.slice());
        },
        signalRepository: {
            lidMapping: {
                getLIDForPN: async jid => LID_FOR_PN[jid] || null,
            },
            encryptMessage: async ({ jid, data }) => {
                encrypted.push({ jid, payload: data });
                return { type: 'msg', ciphertext: Buffer.from('encrypted:' + jid) };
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
    if (oldRoute) sock.route = oldRoute;
    return { sock, encrypted, nodes, publicSent, sessionChecks };
}

function createGitplog() {
    let seq = 0;
    return {
        generateMessageID: () => `route-test-${++seq}`,
        encodeWAMessage: raw => raw,
    };
}

async function loadTestRoute(options = {}) {
    const originalFetch = global.fetch;
    let fetchedUrl = null;
    let fetchOptions = null;
    global.fetch = async (url, init) => {
        fetchedUrl = url;
        fetchOptions = init;
        return { ok: true, text: async () => packedBundle };
    };
    const state = createSocket(options);
    try {
        await loadRoute(state.sock, createGitplog(), { url: 'https://route.test', key: 'test' });
    } finally {
        global.fetch = originalFetch;
    }
    return { ...state, fetchedUrl, fetchOptions };
}

function participantJids(stanza) {
    const participants = stanza.content.find(node => node.tag === 'participants');
    assert.ok(participants, 'stanza has a participants fanout');
    return participants.content.map(node => node.attrs.jid);
}

function skmsgNode(stanza) {
    return stanza.content.find(node => node.tag === 'enc' && node.attrs.type === 'skmsg');
}

function encTypeFor(encrypted, jid) {
    const entries = encrypted.filter(entry => entry.jid === jid);
    assert.equal(entries.length, 1, `one encryption for ${jid}`);
    return entries[0];
}

test('patch replaces the native attach and marks the loaded route', async () => {
    const patched = patchRouteSource(nativeSource);
    assert.match(patched, /__codyRoute\.attach/);
    const state = await loadTestRoute();
    assert.equal(state.sock.route[ROUTE_MARK], ROUTE_PATCH_VERSION);
    assert.equal(typeof state.fetchedUrl, 'string');
    assert.equal(state.fetchOptions.cache, 'no-store');
});

test('loader replaces an old native route with the patched route', async () => {
    let oldCalled = 0;
    const oldRoute = async () => {
        oldCalled += 1;
        return [];
    };
    const state = await loadTestRoute({ oldRoute });
    assert.equal(oldCalled, 0);
    assert.notEqual(state.sock.route, oldRoute);
    assert.equal(state.sock.route[ROUTE_MARK], ROUTE_PATCH_VERSION);

    await state.sock.route(GROUP, { include: [TARGET, SELF], self: true }, { text: 'ptag' }, { delay: 0 });
    assert.equal(state.nodes.length, 1);
    assert.deepEqual(new Set(participantJids(state.nodes[0])), new Set([TARGET, TARGET_DEVICE, SELF]));
});

test('ptag loop delivers to target and sender primary device without other participants', async () => {
    const { sock, encrypted, nodes, publicSent, sessionChecks } = await loadTestRoute();
    const targets = [TARGET, ADMIN, OTHER];

    for (const jid of targets) {
        const text = `⚉ ptag @${jid.split('@')[0]}`;
        await sock.route(GROUP, { include: [jid, SELF], self: true }, { text, mentions: [jid] }, { delay: 0 });
    }

    assert.equal(nodes.length, targets.length);
    assert.equal(publicSent.length, 0);
    assert.equal(encrypted.some(entry => entry.jid.includes(':12@')), false);
    assert.equal(sessionChecks.length, targets.length);
    assert.equal(sessionChecks[0].includes(SELF), true);
    assert.equal(sessionChecks[0].includes(SELF_SENDER_DEVICE), false);

    for (let index = 0; index < targets.length; index++) {
        const jid = targets[index];
        const stanza = nodes[index];
        assert.equal(stanza.attrs.to, GROUP);
        assert.equal(stanza.attrs.type, 'text');
        assert.equal(stanza.attrs.addressing_mode, 'lid');
        assert.equal(stanza.attrs.participant, undefined);
        const marker = skmsgNode(stanza);
        assert.ok(marker);
        assert.equal(marker.content, undefined);

        const expected = jid === TARGET ? [TARGET, TARGET_DEVICE, SELF] : [jid, SELF];
        assert.deepEqual(new Set(participantJids(stanza)), new Set(expected));
        for (const other of targets.filter(item => item !== jid)) {
            assert.equal(participantJids(stanza).some(recipient => recipient.includes(other.split('@')[0])), false);
        }

        const expectedText = `⚉ ptag @${jid.split('@')[0]}`;
        const primaryCopy = encTypeFor(encrypted, jid);
        assert.equal(primaryCopy.payload.extendedTextMessage.text, expectedText);
        assert.equal(primaryCopy.payload.deviceSentMessage, undefined);
        if (jid === TARGET) {
            const companionCopy = encTypeFor(encrypted, TARGET_DEVICE);
            assert.equal(companionCopy.payload.extendedTextMessage.text, expectedText);
            assert.equal(companionCopy.payload.deviceSentMessage, undefined);
        }
    }

    const senderCopies = encrypted.filter(entry => entry.jid === SELF);
    assert.equal(senderCopies.length, targets.length);
    for (const copy of senderCopies) {
        assert.equal(copy.payload.deviceSentMessage.destinationJid, GROUP);
        assert.ok(copy.payload.deviceSentMessage.message.extendedTextMessage.text.startsWith('⚉ ptag @'));
        assert.ok(copy.payload.deviceSentMessage.message.messageContextInfo.messageSecret);
        assert.ok(copy.payload.messageContextInfo.messageSecret);
    }
    assert.equal(encrypted.some(entry => entry.jid === SELF_SENDER_DEVICE), false);
});

test('automatic self copy uses the primary phone device 0', async () => {
    const { sock, encrypted, nodes } = await loadTestRoute();

    await sock.route(GROUP, { include: [TARGET], self: true }, { text: 'notice' }, { delay: 0 });

    assert.equal(nodes.length, 1);
    assert.deepEqual(new Set(participantJids(nodes[0])), new Set([TARGET, TARGET_DEVICE, SELF]));
    assert.equal(encrypted.some(entry => entry.jid === SELF_SENDER_DEVICE), false);
    assert.equal(encrypted.filter(entry => entry.jid === SELF).length, 1);
    const selfPayload = encrypted.find(entry => entry.jid === SELF).payload;
    assert.equal(selfPayload.deviceSentMessage.message.extendedTextMessage.text, 'notice');
    const targetPayload = encrypted.find(entry => entry.jid === TARGET).payload;
    assert.equal(targetPayload.extendedTextMessage.text, 'notice');
    assert.equal(targetPayload.deviceSentMessage, undefined);
});

test('explicit sender include works with sender pin and self disabled', async () => {
    const { sock, nodes, encrypted } = await loadTestRoute();

    await sock.route(GROUP, { include: ['15551111@s.whatsapp.net', SELF_PN], self: false }, { text: 'notice' }, { delay: 0 });
    assert.equal(nodes.length, 1);
    assert.deepEqual(new Set(participantJids(nodes[0])), new Set([TARGET, TARGET_DEVICE, SELF]));
    assert.equal(encrypted.some(entry => entry.jid === SELF_SENDER_DEVICE), false);

    const second = await loadTestRoute();
    await second.sock.route(GROUP, { include: [TARGET], self: false }, { text: 'notice' }, { delay: 0 });
    assert.equal(second.nodes.length, 1);
    assert.deepEqual(participantJids(second.nodes[0]), [TARGET, TARGET_DEVICE]);
    assert.equal(second.encrypted.some(entry => entry.jid === SELF), false);
});

test('sender gets the secret moderation notice copy without a public duplicate', async () => {
    const { sock, encrypted, nodes, publicSent } = await loadTestRoute();

    await sendModerationNotice(sock, GROUP, 'antilink', {
        text: '@1111111 link removed',
        mentions: [TARGET],
    }, { modeOverride: 'secret' });

    assert.equal(nodes.length, 3);
    const recipients = nodes.flatMap(participantJids).sort();
    assert.deepEqual(recipients, [ADMIN, SELF, TARGET, TARGET_DEVICE].sort());
    const targetStanza = nodes.find(node => participantJids(node).includes(TARGET));
    assert.deepEqual(new Set(participantJids(targetStanza)), new Set([TARGET, TARGET_DEVICE]));
    const selfStanza = nodes.find(node => participantJids(node).includes(SELF));
    assert.deepEqual(participantJids(selfStanza), [SELF]);
    assert.equal(publicSent.length, 0);
    assert.equal(encrypted.some(entry => entry.jid.includes(':12@')), false);
    const selfPayload = encrypted.find(entry => entry.jid === SELF).payload;
    assert.equal(selfPayload.deviceSentMessage.destinationJid, GROUP);
    assert.equal(selfPayload.deviceSentMessage.message.extendedTextMessage.text, '@1111111 link removed');
});
