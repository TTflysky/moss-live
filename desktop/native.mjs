import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

export function nativeWorker(binary, takeover, onApplication) {
  const state = { ready: false, input: false, uia: false, revision: 0 };
  const changes = new EventEmitter();
  const pending = new Map();
  let seq = 0;
  let child;
  function start() {
    if (!binary || !fs.existsSync(binary) || child) return;
    const proc = spawn(binary, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = proc;
    const close = () => {
      if (proc !== child) return;
      child = null;
      Object.assign(state, { ready: false, uia: false, input: false, pid: null, window: null, focusType: null });
      takeover('TAKEOVER_DISCONNECTED');
      if (proc.exitCode === null) proc.kill();
      for (const finish of pending.values()) finish({ ok: false, error: 'NATIVE_DISCONNECTED' });
    };
    proc.on('close', close);
    proc.on('error', close);
    proc.stdin.on('error', close);
    createInterface({ input: proc.stdout }).on('line', line => {
      if (child !== proc) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      switch (msg.kind) {
        case 'ready': state.ready = true; state.input = msg.input; break;
        case 'uia': state.uia = true; break;
        case 'takeover': takeover('USER_TAKEOVER'); break;
        case 'escape': takeover('DOUBLE_ESCAPE'); break;
        case 'application': onApplication?.(msg); break;
        case 'change':
          Object.assign(state, { pid: msg.pid, window: msg.window, focusType: msg.focusType, changedAt: Date.now() });
          state.revision++;
          changes.emit('change');
          break;
        default: pending.get(msg.id)?.(msg.result);
      }
    });
  }
  function waitChange(revision, ms) {
    if (revision !== state.revision) return Promise.resolve();
    return new Promise(resolve => {
      function finish() {
        clearTimeout(timer);
        changes.off('change', finish);
        resolve();
      }
      const timer = setTimeout(finish, ms);
      changes.once('change', finish);
    });
  }
  function request(args) {
    if (!state.ready) return Promise.resolve({ ok: false, error: 'NATIVE_OFFLINE' });
    const id = ++seq;
    return new Promise(resolve => {
      const proc = child;
      const timer = setTimeout(() => proc.kill(), 4000);
      pending.set(id, result => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(result);
      });
      proc.stdin.write(JSON.stringify({ ...args, id }) + '\n');
    });
  }
  start();
  const probe = setInterval(start, 5000);
  probe.unref();
  return { state, request, waitChange, close() { clearInterval(probe); child?.kill(); } };
}
