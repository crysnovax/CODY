'use strict'

function later(ms, fn) {
    if (ms > 2147483647) return setTimeout(() => later(ms - 2147483647, fn), 2147483647)
    return setTimeout(fn, ms)
}

async function normalize(sock, chat, target) {
    if (!target) return target
    target = String(target)
    if (!target.includes('@')) {
        const num = target.replace(/\D/g, '')
        target = num + (num.length > 13 ? '@lid' : '@s.whatsapp.net')
    }
    const parts = target.split('@')
    target = parts[0].split(':')[0] + '@' + parts[1]
    if (chat.endsWith('@g.us') && target.endsWith('@s.whatsapp.net')) {
        try {
            const lid = await sock.signalRepository?.lidMapping?.getLIDForPN?.(target)
            if (lid) target = lid
        } catch {}
    }
    return target
}

function ctx(content) {
    const c = { forwardingScore: 0, isForwarded: false }
    if (content.mentions?.length) c.mentionedJid = content.mentions
    if (content.contextInfo) Object.assign(c, content.contextInfo)
    return c
}

async function mediaRaw(content, sock, gitplog) {
    const { mentions, contextInfo, ...rest } = content
    let media
    if (gitplog.generateWAMessageContent) media = await gitplog.generateWAMessageContent(rest, { upload: sock.waUploadToServer })
    else media = await gitplog.prepareWAMessageMedia(rest, { upload: sock.waUploadToServer })
    const type = Object.keys(media).find(k => k.endsWith('Message'))
    if (type && (mentions?.length || contextInfo)) {
        media[type].contextInfo = {
            ...(media[type].contextInfo || {}),
            ...(contextInfo || {}),
            ...(mentions?.length ? { mentionedJid: mentions } : {})
        }
    }
    return media
}

async function buildRaw(content, options, sock, gitplog) {
    let raw
    if (content.raw) raw = content.raw
    else if (content.status !== undefined) {
        const status = typeof content.status === 'string' ? { text: content.status } : content.status
        const protoType = Object.keys(status).find(k => k.endsWith('Message'))
        let inner
        if (protoType) inner = { [protoType]: status[protoType] }
        else if (status.image || status.video) inner = await mediaRaw({ ...status, mentions: content.mentions, contextInfo: content.contextInfo }, sock, gitplog)
        else inner = { extendedTextMessage: {
            text: status.text || '',
            backgroundArgb: status.backgroundArgb ?? -16777216,
            font: status.font ?? 1,
            contextInfo: ctx(content)
        } }
        raw = { groupStatusMessageV2: { message: inner } }
    } else if (content.poll) {
        if (gitplog.generateWAMessageContent) {
            raw = await gitplog.generateWAMessageContent({ poll: content.poll }, { upload: sock.waUploadToServer })
        } else {
            raw = { pollCreationMessage: {
                name: content.poll.name || '',
                options: (content.poll.values || content.poll.options || []).map(v => ({ optionName: String(v?.optionName || v?.name || v) })),
                selectableOptionsCount: content.poll.selectable || content.poll.selectableCount || content.poll.selectableOptionsCount || 1
            } }
        }
    } else if (content.react) {
        raw = { reactionMessage: { key: content.react.key, text: content.react.text || '' } }
    } else if (content.edit) {
        raw = { protocolMessage: {
            key: content.edit.key,
            type: 14,
            editedMessage: { extendedTextMessage: { text: content.edit.text || '', contextInfo: ctx(content) } }
        } }
    } else if (content.delete) {
        raw = { protocolMessage: { key: content.delete.key || content.delete, type: 0 } }
    } else if (content.location) {
        raw = { locationMessage: {
            degreesLatitude: content.location.degreesLatitude ?? content.location.latitude,
            degreesLongitude: content.location.degreesLongitude ?? content.location.longitude,
            name: content.location.name || '',
            address: content.location.address || '',
            caption: content.location.caption || '',
            contextInfo: ctx(content)
        } }
    } else if (content.contact) {
        raw = { contactMessage: {
            displayName: content.contact.displayName || '',
            vcard: content.contact.vcard || '',
            contextInfo: ctx(content)
        } }
    } else if (content.contacts) {
        raw = { contactsArrayMessage: {
            displayName: content.displayName || '',
            contacts: content.contacts,
            contextInfo: ctx(content)
        } }
    } else if (content.event) {
        raw = { eventMessage: {
            name: content.event.name || '',
            description: content.event.description || '',
            startTime: content.event.startTime || Math.floor(Date.now() / 1000),
            endTime: content.event.endTime || 0,
            isCanceled: false,
            contextInfo: ctx(content)
        } }
    } else if (content.image || content.video || content.document || content.audio || content.sticker) {
        raw = await mediaRaw(content, sock, gitplog)
    } else if (Object.keys(content).some(k => k.endsWith('Message') && content[k] && typeof content[k] === 'object' && !Buffer.isBuffer(content[k]))) {
        const type = Object.keys(content).find(k => k.endsWith('Message') && content[k] && typeof content[k] === 'object' && !Buffer.isBuffer(content[k]))
        raw = { [type]: content[type] }
        if (content.messageContextInfo) raw.messageContextInfo = content.messageContextInfo
        if (content.mentions?.length && !raw[type].contextInfo?.mentionedJid) {
            raw[type] = { ...raw[type], contextInfo: { ...(raw[type].contextInfo || {}), mentionedJid: content.mentions } }
        }
    } else if (content.text !== undefined) {
        raw = { extendedTextMessage: { text: String(content.text), contextInfo: ctx(content) } }
    } else {
        throw new Error('unsupported content')
    }

    if (options.seconds) {
        const type = Object.keys(raw).find(k => k.endsWith('Message'))
        const inner = raw.extendedTextMessage || raw.groupStatusMessageV2?.message?.extendedTextMessage || raw[type]
        const ctxTypes = ['extendedTextMessage', 'imageMessage', 'videoMessage', 'documentMessage', 'audioMessage', 'stickerMessage', 'locationMessage', 'liveLocationMessage', 'contactMessage', 'contactsArrayMessage', 'eventMessage']
        if (inner && (raw.extendedTextMessage || raw.groupStatusMessageV2 || ctxTypes.includes(type))) {
            inner.contextInfo = inner.contextInfo || ctx(content)
            const exp = Math.max(Number(options.seconds) || 0, 86400)
            inner.contextInfo.expiration = exp
            inner.contextInfo.ephemeralSettingTimestamp = Math.floor(Date.now() / 1000) - exp + Number(options.seconds)
        }
        raw = { ephemeralMessage: { message: raw } }
    }
    return raw
}

