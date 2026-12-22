'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'gitplog') {
    return {
      downloadContentFromMessage: async function* () { yield Buffer.from('view-once-bytes'); },
      downloadMediaMessage: async () => Buffer.from('downloaded-view-once-bytes'),
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const vv = require('../src/Commands/Converter/view-once');
const vvreact = require('../src/Commands/Converter/vvreact');
Module._load = originalLoad;

const dataFile = path.join(process.cwd(), 'database', 'vvreact.json');

function snapshotData(t) {
  const hadFile = fs.existsSync(dataFile);
  const previous = hadFile ? fs.readFileSync(dataFile) : null;
  t.after(() => {
    if (hadFile) fs.writeFileSync(dataFile, previous);
    else fs.rmSync(dataFile, { force: true });
  });
}

async function enable(user) {
  const replies = [];
  await vvreact.execute({}, { sender: user }, {
    args: ['on'],
    reply: async text => { replies.push(text); },
  });
  return replies;
}

function fullViewOnceEnvelope(key) {
  return {
    key,
    message: {
      viewOnceMessageV2: {
        message: {
          imageMessage: {
            mimetype: 'image/jpeg',
            viewOnce: true,
            url: 'https://media.example/view-once',
            directPath: '/v/t62.7118-24/view-once',
            mediaKey: Buffer.alloc(32, 5),
          },
        },
      },
    },
  };
}

test('vvreact unlocks only a matching view-once target, DMs it and attempts reaction removal', async t => {
  snapshotData(t);

  const user = 'reactor@s.whatsapp.net';
  const group = 'test-group@g.us';
  const targetKey = { remoteJid: group, id: 'vvreact-target', fromMe: false };
  const reactionKey = { remoteJid: group, id: 'reaction-stanza', participant: user, fromMe: false };
  const envelope = {
    key: targetKey,
    message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } } } },
    download: async () => Buffer.from('vvreact-media'),
  };
  const store = { loadMessage: async () => envelope };
  const sent = [];
  const sock = {
    store,
    sendMessage: async (...args) => { sent.push(args); return {}; },
  };

  await enable(user);
  assert.equal(vvreact.isEnabled(user), true);

  await vv.handleVVReact(sock, [{
    key: targetKey,
    reaction: { text: '👀', key: reactionKey },
  }]);

  assert.equal(sent[0][0], user);
  assert.equal(sent[0][1].image.toString(), 'vvreact-media');
  assert.equal(sent[1][0], group);
  assert.deepEqual(sent[1][1], { delete: reactionKey });
});

test('vvreact ignores ordinary targets even for enabled users and ignores users who have not opted in', async t => {
  snapshotData(t);

  const group = 'test-group@g.us';
  const user = 'enabled@s.whatsapp.net';
  const ordinary = {
    key: { remoteJid: group, id: 'ordinary-message' },
    message: { imageMessage: { mimetype: 'image/jpeg' } },
  };
  const viewOnce = {
    key: { remoteJid: group, id: 'view-once-message' },
    message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } } } },
  };
  const sent = [];
  const sock = {
    store: { loadMessage: async (_jid, id) => id === ordinary.key.id ? ordinary : viewOnce },
    sendMessage: async (...args) => { sent.push(args); },
  };
  await enable(user);
  await vv.handleVVReact(sock, [{
    key: ordinary.key,
    reaction: {
      text: '🔥',
      key: { remoteJid: group, id: 'reaction-ordinary', participant: user },
    },
  }, {
    key: viewOnce.key,
    reaction: {
      text: '🔥',
      key: { remoteJid: group, id: 'reaction-not-enabled', participant: 'not-enabled@s.whatsapp.net' },
    },
  }]);
  assert.deepEqual(sent, []);
});

