'use strict';

// A captioned image must reach the vision route. Before this fix the intent
// classifier answered from the caption text alone and the picture was never
// read. (@crysnovax—FIX12-12-26)
process.env.OWNER_NUMBER = process.env.OWNER_NUMBER || '2348000000000';

const assert = require('node:assert/strict');
const test = require('node:test');
const plogme = require('../src/Commands/Core/plogme.js');

const chat = `media-caption-${process.pid}@s.whatsapp.net`;
const sender = '2348000000000@s.whatsapp.net';

test.after(() => {
    plogme.setMode(chat, 'tag');
    plogme.setEnabled(chat, false);
    if (plogme.clearMemory) plogme.clearMemory(chat);
});

test('a captioned image is answered from the picture, not the caption', async () => {
    plogme.setMode(chat, 'all');
    plogme.setEnabled(chat, true);
    let replied = '';
    let visionMessages = null;
    let classifyCalls = 0;
    const handled = await plogme.execute(
        {
            user: { id: 'bot@s.whatsapp.net' },
            sendMessage: async () => {},
            sendPresenceUpdate: async () => {}
        },
        {
            chat,
            isGroup: false,
            sender,
            mentionedJid: [],
            message: { imageMessage: { mimetype: 'image/jpeg', caption: 'Cody what is this?' } },
            key: { id: `caption-${process.pid}` }
        },
        {
            imageScanner: async () => '',
            imageDownloader: async () => Buffer.from('jpeg'),
            classifyIntent: async () => {
                classifyCalls += 1;
                return { action: 'chat', reply: 'It is a picture of a bicycle.' };
            },
            chatAskAI: async (prompt, client, options) => {
                visionMessages = options.messages || null;
                return 'The picture shows a red bicycle against a wall.';
            },
            reply: async value => { replied = String(value); }
        }
    );
    assert.equal(handled, true);
    assert.equal(classifyCalls, 1, 'the classifier runs once');
    assert.ok(Array.isArray(visionMessages), 'the answer must go through the vision route');
    assert.ok(visionMessages[0].content.some(part => part.type === 'image_url'), 'the real image must be sent');
    assert.match(replied, /red bicycle/, 'the reply comes from the vision model, not the caption-only intent');
    assert.doesNotMatch(replied, /picture of a bicycle\.$/, 'the caption-only intent reply must not be sent');
});

test('control actions keep their own handler even when an image is present', () => {
    assert.equal(plogme.delegatesMediaRequest({ action: 'chat', reply: 'hi' }, {}), true);
    assert.equal(plogme.delegatesMediaRequest({ action: 'inspect_media' }, {}), true);
    assert.equal(plogme.delegatesMediaRequest({ action: 'set_pp', target: 'bot' }, {}), false);
    assert.equal(plogme.delegatesMediaRequest({ action: 'chat', reply: 'hi' }, null), false);
});
