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
