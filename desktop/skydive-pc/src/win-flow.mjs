// dsh-skydive fork — generic Windows flow engine for MOSS-Live.
// Reuses the upstream closed command grammar (commands.js) and replaces the
// crashing DSH Windows CUA transport with a caller-provided fast helper.
//
// Plan lines are either upstream commands (find / invoke / click / type / paste /
// key / wait / expect / scroll / activate / show / done / refresh) or fork
// extensions: window <title-substring>, open <target> [| args], focus [<title>].
// Extension: the helper exposes UIA snapshots and input actions; no app names
// are hard-coded here.

import { setTimeout as delay } from 'node:timers/promises';
import { command, isEnd } from './commands.js';

const KEY_TOKEN = {
  enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', space: ' ',
  esc: '{ESC}', escape: '{ESC}', backspace: '{BACKSPACE}',
  delete: '{DELETE}', forwarddelete: '{DELETE}',
  up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}',
  home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
};
const SPECIAL_CHAR = { '+': '{+}', '^': '{^}', '%': '{%}', '~': '{~}', '(': '{(}', ')': '{)}', '{': '{{}', '}': '{}}' };

function toSendKeys(step) {
  let prefix = '';
  for (const m of step.mods || []) {
    if (m === 'control' || m === 'command' || m === 'cmd' || m === 'ctrl') prefix += '^';
    else if (m === 'alt' || m === 'option') prefix += '%';
    else if (m === 'shift') prefix += '+';
    else throw new Error('UNSUPPORTED_MODIFIER:' + m);
  }
  const key = step.key;
  let token = KEY_TOKEN[key];
  if (!token) {
    if (/^f(?:[1-9]|1[0-9]|20)$/.test(key)) token = '{' + key.toUpperCase() + '}';
    else if (key.length === 1) token = SPECIAL_CHAR[key] || key;
    else throw new Error('UNSUPPORTED_KEY:' + key);
  }
  return prefix + token;
}

function lower(v) { return String(v == null ? '' : v).toLowerCase(); }

async function waitCancelable(ms, shouldStop) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (shouldStop()) throw new Error('STOPPED_BY_USER');
    await delay(Math.min(40, deadline - Date.now()));
  }
  if (shouldStop()) throw new Error('STOPPED_BY_USER');
}

function findElement(elements, text) {
  const q = lower(text);
  let partial = null;
  for (const e of elements || []) {
    if (!e || e.enabled === false) continue;
    const name = lower(e.name);
    const id = lower(e.id);
    if (name === q || id === q) return e;
    if (!partial && (name.includes(q) || id.includes(q))) partial = e;
  }
  return partial;
}

