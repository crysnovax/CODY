'use strict'

const fs = require('fs')
const path = require('path')
const util = require('util')
const { execFile } = require('child_process')
const sharp = require('sharp')
const execFileAsync = util.promisify(execFile)

const TEMP_DIR = path.join(__dirname, '../../temp')
const DEFAULT_FRAME_RATE = 15

function unwrapMessage(target) {
    let current = target?.message || target?.msg || target?.fakeObj?.message || target || {}
    for (let depth = 0; depth < 4; depth += 1) {
        const inner = current.viewOnceMessage?.message
            || current.viewOnceMessageV2?.message
            || current.ephemeralMessage?.message
            || current.documentWithCaptionMessage?.message
        if (!inner) break
        current = inner
    }
    return current
}

function findStickerAudio(target) {
    const message = unwrapMessage(target)
    const wrappers = [target, target?.msg, target?.message, target?.fakeObj?.message, message]
    for (const wrapper of wrappers) {
        if (!wrapper || typeof wrapper !== 'object') continue
        if (wrapper.stickerAudio) return { kind: 'attachment', value: wrapper.stickerAudio }
        if (wrapper.stickerMessage?.stickerAudio) return { kind: 'attachment', value: wrapper.stickerMessage.stickerAudio }
        if (wrapper.stickerMessage?.audio) return { kind: 'attachment', value: wrapper.stickerMessage.audio }
        if (wrapper.stickerMessage?.audioMessage) return { kind: 'message', value: wrapper.stickerMessage.audioMessage }
    }

    const associatedMessages = [
        target?.associatedChildMessage,
        target?.message?.associatedChildMessage,
        target?.msg?.associatedChildMessage,
        target?.fakeObj?.message?.associatedChildMessage,
        message?.associatedChildMessage,
        target?.stickerMessage?.associatedChildMessage,
        target?.fakeObj?.message?.stickerMessage?.associatedChildMessage,
        message?.stickerMessage?.associatedChildMessage
    ]
    for (const associated of associatedMessages) {
        const audioMessage = associated?.message?.audioMessage || associated?.audioMessage
        if (audioMessage) return { kind: 'message', value: audioMessage }
    }

    for (const wrapper of wrappers) {
        if (wrapper?.audioMessage) return { kind: 'message', value: wrapper.audioMessage }
    }

    // Fallback for audio stickers that nest the audio in a different envelope.
    const seen = new WeakSet();
    const search = (value, depth = 0) => {
        if (!value || typeof value !== 'object' || depth > 6 || seen.has(value)) return null;
        seen.add(value);
        if (value.stickerAudio) return { kind: 'attachment', value: value.stickerAudio };
        if (value.audioMessage) return { kind: 'message', value: value.audioMessage };
        if (value.stickerMessage?.audioMessage) return { kind: 'message', value: value.stickerMessage.audioMessage };
        if (value.stickerMessage?.stickerAudio) return { kind: 'attachment', value: value.stickerMessage.stickerAudio };
        if (value.stickerMessage?.audio) return { kind: 'attachment', value: value.stickerMessage.audio };
        for (const child of Object.values(value)) {
            const found = search(child, depth + 1);
            if (found) return found;
        }
        return null;
    };
    return search(target);
}

function decodeDataUri(value) {
    if (typeof value !== 'string') return null
    const match = value.match(/^data:audio\/[\w.+-]+;base64,([\s\S]+)$/i)
    if (!match) return null
    return Buffer.from(match[1], 'base64')
}

async function collectStream(stream) {
    const chunks = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    return Buffer.concat(chunks)
}

async function downloadAudioMessage(sock, audioMessage) {
    if (typeof audioMessage?.download === 'function') {
        const downloaded = Buffer.from(await audioMessage.download())
        if (downloaded.length) return downloaded
    }
    if (typeof sock?.downloadMediaMessage === 'function') {
        try {
            const downloaded = Buffer.from(await sock.downloadMediaMessage(audioMessage, 'buffer'))
            if (downloaded.length) return downloaded
        } catch {}
    }

    let downloadContentFromMessage
    try {
        ({ downloadContentFromMessage } = require('gitplog'))
    } catch {}
    if (typeof downloadContentFromMessage !== 'function') {
        try {
            ({ downloadContentFromMessage } = require('@whiskeysockets/baileys'))
        } catch {}
    }
    if (typeof downloadContentFromMessage !== 'function') {
        throw new Error('No WhatsApp audio downloader is available for this sticker')
    }
    return collectStream(await downloadContentFromMessage(audioMessage, 'audio'))
}

