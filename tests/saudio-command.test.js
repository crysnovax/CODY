const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const saudio = require('../src/Commands/Media/sa.js');

const message = { chat: '123@s.whatsapp.net', sender: '456@s.whatsapp.net', key: { id: 'command' } };

function createOggAudio(durationSeconds) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-saudio-input-'));
  const audioPath = path.join(directory, 'input.ogg');
  try {
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${durationSeconds}`,
      '-c:a', 'libopus', '-b:a', '64k', '-ar', '48000', '-ac', '1', '-f', 'ogg', audioPath
    ], { stdio: 'ignore' });
    return fs.readFileSync(audioPath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function harness() {
  const sent = [];
  const replies = [];
  return {
    sent,
    replies,
    sock: { sendMessage: async (...args) => sent.push(args) },
    reply: async (text) => replies.push(text)
  };
}

test('saudio without media returns help listing all supported workflows', async () => {
  const h = harness();
  await saudio.execute(h.sock, message, { args: [], reply: h.reply, prefix: '.' });
  assert.match(h.replies[0], /saudio add/);
  assert.match(h.replies[0], /saudio push/);
  assert.match(h.replies[0], /audio-url/);
});

test('saudio add stores a replied sticker and audio, then push sends both', async () => {
  saudio._drafts.clear();
  const h = harness();
  const audioBuffer = createOggAudio(0.5);
  const sticker = {
    mtype: 'stickerMessage',
    message: { stickerMessage: {} },
    download: async () => Buffer.from('RIFF-sticker-webp')
  };
  const audio = {
    mtype: 'audioMessage',
    message: { audioMessage: {} },
    download: async () => audioBuffer
  };

  await saudio.execute(h.sock, { ...message, quoted: sticker }, { args: ['add'], reply: h.reply });
  await saudio.execute(h.sock, { ...message, quoted: audio }, { args: ['add'], reply: h.reply });
  await saudio.execute(h.sock, message, { args: ['push'], reply: h.reply });

  assert.equal(h.sent.length, 1);
  assert.ok(h.sent[0][1].sticker.equals(Buffer.from('RIFF-sticker-webp')));
  assert.match(h.sent[0][1].stickerAudio.url, /^data:audio\/ogg;base64,/);
  assert.equal(saudio._drafts.size, 0);
});

test('saudio caps existing Ogg audio at 14 seconds', async () => {
  assert.equal(saudio.MAX_STICKER_AUDIO_SECONDS, 14);
  const source = createOggAudio(16);
  const payload = await saudio.encodeAudioBuffer(source, `limit-${Date.now()}`, 'ogg');
  const output = Buffer.from(payload.url.split(',')[1], 'base64');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-saudio-limit-'));
  const outputPath = path.join(directory, 'output.ogg');
  try {
    fs.writeFileSync(outputPath, output);
    const probe = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', outputPath
    ], { encoding: 'utf8' });
    const duration = Number(probe.trim());
    assert.ok(duration > 13.8, `expected nearly 14 seconds of audio, received ${duration}`);
    assert.ok(duration <= 14.1, `expected no more than 14 seconds of audio, received ${duration}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('saudio add rejects media other than sticker or audio', async () => {
  saudio._drafts.clear();
  const h = harness();
  const image = {
    mtype: 'imageMessage',
    message: { imageMessage: {} },
    download: async () => Buffer.from('image')
  };
  await saudio.execute(h.sock, { ...message, quoted: image }, { args: ['add'], reply: h.reply });
  assert.match(h.replies[0], /only accepts/);
});

test('video saudio extracts a WhatsApp-compatible mono Opus Ogg stream', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-saudio-video-'));
  const videoPath = path.join(directory, 'input.mp4');
  const audioPath = path.join(directory, 'output.ogg');
  try {
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=15.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15.5',
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest', videoPath
    ], { stdio: 'ignore' });
    const payload = await saudio.createStickerAudioPayload({
      mtype: 'videoMessage',
      message: { videoMessage: {} },
      download: async () => fs.readFileSync(videoPath)
    });
    const audio = Buffer.from(payload.stickerAudio.url.split(',')[1], 'base64');
    fs.writeFileSync(audioPath, audio);
    assert.ok(payload.stickerBuffer.length > 0, 'expected a generated animated video sticker');
    const probe = execFileSync('ffprobe', [
      '-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name,sample_rate,channels:format=duration',
      '-of', 'json', audioPath
    ], { encoding: 'utf8' });
    const probeResult = JSON.parse(probe);
    const stream = probeResult.streams[0];
    assert.equal(audio.subarray(0, 4).toString(), 'OggS');
    assert.equal(stream.codec_name, 'opus');
    assert.equal(stream.sample_rate, '48000');
    assert.equal(stream.channels, 1);
    const duration = Number(probeResult.format.duration);
    assert.ok(duration > 13.8, `expected nearly 14 seconds of video audio, received ${duration}`);
    assert.ok(duration <= 14.1, `expected no more than 14 seconds of video audio, received ${duration}`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
