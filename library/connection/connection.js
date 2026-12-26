/**
 * CODY AI — Connection Manager
 * Supports: Base64 sessions, Cloudflare KV short IDs, Gzip-compressed
 */

const gitplog = require('gitplog');
const {
    default: makeWASocket,
    Browsers,
    DisconnectReason
} = gitplog;
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const fs = require('fs-extra');
const path = require('path');
const zlib = require('zlib');
const { installRichTableRelay } = require('../../src/Plugin/richRelay');
const { installSendWatchdog } = require('../../src/Plugin/sendWatchdog')
const { installSocketHealth } = require('../../src/Plugin/socketHealth')
const { installCodyVoipLifecycle } = require('../voip/cody-voip');
const { loadRoute } = require('../../lib/bridge');
const config = require('../../settings/config');

const SESSION_PATH = path.resolve(process.env.SESSION_PATH || './sessions');

async function getAuthState() {
    if (!fs.existsSync(SESSION_PATH)) {
        fs.mkdirSync(SESSION_PATH, { recursive: true });
    }
    // Baileys 2.7.5 keeps the auth helper in its Utils entrypoint. Import it
    // directly so startup works even when a CommonJS require namespace omits
    // star-re-exported ESM utilities.
    const { useMultiFileAuthState } = await import('gitplog/lib/Utils/use-multi-file-auth-state.js');
    return await useMultiFileAuthState(SESSION_PATH);
}

/**
 * Download session from Cloudflare KV
 * @param {string} shortId - The short ID (e.g., "la9fljbp")
 * @returns {Promise<string | null>}
 */
