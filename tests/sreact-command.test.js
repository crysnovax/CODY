'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sreact = require('../src/Commands/Owner/sreact');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const originalModuleLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'gitplog') {
        return { downloadContentFromMessage: async () => ({ async *[Symbol.asyncIterator]() {} }) };
    }
    return originalModuleLoad.call(this, request, parent, isMain);
};
const mention = require('../src/Commands/Owner/mention');
Module._load = originalModuleLoad;

test('.sreact relays the supplied default sticker as a reaction to the replied-to message', async () => {
    const calls = [];
    const replies = [];
    const targetKey = {
        remoteJid: '123@g.us',
        fromMe: false,
        id: 'target-message',
        participant: '456@s.whatsapp.net'
    };
    await sreact.execute({ relayMessage: async (...args) => calls.push(args) }, {
        chat: '123@g.us',
        quoted: { key: targetKey }
    }, { args: [], reply: async text => replies.push(text) });

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '123@g.us');
    assert.deepEqual(calls[0][1].messageContextInfo.messageAssociation, {
        associationType: 11,
        parentMessageKey: targetKey
    });
    assert.equal(calls[0][1].stickerMessage.premium, 1);
    assert.equal(calls[0][1].stickerMessage.contextInfo, undefined);
    assert.equal(calls[0][2] && Object.keys(calls[0][2]).length, 0);
    assert.equal(replies.length, 0);
    assert.equal(sreact.DEFAULT_STICKER_MESSAGE.url,
        'https://mmg.whatsapp.net/o1/v/t24/f2/m232/AQPEoFVa7kEaTxJ5N4kBacoDZ1k0IzHqkfsmUhLxV8C4xB11yCktX6UEHvkJnmgTsnEhoRW27_Pma0f92oVnKzwBB4YUsMbtz2HlS_Oxeg?ccb=9-4&oh=01_Q5Aa5wEK3E2DIH-ZBY_naItwmTshYSHL2bClVxX2UUGd6_gOyw&oe=6B0DB1D3&_nc_sid=e6ed6c&mms3=true');
});

test('.sreact 10 makes ten reaction attempts on the replied-to message', async () => {
    const calls = [];
    const targetKey = { remoteJid: '123@g.us', id: 'target-message' };
    await sreact.execute({ relayMessage: async (...args) => calls.push(args) }, {
        chat: '123@g.us',
        quoted: { key: targetKey }
    }, { args: ['10'], reply: async () => {} });

    assert.equal(calls.length, 10);
    assert.ok(calls.every(call => call[1].messageContextInfo.messageAssociation.parentMessageKey === targetKey));
});

test('.sreact asks for a reply instead of reacting to its own command', async () => {
    const replies = [];
    let relayed = false;
    await sreact.execute({ relayMessage: async () => { relayed = true; } }, {
        chat: '123@g.us',
        key: { id: 'command-message' }
    }, { args: [], reply: async text => replies.push(text) });

    assert.equal(relayed, false);
    assert.match(replies[0], /Reply to the message/);
});

test('.mention sreact selects the built-in sticker response without requiring setup', async () => {
    const configPath = path.resolve(__dirname, '../database/mention_config.json');
    const previousConfig = { ...mention.mentionConfig };
    const originalWriteFileSync = fs.writeFileSync;
    let savedConfig;
    const replies = [];
    fs.writeFileSync = function (file, data, ...rest) {
        if (path.resolve(String(file)) === configPath) {
            savedConfig = String(data);
            return;
        }
        return originalWriteFileSync.call(this, file, data, ...rest);
    };
    try {
        await mention.execute({}, {}, {
            args: ['sreact', '2'],
            prefix: '.',
            reply: async text => replies.push(text)
        });
        assert.equal(mention.mentionConfig.active, true);
        assert.equal(mention.mentionConfig.action, 'sreact');
        assert.equal(JSON.parse(savedConfig).action, 'sreact');
        assert.equal(mention.mentionConfig.sreactCount, 2);
        assert.equal(JSON.parse(savedConfig).sreactCount, 2);
        assert.match(replies[0], /STICKER REACTION/);
        assert.match(replies[0], /2/);
    } finally {
        fs.writeFileSync = originalWriteFileSync;
        Object.assign(mention.mentionConfig, previousConfig);
    }
});