export function createWinFlow({ runAction, getScreenInfo, boundary, changes, log = () => {} }) {
  if (typeof runAction !== 'function') throw new Error('runAction is required');
  if (typeof getScreenInfo !== 'function') throw new Error('getScreenInfo is required');

  async function snapshot(windowTitle, max = 80) {
    const r = await runAction({ Action: 'snapshot', WindowTitle: windowTitle || '', Max: max }, 8000);
    if (!r || !r.ok) {
      const err = new Error((r && r.error) || 'SNAPSHOT_FAILED');
      err.code = err.message;
      throw err;
    }
    return {
      window: r.window || '',
      foreground: r.foreground || '',
      window_x: Number(r.window_x) || 0,
      window_y: Number(r.window_y) || 0,
      window_width: Number(r.window_width) || 0,
      window_height: Number(r.window_height) || 0,
      elements: Array.isArray(r.elements) ? r.elements : [],
    };
  }

  async function focusWindow(windowTitle, shouldStop = () => false) {
    if (!windowTitle) return { ok: true, skipped: true };
    const r = await runAction({ Action: 'focuswindow', WindowTitle: windowTitle }, 6000);
    if (shouldStop()) throw Error('STOPPED_BY_USER');
    if (!r || r.ok !== true) {
      const err = new Error((r && r.error) || 'FOCUS_FAILED');
      err.code = err.message;
      throw err;
    }
    return r;
  }

  async function clickElement(windowTitle, el, shouldStop) {
    if (shouldStop()) throw Error('STOPPED_BY_USER');
    let r;
    if (el.id) r = await runAction({ Action: 'click', WindowTitle: windowTitle || '', AutomationId: el.id }, 6000);
    else if (el.name) r = await runAction({ Action: 'click', WindowTitle: windowTitle || '', Name: el.name }, 6000);
    else throw new Error('ELEMENT_HAS_NO_NAME_OR_ID');
    if (r && r.ok && r.method === 'mouse') {
      // helper already moved/clicked at the element center
    }
    if (!r || !r.ok) {
      if (shouldStop()) throw Error('STOPPED_BY_USER');
      // Fallback: click the element bounds center from the snapshot.
      const x = Math.round(Number(el.x) + Number(el.w) / 2);
      const y = Math.round(Number(el.y) + Number(el.h) / 2);
      if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0) {
        const s = await runAction({ Action: 'clickxy', X: x, Y: y, Button: 'left', Count: 1 }, 5000);
        if (s && s.ok) { return s; }
      }
      const err = new Error((r && r.error) || 'CONTROL_NOT_FOUND');
      err.code = err.message;
      throw err;
    }
    return r;
  }

  async function clickLabel(windowTitle, text, shouldStop = () => false) {
    const snap = await snapshot(windowTitle, 80);
    const el = findElement(snap.elements, text);
    if (!el) throw Object.assign(new Error('CONTROL_NOT_FOUND'), { code: 'CONTROL_NOT_FOUND' });
    const r = await clickElement(windowTitle, el, shouldStop);
    return { element: { index: el.index, type: el.type, name: el.name || '', id: el.id || '' }, result: r };
  }

  async function clickId(windowTitle, id, shouldStop) {
    const snap = await snapshot(windowTitle, 80);
    let el = null;
    if (/^\d+$/.test(String(id))) el = snap.elements.find((e) => String(e.index) === String(Number(id)));
    if (!el) el = snap.elements.find((e) => String(e.id) === String(id));
    if (!el) throw Object.assign(new Error('ELEMENT_NOT_FOUND'), { code: 'ELEMENT_NOT_FOUND' });
    const r = await clickElement(windowTitle, el, shouldStop);
    return { element: { index: el.index, type: el.type, name: el.name || '', id: el.id || '' }, result: r };
  }

  async function snapshotHas(windowTitle, text) {
    const snap = await snapshot(windowTitle, 80);
    const checkbox = /^(.*?)\s*=\s*([01])$/.exec(String(text).trim());
    if (checkbox) {
      const label = lower(checkbox[1].trim());
      const expected = checkbox[2] === '1';
      return snap.elements.some((element) =>
        lower(element.name) === label && typeof element.checked === 'boolean' && element.checked === expected,
      );
    }
    const q = lower(text);
    return snap.elements.some((e) => lower(e.name).includes(q) || lower(e.id).includes(q) || lower(e.value).includes(q));
  }

  async function expectText(windowTitle, text, timeoutMs = 5000, shouldStop = () => false) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (shouldStop()) throw new Error('STOPPED_BY_USER');
      const revision = changes?.state.revision;
      try {
        if (text == null) {
          const r = await runAction({ Action: 'listwindows' }, 3000);
          if (r.windows?.some(w => lower(w.title).includes(lower(windowTitle)))) return true;
        } else if (await snapshotHas(windowTitle, text)) return true;
      } catch (error) {
        if (error.code !== 'NO_WINDOW') throw error;
      }
      if (Date.now() >= deadline) return false;
      if (changes?.state.ready) await changes.waitChange(revision, Math.min(250, deadline - Date.now()));
      else await waitCancelable(250, shouldStop);
    }
  }

  async function execute(plan, initialWindow = '', shouldStop = () => false) {
    const trace = [];
    let target = String(initialWindow || '').trim();
    let finalUi = null;
    let failed = false;
    let ended = false;

    try {
      if (typeof plan !== 'string' || plan.length > 16384) throw new Error('INVALID_PLAN_LENGTH');
      const lines = plan.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!lines.length || lines.length > 32) throw new Error('EXPECTED_1_TO_32_COMMANDS');

      for (let i = 0; i < lines.length; i++) {
        if (boundary) await boundary(lines, i);
        const line = lines[i];
        const lineNo = i + 1;
        let step = null;
        let ext = null;
        let m;
        if ((m = /^mark (\d{1,3}) (\d{1,3})$/.exec(line))) ext = { op: 'mark', x: Number(m[1]), y: Number(m[2]) };
        else if (/^focus$/i.test(line)) ext = { op: 'focus', title: target };
        else if ((m = /^ready\s+(.+)$/i.exec(line))) ext = { op: 'ready', title: m[1].trim() };
        else if ((m = /^window\s+(.+)$/i.exec(line))) ext = { op: 'window', title: m[1].trim() };
        else if ((m = /^focus\s+(.+)$/i.exec(line))) ext = { op: 'focus', title: m[1].trim() };
        else if ((m = /^open\s+(.+)$/i.exec(line))) {
          const raw = m[1];
          const idx = raw.indexOf('|');
          ext = { op: 'open', target: (idx >= 0 ? raw.slice(0, idx) : raw).trim(), args: idx >= 0 ? raw.slice(idx + 1).trim() : '' };
        } else step = command(line);

        const rec = { line: lineNo, op: ext ? ext.op : step.op };
        try {
          if (typeof shouldStop === 'function' && shouldStop()) throw new Error('STOPPED_BY_USER');
          if (ext) {
            if (ext.op === 'mark') {
              const screen = await getScreenInfo();
              if (!screen?.ok) throw Error('SCREEN_INFO_FAILED');
              if (shouldStop()) throw Error('STOPPED_BY_USER');
              const result = await runAction({ Action: 'mark',
                X: Math.round(screen.x + ext.x * (screen.width - 1) / 999),
                Y: Math.round(screen.y + ext.y * (screen.height - 1) / 999) });
              if (!result?.ok) throw Error(result?.error || 'MARK_FAILED');
              rec.ok = true;
            } else if (ext.op === 'ready') {
              target = ext.title;
              if (!await expectText(target, null, 8000, shouldStop)) throw Error('WINDOW_TIMEOUT');
              rec.ok = true;
            } else if (ext.op === 'window') {
              target = ext.title;
              rec.target = target;
              rec.ok = true;
            } else if (ext.op === 'focus') {
              if (ext.title) target = ext.title;
              await focusWindow(target, shouldStop);
              rec.target = target;
              rec.ok = true;
            } else if (ext.op === 'open') {
              if (!ext.target) throw new Error('EMPTY_OPEN_TARGET');
              const r = await runAction({ Action: 'openapp', Target: ext.target, AppArgs: ext.args || '' }, 10000);
              if (!r || !r.ok) throw new Error((r && r.error) || 'OPEN_FAILED');
              rec.target = ext.target;
              rec.ok = true;
            }
            if (shouldStop()) throw new Error('STOPPED_BY_USER');
            trace.push(rec);
            continue;
          }

          if (step.op === 'done' || step.op === 'refresh') {
            rec.ok = true;
            trace.push(rec);
            ended = true;
            break;
          } else if (step.op === 'find') {
            const out = await clickLabel(target, step.text, shouldStop);
            rec.ok = true;
            rec.element = out.element;
          } else if (step.op === 'invoke') {
            const out = await clickId(target, step.id, shouldStop);
            rec.ok = true;
            rec.element = out.element;
          } else if (step.op === 'click') {
            if (step.id !== undefined) {
              const out = await clickId(target, step.id, shouldStop);
              rec.ok = true;
              rec.element = out.element;
            } else {
              const screen = await getScreenInfo();
              if (!screen || !screen.ok) throw new Error((screen && screen.error) || 'SCREEN_INFO_FAILED');
              if (shouldStop()) throw Error('STOPPED_BY_USER');
              const sx = Math.round(screen.x + Number(step.x) * (screen.width - 1) / 999);
              const sy = Math.round(screen.y + Number(step.y) * (screen.height - 1) / 999);
              const r = await runAction({
                Action: 'clickxy', X: sx, Y: sy,
                Button: step.kind === 'right' ? 'right' : 'left',
                Count: step.kind === 'double' ? 2 : 1,
              }, 5000);
              if (!r || !r.ok) throw new Error((r && r.error) || 'CLICK_FAILED');
              rec.ok = true;
              rec.x = sx; rec.y = sy;
            }
          } else if (step.op === 'type' || step.op === 'paste') {
            if (target) await focusWindow(target, shouldStop);
            const r = await runAction({ Action: 'type', Text: step.text }, 8000);
            if (!r || !r.ok) throw new Error((r && r.error) || 'TYPE_FAILED');
            rec.ok = true;
            rec.length = String(step.text).length;
          } else if (step.op === 'key') {
            if (target) await focusWindow(target, shouldStop);
            const keys = toSendKeys(step);
            const r = await runAction({ Action: 'key', Keys: keys }, 6000);
            if (!r || !r.ok) throw new Error((r && r.error) || 'KEY_FAILED');
            rec.ok = true;
            rec.keys = keys;
          } else if (step.op === 'wait') {
            await waitCancelable(Math.min(5000, Math.max(1, Number(step.ms) || 1)), shouldStop);
            rec.ok = true;
          } else if (step.op === 'expect') {
            const ok = await expectText(target, step.text, 5000, shouldStop);
            rec.ok = ok;
            if (!ok) throw new Error('EXPECT_TIMEOUT');
            rec.text = step.text;
          } else if (step.op === 'scroll') {
            const screen = await getScreenInfo();
            if (!screen || !screen.ok) throw new Error((screen && screen.error) || 'SCREEN_INFO_FAILED');
            if (shouldStop()) throw Error('STOPPED_BY_USER');
            if (step.dx) throw Error('UNSUPPORTED_HORIZONTAL_SCROLL');
            const n = Math.max(1, Math.min(10, Math.abs(Number(step.dy)) || 1));
            const sign = (Number(step.dy) || 0) > 0 || (Number(step.dx) || 0) > 0 ? 1 : -1;
            const r = await runAction({
              Action: 'scrollxy',
              X: Math.round(screen.x + step.x * (screen.width - 1) / 999),
              Y: Math.round(screen.y + step.y * (screen.height - 1) / 999),
              Delta: sign * n,
            }, 6000);
            if (!r || !r.ok) throw new Error((r && r.error) || 'SCROLL_FAILED');
            rec.ok = true;
          } else if (step.op === 'activate' || step.op === 'show') {
            await focusWindow(target, shouldStop);
            rec.ok = true;
          } else {
            throw new Error('UNSUPPORTED_IN_WIN_FLOW:' + step.op);
          }
          if (shouldStop()) throw new Error('STOPPED_BY_USER');
          trace.push(rec);
        } catch (err) {
          rec.ok = false;
          rec.error = String(err && err.message || err);
          trace.push(rec);
          failed = true;
          break;
        }
      }
    } catch (err) {
      failed = true;
      trace.push({ line: 0, op: 'parse', ok: false, error: String(err && err.message || err) });
    }

    if (!shouldStop()) {
      try {
        finalUi = await snapshot(target, 80);
      } catch (err) {
        log('final snapshot failed: ' + (err && err.message || err));
      }
    }

    const last = trace.length ? trace[trace.length - 1] : null;
    return {
      ok: !failed,
      status: failed ? 'failed' : ended ? 'done' : 'completed',
      target,
      steps: trace,
      ...(failed ? { error: (last && last.error) || 'FLOW_FAILED' } : {}),
      ...(finalUi ? { ui: finalUi } : {}),
    };
  }

  return { execute, snapshot, clickLabel, expectText };
}
