'use strict';

const { EventEmitter } = require('node:events');
const { attachTinyAsr, handleVoiceTurn } = require('./cody-voip-asr');

const asBoolean = (value, fallback = false) => {
    if (value === undefined || value === null || value === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
};

const enabled = () => asBoolean(process.env.CODY_JARVIS_VOIP_ENABLED, false);
const autoAnswer = () => asBoolean(process.env.CODY_JARVIS_VOIP_AUTO_ANSWER, true);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class CodyJarvisCallBridge extends EventEmitter {
    constructor(voip, call) {
        super();
        this.voip = voip;
        this.call = call;
        this.callId = String(call?.callId || '');
        this.state = call?.state;
        this.queue = [];
        this.queuedSamples = 0;
        this.offset = 0;
        this.stopped = false;
        this.pumpTimer = setInterval(() => this.#pump(), 20);
        this.pumpTimer.unref?.();
    }

    writeAudio(data) {
        if (this.stopped || !data) return;
        const samples = data instanceof Float32Array
            ? data
            : new Float32Array(data.buffer, data.byteOffset || 0, Math.floor(data.byteLength / 4));
        if (!samples.length) return;
        const maxSamples = 16000 * 20;
        if (this.queuedSamples + samples.length > maxSamples) {
            console.error('[CODY JARVIS VOIP] Playback queue exceeded 20 seconds; dropping response audio.');
            return;
        }
        this.queue.push(samples);
        this.queuedSamples += samples.length;
    }

    #pump() {
        if (this.stopped || !this.queue.length) return;
        try {
            const bufferedMs = Number(this.voip?.coordinator?.getLiveBufferMs?.(this.callId) || 0);
            if (bufferedMs >= 180) return;
            const head = this.queue[0];
            const remaining = head.length - this.offset;
            const room = Math.max(320, Math.floor((180 - bufferedMs) * 16));
            const take = Math.min(320, remaining, room);
            if (take <= 0) return;
            const frame = head.subarray(this.offset, this.offset + take);
            this.voip.coordinator.feedLiveAudio(this.callId, frame);
            this.offset += take;
            this.queuedSamples -= take;
            if (this.offset >= head.length) {
                this.queue.shift();
                this.offset = 0;
            }
        } catch (error) {
            console.error('[CODY JARVIS VOIP] Playback frame failed:', error.message);
        }
    }

    stop(reason = 'ended') {
        if (this.stopped) return;
        this.stopped = true;
        clearInterval(this.pumpTimer);
        this.queue = [];
        this.queuedSamples = 0;
        this.emit('ended', reason);
        this.removeAllListeners();
    }
}

let lifecycleSocket = null;
let lifecycleVoip = null;
let stopCurrent = null;
const activeCalls = new Map();

async function answerCodyJarvisCall(voip, incoming) {
    const callId = String(incoming?.callId || '');
    if (!callId || incoming?.isVideo || !incoming?.canAccept) return null;
    if (activeCalls.size) {
        await voip.rejectCall(callId).catch(() => {});
        return null;
    }

    const call = await voip.acceptCall(callId);
    const bridge = new CodyJarvisCallBridge(voip, call);
    activeCalls.set(callId, bridge);
    globalThis.__codyJarvisActiveVoipCall = call;

    const onInboundAudio = (receivedCall, pcm) => {
        if (String(receivedCall?.callId || '') !== callId || bridge.stopped || !pcm?.length) return;
        bridge.emit('audio', pcm);
    };
    voip.on('call_inbound_audio', onInboundAudio);

    const cleanup = reason => {
        voip.off?.('call_inbound_audio', onInboundAudio);
        activeCalls.delete(callId);
        bridge.stop(reason);
        if (globalThis.__codyJarvisActiveVoipCall === call) globalThis.__codyJarvisActiveVoipCall = null;
    };
    call.once?.('ended', cleanup);

    void attachTinyAsr(bridge, {
        onPartial: text => console.log('[CODY JARVIS VOIP] Partial:', text),
        onTranscript: text => {
            console.log('[CODY JARVIS VOIP] Caller:', text);
            if (asBoolean(process.env.CODY_VOIP_VOICE_RESPONSES, false)) {
                void handleVoiceTurn(bridge, text).catch(error =>
                    console.error('[CODY JARVIS VOIP] Voice response failed:', error.message));
            }
        }
    }).catch(error => console.error('[CODY JARVIS VOIP] TinyASR failed:', error.message));

    console.log('[CODY JARVIS VOIP] Accept request sent:', callId);
    return bridge;
}

async function startCodyJarvisVoipForSocket(sock) {
    if (!enabled() || !sock || lifecycleSocket === sock) return null;
    if (!sock.authState?.creds?.me || !sock.ws) {
        console.warn('[CODY JARVIS VOIP] Existing CODY socket is not ready.');
        return null;
    }
    lifecycleSocket = sock;
    try {
        const { Voip } = await import('@flexisystems/baileys');
        if (typeof Voip !== 'function') throw new Error('Flexi-Baileys does not export Voip.');
        const voip = new Voip(sock, { maxConcurrentCalls: 1, voipLogLevel: 'warn' });
        await voip.listen();
        lifecycleVoip = voip;

        const onIncoming = incoming => {
            globalThis.__codyJarvisPendingVoipCall = incoming;
            console.log('[CODY JARVIS VOIP] Incoming call:', incoming?.callId, incoming?.peerJid);
            if (autoAnswer()) {
                void answerCodyJarvisCall(voip, incoming).catch(error =>
                    console.error('[CODY JARVIS VOIP] Answer failed:', error.message));
            }
        };
        const onEnded = call => {
            const bridge = activeCalls.get(String(call?.callId || ''));
            bridge?.stop(call?.stateData?.endReason || 'ended');
        };
        voip.on('call_incoming', onIncoming);
        voip.on('call_ended', onEnded);

        stopCurrent = async () => {
            voip.off?.('call_incoming', onIncoming);
            voip.off?.('call_ended', onEnded);
            for (const bridge of activeCalls.values()) bridge.stop('shutdown');
            activeCalls.clear();
            try { await voip.disconnect?.(); } catch (error) {
                console.warn('[CODY JARVIS VOIP] Disconnect failed:', error.message);
            }
            if (lifecycleVoip === voip) lifecycleVoip = null;
            if (lifecycleSocket === sock) lifecycleSocket = null;
            stopCurrent = null;
        };
        globalThis.__codyJarvisVoip = voip;
        console.log('[CODY JARVIS VOIP] Independent Flexi call engine attached to the existing CODY socket. Auto-answer:', autoAnswer());
        return voip;
    } catch (error) {
        lifecycleSocket = null;
        lifecycleVoip = null;
        console.error('[CODY JARVIS VOIP] Startup failed:', error.message);
        return null;
    }
}

function installCodyJarvisVoipLifecycle(sock) {
    if (!enabled() || !sock?.ev?.on) return () => {};
    const onUpdate = update => {
        if (update?.connection === 'open') void startCodyJarvisVoipForSocket(sock);
        else if (update?.connection === 'close' && lifecycleSocket === sock) void stopCurrent?.();
    };
    sock.ev.on('connection.update', onUpdate);
    if (sock.user) void startCodyJarvisVoipForSocket(sock);
    return () => {
        sock.ev.off?.('connection.update', onUpdate);
        void stopCurrent?.();
    };
}

module.exports = {
    asBoolean,
    enabled,
    autoAnswer,
    startCodyJarvisVoipForSocket,
    installCodyJarvisVoipLifecycle,
    answerCodyJarvisCall
};
