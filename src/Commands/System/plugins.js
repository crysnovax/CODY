const { formatBotDate } = require('../../Utils/timezone');

module.exports = {
    name: 'plugins',
    alias: ['listplugins', 'pluginlist'],
    desc: 'List all installed external plugins',
    category: 'owner',
    ownerOnly: true,
    usage: `${global.prefix || '.'}plugins`,

    execute: async (sock, m, { reply }) => {
        const { pluginsDB } = require('./plugin.js');
        const entries = Object.entries(pluginsDB);

        if (entries.length === 0) {
            return reply(
                `╭─❍ *PLUGINS*\n│\n│ 𓄇 No external plugins installed\n│\n│ ⚉ Use .plugin <url> or reply to plugin code\n╰──────────────────`
            );
        }

        let msg = `╭─❍ *PLUGINS* (${entries.length})\n│\n`;
        
        entries.forEach(([url, info], i) => {
            const date = formatBotDate(info.installedAt);
            msg += `│ ${i + 1}. *${info.name}*\n`;
            msg += `│ ⎔ ${info.category}\n`;
            msg += `| 📅 ${date}\n`;
            const sourceLabel = info.source === 'code'
                ? `code:${String(url).replace(/^code:/, '').slice(0, 16)}`
                : String(url).split('/').pop()?.slice(0, 40) || String(url).slice(0, 40);
            msg += `│  ⇆  ${sourceLabel}\n`;
            if (i < entries.length - 1) msg += `│\n`;
        });

        msg += `│\n│ ⚉ .unplugin <name> to remove\n╰──────────────────`;

        return reply(msg);
    }
};
