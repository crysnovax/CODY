'use strict';

const WebSocket = require('ws');

function float32ToPcm16Base64(samples) {
    const buffer = Buffer.alloc(samples.length * 2);
    for (let i = 0; i < samples.length; i++) { const value = Math.max(-1, Math.min(1, Number(samples[i]) || 0)); buffer.writeInt16LE(value < 0 ? Math.round(value * 32768) : Math.round(value * 32767), i * 2); }
    return buffer.toString('base64');
}
function pcm16Base64ToFloat32(value) {
    const data = Buffer.from(String(value), 'base64'); const out = Buffer.alloc(data.length - data.length % 2); data.copy(out, 0, 0, out.length); const samples = new Float32Array(out.length / 2); for (let i = 0; i < samples.length; i++) samples[i] = out.readInt16LE(i * 2) / 32768; return samples;
}
function resample(input, from = 24000, to = 16000) { if (!input.length || from === to) return input; const output = new Float32Array(Math.max(1, Math.floor(input.length * to / from))); const ratio = from / to; for (let i = 0; i < output.length; i++) { const p = i * ratio; const left = Math.floor(p); const right = Math.min(left + 1, input.length - 1); output[i] = input[left] * (1 - p + left) + input[right] * (p - left); } return output; }
function voiceUrl() { const configured = String(process.env.CODY_GEMINI_LIVE_URL || process.env.AI_VOICE_URL || '').trim(); if (!configured) throw new Error('CODY_GEMINI_LIVE_URL or AI_VOICE_URL is required.'); return configured.replace(/^http/i, 'ws').replace(/\/$/, ''); }

async function attachGeminiLive(call, { onTranscript } = {}) {
    if (!call || typeof call.on !== 'function' || typeof call.writeAudio !== 'function') throw new Error('A compatible active audio call is required.');
    const apiKey = String(process.env.CODY_GEMINI_LIVE_API_KEY || process.env.AI_API_KEY || '').trim(); if (!apiKey) throw new Error('CODY_GEMINI_LIVE_API_KEY or AI_API_KEY is not configured.');
    const gateway = new WebSocket(voiceUrl(), { headers: { 'x-api-key': apiKey }, handshakeTimeout: 20000, maxPayload: 1024 * 1024 });
    await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Gemini Live gateway connection timed out.')), 25000); gateway.once('open', () => { clearTimeout(timer); resolve(); }); gateway.once('error', error => { clearTimeout(timer); reject(error); }); });
    const send = message => { if (gateway.readyState === WebSocket.OPEN) gateway.send(JSON.stringify(message)); };
    send({ type: 'start', model: process.env.CODY_GEMINI_LIVE_MODEL || 'gemini-live', inputMimeType: 'audio/pcm;rate=16000', outputMimeType: 'audio/pcm;rate=24000' });
    const onAudio = pcm => { if (pcm?.length) send({ type: 'audio', data: float32ToPcm16Base64(pcm), mimeType: 'audio/pcm;rate=16000' }); };
    call.on('audio', onAudio);
    gateway.on('message', raw => { let message; try { message = JSON.parse(raw.toString()); } catch { return; } if (message.type === 'audio' && message.data) call.writeAudio(resample(pcm16Base64ToFloat32(message.data))); if (message.type === 'caller_transcript' && message.text) onTranscript?.(String(message.text)); });
    const cleanup = () => { call.off?.('audio', onAudio); try { gateway.close(); } catch {} };
    call.once?.('ended', cleanup); gateway.once('close', cleanup);
    return { gateway, close: cleanup };
}

module.exports = { attachGeminiLive, float32ToPcm16Base64, pcm16Base64ToFloat32, resample };
