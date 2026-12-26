'use strict';

const { getClientMode, setClientMode } = require('../../Plugin/clientMode');

module.exports = {
    name: 'ios',
    alias: ['iosmode'],
    desc: 'Send downloaded and view-once media as plain images/videos for iOS',
    category: 'Settings',
    ownerOnly: true,
    usage: '.ios | .ios status',
    execute: async (_sock, _m, { args = [], reply }) => {
        const action = String(args[0] || '').toLowerCase();
        if (action === 'status') {
            return reply(`Media client mode is *${getClientMode().toUpperCase()}*.`);
        }
        setClientMode('ios');
        return reply('iOS mode is *ON*. Images and videos will be sent as plain media. Use .android to switch back.');
    },
};
