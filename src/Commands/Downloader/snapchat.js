'use strict';

const { downloadUniversal, sendDownloadedMedia } = require('../../Plugin/socialDl');
const PREFIX = process.env.PREFIX || '.';

function findUrl(text) {
    return String(text || '')
        .match(/https?:\/\/(?:[a-z0-9-]+\.)*snapchat\.com\/[^\s]+/i)?.[0]
        ?.replace(/[)\]>.,;!?]+$/, '') || null;
}

module.exports = {
    name: 'snapchat',
    alias: ['snap', 'snapdl'],
    desc: 'Download public Snapchat videos and photo carousels',
    category: 'downloader',
    usage: `${PREFIX}snapchat <Snapchat URL>`,
    owner: false,

    execute: async (sock, m, { args = [], reply, quoted } = {}) => {
        const target = m.quoted || quoted;
        const url = findUrl(args.join(' ') || target?.text || target?.body || target?.caption);
        if (!url) return reply(`Usage: ${PREFIX}snapchat <Snapchat URL>`);
        try {
            await sock.sendPresenceUpdate?.('composing', m.chat);
            const media = await downloadUniversal(url);
            const result = await sendDownloadedMedia(sock, m, media, '👻 *Snapchat Downloader*');
            if (result.failed) await reply(`Sent ${result.sent} of ${result.total} carousel images; ${result.failed} could not be sent.`);
        } catch (error) {
            console.error('[SNAPCHAT DOWNLOAD]', error.stack || error.message || error);
            await reply(`Snapchat download failed: ${error.message || error}`);
        }
    }
};

module.exports.findUrl = findUrl;
