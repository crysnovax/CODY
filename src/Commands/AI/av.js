'use strict';

const axios = require('axios');
const sharp = require('sharp');
const { isIP } = require('node:net');

const API_ROOT = 'https://api.lodearink.name.ng/photoflux/video';
const IMAGE_UPLOAD_API = 'https://api.lodearink.name.ng/upload/image/url';
const POLL_INTERVAL_MS = 10_000;
const MAX_WAIT_MS = 30 * 60 * 1000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_JPEG_BYTES = 3 * 1024 * 1024;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isPrivateHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');

    if (
        !host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
    ) {
        return true;
    }

    const version = isIP(host);

    if (version === 4) {
        const [a, b] = host.split('.').map(Number);
        return (
            a === 0 ||
            a === 10 ||
            a === 127 ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 100 && b >= 64 && b <= 127) ||
            a >= 224
        );
    }

    if (version === 6) {
        if (host.startsWith('::ffff:')) {
            return isPrivateHost(host.slice('::ffff:'.length));
        }
        return host === '::' || host === '::1' || /^(?:fc|fd|fe[89ab]|ff)/i.test(host);
    }

    return false;
}

function normalizePublicUrl(value) {
    try {
        const url = new URL(String(value || '').trim());

        if (
            !['http:', 'https:'].includes(url.protocol) ||
            url.username ||
            url.password ||
            isPrivateHost(url.hostname)
        ) {
            return null;
        }

        return url.toString();
    } catch {
        return null;
    }
}

function unwrap(payload) {
    let value = payload;

    for (let i = 0; i < 3 && value && typeof value === 'object'; i++) {
        if (value.data && typeof value.data === 'object') {
            value = value.data;
        } else if (value.result && typeof value.result === 'object') {
            value = value.result;
        } else {
            break;
        }
    }

    return value && typeof value === 'object' ? value : {};
}

function getVideoUrl(payload) {
    const data = unwrap(payload);
    const output = data.output && typeof data.output === 'object' ? data.output : {};

    return (
        data.videoUrl ||
        data.video_url ||
        data.outputUrl ||
        data.url ||
        output.videoUrl ||
        output.video_url ||
        output.url ||
        ''
    );
}

function getRequestId(payload) {
    const data = unwrap(payload);
    const id = data.requestId ?? data.request_id ?? data.taskId ?? data.task_id ?? data.id;
    return id == null ? '' : String(id).trim();
}

function getHttpError(error, service) {
    const status = Number(error.response?.status || 0);
    const body = error.response?.data;
    let detail = '';

    if (typeof body === 'string') {
        detail = body.replace(/\s+/g, ' ').trim().slice(0, 220);
    } else if (body && typeof body === 'object') {
        const nestedError = body.error && typeof body.error === 'object'
            ? body.error.message || body.error.error
            : body.error;

        detail = String(
            body.title || body.detail || nestedError || body.message || ''
        ).slice(0, 220);

        const rayId = body.ray_id || body.rayId;
        if (rayId) detail += ` (Ray ID: ${rayId})`;
    }

    if (status) {
        return `${service} returned HTTP ${status}${detail ? `: ${detail}` : ''}.`;
    }

    return String(error.message || `${service} request failed.`);
}

function getImportedImageUrl(payload) {
    const data = unwrap(payload);
    const image = data.image && typeof data.image === 'object' ? data.image : {};

    return (
        data.imageUrl ||
        data.image_url ||
        data.url ||
        data.link ||
        data.file ||
        data.display_url ||
        image.url ||
        image.link ||
        ''
    );
}

async function toJpeg(buffer) {
    if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
    if (!buffer.length) throw new Error('The image is empty.');

    if (buffer.length > MAX_IMAGE_BYTES) {
        throw new Error('The image is too large (maximum 20 MB).');
    }

    try {
        for (const [maxDimension, quality] of [[2048, 85], [1600, 78], [1280, 72]]) {
            const jpeg = await sharp(buffer, { limitInputPixels: 40_000_000 })
                .rotate()
                .resize({
                    width: maxDimension,
                    height: maxDimension,
                    fit: 'inside',
                    withoutEnlargement: true
                })
                .flatten({ background: '#ffffff' })
                .jpeg({ quality, mozjpeg: true })
                .toBuffer();

            if (!jpeg.length) throw new Error('Image conversion returned empty data.');
            if (jpeg.length <= MAX_JPEG_BYTES) return jpeg;
        }

        throw new Error('Converted image remains larger than 3 MB.');
    } catch (error) {
        throw new Error(`Could not convert this image to a JPEG: ${error.message}.`);
    }
}

