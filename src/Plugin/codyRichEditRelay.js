'use strict';

const MESSAGE_EDIT_TYPE = 14;
const CODY_RICH_EDIT_INSTALLED = Symbol.for('cody.customRichEditRelayInstalled');

// sendRichAIResponse is deliberately omitted: CODY keeps its existing RichAI
// table/list renderer, which does not need the download-placeholder workaround.
const RICH_SENDER_OPTIONS_INDEX = new Map([
    ['sendGitplogResponse', 3],
    ['sendGitplog', 3],
    ['sendUnifiedThemedMessage', 3],
    ['sendRichMedia', 3],
    ['sendNewRichMedia', 3],
    ['sendReels', 4],
    ['sendRichSources', 4],
    ['sendLink', 4],
    ['sendLinkV2', 4],
    ['sendRichGeneration', 3],
    ['sendTable', 5],
    ['sendUnifiedTable', 5],
    ['sendList', 4],
    ['sendCodeBlock', 3],
    ['sendLatex', 2],
    ['sendLatexImage', 1],
    ['sendUnifiedResponse', 2],
    ['sendSocialEntity', 2],
    ['sendSocialProfile', 2],
    ['sendInstagramProfile', 2],
    ['sendFacebookProfile', 2],
    ['sendTikTokProfile', 2],
    ['sendYouTubeProfile', 2],
    ['sendXProfile', 2],
    ['sendRichMap', 2],
    ['sendBotPromptSuggestions', 2],
    ['sendBotSources', 2],
    ['sendRichDynamicMedia', 2],
    ['sendBotPttTranscript', 2],
    ['richMenu', 2],
    ['sendA2UICommandMenu', 2],
    ['sendA2UIMessage', 2],
    ['sendAIRichCommandMenu', 2],
    ['sendBotDiagnostics', 2],
    ['sendBotCommand', 2],
    ['sendBotPlanning', 2],
    ['sendBotToolResult', 2],
    ['sendBotPlan', 2],
    ['sendCopyButton', 2],
    ['sendRichText', 2],
    ['sendRichTextCopy', 2],
    ['sendMarkdownQuote', 2],
    ['sendQuoteCopy', 2],
    ['sendRichImage', 2],
    ['sendRichLink', 2],
    ['sendHtmlMessage', 2],
    ['sendRichHtmlMessage', 2],
    ['sendRichMediaMessage', 2],
    ['sendAlbumMessage', 2],
    ['sendVideoGridMessage', 2],
    ['sendCarousel', 'carousel'],
]);

let plogmeImport;

function hasRichEnvelope(message) {
    return Boolean(
        message?.botForwardedMessage?.message?.richResponseMessage
        || message?.richResponseMessage
        || message?.botForwardedMessage?.message?.interactiveMessage?.bloksWidget
        || message?.interactiveMessage?.bloksWidget
    );
}

async function generateCodyEditMessageId(sock, jid) {
    const userJid = sock?.user?.id || sock?.authState?.creds?.me?.id || jid;
    if (typeof sock?.generateMessageIDV2 === 'function') {
        return sock.generateMessageIDV2(userJid);
    }

    plogmeImport ||= import('gitplog');
    const plogme = await plogmeImport;
    const generateMessageIDV2 = plogme.generateMessageIDV2 || plogme.default?.generateMessageIDV2;
    if (typeof generateMessageIDV2 !== 'function') {
        throw new Error('CODY rich edit relay could not load plogme.generateMessageIDV2');
    }
    return generateMessageIDV2(userJid);
}

/** Send CODY's own type-14 edit for an already-relayed rich WAMessage. */
async function relayCodyRichMessageEdit(sock, jid, fullMsg, options = {}) {
    const originalMessageId = fullMsg?.key?.id || fullMsg?.messageId;
    if (typeof sock?.relayMessage !== 'function' || !originalMessageId || !fullMsg?.message || !hasRichEnvelope(fullMsg.message)) {
        return false;
    }

    const editMessageId = await generateCodyEditMessageId(sock, jid);
    const editContent = {
        botForwardedMessage: {
            message: {
                protocolMessage: {
                    key: {
                        remoteJid: fullMsg.key?.remoteJid || jid,
                        fromMe: true,
                        id: originalMessageId,
                    },
                    type: MESSAGE_EDIT_TYPE,
                    editedMessage: fullMsg.message,
                },
            },
        },
    };

    await sock.relayMessage(jid, editContent, {
        useCachedGroupMetadata: options.useCachedGroupMetadata,
        statusJidList: options.statusJidList,
        ...options.relayOptions,
        messageId: editMessageId,
    });
    return true;
}

/** Wrap rich socket APIs so Plogme sends the original, while CODY sends the edit itself. */
function installCodyRichEditRelay(sock) {
    if (!sock || sock[CODY_RICH_EDIT_INSTALLED] || typeof sock.relayMessage !== 'function') {
        return false;
    }

    let wrappedCount = 0;
    let relayDepth = 0;
    for (const [methodName, optionsIndex] of RICH_SENDER_OPTIONS_INDEX) {
        if (typeof sock[methodName] !== 'function') continue;

        const original = sock[methodName].bind(sock);
        sock[methodName] = async (...args) => {
            const resolvedOptionsIndex = optionsIndex === 'carousel'
                ? (args[3] !== undefined ? 3 : 2)
                : optionsIndex;
            const originalOptions = args[resolvedOptionsIndex] && typeof args[resolvedOptionsIndex] === 'object'
                ? args[resolvedOptionsIndex]
                : {};
            const nextArgs = args.slice();

            // Disable Plogme's replay for this call; CODY applies the type-14 edit below.
            nextArgs[resolvedOptionsIndex] = {
                ...originalOptions,
                renderRichResponse: false,
                edited: false,
            };

            const isOuterRelay = relayDepth === 0;
            relayDepth++;
            let fullMsg;
            try {
                fullMsg = await original(...nextArgs);
            } finally {
                relayDepth--;
            }
            if (isOuterRelay && originalOptions.renderRichResponse !== false) {
                await relayCodyRichMessageEdit(sock, args[0], fullMsg, originalOptions);
            }
            return fullMsg;
        };
        wrappedCount++;
    }

    Object.defineProperty(sock, CODY_RICH_EDIT_INSTALLED, { value: true });
    return wrappedCount > 0;
}

module.exports = {
    hasRichEnvelope,
    relayCodyRichMessageEdit,
    installCodyRichEditRelay,
};
