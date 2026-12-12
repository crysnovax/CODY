'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const { allVars, getVar, setVar, delVar } = require('../src/Plugin/configManager');
const { getAll, clearRegistry, registerCommand } = require('../src/Plugin/crysCmd');
const { resolvePrefix } = require('../src/Plugin/configManager');
const autoread = require('../src/Commands/Owner/autoread');
const toggleprivate = require('../src/Commands/Owner/⚇');

const originalModuleLoad = Module._load;
let handleMessage;
try {
    Module._load = function loadWithMinimalChalk(request, parent, isMain) {
        if (request === 'chalk') {
            return { red: text => text, cyan: text => text };
        }
        return originalModuleLoad.call(this, request, parent, isMain);
    };
    ({ handleMessage } = require('../src/Plugin/crysMsg'));
} finally {
    Module._load = originalModuleLoad;
}

const captureRuntimeVar = key => {
    const vars = allVars();
    return Object.prototype.hasOwnProperty.call(vars, key)
        ? { present: true, value: vars[key] }
        : { present: false };
};

const restoreRuntimeVar = (key, previous) => {
    if (previous.present) setVar(key, previous.value);
    else delVar(key);
};

test('Auto Read defaults OFF for DMs and groups and can still be enabled explicitly', async () => {
    const previousAutoRead = captureRuntimeVar('AUTO_READ');
    const previousGroupRead = captureRuntimeVar('AUTO_READ_GROUP');
    const previousEnvAutoRead = process.env.AUTO_READ;
    const configPath = require.resolve('../settings/config');
    const previousConfigModule = require.cache[configPath];
    const replies = [];

    try {
        delete process.env.AUTO_READ;
        delVar('AUTO_READ');
        delVar('AUTO_READ_GROUP');
        delete require.cache[configPath];
        const config = require('../settings/config');

        assert.equal(config.mode.autoRead, false);
        assert.equal(getVar('AUTO_READ', config.mode.autoRead), false);
        assert.equal(getVar('AUTO_READ_GROUP', config.mode.autoRead), false);

        await autoread.execute({}, {}, {
            args: [],
            reply: async text => replies.push(String(text))
        });
        assert.match(replies.at(-1), /Private: ✘ OFF/);
        assert.match(replies.at(-1), /Groups: ✘ OFF/);

        await autoread.execute({}, {}, { args: ['on'], reply: async text => replies.push(String(text)) });
        await autoread.execute({}, {}, { args: ['group', 'on'], reply: async text => replies.push(String(text)) });
        assert.equal(getVar('AUTO_READ', false), true);
        assert.equal(getVar('AUTO_READ_GROUP', false), true);
    } finally {
        restoreRuntimeVar('AUTO_READ', previousAutoRead);
        restoreRuntimeVar('AUTO_READ_GROUP', previousGroupRead);
        if (previousEnvAutoRead === undefined) delete process.env.AUTO_READ;
        else process.env.AUTO_READ = previousEnvAutoRead;
        delete require.cache[configPath];
        if (previousConfigModule) require.cache[configPath] = previousConfigModule;
    }
});

test('private-message reaction defaults OFF and explicit toggles remain available', async () => {
    const previous = captureRuntimeVar('PRIVATE_REACT');
    const replies = [];
    try {
        delVar('PRIVATE_REACT');
        await toggleprivate.execute({}, {}, {
            args: [],
            reply: async text => replies.push(String(text))
        });
        assert.equal(getVar('PRIVATE_REACT', false), true);
        assert.match(replies.at(-1), /_ON_/);

        await toggleprivate.execute({}, {}, {
            args: ['off'],
            reply: async text => replies.push(String(text))
        });
        assert.equal(getVar('PRIVATE_REACT', false), false);
        await toggleprivate.execute({}, {}, {
            args: ['on'],
            reply: async text => replies.push(String(text))
        });
        assert.equal(getVar('PRIVATE_REACT', false), true);
    } finally {
        restoreRuntimeVar('PRIVATE_REACT', previous);
    }
});

test('private-mode message handler does not react unless PRIVATE_REACT is explicitly enabled', async () => {
    const previousPrivateReact = captureRuntimeVar('PRIVATE_REACT');
    const previousPublicMode = captureRuntimeVar('PUBLIC_MODE');
    const previousEnvPublicMode = process.env.PUBLIC_MODE;
    const previousRegistry = new Map(getAll());
    const configPath = require.resolve('../settings/config');
    const previousConfigModule = require.cache[configPath];
    const reactions = [];
    const sock = {
        sendMessage: async (jid, content) => {
            if (content?.react) reactions.push([jid, content.react]);
            return {};
        }
    };
    const sender = '15550001111@s.whatsapp.net';
    const message = {
        sender,
        chat: sender,
        isGroup: false,
        key: { remoteJid: sender, id: 'private-reaction-default-test' },
        message: { conversation: 'private-react-default-probe' },
        text: 'private-react-default-probe'
    };

    try {
        delete process.env.PUBLIC_MODE;
        setVar('PUBLIC_MODE', false);
        delVar('PRIVATE_REACT');
        delete require.cache[configPath];
        clearRegistry();
        registerCommand({
            name: 'private-react-default-probe',
            ownerOnly: true,
            execute: async () => {}
        });
        const prefix = resolvePrefix();
        message.text = `${prefix}private-react-default-probe`;
        message.message.conversation = message.text;

        await handleMessage(sock, message, {});
        assert.deepEqual(reactions, []);

        setVar('PRIVATE_REACT', true);
        await handleMessage(sock, message, {});
        assert.equal(reactions.length, 1);
        assert.equal(reactions[0][1].text, '⚉');
    } finally {
        restoreRuntimeVar('PRIVATE_REACT', previousPrivateReact);
        restoreRuntimeVar('PUBLIC_MODE', previousPublicMode);
        if (previousEnvPublicMode === undefined) delete process.env.PUBLIC_MODE;
        else process.env.PUBLIC_MODE = previousEnvPublicMode;
        delete require.cache[configPath];
        if (previousConfigModule) require.cache[configPath] = previousConfigModule;
        clearRegistry();
        for (const [key, command] of previousRegistry) getAll().set(key, command);
    }
});
