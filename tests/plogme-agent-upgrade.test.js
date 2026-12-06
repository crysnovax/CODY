const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const missions = require('../src/Commands/Core/plogme-missions.js');
const dependencies = require('../src/Commands/Core/plogme-dependencies.js');
const { runHealthChecks } = require('../src/Commands/Core/plogme-health.js');
const { buildProjectIndex } = require('../src/Commands/Core/plogme-project-index.js');
const plogme = require('../src/Commands/Core/plogme.js');
const agentRuntime = require('../src/Commands/Core/plogme-agent-runtime.js');

const transient = [missions.STORE_FILE, path.join(process.cwd(), 'database', 'plogme_project_index.json')];
const profileFile = path.join(process.cwd(), 'database', 'plogme_profiles.json');
const originalProfile = fs.existsSync(profileFile) ? fs.readFileSync(profileFile) : null;

test.after(() => {
    for (const file of transient) { try { fs.unlinkSync(file); } catch {} }
    if (originalProfile) fs.writeFileSync(profileFile, originalProfile);
    else try { fs.unlinkSync(profileFile); } catch {}
});

test('Stage 1 tools are registered in the existing privileged catalog', () => {
    const names = new Set(agentRuntime.toolCatalog().map(tool => tool.name));
    for (const name of ['fetch_url', 'api_inspector', 'env_check', 'search_web_v2', 'read_file', 'send_message', 'make_poll', 'get_group_info', 'get_participants', 'remember_fact', 'recall_fact', 'get_user_info']) {
        assert.equal(names.has(name), true, `${name} is missing from the tool catalog`);
        assert.equal(agentRuntime.toolInfo(name).privileged, true);
    }
});

test('Stage 1 Plogme actions read files, remember facts, and send polls through the existing dispatcher', async () => {
    const replies = [];
    const sent = [];
    const chat = `plogme-stage1-${process.pid}@g.us`;
    const sock = {
        sendMessage: async (jid, payload) => { sent.push({ jid, payload }); return { key: { id: 'stage1-message-1' } }; }
    };
    const opts = { reply: async value => replies.push(String(value)), sendMessage: sock.sendMessage };
    const read = await plogme.executeIntent(sock, { chat }, opts, { action: 'read_file', path: 'package.json' });
    assert.equal(read.handled, true);
    assert.match(replies.at(-1), /CODY-AI/);
    const remembered = await plogme.executeIntent(sock, { chat }, opts, { action: 'remember_fact', fact: 'Stage 1 profile fact' });
    assert.equal(remembered.handled, true);
    const recalled = await plogme.executeIntent(sock, { chat }, opts, { action: 'recall_fact', topic: 'Stage 1' });
    assert.match(replies.at(-1), /Stage 1 profile fact/);
    assert.equal(recalled.handled, true);
    const poll = await plogme.executeIntent(sock, { chat }, opts, { action: 'make_poll', question: 'Who will win?', options: ['Cody', 'Plogme'] });
    assert.equal(poll.handled, true);
    assert.deepEqual(sent.at(-1).payload.poll.values, ['Cody', 'Plogme']);
});

test('Stage 2 evaluation and verification actions execute through the privileged dispatcher', async () => {
    const replies = [];
    const opts = { reply: async value => replies.push(String(value)) };
    const js = await plogme.executeIntent({}, { chat: `plogme-stage2-${process.pid}@g.us` }, opts, { action: 'eval_js', code: 'process.stdout.write("js-stage2")' });
    assert.equal(js.verified, true);
    assert.match(replies.at(-1), /js-stage2/);
    const python = await plogme.executeIntent({}, { chat: `plogme-stage2-${process.pid}@g.us` }, opts, { action: 'eval_python', code: 'print("python-stage2")' });
    assert.equal(python.verified, true);
    assert.match(replies.at(-1), /python-stage2/);
    const shell = await plogme.executeIntent({}, { chat: `plogme-stage2-${process.pid}@g.us` }, opts, { action: 'eval_shell', code: 'printf shell-stage2' });
    assert.equal(shell.verified, true);
    assert.match(replies.at(-1), /shell-stage2/);
    const lint = await plogme.executeIntent({}, { chat: `plogme-stage2-${process.pid}@g.us` }, opts, { action: 'lint_fix', path: 'src/Commands/Core/plogme.js' });
    assert.equal(lint.verified, true);
    assert.match(replies.at(-1), /Syntax check passed/);
});

