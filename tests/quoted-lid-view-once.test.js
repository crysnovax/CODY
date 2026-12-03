const test = require('node:test');
const assert = require('node:assert/strict');
const { smsg } = require('../library/serialize');

function makeSock() {
    return {
        user: { id: 'bot@s.whatsapp.net' },
        decodeJid: jid => jid,
    };
}

test('group/LID stripped view-once quotes recover the original full WebMessageInfo', async () => {
    const chat = '120363409335395422@g.us';
    const id = 'AC3D661C6A690538B532805A60C62ADA';
    const original = {
        key: { remoteJid: chat, id, fromMe: false, participant: '176734297129201@lid' },
        message: { imageMessage: {
            mimetype: 'image/jpeg',
            url: 'https://media.example/lid-view-once',
            directPath: '/v/t62.7118-24/lid-view-once',
            mediaKey: Buffer.alloc(32, 9),
            fileEncSha256: Buffer.alloc(32, 8),
            viewOnce: true,
        } },
    };
    const sparse = {
        key: { remoteJid: chat, id, fromMe: false, participant: '176734297129201@lid' },
        message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
    };
    const store = {
        async loadMessage() { return sparse; },
        messages: new Map([[`${chat}:${id}`, { message: original, timestamp: Date.now() }]]),
    };
    const sock = makeSock();
    const command = await smsg(sock, {
        key: { remoteJid: chat, participant: 'bot@s.whatsapp.net', fromMe: false, id: 'lid-command' },
        message: { extendedTextMessage: { text: '.vv', contextInfo: {
            stanzaId: id,
            participant: '176734297129201@lid',
            remoteJid: chat,
            quotedMessage: sparse.message,
        } } },
    }, store);

    const recovered = await command.getQuotedMessage();
    assert.equal(recovered.key.participant, '176734297129201@lid');
    assert.equal(recovered.message.imageMessage.directPath, original.message.imageMessage.directPath);
    assert.deepEqual(recovered.message.imageMessage.mediaKey, original.message.imageMessage.mediaKey);
});
