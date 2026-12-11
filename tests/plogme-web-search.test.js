'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const plogme = require('../src/Commands/Core/plogme');

test('web research keeps the CODY /search answer when DuckDuckGo is blocked', async () => {
    const research = await plogme.researchWeb('latest update on Elon Musk flying cars', 3, {
        search: async query => {
            assert.match(query, /flying cars/);
            return { answer: 'Tesla is still in the testing phase.', urls: ['https://example.com/report'] };
        },
        fetch: async () => { throw new Error('captcha page'); }
    });
    assert.equal(research.answer, 'Tesla is still in the testing phase.');
    assert.equal(research.sources.length, 1);
    assert.equal(research.sources[0].url, 'https://example.com/report');
    assert.equal(research.sources[0].title, 'example.com');
});

test('web research reports a real failure only when both routes fail', async () => {
    await assert.rejects(plogme.researchWeb('anything', 3, {
        search: async () => { throw new Error('route down'); },
        fetch: async () => { throw new Error('blocked'); }
    }), /route down|blocked/);
});

test('source URLs are cleaned and de-duplicated', () => {
    const urls = plogme.extractSourceUrls('See https://a.example/x, and https://b.example/y. https://a.example/x');
    assert.deepEqual(urls, ['https://a.example/x', 'https://b.example/y']);
});
