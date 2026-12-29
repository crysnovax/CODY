'use strict';
const { createUserMute } = require('../../Plugin/mediaMute');

module.exports = createUserMute({
    command: 'muteallvideo',
    aliases: ['videobanall', 'banallvideo', 'unmuteallvideo'],
    label: 'videos',
    singular: 'video',
    kind: 'video',
    dbFile: 'mutedVideosAll.json',
    handlerName: 'handleMutedAllVideo',
    unmuteName: 'unmuteallvideo',
});
