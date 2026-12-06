'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

let adapterPromise = null;

const asBoolean = (value, fallback = false) => {
    if (value === undefined || value === null || value === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
};

const asrEnabled = () => asBoolean(process.env.CODY_VOIP_ASR_ENABLED, false);
const responseEnabled = () => asBoolean(process.env.CODY_VOIP_VOICE_RESPONSES, false);

const tinyAsrProjectRoot = () => path.resolve(__dirname, '../..');

function resolveTinyAsrPath(value, fallback) {
    const configured = String(value || fallback);
    const candidates = path.isAbsolute(configured)
        ? [configured]
        : [
            path.resolve(process.cwd(), configured),
            path.resolve(tinyAsrProjectRoot(), configured),
            path.resolve(__dirname, configured)
        ];
    return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0];
}

function modelPaths() {
    return {
        wasmPath: resolveTinyAsrPath(process.env.CODY_TINYASR_WASM, 'models/tinyasr/tinyasr.wasm'),
        modelPath: resolveTinyAsrPath(process.env.CODY_TINYASR_MODEL, 'models/tinyasr/model.tzf.gz'),
        vadPath: resolveTinyAsrPath(process.env.CODY_TINYASR_VAD, 'models/tinyasr/vad.onnx.gz')
    };
}

async function loadTinyAsrAdapter() {
    if (!adapterPromise) {
        adapterPromise = (async () => {
            const paths = modelPaths();
            for (const [name, value] of Object.entries(paths)) {
                if (!value) throw new Error(`${name} is not configured.`);
                if (!fs.existsSync(value)) throw new Error(`${name} does not exist: ${value}`);
            }
            const { createTinyAsrWasmAdapter } = await import('voip-tinyasr');
            return createTinyAsrWasmAdapter({
                ...paths,
                languages: process.env.CODY_TINYASR_LANGUAGES || 'en',
                startLanguage: process.env.CODY_TINYASR_LANGUAGE || 'en',
                beam: Number(process.env.CODY_TINYASR_BEAM || 1),
                sampleRate: 16000,
                channels: 1
            });
        })().catch(error => {
            adapterPromise = null;
            throw error;
        });
    }
    return adapterPromise;
}

function resolveResponseHandler() {
    if (typeof globalThis.__codyGenerateVoipResponse === 'function') {
        return globalThis.__codyGenerateVoipResponse;
    }
    try {
        const { askAI } = require('../../src/Commands/Core/plogme');
        return typeof askAI === 'function' ? askAI : null;
    } catch {
        return null;
    }
}

async function playPcmFile(call, filePath) {
    const executable = process.env.PLOGME_FFMPEG_PATH || 'ffmpeg';
    const sampleRate = 16000;
    const frameSamples = Math.floor(sampleRate * 0.02);
    const child = spawn(executable, [
        '-hide_banner', '-loglevel', 'error', '-i', filePath,
        '-f', 'f32le', '-ac', '1', '-ar', String(sampleRate), 'pipe:1'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stderr = '';
    let pending = Buffer.alloc(0);

    child.stderr.on('data', chunk => {
        stderr += chunk.toString();
    });

    const exitPromise = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', code => {
            code === 0
                ? resolve()
                : reject(new Error(stderr || `FFmpeg exited with code ${code}`));
        });
    });

    try {
        for await (const chunk of child.stdout) {
            pending = Buffer.concat([pending, chunk]);
            while (true) {
                const completeBytes = pending.length - (pending.length % Float32Array.BYTES_PER_ELEMENT);
                if (completeBytes <= 0) break;
                const frameBytes = Math.min(completeBytes, frameSamples * Float32Array.BYTES_PER_ELEMENT);
                call.writeAudio(pending.subarray(0, frameBytes));
                pending = pending.subarray(frameBytes);
                // JARVIS/Flexi’s adapter deliberately feeds 20 ms frames at
                // real time. Bursting FFmpeg output into the WhatsApp engine
                // can overflow its capture buffer and make speech disappear.
                await new Promise(resolve => setTimeout(resolve, 20));
            }
        }
        const remainingBytes = pending.length - (pending.length % Float32Array.BYTES_PER_ELEMENT);
        if (remainingBytes > 0) {
            call.writeAudio(pending.subarray(0, remainingBytes));
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        await exitPromise;
    } finally {
        if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
        }
    }
}

function attachTinyAsr(call, { onTranscript, onPartial } = {}) {
    if (!asrEnabled()) return Promise.resolve(null);

    return loadTinyAsrAdapter().then(async adapter => {
        const { PcmNormalizer } = await import('voip-core');
        const inputSampleRate = Number(process.env.CODY_VOIP_INPUT_SAMPLE_RATE || 16000);
        const inputChannels = Number(process.env.CODY_VOIP_INPUT_CHANNELS || 1);
        const normalizer = new PcmNormalizer({
            inputSampleRate,
            inputChannels,
            outputSampleRate: 16000,
            outputChannels: 1
        });
        const session = adapter.start({
            sampleRate: 16000,
            channels: 1,
            language: process.env.CODY_TINYASR_LANGUAGE || 'en'
        });
        let lastFinal = '';
        let lastFinalAt = 0;
        let ended = false;

        const handleFinal = event => {
            const text = String(event?.text || '').trim();
            if (!text) return;
            const now = Date.now();
            if (text === lastFinal && now - lastFinalAt < 1200) return;
            lastFinal = text;
            lastFinalAt = now;
            console.log('[CODY VOIP] Caller:', text);
            try { onTranscript?.(text, event); } catch (error) {
                console.error('[CODY VOIP] Transcript handler failed:', error.message);
            }
        };

        session.on('partial', event => {
            const text = String(event?.text || '').trim();
            if (text) onPartial?.(text, event);
        });
        session.on('commit', handleFinal);
        session.on('turnEnd', handleFinal);

        call.on('audio', pcm => {
            if (ended) return;
            try {
                const normalized = normalizer.push(pcm);
                if (normalized.length) session.push(normalized);
            } catch (error) {
                console.error('[CODY VOIP] ASR audio error:', error.message);
            }
        });

        call.once('ended', () => {
            ended = true;
            try {
                const tail = normalizer.flush();
                if (tail.length) session.push(tail);
                session.finish();
            } catch (error) {
                console.warn('[CODY VOIP] ASR finalization failed:', error.message);
            } finally {
                session.stop();
            }
        });

        return session;
    });
}

async function handleVoiceTurn(call, transcript) {
    const handler = resolveResponseHandler();
    if (!responseEnabled() || !handler) return null;
    const answer = await handler(transcript);
    if (!answer) return null;
    const { synthesizeLunaSpeech } = require('./luna-tts');
    const generated = await synthesizeLunaSpeech(answer, { prefix: 'cody-call-response' });
    try {
        await playPcmFile(call, generated.path);
    } finally {
        generated.cleanup();
    }
    return answer;
}

module.exports = {
    asrEnabled,
    responseEnabled,
    modelPaths,
    loadTinyAsrAdapter,
    attachTinyAsr,
    playPcmFile,
    handleVoiceTurn
};
