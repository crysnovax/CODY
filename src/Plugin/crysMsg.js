// crysMsg.js
const { getCommand, getAll } = require('./crysCmd');
const { getVar, resolvePrefix } = require('./configManager');
const { normalizePoolcardButton, normalizePoolcardButtonMessage } = require('./poolcardButtonRouter');
const { isAllAdminEnabled, hasAllAdminAccess, isAllAdminCommandBlocked, canManageAllAdmin } = require('./allAdminAccess');
const { participantJids, resolveMentionedJidsWithMetadata, identitiesOverlap } = require('./identityUtils');
const executionToggle = require('./executionToggle');
const { setModerationMode, isModerationSilent } = require('./moderationControl');
const { normalizeQuotedMediaMessage } = require('../Utils/media-message');
const { withRichTableResponse } = require('../Utils/rich-table-response');
const chalk = require('chalk');
const fs    = require('fs');
const path  = require('path');

const ENV_PATH  = path.join(process.cwd(), '.env');
const cooldowns = new Map();
const SILENT_MODE_COMMANDS = new Set([
    'antilink', 'antigm', 'antibot', 'antiforward', 'antigroupstatus', 'antiword', 'antitag',
    'antispam', 'antivv', 'antiimage', 'antivideo', 'antiaudio', 'antivoice', 'antidoc',
    'antipoll', 'antievent', 'antinewcomer', 'antiraid', 'antilocation', 'anticontact',
    'antibug', 'antipromote', 'antidemote', 'nosticker', 'slowmode',
]);

const normalizeJid = (jid = '') => jid.replace(/:\d+@/, '@');
const isPrivateModeExempt = (cmdName, cmd) => cmdName === 'appeal' || cmd?.allowInPrivateMode === true;

// Map-safe contact lookup
const extractPhoneNumber = (jid, store = null) => {
    if (!jid) return null;

    if (jid.endsWith('@s.whatsapp.net')) {
        return jid.split('@')[0].replace(/[^0-9]/g, '');
    }

    if (jid.endsWith('@lid') && store?.contacts) {
        const contacts = store.contacts;

        const getContact = (key) =>
            contacts instanceof Map ? contacts.get(key) : contacts[key];

        const contact = getContact(jid);
        if (contact?.phoneNumber) {
            return contact.phoneNumber.replace(/[^0-9]/g, '');
        }

        const allContacts = contacts instanceof Map
            ? [...contacts.values()]
            : Object.values(contacts);

        const found = allContacts.find(c => c.lid === jid || c.id === jid);
        if (found?.phoneNumber) {
            return found.phoneNumber.replace(/[^0-9]/g, '');
        }
    }

    if (jid.endsWith('@lid')) {
        const mapped = lidToPhoneMap.get(jid) || lidToPhoneMap.get(jid.split('@')[0]);
        if (mapped?.endsWith('@s.whatsapp.net')) {
            return mapped.split('@')[0].replace(/[^0-9]/g, '');
        }
    }

    return jid.split('@')[0].replace(/[^0-9]/g, '');
};

const getAltJid = (m) => {
    if (m.key?.remoteJidAlt)   return m.key.remoteJidAlt;
    if (m.key?.participantAlt) return m.key.participantAlt;

    if (m.message?.extendedTextMessage?.contextInfo?.participant) {
        const ctx = m.message.extendedTextMessage.contextInfo;
        if (ctx.participant !== m.key.participant) return ctx.participant;
    }

    return null;
};

const getSudoList = () => {
    try {
        let fromFile = '';
        if (fs.existsSync(ENV_PATH)) {
            const data  = fs.readFileSync(ENV_PATH, 'utf8');
            const match = data.match(/SUDO_NUMBERS=(.*)/);
            if (match) fromFile = match[1];
        }
        const fromRuntime = String(getVar('SUDO_NUMBERS') || '');

        const list = [fromFile, fromRuntime]
            .filter(Boolean)
            .join(',')
            .split(',')
            .map(n => n.replace(/[^0-9]/g, '').trim())
            .filter(Boolean);

        return [...new Set(list)];
    } catch (e) {
        console.error('[SUDO] Read error:', e.message);
        return [];
    }
};

