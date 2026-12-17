// 检查打包资源在浏览器里的渲染：有没有 404、有没有脚本报错、界面是否出来。
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.argv[2] || 'http://127.0.0.1:8901/';
const out = process.argv[3] || 'D:/DSH软件/moss-live/dist/render-check.png';
const port = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = await mkdtemp(join(tmpdir(), 'ml-render-'));

const child = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--window-size=390,844', '--hide-scrollbars',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  'about:blank',
], { stdio: 'ignore' });

async function wsUrl() {
  for (let i = 0; i < 40; i++) {
    try { return (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; }
    catch { await sleep(250); }
  }
  throw new Error('devtools 没起来');
}

const ws = new WebSocket(await wsUrl());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const pending = new Map();
const errors = [];
const failed = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
  if (m.method === 'Network.loadingFailed') failed.push(`${m.params.type} ${m.params.errorText}`);
  if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) {
    failed.push(`HTTP ${m.params.response.status} ${m.params.response.url}`);
  }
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
await send('Log.enable', {}, sid);
await send('Network.enable', {}, sid);
await send('Page.enable', {}, sid);

await send('Page.navigate', { url }, sid);
await sleep(2500);

const state = await evalv(`JSON.stringify({
  title: document.title,
  title2: document.getElementById('orb-title')?.textContent,
  chip: document.getElementById('status-chip')?.textContent,
  orbSize: (() => { const c = document.getElementById('orb'); return c ? [c.width, c.height] : null; })(),
  styled: getComputedStyle(document.body).backgroundColor,
  tokens: !!getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim(),
  stream: document.getElementById('stream-empty')?.textContent?.slice(0, 20),
})`, sid);
console.log('state:', state);

const shot = await send('Page.captureScreenshot', { format: 'png' }, sid);
if (shot.result?.data) await writeFile(out, Buffer.from(shot.result.data, 'base64'));
console.log('failed requests:', failed.length ? failed : 'none');
console.log('errors:', errors.length ? errors : 'none');
child.kill();
process.exit(0);