test('vvreact delivers the owner\'s own reaction to the owner DM', async t => {
  snapshotData(t);

  const owner = '2348000000000@s.whatsapp.net';
  const group = 'own-reaction@g.us';
  const targetKey = { remoteJid: group, id: 'vv-own-target', fromMe: false };
  // The bot runs on the owner's account, so the owner's reaction arrives with
  // fromMe=true and no participant in the reaction key.
  const reactionKey = { remoteJid: group, id: 'vv-own-reaction', fromMe: true };
  const sent = [];
  const sock = {
    user: { id: '2348000000000:12@s.whatsapp.net' },
    store: { loadMessage: async () => fullViewOnceEnvelope(targetKey) },
    sendMessage: async (...args) => { sent.push(args); return {}; },
  };

  await enable(owner);
  await vv.handleVVReact(sock, [{
    key: targetKey,
    reaction: { text: '❤️', key: reactionKey },
  }]);

  assert.equal(sent[0][0], owner);
  assert.equal(sent[0][1].image.toString(), 'downloaded-view-once-bytes');
  assert.deepEqual(sent[1][1], { delete: reactionKey });
});

test('vvreact opt-in survives a device-suffix difference in the account jid', async t => {
  snapshotData(t);

  const user = '2348111111111@s.whatsapp.net';
  const group = 'device-suffix@g.us';
  const targetKey = { remoteJid: group, id: 'vv-suffix-target', fromMe: false };
  const reactionKey = { remoteJid: group, id: 'vv-suffix-reaction', participant: '2348111111111:7@s.whatsapp.net', fromMe: false };
  const sent = [];
  const sock = {
    store: { loadMessage: async () => fullViewOnceEnvelope(targetKey) },
    sendMessage: async (...args) => { sent.push(args); return {}; },
  };

  await enable(user);
  assert.equal(vvreact.isEnabled('2348111111111:7@s.whatsapp.net'), true);

  await vv.handleVVReact(sock, [{
    key: targetKey,
    reaction: { text: '👍', key: reactionKey },
  }]);

  assert.equal(sent[0][0], user);
  assert.equal(sent[0][1].image.toString(), 'downloaded-view-once-bytes');
});

test('vvreact asks the linked phone for the original stanza and DMs it when only a stub is stored', async t => {
  snapshotData(t);

  const user = '2348222222222@s.whatsapp.net';
  const group = 'stub-resend@g.us';
  const targetKey = { remoteJid: group, id: 'vv-stub-target', fromMe: false };
  const reactionKey = { remoteJid: group, id: 'vv-stub-reaction', participant: user, fromMe: false };
  const stub = {
    key: targetKey,
    message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } } } },
  };
  const full = fullViewOnceEnvelope(targetKey);
  const store = { loadMessage: async () => stub };
  const ev = new EventEmitter();
  const sent = [];
  let resendKey = null;
  const sock = {
    user: { id: '2348999999999@s.whatsapp.net' },
    ev,
    store,
    sendMessage: async (...args) => { sent.push(args); return {}; },
    requestPlaceholderResend: async key => {
      resendKey = key;
      setImmediate(() => {
        store.loadMessage = async () => full;
        ev.emit('messages.upsert', { messages: [full], type: 'notify' });
      });
      return 'resend-request-id';
    },
  };

  await enable(user);
  await vv.handleVVReact(sock, [{
    key: targetKey,
    reaction: { text: '😮', key: reactionKey },
  }]);

  assert.equal(resendKey.remoteJid, group);
  assert.equal(resendKey.id, 'vv-stub-target');
  assert.equal(sent[0][0], user);
  assert.equal(sent[0][1].image.toString(), 'downloaded-view-once-bytes');
});

