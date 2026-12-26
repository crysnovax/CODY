'use strict';

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, '../../../database/vvreact.json');
let enabledUsers = {};

try {
  if (fs.existsSync(DATA_FILE)) {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) enabledUsers = saved;
  }
} catch {}

// WhatsApp identifies the same account with a device suffix (`123:4@s.whatsapp.net`)
// in some stanzas and without it in others. Store and compare one stable form,
// so the opt-in made by `.vvreact on` matches the reaction that arrives later.
function normalizeJid(jid) {
  return String(jid || '').replace(/:\d+(?=@)/, '').trim();
}

function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(enabledUsers, null, 2));
}

function isEnabled(jid) {
  const normalized = normalizeJid(jid);
  if (!normalized) return false;
  if (enabledUsers[normalized] === true) return true;
  return Object.keys(enabledUsers).some(key =>
    enabledUsers[key] === true && normalizeJid(key) === normalized
  );
}

// WhatsApp now gives most accounts a LID (`123@lid`) next to the phone-number
// JID (`234@s.whatsapp.net`). A user can send the command as one form and
// react as the other, so one exact string match is not enough.
function isEnabledAny(jids = []) {
  const wanted = [...new Set((Array.isArray(jids) ? jids : [jids]).map(normalizeJid).filter(Boolean))];
  return wanted.some(jid => isEnabled(jid));
}

// Every known form of one account: the JID itself, the LID/PN counterpart from
// the socket's LID mapping, and the aliases held in the contact store.
async function jidVariants(sock, jid) {
  const base = normalizeJid(jid);
  const variants = new Set(base ? [base] : []);
  if (!base) return variants;

  try {
    const { identityVariants } = require('../../Plugin/identityUtils');
    for (const variant of await identityVariants(sock, base)) {
      const normalized = normalizeJid(variant);
      if (normalized) variants.add(normalized);
    }
  } catch {}

  try {
    const contacts = sock?.store?.contacts;
    const entries = contacts instanceof Map ? [...contacts.values()] : Object.values(contacts || {});
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const ids = [entry.id, entry.jid, entry.lid, entry.phoneNumber, entry.pn]
        .map(normalizeJid)
        .filter(Boolean);
      if (!ids.includes(base)) continue;
      for (const id of ids) variants.add(id);
    }
  } catch {}

  return variants;
}

module.exports = {
  name: 'vvreact',
  alias: ['reactvv'],
  category: 'Converter',
  desc: 'Unlock a view-once message when you react to it with any emoji',
  reactions: { start: '👁️', success: '✅' },

  // The event listener is installed during bot startup; this command only
  // controls which reacting users are allowed to receive unlocked media.
  execute: async (sock, m, { args, reply }) => {
    const action = String(args[0] || 'status').toLowerCase();
    const sender = normalizeJid(m.sender);
    if (!sender) return reply('Could not identify your WhatsApp account.');
    const variants = await jidVariants(sock, sender);

    if (action === 'on') {
      // Save every known form, so a reaction that arrives as the other form
      // (phone number vs LID, with or without a device suffix) still matches.
      for (const variant of variants) enabledUsers[variant] = true;
      enabledUsers[sender] = true;
      save();
      return reply('VVReact is ON. React to a view-once message with any emoji to receive it in your DM.');
    }
    if (action === 'off') {
      for (const key of Object.keys(enabledUsers)) {
        if (variants.has(normalizeJid(key))) delete enabledUsers[key];
      }
      save();
      return reply('VVReact is OFF for your account.');
    }
    if (action === 'status') {
      return reply(`VVReact is ${isEnabledAny([...variants]) ? 'ON' : 'OFF'} for your account.`);
    }
    return reply('Usage: .vvreact on | off | status');
  },

  normalizeJid,
  isEnabled,
  isEnabledAny,
  jidVariants,
};
