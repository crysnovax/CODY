'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('admin link in a reply to a member stays exempt even when the member is listed first', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-antilink-reply-admin-'));
    const previousCwd = process.cwd();
    fs.mkdirSync(path.join(dir, 'database'), { recursive: true });
    process.chdir(dir);
    try {
        const group = 'reply-admin@g.us';
        const admin = 'admin@s.whatsapp.net';
        const member = 'member@s.whatsapp.net';
        const sent = [];

        fs.writeFileSync(path.join(dir, 'database', 'antilink.json'), JSON.stringify({
            [group]: { enabled: true, action: 'delete', whitelist: [], permit: [], domains: [] },
        }));

        const sock = {
            user: { id: 'bot@s.whatsapp.net' },
            groupMetadata: async () => ({
                participants: [
                    { id: member, admin: null },
                    { id: 'bot@s.whatsapp.net', admin: 'admin' },
                    { id: admin, admin: 'admin' },
                ],
            }),
            sendMessage: async (_chat, content) => {
                sent.push(content);
                return {};
            },
            groupParticipantsUpdate: async () => {},
        };

        const text = 'https://example.invalid/admin-link';
        const adminReply = {
            isGroup: true,
            chat: group,
            sender: admin,
            key: { remoteJid: group, participant: admin, id: 'admin-reply' },
            message: {
                extendedTextMessage: {
                    text,
                    contextInfo: {
                        participant: member,
                        stanzaId: 'member-message',
                        quotedMessage: { conversation: 'hello' },
                    },
                },
            },
            msg: { contextInfo: { participant: member, stanzaId: 'member-message' } },
            text,
            body: text,
            mtype: 'extendedTextMessage',
        };

        const antilink = require('../src/Commands/Admin/antilink');
        await antilink.handleAntiLink(sock, adminReply, { key: adminReply.key, message: adminReply.message });
        assert.equal(sent.length, 0, 'admin reply quoting a member must not be moderated');

        const memberReply = {
            ...adminReply,
            sender: member,
            key: { remoteJid: group, participant: member, id: 'member-reply' },
            message: {
                extendedTextMessage: {
                    text,
                    contextInfo: {
                        participant: admin,
                        stanzaId: 'admin-message',
                        quotedMessage: { conversation: 'hello' },
                    },
                },
            },
            msg: { contextInfo: { participant: admin, stanzaId: 'admin-message' } },
        };
        await antilink.handleAntiLink(sock, memberReply, { key: memberReply.key, message: memberReply.message });
        assert.ok(sent.some(content => content?.delete), 'member reply quoting an admin is still moderated');
    } finally {
        process.chdir(previousCwd);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
