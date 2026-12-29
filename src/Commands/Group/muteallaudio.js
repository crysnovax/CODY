'use strict';
const { createUserMute } = require('../../Plugin/mediaMute');

module.exports = createUserMute({
    command: 'muteallaudio',
    aliases: ['audiobanall', 'banallaudio', 'unmuteallaudio'],
    label: 'audio files',
    singular: 'audio',
    kind: 'audio',
    dbFile: 'mutedAudiosAll.json',
    handlerName: 'handleMutedAllAudio',
    unmuteName: 'unmuteallaudio',
});
