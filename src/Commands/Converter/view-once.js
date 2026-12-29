const fs = require('fs');
const path = require('path');
const { downloadContentFromMessage, downloadMediaMessage } = require('gitplog');
const { resolvePhoneJidWithMetadata } = require('../../Plugin/identityUtils');
const { stripBotMarkerDeep, stripQuotedDeep } = require('../../Plugin/antiText');
const { isViewOnce, unwrap: unwrapShared, findMedia: findSharedMedia } = require('../../Plugin/viewOnce');
const { recoverMessageByKey } = require('../../Plugin/messageRecovery');
const { mediaPayloadScore } = require('../../Plugin/messageCache');
const { sendInteractiveMedia } = require('../../Plugin/interactiveMedia');

const DATA_FILE = path.join(__dirname, '../../../database/vv-reactions.json');
const AUTOVV_FILE = path.join(__dirname, '../../../database/autovv.json');

let reactionTriggers = {};
let autoVVChats = {};
let listenerAttached = false;
const processedAutoVV = new Map();
const AUTO_VV_DEDUPE_TTL_MS = 10 * 60 * 1000;
const vvReactSockets = new WeakSet();

try {
  if (fs.existsSync(DATA_FILE)) {
    reactionTriggers = JSON.parse(fs.readFileSync(DATA_FILE));
  }
} catch {}
try {
  if (fs.existsSync(AUTOVV_FILE)) autoVVChats = JSON.parse(fs.readFileSync(AUTOVV_FILE, 'utf8'));
} catch {}

function saveTriggers() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(reactionTriggers, null, 2));
}
function saveAutoVV() {
  fs.mkdirSync(path.dirname(AUTOVV_FILE), { recursive: true });
  fs.writeFileSync(AUTOVV_FILE, JSON.stringify(autoVVChats, null, 2));
}
function isAutoVVEnabled(chat) {
  // Per-chat entries win. A missing entry follows the global `_all` flag,
  // which defaults to OFF. `/autovv on`
  // therefore affects only this chat, while `/autovv on all` flips `_all`.
  if (autoVVChats[chat] === true) return true;
  if (autoVVChats[chat] === false) return false;
  if (autoVVChats._all === true) return true;
  if (autoVVChats._all === false) return false;
  return false;
}
function getAutoVVMode() {
  // Global delivery mode for AutoVV: 'dm' (owner DM, default) or 'chat' (same chat).
  const mode = autoVVChats && typeof autoVVChats === 'object' ? autoVVChats._mode : null;
  return mode === 'chat' ? 'chat' : 'dm';
}
function ownerJidFor(sock) {
  const ownerNumber = String(process.env.OWNER_NUMBER || '').replace(/\D/g, '');
  if (ownerNumber) return `${ownerNumber}@s.whatsapp.net`;
  const botId = sock?.user?.id ? String(sock.user.id).split(':')[0].split('@')[0] + '@s.whatsapp.net' : null;
  return botId;
}
function unwrapViewOnce(message) {
  let content = message;
  let changed = true;
  while (changed && content) {
    changed = false;
    for (const key of ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage']) {
      if (content[key]?.message) {
        content = content[key].message;
        changed = true;
        break;
      }
    }
  }
  return content;
}
const VIEW_ONCE_KEYS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
const MEDIA_KEYS = ['imageMessage', 'videoMessage', 'stickerMessage', 'audioMessage', 'documentMessage'];

// WhatsApp puts `messageContextInfo`, `deviceSentMessage` and other bookkeeping
// keys alongside the media inside a view-once envelope, and their order is not
// stable. Picking `Object.keys(content)[0]` therefore resolved to a non-media
// key and the media was reported as unsupported.
function findMedia(content, seen = new WeakSet()) {
  if (!content || typeof content !== 'object' || seen.has(content)) return null;
  seen.add(content);
  for (const key of MEDIA_KEYS) {
    if (content[key]) return { type: key, media: content[key] };
  }
  for (const value of Object.values(content)) {
    const found = findMedia(value, seen);
    if (found) return found;
  }
  return null;
}

function findViewOnceText(content, seen = new WeakSet()) {
  if (!content || typeof content !== 'object' || seen.has(content)) return '';
  seen.add(content);
  if (typeof content.conversation === 'string' && content.conversation.trim()) return content.conversation;
  if (typeof content.extendedTextMessage?.text === 'string' && content.extendedTextMessage.text.trim()) return content.extendedTextMessage.text;
  if (typeof content.textMessage?.text === 'string' && content.textMessage.text.trim()) return content.textMessage.text;
  for (const [key, value] of Object.entries(content)) {
    if (key === 'contextInfo' || key === 'quotedMessage') continue;
    const found = findViewOnceText(value, seen);
    if (found) return found;
  }
  return '';
}

function buildMediaPayload(type, buffer, media, caption) {
  switch (type) {
    case 'imageMessage': return { image: buffer, caption };
    case 'videoMessage': return { video: buffer, caption, gifPlayback: media?.gifPlayback || false };
    case 'audioMessage': return { audio: buffer, mimetype: media?.mimetype || 'audio/ogg', ptt: media?.ptt || false };
    case 'documentMessage': return { document: buffer, mimetype: media?.mimetype || 'application/octet-stream', fileName: media?.fileName || 'view-once-file', caption };
    case 'stickerMessage': return { sticker: buffer };
    default: return null;
  }
}

