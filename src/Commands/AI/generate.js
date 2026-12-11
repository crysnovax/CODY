'use strict';

const axios = require('axios');
const { generateImage: generateWithLodearink } = require('../Core/cody-media-api');

const POLLINATIONS_URL = 'https://image.pollinations.ai/prompt';
const PREXZY_IMAGE_URL = 'https://apis.prexzyvilla.site/ai/realistic?prompt=';
const NEGATIVE_PROMPT = 'blurry, low quality, bad anatomy, extra limbs, deformed, distorted face, ugly, cropped';

async function generateFallback(prompt, { full = false, client = axios } = {}) {
    const width = full ? 1280 : 1024;
    const height = full ? 720 : 1024;
    const pollinationsUrl = `${POLLINATIONS_URL}/${encodeURIComponent(prompt)}?width=${width}&height=${height}&nologo=true`;
    try {
        const response = await client.get(pollinationsUrl, { responseType: 'arraybuffer', timeout: 30000 });
        const buffer = Buffer.from(response?.data || []);
        if (buffer.length > 100) return { buffer, url: pollinationsUrl };
    } catch (error) {
        console.error('[Generate] Pollinations fallback failed:', error.message);
    }

    const prexzyUrl = `${PREXZY_IMAGE_URL}${encodeURIComponent(prompt)}&negative_prompt=${encodeURIComponent(NEGATIVE_PROMPT)}`;
    return { url: prexzyUrl };
}

module.exports = {
    name: 'generate',
    alias: ['gen', 'aiimg'],
    desc: 'Generate HD AI images from a prompt',
    category: 'AI',
    usage: '.generate [full] <prompt>',

    execute: async (sock, m, { args = [], reply, imageGenerator = generateWithLodearink, fallbackClient = axios } = {}) => {
        try {
            if (!args.length) return reply('🖼️ Usage:\n.generate <prompt>\n.generate full <prompt>');
            const full = String(args[0] || '').toLowerCase() === 'full';
            const promptParts = full ? args.slice(1) : args;
            const prompt = promptParts.join(' ').trim();
            if (!prompt) return reply('_*✘ Give a valid image prompt*_');

            await sock.sendPresenceUpdate('composing', m.chat).catch(() => {});
            const style = full
                ? ', full body, wide shot, full frame, 8k, ultra HD, highly detailed, cinematic lighting, sharp focus'
                : ', portrait, centered, ultra HD, highly detailed, sharp focus';
            let generated = null;
            try {
                generated = await imageGenerator(prompt + style);
            } catch (error) {
                console.error('[Generate] Lodearink image API failed; trying fallback:', error.message);
            }

            if (generated?.buffer?.length > 100) {
                await sock.sendMessage(m.chat, {
                    image: generated.buffer,
                    mimetype: generated.mimetype || 'image/jpeg',
                    caption: `🎨 *AI Generated (${full ? 'FULL' : 'NORMAL'})*\n\n📝 ${prompt}\n\n⚉ CRYSNOVA AI`
                }, { quoted: m });
                return true;
            }

            const fallback = await generateFallback(prompt + style, { full, client: fallbackClient });
            if (fallback.buffer?.length > 100) {
                await sock.sendMessage(m.chat, {
                    image: fallback.buffer,
                    mimetype: 'image/jpeg',
                    caption: `🎨 *AI Generated (${full ? 'FULL' : 'NORMAL'})*\n\n📝 ${prompt}\n\n⚉ CRYSNOVA AI`
                }, { quoted: m });
                return true;
            }
            if (fallback.url) {
                await sock.sendMessage(m.chat, {
                    image: { url: fallback.url },
                    caption: `🎨 *AI Generated (${full ? 'FULL' : 'NORMAL'})*\n\n📝 ${prompt}\n\n⚉ CRYSNOVA AI`
                }, { quoted: m });
                return true;
            }
            return reply('_*𓄄 Failed to generate image*_');
        } catch (error) {
            console.error('[Generate] Image generation failed:', error.message);
            return reply('_*𓄄 Failed to generate image*_');
        }
    },

    generateFallback
};
