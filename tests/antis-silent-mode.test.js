'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const originalCwd = process.cwd();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-antis-silent-'));
process.chdir(tempDir);

const control = require(path.join(originalCwd, 'src/Plugin/moderationControl.js'));
const antimode = require(path.join(originalCwd, 'src/Commands/Admin/antimode.js'));
const antilink = require(path.join(originalCwd, 'src/Commands/Admin/antilink.js'));
const antitag = require(path.join(originalCwd, 'src/Commands/Admin/antitag.js'));
const antiword = require(path.join(originalCwd, 'src/Commands/Admin/antiword.js'));
const antiraid = require(path.join(originalCwd, 'src/Commands/Admin/antiraid.js'));
const tkick = require(path.join(originalCwd, 'src/Plugin/tkick.js'));
const { createAntiMessageModeration } = require(path.join(originalCwd, 'src/Plugin/antiMessageModeration.js'));
const commandRegistry = require(path.join(originalCwd, 'src/Plugin/crysCmd.js'));
const configManager = require(path.join(originalCwd, 'src/Plugin/configManager.js'));
const GROUP = '120363000000000000@g.us';
const OTHER_GROUP = '120363000000000001@g.us';
const USER = '15550001@s.whatsapp.net';
const NORMAL = '15550002@s.whatsapp.net';
const BOT = '15559999@s.whatsapp.net';

function restoreGroup(group, before) {
    const db = control.read();
    if (before === undefined) delete db[group];
    else db[group] = before;
    control.write(db);
}

function createSocket() {
    const sent = [];
    const routed = [];
    return {
        sent,
        routed,
        user: { id: BOT },
        groupMetadata: async () => ({ participants: [
            { id: USER, admin: null },
            { id: NORMAL, admin: null },
            { id: BOT, admin: 'admin' },
        ] }),
        sendMessage: async (...args) => { sent.push(args); return { key: { id: `sent-${sent.length}` } }; },
        route: async (...args) => { routed.push(args); return [{ jid: 'r', id: 'routed' }]; },
        groupParticipantsUpdate: async () => [],
    };
}

test.after(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
});

test('global and per-system silent settings are group-scoped and independent of enforcement enablement', async () => {
    const before = control.read()[GROUP];
    const otherBefore = control.read()[OTHER_GROUP];
    try {
        control.setModerationEnabled(GROUP, true);
        control.setModerationSilent(GROUP, true, 'antilink');
        assert.equal(control.isModerationEnabled(GROUP), true);
        assert.equal(control.isModerationSilent(GROUP, 'antilink'), true);
        assert.equal(control.getModerationMode(GROUP, 'antilink'), 'secret');
        assert.equal(control.isModerationSilent(GROUP, 'antiword'), false);
        assert.equal(control.isModerationSilent(OTHER_GROUP, 'antilink'), false);

        control.setModerationSilent(GROUP, true);
        assert.equal(control.getModerationMode(GROUP), 'secret');
        assert.equal(control.isModerationSilent(GROUP, 'antiword'), true);
        control.setModerationSilent(GROUP, false);
        assert.equal(control.getModerationMode(GROUP), 'print');
        assert.equal(control.isModerationSilent(GROUP, 'antiword'), false);
        assert.equal(control.isModerationSilent(GROUP, 'antilink'), true, 'per-system silence survives global print mode');
    } finally {
        restoreGroup(GROUP, before);
        restoreGroup(OTHER_GROUP, otherBefore);
    }
});

test('/antimode silent and print alter only the group-wide output mode', async () => {
    const before = control.read()[GROUP];
    const replies = [];
    try {
        control.setModerationSilent(GROUP, true, 'antilink');
        await antimode.execute({}, { chat: GROUP }, { args: ['silent'], reply: async text => replies.push(text) });
        assert.equal(control.getModerationMode(GROUP), 'secret');
        assert.equal(control.isModerationSilent(GROUP, 'antiword'), true);
        await antimode.execute({}, { chat: GROUP }, { args: ['print'], reply: async text => replies.push(text) });
        assert.equal(control.getModerationMode(GROUP), 'print');
        assert.equal(control.isModerationSilent(GROUP, 'antiword'), false);
        assert.equal(control.isModerationSilent(GROUP, 'antilink'), true);
        assert.equal(replies[0], 'Mode: -s');
        assert.equal(replies[1], 'Mode: -p');
    } finally {
        restoreGroup(GROUP, before);
    }
});