test('.sreact saves a replied sticker and uses it for the association reaction', async () => {
    const sticker = {
        url: 'https://example.test/custom.webp',
        mimetype: 'image/webp',
        fileSha256: 'custom-sha256',
        isAiSticker: true,
        premium: 0,
        contextInfo: { isForwarded: true, forwardingScore: 4 }
    };
    const targetKey = { remoteJid: '123@g.us', id: 'sticker-message' };
    const originalExistsSync = fs.existsSync;
    const originalReadFileSync = fs.readFileSync;
    const originalWriteFileSync = fs.writeFileSync;
    const saved = new Map();
    fs.existsSync = file => path.resolve(String(file)) === path.resolve(sreact.CUSTOM_STICKER_FILE) || originalExistsSync(file);
    fs.readFileSync = (file, encoding) => {
        if (path.resolve(String(file)) === path.resolve(sreact.CUSTOM_STICKER_FILE)) {
            return JSON.stringify(saved.get(path.resolve(String(file))));
        }
        return originalReadFileSync(file, encoding);
    };
    fs.writeFileSync = (file, data, ...rest) => {
        if (path.resolve(String(file)) === path.resolve(sreact.CUSTOM_STICKER_FILE)) {
            saved.set(path.resolve(String(file)), JSON.parse(String(data)));
            return;
        }
        return originalWriteFileSync.call(this, file, data, ...rest);
    };
    try {
        const calls = [];
        await sreact.execute({ relayMessage: async (...args) => calls.push(args) }, {
            chat: '123@g.us',
            quoted: { key: targetKey, stickerMessage: sticker }
        }, { args: [], reply: async () => {} });
        assert.deepEqual(calls[0][1].stickerMessage, {
            url: sticker.url,
            mimetype: sticker.mimetype,
            fileSha256: sticker.fileSha256,
            isAiSticker: true,
            premium: 1
        });
    } finally {
        fs.existsSync = originalExistsSync;
        fs.readFileSync = originalReadFileSync;
        fs.writeFileSync = originalWriteFileSync;
    }
});

test('.sreact relays Lottie stickers with the Lottie protocol wrapper', async () => {
    const stickerPath = path.resolve(sreact.CUSTOM_STICKER_FILE);
    const originalExistsSync = fs.existsSync;
    const originalReadFileSync = fs.readFileSync;
    const originalWriteFileSync = fs.writeFileSync;
    const saved = new Map();
    const lottie = {
        mtype: 'lottieStickerMessage',
        message: { stickerMessage: {
            url: 'https://example.test/lottie.tgs',
            mimetype: 'application/gzip',
            premium: 0,
            contextInfo: { isForwarded: true, forwardingScore: 2 }
        } }
    };
    fs.existsSync = file => path.resolve(String(file)) === stickerPath || originalExistsSync(file);
    fs.readFileSync = (file, encoding) => path.resolve(String(file)) === stickerPath
        ? JSON.stringify(saved.get(stickerPath))
        : originalReadFileSync(file, encoding);
    fs.writeFileSync = (file, data, ...rest) => {
        if (path.resolve(String(file)) === stickerPath) {
            saved.set(stickerPath, JSON.parse(String(data)));
            return;
        }
        return originalWriteFileSync.call(this, file, data, ...rest);
    };
    try {
        const calls = [];
        await sreact.execute({ relayMessage: async (...args) => calls.push(args) }, {
            chat: '123@g.us',
            quoted: { key: { id: 'lottie-source' }, ...lottie }
        }, { args: [], reply: async () => {} });

        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0][1].lottieStickerMessage, {
            message: { stickerMessage: {
                url: 'https://example.test/lottie.tgs',
                mimetype: 'application/gzip',
                premium: 1
            } }
        });
        assert.equal(calls[0][1].stickerMessage, undefined);
        assert.equal(saved.get(stickerPath).__codyStickerEnvelope, 1);
    } finally {
        fs.existsSync = originalExistsSync;
        fs.readFileSync = originalReadFileSync;
        fs.writeFileSync = originalWriteFileSync;
    }
});

