'use strict';

const socialDl = require('../../Plugin/socialDl');

function findUrl(text) {
    return String(text || '').match(/https?:\/\/(?:www\.|vm\.|vt\.)?tiktok\.com\/\S+/i)?.[0]?.replace(/[)\]>.,;!?]+$/, '') || null;
}

module.exports = {
    name: 'tiktok',
    alias: ['tt', 'tiktokdl', 'ttdl'],
    desc: 'Download TikTok video without watermark',
    category: 'downloader',
    usage: '.tt <TikTok URL>',
    owner: false,
    reactions: { start: '🎵', success: '🔖', error: '❔' },

    execute: async (sock, m, { args, reply, quoted }) => {
        let url = findUrl(args.join(' '));
        if (!url) {
            const target = m.quoted || quoted;
            url = findUrl(target?.text || target?.body || target?.message?.conversation || target?.message?.extendedTextMessage?.text);
        }
        if (!url) return reply('𓄄 *Provide a valid TikTok URL!*\n\nExample: `.tt https://www.tiktok.com/@user/video/123456789`');

        await sock.sendMessage(m.chat, { react: { text: '🎵', key: m.key } });
        try {
            const media = await socialDl.downloadTikTok(url);
            const result = await socialDl.sendDownloadedMedia(sock, m, media, '🎵 *TikTok Downloader*\n\nDownloaded by CODY');
            if (result.failed) await reply(`Sent ${result.sent} of ${result.total} carousel images; ${result.failed} could not be sent.`);
            await sock.sendMessage(m.chat, { react: { text: '✨', key: m.key } });
        } catch (error) {
            console.error('[TIKTOK SOCIAL-DL]', error.message || error);
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            await reply(`🏗️ TikTok download failed: ${error.message || error}`);
        }
    }
};

module.exports.findUrl = findUrl;