test('moderation settings show only the current mode value', async () => {
    const before = control.read()[GROUP];
    const replies = [];
    const reply = async text => replies.push(text);
    try {
        control.setModerationSilent(GROUP, true, 'antilink');
        await antilink.execute({}, { isGroup: true, chat: GROUP }, { args: ['status'], reply, prefix: '/' });
        await antitag.execute({}, { isGroup: true, chat: GROUP }, { args: ['status'], reply, prefix: '/' });
        await antimode.execute({}, { chat: GROUP }, { args: ['status'], reply, prefix: '/' });

        assert.match(replies[0], /• Mode : -s/);
        assert.match(replies[1], /• Mode : -p/);
        assert.equal(replies[2], 'Mode: -p');
        assert.doesNotMatch(replies.join('\n'), /Notice mode|Per-system|antimode silent|whisper|secret delivery/i);
    } finally {
        restoreGroup(GROUP, before);
    }
});

test('the message router consumes -s as a per-system mode switch', async () => {
    const before = control.read()[GROUP];
    const previousPublicMode = configManager.getVar('PUBLIC_MODE');
    const runtimeConfigPath = path.join(originalCwd, 'database', 'runtime-config.json');
    const previousRuntimeConfig = fs.readFileSync(runtimeConfigPath);
    const previousRegistry = new Map(commandRegistry.getAll());
    const sent = [];
    const originalModuleLoad = Module._load;
    let handleMessage;
    try {
        Module._load = function loadWithMockChalk(request, parent, isMain) {
            if (request === 'chalk') return { red: value => value, cyan: value => value };
            return originalModuleLoad.call(this, request, parent, isMain);
        };
        ({ handleMessage } = require(path.join(originalCwd, 'src/Plugin/crysMsg.js')));
    } finally {
        Module._load = originalModuleLoad;
    }

    try {
        configManager.setVar('PUBLIC_MODE', true);
        commandRegistry.clearRegistry();
        commandRegistry.registerCommand({
            name: 'antilink',
            groupOnly: true,
            adminOnly: true,
            execute: async () => assert.fail('mode-only flags must not reach the individual command parser'),
        });
        const socket = {
            user: { id: BOT },
            groupMetadata: async () => ({ participants: [
                { id: USER, admin: 'admin' },
                { id: BOT, admin: 'admin' },
            ] }),
            sendMessage: async (...args) => { sent.push(args); return {}; },
        };
        const message = {
            sender: USER,
            chat: GROUP,
            isGroup: true,
            key: { remoteJid: GROUP, participant: USER, id: 'silent-flag-test', fromMe: false },
            message: { conversation: '.antilink -s' },
            text: '.antilink -s',
        };
        await handleMessage(socket, message, {});
        assert.equal(control.getModerationMode(GROUP, 'antilink'), 'secret');
        assert.equal(sent.some(([, payload]) => /antilink: -s/.test(payload?.text || '')), true);

        commandRegistry.registerCommand({
            name: 'antitag',
            groupOnly: true,
            adminOnly: true,
            execute: async () => assert.fail('mode-only flags must not reach the individual command parser'),
        });
        message.key.id = 'none-flag-test';
        message.message = { conversation: '.antitag -n' };
        message.text = '.antitag -n';
        await handleMessage(socket, message, {});
        assert.equal(control.getModerationMode(GROUP, 'antitag'), 'none');
        assert.equal(control.getModerationMode(GROUP), 'print');

        let antiwordArgs;
        commandRegistry.registerCommand({
            name: 'antiword',
            groupOnly: true,
            adminOnly: true,
            execute: async (_sock, _message, { args }) => { antiwordArgs = args; },
        });
        message.key.id = 'silent-flag-data-test';
        message.message = { conversation: '.antiword add -s' };
        message.text = '.antiword add -s';
        await handleMessage(socket, message, {});
        assert.deepEqual(antiwordArgs, ['add']);
        assert.equal(control.getModerationMode(GROUP, 'antiword'), 'secret');
        assert.equal(control.getModerationMode(GROUP), 'print');
    } finally {
        restoreGroup(GROUP, before);
        if (previousPublicMode === undefined) configManager.delVar('PUBLIC_MODE');
        else configManager.setVar('PUBLIC_MODE', previousPublicMode);
        fs.writeFileSync(runtimeConfigPath, previousRuntimeConfig);
        commandRegistry.clearRegistry();
        for (const [key, command] of previousRegistry) commandRegistry.getAll().set(key, command);
    }
});

