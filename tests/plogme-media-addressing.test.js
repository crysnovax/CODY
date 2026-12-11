'use strict';

// Media is inspected only when it directly refers to Cody (quote, @-mention,
// or calling it by name) or when PLOGME runs in "all" mode. A bare image or
// voice note must stay passive context in every other mode.
const assert = require('node:assert/strict');
const test = require('node:test');
const plogme = require('../src/Commands/Core/plogme.js');

const chat = `media-addressing-${process.pid}@g.us`;

test.after(() => {
    plogme.setMode(chat, 'tag');
    plogme.setEnabled(chat, false);
});

test('tag mode does not inspect a bare image that never refers to Cody', async () => {
    plogme.setMode(chat, 'tag');
    plogme.setEnabled(chat, true);
    let scanned = false;
    let replies = 0;
    const handled = await plogme.execute(
        { user: { id: 'bot@s.whatsapp.net' }, sendMessage: async () => {} },
        {
            chat,
            isGroup: true,
            sender: 'ordinary@s.whatsapp.net',
            mentionedJid: [],
            message: { imageMessage: { mimetype: 'image/jpeg' } },
            key: { id: `bare-image-${process.pid}` }
        },
        {
            imageScanner: async () => { scanned = true; return ''; },
            imageDownloader: async () => Buffer.from('image'),
            reply: async () => { replies += 1; }
        }
    );
    assert.equal(handled, false);
    assert.equal(scanned, false, 'a bare unaddressed image must not be scanned');
    assert.equal(replies, 0, 'a bare unaddressed image must not get a reply');
});

test('a stripped quoted image is recovered from the store and scanned', async () => {
    // WhatsApp can send only a placeholder for a quoted image (view-once or a
    // message the store kept elsewhere). Cody must recover it and inspect it
    // instead of asking the owner to attach it again.
    const stripped = { id: 'stripped-image', fromMe: true, key: { id: 'stripped-image', fromMe: true } };
    const m = {
        chat,
        isGroup: true,
        sender: 'owner@s.whatsapp.net',
        quoted: stripped,
        message: { extendedTextMessage: { text: 'plogme what is this image' } },
        key: { id: `stripped-${process.pid}` },
        getQuotedMessage: async () => ({
            mtype: 'imageMessage',
            message: { imageMessage: { mimetype: 'image/jpeg' } },
            download: async () => Buffer.from('jpeg')
        })
    };
    assert.equal(plogme.findImageTarget(m), null, 'the stripped quote alone has no image payload');
    const recovered = await plogme.recoverQuotedMessage(m);
    assert.ok(recovered, 'the quoted message must be recovered');
    const target = plogme.findImageTarget(recovered);
    assert.ok(target, 'the recovered quoted message must resolve to an image target');
    const scan = await plogme.scanImageForPlogme(m, {
        target,
        downloader: async () => Buffer.from('jpeg'),
        scanner: async () => 'MODEL PICKER SCREEN'
    });
    assert.equal(scan.text, 'MODEL PICKER SCREEN');
    assert.match(scan.dataUri, /^data:image\/jpeg;base64,/);
});

test('inspect_media uses the built-in vision pipeline when no inspector is injected', async () => {
    // The live runtime never injects an inspector callback. The intent must
    // still read the quoted image through the vision route instead of
    // replying "Multimodal inspection is not connected".
    let replied = '';
    let visionMessages = null;
    const m = {
        chat,
        isGroup: true,
        sender: 'owner@s.whatsapp.net',
        message: { extendedTextMessage: { text: 'plogme inspect media' } },
        key: { id: `inspect-${process.pid}` },
        quoted: {
            mtype: 'imageMessage',
            message: { imageMessage: { mimetype: 'image/jpeg' } },
            download: async () => Buffer.from('jpeg')
        }
    };
    const res = await plogme.executeIntent(
        { sendMessage: async () => {} },
        m,
        {
            reply: async (value) => { replied = String(value); },
            authorized: true,
            imageScanner: async () => 'MODEL PICKER SCREEN',
            imageDownloader: async () => Buffer.from('jpeg'),
            inspectMediaAskAI: async (prompt, client, options) => {
                visionMessages = options.messages;
                return 'The screen shows a model picker.';
            }
        },
        { action: 'inspect_media', prompt: 'What is in this image?' }
    );
    assert.equal(res.handled, true);
    assert.match(replied, /model picker/i, 'the reply must come from the vision model');
    assert.ok(Array.isArray(visionMessages), 'the vision route must receive image messages');
    assert.ok(visionMessages[0].content.some(part => part.type === 'image_url'), 'the real image must be sent');
});

test('tag mode does not transcribe a bare voice note that never refers to Cody', async () => {
    plogme.setMode(chat, 'tag');
    plogme.setEnabled(chat, true);
    let transcribed = false;
    const handled = await plogme.execute(
        { user: { id: 'bot@s.whatsapp.net' }, sendMessage: async () => {} },
        {
            chat,
            isGroup: true,
            sender: 'ordinary@s.whatsapp.net',
            mentionedJid: [],
            message: { audioMessage: { mimetype: 'audio/ogg' } },
            key: { id: `bare-voice-${process.pid}` }
        },
        {
            audioTranscriber: async () => { transcribed = true; return 'should not run'; },
            audioDownloader: async () => Buffer.from('audio'),
            reply: async () => {}
        }
    );
    assert.equal(handled, false);
    assert.equal(transcribed, false, 'a bare unaddressed voice note must not be transcribed');
});