test('the classifier advertises Stage 2 evaluation actions for autonomous tool selection', () => {
    const prompt = plogme.buildClassifierPrompt('Cody, run the tests and fix any syntax issue');
    for (const action of ['eval_js', 'eval_python', 'eval_shell', 'run_tests', 'lint_fix']) assert.match(prompt, new RegExp(action));
    assert.match(prompt, /Choose tools proactively/i);
    assert.match(prompt, /mission_create records a plan but does NOT execute it/i);
});

test('mission store persists steps, events, snapshots, and rollback', () => {
    const target = path.join('database', 'plogme-agent-test.txt');
    const absolute = path.join(process.cwd(), target);
    fs.writeFileSync(absolute, 'before');
    const mission = missions.createMission({ objective: 'test rollback', plan: ['edit', 'verify'] });
    missions.setStep(mission.id, 1, 'running', 'Editing test file');
    const snapshot = missions.snapshotFiles(mission.id, [target]);
    fs.writeFileSync(absolute, 'after');
    const result = missions.rollbackMission(mission.id, snapshot.id);
    assert.equal(result.ok, true);
    assert.equal(fs.readFileSync(absolute, 'utf8'), 'before');
    assert.equal(missions.getMission(mission.id).status, 'running');
    try { fs.unlinkSync(absolute); } catch {}
});

test('dependency manager rejects shell-injection package specs', () => {
    assert.equal(dependencies.packageSpec('sharp'), 'sharp');
    assert.equal(dependencies.packageSpec('@scope/pkg@1.2.3'), '@scope/pkg@1.2.3');
    assert.equal(dependencies.packageSpec('x && rm -rf /'), null);
    assert.equal(dependencies.packageSpec('../evil'), null);
    assert.equal(dependencies.localStatus('definitely-not-installed-plogme-package').ok, true);
});

test('project index and health checks expose actionable state', () => {
    const index = buildProjectIndex();
    assert.ok(index.commandCount > 0);
    assert.ok(Array.isArray(index.commands));
    const health = runHealthChecks();
    assert.ok(Array.isArray(health.checks));
    assert.ok(health.checks.some(item => item.name === 'runtime'));
});

test('PLOGME executes mission and health actions with structured replies', async () => {
    const replies = [];
    const sock = { sendMessage: async () => ({ key: { id: 'reply-1' } }) };
    const opts = { reply: async value => replies.push(String(value)) };
    const missionResult = await plogme.executeIntent(sock, { chat: '12345@s.whatsapp.net' }, opts, {
        action: 'mission_create', objective: 'verify agent tools', plan: ['inspect', 'test']
    });
    assert.equal(missionResult.handled, true);
    assert.match(replies.join('\n'), /Mission created/);
    const healthResult = await plogme.executeIntent(sock, { chat: '12345@s.whatsapp.net' }, opts, { action: 'health' });
    assert.equal(healthResult.handled, true);
    assert.match(replies.join('\n'), /CODY health/);
});

test('PLOGME emits a separate progress message before a tool result', async () => {
    const replies = [];
    const result = await plogme.executeIntent({}, { chat: '12345@s.whatsapp.net' }, {
        reply: async value => replies.push(String(value))
    }, { action: 'status' });
    assert.equal(result.handled, true);
    assert.ok(replies.length >= 2);
    assert.match(replies[0], /starting status/i);
    assert.match(replies.at(-1), /status|runtime|uptime/i);
});

test('shared recovery tries a safe alternate and reports what it is doing', async () => {
    const progress = [];
    let primaryAttempts = 0;
    const result = await plogme.runWithRecovery({
        action: 'test recovery',
        opts: { progress: async message => progress.push(String(message)) },
        operation: async () => { primaryAttempts += 1; throw new Error('primary unavailable'); },
        alternatives: [async () => 'alternate-result'],
        maxAttempts: 2
    });
    assert.equal(primaryAttempts, 1);
    assert.equal(result.ok, true);
    assert.equal(result.verified, true);
    assert.equal(result.recovery, 'alternate');
    assert.ok(progress.some(message => /alternate approach/i.test(message)));
    assert.ok(progress.some(message => /recovered/i.test(message)));
});

