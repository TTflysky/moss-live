// 真语音冒烟：Chrome 用一段真实人声 WAV 当麦克风，跑一遍真实上游。
// 用法：node server/voice-smoke.mjs [url] [wavPath]
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.argv[2] || 'http://127.0.0.1:8899/';
const wav = (process.argv[3] || 'D:/DSH软件/moss-live/server/fixtures/voice-16k.wav').replace(/\\/g, '/');
const port = 9337;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = await mkdtemp(join(tmpdir(), 'ml-voice-'));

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
  `--use-file-for-fake-audio-capture=${wav}`,
  // 手机走自签 HTTPS，这里同样忽略证书错误，才能验证安全上下文下的行为
  '--ignore-certificate-errors',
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
const logs = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.consoleAPICalled') {
    const line = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (!line.startsWith('[moss-live]')) logs.push(`console.${m.params.type}: ${line}`);
  }
  if (m.method === 'Runtime.exceptionThrown') {
    logs.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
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
await send('Page.enable', {}, sid);

await send('Page.navigate', { url }, sid);
await sleep(1500);
// 关掉待机，免得测试中途掉进 paused
await evalv(`localStorage.setItem('moss-live.config.v1', JSON.stringify({
  apiKey: '', personaName: 'moss-live',
  persona: '你是一个口语化的中文语音助手，回答简短。',
  language: 'zh', scenario: 'normal', voice: '', idleTimeout: 0, wake: 'speech', user: ''
}))`, sid);
await send('Page.navigate', { url }, sid);
await sleep(1600);
await evalv(`document.getElementById('btn-start').click()`, sid);

const snap = `JSON.stringify({
  mode: document.querySelector('.stage')?.dataset.mode,
  chip: document.getElementById('status-chip')?.textContent,
  title: document.getElementById('orb-title')?.textContent,
  msgs: [...document.querySelectorAll('.msg')].map(m => ({
    role: m.dataset.role, status: m.dataset.status,
    tag: m.querySelector('.tag')?.hidden === false ? m.querySelector('.tag').textContent : '',
    text: (m.querySelector('.msg-body')?.textContent || '').slice(0, 60),
  })),
})`;

for (let i = 0; i < 8; i++) {
  await sleep(3000);
  console.log(`t=${(i + 1) * 3}s`, await evalv(snap, sid));
}

const shot = await send('Page.captureScreenshot', { format: 'png' }, sid);
if (shot.result?.data) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile('D:/DSH软件/moss-live/voice.png', Buffer.from(shot.result.data, 'base64'));
  console.log('screenshot -> voice.png');
}
console.log('logs:', logs.length ? logs : 'none');
child.kill();
process.exit(0);
