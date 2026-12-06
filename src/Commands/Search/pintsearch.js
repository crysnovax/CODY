'use strict';


const {
    generateWAMessageFromContent,
    proto,
    prepareWAMessageMedia
} = require('plogme');

const FETCH_DELAY_MS = 500;
const MAX_RESULTS = 10;
const MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = 'CODY-PINT/1.0';

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
    name: 'pintsearch',

    alias: [
        'pintmo'],

    desc: 'Search Pinterest images and send them as a carousel',

    category: 'Search',

    usage: '.pintmo <query>',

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
                `♲ Usage: \`${prefix}pintmo BMW\`\n` +
                'Search Pinterest images and send them as a carousel.'
            );
        }

        if (query.length > 120) {
            return reply(
                'ⓘ Keep the Pinterest search prompt under 120 characters.'
            );
        }

        try {
            const results = await findImages(query);

            if (!results.length) {
                return reply(
                    `No image results found for *${query}*.`
                );
            }

            const pinterestUrl =
                'https://www.pinterest.com/search/pins/?q=' +
                encodeURIComponent(query);

            const fetched = [];

            for (const result of results) {
                try {
                    const buffer = await fetchImage(
                        result.url
                    );

                    fetched.push({
                        buffer,
                        title: result.title
                    });

                    if (fetched.length < results.length) {
                        await sleep(FETCH_DELAY_MS);
                    }
                } catch (error) {
                    console.error(
                        '[PINT IMAGE FETCH]',
                        result.url,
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
                            title: item.title,
                            pinterestUrl
                        })
                    )
                );
            } catch (error) {
                console.error(
                    '[PINT BUILD CARDS]',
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
                    '[PINT CAROUSEL]',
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
                    buffers: fetched,
                    pinterestUrl
                });
            }
        } catch (error) {
            console.error(
                '[PINT COMMAND]',
                error.response?.data ||
                error.stack ||
                error
            );

            return reply(
                '✘ Pinterest search is temporarily unavailable. Try again shortly.'
            );
        }
    }
};

async function sendFallbackImages({
    sock,
    msg,
    from,
    query,
    buffers,
    pinterestUrl
}) {
    for (let index = 0; index < buffers.length; index++) {
        const item = buffers[index];

        await sock.sendMessage(
            from,
            {
                image: item.buffer,

                caption:
                    `ⓘ *${query}*\n` +
                    `${index + 1}/${buffers.length}` +
                    (
                        item.title
                            ? `\n_${item.title.slice(0, 120)}_`
                            : ''
                    ) +
                    `\n\n♲ ${pinterestUrl}`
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
                text: 'Cody AI · Pinterest Search ➲'
            },

            header: {
                title: '*Cody Pinterest search*',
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
    title,
    pinterestUrl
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
                    `☻ *${query}*\n` +
                    `this is img ${index}/${total}` +
                    (
                        title
                            ? `\n_${title.slice(0, 120)}_`
                            : ''
                    )
            }),

        footer:
            proto.Message.InteractiveMessage.Footer.fromObject({
                text: 'Pinterest · CODY AI'
            }),

        nativeFlowMessage:
            proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                buttons: [
                    ctaUrl(
                        'Open in Pinterest',
                        pinterestUrl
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

async function findImages(query, limit = MAX_RESULTS) {
    const url = new URL(
        'https://prexzyapis.com/search/pinterest'
    );

    url.search = new URLSearchParams({
        q: query
    });

    const payload = await fetchJson(
        url,
        'Prexzy Pinterest search'
    );

    if (
        payload?.status !== true ||
        Number(payload?.statusCode) !== 200 ||
        !Array.isArray(payload?.data)
    ) {
        throw new Error(
            'Prexzy returned an invalid Pinterest response'
        );
    }

    const seen = new Set();

    return payload.data
        .map(value => String(value || '').trim())
        .filter(value => {
            if (!/^https?:\/\/[^\s]+$/i.test(value)) {
                return false;
            }

            if (seen.has(value)) {
                return false;
            }

            seen.add(value);
            return true;
        })
        .slice(
            0,
            Math.max(
                1,
                Number(limit) || MAX_RESULTS
            )
        )
        .map((imageUrl, index) => ({
            url: imageUrl,
            title: `${query} · result ${index + 1}`
        }));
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
