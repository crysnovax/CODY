'use strict';

const groupStatus = require('../Admin/antigroupstatus');

module.exports = {
    name: 'del',
    alias: ['delete'],
    category: 'group',
    desc: 'Delete any message in chat (group or private)',
     // ⭐ Reaction config
    reactions: {
        start: '💬',
        success: '🧽'
    },
    

    execute: async (sock, m, { reply }) => {
        try {
            if (!m.quoted) return reply('`⟁⃝⎔ⓘ QUOTE A MESSAGE!`');

            const quoted = m.quoted;
            const quotedMessage = quoted.message?.message || quoted.message || quoted.msg || quoted;
            const isGroupStatus = groupStatus.isGroupStatusMessage({
                raw: quoted,
                message: quotedMessage,
                msg: quoted.msg || quotedMessage,
            });

            if (isGroupStatus) {
                // Native group statuses need the dedicated revoke API and
                // participant-aware key variants, not only quoted.key.
                try {
                    await groupStatus.deleteGroupStatus(
                        sock,
                        { ...m, key: quoted.key || m.key, sender: quoted.sender || m.sender },
                        quoted,
                        { senderJid: quoted.sender || quoted.key?.participant || m.sender }
                    );
                } catch (error) {
                    // The shared routine uses this marker after its normal
                    // delete fallback succeeds, so /del must not report a
                    // successful deletion as a command failure.
                    if (!error?.fallbackSucceeded) throw error;
                }
            } else {
                await sock.sendMessage(m.chat, { delete: quoted.key });
            }

           // reply('✓ _*Message deleted*_');
        } catch (err) {
            console.error('[DEL ERROR]', err);
            reply('✘ _*Failed to delete message*_');
        }
    }
};
