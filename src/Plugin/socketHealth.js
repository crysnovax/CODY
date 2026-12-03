'use strict'

const INSTALLED = Symbol.for('cody.socketHealthInstalled')
const STATE = Symbol.for('cody.socketHealthState')

function installSocketHealth(sock, { now = Date.now } = {}) {
  if (!sock || !sock.ev || typeof sock.ev.on !== 'function') return false
  if (sock[INSTALLED]) return false

  const state = {
    openedAt: null,
    lastInboundAt: null,
    inboundEvents: 0,
    connectionUpdates: 0,
    closed: false
  }
  sock[STATE] = state

  sock.ev.on('messages.upsert', payload => {
    const count = Array.isArray(payload?.messages) ? payload.messages.length : 0
    if (count > 0) {
      state.inboundEvents += count
      state.lastInboundAt = now()
    }
  })

  sock.ev.on('connection.update', update => {
    state.connectionUpdates += 1
    if (update?.connection === 'open') {
      state.openedAt = now()
      state.closed = false
    } else if (update?.connection === 'close') {
      state.closed = true
    }
  })

  Object.defineProperty(sock, INSTALLED, { value: true })
  return true
}

function getSocketHealth(sock) {
  return sock?.[STATE] || null
}

module.exports = { installSocketHealth, getSocketHealth }
