import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { command, isEnd, limits } from './skydive-pc/src/commands.js';
import fs from 'node:fs';

export function planLines(plan) {
  if (typeof plan !== 'string' || plan.length > limits.total) throw Error('INVALID_PLAN_LENGTH');
  if (/[\x00-\x09\x0b-\x1f\x7f\u2028\u2029]/.test(plan.replace(/\r\n/g, '\n'))) throw Error('INVALID_CHARACTER');
  const lines = plan.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length || lines.length > 32) throw Error('EXPECTED_1_TO_32_COMMANDS');
  for (const [index, line] of lines.entries()) {
    if (line.length > limits.line) throw Error('COMMAND_TOO_LONG');
    if (/^mark \d{1,3} \d{1,3}$/.test(line)) continue;
    if (/^(?:open\s+[^|\s].*|window\s+.+|focus(?:\s+.+)?|ready\s+.+)$/i.test(line)) continue;
    const step = command(line);
    if (isEnd(step) && index < lines.length - 1) throw Error('COMMAND_AFTER_END');
    if (step.mods?.some(m => m === 'win' || m === 'fn')) throw Error('UNSUPPORTED_MODIFIER');
    if (!['done','refresh','find','invoke','click','type','paste','key','wait','expect','scroll','activate','show'].includes(step.op) || step.dx) throw Error('UNSUPPORTED_STEP');
  }
  return lines;
}

export class DesktopTasks {
  scope = new AsyncLocalStorage();
  active = null;
  last = null;
  recent = new Map();
  replies = new Map();

  status(id) {
    const task = id ? this.recent.get(id) : this.state;
    if (!task) return null;
    const reply = this.replies.get(task.taskId);
    return reply ? { ...task, reply } : task;
  }

  get current() { return this.scope.getStore(); }
  get state() { return this.active?.state || this.last; }

  async run(tool, args, execute, onFinish, background = false, harnessChild = false) {
    const id = /^[\w.-]{1,80}$/.test(args.taskId || '') ? String(args.taskId) : randomUUID();
    if (this.recent.has(id)) return { ok: false, taskId: id, error: 'DUPLICATE_TASK' };
    if (this.active) {
      // DSH calls back through the separate GUI MCP endpoint.
      if (!harnessChild || this.active.state.tool !== 'ask_dsh_agent' || !tool.startsWith('pc_') || !this.active.interrupt || this.active.stopped || this.active.paused || this.active.child) {
        return { ok: false, error: 'DESKTOP_BUSY' };
      }
      const parent = this.active;
      parent.state.op = tool;
      parent.child = this.scope.run(parent, execute);
      try {
        const result = await parent.child;
        if (result?.ok) {
          parent.completed.push(tool);
          parent.state.completedTools = parent.completed.length;
        }
        return result;
      } finally { parent.child = null; }
    }
    const state = { taskId: id, tool, status: 'running', startedAt: Date.now(), step: 0, total: 0, revision: 0 };
    const job = { state, stopped: false, paused: false };
    this.active = job;
    this.replies.delete(id);
    this.recent.set(id, state);
    if (this.recent.size > 500) this.recent.delete(this.recent.keys().next().value);
    const run = async () => {
      let result;
      try { result = await execute(); }
      catch (error) { result = { ok: false, error: error.message }; }
      if (job.stopped) result = { ok: false, stopped: true, error: state.reason };
      state.status = job.stopped ? 'stopped' : result?.ok === false ? 'failed' : 'completed';
      if (state.status === 'failed') {
        const code = String(result.error || '').split(':')[0];
        state.reason = /^[A-Z_]{2,64}$/.test(code) ? code : 'EXECUTION_FAILED';
      }
      if (background && tool === 'ask_dsh_agent' && result?.ok && result.reply) {
        this.replies.set(id, String(result.reply).slice(0, 16000));
        if (this.replies.size > 16) this.replies.delete(this.replies.keys().next().value);
      }
      state.finishedAt = Date.now();
      state.elapsedMs = state.finishedAt - state.startedAt;
      this.last = state;
      this.active = null;
      onFinish(state, result, job);
      return { ...result, taskId: id, elapsedMs: state.elapsedMs, firstDispatchMs: state.firstDispatchMs, firstActionMs: state.firstActionMs };
    };
    const pending = this.scope.run(job, run);
    return background ? { ok: true, taskId: id, status: 'accepted' } : pending;
  }

  async runHarness(objective, ask, interrupt) {
    const job = this.current;
    job.objective = objective;
    job.completed = [];
    job.interrupt = interrupt;
    let context = '';
    while (!job.stopped) {
      const result = await ask(context + job.objective);
      if (job.child) await job.child.catch(() => {});
      if (!job.paused || job.stopped) return result;
      job.state.status = 'paused';
      await new Promise(resolve => { job.wake = resolve; });
      context = '继续被暂停的任务。先观察当前桌面，核实已完成的操作，避免重复执行。此前成功的工具依次为 ' +
        (job.completed.slice(-32).join('、') || '无') + '。以本次目标为准。\n';
    }
    return { ok: false, stopped: true };
  }

