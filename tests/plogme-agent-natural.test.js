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

test('eval_js runs inside the bot with the live sock and m in scope', async () => {
    const sent = [];
    const sock = {
        sendMessage: async (chatJid, payload) => {
            sent.push({ chatJid, payload });
            return { key: { id: 'eval-send' } };
        }
    };
    const m = { chat: '120363000000000001@g.us', key: { id: 'eval-key' } };
    const result = await plogme.runJavaScriptInBot(
        "await sock.sendMessage(m.chat, { text: 'Test', groupStatus: true }); 'posted'",
        sock,
        m,
        {}
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chatJid, m.chat);
    assert.equal(sent[0].payload.text, 'Test');
    assert.equal(sent[0].payload.groupStatus, true);
    assert.match(result.output, /posted/);
});

test('the classifier knows that eval_js has the live socket and group status is real', () => {
    const prompt = plogme.buildClassifierPrompt('run this code with eval');
    assert.match(prompt, /eval_js runs INSIDE the bot/);
    assert.match(prompt, /sock\.sendMention/);
    assert.match(prompt, /Never send a bare\/raw LID as message text/);
    assert.match(prompt, /groupStatus: true/);
    assert.match(prompt, /COMPOUND REQUEST/);
    assert.match(prompt, /never answer with the code pasted back/i);
});

test('eval_js exposes sock.sendMention and sends a structured LID mention', async () => {
    const sent = [];
    const sock = { sendMessage: async (chatJid, payload) => { sent.push({ chatJid, payload }); return { key: { id: 'eval-mention-send' } }; } };
    const m = { chat: '120363000000000001@g.us', key: { id: 'eval-mention-key' } };
    const result = await plogme.runJavaScriptInBot(
        "await sock.sendMention(m.chat, 'Please review this', ['120495928283239@lid']); 'tagged'",
        sock, m, {}
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(typeof sock.sendMention, 'function');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chatJid, m.chat);
    assert.equal(sent[0].payload.text, 'Please review this @120495928283239');
    assert.deepEqual(sent[0].payload.mentions, ['120495928283239@lid']);
});

test('send_message automatically tags the referenced participant with structured metadata', async () => {
    const mentionCalls = [];
    const sock = {
        sendMessage: async () => { throw new Error('sendMessage should not bypass sendMention'); },
        sendMention: async (...args) => { mentionCalls.push(args); return { key: { id: 'agent-mention-send' } }; }
    };
    const chat = `agent-mention-${process.pid}@g.us`;
    const m = { chat, isGroup: true, mentionedJid: ['120495928283239@lid'], key: { id: 'agent-mention-key' } };
    const result = await plogme.executeIntent(sock, m, {
        userRequest: 'Tag him and send Please review this', reply: async () => {}
    }, { action: 'send_message', text: 'Please review this' });
    assert.equal(result.verified, true);
    assert.equal(mentionCalls.length, 1);
    assert.equal(mentionCalls[0][0], chat);
    assert.equal(mentionCalls[0][1], 'Please review this');
    assert.deepEqual(mentionCalls[0][2], ['120495928283239@lid']);
});

test('narration converts a known raw LID tag into structured mention metadata', async () => {
    const calls = [];
    const m = { mentionedJid: ['120495928283239@lid'] };
    const narrated = plogme.withNaturalToolNarration({
        naturalLanguage: true,
        narrateAI: async () => 'Promoting @120495928283239 now.',
        reply: async (...args) => calls.push(args)
    }, 'promote the mentioned user', {}, m);
    await narrated.reply('Promoting user now.');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'Promoting @120495928283239 now.');
    assert.deepEqual(calls[0][1], { mentions: ['120495928283239@lid'] });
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
