'use strict';

const executionToggle = require('../../Plugin/executionToggle');

module.exports = {
    name: 'py',
    alias: ['python'],
    desc: 'Enable or disable the owner-only ~ Python trigger',
    category: 'Owner',
    ownerOnly: true,
    usage: '.py on|off',

    execute: async (_sock, _m, { args, reply, prefix }) => {
        const state = String(args?.[0] || '').toLowerCase();
        if (args?.length === 1 && state === 'list') {
            return reply(
                '╭─❍ *PYTHON BRIDGE*\n' +
                '│\n' +
                '│ *Controls:*\n' +
                `│ • ${prefix || '.'}py on | off\n` +
                `│ • ${prefix || '.'}py list\n` +
                '│\n' +
                '│ *Native message helpers:*\n' +
                '│ • send_message(chat, payload)\n' +
                '│ • reply(text)\n' +
                '│\n' +
                '│ *Native payload types:*\n' +
                '│ text · image · video · audio · document · sticker\n' +
                '│ location · contacts · poll · event · product · catalog\n' +
                '│ buttons · nativeFlow · templateButtons · listMessage\n' +
                '│ reaction · mentions · contextInfo · edit · edited\n' +
                '│ livePhoto · photoLive · pairedMedia · chatTheme\n' +
                '│ music · musicMessage · requestLocation · pollAddOption\n' +
                '│ paymentDetails · vpcRequest · groupRootKeyRequest\n' +
                '│\n' +
                '│ *Plogme / AIRich helpers:*\n' +
                '│ • send_plogme(chat, payload, options)\n' +
                '│ • send_rich_ai(chat, payload, options)\n' +
                '│ • send_new_rich_media(chat, payload, options)\n' +
                '│\n' +
                '│ *sock methods:*\n' +
                '│ • sock.sendMessage(chat, payload)\n' +
                '│ • sock.sendGitplogResponse(chat, payload)\n' +
                '│ • sock.sendRichAIResponse(chat, payload)\n' +
                '│ • sock.sendNewRichMedia(chat, payload)\n' +
                '│\n' +
                '│ *Plogme payload fields:*\n' +
                '│ sections · table · richTable · tables · list · codeBlock\n' +
                '│ latex · plain · text · gridImage · inlineImage · dynamic\n' +
                '│ map · contentItems · richResponse · richLabel · richLabels\n' +
                '│ suggestedPrompt · suggested · a2ui · calendarWidget\n' +
                '│ embeddedScreen · embeddedScreens · reminderMetadata\n' +
                '│\n' +
                '│ *Rich media fields:*\n' +
                '│ title · tabHeader · media · tabs · trustedSources\n' +
                '│ verificationMetadata · imageUrl · videoUrl · reelsUrl\n' +
                '│ thumbnailUrl · mimeType · width · height · duration\n' +
                '│\n' +
                '│ *Section types:*\n' +
                '│ table · list · codeBlock · latex · plain/text\n' +
                '│ gridImage · inlineImage · dynamic · map · contentItems\n' +
                '│\n' +
                '│ Example:\n' +
                '│ ~send_plogme(chat, {"sections": [{"type": "plain", "text": "Hello"}]})\n' +
                '╰──────────────────'
            );
        }
        if (args?.length !== 1 || !['on', 'off'].includes(state)) {
            return reply(`_*Usage:* ${prefix || '.'}py on|off\n_${prefix || '.'}py controls the raw ~ Python trigger._`);
        }
        const enabled = executionToggle.setEnabled('python', state === 'on');
        return reply(enabled
            ? '`✓ PYTHON ENABLED` — `~ code` will execute Python.'
            : '`✘ PYTHON DISABLED` — `~ code` will be ignored.');
    }
};
