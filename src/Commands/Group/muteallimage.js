'use strict';
const { createUserMute } = require('../../Plugin/mediaMute');

module.exports = createUserMute({
    command: 'muteallimage',
    aliases: ['imagebanall', 'banallimage', 'unmuteallimage'],
    label: 'images',
    singular: 'image',
    kind: 'image',
    dbFile: 'mutedImagesAll.json',
    handlerName: 'handleMutedAllImage',
    unmuteName: 'unmuteallimage',
});
