'use strict';

const { isModerationSilent, setModerationMode, read } = require('../../Plugin/moderationControl');

module.exports = {
    name: 'antimode',
    alias: ['moderationmode'],
    desc: 'Set group moderation notices to silent or print mode',
    category: 'Admin',
    groupOnly: true,
    adminOnly: true,
    execute: async (sock, m, { args = [], reply, prefix = '.' }) => {
        const input = String(args[0] || 'status').toLowerCase();
        if (input === 'status') {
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
        let mode = null;
        if (['-s', 'secret', 'stealth'].includes(input)) mode = 'secret';
        else if (['-p', 'print'].includes(input)) mode = 'print';
        else if (['-n', 'none', '-silent', 'silent'].includes(input)) mode = 'none';
        if (!mode) {
            return reply(`Usage: ${prefix}antimode silent | print | status`);
        }
        setModerationMode(m.chat, mode);
        return reply(mode === 'print'
            ? 'Group-wide silence is now off (PRINT). Individually silent anti-systems remain silent.'
            : 'All group moderation notices are now SILENT. Individual anti-system settings are unchanged.');
    },
};
