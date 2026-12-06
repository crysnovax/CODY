'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const controlPath = require.resolve('../src/Plugin/processControl');

function withState(state, callback) {
    const originalCwd = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cody-process-control-'));
    fs.mkdirSync(path.join(root, '.cdlog'), { recursive: true });
    fs.writeFileSync(path.join(root, '.cdlog', 'cody.json'), JSON.stringify(state));
    process.chdir(root);
    try {
        return callback(root);
    } finally {
        process.chdir(originalCwd);
        fs.rmSync(root, { recursive: true, force: true });
    }
}

test('requestRestart signals the current cdlog parent', () => {
    const control = require(controlPath);
    const originalKill = process.kill;
    const originalExit = process.exit;
    const signals = [];
    let exited = false;
    process.kill = (pid, signal) => signals.push({ pid, signal });
    process.exit = () => { exited = true; };

    try {
        withState({ supervisorPid: process.ppid }, () => {
            assert.equal(control.requestRestart('test'), true);
        });
    } finally {
        process.kill = originalKill;
        process.exit = originalExit;
    }

    assert.deepEqual(signals, [{ pid: process.ppid, signal: 'SIGHUP' }]);
    assert.equal(exited, false);
});

test('requestRestart exits safely when state points at a different process', () => {
    const control = require(controlPath);
    const originalKill = process.kill;
    const originalExit = process.exit;
    const signals = [];
    let exited = false;
    process.kill = (pid, signal) => signals.push({ pid, signal });
    process.exit = () => { exited = true; };

    try {
        withState({ supervisorPid: process.ppid + 1 }, () => {
            assert.equal(control.requestRestart('stale-state'), false);
        });
    } finally {
        process.kill = originalKill;
        process.exit = originalExit;
    }

    assert.deepEqual(signals, []);
    assert.equal(exited, true);
});

test('supervisorState rejects malformed supervisor PIDs', () => {
    const control = require(controlPath);
    withState({ supervisorPid: 'not-a-pid' }, () => {
        assert.equal(control.supervisorState(), null);
    });
});
