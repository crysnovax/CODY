'use strict';

// Mode "contribute" must reply only when Cody is addressed (mention, quote or
// its name). The chat judge may add a short contribution, but it must never
// turn an ordinary message into a full reply. (@crysnovax—FIX12-11-26)
process.env.OWNER_NUMBER = process.env.OWNER_NUMBER || '2348000000000';

const assert = require('node:assert/strict');
const test = require('node:test');
const plogme = require('../src/Commands/Core/plogme.js');

const chat = `contribute-scope-${process.pid}@s.whatsapp.net`;
const owner = '2348000000000@s.whatsapp.net';
const guest = '2348111111111@s.whatsapp.net';

test.after(() => {
    plogme.setMode(chat, 'tag');
    plogme.setEnabled(chat, false);
    plogme.clearMemory(chat);
});

const makeSock = () => ({
    user: { id: 'bot@s.whatsapp.net' },
    sendMessage: async () => {},
    sendPresenceUpdate: async () => {}
});

test('contribute mode ignores a judge verdict on an untagged guest message', async () => {
    plogme.setMode(chat, 'contribute');
    plogme.setEnabled(chat, true);
    // A recent answer from Cody makes this a live thread, which is exactly the
    // case that used to widen the reply to every following message.
    plogme.addToMemory(chat, 'assistant', 'The deployment finished at 5pm.', { sender: 'bot@s.whatsapp.net' });
    let replied = '';
    let asked = 0;
    const handled = await plogme.execute(
        makeSock(),
        {
            chat,
            isGroup: true,
            sender: guest,
            mentionedJid: [],
            message: { conversation: 'What time does the shop close today?' },
            key: { id: `scope-guest-${process.pid}` }
        },
        {
            engagementAskAI: async () => JSON.stringify({ engage: true, contribute: false, funny: false, reaction: '' }),
            askAI: async () => { asked += 1; return 'Nine in the evening.'; },
            chatAskAI: async () => { asked += 1; return 'Nine in the evening.'; },
            classifyIntent: async () => ({ action: 'chat', reply: 'Nine in the evening.' }),
            reply: async value => { replied = String(value); }
        }
    );
    assert.equal(handled, false, 'an untagged guest message must not be answered in contribute mode');
    assert.equal(replied, '');
    assert.equal(asked, 0, 'no chat model call happens for an unaddressed message');
});

test('contribute mode still answers when Cody is called by name', async () => {
    plogme.setMode(chat, 'contribute');
    plogme.setEnabled(chat, true);
    let replied = '';
    const handled = await plogme.execute(
        makeSock(),
        {
            chat,
            isGroup: true,
            sender: owner,
            mentionedJid: [],
            message: { conversation: 'Cody, what time does the shop close today?' },
            key: { id: `scope-owner-${process.pid}` }
        },
        {
            engagementAskAI: async () => JSON.stringify({ engage: false, contribute: false, funny: false, reaction: '' }),
            classifyIntent: async () => ({ action: 'chat', reply: 'Nine in the evening.' }),
            chatAskAI: async () => 'Nine in the evening.',
            askAI: async () => 'Nine in the evening.',
            reply: async value => { replied = String(value); }
        }
    );
    assert.equal(handled, true);
    assert.match(replied, /nine/i);
});
