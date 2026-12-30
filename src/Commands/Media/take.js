const { downloadContentFromMessage } = require('gitplog');
// Pure-JS exif writer (node-webpmux). Avoids wa-sticker-formatter -> sharp,
// which crashes on hosts without a prebuilt sharp binary.
const { addExif } = require('../../../library/exif');
const { getStickerBranding } = require('../../Plugin/packname');

function isAnimatedWebp(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
    if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') return false;
    let offset = 12;
    while (offset + 8 <= buffer.length) {
        const chunk = buffer.toString('ascii', offset, offset + 4);
        const size = buffer.readUInt32LE(offset + 4);
        if (chunk === 'VP8X' && offset + 8 < buffer.length && (buffer[offset + 8] & 0x02)) return true;
        if (chunk === 'ANIM' || chunk === 'ANMF') return true;
        offset += 8 + size + (size % 2);
    }
    return false;
}

module.exports = {
    name: 'take',
    alias: ['steal', 'takesticker', 'takes'],
    category: 'tools',
    desc: 'Steal sticker and save with CRYSNOVA AI packname',
    reactions: { start: '🥏', success: '😎' },

    execute: async (sock, m, { reply }) => {
        try {
            const quoted = m.quoted ? m.quoted : m;
            const mime = (quoted.msg || quoted).mimetype || '';

            if (!/webp/.test(mime)) {
                return reply('🥏 Reply to a sticker to re-brand it');
            }

            await sock.sendMessage(m.chat, { react: { text: '🥏', key: m.key } });

            // Download the replied sticker
            const stream = await downloadContentFromMessage(quoted.msg || quoted, 'sticker');
            let buffer = Buffer.alloc(0);
            for await (const chunk of stream) {
                buffer = Buffer.concat([buffer, chunk]);
            }

            // Preserve sticker audio when the source is an audio sticker.
            let audioBuffer = null;
            try {
                const { getStickerAudioBuffer } = require('../Media/toimg');
                audioBuffer = await getStickerAudioBuffer(sock, quoted);
            } catch (error) {
                console.error('TAKE AUDIO ERROR:', error?.message || error);
            }

            // Re-brand — pack is ⚉ • <PACK_NAME>, author follows STICKER_AUTHOR → PACK_NAME → default
            // (no hardcoded CODY AI) (@crysnovax—FIX08-07-26)
            const { pack: packName, author: packAuthor } = getStickerBranding();
            buffer = await addExif(buffer, packName, packAuthor, ['🔥']);

            if (audioBuffer) {
                const { sendStickerAudio } = require('../../Plugin/stickerAudio');
                await sendStickerAudio(sock, m.chat, {
                    sticker: buffer,
                    audio: audioBuffer,
                    isAnimated: isAnimatedWebp(buffer),
                    quoted: m
                });
            } else {
                await sock.sendMessage(m.chat, { sticker: buffer }, { quoted: m });
            }

            await sock.sendMessage(m.chat, { react: { text: '😎', key: m.key } });

        } catch (e) {
            console.error('TAKE ERROR:', e);
            reply(`✘ Failed: ${e?.message || e}`);
        }
    }
};