'use strict';

const DEFAULT_BASE_URL = 'https://api.lodearink.name.ng';
const DEFAULT_IMAGE_WAIT_MS = 90000;
const DEFAULT_POLL_INTERVAL_MS = 1500;

function getBaseUrl(options = {}) {
    return String(options.baseUrl || process.env.CODY_MEDIA_API_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
}

async function parseResponse(response) {
    if (typeof response?.json === 'function') {
        try { return await response.json(); } catch {}
    }
    if (typeof response?.text === 'function') {
        const raw = await response.text();
        try { return JSON.parse(raw); } catch { return { message: raw }; }
    }
    return response?.data || {};
}

async function requestJson(fetchImpl, url, { timeout = 20000, method = 'GET', body, headers } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetchImpl(url, {
            method,
            headers: { accept: 'application/json', ...(headers || {}) },
            ...(body !== undefined ? { body } : {}),
            signal: controller.signal
        });
        const data = await parseResponse(response);
        if (!response?.ok) throw new Error(`Lodearink API returned HTTP ${response?.status || 'unknown'}.`);
        return data;
    } finally {
        clearTimeout(timer);
    }
}

function safeTaskUrl(candidate, fallback, baseUrl) {
    const base = new URL(baseUrl);
    const url = new URL(candidate || fallback, base);
    if (url.protocol !== 'https:' || url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith('/aiartgen/')) {
        throw new Error('The image API returned an unsafe polling URL.');
    }
    return url.toString();
}

function safeGeneratedImageUrl(candidate, baseUrl) {
    const url = new URL(candidate);
    const apiHost = new URL(baseUrl).hostname;
    const isLodearinkCdn = url.hostname === 'aiartgen.net' || url.hostname.endsWith('.aiartgen.net');
    if (url.protocol !== 'https:' || url.username || url.password || (url.hostname !== apiHost && !isLodearinkCdn)) {
        throw new Error('The image API returned an unsafe image URL.');
    }
    return url;
}

function extractImageUrls(data) {
    const result = data?.result || data?.data?.result || data?.data || data || {};
    const urls = result?.image_urls || data?.image_urls || result?.images || [];
    if (Array.isArray(urls)) return urls.map(item => typeof item === 'string' ? item : item?.url).filter(Boolean);
    if (typeof urls === 'string') return [urls];
    const single = result?.image_url || result?.imageUrl || data?.image_url || data?.imageUrl;
    return single ? [single] : [];
}

function getTaskState(data) {
    const result = data?.result || data?.data?.result || data?.data || {};
    return String(result?.status || result?.state || data?.status || data?.state || '').toLowerCase();
}

async function downloadGeneratedImage(fetchImpl, url, timeout = 30000) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') throw new Error('The generated image URL must use HTTPS.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetchImpl(parsed.toString(), { method: 'GET', signal: controller.signal });
        if (!response?.ok) throw new Error(`Generated image download returned HTTP ${response?.status || 'unknown'}.`);
        const bytes = await response.arrayBuffer();
        const buffer = Buffer.from(bytes);
        if (buffer.length < 32) throw new Error('The generated image download was empty or incomplete.');
        return buffer;
    } finally {
        clearTimeout(timer);
    }
}

