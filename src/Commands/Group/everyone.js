'use strict';

const { quotedText, sendGroupTag } = require('../../Plugin/groupTag');

module.exports = {
    name: 'everyone',
    alias: [],
    desc: 'Post a green group tag using your text or a replied-to message',
    category: 'Group',
    groupOnly: true,
    ownerOnly: true,
    usage: `${global.prefix ?? '.'}everyone <text> (or reply to a text message)`,
    reactions: { start: '👥', success: '📢', error: '❌' },

    execute: async (sock, m, {
        args = [], prefix = '.', reply,
        isOwner, isDual, groupMeta
    }) => {
        try {
            if (!m?.isGroup || !String(m?.chat || '').endsWith('@g.us')) {
                return reply('ⓘ This command can only be used inside a group.');
            }
            if (!isOwner && !isDual) return;

            const text = (Array.isArray(args) ? args.join(' ') : String(args || '')).trim()
                || quotedText(m);
            if (!text) {
                return reply(
                    `Provide text for the group tag, or reply to a text message.\n` +
                    `Example: ${prefix}everyone hello`
                );
            }

            return await sendGroupTag(sock, m, groupMeta, text);
        } catch (error) {
            return reply(`♲ Failed to tag everyone: ${error?.message || error}`);
        }
    }
};