async function uploadImageFromUrl(sourceUrl) {
    const source = String(sourceUrl || '').trim();
    const isJpegDataUrl = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/i.test(source);
    const validSourceUrl = isJpegDataUrl ? source : normalizePublicUrl(source);

    if (!validSourceUrl) {
        throw new Error('The image URL is not a valid public HTTP(S) URL.');
    }

    let response;

    try {
        response = await axios.get(IMAGE_UPLOAD_API, {
            params: { url: validSourceUrl },
            timeout: 90_000
        });
    } catch (error) {
        error.message = getHttpError(error, 'Lodearink image importer');
        throw error;
    }

    const data = unwrap(response.data);

    if (data.ok === false) {
        throw new Error(String(data.error || data.message || 'Lodearink image import failed.'));
    }

    const importedUrl = normalizePublicUrl(getImportedImageUrl(data));

    if (!importedUrl) {
        throw new Error(
            `Lodearink image import returned no usable URL. Response: ${JSON.stringify(data).slice(0, 300)}`
        );
    }

    return importedUrl;
}

async function importImageBuffer(buffer) {
    const jpeg = await toJpeg(buffer);
    const dataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
    return uploadImageFromUrl(dataUrl);
}

async function importImageFromUserUrl(sourceUrl) {
    try {
        return await uploadImageFromUrl(sourceUrl);
    } catch (firstError) {
        // If Lodearink cannot fetch the original URL, normalize the downloaded
        // image and pass its JPEG data URL directly to Lodearink.
        try {
            const validUrl = normalizePublicUrl(sourceUrl);
            if (!validUrl) throw firstError;

            const response = await axios.get(validUrl, {
                responseType: 'arraybuffer',
                timeout: 45_000,
                maxContentLength: MAX_IMAGE_BYTES,
                maxBodyLength: MAX_IMAGE_BYTES
            });

            const buffer = Buffer.from(response.data);
            return await importImageBuffer(buffer);
        } catch (fallbackError) {
            throw new Error(
                `Image import failed: ${getHttpError(firstError, 'Lodearink importer')}; JPEG fallback failed: ${fallbackError.message}`
            );
        }
    }
}

async function uploadQuotedImage(quoted) {
    if (!quoted || typeof quoted.download !== 'function') {
        throw new Error('Reply to an image or provide an image URL.');
    }

    const downloaded = await quoted.download();
    if (!downloaded) throw new Error('Could not download the replied image.');

    return importImageBuffer(
        Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded)
    );
}

async function pollForVideo(requestId, reportProgress) {
    const deadline = Date.now() + MAX_WAIT_MS;

    while (Date.now() < deadline) {
        let data;

        try {
            const response = await axios.get(`${API_ROOT}/status`, {
                params: { requestId },
                timeout: 30_000
            });

            data = unwrap(response.data);
        } catch (error) {
            const statusCode = Number(error.response?.status || 0);

            if (statusCode && statusCode < 500 && statusCode !== 429) {
                throw new Error(getHttpError(error, 'Photoflux status check'));
            }

            await reportProgress('still processing the request...');
            await sleep(POLL_INTERVAL_MS);
            continue;
        }

        const state = String(data.status || '').toLowerCase();

        if (
            data.ok === false ||
            ['failed', 'error', 'cancelled', 'canceled'].includes(state)
        ) {
            throw new Error(String(data.error || `Video generation ${state || 'failed'}.`));
        }

        const rawVideoUrl = getVideoUrl(data);

        if (rawVideoUrl) {
            const videoUrl = normalizePublicUrl(rawVideoUrl);
            if (!videoUrl) throw new Error('Photoflux returned an invalid video URL.');
            return videoUrl;
        }

        if (['completed', 'complete', 'success', 'succeeded'].includes(state)) {
            throw new Error('Photoflux marked the job complete but returned no video URL.');
        }

        const progress = Number.parseFloat(data.progress);
        const queuePosition = Number(data.queuePosition);

        const message = state === 'queued'
            ? `Video queued${Number.isFinite(queuePosition) && queuePosition > 0 ? ` (position ${queuePosition})` : ''}...`
            : `Generating video${Number.isFinite(progress) ? ` — ${Math.max(0, Math.min(99, Math.round(progress)))}%` : '...'}`;

        await reportProgress(message);
        await sleep(POLL_INTERVAL_MS);
    }

    throw new Error('Video generation is taking longer than expected. Please try again later.');
}

