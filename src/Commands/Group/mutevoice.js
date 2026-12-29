'use strict';
const { createItemMute } = require('../../Plugin/mediaMute');

module.exports = createItemMute({
    command: 'mutevoice',
    aliases: ['voiceban', 'banvoice', 'unmutevoice'],
    label: 'voice note',
    article: 'a',
    kind: 'voice',
    dbFile: 'mutedVoices.json',
    handlerName: 'handleMutedVoice',
});
