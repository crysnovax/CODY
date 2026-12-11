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
