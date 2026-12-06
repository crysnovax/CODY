'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { installSocketHealth, getSocketHealth } = require('../src/Plugin/socketHealth')

function makeSocket() {
  return { ev: new EventEmitter() }
}

test('socket health records connection and inbound message activity', () => {
  const sock = makeSocket()
  assert.equal(installSocketHealth(sock, { now: () => 1234 }), true)

  sock.ev.emit('connection.update', { connection: 'open' })
  sock.ev.emit('messages.upsert', { messages: [{ key: { id: 'a' } }, { key: { id: 'b' } }] })

  assert.deepEqual(getSocketHealth(sock), {
    openedAt: 1234,
    lastInboundAt: 1234,
    inboundEvents: 2,
    connectionUpdates: 1,
    closed: false
  })

  sock.ev.emit('connection.update', { connection: 'close' })
  assert.equal(getSocketHealth(sock).closed, true)
})

test('socket health installs only once on a socket', () => {
  const sock = makeSocket()
  assert.equal(installSocketHealth(sock), true)
  assert.equal(installSocketHealth(sock), false)
})
