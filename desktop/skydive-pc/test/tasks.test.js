import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { DesktopTasks, Workflows, planLines } from '../../tasks.mjs';
import { createDshSdkSession } from '../../dsh-sdk-bridge.mjs';
import { createWinFlow } from '../src/win-flow.mjs';

test('rejects unsupported steps and malformed plans before dispatch', () => {
  for (const bad of ['done\nkey a', 'refresh\nopen Editor', 'open |args', 'ready X\tY',
    'focus ' + 'x'.repeat(4100), 'wait 1\n'.repeat(33), 'scroll left 1', 'key win+a', 'mark 1000 0']) {
    assert.throws(() => planLines(bad));
  }
  assert.deepEqual(planLines('ready Editor\r\nmark 999 0\r\ndone'), ['ready Editor','mark 999 0','done']);
});

test('paused task rejects stale changes, concurrent jobs and duplicate IDs', async () => {
  const tasks = new DesktopTasks();
  const taskId = 'sample';
  const plan = ['wait 1', 'wait 2'];
  const result = tasks.run('desktop_flow', { taskId }, async () => {
    tasks.current.plan = plan;
    tasks.control({ taskId, action: 'pause' });
    await tasks.boundary(plan, 1);
    return { ok: true };
  }, () => {});
  assert.equal(tasks.state.status, 'paused');
  assert.equal((await tasks.run('desktop_flow', { taskId })).error, 'DUPLICATE_TASK');
  assert.equal((await tasks.run('desktop_open', {})).error, 'DESKTOP_BUSY');
  const update = { taskId, action: 'replace', revision: 0, plan: 'wait 3\ndone' };
  tasks.control(update);
  assert.throws(() => tasks.control(update), /PAUSE_AND_REFRESH/);
  tasks.control({ taskId, action: 'resume' });
  assert.equal((await result).ok, true);
  assert.deepEqual(plan, ['wait 1', 'wait 3', 'done']);
  assert.equal(tasks.state.total, 3);
});

test('stop wakes paused task, filters response and leaves subsequent tasks usable', async () => {
  const tasks = new DesktopTasks();
  const run = tasks.run('desktop_flow', { taskId: 'old' }, async () => {
    tasks.control({ taskId: 'old', action: 'pause' });
    await tasks.boundary(['done'], 0);
    assert.fail('executed after stop');
  }, () => {});
  assert.equal(tasks.stop(), true);
  assert.equal((await run).stopped, true);
  assert.equal(tasks.stop(), false);
  assert.equal((await tasks.run('desktop_flow', {}, async () => ({ ok: true }), () => {})).ok, true);
});

test('DSH pauses between tools, blocks stale actions and replans with the changed goal', async () => {
  const tasks = new DesktopTasks();
  const taskId = 'harness';
  const goals = [];
  let finish;
  const run = tasks.run('ask_dsh_agent', { taskId }, () => tasks.runHarness('old', async goal => {
    goals.push(goal);
    if (goals.length === 1) return new Promise(resolve => { finish = resolve; });
    return { ok: true };
  }, () => finish({ stopped: true })), () => {});
  assert.equal((await tasks.run('pc_flow', {})).error, 'DESKTOP_BUSY');
  await tasks.run('pc_flow', {}, async () => ({ ok: true }), undefined, false, true);
  tasks.control({ taskId, action: 'pause' });
  await tick();
  assert.equal(tasks.state.status, 'paused');
  assert.equal((await tasks.run('pc_flow', {})).error, 'DESKTOP_BUSY');
  tasks.control({ taskId, action: 'replace', objective: 'updated', revision: 0 });
  tasks.control({ taskId, action: 'resume' });
  assert.equal((await run).ok, true);
  assert.match(goals[1], /pc_flow.*\nupdated$/);
  assert.equal(JSON.stringify(tasks.state).includes('updated'), false);
});