test('silent mode suppresses shared anti notices but still deletes the violating message', async () => {
    const before = control.read()[GROUP];
    const warningsBefore = fs.existsSync(path.join(tempDir, 'database', 'testanti-warnings.json'))
        ? fs.readFileSync(path.join(tempDir, 'database', 'testanti-warnings.json'), 'utf8')
        : null;
    const plugin = createAntiMessageModeration({
        command: 'testanti',
        label: 'Test Anti',
        description: 'test fixture',
        databaseName: 'testanti.json',
        warningDatabaseName: 'testanti-warnings.json',
        detector: () => true,
        violationLabel: 'test content',
    });
    const socket = createSocket();
    const key = { id: 'silent-test-1', remoteJid: GROUP, participant: USER, fromMe: false };
    const message = { isGroup: true, chat: GROUP, sender: USER, key, text: 'violation', message: { conversation: 'violation' } };
    const envelope = { key, message: { conversation: 'violation' } };

    try {
        await plugin.execute(socket, message, { args: ['on'], reply: async () => {} });
        control.setModerationSilent(GROUP, true, 'testanti');
        assert.equal(await plugin.handleModeration(socket, message, envelope), true);
        assert.equal(socket.sent.filter(([, payload]) => payload?.delete).length, 1);
        assert.equal(socket.sent.filter(([, payload]) => typeof payload?.text === 'string').length, 0);
        assert.equal(socket.routed.length, 2);
        assert.deepEqual(socket.routed.map(([, scope]) => ({ include: scope.include, self: scope.self })), [
            { include: [USER], self: false },
            { include: [BOT], self: true },
        ]);

        control.setModerationMode(GROUP, 'none', 'testanti');
        socket.sent.length = 0;
        socket.routed.length = 0;
        key.id = 'none-test-2';
        assert.equal(await plugin.handleModeration(socket, message, envelope), true);
        assert.equal(socket.sent.filter(([, payload]) => payload?.delete).length, 1);
        assert.equal(socket.sent.filter(([, payload]) => typeof payload?.text === 'string').length, 0);
        assert.equal(socket.routed.length, 0);

        control.setModerationMode(GROUP, 'print', 'testanti');
        socket.sent.length = 0;
        socket.routed.length = 0;
        key.id = 'print-test-3';
        assert.equal(await plugin.handleModeration(socket, message, envelope), true);
        assert.equal(socket.sent.filter(([, payload]) => payload?.delete).length, 1);
        assert.equal(socket.sent.filter(([, payload]) => typeof payload?.text === 'string').length, 1);
        assert.equal(socket.routed.length, 0);
    } finally {
        restoreGroup(GROUP, before);
        const warningFile = path.join(tempDir, 'database', 'testanti-warnings.json');
        if (warningsBefore === null) fs.rmSync(warningFile, { force: true });
        else fs.writeFileSync(warningFile, warningsBefore);
    }
});