async function resolveAudioAttachment(value) {
    if (Buffer.isBuffer(value)) return value
    if (typeof value === 'string') {
        const data = decodeDataUri(value)
        if (data) return data
        if (/^https?:\/\//i.test(value)) {
            const response = await fetch(value, { headers: { 'User-Agent': 'Mozilla/5.0' } })
            if (!response.ok) throw new Error(`Could not download sticker audio (${response.status})`)
            return Buffer.from(await response.arrayBuffer())
        }
        return null
    }
    if (!value || typeof value !== 'object') return null
    if (Buffer.isBuffer(value.buffer)) return value.buffer
    if (Buffer.isBuffer(value.data)) return value.data
    if (value.type === 'Buffer' && Array.isArray(value.data)) return Buffer.from(value.data)
    if (typeof value.url === 'string') {
        const data = decodeDataUri(value.url)
        if (data) return data
        if (/^https?:\/\//i.test(value.url)) return resolveAudioAttachment(value.url)
    }
    if (typeof value.data === 'string') return resolveAudioAttachment(value.data)
    if (typeof value.download === 'function') {
        const downloaded = Buffer.from(await value.download())
        if (downloaded.length) return downloaded
    }
    return null
}

async function getStickerAudioBuffer(sock, target) {
    const source = findStickerAudio(target)
    if (!source) return null
    const audioBuffer = source.kind === 'message'
        ? await downloadAudioMessage(sock, source.value)
        : await resolveAudioAttachment(source.value)
    if (!audioBuffer?.length) throw new Error('Sticker audio was found but could not be downloaded')
    return audioBuffer
}

function getFrameRate(metadata) {
    const delay = Number(metadata.pageDelay || metadata.delay?.[0] || metadata.delay || 0)
    if (!Number.isFinite(delay) || delay <= 0) return DEFAULT_FRAME_RATE
    return Math.max(1, Math.min(30, Math.round(1000 / delay)))
}

async function saveStickerFrames(stickerBuffer, metadata, framesDir) {
    const pageCount = Math.max(1, Number(metadata.pages) || 1)
    const outputs = []
    for (let page = 0; page < pageCount; page += 1) {
        const output = path.join(framesDir, `frame_${String(page).padStart(4, '0')}.png`)
        outputs.push(sharp(stickerBuffer, { page })
            .resize(512, 512, { fit: 'cover', position: 'centre' })
            .png()
            .toFile(output))
    }
    await Promise.all(outputs)
}

async function makeVideoFromFrames({ framesDir, frameRate, audioPath, outputPath }) {
    const framePattern = path.join(framesDir, 'frame_%04d.png')
    const args = ['-y']

    if (audioPath) args.push('-stream_loop', '-1')
    args.push('-framerate', String(frameRate))
    args.push('-i', framePattern)
    if (audioPath) args.push('-i', audioPath)

    args.push('-map', '0:v:0')
    if (audioPath) args.push('-map', '1:a:0')
    args.push('-vf', 'format=yuv420p', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '23')
    if (audioPath) args.push('-c:a', 'aac', '-b:a', '128k', '-shortest')
    else args.push('-an')
    args.push('-movflags', '+faststart', outputPath)

    await execFileAsync('ffmpeg', args)
}

module.exports = {
    name: 'toimg',
    alias: ['toimage', 'tovid', 'tovideo', 'stickertoimg'],
    category: 'Media',
    desc: 'Convert a sticker to an image or video, preserving sticker audio',

    execute: async (sock, m, { reply }) => {
        const quoted = m?.quoted || m
        const message = unwrapMessage(quoted)
        const mimetype = quoted?.mimetype || quoted?.msg?.mimetype || message?.stickerMessage?.mimetype || ''
        const isSticker = Boolean(quoted?.isSticker || message?.stickerMessage || String(quoted?.mtype || '').toLowerCase().includes('sticker'))
        if (!/webp/i.test(mimetype) && !isSticker) return reply('⚉ Reply to a sticker')

        let workDir
        try {
            const stickerBuffer = await quoted.download()
            if (!stickerBuffer?.length) throw new Error('Could not download the sticker')
            const metadata = await sharp(stickerBuffer).metadata()
            const frameCount = Math.max(1, Number(metadata.pages) || 1)
            const audioBuffer = await getStickerAudioBuffer(sock, quoted)
            fs.mkdirSync(TEMP_DIR, { recursive: true })
            workDir = fs.mkdtempSync(path.join(TEMP_DIR, 'toimg-'))

            if (frameCount > 1 || audioBuffer) {
                const framesDir = path.join(workDir, 'frames')
                fs.mkdirSync(framesDir, { recursive: true })
                await saveStickerFrames(stickerBuffer, metadata, framesDir)
                const audioPath = audioBuffer ? path.join(workDir, 'sticker-audio.ogg') : null
                if (audioPath) fs.writeFileSync(audioPath, audioBuffer)
                const outputPath = path.join(workDir, 'sticker.mp4')
                await makeVideoFromFrames({
                    framesDir,
                    frameRate: getFrameRate(metadata),
                    audioPath,
                    outputPath
                })
                const video = fs.readFileSync(outputPath)
                await sock.sendMessage(m.chat, { video, mimetype: 'video/mp4' }, { quoted: m })
                return
            }

            const image = await sharp(stickerBuffer)
                .resize(512, 512, { fit: 'cover', position: 'centre' })
                .png()
                .toBuffer()
            await sock.sendMessage(m.chat, { image, mimetype: 'image/png' }, { quoted: m })
        } catch (error) {
            console.error('[TOIMG]', error)
            reply(`✘ Failed: ${error?.message || error}`)
        } finally {
            if (workDir) {
                try { fs.rmSync(workDir, { recursive: true, force: true }) } catch {}
            }
        }
    },

    findStickerAudio,
    getStickerAudioBuffer,
    makeVideoFromFrames
}
