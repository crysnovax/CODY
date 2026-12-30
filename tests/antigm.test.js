const assert = require('node:assert/strict');
const test = require('node:test');

const command = require('../src/Commands/Admin/antigm.js');
const plogme = require('../src/Commands/Core/plogme.js');
const savemode = require('../src/Commands/Owner/savemode.js');
const { allVars, setVar, resetAll } = require('../src/Plugin/configManager');
const path = require('node:path');
const fsSync = require('node:fs');

test('antigm keeps its own aliases but does not steal antigroupstatus', () => {
    assert.ok(command.alias.includes('antigroupmention'));
    assert.ok(command.alias.includes('antigroupmsg'));
    // addCommand() is first-come-first-served, so claiming the name of the
    // dedicated Admin/antigroupstatus.js command stopped it from ever
    // registering and made ".antigroupstatus on" enable antigm instead.
    assert.equal(command.alias.includes('antigroupstatus'), false);
});

test('anti-group-status detects wrapped status mentions', () => {
    assert.equal(command.isStatusMention({
        message: {
            ephemeralMessage: {
                message: { groupStatusMentionMessage: { message: {} } },
            },
        },
    }), true);
});

test('PLOGME auto-replies are opt-in by default', () => {
    assert.equal(plogme.isEnabled('default-test-chat@s.whatsapp.net'), false);
});


test('SAVE_MODE blocks calls from unsaved contacts', async () => {
    const before = allVars();
    const calls = [];
    try {
        setVar('SAVE_MODE', true);
        const sock = {
            updateBlockStatus: async (jid, action) => calls.push(['block', jid, action]),
            rejectCall: async (id, jid) => calls.push(['reject', id, jid])
        };
        const blocked = await savemode.handleSaveModeCall(sock, {
            status: 'offer', id: 'call-1', from: '555123@s.whatsapp.net'
        }, { contacts: new Map() });
        assert.equal(blocked, true);
        assert.deepEqual(calls, [
            ['block', '555123@s.whatsapp.net', 'block'],
            ['reject', 'call-1', '555123@s.whatsapp.net']
        ]);
    } finally {
        resetAll();
        for (const [key, value] of Object.entries(before)) setVar(key, value);
    }
});

test('SAVE_MODE blocks an unsaved direct message that only has a push name', async () => {
    const before = allVars();
    const calls = [];
    try {
        setVar('SAVE_MODE', true);
        const sock = {
            updateBlockStatus: async (jid, action) => calls.push(['block', jid, action]),
            sendMessage: async () => ({}),
        };
        const store = { contacts: new Map([['555123@s.whatsapp.net', { id: '555123@s.whatsapp.net', notify: 'Stranger' }]]) };
        const m = { key: { remoteJid: '555123@s.whatsapp.net', fromMe: false }, sender: '555123@s.whatsapp.net' };
        const blocked = await savemode.handleSaveMode(sock, m, store);
        assert.equal(blocked, true);
        assert.deepEqual(calls, [['block', '555123@s.whatsapp.net', 'block']]);
    } finally {
        resetAll();
        for (const [key, value] of Object.entries(before)) setVar(key, value);
    }
});

test('SAVE_MODE does not block a contact saved in the address book', async () => {
    const before = allVars();
    const calls = [];
    try {
        setVar('SAVE_MODE', true);
        const sock = {
            updateBlockStatus: async (jid, action) => calls.push(['block', jid, action]),
            sendMessage: async () => ({}),
        };
        const store = { contacts: new Map([['555123@s.whatsapp.net', { id: '555123@s.whatsapp.net', name: 'Friend' }]]) };
        const m = { key: { remoteJid: '555123@s.whatsapp.net', fromMe: false }, sender: '555123@s.whatsapp.net' };
        const blocked = await savemode.handleSaveMode(sock, m, store);
        assert.equal(blocked, false);
        assert.deepEqual(calls, []);
    } finally {
        resetAll();
        for (const [key, value] of Object.entries(before)) setVar(key, value);
    }
});

test('SAVE_MODE blocks an unsaved LID contact and resolves its phone number', async () => {
    const before = allVars();
    const calls = [];
    try {
        setVar('SAVE_MODE', true);
        const sock = {
            updateBlockStatus: async (jid, action) => calls.push(['block', jid, action]),
            sendMessage: async () => ({}),
            signalRepository: { lidMapping: { getPNForLID: async () => '555123@s.whatsapp.net' } },
        };
        const store = { contacts: new Map([['777888@lid', { id: '777888@lid', phoneNumber: '555123', notify: 'Stranger' }]]) };
        const m = { key: { remoteJid: '777888@lid', fromMe: false }, sender: '777888@lid' };
        const blocked = await savemode.handleSaveMode(sock, m, store);
        assert.equal(blocked, true);
        assert.deepEqual(calls, [['block', '777888@lid', 'block']]);
    } finally {
        resetAll();
        for (const [key, value] of Object.entries(before)) setVar(key, value);
    }
});

test('/play sends an audio/mpeg payload without a rich preview', () => {
    const source = fsSync.readFileSync(path.join(process.cwd(), 'src/Commands/Downloader/play.js'), 'utf8');
    assert.match(source, /'mimetype':'audio\/mpeg'/);
    assert.doesNotMatch(source, /'contextInfo':\{'externalAdReply'/);
});
