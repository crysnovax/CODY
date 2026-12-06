'use strict';

const knowledge = require('../Core/plogme-knowledge');
const { getAll } = require('../../Plugin/crysCmd');

function parseInput(args = []) {
    const raw = args.join(' ').trim();
    if (!raw) throw new Error('Provide a JSON knowledge object');
    try { return JSON.parse(raw); } catch {}

    // Helpful compatibility for the common but invalid `title=...` notation.
    // Quoted JSON remains the preferred and documented format.
    const repaired = raw
        .replace(/[“”]/g, '"')
        .replace(/([{,]\s*)([A-Za-z][\w-]*)\s*=/g, '$1"$2":')
        .replace(/'/g, '"');
    try { return JSON.parse(repaired); } catch {
        throw new Error('Invalid JSON. Use {"title":"...","type":"command","commands":["vv"],"info":"..."}');
    }
}

function summary(entry) {
    return [
        `ID: ${entry.id}`,
        `Title: ${entry.title}`,
        `Type: ${entry.type}`,
        `Commands: ${entry.commands.length ? entry.commands.map(name => `.${name}`).join(', ') : 'none'}`,
        `Learned: ${entry.hasLearnt ? 'true' : 'false'}`,
        `Info: ${entry.info}`
    ].join('\n');
}

module.exports = {
    name: 'new_knowledge',
    alias: ['learn', 'knowledge'],
    desc: 'Save a new structured command/workflow fact only when it is not already known',
    category: 'AI',
    adminOnly: true,
    usage: '.new_knowledge {"title":"...","type":"command","commands":["vv"],"info":"...","steps":["Reply to the target message","Run {prefix}vv"]}',
    examples: [
        '.new_knowledge {"title":"Unlocking view once messages","type":"command","commands":["vv","vvp"],"info":"Reply to a view-once message and run {prefix}vv to unlock it; use {prefix}vvp for private view-once sending.","steps":["Quote the view-once message","Run {prefix}vv to unlock it or {prefix}vvp for private sending"]}'
    ],
    execute: async (sock, m, { args = [], reply }) => {
        try {
            const input = parseInput(args);
            const result = knowledge.add(input, { source: 'owner-command', knownCommands: [...getAll().keys()] });
            if (!result.ok) return reply(`✘ Knowledge rejected: ${result.error}`);
            if (result.duplicate) return reply(`ℹ️ Already known; nothing saved.\n${summary(result.entry)}`);
            return reply(`✓ New knowledge saved.\n${summary(result.entry)}`);
        } catch (error) {
            return reply(`✘ ${error.message}`);
        }
    },
    parseInput,
    _knowledge: knowledge
};
