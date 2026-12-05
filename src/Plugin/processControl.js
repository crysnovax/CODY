'use strict';
const fs = require('fs');
const path = require('path');

function supervisorState(name = process.env.CDLOG_NAME || 'cody') {
    const file = path.join(process.cwd(), '.cdlog', `${name}.json`);
    try {
        const state = JSON.parse(fs.readFileSync(file, 'utf8'));
        const supervisorPid = Number(state?.supervisorPid);
        if (!Number.isSafeInteger(supervisorPid) || supervisorPid <= 0) return null;
        return { ...state, supervisorPid };
    } catch { return null; }
}

function requestRestart(reason = 'manual', delayMs = 0) {
    const restart = () => {
        const state = supervisorState();
        // A cdlog child is directly parented by its supervisor. Requiring the
        // PID in the state file to match our parent prevents a stale or
        // replaced .cdlog file from signaling an unrelated process.
        if (state?.supervisorPid === process.ppid && state.supervisorPid !== process.pid) {
            try {
                process.kill(state.supervisorPid, 'SIGHUP');
                console.log(`[CDLOG] requested supervised restart: ${reason}`);
                return true;
            } catch (error) {
                console.warn('[CDLOG] supervisor restart failed:', error.message);
            }
        }
        // Local/legacy launches are still supported; cdloger will restart a
        // child that exits, while a direct node launch simply terminates.
        process.exit(0);
        return false;
    };
    if (delayMs > 0) {
        const timer = setTimeout(restart, delayMs);
        timer.unref?.();
        return timer;
    }
    return restart();
}

module.exports = { requestRestart, supervisorState };
