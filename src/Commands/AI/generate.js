'use strict';

const axios = require('axios');
const { generateImage: generateWithLodearink } = require('../Core/cody-media-api');

const POLLINATIONS_URL = 'https://image.pollinations.ai/prompt';
const PREXZY_IMAGE_URL = 'https://apis.prexzyvilla.site/ai/realistic?prompt=';
const NEGATIVE_PROMPT = 'blurry, low quality, bad anatomy, extra limbs, deformed, distorted face, ugly, cropped';
const NO_PERSON_NEGATIVE = `${NEGATIVE_PROMPT}, person, people, human, face, portrait, model, man, woman, girl, boy`;

const IMAGE_COLORS = new Set([
    'red', 'green', 'blue', 'yellow', 'orange', 'purple', 'pink', 'brown', 'black', 'white',
    'gray', 'grey', 'gold', 'golden', 'silver', 'cyan', 'magenta', 'violet', 'indigo', 'teal',
    'maroon', 'navy', 'beige', 'lime', 'turquoise', 'lavender'
]);
const PERSON_WORDS = /\b(man|woman|boy|girl|person|people|human|child|kid|baby|toddler|portrait|face|headshot|selfie|model|character|hero|heroine|king|queen|prince|princess|warrior|soldier|nurse|doctor|teacher|dancer|singer|actor|actress|anime|avatar|guy|lady)\b/i;

function stripEmoji(text) {
    return String(text || '')
        .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2190}-\u{21FF}]/gu, ' ')
        .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// Short prompts often put the colour after the noun ("apple green"). The image
// model reads that as a colour word and draws a green person. Turn it into
// "a green apple" so the literal object is drawn. (FIX 11-12-26)
function normalizeImagePrompt(raw) {
    const text = stripEmoji(raw);
    const words = text.split(' ').filter(Boolean);
    const lead = /^(a|an|the)$/i.test(words[0] || '') ? 1 : 0;
    const bare = words.slice(lead);
    if (bare.length === 2 && IMAGE_COLORS.has(bare[1].toLowerCase())) {
        const subject = bare[0];
        const color = bare[1].toLowerCase();
        const article = /^[aeiou]/i.test(color) ? 'an' : 'a';
        return `${article} ${color} ${subject.toLowerCase()}`;
    }
    return text;
}

function wantsPerson(prompt) {
    return PERSON_WORDS.test(String(prompt || ''));
}

async function generateFallback(prompt, { full = false, client = axios, negative = NEGATIVE_PROMPT } = {}) {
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

    const prexzyUrl = `${PREXZY_IMAGE_URL}${encodeURIComponent(prompt)}&negative_prompt=${encodeURIComponent(negative)}`;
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
            const rawPrompt = promptParts.join(' ').trim();
            if (!rawPrompt) return reply('_*✘ Give a valid image prompt*_');
            const prompt = normalizeImagePrompt(rawPrompt) || rawPrompt;
            const person = wantsPerson(prompt);

            await sock.sendPresenceUpdate('composing', m.chat).catch(() => {});
            const quality = ', ultra HD, highly detailed, sharp focus';
            const style = person
                ? (full ? ', full body, wide shot, full frame, 8k, cinematic lighting' : ', portrait, centered') + quality
                : (full ? ', wide shot, full frame, 8k, product shot, natural lighting' : ', centered, single subject, product shot, natural lighting') + quality + ', no people, no humans, no faces';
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

            const fallback = await generateFallback(prompt + style, {
                full,
                client: fallbackClient,
                negative: person ? NEGATIVE_PROMPT : NO_PERSON_NEGATIVE
            });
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

    generateFallback,
    normalizeImagePrompt,
    wantsPerson
};
