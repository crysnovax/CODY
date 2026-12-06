'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('brain client registers once, persists the generated panel token, and never sends the bootstrap secret to GitHub', async () => {
    const originalCwd = process.cwd();
    const originalFetch = global.fetch;
    const originalEnv = { ...process.env };
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-brain-'));
    process.chdir(cwd);
    process.env.CODY_BRAIN_URL = 'https://brain.example.test';
    process.env.CODY_BRAIN_REGISTRATION_SECRET = 'bootstrap-only';
    delete require.cache[require.resolve('../src/Commands/Core/plogme-brain-client')];
    const { CodyBrainClient, STATE_FILE } = require('../src/Commands/Core/plogme-brain-client');
    const calls = [];
    global.fetch = async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith('/v1/panels/register')) return new Response(JSON.stringify({ result: { panelToken: 'generated-panel-token', deploymentId: 'panel-test-12345678', createdAt: 'now' } }), { status: 200, headers: { 'content-type': 'application/json' } });
        return new Response(JSON.stringify({ ok: true, result: { repositories: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
        const client = new CodyBrainClient();
        await client.request('github_list_repositories');
        await client.request('github_list_repositories');
        assert.equal(calls.filter(call => call.url.endsWith('/v1/panels/register')).length, 1);
        assert.equal(calls.filter(call => call.url.endsWith('/v1/github')).length, 2);
        assert.equal(calls[1].options.headers.authorization, 'Bearer generated-panel-token');
        assert.equal(calls[1].options.headers['x-cody-registration-secret'], undefined);
        assert.equal(JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).panelToken, 'generated-panel-token');
        assert.equal(fs.statSync(STATE_FILE).mode & 0o777, 0o600);
    } finally {
        global.fetch = originalFetch;
        process.chdir(originalCwd);
        for (const [key, value] of Object.entries(originalEnv)) process.env[key] = value;
        for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
        fs.rmSync(cwd, { recursive: true, force: true });
    }
});
