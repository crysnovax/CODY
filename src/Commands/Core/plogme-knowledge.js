'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(process.cwd(), 'database');
const FILE = path.join(DATA_DIR, 'plogme_knowledge.json');
const VERSION = 1;
const TYPES = new Set(['command', 'workflow', 'concept', 'fact', 'policy', 'troubleshooting']);

function readStore() {
    try {
        const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        return { version: VERSION, entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
    } catch {
        return { version: VERSION, entries: [] };
    }
}

function writeStore(store) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const temp = `${FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: VERSION, entries: store.entries }, null, 2));
    fs.renameSync(temp, FILE);
}

function normalize(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[`*_]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function slug(value) {
    return normalize(value).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
}

function generatedId(title) {
    return `KNOW-${slug(title).toUpperCase() || 'ENTRY'}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function validate(input = {}) {
    const title = String(input.title || '').trim();
    const info = String(input.info || input.content || '').trim();
    const type = String(input.type || 'fact').toLowerCase().trim();
    const id = String(input.id || '').trim();
    if (title.length < 3 || title.length > 160) return { ok: false, error: 'title must be 3-160 characters' };
    if (info.length < 3 || info.length > 12000) return { ok: false, error: 'info must be 3-12000 characters' };
    if (!TYPES.has(type)) return { ok: false, error: `type must be one of: ${[...TYPES].join(', ')}` };
    if (id && !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/.test(id)) return { ok: false, error: 'id must contain only letters, numbers, dot, underscore, colon, or hyphen' };
    const rawCommands = input.commands ?? input.command ?? input.relatedCommands ?? [];
    const commands = (Array.isArray(rawCommands) ? rawCommands : [rawCommands])
        .map(value => String(value || '').trim().replace(/^\./, '').toLowerCase())
        .filter(Boolean)
        .slice(0, 20);
    const rawSteps = Array.isArray(input.steps) ? input.steps : [];
    const steps = rawSteps.map((step, index) => {
        if (typeof step === 'string') return { order: index + 1, instruction: step.trim().slice(0, 1200) };
        return { order: index + 1, instruction: String(step?.instruction || step?.action || '').trim().slice(0, 1200), command: String(step?.command || '').trim().slice(0, 160) || null };
    }).filter(step => step.instruction).slice(0, 30);
    if ((type === 'command' || type === 'workflow') && !steps.length) return { ok: false, error: 'command/workflow knowledge requires at least one actionable step' };
    const examples = (Array.isArray(input.examples) ? input.examples : []).map(example => String(example || '').trim().slice(0, 1000)).filter(Boolean).slice(0, 12);
    const scope = String(input.scope || 'global').trim().slice(0, 80) || 'global';
    return { ok: true, value: { title, info, type, id, commands, steps, examples, scope } };
}

function duplicateFor(value, entries) {
    const title = normalize(value.title);
    const info = normalize(value.info);
    const id = normalize(value.id);
    return entries.find(entry =>
        (id && normalize(entry.id) === id) ||
        normalize(entry.title) === title ||
        normalize(entry.info) === info
    ) || null;
}

function add(input, meta = {}) {
    const checked = validate(input);
    if (!checked.ok) return { ok: false, added: false, error: checked.error };
    if (checked.value.type === 'command' && Array.isArray(meta.knownCommands) && meta.knownCommands.length) {
        const available = new Set(meta.knownCommands.map(value => normalize(value)));
        const invalid = checked.value.commands.filter(command => !available.has(normalize(command)));
        if (invalid.length) return { ok: false, added: false, error: `unknown command or alias: ${invalid.join(', ')}` };
    }
    const store = readStore();
    const duplicate = duplicateFor(checked.value, store.entries);
    if (duplicate) return { ok: true, added: false, duplicate: true, entry: duplicate, reason: 'already_known' };
    const now = new Date().toISOString();
    const entry = {
        id: checked.value.id || generatedId(checked.value.title),
        title: checked.value.title,
        type: checked.value.type,
        commands: checked.value.commands,
        hasLearnt: true,
        info: checked.value.info,
        steps: checked.value.steps,
        examples: checked.value.examples,
        scope: checked.value.scope,
        source: String(meta.source || 'owner').slice(0, 80),
        confidence: String(meta.confidence || 'user-confirmed').slice(0, 40),
        createdAt: now,
        updatedAt: now,
        lastUsedAt: null,
        usageCount: 0
    };
    store.entries.push(entry);
    writeStore(store);
    return { ok: true, added: true, entry };
}

function list() {
    return readStore().entries;
}

function search(query, limit = 8) {
    const needle = normalize(query);
    const entries = list();
    if (!needle) return entries.slice(-limit);
    const terms = needle.split(/\s+/).filter(term => term.length > 1);
    return entries
        .map(entry => {
            const haystack = normalize([entry.title, entry.type, ...(entry.commands || []), entry.info].join(' '));
            const score = terms.reduce((total, term) => total + (haystack.includes(term) ? 1 : 0), 0);
            return { entry, score };
        })
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score || String(b.entry.updatedAt).localeCompare(String(a.entry.updatedAt)))
        .slice(0, limit)
        .map(item => item.entry);
}

function promptContext(query = '', limit = 8) {
    const matches = search(query, limit);
    if (!matches.length) return '';
    return matches.map(entry => JSON.stringify({
        id: entry.id,
        title: entry.title,
        type: entry.type,
        commands: entry.commands,
        hasLearnt: entry.hasLearnt,
        info: entry.info,
        steps: entry.steps,
        examples: entry.examples,
        scope: entry.scope
    })).join('\n');
}

module.exports = {
    FILE,
    TYPES: [...TYPES],
    validate,
    add,
    list,
    search,
    promptContext,
    normalize
};
