'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const agentTools = require('../src/Commands/Core/plogme-agent-tools');
const agentRuntime = require('../src/Commands/Core/plogme-agent-runtime');
const plogme = require('../src/Commands/Core/plogme');
const { registerCommand } = require('../src/Plugin/crysCmd');

const originalAudit = fs.existsSync(agentTools.AUDIT_FILE) ? fs.readFileSync(agentTools.AUDIT_FILE) : null;

test.after(() => {
    try { if (originalAudit) fs.writeFileSync(agentTools.AUDIT_FILE, originalAudit); else fs.unlinkSync(agentTools.AUDIT_FILE); } catch {}
});

test('the runtime catalog contains the GPT-style agent tool families', () => {
    const names = new Set(agentRuntime.toolCatalog().map(tool => tool.name));
    for (const name of ['get_message_context', 'inspect_quoted_message', 'recall_knowledge', 'update_knowledge', 'knowledge_health', 'inspect_command', 'test_command', 'verify_result', 'retry_command', 'cancel_operation', 'send_media', 'research_report', 'audit_log']) assert.equal(names.has(name), true, `${name} missing`);
});

test('message context and quoted inspection preserve view-once and media metadata', () => {
    const message = {
        chat: '123@g.us', id: 'active-1', sender: 'user@s.whatsapp.net', isGroup: true,
        mentionedJid: ['mentioned@s.whatsapp.net'],
        quoted: { id: 'quoted-1', sender: 'author@s.whatsapp.net', mtype: 'imageMessage', mimetype: 'image/jpeg', viewOnce: true, download: async () => Buffer.from('x') }
    };
    const context = agentTools.getMessageContext(message, { userRequest: 'unlock this' });
    assert.equal(context.quoted.isViewOnce, true);
    assert.equal(context.quoted.hasMedia, true);
    assert.ok(context.quoted.capabilities.includes('download'));
    assert.equal(context.chatType, 'group');
});

test('command inspection and verification return structured results', () => {
    registerCommand({ name: 'agent-tool-fixture', alias: ['atf'], desc: 'Fixture command', execute: async () => true });
    const inspected = agentTools.inspectCommand('atf');
    assert.equal(inspected.ok, true);
    assert.deepEqual(inspected.command.aliases, ['atf']);
    const verified = agentTools.verifyResult({ checks: [{ name: 'delivery key', ok: true }, { name: 'syntax', passed: true }] });
    assert.equal(verified.ok, true);
    assert.equal(agentTools.verifyResult({ checks: [{ name: 'delivery key', ok: false }] }).ok, false);
});

test('PLOGME executes context, verification, and rich-response actions', async () => {
    const replies = [];
    const opts = { reply: async value => replies.push(String(value)) };
    const context = await plogme.executeIntent({}, { chat: 'agent-tools@s.whatsapp.net', id: 'm1', quoted: { id: 'q1', mtype: 'imageMessage', viewOnce: true } }, opts, { action: 'inspect_quoted_message' });
    assert.equal(context.verified, true);
    const verification = await plogme.executeIntent({}, { chat: 'agent-tools@s.whatsapp.net' }, opts, { action: 'verify_result', checks: [{ name: 'test', ok: true }] });
    assert.equal(verification.verified, true);
    const rich = await plogme.executeIntent({}, { chat: 'agent-tools@s.whatsapp.net' }, opts, { action: 'send_rich_response', table: { title: 'Routine', headers: ['Task'], rows: [['Test']] } });
    assert.equal(rich.verified, true);
    assert.match(replies.join('\n'), /Routine/);
});

test('structured result envelopes preserve verification and next-action fields', () => {
    const envelope = agentTools.envelope('inspect_command', { ok: true, command: 'vv' }, { nextAction: 'run_command' });
    assert.equal(envelope.status, 'completed');
    assert.equal(envelope.verification.verified, true);
    assert.equal(envelope.nextAction, 'run_command');
});
