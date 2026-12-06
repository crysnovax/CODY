'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const plogme = require('../src/Commands/Core/plogme');
const { registerCommand } = require('../src/Plugin/crysCmd');

registerCommand({
    name: 'play',
    alias: ['listen'],
    desc: 'Download YouTube audio and send it as playable audio',
    category: 'Music',
    usage: '.play <song title or URL>',
    examples: ['.play Assurance by Davido'],
    argsSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
    execute: async () => {}
});
registerCommand({
    name: 'location',
    alias: ['loc'],
    desc: 'Share a current location or find a place',
    category: 'Tools',
    usage: '.location <place> | reply to an address',
    argsSchema: { type: 'object', properties: { place: { type: 'string' }, latitude: { type: 'number' }, longitude: { type: 'number' } } },
    execute: async () => {}
});
registerCommand({
    name: 'menu',
    alias: ['help'],
    desc: 'Show the real CODY AI menu',
    category: 'Bot',
    execute: async () => {}
});

test('live command catalog describes music and location tools', () => {
    const catalog = plogme.commandToolCatalog();
    const play = catalog.find(tool => tool.name === 'play');
    const location = catalog.find(tool => tool.name === 'location');

    assert.equal(play.category, 'Music');
    assert.match(play.description, /audio/i);
    assert.match(play.usage, /song title/i);
    assert.deepEqual(play.examples, ['.play Assurance by Davido']);
    assert.deepEqual(play.parameters.required, ['query']);
    assert.equal(location.category, 'Tools');
    assert.match(location.description, /location/i);
});

test('classifier prompt gives the model structured tools, not only command names', () => {
    const prompt = plogme.buildClassifierPrompt('Okay now play Assurance by Davido');
    assert.match(prompt, /AVAILABLE COMMAND TOOLS/);
    assert.match(prompt, /"name":"play"/);
    assert.match(prompt, /"description":"Download YouTube audio/);
    assert.match(prompt, /READY-MADE SEND PAYLOADS/);
    assert.match(prompt, /trigger its normal sending behavior instead of recreating/);
    assert.match(prompt, /clarify/);
});

test('classifier accepts a model-selected play command from the tool catalog', async () => {
    let prompt = '';
    const intent = await plogme.classifyIntent('Okay now play Assurance by Davido', {}, '', async value => {
        prompt = value;
        return JSON.stringify({ action: 'run_command', command: 'play', args: 'Assurance by Davido' });
    });

    assert.match(prompt, /Assurance by Davido/);
    assert.deepEqual(intent, {
        action: 'run_command',
        command: 'play',
        args: 'Assurance by Davido'
    });
});

test('direct menu requests resolve to the registered command without asking the model', async () => {
    let modelCalls = 0;
    const command = require('../src/Plugin/crysCmd').getCommand('menu');
    const original = command.execute;
    const replies = [];
    let executions = 0;
    command.execute = async (_sock, _message, { reply }) => {
        executions++;
        await reply('REAL_REGISTERED_MENU');
    };
    try {
        for (const request of ['Cody menu please', 'I said run menu']) {
            const intent = await plogme.classifyIntent(request, {}, '', async () => {
                modelCalls++;
                return JSON.stringify({ action: 'chat', reply: 'invented menu' });
            });
            assert.deepEqual(intent, { action: 'run_command', command: 'menu', args: '' });
            const result = await plogme.executeIntent({}, { chat: 'menu-test@s.whatsapp.net' }, {
                authorized: true,
                userRequest: request,
                reply: async text => replies.push(String(text))
            }, intent);
            assert.equal(result.verified, true);
        }
    } finally {
        command.execute = original;
    }
    assert.equal(modelCalls, 0);
    assert.equal(executions, 2);
    assert.equal(replies.filter(text => text === 'REAL_REGISTERED_MENU').length, 2);
    assert.equal(replies.some(text => /invented menu/i.test(text)), false);
});

test('slash-prefixed place commands route deterministically and preserve the place argument', async () => {
    const command = require('../src/Plugin/crysCmd').getCommand('location');
    const original = command.execute;
    const calls = [];
    const replies = [];
    command.execute = async (_sock, _message, { args }) => calls.push([...args]);
    try {
        for (const request of ['/location Abia', 'run /location Abia', 'No fool run /location Abia']) {
            const intent = await plogme.classifyIntent(request, {}, '', async () => {
                assert.fail('Explicit location command should not require model classification');
            });
            assert.deepEqual(intent, { action: 'run_command', command: 'location', args: 'Abia' });
            const result = await plogme.executeIntent({}, { chat: 'location-route@s.whatsapp.net' }, {
                authorized: true,
                userRequest: request,
                reply: async text => replies.push(String(text))
            }, intent);
            assert.equal(result.verified, true);
        }
    } finally {
        command.execute = original;
    }
    assert.deepEqual(calls, [['Abia'], ['Abia'], ['Abia']]);
    assert.deepEqual(replies, []);
});

test('menu explanations remain classifier questions rather than command invocations', async () => {
    let modelCalls = 0;
    const intent = await plogme.classifyIntent('Cody, what does the menu command show?', {}, '', async () => {
        modelCalls++;
        return JSON.stringify({ action: 'chat', reply: 'It shows the registered commands.' });
    });
    assert.deepEqual(intent, { action: 'chat', reply: 'It shows the registered commands.' });
    assert.equal(modelCalls, 1);
});

test('classifier converts a misclassified location message into a dedicated location action', async () => {
    const intent = await plogme.classifyIntent('Okay start by sending location', {}, '', async () => JSON.stringify({
        action: 'send_message',
        jid: '157114836242558@lid',
        text: 'Starting to send your location now...'
    }));
    assert.deepEqual(intent, { action: 'send_location' });
});

test('send_location never claims or sends fabricated device-current coordinates', async () => {
    const replies = [];
    const sent = [];
    const result = await plogme.executeIntent({ sendMessage: async (...args) => sent.push(args) }, {
        chat: '12036301234567890@g.us', isGroup: true
    }, {
        userRequest: 'send my current location',
        reply: async text => replies.push(String(text))
    }, { action: 'send_location' });
    assert.equal(result.verified, false);
    assert.equal(result.needsInput, true);
    assert.deepEqual(sent, []);
    assert.match(replies.join('\n'), /can’t access your device’s live GPS/i);
});

test('registered `.location live` explains GPS limits without sending fixed coordinates', async () => {
    const location = require('../src/Commands/Tools/location');
    const sent = [];
    const replies = [];
    await location.execute({ sendMessage: async (...args) => sent.push(args) }, {
        chat: 'live-location-test@s.whatsapp.net'
    }, {
        args: ['live'],
        reply: async text => replies.push(String(text))
    });
    assert.deepEqual(sent, []);
    assert.match(replies.join('\n'), /can’t access your device’s live GPS/i);
});

test('generic text sends ignore an unrequested @lid destination', async () => {
    const sent = [];
    const result = await plogme.executeIntent({
        sendMessage: async (...args) => { sent.push(args); return { key: { id: 'msg-1' } }; }
    }, { chat: '12036301234567890@g.us' }, {
        idempotencyKey: `generic-send-${Date.now()}`,
        userRequest: 'send this update here',
        reply: async () => {}
    }, {
        action: 'send_message',
        jid: '157114836242558@lid',
        text: 'Starting to send your location now...'
    });
    assert.equal(result.verified, true);
    assert.equal(sent[0][0], '12036301234567890@g.us');
});

test('direct text sends preserve the supplied payload exactly', async () => {
    const sent = [];
    const replies = [];
    const exactPayload = '\n  exact template payload\nwith original spacing  \n';
    const result = await plogme.executeIntent({
        sendMessage: async (...args) => { sent.push(args); return { key: { id: 'msg-exact-payload' } }; }
    }, { chat: 'exact-payload@s.whatsapp.net' }, {
        idempotencyKey: `exact-send-${Date.now()}`,
        userRequest: 'send this exact payload unchanged',
        reply: async text => replies.push(String(text))
    }, {
        action: 'send_message',
        text: exactPayload
    });

    assert.equal(result.verified, true);
    assert.equal(sent[0][1].text, exactPayload);
    assert.deepEqual(result.outputs, { messageId: 'msg-exact-payload', jid: 'exact-payload@s.whatsapp.net' });
    assert.deepEqual(replies, []);
});

test('successful and duplicate message sends keep delivery receipts internal', async () => {
    const replies = [];
    const sent = [];
    const chat = `silent-send-${Date.now()}@s.whatsapp.net`;
    const opts = {
        authorized: true,
        userRequest: 'send silent delivery regression payload',
        reply: async text => replies.push(String(text))
    };
    const intent = { action: 'send_message', text: 'exact ready-made payload' };
    const sock = { sendMessage: async (...args) => { sent.push(args); return { key: { id: 'internal-only-message-id' } }; } };

    const first = await plogme.executeIntent(sock, { chat, sender: chat }, opts, intent);
    const duplicate = await plogme.executeIntent(sock, { chat, sender: chat }, opts, intent);

    assert.equal(first.verified, true);
    assert.deepEqual(first.outputs, { messageId: 'internal-only-message-id', jid: chat });
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(duplicate.outputs, first.outputs);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][1].text, 'exact ready-made payload');
    assert.deepEqual(replies, []);
});

