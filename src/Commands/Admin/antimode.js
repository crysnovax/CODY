'use strict';

const { getModerationMode, setModerationMode, modeFlag, normalizeMode } = require('../../Plugin/moderationControl');

module.exports = {
    name: 'antimode',
    alias: ['moderationmode'],
    desc: 'Set moderation mode',
    category: 'Admin',
    groupOnly: true,
    adminOnly: true,
    execute: async (sock, m, { args = [], reply }) => {
        const input = String(args[0] || 'status').toLowerCase();
        if (input === 'status') {
            return reply(`Mode: ${modeFlag(getModerationMode(m.chat))}`);
        }
        const mode = normalizeMode(input);
        if (!mode) {
            return reply(`Mode: ${modeFlag(getModerationMode(m.chat))}`);
        }
        setModerationMode(m.chat, mode);
        return reply(`Mode: ${modeFlag(mode)}`);
    },
};
