'use strict';

// Send a sticker with embedded audio.
// The fork builds the sticker audio message, but it relies on the optional
// audio-decode package to fill audioMessage.waveform. That package is not
// installed, so the audio message went out without a waveform and WhatsApp
// clients showed it as unplayable. This helper builds the waveform with
// ffmpeg, attaches it to the sticker audio message, and relays the message.
// It falls back to the normal sendMessage payload when relay is unavailable.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function decodeDataUri(value) {
    if (typeof value !== 'string') return null;
    const match = value.match(/^data:audio\/[\w.+-]+(?:;[^,]*)?;base64,([\s\S]+)$/i);
    if (!match) return null;
    return Buffer.from(match[1], 'base64');
}

function audioToBuffer(audio) {
    if (!audio) return null;
    if (Buffer.isBuffer(audio)) return audio;
    if (audio instanceof Uint8Array) return Buffer.from(audio);
    if (typeof audio === 'string') {
        const data = decodeDataUri(audio);
        if (data) return data;
        if (/^https?:\/\//i.test(audio)) return null;
        try {
            if (fs.existsSync(audio)) return fs.readFileSync(audio);
        } catch {}
        return null;
    }
    if (typeof audio === 'object') {
        if (audio.type === 'Buffer' && Array.isArray(audio.data)) return Buffer.from(audio.data);
        if (Buffer.isBuffer(audio.buffer)) return audio.buffer;
        if (Buffer.isBuffer(audio.data)) return audio.data;
        if (typeof audio.url === 'string') return audioToBuffer(audio.url);
        if (typeof audio.data === 'string') return audioToBuffer(audio.data);
    }
    return null;
}

async function resolveAudioBuffer(audio) {
    const direct = audioToBuffer(audio);
    if (direct?.length) return direct;
    const url = typeof audio === 'string' ? audio : audio?.url;
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        try {
            const response = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (!response.ok) return null;
            const buffer = Buffer.from(await response.arrayBuffer());
            return buffer.length ? buffer : null;
        } catch {
            return null;
        }
    }
    return null;
}

// Build a 64-bar waveform array (0..100) from any audio ffmpeg can decode.
async function buildWaveform(audio) {
    const buffer = await resolveAudioBuffer(audio);
    if (!buffer?.length) return null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-waveform-'));
    const isOgg = buffer.subarray(0, 4).toString('ascii') === 'OggS';
    const inputPath = path.join(dir, isOgg ? 'audio.ogg' : 'audio.bin');
    try {
        fs.writeFileSync(inputPath, buffer);
        const { stdout } = await execFileAsync('ffmpeg', [
            '-hide_banner', '-loglevel', 'error', '-y',
            '-i', inputPath,
            '-vn', '-sn', '-dn', '-map', '0:a:0',
            '-ac', '1', '-ar', '8000', '-f', 's16le', '-'
        ], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 30000 });
        const pcm = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '');
        const total = Math.floor(pcm.length / 2);
        if (!total) return null;
        const samples = 64;
        const block = Math.max(1, Math.floor(total / samples));
        const values = [];
        let max = 0;
        for (let i = 0; i < samples; i += 1) {
            const start = i * block;
            const end = Math.min(total, start + block);
            if (start >= end) {
                values.push(0);
                continue;
            }
            let sum = 0;
            for (let j = start; j < end; j += 1) {
                sum += Math.abs(pcm.readInt16LE(j * 2));
            }
            const avg = sum / (end - start);
            values.push(avg);
            if (avg > max) max = avg;
        }
        if (!(max > 0)) return null;
        return new Uint8Array(values.map(value => Math.min(100, Math.round((100 * value) / max))));
    } catch {
        return null;
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

function buildFallbackPayload({ sticker, audio, isAnimated, mimetype }) {
    return {
        sticker,
        ...(audio ? { stickerAudio: audio } : {}),
        ...(isAnimated !== undefined ? { isAnimated: Boolean(isAnimated) } : {}),
        ...(mimetype ? { mimetype } : {}),
    };
}

async function sendStickerAudio(sock, jid, options = {}) {
    const { sticker, audio, isAnimated, quoted, mimetype } = options;
    if (!jid) throw new Error('Sticker target JID is required.');
    if (sticker == null) throw new Error('Sticker data is required.');
    const quotedOptions = quoted ? { quoted } : undefined;

    const fallback = () => {
        if (typeof sock?.sendMessage !== 'function') throw new Error('This build cannot send stickers.');
        return sock.sendMessage(jid, buildFallbackPayload({ sticker, audio, isAnimated, mimetype }), quotedOptions);
    };

    if (!audio) return fallback();
    if (typeof sock?.relayMessage !== 'function' || typeof sock?.waUploadToServer !== 'function') {
        return fallback();
    }

    try {
        const plogme = require('gitplog');
        const generateWAMessageContent = plogme?.generateWAMessageContent;
        const generateWAMessageFromContent = plogme?.generateWAMessageFromContent;
        if (typeof generateWAMessageContent !== 'function') throw new Error('generateWAMessageContent is unavailable.');

        const waveform = await buildWaveform(audio);
        const content = await generateWAMessageContent({
            sticker,
            stickerAudio: audio,
            ...(isAnimated !== undefined ? { isAnimated: Boolean(isAnimated) } : {}),
            ...(mimetype ? { mimetype } : {}),
        }, {
            logger: sock.logger,
            upload: sock.waUploadToServer,
            ...(sock.mediaCache ? { mediaCache: sock.mediaCache } : {}),
        });

        const stickerMessage = content?.stickerMessage;
        if (!stickerMessage) throw new Error('Sticker upload did not return a sticker message.');
        const audioMessage = stickerMessage.audioMessage;
        if (!audioMessage) throw new Error('Sticker audio was not attached.');
        if (waveform) audioMessage.waveform = waveform;

        const wrapped = typeof generateWAMessageFromContent === 'function'
            ? generateWAMessageFromContent(jid, content, {
                userJid: sock.user?.id,
                ...(quoted ? { quoted } : {}),
            })
            : { key: {}, message: content };
        await sock.relayMessage(jid, wrapped?.message || content, {
            ...(wrapped?.key?.id ? { messageId: wrapped.key.id } : {}),
        });
        return wrapped;
    } catch (error) {
        console.warn('[STICKER AUDIO FALLBACK]', error?.message || error);
        return fallback();
    }
}

module.exports = {
    sendStickerAudio,
    buildWaveform,
    audioToBuffer,
    resolveAudioBuffer,
    buildFallbackPayload,
};
