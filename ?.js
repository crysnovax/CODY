/**
 * ╔══════════════════════════════════════════════════╗
 * ║   - CODY AI          ║
 * ║  Message Routing Engine  
 * ║   This is a property of CRYSNOVA AI/CODY AI all rights reserved 
 * ╚══════════════════════════════════════════════════╝
 */


const chalk = require('chalk');
const { setupStatusHandler } = require('./src/Plugin/statusHandler');
const { selectMessageForProcessing } = require('./src/Plugin/messageBatch');
const { attachRawIncomingTrace } = require('./src/Plugin/rawIncomingTrace');
const { decorateOutboundContent } = require('./src/Plugin/outboundMessageMetadata');
const { attachOutboundAckTrace, summarizeOutboundSend, sendAndRequireKey } = require('./src/Plugin/outboundSendTrace');
const { getVar, resolvePrefix } = require('./src/Plugin/configManager');
const { getAll } = require('./src/Plugin/crysCmd');
const { formatCommandPrefixes, formatCommandContent, hasRegisteredCommandPrefix } = require('./src/Plugin/commandPrefixFormatter');
const { normalizePoolcardButtonMessage } = require('./src/Plugin/poolcardButtonRouter');
const { extractEditedMessage, mergeEditAuthorKey, normalizeEditUpdate, normalizeEditUpdates: normalizePlogmeEditUpdates } = require('./src/Plugin/editEvent');
const { createEditRouteId, shouldRouteEditedMessage, buildEditedRouteEnvelope, createEditSignature } = require('./src/Plugin/editRouting');
const { decryptSecretEdit, findSecretEncrypted } = require('./src/Plugin/editDecrypt');
const { bindMessageCache, storeBestMessage } = require('./src/Plugin/messageCache');
const { prepareReplyPresence, clearReplyPresence } = require('./library/reply-presence');
const { installClientModeSendGate } = require('./src/Plugin/clientMode');

// Polyfill: sock.sendRichText was added as an alias for sock.sendMessage
// to support chatbot responses that call sock.sendRichText(jid, { text }).
const SEND_RICH_TEXT_POLYFILL = function sendRichText(jid, content, opts) {
    return this.sendMessage(jid, content, opts);
};

const styles  = require("./src/Commands/Core/'.js");
const botFont = require('./src/Commands/Bot/botfont.js');

const { translate } = require('./src/Commands/Core/✐.js');
const { getLang }   = require('./src/Commands/Bot/botlang.js');
const { setupMuteSchedules } = require('./src/Commands/Admin/Mute')
const { setupSpamSchedules } = require('./src/Commands/Admin/spamgs')
//setupMuteSchedules(sock)

// plogme integration — internal processing AI (@crysnovax—FIX08-07-26)
const plogmeCmd = require('./src/Commands/Core/plogme.js');
const legacyChatbot = require('./src/Commands/Core/❚.js');
const { handleChatbotCompatibility } = require('./src/Commands/AI/chatbot-compat.js');

const MARKER = '\u200E';

// Gitplog media-channel annotation. The README asks for this to be on with
// `id: 'default'` on image/video sends. Keep an explicit `med: false` opt-out.
function withMediaChannelDefault(content, options = {}) {
    const sendOptions = options && typeof options === 'object' ? options : {};
    if (sendOptions.med === false) return sendOptions;
    if (!(content && (content.image || content.video))) return sendOptions;
    if (sendOptions.med === true && sendOptions.id) return sendOptions;
    return { ...sendOptions, med: true, id: sendOptions.id || 'default' };
}

function configuredNumbers(value) {
    return String(value || '').split(',').map(item => item.replace(/\D/g, '')).filter(Boolean);
}

function directCallbackAuthorization(message) {
    const senderCandidates = [message?.sender, message?.key?.participant, message?.key?.participantAlt, message?.key?.remoteJid].filter(Boolean);
    const senderNumbers = senderCandidates.map(item => String(item).split('@')[0].replace(/\D/g, '')).filter(Boolean);
    const ownerNumbers = configuredNumbers(process.env.OWNER_NUMBER || getVar('OWNER_NUMBER', ''));
    const sudoNumbers = configuredNumbers(process.env.SUDO_NUMBERS || getVar('SUDO_NUMBERS', ''));
    const dualNumbers = configuredNumbers(process.env.DUAL_NUMBERS || getVar('DUAL_NUMBERS', ''));
    const matches = list => senderNumbers.some(sender => list.some(target => sender === target || sender.endsWith(target) || target.endsWith(sender)));
    const isOwner = matches(ownerNumbers);
    return { isOwner, isSudo: isOwner || matches(sudoNumbers), isDual: isOwner || matches(dualNumbers) };
}

// plogme dedupe set
const _plogmeHandled = new Set();
setInterval(() => _plogmeHandled.clear(), 60_000);

// The same human edit can be delivered through both messages.upsert and
// messages.update. Keep a short-lived content signature so moderation does
// not post twice or attempt deletion once with the wrong transport key.
const editedModerationSeen = new Map();
setInterval(() => {
    const cutoff = Date.now() - 30_000;
    for (const [signature, timestamp] of editedModerationSeen) {
        if (timestamp < cutoff) editedModerationSeen.delete(signature);
    }
}, 30_000).unref?.();
const editOriginalKeys = new Map();
setInterval(() => {
    const cutoff = Date.now() - 48 * 60 * 60 * 1000;
    for (const [key, value] of editOriginalKeys) {
        if ((value?.timestamp || 0) < cutoff) editOriginalKeys.delete(key);
    }
}, 60 * 60 * 1000).unref?.();

// The same edit reaches messages.upsert (raw protocolMessage) and
// messages.update (gitplog normalized edit). Claim it once so antiedit,
// moderation, and the routed command all run exactly once.
const editEventSeen = new Map();
setInterval(() => {
    const cutoff = Date.now() - 30_000;
    for (const [signature, timestamp] of editEventSeen) {
        if (timestamp < cutoff) editEventSeen.delete(signature);
    }
}, 30_000).unref?.();

const translationCache = new Map();
const CACHE_TTL = 3600000;

// Message TTL: 48 hours in milliseconds
const MESSAGE_TTL = 48 * 60 * 60 * 1000;

const ignoredErrors = [
    'Socket connection timeout', 'EKEYTYPE', 'item-not-found',
    'rate-overlimit', 'Connection Closed', 'Timed Out', 'Value not found',
    'Bad MAC', 'decrypt error', 'Socket closed', 'Session closed',
    'Connection terminated', 'read ECONNRESET', 'write ECONNRESET',
    'ECONNREFUSED', 'connect ETIMEDOUT', 'network timeout'
];

