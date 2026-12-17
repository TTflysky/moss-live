import test from 'node:test';
import assert from 'node:assert/strict';
import { createWinFlow } from '../src/win-flow.mjs';

function createHarness(onAction = () => {}) {
  const actions = [];
  const flow = createWinFlow({
    runAction: async (action) => {
      actions.push(action);
      onAction(action, actions);
      if (action.Action === 'snapshot') return { ok: true, elements: [] };
      return { ok: true };
    },
    getScreenInfo: async () => ({ ok: true, x: 0, y: 0, width: 1000, height: 800 }),
  });
  return { flow, actions };
}

test('executes fixed open and type actions in order without fixed settling delays', async () => {
  const { flow, actions } = createHarness();
  const startedAt = Date.now();
  const result = await flow.execute('open notepad.exe\ntype hello\ndone');

  assert.equal(result.ok, true);
  assert.deepEqual(actions.map((action) => action.Action), ['openapp', 'type', 'snapshot']);
  assert.ok(Date.now() - startedAt < 500);
});

test('a stop request prevents the next flow action', async () => {
  let stopped = false;
  const { flow, actions } = createHarness((action) => {
    if (action.Action === 'openapp') stopped = true;
  });
  const result = await flow.execute('open notepad.exe\ntype should-not-run\ndone', '', () => stopped);

  assert.equal(result.ok, false);
  assert.equal(result.error, 'STOPPED_BY_USER');
  assert.deepEqual(actions.map((action) => action.Action), ['openapp']);
});

test('wait is interruptible and halts before subsequent commands', async () => {
  let stopped = false;
  const { flow, actions } = createHarness();
  const resultPromise = flow.execute('wait 2000\ntype should-not-run', '', () => stopped);
  setTimeout(() => { stopped = true; }, 30);
  const result = await resultPromise;

  assert.equal(result.ok, false);
  assert.equal(result.error, 'STOPPED_BY_USER');
  assert.deepEqual(actions, []);
});

test('expect supports UIA checkbox state assertions', async () => {
  const actions = [];
  const flow = createWinFlow({
    runAction: async (action) => {
      actions.push(action);
      if (action.Action === 'snapshot') return { ok: true, elements: [{ name: 'Notifications', checked: true }] };
      return { ok: true };
    },
    getScreenInfo: async () => ({ ok: true, x: 0, y: 0, width: 1000, height: 800 }),
  });

  const result = await flow.execute('expect Notifications = 1\ndone');

  assert.equal(result.ok, true);
  assert.deepEqual(actions.map((action) => action.Action), ['snapshot', 'snapshot']);
});
