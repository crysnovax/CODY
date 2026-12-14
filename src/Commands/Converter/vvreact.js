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

module.exports = {
  name: 'vvreact',
  alias: [],
  category: 'Converter',
  desc: 'Unlock a view-once message when you react to it with any emoji',
  reactions: { start: '👁️', success: '✅' },

  // The event listener is installed during bot startup; this command only
  // controls which reacting users are allowed to receive unlocked media.
  execute: async (_sock, m, { args, reply }) => {
    const action = String(args[0] || 'status').toLowerCase();
    const sender = normalizeJid(m.sender);
    if (!sender) return reply('Could not identify your WhatsApp account.');

    if (action === 'on') {
      enabledUsers[sender] = true;
      save();
      return reply('VVReact is ON. React to a view-once message with any emoji to receive it in your DM.');
    }
    if (action === 'off') {
      for (const key of Object.keys(enabledUsers)) {
        if (normalizeJid(key) === sender) delete enabledUsers[key];
      }
      save();
      return reply('VVReact is OFF for your account.');
    }
    if (action === 'status') {
      return reply(`VVReact is ${isEnabled(sender) ? 'ON' : 'OFF'} for your account.`);
    }
    return reply('Usage: .vvreact on | off | status');
  },

  normalizeJid,
  isEnabled,
};