test('.sreact recognizes previously saved raw Lottie FutureProofMessage payloads', () => {
    const stickerPath = path.resolve(sreact.CUSTOM_STICKER_FILE);
    const originalExistsSync = fs.existsSync;
    const originalReadFileSync = fs.readFileSync;
    const legacy = { message: { stickerMessage: { url: 'https://example.test/legacy.tgs' } } };
    fs.existsSync = file => path.resolve(String(file)) === stickerPath || originalExistsSync(file);
    fs.readFileSync = (file, encoding) => path.resolve(String(file)) === stickerPath
        ? JSON.stringify(legacy)
        : originalReadFileSync(file, encoding);
    try {
        assert.deepEqual(sreact.loadStickerReactionEnvelope(), {
            type: 'lottieStickerMessage',
            value: legacy
        });
    } finally {
        fs.existsSync = originalExistsSync;
        fs.readFileSync = originalReadFileSync;
    }
});

test('.mention sreact saves a replied sticker for future mention reactions', async () => {
    const configPath = path.resolve(__dirname, '../database/mention_config.json');
    const stickerPath = path.resolve(sreact.CUSTOM_STICKER_FILE);
    const previousConfig = { ...mention.mentionConfig };
    const originalWriteFileSync = fs.writeFileSync;
    const writes = new Map();
    fs.writeFileSync = function (file, data, ...rest) {
        const resolved = path.resolve(String(file));
        if (resolved === configPath || resolved === stickerPath) {
            writes.set(resolved, String(data));
            return;
        }
        return originalWriteFileSync.call(this, file, data, ...rest);
    };
    try {
        await mention.execute({}, {
            quoted: { key: { id: 'sticker-message' }, stickerMessage: { url: 'https://example.test/mention.webp' } }
        }, {
            args: ['sreact'],
            prefix: '.',
            reply: async () => {}
        });
        assert.deepEqual(JSON.parse(writes.get(stickerPath)), { url: 'https://example.test/mention.webp' });
        assert.equal(mention.mentionConfig.action, 'sreact');
    } finally {
        fs.writeFileSync = originalWriteFileSync;
        Object.assign(mention.mentionConfig, previousConfig);
    }
});

