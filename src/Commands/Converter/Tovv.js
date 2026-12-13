const { getMessageMedia, downloadMessageMedia } = require('../../Utils/media-message')

function getQuotedText(quoted) {
    if (!quoted) return ''
    const message = quoted.msg || quoted.message || quoted
    const messageText = message.conversation ||
        message.extendedTextMessage?.text ||
        message.textMessage?.text
    if (typeof messageText === 'string' && messageText.trim()) return messageText

    const mtype = quoted.mtype || quoted.type || ''
    const hasMedia = Boolean(getMessageMedia(quoted)) || /image|video|audio|document|sticker/i.test(mtype) ||
        ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage']
            .some(key => message[key])
    if (hasMedia) return ''
    const candidates = [
        quoted.text,
        quoted.body
    ]
    return candidates.find(value => typeof value === 'string' && value.trim()) || ''
}

module.exports = {
    name: "tovv",
    alias: [],
    category: "Converter",
    desc: "Convert media to view once",

    reactions: {
        start: "👁️",
        success: "✨"
    },

    execute: async (sock, m, { reply }) => {

        try {

            // ── Detect Media ─────────────────────────
            const quoted = m.quoted ? m.quoted : m
            const media = getMessageMedia(quoted)
            const quotedText = m.quoted ? getQuotedText(quoted) : ''

            if (quotedText) {
                await sock.sendMessage(m.chat, {
                    react: { text: "👁️", key: m.key }
                })

                await sock.sendMessage(
                    m.chat,
                    { text: quotedText, viewOnce: true },
                    { quoted: m }
                )

                await sock.sendMessage(m.chat, {
                    react: { text: "✨", key: m.key }
                })
                return
            }

            if (!media) {
                return reply(
`╭─❍ *TOVV*
│ ⚠️ Reply to text, image,
│ or video to convert
│ into view once
╰─ 𓄄`
                )
            }

            await sock.sendMessage(m.chat, {
                react: { text: "👁️", key: m.key }
            })

            // ── Download Media ───────────────────────
            const type = media.kind
            const buffer = await downloadMessageMedia(sock, quoted, media)

            // ── Send as View Once ────────────────────
            if (type === "image") {

                await sock.sendMessage(
                    m.chat,
                    {
                        image: buffer,
                        viewOnce: true,
                        caption: quoted.text || ""
                    },
                    { quoted: m }
                )

            } else {

                await sock.sendMessage(
                    m.chat,
                    {
                        video: buffer,
                        viewOnce: true,
                        caption: quoted.text || ""
                    },
                    { quoted: m }
                )

            }

            await sock.sendMessage(m.chat, {
                react: { text: "✨", key: m.key }
            })

        } catch (err) {

            console.error("TOVV ERROR:", err)

            reply(
`╭─❍ *ERROR*
│ ❌ Failed to convert
│ media to view once
╰─ 𓄄`
            )
        }
    }
}

module.exports.getQuotedText = getQuotedText
