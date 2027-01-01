const assert = require('node:assert/strict');
const test = require('node:test');

const evalCommand = require('../src/Commands/System/£.js');
const executionToggle = require('../src/Plugin/executionToggle');
const shellCommand = require('../src/Commands/System/shell.js');
const pythonCommand = require('../src/Commands/System/python.js');

const createContext = (text, overrides = {}) => {
    const replies = [];
    const sent = [];
    const reactions = [];

    const sock = {
        sendMessage: async (chat, content, options) => {
            sent.push({ chat, content, options });
            if (content.react) reactions.push(content.react);
            return {
                key: { id: `test-${sent.length}` },
                messageTimestamp: 1,
                message: content
            };
        },
        sendNode: async node => ({ node }),
        sendRawMessage: async node => ({ raw: node })
    };

    const message = {
        chat: '12345@s.whatsapp.net',
        key: { id: 'incoming-test' }
    };

    return {
        command: 'raw-eval',
        text,
        args: [],
        prefix: '.',
        isOwner: true,
        isDual: false,
        reply: async value => replies.push(String(value)),
        ...overrides,
        sock,
        message,
        replies,
        sent,
        reactions
    };
};

test('eval returns the result of a simple JavaScript expression', async () => {
    const context = createContext('1 + 1');

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(context.replies.length, 1);
    assert.match(context.replies[0], /2/);
});

test('raw Python execution returns Python output', async () => {
    const context = createContext('print(1 + 1)', { command: 'raw-python' });

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(context.replies.length, 1);
    assert.match(context.replies[0], /2/);
});

test('raw Python bridge dispatches send_message and reply helpers', async () => {
    const context = createContext(
        'send_message(chat, "hello from Python")\nreply("bridge reply")',
        { command: 'raw-python' }
    );

    await evalCommand.execute(context.sock, context.message, context);

    assert.ok(context.sent.some(item => item.chat === context.message.chat && item.content.text === 'hello from Python'));
    assert.ok(context.replies.some(value => value === 'bridge reply'));
});

test('raw Python bridge sends structured payloads without an empty result reply', async () => {
    const context = createContext(
        `send_message(chat, {"image": "https://example.test/image.jpg", "caption": "hello"})
send_message(chat, {"location": {"degreesLatitude": 1, "degreesLongitude": 2}})`,
        { command: 'raw-python' }
    );

    await evalCommand.execute(context.sock, context.message, context);

    assert.deepEqual(context.sent[0].content, {
        image: { url: 'https://example.test/image.jpg' },
        caption: 'hello'
    });
    assert.deepEqual(context.sent[1].content, {
        location: { degreesLatitude: 1, degreesLongitude: 2 }
    });
    assert.equal(context.replies.length, 0);
});

test('raw Python bridge constructs and dispatches Plogme rich payloads', async () => {
    const context = createContext(
        `send_plogme(chat, {"sections": [{"type": "plain", "text": "Plogme hello"}]}, {"renderRichResponse": True})
sock.sendGitplogResponse(chat, {"richLabel": {"text": "Raw label", "variant": "success"}})
sock.sendRichAIResponse(chat, {"table": {"title": "Stats", "headers": ["Name"], "rows": [["CODY"]]}}, None, {"edited": True, "renderRichResponse": True})`,
        { command: 'raw-python' }
    );
    const plogmeCalls = [];
    const richCalls = [];
    context.sock.sendGitplogResponse = async (...args) => plogmeCalls.push(args);
    context.sock.sendRichAIResponse = async (...args) => richCalls.push(args);

    await evalCommand.execute(context.sock, context.message, context);

    assert.deepEqual(plogmeCalls[0][0], context.message.chat);
    assert.deepEqual(plogmeCalls[0][1].sections[0], { type: 'plain', text: 'Plogme hello' });
    assert.deepEqual(plogmeCalls[0][3], { renderRichResponse: true, edited: true });
    assert.deepEqual(plogmeCalls[1][1].richLabel, { text: 'Raw label', variant: 'success' });
    assert.deepEqual(richCalls[0][1].table.rows, [['CODY']]);
    assert.deepEqual(richCalls[0][3], { renderRichResponse: true });
    assert.equal(context.replies.length, 0);
});

test('eval control only accepts on/off and enables the raw trigger', async t => {
    t.after(() => executionToggle.setEnabled('eval', false));
    const context = createContext('on', { command: 'eval', args: ['on'] });

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(executionToggle.isEnabled('eval'), true);
    assert.match(context.replies[0], /EVAL ENABLED/);
});

test('eval rejects arbitrary JavaScript instead of executing it', async () => {
    const context = createContext('process.exit()', { command: 'eval', args: ['process.exit()'] });

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(context.replies.length, 1);
    assert.match(context.replies[0], /Usage.*eval on\|off/s);
});

test('eval captures console output and restores the console', async () => {
    const originalLog = console.log;
    const context = createContext('console.log("captured"); undefined');

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(console.log, originalLog);
    assert.equal(context.replies.length, 1);
    assert.match(context.replies[0], /captured/);
});

