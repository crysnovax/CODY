const link = /whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i

// ask WhatsApp directly: the reply can be binary, so don't JSON.parse it
async function lookup(sock, code) {
  const variables = {
    input: { key: code, type: 'INVITE' },
    fetch_creation_time: true,
    fetch_full_image: true,
    fetch_viewer_metadata: true
  }
  const result = await sock.query({
    tag: 'iq',
    attrs: { id: sock.generateMessageTag(), type: 'get', to: '@s.whatsapp.net', xmlns: 'w:mex' },
    content: [{ tag: 'query', attrs: { query_id: '6563316087068696' }, content: Buffer.from(JSON.stringify({ variables })) }]
  })
  const raw = [].concat(result?.content || []).find(x => x.tag == 'result')?.content
  if (!raw) return null
  const buffer = Buffer.from(raw)
  const id = buffer.toString('latin1').match(/120363\d+@newsletter/)?.[0]
  if (!id) {
    console.error('chjid raw reply:', buffer.toString('base64'))
    return null
  }
  let name
  try { name = JSON.parse(buffer.toString()).data.xwa2_newsletter_metadata.thread_metadata.name.text } catch {}
  return { id, name }
}

module.exports = {
  name: 'chjid',
  alias: [],
  desc: 'Get a channel JID from its link',
  category: 'Tools',

  execute: async (sock, m, { args, reply }) => {
    const context = m.msg?.contextInfo || {}
    const quoted = context.quotedMessage || m.quoted?.message || m.quoted?.msg
    const found = link.exec(args.join(' ')) || link.exec(JSON.stringify(quoted || ''))

    // a forwarded channel post already carries the JID
    const forwarded = JSON.stringify(quoted || '').match(/\d+@newsletter/)?.[0]

    if (!found && !forwarded) {
      return reply('âš‰ /chjid <channel link>\nâš‰ Or reply to a channel link with /chjid')
    }

    try {
      const data = found
        ? await lookup(sock, found[1])
        : { id: forwarded }
      if (!data?.id) return reply('âš‰ Channel not found')

      await reply((data.name ? 'âš‰ ' + data.name + '\n' : '') + data.id)
    } catch (e) {
      console.error('chjid failed:', e)
      await reply('âš‰ chjid failed: ' + e.message)
    }
  }
}
