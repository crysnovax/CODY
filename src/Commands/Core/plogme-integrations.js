'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
let axios; try { axios = require('axios'); } catch { axios = require('./plogme-http-client'); }
const { PlogmeGitHubAgent } = require('./plogme-github-agent');
const { CodyBrainClient, configured: brainConfigured } = require('./plogme-brain-client');
const brainClient = new CodyBrainClient();

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'database');
const CONNECTION_FILE = path.join(DATA_DIR, 'plogme_platform_connections.json');
const TOKEN_FILE = path.join(DATA_DIR, 'plogme_api_tokens.json');
const STATE_FILE = path.join(DATA_DIR, 'plogme_oauth_states.json');

const OAUTH_PROVIDERS = Object.freeze({
    github: ['GitHub', 'GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET', 'https://github.com/login/oauth/authorize', 'https://github.com/login/oauth/access_token', 'https://api.github.com/user', ['read:user', 'repo', 'workflow', 'security_events']],
    supabase: ['Supabase', 'SUPABASE_OAUTH_CLIENT_ID', 'SUPABASE_OAUTH_CLIENT_SECRET', 'https://api.supabase.com/v1/oauth/authorize', 'https://api.supabase.com/v1/oauth/token', 'https://api.supabase.com/v1/profile', []],
    google: ['Google / Firebase', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token', 'https://openidconnect.googleapis.com/v1/userinfo', ['openid', 'email', 'profile']],
    vercel: ['Vercel', 'VERCEL_OAUTH_CLIENT_ID', 'VERCEL_OAUTH_CLIENT_SECRET', 'https://vercel.com/oauth/authorize', 'https://api.vercel.com/login/oauth/token', 'https://api.vercel.com/login/oauth/userinfo', ['openid', 'email', 'profile']],
    gitlab: ['GitLab', 'GITLAB_OAUTH_CLIENT_ID', 'GITLAB_OAUTH_CLIENT_SECRET', 'https://gitlab.com/oauth/authorize', 'https://gitlab.com/oauth/token', 'https://gitlab.com/api/v4/user', ['read_user', 'api']],
    netlify: ['Netlify', 'NETLIFY_OAUTH_CLIENT_ID', 'NETLIFY_OAUTH_CLIENT_SECRET', 'https://app.netlify.com/authorize', 'https://api.netlify.com/oauth/token', 'https://api.netlify.com/api/v1/user', []],
    discord: ['Discord', 'DISCORD_OAUTH_CLIENT_ID', 'DISCORD_OAUTH_CLIENT_SECRET', 'https://discord.com/oauth2/authorize', 'https://discord.com/api/oauth2/token', 'https://discord.com/api/users/@me', ['identify', 'email']],
    notion: ['Notion', 'NOTION_OAUTH_CLIENT_ID', 'NOTION_OAUTH_CLIENT_SECRET', 'https://api.notion.com/v1/oauth/authorize', 'https://api.notion.com/v1/oauth/token', 'https://api.notion.com/v1/users/me', []],
    dropbox: ['Dropbox', 'DROPBOX_OAUTH_CLIENT_ID', 'DROPBOX_OAUTH_CLIENT_SECRET', 'https://www.dropbox.com/oauth2/authorize', 'https://api.dropboxapi.com/oauth2/token', 'https://api.dropboxapi.com/2/users/get_current_account', []],
    figma: ['Figma', 'FIGMA_OAUTH_CLIENT_ID', 'FIGMA_OAUTH_CLIENT_SECRET', 'https://www.figma.com/oauth', 'https://api.figma.com/v1/oauth/token', 'https://api.figma.com/v1/me', ['current_user:read']],
    linear: ['Linear', 'LINEAR_OAUTH_CLIENT_ID', 'LINEAR_OAUTH_CLIENT_SECRET', 'https://linear.app/oauth/authorize', 'https://api.linear.app/oauth/token', 'https://api.linear.app/graphql', ['read', 'write']],
    asana: ['Asana', 'ASANA_OAUTH_CLIENT_ID', 'ASANA_OAUTH_CLIENT_SECRET', 'https://app.asana.com/-/oauth_authorize', 'https://app.asana.com/-/oauth_token', 'https://app.asana.com/api/1.0/users/me', ['users:read', 'projects:read']],
    atlassian: ['Atlassian', 'ATLASSIAN_OAUTH_CLIENT_ID', 'ATLASSIAN_OAUTH_CLIENT_SECRET', 'https://auth.atlassian.com/authorize', 'https://auth.atlassian.com/oauth/token', 'https://api.atlassian.com/me', ['read:me', 'read:jira-user', 'read:jira-work']]
});

const TOKEN_PROVIDERS = Object.freeze({
    cloudflare: ['Cloudflare', 'https://api.cloudflare.com/client/v4/user/tokens/verify', 'bearer'],
    render: ['Render', 'https://api.render.com/v1/owners?limit=1', 'bearer'],
    railway: ['Railway', 'https://backboard.railway.app/graphql/v2', 'bearer'],
    digitalocean: ['DigitalOcean', 'https://api.digitalocean.com/v2/account', 'bearer'],
    stripe: ['Stripe', 'https://api.stripe.com/v1/account', 'bearer'],
    resend: ['Resend', 'https://api.resend.com/domains', 'bearer'],
    openai: ['OpenAI', 'https://api.openai.com/v1/models', 'bearer'],
    github: ['GitHub', 'https://api.github.com/user', 'bearer'],
    gitlab: ['GitLab', 'https://gitlab.com/api/v4/user', 'private-token'],
    netlify: ['Netlify', 'https://api.netlify.com/api/v1/user', 'bearer'],
    supabase: ['Supabase', 'https://api.supabase.com/v1/projects', 'bearer']
});

function read(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function write(file, value) { fs.mkdirSync(DATA_DIR, { recursive: true }); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(tmp, file); }
function actor(value) { const name = String(value || '').trim(); if (!name || !name.includes('@') || name.length > 180) throw new Error('A valid WhatsApp sender identity is required.'); return name; }
function key() {
    const raw = String(process.env.PLOGME_TOKEN_ENCRYPTION_KEY || process.env.PLATFORM_TOKEN_ENCRYPTION_KEY || '').trim();
    if (raw) {
        const value = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
        if (value.length !== 32) throw new Error('The configured credential-encryption key must be 32 bytes.');
        return value;
    }
    const keyFile = path.join(DATA_DIR, 'plogme_token_encryption.key');
    try {
        const value = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
        if (value.length === 32) return value;
    } catch {}
    const value = crypto.randomBytes(32);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(keyFile, value.toString('hex') + '\n', { mode: 0o600 });
    try { fs.chmodSync(keyFile, 0o600); } catch {}
    console.warn('[PLOGME] Generated a private credential-encryption key at database/plogme_token_encryption.key. Back it up securely for multi-instance deployments.');
    return value;
}
function publicBaseUrl() {
    const candidates = [process.env.PLOGME_OAUTH_BASE_URL, process.env.CODY_PUBLIC_URL, process.env.RENDER_EXTERNAL_URL, process.env.PUBLIC_URL];
    if (process.env.RENDER_EXTERNAL_HOSTNAME) candidates.push(`https://${process.env.RENDER_EXTERNAL_HOSTNAME}`);
    return candidates.map(value => String(value || '').trim().replace(/\/$/, '')).find(value => /^https:\/\//i.test(value)) || '';
}
function encrypt(value) { const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv); const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]); return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.'); }
function decrypt(value) { const [iv, tag, body] = String(value).split('.'); if (!iv || !tag || !body) throw new Error('Stored credential is malformed.'); const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url')); decipher.setAuthTag(Buffer.from(tag, 'base64url')); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')); }
function b64(value) { return Buffer.from(value).toString('base64url'); }
function hash(value) { return crypto.createHash('sha256').update(value).digest('base64url'); }

