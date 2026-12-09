#!/usr/bin/env node
'use strict'

/**
 * Experimental only: bypasses updateProfilePicture() image conversion and sends
 * the supplied bytes directly in a w:profile:picture IQ node.
 *
 * This does not connect to WhatsApp by itself. Import sendRawProfileAnimation()
 * from a running Baileys/plogme socket, or use the CLI only through a wrapper
 * that supplies a connected socket.
 *
 * The CLI is intentionally dry-run unless CONFIRM_PROFILE_ANIMATION=1 is set.
 */

const fs = require('node:fs')
const path = require('node:path')

const WA_SERVER = 's.whatsapp.net'
const XMLNS = 'w:profile:picture'

function usage() {
  console.log(`Usage:
  node scripts/test-profile-animation.cjs <jid> <gif-or-video> [type] [--target]

Examples:
  node scripts/test-profile-animation.cjs 1203...@s.whatsapp.net ./avatar.gif gif
  node scripts/test-profile-animation.cjs 1203...@g.us ./avatar.mp4 video --target

Types are experimental values placed in picture.attrs.type. Try one at a time:
  image       standard control value, but with the original bytes
  gif         experimental
  video       experimental
  image/gif   experimental MIME-style value
  video/mp4   experimental MIME-style value

The command prints the IQ and remains dry-run unless the caller wires it to a
connected socket and sets CONFIRM_PROFILE_ANIMATION=1.\n`)
}

function normalizeType(type = 'image') {
  const allowed = new Set(['image', 'gif', 'video', 'image/gif', 'video/mp4'])
  if (!allowed.has(type)) {
    throw new Error(`Unsupported test type: ${type}`)
  }
  return type
}

/**
 * Build the raw node. `target` is for group/channel targets. For the account's
 * own profile, omit target (the same behavior as Baileys updateProfilePicture).
 */
function buildProfileAnimationIq({ jid, bytes, type = 'image', target = false }) {
  if (!jid || typeof jid !== 'string') throw new TypeError('jid is required')
  if (!Buffer.isBuffer(bytes)) throw new TypeError('bytes must be a Buffer')

  const attrs = { type: normalizeType(type) }

  return {
    tag: 'iq',
    attrs: {
      to: WA_SERVER,
      type: 'set',
      xmlns: XMLNS,
      ...(target ? { target: jid } : {})
    },
    content: [{
      tag: 'picture',
      attrs,
      content: bytes
    }]
  }
}

/**
 * Send raw bytes without generateProfilePicture(), sharp, Jimp, cropping, or
 * JPEG re-encoding. The caller owns the connected socket and authorization.
 */
async function sendRawProfileAnimation({ sock, jid, filePath, type = 'image', target = false }) {
  if (!sock || typeof sock.query !== 'function') {
    throw new TypeError('A connected socket with sock.query() is required')
  }
  const bytes = fs.readFileSync(path.resolve(filePath))
  const iq = buildProfileAnimationIq({ jid, bytes, type, target })
  return sock.query(iq)
}

async function main(argv) {
  if (argv.length < 2 || argv.includes('--help') || argv.includes('-h')) {
    usage()
    return
  }

  const [jid, filePath, type = 'image', ...flags] = argv
  const target = flags.includes('--target')
  const bytes = fs.readFileSync(path.resolve(filePath))
  const iq = buildProfileAnimationIq({ jid, bytes, type, target })

  console.log(JSON.stringify({
    dryRun: process.env.CONFIRM_PROFILE_ANIMATION !== '1',
    jid,
    target,
    type,
    file: path.resolve(filePath),
    bytes: bytes.length,
    iq: {
      tag: iq.tag,
      attrs: iq.attrs,
      content: [{ tag: 'picture', attrs: iq.content[0].attrs, bytes: bytes.length }]
    }
  }, null, 2))

  if (process.env.CONFIRM_PROFILE_ANIMATION !== '1') {
    console.log('\nDry-run only. No WhatsApp request was sent.')
    console.log('To execute, import sendRawProfileAnimation() from a connected bot socket.')
  }
}

module.exports = {
  buildProfileAnimationIq,
  sendRawProfileAnimation
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Profile animation experiment failed: ${error.message}`)
    process.exitCode = 1
  })
}