test('.mention sreact resends premium and Lottie stickers as fresh premium reactions', async () => {
    const configPath = path.resolve(__dirname, '../database/mention_config.json');
    const stickerPath = path.resolve(sreact.CUSTOM_STICKER_FILE);
    const previousConfig = { ...mention.mentionConfig };
    const originalExistsSync = fs.existsSync;
    const originalReadFileSync = fs.readFileSync;
    const originalWriteFileSync = fs.writeFileSync;
    const savedFiles = new Map();
    const cases = [
        {
            name: 'premium',
            quoted: {
                mtype: 'stickerMessage',
                url: 'https://example.test/mention-premium.webp',
                premium: 0,
                isAiSticker: true,
                contextInfo: { isForwarded: true, forwardingScore: 4 }
            },
            expectedType: 'stickerMessage',
            assertPayload(message) {
                assert.equal(message.stickerMessage.url, this.quoted.url);
                assert.equal(message.stickerMessage.premium, 1);
                assert.equal(message.stickerMessage.isAiSticker, true);
                assert.equal(message.stickerMessage.contextInfo, undefined);
            }
        },
        {
            name: 'Lottie',
            quoted: {
                mtype: 'lottieStickerMessage',
                message: { stickerMessage: {
                    url: 'https://example.test/mention-lottie.tgs',
                    mimetype: 'application/gzip',
                    premium: 0,
                    contextInfo: { isForwarded: true, forwardingScore: 3 }
                } }
            },
            expectedType: 'lottieStickerMessage',
            assertPayload(message) {
                const sticker = message.lottieStickerMessage.message.stickerMessage;
                assert.equal(sticker.url, this.quoted.message.stickerMessage.url);
                assert.equal(sticker.premium, 1);
                assert.equal(sticker.contextInfo, undefined);
            }
        }
    ];
    fs.existsSync = file => {
        const resolved = path.resolve(String(file));
        if (resolved === stickerPath) return savedFiles.has(stickerPath);
        return originalExistsSync(file);
    };
    fs.readFileSync = (file, encoding) => {
        if (path.resolve(String(file)) === stickerPath) return JSON.stringify(savedFiles.get(stickerPath));
        return originalReadFileSync(file, encoding);
    };
    fs.writeFileSync = function (file, data, ...rest) {
        const resolved = path.resolve(String(file));
        if (resolved === stickerPath || resolved === configPath) {
            savedFiles.set(resolved, JSON.parse(String(data)));
            return;
        }
        return originalWriteFileSync.call(this, file, data, ...rest);
    };
    try {
        for (const item of cases) {
            savedFiles.clear();
            Object.assign(mention.mentionConfig, previousConfig);
            await mention.execute({}, {
                quoted: { key: { id: `${item.name}-sticker` }, ...item.quoted }
            }, {
                args: ['sreact'],
                prefix: '.',
                reply: async () => {}
            });
            assert.equal(mention.mentionConfig.action, 'sreact');

            const calls = [];
            await sreact.sendStickerReaction({ relayMessage: async (...args) => calls.push(args) }, '123@g.us', {
                remoteJid: '123@g.us',
                id: 'mentioned-message'
            }, mention.mentionConfig.sreactCount);

            assert.equal(calls.length, 1, `${item.name} resend count`);
            assert.ok(calls[0][1][item.expectedType], `${item.name} message wrapper`);
            assert.equal(calls[0][1].messageContextInfo.messageAssociation.parentMessageKey.id, 'mentioned-message');
            item.assertPayload(calls[0][1]);
        }
    } finally {
        fs.existsSync = originalExistsSync;
        fs.readFileSync = originalReadFileSync;
        fs.writeFileSync = originalWriteFileSync;
        Object.assign(mention.mentionConfig, previousConfig);
    }
});