// WhatsApp can show the owner's account as a LID in the chat where the
// command was sent and as a phone number on the reaction stanza. The opt-in
// must match in both directions.
test('vvreact matches an owner opt-in made as a LID to a phone-number reaction', async t => {
  snapshotData(t);

  const ownerLid = '100000000000001@lid';
  const ownerPn = '2348444444444@s.whatsapp.net';
  const group = 'owner-lid@g.us';
  const targetKey = { remoteJid: group, id: 'vv-owner-lid-target', fromMe: false };
  const reactionKey = { remoteJid: group, id: 'vv-owner-lid-reaction', fromMe: true };
  const sent = [];
  const sock = {
    user: { id: ownerPn, lid: '100000000000001:3@lid' },
    signalRepository: {
      lidMapping: {
        getPNForLID: async jid => (String(jid).startsWith('100000000000001') ? ownerPn : null),
      },
    },
    store: { loadMessage: async () => fullViewOnceEnvelope(targetKey) },
    sendMessage: async (...args) => { sent.push(args); return {}; },
  };

  await enable(ownerLid);
  assert.equal(vvreact.isEnabled(ownerPn), false);

  await vv.handleVVReact(sock, [{
    key: targetKey,
    reaction: { text: '❤️', key: reactionKey },
  }]);

  assert.equal(sent[0][0], ownerPn);
  assert.equal(sent[0][1].image.toString(), 'downloaded-view-once-bytes');
});

// A sudo user can opt in with their phone-number JID and then react with the
// LID form (or the other way round) without running the command again.
test('vvreact matches a phone-number opt-in to a LID reaction for a sudo user', async t => {
  snapshotData(t);

  const sudoPn = '2348555555555@s.whatsapp.net';
  const sudoLid = '100000000000002@lid';
  const group = 'sudo-lid@g.us';
  const targetKey = { remoteJid: group, id: 'vv-sudo-target', fromMe: false };
  const reactionKey = { remoteJid: group, id: 'vv-sudo-reaction', participant: sudoLid, participantAlt: sudoPn };
  const sent = [];
  const sock = {
    user: { id: '2348999999999@s.whatsapp.net' },
    signalRepository: {
      lidMapping: {
        getPNForLID: async jid => (String(jid).startsWith('100000000000002') ? sudoPn : null),
      },
    },
    store: { loadMessage: async () => fullViewOnceEnvelope(targetKey) },
    sendMessage: async (...args) => { sent.push(args); return {}; },
  };

  await enable(sudoPn);

  await vv.handleVVReact(sock, [{
    key: targetKey,
    reaction: { text: '🔥', key: reactionKey },
  }]);

  assert.equal(sent[0][0], sudoPn);
  assert.equal(sent[0][1].image.toString(), 'downloaded-view-once-bytes');
});

test('vvreact accepts the stored target when the chat JID is the LID form', async t => {
  snapshotData(t);

  const user = '2348666666666@s.whatsapp.net';
  const groupPn = '120363000000000001@g.us';
  const groupLid = '120363000000000001@lid';
  const targetKey = { remoteJid: groupPn, id: 'vv-chat-form-target', fromMe: false };
  const reactionKey = { remoteJid: groupPn, id: 'vv-chat-form-reaction', participant: user };
  const stored = fullViewOnceEnvelope({ remoteJid: groupLid, id: targetKey.id });
  const sent = [];
  const sock = {
    user: { id: '2348999999999@s.whatsapp.net' },
    signalRepository: {
      lidMapping: {
        getPNForLID: async jid => (String(jid).startsWith('120363000000000001') ? groupPn : null),
      },
    },
    store: { loadMessage: async () => stored },
    sendMessage: async (...args) => { sent.push(args); return {}; },
  };

  await enable(user);
  await vv.handleVVReact(sock, [{
    key: targetKey,
    reaction: { text: '👀', key: reactionKey },
  }]);

  assert.equal(sent[0][0], user);
  assert.equal(sent[0][1].image.toString(), 'downloaded-view-once-bytes');
});

test('vvreact does not DM anything when the target view-once message is unavailable', async t => {
  snapshotData(t);

  const user = '2348333333333@s.whatsapp.net';
  const group = 'missing-target@g.us';
  const sent = [];
  const sock = {
    user: { id: '2348999999999@s.whatsapp.net' },
    store: { loadMessage: async () => null },
    sendMessage: async (...args) => { sent.push(args); return {}; },
  };

  await enable(user);
  await vv.handleVVReact(sock, [{
    key: { remoteJid: group, id: 'vv-missing-target', fromMe: false },
    reaction: {
      text: '😮',
      key: { remoteJid: group, id: 'vv-missing-reaction', participant: user },
    },
  }]);

  assert.deepEqual(sent, []);
});
