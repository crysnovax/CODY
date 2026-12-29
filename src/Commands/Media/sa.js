'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { exec, execFile } = require('child_process')
const util = require('util')
const execAsync = util.promisify(exec)
const execFileAsync = util.promisify(execFile)
const { getMessageMedia, getAnyMessageMedia, downloadMessageMedia } = require('../../Utils/media-message')
const { sendStickerAudio } = require('../../Plugin/stickerAudio')
const MAX_STICKER_AUDIO_SECONDS = 14
const MAX_STICKER_BYTES = 500 * 1024

function isAnimatedWebp(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false
    if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') return false
    let offset = 12
    while (offset + 8 <= buffer.length) {
        const chunk = buffer.toString('ascii', offset, offset + 4)
        const size = buffer.readUInt32LE(offset + 4)
        if (chunk === 'VP8X' && offset + 8 < buffer.length && (buffer[offset + 8] & 0x02)) return true
        if (chunk === 'ANIM' || chunk === 'ANMF') return true
        offset += 8 + size + (size % 2)
    }
    return false
}

async function probeDurationSeconds(filePath) {
    try {
        const { stderr } = await execAsync(`ffmpeg -hide_banner -i "${filePath}"`)
        return parseFfmpegDuration(stderr)
    } catch (error) {
        return parseFfmpegDuration(error?.stderr)
    }
}