test('eval returns multiline object diagnostics from the live socket context', async () => {
    const context = createContext(`({
        table: typeof sock.sendInteractiveTable,
        grid: typeof sock.sendRichButtonGrid,
        flow: typeof sock.sendWhatsAppFlow,
        status: typeof sock.sendStatus,
        sendMessage: typeof sock.sendMessage
    })`);

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(context.replies.length, 1);
    assert.match(context.replies[0], /table/);
    assert.match(context.replies[0], /sendMessage/);
});

test('eval exposes the socket and media helper contract used by bot owners', async () => {
    const context = createContext('sendImage(Buffer.from("image-data"), "caption")');
    context.sock = context.sock;

    await evalCommand.execute(context.sock, context.message, context);

    const imageMessage = context.sent.find(item => item.content.image);
    assert.ok(imageMessage);
    assert.equal(imageMessage.chat, context.message.chat);
    assert.deepEqual(imageMessage.content, {
        image: Buffer.from('image-data'),
        caption: 'caption'
    });
    assert.deepEqual(imageMessage.options, { quoted: context.message });
});

test('shell command only accepts on/off and persists the shell toggle', async t => {
    t.after(() => executionToggle.setEnabled('shell', false));
    const replies = [];

    await shellCommand.execute({}, {}, {
        args: ['on'],
        reply: async text => replies.push(String(text)),
        prefix: '.'
    });

    assert.equal(executionToggle.isEnabled('shell'), true);
    assert.match(replies[0], /SHELL ENABLED/);
});

test('shell command rejects arbitrary shell text', async () => {
    const replies = [];

    await shellCommand.execute({}, {}, {
        args: ['rm', '-rf', '/'],
        reply: async text => replies.push(String(text)),
        prefix: '.'
    });

    assert.match(replies[0], /Usage.*shell on\|off/s);
});

test('python command only accepts on/off and persists the Python toggle', async t => {
    t.after(() => executionToggle.setEnabled('python', false));
    const replies = [];

    await pythonCommand.execute({}, {}, {
        args: ['on'],
        reply: async text => replies.push(String(text)),
        prefix: '.'
    });

    assert.equal(executionToggle.isEnabled('python'), true);
    assert.match(replies[0], /PYTHON ENABLED/);
});

test('python command lists bridge helpers and Plogme payload fields', async () => {
    const replies = [];

    await pythonCommand.execute({}, {}, {
        args: ['list'],
        reply: async text => replies.push(String(text)),
        prefix: '.'
    });

    assert.match(replies[0], /send_message\(chat, payload\)/);
    assert.match(replies[0], /sock\.sendGitplogResponse/);
    assert.match(replies[0], /sections.*table.*list/s);
    assert.match(replies[0], /send_plogme/);
    assert.match(replies[0], /image.*video.*audio.*document/s);
    assert.match(replies[0], /richTable.*tables.*reminderMetadata/s);
    assert.match(replies[0], /verificationMetadata.*imageUrl.*videoUrl/s);
    assert.match(replies[0], /a2ui.*calendarWidget.*embeddedScreen/s);
});

test('eval restores sock.sendNode and sock.sendRawMessage after successful eval', async () => {
    const context = createContext(
        'sock.sendNode = () => { throw new Error("replaced") }; sock.sendRawMessage = () => {}; "ok"'
    );
    const originalSendNode = context.sock.sendNode;
    const originalSendRawMessage = context.sock.sendRawMessage;

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(context.sock.sendNode, originalSendNode);
    assert.equal(context.sock.sendRawMessage, originalSendRawMessage);
});

test('eval restores sock.sendNode after eval throws', async () => {
    const context = createContext('sock.sendNode = () => {}; throw new Error("boom")');
    const originalSendNode = context.sock.sendNode;

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(context.sock.sendNode, originalSendNode);
    assert.match(context.replies[0], /boom/);
});

test('eval keeps didSend and lastSent tracking for sendMessage without stacking bound wrappers', async () => {
    const context = createContext('await sock.sendMessage(m.chat, { text: "hi" }); undefined');
    const originalSendMessage = context.sock.sendMessage;

    await evalCommand.execute(context.sock, context.message, context);

    assert.equal(context.sock.sendMessage, originalSendMessage);
    assert.ok(context.sent.some(item => item.content.text === 'hi'));
    assert.equal(context.reactions.length, 1);
    assert.equal(context.replies.length, 0);

    await evalCommand.execute(context.sock, context.message, context);
    assert.equal(context.sock.sendMessage, originalSendMessage);
});

test('python command rejects arbitrary Python text', async () => {
    const replies = [];

    await pythonCommand.execute({}, {}, {
        args: ['print(1)', '&&', 'id'],
        reply: async text => replies.push(String(text)),
        prefix: '.'
    });

    assert.match(replies[0], /Usage.*py on\|off/s);
});
