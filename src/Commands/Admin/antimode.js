'use strict';

const { isModerationSilent, setModerationSilent, read } = require('../../Plugin/moderationControl');

module.exports = {
    name: 'antimode',
    alias: ['moderationmode'],
    desc: 'Set group moderation notices to silent or print mode',
    category: 'Admin',
    groupOnly: true,
    adminOnly: true,
    execute: async (sock, m, { args = [], reply, prefix = '.' }) => {
        const mode = String(args[0] || 'status').toLowerCase();
        if (mode === 'status') {
            const config = read()[m.chat] || {};
            const individuallySilent = Object.entries(config.silentFeatures || {})
                .filter(([, enabled]) => enabled === true)
                .map(([feature]) => feature);
            const overrides = individuallySilent.length
                ? `\nIndividually silent systems: ${individuallySilent.join(', ')}`
                : '';
            return reply(`Group-wide moderation mode: ${isModerationSilent(m.chat) ? 'SILENT' : 'PRINT'}${overrides}\n` +
                `Group-wide commands: ${prefix}antimode silent | print | status\n` +
                `Per-system commands (flag first): add -s or -p to a supported anti command, e.g. ${prefix}antilink -s | -p`);
        }
        if (!['silent', 'print'].includes(mode)) {
            return reply(`Usage: ${prefix}antimode silent | print | status`);
        }
        const silent = mode === 'silent';
        setModerationSilent(m.chat, silent);
        return reply(silent
            ? 'All group moderation notices are now SILENT. Individual anti-system settings are unchanged.'
            : 'Group-wide silence is now off (PRINT). Individually silent anti-systems remain silent.');
    },
};
