'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { execFileSync } = require('node:child_process')

function makeAudioFile(directory, filename, durationSeconds) {
  const audioPath = path.join(directory, filename)
  execFileSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', `sine=frequency=660:duration=${durationSeconds}`,
    '-c:a', 'libopus', '-b:a', '64k', '-ar', '48000', '-ac', '1', '-f', 'ogg', audioPath
  ], { stdio: 'ignore' })
  return fs.readFileSync(audioPath)
}

function loadToimgWithSharpMock(pngBuffer) {
  const originalLoad = Module._load
  const sharpMock = () => {
    const pipeline = {
      metadata: async () => ({ width: 512, height: 512, pages: 1 }),
      resize() { return this },
      png() { return this },
      toBuffer: async () => pngBuffer,
      toFile: async (filePath) => {
        fs.writeFileSync(filePath, pngBuffer)
        return this
      }
    }
    return pipeline
  }

  Module._load = function (request, parent, isMain) {
    if (request === 'sharp') return sharpMock
    return originalLoad.call(this, request, parent, isMain)
  }
  try {
    return require('../src/Commands/Media/toimg.js')
  } finally {
    Module._load = originalLoad
  }
}

test('toimg returns a still sticker with attached audio as an MP4 with audio', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-toimg-test-'))
  try {
    const pngPath = path.join(directory, 'frame.png')
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=512x512:d=0.1', '-frames:v', '1', pngPath
    ], { stdio: 'ignore' })
    const audioBuffer = makeAudioFile(directory, 'sticker-audio.ogg', 0.8)
    const toimg = loadToimgWithSharpMock(fs.readFileSync(pngPath))
    const sent = []
    const replies = []
    const stickerAudio = { url: `data:audio/ogg;base64,${audioBuffer.toString('base64')}` }
    const quoted = {
      mtype: 'stickerMessage',
      mimetype: 'image/webp',
      isSticker: true,
      message: { stickerMessage: { stickerAudio } },
      download: async () => Buffer.from('mock webp sticker')
    }
    const message = { chat: '123@s.whatsapp.net', key: { id: 'source' }, quoted }
    const sock = { sendMessage: async (...args) => sent.push(args) }

    await toimg.execute(sock, message, { reply: async (text) => replies.push(text) })

    assert.equal(replies.length, 0)
    assert.equal(sent.length, 1)
    assert.equal(sent[0][1].mimetype, 'video/mp4')
    assert.ok(Buffer.isBuffer(sent[0][1].video))

    const outputPath = path.join(directory, 'output.mp4')
    fs.writeFileSync(outputPath, sent[0][1].video)
    const probe = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', outputPath
    ], { encoding: 'utf8' })
    const streams = JSON.parse(probe).streams
    assert.ok(streams.some((stream) => stream.codec_type === 'video' && stream.codec_name === 'h264'))
    assert.ok(streams.some((stream) => stream.codec_type === 'audio' && stream.codec_name === 'aac'))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('toimg finds audioMessage inside the raw quoted fakeObj envelope', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-toimg-raw-audio-test-'))
  try {
    const pngPath = path.join(directory, 'frame.png')
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=512x512:d=0.1', '-frames:v', '1', pngPath
    ], { stdio: 'ignore' })
    const audioBuffer = makeAudioFile(directory, 'sticker-audio.ogg', 0.8)
    const toimg = loadToimgWithSharpMock(fs.readFileSync(pngPath))
    const audioMessage = { mimetype: 'audio/ogg; codecs=opus', ptt: true, url: 'https://example.test/audio.ogg' }
    const quoted = {
      mtype: 'stickerMessage',
      mimetype: 'image/webp',
      isSticker: true,
      fakeObj: {
        key: { remoteJid: '123@s.whatsapp.net', id: 'sticker-with-audio' },
        message: { stickerMessage: { audioMessage } }
      },
      download: async () => Buffer.from('mock webp sticker')
    }
    const message = { chat: '123@s.whatsapp.net', key: { id: 'command' }, quoted }
    const sent = []
    const replies = []
    const sock = {
      downloadMediaMessage: async (media, type) => {
        assert.equal(media, audioMessage)
        assert.equal(type, 'buffer')
        return audioBuffer
      },
      sendMessage: async (...args) => sent.push(args)
    }

    await toimg.execute(sock, message, { reply: async (text) => replies.push(text) })

    assert.equal(replies.length, 0)
    assert.equal(sent.length, 1)
    const outputPath = path.join(directory, 'output.mp4')
    fs.writeFileSync(outputPath, sent[0][1].video)
    const probe = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', outputPath
    ], { encoding: 'utf8' })
    const streams = JSON.parse(probe).streams
    assert.ok(streams.some((stream) => stream.codec_type === 'video' && stream.codec_name === 'h264'))
    assert.ok(streams.some((stream) => stream.codec_type === 'audio' && stream.codec_name === 'aac'))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