test('.mention sticker action preserves Lottie and premium sticker protocol payloads', async () => {
    const configPath = path.resolve(__dirname, '../database/mention_config.json');
    const protocolPath = path.resolve(__dirname, '../database/mention-sticker-message.json');
    const previousConfig = { ...mention.mentionConfig };
    const originalExistsSync = fs.existsSync;
    const originalReadFileSync = fs.readFileSync;
    const originalWriteFileSync = fs.writeFileSync;
    const writes = new Map();
    const cases = [
        {
            name: 'Lottie',
            quoted: { mtype: 'lottieStickerMessage', message: { stickerMessage: {
                url: 'https://example.test/lottie.tgs',
                premium: 0,
                contextInfo: { isForwarded: true, forwardingScore: 3 }
            } } },
            type: 'lottieStickerMessage',
            expected: { message: { stickerMessage: { url: 'https://example.test/lottie.tgs', premium: 1 } } },
            kind: 'lottie'
        },
        {
            name: 'premium',
            quoted: {
                mtype: 'stickerMessage',
                url: 'https://example.test/premium.webp',
                isAiSticker: true,
                premium: 0,
                fileSha256: 'premium-hash',
                contextInfo: { isForwarded: true, forwardingScore: 5 }
            },
            type: 'stickerMessage',
            expected: { mtype: 'stickerMessage', url: 'https://example.test/premium.webp', isAiSticker: true, premium: 1, fileSha256: 'premium-hash' },
            kind: 'protocol'
        }
    ];
    fs.existsSync = file => path.resolve(String(file)) === protocolPath || originalExistsSync(file);
    fs.readFileSync = (file, encoding) => {
        if (path.resolve(String(file)) === protocolPath) return writes.get(protocolPath);
        return originalReadFileSync(file, encoding);
    };
    fs.writeFileSync = (file, data, ...rest) => {
        const resolved = path.resolve(String(file));
        if (resolved === configPath || resolved === protocolPath) {
            writes.set(resolved, String(data));
            return;
        }
        return originalWriteFileSync.call(this, file, data, ...rest);
    };
    try {
        for (const item of cases) {
            writes.clear();
            await mention.execute({}, { quoted: item.quoted }, {
                args: ['sticker'],
                prefix: '.',
                reply: async () => {}
            });
            assert.equal(mention.mentionConfig.stickerKind, item.kind, `${item.name} sticker kind`);
            const saved = JSON.parse(writes.get(protocolPath));
            assert.equal(saved.type, item.type, `${item.name} protocol type`);
            const calls = [];
            await mention.sendMentionSticker({ relayMessage: async (...args) => calls.push(args) }, '123@g.us');
            assert.deepEqual(calls[0][1][item.type], item.expected, `${item.name} protocol payload`);
        }
    } finally {
        fs.existsSync = originalExistsSync;
        fs.readFileSync = originalReadFileSync;
        fs.writeFileSync = originalWriteFileSync;
        Object.assign(mention.mentionConfig, previousConfig);
    }
});

test('mention sticker uploads are sent as premium:1 stickers', async () => {
    const stickerPath = path.join(require('node:os').tmpdir(), `cody-premium-${process.pid}-${Date.now()}.webp`);
    const previousConfig = { sticker: mention.mentionConfig.sticker, stickerKind: mention.mentionConfig.stickerKind, stickerIsAnimated: mention.mentionConfig.stickerIsAnimated };
    fs.writeFileSync(stickerPath, Buffer.from('RIFF0000WEBP'));
    try {
        mention.mentionConfig.sticker = stickerPath;
        mention.mentionConfig.stickerKind = 'sticker';
        mention.mentionConfig.stickerIsAnimated = false;
        const calls = [];
        await mention.sendMentionSticker({ sendMessage: async (...args) => calls.push(args) }, '123@g.us');
        assert.equal(calls[0][1].premium, 1);
        assert.equal(calls[0][1].isAnimated, false);
        assert.ok(Buffer.isBuffer(calls[0][1].sticker));
    } finally {
        fs.rmSync(stickerPath, { force: true });
        Object.assign(mention.mentionConfig, previousConfig);
    }
});

test('.sreact add saves a replied sticker without sending a reaction', async () => {
    const stickerPath = path.resolve(sreact.CUSTOM_STICKER_FILE);
    const originalWriteFileSync = fs.writeFileSync;
    let saved;
    const replies = [];
    fs.writeFileSync = function (file, data, ...rest) {
        if (path.resolve(String(file)) === stickerPath) {
            saved = JSON.parse(String(data));
            return;
        }
        return originalWriteFileSync.call(this, file, data, ...rest);
    };
    try {
        let relayed = false;
        await sreact.execute({ relayMessage: async () => { relayed = true; } }, {
            quoted: {
                key: { id: 'source-sticker' },
                stickerMessage: { url: 'https://example.test/add.webp', mimetype: 'image/webp' }
            }
        }, { args: ['add'], reply: async text => replies.push(text) });
        assert.deepEqual(saved, { url: 'https://example.test/add.webp', mimetype: 'image/webp' });
        assert.equal(relayed, false);
        assert.match(replies[0], /saved/i);
    } finally {
        fs.writeFileSync = originalWriteFileSync;
    }
});