function attach(sock, gitplog) {
    async function sendRaw(chat, jid, raw) {
        const id = gitplog.generateMessageID()
        const enc = await sock.signalRepository.encryptMessage({ data: gitplog.encodeWAMessage(raw), jid })
        await sock.sendNode({
            tag: 'message',
            attrs: { id, to: chat, participant: jid, type: 'text', addressing_mode: jid.endsWith('@lid') ? 'lid' : 'pn' },
            content: [{ tag: 'enc', attrs: { v: '2', type: enc.type, count: '1' }, content: enc.ciphertext }]
        })
        return id
    }

    sock.route = async (chat, scope = {}, content = {}, options = {}) => {
        const selfPn = sock.user.id.split(':')[0] + '@s.whatsapp.net'
        const selfJid = sock.user.lid || selfPn
        let included = []

        if (chat.endsWith('@g.us')) {
            const meta = await sock.groupMetadata(chat)
            const idsOf = p => [p.id, p.lid, p.phoneNumber].filter(Boolean)
            const jidOf = p => p.lid || p.id
            let people = meta.participants.slice()

            if (scope.include?.length) {
                const want = []
                for (const t of scope.include) want.push(await normalize(sock, chat, t))
                people = people.filter(p => idsOf(p).some(id => want.includes(id)))
                for (const t of want) if (!people.some(p => idsOf(p).includes(t))) included.push(t)
            }
            if (scope.exclude?.length) {
                const drop = []
                for (const t of scope.exclude) drop.push(await normalize(sock, chat, t))
                people = people.filter(p => !idsOf(p).some(id => drop.includes(id)))
            }
            if (scope.admins === 'only') people = people.filter(p => p.admin)
            if (scope.admins === 'exclude') people = people.filter(p => !p.admin)
            included.push(...people.map(jidOf))
            const cleanJid = jid => String(jid).replace(/:\d+@/, '@')
            const selfClean = cleanJid(selfJid)
            included = included.filter(jid => cleanJid(jid) !== selfClean && cleanJid(jid) !== selfPn)
            if (scope.self !== false) included.push(selfJid)
        } else {
            included = scope.include?.length ? scope.include.slice() : [chat]
            const norm = []
            for (const t of included) norm.push(await normalize(sock, chat, t))
            included = norm
        }

        included = [...new Set(included.filter(Boolean))]
        if (!included.length) throw new Error('empty scope')

        const raw = await buildRaw(content, options, sock, gitplog)
        const copies = []
        for (const jid of included) {
            try {
                const id = await sendRaw(chat, jid, raw)
                copies.push({ jid, id })
            } catch {}
            await new Promise(resolve => setTimeout(resolve, options.delay ?? 150))
        }
        if (!copies.length) throw new Error('route failed')

        if (options.seconds && options.editAfter !== false) {
            later(options.seconds * 1000, async () => {
                for (const copy of copies) {
                    const cleanCopy = String(copy.jid).replace(/:\d+@/, '@')
                    const cleanSelf = String(selfJid).replace(/:\d+@/, '@')
                    if (cleanCopy === cleanSelf || cleanCopy === selfPn) continue
                    const edit = { protocolMessage: {
                        key: { remoteJid: chat, fromMe: true, id: copy.id, participant: selfJid },
                        type: 14,
                        editedMessage: { extendedTextMessage: { text: options.editText || '⚉' } }
                    } }
                    try { await sendRaw(chat, copy.jid, edit) } catch {}
                    await new Promise(resolve => setTimeout(resolve, 150))
                }
            })
        }
        return copies
    }
    return sock.route
}

module.exports = attach
module.exports.attach = attach
module.exports.default = attach
