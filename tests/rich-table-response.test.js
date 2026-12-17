'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    sendRichTable,
    toRichAIContent,
    withRichTableResponse
} = require('../src/Utils/rich-table-response');

const legacy = {
    headerText: '## Weather in Lagos',
    contentText: '---',
    title: '📊 Weather Report',
    table: [
        ['🌤️ Condition', 'Sunny'],
        ['🌡️ Temperature', 28]
    ],
    footerText: 'Powered by CRYSNOVA'
};

test('legacy key-value table becomes a RichAI table without dropping its first data row', () => {
    assert.deepEqual(toRichAIContent(legacy), {
        table: {
            title: '📊 Weather Report',
            headerText: '## Weather in Lagos',
            headers: ['Field', 'Value'],
            rows: [['🌤️ Condition', 'Sunny'], ['🌡️ Temperature', '28']],
            footer: 'Powered by CRYSNOVA'
        }
    });
});

test('recognized legacy header rows become RichAI columns instead of duplicate data', () => {
    const content = toRichAIContent({
        title: 'History',
        table: [['📅 Year', '📜 Event'], ['2025', 'Example event']]
    });
    assert.deepEqual(content.table.headers, ['📅 Year', '📜 Event']);
    assert.deepEqual(content.table.rows, [['2025', 'Example event']]);
});

test('socket adapter routes only legacy table payloads through sendRichAIResponse and keeps quotes', async () => {
    const calls = [];
    const sock = {
        marker: 'socket-context',
        sendMessage(...args) { calls.push(['sendMessage', this.marker, ...args]); },
        sendRichAIResponse(...args) { calls.push(['sendRichAIResponse', this.marker, ...args]); },
        ping() { return this.marker; }
    };
    const adapted = withRichTableResponse(sock);
    const quoted = { key: { id: 'quoted-message' } };

    await adapted.sendMessage('chat@g.us', legacy, { quoted });
    await adapted.sendMessage('chat@g.us', { text: 'plain' });

    assert.equal(calls[0][0], 'sendRichAIResponse');
    assert.equal(calls[0][1], 'socket-context');
    assert.equal(calls[0][2], 'chat@g.us');
    assert.deepEqual(calls[0][3], toRichAIContent(legacy));
    assert.equal(calls[0][4], quoted);
    assert.equal(calls[1][0], 'sendMessage');
    assert.equal(calls[1][3].text, 'plain');
    assert.equal(adapted.ping(), 'socket-context');
    assert.equal(withRichTableResponse(adapted), adapted);
});

test('adapter falls back to the legacy sendMessage payload when the rich API is unavailable', async () => {
    let call;
    const adapted = withRichTableResponse({ sendMessage: async (...args) => { call = args; } });
    await adapted.sendMessage('chat@g.us', legacy, { quoted: 'message' });
    assert.deepEqual(call, ['chat@g.us', legacy, { quoted: 'message' }]);
});
