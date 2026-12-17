// 无头 Chrome 冒烟：直接开 app 页面，注入配置、点按钮、收 console 报错、截图。
// 用法：node server/browser-smoke.mjs [url] [outPng]
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.argv[2] || 'http://127.0.0.1:8899/';
const out = process.argv[3] || 'D:/DSH软件/moss-live/smoke.png';
const apiKey = process.argv[4] || 'sk-invalid-smoke-test';
const profile = await mkdtemp(join(tmpdir(), 'ml-chrome-'));
const port = 9334;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--window-size=1280,860',
  '--hide-scrollbars',
  '--autoplay-policy=no-user-gesture-required',
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  'about:blank',
], { stdio: 'ignore' });

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      return (await res.json()).webSocketDebuggerUrl;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('devtools 没起来');
}

const ws = new WebSocket(await getWsUrl());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

let id = 0;
const pending = new Map();
const logs = [];

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
    return;
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    const args = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    const line = `[console.${msg.params.type}] ${args}`;
    logs.push(line);
    console.log(line.slice(0, 400));
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    const line = `[exception] ${d.exception?.description || d.text}`;
    logs.push(line);
    console.log(line.slice(0, 600));
  }
  if (msg.method === 'Log.entryAdded') {
    const e = msg.params.entry;
    if (e.level === 'error') {
      const line = `[log.error] ${e.text}`;
      logs.push(line);
      console.log(line.slice(0, 400));
    }
  }
});

function send(method, params = {}, sessionId) {
  const msgId = ++id;
  ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
  return new Promise((r) => pending.set(msgId, r));
}

const targets = await send('Target.getTargets');
const page = targets.result.targetInfos.find((t) => t.type === 'page');
const sid = (await send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).result.sessionId;

await send('Runtime.enable', {}, sid);
await send('Log.enable', {}, sid);
await send('Page.enable', {}, sid);

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sid);
  return res.result?.result?.value ?? res.result?.exceptionDetails?.text;
}

async function shoot(file) {
  const shot = await send('Page.captureScreenshot', { format: 'png' }, sid);
  if (shot.result?.data) {
    await writeFile(file, Buffer.from(shot.result.data, 'base64'));
    console.log('screenshot ->', file);
  }
}

// 1. 注入配置（key 只在浏览器 localStorage 里，代理再从 query 拿）
await send('Page.navigate', { url }, sid);
await sleep(1200);
await evaluate(`localStorage.setItem('moss-live.config.v1', JSON.stringify({
  apiKey: ${JSON.stringify(apiKey)},
  personaName: 'moss-live',
  persona: '你是 moss-live 的语音助手。',
  instructions: '',
  language: 'zh',
  scenario: 'normal',
  voice: '',
  idleTimeout: 10,
  wake: 'speech',
  user: ''
}))`);

// 2. 重新加载让配置生效，截空状态
await send('Page.navigate', { url }, sid);
await sleep(1500);
await shoot(out.replace('.png', '-idle.png'));

// 3. 点开始，走真实连接
await evaluate(`document.getElementById('btn-start').click()`);

// mock 模式下一轮对话大约 6 秒，等它演进到「模型说话」再截图
await sleep(Number(process.env.SMOKE_WAIT || 2600));
await shoot(out.replace('.png', '-live.png'));

await sleep(5200);
const mid = await evaluate(`JSON.stringify({
  msgs: [...document.querySelectorAll('.msg')].map(m => ({
    role: m.dataset.role, status: m.dataset.status,
    tag: m.querySelector('.tag')?.hidden === false ? m.querySelector('.tag').textContent : '',
    text: (m.querySelector('.msg-body')?.textContent || '').slice(0, 30),
  })),
  metrics: document.getElementById('metrics')?.textContent,
})`);
console.log('timeline:', mid);
await shoot(out.replace('.png', '-speaking.png'));

// 再等一会儿，等 mock 演进到第二轮（那轮会被打断）
await sleep(9000);
const late = await evaluate(`JSON.stringify({
  msgs: [...document.querySelectorAll('.msg')].map(m => ({
    role: m.dataset.role, status: m.dataset.status,
    tag: m.querySelector('.tag')?.hidden === false ? m.querySelector('.tag').textContent : '',
    text: (m.querySelector('.msg-body')?.textContent || '').slice(0, 26),
  })),
  title: document.getElementById('orb-title')?.textContent,
})`);
console.log('late timeline:', late);
await shoot(out.replace('.png', '-interrupt.png'));

const state = await evaluate(`JSON.stringify({
  chip: document.getElementById('status-chip')?.textContent,
  title: document.getElementById('orb-title')?.textContent,
  hint: document.getElementById('orb-hint')?.textContent,
  toast: document.getElementById('toast')?.textContent,
  toastShown: document.getElementById('toast')?.dataset.show,
  startVisible: !document.getElementById('btn-start')?.hidden,
  startLabel: document.getElementById('btn-start')?.textContent?.trim(),
  meta: document.getElementById('session-meta')?.textContent,
  mode: document.querySelector('.stage')?.dataset.mode,
})`);
console.log('page state:', state);

await shoot(out);

// 4. 打开设置面板截图
await evaluate(`document.getElementById('btn-settings').click()`);
await sleep(700);
await shoot(out.replace('.png', '-sheet.png'));

console.log('errors:', logs.filter((l) => l.includes('exception') || l.includes('error')).length);
child.kill();
process.exit(0);