module.exports = function setupMessageHandler(sock, customStore, handleMessage, smsg, io, config) {

    // plogme's getMessage callback is resolved lazily by the connection
    // manager. Keep the active CODY store available for messageSecret lookups.
    global.__codyMessageStore = customStore;

    // Listen for opted-in view-once reactions as soon as this socket is live,
    // rather than waiting for the first `.vv` command to attach a handler.
    try {
        require('./src/Commands/Converter/view-once.js').attachVVReact?.(sock);
    } catch (err) {
        console.error('[VVREACT LISTENER ERROR]', err?.message || err);
    }

    // Keep plaintext ProtocolMessage edits, messages.update edits, and
    // SecretEncryptedMessage edits on exactly the same moderation path.
    const editAntiHandlers = [
        ['antiimage.js', 'handleAntiImage'],
        ['antivideo.js', 'handleAntiVideo'],
        ['antiaudio.js', 'handleAntiAudio'],
        ['antilocation.js', 'handleAntiLocation'],
        ['anticontact.js', 'handleAntiContact'],
        ['slowmode.js', 'handleSlowmode'],
        ['antivoice.js', 'handleAntiVoice'],
        ['antidoc.js', 'handleAntiDoc'],
        ['antipoll.js', 'handleAntiPoll'],
        ['antievent.js', 'handleAntiEvent'],
        ['antinewcomer.js', 'handleAntiNewcomer'],
        ['nosticker.js', 'handleNoSticker'],
        ['antiforward.js', 'handleAntiForward'],
        ['antilink.js', 'handleAntiLink'],
        ['antitag.js', 'handleAntiTag'],
        ['antispam.js', 'handleAntiSpam'],
        ['antiword.js', 'handleAntiWord'],
        ['antigroupstatus.js', 'handleAntiGroupStatus'],
        ['antigm.js', 'handleAntiGM'],
        ['antibot.js', 'handleAntiBot'],
        ['antibug.js', 'handleAntiBug']
    ];

    const moderateEditedEnvelope = async editedEnvelope => {
        // Normal anti-systems intentionally ignore ordinary bot-sent
        // messages. An authenticated edit is different: changing an
        // already-allowed message can create a violation.
        editedEnvelope.__editModeration = true;

        // Resolve the original message before moderation. An edit notification
        // is a transport event; its outer key can be CODY's own key even when
        // the original group message belonged to another participant.
        const transportKey = editedEnvelope.key || {};
        let original = editOriginalKeys.get(`${transportKey.remoteJid}:${transportKey.id}`) || null;
        try {
            if (!original && transportKey.remoteJid && transportKey.id) {
                original = await customStore?.loadMessage?.(transportKey.remoteJid, transportKey.id, sock);
                if (!original && customStore?.messages?.get) {
                    original = customStore.messages.get(`${transportKey.remoteJid}:${transportKey.id}`);
                }
            }
        } catch (error) {
            console.error('[EDIT ORIGINAL LOOKUP ERROR]', error?.message || error);
        }
        const originalKey = original?.key;
        const effectiveKey = mergeEditAuthorKey(transportKey, originalKey);
        editedEnvelope.key = effectiveKey;
        editedEnvelope.__deleteKey = { ...effectiveKey };

        const signature = `${effectiveKey.remoteJid || ''}:${effectiveKey.id || ''}:${JSON.stringify(editedEnvelope.message || {})}`;
        if (editedModerationSeen.has(signature)) return null;
        editedModerationSeen.set(signature, Date.now());

        const moderated = await smsg(sock, editedEnvelope, customStore);
        if (!moderated) return null;
        const chat = moderated.chat || editedEnvelope.key?.remoteJid;
        if (!chat) return moderated;
        if (!require('./src/Plugin/moderationControl').isModerationEnabled(chat)) {
            try {
                await require('./src/Commands/Converter/view-once.js').handleAutoVV?.(
                    sock, moderated, editedEnvelope, customStore
                );
            } catch (err) {
                console.error('[AUTOVV EDIT ERROR]', err?.message || err);
            }
            return moderated;
        }
        // AntiVV still evaluates the original edit first. AutoVV runs afterward
        // regardless, using the Store so a delete cannot discard the media copy.
        try {
            await require('./src/Commands/Admin/antivv.js').handleAntiVV?.(
                sock, moderated, editedEnvelope
            );
        } catch (err) {
            console.error('[ANTIVV EDIT ERROR]', err?.message || err);
        }
        try {
            await require('./src/Commands/Converter/view-once.js').handleAutoVV?.(
                sock, moderated, editedEnvelope, customStore
            );
        } catch (err) {
            console.error('[AUTOVV EDIT ERROR]', err?.message || err);
        }
        for (const [moduleName, handlerName] of editAntiHandlers) {
            try {
                const anti = require(`./src/Commands/Admin/${moduleName}`);
                await anti?.[handlerName]?.(sock, moderated, editedEnvelope);
            } catch (err) {
                console.error(`[${handlerName.toUpperCase()} EDIT ERROR]`, err?.message || err);
            }
        }
        return moderated;
    };

    const claimEditEvent = (key, edited) => {
        const signature = createEditSignature(key, edited);
        const now = Date.now();
        const seenAt = editEventSeen.get(signature);
        if (seenAt && now - seenAt < 30_000) return false;
        editEventSeen.set(signature, now);
        return true;
    };

    // One routed edit is one logical message. Keep a unique virtual id so
    // downstream dedupe (for example _plogmeHandled) does not drop an edit of
    // a message that was already processed before the edit arrived.
    let editRouteSequence = 0;
    const routeEditedMessage = async (key, edited) => {
        if (!shouldRouteEditedMessage(key, edited, MARKER)) return;
        const synthetic = buildEditedRouteEnvelope(key, edited, createEditRouteId(key, ++editRouteSequence));
        await handleUpsert({ messages: [synthetic], type: 'notify' });
    };

    // carry uptime over from an update restart (@crysnovax—FIX06-08-26)
    try {
        if (global.crysStats) require('./src/Plugin/uptime').restoreOnBoot(global.crysStats);
    } catch (e) {}

    // live console streaming → web panel (Render-style console) (@crysnovax—FIX09-08-26)
    try { require('./src/Plugin/consoleBridge').setupConsoleBridge(io); } catch (e) { console.error('[CONSOLE BRIDGE] init error:', e.message); }

    // restore pending temp kicks + start join-request auto-approval (@crysnovax—FIX06-08-26)
    try { require('./src/Plugin/tkick').setupTkicks(sock); } catch (e) { console.error('[TKICK] restore error:', e.message); }
    try { require('./src/Plugin/autoApprove').setupAutoApprove(sock); } catch (e) { console.error('[AUTO-APPROVE] init error:', e.message); }

const originalSend = sock.sendMessage.bind(sock);
const traceOutboundSends = process.env.CODY_TRACE_WA_SENDS === '1';
attachOutboundAckTrace(sock, { enabled: traceOutboundSends });
const submitOutbound = async (jid, content, options) => {
    const presenceEnabled = getVar('CODY_PRESENCE_INDICATOR', true) !== false;
    const shouldShowPresence = presenceEnabled && jid !== 'status@broadcast';
    if (shouldShowPresence) {
        await prepareReplyPresence(sock, jid, content);
    }
    try {
        const result = await originalSend(jid, content, options);
        if (traceOutboundSends) {
            console.log(`[SEND TRACE] local relay completed ${JSON.stringify(summarizeOutboundSend({ jid, content, result }))}`);
        }
        return result;
    } catch (error) {
        console.error(`[SEND PIPE ERROR] ${JSON.stringify(summarizeOutboundSend({ jid, content, error }))}`);
        throw error;
    } finally {
        if (shouldShowPresence) {
            await clearReplyPresence(sock, jid, content);
        }
    }
};
sock.sendMessage = async (jid, content, options = {}) => {
    options = withMediaChannelDefault(content, options);
    try {
        if (jid === 'status@broadcast') {
            content = formatCommandContent(content, resolvePrefix(), getAll());
            return submitOutbound(jid, content, options);
        }

        const processText = async (inputText) => {
            if (!inputText || typeof inputText !== 'string') return inputText;
            let text = inputText;

            const targetLang = getLang(jid);
            if (targetLang && text.trim().length > 0) {
                const skipPatterns = ['.setlang', '.tr', 'Usage:'];
                const hasCommandHelp = hasRegisteredCommandPrefix(text, getAll());
                if (!hasCommandHelp && !skipPatterns.some(p => text.includes(p))) {
                    const cacheKey = `${text}|${targetLang}`;
                    let translatedText = translationCache.get(cacheKey);
                    if (!translatedText) {
                        try {
                            const result = await translate(text, targetLang);
                            if (result?.translated) {
                                translatedText = result.translated;
                                translationCache.set(cacheKey, translatedText);
                                setTimeout(() => translationCache.delete(cacheKey), CACHE_TTL);
                            }
                        } catch (err) {
                            console.error('[TRANSLATE ERROR]', err.message);
                        }
                    }
                    if (translatedText) text = translatedText;
                }
            }

            text = formatCommandPrefixes(text, resolvePrefix(), getAll());

            const font = botFont.getFont(jid);
            if (font && styles[font]) {
                text = styles[font](text);
            }
            return text;
        };

        if (content?.text) {
            content.text = await processText(content.text);
            content.text = (content.text || '') + MARKER;
        }

        if (content?.caption) {
            content.caption = await processText(content.caption);
            content.caption = (content.caption || '') + MARKER;
        }

        // Legacy help strings across the command catalog often hardcode '.'.
        // Render registered command tokens with the active PREFIX at the shared
        // send boundary so every command and alias stays correct.
        content = formatCommandContent(content, resolvePrefix(), getAll());

        // Keep ordinary WhatsApp sends on the standard wire format. These
        // experimental metadata flags are now explicit opt-ins; applying them
        // to every DM/group message can make a server-accepted local send look
        // successful while clients silently discard the unsupported envelope.
        content = decorateOutboundContent(content, jid, {
            aiBadgeEnabled: getVar('AI_BADGE', false),
            secureMetaLabelEnabled: getVar('SECURE_META_LABEL', false)
        });

        // ─────────────────────────────────────────────────────────────
       
        // ─────────────────────────────────────────────────────────────
        const isMediaMessage = !!(
            content?.image ||
            content?.video ||
            content?.caption
        );

        if (isMediaMessage && !options.skipVerified) {
            // Library now handles the verified badge context + synthetic
            // quoted fallback internally via the verifiedMe flag
            content.verifiedMe = true;
        }

    } catch (err) {
        console.error('[SEND OVERRIDE ERROR]', err.message);
    }
    return submitOutbound(jid, content, options);
};

installClientModeSendGate(sock);

    setupStatusHandler(sock);
    attachRawIncomingTrace(sock);

    // Polyfill: attach sendRichText to sock so eval/commands can call it
    if (!sock.sendRichText) {
        sock.sendRichText = function sendRichText(jid, content, opts) {
            return this.sendMessage(jid, content, opts);
        };
    }

const { patchGroupEvents } = require('./src/Plugin/groupEventsPatch');
patchGroupEvents(sock);

const { setupPromotionGuard } = require('./src/Plugin/promotionGuard');
setupPromotionGuard(sock);

    const econ = require('./src/Commands/Economy/econ.js');
  //  econ.startNotifChecker(sock);

    try {
        const autonews = require('./src/Commands/Owner/ཽ.js');
        autonews.startAutoNews(sock);
    } catch (err) {
        console.error('[AUTONEWS] Init error:', err.message);
    }

    sock.ev.on('call', async (calls) => {
        try {
            const blockedBySaveMode = new Set();
            const savemode = require('./src/Commands/Owner/savemode.js');
            if (savemode?.handleSaveModeCall) {
                for (const call of calls || []) {
                    const blocked = await savemode.handleSaveModeCall(sock, call, customStore);
                    if (blocked) blockedBySaveMode.add(call.id);
                }
            }

            const { loadConfig, handleIncomingCall } = require('./src/Plugin/anticallManager');
            const config = loadConfig();
            const ownerJid = `${config.owner || process.env.OWNER_NUMBER}@s.whatsapp.net`;

            for (const call of calls || []) {
                if (call.status !== 'offer' || blockedBySaveMode.has(call.id)) continue;

                const result = await handleIncomingCall(sock, call, config);
                if (result?.unknown) {
                    const normalizedCaller = result.callerJid || call.from;
                    const dmMsg = `📵 *Unknown call blocked*\nCaller JID: \`${normalizedCaller}\`\n\n_To block: *.anticall reject add ${normalizedCaller}*_\n_To whitelist: *.anticall whitelist [...]`;
                    await sock.sendMessage(ownerJid, { text: dmMsg }).catch(err => {
                        console.error('[ANTICALL OWNER NOTICE ERROR]', err?.message || err);
                    });
                }
            }
        } catch (err) {
            console.error('[ANTICALL ERROR]', err.message);
        }
    });

    try {
        bindMessageCache(customStore, sock.ev);
    } catch (err) {
        console.error('[MESSAGE CACHE BIND ERROR]', err?.message || err);
    }

    try {
        const vv = require('./src/Commands/Converter/view-once.js');
        if (vv?.setup) vv.setup(sock, customStore);
    } catch {}

    try {
        const muteCmd = require('./src/Commands/Admin/Mute.js');
        if (muteCmd?.setupMuteSchedules) muteCmd.setupMuteSchedules(sock);
    } catch {}
    try {
        setupSpamSchedules(sock);
    } catch (error) {
        console.error('[SPAMGS SCHEDULE RESTORE]', error?.message || error);
    }

    sock.ev.on('presence.update', ({ id, presences }) => {
        if (!global.onlineUsers) global.onlineUsers = new Set();
        for (const [jid, presence] of Object.entries(presences)) {
            if (['available', 'composing', 'recording'].includes(presence.lastKnownPresence)) {
                global.onlineUsers.add(jid);
            } else {
                global.onlineUsers.delete(jid);
            }
        }
    });

    const handleUpsert = async (chatUpdate) => {
        try {
            const upsertedMessages = Array.isArray(chatUpdate?.messages) ? chatUpdate.messages : [];
            const upsertType = chatUpdate?.type || 'unknown';
            console.log(`[MSG PIPE] messages.upsert received type=${upsertType} count=${upsertedMessages.length}`);
            for (const incoming of upsertedMessages) {
                try {
                    // Cache every raw envelope before selecting a single
                    // routable message. A batch can contain a view-once
                    // message that is not the command selected below, and
                    // quoted recovery still needs that original WebMessageInfo.
                    if (incoming?.key?.remoteJid && incoming?.key?.id
                        && !incoming.__codyEditRouted
                        && !extractEditedMessage(incoming?.message)
                        && !findSecretEncrypted(incoming?.message)) {
                        editOriginalKeys.set(
                            `${incoming.key.remoteJid}:${incoming.key.id}`,
                            { key: { ...incoming.key }, timestamp: Date.now() }
                        );
                    }
                    // Do not replace the original message in the cache with an
                    // edit transport envelope; moderation needs its author key
                    // to delete and mention the actual culprit.
                    if (!incoming.__codyEditRouted && !extractEditedMessage(incoming?.message) && !findSecretEncrypted(incoming?.message)) {
                        require('./library/quoted.js').cacheMessage?.(incoming);
                    }
                    // A view-once stub carries no content at all: WhatsApp's
                    // view_once fanout never delivers the media to linked
                    // devices, so neither the Store nor a later quote has a
                    // media key. Ask the phone for the real stanza now, while
                    // it is online; the answer lands as a normal upsert and
                    // AutoVV/.vv can then use the stored original.
                    if (incoming?.key?.isViewOnce && !incoming?.message) {
                        try {
                            require('./src/Commands/Converter/view-once.js')
                                .requestEarlyViewOnceResend?.(sock, incoming);
                        } catch (err) {
                            console.error('[VV EARLY RESEND ERROR]', err?.message || err);
                        }
                    }
                } catch (err) {
                    console.error('[DELETED MESSAGE CACHE ERROR]', err?.message || err);
                }
            }
            // A single upsert may carry several envelopes. Never let a leading
            // status/control envelope mask a later user command in that batch.
            // Prefer a non-self command text when present, then the first
            // routable non-status message. Status-only batches remain untouched.
            const prefixForBatch = resolvePrefix();
            const mek = selectMessageForProcessing(upsertedMessages, prefixForBatch);
            const selectedBody = mek?.message?.conversation || mek?.message?.extendedTextMessage?.text || '';
            const commandMessage = Boolean(mek && !mek.key?.fromMe && typeof selectedBody === 'string' &&
                selectedBody.trimStart().startsWith(String(prefixForBatch ?? '')));
            if (!mek || !mek.message) {
                console.log(`[MSG PIPE] no routable non-status message type=${upsertType} count=${upsertedMessages.length}`);
                return;
            }
            console.log(`[MSG PIPE] selected message type=${upsertType} batch=${upsertedMessages.length} ` +
                `messageType=${Object.keys(mek.message || {}).slice(0, 6).join(',') || 'none'} ` +
                `isCommand=${commandMessage}`);
            let decryptedSecretEdit = false;

            // Newer WhatsApp clients can deliver human edits as a
            // SecretEncryptedMessage instead of a plaintext ProtocolMessage.
            // Authenticate/decrypt it before any command or anti-system sees
            // the envelope. Failed authentication is left untouched so it
            // cannot be treated as an ordinary user message.
            if (!mek.__codyEditRouted && findSecretEncrypted(mek.message)) {
                const decrypted = await decryptSecretEdit(mek, customStore, sock).catch(err => {
                    console.error('[SECRET EDIT DECRYPT ERROR]', err?.message || err);
                    return false;
                });
                if (!decrypted) return;
                decryptedSecretEdit = true;
            }
            if (mek.key?.remoteJid === 'status@broadcast') {
                try {
                    if (!mek.__codyEditRouted && mek.key?.id) storeBestMessage(customStore, mek);
                } catch (err) {
                    console.error('[STATUS STORE ERROR]', err?.message || err);
                }
                try {
                    require('./src/Commands/Tools/antidelete.js').cacheMessage?.(mek);
                } catch (err) {
                    console.error('[ANTIDELETE STATUS CACHE ERROR]', err?.message || err);
                }
                return;
            }

            // Human edits arrive as a protocol message in messages.upsert,
            // while edits generated by our own send/edit helpers can arrive as
            // messages.update. Feed both forms to the same anti-edit module.
            const editedMessage = mek.__codyEditRouted ? null : extractEditedMessage(mek.message);
            if (editedMessage) {
                const normalizedEdit = normalizeEditUpdate({ key: mek.key, message: mek.message });
                const editKey = normalizedEdit.key || mek.key;
                const editedEnvelope = { key: editKey, message: editedMessage, __rawMessage: editedMessage };
                if (claimEditEvent(editKey, editedMessage)) {
                    try {
                        const antiedit = require('./src/Commands/Tools/antiedit.js');
                        if (antiedit?.onEdit) {
                            await antiedit.onEdit(sock, [{
                                key: editKey,
                                message: { editedMessage },
                                update: { ...editKey, message: editedMessage }
                            }], customStore);
                        }
                    } catch (err) {
                        console.error('[ANTIEDIT ROUTE ERROR]', err?.message || err);
                    }
                    let moderatedEdit = null;
                    try {
                        moderatedEdit = await moderateEditedEnvelope(editedEnvelope);
                    } catch (err) {
                        console.error('[EDIT MODERATION ERROR]', err?.stack || err?.message || err);
                    }
                    if (moderatedEdit) {
                        try {
                            await routeEditedMessage(editedEnvelope.key || editKey, editedMessage);
                        } catch (err) {
                            console.error('[EDIT ROUTE ERROR]', err?.stack || err?.message || err);
                        }
                    }
                }
                return;
            }

            // SecretEncryptedMessage edits are delivered as upserts, so they
            // do not pass through plogme's messages.update edit hook. Feed
            // the authenticated/decrypted edit to antiedit using the same
            // normalized shape as plaintext update events.
            if (decryptedSecretEdit) {
                const decryptedMessage = mek.message;
                const normalized = normalizeEditUpdate({
                    key: mek.key,
                    update: { message: { editedMessage: { message: decryptedMessage } } }
                });
                const secretKey = normalized?.key || mek.key;
                const secretEnvelope = { key: secretKey, message: decryptedMessage, __rawMessage: decryptedMessage };
                if (claimEditEvent(secretKey, decryptedMessage)) {
                    try {
                        const antiedit = require('./src/Commands/Tools/antiedit.js');
                        await antiedit?.onEdit?.(sock, [normalized], customStore);
                    } catch (err) {
                        console.error('[SECRET ANTIEDIT ROUTE ERROR]', err?.message || err);
                    }
                    let moderatedSecret = null;
                    try {
                        moderatedSecret = await moderateEditedEnvelope(secretEnvelope);
                    } catch (err) {
                        console.error('[SECRET EDIT MODERATION ERROR]', err?.stack || err?.message || err);
                    }
                    if (moderatedSecret) {
                        try {
                            await routeEditedMessage(secretEnvelope.key || secretKey, decryptedMessage);
                        } catch (err) {
                            console.error('[SECRET EDIT ROUTE ERROR]', err?.stack || err?.message || err);
                        }
                    }
                }
                return;
            }

            if (mek.message) {
                mek.__rawMessage = mek.message;
            }
            if (mek.message?.ephemeralMessage) {
                mek.message = mek.message.ephemeralMessage.message;
            }

            console.log('[MSG PIPE] serialization start');
            const m = await smsg(sock, mek, customStore);
            if (!m) {
                console.warn('[MSG PIPE] serialization returned no message');
                return;
            }
            console.log(`[MSG PIPE] serialization ok hasText=${Boolean(m.text || m.body)} chatKind=${
                m.isGroup ? 'group' : (String(m.chat || '').endsWith('@lid') ? 'lid' : 'direct')
            }`);

            try {
                require('./src/Plugin/groupActivity').trackGroupMessage(m, mek);
            } catch (err) {
                console.error('[GROUP ACTIVITY TRACKER ERROR]', err?.message || err);
            }

            // CODY emits its own RichMenu and richResponse messages when
            // emitOwnEvents is enabled. Those outgoing envelopes contain the
            // same CTA/table text as the menu and must never be interpreted as
            // a new button tap. Real self-chat taps arrive as conversation or
            // interactive-response messages, not richResponse envelopes.
            const ownRichResponse = Boolean(mek.key?.fromMe && (
                mek.message?.richResponseMessage ||
                mek.message?.botForwardedMessage?.message?.richResponseMessage
            ));
            // Native rich grids can be emitted as a `cards` envelope rather
            // than richResponseMessage. In self-chat that envelope is echoed
            // back as fromMe; parsing its poolcard button IDs as a new command
            // caused the old rich-card fallback to answer every pool message.
            const ownRichCard = Boolean(mek.key?.fromMe && (
                mek.message?.cards ||
                mek.message?.botForwardedMessage?.message?.cards
            ));
            if (ownRichResponse || ownRichCard) return;

            // Poolcard CTA replies can bypass normal command parsing, so route
            // only poolcard callbacks directly. Deployment callbacks are removed.
            const rawPoolcardCommand = normalizePoolcardButtonMessage(mek.message);
            if (rawPoolcardCommand) {
                try {
                    const callbackAuth = directCallbackAuthorization(m);
                    if (!callbackAuth.isOwner && !callbackAuth.isSudo && !callbackAuth.isDual) return;
                    const directArgs = rawPoolcardCommand.replace(/^\.poolcard\s*/i, '').trim().split(/\s+/).filter(Boolean);
                    const directReply = text => sock.sendMessage(m.chat, { text: String(text) }, { quoted: m });
                    const poolcard = require('./src/Commands/Owner/poolcard.js');
                    await poolcard.execute(sock, m, {
                        args: directArgs,
                        text: directArgs.join(' '),
                        command: 'poolcard',
                        prefix: '.',
                        reply: directReply,
                        isOwner: callbackAuth.isOwner,
                        isSudo: callbackAuth.isSudo,
                        isDual: callbackAuth.isDual,
                        isGroup: m.isGroup,
                        store: customStore
                    });
                    return;
                } catch (err) {
                    console.error('[POOLCARD DIRECT LISTENER ERROR]', err.message);
                }
            }

            // ── SAVE MODE — auto-block unsaved contacts that DM the bot (@crysnovax—FIX06-08-26) ──
            try {
                if (getVar('SAVE_MODE', false)) {
                    const savemode = require('./src/Commands/Owner/savemode.js');
                    if (savemode?.handleSaveMode) {
                        const wasBlocked = await savemode.handleSaveMode(sock, m, customStore);
                        if (wasBlocked) return;
                    }
                }
            } catch {}

            try {
                const antiedit = require('./src/Commands/Tools/antiedit.js');
                if (antiedit?.cacheOriginal) antiedit.cacheOriginal(mek.key.id, mek.message);
            } catch (err) {}

            // AUTO_READ from .env must actually take effect: the runtime var
            // wins, but the deploy/env value is the fallback instead of a hard
            // `false`. (@crysnovax—FIX22-09-26)
            const envAutoRead = config?.mode?.autoRead ?? false;
            const shouldAutoRead = m.isGroup
                ? getVar('AUTO_READ_GROUP', envAutoRead)
                : getVar('AUTO_READ', envAutoRead);
            if (shouldAutoRead) {
                await sock.readMessages([mek.key]).catch(() => {});
            }

            // ========== STORE MESSAGE WITH TIMESTAMP (48 HOUR TTL) ==========
            // A routed edit must not replace the stored original. Modern edits
            // are SecretEncryptedMessage payloads that need the original
            // messageSecret to decrypt; overwriting it makes every later edit
            // of the same message fail.
            if (!mek.__codyEditRouted && mek.key?.remoteJid && mek.key?.id) {
                storeBestMessage(customStore, mek);
            }

            try {
                const antidelete = require('./src/Commands/Tools/antidelete.js');
                if (antidelete?.cacheMessage) antidelete.cacheMessage(mek);
            } catch {}

            global.crysStats.messages++;

            io.emit('new-message', {
                from: m.sender,
                chat: m.chat,
                text: m.text || '[Media]',
                isGroup: m.isGroup,
                time: Date.now()
            });
//WARNING ⚠️ PLEASE DON'T UNCOMMENT NO MATTER WHO 
        //   if (m.text && m.text.startsWith('\u200E\u200E\u200E\u200E\u200E') && m.isGroup) {
        //       try {
                //    const metadata = await sock.groupMetadata(m.chat);
            //        const participants = metadata.participants.map(p => p.id);
        //           if (participants.length) {
               //         await sock.sendMessage(m.chat, {
                      //     text: m.text.slice(2) || '\u200E',
     //                      mentions: participants
              //       }, { quoted: m });
           //      }
      //          } catch {}
             //   return;
       //     }

            try {
                const mutePlugin = require('./src/Commands/Group/muteuser.js');
                if (mutePlugin?.handleMutedMessage) {
                    const wasDeleted = await mutePlugin.handleMutedMessage(sock, m, m.isGroup);
                    if (wasDeleted) return;
                }
            } catch {}

            // full sticker mute per user (@crysnovax—FIX06-08-26)
            try {
                const muteallsticker = require('./src/Commands/Group/muteallsticker.js');
                if (muteallsticker?.handleMutedSticker) {
                    const wasDeleted = await muteallsticker.handleMutedSticker(sock, m, m.isGroup);
                    if (wasDeleted) return;
                }
            } catch {}

            // single-sticker ban — only that exact sticker gets deleted (@crysnovax—FIX06-08-26)
            try {
                const mutesticker = require('./src/Commands/Group/mutesticker.js');
                if (mutesticker?.handleMutedSticker) {
                    const wasDeleted = await mutesticker.handleMutedSticker(sock, m, m.isGroup);
                    if (wasDeleted) return;
                }
            } catch {}

            // media mutes: single-item bans and per-user mutes for images,
            // videos, audio files, and voice notes.
            for (const [modulePath, handlerName] of [
                ['./src/Commands/Group/muteimage.js', 'handleMutedImage'],
                ['./src/Commands/Group/muteallimage.js', 'handleMutedAllImage'],
                ['./src/Commands/Group/mutevideo.js', 'handleMutedVideo'],
                ['./src/Commands/Group/muteallvideo.js', 'handleMutedAllVideo'],
                ['./src/Commands/Group/muteaudio.js', 'handleMutedAudio'],
                ['./src/Commands/Group/muteallaudio.js', 'handleMutedAllAudio'],
                ['./src/Commands/Group/mutevoice.js', 'handleMutedVoice'],
                ['./src/Commands/Group/muteallvoice.js', 'handleMutedAllVoice']
            ]) {
                try {
                    const handler = require(modulePath)?.[handlerName];
                    if (handler && await handler(sock, m, m.isGroup)) return;
                } catch {}
            }

            try {
                const typingMode = getVar('FAKE_TYPING', 'off');
                const bodyCheck = (m.text || m.body || '').trim();
                const { shouldFakeTyping, sendFakeTyping } = require('./library/fake-typing');
                const { getCommand } = require('./src/Plugin/crysCmd');
                if (shouldFakeTyping(typingMode, bodyCheck, resolvePrefix(), getCommand)) {
                    await sendFakeTyping(sock, m.chat || m.key?.remoteJid);
                }
            } catch {}

            try {
                const autoRecording = getVar('AUTO_RECORDING', config?.mode?.autoRecording ?? false);
                if (autoRecording) {
                    await sock.sendPresenceUpdate('recording', m.key.remoteJid);
                }
            } catch {}
            // Welcome Flow - new contact greeting
try {
    const greet = require('./src/Commands/Bot/greet.js');
    // Check if this is a new contact
    const isGroup = m.key?.remoteJid?.includes('@g.us');
    const sender = m.sender;
    await greet.handleNewContact(sock, sender, isGroup);
    
    // Handle greet button clicks
    const handled = await greet.handleGreetButton(sock, m);
    if (handled) return;
} catch {}

            // ========== AFK SYSTEM ==========
            const afkCmd = require('./src/Commands/Owner/afk.js');
            const AFK_MARKER = afkCmd.MARKER;
           
            if (m.mtype === 'reactionMessage') return;
            if (m.body && m.body.includes(AFK_MARKER)) {
                // This marker is appended to outgoing text and normally keeps
                // other handlers from reprocessing echoes. Still allow marked
                // messages from other senders through AntiLink and AntiTag.
                if (m.key?.fromMe || m.fromMe) return;
                const markerModerationEnabled = !m.isGroup || require('./src/Plugin/moderationControl').isModerationEnabled(m.chat);
                if (markerModerationEnabled) {
                    try { await require('./src/Commands/Admin/antilink.js').handleAntiLink?.(sock, m, mek); } catch (err) { console.error('[ANTILINK ERROR]', err.message); }
                    try { await require('./src/Commands/Admin/antitag.js').handleAntiTag?.(sock, m); } catch (err) { console.error('[ANTITAG ERROR]', err.message); }
                }
                return;
            }

            const _afkSender = await afkCmd.resolveSenderPhoneJid(sock, m);
            if (_afkSender && afkCmd.disableAfk(_afkSender, m.chat)) {
                await sock.sendMessage(m.chat, { text: '```Welcome back!```' + AFK_MARKER }, { quoted: m });
            }

            const afkUser = await afkCmd.isAfkUserMentioned(m, mek, sock);
            const senderIsAfkUser = afkUser && await afkCmd.isSameIdentity(sock, afkUser, _afkSender);
            if (afkUser && !senderIsAfkUser) {
                const data = afkCmd.getAfk(afkUser, m.chat);
                if (data) {
                    const elapsed = Date.now() - data.timestamp;
                    const mins = Math.floor(elapsed / 60000);
                    const hrs = Math.floor(mins / 60);
                    const days = Math.floor(hrs / 24);
                    let timeAgo = '';
                    if (days > 0) timeAgo = `${days}d ${hrs % 24}h`;
                    else if (hrs > 0) timeAgo = `${hrs}h ${mins % 60}m`;
                    else timeAgo = `${mins}m`;

                    const notice = `╭─❍ *AFK NOTICE* 𓉤\n│\n│ 𓃼 @${afkUser.split('@')[0]}\n│ ⓘ Reason : ${data.reason}\n│ 𓄄 Last seen : ${timeAgo} ago\n│ ✐ Mentions : [...]`;
                    await sock.sendMessage(m.chat, { text: notice + AFK_MARKER, mentions: [afkUser] }, { quoted: m });
                    afkCmd.incrementMention(afkUser, m.chat);
                }
            }

            // ── PASSIVE MODERATION HOOKS ────────────────────────────────
            // /antis controls message moderation only. Participant-management
            // protections such as AntiRaid and AntiPromote remain independent.
            const moderationAntisEnabled = !m.isGroup || require('./src/Plugin/moderationControl').isModerationEnabled(m.chat);
            if (!mek.__codyEditRouted && moderationAntisEnabled) {
            // Runs exactly ONCE per message, and early enough that no
            // reply-driven consumer (greet button, shazam, tic-tac-toe,
            // plogme toggle) or the command router can short-circuit the
            // event before it. Previously these ran last, so a user could
            // bypass anti-link / anti-forward / anti-viewonce /
            // anti-groupstatus just by replying to a game or a shazam result.
            // src/Plugin/crysMsg.js must NOT re-run these: doing so made every
            // violation delete + notify twice.
            try { await require('./src/Commands/Admin/antigm.js').handleAntiGM?.(sock, m, mek); } catch (err) { console.error('[ANTIGM ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antigroupstatus.js').handleAntiGroupStatus?.(sock, m, mek); } catch (err) { console.error('[ANTIGROUPSTATUS ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antibug.js').handleAntiBug?.(sock, m, mek); } catch (err) { console.error('[ANTIBUG ERROR]', err?.stack || err?.message || String(err)); }
            try { await require('./src/Commands/Admin/antibot.js').handleAntiBot?.(sock, m, mek); } catch (err) { console.error('[ANTIBOT ERROR]', err?.stack || err?.message || String(err)); }
            try { await require('./src/Commands/Admin/antiimage.js').handleAntiImage?.(sock, m, mek); } catch (err) { console.error('[ANTIIMAGE ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antivideo.js').handleAntiVideo?.(sock, m, mek); } catch (err) { console.error('[ANTIVIDEO ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antiaudio.js').handleAntiAudio?.(sock, m, mek); } catch (err) { console.error('[ANTIAUDIO ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antilocation.js').handleAntiLocation?.(sock, m, mek); } catch (err) { console.error('[ANTILOCATION ERROR]', err.message); }
            try { await require('./src/Commands/Admin/anticontact.js').handleAntiContact?.(sock, m, mek); } catch (err) { console.error('[ANTICONTACT ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antivoice.js').handleAntiVoice?.(sock, m, mek); } catch (err) { console.error('[ANTIVOICE ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antidoc.js').handleAntiDoc?.(sock, m, mek); } catch (err) { console.error('[ANTIDOC ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antipoll.js').handleAntiPoll?.(sock, m, mek); } catch (err) { console.error('[ANTIPOLL ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antievent.js').handleAntiEvent?.(sock, m, mek); } catch (err) { console.error('[ANTIEVENT ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antinewcomer.js').handleAntiNewcomer?.(sock, m, mek); } catch (err) { console.error('[ANTINEWCOMER ERROR]', err.message); }
            try { await require('./src/Commands/Admin/nosticker.js').handleNoSticker?.(sock, m, mek); } catch (err) { console.error('[NOSTICKER ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antiforward.js').handleAntiForward?.(sock, m, mek); } catch (err) { console.error('[ANTIFORWARD ERROR]', err.message); }
            try { await require('./src/Commands/Admin/antilink.js').handleAntiLink?.(sock, m, mek); } catch (err) { console.error('[ANTILINK ERROR]', err.message); }
            try { await require('./src/Commands/Admin/slowmode.js').handleSlowmode?.(sock, m, mek); } catch (err) { console.error('[SLOWMODE ERROR]', err.message); }

            try {
                const antitag = require('./src/Commands/Admin/antitag.js');
                if (antitag?.handleAntiTag) await antitag.handleAntiTag(sock, m);
            } catch {}

            }
            // AntiVV deletes view-once messages in groups when enabled, independent
            // of /antis, so every view-once is removed even with moderation off.
            try { await require('./src/Commands/Admin/antivv.js').handleAntiVV?.(sock, m, mek); } catch (err) { console.error('[ANTIVV ERROR]', err.message); }
            // AutoVV is enabled by default and is independent of /antis group
            // moderation settings. A group can explicitly opt out with
            // `.autovv off`; the active Store is passed for sparse view-once payloads.
            try { await require('./src/Commands/Converter/view-once.js').handleAutoVV?.(sock, m, mek, customStore); } catch (err) { console.error('[AUTOVV ERROR]', err.message); }
            // ── DND — delete + reply when the bot is tagged (@crysnovax—FIX06-08-26) ──
            try {
                const mention = require('./src/Commands/Owner/mention.js');
                m.__privilegedMentionSuppressed = await mention.isPrivilegedBotMention(sock, m)
                    && mention.isMentionFilterEnabled(m.chat, plogmeCmd.isEnabled(m.chat));
                const dnd = require('./src/Commands/Group/dnd.js');
                if (dnd?.handleDndTag) await dnd.handleDndTag(sock, m);
            } catch {}

            // ── STICKER COMMAND HANDLER (dynamic prefix) ──
            try {
                if (m.mtype === 'stickerMessage') {
                    const { stickerCmds } = require('./src/Commands/Owner/setcmd.js');
                    const stickerData = m.message?.stickerMessage;
                    const fileSha256 = stickerData?.fileSha256;
                    if (fileSha256) {
                        const hash = Buffer.isBuffer(fileSha256) ? fileSha256.toString('hex') : String(fileSha256);
                        if (hash && stickerCmds[hash]) {
                            const boundCmd = stickerCmds[hash];
                            console.log(`[STICKER CMD] ${m.sender.split('@')[0]} -> ${boundCmd}`);
                            const cmdPrefix = getVar('PREFIX', '.');
                            m.body = `${cmdPrefix}${boundCmd}`;
                            m.text = `${cmdPrefix}${boundCmd}`;
                        }
                    }
                }
            } catch {}

            // ── EMOJI COMMAND HANDLER (dynamic prefix) ──
            try {
                const { emojiCmds } = require('./src/Commands/Owner/setemoji.js');
                let msgText = '';
                if (mek.message?.conversation) msgText = mek.message.conversation.trim();
                else if (mek.message?.extendedTextMessage?.text) msgText = mek.message.extendedTextMessage.text.trim();
                else msgText = (m.body || m.text || '').trim();

                const cleanText = msgText.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
                const matchedCmd = emojiCmds[cleanText] || emojiCmds[msgText];
                if (matchedCmd) {
                    console.log(`[EMOJI CMD] ${m.sender.split('@')[0]} emoji -> ${matchedCmd}`);
                    const cmdPrefix = getVar('PREFIX', '.');
                    m.body = `${cmdPrefix}${matchedCmd}`;
                    m.text = `${cmdPrefix}${matchedCmd}`;
                }
            } catch {}

            if (!mek.__codyEditRouted) {
                try {
                    const antispam = require('./src/Commands/Admin/antispam.js');
                    if (antispam?.handleAntiSpam) await antispam.handleAntiSpam(sock, m);
                } catch (err) { console.error('[ANTISPAM ERROR]', err.message); }
            }

            try {
                const mention = require('./src/Commands/Owner/mention.js');
                const { mentionConfig } = mention;
                const botMentioned = await mention.isBotExplicitlyMentioned(sock, m);
                const privilegedTargetMentioned = await mention.isPrivilegedMentioned(sock, m);
                if (mentionConfig.active && (botMentioned || privilegedTargetMentioned)) {
                    // PLOGME owns the effective lifetime of the filter. With
                    // no explicit per-chat override, enabling PLOGME enables
                    // it automatically; disabling PLOGME always disables it.
                    const privilegedMention = await mention.isPrivilegedSender(sock, m);
                    const triangleInteraction = await mention.isPrivilegedTriangleInteraction?.(sock, m);
                    const suppressed = triangleInteraction || (privilegedMention && mention.isMentionFilterEnabled(
                        m.chat,
                        plogmeCmd.isEnabled(m.chat)
                    ));
                    if (!suppressed && mentionConfig.action === 'react' && mentionConfig.emoji) {
                        await sock.sendMessage(m.chat, { react: { text: mentionConfig.emoji, key: m.key } }).catch(() => {});
                    } else if (!suppressed && mentionConfig.action === 'text' && mentionConfig.text) {
                        await sock.sendMessage(m.chat, { text: mentionConfig.text }, { quoted: m }).catch(() => {});
                    } else if (!suppressed && mentionConfig.action === 'sreact') {
                        const sreact = require('./src/Commands/Owner/sreact.js');
                        await sreact.sendStickerReaction(sock, m.chat, m.key, mentionConfig.sreactCount || 1).catch(error => {
                            console.error('[MENTION SREACT]', error.message);
                        });
                    } else if (!suppressed && mentionConfig.action === 'sticker' && mentionConfig.sticker) {
                        await mention.sendMentionSticker(sock, m.chat, { quoted: m }).catch(error => {
                            console.error('[MENTION STICKER]', error.message);
                        });
                    } else if (!suppressed && mentionConfig.action === 'voice' && mentionConfig.voice) {
                        await mention.sendMentionVoice(sock, m.chat, { quoted: m }).catch(error => {
                            console.error('[MENTION VOICE]', error.message);
                        });
                    } else if (!suppressed && mentionConfig.action === 'saudio' && mentionConfig.saudioSticker && mentionConfig.saudioAudio) {
                        await mention.sendMentionSaudio(sock, m.chat, { quoted: m }).catch(error => {
                            console.error('[MENTION SAUDIO]', error.message);
                        });
                    }
                }
            } catch (error) {
                console.error('[MENTION HANDLER]', error.message);
            }

            try {
                const { handleShazamReply } = require('./src/Commands/Search/shazam.js');
                const shazamReply = (txt) => sock.sendMessage(m.chat, { text: txt }, { quoted: m });
                const handled = await handleShazamReply(sock, m, shazamReply);
                if (handled) return;
            } catch {}

            try {
                const autoreact = require('./src/Commands/Owner/autoreact.js');
                if (autoreact.isEnabled() && !m.key.fromMe && m.text) {
                    const randomEmoji = autoreact.getRandomEmoji();
                    await sock.sendMessage(m.chat, { react: { text: randomEmoji, key: m.key } }).catch(() => {});
                }
            } catch (err) { console.error('[AUTOREACT ERROR]', err.message); }

            if (!mek.__codyEditRouted) {
                try {
                    const antiword = require('./src/Commands/Admin/antiword.js');
                    if (antiword?.handleAntiWord) await antiword.handleAntiWord(sock, m, mek);
                } catch (err) { console.error('[ANTIWORD ERROR]', err.message); }
            }

            try {
                const sscmd = require('./src/Commands/Owner/⎔.js');
                if (sscmd?.handleSSReply) await sscmd.handleSSReply(sock, m);
            } catch {}

            try {
                const ttt = require('./src/Commands/Games/ttt.js');
                if (ttt?.handleGameReply) {
                    const handled = await ttt.handleGameReply(sock, m);
                    if (handled) return;
                }
            } catch {}

            try { await require('./src/Commands/Converter/vvcmd.js').handleVVReply?.(sock, m); } catch (err) { console.error('[VV ERROR]', err.message); }

            const routedBody = m.text || m.body || '';
            const isCommandCandidate = typeof routedBody === 'string' &&
                routedBody.trim().startsWith(String(resolvePrefix() ?? ''));
            if (isCommandCandidate) console.log('[MSG PIPE] command router start');
            await handleMessage(sock, m, customStore);
            if (isCommandCandidate) console.log('[MSG PIPE] command router complete');

            // --- plogme hook (dedupe + short-circuit) — runs BEFORE the old
            //     chatbot brain so plogme takes priority when it handles ---
            try {
                const messageId = mek?.__codyEditRouteId || mek?.key?.id || (mek?.key?.remoteJid + ':' + (Date.now()));
                if (!_plogmeHandled.has(messageId)) {
                    const sendGitplogResponse = sock.sendMessage.bind(sock);
                    const plogmeHandled = await plogmeCmd.execute(sock, m, {
                        reply: async (txt, replyOptions = {}) => {
                            const mentions = Array.isArray(replyOptions?.mentions) ? replyOptions.mentions : undefined;
                            return sendAndRequireKey(sendGitplogResponse, m.chat, {
                                text: String(txt || '') + MARKER,
                                ...(mentions?.length ? { mentions } : {})
                            }, { quoted: m });
                        },
                        sendMessage: (jid, content, opts) => sendAndRequireKey(sendGitplogResponse, jid, content, opts)
                    });
                    if (plogmeHandled) {
                        _plogmeHandled.add(messageId);
                        return; // short-circuit other handlers
                    }
                }
            } catch (err) {
                console.error('[PLOGME HOOK ERROR]', err?.stack || err?.message || err);
            }

            // ── Legacy chatbot compatibility ─────────────────────────────
            // Existing users who enabled `.chatbot on` still receive the
            // legacy Core chatbot. It is skipped whenever PLOGME is enabled
            // for this chat, preventing duplicate automatic replies.
            try {
                const legacyHandled = await handleChatbotCompatibility(
                    sock,
                    m,
                    customStore,
                    { legacy: legacyChatbot, active: plogmeCmd }
                );
                if (legacyHandled) return;
            } catch (err) {
                console.error('[CHATBOT COMPAT ERROR]', err?.message || err);
            }

            try {
                if (m.isGroup && m.mentionedJid?.length) {
                    const botJid = (sock.user?.id || '').replace(/:\d+@/, '@');
                    const tagged = m.mentionedJid.some(j => j.replace(/:\d+@/, '@') === botJid);
                    if (tagged) {
                        const emoji = getVar('TAG_REACT_EMOJI') || process.env.TAG_REACT_EMOJI || '';
                        if (emoji) await sock.sendMessage(m.chat, { react: { text: emoji, key: m.key } }).catch(() => {});
                    }
                }
            } catch {}

        } catch (err) {
            const message = err?.message || String(err);
            const suppressedTransportError = ignoredErrors.some(text => message.includes(text));
            console.error(`[MSG PIPE] upsert handler ${suppressedTransportError ? 'transport error' : 'failed'}:`, err?.stack || message);
        }
    };
    sock.ev.on('messages.upsert', handleUpsert);

    const handleDeleteUpdates = async updates => {
        try {
            const antidelete = require('./src/Commands/Tools/antidelete.js');
            if (antidelete?.onDelete) await antidelete.onDelete(sock, updates, customStore);
        } catch {}
        try {
            const quoted = require('./library/quoted.js');
            if (quoted?.onDelete) await quoted.onDelete(sock, updates, customStore);
        } catch {}
    };

    // plogme 2.0.5 emits revocations from other users as messages.delete.
    // Older/self-generated revocations may still arrive as messages.update.
    sock.ev.on('messages.delete', async payload => {
        const keys = Array.isArray(payload) ? payload : (payload?.keys || []);
        await handleDeleteUpdates(keys.filter(Boolean).map(key => ({
            key,
            update: { message: null }
        })));
    });

  sock.ev.on('messages.update', async (updates) => {
  // Human edits are update events in current plogme. Rebuild the edited
  // message, send it through passive moderation once, keep antiedit working,
  // and then route the edited content through the full message pipeline.
  const routedEdits = [];
  const antieditEntries = [];
  try {
  const normalizedEdits = normalizePlogmeEditUpdates(updates);
  for (const entry of normalizedEdits) {
  const edited = extractEditedMessage(entry?.message || entry?.update);
  if (!edited || !entry?.key?.remoteJid || entry.key.remoteJid === 'status@broadcast') continue;
  if (!claimEditEvent(entry.key, edited)) continue;
  antieditEntries.push(entry);
  const editedEnvelope = { key: entry.key, message: edited, __rawMessage: edited };
  let moderatedEdit = null;
  try {
  moderatedEdit = await moderateEditedEnvelope(editedEnvelope);
  } catch (err) { console.error('[EDIT MODERATION ERROR]', err?.message || err); }
  if (moderatedEdit) {
  routedEdits.push({ key: editedEnvelope.key || entry.key, edited });
  }
  }
  } catch (err) { console.error('[EDIT MODERATION ERROR]', err?.message || err); }
  try {
  const antidelete = require('./src/Commands/Tools/antidelete.js');
            if (antidelete?.onDelete) await antidelete.onDelete(sock, updates, customStore);
        } catch {}
        if (antieditEntries.length) {
            try {
                const antiedit = require('./src/Commands/Tools/antiedit.js');
                if (antiedit?.onEdit) await antiedit.onEdit(sock, antieditEntries, customStore);
            } catch (err) { console.error('[ANTIEDIT ROUTE ERROR]', err?.message || err); }
        }
        try {
            const quoted = require('./library/quoted.js');
            if (quoted?.onDelete) await quoted.onDelete(sock, updates, customStore);
        } catch {}
        for (const route of routedEdits) {
            try {
                await routeEditedMessage(route.key, route.edited);
            } catch (err) {
                console.error('[EDIT ROUTE ERROR]', err?.stack || err?.message || err);
            }
        }
    });

    // ========== AUTO-CLEANUP EXPIRED MESSAGES (48 HOUR TTL) ==========
    setInterval(() => {
        const now = Date.now();
        let cleanedCount = 0;
        if (customStore.messages) {
            for (const [key, value] of customStore.messages.entries()) {
                if (value.timestamp && (now - value.timestamp) > MESSAGE_TTL) {
                    customStore.messages.delete(key);
                    cleanedCount++;
                } else if (!value.timestamp) {
                    // For old messages without timestamp, remove them
                    customStore.messages.delete(key);
                    cleanedCount++;
                }
            }
            if (cleanedCount > 0) {
                console.log(`🧹 Cleaned ${cleanedCount} expired messages from store (48h TTL)`);
            }
        }
    }, 60 * 60 * 1000); // Run every hour
};

setInterval(() => {
    try {
        const quoted = require('./library/quoted.js');
        if (quoted?.cleanUp) quoted.cleanUp();
    } catch {}
}, 60000);

module.exports.withMediaChannelDefault = withMediaChannelDefault;