async function sendUnlockedMedia(sock, targetJid, type, buffer, payload, options) {
  const mediaField = type === 'imageMessage' ? 'image' : type === 'videoMessage' ? 'video' : null;
  if (mediaField) {
    await sendInteractiveMedia(sock, targetJid, {
      type: mediaField,
      media: buffer,
      mimetype: payload?.mimetype,
      title: 'ⓘ CODY AI V2.0',
      body: 'View-once unlocked.',
      footer: type === 'videoMessage' ? 'vv • video' : 'vv • img',
      quoted: options?.quoted,
      fallbackCaption: payload?.caption,
      fallbackExtra: payload?.gifPlayback ? { gifPlayback: true } : undefined,
    });
    return;
  }
  await sock.sendMessage(targetJid, payload, options);
}

// Only the message the member actually sent may drive AutoVV. A reply carries
// the quoted message inside contextInfo.quotedMessage, so without this the hook
// fired on every reply to a view-once message and forwarded unrelated media.
function sanitizeEnvelope(value) {
  return stripQuotedDeep(stripBotMarkerDeep(value || {}));
}

// Deep scan for the view-once envelope. WhatsApp nests it inside ephemeral,
// documentWithCaption and editedMessage wrappers; the previous check only
// walked the top level plus ephemeralMessage, so AutoVV silently ignored
// real captioned view-once media.
function isViewOnceEnvelope(message, seen = new WeakSet()) {
  if (!message || typeof message !== 'object' || seen.has(message)) return false;
  seen.add(message);
  if (isViewOnce(message)) return true;
  return Object.values(message).some(value => isViewOnceEnvelope(value, seen));
}

function makeMessageEnvelope(source, message) {
  if (!message) return null;
  if (source?.message && source?.key) return source;
  return {
    key: {
      ...(source?.key || {}),
      remoteJid: source?.key?.remoteJid || source?.chat,
      id: source?.key?.id || source?.id,
      fromMe: source?.key?.fromMe || source?.fromMe,
      participant: source?.key?.participant || source?.participant || source?.sender,
    },
    message,
    participant: source?.participant || source?.sender,
  };
}

async function downloadMedia(sock, content, messageEnvelope) {
  const found = findMedia(content);
  if (!found) return null;
  const { type, media } = found;
  let buffer;

  // Keep the complete WebMessageInfo for WhatsApp media downloads. This lets
  // Baileys use the message key and its media-reupload path when view-once
  // media has an expired or stale direct path.
  if (typeof downloadMediaMessage === 'function' && messageEnvelope?.message) {
    const reuploadRequest = typeof sock?.updateMediaMessage === 'function'
      ? message => sock.updateMediaMessage(message)
      : undefined;
    buffer = await downloadMediaMessage(messageEnvelope, 'buffer', undefined, {
      logger: console,
      reuploadRequest,
    });
  } else if (typeof sock?.downloadMediaMessage === 'function' && messageEnvelope?.message) {
    buffer = await sock.downloadMediaMessage(messageEnvelope, 'buffer');
  } else {
    // Compatibility fallback for lightweight test sockets and old integrations.
    const stream = await downloadContentFromMessage(media, type.replace('Message', '').toLowerCase());
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    buffer = Buffer.concat(chunks);
  }

  return { type, media, buffer };
}

// Prefer CODY's recovered serialized quote. Its download() method carries the
// complete WebMessageInfo envelope, which is required for newer direct
// view-once media whose URL is not present on the stripped quoted object.
async function recoverQuotedMessage(m) {
  if (typeof m?.getQuotedMessage === 'function') {
    try {
      const recovered = await m.getQuotedMessage();
      if (recovered) return recovered;
    } catch {}
  }
  return m?.quoted || null;
}

function quotedContent(recovered) {
  return recovered?.fakeObj?.message || recovered?.message || recovered;
}

function envelopeContent(envelope) {
  return unwrapViewOnce(envelope?.message || envelope);
}

// A quoted view-once is stripped by WhatsApp down to `mimetype` + `viewOnce`:
// no mediaKey, no url, no directPath. That quote can never be decrypted. Only a
// complete stanza (the Store original or a resend from the linked phone)
// carries the media key needed to download the media.
function isDownloadable(media) {
  return !!(media?.mediaKey && (media.url || media.directPath));
}

function hasUsableMediaPath(envelope) {
  const found = findMedia(envelopeContent(envelope));
  return isDownloadable(found?.media);
}

