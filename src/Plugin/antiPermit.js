'use strict';

const fs = require('fs');
const path = require('path');
const {
    cleanNumber,
    identityVariants,
    normalizeJid,
    participantJids,
    resolveCommandTarget,
} = require('./identityUtils');

const DB_PATH = path.join(process.cwd(), 'database', 'anti-permits.json');

function readDB() {
    try {
        return fs.existsSync(DB_PATH)
            ? JSON.parse(fs.readFileSync(DB_PATH, 'utf8'))
            : { groups: {} };
    } catch {
        return { groups: {} };
    }
}

function writeDB(db) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

function normalize(value) {
    return normalizeJid(String(value || '')).toLowerCase().trim();
}

function groupKeys(chat) {
    const raw = String(chat || '').trim();
    const normalized = normalizeJid(raw);
    return new Set([raw, raw.toLowerCase(), normalized, normalized.toLowerCase()].filter(Boolean));
}

function permitsForChat(db, chat) {
    const keys = groupKeys(chat);
    if (!keys.size) return [];
    const permits = [];
    for (const [key, list] of Object.entries(db?.groups || {})) {
        if (!keys.has(key) && !keys.has(String(key).trim()) && !keys.has(normalizeJid(key)) && !keys.has(normalize(key))) continue;
        if (Array.isArray(list)) permits.push(...list);
    }
    return [...new Set(permits.map(normalize).filter(Boolean))];
}

function ensureGroup(db, chat) {
    if (!db.groups || typeof db.groups !== 'object') db.groups = {};
    if (!Array.isArray(db.groups[chat])) db.groups[chat] = [];
    db.groups[chat] = [...new Set(db.groups[chat].map(normalize).filter(Boolean))];
    return db.groups[chat];
}

function addAlias(set, value) {
    if (value === undefined || value === null) return;
    const raw = String(value).trim();
    if (!raw) return;
    const normalized = normalize(raw);
    if (normalized) set.add(normalized);
    if (/^\+?[0-9\s().-]+$/.test(raw)) {
        const digits = cleanNumber(raw);
        if (digits) set.add(`${digits}@s.whatsapp.net`);
    }
}

async function expandIdentities(sock, candidates = [], chat = '') {
    const expanded = new Set();
    const values = Array.isArray(candidates) ? candidates : [candidates];
    for (const candidate of values.filter(Boolean)) {
        addAlias(expanded, candidate);
        try {
            for (const variant of await identityVariants(sock, candidate)) addAlias(expanded, variant);
        } catch {}
    }
    if (!expanded.size) return expanded;

    // The group metadata carries the participant's LID, phone JID and phone
    // number side by side. Use it to connect an allowed PN/LID to the other
    // form even when Baileys has no LID mapping in memory yet.
    if (chat && String(chat).endsWith('@g.us')) {
        try {
            const metadata = await sock?.groupMetadata?.(chat);
            for (const participant of metadata?.participants || []) {
                const ids = [...participantJids(participant)];
                if (participant?.phoneNumber) ids.push(participant.phoneNumber);
                const aliases = new Set();
                for (const id of ids) addAlias(aliases, id);
                if (!aliases.size) continue;
                if ([...aliases].some(alias => expanded.has(alias))) {
                    for (const alias of aliases) expanded.add(alias);
                }
            }
        } catch {}
    }

    try {
        const contacts = sock?.store?.contacts;
        const entries = contacts instanceof Map
            ? [...contacts.values()]
            : Object.values(contacts || {});
        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue;
            const ids = [entry.id, entry.jid, entry.lid, entry.phoneNumber, entry.pn].filter(Boolean);
            const aliases = new Set();
            for (const id of ids) addAlias(aliases, id);
            if ([...aliases].some(alias => expanded.has(alias))) {
                for (const alias of aliases) expanded.add(alias);
            }
        }
    } catch {}

    return expanded;
}

async function isAntiPermitted(sock, chat, candidates = []) {
    if (!chat) return false;
    const permitted = permitsForChat(readDB(), chat);
    if (!permitted.length) return false;
    const identities = await expandIdentities(sock, candidates, chat);
    if (!identities.size) return false;
    if (permitted.some(jid => identities.has(jid))) return true;

    const permittedIdentities = await expandIdentities(sock, permitted, chat);
    return [...identities].some(jid => permittedIdentities.has(jid));
}

async function resolvePermitTarget(sock, m, rawValue = '') {
    return resolveCommandTarget(sock, m, rawValue);
}

function addPermit(chat, jid) {
    const db = readDB();
    const permits = ensureGroup(db, chat);
    const normalized = normalize(jid);
    if (!normalized) return { changed: false, permits };
    const changed = !permits.includes(normalized);
    if (changed) permits.push(normalized);
    writeDB(db);
    return { changed, permits };
}

function removePermit(chat, jid) {
    const db = readDB();
    const normalized = normalize(jid);
    const keys = groupKeys(chat);
    let changed = false;
    let remaining = [];
    for (const [key, list] of Object.entries(db.groups || {})) {
        if (!keys.has(key) && !keys.has(String(key).trim()) && !keys.has(normalizeJid(key)) && !keys.has(normalize(key))) continue;
        if (!Array.isArray(list)) continue;
        const next = list.map(normalize).filter(item => item && item !== normalized);
        if (next.length !== list.length) changed = true;
        db.groups[key] = next;
        remaining = next;
    }
    if (changed) writeDB(db);
    return { changed, permits: remaining };
}

function listPermits(chat) {
    return permitsForChat(readDB(), chat);
}

module.exports = {
    DB_PATH,
    addPermit,
    expandIdentities,
    isAntiPermitted,
    listPermits,
    normalize,
    permitsForChat,
    readDB,
    removePermit,
    resolvePermitTarget,
    writeDB,
};
