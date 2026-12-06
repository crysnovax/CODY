'use strict';

async function request(method, url, options = {}) {
    const headers = { ...(options.headers || {}) };
    let body = options.data;
    if (body !== undefined && body !== null && typeof body !== 'string' && !(body instanceof URLSearchParams) && !Buffer.isBuffer(body)) {
        headers['content-type'] ||= 'application/json';
        body = JSON.stringify(body);
    }
    const response = await fetch(url, { method, headers, body, redirect: options.maxRedirects === 0 ? 'manual' : 'follow' });
    const raw = await response.arrayBuffer();
    const buffer = Buffer.from(raw);
    let data = buffer;
    if (options.responseType !== 'arraybuffer') {
        const text = buffer.toString('utf8');
        data = options.responseType === 'text' ? text : (() => { try { return JSON.parse(text); } catch { return text; } })();
    }
    if (!response.ok) { const error = new Error(`HTTP ${response.status} ${response.statusText}`); error.response = { status: response.status, data, headers: Object.fromEntries(response.headers.entries()) }; throw error; }
    return { data, status: response.status, headers: Object.fromEntries(response.headers.entries()) };
}
function create(defaults = {}) { const call = (method, url, data, options = {}) => { const target = /^https?:/i.test(url) ? url : `${defaults.baseURL || ''}${url}`; const merged = { ...defaults, ...options, headers: { ...(defaults.headers || {}), ...(options.headers || {}) }, data }; return request(method, target, merged); }; return { get: (url, options) => call('GET', url, undefined, options), post: (url, data, options) => call('POST', url, data, options), put: (url, data, options) => call('PUT', url, data, options), patch: (url, data, options) => call('PATCH', url, data, options), delete: (url, options = {}) => call('DELETE', url, options.data, options) }; }
module.exports = { create, get: (url, options) => request('GET', url, options), post: (url, data, options = {}) => request('POST', url, { ...options, data }), put: (url, data, options = {}) => request('PUT', url, { ...options, data }), patch: (url, data, options = {}) => request('PATCH', url, { ...options, data }), delete: (url, options = {}) => request('DELETE', url, options) };