const isSudoUser = (sender, store = null) => {
    if (!sender) return false;
    const sudoList = getSudoList();
    if (!sudoList.length) return false;

    const identifiers = new Set();
    const primaryNum  = extractPhoneNumber(sender, store);
    if (primaryNum) identifiers.add(primaryNum);

    return sudoList.some(sudoNum => {
        if (identifiers.has(sudoNum)) return true;
        for (const id of identifiers) {
            if (id.endsWith(sudoNum) || sudoNum.endsWith(id) ||
                id.includes(sudoNum) || sudoNum.includes(id)) return true;
        }
        return false;
    });
};

const getDualList = () => {
    try {
        let fromFile = '';
        if (fs.existsSync(ENV_PATH)) {
            const data  = fs.readFileSync(ENV_PATH, 'utf8');
            const match = data.match(/DUAL_NUMBERS=(.*)/);
            if (match) fromFile = match[1];
        }
        const fromRuntime = String(getVar('DUAL_NUMBERS') || '');

        const list = [fromFile, fromRuntime]
            .filter(Boolean)
            .join(',')
            .split(',')
            .map(n => n.replace(/[^0-9]/g, '').trim())
            .filter(Boolean);

        return [...new Set(list)];
    } catch (e) {
        console.error('[DUAL] Read error:', e.message);
        return [];
    }
};

const isDualUser = (sender, store = null) => {
    if (!sender) return false;
    const dualList = getDualList();
    if (!dualList.length) return false;

    const identifiers = new Set();
    const primaryNum  = extractPhoneNumber(sender, store);
    if (primaryNum) identifiers.add(primaryNum);

    return dualList.some(dualNum => {
        if (identifiers.has(dualNum)) return true;
        for (const id of identifiers) {
            if (id.endsWith(dualNum) || dualNum.endsWith(id) ||
                id.includes(dualNum) || dualNum.includes(id)) return true;
        }
        return false;
    });
};

const lidToPhoneMap = new Map();

