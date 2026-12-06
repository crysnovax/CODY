'use strict';
const { createAntiMessageModeration } = require('../../Plugin/antiMessageModeration');
const { hasMessageType } = require('../../Plugin/mediaAnti');
const { identityVariants } = require('../../Plugin/identityUtils');
const EVENT_TYPES = ['eventMessage', 'groupEventMessage', 'calendarMessage'];

async function deleteEventMessage(sock, m, mek, context = {}) {
    const rawKey = mek?.__deleteKey || mek?.key || m?.key || {};
    const authors = new Set();
    for (const candidate of [context.senderJid, m?.sender, m?.key?.participant, mek?.key?.participant, mek?.key?.participantAlt]) {
        if (!candidate) continue;
        for (const variant of await identityVariants(sock, candidate)) authors.add(variant);
    }
    const keys = [rawKey, ...[...authors].map(participant => ({
        ...rawKey,
        remoteJid: m.chat,
        fromMe: false,
        participant,
    }))].filter(key => key?.id);
    const seen = new Set();
    let lastError;
    for (const key of keys) {
        const signature = `${key.remoteJid || m.chat}|${key.id}|${key.participant || ''}|${key.participantAlt || ''}`;
        if (seen.has(signature)) continue;
        seen.add(signature);
        try {
            await sock.sendMessage(m.chat, { delete: key });
            return key;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error('No valid event deletion key was available');
}

const plugin = createAntiMessageModeration({
    command: 'antievent',
    aliases: ['noevent'],
    label: 'Anti Event',
    description: 'Block WhatsApp group event messages',
    databaseName: 'antievent.json',
    warningDatabaseName: 'antievent_warns.json',
    detector: payload => EVENT_TYPES.some(type => hasMessageType(payload, type)),
    violationLabel: 'group events',
    deleteMessage: deleteEventMessage
});
plugin.handleAntiEvent = plugin.handleModeration;
plugin.EVENT_TYPES = EVENT_TYPES;
module.exports = plugin;