function parseFfmpegDuration(text) {
    const match = String(text || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
    if (!match) return 0
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

// Build an animated WebP that fits WhatsApp's animated sticker size limit.
// Lower fps/quality (and finally duration) until the output is small enough.
async function renderVideoSticker(inPath, webpPath, seconds) {
    const profiles = [
        { fps: 12, quality: 70, duration: seconds },
        { fps: 10, quality: 55, duration: seconds },
        { fps: 8, quality: 40, duration: seconds },
        { fps: 6, quality: 30, duration: seconds },
        { fps: 6, quality: 30, duration: Math.min(seconds, 8) },
        { fps: 5, quality: 25, duration: Math.min(seconds, 5) }
    ]
    let lastError
    for (const profile of profiles) {
        try { fs.unlinkSync(webpPath) } catch {}
        const duration = Math.max(0.1, profile.duration).toFixed(2)
        await execAsync(`ffmpeg -y -i "${inPath}" -t ${duration} -vf "fps=${profile.fps},scale=512:512:force_original_aspect_ratio=increase,crop=512:512:(iw-ow)/2:(ih-oh)/2,format=yuva420p" -c:v libwebp -lossless 0 -q:v ${profile.quality} -loop 0 -an -preset default -compression_level 6 "${webpPath}"`)
        const buffer = fs.readFileSync(webpPath)
        if (!isAnimatedWebp(buffer)) {
            lastError = new Error('Video conversion did not produce an animated WebP sticker')
            continue
        }
        if (buffer.length > MAX_STICKER_BYTES) {
            lastError = new Error(`Video sticker is too large (${(buffer.length / 1024).toFixed(0)} KB)`)
            continue
        }
        return { buffer, seconds: Number(duration) }
    }
    throw lastError || new Error('Could not create a video sticker')
}

// Drafts are intentionally scoped to the chat and sender so one user's add
// workflow cannot accidentally consume another user's sticker or audio.
const saudioDrafts = new Map()

function getInnerMessage(target, depth = 0) {
    if (!target || depth > 6) return {}
    const qmsg = target?.message || target?.msg || target?.fakeObj?.message || target || {}
    const wrapper = qmsg.viewOnceMessage?.message
        || qmsg.viewOnceMessageV2?.message
        || qmsg.viewOnceMessageV2Extension?.message
        || qmsg.ephemeralMessage?.message
        || qmsg.documentWithCaptionMessage?.message
    if (wrapper) return getInnerMessage({ message: wrapper }, depth + 1)
    return qmsg
}

function findInnerMedia(target, key, seen = new WeakSet()) {
    if (!target || typeof target !== 'object' || seen.has(target)) return null
    seen.add(target)
    if (target[key] && typeof target[key] === 'object') return target[key]
    for (const [name, child] of Object.entries(target)) {
        if (name === 'quotedMessage' || name === 'quoted' || name === 'contextInfo') continue
        if (child && typeof child === 'object') {
            const found = findInnerMedia(child, key, seen)
            if (found) return found
        }
    }
    return null
}

function mediaKind(target) {
    const inner = getInnerMessage(target)
    const type = String(target?.mtype || target?.type || target?.mimetype || '').toLowerCase()
    const resolved = getMessageMedia(target)
    const image = resolved?.kind === 'image' || Boolean(inner.imageMessage)
    const video = resolved?.kind === 'video' || Boolean(inner.videoMessage) || Boolean(inner.ptvMessage)
    const sticker = !image && !video && (Boolean(inner.stickerMessage) || Boolean(findInnerMedia(target, 'stickerMessage')) || type.includes('sticker'))
    const audio = !sticker && (Boolean(inner.audioMessage) || Boolean(findInnerMedia(target, 'audioMessage')) || type.includes('audio'))
    return { sticker, image, video, audio }
}

async function downloadTargetMedia(target) {
    if (!target) throw new Error('Reply to a video, sticker, or image')
    const descriptor = getAnyMessageMedia(target)
    if (descriptor) {
        const buffer = await downloadMessageMedia(null, target, descriptor)
        if (buffer?.length) return buffer
    }
    if (typeof target.download === 'function') {
        const buffer = await target.download()
        if (buffer?.length) return buffer
    }
    throw new Error('Could not download the replied media')
}

function tempName(prefix, stamp, extension) {
    return path.join(os.tmpdir(), `${prefix}-${stamp}.${extension}`)
}

async function hasAudioStream(filePath) {
    try {
        const { stdout } = await execFileAsync('ffprobe', [
            '-v', 'error', '-select_streams', 'a:0',
            '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath
        ])
        return String(stdout || '').trim().length > 0
    } catch {
        // Older ffprobe builds or odd containers: treat as present and let
        // ffmpeg decide during extraction.
        return true
    }
}

async function encodeAudioBuffer(audioBuffer, stamp, extension = 'mpeg', maxSeconds = MAX_STICKER_AUDIO_SECONDS) {
    if (!audioBuffer?.length) throw new Error('Downloaded audio is empty')
    const safeExtension = /^[a-z\d]{1,8}$/i.test(String(extension)) ? extension : 'bin'
    const inPath = tempName('saudio-in', stamp, safeExtension)
    const outPath = tempName('saudio-out', stamp, 'ogg')
    fs.writeFileSync(inPath, audioBuffer)
    try {
        const limit = Math.min(Math.max(0.1, Number(maxSeconds) || MAX_STICKER_AUDIO_SECONDS), MAX_STICKER_AUDIO_SECONDS)
        await execAsync(`ffmpeg -y -i "${inPath}" -map 0:a:0 -vn -sn -dn -map_metadata -1 -c:a libopus -application audio -b:a 64k -ar 48000 -ac 1 -frame_duration 20 -t ${limit} -f ogg "${outPath}"`)
        const converted = fs.readFileSync(outPath)
        return { url: `data:audio/ogg;base64,${converted.toString('base64')}` }
    } finally {
        try { fs.unlinkSync(inPath) } catch {}
        try { fs.unlinkSync(outPath) } catch {}
    }
}

function draftKey(m) {
    return `${m?.chat || 'unknown'}:${m?.sender || m?.participant || 'unknown'}`
}

function saudioHelp(prefix = '.') {
    return [
        '╭─❍ *🔊 SAUDIO*',
        '│',
        `│ ${prefix}saudio add — reply to a sticker or audio`,
        `│ ${prefix}saudio push — send the saved sticker with audio`,
        `│ ${prefix}saudio <audio-url> — reply to a sticker/image`,
        `│ ${prefix}saudio — reply to a video to make a sticker with its sound`,
        '│',
        `│ Sticker audio is limited to ${MAX_STICKER_AUDIO_SECONDS} seconds.`,
        '│ Add one sticker and one audio, then use push.',
        '╰──────────────────'
    ].join('\n')
}

async function createStickerAudioPayload(target, audioUrl = '') {
    if (!target) throw new Error('Reply to a video, sticker, or image')

    const kinds = mediaKind(target)
    if (!kinds.sticker && !kinds.image && !kinds.video) throw new Error('Reply to a video, sticker, or image')

    const rawBuffer = await downloadTargetMedia(target)
    if (!rawBuffer?.length) throw new Error('Download empty')

    let stickerBuffer
    let stickerAudio
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`

    if (kinds.video) {
        const inPath = tempName('saudio-vid', stamp, 'mp4')
        const webpPath = tempName('saudio-vid', stamp, 'webp')
        fs.writeFileSync(inPath, rawBuffer)
        try {
            const probedSeconds = await probeDurationSeconds(inPath)
            const clipSeconds = Math.min(probedSeconds || MAX_STICKER_AUDIO_SECONDS, MAX_STICKER_AUDIO_SECONDS)
            // Match .sticker: centered 512x512 crop, not letterbox padding.
            const rendered = await renderVideoSticker(inPath, webpPath, clipSeconds)
            stickerBuffer = rendered.buffer
            const effectiveSeconds = rendered.seconds

            let audioBuffer
            if (audioUrl) {
                const ar = await fetch(audioUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } })
                if (!ar.ok) throw new Error(`Could not download audio URL (HTTP ${ar.status})`)
                audioBuffer = Buffer.from(await ar.arrayBuffer())
                stickerAudio = await encodeAudioBuffer(audioBuffer, stamp, 'mpeg', effectiveSeconds)
            } else if (!(await hasAudioStream(inPath))) {
                // A silent video still makes a valid sticker; it just has no
                // audio track to embed. Do not fail the whole command.
                stickerAudio = null
            } else {
                const oggPath = tempName('saudio-vid-sound', stamp, 'ogg')
                try {
                    // Sticker audio is embedded as a real WhatsApp audioMessage.
                    // Keep the stream explicitly Opus/Ogg and use the same
                    // mono 48 kHz profile as the known-good sticker-audio
                    // fixture. Generic low-bitrate extraction can render the
                    // sticker correctly while WhatsApp rejects its sound.
                    await execAsync(`ffmpeg -y -i "${inPath}" -map 0:a:0? -vn -sn -dn -map_metadata -1 -c:a libopus -application audio -b:a 64k -ar 48000 -ac 1 -frame_duration 20 -t ${effectiveSeconds.toFixed(2)} -f ogg "${oggPath}"`)
                    audioBuffer = fs.existsSync(oggPath) ? fs.readFileSync(oggPath) : Buffer.alloc(0)
                    if (!audioBuffer.length || audioBuffer.subarray(0, 4).toString() !== 'OggS') {
                        stickerAudio = null
                    } else {
                        stickerAudio = { url: `data:audio/ogg;base64,${audioBuffer.toString('base64')}` }
                    }
                } finally {
                    try { fs.unlinkSync(oggPath) } catch {}
                }
            }
        } finally {
            try { fs.unlinkSync(inPath) } catch {}
            try { fs.unlinkSync(webpPath) } catch {}
        }
    } else {
        if (!audioUrl) throw new Error('Reply to a sticker/image with an audio URL, or use `.saudio add`')
        if (kinds.sticker) {
            stickerBuffer = rawBuffer
        } else {
            const inPath = tempName('saudio-img', stamp, 'jpg')
            const outPath = tempName('saudio-img', stamp, 'webp')
            fs.writeFileSync(inPath, rawBuffer)
            try {
                // Match the regular sticker image conversion exactly.
                await execAsync(`ffmpeg -y -i "${inPath}" -vf "scale=512:512:force_original_aspect_ratio=increase,crop=512:512:(iw-ow)/2:(ih-oh)/2,format=yuva420p" -c:v libwebp -lossless 0 -q:v 80 -an "${outPath}"`)
                stickerBuffer = fs.readFileSync(outPath)
            } finally {
                try { fs.unlinkSync(inPath) } catch {}
                try { fs.unlinkSync(outPath) } catch {}
            }
        }

        const ar = await fetch(audioUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } })
        if (!ar.ok) throw new Error(`Could not download audio URL (HTTP ${ar.status})`)
        const audioBuffer = Buffer.from(await ar.arrayBuffer())
        if (!audioBuffer.length) throw new Error('Downloaded audio is empty')
        try {
            stickerAudio = await encodeAudioBuffer(audioBuffer, stamp, audioUrl.toLowerCase().split('?')[0].split('.').pop() || 'mpeg')
        } catch {
            // Some URLs serve audio formats this ffmpeg build cannot decode.
            // Send the original URL instead of failing the whole command.
            stickerAudio = { url: audioUrl }
        }
    }

    return { stickerBuffer, stickerAudio }
}

async function addDraftMedia(m, target) {
    if (!target) throw new Error('Reply to a sticker or audio with `.saudio add`')
    const kinds = mediaKind(target)
    const buffer = await downloadTargetMedia(target)
    if (!buffer?.length) throw new Error('Downloaded media is empty')
    const key = draftKey(m)
    const draft = saudioDrafts.get(key) || {}

    if (kinds.sticker) {
        draft.stickerBuffer = buffer
    } else if (kinds.audio) {
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`
        draft.stickerAudio = await encodeAudioBuffer(buffer, stamp, 'mpeg')
    } else {
        throw new Error('`.saudio add` only accepts a replied sticker or audio')
    }

    saudioDrafts.set(key, draft)
    return draft
}

module.exports = {
    name: 'saudio',
    alias: ['sa'],
    desc: 'Create sticker audio directly or build one with add and push',
    category: 'Tools',
    adminOnly: false,
    groupOnly: false,
    usage: '.saudio | .saudio add | .saudio push | .saudio <audio url>',
    reactions: { start: '🔊', success: '💐', error: '❔' },

    execute: async (sock, m, { reply, args = [], prefix = '.' }) => {
        const action = String(args[0] || '').toLowerCase()
        try {
            if (!args.length) {
                if (!m.quoted) return reply(saudioHelp(prefix))
                const kinds = mediaKind(m.quoted)
                // Preserve the existing video -> sticker-with-video-audio shortcut.
                if (!kinds.video) return reply(saudioHelp(prefix))
            }

            if (action === 'add') {
                const draft = await addDraftMedia(m, m.quoted)
                const added = draft.stickerBuffer && draft.stickerAudio ? 'sticker and audio' : draft.stickerBuffer ? 'sticker' : 'audio'
                return reply(`✓ Saved ${added}. ${draft.stickerBuffer && draft.stickerAudio ? 'Use .saudio push.' : 'Add the other media, then use .saudio push.'}`)
            }

            if (action === 'push') {
                const draft = saudioDrafts.get(draftKey(m))
                if (!draft?.stickerBuffer || !draft?.stickerAudio) return reply('Add both a sticker and audio first: reply to each with `.saudio add`, then use `.saudio push`.')
                await sendStickerAudio(sock, m.chat, {
                    sticker: draft.stickerBuffer,
                    audio: draft.stickerAudio,
                    isAnimated: isAnimatedWebp(draft.stickerBuffer),
                    quoted: m
                })
                saudioDrafts.delete(draftKey(m))
                return
            }

            const audioUrl = (args[0] || '').trim()
            const payload = await createStickerAudioPayload(m.quoted, audioUrl)
            await sendStickerAudio(sock, m.chat, {
                sticker: payload.stickerBuffer,
                audio: payload.stickerAudio,
                isAnimated: isAnimatedWebp(payload.stickerBuffer),
                quoted: m
            })
            if (!payload.stickerAudio) return reply('✓ Sticker sent without sound — the replied media has no audio track.');
        } catch (err) {
            console.error('[SAUDIO]', err)
            reply(`\`✘ ${err.message}\``)
        }
    },

    createStickerAudioPayload,
    addDraftMedia,
    saudioHelp,
    mediaKind,
    encodeAudioBuffer,
    isAnimatedWebp,
    hasAudioStream,
    renderVideoSticker,
    MAX_STICKER_AUDIO_SECONDS,
    MAX_STICKER_BYTES,
    _drafts: saudioDrafts
}
