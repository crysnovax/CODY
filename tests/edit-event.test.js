const test = require('node:test');
const assert = require('node:assert/strict');
const {
    extractEditedMessage,
    mergeEditAuthorKey,
    normalizeEditUpdate,
    normalizeEditUpdates
} = require('../src/Plugin/editEvent');

test('extracts the plogme 2.0.5 messages.update human-edit shape', () => {
    const edited = { conversation: 'new human text' };
    assert.deepEqual(extractEditedMessage({
        message: { editedMessage: { message: edited } }
    }), edited);
});

test('extracts raw protocol and forwarded edit shapes', () => {
    const edited = { extendedTextMessage: { text: 'edited text' } };
    assert.deepEqual(extractEditedMessage({ protocolMessage: { editedMessage: edited } }), edited);
    assert.deepEqual(extractEditedMessage({
        message: { botForwardedMessage: { message: { protocolMessage: { editedMessage: edited } } } }
    }), edited);
});

test('normalizes human edit to the target key and direct updated message', () => {
    const key = { remoteJid: '12345@s.whatsapp.net', id: 'original-id', fromMe: false };
    const edited = { conversation: 'edited text' };
    const result = normalizeEditUpdate({
        key,
        update: { message: { editedMessage: { message: edited } } }
    });
    assert.equal(result.key, key);
    assert.deepEqual(result.update.message, edited);
    assert.deepEqual(result.message.editedMessage, edited);
    assert.equal(result.update.remoteJid, key.remoteJid);
    assert.equal(result.update.id, key.id);
});

test('normalizes edits when plogme nests the target key inside update.key', () => {
    const key = { remoteJid: 'group@g.us', id: 'nested-target', participant: 'user@s.whatsapp.net' };
    const edited = { conversation: 'human group edit' };
    const result = normalizeEditUpdate({
        update: { key, message: { editedMessage: { message: edited } } }
    });
    assert.equal(result.key, key);
    assert.equal(result.update.remoteJid, key.remoteJid);
    assert.equal(result.update.id, key.id);
    assert.equal(result.update.participant, key.participant);
    assert.deepEqual(result.message.editedMessage, edited);
});

test('preserves the original participant when the edit transport key is bot-authored', () => {
    const transportKey = {
        remoteJid: 'group@g.us',
        id: 'edited-message',
        fromMe: true,
        participant: 'bot@s.whatsapp.net'
    };
    const originalKey = {
        remoteJid: 'group@g.us',
        id: 'edited-message',
        fromMe: false,
        participant: 'culprit@s.whatsapp.net'
    };
    assert.deepEqual(mergeEditAuthorKey(transportKey, originalKey), originalKey);
});

test('raw protocol edit keeps the receiving chat key and only takes the target id', () => {
    const edited = { conversation: '/menu' };
    const result = normalizeEditUpdate({
        key: {
            remoteJid: 'user@s.whatsapp.net',
            remoteJidAlt: 'user@lid',
            fromMe: false,
            id: 'edit-transport-id'
        },
        message: {
            protocolMessage: {
                key: {
                    remoteJid: 'bot@s.whatsapp.net',
                    fromMe: true,
                    id: 'original-id'
                },
                type: 14,
                editedMessage: edited
            }
        }
    });
    assert.equal(result.key.remoteJid, 'user@s.whatsapp.net');
    assert.equal(result.key.remoteJidAlt, 'user@lid');
    assert.equal(result.key.fromMe, false);
    assert.equal(result.key.id, 'original-id');
    assert.deepEqual(result.update.message, edited);
});

test('normalizes protocol edit batches without changing unrelated updates', () => {
    const unchanged = { key: { id: 'other' }, update: { status: 2 } };
    const edited = { conversation: 'edited' };
    const result = normalizeEditUpdates([
        unchanged,
        { key: { id: 'target' }, update: { protocolMessage: { editedMessage: edited } } }
    ]);
    assert.equal(result[0], unchanged);
    assert.deepEqual(result[1].update.message, edited);
    assert.deepEqual(result[1].message.editedMessage, edited);
    assert.equal(result[1].update.id, 'target');
});
