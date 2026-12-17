// 采样 orb canvas 中心像素，确认颜色没跑偏（防止 oklch 插值出怪色）
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9336;
const profile = await mkdtemp(join(tmpdir(), 'ml-color-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--window-size=1280,860', '--hide-scrollbars',
  '--autoplay-policy=no-user-gesture-required',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  'about:blank',
], { stdio: 'ignore' });

async function wsUrl() {
  for (let i = 0; i < 40; i++) {
    try { return (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; }
    catch { await sleep(250); }
  }
  throw new Error('no devtools');
}

const ws = new WebSocket(await wsUrl());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}, sid) => {
  const i = ++id;
  ws.send(JSON.stringify({ id: i, method, params, sessionId: sid }));
  return new Promise((r) => pending.set(i, r));
};
const evalv = async (expr, sid) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid)).result?.result?.value;

const targets = await send('Target.getTargets');
const page = targets.result.targetInfos.find((t) => t.type === 'page');
const sid = (await send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).result.sessionId;
await send('Runtime.enable', {}, sid);
await send('Page.enable', {}, sid);

await send('Page.navigate', { url: 'http://127.0.0.1:8899/' }, sid);
await sleep(1200);
await evalv(`localStorage.setItem('moss-live.config.v1', JSON.stringify({apiKey:'sk-mock', persona:'测试', language:'zh', scenario:'normal', voice:'', idleTimeout:0, wake:'speech', user:''}))`, sid);
await send('Page.navigate', { url: 'http://127.0.0.1:8899/' }, sid);
await sleep(1400);
await evalv(`document.getElementById('btn-start').click()`, sid);
await sleep(2200);

// 读 canvas 上几个位置的颜色（中心盘、环）
const out = await evalv(`(() => {
  const c = document.getElementById('orb');
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height;
  const pick = (x, y) => { const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data; return [d[0], d[1], d[2], d[3]]; };
  return JSON.stringify({
    size: [w, h],
    state: c.dataset.orbState,
    title: document.getElementById('orb-title').textContent,
    center: pick(w / 2, h / 2),
    ringUp: pick(w / 2, h / 2 - h * 0.36),
    left: pick(w * 0.2, h / 2),
  });
})()`, sid);
console.log(out);
child.kill();
process.exit(0);
