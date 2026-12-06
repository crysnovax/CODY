'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { encrypt, decrypt, OAUTH_PROVIDERS, TOKEN_PROVIDERS, githubFor } = require('../src/Commands/Core/plogme-integrations');
const runtime = require('../src/Commands/Core/plogme-agent-runtime');

process.env.PLOGME_TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('credential encryption round-trips without exposing plaintext in ciphertext', () => {
    const encrypted = encrypt({ accessToken: 'secret-token-value' });
    assert.notEqual(encrypted, 'secret-token-value');
    assert.deepEqual(decrypt(encrypted), { accessToken: 'secret-token-value' });
});

test('all requested connection foundations are registered', () => {
    for (const provider of ['github', 'supabase', 'google', 'vercel', 'gitlab', 'netlify', 'discord', 'notion', 'dropbox', 'figma', 'linear', 'asana', 'atlassian']) assert.ok(OAUTH_PROVIDERS[provider]);
    for (const provider of ['cloudflare', 'render', 'railway', 'digitalocean', 'stripe', 'resend', 'openai', 'github', 'gitlab', 'netlify', 'supabase']) assert.ok(TOKEN_PROVIDERS[provider]);
});

test('GitHub client rejects unsafe repository paths before HTTP', () => {
    const github = githubFor({ token: 'test-token' });
    assert.throws(() => github.safePath('../secrets.txt'), /Invalid GitHub repository file path/);
    assert.throws(() => github.assertSafeWritePath('.env'), /sensitive file paths/);
});

test('new tools are visible to planner authorization', () => {
    for (const action of ['github_read_file', 'github_search_code', 'github_write_file', 'github_merge_pull_request', 'github_security_audit', 'platform_connect_start', 'api_token_connect']) assert.ok(runtime.TOOL_REGISTRY[action], action);
    assert.equal(runtime.toolInfo('github_read_file').readonly, true);
    assert.equal(runtime.toolInfo('github_merge_pull_request').risk, 'high');
});