async function downloadFromKV(shortId) {
    try {
        const CF_WORKER_URL = 'https://id.crysnova.qzz.io';
        const response = await fetch(`${CF_WORKER_URL}/session/load/${shortId}`, {
            signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw new Error(`KV returned HTTP ${response.status}`);
        const result = await response.json();
        
        if (result.sessionData || result.data) {
            console.log(`✅ Session loaded from Cloudflare KV`);
            return result.sessionData || result.data;
        } else {
            console.log(`❌ KV session not found: ${result.error || 'No data'}`);
            return null;
        }
    } catch (err) {
        console.error('❌ KV download failed:', err.message);
        return null;
    }
}

/**
 * Decode SESSION_ID — supports:
 * - Cloudflare KV short ID: CODY_AI!KV:xxxx
 * - Plain base64: CODY_AI!eyJ2ZXJzaW9uIjoxLCJmaWxlcyI6...
 * - Gzip-compressed base64
 */
function hasKeyPair(pair) {
    return Boolean(pair && pair.public && pair.private);
}
function hasUsableCredentials(creds) {
    return Boolean(
        creds &&
        hasKeyPair(creds.noiseKey) &&
        hasKeyPair(creds.signedIdentityKey) &&
        hasKeyPair(creds.signedPreKey?.keyPair) &&
        Number.isInteger(creds.registrationId) &&
        creds.advSecretKey
    );
}
function readLocalCredentials() {
    try {
        const file = path.join(SESSION_PATH, 'creds.json');
        if (!fs.existsSync(file)) return null;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}
function restoreSessionPayload(payload) {
    if (!payload || typeof payload !== 'object') {
        throw new Error('Invalid session payload');
    }

    if (payload.version === 1 && payload.files && typeof payload.files === 'object') {
        let bundledCreds;
        try { bundledCreds = JSON.parse(payload.files['creds.json']); } catch { bundledCreds = null; }
        if (!hasUsableCredentials(bundledCreds)) {
            throw new Error('Session bundle has incomplete WhatsApp credentials; pair a new device');
        }
        fs.mkdirSync(SESSION_PATH, { recursive: true });
        for (const [file, contents] of Object.entries(payload.files)) {
            if (!file.endsWith('.json') || file.includes('/') || file.includes('\\')) continue;
            fs.writeFileSync(path.join(SESSION_PATH, file), contents);
        }
        if (!fs.existsSync(path.join(SESSION_PATH, 'creds.json'))) {
            throw new Error('Session bundle does not contain creds.json');
        }
        return;
    }

    // Backward compatibility for old SESSION_ID values that contained only
    // creds.json. Such sessions may need a fresh app-state key from WhatsApp.
    if (!hasUsableCredentials(payload)) {
        throw new Error('Session credentials are incomplete; pair a new device');
    }
    fs.mkdirSync(SESSION_PATH, { recursive: true });
    fs.writeFileSync(path.join(SESSION_PATH, 'creds.json'), JSON.stringify(payload, null, 2));
}

async function decodeSession(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return false;

    // ── CLOUDFLARE KV SHORT ID ──
    if (sessionId.startsWith('CODY_AI!KV:')) {
        const shortId = sessionId.replace('CODY_AI!KV:', '');
        console.log('📦 Fetching session from Cloudflare KV. Short ID:', shortId);
        
        const sessionJson = await downloadFromKV(shortId);
        if (!sessionJson) {
            console.log('❌ Failed to fetch session from KV');
            return false;
        }
        
        try {
            restoreSessionPayload(JSON.parse(sessionJson));
            console.log('✅ Session restored from Cloudflare KV');
            return true;
        } catch (err) {
            console.log('❌ Failed to parse KV session:', err.message);
            return false;
        }
    }

    // ── BASE64 / COMPRESSED SESSION ──
    let base64 = sessionId.trim();
    if (base64.includes('!')) {
        base64 = base64.split('!').pop();
    }

    try {
        let decoded;
        const buffer = Buffer.from(base64, 'base64');

        if (buffer[0] === 0x1f && buffer[1] === 0x8b) {
            decoded = zlib.gunzipSync(buffer).toString('utf8');
            console.log('📦 Detected gzip-compressed session');
        } else {
            decoded = buffer.toString('utf8');
        }

        restoreSessionPayload(JSON.parse(decoded));
        console.log('🔐 Session restored from base64');
        return true;
    } catch (err) {
        console.log('❌ Failed to decode session:', err.message);
        return false;
    }
}

function encodeSession() {
    try {
        if (!fs.existsSync(path.join(SESSION_PATH, 'creds.json'))) return null;
        const files = {};
        for (const file of fs.readdirSync(SESSION_PATH)) {
            if (!file.endsWith('.json')) continue;
            files[file] = fs.readFileSync(path.join(SESSION_PATH, file), 'utf8');
        }
        const bundle = JSON.stringify({ version: 1, files });
        return `CODY_AI!${Buffer.from(bundle).toString('base64')}`;
    } catch (err) {
        console.log('❌ Failed to encode session:', err.message);
        return null;
    }
}

function hasLocalSession() {
    return hasUsableCredentials(readLocalCredentials());
}

async function createSocket(sessionId = process.env.SESSION_ID) {
    const credsPath = path.join(SESSION_PATH, 'creds.json');
    if (fs.existsSync(credsPath) && !hasLocalSession()) {
        console.log('⚠️ Local session credentials are incomplete. Rebuilding from SESSION_ID…');
        await fs.remove(SESSION_PATH);
    }
    if (sessionId && !hasLocalSession()) {
        console.log('🔑 No local session. Attempting SESSION_ID restore...');
        const restored = await decodeSession(sessionId);
        if (!restored) {
            console.log('⚠️ SESSION_ID invalid. Requesting fresh pair code / QR.');
        }
    }

    const { state, saveCreds } = await getAuthState();

    const sock = makeWASocket({
        logger: pino({ level: 'silent' }),
        printQRInTerminal: !hasLocalSession(),
        auth: state,
        // Pair as an Android companion, not a web-class one. WhatsApp now fans
        // view-once out to web-class sessions as `view_once_unavailable_fanout`:
        // the stanza arrives with no mediaKey, so neither a quote, the Store nor
        // a placeholder resend can decrypt it. Android-class pairing still gets
        // the real `viewOnceMessageV2` with its media key. The device class is
        // fixed at pairing time, so this only takes effect after the old session
        // is removed and the account is paired again with a fresh QR/pair code.
        browser: Browsers.android('13'),
        generateHighQualityLinkPreview: true,
        syncFullHistory: false,
        markOnlineOnConnect: true,
        keepAliveIntervalMs: 30000,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        shouldSyncHistoryMessage: () => false,
        // Modern WhatsApp edits may require the original messageSecret.
        // The runtime installs the active CODY store after socket creation;
        // resolve it lazily so plogme can request the original on demand.
        getMessage: async key => {
            const store = global.__codyMessageStore;
            if (typeof store?.loadMessage !== 'function') return undefined;
            try {
                const stored = await store.loadMessage(key?.remoteJid, key?.id);
                return stored?.message || stored || undefined;
            } catch {
                return undefined;
            }
        }
    });

    installRichTableRelay(sock);
    installSendWatchdog(sock)
    installSocketHealth(sock)
    installCodyVoipLifecycle(sock);

    const loadRouteSafe = () => {
        if (typeof sock.route === 'function') return Promise.resolve(sock.route);
        return loadRoute(sock, gitplog, config.route).catch(() => {});
    };
    try {
        await loadRoute(sock, gitplog, config.route);
    } catch {
        setTimeout(() => {
            loadRouteSafe();
        }, 5000);
    }
    sock.ev?.on?.('connection.update', (update = {}) => {
        if (update.connection === 'open') loadRouteSafe();
    });

    return { sock, saveCreds, state };
}

async function clearSession() {
    try {
        await fs.remove(SESSION_PATH);
        console.log('🗑️ Session cleared.');
    } catch (err) {
        console.log('❌ Failed to clear session:', err.message);
    }
}

// A 440 (connectionReplaced) used to leave the socket dead forever: the entry
// point deliberately skips its own reconnect for that code, and konek returned
// early too, so no socket was ever created again — every command silently
// stopped working until the server was restarted manually. We now reconnect
// with a growing backoff (another device simply holds the same credentials),
// resetting the counter on a successful open. (@crysnovax—FIX22-09-26)
let replacedRetry = 0;
let replacedTimer = null;
let reconnectPending = false;
const REPLACED_BACKOFF_MS = [15000, 30000, 60000];

// Stale app-state keys (offline fallback / Bad MAC) break the next handshake.
// 408 is a transport timeout and must NOT be treated this way: deleting auth
// state for a timeout makes the reconnect look like a fresh pairing and logs
// the session out.
function cleanAppStateFiles({ rebuildDerivedKeys = false } = {}) {
    try {
        if (!fs.existsSync(SESSION_PATH)) return;
        // A 500 with "reading 'public'" means a derived crypto record is
        // malformed, not merely an old app-state version. Preserve creds.json
        // (the linked account identity) but rebuild every derived key file.
        const stale = fs.readdirSync(SESSION_PATH).filter(name => rebuildDerivedKeys
            ? name !== 'creds.json' && name.endsWith('.json')
            : (/^app-state-sync-key.*\.json$/i.test(name) || /^app-state-sync-version.*\.json$/i.test(name))
        );
        for (const name of stale) {
            fs.removeSync(path.join(SESSION_PATH, name));
            console.log(`🧹 Removed stale app-state file ${name}`);
        }
    } catch (error) {
        console.warn('⚠️ Could not clean app-state files:', error.message);
    }
}

// ─────────────────────────────────────────────────────────────────────────
// SINGLE-FLIGHT RECONNECT
//
// Root cause of the fleet-wide 440 ("Stream Errored (conflict)") loop:
// the entry point (⚉.js) reconnects for EVERY close code except
// loggedOut / connectionReplaced / badSession, and `konek` also reconnected
// for those same codes. One disconnect therefore scheduled TWO reconnects
// (the entry's 3s timer plus konek's own), which created TWO sockets against
// the same WhatsApp session a few seconds apart. WhatsApp answers that with
// 440 — the second connection replaces the first — and because 440 was skipped
// by both places, the bot went permanently deaf until a manual restart, with
// or without a second panel.
//
// konek now reconnects ONLY for the codes the entry point skips, so exactly one
// socket is ever created per disconnect:
//   • every other code → entry point owns it (3s); we only clean stale keys
//   • connectionReplaced (440) → here, with backoff
//   • badSession (500)         → here, after clearing stale keys
//   • loggedOut (401)          → no reconnect (re-pair required)
// Repeated `close` events for the same dead socket are ignored, the dead
// transport is released first, and a reconnect storm slows the backoff down.
// (@crysnovax—FIX22-09-26)
const handledCloses = new WeakSet();
const recentReconnects = [];

const konek = async ({ sock, update, clientstart, DisconnectReason, Boom }) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
        replacedRetry = 0;
        recentReconnects.length = 0;
        reconnectPending = false;
        // Drop any queued reconnect: creating that socket now would be the
        // duplicate that causes 440 in the first place.
        if (replacedTimer) { clearTimeout(replacedTimer); replacedTimer = null; }
        console.log('✓ Bot connected successfully');
        return;
    }
    if (connection !== 'close') return;

    // A dead socket can report close more than once — only the first report may
    // trigger anything, otherwise each event spawns another socket.
    if (sock && handledCloses.has(sock)) return;
    if (sock) handledCloses.add(sock);

    const reason = new Boom(lastDisconnect?.error)?.output.statusCode;
    const errorMsg = lastDisconnect?.error?.message || '';

    console.log(`🔴 Disconnected — reason: ${reason} (${errorMsg})`);

    // Release the dead transport so WhatsApp never sees the old session and the
    // replacement at the same time. Best effort.
    try { sock?.ws?.close?.(); } catch (_) {}

    const entryPointReconnects = ![
        DisconnectReason.loggedOut,
        DisconnectReason.connectionReplaced,
        DisconnectReason.badSession
    ].includes(reason);

    if (entryPointReconnects) {
        // The entry point already schedules this reconnect — adding ours here
        // was the duplicate-socket bug. Only clean stale keys when the failure
        // looks like a Bad MAC / stale offline fallback.
        if (reason === DisconnectReason.badMAC || errorMsg.includes('Bad MAC') || errorMsg.includes('405')) {
            console.log('⚠️  Stale offline fallback / Bad MAC detected — cleaning app-state keys…');
            cleanAppStateFiles();
        }
        return;
    }

    if (reason === DisconnectReason.loggedOut) {
        // A logged-out credential set can never recover by reconnecting. Keep
        // the panel alive, but remove the local auth state so the next
        // supervised restart can restore SESSION_ID or request pairing rather
        // than repeatedly booting the same invalid credentials.
        console.log('🚫 WhatsApp reported logged out. Clearing local auth; re-pair is required before reconnecting.');
        try {
            await clearSession();
        } catch (error) {
            console.warn('⚠️ Could not clear logged-out session:', error.message);
        }
        return;
    }

    // Only one pending reconnect at a time.
    if (reconnectPending) {
        console.log('↺ Reconnect already scheduled — not stacking another one.');
        return;
    }

    // Storm guard: several reconnects within 10 minutes means something is
    // wrong upstream, so back off harder instead of hammering WhatsApp.
    const now = Date.now();
    recentReconnects.push(now);
    while (recentReconnects.length && now - recentReconnects[0] > 10 * 60 * 1000) recentReconnects.shift();
    const storm = recentReconnects.length >= 5;

    const safeStart = () => {
        replacedTimer = null;
        reconnectPending = false;
        // clientstart() is async. A synchronous try/catch does not catch a
        // rejected reconnect Promise, which previously left the process alive
        // with no working socket. Keep the existing single-flight behavior,
        // but retry failed starts instead of silently dying.
        let start;
        try {
            start = clientstart();
        } catch (err) {
            console.log('❌ Reconnect failed:', err.message);
            start = Promise.reject(err);
        }
        Promise.resolve(start).catch(err => {
            console.log('❌ Reconnect failed:', err?.message || err);
            if (reconnectPending) return;
            reconnectPending = true;
            replacedTimer = setTimeout(() => {
                replacedTimer = null;
                reconnectPending = false;
                safeStart();
            }, 10000);
        });
    };

    if (reason === DisconnectReason.connectionReplaced) {
        const base = REPLACED_BACKOFF_MS[Math.min(replacedRetry, REPLACED_BACKOFF_MS.length - 1)];
        const delay = storm ? 60000 : base;
        replacedRetry++;
        console.log(`⚠️ Connection replaced by another linked session — reconnecting in ${delay / 1000}s (attempt ${replacedRetry}).`);
        replacedTimer = setTimeout(safeStart, delay);
        reconnectPending = true;
        return;
    }

    // badSession / anything else the entry point refuses to reconnect for.
    const malformedCrypto = /reading ['\"]public['\"]/i.test(errorMsg);
    console.log(`❌ Bad session. ${malformedCrypto ? 'Rebuilding derived crypto keys' : 'Cleaning stale app-state keys'}…`);
    cleanAppStateFiles({ rebuildDerivedKeys: malformedCrypto });
    const delay = storm ? 60000 : 5000;
    console.log(`♻️  Reconnecting in ${delay / 1000}s…`);
    replacedTimer = setTimeout(safeStart, delay);
    reconnectPending = true;
};

module.exports = {
    createSocket,
    getAuthState,
    decodeSession,
    encodeSession,
    hasLocalSession,
    clearSession,
    konek,
    SESSION_PATH
};
            
