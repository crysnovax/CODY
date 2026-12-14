'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const vv = require('../src/Commands/Converter/view-once');
const vvreact = require('../src/Commands/Converter/vvreact');
const dataFile = path.join(process.cwd(), 'database', 'vvreact.json');

test('vvreact unlocks only a matching view-once target, DMs it and attempts reaction removal', async t => {
  const hadFile = fs.existsSync(dataFile);
  const previous = hadFile ? fs.readFileSync(dataFile) : null;
  t.after(() => {
    if (hadFile) fs.writeFileSync(dataFile, previous);
    else fs.rmSync(dataFile, { force: true });
  });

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

  await vvreact.execute(sock, { sender: user }, {
    args: ['on'],
    reply: async () => {},
  });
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
  const hadFile = fs.existsSync(dataFile);
  const previous = hadFile ? fs.readFileSync(dataFile) : null;
  t.after(() => {
    if (hadFile) fs.writeFileSync(dataFile, previous);
    else fs.rmSync(dataFile, { force: true });
  });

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
  await vvreact.execute(sock, { sender: user }, { args: ['on'], reply: async () => {} });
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
