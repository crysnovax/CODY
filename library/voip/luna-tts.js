'use strict';

const fs = require('node:fs');
const path = require('node:path');
const axios = require('axios');
const { execFile } = require('node:child_process');

const TTS_GATEWAY = process.env.CODY_TTS_GATEWAY || 'https://api.crysnovax.link/tools/tts';
const TTS_TOKEN = process.env.CODY_TTS_TOKEN || 'x';
const GOOGLE_TTS = 'https://translate.google.com/translate_tts';
const CHUNK_SIZE = 180;
const MAX_TOTAL_CHARS = 1600;

function cleanSpeechText(text) {
  let value = String(text ?? '')
    .replace(/[*_~`#]/g, '')
    .replace(/\[.*?\]\(.*?\)/g, '')
    .replace(/\n{3,}/g, '. ')
    .replace(/\n/g, '. ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (value.length > MAX_TOTAL_CHARS) value = `${value.slice(0, MAX_TOTAL_CHARS)}... truncated.`;
  return value;
}

function splitTextIntoChunks(text, size = CHUNK_SIZE) {
  const sentences = text.match(/[^.!?]+[.!?]+/g) || [text];
  const chunks = [];
  let current = '';
  for (const sentence of sentences) {
    if ((current + sentence).length <= size) current += sentence;
    else {
      if (current.trim()) chunks.push(current.trim());
      current = sentence;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const executable = process.env.PLOGME_FFMPEG_PATH || require('ffmpeg-static');
    execFile(executable || 'ffmpeg', args, { timeout: 120000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else resolve();
    });
  });
}

async function downloadTtsChunk(text, outputPath) {
  const urls = [
    `${TTS_GATEWAY}?text=${encodeURIComponent(text)}&token=${encodeURIComponent(TTS_TOKEN)}`,
    `${GOOGLE_TTS}?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(text)}`
  ];
  let lastError = null;
  for (const url of urls) {
    try {
      const response = await axios.get(url, { responseType: 'arraybuffer', timeout: 30000 });
      const buffer = Buffer.from(response.data);
      if (buffer.length > 1000 && buffer[0] !== 0x3c) {
        fs.writeFileSync(outputPath, buffer);
        return outputPath;
      }
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('TTS download failed.');
}

async function synthesizeLunaSpeech(text, { directory = path.resolve('temp'), prefix = 'cody-voip' } = {}) {
  const speech = cleanSpeechText(text);
  if (!speech) throw new Error('Cannot synthesize empty speech text.');
  fs.mkdirSync(directory, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const base = path.join(directory, `${prefix}-${stamp}`);
  const concatMp3 = `${base}-concat.mp3`;
  const outputOgg = `${base}.ogg`;
  const chunks = [];
  try {
    for (const [index, chunk] of splitTextIntoChunks(speech).entries()) {
      const file = `${base}-chunk-${index}.mp3`;
      await downloadTtsChunk(chunk, file);
      chunks.push(file);
    }
    const listFile = `${concatMp3}.list.txt`;
    fs.writeFileSync(listFile, chunks.map(file => `file '${file.replaceAll("'", "'\\''")}'`).join('\n'));
    try {
      await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-y', concatMp3]);
    } finally {
      try { fs.unlinkSync(listFile); } catch {}
    }
    await runFfmpeg(['-i', concatMp3, '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '16k', '-y', outputOgg]);
    if (!fs.existsSync(outputOgg) || fs.statSync(outputOgg).size === 0) throw new Error('FFmpeg produced an empty VOIP audio file.');
    return { path: outputOgg, text: speech, cleanup: () => cleanupSpeechFiles([concatMp3, outputOgg, ...chunks]) };
  } catch (error) {
    cleanupSpeechFiles([concatMp3, outputOgg, ...chunks]);
    throw error;
  }
}

function cleanupSpeechFiles(files) {
  for (const file of files) {
    try { if (file && fs.existsSync(file)) fs.unlinkSync(file); } catch {}
  }
}

module.exports = {
  cleanSpeechText,
  splitTextIntoChunks,
  synthesizeLunaSpeech,
  cleanupSpeechFiles
};
