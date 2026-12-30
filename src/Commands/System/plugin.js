const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { registerCommand } = require('../../../src/Plugin/crysCmd');

// Plugins live inside the Commands tree so the normal command loader loads
// them on every boot. They are not loaded from the old root /plugins folder.
const PLUGINS_DIR = path.join(__dirname, '../../Commands/Plugins');
const LEGACY_PLUGINS_DIR = path.join(__dirname, '../../../plugins');
const PLUGINS_DB = path.join(__dirname, '../../../database/plugins.json');

// Ensure directories exist
if (!fs.existsSync(PLUGINS_DIR)) fs.mkdirSync(PLUGINS_DIR, { recursive: true });
if (!fs.existsSync(path.dirname(PLUGINS_DB))) fs.mkdirSync(path.dirname(PLUGINS_DB), { recursive: true });

let pluginsDB = {};
if (fs.existsSync(PLUGINS_DB)) {
    try { pluginsDB = JSON.parse(fs.readFileSync(PLUGINS_DB, 'utf8')); } catch { pluginsDB = {}; }
}

const savePluginsDB = () => {
    fs.writeFileSync(PLUGINS_DB, JSON.stringify(pluginsDB, null, 2));
};

const stripCodeFences = (text) => {
    const raw = String(text || '').trim();
    const fence = raw.match(/```(?:js|javascript|node)?\s*([\s\S]*?)```/i);
    return (fence ? fence[1] : raw).trim();
};

