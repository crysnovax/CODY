'use strict';
const { createItemMute } = require('../../Plugin/mediaMute');

module.exports = createItemMute({
    command: 'mutevideo',
    aliases: ['videoban', 'banvideo', 'unmutevideo'],
    label: 'video',
    article: 'a',
    kind: 'video',
    dbFile: 'mutedVideos.json',
    handlerName: 'handleMutedVideo',
});
