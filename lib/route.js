'use strict'

const crypto = require('crypto')

function cleanJid(jid) {
    return String(jid || '').replace(/:\d+@/, '@')
}

function normalizeDevice(jid) {
    const value = String(jid || '')
    const at = value.indexOf('@')
    if (at < 0) return value
    const server = value.slice(at + 1)
    const userPart = value.slice(0, at)
    const [user, device] = userPart.split(':')
    if (!device || Number(device) === 0) return `${user}@${server}`
    return `${user}:${device}@${server}`
}

function deviceSuffix(jid) {
    const userPart = String(jid || '').split('@')[0]
    const [, device] = userPart.split(':')
    return device && Number(device) !== 0 ? `:${device}` : ''
}

function isLidJid(jid) {
    return String(jid || '').endsWith('@lid')
}

function createIdentity(sock) {
    const meId = normalizeDevice(sock?.user?.id || '')
    const meLid = normalizeDevice(sock?.user?.lid || '')
    const selfPn = meId ? `${cleanJid(meId).split('@')[0]}@s.whatsapp.net` : ''
    const selfJid = cleanJid(meLid || selfPn)
    const selfPnUser = selfPn ? selfPn.split('@')[0] : ''
    const selfLidUser = isLidJid(selfJid) ? selfJid.split('@')[0] : ''
    const senderDevices = new Set([meId, meLid].filter(Boolean))
    const selfIds = new Set([selfJid, selfPn, cleanJid(meId), cleanJid(meLid)].filter(Boolean))
    return { meId, meLid, selfPn, selfJid, selfPnUser, selfLidUser, senderDevices, selfIds }
}

function matchesSelf(identity, jid) {
    const value = normalizeDevice(jid)
    if (!value) return false
    if (identity.selfIds.has(cleanJid(value))) return true
    const [userPart, server] = value.split('@')
    const user = String(userPart || '').split(':')[0]
    if (server === 's.whatsapp.net' && identity.selfPnUser && user === identity.selfPnUser) return true
    if (server === 'lid' && identity.selfLidUser && user === identity.selfLidUser) return true
    return false
}

function isOwnDevice(identity, jid) {
    const value = normalizeDevice(jid)
    if (!value) return false
    if (identity.senderDevices.has(value)) return false
    return matchesSelf(identity, value)
}

function alignOwnNamespace(identity, jid, primarySelf) {
    const value = normalizeDevice(jid)
    const suffix = deviceSuffix(value)
    const user = String(value.split('@')[0] || '').split(':')[0]
    if (isLidJid(primarySelf)) {
        if (value.endsWith('@s.whatsapp.net') && user === identity.selfPnUser) {
            return `${identity.selfLidUser}${suffix}@lid`
        }
        return value
    }
    if (value.endsWith('@lid') && user === identity.selfLidUser) {
        return `${identity.selfPnUser}${suffix}@s.whatsapp.net`
    }
    return value
}

async function resolveDevices(sock, identity, userJid, options = {}) {
    const self = Boolean(options.self)
    const primarySelf = options.primarySelf || identity.selfJid || identity.selfPn
    const devices = []
    const seen = new Set()
    const add = jid => {
        let value = normalizeDevice(jid)
        if (!value || !value.includes('@')) return
        if (self) {
            if (identity.senderDevices.has(value)) return
            if (!matchesSelf(identity, value)) return
            value = alignOwnNamespace(identity, value, primarySelf)
        } else if (matchesSelf(identity, value)) {
            return
        }
        if (seen.has(value)) return
        seen.add(value)
        devices.push(value)
    }

    const query = self ? primarySelf : userJid
    if (query && typeof sock.getUSyncDevices === 'function') {
        try {
            const found = await sock.getUSyncDevices([query], false, false)
            for (const item of found || []) {
                add(typeof item === 'string' ? item : item?.jid)
            }
        } catch {}
    }
    if (self) add(primarySelf)
    if (!devices.length) add(self ? primarySelf : userJid)
    return devices
}

function withContextInfo(raw) {
    const message = { ...raw }
    const skipSecret = message.reactionMessage
        || message.encReactionMessage
        || message.encEventResponseMessage
        || message.pollUpdateMessage
    if (!skipSecret) {
        const context = { ...(message.messageContextInfo || {}) }
        if (!context.messageSecret) context.messageSecret = crypto.randomBytes(32)
        message.messageContextInfo = context
    }
    return message
}