class EncryptedConnections {
    async listOAuth(who) { const a = actor(who); return (read(CONNECTION_FILE, []).filter(x => x.actor === a)).map(({ actor: _a, encrypted, ...safe }) => safe); }
    async disconnectOAuth(who, provider) { const a = actor(who); if (!OAUTH_PROVIDERS[provider]) throw new Error('Unsupported OAuth provider.'); const before = read(CONNECTION_FILE, []); const rows = before.filter(x => !(x.actor === a && x.provider === provider)); write(CONNECTION_FILE, rows); return { disconnected: rows.length !== before.length, provider }; }
    async beginOAuth(who, provider) { const a = actor(who); const p = OAUTH_PROVIDERS[provider]; if (!p) throw new Error(`Unsupported OAuth provider. Available: ${Object.keys(OAUTH_PROVIDERS).join(', ')}.`); const base = String(process.env.PLOGME_OAUTH_BASE_URL || '').replace(/\/$/, ''); if (!/^https:\/\//i.test(base)) throw new Error('PLOGME_OAUTH_BASE_URL must be a public HTTPS URL.'); if (!process.env[p[1]] || !process.env[p[2]]) throw new Error(`${p[0]} OAuth is not configured.`); const state = b64(crypto.randomBytes(32)); const states = read(STATE_FILE, []).filter(x => x.expiresAt > Date.now()); states.push({ stateHash: hash(state), actor: a, provider, verifier: b64(crypto.randomBytes(48)), expiresAt: Date.now() + 600000 }); write(STATE_FILE, states); const url = new URL(p[3]); url.searchParams.set('client_id', process.env[p[1]]); url.searchParams.set('redirect_uri', `${base}/auth/platform/callback/${provider}`); url.searchParams.set('response_type', 'code'); url.searchParams.set('state', state); if (p[6].length) url.searchParams.set('scope', p[6].join(' ')); return { provider: p[0], url: url.toString(), expiresInMinutes: 10 }; }
    async saveOAuthCallback(provider, code, state) { const p = OAUTH_PROVIDERS[provider]; if (!p) throw new Error('Unsupported OAuth provider.'); const states = read(STATE_FILE, []); const index = states.findIndex(x => x.provider === provider && x.stateHash === hash(String(state || '')) && x.expiresAt > Date.now()); if (index < 0) throw new Error('OAuth state is invalid, expired, or already used.'); const pending = states.splice(index, 1)[0]; write(STATE_FILE, states); const base = String(process.env.PLOGME_OAUTH_BASE_URL || '').replace(/\/$/, ''); const body = new URLSearchParams({ client_id: process.env[p[1]], client_secret: process.env[p[2]], code: String(code), redirect_uri: `${base}/auth/platform/callback/${provider}`, grant_type: 'authorization_code' }); const response = await axios.post(p[4], body.toString(), { timeout: 20000, headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' } }); if (!response.data?.access_token) throw new Error(`${p[0]} did not return an access token.`); const identity = await axios.get(p[5], { timeout: 15000, headers: { Authorization: `Bearer ${response.data.access_token}`, Accept: 'application/json' } }); const account = identity.data?.login || identity.data?.email || identity.data?.name || identity.data?.id || identity.data?.sub || p[0]; const rows = read(CONNECTION_FILE, []).filter(x => !(x.actor === pending.actor && x.provider === provider)); rows.push({ actor: pending.actor, provider, account: String(account), scopes: String(response.data.scope || '').split(/[ ,]+/).filter(Boolean), encrypted: encrypt({ accessToken: response.data.access_token, refreshToken: response.data.refresh_token || null }), connectedAt: new Date().toISOString() }); write(CONNECTION_FILE, rows); return { provider: p[0], actor: pending.actor, account: String(account) }; }
    async connectToken(who, provider, token) { const a = actor(who); const name = String(provider || '').toLowerCase().trim(); const p = TOKEN_PROVIDERS[name]; const secret = String(token || '').trim(); if (!p) throw new Error(`Unsupported API-token platform. Available: ${Object.keys(TOKEN_PROVIDERS).join(', ')}.`); if (secret.length < 12 || secret.length > 4096 || /[\r\n]/.test(secret)) throw new Error('The token format is not valid.'); const headers = p[2] === 'private-token' ? { 'PRIVATE-TOKEN': secret } : { Authorization: `Bearer ${secret}` }; let response; try { response = name === 'railway' ? await axios.post(p[1], { query: 'query { me { id name email } }' }, { headers, timeout: 15000 }) : await axios.get(p[1], { headers, timeout: 15000 }); } catch { throw new Error(`Could not validate the ${p[0]} token.`); } const account = response.data?.login || response.data?.email || response.data?.account?.email || response.data?.id || p[0]; if (!account && !response.data?.success && !Array.isArray(response.data?.data)) throw new Error(`Could not validate the ${p[0]} token.`); const rows = read(TOKEN_FILE, []).filter(x => !(x.actor === a && x.provider === name)); rows.push({ actor: a, provider: name, account: String(account), encrypted: encrypt(secret), validatedAt: new Date().toISOString() }); write(TOKEN_FILE, rows); return { connected: true, provider: p[0], account: String(account) }; }
    async listTokens(who) { const a = actor(who); return read(TOKEN_FILE, []).filter(x => x.actor === a).map(x => ({ provider: TOKEN_PROVIDERS[x.provider]?.[0] || x.provider, account: x.account, validatedAt: x.validatedAt })); }
    async disconnectToken(who, provider) { const a = actor(who); const name = String(provider || '').toLowerCase(); if (!TOKEN_PROVIDERS[name]) throw new Error('Unsupported API-token platform.'); const before = read(TOKEN_FILE, []); const rows = before.filter(x => !(x.actor === a && x.provider === name)); write(TOKEN_FILE, rows); return { disconnected: rows.length !== before.length, provider: TOKEN_PROVIDERS[name][0] }; }
    async accessToken(who, provider) { const a = actor(who); const row = read(TOKEN_FILE, []).find(x => x.actor === a && x.provider === provider); if (!row) throw new Error(`${provider} is not connected for this WhatsApp account.`); return decrypt(row.encrypted); }
}

function githubFor(opts = {}) { return new PlogmeGitHubAgent({ token: opts.githubToken || process.env.GITHUB_TOKEN, owner: opts.owner || process.env.GITHUB_OWNER }); }
async function githubAction(intent, opts = {}) {
    if (brainConfigured() && !opts.bypassBrain) {
        const payload = { ...intent };
        delete payload.action;
        return brainClient.request(intent.action, payload, { approved: opts.approved === true });
    }
    const github = githubFor(opts); const owner = intent.owner; const repo = intent.repo; const approved = opts.approved === true; switch (intent.action) {
    case 'github_list_repositories': return github.listRepositories(intent.perPage, intent.page);
    case 'github_get_repository': return github.getRepository(owner, repo);
    case 'github_inspect_tree': return github.getTree(owner, repo, intent.branch);
    case 'github_read_file': return github.readFile(owner, repo, intent.path, intent.ref);
    case 'github_repository_download': return github.downloadRepositoryArchive(owner, repo, intent.ref);
    case 'github_search_code': return github.searchCode(intent.query);
    case 'github_pull_requests': return github.listPullRequests(owner, repo, intent.state);
    case 'github_create_branch': return github.createBranch(owner, repo, intent.branch, intent.from);
    case 'github_write_file': return github.writeFile(owner, repo, intent.path, intent.content, intent.message, intent.branch, approved);
    case 'github_batch_write_files': return github.batchWriteFiles(owner, repo, intent.files, intent.message, intent.branch, approved);
    case 'github_delete_file': return github.deleteFile(owner, repo, intent.path, intent.message, intent.branch, approved);
    case 'github_create_pull_request': return github.createPullRequest(owner, repo, intent.title, intent.head, intent.base, intent.body, approved);
    case 'github_merge_pull_request': return github.mergePullRequest(owner, repo, Number(intent.number), intent.method, approved);
    case 'github_enable_pages': return github.enablePages(owner, repo, intent.branch, intent.pagesPath, approved);
    case 'github_pages_status': return github.getPages(owner, repo);
    case 'github_list_workflows': return github.listWorkflows(owner, repo);
    case 'github_list_workflow_runs': return github.listWorkflowRuns(owner, repo, intent.branch, intent.perPage);
    case 'github_dispatch_workflow': return github.dispatchWorkflow(owner, repo, intent.workflow, intent.ref, intent.inputs, approved);
    case 'github_rerun_failed_actions': return github.rerunFailedWorkflowJobs(owner, repo, Number(intent.runId), approved);
    case 'github_security_audit': return { dependabot: await github.listDependabotAlerts(owner, repo, intent.state), codeScanning: await github.listCodeScanningAlerts(owner, repo, intent.state), branchProtection: intent.branch ? await github.getBranchProtection(owner, repo, intent.branch) : null };
    default: throw new Error(`Unsupported GitHub action: ${intent.action}`);
} }

module.exports = { CONNECTION_FILE, TOKEN_FILE, STATE_FILE, OAUTH_PROVIDERS, TOKEN_PROVIDERS, EncryptedConnections, githubAction, githubFor, encrypt, decrypt, publicBaseUrl };
