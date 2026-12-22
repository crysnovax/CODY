'use strict';

let plogmeRuntime;

function getPlogme() {
    if (!plogmeRuntime) plogmeRuntime = require('gitplog');
    return plogmeRuntime;
}

function ctaUrl(displayText, url) {
    return {
        name: 'cta_url',
        buttonParamsJson: JSON.stringify({
            display_text: displayText,
            url,
            merchant_url: url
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

function isHttpUrl(value) {
    try {
        const url = new URL(String(value));
        return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
        return false;
    }
}

async function sendImageCarousel({
    sock,
    msg,
    from = msg?.chat,
    query,
    images,
    bodyText,
    footerText = 'Cody AI · Pinterest Search ➲',
    headerTitle = '*Cody Pinterest search*',
    cardFooterText = 'Pinterest · CODY AI',
    buttonText = 'Open in Pinterest',
    buttonUrl
}) {
    const { generateWAMessageFromContent, proto, prepareWAMessageMedia } = getPlogme();
    if (!proto?.Message?.InteractiveMessage?.CarouselMessage) {
        throw new Error('CarouselMessage is not available in the installed plogme/Baileys build');
    }
    if (!Array.isArray(images) || images.length < 2) {
        throw new Error('An interactive carousel requires at least two images');
    }

    const cards = await Promise.all(images.map(async (image, index) => {
        if (!image?.buffer) throw new Error(`Carousel image ${index + 1} has no image buffer`);
        const media = await prepareWAMessageMedia(
            { image: image.buffer },
            { upload: sock.waUploadToServer }
        );
        const imageMessage = media.imageMessage;
        const title = String(image.title || '').slice(0, 120);
        const cardBody = image.bodyText ||
            `☻ *${query}*\n` +
            `this is img ${index + 1}/${images.length}` +
            (title ? `\n_${title}_` : '');
        const targetUrl = isHttpUrl(image.buttonUrl)
            ? image.buttonUrl
            : (isHttpUrl(buttonUrl) ? buttonUrl : (isHttpUrl(image.url) ? image.url : null));

        return {
            header: proto.Message.InteractiveMessage.Header.fromObject({
                title: '',
                hasMediaAttachment: true,
                imageMessage
            }),
            body: proto.Message.InteractiveMessage.Body.fromObject({ text: cardBody }),
            footer: proto.Message.InteractiveMessage.Footer.fromObject({
                text: image.footerText || cardFooterText
            }),
            nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.fromObject({
                buttons: targetUrl ? [ctaUrl(image.buttonText || buttonText, targetUrl)] : []
            })
        };
    }));

    const interactiveMessage = proto.Message.InteractiveMessage.fromObject({
        body: {
            text: bodyText || `♲ *${query}*\nSwipe through ${images.length} results below.`
        },
        footer: { text: footerText },
        header: {
            title: headerTitle,
            hasMediaAttachment: false
        },
        carouselMessage: proto.Message.InteractiveMessage.CarouselMessage.fromObject({ cards })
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

    await sock.relayMessage(from, wrapped.message, {
        messageId: wrapped.key.id,
        additionalNodes: nativeFlowBizNode()
    });
    return wrapped;
}

module.exports = { sendImageCarousel };
