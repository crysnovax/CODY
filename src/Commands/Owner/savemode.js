// savemode.js — when on, any unsaved contact that DMs the bot gets blocked
// automatically. "Saved" means the contact has an address-book name, or its
// number is in OWNER_NUMBER / SUDO_NUMBERS / SAVED_NUMBERS.
// A push name (notify) or a LID mapping alone does NOT make a contact saved.
// @crysnovax—FIX06-08-26
const { getVar, setVar } = require('../../Plugin/configManager');

module.exports = {
    name: 'savemode',
    alias: ['savedmode', 'abu', 'autoblockunknown'],
    desc: 'Block unsaved contacts that DM you',
    category: 'Owner',
    ownerOnly: true,
    reactions: { start: '🛡️', success: '🚫' },

    execute: async (sock, m, { args, reply }) => {
        const sub = (args[0] || '').toLowerCase();

        if (sub === 'on' || sub === 'true' || sub === '1') {
            setVar('SAVE_MODE', true);
            return reply('_✓ SAVE_MODE on — unsaved contacts that DM you get blocked_');
        }
        if (sub === 'off' || sub === 'false' || sub === '0') {
            setVar('SAVE_MODE', false);
            return reply('_✘ SAVE_MODE off_');
        }

        const current = getVar('SAVE_MODE', false);
        return reply(`_SAVE_MODE is currently ${current ? 'ON ✓' : 'OFF ✘'}_\n\nUsage:\n.savemode on|off\n\n_Additional saved numbers: .setvar SAVED_NUMBERS=2348xxx,2349xxx_`);
    }
};

const digits = value => String(value || '').replace(/\D/g, '');

function normalizeJid(value) {
    return String(value || '').trim().replace(/:\d+@/, '@');
}

// Only 1:1 chats can be blocked. Groups, status, broadcasts and newsletters
// are never treated as an unsaved contact.
function isDirectJid(value) {
    const jid = normalizeJid(value);
    if (!jid || !jid.includes('@')) return false;
    return !/@(g\.us|broadcast|newsletter)$/i.test(jid) && jid !== 'status@broadcast';
}

function contactEntries(store, sock) {
    const contacts = store?.contacts || sock?.store?.contacts;
    if (!contacts) return [];
    if (contacts instanceof Map) return [...contacts.entries()];
    if (typeof contacts === 'object') return Object.entries(contacts);
    return [];
}

function lookupContact(entries, jid) {
    const target = normalizeJid(jid);
    const user = target.split('@')[0];
    for (const [key, contact] of entries) {
        if (!contact) continue;
        const ids = [key, contact.id, contact.jid, contact.lid]
            .filter(Boolean)
            .map(normalizeJid);
        if (ids.includes(target) || ids.includes(user)) return contact;
    }
    return null;
}

async function resolvePhone(sock, jid, entries) {
    const target = normalizeJid(jid);
    if (!target) return '';

    if (target.endsWith('@s.whatsapp.net')) {
        const phone = digits(target.split('@')[0]);
        if (phone.length >= 7) return phone;
    }

    const direct = lookupContact(entries, target);
    if (direct?.phoneNumber) {
        const phone = digits(direct.phoneNumber);
        if (phone.length >= 7) return phone;
    }

    if (target.endsWith('@lid')) {
        try {
            const mapper = sock?.signalRepository?.lidMapping;
            if (mapper?.getPNForLID) {
                const pn = await mapper.getPNForLID(target);
                const phone = digits(String(pn || '').split('@')[0]);
                if (phone.length >= 7) return phone;
            }
        } catch {}

        try {
            if (typeof sock?.findUserId === 'function') {
                const result = await sock.findUserId(target);
                for (const value of [result?.phoneNumber, result?.pn, result?.jid]) {
                    if (!value) continue;
                    const normalized = normalizeJid(value);
                    if (normalized.endsWith('@lid')) continue;
                    const phone = digits(normalized.split('@')[0]);
                    if (phone.length >= 7) return phone;
                }
            }
        } catch {}
    }

    return '';
}

function listedNumbers(value) {
    return String(value || '')
        .split(',')
        .map(digits)
        .filter(Boolean);
}

function sameNumber(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    // Allow country-code prefix differences, but never match a short fragment.
    return a.length >= 9 && b.length >= 9 && (a.endsWith(b) || b.endsWith(a));
}