test('ambiguous requests can return clarification without executing a command', async () => {
    const replies = [];
    const result = await plogme.executeIntent({}, { chat: 'test@s.whatsapp.net' }, {
        reply: async text => replies.push(String(text))
    }, {
        action: 'clarify',
        question: 'Which location should I send: a place, coordinates, or live location?'
    });

    assert.equal(result.handled, true);
    assert.match(replies.at(-1), /Which location should I send/);
    assert.equal(plogme.getPendingClarification('test@s.whatsapp.net').command, null);
    plogme.clearPendingClarification('test@s.whatsapp.net');
});

test('successful command execution returns a verified result and clears pending state', async () => {
    const chat = 'resolved@s.whatsapp.net';
    const replies = [];
    const command = require('../src/Plugin/crysCmd').getCommand('play');
    const original = command.execute;
    command.execute = async (sock, message, opts) => opts.reply('audio sent');
    try {
        await plogme.executeIntent({}, { chat }, { authorized: true, userRequest: 'play Assurance by Davido', reply: async text => replies.push(String(text)) }, {
            action: 'clarify', command: 'play', question: 'Which song?', missing: ['query']
        });
        const resolved = await plogme.executeIntent({}, { chat }, { authorized: true, userRequest: 'Assurance by Davido', reply: async text => replies.push(String(text)) }, {
            action: 'run_command', command: 'play', args: 'Assurance by Davido'
        });
        assert.equal(resolved.verified, true);
        assert.deepEqual(resolved.result, { tool: 'play', args: 'Assurance by Davido', ok: true, error: null });
        assert.equal(plogme.getPendingClarification(chat), null);
        assert.match(replies.join('\n'), /audio sent/);
    } finally {
        command.execute = original;
        plogme.clearPendingClarification(chat);
        try { fs.unlinkSync(path.join(process.cwd(), 'database', 'plogme_pending.json')); } catch {}
    }
});