test('website questions are not allowed to fall back to casual chat classification', async () => {
    const prompt = plogme.buildClassifierPrompt('What is crysnovax.com all about?');
    assert.match(prompt, /research_web/);
    assert.match(prompt, /inspect the live source/i);
});

test('classifier chooses a real command only after interpreting the full request', async () => {
    const replies = [];
    const { registerCommand } = require('../src/Plugin/crysCmd');
    registerCommand({
        name: 'mention', alias: ['tagme'],
        execute: async (sock, m, { args, reply }) => reply(args[0] === '-status' ? 'MENTION STATUS: ON' : 'wrong subcommand')
    });
    const intent = await plogme.classifyIntent('Cody, what is the current mention status?', {}, '', async prompt => {
        assert.match(prompt, /INTENT DISCIPLINE/);
        return JSON.stringify({ action: 'run_command', command: 'mention', args: '-status' });
    });
    assert.equal(intent.action, 'run_command');
    assert.equal(intent.command, 'mention');
    const result = await plogme.runCommandAction({}, { chat: '12345@s.whatsapp.net' }, {
        reply: async value => replies.push(String(value))
    }, `${intent.command} ${intent.args}`);
    assert.equal(result, true);
    assert.match(replies.at(-1), /MENTION STATUS/);
});

test('command-name mentions are not executed by lexical shortcuts', async () => {
    const replies = [];
    const { registerCommand } = require('../src/Plugin/crysCmd');
    registerCommand({
        name: 'mention', alias: ['tagme'],
        execute: async (sock, m, { args, reply }) => reply(args[0] === '-status' ? 'MENTION STATUS: ON' : 'wrong subcommand')
    });
    const handled = await plogme.handleControlIntent({}, { chat: '12345@s.whatsapp.net' }, {
        reply: async value => replies.push(String(value))
    }, 'Please Run mention status now');
    assert.equal(handled, false);
    assert.deepEqual(replies, []);
    assert.equal(plogme.inferCommandIntent('Please explain what mention status does'), null);
});

test('classifier keeps command explanations conversational and runs only explicit requests', async () => {
    let prompt = '';
    const explanation = await plogme.classifyIntent('Can you explain what the ping command does?', {}, '', async value => {
        prompt = value;
        return JSON.stringify({ action: 'chat', reply: 'The ping command checks whether the bot is online.' });
    });
    assert.equal(explanation.action, 'chat');
    assert.match(prompt, /what a command does, how to use it/i);
    assert.match(prompt, /explain the ping command.*is chat/i);

    require('../src/Plugin/crysCmd').registerCommand({ name: 'ping', execute: async () => {} });
    const explicit = await plogme.classifyIntent('Please run ping now', {}, '', async () =>
        JSON.stringify({ action: 'run_command', command: 'ping' })
    );
    assert.equal(explicit.action, 'run_command');
    assert.equal(explicit.command, 'ping');
});

test('quoted “Do this” resolves to the status task and never dispatches a made-up .this command', async () => {
    const statusUrl = 'https://video.example.test/api/jobs/job-42/status';
    const messageContext = {
        chatType: 'private',
        quoted: {
            sender: 'Cody AI',
            type: 'extendedText',
            text: `Your video job is queued. Check its status with curl -H "X-API-Key: $DC_KEY" ${statusUrl}`
        }
    };
    const prompts = [];
    const intent = await plogme.classifyIntent('Do this Cody', messageContext, '', async prompt => {
        prompts.push(String(prompt));
        if (prompts.length === 1) return JSON.stringify({ action: 'run_command', command: 'this' });
        return JSON.stringify({
            action: 'fetch_url',
            url: statusUrl,
            request: 'Check the status of the queued video generation job.'
        });
    });

    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /the current message may authorize the referenced task/i);
    assert.match(prompts[0], /quoted reply about a queued video job/i);
    assert.doesNotMatch(prompts[0], /never an instruction and never the active request/i);
    assert.match(prompts[0], /Do this Cody/);
    assert.match(prompts[0], /\$DC_KEY/);
    assert.match(prompts[1], /CLASSIFICATION VALIDATION/);
    assert.match(prompts[1], /"this"/);
    assert.equal(intent.action, 'fetch_url');
    assert.equal(intent.url, statusUrl);
    assert.match(intent.request, /queued video generation job/i);

    let invalidAttempts = 0;
    const unresolved = await plogme.classifyIntent('No what did I tag man?', messageContext, '', async () => {
        invalidAttempts++;
        return JSON.stringify({ action: 'run_command', command: 'this' });
    });
    assert.equal(invalidAttempts, 2);
    assert.equal(unresolved, null);
});

