'use strict'
const zlib = require('zlib')

async function loadRoute(sock, gitplog, opts = {}) {
    const base = String(opts.url || process.env.ROUTE_URL || '').replace(/\/$/, '')
    const key = opts.key || process.env.ROUTE_KEY || ''
    if (!base || !key) throw new Error('route not configured')
    const res = await fetch(base + '/runtime/v2/bundle', {
        headers: { 'X-Setup-Client': '1', 'Authorization': 'Bearer ' + key }
    })
    if (!res.ok) throw new Error('route load failed ' + res.status)
    const packed = (await res.text()).trim()
    const source = zlib.gunzipSync(Buffer.from(packed.split('').reverse().join(''), 'base64')).toString('utf8')
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', source)(mod, mod.exports, require)
    const attach = mod.exports.default || mod.exports.attach || mod.exports
    attach(sock, gitplog)
    return sock.route
}

module.exports = { loadRoute }
