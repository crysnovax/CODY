'use strict';

const API_BASE = 'https://cody.crysnovax.com';
const ROUTES = new Set(['quick', 'reasoning', 'search', 'vision']);

function getBaseUrl() {
    return String(process.env.CODY_PRIMARY_API_URL || API_BASE).trim().replace(/\/+$/, '');
}

function extractContent(data) {
    const content = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
        return content.map(part => typeof part === 'string' ? part : String(part?.text || '')).join('').trim();
    }
    return '';
}

async function complete(route, messages, options = {}) {
    const name = String(route || '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!ROUTES.has(name)) throw new TypeError(`Unsupported CODY primary API route: ${name || '(empty)'}`);
    if (!Array.isArray(messages) || messages.length === 0) throw new TypeError('CODY primary API requires a non-empty messages array.');

    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable for the CODY primary API.');
    const timeout = Math.max(1000, Number(options.timeout) || (name === 'vision' ? 90000 : 30000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetchImpl(`${getBaseUrl()}/${name}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ messages }),
            signal: controller.signal
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(`CODY primary API /${name} returned HTTP ${response.status}.`);
        const content = extractContent(data);
        if (content.length < 1) throw new Error(`CODY primary API /${name} returned no message content.`);
        return content;
    } finally {
        clearTimeout(timer);
    }
}

function ask(route, content, options = {}) {
    const messages = Array.isArray(content) ? content : [{ role: 'user', content: String(content || '') }];
    return complete(route, messages, options);
}

module.exports = { API_BASE, ROUTES, getBaseUrl, extractContent, complete, ask };
