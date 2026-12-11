'use strict';

const axios = require('axios');
const FormData = require('form-data');

const OCR_SPACE_API_KEY = 'K82707468388957';

function getScanPrefix() {
    try {
        const { getVar } = require('../../Plugin/configManager');
        const value = getVar('PREFIX', process.env.PREFIX || '.');
        return value === 'null' || value === '' ? '' : String(value);
    } catch {
        return process.env.PREFIX || '.';
    }
}

async function scanImageBuffer(buffer, { language = 'eng', timeout = 120000, client = axios } = {}) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Image buffer is empty.');

    const form = new FormData();
    form.append('apikey', OCR_SPACE_API_KEY);
    form.append('language', language);
    form.append('isOverlayRequired', 'false');
    form.append('file', buffer, { filename: 'scan.jpg' });

    const response = await client.post(
        'https://api.ocr.space/parse/image',
        form,
        { headers: form.getHeaders(), timeout }
    );
    const data = response?.data || {};
    if (data.IsErroredOnProcessing) {
        throw new Error(Array.isArray(data.ErrorMessage) ? data.ErrorMessage.join('; ') : String(data.ErrorMessage || 'OCR processing failed.'));
    }
    return String(data.ParsedResults?.[0]?.ParsedText || '').trim();
}

const command = {
    name: 'scan',
    alias: ['ocr', 'read'],
    category: 'Documents',
    desc: 'Extract text from an image (OCR)',
    usage: `${getScanPrefix()}scan (reply to an image)`,
    reactions: {
        start: '💬',
        success: '🔍'
    },

    execute: async (sock, m, { reply }) => {
        if (!m.quoted) return reply('𓉤 Reply to an image');

        const quoted = m.quoted;
        const mtype = quoted.mtype || quoted.type || '';
        if (!mtype.includes('image')) return reply('⚉ Reply to an *image*');

        try {
            await reply('_✦ Scanning image for text..._');
            const buffer = await quoted.download();
            if (!buffer) return reply('✘ Failed to download image');

            const text = await scanImageBuffer(buffer, { language: 'eng' });
            if (!text) return reply('✘ No text detected in image');

            return sock.sendMessage(
                m.chat,
                { text: `╭──────────────\n│ *OCR RESULT*\n╰──────────────\n${text}` },
                { quoted: m }
            );
        } catch (err) {
            console.log('[SCAN ERROR]', err.message);
            return reply('✘ OCR scan failed');
        }
    }
};

module.exports = command;
module.exports.scanImageBuffer = scanImageBuffer;
