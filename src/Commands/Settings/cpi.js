'use strict';

const { getVar, setVar } = require('../../Plugin/configManager');

const KEY = 'CODY_PRESENCE_INDICATOR';

module.exports = {
    name: 'cpi',
    alias: ['presenceindicator'],
    desc: 'Toggle Cody Presence Indicator for bot responses',
    category: 'Settings',
    ownerOnly: true,
    usage: '.cpi on|off|status',
    execute: async (_sock, _m, { args = [], reply }) => {
        const action = String(args[0] || 'status').toLowerCase();
        if (action === 'status') {
            return reply(`Cody Presence Indicator is *${getVar(KEY, true) !== false ? 'ON' : 'OFF'}*.\nUsage: .cpi on|off`);
        }
        if (action !== 'on' && action !== 'off') {
            return reply('Usage: .cpi on|off');
        }

        const enabled = action === 'on';
        setVar(KEY, enabled);
        return reply(`Cody Presence Indicator is now *${enabled ? 'ON' : 'OFF'}*.`);
    }
};
