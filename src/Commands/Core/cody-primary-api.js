'use strict';

const API_BASE = 'https://cody.crysnovax.com';
const ROUTES = new Set(['quick', 'reasoning', 'search', 'vision']);

function getBaseUrl() {
    return String(process.env.CODY_PRIMARY_API_URL || API_BASE).trim().replace(/\/+$/, '');
}

function normalizeRoute(route) {
    const name = String(route || '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!ROUTES.has(name)) throw new TypeError(`Unsupported CODY primary API route: ${name || '(empty)'}`);
    return name;
}

function extractContent(data) {
    const content = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
        return content.map(part => typeof part === 'string' ? part : String(part?.text || '')).join('').trim();
    }
    return '';
}

function streamDelta(payload) {
    const delta = payload?.choices?.[0]?.delta || {};
    return {
        reasoning: typeof delta.reasoning_content === 'string' ? delta.reasoning_content
            : (typeof delta.reasoning === 'string' ? delta.reasoning : ''),
        content: typeof delta.content === 'string' ? delta.content : ''
    };
}

async function complete(route, messages, options = {}) {
    const name = normalizeRoute(route);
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

// The reasoning endpoint sends Server-Sent Events: reasoning_content deltas
// first, then the answer. Reading them lets the chat show the steps Cody is
// taking instead of waiting silently for the final text.
// (@crysnovax—FIX11-12-26)
async function completeStream(route, messages, options = {}) {
    const name = normalizeRoute(route);
    if (!Array.isArray(messages) || messages.length === 0) throw new TypeError('CODY primary API requires a non-empty messages array.');

    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable for the CODY primary API.');
    const timeout = Math.max(1000, Number(options.timeout) || (name === 'vision' ? 90000 : 60000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const onReasoning = typeof options.onReasoning === 'function' ? options.onReasoning : null;
    const onContent = typeof options.onContent === 'function' ? options.onContent : null;

    let content = '';
    let raw = '';
    const handleLine = line => {
        const trimmed = String(line || '').trim();
        if (!trimmed) return;
        const payloadText = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
        if (!payloadText || payloadText === '[DONE]') return;
        let data;
        try { data = JSON.parse(payloadText); } catch { return; }
        const delta = streamDelta(data);
        if (delta.reasoning) {
            try { onReasoning?.(delta.reasoning); } catch {}
        }
        if (delta.content) {
            content += delta.content;
            try { onContent?.(delta.content); } catch {}
        }
    };

    try {
        const response = await fetchImpl(`${getBaseUrl()}/${name}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
            body: JSON.stringify({ messages, stream: true }),
            signal: controller.signal
        });
        if (response.ok === false) throw new Error(`CODY primary API /${name} returned HTTP ${response.status}.`);

        if (response.body && typeof response.body.getReader === 'function') {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let pending = '';
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                const text = decoder.decode(value, { stream: true });
                raw += text;
                pending += text;
                const lines = pending.split(/\r?\n/);
                pending = lines.pop() || '';
                for (const line of lines) handleLine(line);
            }
            pending += decoder.decode();
            for (const line of pending.split(/\r?\n/)) handleLine(line);
        } else if (typeof response.text === 'function') {
            raw = await response.text();
            for (const line of raw.split(/\r?\n/)) handleLine(line);
        }

        if (content.trim().length < 1) {
            // The endpoint ignored "stream": true and answered with one JSON body.
            let data = null;
            try { data = JSON.parse(raw); } catch {}
            content = extractContent(data);
        }
        if (content.trim().length < 1) throw new Error(`CODY primary API /${name} returned no message content.`);
        return content.trim();
    } finally {
        clearTimeout(timer);
    }
}

function ask(route, content, options = {}) {
    const messages = Array.isArray(content) ? content : [{ role: 'user', content: String(content || '') }];
    return complete(route, messages, options);
}

module.exports = { API_BASE, ROUTES, getBaseUrl, extractContent, complete, completeStream, ask };