async function generateImage(prompt, options = {}) {
    const text = String(prompt || '').trim();
    if (!text) throw new TypeError('An image prompt is required.');
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable for the image-generation API.');

    const baseUrl = getBaseUrl(options);
    const startUrl = `${baseUrl}/aiartgen/image?prompt=${encodeURIComponent(text)}`;
    const started = await requestJson(fetchImpl, startUrl, { timeout: options.requestTimeout || 20000 });
    if (started?.ok === false) throw new Error(String(started?.message || started?.error || 'Image generation could not be started.'));

    const taskId = String(started?.task_id || started?.result?.task_id || '').trim();
    const resultFallback = taskId
        ? `${baseUrl}/aiartgen/result?taskId=${encodeURIComponent(taskId)}&type=image`
        : '';
    const statusFallback = taskId
        ? `${baseUrl}/aiartgen/status?taskId=${encodeURIComponent(taskId)}&type=image`
        : '';
    const immediateUrls = extractImageUrls(started);
    if (!immediateUrls.length && !taskId) throw new Error('The image API returned neither an image nor a task ID.');

    const resultUrl = immediateUrls.length ? '' : safeTaskUrl(started?.result_url || '', resultFallback, baseUrl);
    const statusUrl = immediateUrls.length ? '' : safeTaskUrl(started?.status_url || started?.polling_url || '', statusFallback, baseUrl);
    const maxWaitMs = Math.max(1000, Number(options.maxWaitMs) || DEFAULT_IMAGE_WAIT_MS);
    const intervalMs = Math.max(0, Number(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS));
    const startedAt = Date.now();
    const wait = options.wait || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    let latest = started;
    let imageUrls = immediateUrls;
    let attempts = 0;

    while (!imageUrls.length && Date.now() - startedAt < maxWaitMs && attempts < (options.maxPolls || 90)) {
        attempts += 1;
        if (attempts > 1 || intervalMs > 0) await wait(intervalMs);
        try {
            latest = await requestJson(fetchImpl, resultUrl, { timeout: options.requestTimeout || 20000 });
        } catch (resultError) {
            try {
                latest = await requestJson(fetchImpl, statusUrl, { timeout: options.requestTimeout || 20000 });
            } catch {
                if (attempts >= (options.maxPolls || 90)) throw resultError;
                continue;
            }
        }
        if (latest?.ok === false) {
            const state = getTaskState(latest);
            if (/failed|error|cancelled|canceled/.test(state)) {
                throw new Error(String(latest?.result?.error_message || latest?.error_message || latest?.message || `Image generation ${state}.`));
            }
        }
        imageUrls = extractImageUrls(latest);
        const state = getTaskState(latest);
        if (/failed|error|cancelled|canceled/.test(state)) {
            throw new Error(String(latest?.result?.error_message || latest?.error_message || latest?.message || `Image generation ${state}.`));
        }
    }

    if (!imageUrls.length) throw new Error(`Image generation did not finish within ${maxWaitMs} ms.`);
    const imageUrl = safeGeneratedImageUrl(imageUrls[0], baseUrl);
    const buffer = await downloadGeneratedImage(fetchImpl, imageUrl.toString(), options.downloadTimeout || 30000);
    return { buffer, url: imageUrl.toString(), prompt: text, taskId, result: latest };
}

function normalizeTranscript(data) {
    const transcript = data?.transcript || data?.result?.transcript || {};
    if (Array.isArray(transcript?.segments)) {
        const joined = transcript.segments.map(segment => String(segment?.text || '').trim()).filter(Boolean).join(' ').trim();
        if (joined) return joined;
    }
    if (typeof transcript === 'string' && transcript.trim()) return transcript.trim();
    if (typeof transcript?.text === 'string' && transcript.text.trim()) return transcript.text.trim();
    if (typeof data?.text === 'string' && data.text.trim()) return data.text.trim();
    return '';
}

async function transcribeAudio(buffer, options = {}) {
    if (!buffer || !Buffer.from(buffer).length) throw new TypeError('An audio buffer is required.');
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const FormDataCtor = options.FormDataCtor || globalThis.FormData;
    const BlobCtor = options.BlobCtor || globalThis.Blob;
    if (typeof fetchImpl !== 'function' || typeof FormDataCtor !== 'function' || typeof BlobCtor !== 'function') {
        throw new Error('Fetch, FormData, and Blob are required for audio transcription.');
    }

    const mimeType = String(options.mimeType || 'audio/ogg');
    const filename = String(options.filename || 'voice.ogg');
    const form = new FormDataCtor();
    form.append('file', new BlobCtor([Buffer.from(buffer)], { type: mimeType }), filename);
    const response = await requestJson(fetchImpl, `${getBaseUrl(options)}/transcribe/transcribe`, {
        method: 'POST',
        body: form,
        timeout: options.timeout || 120000
    });
    const text = normalizeTranscript(response);
    if (!text) throw new Error('The transcription API returned no transcript.');
    return text;
}

module.exports = {
    DEFAULT_BASE_URL,
    getBaseUrl,
    extractImageUrls,
    getTaskState,
    safeGeneratedImageUrl,
    normalizeTranscript,
    generateImage,
    transcribeAudio
};
