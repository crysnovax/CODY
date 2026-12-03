'use strict';

const { getVar, setVar } = require('../../Plugin/configManager');

const KEY = 'STARTUPMSG';

module.exports = {
    name: 'startupmsg',
    alias: ['startupmessage'],
    desc: 'Toggle the connected-success startup message',
    category: 'Settings',
    ownerOnly: true,
    usage: '.startupmsg on|off|status',
    execute: async (_sock, _m, { args = [], reply }) => {
        const action = String(args[0] || 'status').toLowerCase();
        if (action === 'status') {
            return reply(`Startup connected message is *${getVar(KEY, true) !== false ? 'ON' : 'OFF'}*.\nUsage: .startupmsg on|off`);
        }
        if (action !== 'on' && action !== 'off') {
            return reply('Usage: .startupmsg on|off');
        }

        const enabled = action === 'on';
        setVar(KEY, enabled);
        return reply(`Startup connected message is now *${enabled ? 'ON' : 'OFF'}*.`);
    }
};
