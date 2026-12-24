const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'node_modules', 'gitplog');

const patches = [
  {
    id: 'atomic-auth-state-writes',
    file: 'lib/Utils/use-multi-file-auth-state.js',
    from: "import { mkdir, readFile, stat, unlink, writeFile } from 'fs/promises';",
    to: "import { mkdir, readFile, rename, stat, unlink, writeFile } from 'fs/promises';"
  },
  {
    id: 'atomic-auth-state-write-body',
    file: 'lib/Utils/use-multi-file-auth-state.js',
    from: "            try {\n                await writeFile(filePath, JSON.stringify(data, BufferJSON.replacer));\n            }\n            finally {",
    to: "            const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;\n            try {\n                await writeFile(temporaryPath, JSON.stringify(data, BufferJSON.replacer));\n                await rename(temporaryPath, filePath);\n            }\n            finally {\n                await unlink(temporaryPath).catch(() => {});"
  },
  {
    id: 'website-preview-template-literal',
    file: 'lib/Utils/games/website-preview.js',
    from: 'color:${textMuted]}',
    to: 'color:${textMuted}}',
    all: true
  },
  {
    id: 'send-carousel-user-jid',
    file: 'lib/Socket/messages-send.js',
    from: '                logger,\n                userJid,\n                upload: waUploadToServer,',
    to: '                logger,\n                userJid: authState.creds.me?.id,\n                upload: waUploadToServer,'
  },
  {
    id: 'auto-heal-send',
    file: 'lib/Socket/messages-send.js',
    from: 'await originalSend(jid, restContent, options)',
    to: 'await socket.sendMessage(jid, restContent, options)'
  },
  {
    id: 'social-entity-duplicate-platform',
    file: 'lib/Utils/rich-message-utils.js',
    from: "                                platform: String(platform || 'GENERIC').toUpperCase(),\n                                entity_picture_url: imageUrl,\n                                entity_url: profileUrl,\n                                entity_type: resolvedType,\n                                platform: normalizedPlatform,",
    to: '                                entity_picture_url: imageUrl,\n                                entity_url: profileUrl,\n                                entity_type: resolvedType,\n                                platform: normalizedPlatform,'
  },
  {
    id: 'rich-response-code-language',
    file: 'lib/Utils/rich-message-utils.js',
    from: "            language ||= 'javascript';\n            submessages.push({\n                messageType: RichSubMessageType.CODE,\n                codeMetadata: {\n                    codeLanguage: language,\n                    codeBlocks: tokenizeCode(code, language)",
    to: "            const codeLanguage = language || 'javascript';\n            submessages.push({\n                messageType: RichSubMessageType.CODE,\n                codeMetadata: {\n                    codeLanguage,\n                    codeBlocks: tokenizeCode(code, codeLanguage)"
  },
  {
    id: 'allow-own-status-actions',
    file: 'lib/Socket/status-actions.js',
    from: "        if (await isOwnStatusAuthor(authorJid)) {\n            throw new Boom('Status actions require a status sent by another account', { statusCode: 400 });\n        }\n",
    to: "        // CODY intentionally permits viewing/liking the connected account's own status.\n"
  },
  {
    id: 'status-reaction-pn-audience-to-lid',
    file: 'lib/Socket/status-actions.js',
    from: "    const statusReactionAudience = (authorJid) => {\n        const normalizedAuthor = jidNormalizedUser(authorJid);\n        if (!isPnUser(normalizedAuthor) && !isLidUser(normalizedAuthor)) {\n            throw new Boom('Could not resolve the status author to a PN or LID JID', { statusCode: 400 });\n        }\n        const preferLid = isLidUser(normalizedAuthor);",
    to: "    const statusReactionAudience = async (authorJid) => {\n        let normalizedAuthor = jidNormalizedUser(authorJid);\n        if (!isPnUser(normalizedAuthor) && !isLidUser(normalizedAuthor)) {\n            throw new Boom('Could not resolve the status author to a PN or LID JID', { statusCode: 400 });\n        }\n        if (isPnUser(normalizedAuthor)) {\n            try {\n                const mappedLid = await lidMapping?.getLIDForPN?.(normalizedAuthor);\n                if (typeof mappedLid === 'string' && isLidUser(jidNormalizedUser(mappedLid))) {\n                    normalizedAuthor = jidNormalizedUser(mappedLid);\n                }\n            }\n            catch {\n                // Keep the PN audience when the LID mapping is unavailable.\n            }\n        }\n        const preferLid = isLidUser(normalizedAuthor);"
  },
  {
    id: 'status-reaction-omit-addressing-mode',
    file: 'lib/Socket/status-actions.js',
    from: "        const { statusJidList, addressingMode } = statusReactionAudience(authorJid);\n        const { additionalAttributes, ...restOptions } = options;\n        return socket.sendMessage(STATUS_JID, {\n            react: { text: assertReactionText(emoji), key }\n        }, {\n            ...restOptions,\n            statusJidList,\n            ...(addressingMode\n                ? { additionalAttributes: { ...(additionalAttributes || {}), addressing_mode: addressingMode } }\n                : additionalAttributes\n                    ? { additionalAttributes }\n                    : {})\n        });",
    to: "        const { statusJidList } = await statusReactionAudience(authorJid);\n        const { additionalAttributes, ...restOptions } = options;\n        return socket.sendMessage(STATUS_JID, {\n            react: { text: assertReactionText(emoji), key }\n        }, {\n            ...restOptions,\n            statusJidList,\n            ...(additionalAttributes ? { additionalAttributes } : {})\n        });"
  },
  {
    id: 'status-reaction-empty-skmsg-attrs',
    file: 'lib/Socket/messages-send.js',
    from: "                reportingMessage = undefined;\n                binaryNodeContent.push({\n                    tag: 'enc',\n                    attrs: { v: '2', type: 'skmsg', ...extraAttrs }\n                });\n            }\n            else if (isGroupOrStatus && !isRetryResend) {",
    to: "                reportingMessage = undefined;\n                binaryNodeContent.push({\n                    tag: 'enc',\n                    attrs: { v: '2', type: 'skmsg' }\n                });\n            }\n            else if (isGroupOrStatus && !isRetryResend) {"
  },
  {
    id: 'mex-newsletter-framed-response',
    file: 'lib/Socket/mex.js',
    from: "        const data = JSON.parse(child.content.toString());",
    to: "        const raw = Buffer.isBuffer(child.content) || child.content instanceof Uint8Array\n            ? Buffer.from(child.content).toString('utf8')\n            : String(child.content);\n        let data;\n        try {\n            data = JSON.parse(raw);\n        }\n        catch (error) {\n            // WhatsApp may prepend a binary framing byte to an otherwise valid JSON payload.\n            const jsonStart = raw.indexOf('{');\n            if (jsonStart >= 0) {\n                try {\n                    data = JSON.parse(raw.slice(jsonStart));\n                }\n                catch {\n                    // Fall through to the newsletter JID compatibility path below.\n                }\n            }\n            if (!data && dataPath === 'xwa2_newsletter') {\n                const newsletterJid = raw.match(/\\b(?:\\d{10,}|[A-Za-z0-9_-]+)@newsletter\\b/)?.[0]\n                    || raw.match(/\\b120\\d{10,}\\b/)?.[0];\n                if (newsletterJid) {\n                    return { id: newsletterJid.includes('@') ? newsletterJid : `${newsletterJid}@newsletter` };\n                }\n            }\n            if (!data) {\n                throw error;\n            }\n        }"
  },
  {
    id: 'rich-standard-relay-uses-edit-helper',
    file: 'lib/Socket/messages-send.js',
    from: "        await relayMessage(jid, fullMsg.message, {\n            messageId: fullMsg.key.id,\n            useCachedGroupMetadata: options.useCachedGroupMetadata,\n            statusJidList: options.statusJidList\n        });",
    to: "        await relayRichMessage(jid, fullMsg, options);",
    all: true
  },
  {
    id: 'rich-label-uses-edit-relay',
    file: 'lib/Socket/messages-send.js',
    from: "            const message = buildRichLabelMessage(content);\n            await relayMessage(jid, message, options);\n            return message;",
    to: "            const fullMsg = await generateWAMessageFromContent(jid, buildRichLabelMessage(content), {\n                logger,\n                userJid: authState.creds.me?.id,\n                messageId: options.messageId || generateMessageIDV2(authState.creds.me?.id || jid),\n                ...options\n            });\n            await relayRichMessage(jid, fullMsg, options);\n            return fullMsg.message;"
  }
];

function occurrences(source, needle) {
  return source.split(needle).length - 1;
}

function apply(rootDir = root) {
  const applied = [];
  const unknown = [];

  for (const patch of patches) {
    const target = path.join(rootDir, patch.file);
    if (!fs.existsSync(target)) continue;

    const source = fs.readFileSync(target, 'utf8');
    const found = occurrences(source, patch.from);

    if (found === 0) {
      if (!source.includes(patch.to)) unknown.push(patch.id);
      continue;
    }
    if (!patch.all && found > 1) {
      unknown.push(patch.id);
      continue;
    }

    fs.writeFileSync(target, patch.all ? source.replaceAll(patch.from, patch.to) : source.replace(patch.from, patch.to));
    applied.push(patch.id);
  }

  return { applied, unknown };
}

module.exports = { patches, apply };

if (require.main === module) {
  if (!fs.existsSync(root)) process.exit(0);
  const { applied, unknown } = apply();
  if (applied.length) console.log(`[plogme] Applied compatibility fixes: ${applied.join(', ')}.`);
  if (unknown.length) console.warn(`[plogme] Patch did not recognize the installed source for: ${unknown.join(', ')}.`);
}
