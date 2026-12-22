'use strict';

// CODY_PLUGIN_METADATA name: 'animesearch' category: 'Search'

const {
    generateWAMessageFromContent,
    proto,
    prepareWAMessageMedia
} = require('gitplog');

const FETCH_DELAY_MS = 500;
const MAX_RESULTS = 10;
const MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = 'CODY-ANI/1.0';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
    name: 'animesearch',

    alias: [],

    desc: 'Search anime and send them as a carousel',

    category: 'Search',

    usage: '.animesearch <query>',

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
                `♲ Usage: \`${prefix}animesearch Naruto\`\n` +
                'Search anime and send them as a carousel.'
            );
        }

        if (query.length > 120) {
            return reply(
                'ⓘ Keep the anime search prompt under 120 characters.'
            );
        }

        try {
            const results = await findAnime(query);

            if (!results.length) {
                return reply(
                    `No anime results found for *${query}*.`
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
                        anime: result
                    });

                    if (fetched.length < results.length) {
                        await sleep(FETCH_DELAY_MS);
                    }
                } catch (error) {
                    console.error(
                        '[ANI IMAGE FETCH]',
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
                            anime: item.anime
                        })
                    )
                );
            } catch (error) {
                console.error(
                    '[ANI BUILD CARDS]',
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
                    '[ANI CAROUSEL]',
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
                '[ANI COMMAND]',
                error.response?.data ||
                error.stack ||
                error
            );

            return reply(
                '✘ Anime search is temporarily unavailable. Try again shortly.'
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
        const anime = item.anime;

        await sock.sendMessage(
            from,
            {
                image: item.buffer,

                caption:
                    `ⓘ *${anime.title}*\n` +
                    `${index + 1}/${buffers.length}\n` +
                    `★ ${anime.score || 'N/A'} · ${anime.episodes ? anime.episodes + ' eps' : '??'} · ${anime.year || anime.status || ''}` +
                    (
                        anime.synopsis
                            ? `\n_${anime.synopsis.slice(0, 200)}_`
                            : ''
                    ) +
                    `\n\n♲ ${anime.anilistUrl}`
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
                text: 'Cody AI · Anime Search ➲'
            },

            header: {
                title: '*Cody Anime search*',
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
    anime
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
                    `☻ *${anime.title}*\n` +
                    `${index}/${total} · ★ ${anime.score || 'N/A'} · ${anime.episodes ? anime.episodes + ' eps' : '??'}` +
                    (
                        anime.year
                            ? ` · ${anime.year}`
                            : ''
                    ) +
                    (
                        anime.synopsis
                            ? `\n_${anime.synopsis.slice(0, 120)}_`
                            : ''
                    )
            }),

        footer:
            proto.Message.InteractiveMessage.Footer.fromObject({
                text: 'Anime · CODY AI'
            }),

        nativeFlowMessage:
            proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                buttons: [
                    ctaUrl(
                        'Open in AniList',
                        anime.anilistUrl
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

async function findAnime(query, limit = MAX_RESULTS) {
    const perPage = Math.max(1, Number(limit) || MAX_RESULTS);

    const response = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'User-Agent': USER_AGENT
        },
        body: JSON.stringify({
            query: `query ($search: String, $perPage: Int) { Page(perPage: $perPage) { media(search: $search, type: ANIME) { title { romaji english native } description genres episodes averageScore siteUrl coverImage { large extraLarge color } bannerImage startDate { year } status } } }`,
            variables: { search: query, perPage }
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error(`AniList returned HTTP ${response.status}`);
    }

    const payload = await response.json();
    const list = payload?.data?.Page?.media;

    if (!Array.isArray(list)) {
        throw new Error('AniList returned an invalid anime response');
    }

    const seen = new Set();

    return list
        .map(value => {
            const imageUrl = String(
                value?.coverImage?.extraLarge ||
                value?.coverImage?.large ||
                ''
            ).trim();

            const title = String(
                value?.title?.english ||
                value?.title?.romaji ||
                value?.title?.native ||
                ''
            ).trim();

            const synopsis = String(value?.description || '')
                .replace(/<[^>]*>/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

            return {
                title: title || query,
                imageUrl,
                anilistUrl: String(value?.siteUrl || '').trim(),
                synopsis,
                score: value?.averageScore ? String(value.averageScore) : '',
                episodes: value?.episodes ? String(value.episodes) : '',
                year: value?.startDate?.year ? String(value.startDate.year) : '',
                status: String(value?.status || '').trim()
            };
        })
        .filter(value => {
            if (!value.imageUrl) {
                return false;
            }

            if (!/^https?:\/\/[^\s]+$/i.test(value.imageUrl)) {
                return false;
            }

            if (!value.anilistUrl) {
                return false;
            }

            if (seen.has(value.imageUrl)) {
                return false;
            }

            seen.add(value.imageUrl);
            return true;
        })
        .slice(0, perPage);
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
