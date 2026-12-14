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

function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(enabledUsers, null, 2));
}

function isEnabled(jid) {
  return Boolean(jid && enabledUsers[jid] === true);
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
    const sender = m.sender;
    if (!sender) return reply('Could not identify your WhatsApp account.');

    if (action === 'on') {
      enabledUsers[sender] = true;
      save();
      return reply('VVReact is ON. React to a view-once message with any emoji to receive it in your DM.');
    }
    if (action === 'off') {
      delete enabledUsers[sender];
      save();
      return reply('VVReact is OFF for your account.');
    }
    if (action === 'status') {
      return reply(`VVReact is ${isEnabled(sender) ? 'ON' : 'OFF'} for your account.`);
    }
    return reply('Usage: .vvreact on | off | status');
  },

  isEnabled,
};
