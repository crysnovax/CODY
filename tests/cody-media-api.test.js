'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mediaApi = require('../src/Commands/Core/cody-media-api');
const plogme = require('../src/Commands/Core/plogme');
const generate = require('../src/Commands/AI/generate');

function jsonResponse(data, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => data };
}

test('Lodearink image generation polls the async task and downloads the completed result', async () => {
    const calls = [];
    const imageBytes = Buffer.alloc(300, 7);
    const fetchImpl = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        if (String(url).endsWith('/aiartgen/image?prompt=blue%20bird')) {
            return jsonResponse({ ok: true, task_id: 'task_123', status_url: 'https://api.lodearink.name.ng/aiartgen/status?taskId=task_123&type=image', result_url: 'https://api.lodearink.name.ng/aiartgen/result?taskId=task_123&type=image' });
        }
        if (String(url).includes('/aiartgen/result?')) {
            return jsonResponse({ ok: true, result: { task_id: 'task_123', status: 'completed', image_urls: ['https://r2.aiartgen.net/generation/result.jpg'] } });
        }
        if (String(url) === 'https://r2.aiartgen.net/generation/result.jpg') {
            return { ok: true, status: 200, arrayBuffer: async () => imageBytes };
        }
        assert.fail(`Unexpected fetch: ${url}`);
    };

    const result = await mediaApi.generateImage('blue bird', { fetchImpl, pollIntervalMs: 0, maxWaitMs: 1000 });
    assert.equal(result.taskId, 'task_123');
    assert.equal(result.url, 'https://r2.aiartgen.net/generation/result.jpg');
    assert.deepEqual(result.buffer, imageBytes);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].init.method || 'GET', 'GET');
});

test('Lodearink image generation accepts an immediate image result without task URLs', async () => {
    const imageBytes = Buffer.alloc(128, 3);
    const result = await mediaApi.generateImage('instant', {
        fetchImpl: async url => {
            if (String(url).includes('/aiartgen/image?')) return jsonResponse({ ok: true, result: { image_urls: ['https://r2.aiartgen.net/instant.png'] } });
            if (String(url) === 'https://r2.aiartgen.net/instant.png') return { ok: true, arrayBuffer: async () => imageBytes };
            assert.fail(`Unexpected fetch: ${url}`);
        }
    });
    assert.deepEqual(result.buffer, imageBytes);
    assert.equal(result.taskId, '');
});

test('Lodearink task polling stops on provider failure', async () => {
    await assert.rejects(mediaApi.generateImage('bad image', {
        fetchImpl: async url => String(url).includes('/aiartgen/image?')
            ? jsonResponse({ ok: true, task_id: 'task_bad' })
            : jsonResponse({ ok: true, result: { status: 'failed', error_message: 'render failed' } }),
        pollIntervalMs: 0,
        maxWaitMs: 1000
}), /render failed/);
});

test('image generation rejects a polling URL that escapes the trusted API origin', async () => {
    await assert.rejects(mediaApi.generateImage('unsafe', {
        fetchImpl: async () => jsonResponse({ ok: true, task_id: 'task_unsafe', result_url: 'https://attacker.example/aiartgen/result?taskId=x' })
    }), /unsafe polling URL/);
});

test('transcription posts the required multipart file and joins segment text', async () => {
    let request;
    const transcript = await mediaApi.transcribeAudio(Buffer.from('ogg-data'), {
        fetchImpl: async (url, init) => {
            request = { url: String(url), init };
            return jsonResponse({ transcript: { segments: [{ text: 'Hello' }, { text: 'there.' }] } });
        }
    });
    assert.equal(transcript, 'Hello there.');
    assert.equal(request.url, 'https://api.lodearink.name.ng/transcribe/transcribe');
    assert.equal(request.init.method, 'POST');
    assert.ok(request.init.body instanceof FormData);
    const file = request.init.body.get('file');
    assert.equal(file.type, 'audio/ogg');
    assert.equal(file.name, 'voice.ogg');
});

test('transcription reads transcript.text and rejects empty responses', async () => {
    assert.equal(mediaApi.normalizeTranscript({ transcript: { text: '  recognized words  ' } }), 'recognized words');
    await assert.rejects(mediaApi.transcribeAudio(Buffer.from('voice'), {
        fetchImpl: async () => jsonResponse({ transcript: { segments: [] } })
    }), /no transcript/);
});

test('PLOGME locates direct and quoted audio and puts transcript into message context', () => {
    const direct = { message: { audioMessage: { mimetype: 'audio/ogg', ptt: true } } };
    const quoted = { quoted: { mtype: 'audioMessage', message: { audioMessage: { mimetype: 'audio/ogg' } } } };
    assert.equal(plogme.findAudioTarget(direct), direct);
    assert.equal(plogme.findAudioTarget(quoted), quoted.quoted);
    const context = plogme.buildMessageContext({ chat: 'voice-test', message: {} });
    context.voiceTranscript = 'Turn left at the next street.';
    assert.match(plogme.formatMessageContext(context), /Turn left at the next street\./);
    assert.match(plogme.buildClassifierPrompt('Turn left at the next street.', context), /Turn left at the next street\./);
    assert.match(plogme.buildClassifierPrompt('Generate an image of a blue bird.'), /IMAGE GENERATION:[\s\S]*registered "generate" command/);
});

