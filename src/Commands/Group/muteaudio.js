'use strict';
const { createItemMute } = require('../../Plugin/mediaMute');

module.exports = createItemMute({
    command: 'muteaudio',
    aliases: ['audioban', 'banaudio', 'unmuteaudio'],
    label: 'audio',
    article: 'an',
    kind: 'audio',
    dbFile: 'mutedAudios.json',
    handlerName: 'handleMutedAudio',
});