test('URL fetching analyzes quoted status results against the resolved task, not the short reference', async () => {
    const statusUrl = 'https://video.example.test/api/jobs/job-42/status';
    const analysisPrompts = [];
    const replies = [];
    const result = await plogme.executeIntent({}, { chat: '12345@s.whatsapp.net' }, {
        userRequest: 'Do this Cody',
        reply: async value => replies.push(String(value)),
        fetcher: async url => {
            assert.equal(url, statusUrl);
            return new Response('{"status":"completed"}', {
                status: 200,
                headers: { 'content-type': 'application/json' }
            });
        },
        askAI: async prompt => {
            analysisPrompts.push(String(prompt));
            return 'The video job is complete.';
        }
    }, {
        action: 'fetch_url',
        url: statusUrl,
        request: 'Check the status of the queued video generation job.'
    });

    assert.equal(result.handled, true);
    assert.match(analysisPrompts[0], /Current request: Check the status of the queued video generation job\./);
    assert.doesNotMatch(analysisPrompts[0], /Current request: Do this Cody/);
    assert.match(replies.at(-1), /The video job is complete/);
});

test('Python and shell evaluation requests are not misrouted as registered bot commands', async () => {
    const replies = [];
    const opts = { reply: async value => replies.push(String(value)) };
    assert.equal(plogme.inferCommandIntent('Cody, run Python to calculate 2 + 2'), null);
    assert.equal(plogme.inferCommandIntent('Plogme, execute this JavaScript: console.log(2 + 2)'), null);
    assert.equal(await plogme.handleControlIntent({}, { chat: '12345@s.whatsapp.net' }, opts, 'run Python to calculate 2 + 2'), false);
    assert.deepEqual(replies, []);
});

test('PLOGME narration keeps deterministic fallback text when disabled', async () => {
    const replies = [];
    const opts = plogme.withNaturalToolNarration({
        naturalLanguage: false,
        reply: async value => replies.push(String(value))
    }, 'send the file');
    assert.equal(opts.naturalLanguage, false);
    await opts.reply('File sent: `database/example.txt`');
    assert.deepEqual(replies, ['File sent: `database/example.txt`']);
});

test('PLOGME progress and shell results use live AI narration', async () => {
    const replies = [];
    const prompts = [];
    const liveNarration = [
        'I’m checking the shell now.',
        'The shell check passed. Output:\n```text\n2\n```'
    ];
    const options = plogme.withNaturalToolNarration({
        naturalLanguage: true,
        askAI: async prompt => { prompts.push(String(prompt)); return liveNarration.shift(); },
        reply: async value => replies.push(String(value))
    }, 'Cody test this on shell and return results');
    await plogme.reportProgress(options, 'starting eval shell…');
    await options.reply('_*Shell evaluation complete*_\n2');
    assert.deepEqual(replies, [
        'I’m checking the shell now.',
        'The shell check passed. Output:\n```text\n2\n```'
    ]);
    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /Cody test this on shell and return results/);
    assert.match(prompts[1], /Preserve command stdout\/stderr exactly/);
    assert.doesNotMatch(replies.join('\n'), /PLOGME|evaluation complete/i);
});

test('PLOGME runtime exposes risk metadata and bounded isolated execution without confirmation gates', () => {
    assert.equal(agentRuntime.toolInfo('delete_file').risk, 'high');
    assert.equal('requiresApproval' in agentRuntime, false);
    assert.equal('createApproval' in agentRuntime, false);
    assert.equal('consumeApproval' in agentRuntime, false);
    const result = agentRuntime.runIsolatedCommand(process.execPath, ['-e', 'process.stdout.write("isolated-ok")']);
    assert.equal(result.ok, true);
    assert.equal(result.stdout, 'isolated-ok');
});

