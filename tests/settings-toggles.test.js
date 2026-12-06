'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getVar, setVar, delVar } = require('../src/Plugin/configManager');
const cpi = require('../src/Commands/Settings/cpi');
const startupmsg = require('../src/Commands/Settings/startupmsg');
const { sendConnectedMessage } = require('../library/C2582');

const runCommand = (command, args) => {
    const replies = [];
    return command.execute({}, {}, {
        args,
        reply: async message => {
            replies.push(message);
            return message;
        }
    }).then(() => replies);
};

test('Cody Presence Indicator is enabled by default and can be toggled', async () => {
    const previous = getVar('CODY_PRESENCE_INDICATOR');
    try {
        delVar('CODY_PRESENCE_INDICATOR');
        assert.equal(getVar('CODY_PRESENCE_INDICATOR', true), true);

        await runCommand(cpi, ['off']);
        assert.equal(getVar('CODY_PRESENCE_INDICATOR', true), false);
        await runCommand(cpi, ['on']);
        assert.equal(getVar('CODY_PRESENCE_INDICATOR', true), true);
    } finally {
        if (previous === undefined || previous === null) delVar('CODY_PRESENCE_INDICATOR');
        else setVar('CODY_PRESENCE_INDICATOR', previous);
    }
});

test('startup connected message is enabled by default and can be disabled', async () => {
    const previous = getVar('STARTUPMSG');
    const sock = { sendMessage: async () => ({ key: { id: 'should-not-send' } }) };
    try {
        delVar('STARTUPMSG');
        assert.equal(getVar('STARTUPMSG', true), true);

        await runCommand(startupmsg, ['off']);
        assert.equal(getVar('STARTUPMSG', true), false);
        assert.equal(await sendConnectedMessage(sock, { settings: {} }, 3000, { envOwner: '2348012345678' }), false);
    } finally {
        if (previous === undefined || previous === null) delVar('STARTUPMSG');
        else setVar('STARTUPMSG', previous);
    }
});
