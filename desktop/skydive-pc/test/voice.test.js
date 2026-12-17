import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createVoiceRouter, matchShortcut } from '../../../js/desktop-voice.js';

test('matches unique app names and explicit workflow invocations only', () => {
  assert.equal(matchShortcut('打开图册', ['图册','图册']), null);
  assert.equal(matchShortcut('打开图册并删除', ['图册']), null);
  assert.equal(matchShortcut('打开图册。', ['图册']).args.indexed, true);
  assert.equal(matchShortcut('执行工作流“开始上班”', []).args.workflow, '开始上班');
  assert.equal(matchShortcut('向下滚动后点开', []), null);
});

test('indexed launches may start early but named workflows require a final transcript', async () => {
  const calls = [];
  const router = createVoiceRouter({ enabled: () => true, incremental: () => true,
    dispatch: async (name, args) => { calls.push(args); return '{"ok":true}'; }, notify() {},
  });
  router.setApps(['编辑器']);
  router.setWorkflows(['开始上班']);
  router.speech('started');
  router.transcript({ text: '打开编辑器', turn: 1, done: false });
  await wait(480);
  assert.deepEqual(calls, [{ target: '编辑器', indexed: true }]);
  router.speech('started');
  router.transcript({ text: '开始上班', turn: 2, done: false });
  await wait(480);
  assert.equal(calls.length, 1);
  router.transcript({ text: '开始上班。', turn: 2, done: true });
  await wait(100);
  assert.equal(calls[1].workflow, '开始上班');
});

test('early scrolling is deduplicated, corrected and isolated across turns', async () => {
  const calls = [], cancelled = [], stamps = [];
  const router = createVoiceRouter({ enabled: () => true, incremental: () => true,
    dispatch: async name => { calls.push(name); return '{"ok":true}'; },
    cancel: id => cancelled.push(id), timing: (id, key) => stamps.push(key), notify() {},
  });
  router.speech('started');
  router.transcript({ turn: 1, text: '向下滚动', done: false });
  router.response({ runId: 'first', kind: 'created' });
  await wait(480);
  router.speech('stopped');
  await router.modelCall('desktop_quick', {});
  router.response({ runId: 'first', kind: 'started' });
  router.transcript({ turn: 1, text: '向上滚动', revised: true, done: true });
  assert.equal(cancelled.length, 1);
  assert.deepEqual(stamps, ['speechEnd','modelToolAt','replyAudioAt']);
  router.speech('started');
  assert.match(await router.modelCall('desktop_quick', {}, { run_id: 'first' }), /STALE_TURN/);
  router.transcript({ turn: 2, text: '放大', done: true });
  await router.modelCall('desktop_flow', {});
  await wait(100);
  assert.deepEqual(calls, ['desktop_quick','desktop_flow']);
  router.reset();
  router.stop();
  router.transcript({ turn: 3, text: '放大', done: true });
  await wait(100);
  assert.equal(calls.length, 2);
});
