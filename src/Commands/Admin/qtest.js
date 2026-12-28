const crypto = require('crypto')
const { generateWAMessageContent, downloadMediaMessage } = require('gitplog')

const asked = new Map() // question id -> chat
const hooked = new WeakSet()
const MAX = 64 * 1024 * 1024
const usage = 'âš‰ /qtest question\nâš‰ /qtest question | media url\nâš‰ Reply to an image or video: /qtest question\nâš‰ For a channel, put its JID first'
const unwrap = x => x?.ephemeralMessage?.message || x?.viewOnceMessage?.message || x?.viewOnceMessageV2?.message || x

function listen(sock) {
  if (hooked.has(sock.ev)) return
  hooked.add(sock.ev)
  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (const x of messages) {
      const res = unwrap(x.message)?.questionResponseMessage
      const chat = res && asked.get(res.key?.id)
      if (!chat) continue
      const who = x.key.fromMe ? sock.authState.creds.me.id : (x.key.participant || x.key.remoteJid)
      const jid = who.replace(/:\d+@/, '@')
      try {
        await sock.sendMessage(chat, { text: 'âš‰ @' + jid.split('@')[0] + ' answered: ' + res.text, mentions: [jid] })
      } catch (e) {
        console.error('qtest answer failed:', e)
      }
    }
  })
}

async function fromUrl(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) })
  if (!res.ok) throw new Error('download failed: HTTP ' + res.status)
  const type = /^(image|video)\//.exec(res.headers.get('content-type') || '')?.[1]
  if (!type) throw new Error('link is not a direct image or video')
  if (Number(res.headers.get('content-length')) > MAX) throw new Error('media is over 64 MB')
  const buffer = Buffer.from(await res.arrayBuffer())
  if (buffer.length > MAX) throw new Error('media is over 64 MB')
  return { type, buffer, mimetype: res.headers.get('content-type').split(';')[0] }
}

async function fromReply(sock, m) {
  const c = m.msg?.contextInfo || {}
  const msg = unwrap(c.quotedMessage || m.quoted?.message)
  const type = ['image', 'video'].find(t => msg?.[t + 'Message'])
  if (!type) return null
  const media = msg[type + 'Message']
  const key = { remoteJid: m.chat, id: c.stanzaId || m.quoted?.id, participant: c.participant || m.quoted?.sender }
  const buffer = await downloadMediaMessage({ key, message: msg }, 'buffer', {}, { logger: sock.logger, reuploadRequest: sock.updateMediaMessage })
  return { type, buffer, mimetype: media.mimetype, caption: media.caption }
}

module.exports = {
  name: 'qtest',
  alias: [],
  desc: 'Send a question box with optional image or video',
  category: 'Admin',

  execute: async (sock, m, { args, reply }) => {
    if (!m.key?.fromMe) return reply('âš‰ Owner only')

    const words = [...args]
    const chat = words[0]?.endsWith('@newsletter') ? words.shift() : m.chat
    const channel = chat.endsWith('@newsletter')
    let text = words.join(' ').trim()
    const split = /^(.*)\|\s*(https?:\/\/\S+)$/.exec(text)
    if (split) text = split[1].trim()

    try {
      const media = split ? await fromUrl(split[2]) : await fromReply(sock, m)
      text = text || media?.caption || ''
      if (!text) return reply(usage)

      let inner = { extendedTextMessage: { text, contextInfo: { isQuestion: true } } }
      let handle
      if (media) {
        inner = await generateWAMessageContent(
          { [media.type]: media.buffer, caption: text, mimetype: media.mimetype },
          {
            jid: chat,
            logger: sock.logger,
            upload: async (file, options) => {
              const result = await sock.waUploadToServer(file, options)
              handle = result.handle ?? result.media_id ?? result.mediaId ?? result.fbid
              return result
            }
          })
        inner[media.type + 'Message'].contextInfo = { isQuestion: true }
      }

      listen(sock)
      // set the ID ourselves: channel sends don't return one
      const messageId = '3EB0' + crypto.randomBytes(9).toString('hex').toUpperCase()
      await sock.relayMessage(chat, { questionMessage: { message: inner } }, {
        messageId,
        additionalAttributes: channel && handle ? { media_id: handle } : {}
      })
      if (!channel) asked.set(messageId, chat)
      else if (chat != m.chat) await reply('âš‰ Question sent, check the channel')
    } catch (e) {
      console.error('qtest failed:', e)
      await reply('âš‰ qtest failed: ' + e.message)
    }
  }
}