function buildDeviceIdentityNode(sock, gitplog) {
    const account = sock?.authState?.creds?.account
    if (!account) return null
    try {
        const encoder = gitplog?.encodeSignedDeviceIdentity || require('gitplog').encodeSignedDeviceIdentity
        if (typeof encoder !== 'function') return null
        return { tag: 'device-identity', attrs: {}, content: encoder(account, true) }
    } catch {
        return null
    }
}

function attach(sock, gitplog, helpers = {}) {
    const normalize = helpers.normalize
    const buildRaw = helpers.buildRaw
    const later = helpers.later
    const identity = createIdentity(sock)
    const encode = typeof gitplog.encodeWAMessage === 'function'
        ? gitplog.encodeWAMessage
        : message => Buffer.from(JSON.stringify(message))

    async function encryptFor(deviceJid, payload) {
        const data = encode(payload)
        try {
            return await sock.signalRepository.encryptMessage({ data, jid: deviceJid })
        } catch (error) {
            if (typeof sock.assertSessions !== 'function') throw error
            try {
                await sock.assertSessions([deviceJid], true)
            } catch {}
            return sock.signalRepository.encryptMessage({ data, jid: deviceJid })
        }
    }

    sock.route = async (chat, scope = {}, content = {}, options = {}) => {
        const group = String(chat || '').endsWith('@g.us')
        let mode = 'lid'
        let included = []

        if (group) {
            const meta = await sock.groupMetadata(chat)
            mode = String(meta?.addressingMode || 'lid').toLowerCase() === 'pn' ? 'pn' : 'lid'
            const participants = Array.isArray(meta?.participants) ? meta.participants.slice() : []
            const idsOf = participant => [participant.id, participant.jid, participant.lid, participant.phoneNumber]
                .filter(Boolean)
                .map(cleanJid)
            let people = participants

            if (scope.include?.length) {
                const want = []
                for (const target of scope.include) want.push(await normalize(sock, chat, target))
                const wanted = want.map(cleanJid)
                people = people.filter(participant => idsOf(participant).some(id => wanted.includes(id)))
                for (const target of want) {
                    const cleaned = cleanJid(target)
                    if (!people.some(participant => idsOf(participant).includes(cleaned))) included.push(cleaned)
                }
            }
            if (scope.exclude?.length) {
                const drop = []
                for (const target of scope.exclude) drop.push(await normalize(sock, chat, target))
                const dropped = drop.map(cleanJid)
                people = people.filter(participant => !idsOf(participant).some(id => dropped.includes(id)))
            }
            if (scope.admins === 'only') people = people.filter(participant => participant.admin)
            if (scope.admins === 'exclude') people = people.filter(participant => !participant.admin)
            included.push(...people.map(participant => participantsJid(participant)).filter(Boolean))

            const explicitSelf = Boolean(scope.include?.length) && included.some(jid => matchesSelf(identity, jid))
            if (!scope.include?.length && scope.self === false) {
                included = included.filter(jid => !matchesSelf(identity, jid))
            }
            if (scope.self !== false && !explicitSelf && !included.some(jid => matchesSelf(identity, jid))) {
                included.push(identity.selfJid || identity.selfPn)
            }
        } else {
            included = scope.include?.length ? scope.include.slice() : [chat]
            const normalized = []
            for (const target of included) normalized.push(await normalize(sock, chat, target))
            included = normalized
            if (scope.self === false) {
                included = included.filter(jid => !matchesSelf(identity, jid))
            } else if (!included.some(jid => matchesSelf(identity, jid))) {
                included.push(identity.selfJid || identity.selfPn)
            }
        }

        const primarySelf = mode === 'pn'
            ? (identity.selfPn || identity.selfJid)
            : (identity.selfJid || identity.selfPn)
        const cleanIncluded = []
        for (const rawJid of included) {
            const jid = cleanJid(rawJid)
            if (!jid) continue
            if (matchesSelf(identity, jid)) {
                if (cleanIncluded.some(entry => entry.self)) continue
                cleanIncluded.push({ jid: primarySelf || jid, self: true })
            } else if (!cleanIncluded.some(entry => entry.jid === jid)) {
                cleanIncluded.push({ jid, self: false })
            }
        }
        if (!cleanIncluded.length) throw new Error('empty scope')

        const recipients = []
        for (const entry of cleanIncluded) {
            const devices = await resolveDevices(sock, identity, entry.jid, {
                self: entry.self,
                primarySelf,
                mode,
            })
            if (devices.length) recipients.push({ ...entry, devices })
        }
        if (!recipients.length) throw new Error('empty scope')

        const allDevices = [...new Set(recipients.flatMap(entry => entry.devices))]
        if (typeof sock.assertSessions === 'function') {
            try {
                await sock.assertSessions(allDevices, false)
            } catch {}
        }

        const raw = await buildRaw(content, options, sock, gitplog)
        const outgoing = withContextInfo(raw)
        const deviceSent = {
            deviceSentMessage: { destinationJid: chat, message: outgoing },
            messageContextInfo: outgoing.messageContextInfo,
        }

        const nodes = []
        const delivered = []
        for (const recipient of recipients) {
            for (const deviceJid of recipient.devices) {
                const own = recipient.self || isOwnDevice(identity, deviceJid)
                try {
                    const enc = await encryptFor(deviceJid, own ? deviceSent : outgoing)
                    nodes.push({
                        tag: 'to',
                        attrs: { jid: deviceJid },
                        content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
                    })
                    delivered.push({ user: recipient.jid, self: Boolean(recipient.self), device: deviceJid, type: enc.type })
                } catch {}
            }
        }
        if (!nodes.length) throw new Error('route failed')

        const id = gitplog.generateMessageID()
        const identityNode = nodes.some(node => node.content?.[0]?.attrs?.type === 'pkmsg')
            ? buildDeviceIdentityNode(sock, gitplog)
            : null
        if (group) {
            const stanza = {
                tag: 'message',
                attrs: { id, to: chat, type: 'text', addressing_mode: mode },
                content: [
                    { tag: 'participants', attrs: {}, content: nodes },
                    { tag: 'enc', attrs: { v: '2', type: 'skmsg' } },
                ],
            }
            if (identityNode) stanza.content.push(identityNode)
            await sock.sendNode(stanza)
        } else {
            const stanza = {
                tag: 'message',
                attrs: { id, to: chat, type: 'text' },
                content: [{ tag: 'participants', attrs: {}, content: nodes }],
            }
            if (identityNode) stanza.content.push(identityNode)
            await sock.sendNode(stanza)
        }

        const copies = recipients
            .filter(recipient => delivered.some(entry => entry.user === recipient.jid))
            .map(recipient => ({ jid: recipient.jid, id }))

        if (!copies.length) throw new Error('route failed')

        if (options.seconds && options.editAfter !== false) {
            later(options.seconds * 1000, async () => {
                const edit = {
                    protocolMessage: {
                        key: { remoteJid: chat, fromMe: true, id, participant: primarySelf },
                        type: 14,
                        editedMessage: { extendedTextMessage: { text: options.editText || '⚉' } },
                    },
                }
                for (const copy of copies) {
                    const recipient = recipients.find(entry => entry.jid === copy.jid)
                    if (!recipient || recipient.self) continue
                    try {
                        const enc = await encryptFor(recipient.jid, edit)
                        await sock.sendNode({
                            tag: 'message',
                            attrs: {
                                id: gitplog.generateMessageID(),
                                to: chat,
                                participant: recipient.jid,
                                type: 'text',
                                addressing_mode: String(recipient.jid).endsWith('@lid') ? 'lid' : 'pn',
                            },
                            content: [{ tag: 'enc', attrs: { v: '2', type: enc.type }, content: enc.ciphertext }],
                        })
                    } catch {}
                }
            })
        }

        if (options.delay) {
            await new Promise(resolve => setTimeout(resolve, options.delay))
        }
        return copies
    }

    return sock.route
}

function participantsJid(participant) {
    return participant?.lid || participant?.id || null
}

module.exports = {
    attach,
    createIdentity,
    matchesSelf,
    isOwnDevice,
    resolveDevices,
    cleanJid,
    normalizeDevice,
}
