'use strict';

const fs = require('fs');
const path = require('path');
const knowledge = require('./plogme-knowledge');
const missions = require('./plogme-missions');
const { getAll, getCommand } = require('../../Plugin/crysCmd');

const ROOT = process.cwd();
const AUDIT_FILE = path.join(ROOT, 'database', 'plogme_audit.json');

function clean(value, max = 6000) { return String(value ?? '').replace(/\u0000/g, '').slice(0, max); }
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value, null, 2)); fs.renameSync(tmp, file); }

function quotedMessage(m) {
    const q = m?.quoted || m?.msg?.contextInfo?.quotedMessage || m?.message?.extendedTextMessage?.contextInfo?.quotedMessage || null;
    const fake = q?.fakeObj || q?.key ? q : null;
    const message = fake?.message || q?.message || q;
    const type = q?.mtype || Object.keys(message || {}).find(key => /Message$/.test(key)) || '';
    const media = q?.mimetype || message?.imageMessage?.mimetype || message?.videoMessage?.mimetype || message?.audioMessage?.mimetype || message?.documentMessage?.mimetype || null;
    return {
        exists: Boolean(q),
        id: q?.id || q?.key?.id || fake?.key?.id || null,
        sender: q?.sender || q?.participant || q?.key?.participant || fake?.participant || fake?.key?.participant || null,
        chat: q?.chat || q?.from || fake?.key?.remoteJid || m?.chat || null,
        type: String(type || 'unknown'),
        mimetype: media,
        text: clean(q?.text || q?.caption || message?.conversation || message?.extendedTextMessage?.text || '', 1800),
        isViewOnce: Boolean(q?.isViewOnce || q?.viewOnce || message?.viewOnceMessage || message?.viewOnceMessageV2 || message?.imageMessage?.viewOnce || message?.videoMessage?.viewOnce),
        fromMe: Boolean(q?.fromMe || q?.key?.fromMe || fake?.key?.fromMe),
        hasMedia: Boolean(media || q?.download || q?.downloadMedia),
        capabilities: ['inspect', ...(q?.download || q?.downloadMedia ? ['download'] : []), ...(q?.copyNForward ? ['forward'] : [])]
    };
}

function getMessageContext(m, opts = {}) {
    const quoted = quotedMessage(m);
    return {
        chat: m?.chat || null,
        messageId: m?.id || m?.key?.id || null,
        sender: m?.sender || m?.key?.participant || null,
        chatType: m?.isGroup ? 'group' : 'private',
        mentioned: Array.isArray(m?.mentionedJid) ? m.mentionedJid.slice(0, 20) : [],
        quoted,
        activeRequest: clean(opts.userRequest || '', 2000),
        authorized: opts.authorized === true,
        pendingClarification: opts.pendingClarification || null,
        operationId: opts.missionId || null
    };
}

function inspectCommand(name) {
    const requested = String(name || '').trim().toLowerCase().replace(/^\./, '');
    const command = getCommand(requested);
    if (!command) return { ok: false, error: `Command not found: ${requested || '(empty)'}` };
    return { ok: true, command: {
        name: String(command.name || requested),
        aliases: Array.isArray(command.alias) ? command.alias.map(String) : [],
        description: clean(command.desc || command.description || '', 500),
        category: clean(command.category || 'General', 100),
        usage: clean(command.usage || '', 500),
        examples: Array.isArray(command.examples) ? command.examples.slice(0, 8).map(String) : [],
        parameters: command.parameters || command.argsSchema || null,
        sourcePath: command.sourcePath || command.file || null,
        registered: true
    } };
}

function testCommand(name) {
    const inspected = inspectCommand(name);
    if (!inspected.ok) return inspected;
    const sourcePath = inspected.command.sourcePath;
    let syntax = { checked: false, ok: true, note: 'Metadata and registration checked; command does not expose a source path.' };
    if (sourcePath) {
        const absolute = path.resolve(ROOT, sourcePath);
        if (!absolute.startsWith(ROOT + path.sep) || !fs.existsSync(absolute)) syntax = { checked: true, ok: false, error: 'Command source path is unavailable or outside the workspace.' };
        else {
            try { require('child_process').execFileSync(process.execPath, ['--check', absolute], { cwd: ROOT, stdio: 'pipe' }); syntax = { checked: true, ok: true, path: path.relative(ROOT, absolute) }; }
            catch (error) { syntax = { checked: true, ok: false, path: path.relative(ROOT, absolute), error: clean(error.stderr || error.message, 1800) }; }
        }
    }
    return { ok: syntax.ok, command: inspected.command, syntax };
}

