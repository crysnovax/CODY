const axios = require('axios');
const config = require('../../../settings/config');
const { resolvePhoneJid, resolvePhoneJidWithMetadata } = require('../../Plugin/identityUtils');
const { formatBotDateTime } = require('../../Utils/timezone');
const ECO_DEFAULT = 'https://econ.crysnovax.link';
const ECO_API = process.env.ECO_API_URL || config.api?.economy || ECO_DEFAULT;

const num = (v) => Number(v || 0).toLocaleString();

const STATUS_MESSAGES = {
    400: 'That action could not be completed right now. Please check your input and try again.',
    401: 'Your economy session could not be verified. Please try again.',
    403: 'You cannot do that right now.',
    404: 'We could not find that economy account or item.',
    409: 'That action is not possible right now. Please try again later.',
    429: 'You are doing that too fast. Please wait a moment and try again.',
    500: 'The economy service had a problem. Please try again later.',
    502: 'The economy service is not responding. Please try again later.',
    503: 'The economy service is busy. Please try again later.',
    504: 'The economy service took too long to respond. Please try again later.'
};

function apiErrorMessage(err) {
    const data = err?.response?.data ?? err?.data;
    if (typeof data === 'string') return data.trim();
    if (!data || typeof data !== 'object') return '';
    for (const key of ['error', 'message', 'detail', 'msg']) {
        const value = data[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (value && typeof value === 'object' && typeof value.message === 'string') return value.message.trim();
    }
    return '';
}

function friendlyEcoMessage(message) {
    const text = String(message || '').trim();
    if (!text) return '';
    if (/^(HTTP \d{3}|Request failed with status code \d{3})$/i.test(text)) return '';
    const cooldown = text.match(/cooldown[^0-9]*(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i);
    if (cooldown) {
        const count = Number(cooldown[1]);
        const unit = cooldown[2].toLowerCase();
        const unitName = unit.startsWith('h') ? 'hour' : unit.startsWith('m') ? 'minute' : 'second';
        return `⏰ You are on cooldown. Please wait ${count} ${unitName}${count === 1 ? '' : 's'} and try again.`;
    }
    return text.replace(/^✘\s*/, '');
}

function ecoErr(err, fallback = 'Something went wrong. Please try again.') {
    const apiMessage = friendlyEcoMessage(apiErrorMessage(err));
    if (apiMessage) return apiMessage;
    const status = Number(err?.response?.status || err?.status);
    if (STATUS_MESSAGES[status]) return STATUS_MESSAGES[status];
    const code = String(err?.code || '').toUpperCase();
    const raw = String(err?.message || '').trim();
    if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout/i.test(raw)) {
        return 'The economy service took too long to respond. Please try again.';
    }
    if (['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN'].includes(code) || /network/i.test(raw)) {
        return 'Could not reach the economy service. Please check your connection and try again.';
    }
    const friendly = friendlyEcoMessage(raw);
    return friendly || fallback;
}

// Bullet-proof API client: tries the configured base URL and then the
// built-in default, first with axios and then with the global fetch() (a
// different TLS stack) — so a bad ECO_API_URL env value, a flaky TLS path or
// a transient network error can never hide behind a bare "✘ Failed". Every
// failure is logged with the reason + bases tried for diagnosis.
// (@crysnovax—FIX12-08-26)
async function eco(endpoint, phone, body = {}) {
    const method = endpoint.startsWith('GET') ? 'get' : 'post';
    const path = endpoint.replace(/^(GET|POST) /, '');
    const safePhone = String(phone || '').replace(/[^0-9]/g, '');
    if (!safePhone) throw new Error('Could not resolve the sender\'s phone number');
    const headers = { 'X-User-Phone': safePhone };
    const bases = [ECO_API, ECO_DEFAULT].filter((b, i, a) => b && a.indexOf(b) === i);
    let lastErr = null;
    for (const base of bases) {
        const url = base + path;
        try {
            const res = method === 'post'
                ? await axios.post(url, body, { headers, timeout: 8000 })
                : await axios.get(url, { headers, timeout: 8000 });
            return res;
        } catch (err) { lastErr = err; }
        // second chance with global fetch (different HTTP/TLS stack)
        if (typeof fetch === 'function' && typeof AbortSignal?.timeout === 'function') {
            try {
                const res = await fetch(url, {
                    method: method.toUpperCase(),
                    headers: { ...headers, 'Content-Type': 'application/json' },
                    body: method === 'post' ? JSON.stringify(body) : undefined,
                    signal: AbortSignal.timeout(8000)
                });
                if (res.ok) return { data: await res.json(), status: res.status };
                let data = null;
                const raw = await res.text().catch(() => '');
                if (raw) {
                    try { data = JSON.parse(raw); } catch { data = raw; }
                }
                const httpErr = new Error(`HTTP ${res.status}`);
                httpErr.status = res.status;
                httpErr.response = { status: res.status, data };
                lastErr = httpErr;
            } catch (err) { lastErr = err; }
        }
    }
    console.error(`[ECON] ${path} phone=${safePhone} → ${lastErr?.response?.status || lastErr?.code || lastErr?.message} (bases: ${bases.join(', ')})`);
    throw lastErr || new Error('Failed');
}

async function sendTable(sock, chat, header, title, rows, footer) {
    // Coerce every cell to a string: the native WhatsApp table protocol
    // rejects non-string cells, which silently fell back to the bullet card
    // for commands like .ecoprofile that pass plain numbers (0 for unused
    // stats). Stringifying them keeps the native table for every command.
    // (@crysnovax—FIX13-08-26)
    const table = (rows || []).map(r => {
        const cells = Array.isArray(r) ? r : Object.values(r);
        return cells.map(c => String(c ?? ''));
    });
    try {
        await sock.sendMessage(chat, {
            headerText: header,
            contentText: '---',
            title: title,
            table,
            footerText: footer
        });
    } catch (err) {
        // If this Baileys build rejects the table protocol, render a plain
        // card instead — the command must never die on formatting.
        // (@crysnovax—FIX12-08-26)
        const lines = [`${header}\n\n*${title}*`];
        for (const row of rows || []) {
            const cells = Array.isArray(row) ? row : Object.values(row);
            lines.push(`• ${cells[0]}: ${cells[1] ?? ''}`);
        }
        if (footer) lines.push(`\n${footer}`);
        await sock.sendMessage(chat, { text: lines.join('\n') });
    }
}

// Resolve the sender's REAL WhatsApp phone number (digits only). In this
// Baileys fork m.sender can be a @lid jid — the economy API is keyed by
// phone number, so passing raw LID digits made every command fail with
// "user not found" (while curl with the real number worked). Resolve
// LID → phone exactly like the rest of the bot does: metadata first (works
// for group messages), then the signalRepository lid-mapping, then the
// raw digits as a last resort. (@crysnovax—FIX12-08-26)
async function myPhone(sock, m) {
    const jids = [
        m.sender,
        m.key?.participant,
        m.key?.participantAlt,
        m.key?.remoteJidAlt,
        m.msg?.contextInfo?.participant,
    ].filter(Boolean);
    try {
        const resolved = (await resolvePhoneJidWithMetadata(sock, m.chat, jids))
            || (await resolvePhoneJid(sock, jids));
        if (resolved) {
            const digits = resolved.split('@')[0].replace(/[^0-9]/g, '');
            if (digits) return digits;
        }
    } catch {}
    return (m.sender || m.key?.participant || sock.user?.id || '').split('@')[0].replace(/[^0-9]/g, '');
}

// Check if someone did something TO this bot's owner
async function checkNotifications(sock) {
    try {
        const botNumber = (sock.user?.id || '').split(':')[0].replace(/[^0-9]/g, '');
        if (!botNumber) return;
        const res = await eco('GET /check-notifications', botNumber);
        const notifs = res.data.notifications || [];
        for (const notif of notifs) {
            const botJid = botNumber + '@s.whatsapp.net';
            await sock.sendMessage(botJid, {
                text: `🔔 *ECONOMY ALERT!*\n\n${notif.message}\n\nUse *.alerts* to view all.`
            }).catch(() => {});
        }
    } catch (e) {}
}

const cmds = [];

// ==================== ACTIVATE ====================
cmds.push({
    name: 'economy', alias: ['ecoactivate'], category: 'Economy',
    desc: 'Activate your economy account', usage: `${prefix}economy activate <phone>`,
    execute: async (sock, m, { args, reply, prefix }) => {
        const sub = args[0]?.toLowerCase();
        if (sub !== 'activate') {
            return reply(
                `╭─❍ *ECONOMY ACTIVATION*\n│\n` +
                `│ 💰 *Activate your account:*\n` +
                `│ ${prefix}economy activate <phone>\n│\n` +
                `│ ✪ *Example:*\n` +
                `│ ${prefix}economy activate 2348077528901\n│\n` +
                `│ ⚡ *Required before using commands!*\n` +
                `╰──────────────────`
            );
        }
        const phone = (args[1] || '').replace(/[^0-9]/g, '');
        if (!phone || phone.length < 7) return reply('`✘ Phone number required`');
        await sock.sendMessage(m.chat, { react: { text: '💰', key: m.key } });
        try {
            const res = await eco('POST /activate', phone);
            await sendTable(sock, m.chat,
                '## 💰 Economy Activated!',
                '✅ Welcome!',
                [
                    ['📱 Phone', phone],
                    ['🪙 Starting Balance', '1,000 coins'],
                    ['🏦 Bank', '0 coins'],
                    ['💡 Commands', '.balance | .work | .fish | .rob | .pay']
                ],
                '💡 Use .help economy for all commands!'
            );
            await sock.sendMessage(m.chat, { react: { text: '🔖', key: m.key } });
        } catch (err) {
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            await sendEconomyError(sock, m, phone, { label: 'Economy' }, err, 'Activation failed');
        }
    }
});

// ==================== BALANCE ====================
cmds.push({
    name: 'balance', alias: ['bal', 'wallet'], category: 'Economy',
    desc: 'Check your wallet and bank balance', usage: `${prefix}balance`,
    reactions: { start: '💰', success: '💡', error: '❔' },
    execute: async (sock, m, { reply }) => {
        const phone = await myPhone(sock, m);
        await sock.sendMessage(m.chat, { react: { text: '💰', key: m.key } });
        try {
            const res = await eco('GET /balance', phone);
            const { balance, bank, total, level, xp } = res.data;
            await sendTable(sock, m.chat,
                `## 💰 ${phone}'s Wallet`,
                '💱 Balance',
                [
                    ['💰 Wallet', `${balance.toLocaleString()} coins`],
                    ['🏦 Bank', `${bank.toLocaleString()} coins`],
                    ['💎 Total', `${(total || balance + bank).toLocaleString()} coins`],
                    ['⭐ Level', `Level ${level}`],
                    ['✨ XP', `${xp || 0} XP`]
                ],
                '🔒 Bank money is SAFE from robbery! | .deposit | .withdraw'
            );
            await sock.sendMessage(m.chat, { react: { text: '🔖', key: m.key } });
        } catch (err) {
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            if (err.response?.status === 404 || err.response?.data?.error?.includes('not')) {
                return sendEconomyCard(sock, m, phone, {
                    icon: '⚠️', label: 'Balance',
                    body: '✘ Economy not activated! Use .economy activate <phone>',
                    fetchBalance: false
                });
            }
            await sendEconomyError(sock, m, phone, { label: 'Balance' }, err, 'Failed to fetch balance');
        }
    }
});

// ==================== DEPOSIT ====================
cmds.push({
    name: 'deposit', alias: ['dep'], category: 'Economy',
    desc: 'Deposit money into your bank (safe from robbery)', usage: `${prefix}deposit <amount>`,
    reactions: { start: '🏦', success: '✨', error: '❔' },
    execute: async (sock, m, { args, reply }) => {
        const phone = await myPhone(sock, m);
        const amount = parseInt(args[0]);
        if (!amount || amount <= 0) return reply('`✘ .deposit <amount>`');
        await sock.sendMessage(m.chat, { react: { text: '🏦', key: m.key } });
        try {
            const res = await eco('POST /deposit', phone, { amount });
            await sendTable(sock, m.chat,
                '## 🏦 Deposit Successful',
                '✅ Funds Secured',
                [
                    ['💰 Amount', `${amount.toLocaleString()} coins`],
                    ['👝 Wallet', `${res.data.balance.toLocaleString()} coins`],
                    ['🏦 Bank', `${res.data.bank.toLocaleString()} coins`]
                ],
                '🔒 Money in bank CANNOT be stolen!'
            );
            await sock.sendMessage(m.chat, { react: { text: '🔖', key: m.key } });
        } catch (err) {
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            await sendEconomyError(sock, m, phone, { label: 'Deposit' }, err, 'Deposit failed');
        }
    }
});

// ==================== WITHDRAW ====================
cmds.push({
    name: 'withdraw', alias: ['with', 'wdraw'], category: 'Economy',
    desc: 'Withdraw money from your bank', usage: `${prefix}withdraw <amount>`,
    reactions: { start: '🏦', success: '✨', error: '❔' },
    execute: async (sock, m, { args, reply }) => {
        const phone = await myPhone(sock, m);
        const amount = parseInt(args[0]);
        if (!amount || amount <= 0) return reply('`✘ .withdraw <amount>`');
        await sock.sendMessage(m.chat, { react: { text: '🏦', key: m.key } });
        try {
            const res = await eco('POST /withdraw', phone, { amount });
            await sendTable(sock, m.chat,
                '## 🏦 Withdrawal Successful',
                '✅ Funds Released',
                [
                    ['💰 Amount', `${amount.toLocaleString()} coins`],
                    ['👛 Wallet', `${res.data.balance.toLocaleString()} coins`],
                    ['🏦 Bank', `${res.data.bank.toLocaleString()} coins`]
                ],
                '💡 Keep some in the bank for safety!'
            );
            await sock.sendMessage(m.chat, { react: { text: '🔖', key: m.key } });
        } catch (err) {
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            await sendEconomyError(sock, m, phone, { label: 'Withdraw' }, err, 'Withdrawal failed');
        }
    }
});

// ==================== PAY ====================
cmds.push({
    name: 'pay', alias: ['send', 'transfer'], category: 'Economy',
    desc: 'Pay coins to another user by phone number', usage: '.pay <phone>=<amount>',
    reactions: { start: '💸', success: '✨', error: '❔' },
    execute: async (sock, m, { args, reply }) => {
        // Check incoming notifications first
        await checkNotifications(sock);
        
        const senderPhone = await myPhone(sock, m);
        const input = args.join(' ').replace(/\s/g, '');
        const match = input.match(/^(\d{7,15})=(\d+)$/);
        if (!match) return reply('`✘ Format: .pay 2348077528901=500`');
        const targetPhone = match[1];
        const amount = parseInt(match[2]);
        if (!amount || amount <= 0) return reply('`✘ Amount must be positive`');
        if (targetPhone === senderPhone) return reply('`✘ Cannot pay yourself!`');
        await sock.sendMessage(m.chat, { react: { text: '💸', key: m.key } });
        try {
            const res = await eco('POST /pay', senderPhone, { to: targetPhone, amount });
            await sendTable(sock, m.chat,
                '## 💸 Payment Sent',
                '💱 Success',
                [
                    ['🪙 Amount', `${amount.toLocaleString()} coins`],
                    ['👤 To', targetPhone],
                    ['💰 Your Balance', `${res.data.senderBalance.toLocaleString()} coins`]
                ],
                '💡 Recipient will be notified by their bot!'
            );
            await sock.sendMessage(m.chat, { react: { text: '🔖', key: m.key } });
        } catch (err) {
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            await sendEconomyError(sock, m, senderPhone, { label: 'Pay' }, err, 'Payment failed');
        }
    }
});

// ==================== ROB ====================
cmds.push({
    name: 'rob', alias: ['extort', 'mug'], category: 'Economy',
    desc: 'Attempt to rob someone (wallet only, bank is safe)', usage: `${prefix}rob <phone>`,
    reactions: { start: '😈', success: '✨', error: '❔' },
    execute: async (sock, m, { args, reply }) => {
        // Check incoming notifications first
        await checkNotifications(sock);
        
        const robberPhone = await myPhone(sock, m);
        const targetPhone = (args[0] || '').replace(/[^0-9]/g, '');
        if (!targetPhone) return reply('`✘ .rob <phone>`');
        if (targetPhone === robberPhone) return reply('`✘ Cannot rob yourself!`');
        await sock.sendMessage(m.chat, { react: { text: '😈', key: m.key } });
        try {
            const res = await eco('POST /rob', robberPhone, { target: targetPhone });
            const d = res.data;
            if (d.success) {
                await sendTable(sock, m.chat,
                    '## 😈 Robbery Successful!',
                    '💰 Stolen',
                    [
                        ['🪙 Stolen', `${d.stolen.toLocaleString()} coins`],
                        ['👤 From', targetPhone],
                        ['💰 Your Balance', `${d.balance.toLocaleString()} coins`]
                    ],
                    '💡 Victim will be notified by their bot!'
                );
                await sock.sendMessage(m.chat, { react: { text: '🔖', key: m.key } });
            } else {
                await sendTable(sock, m.chat,
                    '## 🚔 Robbery Failed!',
                    '❌ Caught',
                    [
                        ['📝 Result', d.message],
                        ['💰 Your Balance', `${d.balance?.toLocaleString() || '?'} coins`]
                    ],
                    '🔒 Target\'s bank money is protected!'
                );
                await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            }
        } catch (err) {
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            await sendEconomyError(sock, m, robberPhone, { label: 'Rob' }, err, 'Robbery failed');
        }
    }
});

// ==================== WORK ====================
cmds.push({
    name: 'work', alias: ['job', 'earn'], category: 'Economy',
    desc: 'Work a random job to earn coins and XP', usage: `${prefix}work`,
    reactions: { start: '💼', success: '✨', error: '❔' },
    execute: async (sock, m, { reply }) => {
        const phone = await myPhone(sock, m);
        await sock.sendMessage(m.chat, { react: { text: '💼', key: m.key } });
        try {
            const res = await eco('POST /work', phone);
            const d = res.data;
            const rows = [
                ['👔 Job', d.job || 'Worker'],
                ['🪙 Earned', `${d.earnings.toLocaleString()} coins`],
                ['✨ XP', `+${d.xpGain || '?'} XP`],
                ['⭐ Level', `Level ${d.level}`],
                ['💰 Balance', `${d.newBalance.toLocaleString()} coins`]
            ];
            if (d.levelUp) rows.push(['🎉 LEVEL UP!', `Now Level ${d.level}!`]);
            await sendTable(sock, m.chat,
                '## 💼 Work Complete!',
                '💰 Earnings',
                rows,
                d.levelUp ? '🎉 LEVEL UP! Keep grinding!' : '💡 Work more to level up! 2 min cooldown.'
            );
            await sock.sendMessage(m.chat, { react: { text: '🔖', key: m.key } });
        } catch (err) {
            await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
            await sendEconomyError(sock, m, phone, { label: 'Work' }, err, 'Work failed');
        }
    }
});

// ==================== ECOROFILE ====================
cmds.push({
    name: 'ecoprofile', alias: ['eprofile', 'estats'], category: 'Economy',
    desc: 'View your full economy profile', usage: `${prefix}ecoprofile`,
    execute: async (sock, m, { reply }) => {
        const phone = await myPhone(sock, m);
        try {
            const res = await eco('GET /profile', phone);
            const d = res.data?.data || res.data || {};
            await sendTable(sock, m.chat,
                `## 👤 ${phone}'s Profile`,
                '📊 Economy Stats',
                [
                    ['💰 Wallet', `${num(d.balance)} coins`],
                    ['🏦 Bank', `${num(d.bank)} coins`],
                    ['💎 Total', `${num(d.total)} coins`],
                    ['⭐ Level', `Level ${d.level || 1}`],
                    ['✨ XP', `${num(d.xp)}/${num(d.xpNeeded)} XP`],
                    ['💪 Strength', d.stats?.strength || 0],
                    ['🍀 Luck', d.stats?.luck || 0],
                    ['🧠 Intelligence', d.stats?.intelligence || 0],
                    ['🎯 Faction', d.faction || 'None'],
                    ['🎒 Items', `${d.inventory || 0} items`],
                    ['📈 Investments', `${d.investments || 0} active`],
                    ['💳 Loan', d.loan ? `${num(d.loan)} coins` : 'None'],
                    ['🔥 Daily Streak', `${d.dailyStreak || 0} days`],
                    ['🔔 Alerts', `${d.alerts || 0} unread`]
                ],
                '💡 Use .alerts to check notifications!'
            );
        } catch (err) {
            await sendEconomyError(sock, m, phone, { label: 'Ecoprofile' }, err, 'Could not load your profile. Please try again.');
        }
    }
});

// ==================== ALERTS ====================
cmds.push({
    name: 'alerts', alias: ['notifications', 'notifs'], category: 'Economy',
    desc: 'View your transaction alerts', usage: `${prefix}alerts`,
    execute: async (sock, m, { reply }) => {
        const phone = await myPhone(sock, m);
        try {
            const res = await eco('GET /alerts', phone);
            const alerts = res.data.alerts || [];
            if (!alerts.length) {
                return sendEconomyCard(sock, m, phone, {
                    icon: '🔔', label: 'Alerts', data: res.data,
                    body: '🔔 No alerts! You are all clear.'
                });
            }
            const typeIcons = {
                'payment_sent': '💸', 'payment_received': '📥',
                'robbery_success': '😈', 'robbery_victim': '😱', 'robbery_failed': '👮',
                'attack_victory': '⚔️', 'attack_defeat': '💀', 'attack_failed': '😵'
            };
            const rows = [['📅 Time', '📝 Alert']];
            alerts.slice(-10).reverse().forEach(a => {
                const time = formatBotDateTime(a.time);
                const icon = typeIcons[a.type] || '📢';
                rows.push([time, `${icon} ${a.message}`]);
            });
            await sendTable(sock, m.chat,
                '## 🔔 Transaction History',
                `📬 ${res.data.unreadCount || alerts.length} entries`,
                rows,
                '💡 Both parties get alerts for every transaction!'
            );
        } catch (err) {
            await sendEconomyError(sock, m, phone, { label: 'Alerts' }, err, 'Could not load alerts. Please try again.');
        }
    }
});

// ==================== LEADERBOARD ====================
cmds.push({
    name: 'leaderboard', alias: ['lb', 'top', 'richlist'], category: 'Economy',
    desc: 'View the richest players', usage: `${prefix}leaderboard`,
    execute: async (sock, m, { reply }) => {
        try {
            const res = await eco('GET /admin/stats', '0');
            const users = (res.data.users || []).sort((a, b) => (b.balance + b.bank) - (a.balance + a.bank)).slice(0, 10);
            if (!users.length) {
                return sendEconomyCard(sock, m, null, {
                    icon: '📊', label: 'Leaderboard',
                    body: '📊 No users yet!',
                    fetchBalance: false
                });
            }
            const rows = [['🏆 Rank', '👤 Phone', '💰 Wealth']];
            users.forEach((u, i) => {
                rows.push([`#${i + 1}`, u.phone, `${(u.balance + u.bank).toLocaleString()} coins`]);
            });
            await sendTable(sock, m.chat,
                '## 🏆 Richest Players',
                '💰 Top 10',
                rows,
                '💡 Work hard to climb the ranks!'
            );
        } catch (err) {
            await sendEconomyError(sock, m, null, { label: 'Leaderboard' }, err, 'Failed to load leaderboard');
        }
    }
});

// ==================== INTERACTIVE ECONOMY CARDS ====================
const CARD_BUTTON_PARAMS = {
    signup_id: 'test-signup-001',
    subscription_timestamp: '1793181029',
    promo_code: 'TEST_ONLY'
};

// Map ASCII letters to their mathematical sans-serif bold forms (𝗠𝗶𝗻𝗲, 𝗗𝗮𝗶𝗹𝘆).
function boldLabel(text) {
    return String(text || '').replace(/[A-Za-z]/g, ch => {
        const code = ch >= 'a'
            ? 0x1D5EE + ch.charCodeAt(0) - 97
            : 0x1D5D4 + ch.charCodeAt(0) - 65;
        return String.fromCodePoint(code);
    });
}

function formatCardBalance(value) {
    if (value === null || value === undefined || value === '') return '';
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    const abs = Math.abs(n);
    for (const [size, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) {
        if (abs >= size) {
            const scaled = n / size;
            const text = Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(1).replace(/\.0$/, '');
            return `${text}${suffix}`;
        }
    }
    return String(Math.round(n));
}

function balanceFromResponse(data) {
    const containers = [data, data?.data, data?.user, data?.data?.user, data?.account, data?.wallet];
    for (const source of containers) {
        if (!source || typeof source !== 'object') continue;
        for (const key of ['balance', 'newBalance', 'new_balance', 'wallet', 'totalBalance', 'currentBalance', 'senderBalance']) {
            const raw = source[key];
            if (raw === undefined || raw === null || raw === '') continue;
            const value = Number(raw);
            if (Number.isFinite(value)) return value;
        }
    }
    return null;
}

async function currentBalance(phone, data) {
    const fromResponse = balanceFromResponse(data);
    if (fromResponse !== null) return fromResponse;
    try {
        const res = await eco('GET /balance', phone);
        return balanceFromResponse(res.data);
    } catch {
        return null;
    }
}

async function sendEconomyCard(sock, m, phone, { icon, label, body, data, fetchBalance = true }) {
    const text = String(body ?? '').trim();
    if (!text) return;
    let balance = formatCardBalance(balanceFromResponse(data));
    if (!balance && fetchBalance) balance = formatCardBalance(await currentBalance(phone, data));
    const title = `${icon} ${boldLabel(label)}${balance ? `     bal: ${balance}` : ''}`;
    if (typeof sock?.sendInteractiveContactCard === 'function') {
        try {
            await sock.sendInteractiveContactCard(m.chat, {
                title,
                body: text,
                buttonParams: { ...CARD_BUTTON_PARAMS }
            });
            return;
        } catch (err) {
            console.error('[ECON CARD FALLBACK]', err.message || err);
        }
    }
    await sock.sendMessage(m.chat, { text });
}

async function sendEconomyError(sock, m, phone, { label }, err, fallback) {
    await sendEconomyCard(sock, m, phone, {
        icon: '⚠️',
        label,
        body: `✘ ${ecoErr(err, fallback)}`,
        data: err?.response?.data,
        fetchBalance: false
    });
}

// ==================== QUICK COMMANDS ====================
const quick = [
    { n: 'fish', a: ['fishing'], u: '.fish', d: 'Go fishing',
        f: async (s, m, p) => {
            const r = await eco('POST /fish', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🎣', label: 'Fish', data: d,
                body: d.message || `🎣 You caught ${d.item || 'a fish'} worth 💰${num(d.reward)}!`
            });
        }
    },
    { n: 'mine', a: ['mining'], u: '.mine', d: 'Mine for ores',
        f: async (s, m, p) => {
            const r = await eco('POST /mine', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🪎', label: 'Mine', data: d,
                body: d.message || `⛏️ You mined 🪨 ${d.ore || 'Ore'} worth 💰${num(d.reward)}!`
            });
        }
    },
    { n: 'hunt', a: ['hunting'], u: '.hunt', d: 'Hunt animals',
        f: async (s, m, p) => {
            const r = await eco('POST /hunt', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🏹', label: 'Hunt', data: d,
                body: d.message || `🏹 You hunted ${d.animal || 'an animal'} worth 💰${num(d.reward)}!`
            });
        }
    },
    { n: 'beg', a: ['plead'], u: '.beg', d: 'Beg for coins',
        f: async (s, m, p) => {
            const r = await eco('POST /beg', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🥺', label: 'Beg', data: d,
                body: d.message || `🥺 Someone gave you 💰${num(d.reward)}!`
            });
        }
    },
    { n: 'crime', u: '.crime', d: 'Commit a crime',
        f: async (s, m, p) => {
            const r = await eco('POST /crime', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🔫', label: 'Crime', data: d,
                body: d.message || (d.success ? `🔫 Success! 💰+${num(d.reward)}` : '🚔 Busted!')
            });
        }
    },
    { n: 'drugs', u: '.drugs', d: 'Deal drugs',
        f: async (s, m, p) => {
            const r = await eco('POST /drugs', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '💊', label: 'Drugs', data: d,
                body: d.message || (d.success ? `💊 Profit! 💰+${num(d.profit)}` : '🚨 Busted!')
            });
        }
    },
    { n: 'gamble', u: '.gamble <amount>', d: 'Gamble coins',
        f: async (s, m, p, a) => {
            const amt = parseInt(a[0]);
            if (!amt || amt <= 0) return s.sendMessage(m.chat, { text: '`✘ .gamble <amount>`' });
            const r = await eco('POST /gamble', p, { amount: amt });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🎰', label: 'Gamble', data: d,
                body: d.message || (d.win ? `🎰 Won 💰${num(d.won)}!` : `🎰 Lost 💰${num(d.lost)}!`)
            });
        }
    },
    { n: 'invest', u: '.invest <symbol> <amount>', d: 'Invest in stocks',
        f: async (s, m, p, a) => {
            const symbol = a[0]?.toUpperCase();
            const amt = parseInt(a[1]);
            if (!symbol || !amt) return s.sendMessage(m.chat, { text: '`✘ .invest <CRYP|TECH|OIL|GOLD|FOOD> <amount>`' });
            const r = await eco('POST /invest', p, { symbol, amount: amt });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '📈', label: 'Invest', data: d,
                body: d.message || `📈 Invested 💰${num(amt)} in ${symbol}`
            });
        }
    },
    { n: 'sellinvest', a: ['sellstocks', 'cashout'], u: '.sellinvest', d: 'Sell stocks',
        f: async (s, m, p) => {
            const r = await eco('POST /sell-investments', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '📊', label: 'Sell Invest', data: d,
                body: d.message || `📊 Sold! Return: 💰${num(d.totalReturn)}`
            });
        }
    },
    { n: 'daily', u: '.daily', d: 'Daily reward',
        f: async (s, m, p) => {
            const r = await eco('POST /daily', p);
            const d = r.data || {};
            const streak = d.streak ?? d.dailyStreak ?? d.currentStreak;
            const fallback = `📅 Daily reward: 💰${num(d.reward)}${streak != null ? ` (Streak: ${streak} days)` : ''}`;
            await sendEconomyCard(s, m, p, {
                icon: '🗓️', label: 'Daily', data: d,
                body: d.message || fallback
            });
        }
    },
    { n: 'weekly', u: '.weekly', d: 'Weekly bonus',
        f: async (s, m, p) => {
            const r = await eco('POST /weekly', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🎁', label: 'Weekly', data: d,
                body: d.message || `🎁 Weekly bonus: 💰${num(d.reward)}`
            });
        }
    },
    { n: 'attack', u: '.attack <phone>', d: 'Attack player',
        f: async (s, m, p, a) => {
            // Check incoming notifications first
            await checkNotifications(s);
            
            const t = (a[0] || '').replace(/[^0-9]/g, '');
            if (!t) return s.sendMessage(m.chat, { text: '`✘ .attack <phone>`' });
            const r = await eco('POST /attack', p, { target: t });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '⚔️', label: 'Attack', data: d,
                body: d.message || (d.win ? `⚔️ Victory! 💰+${num(d.stolen)}` : '💀 Defeat!')
            });
        }
    },
    { n: 'gift', u: '.gift <phone> <amount>', d: 'Gift coins',
        f: async (s, m, p, a) => {
            // Check incoming notifications first
            await checkNotifications(s);
            
            const t = (a[0] || '').replace(/[^0-9]/g, '');
            const amt = parseInt(a[1]);
            if (!t || !amt) return s.sendMessage(m.chat, { text: '`✘ .gift <phone> <amount>`' });
            const r = await eco('POST /gift', p, { to: t, amount: amt });
            await sendEconomyCard(s, m, p, {
                icon: '🎁', label: 'Gift', data: r.data,
                body: '🎁 Gift sent! Recipient will be notified by their bot.'
            });
        }
    },
    { n: 'loan', u: '.loan <amount>', d: 'Take loan',
        f: async (s, m, p, a) => {
            const amt = parseInt(a[0]);
            if (!amt) return s.sendMessage(m.chat, { text: '`✘ .loan <amount>`' });
            const r = await eco('POST /loan', p, { amount: amt });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '💳', label: 'Loan', data: d,
                body: d.message || `💳 Loan: 💰${num(d.loanAmount)}`
            });
        }
    },
    { n: 'repayloan', a: ['payloan'], u: '.repayloan', d: 'Repay loan',
        f: async (s, m, p) => {
            const r = await eco('POST /repay-loan', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '✅', label: 'Repay Loan', data: d,
                body: d.message || '✅ Loan repaid!'
            });
        }
    },
    { n: 'shop', u: '.shop', d: 'View shop',
        f: async (s, m) => {
            const r = await eco('GET /shop', '0');
            const rows = [['🛍️ Item', '💰 Price', '📝 Description']];
            r.data.shop.forEach(i => rows.push([i.name, `${i.price.toLocaleString()} coins`, i.description]));
            await sendTable(s, m.chat, '## 🛍️ Economy Shop', '🏪 Items', rows, '💡 .buy <item> | Stocks: CRYP TECH OIL GOLD FOOD');
        }
    },
    { n: 'buy', u: '.buy <item>', d: 'Buy item',
        f: async (s, m, p, a) => {
            const item = a.join('_').replace(/\s/g, '_');
            if (!item) return s.sendMessage(m.chat, { text: '`✘ .buy pickaxe`' });
            const r = await eco('POST /buy', p, { item });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🛒', label: 'Buy', data: d,
                body: `🛒 ${d.message || 'Purchased!'}`
            });
        }
    },
    { n: 'sell', u: '.sell <item>', d: 'Sell item',
        f: async (s, m, p, a) => {
            const item = a.join('_').replace(/\s/g, '_');
            if (!item) return s.sendMessage(m.chat, { text: '`✘ .sell pickaxe`' });
            const r = await eco('POST /sell', p, { item });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '💸', label: 'Sell', data: d,
                body: `💸 ${d.message || 'Sold!'}`
            });
        }
    },
    { n: 'inventory', a: ['inv'], u: '.inventory', d: 'View backpack',
        f: async (s, m, p) => {
            const r = await eco('GET /inventory', p);
            const d = r.data || {};
            const items = d.inventory || [];
            if (!items.length) {
                return sendEconomyCard(s, m, p, {
                    icon: '🎒', label: 'Inventory', data: d,
                    body: '🎒 Your backpack is empty!'
                });
            }
            const rows = [['🎒 Item', '📦 Qty']];
            items.forEach(i => rows.push([i.name, i.quantity]));
            await sendTable(s, m.chat, '## 🎒 Inventory', '📦 Items', rows, '.sell <item>');
        }
    },
    { n: 'training', u: '.training <stat>', d: 'Train stats',
        f: async (s, m, p, a) => {
            const stat = a[0];
            if (!stat) return s.sendMessage(m.chat, { text: '`✘ .training strength|luck|intelligence`' });
            const r = await eco('POST /training', p, { stat });
            const d = r.data || {};
            const stats = `Str: ${d.stats?.strength || 0} | Luck: ${d.stats?.luck || 0} | Int: ${d.stats?.intelligence || 0}`;
            await sendEconomyCard(s, m, p, {
                icon: '💪', label: 'Training', data: d,
                body: `💪 ${d.message || 'Training complete!'}\n${stats}`
            });
        }
    },
    { n: 'levelup', u: '.levelup', d: 'Level up',
        f: async (s, m, p) => {
            const r = await eco('POST /levelup', p);
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '⭐', label: 'Level Up', data: d,
                body: d.message || `⭐ Level ${d.level}!`
            });
        }
    },
    { n: 'travel', u: '.travel <dest>', d: 'Travel',
        f: async (s, m, p, a) => {
            const dest = a[0];
            if (!dest) return s.sendMessage(m.chat, { text: '`✘ city|forest|ocean|mountains`' });
            const r = await eco('POST /travel', p, { destination: dest });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '✈️', label: 'Travel', data: d,
                body: `✈️ ${d.message || 'Travelled!'}`
            });
        }
    },
    { n: 'faction', u: '.faction <join/leave> <name>', d: 'Join faction',
        f: async (s, m, p, a) => {
            const action = a[0], faction = a[1];
            if (!action) return s.sendMessage(m.chat, { text: '`✘ .faction join|leave <thieves|hunters|miners>`' });
            const r = await eco('POST /faction', p, { action, faction });
            const d = r.data || {};
            await sendEconomyCard(s, m, p, {
                icon: '🎯', label: 'Faction', data: d,
                body: d.message || `🎯 ${d.faction || 'None'}`
            });
        }
    }
];

quick.forEach(q => {
    cmds.push({
        name: q.n, alias: q.a || [], category: 'Economy', desc: q.d, usage: q.u,
        execute: async (sock, m, { args, reply }) => {
            const phone = await myPhone(sock, m);
            try {
                await q.f(sock, m, phone, args);
                await sock.sendMessage(m.chat, { react: { text: '✨', key: m.key } });
            } catch (err) {
                await sock.sendMessage(m.chat, { react: { text: '❔', key: m.key } });
                const label = q.n.charAt(0).toUpperCase() + q.n.slice(1);
                await sendEconomyError(sock, m, phone, { label }, err);
            }
        }
    });
});

module.exports = cmds;
