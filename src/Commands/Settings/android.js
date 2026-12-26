'use strict';

const { getClientMode, setClientMode } = require('../../Plugin/clientMode');

module.exports = {
    name: 'android',
    alias: ['androidmode'],
    desc: 'Send downloaded and view-once media with the Android contact-card payload',
    category: 'Settings',
    ownerOnly: true,
    usage: '.android | .android status',
    execute: async (_sock, _m, { args = [], reply }) => {
        const action = String(args[0] || '').toLowerCase();
        if (action === 'status') {
            return reply(`Media client mode is *${getClientMode().toUpperCase()}*.`);
        }
        setClientMode('android');
        return reply('Android mode is *ON*. Images and videos use the full contact-card media payload.');
    },
};
