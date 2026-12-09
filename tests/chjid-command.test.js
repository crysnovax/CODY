'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const channelJid = require('../src/Commands/Utils/@.js');

test('/chjid resolves invite links with query strings and copies the channel JID', async () => {
    const calls = [];
    const copies = [];
    const sock = {
        newsletterMetadata: async (type, code) => {
            calls.push([type, code]);
            return { id: '120363012345678901@newsletter' };
        },
        sendRichTextCopy: async (chat, content) => copies.push([chat, content])
    };

    await channelJid.execute(sock, { chat: 'chat@example.net' }, {
        args: ['https://whatsapp.com/channel/InviteCode123?view=1']
    });

    assert.deepEqual(calls, [['invite', 'InviteCode123']]);
    assert.equal(copies.length, 1);
    assert.equal(copies[0][0], 'chat@example.net');
    assert.equal(copies[0][1].copyText, '120363012345678901@newsletter');
});

test('/chjid does not throw when newsletter metadata lookup fails', async () => {
    const originalError = console.error;
    const replies = [];
    console.error = () => {};
    try {
        await assert.doesNotReject(() => channelJid.execute({
            newsletterMetadata: async () => {
                throw new Error('Unexpected MEX response');
            }
        }, { chat: 'chat@example.net' }, {
            args: ['https://whatsapp.com/channel/InviteCode123.'],
            reply: async text => replies.push(text)
        }));
    } finally {
        console.error = originalError;
    }
    assert.match(replies[0], /Failed to resolve/);
});
