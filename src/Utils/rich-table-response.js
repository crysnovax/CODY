'use strict';

const RICH_TABLE_SOCKET = Symbol.for('cody.richTableSocket');

function normalizeCell(value) {
    return String(value ?? '');
}

function toRows(table) {
    if (!Array.isArray(table)) return [];
    return table.map(row => {
        const cells = Array.isArray(row)
            ? row
            : row && typeof row === 'object'
                ? Object.values(row)
                : [row];
        return cells.map(normalizeCell);
    });
}

function columnHeaders(rows) {
    const columns = Math.max(0, ...rows.map(row => row.length));
    if (columns === 2) return ['Field', 'Value'];
    return Array.from({ length: columns }, (_, index) => `Column ${index + 1}`);
}

function splitLegacyHeader(rows) {
    if (!rows.length) return { headers: [], rows };
    const normalized = rows[0]
        .map(cell => cell.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim())
        .join('|');
    const knownHeaders = new Set([
        'metric|value',
        'year|event',
        'date|event',
        'time|alert',
        'rank|phone|wealth',
        'item|price|description',
        'item|qty',
        '#|match|league|score'
    ]);
    if (knownHeaders.has(normalized)) return { headers: rows[0], rows: rows.slice(1) };
    return { headers: columnHeaders(rows), rows };
}

function toRichAIContent(legacyContent) {
    const rows = toRows(legacyContent.table);
    const split = splitLegacyHeader(rows);
    return {
        table: {
            title: String(legacyContent.title || 'Details'),
            headerText: legacyContent.headerText,
            headers: split.headers,
            rows: split.rows,
            footer: legacyContent.footerText
        }
    };
}

async function sendRichTable(sock, jid, legacyContent, sendOptions) {
    if (typeof sock?.sendRichAIResponse !== 'function') {
        return sock.sendMessage(jid, legacyContent, sendOptions);
    }

    const options = sendOptions && typeof sendOptions === 'object' ? { ...sendOptions } : {};
    const quoted = options.quoted;
    delete options.quoted;
    return sock.sendRichAIResponse(
        jid,
        toRichAIContent(legacyContent),
        quoted,
        Object.keys(options).length ? options : undefined
    );
}

function withRichTableResponse(sock) {
    if (!sock || typeof sock !== 'object' || sock[RICH_TABLE_SOCKET]) return sock;

    return new Proxy(sock, {
        get(target, property) {
            if (property === RICH_TABLE_SOCKET) return true;
            const value = Reflect.get(target, property, target);
            if (property === 'sendMessage' && typeof value === 'function') {
                return (jid, content, options) => Array.isArray(content?.table)
                    ? sendRichTable(target, jid, content, options)
                    : value.call(target, jid, content, options);
            }
            return typeof value === 'function' ? value.bind(target) : value;
        }
    });
}

module.exports = {
    sendRichTable,
    toRichAIContent,
    withRichTableResponse
};
