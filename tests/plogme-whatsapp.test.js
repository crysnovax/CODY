'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const plogme = require('../src/Commands/Core/plogme');
const runtime = require('../src/Commands/Core/plogme-agent-runtime');
const live = require('../src/Commands/Core/plogme-whatsapp');

test('live group state reports WhatsApp metadata rather than local command history', async () => {
    const replies = [];
    const sock = {
        user: { id: '999@s.whatsapp.net', name: 'Cody' },
        groupMetadata: async () => ({
            subject: 'Live Group', owner: '1@s.whatsapp.net', restrict: true, announce: false,
            participants: [{ id: '999@s.whatsapp.net', admin: 'admin' }, { id: '1@s.whatsapp.net' }]
        })
    };
    const result = await plogme.executeIntent(sock, { chat: '123@g.us', isGroup: true, sender: 'owner@s.whatsapp.net' }, {
        authorized: true, reply: async value => replies.push(String(value))
    }, { action: 'live_group_state' });
    assert.equal(result.verified, true);
    assert.equal(result.outputs.settings.settingsLocked, true);
    assert.equal(result.outputs.settings.announcementOnly, false);
    assert.match(replies.at(-1), /LIVE WHATSAPP GROUP STATE/);
    assert.match(replies.at(-1), /Settings locked:\* YES/);
});

test('live socket inspection and contact lookup use active socket capabilities', async () => {
    const replies = [];
    const sock = {
        user: { id: '999@s.whatsapp.net', name: 'Cody' },
        sendMessage: async () => ({ key: { id: 'socket-message' } }),
        groupMetadata: async () => ({}),
        onWhatsApp: async jid => [{ jid, exists: true }]
    };
    const connection = await plogme.executeIntent(sock, { chat: '123@s.whatsapp.net', sender: 'owner@s.whatsapp.net' }, { authorized: true, reply: async value => replies.push(String(value)) }, { action: 'live_connection_state' });
    assert.equal(connection.verified, true);
    assert.equal(connection.outputs.capabilities.sendMessage, true);
    const contact = await plogme.executeIntent(sock, { chat: '123@s.whatsapp.net', sender: 'owner@s.whatsapp.net' }, { authorized: true, reply: async value => replies.push(String(value)) }, { action: 'live_contact_info', jid: '234@s.whatsapp.net' });
    assert.equal(contact.verified, true);
    assert.equal(contact.outputs.registered, true);
    assert.match(replies.join('\n'), /LIVE WHATSAPP CONNECTION/);
});

test('native sticker and sticker-pack actions verify WhatsApp delivery keys', async () => {
    const sent = [];
    const sock = {
        sendMessage: async (jid, payload, options) => {
            sent.push({ jid, payload, options });
            return { key: { id: `delivery-${sent.length}` } };
        }
    };
    const sticker = await live.sendSticker(sock, { jid: '123@g.us', source: 'data:image/webp;base64,AA==' });
    assert.equal(sticker.ok, true);
    assert.equal(Buffer.isBuffer(sent[0].payload.sticker), true);
    const pack = await live.sendStickerPack(sock, { jid: '123@g.us', name: 'Test Pack', stickers: ['https://cdn.example/sticker.webp'] });
    assert.equal(pack.ok, true);
    assert.equal(sent[1].payload.stickers.length, 1);
});

test('live mutations remain privileged and the tool catalog exposes the separation', async () => {
    assert.equal(runtime.toolInfo('live_group_state').readonly, true);
    assert.equal(runtime.toolInfo('send_sticker').mutating, true);
    const replies = [];
    const result = await plogme.executeIntent({}, { chat: '123@g.us', sender: 'ordinary@s.whatsapp.net' }, { reply: async value => replies.push(String(value)) }, { action: 'send_sticker', source: 'data:image/webp;base64,AA==' });
    assert.equal(result.verified, false);
    assert.match(replies.at(-1), /authorized Plogme execution context/i);
});

test('continuity ledger distinguishes current intent from verified result', () => {
    const chat = `live-ledger-${process.pid}@g.us`;
    plogme.clearMemory(chat);
    plogme.recordIntentMemory(chat, 'check whether the group is locked', { action: 'live_group_state' }, { verified: true, outputs: { settingsLocked: true } });
    const meta = plogme.getMemoryMeta(chat);
    assert.equal(meta.workingSet.lastIntent.action, 'live_group_state');
    assert.equal(meta.workingSet.lastResult.state, 'verified');
    assert.match(plogme.buildPrompt(chat, 'what did you find?', {}), /CURRENT CONTINUITY LEDGER/);
    plogme.clearMemory(chat);
});

test('message state keeps quoted WhatsApp context separate from the active request', () => {
    const state = live.messageState({
        key: { id: 'm1', remoteJid: '123@g.us', participant: '1@s.whatsapp.net' },
        mtype: 'extendedTextMessage', text: 'send this sticker',
        quoted: { key: { id: 'q1', participant: '2@s.whatsapp.net' }, mtype: 'stickerMessage', text: '' }
    }, '123@g.us');
    assert.equal(state.id, 'm1');
    assert.equal(state.quoted.type, 'stickerMessage');
    assert.equal(state.quoted.id, 'q1');
});
