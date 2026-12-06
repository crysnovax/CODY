'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const knowledge = require('../src/Commands/Core/plogme-knowledge');
const newKnowledge = require('../src/Commands/AI/new_knowledge');
const plogme = require('../src/Commands/Core/plogme');

const original = fs.existsSync(knowledge.FILE) ? fs.readFileSync(knowledge.FILE) : null;

test.beforeEach(() => {
    try { fs.unlinkSync(knowledge.FILE); } catch {}
});

test.after(() => {
    try { if (original) fs.writeFileSync(knowledge.FILE, original); else fs.unlinkSync(knowledge.FILE); } catch {}
});

test('new_knowledge accepts valid JSON and stores a structured command record', () => {
    const input = {
        title: 'Unlocking view once messages',
        type: 'command',
        commands: ['vv', 'vvp'],
        info: 'Reply to a view-once message and run {prefix}vv to unlock it; use {prefix}vvp when private view-once sending is required.',
        steps: ['Quote the view-once message', 'Run {prefix}vv or {prefix}vvp for the requested operation']
    };
    const result = knowledge.add(input, { knownCommands: ['vv', 'vvp'] });
    assert.equal(result.ok, true);
    assert.equal(result.added, true);
    assert.match(result.entry.id, /^KNOW-/);
    assert.equal(result.entry.hasLearnt, true);
    assert.deepEqual(result.entry.commands, ['vv', 'vvp']);
    const saved = JSON.parse(fs.readFileSync(knowledge.FILE, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.entries.length, 1);
});

test('duplicate knowledge is suppressed and existing data is not overwritten', () => {
    const first = knowledge.add({ title: 'Unique command guidance', type: 'command', commands: ['vv'], info: 'Run vv while quoting the target message.', steps: ['Quote the target', 'Run vv'] }, { knownCommands: ['vv'] });
    const second = knowledge.add({ title: 'Unique command guidance', type: 'command', commands: ['vv'], info: 'A different attempted overwrite.', steps: ['Do something else'] }, { knownCommands: ['vv'] });
    assert.equal(first.added, true);
    assert.equal(second.duplicate, true);
    assert.equal(second.entry.info, 'Run vv while quoting the target message.');
    assert.equal(knowledge.list().length, 1);
});

test('invalid records and unknown command references are rejected', () => {
    assert.equal(knowledge.add({ type: 'command', info: 'missing title' }).ok, false);
    assert.equal(knowledge.add({ title: 'Bad command', type: 'command', commands: ['not-registered'], info: 'Do something.', steps: ['Do something'] }, { knownCommands: ['vv'] }).ok, false);
    assert.equal(knowledge.add({ title: 'Bad type', type: 'unknown', info: 'Do something.' }).ok, false);
});

test('explicit command parser requires JSON but repairs simple key=value input', () => {
    assert.deepEqual(newKnowledge.parseInput(['{"title":"A","type":"command","info":"B"}']), { title: 'A', type: 'command', info: 'B' });
    assert.deepEqual(newKnowledge.parseInput(['{title="A",type="command",info="B"}']), { title: 'A', type: 'command', info: 'B' });
    assert.throws(() => newKnowledge.parseInput(['not json']), /Invalid JSON/);
});

test('saved operational knowledge is available to classifier context', () => {
    knowledge.add({ title: 'Quoted media command guidance', type: 'command', commands: ['vv'], info: 'The command requires quoting the message to be processed.', steps: ['Quote the message', 'Run the command'] }, { knownCommands: ['vv'] });
    const prompt = plogme.buildClassifierPrompt('How do I use vv on quoted media?');
    assert.match(prompt, /LEARNED OPERATIONAL KNOWLEDGE/);
    assert.match(prompt, /Quoted media command guidance/);
    assert.match(prompt, /requires quoting/);
});

test('PLOGME executes new_knowledge and reports duplicates without overwriting', async () => {
    const replies = [];
    const opts = { reply: async value => replies.push(String(value)) };
    const intent = {
        action: 'new_knowledge',
        title: 'Action-level command guidance',
        type: 'command',
        commands: ['vv'],
        info: 'Quote the target before running the command.',
        steps: ['Quote the target', 'Run the command']
    };
    const first = await plogme.executeIntent({}, { chat: 'knowledge-test@s.whatsapp.net' }, opts, intent);
    const second = await plogme.executeIntent({}, { chat: 'knowledge-test@s.whatsapp.net' }, opts, intent);
    assert.equal(first.verified, true);
    assert.equal(second.duplicate, true);
    assert.match(replies.at(-1), /Already known/);
});
