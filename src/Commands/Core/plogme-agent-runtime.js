'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'database');
const PROFILE_FILE = path.join(DATA_DIR, 'plogme_profiles.json');
const JOURNAL_FILE = path.join(DATA_DIR, 'plogme_mutations.json');
const IDEMPOTENCY_FILE = path.join(DATA_DIR, 'plogme_idempotency.json');
const MAX_PARALLEL = 3;
const MAX_PLAN_STEPS = 12;

const TOOL_REGISTRY = Object.freeze({
    run_command: { risk: 'high', mutating: true, isolated: true, description: 'Run a registered bot command with bounded execution.' },
    isolated_command: { risk: 'high', mutating: true, isolated: true, description: 'Run an allowlisted executable without a shell, bounded by timeout and output limits.' },
    eval_js: { risk: 'high', mutating: true, privileged: true, description: 'Evaluate JavaScript for a privileged Plogme task.' },
    eval_python: { risk: 'high', mutating: true, privileged: true, description: 'Evaluate Python for a privileged Plogme task.' },
    eval_shell: { risk: 'high', mutating: true, privileged: true, description: 'Run a shell expression for a privileged Plogme task.' },
    run_tests: { risk: 'high', mutating: false, privileged: true, description: 'Run project tests and report the result.' },
    lint_fix: { risk: 'high', mutating: true, privileged: true, description: 'Check and repair simple JavaScript syntax issues.' },
    create_file: { risk: 'medium', mutating: true, verifiable: true, description: 'Create a workspace file and verify its contents.' },
    edit_file: { risk: 'medium', mutating: true, verifiable: true, description: 'Edit a workspace file and verify syntax where applicable.' },
    delete_file: { risk: 'high', mutating: true, reversible: true, verifiable: true, description: 'Delete a workspace file with rollback support.' },
    rename_file: { risk: 'medium', mutating: true, reversible: true, verifiable: true, description: 'Rename a workspace file and verify both paths.' },
    restart: { risk: 'high', mutating: true, description: 'Restart the bot process.' },
    install_dependency: { risk: 'high', mutating: true, description: 'Install a validated npm dependency.' },
    set_pp: { risk: 'medium', mutating: true, description: 'Change a bot or group profile picture.' },
    group_name: { risk: 'high', mutating: true, description: 'Change a group name.' },
    kick: { risk: 'high', mutating: true, description: 'Remove a group participant.' },
    promote: { risk: 'high', mutating: true, description: 'Promote a group participant.' },
    demote: { risk: 'high', mutating: true, description: 'Demote a group participant.' },
    antis: { risk: 'medium', mutating: true, description: 'Change anti-abuse protection settings.' },
    search_file: { risk: 'low', readonly: true, description: 'Search workspace files.' },
    search_code: { risk: 'low', readonly: true, description: 'Search source code.' },
    search_library: { risk: 'low', readonly: true, privileged: true, description: 'Grep the bot source for the real implementation of a capability.' },
    group_status: { risk: 'medium', mutating: true, privileged: true, description: 'Post text or quoted media to a group status.' },
    group_status_all: { risk: 'high', mutating: true, privileged: true, description: 'Post a group status to every group.' },
    search_web: { risk: 'low', readonly: true, privileged: true, description: 'Search the web.' },
    search_web_v2: { risk: 'low', readonly: true, privileged: true, description: 'Search the web with the current Plogme web-search path.' },
    fetch_url: { risk: 'medium', readonly: true, privileged: true, description: 'Fetch and inspect a URL response.' },
    api_inspector: { risk: 'medium', readonly: true, privileged: true, description: 'Inspect an API homepage, documentation, or OpenAPI description.' },
    env_check: { risk: 'low', readonly: true, privileged: true, description: 'Check whether a named environment key is present without exposing its value.' },
    health: { risk: 'low', readonly: true, description: 'Run health checks.' },
    project_index: { risk: 'low', readonly: true, description: 'Build a project index.' },
    inspect_media: { risk: 'low', readonly: true, description: 'Inspect quoted media.' },
    read_file: { risk: 'low', readonly: true, privileged: true, description: 'Read a workspace text file.' },
    list_files: { risk: 'low', readonly: true, privileged: true, description: 'List workspace files.' },
    send_message: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send a message to a selected chat.' },
    make_poll: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send a WhatsApp poll.' },
    get_group_info: { risk: 'low', readonly: true, privileged: true, description: 'Inspect group metadata.' },
    get_participants: { risk: 'low', readonly: true, privileged: true, description: 'List group participants.' },
    live_group_state: { risk: 'low', readonly: true, privileged: true, description: 'Query authoritative current group settings from the active WhatsApp socket.' },
    live_group_permissions: { risk: 'low', readonly: true, privileged: true, description: 'Query current group and bot permissions from live WhatsApp metadata.' },
    live_connection_state: { risk: 'low', readonly: true, privileged: true, description: 'Inspect the active Baileys connection and authenticated identity.' },
    live_socket_capabilities: { risk: 'low', readonly: true, privileged: true, description: 'Inspect safe available methods and capabilities on the active Baileys socket.' },
    live_message_context: { risk: 'low', readonly: true, privileged: true, description: 'Inspect the current live WhatsApp message and quoted reply context.' },
    live_contact_info: { risk: 'low', readonly: true, privileged: true, description: 'Check live WhatsApp registration/profile information for a selected contact.' },
    remember_fact: { risk: 'low', mutating: true, privileged: true, description: 'Remember a project or user fact.' },
    recall_fact: { risk: 'low', readonly: true, privileged: true, description: 'Recall stored project or user facts.' },
    new_knowledge: { risk: 'low', mutating: true, privileged: true, description: 'Store genuinely new structured operational knowledge about a command.' },
    recall_knowledge: { risk: 'low', readonly: true, privileged: true, description: 'Retrieve relevant durable operational knowledge.' },
    update_knowledge: { risk: 'low', mutating: true, privileged: true, description: 'Explicitly update a knowledge record with version history.' },
    forget_knowledge: { risk: 'medium', mutating: true, privileged: true, reversible: true, description: 'Remove a selected operational knowledge record.' },
    knowledge_health: { risk: 'low', readonly: true, privileged: true, description: 'Check knowledge records for duplicates, invalid data, and missing commands.' },
    get_message_context: { risk: 'low', readonly: true, description: 'Normalize current message, quote, sender, mentions, and thread context.' },
    inspect_quoted_message: { risk: 'low', readonly: true, description: 'Inspect quoted WhatsApp message type, view-once state, media, and capabilities.' },
    inspect_chat_state: { risk: 'low', readonly: true, description: 'Inspect chat mode, authorization, pending clarification, and operation state.' },
    inspect_command: { risk: 'low', readonly: true, description: 'Inspect registered command metadata and aliases.' },
    test_command: { risk: 'medium', readonly: true, verifiable: true, description: 'Check command registration and syntax when source metadata is available.' },
    validate_intent: { risk: 'low', readonly: true, description: 'Validate target, intent clarity, and required details before execution.' },
    verify_result: { risk: 'low', readonly: true, description: 'Evaluate explicit postcondition checks and return a verified result envelope.' },
    retry_command: { risk: 'high', mutating: true, isolated: true, description: 'Retry a registered command with an explicit bounded attempt count.' },
    ask_clarification: { risk: 'low', mutating: true, description: 'Persist a clarification question and unresolved intent.' },
    request_confirmation: { risk: 'low', mutating: true, description: 'Persist an approval request before a high-impact action.' },
    cancel_operation: { risk: 'medium', mutating: true, reversible: true, description: 'Cancel a tracked mission or operation.' },
    send_text: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send text with delivery verification.' },
    reply_to_message: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send an explicit reply to the active message.' },
    send_rich_response: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send a structured text/table/list/code response.' },
    learn_from_result: { risk: 'low', mutating: true, privileged: true, description: 'Save verified new operational knowledge from a result.' },
    audit_log: { risk: 'low', mutating: true, privileged: true, description: 'Record a structured request, tool, result, and verification audit event.' },
    reflect: { risk: 'low', readonly: true, description: 'Check understanding, target clarity, result proof, and next action.' },
    make_plan: { risk: 'low', readonly: true, description: 'Build a dependency-aware executable plan.' },
    wait_for_operation: { risk: 'low', readonly: true, description: 'Inspect progress and final state of a tracked operation.' },
    rollback_operation: { risk: 'medium', mutating: true, reversible: true, description: 'Rollback a tracked reversible operation snapshot.' },
    inspect_recent_changes: { risk: 'low', readonly: true, description: 'Inspect recent commits, status, and operation history.' },
    check_dependencies: { risk: 'low', readonly: true, description: 'Check dependency availability and package status.' },
    create_patch: { risk: 'medium', mutating: false, verifiable: true, description: 'Create a structured patch preview without applying it.' },
    send_media: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send image, video, audio, sticker, or document media with delivery verification.' },
    send_sticker: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send a native WhatsApp sticker, including a quoted sticker, with delivery verification.' },
    send_sticker_pack: { risk: 'medium', mutating: true, privileged: true, idempotent: true, description: 'Send a native WhatsApp sticker-pack payload from known sticker sources.' },
    research_report: { risk: 'low', readonly: true, privileged: true, description: 'Research a question and return claims, evidence, confidence, and sources.' },
    extract_source_claims: { risk: 'low', readonly: true, privileged: true, description: 'Extract evidence-backed claims from fetched research sources.' },
    compare_sources: { risk: 'low', readonly: true, privileged: true, description: 'Compare source claims and identify agreement or conflict.' },
    get_user_info: { risk: 'low', readonly: true, privileged: true, description: 'Read stored profile information for a user.' },
    creator_contact: { risk: 'medium', mutating: true, privileged: true, description: 'Send the creator VCF after an explicit creator/contact request.' },
    send_file: { risk: 'low', readonly: true, description: 'Prepare and deliver a file.' },
    make_pdf: { risk: 'medium', mutating: true, verifiable: true, description: 'Generate a PDF artifact.' },
    zip: { risk: 'medium', mutating: true, verifiable: true, description: 'Generate a ZIP artifact.' },
    github_list_repositories: { risk: 'low', readonly: true, privileged: true, description: 'List accessible GitHub repositories.' },
    github_get_repository: { risk: 'low', readonly: true, privileged: true, description: 'Inspect a GitHub repository.' },
    github_inspect_tree: { risk: 'low', readonly: true, privileged: true, description: 'Inspect a GitHub repository tree.' },
    github_read_file: { risk: 'low', readonly: true, privileged: true, description: 'Read a GitHub repository file.' },
    github_repository_download: { risk: 'low', readonly: true, privileged: true, description: 'Download a GitHub repository archive.' },
    github_search_code: { risk: 'low', readonly: true, privileged: true, description: 'Search GitHub code.' },
    github_pull_requests: { risk: 'low', readonly: true, privileged: true, description: 'List GitHub pull requests.' },
    github_pages_status: { risk: 'low', readonly: true, privileged: true, description: 'Inspect GitHub Pages status.' },
    github_list_workflows: { risk: 'low', readonly: true, privileged: true, description: 'List GitHub Actions workflows.' },
    github_list_workflow_runs: { risk: 'low', readonly: true, privileged: true, description: 'List GitHub Actions workflow runs.' },
    github_security_audit: { risk: 'medium', readonly: true, privileged: true, description: 'Review GitHub Dependabot, code-scanning, and branch-protection signals.' },
    github_create_branch: { risk: 'medium', mutating: true, privileged: true, description: 'Create a GitHub branch.' },
    github_write_file: { risk: 'high', mutating: true, privileged: true, idempotent: true, description: 'Write a GitHub repository file after approval.' },
    github_batch_write_files: { risk: 'high', mutating: true, privileged: true, idempotent: true, description: 'Write multiple GitHub repository files after approval.' },
    github_delete_file: { risk: 'high', mutating: true, privileged: true, description: 'Delete a GitHub repository file after approval.' },
    github_create_pull_request: { risk: 'high', mutating: true, privileged: true, description: 'Create a GitHub pull request after approval.' },
    github_merge_pull_request: { risk: 'high', mutating: true, privileged: true, description: 'Merge a GitHub pull request after approval.' },
    github_enable_pages: { risk: 'high', mutating: true, privileged: true, description: 'Enable or update GitHub Pages after approval.' },
    github_dispatch_workflow: { risk: 'high', mutating: true, privileged: true, description: 'Dispatch a GitHub Actions workflow after approval.' },
    github_rerun_failed_actions: { risk: 'high', mutating: true, privileged: true, description: 'Rerun failed GitHub Actions jobs after approval.' },
    platform_list_connectors: { risk: 'low', readonly: true, privileged: true, description: 'List user-scoped OAuth and encrypted API-token connections.' },
    platform_connect_start: { risk: 'medium', mutating: true, privileged: true, description: 'Start an OAuth connection flow.' },
    platform_disconnect: { risk: 'medium', mutating: true, privileged: true, description: 'Disconnect a user-scoped platform connection.' },
    api_token_connect: { risk: 'high', mutating: true, privileged: true, description: 'Validate and encrypt a user API token.' },
    api_token_list: { risk: 'low', readonly: true, privileged: true, description: 'List encrypted API-token connections without exposing secrets.' },
    api_token_disconnect: { risk: 'medium', mutating: true, privileged: true, description: 'Disconnect a user API-token connection.' },
    voice_call_status: { risk: 'low', readonly: true, privileged: true, description: 'Inspect experimental voice-call integration status.' }
});

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); const temp = `${file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(temp, JSON.stringify(value, null, 2)); fs.renameSync(temp, file); }
function id(prefix) { return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`; }
function toolInfo(action) { return TOOL_REGISTRY[String(action || '').toLowerCase()] || { risk: 'medium', mutating: false, description: 'Unclassified tool' }; }
function toolCatalog() { return Object.entries(TOOL_REGISTRY).map(([name, info]) => ({ name, ...info })); }
function isCancelled(opts = {}) { return Boolean(opts.cancelled || opts.signal?.aborted || opts.abortSignal?.aborted); }
function assertNotCancelled(opts = {}) { if (isCancelled(opts)) { const e = new Error('Mission cancelled or paused'); e.code = 'MISSION_CANCELLED'; throw e; } }
function authorizeTool(action, context = {}) {
    const info = toolInfo(action);
    if ((info.privileged || info.risk === 'high') && context.sender && context.authorized !== true && context.internal !== true) return { ok: false, code: 'UNAUTHORIZED', error: 'This tool requires an authorized Plogme execution context.' };
    if (info.risk === 'high' && context.approvalRequired === true && context.approved !== true) return { ok: false, code: 'APPROVAL_REQUIRED', error: 'This high-risk action requires explicit approval.' };
    return { ok: true, risk: info.risk };
}
function isDryRun(intent = {}, opts = {}) { return intent.dryRun === true || opts.dryRun === true || /^(dry[ -]?run|preview|what would you change)\b/i.test(String(opts.userRequest || '')); }
function normalizePlan(intent = {}) { const raw = Array.isArray(intent.steps) ? intent.steps : []; return raw.map((step, index) => typeof step === 'string' ? { action: step, dependsOn: index ? [index - 1] : [] } : { ...(step || {}), action: String(step?.action || '').toLowerCase(), dependsOn: Array.isArray(step?.dependsOn) ? step.dependsOn : [] }).filter(step => TOOL_REGISTRY[step.action] || step.action === 'chat'); }
function makePlan(intent = {}) { const steps = normalizePlan(intent); return steps.length ? { goal: String(intent.goal || intent.objective || ''), steps } : { goal: String(intent.goal || intent.objective || intent.action || ''), steps: [{ ...intent, action: String(intent.action || '').toLowerCase(), dependsOn: [] }] }; }
function validatePlan(plan) {
    const steps = Array.isArray(plan?.steps) ? plan.steps : []; const errors = [];
    if (!steps.length || steps.length > MAX_PLAN_STEPS) errors.push(`Plan must contain 1-${MAX_PLAN_STEPS} steps.`);
    steps.forEach((step, index) => { if (!step || (!TOOL_REGISTRY[step.action] && step.action !== 'chat')) errors.push(`Unknown action at step ${index + 1}.`); if (!Array.isArray(step?.dependsOn) || step.dependsOn.some(dep => !Number.isInteger(Number(dep)) || Number(dep) < 0 || Number(dep) >= steps.length || Number(dep) === index)) errors.push(`Invalid dependency at step ${index + 1}.`); if (step?.path != null && (typeof step.path !== 'string' || step.path.length > 500)) errors.push(`Invalid path at step ${index + 1}.`); });
    const visiting = new Set(); const visited = new Set(); const visit = index => { if (visiting.has(index)) return true; if (visited.has(index)) return false; visiting.add(index); const cycle = (steps[index]?.dependsOn || []).some(dep => visit(Number(dep))); visiting.delete(index); visited.add(index); return cycle; }; if (steps.some((_, index) => visit(index))) errors.push('Plan contains a dependency cycle.');
    const targets = new Map(); steps.forEach((step, index) => { const target = step?.path || step?.filename || step?.to; if (target && toolInfo(step.action).mutating) { const key = String(target).replaceAll('\\', '/'); if (targets.has(key)) errors.push(`Conflicting mutations target ${key} at steps ${targets.get(key) + 1} and ${index + 1}.`); targets.set(key, index); } });
    return errors.length ? { ok: false, error: errors.join(' ') } : { ok: true, steps };
}
function verifyPath(filePath, expected = {}) { const abs = path.resolve(ROOT, String(filePath || '')); const exists = fs.existsSync(abs); const isFile = exists && fs.statSync(abs).isFile(); return { ok: expected.exists === false ? !exists : (expected.directory ? exists && !isFile : exists && isFile), path: path.relative(ROOT, abs), exists, isFile }; }
function verifyTool(action, details = {}) { const info = toolInfo(action); const checks = Array.isArray(details.checks) ? details.checks : []; const failed = checks.filter(check => check && check.ok === false); return { ok: failed.length === 0 && details.ok !== false, action, verified: details.verified === true || info.verifiable !== false, checks, failed: failed.length, postcondition: details.postcondition || null }; }
function stepResult(input = {}) { return { stepId: input.stepId ?? null, action: String(input.action || ''), status: input.status || (input.ok === false ? 'failed' : 'completed'), ok: input.ok !== false, verified: input.verified === true, outputs: input.outputs || {}, artifacts: input.artifacts || [], observations: input.observations || [], recovery: input.recovery || null, error: input.error ? String(input.error) : null }; }
function idempotencyKey(intent = {}, opts = {}) { if (intent.idempotencyKey || opts.idempotencyKey) return String(intent.idempotencyKey || opts.idempotencyKey).slice(0, 180); const info = toolInfo(intent.action); if (!info.idempotent || !info.mutating) return null; return crypto.createHash('sha256').update(JSON.stringify({ action: intent.action, chat: opts.chat, sender: opts.sender, intent })).digest('hex'); }
function claimIdempotency(key, fingerprint = '') { if (!key) return { fresh: true, key: null }; const store = readJson(IDEMPOTENCY_FILE, { entries: {} }); const existing = store.entries?.[key]; if (existing?.status === 'completed' && existing.fingerprint === fingerprint) return { fresh: false, key, result: existing.result }; store.entries = { ...(store.entries || {}), [key]: { fingerprint, status: 'started', at: new Date().toISOString() } }; const keys = Object.keys(store.entries); while (keys.length > 500) delete store.entries[keys.shift()]; writeJson(IDEMPOTENCY_FILE, store); return { fresh: true, key }; }
function completeIdempotency(key, result) { if (!key) return; const store = readJson(IDEMPOTENCY_FILE, { entries: {} }); if (store.entries?.[key]) { store.entries[key] = { ...store.entries[key], status: 'completed', result, at: new Date().toISOString() }; writeJson(IDEMPOTENCY_FILE, store); } }
function rememberProfile(chat, category, value, metadata = {}) { const profiles = readJson(PROFILE_FILE, {}); const key = String(chat || 'global'); if (!profiles[key] || typeof profiles[key] !== 'object') profiles[key] = { preferences: [], facts: [], safety: [], project: {} }; for (const bucket of ['preferences', 'facts', 'safety']) if (!Array.isArray(profiles[key][bucket])) profiles[key][bucket] = profiles[key][bucket] == null ? [] : [String(profiles[key][bucket])]; if (!profiles[key].project || typeof profiles[key].project !== 'object' || Array.isArray(profiles[key].project)) profiles[key].project = {}; const bucket = ['preferences', 'facts', 'safety', 'project'].includes(category) ? category : 'preferences'; const clean = String(value).replace(/\u0000/g, '').slice(0, 1000); if (bucket === 'project') profiles[key].project[String(metadata.key || 'note').slice(0, 80)] = clean; else profiles[key][bucket] = [...new Set([...(profiles[key][bucket] || []), clean])].slice(-100); writeJson(PROFILE_FILE, profiles); return profiles[key]; }
function getProfile(chat) { const profiles = readJson(PROFILE_FILE, {}); const profile = profiles[String(chat || 'global')] || { preferences: [], facts: [], safety: [], project: {} }; for (const bucket of ['preferences', 'facts', 'safety']) if (!Array.isArray(profile[bucket])) profile[bucket] = profile[bucket] == null ? [] : [String(profile[bucket])]; if (!profile.project || typeof profile.project !== 'object' || Array.isArray(profile.project)) profile.project = {}; return profile; }
async function runParallel(tasks, limit = MAX_PARALLEL, opts = {}) { const jobs = Array.isArray(tasks) ? tasks : []; const results = new Array(jobs.length); let cursor = 0; async function worker() { while (true) { const index = cursor++; if (index >= jobs.length) return; try { assertNotCancelled(opts); results[index] = await jobs[index](); } catch (error) { results[index] = { ok: false, error: error.message, code: error.code }; } } } await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), MAX_PARALLEL, jobs.length) }, worker)); return results; }
function runIsolatedCommand(command, args = [], options = {}) { const executable = String(command || '').trim(); if (!/^[a-zA-Z0-9._/-]+$/.test(executable) || executable.includes('..')) return { ok: false, error: 'Command executable is not allowed.' }; const safeArgs = (Array.isArray(args) ? args : []).map(String).slice(0, 40); const env = {}; for (const name of ['PATH', 'NODE_PATH', 'LANG', 'HOME', 'TMPDIR']) if (process.env[name]) env[name] = process.env[name]; const result = spawnSync(executable, safeArgs, { cwd: ROOT, env, timeout: Math.min(Number(options.timeout) || 20000, 60000), maxBuffer: 1024 * 1024, encoding: 'utf8', shell: false }); if (result.error) return { ok: false, error: result.error.message, timedOut: result.error.code === 'ETIMEDOUT' }; return { ok: result.status === 0, code: result.status, stdout: String(result.stdout || '').slice(0, 12000), stderr: String(result.stderr || '').slice(0, 4000) }; }
function recordMutation(input = {}) { const journal = readJson(JOURNAL_FILE, { entries: [] }); const entry = { id: id('MUT'), at: new Date().toISOString(), ...input }; journal.entries = [...(journal.entries || []), entry].slice(-200); writeJson(JOURNAL_FILE, journal); return entry; }
function listMutations(limit = 20) { return readJson(JOURNAL_FILE, { entries: [] }).entries.slice(-limit); }
module.exports = { ROOT, MAX_PARALLEL, TOOL_REGISTRY, toolInfo, toolCatalog, authorizeTool, isCancelled, assertNotCancelled, isDryRun, normalizePlan, makePlan, validatePlan, stepResult, idempotencyKey, claimIdempotency, completeIdempotency, verifyPath, verifyTool, rememberProfile, getProfile, runParallel, runIsolatedCommand, recordMutation, listMutations };
