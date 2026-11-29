'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

global.prefix = '.';
const lockgc = require('../src/Commands/Group/lockgc');
const unlockgc = require('../src/Commands/Group/unlock');

test('legacy pre-router no longer emits the PLOGME toggled-off response', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../?.js'), 'utf8');
    assert.equal(source.includes('is toggled OFF by plogme'), false);
    assert.equal(source.includes('isCommandToggled(cmdName)'), false);
});

test('privileged @Cody messages are not discarded before the Plogme handoff', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../?.js'), 'utf8');
    assert.match(source, /m\.\__privilegedMentionSuppressed\s*=\s*await/);
    assert.doesNotMatch(source, /if\s*\(m\.\__privilegedMentionSuppressed\)\s*return\s*;/);
});

function makeGroupSocket() {
    const calls = [];
    return {
        calls,
        user: { id: 'bot@s.whatsapp.net' },
        async groupMetadata(chat) {
            calls.push(['groupMetadata', chat]);
            return {
                subject: 'Existing subject',
                desc: 'Existing description',
                participants: [{ id: 'bot@s.whatsapp.net', admin: 'admin' }],
            };
        },
        async groupSettingUpdate(chat, setting) {
            calls.push(['groupSettingUpdate', chat, setting]);
        },
        async groupUpdateSubject(...args) {
            calls.push(['groupUpdateSubject', ...args]);
        },
        async groupUpdateDescription(...args) {
            calls.push(['groupUpdateDescription', ...args]);
        },
        async sendMessage(chat, content) {
            calls.push(['sendMessage', chat, content]);
        },
    };
}

function commandMessage() {
    return {
        chat: 'group@g.us',
        key: { remoteJid: 'group@g.us', fromMe: false, id: 'command-id' },
    };
}

test('lockgc and unlockgc use inverse group settings', async () => {
    const sock = makeGroupSocket();
    const replies = [];
    const m = commandMessage();

    await lockgc.execute(sock, m, {
        isGroupAdmin: true,
        reply: text => replies.push(text),
    });
    await unlockgc.execute(sock, m, {
        isGroupAdmin: true,
        reply: text => replies.push(text),
    });

    assert.deepEqual(
        sock.calls.filter(call => call[0] === 'groupSettingUpdate').map(call => call[2]),
        ['locked', 'unlocked'],
    );
    assert.equal(sock.calls.some(call => call[0] === 'groupUpdateSubject'), false);
    assert.equal(sock.calls.some(call => call[0] === 'groupUpdateDescription'), false);
    assert.equal(replies.length, 2);
});

test('unlockgc refuses to change settings when the bot is not an admin', async () => {
    const sock = makeGroupSocket();
    sock.groupMetadata = async () => ({ participants: [{ id: 'bot@s.whatsapp.net', admin: null }] });
    const replies = [];

    await unlockgc.execute(sock, commandMessage(), {
        isGroupAdmin: true,
        reply: text => replies.push(text),
    });

    assert.equal(sock.calls.some(call => call[0] === 'groupSettingUpdate'), false);
    assert.match(replies[0], /Make me an admin/i);
});