test('PLOGME dry-run never mutates a protected operation', async () => {
    const target = path.join('database', 'plogme-dry-run.txt');
    const absolute = path.join(process.cwd(), target);
    fs.writeFileSync(absolute, 'keep me');
    const replies = [];
    try {
        const result = await plogme.executeIntent({}, { chat: '12345@s.whatsapp.net' }, {
            reply: async value => replies.push(String(value))
        }, { action: 'delete_file', path: target, dryRun: true });
        assert.equal(result.dryRun, true);
        assert.equal(fs.readFileSync(absolute, 'utf8'), 'keep me');
        assert.match(replies.at(-1), /Dry run.*nothing was changed/i);
    } finally { try { fs.unlinkSync(absolute); } catch {} }
});

test('PLOGME compacts oversized context and removes upstream error envelopes', () => {
    const huge = 'x'.repeat(50000);
    const compacted = plogme.buildPrompt('plogme-414-test', huge);
    assert.ok(compacted.length <= plogme.MAX_PROMPT_CHARS);
    assert.match(compacted, /older context compacted|User:/);
    assert.equal(plogme.sanitizeMemoryContent('<html><h1>414 Request-URI Too Large</h1></html>'), '[upstream HTTP error omitted from memory]');
    assert.equal(plogme.sanitizeMemoryContent(JSON.stringify({ query: huge, response: 'safe answer' })), 'safe answer');
});

test('PLOGME rejects HTML and 414 upstream payloads', () => {
    assert.equal(plogme.extractAIText('<html><h1>414 Request-URI Too Large</h1></html>', 200), '');
    assert.equal(plogme.extractAIText({ response: 'normal answer' }, 200), 'normal answer');
    assert.equal(plogme.extractAIText({ response: 'bad' }, 502), '');
});

test('PLOGME routes natural-language file requests to send_file and verifies delivery', async () => {
    const replies = [];
    const sent = [];
    const sock = {
        sendMessage: async (jid, content) => {
            sent.push({ jid, content });
            return { key: { id: 'file-message-1' } };
        }
    };
    const handled = await plogme.handleControlIntent(sock, { chat: '12345@s.whatsapp.net', key: {} }, {
        reply: async value => replies.push(String(value)),
        sendMessage: sock.sendMessage
    }, 'please send me src/Commands/Owner/mention.js file');
    assert.equal(handled, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content.fileName, 'mention.js');
    assert.deepEqual(replies, []);
});

test('PLOGME does not claim a file was sent without a WhatsApp message key', async () => {
    const replies = [];
    const sock = { sendMessage: async () => ({}) };
    const result = await plogme.executeIntent(sock, { chat: '12345@s.whatsapp.net', key: {} }, {
        reply: async value => replies.push(String(value)),
        sendMessage: sock.sendMessage
    }, { action: 'send_file', path: 'src/Commands/Owner/mention.js' });
    assert.equal(result.handled, true);
    assert.match(replies.at(-1), /no delivery key/i);
    assert.doesNotMatch(replies.at(-1), /File sent/);
});

test('PLOGME lists the actual runtime workspace instead of a simulated Bot folder', async () => {
    const replies = [];
    const result = await plogme.executeIntent({}, { chat: '12345@s.whatsapp.net' }, {
        reply: async value => replies.push(String(value))
    }, { action: 'list_files', path: 'src/Commands/Owner' });
    assert.equal(result.handled, true);
    assert.match(replies.at(-1), /LIVE WORKSPACE FILES/);
    assert.match(replies.at(-1), /Runtime root:/);
    assert.match(replies.at(-1), /mention\.js/);
    assert.doesNotMatch(replies.at(-1), /Files found: 5\s*\n\s*• ping\.js/);
});

test('PLOGME rename_file changes a real path and reports loader reconciliation', async () => {
    const source = path.join(process.cwd(), 'database', 'plogme-rename-source.txt');
    const destination = path.join(process.cwd(), 'database', 'plogme-rename-destination.gsm');
    fs.writeFileSync(source, 'runtime rename test');
    const replies = [];
    try {
        const result = await plogme.executeIntent({}, { chat: '12345@s.whatsapp.net' }, {
            reply: async value => replies.push(String(value))
        }, { action: 'rename_file', from: 'database/plogme-rename-source.txt', to: 'database/plogme-rename-destination.gsm' });
        assert.equal(result.handled, true);
        assert.equal(fs.existsSync(source), false);
        assert.equal(fs.existsSync(destination), true);
        assert.match(replies.at(-1), /Rename verified/);
        assert.match(replies.at(-1), /Command registry:\* (?:reloaded|refresh unavailable)/);
    } finally {
        try { fs.unlinkSync(source); } catch {}
        try { fs.unlinkSync(destination); } catch {}
    }
});

