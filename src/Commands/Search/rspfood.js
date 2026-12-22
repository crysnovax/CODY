'use strict';

// CODY_PLUGIN_METADATA name: 'recipsearch' category: 'Search'

const {
    generateWAMessageFromContent,
    proto,
    prepareWAMessageMedia
} = require('gitplog');

const FETCH_DELAY_MS = 500;
const MAX_RESULTS = 10;
const MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = 'CODY-RECIP/1.0';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
    name: 'recipsearch',

    alias: [],

    desc: 'Search recipes and send them as a carousel',

    category: 'Search',

    usage: '.recipsearch <query>',

    execute: async (
        sock,
        m,
        {
            text,
            args = [],
            reply,
            prefix = '.'
        } = {}
    ) => {
        const query = String(
            text || args.join(' ') || ''
        )
            .trim()
            .replace(/\s+/g, ' ');

        if (!query) {
            return reply(
                `♲ Usage: \`${prefix}recipsearch chicken\`\n` +
                'Search recipes and send them as a carousel.'
            );
        }

        if (query.length > 120) {
            return reply(
                'ⓘ Keep the recipe search prompt under 120 characters.'
            );
        }

        try {
            const results = await findRecipes(query);

            if (!results.length) {
                return reply(
                    `No recipe results found for *${query}*.`
                );
            }

            const fetched = [];

            for (const result of results) {
                try {
                    const buffer = await fetchImage(
                        result.imageUrl
                    );

                    fetched.push({
                        buffer,
                        recipe: result
                    });

                    if (fetched.length < results.length) {
                        await sleep(FETCH_DELAY_MS);
                    }
                } catch (error) {
                    console.error(
                        '[RECIP IMAGE FETCH]',
                        result.imageUrl,
                        error?.message || error
                    );
                }
            }

            if (!fetched.length) {
                return reply(
                    '☻ not reusable'
                );
            }

            let cards;

            try {
                cards = await Promise.all(
                    fetched.map((item, index) =>
                        buildCard({
                            sock,
                            buffer: item.buffer,
                            index: index + 1,
                            total: fetched.length,
                            query,
                            recipe: item.recipe
                        })
                    )
                );
            } catch (error) {
                console.error(
                    '[RECIP BUILD CARDS]',
                    error
                );

                return reply(
                    'ⓘ Could not prepare the images for the carousel.'
                );
            }

            try {
                await sendCarousel({
                    sock,
                    msg: m,
                    from: m.chat,
                    query,
                    cards
                });
            } catch (error) {
                console.error(
                    '[RECIP CAROUSEL]',
                    error
                );

                await reply(
                    'ⓘ  Carousel is not supported by this build.'
                );

                await sendFallbackImages({
                    sock,
                    msg: m,
                    from: m.chat,
                    query,
                    buffers: fetched
                });
            }
        } catch (error) {
            console.error(
                '[RECIP COMMAND]',
                error.response?.data ||
                error.stack ||
                error
            );

            return reply(
                '✘ Recipe search is temporarily unavailable. Try again shortly.'
            );
        }
    }
};

async function sendFallbackImages({
    sock,
    msg,
    from,
    query,
    buffers
}) {
    for (let index = 0; index < buffers.length; index++) {
        const item = buffers[index];
        const recipe = item.recipe;

        await sock.sendMessage(
            from,
            {
                image: item.buffer,

                caption:
                    `ⓘ *${recipe.title}*\n` +
                    `${index + 1}/${buffers.length}\n` +
                    `★ ${recipe.category || 'N/A'} · ${recipe.area || ''}` +
                    (
                        recipe.instructions
                            ? `\n_${recipe.instructions.slice(0, 200)}_`
                            : ''
                    ) +
                    `\n\n♲ ${recipe.recipeUrl}`
            },
            index === 0
                ? {
                    quoted: msg
                }
                : undefined
        );

        if (index < buffers.length - 1) {
            await sleep(400);
        }
    }
}

async function sendCarousel({
    sock,
    msg,
    from,
    query,
    cards
}) {
    if (
        !proto?.Message?.InteractiveMessage?.CarouselMessage
    ) {
        throw new Error(
            'CarouselMessage is not available in the installed plogme/Baileys build'
        );
    }

    const interactiveMessage =
        proto.Message.InteractiveMessage.fromObject({
            body: {
                text:
                    `♲ *${query}*\n` +
                    `Swipe through ${cards.length} results below.`
            },

            footer: {
                text: 'Cody AI · Recipe Search ➲'
            },

            header: {
                title: '*Cody Recipe search*',
                hasMediaAttachment: false
            },

            carouselMessage:
                proto.Message.InteractiveMessage.CarouselMessage.fromObject({
                    cards
                })
        });

    const wrapped = generateWAMessageFromContent(
        from,
        {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadataVersion: 2,
                        deviceListMetadata: {}
                    },

                    interactiveMessage
                }
            }
        },
        {
            userJid: sock.user?.id,
            quoted: msg
        }
    );

    await sock.relayMessage(
        from,
        wrapped.message,
        {
            messageId: wrapped.key.id,
            additionalNodes: nativeFlowBizNode()
        }
    );
}

