'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let downloadedEnvelope;
let mediaDownloadError = null;

function hasMediaKey(value, seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    if (value.mediaKey) return true;
    return Object.values(value).some(child => hasMediaKey(child, seen));
}

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'gitplog') {
        return {
            downloadContentFromMessage: async function* () {
                yield Buffer.from('direct-fallback-bytes');
            },
            downloadMediaMessage: async envelope => {
                downloadedEnvelope = envelope;
                if (mediaDownloadError) throw new Error(mediaDownloadError);
                if (!hasMediaKey(envelope?.message)) throw new Error('Cannot derive from empty media key');
                return Buffer.from('store-view-once-bytes');
            },
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

delete require.cache[require.resolve('../src/Commands/Converter/view-once')];
const vv = require('../src/Commands/Converter/view-once');
Module._load = originalLoad;

const CHAT = '120363409335395422@g.us';
const ID = 'AC3D661C6A690538B532805A60C62ADA';

// Exactly what WhatsApp now puts in contextInfo.quotedMessage for a view-once.
const strippedQuote = { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } };
const strippedWrapper = { viewOnceMessageV2: { message: strippedQuote } };
const fullWrapper = {
    viewOnceMessageV2: {
        message: {
            imageMessage: {
                mimetype: 'image/jpeg',
                viewOnce: true,
                url: 'https://media.example/view-once',
                directPath: '/v/t62.7118-24/view-once',
                mediaKey: Buffer.alloc(32, 9),
                fileSha256: Buffer.alloc(32, 3),
            },
        },
    },
};

function makeStore(records = []) {
    const messages = new Map(records.map(record => [`${CHAT}:${record.key.id}`, record]));
    return {
        messages,
        async loadMessage(remoteJid, id) {
            return messages.get(`${remoteJid}:${id}`) || null;
        },
    };
}

async function run({ quoted, recovered, store, sock = {} }) {
    const sent = [];
    const replies = [];
    const message = {
        body: '.vv',
        chat: CHAT,
        sender: 'bot@s.whatsapp.net',
        key: { remoteJid: CHAT, id: 'vv-command' },
        quoted,
    };
    if (recovered) message.getQuotedMessage = async () => recovered;
    const activeStore = store || makeStore();
    const previousStore = global.__codyMessageStore;
    global.__codyMessageStore = activeStore;
    const fullSock = {
        store: activeStore,
        sendMessage: async (...args) => { sent.push(args); },
        ev: { on() {}, off() {} },
        ...sock,
    };
    try {
        await vv.execute(fullSock, message, {
            args: [],
            prefix: '.',
            reply: async text => { replies.push(text); },
        });
    } finally {
        if (previousStore === undefined) delete global.__codyMessageStore;
        else global.__codyMessageStore = previousStore;
    }
    return { sent, replies };
}

test('vv downloads the Store original when the quoted copy is stripped', async () => {
    mediaDownloadError = null;
    downloadedEnvelope = null;
    const store = makeStore([{
        key: { remoteJid: CHAT, id: ID, fromMe: false, participant: '176734297129201@lid' },
        message: fullWrapper,
    }]);

    const { sent, replies } = await run({
        quoted: {
            ...strippedQuote.imageMessage,
            key: { remoteJid: CHAT, id: ID },
            id: ID,
            chat: CHAT,
        },
        recovered: {
            message: strippedWrapper,
            fakeObj: { key: { remoteJid: CHAT, id: ID }, message: strippedWrapper },
            download: async () => { throw new Error('Cannot derive from empty media key'); },
        },
        store,
    });

    assert.deepEqual(replies, []);
    assert.equal(sent[0][0], CHAT);
    assert.equal(sent[0][1].image.toString(), 'store-view-once-bytes');
    assert.equal(downloadedEnvelope.key.id, ID);
    assert.equal(downloadedEnvelope.message.viewOnceMessageV2.message.imageMessage.mediaKey.length, 32);
});

test('vv never reports a generic error when no media key exists anywhere', async () => {
    const { sent, replies } = await run({
        quoted: {
            ...strippedQuote.imageMessage,
            key: { remoteJid: CHAT, id: ID },
            id: ID,
            chat: CHAT,
        },
        recovered: {
            message: strippedWrapper,
            fakeObj: { key: { remoteJid: CHAT, id: ID }, message: strippedWrapper },
            download: async () => { throw new Error('Cannot derive from empty media key'); },
        },
        sock: {
            requestPlaceholderResend: async () => { throw new Error('not authenticated'); },
        },
    });

    assert.equal(sent.length, 0);
    assert.equal(replies.length, 1);
    assert.doesNotMatch(replies[0], /Error unlocking view-once/);
    assert.match(replies[0], /sent no media key/);
    assert.match(replies[0], /Cannot derive from empty media key/);
});

test('the arrival hook asks the phone once for a view-once stub', async () => {
    vv.setAutoVV(CHAT, true);
    const requests = [];
    const sock = {
        requestPlaceholderResend: async (key, data) => { requests.push({ key, data }); return 'request-id'; },
    };
    const stub = { key: { remoteJid: CHAT, id: `STUB-${Date.now()}`, fromMe: false, isViewOnce: true } };

    assert.equal(vv.requestEarlyViewOnceResend(sock, stub), true);
    assert.equal(vv.requestEarlyViewOnceResend(sock, stub), false);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(requests.length, 1);
    assert.equal(requests[0].key.id, stub.key.id);
    assert.equal(requests[0].key.isViewOnce, undefined);
});

test('the arrival hook stays quiet when AutoVV is off or the socket cannot resend', async () => {
    vv.setAutoVV(CHAT, false);
    const stub = { key: { remoteJid: CHAT, id: 'STUB-OFF', fromMe: false, isViewOnce: true } };
    const requests = [];
    assert.equal(vv.requestEarlyViewOnceResend({
        requestPlaceholderResend: async key => { requests.push(key); },
    }, stub), false);
    vv.setAutoVV(CHAT, true);
    assert.equal(vv.requestEarlyViewOnceResend({}, stub), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 0);
});
