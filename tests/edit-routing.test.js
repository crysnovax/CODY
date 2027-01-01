const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createEditRouteId,
    shouldRouteEditedMessage,
    buildEditedRouteEnvelope,
    createEditSignature
} = require('../src/Plugin/editRouting');

const groupKey = {
    remoteJid: 'chat@g.us',
    id: 'msg-1',
    fromMe: false,
    participant: 'user@s.whatsapp.net'
};

test('human edits route through the message pipeline', () => {
    assert.equal(shouldRouteEditedMessage(groupKey, { conversation: '/menu' }), true);
    assert.equal(shouldRouteEditedMessage(
        { ...groupKey, fromMe: true },
        { conversation: '/menu' }
    ), true, 'owner self-chat edits stay routable');
});

test('own bot rich or marker edits do not loop back', () => {
    assert.equal(shouldRouteEditedMessage(
        { ...groupKey, fromMe: true },
        { conversation: 'rendered\u200E' }
    ), false);
    assert.equal(shouldRouteEditedMessage(
        { ...groupKey, fromMe: true },
        { richResponseMessage: { messageType: 1 } }
    ), false);
    assert.equal(shouldRouteEditedMessage(
        { ...groupKey, fromMe: true },
        { botForwardedMessage: { message: {} } }
    ), false);
    assert.equal(shouldRouteEditedMessage(
        { ...groupKey, fromMe: true },
        { cards: [] }
    ), false);
});

test('status and missing chats do not route', () => {
    assert.equal(shouldRouteEditedMessage({ remoteJid: 'status@broadcast', id: 's' }, { conversation: 'x' }), false);
    assert.equal(shouldRouteEditedMessage(null, { conversation: 'x' }), false);
});

test('synthetic edit envelope keeps the target key and marks the route', () => {
    const key = { ...groupKey };
    const edited = { extendedTextMessage: { text: '/ping' } };
    const routeId = createEditRouteId(key, 4);
    const envelope = buildEditedRouteEnvelope(key, edited, routeId);

    assert.equal(routeId, 'msg-1:edit:4');
    assert.deepEqual(envelope.key, groupKey);
    assert.notEqual(envelope.key, key);
    assert.deepEqual(envelope.message, edited);
    assert.equal(envelope.__codyEditRouted, true);
    assert.equal(envelope.__codyEditRouteId, routeId);
});

test('upsert and update deliveries of the same edit share one signature', () => {
    const fromUpsert = createEditSignature(groupKey, { conversation: '/menu', contextInfo: { stanzaId: 's' } });
    const fromUpdate = createEditSignature(
        { ...groupKey },
        { contextInfo: { stanzaId: 's' }, conversation: '/menu' }
    );
    assert.equal(fromUpsert, fromUpdate);
    assert.notEqual(
        fromUpsert,
        createEditSignature(groupKey, { conversation: '/ping' })
    );
});
