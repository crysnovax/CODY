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
