'use strict';
const { createUserMute } = require('../../Plugin/mediaMute');

module.exports = createUserMute({
    command: 'muteallvoice',
    aliases: ['voicebanall', 'banallvoice', 'unmuteallvoice'],
    label: 'voice notes',
    singular: 'voice note',
    kind: 'voice',
    dbFile: 'mutedVoicesAll.json',
    handlerName: 'handleMutedAllVoice',
    unmuteName: 'unmuteallvoice',
});