test('shared antis preserve silence in delayed timed-kick follow-ups', async () => {
    const before = control.read()[GROUP];
    const databaseDir = path.join(tempDir, 'database');
    fs.mkdirSync(databaseDir, { recursive: true });
    fs.writeFileSync(path.join(databaseDir, 'testanti-tkick.json'), JSON.stringify({
        [GROUP]: { enabled: true, action: 'tkick', tkickDuration: '5m' },
    }));
    const plugin = createAntiMessageModeration({
        command: 'testantitkick', label: 'Test Anti', description: 'test fixture',
        databaseName: 'testanti-tkick.json', warningDatabaseName: 'testanti-tkick-warnings.json',
        detector: () => true, violationLabel: 'test content',
    });
    const socket = createSocket();
    const key = { id: 'silent-tkick-1', remoteJid: GROUP, participant: USER, fromMe: false };
    const message = { isGroup: true, chat: GROUP, sender: USER, key, text: 'violation', message: { conversation: 'violation' } };
    const originalModuleLoad = Module._load;
    let tkickOptions;

    try {
        control.setModerationSilent(GROUP, true, 'testantitkick');
        Module._load = function loadWithTimedKickStub(request, parent, isMain) {
            if (request === './tkick' && parent?.filename.endsWith('/src/Plugin/antiMessageModeration.js')) {
                return {
                    parseTime: () => 5 * 60_000,
                    tkick: async (...args) => { tkickOptions = args[5]; },
                };
            }
            return originalModuleLoad.call(this, request, parent, isMain);
        };
        assert.equal(await plugin.handleModeration(socket, message, { key, message: message.message }), true);
        assert.deepEqual(tkickOptions, { silent: true, mode: 'secret' });
        assert.equal(socket.sent.filter(([, payload]) => payload?.delete).length, 1);
        assert.equal(socket.sent.filter(([, payload]) => typeof payload?.text === 'string').length, 0);
    } finally {
        Module._load = originalModuleLoad;
        restoreGroup(GROUP, before);
        fs.rmSync(path.join(databaseDir, 'testanti-tkick.json'), { force: true });
    }
});

test('AntiRaid keeps its trigger-time silent mode through the delayed restore notice', async () => {
    const before = control.read()[GROUP];
    const databaseDir = path.join(tempDir, 'database');
    const raidFile = path.join(databaseDir, 'antiraid.json');
    const previousRaidFile = fs.existsSync(raidFile) ? fs.readFileSync(raidFile, 'utf8') : null;
    fs.mkdirSync(databaseDir, { recursive: true });
    fs.writeFileSync(raidFile, JSON.stringify({
        [GROUP]: {
            enabled: true, threshold: 2, windowMs: 10_000, cooldownMs: 40,
            action: 'approval', recentJoins: [], cooldownUntil: 0,
            approvalChangedByRaid: false, approvalUntil: 0,
        },
    }));
    const socket = createSocket();
    const approvalModes = [];
    socket.groupJoinApprovalMode = async (_group, mode) => { approvalModes.push(mode); };

    try {
        control.setModerationSilent(GROUP, true);
        await antiraid.handleParticipantUpdate(socket, {
            id: GROUP, action: 'add', participants: [USER, '15550002@s.whatsapp.net'],
        });
        control.setModerationSilent(GROUP, false);
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.deepEqual(approvalModes, ['on', 'off']);
        assert.equal(socket.sent.filter(([, payload]) => typeof payload?.text === 'string').length, 0);
        assert.equal(socket.routed.length >= 1, true);
        assert.equal(socket.routed.some(([, scope]) => scope.include.includes(NORMAL)), false);
    } finally {
        antiraid.stopTimers();
        restoreGroup(GROUP, before);
        if (previousRaidFile === null) fs.rmSync(raidFile, { force: true });
        else fs.writeFileSync(raidFile, previousRaidFile);
    }
});

