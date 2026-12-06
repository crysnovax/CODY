'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(process.cwd(), 'database');
const STATE_FILE = path.join(DATA_DIR, 'plogme_brain.json');

function readState() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } }
function writeState(value) { fs.mkdirSync(DATA_DIR, { recursive: true }); const temp = `${STATE_FILE}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(temp, STATE_FILE); try { fs.chmodSync(STATE_FILE, 0o600); } catch {} }
function deploymentId() { const state = readState(); if (state.deploymentId) return state.deploymentId; const id = `panel-${crypto.randomBytes(18).toString('base64url')}`; writeState({ ...state, deploymentId: id }); return id; }
function brainUrl() { return String(process.env.CODY_BRAIN_URL || '').trim().replace(/\/$/, ''); }
function configured() { return Boolean(brainUrl()); }

class CodyBrainClient {
    constructor() { this.registration = null; this.registrationPromise = null; }
    async register() {
        if (!configured()) return null;
        if (this.registration?.panelToken) return this.registration;
        if (this.registrationPromise) return this.registrationPromise;
        const saved = readState();
        if (saved.panelToken) { this.registration = saved; return saved; }
        const bootstrap = String(process.env.CODY_BRAIN_REGISTRATION_SECRET || '').trim();
        if (!bootstrap) throw new Error('CODY_BRAIN_REGISTRATION_SECRET is required for automatic Cody Brain panel registration.');
        this.registrationPromise = (async () => {
            const response = await fetch(`${brainUrl()}/v1/panels/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cody-registration-secret': bootstrap }, body: JSON.stringify({ deploymentId: deploymentId(), label: process.env.CODY_PANEL_LABEL || '' }) });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.result?.panelToken) throw new Error(data.error || `Cody Brain registration failed (${response.status}).`);
            const next = { ...readState(), deploymentId: data.result.deploymentId, panelToken: data.result.panelToken, registeredAt: data.result.createdAt || new Date().toISOString() };
            writeState(next); this.registration = next; return next;
        })().finally(() => { this.registrationPromise = null; });
        return this.registrationPromise;
    }
    async request(action, payload = {}, options = {}) {
        if (!configured()) return null;
        const registration = await this.register();
        const headers = { 'content-type': 'application/json', authorization: `Bearer ${registration.panelToken}` };
        if (options.approved === true) headers['x-cody-approval'] = 'approved';
        const response = await fetch(`${brainUrl()}/v1/github`, { method: 'POST', headers, body: JSON.stringify({ action, ...payload, approved: options.approved === true }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) throw new Error(data.error || `Cody Brain request failed (${response.status}).`);
        return data.result;
    }
}

module.exports = { CodyBrainClient, brainUrl, configured, deploymentId, STATE_FILE };