const parsePluginMeta = (code) => {
    const name = code.match(/(?:^|[^\w$])name\s*[:=]\s*['"`]([^'"`]+)['"`]/m)?.[1]?.trim();
    const category = code.match(/(?:^|[^\w$])category\s*[:=]\s*['"`]([^'"`]+)['"`]/m)?.[1]?.trim();
    const hasExecute = /execute\s*[:=]/.test(code);
    return { name, category, hasExecute };
};

const looksLikePluginCode = (text) => {
    const code = stripCodeFences(text);
    if (code.length < 30) return false;
    if (!/(?:module\.exports|exports\.)/.test(code)) return false;
    const meta = parsePluginMeta(code);
    // Obfuscated plugins may not expose `execute` statically. Accept them
    // when a command name is visible; the command shape is checked at load.
    return Boolean(meta.name);
};

const fetchUrl = (url, redirects = 0) => {
    return new Promise((resolve, reject) => {
        if (redirects > 5) return reject(new Error('Too many redirects'));
        const client = url.startsWith('https') ? https : http;
        const request = client.get(url, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                const next = new URL(res.headers.location, url).toString();
                res.resume();
                return fetchUrl(next, redirects + 1).then(resolve).catch(reject);
            }
            if (res.statusCode < 200 || res.statusCode >= 300) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode}`));
            }
            let data = '';
            res.setEncoding('utf8');
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(data));
        });
        request.on('error', reject);
        request.setTimeout(20000, () => {
            request.destroy(new Error('Request timed out'));
        });
    });
};

const extractUrls = (text) => {
    const urlRegex = /https?:\/\/[^\s]+/g;
    return text.match(urlRegex) || [];
};

const safeFileName = (name) => {
    const cleaned = String(name || 'plugin').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    return cleaned || 'plugin';
};

const installSource = async ({ code, key, url, source }) => {
    const cleanCode = stripCodeFences(code);
    if (!cleanCode || cleanCode.length < 30) {
        return { success: false, error: 'Plugin code is empty or too short' };
    }
    const meta = parsePluginMeta(cleanCode);
    if (!meta.name) {
        return { success: false, error: 'No command name found in plugin' };
    }

    const dbKey = url || key || `code:${crypto.createHash('sha256').update(cleanCode).digest('hex').slice(0, 16)}`;
    if (pluginsDB[dbKey]) {
        return { success: false, error: `Already installed: ${pluginsDB[dbKey].name}` };
    }

    const cmdName = meta.name;
    const category = meta.category || 'Plugins';
    const fileName = `${safeFileName(cmdName)}_${Date.now().toString(36)}.js`;
    const filePath = path.join(PLUGINS_DIR, fileName);
    fs.writeFileSync(filePath, cleanCode);

    try {
        delete require.cache[require.resolve(filePath)];
        const loaded = require(filePath);
        const commands = Array.isArray(loaded) ? loaded : [loaded];
        const valid = commands.filter(cmd => cmd && typeof cmd === 'object' && cmd.name && typeof cmd.execute === 'function');
        if (!valid.length) throw new Error('Plugin does not export a command with name and execute()');
        for (const cmd of valid) {
            cmd.category = 'Plugins';
            registerCommand(cmd);
        }
        console.log(`[PLUGIN] Registered: ${cmdName}`);
    } catch (e) {
        try { fs.unlinkSync(filePath); } catch {}
        console.error('[PLUGIN] Register error:', e.message);
        return { success: false, error: `Load failed: ${e.message}` };
    }

    pluginsDB[dbKey] = {
        name: cmdName,
        category,
        file: fileName,
        installedAt: Date.now(),
        source: source || (url ? 'url' : 'code'),
        ...(url ? { url } : {})
    };
    savePluginsDB();

    return { success: true, name: cmdName, category, file: fileName };
};

const installPlugin = async (url) => {
    try {
        if (!/^https?:\/\//i.test(url)) {
            return { success: false, error: 'Invalid URL' };
        }
        if (pluginsDB[url]) {
            return { success: false, error: `Already installed: ${pluginsDB[url].name}` };
        }
        const code = await fetchUrl(url);
        if (!code || code.length < 50) {
            return { success: false, error: 'Empty or invalid response' };
        }
        return await installSource({ code, url, source: 'url' });
    } catch (err) {
        return { success: false, error: err.message };
    }
};

const installPluginCode = async (text) => {
    try {
        const code = stripCodeFences(text);
        if (!looksLikePluginCode(code)) {
            return { success: false, error: 'Replied text does not look like plugin code' };
        }
        const key = `code:${crypto.createHash('sha256').update(code).digest('hex').slice(0, 16)}`;
        return await installSource({ code, key, source: 'code' });
    } catch (err) {
        return { success: false, error: err.message };
    }
};

// One-time move from the old root /plugins folder into Commands/Plugins.
const migrateLegacyPlugins = () => {
    if (!fs.existsSync(LEGACY_PLUGINS_DIR)) return;
    let changed = false;
    try {
        const files = fs.readdirSync(LEGACY_PLUGINS_DIR).filter(file => file.endsWith('.js'));
        for (const file of files) {
            const from = path.join(LEGACY_PLUGINS_DIR, file);
            const to = path.join(PLUGINS_DIR, file);
            try {
                if (!fs.existsSync(to)) fs.renameSync(from, to);
                else fs.unlinkSync(from);
                changed = true;
                const known = Object.values(pluginsDB).some(info => info && info.file === file && !info.uninstalled);
                if (!known) {
                    const code = fs.readFileSync(to, 'utf8');
                    const meta = parsePluginMeta(code);
                    if (meta.name) {
                        pluginsDB[`migrated:${file}`] = {
                            name: meta.name,
                            category: meta.category || 'Plugins',
                            file,
                            installedAt: fs.statSync(to).mtimeMs || Date.now(),
                            source: 'migrated'
                        };
                    }
                }
            } catch (e) {
                console.error('[PLUGIN MIGRATE]', file, e.message);
            }
        }
        try { fs.rmdirSync(LEGACY_PLUGINS_DIR); } catch {}
    } catch (e) {
        console.error('[PLUGIN MIGRATE]', e.message);
    }
    if (changed) savePluginsDB();
};

migrateLegacyPlugins();

const helpText = () =>
    `╭─❍ *PLUGIN INSTALLER*\n│\n` +
    `│ ⚉ Usage:\n` +
    `│   .plugin <url>\n` +
    `│   .plugin (reply to URL list)\n` +
    `│   .plugin (reply to plugin code)\n│\n` +
    `│ 𓄄 Example:\n` +
    `│   .plugin https://cdn.example.com/plugin.txt\n` +
    `│   (reply to the plugin code) → .plugin\n` +
    `╰──────────────────`;

module.exports = {
    name: 'plugin',
    alias: ['install', 'addplugin', 'getplugin'],
    desc: 'Install external plugins from URLs or replied plugin code',
    category: 'owner',
    ownerOnly: true,
    usage: '.plugin <url>\n.plugin (reply to plugin code or URL list)',
    reactions: {
        start: '📦',
        success: '✨'
    },

    execute: async (sock, m, { args = [], reply }) => {
        let urls = [];
        let codeText = '';

        // Quoted text may be a URL list or actual plugin code.
        const quotedMsg = m.message?.extendedTextMessage?.contextInfo?.quotedMessage
            || m.quoted?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const quotedText = quotedMsg?.conversation
            || quotedMsg?.extendedTextMessage?.text
            || quotedMsg?.text
            || m.quoted?.text
            || (typeof m.quoted === 'string' ? m.quoted : '');

        if (quotedText) {
            const quotedUrls = extractUrls(quotedText);
            if (quotedUrls.length) urls.push(...quotedUrls);
            else if (looksLikePluginCode(quotedText)) codeText = stripCodeFences(quotedText);
        }

        // Direct arguments can also contain URLs or raw plugin code.
        if (args.length > 0) {
            const argText = args.join(' ');
            const argUrls = extractUrls(argText);
            if (argUrls.length) urls.push(...argUrls);
            else if (!codeText && looksLikePluginCode(argText)) codeText = stripCodeFences(argText);
        }

        urls = [...new Set(urls)];

        if (urls.length === 0 && !codeText) {
            return reply(helpText());
        }

        const results = [];
        for (const url of urls) {
            const result = await installPlugin(url);
            results.push({ url, ...result });
        }
        if (codeText) {
            const result = await installPluginCode(codeText);
            results.push({ url: 'replied code', ...result });
        }

        const success = results.filter(r => r.success);
        const failed = results.filter(r => !r.success);

        let msg = `╭─❍ *PLUGIN RESULTS*\n│\n`;
        msg += `│ ✓ Installed: ${success.length}\n`;
        msg += `│ ✘ Failed: ${failed.length}\n│\n`;

        if (success.length > 0) {
            msg += `│ *Successful:*\n`;
            success.forEach(s => {
                msg += `│  ▸ ${s.name} (${s.category})\n`;
            });
            msg += `│\n`;
        }

        if (failed.length > 0) {
            msg += `│ *Failed:*\n`;
            failed.forEach(f => {
                const shortUrl = String(f.url).split('/').pop()?.slice(0, 30) || f.url;
                msg += `│  ▸ ${shortUrl}: ${f.error}\n`;
            });
            msg += `│\n`;
        }

        msg += `│ ⚉ Saved in Commands/Plugins\n│ ⚉ Use .plugins to list all\n╰──────────────────`;

        return reply(msg);
    },

    PLUGINS_DIR,
    LEGACY_PLUGINS_DIR,
    pluginsDB,
    savePluginsDB,
    installPlugin,
    installPluginCode,
    installSource,
    parsePluginMeta,
    looksLikePluginCode,
    stripCodeFences,
    migrateLegacyPlugins,
};