module.exports = {
    name: 'aivid',
    alias: ['aivideo'],
    category: 'AI',
    desc: 'Generate a video from a prompt and an image',
    usage:
        '.aivid <prompt> (reply to an image)\n' +
        '.aivid <prompt> | <public image URL>',

    execute: async (sock, m, { args = [], text, reply }) => {
        const input = String(text || args.join(' ') || '').trim();
        const separator = input.indexOf('|');
        const prompt = (separator < 0 ? input : input.slice(0, separator)).trim();
        const suppliedImageUrl = separator < 0 ? '' : input.slice(separator + 1).trim();

        if (!prompt) {
            return reply(
                'Usage: .aivid <prompt> (reply to an image) or .aivid <prompt> | <public image URL>'
            );
        }

        if (prompt.length > 2000) {
            return reply('Please keep the prompt under 2,000 characters.');
        }

        if (separator >= 0 && !suppliedImageUrl) {
            return reply('Add an image URL after the | separator.');
        }

        const quoted = m.quoted;
        const quotedType = `${quoted?.mtype || ''} ${quoted?.mimetype || ''}`.toLowerCase();
        const hasQuotedImage = quotedType.includes('image');
        let imageUrl = '';

        if (suppliedImageUrl) {
            imageUrl = normalizePublicUrl(suppliedImageUrl);

            if (!imageUrl) {
                return reply('Use a valid public HTTP(S) image URL. Private/local URLs are not accepted.');
            }
        } else if (!hasQuotedImage) {
            return reply(
                'Reply to an image with the prompt, or use: .aivid <prompt> | <public image URL>'
            );
        }

        const progressMessage = await sock.sendMessage(
            m.chat,
            { text: '♲\nPreparing your image and starting video generation...' },
            { quoted: m }
        );

        const progressKey = progressMessage?.key;
        let lastProgress = '';

        const reportProgress = async message => {
            if (!progressKey || message === lastProgress) return;
            lastProgress = message;

            try {
                await sock.sendMessage(m.chat, {
                    text: `♲\n${message}`,
                    edit: progressKey
                });
            } catch (error) {
                console.error('[AIVID PROGRESS]', error.message);
            }
        };

        let videoUrl;
        let phase = 'image preparation';

        try {
            if (!imageUrl) {
                await reportProgress('Converting and importing the replied image...');
                imageUrl = await uploadQuotedImage(quoted);
            } else {
                await reportProgress('Importing image through Lodearink...');
                imageUrl = await importImageFromUserUrl(imageUrl);
            }

            phase = 'Photoflux submission';
            await reportProgress('Submitting your video request to Photoflux...');

            const submission = await axios.get(API_ROOT, {
                params: { prompt, imageUrl },
                timeout: 60_000
            });

            const data = unwrap(submission.data);

            if (data.ok === false) {
                throw new Error(String(data.error || 'Photoflux rejected the video request.'));
            }

            const immediateUrl = getVideoUrl(data);

            if (immediateUrl) {
                videoUrl = normalizePublicUrl(immediateUrl);
                if (!videoUrl) throw new Error('Photoflux returned an invalid video URL.');
            } else {
                const requestId = getRequestId(data);
                if (!requestId) throw new Error('Photoflux did not return a request ID.');

                phase = 'Photoflux status check';
                await reportProgress('Request accepted. Waiting for the video...');
                videoUrl = await pollForVideo(requestId, reportProgress);
            }
        } catch (error) {
            console.error('[AIVID]', error.response?.data || error.message || error);

            const message = error.response?.status && phase.startsWith('Photoflux')
                ? getHttpError(error, phase)
                : String(error.message || `${phase} failed.`);

            await reportProgress(`✘ ${message.slice(0, 350)}`);
            return;
        }

        await reportProgress('Video ready — sending it to the chat...');

        try {
            const cardPrompt = prompt.length > 180
                ? `${prompt.slice(0, 177)}...`
                : prompt;

            await sock.sendInteractiveContactCard(m.chat, {
                title: 'Cody AI ⚉',
                body: `*Video generated*\n\n_${cardPrompt}_`,
                video: { url: videoUrl },
                footer: 'Cody AI • crysnovax.com',
                buttonParams: {
                    signup_id: 'test-signup-001',
                    subscription_timestamp: '1793181029',
                    promo_code: 'TEST_ONLY'
                }
            });

            await reportProgress('Video generated and sent.');
        } catch (error) {
            console.error('[AIVID INTERACTIVE SEND]', error.message || error);
            await reportProgress('Video is ready, but the interactive video card could not be sent.');

            try {
                await sock.sendMessage(
                    m.chat,
                    { text: `Video URL: ${videoUrl}` },
                    { quoted: m }
                );
            } catch {}
        }
    }
};