test('async harness replies are available by task id and excluded from metrics', async () => {
  const tasks = new DesktopTasks();
  let metric;
  const { taskId } = await tasks.run('ask_dsh_agent', {}, async () => ({ ok: true, reply: 'result' }),
    state => { metric = state; }, true);
  await tick();
  assert.equal(tasks.status(taskId).reply, 'result');
  assert.equal(metric.reply, undefined);
  assert.equal(tasks.state.reply, undefined);
});

test('SDK stop during startup cancels before a query is sent', async () => {
  const session = createDshSdkSession({ getConfig: () => ({ command: 'unused', modelMode: 'voice' }) });
  const request = session.ask({ objective: 'mock' });
  assert.equal(session.stop(), true);
  session.shutdown(); // invalidate startup before the async model resolver returns
  assert.equal((await request).stopped, true);
  assert.equal(session.isBusy(), false);
  assert.equal(session.acceptsTool('old'), false);
});

test('learning joins reviewed commands and rejects sensitive or failed flows', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moss-workflow-'));
  const file = path.join(dir, 'workflows.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = new Workflows(file);
  w.change({ action: 'record' });
  w.learn(['open 记事本','done']);
  w.learn(['ready 记事本','key tab','done']);
  w.change({ action: 'finish' });
  assert.equal(w.draft.plan, 'open 记事本\nready 记事本\nkey tab');
  assert.equal(fs.existsSync(file), false);
  w.change({ action: 'save', id: w.draft.id, name: 'demo' });
  assert.deepEqual(new Workflows(file).items, w.items);
  for (const plan of [null, ['type secret'], ['open a.exe'], ['open x | args'], ['open X\nkey tab'], ['mark 1 1'], ['click 10 10']]) {
    w.change({ action: 'record' });
    w.learn(['wait 1']);
    w.learn(plan);
    assert.equal(w.recording, null);
    assert.equal(w.draft, null);
  }
  fs.writeFileSync(file, '[{}]');
  assert.throws(() => new Workflows(file).change({ action: 'delete' }), /INVALID/);
  assert.equal(fs.readFileSync(file, 'utf8'), '[{}]');
});

test('manual learning keeps only unique indexed foreground applications in order', () => {
  const w = new Workflows('');
  const apps = [{ name: '编辑器', appid: 'pkg!editor' }, { name: 'Browser', appid: 'web' },
    { name: 'Duplicate', appid: 'a' }, { name: 'Duplicate', appid: 'b' }];
  w.change({ action: 'record' });
  w.observeApplication({ name: 'not-indexed' }, apps);
  w.observeApplication({ appid: 'pkg!editor' }, apps);
  w.observeApplication({ name: 'duplicate', appid: 'a' }, apps);
  w.observeApplication({ product: 'Browser' }, apps);
  w.observeApplication({ description: '编辑器' }, apps);
  w.change({ action: 'finish' });
  assert.equal(w.draft.plan, 'open 编辑器\nopen Browser');
});

test('UIA change wakes ready, normalizes a marker without clicking, stops after snapshot', async () => {
  let stopped = false;
  const actions = [];
  const changes = { state: { ready: true, revision: 0 }, waitChange: async () => { changes.state.revision++; } };
  const flow = createWinFlow({ changes,
    getScreenInfo: async () => ({ ok: true, x: 0, y: 0, width: 1000, height: 800 }),
    runAction: async action => {
      actions.push(action);
      if (action.Action === 'listwindows') return { windows: changes.state.revision ? [{ title: 'Editor' }] : [] };
      if (action.Action === 'snapshot') stopped = true;
      return { ok: true, elements: [{ name: 'Save' }] };
    },
  });
  const result = await flow.execute('ready Editor\nmark 999 999\nfind Save', '', () => stopped);
  assert.equal(result.error, 'STOPPED_BY_USER');
  assert.deepEqual(actions.map(a => a.Action), ['listwindows','listwindows','mark','snapshot']);
  assert.deepEqual(actions[2], { Action: 'mark', X: 999, Y: 799 });
});