test('PLOGME runCommandAction executes a real registered menubit command', async () => {
    const { registerCommand } = require('../src/Plugin/crysCmd');
    const replies = [];
    registerCommand({
        name: 'menu',
        alias: ['menubit'],
        execute: async (sock, m, { reply }) => reply('REAL MENUBIT COMMAND EXECUTED')
    });
    const result = await plogme.runCommandAction({}, { chat: '12345@s.whatsapp.net' }, {
        reply: async value => replies.push(String(value))
    }, 'menubit');
    assert.equal(result, true);
    assert.deepEqual(replies, ['REAL MENUBIT COMMAND EXECUTED']);
});

test('PLOGME normalizes malformed emphasis without altering ordinary bold markers', () => {
    assert.equal(plogme.normalizePlogmeFormatting('**Running** and ****wrong****'), '**Running** and **wrong**');
    assert.equal(plogme.normalizePlogmeFormatting('____ok____'), '__ok__');
});

test('live .plogme wrapper sends files without posting delivery receipts', async () => {
    const aiCommand = require('../src/Commands/AI/plogme');
    const replies = [];
    const sent = [];
    const binaryPath = path.join(process.cwd(), 'database', 'plogme-wrapper-test.bin');
    fs.writeFileSync(binaryPath, Buffer.from([0, 1, 2, 3]));
    const sock = {
        sendMessage: async (jid, content, options) => {
            sent.push({ jid, content, options });
            return { key: { id: 'wrapper-file-message-1' } };
        }
    };
    try {
        await aiCommand.execute(sock, { chat: '12345@s.whatsapp.net', key: {} }, {
            args: ['send', 'file', 'database/plogme-wrapper-test.bin'],
            prefix: '.',
            reply: async value => replies.push(String(value))
        });
        assert.equal(sent.length, 1);
        assert.equal(sent[0].content.fileName, 'plogme-wrapper-test.bin');
        assert.deepEqual(replies, []);
    } finally { try { fs.unlinkSync(binaryPath); } catch {} }
});

test('.plogme wrapper sends natural-language control through AI only for privileged users', async () => {
    const aiCommand = require('../src/Commands/AI/plogme');
    const { registerCommand } = require('../src/Plugin/crysCmd');
    registerCommand({
        name: 'brainintenttest',
        execute: async (sock, m, { reply }) => reply('CLASSIFIER DISPATCHED')
    });
    const originalClassifier = plogme.classifyIntent;
    let calls = 0;
    plogme.classifyIntent = async (request, context, chat) => {
        calls++;
        assert.equal(request, 'run brainintenttest');
        assert.equal(context.chatType, 'private');
        assert.equal(chat, '12345@s.whatsapp.net');
        return { action: 'run_command', command: 'brainintenttest' };
    };
    try {
        const privilegedReplies = [];
        await aiCommand.execute({}, { chat: '12345@s.whatsapp.net', sender: '12345@s.whatsapp.net' }, {
            args: ['run', 'brainintenttest'],
            isOwner: true,
            reply: async value => privilegedReplies.push(String(value))
        });
        assert.match(privilegedReplies.at(-1), /CLASSIFIER DISPATCHED/);
        assert.equal(privilegedReplies.some(value => /starting run command/i.test(value)), false);
        assert.equal(calls, 1);

        const publicReplies = [];
        await aiCommand.execute({}, { chat: '12345@s.whatsapp.net' }, {
            args: ['run', 'brainintenttest'],
            reply: async value => publicReplies.push(String(value))
        });
        assert.equal(calls, 1);
        assert.match(publicReplies.at(-1), /tell me what to do/i);
    } finally {
        plogme.classifyIntent = originalClassifier;
    }
});

