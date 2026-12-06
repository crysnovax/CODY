'use strict';

/* Cody Brain GitHub App Worker
 * Deploy this file as a Cloudflare Worker. The private Cody panels call it over HTTPS.
 * The worker never receives or stores personal GitHub tokens.
 *
 * Required Worker secrets:
 *   GITHUB_APP_ID, GITHUB_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY
 *   CODY_REGISTRATION_SECRET
 * Required KV binding:
 *   PANEL_TOKENS -> KV namespace used by /v1/panels/register
 */

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']);

function json(data, status = 200, extra = {}) { return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } }); }
function b64(value) { const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(String(value)); let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }
function b64url(value) { return b64(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''); }
function utf8(value) { return new TextEncoder().encode(String(value)); }
function fromB64(value) { const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - String(value).length % 4) % 4); const binary = atob(normalized); const out = new Uint8Array(binary.length); for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i); return out; }
function pemBytes(pem) { return fromB64(String(pem || '').replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '')); }
function concat(...arrays) { const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0)); let offset = 0; for (const a of arrays) { out.set(a, offset); offset += a.length; } return out; }
function derLength(length) { if (length < 128) return Uint8Array.of(length); const bytes = []; let n = length; while (n) { bytes.unshift(n & 255); n >>>= 8; } return Uint8Array.of(0x80 | bytes.length, ...bytes); }
function der(tag, body) { return concat(Uint8Array.of(tag), derLength(body.length), body); }
function pkcs1ToPkcs8(input) { if (input[0] !== 0x30) throw new Error('GITHUB_APP_PRIVATE_KEY is not a valid DER private key'); const algorithm = der(0x30, concat(der(0x06, Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01)), der(0x05, new Uint8Array()))); return der(0x30, concat(der(0x02, Uint8Array.of(0)), algorithm, der(0x04, input))); }
async function signingKey(env) { const derInput = pemBytes(env.GITHUB_APP_PRIVATE_KEY); try { return await crypto.subtle.importKey('pkcs8', derInput, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']); } catch { return crypto.subtle.importKey('pkcs8', pkcs1ToPkcs8(derInput), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']); } }
async function appJwt(env) { const now = Math.floor(Date.now() / 1000); const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })); const payload = b64url(JSON.stringify({ iat: now - 30, exp: now + 540, iss: String(env.GITHUB_APP_ID) })); const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await signingKey(env), utf8(`${header}.${payload}`)); return `${header}.${payload}.${b64url(new Uint8Array(signature))}`; }
function requireEnv(env, name) { if (!String(env[name] || '').trim()) throw new Error(`Missing Worker secret: ${name}`); return String(env[name]).trim(); }
function repoPart(value, label) { const text = String(value || '').trim(); if (!/^[A-Za-z0-9_.-]{1,100}$/.test(text)) throw new Error(`Invalid GitHub ${label}`); return text; }
function repoPath(value) { const text = String(value || '').trim(); if (!text || text.startsWith('/') || text.includes('\\') || text.split('/').some(x => !x || x === '.' || x === '..') || /[?#]/.test(text)) throw new Error('Invalid repository file path'); return text.split('/').map(encodeURIComponent).join('/'); }
function branch(value, fallback = 'main') { const text = String(value || fallback); if (!/^[A-Za-z0-9._/-]{1,200}$/.test(text) || text.includes('..')) throw new Error('Invalid branch or ref'); return text; }
function allowedRepo(env, owner, repo) { const allow = String(env.ALLOWED_REPOS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean); return !allow.length || allow.includes(`${owner}/${repo}`.toLowerCase()); }
function requireApproval(body) { if (body?.approved !== true) throw new Error('This GitHub mutation requires explicit approval from Cody.'); }
async function sha256(value) { return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(value)))); }
function randomToken() { const bytes = new Uint8Array(32); crypto.getRandomValues(bytes); return b64url(bytes); }