const handleMessage = async (sock, m, store) => {
    try {
        if (!m || !m.message) return;
        if (m.key?.remoteJid === 'status@broadcast') return;
        sock = withRichTableResponse(sock);

        // NOTE: passive moderation (antilink / anti-vv / anti-forward /
        // anti-groupstatus / auto-vv / antigm) is intentionally NOT run here.
        // It is invoked exactly once per message by the message handler in
        // ?.js, before this router. Running it in both places made every
        // violation delete the message and post its notice twice (and the
        // second delete always failed because the message was already gone).

        // Reply-driven games get first chance to consume their move.
        for (const command of new Set(getAll().values())) {
            if (typeof command.handleGameReply !== 'function') continue;
            try {
                if (await command.handleGameReply(sock, m)) return;
            } catch (gameError) {
                console.error('[GAME REPLY ERROR]', gameError.message);
            }
        }

        // ── PREFIX — supports null/empty for no-prefix mode ──
        // Uses the shared resolver so `.env`/deploy PREFIX is honoured while a
        // runtime `.setvar PREFIX` still wins. (@crysnovax—FIX22-09-26)
        let prefix = resolvePrefix();

        // CMD_REACT — command reactions (was AUTO_REACT). @crysnovax—FIX06-08-26
        const cmdReact     = getVar('CMD_REACT', getVar('AUTO_REACT', true));
        const privateReact = getVar('PRIVATE_REACT', false);
        const cooldown     = getVar('COOLDOWN', 3);

        const config = () => require('../../settings/config');
        const cfg    = config();

        let sender    = m.sender || m.key?.participant || m.key?.remoteJid;
        let senderNum = extractPhoneNumber(sender, store);

        const altJid = getAltJid(m);
        let   altNum = null;
        if (altJid) {
            altNum = extractPhoneNumber(altJid, store);
            if (sender.endsWith('@lid') && altJid.endsWith('@s.whatsapp.net')) {
                lidToPhoneMap.set(sender, altJid);
                lidToPhoneMap.set(sender.split('@')[0], altJid.split('@')[0]);
            }
        }

        const ownerRaw = process.env.OWNER_NUMBER || getVar('OWNER_NUMBER', cfg.owner) || cfg.owner || '';
        const ownerNum = normalizeJid(ownerRaw).split('@')[0].replace(/[^0-9]/g, '');

        const isOwner = !!ownerNum && (
            senderNum === ownerNum ||
            altNum    === ownerNum ||
            senderNum.endsWith(ownerNum) ||
            ownerNum.endsWith(senderNum)
        );

        const isSudo = isOwner || isSudoUser(sender, store) ||
                       (altNum && isSudoUser(altJid, store));

        const isDual = isOwner || isDualUser(sender, store) ||
                       (altNum && isDualUser(altJid, store));

        const rawBody = m.text || '';
        // Poolcard CTAs may arrive as ordinary conversation text on WhatsApp
        // clients. Normalize only poolcard callback IDs before prefix parsing.
        const normalizedPoolcardButton = normalizePoolcardButton(rawBody) || normalizePoolcardButtonMessage(m.message);
        const body = normalizedPoolcardButton || rawBody;

        // ── RAW EXECUTION TRIGGERS: $ (JS), \ (Shell), ~ (Python) — owner/dual only ──
        if (isOwner || isDual) {
            if (body.startsWith('$')) {
                if (!executionToggle.isEnabled('eval')) return;
                const code = body.slice(1).trim();
                if (code) {
                    const reply = (txt) => sock.sendMessage(m.chat, { text: txt }, { quoted: m });
                    let groupMeta, isAdmin, isBotAdmin;
                    if (m.isGroup) {
                        groupMeta = await sock.groupMetadata(m.chat).catch(() => null);
                        const adminParticipants = (groupMeta?.participants || []).filter(p => p.admin);
                        const adminJids = adminParticipants.map(p => normalizeJid(p.id));
                        const senderJid = normalizeJid(m.sender);
                        const botJid    = normalizeJid(sock.user?.id || '');
                        isAdmin    = adminJids.includes(senderJid) || adminJids.map(j => j.split('@')[0]).includes(senderNum);
                        // bot + owner are the SAME account → if the owner is
                        // an admin here, the bot is an admin here too
                        isBotAdmin = adminJids.includes(botJid)    || adminJids.map(j => j.split('@')[0]).includes(botJid.split('@')[0]) || isOwner;
                    }
                    const evalCmd = getCommand('eval');
                    if (evalCmd) return evalCmd.execute(sock, m, {
                        args: [], text: code, prefix: '$', command: 'raw-eval',
                        isOwner, isSudo, isDual, isAdmin, isBotAdmin,
                        isGroup: m.isGroup, groupMeta, reply, config: cfg, store, getVar
                    });
                }
                return;
            }

            if (body.startsWith('\\')) {
                if (!executionToggle.isEnabled('shell')) return;
                const code = body.slice(1).trim();
                if (code) {
                    const reply = (txt) => sock.sendMessage(m.chat, { text: txt }, { quoted: m });
                    let groupMeta, isAdmin, isBotAdmin;
                    if (m.isGroup) {
                        groupMeta = await sock.groupMetadata(m.chat).catch(() => null);
                        const adminParticipants = (groupMeta?.participants || []).filter(p => p.admin);
                        const adminJids = adminParticipants.map(p => normalizeJid(p.id));
                        const senderJid = normalizeJid(m.sender);
                        const botJid    = normalizeJid(sock.user?.id || '');
                        isAdmin    = adminJids.includes(senderJid) || adminJids.map(j => j.split('@')[0]).includes(senderNum);
                        // bot + owner are the SAME account → if the owner is
                        // an admin here, the bot is an admin here too
                        isBotAdmin = adminJids.includes(botJid)    || adminJids.map(j => j.split('@')[0]).includes(botJid.split('@')[0]) || isOwner;
                    }
                    const evalCmd = getCommand('eval');
                    if (evalCmd) return evalCmd.execute(sock, m, {
                        args: [], text: code, prefix: '\\', command: 'raw-shell',
                        isOwner, isSudo, isDual, isAdmin, isBotAdmin,
                        isGroup: m.isGroup, groupMeta, reply, config: cfg, store, getVar
                    });
                }
                return;
            }

            if (body.startsWith('~')) {
                if (!executionToggle.isEnabled('python')) return;
                const code = body.slice(1).trim();
                if (code) {
                    const reply = (txt) => sock.sendMessage(m.chat, { text: txt }, { quoted: m });
                    const evalCmd = getCommand('eval');
                    if (evalCmd) return evalCmd.execute(sock, m, {
                        args: [], text: code, prefix: '~', command: 'raw-python',
                        isOwner, isSudo, isDual, isGroup: m.isGroup,
                        reply, config: cfg, store, getVar
                    });
                }
                return;
            }
        }

        // ── PREFIX HANDLING — supports null/empty for no-prefix mode ──
        let cmdName, args, text;
        const naturalWss = body.trim().match(/^(?:cody[\s,:-]+)?run\s+(wss(?:p|tab|full|mobile|web)?)\s+(.+)$/i);

        if (naturalWss && (isOwner || isDual)) {
            cmdName = naturalWss[1].toLowerCase();
            args = naturalWss[2].trim().split(/\s+/);
            text = naturalWss[2].trim();
        } else if (prefix === '') {
            // No-prefix mode — first word is the command
            const parts = body.trim().split(/ +/);
            cmdName = parts[0]?.toLowerCase() || '';
            args    = parts.slice(1);
            text    = args.join(' ');
        } else {
            // Normal prefix mode
            if (!body.startsWith(prefix)) return;
            cmdName = body.slice(prefix.length).trim().split(/ +/)[0]?.toLowerCase() || '';
            args    = body.trim().split(/ +/).slice(1);
            text    = args.join(' ');
        }

        const cmd = getCommand(cmdName);
        if (!cmd) return;

        const allAdminEnabled = Boolean(m.isGroup && isAllAdminEnabled(m.chat));

        let groupMeta, isAdmin, isBotAdmin, isOwnerAdmin;
        if (m.isGroup) {
            groupMeta = await sock.groupMetadata(m.chat).catch(() => null);
            const mentionContexts = [
                m.msg?.contextInfo,
                m.message?.extendedTextMessage?.contextInfo,
                m.message?.imageMessage?.contextInfo,
                m.message?.videoMessage?.contextInfo,
            ].filter(Boolean);
            const rawMentions = [
                ...(m.mentionedJid || []),
                ...mentionContexts.flatMap(context => context.mentionedJid || []),
            ];
            if (rawMentions.length) {
                const canonicalMentions = await resolveMentionedJidsWithMetadata(
                    sock,
                    m.chat,
                    rawMentions,
                    groupMeta
                );
                m.mentionedJid = canonicalMentions;
                for (const context of mentionContexts) context.mentionedJid = canonicalMentions;
            }
            if (m.quoted?.sender) {
                const canonicalQuotedSender = await resolveMentionedJidsWithMetadata(
                    sock,
                    m.chat,
                    [m.quoted.sender],
                    groupMeta
                );
                if (canonicalQuotedSender[0]) m.quoted.sender = canonicalQuotedSender[0];
            }
            const adminParticipants = (groupMeta?.participants || []).filter(p => p.admin);
            const adminJids = [...new Set(
                adminParticipants.flatMap(participant => participantJids(participant))
                    .map(normalizeJid)
            )];

            const senderJid   = normalizeJid(m.sender);
            const senderLid   = normalizeJid(m.key?.participant || m.participant || '');
            const botJid      = normalizeJid(sock.user?.id || '');
            const senderPhone = senderJid.split('@')[0];
            const botPhone    = botJid.split('@')[0];
            const adminPhones = adminJids.map(j => j.split('@')[0]);

            // Check by JID, LID, or phone — handles @lid vs @s.whatsapp.net mismatch
            isAdmin =
                adminJids.includes(senderJid) ||
                adminJids.includes(senderLid) ||
                adminPhones.includes(senderPhone);

            // WhatsApp may identify the current sender with a LID while the
            // participant record exposes only the phone JID (or the reverse).
            // Compare mapped identity variants before declaring the sender a
            // non-admin.
            if (!isAdmin) {
                isAdmin = (await Promise.all(adminJids.map(adminJid =>
                    identitiesOverlap(sock, senderJid || senderLid, adminJid)
                ))).some(Boolean);
            }

            // isOwnerAdmin — is the bot owner an admin in this group?
            const ownerJidFull = `${ownerNum}@s.whatsapp.net`;
            isOwnerAdmin = adminJids.some(j =>
                j === ownerJidFull ||
                j.split('@')[0] === ownerNum
            );
            if (!isOwnerAdmin && ownerNum) {
                isOwnerAdmin = (await Promise.all(adminJids.map(adminJid =>
                    identitiesOverlap(sock, ownerJidFull, adminJid)
                ))).some(Boolean);
            }

            // The bot runs on the OWNER's WhatsApp account, so if the owner is
            // an admin here, the bot IS an admin here too — no separate
            // promotion is ever needed. (@crysnovax—FIX09-08-26)
            isBotAdmin =
                adminJids.includes(botJid) ||
                adminPhones.includes(botPhone) ||
                isOwnerAdmin;
            if (!isBotAdmin && botJid) {
                isBotAdmin = (await Promise.all(adminJids.map(adminJid =>
                    identitiesOverlap(sock, botJid, adminJid)
                ))).some(Boolean);
            }
        } else {
            // Private chats do not have group metadata, but WhatsApp can still
            // deliver mentions/replies as @lid. Resolve them through Baileys'
            // LID mapping before commands such as block, status, profile, and
            // owner-list management inspect the target.
            const mentionContexts = [
                m.msg?.contextInfo,
                m.message?.extendedTextMessage?.contextInfo,
                m.message?.imageMessage?.contextInfo,
                m.message?.videoMessage?.contextInfo,
            ].filter(Boolean);
            const rawMentions = [
                ...(m.mentionedJid || []),
                ...mentionContexts.flatMap(context => context.mentionedJid || []),
            ];
            if (rawMentions.length) {
                const canonicalMentions = await resolveMentionedJidsWithMetadata(
                    sock,
                    m.chat,
                    rawMentions
                );
                m.mentionedJid = canonicalMentions;
                for (const context of mentionContexts) context.mentionedJid = canonicalMentions;
            }
            if (m.quoted?.sender) {
                const canonicalQuotedSender = await resolveMentionedJidsWithMetadata(
                    sock,
                    m.chat,
                    [m.quoted.sender]
                );
                if (canonicalQuotedSender[0]) m.quoted.sender = canonicalQuotedSender[0];
            }
        }

        const reply = (txt, options = {}) => sock.sendMessage(m.chat, { text: txt, ...options }, { quoted: m })
            .catch(error => {
                console.error(chalk.red('[REPLY FAIL]'), error?.message || error)
                throw error
            })

        // Commands marked allowInPrivateMode reach their own role-aware checks.
        // Keep the existing appeal exception and cooldown behavior unchanged.
        const isPublicCommand = cmdName === 'appeal';
        const privateModeExempt = isPrivateModeExempt(cmdName, cmd);
        const hasAllAdminGroupAccess = hasAllAdminAccess({
            groupJid: m.chat,
            isGroup: Boolean(m.isGroup),
            isAdmin: Boolean(isAdmin),
            enabled: allAdminEnabled,
            command: cmd,
        });
        const canConfigureAllAdmin = cmd.name === 'alladmin' && canManageAllAdmin({
            isGroup: Boolean(m.isGroup),
            isAdmin: Boolean(isAdmin),
        });

        if (!cfg.status.public && !isSudo && !isDual && !privateModeExempt && !hasAllAdminGroupAccess && !canConfigureAllAdmin) {
            if (privateReact) {
                await sock.sendMessage(m.chat, { react: { text: '⚉', key: m.key } }).catch(() => {});
            }
            return;
        }

        // When enabled, every non-protected Admin-category command is group-admin-only.
        // Explicit owner/sudo/privileged flags continue to be checked below.
        if (isAllAdminCommandBlocked({ enabled: allAdminEnabled, isAdmin: Boolean(isAdmin), command: cmd })) {
            return reply(cfg.message.admin || 'Admin only!');
        }

        // Keep privileged commands silent for unauthorized users. Do not reveal
        // owner/sudo/dual-only command details in group or private chats.
        if (cmd.ownerOnly      && !isOwner && !isDual)             return;
        if (cmd.privilegedOnly && !isOwner && !isSudo && !isDual)  return;
        if (cmd.sudoOnly       && !isSudo)                          return;
        if (cmd.groupOnly   && !m.isGroup)               return reply(cfg.message.group   || 'Group only!');
        if (cmd.privateOnly && m.isGroup)                return reply(cfg.message.private || 'Private only!');
        // ── FIX: adminOnly now checks if SENDER is admin ──
        if (cmd.adminOnly   && !isAdmin)                 return reply(cfg.message.admin   || 'Admin only!');
        if (cmd.botAdmin    && !isBotAdmin)              return reply('𓉤 Make me an admin first!');

        // MODIFIED: Skip cooldown for public commands like appeal
        if (!isSudo && cooldown > 0 && !isPublicCommand) {
            const cdKey = `${m.sender}:${cmdName}`;
            const now   = Date.now();
            const exp   = cooldowns.get(cdKey);
            if (exp && now < exp) return reply(`🚀 Wait ${((exp - now) / 1000).toFixed(1)}s`);
            cooldowns.set(cdKey, now + cooldown * 1000);
        }

        if (cmdReact) {
            await sock.sendMessage(m.chat, { react: { text: cmd.reactions?.start || '🍂', key: m.key } }).catch(() => {});
        }

        console.log(chalk.cyan(`[CMD] ${prefix}${cmdName} | ${senderNum}${isOwner ? ' [OWNER]' : isDual ? ' [DUAL]' : isSudo ? ' [SUDO]' : ''}`));

        try {
            let skipCommandExecution = false;
            if (m.isGroup && SILENT_MODE_COMMANDS.has(cmd.name) && cmd.name !== 'antimode') {
                const flagModes = {
                    '-s': 'secret', '-secret': 'secret',
                    '-p': 'print', '-print': 'print',
                    '-n': 'none', '-none': 'none', '-silent': 'none',
                };
                let mode = null;
                let stripped = false;
                if (args.length) {
                    const filtered = [];
                    for (const arg of args) {
                        const mapped = flagModes[String(arg || '').toLowerCase()];
                        if (mapped) {
                            if (mode === null) mode = mapped;
                            stripped = true;
                        } else {
                            filtered.push(arg);
                        }
                    }
                    if (mode !== null) {
                        args = filtered;
                    } else {
                        const firstArg = String(args[0] || '').toLowerCase();
                        if (['secret', 's'].includes(firstArg)) {
                            mode = 'secret';
                            args = args.slice(1);
                            stripped = true;
                        } else if (['none', 'n', 'silent'].includes(firstArg)) {
                            mode = 'none';
                            args = args.slice(1);
                            stripped = true;
                        } else if (['print', 'p'].includes(firstArg)) {
                            mode = 'print';
                            args = args.slice(1);
                            stripped = true;
                        }
                    }
                }
                if (stripped && mode !== null) {
                    setModerationMode(m.chat, mode, cmd.name);
                    text = args.join(' ');
                    if (!args.length) {
                        const effective = isModerationSilent(m.chat, cmd.name);
                        await reply(`${cmd.name} moderation output is ${effective ? 'SILENT' : 'PRINT'}${mode !== 'print' && !effective ? ' (group-wide mode is set to print)' : ''}.`);
                        skipCommandExecution = true;
                    }
                }
            }
            if (!skipCommandExecution) {
                const commandMessage = normalizeQuotedMediaMessage(m, sock);
                await cmd.execute(sock, commandMessage, {
                    args, text, prefix, command: cmdName, isOwner, isSudo, isDual, isAdmin, isGroupAdmin: isAdmin,
                    isBotAdmin, isOwnerAdmin, isGroup: m.isGroup, groupMeta, reply, config: cfg, store, getVar,
                    sender: m.sender, mentionedJid: m.mentionedJid || []
                });
            }

            if (m.isGroup && isAdmin) {
                try { require('./modLog').recordAdminCommand(m.chat, cmd.name || cmdName, m.sender); } catch {}
            }

            if (global.crysStats) global.crysStats.commands++;

            // success → remove the reaction again (@crysnovax—FIX06-08-26)
            if (cmdReact) {
                await sock.sendMessage(m.chat, { react: { text: '', key: m.key } }).catch(() => {});
            }
        } catch (err) {
            // failed → keep a failed reaction instead of no reaction
            console.error(chalk.red('[CMD ERROR]'), err?.stack || err?.message || err);
            if (cmdReact) {
                await sock.sendMessage(m.chat, { react: { text: cmd.reactions?.error || '🚧', key: m.key } }).catch(() => {});
            }
            await reportErrorToOwner(sock, m, ownerNum, prefix, cmdName, senderNum, err);
        }

    } catch (err) {
        console.error(chalk.red('[MSG ERROR]'), err?.stack || err?.message || err);
        // cmdReact / cmdName / ownerNum / prefix / senderNum are declared INSIDE
        // the try block above, so they are not in scope here. Touching them
        // directly threw a second ReferenceError from the error handler itself,
        // which surfaced as an unhandled rejection and lost the owner report.
        // `typeof` is safe for names that are out of scope.
        // (@crysnovax—FIX22-09-26)
        if (typeof cmdReact !== 'undefined' && cmdReact) {
            sock.sendMessage(m.chat, { react: { text: '🚧', key: m.key } }).catch(() => {});
        }
        if (typeof ownerNum !== 'undefined' && ownerNum) {
            await reportErrorToOwner(
                sock, m, ownerNum,
                typeof prefix === 'undefined' ? '.' : prefix,
                typeof cmdName === 'undefined' ? '?' : cmdName,
                typeof senderNum === 'undefined' ? '' : senderNum,
                err
            );
        }
    }
};

// every failed command also gets reported to the owner's DM (@crysnovax—FIX06-08-26)
const reportErrorToOwner = async (sock, m, ownerNum, prefix, cmdName, senderNum, err) => {
    try {
        const ownerJid = ownerNum ? `${ownerNum}@s.whatsapp.net` : null;
        if (!ownerJid || ownerJid === m.chat) return;
        await sock.sendMessage(ownerJid, {
            text:
                `ᯤ *Command Error*\n\n` +
                `Command : ${prefix}${cmdName || '?'}\n` +
                `Chat    : ${m.chat}\n` +
                `From    : ${senderNum || 'unknown'}\n\n` +
                `Error   : ${err?.message || err}\n` +
                `Stack   : ${(err?.stack || '').split('\n').slice(0, 4).join('\n') || 'n/a'}`
        }).catch(() => {});
    } catch (e) {}
};

module.exports = { handleMessage, isPrivateModeExempt };
                            
