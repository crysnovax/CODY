'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const plogme = require('../src/Commands/Core/plogme.js');
const aiCommand = require('../src/Commands/AI/plogme.js');

const PREXZY = 'https://prexzyapis.com';

for (const scenario of [
    {
        name: 'AI Chat Zag',
        path: '/ai/aichat-zag',
        field: 'prompt',
        response: { status: true, result: 'Zag reply' }
    },
    {
        name: 'Nemotron 3.5 Super VL',
        path: '/ai/nemotron-3-5-super-vl-120b-a12b',
        field: 'text',
        response: { status: true, model: 'nemotron-3-5-super-vl-120b-a12b', response: 'Nemotron reply' }
    }
]) {
    test(`PLOGME askAI falls back to ${scenario.name} using its configured POST field`, async () => {
        const calls = [];
        const primaryCalls = [];
        const client = {
            post: async (url, body) => {
                calls.push({ url, body });
                if (url.endsWith(scenario.path)) return { status: 200, data: scenario.response };
                throw new Error('provider unavailable');
            },
            get: async () => { throw new Error('GET should not be needed'); }
        };

        const answer = await plogme.askAI('hello from the regression test', client, {
            primaryApi: {
                ask: async (route, content) => {
                    primaryCalls.push({ route, content });
                    throw new Error('Cody primary API unavailable');
                }
            }
        });
        assert.equal(answer, scenario.name === 'AI Chat Zag' ? 'Zag reply' : 'Nemotron reply');
        assert.deepEqual(primaryCalls, [{ route: 'quick', content: 'hello from the regression test' }]);
        // Fallback models are tried in parallel, so the matching POST can be
        // any call — find it instead of assuming it finished last.
        const target = calls.find(call => call.url === `${PREXZY}${scenario.path}`);
        assert.ok(target, `${scenario.name} must receive a POST`);
        assert.deepEqual(target.body, { [scenario.field]: 'hello from the regression test' });
        assert.equal(calls.some(call => call.url.endsWith('/ai/ch')), true);
    });
}

test('model status probes report all fallback models and recognize both new endpoints', async () => {
    const postCalls = [];
    const getCalls = [];
    const client = {
        post: async (url, body) => {
            postCalls.push({ url, body });
            if (url.endsWith('/ai/aichat-zag')) return { status: 200, data: { status: true, result: 'available response' } };
            if (url.endsWith('/ai/nemotron-3-5-super-vl-120b-a12b')) return { status: 200, data: { status: true, response: 'available response' } };
            return { status: 503, data: { status: false } };
        },
        get: async (url) => {
            getCalls.push(url);
            return { status: 404, data: { status: false } };
        }
    };

    const statuses = await plogme.getAIModelStatuses({ client, timeout: 100 });
    assert.equal(statuses.length, 8);
    assert.equal(statuses.filter(model => model.available).length, 2);
    assert.equal(statuses.find(model => model.path === '/ai/aichat-zag').available, true);
    assert.equal(statuses.find(model => model.path === '/ai/nemotron-3-5-super-vl-120b-a12b').available, true);
    assert.equal(statuses.find(model => model.path === '/ai/ch').available, false);
    assert.deepEqual(postCalls.find(call => call.url.endsWith('/ai/aichat-zag')).body, { prompt: 'Reply with OK only.' });
    assert.deepEqual(postCalls.find(call => call.url.endsWith('/ai/nemotron-3-5-super-vl-120b-a12b')).body, { text: 'Reply with OK only.' });
    assert.equal(getCalls.length, 6);
});

test('.plogme Docker prints an individual online/offline state for each model', async () => {
    const original = plogme.getAIModelStatuses;
    const replies = [];
    plogme.getAIModelStatuses = async () => [
        { name: 'AI Chat Zag', available: true, httpStatus: 200 },
        { name: 'Nemotron 3.5 Super VL', available: false, httpStatus: 503 }
    ];
    try {
        await aiCommand.execute({}, { chat: 'test@s.whatsapp.net' }, {
            args: ['Docker'],
            reply: async message => replies.push(String(message))
        });
        assert.equal(replies.length, 1);
        assert.match(replies[0], /PLOGME DOCKER · MODEL STATUS/);
        assert.match(replies[0], /Available: 1\/2/);
        assert.match(replies[0], /AI Chat Zag: ONLINE · HTTP 200/);
        assert.match(replies[0], /Nemotron 3\.5 Super VL: OFFLINE · HTTP 503/);
    } finally {
        plogme.getAIModelStatuses = original;
    }
});