async function github(env, path, options = {}, token) { const response = await fetch(`https://api.github.com${path}`, { method: options.method || 'GET', headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${token}`, ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: options.body === undefined ? undefined : JSON.stringify(options.body) }); const text = await response.text(); let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; } if (!response.ok) throw new Error(`GitHub API ${response.status}: ${data?.message || 'request failed'}`); return data; }
async function installationToken(env) { const jwt = await appJwt(env); const id = encodeURIComponent(requireEnv(env, 'GITHUB_INSTALLATION_ID')); const response = await fetch(`https://api.github.com/app/installations/${id}/access_tokens`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${jwt}` } }); const data = await response.json(); if (!response.ok || !data.token) throw new Error(`Could not create GitHub installation token: ${data.message || response.status}`); return data.token; }

async function authenticate(request, env) {
    const supplied = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();
    if (!supplied) throw new Error('Unauthorized Cody panel.');
    const configured = String(env.CODY_PANEL_TOKENS || env.CODY_PANEL_TOKEN || '').split(',').map(x => x.trim()).filter(Boolean);
    if (configured.includes(supplied)) return { token: supplied, deploymentId: 'static' };
    if (env.PANEL_TOKENS) { const record = await env.PANEL_TOKENS.get(`token:${await sha256(supplied)}`, 'json'); if (record?.active !== false) return { token: supplied, deploymentId: record.deploymentId || 'registered' }; }
    throw new Error('Unauthorized Cody panel.');
}
async function registerPanel(request, env) {
    const registration = request.headers.get('x-cody-registration-secret')?.trim();
    if (!registration || registration !== requireEnv(env, 'CODY_REGISTRATION_SECRET')) throw new Error('Invalid Cody registration secret.');
    if (!env.PANEL_TOKENS) throw new Error('PANEL_TOKENS KV binding is required for automatic panel registration.');
    const body = await request.json(); const deploymentId = String(body?.deploymentId || '').trim();
    if (!/^[A-Za-z0-9_.:-]{8,160}$/.test(deploymentId)) throw new Error('A valid panel deploymentId is required.');
    // Validate the GitHub App installation before issuing a panel credential.
    await installationToken(env);
    const token = randomToken(); const now = new Date().toISOString();
    await env.PANEL_TOKENS.put(`token:${await sha256(token)}`, JSON.stringify({ deploymentId, label: String(body.label || '').slice(0, 120), active: true, createdAt: now, lastSeenAt: now }), { expirationTtl: 60 * 60 * 24 * 365 });
    return { panelToken: token, deploymentId, createdAt: now };
}

async function run(body, env, token) {
    const action = String(body?.action || '').toLowerCase();
    if (action === 'github_list_repositories') return github(env, '/installation/repositories?per_page=100', {}, token);
    if (action === 'github_search_code') return github(env, `/search/code?q=${encodeURIComponent(String(body.query || ''))}&per_page=30`, {}, token);
    const owner = repoPart(body.owner, 'owner'); const repo = repoPart(body.repo, 'repository'); if (!allowedRepo(env, owner, repo)) throw new Error(`Repository ${owner}/${repo} is outside the configured allow-list.`); const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    switch (action) {
        case 'github_get_repository': return github(env, base, {}, token);
        case 'github_inspect_tree': return github(env, `${base}/git/trees/${encodeURIComponent(branch(body.branch))}?recursive=1`, {}, token);
        case 'github_read_file': { const data = await github(env, `${base}/contents/${repoPath(body.path)}${body.ref ? `?ref=${encodeURIComponent(branch(body.ref))}` : ''}`, {}, token); if (data.encoding !== 'base64') throw new Error('GitHub returned an unsupported file encoding.'); const binary = atob(String(data.content || '').replace(/\s+/g, '')); return { path: data.path, sha: data.sha, content: new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0))) }; }
        case 'github_repository_download': { const ref = branch(body.ref, 'main'); const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/tarball/${encodeURIComponent(ref)}`, { headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` } }); if (!response.ok) throw new Error(`GitHub archive download failed: ${response.status}`); return { repository: `${owner}/${repo}`, ref, downloadUrl: response.url }; }
        case 'github_pull_requests': return github(env, `${base}/pulls?state=${encodeURIComponent(body.state || 'open')}&per_page=100`, {}, token);
        case 'github_create_branch': { requireApproval(body); const source = await github(env, `${base}/git/ref/heads/${encodeURIComponent(branch(body.from, 'main'))}`, {}, token); return github(env, `${base}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch(body.branch)}`, sha: source.object.sha } }, token); }
        case 'github_write_file': { requireApproval(body); const file = repoPath(body.path); const target = branch(body.branch, 'main'); let existing = null; try { existing = await github(env, `${base}/contents/${file}?ref=${encodeURIComponent(target)}`, {}, token); } catch (error) { if (!String(error.message).includes('404')) throw error; } const payload = { message: String(body.message || 'Cody update').slice(0, 200), content: b64(utf8(String(body.content || ''))), branch: target }; if (existing?.sha) payload.sha = existing.sha; return github(env, `${base}/contents/${file}`, { method: 'PUT', body: payload }, token); }
        case 'github_delete_file': { requireApproval(body); const file = repoPath(body.path); const target = branch(body.branch, 'main'); const existing = await github(env, `${base}/contents/${file}?ref=${encodeURIComponent(target)}`, {}, token); return github(env, `${base}/contents/${file}`, { method: 'DELETE', body: { message: String(body.message || 'Cody deletion').slice(0, 200), sha: existing.sha, branch: target } }, token); }
        case 'github_create_pull_request': { requireApproval(body); return github(env, `${base}/pulls`, { method: 'POST', body: { title: String(body.title || '').slice(0, 256), head: String(body.head || ''), base: String(body.base || 'main'), body: String(body.body || '').slice(0, 20000) } }, token); }
        case 'github_merge_pull_request': { requireApproval(body); const number = Number(body.number); if (!Number.isInteger(number) || number < 1) throw new Error('Invalid pull request number.'); return github(env, `${base}/pulls/${number}/merge`, { method: 'PUT', body: { merge_method: ['merge', 'squash', 'rebase'].includes(body.method) ? body.method : 'squash' } }, token); }
        case 'github_list_workflows': return github(env, `${base}/actions/workflows?per_page=100`, {}, token);
        case 'github_list_workflow_runs': return github(env, `${base}/actions/runs?per_page=50${body.branch ? `&branch=${encodeURIComponent(branch(body.branch))}` : ''}`, {}, token);
        case 'github_dispatch_workflow': { requireApproval(body); const workflow = String(body.workflow || ''); if (!/^\d+$|^[A-Za-z0-9_.-]+\.ya?ml$/i.test(workflow)) throw new Error('Invalid workflow identifier.'); await github(env, `${base}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, { method: 'POST', body: { ref: branch(body.ref, 'main'), inputs: body.inputs && typeof body.inputs === 'object' ? body.inputs : {} } }, token); return { dispatched: true, workflow }; }
        case 'github_enable_pages': { requireApproval(body); return github(env, `${base}/pages`, { method: 'POST', body: { source: { branch: branch(body.branch, 'main'), path: body.pagesPath === '/docs' ? '/docs' : '/' } } }, token); }
        case 'github_pages_status': return github(env, `${base}/pages`, {}, token);
        case 'github_security_audit': { const result = {}; try { result.dependabot = await github(env, `${base}/dependabot/alerts?state=${encodeURIComponent(body.state || 'open')}&per_page=100`, {}, token); } catch (e) { result.dependabotError = e.message; } try { result.codeScanning = await github(env, `${base}/code-scanning/alerts?state=${encodeURIComponent(body.state || 'open')}&per_page=100`, {}, token); } catch (e) { result.codeScanningError = e.message; } if (body.branch) try { result.branchProtection = await github(env, `${base}/branches/${encodeURIComponent(branch(body.branch))}/protection`, {}, token); } catch (e) { result.branchProtectionError = e.message; } return result; }
        default: throw new Error(`Unsupported GitHub action: ${action}`);
    }
}

export default { async fetch(request, env) {
    if (!ALLOWED_METHODS.has(request.method)) return json({ error: 'Method not allowed' }, 405, { allow: 'GET, POST, PUT, DELETE, OPTIONS' });
    const url = new URL(request.url); const origin = String(env.CORS_ORIGIN || '').trim(); const cors = origin ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type, x-cody-approval, x-cody-registration-secret', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS' } : {};
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === '/health') return json({ ok: true, service: 'cody-brain', time: new Date().toISOString() }, 200, cors);
    try {
        if (url.pathname === '/v1/panels/register' && request.method === 'POST') return json({ ok: true, result: await registerPanel(request, env) }, 200, cors);
        const panel = await authenticate(request, env);
        if (env.PANEL_TOKENS && panel.deploymentId !== 'static') await env.PANEL_TOKENS.put(`token:${await sha256(panel.token)}`, JSON.stringify({ deploymentId: panel.deploymentId, active: true, lastSeenAt: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 365 });
        if (url.pathname === '/v1/github' && request.method === 'POST') { const body = await request.json(); if (request.headers.get('x-cody-approval') === 'approved') body.approved = true; return json({ ok: true, result: await run(body, env, await installationToken(env)) }, 200, cors); }
        return json({ error: 'Not found' }, 404, cors);
    } catch (error) { const status = /Unauthorized|Missing Worker secret|Invalid Cody registration/.test(error.message) ? 401 : 400; return json({ ok: false, error: error.message }, status, cors); }
} };
