'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const codyApi = require('../src/Commands/Core/cody-primary-api.js');
const plogme = require('../src/Commands/Core/plogme.js');

test('Cody primary API posts OpenAI-compatible messages and parses choices content', async () => {
    let request;
    const answer = await codyApi.complete('quick', [{ role: 'user', content: 'hello' }], {
        fetchImpl: async (url, init) => {
            request = { url, init, body: JSON.parse(init.body) };
            return {
                ok: true,
                status: 200,
                json: async () => ({ choices: [{ message: { content: 'Hi from Cody API' } }] })
            };
        }
    });
    assert.equal(request.url, 'https://cody.crysnovax.com/quick');
    assert.equal(request.init.method, 'POST');
    assert.deepEqual(request.body, { messages: [{ role: 'user', content: 'hello' }] });
    assert.equal(answer, 'Hi from Cody API');
});

test('Cody primary API rejects empty content and non-success HTTP statuses', async () => {
    await assert.rejects(
        codyApi.complete('quick', [{ role: 'user', content: 'hello' }], {
            fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) })
        }),
        /HTTP 503/
    );
    await assert.rejects(
        codyApi.complete('quick', [{ role: 'user', content: 'hello' }], {
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) })
        }),
        /no message content/
    );
});

test('Cody primary API routes by request type', () => {
    assert.equal(plogme.selectCodyRoute('User: Hi there\nPLOGME:'), 'quick');
    assert.equal(plogme.selectCodyRoute('User: What is CODY AI?\nPLOGME:'), 'search');
    assert.equal(plogme.selectCodyRoute('User: Compare these options and explain the trade-offs.\nPLOGME:'), 'reasoning');
    assert.equal(plogme.selectCodyRoute('hello', { route: 'vision' }), 'vision');
});

test('PLOGME tries Cody API first and returns its answer without calling fallback providers', async () => {
    const primaryCalls = [];
    const fallbackCalls = [];
    const answer = await plogme.askAI('User: What is CODY AI?\nPLOGME:', {
        post: async (...args) => fallbackCalls.push(args),
        get: async (...args) => fallbackCalls.push(args)
    }, {
        primaryApi: {
            ask: async (route, content) => {
                primaryCalls.push({ route, content });
                return 'Primary answer';
            }
        }
    });
    assert.equal(answer, 'Primary answer');
    assert.equal(primaryCalls[0].route, 'search');
    assert.equal(fallbackCalls.length, 0);
});

test('Cody primary API reads streamed reasoning deltas and returns the final answer', async () => {
    const steps = [];
    const sse = [
        'data: {"choices":[{"delta":{"reasoning_content":"First, check the dates."}}]}',
        '',
        'data: {"choices":[{"delta":{"reasoning_content":" Then add the days."}}]}',
        '',
        'data: {"choices":[{"delta":{"content":"The answer "}}]}',
        '',
        'data: {"choices":[{"delta":{"content":"is 4."}}]}',
        '',
        'data: [DONE]',
        ''
    ].join('\n');
    const answer = await codyApi.completeStream('reasoning', [{ role: 'user', content: 'hi' }], {
        onReasoning: delta => steps.push(delta),
        fetchImpl: async (url, init) => {
            assert.equal(url, 'https://cody.crysnovax.com/reasoning');
            assert.equal(JSON.parse(init.body).stream, true);
            return { ok: true, status: 200, text: async () => sse };
        }
    });
    assert.equal(answer, 'The answer is 4.');
    assert.deepEqual(steps, ['First, check the dates.', ' Then add the days.']);
});

test('Cody primary API accepts one JSON answer when the endpoint ignores streaming', async () => {
    const answer = await codyApi.completeStream('reasoning', [{ role: 'user', content: 'hi' }], {
        fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ choices: [{ message: { content: 'Plain answer' } }] })
        })
    });
    assert.equal(answer, 'Plain answer');
});

test('PLOGME streams the reasoning route when a progress sink is supplied', async () => {
    const calls = [];
    const deltas = [];
    const answer = await plogme.askAI('User: Compare these options and explain the trade-offs.\nPLOGME:', {
        post: async () => { throw new Error('fallback must not run'); },
        get: async () => { throw new Error('fallback must not run'); }
    }, {
        onReasoning: delta => deltas.push(delta),
        primaryApi: {
            ask: async () => { calls.push('ask'); return 'Non-streamed answer'; },
            completeStream: async (route, _content, options) => {
                calls.push(route);
                options.onReasoning('Thinking.');
                return 'Streamed answer';
            }
        }
    });
    assert.equal(answer, 'Streamed answer');
    assert.deepEqual(calls, ['reasoning']);
    assert.deepEqual(deltas, ['Thinking.']);
});

test('PLOGME reasoning progress posts short steps and removes its message', async () => {
    const sent = [];
    let clock = 0;
    const sock = {
        sendMessage: async (chat, payload) => {
            sent.push({ chat, payload });
            return { key: { id: 'progress-1', remoteJid: chat } };
        }
    };
    const progress = plogme.createReasoningProgress(sock, { chat: 'chat@s.whatsapp.net' }, {
        minInterval: 0,
        maxSteps: 2
    });
    clock += 1;
    await progress.push('First, check the dates. ');
    await progress.push('Then add the days. ');
    await progress.push('Finally, write the answer.');
    assert.ok(sent.length >= 1, 'at least one progress message is posted');
    assert.match(sent[0].payload.text, /First, check the dates/);
    assert.doesNotMatch(sent[0].payload.text, /Cody is working|steps so far/i, 'the message is natural language only');
    assert.match(sent.at(-1).payload.text, /Finally, write the answer/);
    assert.ok(sent.length <= 4, 'progress updates stay bounded');
    await progress.finish();
    assert.ok(sent.at(-1).payload.delete, 'the progress message is removed at the end');
});

test('PLOGME includes English OCR text in both vision input and message context', async () => {
    const image = Buffer.from('image bytes');
    let scannedLanguage;
    const scan = await plogme.scanImageForPlogme({
        quoted: { mtype: 'imageMessage', mimetype: 'image/png' }
    }, {
        downloader: async () => image,
        scanner: async (_buffer, options) => {
            scannedLanguage = options.language;
            return 'The sign says OPEN 24 HOURS';
        }
    });
    assert.equal(scannedLanguage, 'eng');
    assert.equal(scan.text, 'The sign says OPEN 24 HOURS');
    assert.match(plogme.formatMessageContext({ imageScan: scan }), /The sign says OPEN 24 HOURS/);
    const visionMessages = plogme.buildVisionMessages('Please read the image.', scan);
    assert.equal(visionMessages[0].content[0].text.includes('The sign says OPEN 24 HOURS'), true);
    assert.equal(visionMessages[0].content[1].image_url.url, scan.dataUri);
    assert.equal(plogme.selectCodyRoute('Please read the image.', { messages: visionMessages }), 'vision');
});