// Saved contact check — the address book name is the only proof that a
// contact is saved. Push names (notify), business names and LID data are
// present for strangers too, so they do not count as saved.
async function isSavedContact(sock, jids, suppliedStore) {
    const entries = contactEntries(suppliedStore, sock);
    const wantedJids = new Set(jids.filter(Boolean).map(normalizeJid));
    const wantedNumbers = new Set();

    for (const jid of wantedJids) {
        const phone = await resolvePhone(sock, jid, entries);
        if (phone) wantedNumbers.add(phone);
        if (normalizeJid(jid).endsWith('@s.whatsapp.net')) {
            const direct = digits(normalizeJid(jid).split('@')[0]);
            if (direct) wantedNumbers.add(direct);
        }
    }

    const saved = listedNumbers(getVar('SAVED_NUMBERS') || process.env.SAVED_NUMBERS);
    if (saved.some(number => [...wantedNumbers].some(phone => sameNumber(phone, number)))) return true;

    for (const [key, contact] of entries) {
        if (!contact) continue;
        const name = typeof contact.name === 'string' ? contact.name.trim() : '';
        if (!name) continue;

        const ids = [key, contact.id, contact.jid, contact.lid, contact.phoneNumber, contact.pn]
            .filter(Boolean)
            .map(value => String(value));
        if (ids.some(id => wantedJids.has(normalizeJid(id)))) return true;

        const contactPhone = digits(contact.phoneNumber) ||
            (!normalizeJid(contact.id || key).endsWith('@lid') ? digits(normalizeJid(contact.id || key).split('@')[0]) : '');
        if (contactPhone && [...wantedNumbers].some(phone => sameNumber(phone, contactPhone))) return true;
    }

    return false;
}

async function protectedSender(sock, jids, entries) {
    const numbers = [];
    for (const jid of jids) {
        const phone = await resolvePhone(sock, jid, entries);
        if (phone) numbers.push(phone);
    }

    const ownerRaw = process.env.OWNER_NUMBER || getVar('OWNER_NUMBER', '');
    const ownerNum = digits(ownerRaw);
    if (ownerNum && numbers.some(number => sameNumber(number, ownerNum))) return true;

    const sudo = listedNumbers(getVar('SUDO_NUMBERS') || process.env.SUDO_NUMBERS);
    if (sudo.some(target => numbers.some(number => sameNumber(number, target)))) return true;

    return false;
}

async function blockTarget(sock, jids) {
    if (typeof sock?.updateBlockStatus !== 'function') {
        console.error('[SAVEMODE] updateBlockStatus unavailable');
        return false;
    }
    for (const jid of jids) {
        if (!jid) continue;
        try {
            await sock.updateBlockStatus(jid, 'block');
            return true;
        } catch (err) {
            console.error(`[SAVEMODE] block failed for ${jid}:`, err?.message || err);
        }
    }
    return false;
}

async function notifyOwner(sock, ownerNum, text) {
    if (!ownerNum) return;
    try {
        await sock.sendMessage(`${ownerNum}@s.whatsapp.net`, { text }).catch(() => {});
    } catch {}
}

// Returns true when the sender was handled (blocked or already unsaved), so
// the caller stops all further message processing and the bot stays silent.
module.exports.handleSaveMode = async (sock, m, store) => {
    try {
        if (!m || m.key?.fromMe) return false;
        if (!getVar('SAVE_MODE', false)) return false;

        const jid = normalizeJid(m.key?.remoteJid);
        if (!isDirectJid(jid)) return false;

        const jids = [...new Set([
            jid,
            normalizeJid(m.key?.remoteJidAlt),
            normalizeJid(m.key?.participantAlt),
            normalizeJid(m.sender),
        ].filter(isDirectJid))];

        const entries = contactEntries(store, sock);
        if (await protectedSender(sock, jids, entries)) return false;
        if (await isSavedContact(sock, jids, store)) return false;

        const phone = await resolvePhone(sock, jids[0], entries);
        const senderNum = phone || digits(jid.split('@')[0]);

        const didBlock = await blockTarget(sock, jids);

        console.log(`[SAVEMODE] ${didBlock ? 'blocked' : 'failed to block'} unsaved contact ${jid}`);
        await notifyOwner(sock,
            digits(process.env.OWNER_NUMBER || getVar('OWNER_NUMBER', '')),
            `🚫 *Unsaved contact ${didBlock ? 'blocked' : 'detected (block failed)'}*\n\nNumber : ${senderNum}\nJID    : ${jid}\n\n_They DMed you while SAVE_MODE was on._`
        );

        // Always stop processing this message. Even if the block API failed,
        // an unsaved contact must never reach commands or auto-replies.
        return true;
    } catch (err) {
        console.error('[SAVEMODE]', err?.message || err);
        return false;
    }
};

// Calls do not pass through the message hook, so SAVE_MODE needs a separate
// guard for them. This uses the same saved-contact, owner, and sudo rules as
// incoming DMs and rejects the call before WhatsApp can keep it ringing.
module.exports.handleSaveModeCall = async (sock, call, store) => {
    try {
        if (!getVar('SAVE_MODE', false) || !call || call.status !== 'offer') return false;
        const jid = normalizeJid(call.from);
        if (!isDirectJid(jid)) return false;

        const jids = [...new Set([jid, normalizeJid(call.fromAlt)].filter(isDirectJid))];
        const entries = contactEntries(store, sock);
        if (await protectedSender(sock, jids, entries)) return false;
        if (await isSavedContact(sock, jids, store)) return false;

        const didBlock = await blockTarget(sock, jids);
        if (typeof sock?.rejectCall === 'function') {
            try { await sock.rejectCall(call.id, jid); } catch {}
        }
        console.log(`[SAVEMODE] ${didBlock ? 'blocked' : 'failed to block'} unsaved contact call ${jid}`);
        return true;
    } catch (err) {
        console.error('[SAVEMODE CALL]', err?.message || err);
        return false;
    }
};