// The quote and the Store copy disagree whenever WhatsApp replaced one with an
// opened/stripped payload, so never assume the recovered quote is the richer
// of the two: always pick the candidate with the most complete media payload.
function richestEnvelope(candidates) {
  let best = null;
  let bestScore = -1;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const score = mediaPayloadScore(envelopeContent(candidate));
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

function resolveQuotedKey(m, envelope) {
  const key = envelope?.key || m?.quoted?.key || {};
  const id = key.id || m?.quoted?.id || m?.message?.extendedTextMessage?.contextInfo?.stanzaId;
  if (!id) return null;
  return {
    ...key,
    id,
    remoteJid: key.remoteJid || m?.quoted?.chat || m?.chat,
    ...(key.participant || m?.quoted?.sender ? { participant: key.participant || m?.quoted?.sender } : {}),
  };
}

const pendingResendRequests = new Map();
const RESEND_DEDUPE_TTL_MS = 20_000;

async function requestMissingQuotedMedia(sock, m, quotedEnvelope) {
  if (typeof sock?.requestPlaceholderResend !== 'function') return null;
  const key = quotedEnvelope?.key || m?.quoted?.key;
  if (!key?.remoteJid || !key?.id) return null;

  // The phone answers a placeholder resend once, so a second `.vv` for the same
  // stanza must not start an overlapping wait that reports a false failure.
  const now = Date.now();
  for (const [pendingId, requestedAt] of pendingResendRequests) {
    if (now - requestedAt > RESEND_DEDUPE_TTL_MS) pendingResendRequests.delete(pendingId);
  }
  if (pendingResendRequests.has(key.id)) return null;
  pendingResendRequests.set(key.id, now);

  const activeStore = sock.store || global.__codyMessageStore;
  const remoteJids = [key.remoteJid, m?.quoted?.chat, m?.chat];
  const recover = async () => {
    const message = await recoverMessageByKey({
      store: activeStore,
      sock,
      remoteJids,
      id: key.id,
    }).catch(() => null);
    return hasUsableMediaPath(message) ? message : null;
  };

  let onUpdate;
  let timer;
  let resolveResponse;
  const response = new Promise(resolve => { resolveResponse = resolve; });
  const checkForResponse = async () => {
    const message = await recover();
    if (message) resolveResponse(message);
  };
  onUpdate = () => { void checkForResponse(); };
  sock.ev?.on?.('messages.upsert', onUpdate);
  sock.ev?.on?.('messages.update', onUpdate);
  timer = setTimeout(() => resolveResponse(null), 15_000);

  try {
    const resendKey = {
      remoteJid: key.remoteJid,
      id: key.id,
      fromMe: Boolean(key.fromMe),
      ...(key.participant ? { participant: key.participant } : {}),
    };
    await sock.requestPlaceholderResend(resendKey, {
      key: resendKey,
      messageTimestamp: quotedEnvelope?.messageTimestamp,
      participant: quotedEnvelope?.participant,
    });
    const alreadyRecovered = await recover();
    if (alreadyRecovered) return alreadyRecovered;
    return await response;
  } catch (error) {
    console.warn('[VV PLACEHOLDER RESEND]', error?.message || error);
    return null;
  } finally {
    clearTimeout(timer);
    pendingResendRequests.delete(key.id);
    sock.ev?.off?.('messages.upsert', onUpdate);
    sock.ev?.off?.('messages.update', onUpdate);
    sock.ev?.removeListener?.('messages.upsert', onUpdate);
    sock.ev?.removeListener?.('messages.update', onUpdate);
  }
}

// Newest WhatsApp clients fan a view-once message out to companion devices as a
// bare `key.isViewOnce` stub (the old `<unavailable type="view_once"/>`), so
// nothing arrives that could be stored or quoted later. Ask the phone for the
// real stanza as it arrives, while it is online, so the Store keeps a
// downloadable original for AutoVV and `.vv`.
const earlyResendRequested = new Map();
const EARLY_RESEND_TTL_MS = 10 * 60 * 1000;

function requestEarlyViewOnceResend(sock, envelope) {
  const key = envelope?.key;
  if (!key?.id || !key?.remoteJid) return false;
  if (typeof sock?.requestPlaceholderResend !== 'function') return false;
  if (!isAutoVVEnabled(key.remoteJid)) return false;

  const now = Date.now();
  for (const [id, requestedAt] of earlyResendRequested) {
    if (now - requestedAt > EARLY_RESEND_TTL_MS) earlyResendRequested.delete(id);
  }
  if (earlyResendRequested.has(key.id)) return false;
  earlyResendRequested.set(key.id, now);

  const resendKey = {
    remoteJid: key.remoteJid,
    id: key.id,
    fromMe: Boolean(key.fromMe),
    ...(key.participant ? { participant: key.participant } : {}),
  };
  Promise.resolve()
    .then(() => sock.requestPlaceholderResend(resendKey, {
      key: resendKey,
      messageTimestamp: envelope?.messageTimestamp,
      participant: envelope?.participant,
    }))
    .catch(error => console.warn('[VV EARLY RESEND]', error?.message || error));
  return true;
}

async function attemptMediaDownload(sock, recovered, envelope) {
  const content = envelopeContent(envelope);
  const errors = [];
  if (typeof recovered?.download === 'function') {
    try {
      const buffer = await recovered.download();
      const found = findMedia(content);
      if (buffer && found) return { downloaded: { type: found.type, media: found.media, buffer } };
    } catch (error) {
      errors.push(error);
    }
  }
  try {
    const downloaded = await downloadMedia(sock, content, envelope);
    if (downloaded?.buffer) return { downloaded };
  } catch (error) {
    errors.push(error);
    console.warn('[VV DOWNLOAD]', error?.message || error);
  }
  return { error: errors[errors.length - 1] || null };
}

async function downloadRecoveredQuoted(sock, recovered, content) {
  const envelope = recovered?.fakeObj?.message
    ? recovered.fakeObj
    : makeMessageEnvelope(recovered, content);
  if (typeof recovered?.download === 'function') {
    try {
      const buffer = await recovered.download();
      const found = findMedia(content);
      if (found && buffer) return { type: found.type, media: found.media, buffer };
    } catch (error) {
      // The serialized quote helper can fail even when the Store recovered a
      // complete WebMessageInfo. Retry via Plogme's envelope-aware downloader
      // below, which can also request a media reupload for stale paths.
      console.warn('[VV RECOVERED DOWNLOAD FALLBACK]', error?.message || error);
    }
  }
  return downloadMedia(sock, content, envelope);
}

module.exports = {
  name: 'vv',
  alias: ['viewonce', 'vview', 'vvp', 'autovv'],
  category: 'media',
  owner: true,
  reactions: {
    start: '👌',
    success: '🤫'
  },

  execute: async (sock, m, { args, reply, prefix }) => {
    try {
      const rawBody = m.body || m.text || m.message?.conversation || m.message?.extendedTextMessage?.text || '';
      const cmd = rawBody.trim().split(/\s+/)[0].toLowerCase();
      const sender = m.sender;
      const vvCmd = prefix + 'vv';
      const vvpCmd = prefix + 'vvp';
      const autovvCmd = prefix + 'autovv';

      if (cmd === autovvCmd) {
        const sub = (args[0] || 'status').toLowerCase();
        const target = (args[1] || '').toLowerCase();
        if (sub === 'mode') {
          const requested = (args[1] || '').toLowerCase();
          if (!['dm', 'chat'].includes(requested)) return reply(`Usage: ${autovvCmd} mode dm | chat`);
          autoVVChats._mode = requested;
          saveAutoVV();
          return reply(requested === 'dm'
            ? '`ⓘ AutoVV → sent to your DM`'
            : '`ⓘ AutoVV → sent back to the same chat`');
        }

        // `/autovv on all` / `/autovv off all` (and the reversed form)
        // flip AutoVV for every PM and group at once.
        const allAction = sub === 'all' ? target : (target === 'all' ? sub : null);
        if (allAction === 'on' || allAction === 'off') {
          autoVVChats._all = allAction === 'on';
          saveAutoVV();
          return reply(allAction === 'on'
            ? '`ⓘ AutoVV enabled for all PMs and groups`'
            : '`ⓘ AutoVV disabled for all PMs and groups`');
        }
        if (sub === 'all' && target === 'status') {
          return reply(`AutoVV all PMs/groups: ${autoVVChats._all === true ? 'ON' : 'OFF'}\nMode: ${getAutoVVMode().toUpperCase()}`);
        }

        if (!['on', 'off', 'status', 'all'].includes(sub)) return reply(`Usage: ${autovvCmd} on | off | status | on all | off all | mode dm | chat`);
        if (sub === 'status') return reply(`AutoVV is ${isAutoVVEnabled(m.chat) ? 'ON' : 'OFF'} in this chat.\nAll PMs/groups: ${autoVVChats._all === true ? 'ON' : 'OFF'}\nMode: ${getAutoVVMode().toUpperCase()}`);
        // `/autovv on` / `/autovv off` touch only this chat.
        autoVVChats[m.chat] = sub === 'on';
        saveAutoVV();
        return reply(`AutoVV ${sub === 'on' ? 'enabled' : 'disabled'} in this chat.`);
      }

      // ───── SET REACTION TRIGGER ─────
      if (cmd === vvCmd && args[0] === 'cmd' && args[1]) {
        reactionTriggers[sender] = args[1];
        saveTriggers();
        return reply(`╭─❍ *Cody AI V20*\n│ ✓ Reaction trigger set: ${args[1]}\n╰──────────────────`);
      }

      // ───── MUST REPLY ─────
      let recoveredQuoted = await recoverQuotedMessage(m);
      let quoted = quotedContent(recoveredQuoted) || m.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      if (!quoted) {
        return reply('╭─❍ *Cody AI V2.0*\n│ ✘ Reply to a view-once message.\n╰──────────────────');
      }

      let quotedEnvelope = recoveredQuoted?.fakeObj?.message
        ? recoveredQuoted.fakeObj
        : makeMessageEnvelope(recoveredQuoted || m, quoted);

      // WhatsApp strips the quoted copy down to `{ mimetype, viewOnce: true }`.
      // The media key only survives on the original stanza, so look it up in the
      // Store before trusting the quote; the two can disagree, and the Store
      // copy is the only one that can still be decrypted.
      const quotedKey = resolveQuotedKey(m, quotedEnvelope);
      const activeStore = sock.store || global.__codyMessageStore;
      const storedEnvelope = quotedKey
        ? await recoverMessageByKey({
            store: activeStore,
            sock,
            remoteJids: [quotedKey.remoteJid, m?.chat, m?.quoted?.chat],
            id: quotedKey.id,
          }).catch(error => {
            console.warn('[VV STORE LOOKUP]', error?.message || error);
            return null;
          })
        : null;
      let envelope = richestEnvelope([storedEnvelope, quotedEnvelope]);

      let found = findMedia(envelopeContent(envelope));
      let resendAttempted = false;
      if (found && !isDownloadable(found.media) && quotedKey) {
        // Nothing on this device can decrypt the stripped quote. Asking the
        // linked phone is the remaining path, and it only works while the
        // message is fresh and that phone is online.
        resendAttempted = true;
        const resentEnvelope = await requestMissingQuotedMedia(sock, m, { ...quotedEnvelope, key: quotedKey });
        if (resentEnvelope) {
          envelope = richestEnvelope([resentEnvelope, envelope]) || envelope;
          recoveredQuoted = resentEnvelope;
          found = findMedia(envelopeContent(envelope));
        }
      }

      if (!found) {
        const text = findViewOnceText(envelopeContent(envelope)) || findViewOnceText(quoted);
        if (!text) return reply('╭─❍ *Cody AI*\n│ ✘ No supported text or media found.\n╰──────────────────');
        if (cmd === vvpCmd) await sock.sendMessage(sender, { text });
        else await sock.sendMessage(m.chat, { text }, { quoted: m });
        await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
        return;
      }
      const type = found.type;

      // ───── DOWNLOAD BUFFER ─────
      const attempt = await attemptMediaDownload(sock, recoveredQuoted, envelope);
      const buffer = attempt.downloaded?.buffer;
      if (!buffer) {
        // No media key survived anywhere, so this is not a download bug a retry
        // can fix. Report what actually happened instead of "Error".
        const reason = attempt.error?.message
          ? String(attempt.error.message).replace(/[\r\n\t]+/g, ' ').slice(0, 200)
          : '';
        console.warn('[VV NO MEDIA KEY]', { id: quotedKey?.id, reason: reason || 'unknown' });
        return reply(
          '╭─❍ *CRYSNOVA AI V2.0*\n' +
          '│ ✘ WhatsApp sent no media key with this view-once message.\n' +
          '│ The quoted copy is stripped and the Store copy has no mediaKey either.' +
          (resendAttempted ? '\n│ Asked the linked phone to resend the original; it did not answer.' : '') +
          (reason ? `\n│ Reason: ${reason}` : '') +
          '\n│ Keep the linked phone online, then try again while the message is fresh.\n' +
          '╰──────────────────'
        );
      }

      const payload = buildMediaPayload(
        type,
        buffer,
        found.media,
        `╭─❍ *CRYSNOVA AI V2.0*\n│ ✓ View-once unlocked.\n╰──────────────────`
      );
      if (!payload) return reply('╭─❍ *CRYSNOVA AI V2.0*\n│ ✘ Unsupported type.\n╰──────────────────');

      const isPrivatePreview = cmd === vvpCmd;
      const targetJid = isPrivatePreview ? sender : m.chat;
      const sendOptions = isPrivatePreview ? {} : { quoted: m };
      await sendUnlockedMedia(sock, targetJid, type, buffer, payload, sendOptions);

      if (isPrivatePreview) {
        await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
        return;
      }

      // ───── ATTACH REACTION LISTENER ONCE ─────
      if (!listenerAttached) {
        listenerAttached = true;

        sock.ev.on('messages.reaction', async (updates) => {
          try {
            const update = updates[0];
            const reactedEmoji = update.reaction?.text;
            const reactor = update.reaction?.senderId || update.reaction?.participant;

            if (!reactedEmoji || !reactionTriggers[reactor]) return;
            if (require('./vvreact').isEnabled(reactor)) return;
            if (reactedEmoji !== reactionTriggers[reactor]) return;

            const msg = await sock.loadMessage(update.key.remoteJid, update.key.id);
            if (!msg?.message) return;

            const content = unwrapViewOnce(msg.message);
            const reacted = findMedia(content);
            if (!reacted) {
              const text = findViewOnceText(content);
              if (text) await sock.sendMessage(reactor, { text });
              return;
            }
            const t = reacted.type;

            const downloaded = await downloadMedia(sock, content, msg);
            const buf = downloaded?.buffer;

            const payload = buildMediaPayload(
              t,
              buf,
              reacted.media,
              `╭─❍ *CRYSNOVA AI V2.0*\n│ ✓ View-once saved via reaction ${reactedEmoji}\n╰──────────────────`
            );
            if (payload) await sock.sendMessage(reactor, payload);

          } catch {}
        });
      }

    } catch (err) {
      console.error('[VV ERROR]', err);
      const reason = String(err?.message || err || 'Unknown error')
        .replace(/[\r\n\t]+/g, ' ')
        .slice(0, 300);
      reply(`╭─❍ *CRYSNOVA AI V2.0*\n│ ✘ Error unlocking view-once.\n│ Reason: ${reason}\n╰──────────────────`);
    }
  }
};

// ───── VVREACT ─────
// A companion device often receives only a stripped view-once stub (no url,
// directPath or mediaKey), and the linked phone keeps the only decryptable
// copy. Ask the phone for the original stanza once, and wait for it, instead of
// silently dropping the reaction.
const vvReactResends = new Map();
const VVREACT_RESEND_TTL_MS = 20_000;
const VVREACT_RESEND_WAIT_MS = 10_000;
const vvReactionSeen = new Map();
const VVREACT_SEEN_TTL_MS = 60_000;

function reactionUpdates(updates) {
  if (Array.isArray(updates)) return updates.filter(Boolean);
  if (updates && typeof updates === 'object' && (updates.reaction || updates.key)) return [updates];
  return [];
}

function vvReactScore(envelope) {
  if (!envelope?.message) return 0;
  const content = envelopeContent(envelope);
  const found = findMedia(content);
  if (found) return isDownloadable(found.media) ? 3 : 1;
  return findViewOnceText(content) ? 2 : 0;
}

async function recoverVVReactTarget(sock, targetKey) {
  const remoteJids = [...new Set([targetKey.remoteJid, targetKey.remoteJidAlt].filter(Boolean))];
  const recover = () => recoverMessageByKey({
    store: sock.store || global.__codyMessageStore,
    sock,
    remoteJids,
    id: targetKey.id,
  }).catch(() => null);

  let recovered = await recover();
  if (vvReactScore(recovered) >= 3) return { recovered, remoteJids };
  if (typeof sock?.requestPlaceholderResend !== 'function' || typeof sock?.ev?.on !== 'function') {
    return { recovered, remoteJids };
  }

  const now = Date.now();
  for (const [id, requestedAt] of vvReactResends) {
    if (now - requestedAt > VVREACT_RESEND_TTL_MS) vvReactResends.delete(id);
  }
  if (vvReactResends.has(targetKey.id)) return { recovered, remoteJids };
  vvReactResends.set(targetKey.id, now);

  const resendKey = {
    remoteJid: targetKey.remoteJid,
    id: targetKey.id,
    fromMe: Boolean(targetKey.fromMe),
    ...(targetKey.participant ? { participant: targetKey.participant } : {}),
  };

  let settle;
  const refreshed = new Promise(resolve => { settle = resolve; });
  let timer;
  const onUpdate = () => {
    void recover().then(candidate => {
      if (vvReactScore(candidate) > vvReactScore(recovered)) {
        recovered = candidate;
        settle(recovered);
      }
    }).catch(() => {});
  };

  try {
    sock.ev.on('messages.upsert', onUpdate);
    sock.ev.on('messages.update', onUpdate);
    timer = setTimeout(() => settle(recovered), VVREACT_RESEND_WAIT_MS);
    await sock.requestPlaceholderResend(resendKey, { key: resendKey });
    await refreshed;
  } catch (error) {
    console.warn('[VVREACT RESEND]', error?.message || error);
  } finally {
    clearTimeout(timer);
    vvReactResends.delete(targetKey.id);
    sock.ev.off?.('messages.upsert', onUpdate);
    sock.ev.off?.('messages.update', onUpdate);
    sock.ev.removeListener?.('messages.upsert', onUpdate);
    sock.ev.removeListener?.('messages.update', onUpdate);
  }

  const latest = await recover();
  if (vvReactScore(latest) > vvReactScore(recovered)) recovered = latest;
  return { recovered, remoteJids };
}

// A reaction is delivered with `key` set to the reacted message and
// `reaction.key` set to the reaction stanza. The bot runs on the user's own
// account, so the user's own reaction has `fromMe: true` and no participant.
// WhatsApp can report the same account as a phone-number JID or as a LID, so
// every candidate is expanded to all of its known forms before the opt-in
// check. One exact string match is not enough: the owner and sudo users can
// send `.vvreact on` in one form and react in the other.
async function vvReactIdentities(sock, reactionKey, reaction, targetKey = null) {
  const { normalizeJid, jidVariants } = require('./vvreact');
  const ownJids = [sock?.user?.id, sock?.user?.lid, sock?.user?.jid]
    .map(normalizeJid)
    .filter(Boolean);

  const direct = [
    reaction?.senderId,
    reaction?.senderIdAlt,
    reaction?.participant,
    reactionKey?.participant,
    reactionKey?.participantAlt,
  ].map(normalizeJid).filter(jid => jid && !jid.endsWith('@g.us'));

  const isOwn = reactionKey?.fromMe === true ||
    direct.some(jid => ownJids.includes(jid));

  const raw = [...direct];
  if (isOwn) {
    raw.unshift(...ownJids);
  } else if (!raw.length) {
    // Direct chat: the reaction stanza's chat JID (or the reacted chat) is the reactor.
    const directChat = reactionKey?.remoteJid || targetKey?.remoteJid;
    if (directChat && !String(directChat).endsWith('@g.us')) raw.push(normalizeJid(directChat));
  }

  const expanded = new Set();
  for (const jid of raw) {
    for (const variant of await jidVariants(sock, jid)) {
      if (!variant.endsWith('@g.us')) expanded.add(variant);
    }
  }

  const identities = [...expanded].sort((left, right) => {
    const leftPn = left.endsWith('@s.whatsapp.net') ? 0 : 1;
    const rightPn = right.endsWith('@s.whatsapp.net') ? 0 : 1;
    return leftPn - rightPn;
  });

  return { identities, ownJid: ownJids[0] || null, ownJids, isOwn };
}

// The Store can hold the message under the chat's LID while the reaction
// carries the phone-number JID (or the other way round). Compare every form.
async function isSameChat(sock, left, right) {
  const { normalizeJid, jidVariants } = require('./vvreact');
  const source = normalizeJid(left);
  const target = normalizeJid(right);
  if (!source || !target) return false;
  if (source === target) return true;
  const sourceVariants = await jidVariants(sock, source);
  if (sourceVariants.has(target)) return true;
  const targetVariants = await jidVariants(sock, target);
  return [...sourceVariants].some(jid => targetVariants.has(jid));
}

module.exports.handleVVReact = async function handleVVReact(sock, updates = []) {
  const { isEnabledAny, normalizeJid } = require('./vvreact');
  for (const update of reactionUpdates(updates)) {
    let dedupeKey = null;
    let processed = false;
    try {
      const reaction = update?.reaction;
      const targetKey = update?.key;
      const reactionKey = reaction?.key || update?.reactionKey || null;
      const emoji = reaction?.text;
      if (!emoji || !targetKey?.id || !targetKey?.remoteJid) continue;

      const { identities, ownJid, ownJids, isOwn } = await vvReactIdentities(sock, reactionKey, reaction, targetKey);
      if (!identities.length) {
        console.warn('[VVREACT] No reactor identity on the reaction stanza');
        continue;
      }

      if (!isEnabledAny(identities)) {
        console.warn('[VVREACT] No opt-in for reactor', identities.join(','));
        continue;
      }

      const now = Date.now();
      for (const [key, seenAt] of vvReactionSeen) {
        if (now - seenAt > VVREACT_SEEN_TTL_MS) vvReactionSeen.delete(key);
      }
      dedupeKey = [targetKey.remoteJid, targetKey.id, emoji, reactionKey?.id || '', identities[0]].join('|');
      if (vvReactionSeen.has(dedupeKey)) continue;
      vvReactionSeen.set(dedupeKey, now);

      // Deliver to the phone-number form when we can resolve it; fall back to
      // the identity we already trust (own account, LID or PN JID).
      let reactor = identities.find(jid => jid.endsWith('@s.whatsapp.net')) || null;
      if (!reactor) {
        for (const jid of identities) {
          const resolved = await resolvePhoneJidWithMetadata(sock, targetKey.remoteJid, [jid]).catch(() => null);
          if (resolved) { reactor = resolved; break; }
        }
      }
      if (!reactor) reactor = (isOwn ? ownJid : null) || normalizeJid(identities[0]);
      if (!reactor) continue;

      const { recovered, remoteJids } = await recoverVVReactTarget(sock, targetKey);
      if (!recovered?.message || recovered.key?.id !== targetKey.id) {
        console.warn('[VVREACT] No stored copy for reaction target', targetKey.id);
        continue;
      }
      if (recovered.key?.remoteJid) {
        let sameChat = remoteJids.includes(recovered.key.remoteJid);
        if (!sameChat) {
          for (const jid of [targetKey.remoteJid, targetKey.remoteJidAlt]) {
            if (jid && await isSameChat(sock, jid, recovered.key.remoteJid)) { sameChat = true; break; }
          }
        }
        if (!sameChat) {
          console.warn('[VVREACT] Recovered message is from another chat', recovered.key.remoteJid);
          continue;
        }
      }
      if (!isViewOnceEnvelope(recovered.message)) {
        console.warn('[VVREACT] Reaction target is not view-once', targetKey.id);
        continue;
      }

      const content = envelopeContent(recovered);
      const found = findMedia(content);
      let delivered = false;
      if (!found) {
        const text = findViewOnceText(content);
        if (text) {
          await sock.sendMessage(reactor, { text });
          delivered = true;
        }
      } else {
        const downloaded = await attemptMediaDownload(sock, recovered, recovered);
        if (downloaded.downloaded?.buffer) {
          const { type, media, buffer } = downloaded.downloaded;
          const payload = buildMediaPayload(
            type,
            buffer,
            media,
            `╭─❍ *CRYSNOVA AI V2.0*\n│ ✓ View-once saved privately via ${emoji}\n╰──────────────────`
          );
          if (payload) {
            await sendUnlockedMedia(sock, reactor, type, buffer, payload, {});
            delivered = true;
          }
        } else if (downloaded.error) {
          console.warn('[VVREACT DOWNLOAD]', downloaded.error?.message || downloaded.error);
        }
      }
      if (!delivered) {
        console.warn('[VVREACT] Could not deliver the unlocked media');
        continue;
      }
      processed = true;
      console.log('[VVREACT] Delivered unlocked view-once to', reactor);

      // Ask WhatsApp to remove the reaction stanza. Some clients/servers reject
      // deleting another participant's reaction; delivery is still successful.
      if (reactionKey?.id && reactionKey?.remoteJid) {
        await sock.sendMessage(reactionKey.remoteJid, { delete: reactionKey }).catch(() => {});
      }
    } catch (error) {
      console.warn('[VVREACT]', error?.message || error);
    } finally {
      if (dedupeKey && !processed) vvReactionSeen.delete(dedupeKey);
    }
  }
};

module.exports.attachVVReact = function attachVVReact(sock) {
  if (!sock?.ev?.on || vvReactSockets.has(sock)) return false;
  vvReactSockets.add(sock);
  sock.ev.on('messages.reaction', updates => {
    void module.exports.handleVVReact(sock, updates);
  });
  return true;
};

// Called before command dispatch so AutoVV also handles view-once media
// messages that contain no text or command prefix.
module.exports.handleAutoVV = async function handleAutoVV(sock, m, mek, store) {
  try {
    const chat = m?.chat || mek?.key?.remoteJid;
    if (!chat || !isAutoVVEnabled(chat) || (mek?.key?.fromMe && !m?.__editModeration && !mek?.__editModeration)) return false;

    // Build the raw message envelope — check both mek.message and m.message
    // (smsg may have already copied it over). Also try the wrapper keys
    // directly on mek in case smsg stripped the outer envelope.
    const rawMessage = mek?.__rawMessage || mek?.message || m?.message || m?.msg;
    const currentRawEnvelope = sanitizeEnvelope(rawMessage);
    const ownMessage = sanitizeEnvelope(m?.message);
    const ownMsg = sanitizeEnvelope(m?.msg);

    // Detect whether this is a view-once message by checking for the
    // wrapper keys at ANY nesting depth (ephemeral → viewOnce → media).
    const hasViewOnceEnvelope = isViewOnceEnvelope(currentRawEnvelope) ||
      isViewOnceEnvelope(ownMessage) || isViewOnceEnvelope(ownMsg);
    if (!hasViewOnceEnvelope) return false;

    const messageId = mek?.key?.id || m?.key?.id;
    if (messageId) {
      const now = Date.now();
      for (const [id, seenAt] of processedAutoVV) {
        if (now - seenAt > AUTO_VV_DEDUPE_TTL_MS) processedAutoVV.delete(id);
      }
      if (processedAutoVV.has(messageId)) return false;
      processedAutoVV.set(messageId, now);
    }

    // Prefer the richest copy in CODY's active Store. WhatsApp can deliver a
    // later opened-view-once update whose quoted/current payload has only
    // `{ viewOnce: true }`, while the original upsert still has the media key
    // and download path needed to decrypt the media.
    const currentMessageEnvelope = mek?.message && mek?.key
      ? mek
      : makeMessageEnvelope(mek || m, rawMessage);
    const activeStore = store || sock?.store || global.__codyMessageStore;
    const storedEnvelope = messageId
      ? await recoverMessageByKey({
          store: activeStore,
          sock,
          remoteJids: [chat, currentMessageEnvelope?.key?.remoteJid, m?.chat],
          id: messageId,
        }).catch(error => {
          console.error('[AUTOVV STORE RECOVERY]', error?.message || error);
          return null;
        })
      : null;
    const messageEnvelope = storedEnvelope &&
      mediaPayloadScore(storedEnvelope) > mediaPayloadScore(currentMessageEnvelope)
      ? storedEnvelope
      : currentMessageEnvelope;
    const rawEnvelope = sanitizeEnvelope(messageEnvelope?.__rawMessage || messageEnvelope?.message || rawMessage);

    // Try unwrapping from the raw envelope first (most reliable for detection)
    let content = unwrapShared(rawEnvelope);

    // If unwrap didn't change anything (no wrapper found), the message might
    // already be unwrapped by smsg — just use it directly.
    let media = await downloadMedia(sock, content, messageEnvelope);

    // Fallback: check if m.message has media directly (smsg unwrapped it)
    if (!media) {
      media = await downloadMedia(sock, unwrapViewOnce(ownMessage), messageEnvelope);
    }

    // Last fallback: check m itself (smsg sometimes puts media type at top)
    if (!media) {
      media = await downloadMedia(sock, unwrapViewOnce(ownMsg), messageEnvelope);
    }

    const viewOnceText = findViewOnceText(rawEnvelope) ||
      findViewOnceText(unwrapViewOnce(ownMessage)) ||
      findViewOnceText(unwrapViewOnce(ownMsg));

    if (!media && !viewOnceText) {
      if (messageId) processedAutoVV.delete(messageId);
      return false;
    }

    const senderCandidates = [
      m?.sender,
      mek?.key?.participant,
      mek?.key?.participantAlt,
      m?.key?.participant,
      m?.key?.participantAlt
    ].filter(Boolean);
    const senderJid = senderCandidates.find(jid => String(jid).endsWith('@s.whatsapp.net'))
      || senderCandidates[0]
      || null;
    const mode = getAutoVVMode();
    const targetJid = mode === 'chat'
      ? chat
      : (ownerJidFor(sock) || senderJid);
    if (!targetJid) return false;

    const isGroup = String(chat).endsWith('@g.us');
    let caption = '';
    if (mode === 'dm') {
      const DIV = '─────────────────';
      let header = '';
      if (isGroup) {
        let groupName = 'Unknown Group';
        try { const md = await sock.groupMetadata(chat); groupName = md?.subject || groupName; } catch {}
        header += `▸ ${groupName}\n`;
      }
      const senderNumber = String(senderJid || '').split('@')[0];
      header += `▸ @${senderNumber}`;
      caption = `${DIV}\n  ⓘ  VIEW-ONCE UNLOCKED\n${DIV}\n${header}\n\n${DIV}`;
    }

    if (media) {
      const payload = buildMediaPayload(media.type, media.buffer, media.media, caption);
      if (!payload) return false;
      if (senderJid) payload.mentions = [senderJid];
      await sock.sendMessage(targetJid, payload);
    } else {
      const text = caption ? `${caption}\n${viewOnceText}` : viewOnceText;
      await sock.sendMessage(targetJid, { text });
    }
    // AutoVV forwards a copy only. It must never revoke/delete the original
    // view-once message; AntiVV owns deletion of view-once posts.
    await sock.sendMessage(chat, { react: { text: '', key: m?.key || mek?.key } }).catch(() => {});
    return true;
  } catch (error) {
    console.error('[AUTOVV ERROR]', error.message);
    const messageId = mek?.key?.id || m?.key?.id;
    if (messageId) processedAutoVV.delete(messageId);
    return false;
  }
};

module.exports.isViewOnceEnvelope = isViewOnceEnvelope;
module.exports.requestEarlyViewOnceResend = requestEarlyViewOnceResend;
module.exports.findMedia = findMedia;
module.exports.setAutoVV = function setAutoVV(chat, enabled) {
  autoVVChats[chat] = Boolean(enabled);
};
module.exports.getAutoVVMode = getAutoVVMode;
module.exports.isAutoVVEnabled = isAutoVVEnabled;
module.exports.setAutoVVAll = function setAutoVVAll(enabled) {
  autoVVChats._all = Boolean(enabled);
  saveAutoVV();
};
module.exports.getAutoVVAll = function getAutoVVAll() {
  return autoVVChats._all === true;
};
module.exports.setAutoVVMode = function setAutoVVMode(mode) {
  if (mode === 'chat' || mode === 'dm') { autoVVChats._mode = mode; saveAutoVV(); }
};