async function buildCard({
    sock,
    buffer,
    index,
    total,
    query,
    recipe
}) {
    const media = await prepareWAMessageMedia(
        {
            image: buffer
        },
        {
            upload: sock.waUploadToServer
        }
    );

    const imageMessage = media.imageMessage;

    return {
        header:
            proto.Message.InteractiveMessage.Header.fromObject({
                title: '',
                hasMediaAttachment: true,
                imageMessage
            }),

        body:
            proto.Message.InteractiveMessage.Body.fromObject({
                text:
                    `☻ *${recipe.title}*\n` +
                    `${index}/${total} · ${recipe.category || 'N/A'}` +
                    (
                        recipe.area
                            ? ` · ${recipe.area}`
                            : ''
                    ) +
                    (
                        recipe.instructions
                            ? `\n_${recipe.instructions.slice(0, 120)}_`
                            : ''
                    )
            }),

        footer:
            proto.Message.InteractiveMessage.Footer.fromObject({
                text: 'Recipe · CODY AI'
            }),

        nativeFlowMessage:
            proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                buttons: [
                    ctaUrl(
                        'Open Recipe',
                        recipe.recipeUrl
                    )
                ]
            })
    };
}

function nativeFlowBizNode() {
    return [
        {
            tag: 'biz',
            attrs: {},
            content: [
                {
                    tag: 'interactive',
                    attrs: {
                        type: 'native_flow',
                        v: '1'
                    },
                    content: [
                        {
                            tag: 'native_flow',
                            attrs: {
                                v: '9',
                                name: 'mixed'
                            }
                        }
                    ]
                }
            ]
        }
    ];
}

function ctaUrl(displayText, url) {
    return {
        ['name']: 'cta_url',

        buttonParamsJson: JSON.stringify({
            display_text: displayText,
            url,
            merchant_url: url
        })
    };
}

async function fetchImage(url) {
    const response = await fetch(url, {
        headers: {
            'User-Agent': USER_AGENT
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error(
            `Image returned HTTP ${response.status}`
        );
    }

    const contentType = String(
        response.headers.get('content-type') || ''
    ).toLowerCase();

    if (!contentType.startsWith('image/')) {
        throw new Error(
            'Search result was not an image'
        );
    }

    const contentLength = Number(
        response.headers.get('content-length') || 0
    );

    if (contentLength > MAX_IMAGE_BYTES) {
        throw new Error(
            'Image is too large'
        );
    }

    const buffer = Buffer.from(
        await response.arrayBuffer()
    );

    if (
        !buffer.length ||
        buffer.length > MAX_IMAGE_BYTES
    ) {
        throw new Error(
            'Invalid image size'
        );
    }

    return buffer;
}

async function findRecipes(query, limit = MAX_RESULTS) {
    const url = new URL(
        'https://www.themealdb.com/api/json/v1/1/search.php'
    );

    url.search = new URLSearchParams({
        s: query
    });

    const payload = await fetchJson(
        url,
        'TheMealDB recipe search'
    );

    if (!Array.isArray(payload?.meals)) {
        return [];
    }

    const seen = new Set();

    return payload.meals
        .map(value => {
            const imageUrl = String(
                value?.strMealThumb ||
                ''
            ).trim();

            const title = String(
                value?.strMeal ||
                ''
            ).trim();

            const recipeUrl = String(
                value?.strSource ||
                value?.strYoutube ||
                `https://www.themealdb.com/meal/${value?.idMeal || ''}`
            ).trim();

            return {
                title: title || query,
                imageUrl,
                recipeUrl,
                category: String(value?.strCategory || '').trim(),
                area: String(value?.strArea || '').trim(),
                instructions: String(value?.strInstructions || '').trim().replace(/\s+/g, ' '),
                youtube: String(value?.strYoutube || '').trim()
            };
        })
        .filter(value => {
            if (!value.imageUrl) {
                return false;
            }

            if (!/^https?:\/\/[^\s]+$/i.test(value.imageUrl)) {
                return false;
            }

            if (!value.recipeUrl) {
                return false;
            }

            if (seen.has(value.imageUrl)) {
                return false;
            }

            seen.add(value.imageUrl);
            return true;
        })
        .slice(0, Math.max(1, Number(limit) || MAX_RESULTS));
}

async function fetchJson(url, label) {
    const response = await fetch(url, {
        headers: {
            'User-Agent': USER_AGENT
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error(`${label} returned HTTP ${response.status}`);
    }

    return response.json();
                      }