  control({ taskId, action, plan, revision, objective }) {
    const job = this.active;
    if (!job || job.state.taskId !== taskId || job.stopped) throw Error('STALE_TASK');
    const harness = job.state.tool === 'ask_dsh_agent';
    if (!harness && !['desktop_flow','pc_flow'].includes(job.state.tool)) throw Error('FLOW_REQUIRED');
    if (action === 'pause') {
      if (job.paused) return job.state;
      job.paused = true;
      job.state.status = 'pausing';
      if (harness) job.interrupt?.();
    } else if (action === 'resume') {
      if (job.state.status !== 'paused') throw Error('PAUSE_AND_REFRESH_FIRST');
      job.paused = false;
      job.state.status = 'running';
      job.wake?.();
    } else if (action === 'replace') {
      if (job.state.status !== 'paused' || revision !== job.state.revision) throw Error('PAUSE_AND_REFRESH_FIRST');
      if (harness) {
        if (typeof objective !== 'string' || !objective.trim() || objective.length > 8192) throw Error('INVALID_OBJECTIVE');
        job.objective = objective.trim();
        job.state.revision++;
        return job.state;
      }
      const lines = planLines(plan);
      if (job.state.step + lines.length > 32) throw Error('TOO_MANY_STEPS');
      planLines([...job.prefix, ...lines].join('\n'));
      job.remaining = lines;
      job.state.total = job.state.step + lines.length;
      job.state.revision++;
    } else throw Error('UNKNOWN_CONTROL');
    return job.state;
  }

  async boundary(lines, index) {
    const job = this.current;
    if (!job) return;
    const st = job.state;
    if (st.tool === 'ask_dsh_agent' && (job.paused || job.stopped)) throw Error('TASK_INTERRUPTED');
    job.prefix = lines.slice(0, index);
    st.step = index;
    st.total = lines.length;
    while (job.paused && !job.stopped) {
      st.status = 'paused';
      await new Promise(resolve => { job.wake = resolve; });
    }
    if (job.remaining) {
      lines.splice(index, lines.length, ...job.remaining);
      if (job.plan) job.plan = [...lines];
      job.remaining = null;
    }
    if (job.stopped) throw Error('STOPPED_BY_USER');
    st.step = index + 1;
    st.op = lines[index].split(/\s/)[0];
  }

  stop(reason = 'STOPPED_BY_USER') {
    const job = this.active;
    if (!job || job.stopped) return false;
    job.stopped = true;
    Object.assign(job.state, { status: 'stopping', reason, stoppedAt: Date.now() });
    job.wake?.();
    return true;
  }
}

// Only learn replayable, reviewed commands. Never persist text, arguments,
// coordinates, window contents, transcripts or partial/failed sequences.
function replayable(lines) {
  if (!Array.isArray(lines) || !lines.length) return false;
  const safe = /^(?:open [\p{L}\d _-]{1,64}|(?:window|focus|ready|find|expect) [\p{L}\d ._=-]{1,60}|key (?:tab|esc|up|down|left|right|pageup|pagedown)|scroll (?:up|down) \d{1,2}|wait \d+|done)$/u;
  if (!lines.every(line => safe.test(line) && !/[\r\n]/.test(line))) return false;
  try { return planLines(lines.join('\n')).length === lines.length; }
  catch { return false; }
}

export class Workflows {
  constructor(file) {
    this.file = file;
    this.items = [];
    this.draft = null;
    this.recording = null;
    if (!fs.existsSync(file)) return;
    try {
      const items = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(items) || items.some(item => typeof item?.name !== 'string' || typeof item.id !== 'string' ||
          typeof item.plan !== 'string' || !replayable(item.plan.split('\n')))) throw Error('INVALID_LIBRARY');
      this.items = items;
    } catch { this.readOnly = true; }
  }
  observeApplication(identity, apps) {
    if (!this.recording || this.recording.length >= 32) return;
    const names = [identity.name, identity.product, identity.description].filter(Boolean).map(s => s.toLowerCase());
    const byId = apps.filter(a => identity.appid && a.appid === identity.appid);
    const matches = byId.length ? byId : apps.filter(a => names.includes(a.name.toLowerCase()));
    if (matches.length !== 1) return;
    const name = matches[0].name;
    if (apps.filter(a => a.name === name).length !== 1) return;
    const line = 'open ' + name;
    if (replayable([line]) && !this.recording.includes(line)) this.recording.push(line);
  }
  learn(lines) {
    this.draft = null;
    if (this.readOnly || !replayable(lines)) { this.recording = null; return; }
    if (this.recording) {
      this.recording.push(...lines.filter(line => line !== 'done'));
      if (this.recording.length > 32) this.recording = null;
    } else this.draft = { id: randomUUID(), plan: lines.join('\n') };
  }
  change({ action, id, name }) {
    if (this.readOnly) throw Error('WORKFLOW_FILE_INVALID');
    if (action === 'record') {
      if (this.recording) throw Error('ALREADY_RECORDING');
      this.draft = null;
      this.recording = [];
      return;
    }
    if (action === 'finish') {
      const lines = this.recording;
      this.recording = null;
      this.learn(lines);
      if (!this.draft) throw Error('NO_REPLAYABLE_STEPS');
      return;
    }
    if (action === 'discard') {
      this.draft = this.recording = null;
      return;
    }
    let next;
    if (action === 'save') {
      const label = String(name || '').trim();
      if (!this.draft || this.draft.id !== id) throw Error('STALE_DRAFT');
      if (!label || label.length > 48 || this.items.length >= 50 || this.items.some(w => w.name === label)) throw Error('CHECK_WORKFLOW_NAME_OR_LIMIT');
      next = [...this.items, { ...this.draft, name: label }];
    } else if (action === 'delete') next = this.items.filter(item => item.id !== id);
    else throw Error('UNKNOWN_ACTION');
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
    this.items = next;
    if (action === 'save') this.draft = null;
  }
}
