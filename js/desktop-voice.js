// Match only complete, unambiguous commands. Partial recognition is opt-in.
export function matchShortcut(raw, apps, workflows = []) {
  const text = String(raw).trim().replace(/[。！!，,]+$/, '').replace(/^(?:请|帮我)?(?:在)?(?:电脑上|电脑端|电脑)?[，, ]*/, '');
  const workflow = /^执行工作流[“「]?([^”」]{1,48})[”」]?$/.exec(text);
  if (workflow) return { name: 'desktop_flow', args: { workflow: workflow[1].trim(), background: true } };
  const open = /^打开\s*(?:电脑上的?)?(.+)$/.exec(text);
  if (open) {
    const matches = apps.filter(app => app.toLowerCase() === open[1].toLowerCase());
    if (matches.length === 1) return { name: 'desktop_open', args: { target: matches[0], indexed: true }, early: true };
  }
  if (/^向[上下]滚动(?:[1-9]行)?$/.test(text)) return { name: 'desktop_quick', args: { command: text }, early: true };
  if (/^(?:放大|缩小|上一个标签页|下一个标签页)$/.test(text)) return { name: 'desktop_quick', args: { command: text } };
  if (/^(?:暂停|继续)(?:电脑)?(?:任务|操作)?$/.test(text)) return { control: text.startsWith('暂停') ? 'pause' : 'resume' };
  if (workflows.includes(text)) return { name: 'desktop_flow', args: { workflow: text, background: true } };
  return null;
}

export function createVoiceRouter({ enabled, incremental, dispatch, control, notify, cancel, timing }) {
  let apps = [];
  let workflows = [];
  let current;
  let timer;
  const turns = new Map();
  const runs = new Map();
  function stamp(turn, field, at) {
    if (!turn || turn[field] != null) return;
    turn[field] = at;
    const id = turn.id || turn.firstToolId;
    if (id) timing?.(id, field, at);
  }
  function response(evt) {
    const turn = runs.get(evt.runId) || turns.get(String(evt.turnId)) || current;
    if (!turn) return;
    if (evt.runId) {
      runs.set(evt.runId, turn);
      if (runs.size > 64) runs.delete(runs.keys().next().value);
    }
    if (evt.kind === 'started') stamp(turn, 'replyAudioAt', evt.at || Date.now());
  }
  function reset() {
    clearTimeout(timer);
    current = null;
    turns.clear();
    runs.clear();
  }
  function speech(phase, at = Date.now()) {
    if (phase === 'started') {
      clearTimeout(timer);
      current = { at };
    } else if (current) {
      stamp(current, 'speechEnd', at);
    }
  }
  function transcript(evt) {
    if (current?.blocked || (evt.at && Date.now() - evt.at > 2000)) return;
    const key = evt.turn && evt.turn !== 'current' ? String(evt.turn) : null;
    if (key && turns.has(key) && turns.get(key) !== current) return;
    if (!current || (current.key && key && key !== current.key)) {
      if (evt.revised) return;
      current = { at: Date.now() };
    }
    const turn = current;
    if (key) {
      turn.key = key;
      turns.set(key, turn);
      if (turns.size > 64) turns.delete(turns.keys().next().value);
    }
    if (turn.final && !evt.revised) return;
    const text = evt.text.trim();
    if (!evt.done && text === turn.text) return;
    clearTimeout(timer);
    stamp(turn, 'subtitle', evt.at || Date.now());
    turn.text = text;
    turn.final = evt.done;
    if (!enabled()) return;
    const match = matchShortcut(text, apps, workflows);
    if (turn.local) {
      if (JSON.stringify(match) !== turn.intent && !turn.corrected) {
        turn.corrected = true;
        cancel(turn.id);
        notify('口令已变更，已请求停止。请确认电脑画面后重新下达。');
      }
      return;
    }
    if (turn.model || turn.blocked || !match || (!evt.done && !(incremental() && match.early))) return;
    timer = setTimeout(() => {
      if (turn !== current || turn.blocked || turn.model || !enabled()) return;
      turn.intentAt = Date.now();
      turn.id = 'voice-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9);
      turn.intent = JSON.stringify(match);
      turn.local = match.control ? control(match.control) : dispatch(match.name, match.args, turn);
      turn.local.then(text => {
        if (turn.corrected) return;
        const result = JSON.parse(text);
        notify(result.ok ? '本机已响应 · ' + turn.text : '快捷操作未完成 · ' + result.error);
      }).catch(() => notify('快捷操作未完成，请检查连接'));
    }, evt.done ? 75 : 450);
  }
  function modelCall(name, args, call = {}) {
    const turn = runs.get(call.run_id) || turns.get(String(call.turn_id)) || current;
    if (turn && turn !== current) return JSON.stringify({ ok: false, error: 'STALE_TURN' });
    stamp(turn, 'modelToolAt', Date.now());
    if (name === 'desktop_apps') return dispatch(name, args);
    if (turn?.blocked || turn?.corrected) return JSON.stringify({ ok: false, error: 'TURN_CANCELLED' });
    if (turn?.local) return turn.local;
    if (turn) {
      turn.intentAt ??= turn.modelToolAt;
      turn.model = true;
    }
    clearTimeout(timer);
    return dispatch(name, args, turn, call);
  }
  return { speech, transcript, modelCall, response, reset,
    stop() {
      clearTimeout(timer);
      current ??= {};
      current.blocked = true;
    },
    setApps(names) { apps = names; },
    setWorkflows(names) { workflows = names; },
  };
}