function updateKnowledge(id, changes) {
    const store = readJson(knowledge.FILE, { version: 1, entries: [] });
    const index = (store.entries || []).findIndex(entry => String(entry.id) === String(id));
    if (index < 0) return { ok: false, error: `Knowledge ID not found: ${id}` };
    const current = store.entries[index];
    const candidate = { ...current, ...changes, id: current.id, createdAt: current.createdAt, updatedAt: new Date().toISOString() };
    const checked = knowledge.validate(candidate);
    if (!checked.ok) return { ok: false, error: checked.error };
    store.entries[index] = { ...current, ...checked.value, id: current.id, hasLearnt: true, source: current.source, confidence: current.confidence, createdAt: current.createdAt, updatedAt: candidate.updatedAt, history: [...(current.history || []), { at: candidate.updatedAt, snapshot: current }].slice(-10) };
    writeJson(knowledge.FILE, store);
    return { ok: true, entry: store.entries[index] };
}

function forgetKnowledge(id) {
    const store = readJson(knowledge.FILE, { version: 1, entries: [] });
    const index = (store.entries || []).findIndex(entry => String(entry.id) === String(id));
    if (index < 0) return { ok: false, error: `Knowledge ID not found: ${id}` };
    const [removed] = store.entries.splice(index, 1);
    writeJson(knowledge.FILE, store);
    return { ok: true, removed: { id: removed.id, title: removed.title } };
}

function knowledgeHealth() {
    const entries = knowledge.list();
    const seen = new Set(); const duplicateIds = []; const invalid = [];
    for (const entry of entries) {
        if (seen.has(entry.id)) duplicateIds.push(entry.id); else seen.add(entry.id);
        const checked = knowledge.validate(entry);
        if (!checked.ok) invalid.push({ id: entry.id, error: checked.error });
        const missingCommands = (entry.commands || []).filter(command => !getCommand(command));
        if (missingCommands.length) invalid.push({ id: entry.id, error: `missing commands: ${missingCommands.join(', ')}` });
    }
    return { ok: invalid.length === 0 && duplicateIds.length === 0, total: entries.length, duplicateIds, invalid };
}

function verifyResult(input = {}) {
    const checks = Array.isArray(input.checks) ? input.checks : [];
    const failures = checks.filter(check => check && (check.ok === false || check.passed === false));
    const required = input.required !== false;
    return { ok: !required || failures.length === 0, verified: true, checks, failures: failures.length };
}

function cancelOperation(id) {
    const mission = missions.getMission(id);
    if (!mission) return { ok: false, error: `Operation not found: ${id}` };
    missions.pauseMission(id, { reason: 'cancelled by user' });
    missions.updateMission(id, { status: 'cancelled', cancelRequested: true });
    return { ok: true, operationId: id, status: 'cancelled' };
}

function audit(event = {}) {
    const store = readJson(AUDIT_FILE, { version: 1, entries: [] });
    const entry = { at: new Date().toISOString(), ...event };
    store.entries = [...(store.entries || []), entry].slice(-300);
    writeJson(AUDIT_FILE, store);
    return entry;
}

function envelope(tool, result = {}, input = {}) {
    return { ok: result.ok !== false, status: result.ok === false ? 'failed' : 'completed', tool, result, observations: input.observations || [], verification: result.verification || { verified: result.ok !== false }, artifacts: input.artifacts || [], nextAction: input.nextAction || null, error: result.ok === false ? result.error || null : null };
}

module.exports = { AUDIT_FILE, quotedMessage, getMessageContext, inspectCommand, testCommand, updateKnowledge, forgetKnowledge, knowledgeHealth, verifyResult, cancelOperation, audit, envelope, clean };
