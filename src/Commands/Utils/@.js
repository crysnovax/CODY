module.exports = {
    name: 'channeljid',
    alias: ['chjid'],
    category: 'Tools',
    execute: async (sock, m, { args, reply }) => {
        let raw = args[0];

        // If no args, try get link from quoted message
        if (!raw) {
            const q = m.quoted?.text 
                || m.quoted?.body 
                || m.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation
                || m.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text
                || "";

            // extract https://whatsapp.com/channel/xxx from quoted text
            const found = q.match(/(https?:\/\/)?(www\.)?whatsapp\.com\/channel\/[A-Za-z0-9]+/i);
            raw = found ? found[0] : q;
        }

        if (!raw) return;

        const normalized = raw.trim();
        const match = normalized.match(/(?:whatsapp\.com\/channel\/|\/channel\/)([A-Za-z0-9]+)(?:[/?#\s"'`),.!?]|$)/i)
            || normalized.match(/\/([A-Za-z0-9]+)(?:[/?#\s"'`),.!?]|$)/i);
        if (!match) return;

        const inviteCode = match[1];
        let metadata;
        try {
            metadata = await sock.newsletterMetadata('invite', inviteCode);
        } catch (error) {
            console.error('[chjid] Failed to resolve channel invite:', error?.message || error);
            if (typeof reply === 'function') {
                await reply('`✘ Failed to resolve that channel invite. Please check the link and try again.`');
            }
            return;
        }
        const jid = typeof metadata === 'string'
            ? metadata
            : metadata?.id || metadata?.jid || metadata?.newsletter_jid;
        if (!jid) {
            if (typeof reply === 'function') {
                await reply('`✘ No channel JID was returned for that invite.`');
            }
            return;
        }

        await sock.sendRichTextCopy(m.chat, {
            text: '## ⓘ Resolved lid/jid',
            copyText: jid,
            copyLabel: jid
        , edited: true});
    }
};
