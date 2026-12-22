'use strict';

// CODY_PLUGIN_METADATA name: 'wlpsearch' category: 'Search'

const {
    generateWAMessageFromContent,
    proto,
    prepareWAMessageMedia
} = require('gitplog');

const FETCH_DELAY_MS = 500;
const MAX_RESULTS = 10;
const MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = 'CODY-WLP/1.0';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
    name: 'wallpapper',

    alias: ['wlp', 'wlpsearch'],

    desc: 'Search wallpapers and send them as a carousel',

    category: 'Search',

    usage: '.wlpsearch <query>',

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
                `♲ Usage: \`${prefix}wlpsearch Naruto\`\n` +
                'Search wallpapers and send them as a carousel.'
            );
        }

        if (query.length > 120) {
            return reply(
                'ⓘ Keep the wallpaper search prompt under 120 characters.'
            );
        }

        try {
            const results = await findWallpapers(query);

            if (!results.length) {
                return reply(
                    `No wallpaper results found for *${query}*.`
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
                        wallpaper: result
                    });

                    if (fetched.length < results.length) {
                        await sleep(FETCH_DELAY_MS);
                    }
                } catch (error) {
                    console.error(
                        '[WLP IMAGE FETCH]',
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
                            wallpaper: item.wallpaper
                        })
                    )
                );
            } catch (error) {
                console.error(
                    '[WLP BUILD CARDS]',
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
                    '[WLP CAROUSEL]',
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
                '[WLP COMMAND]',
                error.response?.data ||
                error.stack ||
                error
            );

            return reply(
                '✘ Wallpaper search is temporarily unavailable. Try again shortly.'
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
        const wallpaper = item.wallpaper;

        await sock.sendMessage(
            from,
            {
                image: item.buffer,

                caption:
                    `ⓘ *${wallpaper.title}*\n` +
                    `${index + 1}/${buffers.length}\n` +
                    `★ ${wallpaper.dimensions || 'N/A'} · ${wallpaper.category || ''}` +
                    `\n\n♲ ${wallpaper.wallpaperUrl}`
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
                text: 'Cody AI · Wallpaper Search ➲'
            },

            header: {
                title: '*Cody Wallpaper search*',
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
    wallpaper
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
                    `☻ *${wallpaper.title}*\n` +
                    `${index}/${total} · ${wallpaper.dimensions || 'N/A'}` +
                    (
                        wallpaper.category
                            ? ` · ${wallpaper.category}`
                            : ''
                    )
            }),

        footer:
            proto.Message.InteractiveMessage.Footer.fromObject({
                text: 'Wallpaper · CODY AI'
            }),

        nativeFlowMessage:
            proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                buttons: [
                    ctaUrl(
                        'Open in Wallhaven',
                        wallpaper.wallpaperUrl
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

async function findWallpapers(query, limit = MAX_RESULTS) {
    const url = new URL(
        'https://wallhaven.cc/api/v1/search'
    );

    url.search = new URLSearchParams({
        q: query,
        categories: '111',
        purity: '100',
        sorting: 'relevance',
        order: 'desc',
        page: '1'
    });

    const payload = await fetchJson(
        url,
        'Wallhaven wallpaper search'
    );

    if (!Array.isArray(payload?.data)) {
        throw new Error(
            'Wallhaven returned an invalid wallpaper response'
        );
    }

    const seen = new Set();

    return payload.data
        .map(value => {
            const imageUrl = String(
                value?.path ||
                value?.thumbs?.large ||
                ''
            ).trim();

            const dimensions = value?.dimension_x && value?.dimension_y
                ? `${value.dimension_x}x${value.dimension_y}`
                : '';

            return {
                title: `Wallpaper ${String(value?.id || '').trim() || query}`,
                imageUrl,
                wallpaperUrl: String(value?.url || '').trim(),
                dimensions,
                category: String(value?.category || '').trim(),
                views: value?.views ? String(value.views) : ''
            };
        })
        .filter(value => {
            if (!value.imageUrl) {
                return false;
            }

            if (!/^https?:\/\/[^\s]+$/i.test(value.imageUrl)) {
                return false;
            }

            if (!value.wallpaperUrl) {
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
