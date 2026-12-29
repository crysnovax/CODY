'use strict';
const { createItemMute } = require('../../Plugin/mediaMute');

module.exports = createItemMute({
    command: 'muteimage',
    aliases: ['imageban', 'banimage', 'unmuteimage'],
    label: 'image',
    article: 'an',
    kind: 'image',
    dbFile: 'mutedImages.json',
    handlerName: 'handleMutedImage',
});
