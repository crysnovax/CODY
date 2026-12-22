'use strict';

const { installCodyRichEditRelay } = require('./codyRichEditRelay');

/**
 * Normalize CODY's rich grid payloads for the socket's rich menu APIs.
 * CODY's installed replay wrapper, not Plogme or Baileys, performs the
 * follow-up type-14 edit.
 */
function normalizeRows(grid) {
    return (grid?.cards || []).flatMap(card => {
        const title = String(card?.title || 'Menu');
        return (card?.buttons || card?.nativeFlow || []).map(button => [
            String(button?.text || button?.label || button?.id || 'Command'),
            title,
            String(button?.id || button?.text || 'command')
        ]);
    });
}

function normalizeButtons(grid) {
    return (grid?.cards || []).flatMap(card =>
        (card?.buttons || card?.nativeFlow || [])
            .filter(button => button?.url)
            .map(button => ({ text: button.text || button.label || 'Open', url: button.url }))
    );
}

const RICH_TABLE_RELAY_INSTALLED = Symbol.for('cody.richTableRelayInstalled');

/**
 * Route legacy CODY `sendMessage(jid, { table: [...] })` calls through the
 * rich message sender. The CODY-owned wrapper sends the original envelope,
 * then replays rich responses as type-14 edits. Other message shapes keep the
 * socket's original sendMessage behavior.
 */
function installRichTableRelay(sock) {
    installCodyRichEditRelay(sock);
    if (!sock || typeof sock.sendMessage !== 'function' || sock[RICH_TABLE_RELAY_INSTALLED]) {
        return false;
    }

    const sendMessage = sock.sendMessage.bind(sock);
    const sendGitplogResponse = typeof sock.sendGitplogResponse === 'function'
        ? sock.sendGitplogResponse.bind(sock)
        : null;

    sock.sendMessage = async (jid, content, options = {}) => {
        const isLegacyRichTable = sendGitplogResponse
            && !Array.isArray(jid)
            && content
            && typeof content === 'object'
            && Array.isArray(content.table)
            && !content.mimic
            && content.crysnovax !== true
            && !content.image
            && !content.video
            && !content.audio
            && !content.document
            && !content.sticker
            && !content.poll
            && !content.event;

        if (!isLegacyRichTable) {
            return sendMessage(jid, content, options);
        }

        const sendOptions = options && typeof options === 'object' ? options : {};
        return sendGitplogResponse(jid, content, sendOptions.quoted, {
            ...sendOptions,
            renderRichResponse: true,
            edited: true,
        });
    };

    Object.defineProperty(sock, RICH_TABLE_RELAY_INSTALLED, { value: true });
    return true;
}

async function sendRelayRichGrid(sock, jid, grid, options = {}) {
    if (typeof sock?.sendA2UICommandMenu === 'function') {
        return sock.sendA2UICommandMenu(jid, {
            title: grid?.text || grid?.cards?.[0]?.title || 'CODY AI',
            fallback: grid?.footer || grid?.text || 'CODY AI menu',
            rows: normalizeRows(grid),
            buttons: normalizeButtons(grid)
        }, { ...options, forceRichEdit: true, edited: true });
    }

    // Compatibility path for an older plogme runtime. It is intentionally
    // never selected when the relay/edit API is available.
    if (typeof sock?.sendRichButtonGrid === 'function') {
        return sock.sendRichButtonGrid(jid, grid, { ...options, edited: true });
    }
    throw new Error('No relay-backed rich menu method is available. Update plogme/crysnovax-baileys.');
}

module.exports = { sendRelayRichGrid, normalizeRows, normalizeButtons, installRichTableRelay };
