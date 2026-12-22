'use strict';

const path = require('node:path');
const { attachTinyAsr, handleVoiceTurn } = require('./cody-voip-asr');

const asBoolean = (value, fallback = false) => {
    if (value === undefined || value === null || value === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
};

const enabled = () => asBoolean(process.env.CODY_VOIP_ENABLED, false);
const autoAnswer = () => asBoolean(process.env.CODY_VOIP_AUTO_ANSWER, false);
const resourcesPath = () => path.resolve(process.env.PLOGME_VOIP_RESOURCES || 'call-resources');
const resourceUrls = () => ({
    wasmUrl: process.env.CODY_VOIP_WASM_URL || 'https://raw.githubusercontent.com/SheIITear/baileys-caller/main/assets/wasm/whatsapp.wasm',
    workerUrl: process.env.CODY_VOIP_WORKER_URL || 'https://raw.githubusercontent.com/SheIITear/baileys-caller/main/assets/wasm/worker-modules.js',
    loaderUrl: process.env.CODY_VOIP_LOADER_URL || 'https://raw.githubusercontent.com/SheIITear/baileys-caller/main/assets/wasm/loader.js'
});
const greetingText = () => process.env.CODY_VOIP_GREETING || 'Hello, this is Cody AI. Please speak after the tone.';
const geminiLiveEnabled = () => asBoolean(process.env.CODY_GEMINI_LIVE_ENABLED, false);

let lifecycleSocket = null;
let stopCurrent = null;

async function answerIncomingWithGreeting(transport, info) {
    if (info?.isVideo) throw new Error('The first CODY smoke test supports incoming audio calls only.');
    const { synthesizeLunaSpeech } = require('./luna-tts');
    const generated = await synthesizeLunaSpeech(greetingText(), { prefix: `cody-call-${info.callId}` });
    try {
        const call = await transport.answerIncomingCall(info.callId, {
            audioSource: generated.path,
            durationMs: 120000
        });
        globalThis.__codyPendingVoipCall = null;
        globalThis.__codyActiveVoipCall = call;
        let mediaConnected = false;
        const connectionTimer = setTimeout(() => {
            if (!mediaConnected) {
                console.error('[CODY VoIP] Accept request was sent, but media did not connect within 15 seconds. state=' + String(call.state));
            }
        }, 15000);
        connectionTimer.unref?.();
        call.once?.('connected', () => {
            mediaConnected = true;
            clearTimeout(connectionTimer);
            console.log('[CODY VoIP] Call media connected:', info.callId);
        });
        if (Number(call.state) === 6) {
            mediaConnected = true;
            clearTimeout(connectionTimer);
            console.log('[CODY VoIP] Call media was already connected:', info.callId);
        }
        call.once?.('ended', reason => {
            clearTimeout(connectionTimer);
            generated.cleanup();
            if (globalThis.__codyActiveVoipCall === call) globalThis.__codyActiveVoipCall = null;
            console.log('[CODY VoIP] Call ended:', info.callId, 'reason=' + String(reason || 'unknown'));
        });
        console.log('[CODY VoIP] Accept request sent; waiting for call media:', info.callId);
        if (geminiLiveEnabled()) {
            try {
                const { attachGeminiLive } = require('./cody-gemini-live');
                await attachGeminiLive(call, { onTranscript: text => console.log('[CODY GEMINI LIVE] Caller:', text) });
                console.log('[CODY GEMINI LIVE] Experimental live voice bridge attached:', info.callId);
                return call;
            } catch (error) {
                console.error('[CODY GEMINI LIVE] Bridge startup failed; falling back to configured ASR/TTS:', error.message);
            }
        }
        let responseQueue = Promise.resolve();
        void attachTinyAsr(call, {
            onPartial: text => console.log('[CODY VOIP] Partial:', text),
            onTranscript: text => {
                responseQueue = responseQueue
                    .then(() => handleVoiceTurn(call, text))
                    .catch(error => console.error('[CODY VOIP] Voice response failed:', error.message));
            }
        }).catch(error => {
            console.error('[CODY VOIP] TinyASR disabled for this call:', error.message);
        });
        return call;
    } catch (error) {
        generated.cleanup();
        throw error;
    }
}

async function answerPendingCall() {
    const transport = globalThis.__codyVoipTransport;
    const info = globalThis.__codyPendingVoipCall;
    if (!transport) throw new Error('CODY VOIP transport is not connected.');
    if (!info) throw new Error('No incoming CODY VOIP call is pending.');
    return answerIncomingWithGreeting(transport, info);
}

async function startForSocket(sock) {
    if (!enabled() || !sock || lifecycleSocket === sock) return null;
    if (!sock.authState?.creds?.me || !sock.ws) {
        console.warn('[CODY VoIP] Cannot attach: the supplied socket is not connected.');
        return null;
    }
    lifecycleSocket = sock;

    const resources = resourcesPath();

    try {
        const [{ VoipClient }, { PlogmeTransport }] = await Promise.all([
            import('gitplog'),
            import('voip-plogme')
        ]);
        const client = new VoipClient({
            sock,
            resourcesPath: resources,
            autoFetchResources: true,
            resourceUrls: resourceUrls()
        });
        const transport = new PlogmeTransport({ client });

        transport.on('incomingCall', info => {
            globalThis.__codyPendingVoipCall = info;
            console.log('[CODY VoIP] Incoming call captured:', info.callId, info.peerJid, 'video=' + info.isVideo);
            if (autoAnswer()) {
                void answerIncomingWithGreeting(transport, info).catch(error => {
                    console.error('[CODY VoIP] Automatic answer failed:', error.message);
                    try { transport.rejectIncomingCall(info.callId); } catch {}
                });
            }
        });
        transport.on('videoError', details => {
            console.error('[CODY VoIP] Video error:', details?.error?.message || details);
        });
        transport.on('recordingError', details => {
            console.error('[CODY VoIP] Recording error:', details?.error?.message || details);
        });

        await transport.connect();
        globalThis.__codyVoipClient = client;
        globalThis.__codyVoipTransport = transport;
        globalThis.__codyVoipSocket = sock;
        globalThis.__codyAnswerVoipCall = answerPendingCall;

        console.log('[CODY VoIP] Listener attached; automatic answering:', autoAnswer() ? 'enabled' : 'disabled');

        let stopped = false;
        stopCurrent = async () => {
            if (stopped) return;
            stopped = true;
            try { await transport.disconnect(); } catch (error) {
                console.warn('[CODY VoIP] Listener cleanup failed:', error.message);
            }
            if (globalThis.__codyVoipClient === client) globalThis.__codyVoipClient = null;
            if (globalThis.__codyVoipTransport === transport) globalThis.__codyVoipTransport = null;
            if (globalThis.__codyVoipSocket === sock) globalThis.__codyVoipSocket = null;
            if (globalThis.__codyAnswerVoipCall === answerPendingCall) globalThis.__codyAnswerVoipCall = null;
            if (globalThis.__codyPendingVoipCall?.callId) globalThis.__codyPendingVoipCall = null;
            if (globalThis.__codyActiveVoipCall) globalThis.__codyActiveVoipCall = null;
            if (lifecycleSocket === sock) lifecycleSocket = null;
            if (stopCurrent) stopCurrent = null;
        };
        return { client, transport, stop: stopCurrent };
    } catch (error) {
        lifecycleSocket = null;
        console.error('[CODY VoIP] Listener startup failed:', error.message);
        return null;
    }
}

function installCodyVoipLifecycle(sock) {
    if (!enabled() || !sock?.ev?.on) return () => {};

    const onUpdate = update => {
        if (update?.connection === 'open') {
            void startForSocket(sock);
        } else if (update?.connection === 'close' && lifecycleSocket === sock) {
            void stopCurrent?.();
        }
    };
    sock.ev.on('connection.update', onUpdate);

    // A socket may already be open when this hook is installed in tests or
    // custom startup paths.
    if (sock.user) void startForSocket(sock);

    return () => {
        sock.ev.off?.('connection.update', onUpdate);
        void stopCurrent?.();
    };
}

module.exports = {
    asBoolean,
    enabled,
    autoAnswer,
    geminiLiveEnabled,
    resourcesPath,
    resourceUrls,
    startForSocket,
    installCodyVoipLifecycle,
    answerPendingCall
};