test('silent temp-kicks still DM the invite needed for privacy-blocked re-adds', async () => {
    const realSetTimeout = global.setTimeout;
    const sent = [];
    const socket = {
        groupParticipantsUpdate: async () => [],
        groupMetadata: async () => ({ subject: 'Silent test group', participants: [] }),
        groupInviteCode: async () => 'silent-invite-code',
        sendMessage: async (...args) => { sent.push(args); return {}; },
    };
    global.setTimeout = (callback, delay, ...args) => realSetTimeout(callback, Math.min(delay, 1), ...args);

    try {
        await tkick.tkick(socket, GROUP, USER, 1_000, 'silent test', { silent: true });
        await new Promise(resolve => realSetTimeout(resolve, 30));
        const privateInvites = sent.filter(([recipient, payload]) => recipient === USER && /chat\.whatsapp\.com\/silent-invite-code/.test(payload?.text || ''));
        const publicNotices = sent.filter(([recipient, payload]) => recipient === GROUP && typeof payload?.text === 'string');
        assert.equal(privateInvites.length, 1);
        assert.equal(publicNotices.length, 0);
    } finally {
        await tkick.undo(socket, GROUP, USER);
        global.setTimeout = realSetTimeout;
        fs.rmSync(path.join(tempDir, 'database', 'tkicks.json'), { force: true });
    }
});

test('silent mode suppresses bespoke AntiLink and AntiWord notices but keeps deleting violations', async () => {
    const before = control.read()[GROUP];
    const databaseDir = path.join(tempDir, 'database');
    fs.mkdirSync(databaseDir, { recursive: true });
    fs.writeFileSync(path.join(databaseDir, 'antilink.json'), JSON.stringify({
        [GROUP]: { enabled: true, action: 'delete', whitelist: [], permit: [], domains: [] },
    }));
    fs.writeFileSync(path.join(databaseDir, 'antiword.json'), JSON.stringify({
        [GROUP]: { enabled: true, action: 'delete', words: ['blockedword'] },
    }));
    const socket = createSocket();
    const linkKey = { id: 'silent-link-1', remoteJid: GROUP, participant: USER, fromMe: false };
    const linkMessage = {
        isGroup: true, chat: GROUP, sender: USER, key: linkKey, text: 'https://blocked.example',
        message: { conversation: 'https://blocked.example' },
    };
    const wordKey = { id: 'silent-word-1', remoteJid: GROUP, participant: USER, fromMe: false };
    const wordMessage = {
        isGroup: true, chat: GROUP, sender: USER, key: wordKey, text: 'blockedword',
        message: { conversation: 'blockedword' },
    };

    try {
        control.setModerationSilent(GROUP, true);
        await antilink.handleAntiLink(socket, linkMessage, { key: linkKey, message: linkMessage.message });
        await antiword.handleAntiWord(socket, wordMessage, { key: wordKey, message: wordMessage.message });
        assert.equal(socket.sent.filter(([, payload]) => payload?.delete).length, 2);
        assert.equal(socket.sent.filter(([, payload]) => typeof payload?.text === 'string').length, 0);
        assert.equal(socket.routed.length > 0, true);
        assert.equal(socket.routed.some(([, scope]) => scope.include.includes(NORMAL)), false);
        assert.equal(socket.routed.some(([, scope]) => scope.self === false && scope.include.includes(USER)), true);

        control.setModerationMode(GROUP, 'none');
        socket.sent.length = 0;
        socket.routed.length = 0;
        linkKey.id = 'none-link-2';
        wordKey.id = 'none-word-2';
        await antilink.handleAntiLink(socket, linkMessage, { key: linkKey, message: linkMessage.message });
        await antiword.handleAntiWord(socket, wordMessage, { key: wordKey, message: wordMessage.message });
        assert.equal(socket.sent.filter(([, payload]) => payload?.delete).length, 2);
        assert.equal(socket.sent.filter(([, payload]) => typeof payload?.text === 'string').length, 0);
        assert.equal(socket.routed.length, 0);
    } finally {
        restoreGroup(GROUP, before);
    }
});
