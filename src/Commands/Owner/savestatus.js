'use strict';

const { downloadQuotedMedia, getAnyMessageMedia } = require('../../Utils/media-message');

const VALID_TYPES = ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage'];

module.exports = {
    name: 'savestatus',
    alias: ['savestatus', 'ss', 'getstatus'],
    desc: 'Download and save a WhatsApp status',
    category: 'Tools',
    reactions: { start: '📥', success: '👀' },

    execute: async (sock, m, { reply, store } = {}) => {
        if (!m?.quoted) {
            return reply(
                '_Reply to a forwarded status message_\n\n' +
                '*How to use:*\n' +
                '1. Forward the status to your chat with the bot\n' +
                '2. Reply to it with *.savestatus*'
            );
        }

        const quoted = m.quoted;
        const descriptor = getAnyMessageMedia(quoted);
        const mtype = VALID_TYPES.includes(quoted.mtype) ? quoted.mtype : descriptor?.messageType;
        if (!VALID_TYPES.includes(mtype)) {
            return reply('_✘ That message has no downloadable media._');
        }

        try {
            await sock.sendMessage(m.chat, {
                react: { text: '⏳', key: m.key }
            }).catch(() => {});

            let buffer;
            try {
                buffer = await downloadQuotedMedia(sock, quoted, {
                    store: store || sock?.store || global.__codyMessageStore,
                    requestEnvelope: m,
                });
            } catch (error) {
                if (typeof quoted.download === 'function') {
                    buffer = await quoted.download();
                } else {
                    throw error;
                }
            }
            if (!buffer || !buffer.length) {
                return reply('_✘ Could not download media. Try again._');
            }

            const caption = quoted.text || quoted.caption || '';
            if (mtype === 'imageMessage') {
                await sock.sendMessage(m.chat, {
                    image: buffer,
                    caption: caption || 'ಥ⁠‿⁠ಥ _Saved status_'
                }, { quoted: m });
            } else if (mtype === 'videoMessage') {
                await sock.sendMessage(m.chat, {
                    video: buffer,
                    caption: caption || '☞⁠ ͡⁠°⁠ ͜⁠ʖ⁠ ͡⁠°⁠)☞ _Saved status_',
                    mimetype: 'video/mp4'
                }, { quoted: m });
            } else if (mtype === 'audioMessage') {
                await sock.sendMessage(m.chat, {
                    audio: buffer,
                    mimetype: quoted.mimetype || 'audio/mpeg',
                    ptt: quoted.ptt || false
                }, { quoted: m });
            } else if (mtype === 'stickerMessage') {
                await sock.sendMessage(m.chat, { sticker: buffer }, { quoted: m });
            } else if (mtype === 'documentMessage') {
                await sock.sendMessage(m.chat, {
                    document: buffer,
                    mimetype: quoted.mimetype || 'application/octet-stream',
                    fileName: quoted.fileName || 'status_file'
                }, { quoted: m });
            }

            await sock.sendMessage(m.chat, {
                react: { text: '🐾', key: m.key }
            }).catch(() => {});
        } catch (error) {
            console.error('[SAVESTATUS ERROR]', error?.message || error);
            reply(`_✘ Failed to save: ${error?.message || 'unknown error'}_`);
        }
    }
};
