const fs = require('fs');
const path = require('path');
const axios = require('axios');
const AdmZip = require('adm-zip');
const { execSync } = require('child_process');

const CONFIG = {
    repo: 'crysnovax/CODY',
    branch: 'main',
    backupDir: './.update_backup',
    tempDir: './.update_temp',
    requestTimeout: 30000
};

async function getBranchCommit() {
    const url = `https://api.github.com/repos/${CONFIG.repo}/commits/${CONFIG.branch}`;
    const response = await axios.get(url, {
        timeout: CONFIG.requestTimeout,
        headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'CODY-Updater'
        }
    });
    const sha = response.data?.sha;
    if (!/^[a-f0-9]{40}$/i.test(String(sha || ''))) {
        throw new Error('GitHub did not return a valid commit SHA.');
    }
    return { sha, message: String(response.data?.commit?.message || 'No commit description provided.').trim() };
}

function buildArchiveUrl(sha) {
    return `https://github.com/${CONFIG.repo}/archive/${sha}.zip`;
}

function buildArchiveRoot(sha) {
    return `${CONFIG.repo.split('/')[1]}-${sha}`;
}

function buildAppliedCommitMessage(commit) {
    const description = String(commit?.message || 'No commit description provided.').trim().slice(0, 800);
    return `♲ *Update applied*\nCommit: \`${String(commit?.sha || '').slice(0, 12)}\`\n\n${description}`;
}

const PROTECTED_PATHS = [
    'sessions',
    'database',
    'node_modules',
    'vendor',
    '.env',
    'auth_info_baileys',
    'creds.json',
    'src/Commands/Plugins',
    'src/Commands/Plugins/',
    'Commands/Plugins',
    'plugins'
];

const safeFs = {
    mkdir: dir => { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); },
    remove: p => { if (!fs.existsSync(p)) return; const stat = fs.statSync(p); stat.isDirectory() ? fs.rmSync(p, { recursive: true, force: true }) : fs.unlinkSync(p); },
    copy: (src, dest) => {
        if (!fs.existsSync(src)) return;
        const stat = fs.statSync(src);
        if (stat.isDirectory()) {
            if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
            for (const item of fs.readdirSync(src)) {
                const srcPath = path.join(src, item);
                const destPath = path.join(dest, item);
                if (PROTECTED_PATHS.some(p => srcPath.includes(p))) continue;
                safeFs.copy(srcPath, destPath);
            }
        } else {
            fs.copyFileSync(src, dest);
        }
    }
};

function cleanupUntracked(folder, repoFilesSet) {
    for (const item of fs.readdirSync(folder)) {
        const fullPath = path.join(folder, item);
        const relative = path.relative('.', fullPath).replace(/\\/g, '/');
        if (PROTECTED_PATHS.some(p => relative.startsWith(p))) continue;
        if (!repoFilesSet.has(relative)) {
            safeFs.remove(fullPath);
        } else if (fs.statSync(fullPath).isDirectory()) {
            cleanupUntracked(fullPath, repoFilesSet);
        }
    }
}

function progressMessage(percent, state = 'LIVE', phase = 'Please wait...') {
    const value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    const filled = Math.round(value / 10);
    const bar = '▓'.repeat(filled) + '░'.repeat(10 - filled);
    return `*CODY AI ⚉ • ${state}*\n\n[${bar}] ${value}%\n${phase}`;
}

module.exports = {
    name: 'update',
    alias: ['upgrade', 'upd'],
    category: 'Owner',
    ownerOnly: true,
    desc: 'Premium auto-updater with live progress bar',
    usage: `${prefix}update`,

    execute: async (sock, m, { reply }) => {
        // Start with the designed status card, then edit this same message as
        // each real update milestone completes (no timer-driven fake progress).
        const msg = await sock.sendMessage(m.chat, {
            text: progressMessage(10, 'Online', '♲ Updating...')
        });
        const key = msg.key;

        const edit = async (percent, phase = 'Please wait...') => {
            await sock.sendMessage(m.chat, {
                text: progressMessage(percent, 'LIVE', phase),
                edit: key
            });
        };

        try {
            // Backup
            safeFs.remove(CONFIG.backupDir);
            safeFs.mkdir(CONFIG.backupDir);
            for (const file of PROTECTED_PATHS) {
                if (fs.existsSync(file)) safeFs.copy(file, path.join(CONFIG.backupDir, file));
            }
            await edit(30);

            // Resolve main once, then apply the immutable archive for that exact commit.
            const commit = await getBranchCommit();
            const zipUrl = buildArchiveUrl(commit.sha);
            const zipRes = await axios.get(zipUrl, { responseType: 'arraybuffer', timeout: CONFIG.requestTimeout });
            safeFs.remove(CONFIG.tempDir);
            safeFs.mkdir(CONFIG.tempDir);
            fs.writeFileSync(path.join(CONFIG.tempDir, 'update.zip'), zipRes.data);
            await edit(60);

            // Extract
            const zip = new AdmZip(path.join(CONFIG.tempDir, 'update.zip'));
            zip.extractAllTo(CONFIG.tempDir, true);
            await edit(90);

            // Copy
            const extractedFolder = path.join(CONFIG.tempDir, buildArchiveRoot(commit.sha));
            safeFs.copy(extractedFolder, './');
            // Install any new/changed npm dependencies introduced by the update.
            await edit(95, 'Installing dependencies...');
            try {
                execSync('npm install --no-audit --no-fund', { cwd: process.cwd(), stdio: 'pipe', timeout: 300000 });
            } catch (installErr) {
                console.error('[UPDATE] Dependency install failed:', installErr.message);
            }
            // Cleanup
            const repoFiles = new Set();
            function scanRepo(dir, base = '') {
                for (const f of fs.readdirSync(dir)) {
                    const fp = path.join(dir, f);
                    const rp = path.join(base, f).replace(/\\/g, '/');
                    repoFiles.add(rp);
                    if (fs.statSync(fp).isDirectory()) scanRepo(fp, rp);
                }
            }
            scanRepo(extractedFolder);
            cleanupUntracked('.', repoFiles);
            safeFs.remove(CONFIG.tempDir);
            await edit(100, `Done —\n${buildAppliedCommitMessage(commit)}`);

            // Restart — carry the uptime over so updates don't reset it (@crysnovax—FIX06-08-26)
            try { require('../../Plugin/uptime').markRestart(); } catch (e) {}
            require('../../Plugin/processControl').requestRestart('update', 1000);

        } catch (err) {
            console.error('[UPDATE ERROR]', err);
            await sock.sendMessage(m.chat, {
                text: progressMessage(0, 'LIVE', 'Update failed — please try again.'),
                edit: key
            });
            for (const file of PROTECTED_PATHS) {
                const bp = path.join(CONFIG.backupDir, file);
                if (fs.existsSync(bp)) safeFs.copy(bp, file);
            }
        }
    },
    config: CONFIG,
    helpers: { getBranchCommit, buildArchiveUrl, buildArchiveRoot, buildAppliedCommitMessage }
};