test('PLOGME uses its legacy transcription fallback when Lodearink fails', async () => {
    const target = { mtype: 'audioMessage', download: async () => Buffer.from('audio bytes') };
    const order = [];
    const transcript = await plogme.transcribeAudioForPlogme({}, {
        target,
        transcriber: async () => { order.push('primary'); throw new Error('offline'); },
        legacyTranscriber: async buffer => { order.push(`legacy:${buffer.toString()}`); return 'legacy words'; }
    });
    assert.equal(transcript, 'legacy words');
    assert.deepEqual(order, ['primary', 'legacy:audio bytes']);
});

test('PLOGME refuses to guess when both transcription providers fail', async () => {
    await assert.rejects(plogme.transcribeAudioForPlogme({}, {
        target: { mtype: 'audioMessage', download: async () => Buffer.from('audio') },
        transcriber: async () => '',
        legacyTranscriber: async () => ''
    }), /transcription failed/i);
});

test('PLOGME does not download or transcribe an unauthorized addressed voice note', async () => {
    let downloads = 0;
    let transcriptions = 0;
    const replies = [];
    const result = await plogme.execute({ user: { id: 'bot@s.whatsapp.net' } }, {
        chat: 'voice-auth-test@s.whatsapp.net',
        sender: '15550001111@s.whatsapp.net',
        isGroup: false,
        mentionedJid: ['bot@s.whatsapp.net'],
        mtype: 'audioMessage',
        message: { audioMessage: { ptt: true, mimetype: 'audio/ogg' } },
        key: { id: 'unauthorized-voice-test', participant: '15550001111@s.whatsapp.net' }
    }, {
        reply: async text => replies.push(String(text)),
        audioDownloader: async () => { downloads++; return Buffer.from('audio'); },
        audioTranscriber: async () => { transcriptions++; return 'should not run'; },
        legacyAudioTranscriber: async () => { transcriptions++; return 'should not run'; }
    });
    assert.equal(result, false);
    assert.equal(downloads, 0);
    assert.equal(transcriptions, 0);
    assert.deepEqual(replies, []);
});

test('generate command sends Lodearink image bytes as the WhatsApp image payload', async () => {
    const sent = [];
    const sock = {
        sendPresenceUpdate: async () => {},
        sendMessage: async (...args) => sent.push(args)
    };
    const message = { chat: 'test@s.whatsapp.net' };
    const result = await generate.execute(sock, message, {
        args: ['a', 'blue', 'bird'],
        reply: async value => value,
        imageGenerator: async prompt => ({ buffer: Buffer.alloc(256, 2), url: 'https://cdn.example.org/bird.jpg', prompt })
    });
    assert.equal(result, true);
    assert.deepEqual(sent[0][1].image, Buffer.alloc(256, 2));
    assert.equal(sent[0][2].quoted, message);
    assert.match(sent[0][1].caption, /a blue bird/);
});

test('generate command puts a trailing colour before the object instead of drawing a person', async () => {
    assert.equal(generate.normalizeImagePrompt('an apple green 🍏'), 'a green apple');
    assert.equal(generate.normalizeImagePrompt('apple green'), 'a green apple');
    assert.equal(generate.normalizeImagePrompt('a green apple'), 'a green apple');
    assert.equal(generate.normalizeImagePrompt('a cute green apple'), 'a cute green apple');
    assert.equal(generate.wantsPerson('a green apple'), false);
    assert.equal(generate.wantsPerson('portrait of a woman'), true);

    const sent = [];
    let usedPrompt = '';
    const sock = { sendPresenceUpdate: async () => {}, sendMessage: async (...args) => sent.push(args) };
    const result = await generate.execute(sock, { chat: 'test@s.whatsapp.net' }, {
        args: ['an', 'apple', 'green', '🍏'],
        reply: async value => value,
        imageGenerator: async prompt => {
            usedPrompt = prompt;
            return { buffer: Buffer.alloc(256, 5), url: 'https://cdn.example.org/apple.jpg' };
        }
    });
    assert.equal(result, true);
    assert.match(usedPrompt, /^a green apple/);
    assert.doesNotMatch(usedPrompt, /portrait/);
    assert.match(usedPrompt, /no people/i);
    assert.match(sent[0][1].caption, /a green apple/);
});

test('generate command keeps a portrait framing when the prompt asks for a person', async () => {
    let usedPrompt = '';
    const sock = { sendPresenceUpdate: async () => {}, sendMessage: async () => {} };
    await generate.execute(sock, { chat: 'test' }, {
        args: ['portrait', 'of', 'a', 'woman'],
        reply: async () => {},
        imageGenerator: async prompt => {
            usedPrompt = prompt;
            return { buffer: Buffer.alloc(256, 6), url: 'https://cdn.example.org/woman.jpg' };
        }
    });
    assert.match(usedPrompt, /portrait/);
    assert.doesNotMatch(usedPrompt, /no people/i);
});

test('generate command retains Pollinations/Prexzy fallbacks after primary failure', async () => {
    const sent = [];
    const sock = { sendPresenceUpdate: async () => {}, sendMessage: async (...args) => sent.push(args) };
    await generate.execute(sock, { chat: 'test' }, {
        args: ['sunset'],
        reply: async () => {},
        imageGenerator: async () => { throw new Error('primary down'); },
        fallbackClient: { get: async () => { throw new Error('pollinations down'); } }
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0][1].image.url, /^https:\/\/apis\.prexzyvilla\.site\/ai\/realistic\?/);
});
