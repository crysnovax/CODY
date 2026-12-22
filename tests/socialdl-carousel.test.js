'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const carousel = require('../src/Plugin/socialDlCarousel');

function objectFactory() {
    return { fromObject: value => value };
}

const proto = {
    Message: {
        InteractiveMessage: Object.assign(objectFactory(), {
            CarouselMessage: objectFactory(),
            Header: objectFactory(),
            Body: objectFactory(),
            Footer: objectFactory(),
            NativeFlowMessage: objectFactory()
        })
    }
};

test('shared carousel helper preserves pintsearch format and sends via relayMessage', async () => {
    const generateCalls = [];
    const uploadedBuffers = [];
    const relayed = [];
    const fakePlogme = {
        proto,
        prepareWAMessageMedia: async ({ image }, options) => {
            uploadedBuffers.push({ image, upload: options.upload });
            return { imageMessage: { encoded: image.toString('base64') } };
        },
        generateWAMessageFromContent: (...args) => {
            generateCalls.push(args);
            return { key: { id: 'carousel-message-id' }, message: args[1] };
        }
    };
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === 'gitplog') return fakePlogme;
        return originalLoad.call(this, request, parent, isMain);
    };

    const sock = {
        user: { id: 'bot@s.whatsapp.net' },
        waUploadToServer: async () => {},
        relayMessage: async (...args) => { relayed.push(args); }
    };
    const msg = { key: { id: 'quoted-message' }, chat: 'chat@g.us' };
    const images = [
        { buffer: Buffer.from('first'), title: 'Search · result 1' },
        { buffer: Buffer.from('second'), title: 'Search · result 2' }
    ];

    try {
        await carousel.sendImageCarousel({
            sock,
            msg,
            from: msg.chat,
            query: 'Search',
            images,
            footerText: 'Cody AI · Pinterest Search ➲',
            headerTitle: '*Cody Pinterest search*',
            cardFooterText: 'Pinterest · CODY AI',
            buttonText: 'Open in Pinterest',
            buttonUrl: 'https://www.pinterest.com/search/pins/?q=Search'
        });
    } finally {
        Module._load = originalLoad;
    }

    assert.equal(uploadedBuffers.length, 2);
    assert.ok(uploadedBuffers.every(item => item.upload === sock.waUploadToServer));
    assert.equal(generateCalls.length, 1);
    const [destination, content, options] = generateCalls[0];
    assert.equal(destination, msg.chat);
    assert.equal(options.userJid, sock.user.id);
    assert.equal(options.quoted, msg);
    assert.deepEqual(content.viewOnceMessage.message.messageContextInfo, {
        deviceListMetadataVersion: 2,
        deviceListMetadata: {}
    });
    const interactive = content.viewOnceMessage.message.interactiveMessage;
    assert.equal(interactive.body.text, '♲ *Search*\nSwipe through 2 results below.');
    assert.equal(interactive.footer.text, 'Cody AI · Pinterest Search ➲');
    assert.deepEqual(interactive.header, { title: '*Cody Pinterest search*', hasMediaAttachment: false });
    assert.equal(interactive.carouselMessage.cards.length, 2);
    assert.deepEqual(interactive.carouselMessage.cards[0].header, {
        title: '',
        hasMediaAttachment: true,
        imageMessage: { encoded: Buffer.from('first').toString('base64') }
    });
    assert.equal(interactive.carouselMessage.cards[0].body.text, '☻ *Search*\nthis is img 1/2\n_Search · result 1_');
    assert.equal(interactive.carouselMessage.cards[0].footer.text, 'Pinterest · CODY AI');
    assert.deepEqual(JSON.parse(interactive.carouselMessage.cards[0].nativeFlowMessage.buttons[0].buttonParamsJson), {
        display_text: 'Open in Pinterest',
        url: 'https://www.pinterest.com/search/pins/?q=Search',
        merchant_url: 'https://www.pinterest.com/search/pins/?q=Search'
    });
    assert.equal(relayed.length, 1);
    assert.equal(relayed[0][0], msg.chat);
    assert.equal(relayed[0][2].messageId, 'carousel-message-id');
    assert.deepEqual(relayed[0][2].additionalNodes, [{
        tag: 'biz',
        attrs: {},
        content: [{
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
        }]
    }]);
});