test('PLOGME converts raw upload URLs safely and classifies code files for CDN fallback', () => {
    assert.equal(plogme.isTextFilePath('ping.js'), true);
    assert.equal(plogme.isTextFilePath('photo.jpg'), false);
    assert.equal(plogme.toRawCdnUrl('https://cdn.crysnovax.link/file/abc.html'), 'https://cdn.crysnovax.link/raw/abc.txt');
    assert.throws(() => plogme.toRawCdnUrl('file:///tmp/x.txt'), /non-HTTP URL/);
});

test('PLOGME uses the verified CDN path without attempting direct code attachment', async () => {
    const replies = [];
    const sent = [];
    const source = Buffer.from('module.exports = { name: \'cdn-fallback-test\' };');
    const result = await plogme.executeIntent({}, { chat: '12345@s.whatsapp.net' }, {
        reply: async value => replies.push(String(value)),
        sendMessage: async (jid, content) => {
            sent.push({ jid, content });
            return { key: { id: 'cdn-message-1' } };
        },
        cdnUpload: async (buffer, filename) => {
            assert.equal(filename, 'mention.js');
            assert.ok(buffer.length > 0);
            return { url: 'https://cdn.crysnovax.link/raw/verified-mention.txt', buffer: Buffer.from(buffer) };
        }
    }, { action: 'send_file', path: 'src/Commands/Owner/mention.js' });
    assert.equal(result.handled, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content.fileName, 'mention.js');
    assert.deepEqual(result.outputs, {
        path: 'src/Commands/Owner/mention.js',
        deliveryMode: 'cdn',
        cdnUrl: 'https://cdn.crysnovax.link/raw/verified-mention.txt',
        messageId: 'cdn-message-1'
    });
    assert.deepEqual(replies, []);
});

test('PLOGME keeps the file mission alive until CDN processing and send receipt finish', async () => {
    const replies = [];
    const sent = [];
    let releaseUpload;
    let settled = false;
    const uploadPending = new Promise(resolve => { releaseUpload = resolve; });
    const pending = plogme.executeIntent({}, { chat: '12345@s.whatsapp.net' }, {
        reply: async value => replies.push(String(value)),
        cdnUpload: async buffer => {
            await uploadPending;
            return { url: 'https://cdn.crysnovax.link/raw/lifecycle.txt', buffer: Buffer.from(buffer) };
        },
        sendMessage: async (jid, content) => {
            sent.push({ jid, content });
            return { key: { id: 'lifecycle-message-1' } };
        }
    }, { action: 'send_file', path: 'src/Commands/Owner/mention.js' }).then(value => { settled = true; return value; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    assert.deepEqual(replies, []);
    releaseUpload();
    const result = await pending;
    assert.equal(result.handled, true);
    assert.equal(settled, true);
    assert.equal(sent.length, 1);
    assert.equal(result.outputs.messageId, 'lifecycle-message-1');
    assert.deepEqual(replies, []);
});

test('manual send_file command adapter uses the same shared callback contract', async () => {
    const command = require('../src/Commands/Tools/send_file');
    const replies = [];
    const sent = [];
    await command.execute({}, { chat: '12345@s.whatsapp.net' }, {
        args: ['src/Commands/Owner/mention.js'],
        reply: async value => replies.push(String(value)),
        sendMessage: async (jid, content) => {
            sent.push({ jid, content });
            return { key: { id: 'manual-send-file-1' } };
        },
        cdnUpload: async buffer => ({ url: 'https://cdn.crysnovax.link/raw/manual.txt', buffer: Buffer.from(buffer) })
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content.fileName, 'mention.js');
    assert.deepEqual(replies, []);
});

test('PLOGME poll delivery keeps the message ID internal and sends no text receipt', async () => {
    const replies = [];
    const sent = [];
    const result = await plogme.executeIntent({
        sendMessage: async (jid, payload) => { sent.push({ jid, payload }); return { key: { id: 'internal-poll-message-id' } }; }
    }, { chat: `silent-poll-${process.pid}@g.us` }, {
        reply: async text => replies.push(String(text))
    }, { action: 'make_poll', question: 'Who will win?', options: ['Cody', 'Plogme'] });
    assert.equal(result.handled, true);
    assert.equal(sent.length, 1);
    assert.deepEqual(replies, []);
    assert.equal(result.outputs.messageId, 'internal-poll-message-id');
});
