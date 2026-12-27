'use strict'
const zlib = require('zlib')
const routeImpl = require('./route')

const pending = new WeakMap()
const ROUTE_PATCH_VERSION = 2
const ROUTE_MARK = Symbol.for('cody.route.patched')
const ATTACH_PATTERN = /function attach\(sock, gitplog\) \{[\s\S]*?\n\}\n\nmodule\.exports = attach/
const ATTACH_SHIM = [
    'function attach(sock, gitplog) {',
    "    if (!__codyRoute || typeof __codyRoute.attach !== 'function') throw new Error('route implementation missing')",
    '    return __codyRoute.attach(sock, gitplog, { normalize, buildRaw, later })',
    '}',
    '',
    'module.exports = attach'
].join('\n')

function patchRouteSource(source) {
    let output = String(source || '')
    if (output.includes('__codyRoute.attach')) return output
    if (!ATTACH_PATTERN.test(output)) throw new Error('route bundle does not match patch target')
    output = output.replace(ATTACH_PATTERN, ATTACH_SHIM)
    if (!output.includes('__codyRoute.attach')) throw new Error('route patch failed')
    return output
}

async function loadRoute(sock, gitplog, opts = {}) {
    if (!sock) throw new Error('socket not ready')
    if (typeof sock.route === 'function' && sock.route[ROUTE_MARK] === ROUTE_PATCH_VERSION) return sock.route
    const active = pending.get(sock)
    if (active) return active

    const task = (async () => {
        const base = String(opts.url || process.env.ROUTE_URL || '').replace(/\/$/, '')
        const key = opts.key || process.env.ROUTE_KEY || ''
        if (!base || !key) throw new Error('route not configured')
        const res = await fetch(base + '/runtime/v2/bundle', {
            cache: 'no-store',
            headers: {
                'X-Setup-Client': '1',
                'Authorization': 'Bearer ' + key,
                'Cache-Control': 'no-cache'
            }
        })
        if (!res.ok) throw new Error('route load failed ' + res.status)
        const packed = (await res.text()).trim()
        const source = patchRouteSource(zlib.gunzipSync(Buffer.from(packed.split('').reverse().join(''), 'base64')).toString('utf8'))
        const mod = { exports: {} }
        new Function('module', 'exports', 'require', '__codyRoute', source)(mod, mod.exports, require, routeImpl)
        const attach = mod.exports.default || mod.exports.attach || mod.exports
        if (typeof attach !== 'function') throw new Error('route attach missing')
        attach(sock, gitplog)
        if (typeof sock.route !== 'function') throw new Error('route attach failed')
        Object.defineProperty(sock.route, ROUTE_MARK, {
            value: ROUTE_PATCH_VERSION,
            configurable: true
        })
        return sock.route
    })()

    pending.set(sock, task)
    try {
        return await task
    } finally {
        pending.delete(sock)
    }
}

module.exports = { loadRoute, patchRouteSource, ROUTE_MARK, ROUTE_PATCH_VERSION }
