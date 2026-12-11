'use strict';

// The agent must narrate real action steps, understand "group status" as a
// status post (not a chat message), grep its own source instead of guessing,
// and not attach a file just because the message says "send".
process.env.OWNER_NUMBER = process.env.OWNER_NUMBER || '2348000000000';

const assert = require('node:assert/strict');
const test = require('node:test');
const plogme = require('../src/Commands/Core/plogme.js');

const chat = `agent-natural-scope-${process.pid}@g.us`;
const owner = '2348000000000@s.whatsapp.net';

test.after(() => {
    plogme.setMode(chat, 'tag');
    plogme.setEnabled(chat, false);
    plogme.clearMemory(chat);
});

test('reasoning steps drop reply-meta talk and keep real actions', () => {
    assert.equal(plogme.naturalReasoningStep('We need to respond as PLOGME, short, sharp, friendly.'), '');
    assert.equal(plogme.naturalReasoningStep('The user wants a short friendly answer about the bot.'), '');
    assert.equal(
        plogme.naturalReasoningStep('Searching the library for group status posting.'),
        'Searching the library for group status posting.'
    );
    assert.equal(
        plogme.naturalReasoningStep('I need to grep the source for sendGroupStatus.'),
        'Grep the source for sendGroupStatus.'
    );
});

test('group status posts the exact text to the group status, not the chat', async () => {
    const statusCalls = [];
    const chatCalls = [];
    const sock = {
        sendGroupStatus: async (jid, payload) => {
            statusCalls.push({ jid, payload });
            return { key: { id: 'status-1' } };
        },
        sendMessage: async (...args) => { chatCalls.push(args); return { key: { id: 'chat-1' } }; }
    };
    const replies = [];
    const res = await plogme.executeIntent(
        sock,
        { chat: '120363000000000001@g.us', key: { id: 'group-status-key' }, sender: owner },
        {
            authorized: true,
            silentProgress: true,
            reply: async value => { replies.push(String(value)); },
            sendMessage: sock.sendMessage
        },
        { action: 'group_status', text: 'test' }
    );
    assert.equal(res.handled, true);
    assert.equal(statusCalls.length, 1);
    assert.equal(statusCalls[0].jid, '120363000000000001@g.us');
    assert.equal(statusCalls[0].payload.text, 'test');
    assert.equal(chatCalls.length, 0, 'the status text is never sent as a chat message');
    assert.match(replies.join(' '), /group status/i);
});

test('the word send alone does not attach a file', async () => {
    const sent = [];
    const sock = {
        sendMessage: async (chatJid, content) => {
            sent.push({ chatJid, content });
            return { key: { id: 'send-key' } };
        }
    };
    const handled = await plogme.handleControlIntent(
        sock,
        { chat: '120363000000000001@g.us', key: { id: 'send-key' }, sender: owner },
        { authorized: true, reply: async () => {}, sendMessage: sock.sendMessage },
        'send a group status saying test'
    );
    assert.equal(handled, false, 'the file route must not claim this message');
    assert.equal(sent.some(item => item.content?.document), false);
});

test('contribute mode answers a plainly directed task without a name', async () => {
    plogme.setMode(chat, 'contribute');
    plogme.setEnabled(chat, true);
    plogme.addToMemory(chat, 'assistant', 'Ready when you need me.', { sender: 'bot@s.whatsapp.net' });
    let replied = '';
    const handled = await plogme.execute(
        { user: { id: 'bot@s.whatsapp.net' }, sendMessage: async () => {}, sendPresenceUpdate: async () => {} },
        {
            chat,
            isGroup: true,
            sender: owner,
            mentionedJid: [],
            message: { conversation: 'post a group status saying test' },
            key: { id: `directed-${process.pid}` }
        },
        {
            engagementAskAI: async () => JSON.stringify({ engage: true, directed: true }),
            classifyIntent: async () => ({ action: 'chat', reply: 'On it.' }),
            chatAskAI: async () => 'On it.',
            askAI: async () => 'On it.',
            reply: async value => { replied = String(value); }
        }
    );
    assert.equal(handled, true);
    assert.match(replied, /on it/i);
});

test('contribute mode stays silent when the judge says the message is not directed', async () => {
    plogme.setMode(chat, 'contribute');
    plogme.setEnabled(chat, true);
    let replied = '';
    let asked = 0;
    const handled = await plogme.execute(
        { user: { id: 'bot@s.whatsapp.net' }, sendMessage: async () => {}, sendPresenceUpdate: async () => {} },
        {
            chat,
            isGroup: true,
            sender: owner,
            mentionedJid: [],
            message: { conversation: 'what time does the shop close today?' },
            key: { id: `undirected-${process.pid}` }
        },
        {
            engagementAskAI: async () => JSON.stringify({ engage: true, directed: false }),
            classifyIntent: async () => { asked += 1; return { action: 'chat', reply: 'Nine.' }; },
            chatAskAI: async () => { asked += 1; return 'Nine.'; },
            askAI: async () => { asked += 1; return 'Nine.'; },
            reply: async value => { replied = String(value); }
        }
    );
    assert.equal(handled, false);
    assert.equal(replied, '');
    assert.equal(asked, 0);
});
