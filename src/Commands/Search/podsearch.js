'use strict';

// CODY_PLUGIN_METADATA name: 'podsearch' category: 'Search'

const {
    generateWAMessageFromContent,
    proto,
    prepareWAMessageMedia
} = require('gitplog');

const FETCH_DELAY_MS = 500;
const MAX_RESULTS = 10;
const MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = 'CODY-POD/1.0';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
    name: 'podsearch',

    alias: [],

    desc: 'Search podcasts and send them as a carousel',

    category: 'Search',

    usage: '.podsearch <query>',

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
                `♲ Usage: \`${prefix}podsearch tech\`\n` +
                'Search podcasts and send them as a carousel.'
            );
        }

        if (query.length > 120) {
            return reply(
                'ⓘ Keep the podcast search prompt under 120 characters.'
            );
        }

        try {
            const results = await findPodcasts(query);

            if (!results.length) {
                return reply(
                    `No podcast results found for *${query}*.`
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
                        podcast: result
                    });

                    if (fetched.length < results.length) {
                        await sleep(FETCH_DELAY_MS);
                    }
                } catch (error) {
                    console.error(
                        '[POD IMAGE FETCH]',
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
                            podcast: item.podcast
                        })
                    )
                );
            } catch (error) {
                console.error(
                    '[POD BUILD CARDS]',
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
                    '[POD CAROUSEL]',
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
                '[POD COMMAND]',
                error.response?.data ||
                error.stack ||
                error
            );

            return reply(
                '✘ Podcast search is temporarily unavailable. Try again shortly.'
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
        const podcast = item.podcast;

        await sock.sendMessage(
            from,
            {
                image: item.buffer,

                caption:
                    `ⓘ *${podcast.title}*\n` +
                    `${index + 1}/${buffers.length}\n` +
                    `★ ${podcast.artist || 'N/A'} · ${podcast.genre || ''} · ${podcast.episodes ? podcast.episodes + ' eps' : ''}` +
                    (
                        podcast.description
                            ? `\n_${podcast.description.slice(0, 200)}_`
                            : ''
                    ) +
                    `\n\n♲ ${podcast.podcastUrl}`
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
                text: 'Cody AI · Podcast Search ➲'
            },

            header: {
                title: '*Cody Podcast search*',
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
    podcast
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
                    `☻ *${podcast.title}*\n` +
                    `${index}/${total} · ${podcast.artist || 'N/A'}` +
                    (
                        podcast.genre
                            ? ` · ${podcast.genre}`
                            : ''
                    ) +
                    (
                        podcast.description
                            ? `\n_${podcast.description.slice(0, 120)}_`
                            : ''
                    )
            }),

        footer:
            proto.Message.InteractiveMessage.Footer.fromObject({
                text: 'Podcast · CODY AI'
            }),

        nativeFlowMessage:
            proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                buttons: [
                    ctaUrl(
                        'Open in Apple Podcasts',
                        podcast.podcastUrl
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

async function findPodcasts(query, limit = MAX_RESULTS) {
    const url = new URL(
        'https://itunes.apple.com/search'
    );

    url.search = new URLSearchParams({
        term: query,
        media: 'podcast',
        limit: String(Math.max(1, Number(limit) || MAX_RESULTS)),
        country: 'US'
    });

    const payload = await fetchJson(
        url,
        'iTunes podcast search'
    );

    if (!Array.isArray(payload?.results)) {
        throw new Error(
            'iTunes returned an invalid podcast response'
        );
    }

    const seen = new Set();

    return payload.results
        .map(value => {
            const imageUrl = String(
                value?.artworkUrl600 ||
                value?.artworkUrl100 ||
                ''
            ).trim();

            const title = String(
                value?.collectionName ||
                value?.trackName ||
                ''
            ).trim();

            return {
                title: title || query,
                imageUrl,
                podcastUrl: String(value?.collectionViewUrl || value?.trackViewUrl || '').trim(),
                artist: String(value?.artistName || '').trim(),
                genre: String(value?.primaryGenreName || '').trim(),
                episodes: value?.trackCount ? String(value.trackCount) : '',
                description: String(value?.description || '').trim().replace(/\s+/g, ' '),
                feedUrl: String(value?.feedUrl || '').trim()
            };
        })
        .filter(value => {
            if (!value.imageUrl) {
                return false;
            }

            if (!/^https?:\/\/[^\s]+$/i.test(value.imageUrl)) {
                return false;
            }

            if (!value.podcastUrl) {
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
