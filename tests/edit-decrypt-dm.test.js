'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const EDIT_TYPE = 1;
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'gitplog') {
        return {
            jidNormalizedUser: value => value,
            proto: {
                Message: {
                    SecretEncryptedMessage: { SecretEncType: { MESSAGE_EDIT: EDIT_TYPE } },
                    decode: () => ({ protocolMessage: { editedMessage: { conversation: '.help' } } })
                }
            }
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};
const { decryptSecretEdit } = require('../src/Plugin/editDecrypt');
Module._load = originalLoad;

function makeSecretEdit({ targetKey, sourceKey, secret, targetId, sender, ivByte }) {
    const iv = Buffer.alloc(12, ivByte);
    const info = Buffer.concat([
        Buffer.from(targetId),
        Buffer.from(sender),
        Buffer.from(sender),
        Buffer.from('Message Edit')
    ]);
    const key = Buffer.from(crypto.hkdfSync('sha256', secret, Buffer.alloc(32), info, 32));
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(Buffer.from('edit')), cipher.final()]);
    const payload = Buffer.concat([ciphertext, cipher.getAuthTag()]);
    return {
        key: { ...sourceKey },
        message: {
            secretEncryptedMessage: {
                targetMessageKey: { ...targetKey },
                encPayload: payload,
                encIv: iv,
                secretEncType: EDIT_TYPE
            }
        }
    };
}

test('decrypts a private-chat edit using the receiving chat key and preserves the original secret', async () => {
    const user = 'user@s.whatsapp.net';
    const bot = 'bot@s.whatsapp.net';
    const targetId = 'PRIVATE-EDIT-1';
    const secret = Buffer.alloc(32, 7);
    const original = {
        key: { remoteJid: user, id: targetId, fromMe: false },
        message: { messageContextInfo: { messageSecret: secret } }
    };
    const store = {
        messages: new Map([[`${user}:${targetId}`, { message: original, timestamp: 1 }]]),
        loadMessage: async (remoteJid, id) => {
            if (remoteJid !== user || id !== targetId) return null;
            return original;
        }
    };
    const sock = { user: { id: bot } };
    const edit = makeSecretEdit({
        targetKey: { remoteJid: bot, id: targetId, fromMe: true },
        sourceKey: { remoteJid: user, id: 'TRANSPORT-1', fromMe: false },
        secret,
        targetId,
        sender: user,
        ivByte: 3
    });

    assert.equal(await decryptSecretEdit(edit, store, sock), true);
    assert.equal(edit.key.remoteJid, user);
    assert.equal(edit.key.id, targetId);
    assert.equal(edit.key.fromMe, false);
    assert.deepEqual(edit.__deleteKey, original.key);
    assert.equal(edit.message.conversation, '.help');
});

test('decrypts second and third edits of the same private message while the original stays stored', async () => {
    const user = 'user@s.whatsapp.net';
    const bot = 'bot@s.whatsapp.net';
    const targetId = 'PRIVATE-EDIT-2';
    const secret = Buffer.alloc(32, 11);
    const original = {
        key: { remoteJid: user, id: targetId, fromMe: false },
        message: { messageContextInfo: { messageSecret: secret } }
    };
    const store = {
        messages: new Map([[`${user}:${targetId}`, { message: original, timestamp: 1 }]]),
        loadMessage: async (remoteJid, id) => (remoteJid === user && id === targetId ? original : null)
    };
    const sock = { user: { id: bot } };
    for (const [transportId, ivByte] of [['TRANSPORT-1', 4], ['TRANSPORT-2', 5], ['TRANSPORT-3', 6]]) {
        const edit = makeSecretEdit({
            targetKey: { remoteJid: bot, id: targetId, fromMe: true },
            sourceKey: { remoteJid: user, id: transportId, fromMe: false },
            secret,
            targetId,
            sender: user,
            ivByte
        });
        assert.equal(await decryptSecretEdit(edit, store, sock), true, `edit ${transportId} must decrypt`);
        assert.equal(edit.key.remoteJid, user);
        assert.equal(edit.key.id, targetId);
        assert.equal(edit.key.fromMe, false);
    }
});

test('routed edits do not replace the stored original message', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '?.js'), 'utf8');
    assert.match(
        source,
        /if \(!mek\.__codyEditRouted && mek\.key\?\.remoteJid && mek\.key\?\.id\) \{\s*storeBestMessage\(customStore, mek\);\s*\}/
    );
});
