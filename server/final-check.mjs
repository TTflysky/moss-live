// 交付前终检：走 HTTPS（自签，忽略证书）+ 手机视口，确认安全上下文、PWA、真实通话都成立。
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.argv[2] || 'https://192.168.0.200:8443/';
const startClicks = Math.max(1, Math.min(6, Number(process.env.MOSS_SMOKE_START_CLICKS) || 1));
const port = 9338;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = await mkdtemp(join(tmpdir(), 'ml-final-'));

const child = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--hide-scrollbars',
  '--ignore-certificate-errors',
  '--autoplay-policy=no-user-gesture-required',
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--use-file-for-fake-audio-capture=D:/DSH软件/moss-live/server/fixtures/voice-16k.wav',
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
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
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
await send('Page.enable', {}, sid);

// 手机视口
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 3, mobile: true,
}, sid);
await send('Emulation.setTouchEmulationEnabled', { enabled: true }, sid);

await send('Page.navigate', { url }, sid);
await sleep(2200);

const env = await evalv(`JSON.stringify({
  secureContext: window.isSecureContext,
  manifest: document.querySelector('link[rel=manifest]')?.href,
  appleIcon: document.querySelector('link[rel=apple-touch-icon]')?.href,
  swSupported: 'serviceWorker' in navigator,
  swRegistrations: null,
  viewport: [window.innerWidth, window.innerHeight],
  hasKeyOnServer: null,
})`, sid);
console.log('env:', env);

const sw = await evalv(`navigator.serviceWorker.getRegistrations().then(r => JSON.stringify({
  count: r.length,
  scopes: r.map(x => x.scope),
  active: r.map(x => x.active?.state || null),
}))`, sid);
console.log('sw:', sw);

await sleep(1200);
await send('Page.navigate', { url }, sid);
await sleep(1800);
await evalv(`localStorage.setItem('moss-live.config.v1', JSON.stringify({apiKey:'', personaName:'moss-live', persona:'你是一个口语化的中文语音助手，回答简短。', language:'zh', scenario:'normal', voice:'', idleTimeout:0, wake:'speech', user:''}))`, sid);
await send('Page.navigate', { url }, sid);
await sleep(1800);

const before = await send('Page.captureScreenshot', { format: 'png' }, sid);
if (before.result?.data) await writeFile('D:/DSH软件/moss-live/phone-idle.png', Buffer.from(before.result.data, 'base64'));

const narrowUi = await evalv(`(() => {
  const button = document.getElementById('orb-visual-toggle');
  button.click();
  const visualChanged = button.getAttribute('aria-pressed') === 'true';
  document.getElementById('btn-settings').click();
  const sheet = document.getElementById('sheet');
  const opened = sheet.dataset.open === 'true';
  const sections = [...sheet.querySelectorAll('.settings-section')].length;
  sheet.querySelector('.sheet-body').scrollTop = sheet.querySelector('.sheet-body').scrollHeight;
  const scrollable = sheet.querySelector('.sheet-body').scrollHeight > sheet.querySelector('.sheet-body').clientHeight;
  document.getElementById('sheet-close').click();
  return JSON.stringify({visualChanged, opened, sections, scrollable, closed: sheet.dataset.open === 'false'});
})()`, sid);
console.log('settings interactions:', narrowUi);
if (!JSON.parse(narrowUi).visualChanged || !JSON.parse(narrowUi).opened || !JSON.parse(narrowUi).scrollable || !JSON.parse(narrowUi).closed) throw new Error('mobile settings interaction failed');

await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 2, mobile: true }, sid);
const narrowViewport = await evalv(`JSON.stringify({viewport: innerWidth, overflowX: document.documentElement.scrollWidth > innerWidth})`, sid);
console.log('narrow viewport:', narrowViewport);
if (JSON.parse(narrowViewport).overflowX) throw new Error('horizontal overflow at narrow viewport');
const narrowShot = await send('Page.captureScreenshot', { format: 'png' }, sid);
if (narrowShot.result?.data) await writeFile('D:/DSH软件/moss-live/phone-320.png', Buffer.from(narrowShot.result.data, 'base64'));
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }, sid);

await evalv(`(() => {
  window.__mossSocketStarts = 0;
  const NativeWebSocket = window.WebSocket;
  window.WebSocket = class extends NativeWebSocket {
    constructor(...args) { super(...args); window.__mossSocketStarts += 1; }
  };
  for (let i = 0; i < ${startClicks}; i++) document.getElementById('btn-start').click();
})()`, sid);
await sleep(14000);
const socketStarts = await evalv('window.__mossSocketStarts || 0', sid);
console.log('rapid start clicks:', startClicks, 'websocket handshakes:', socketStarts);
if (socketStarts !== 1) throw new Error('rapid start clicks opened duplicate realtime sessions');

const snap = await evalv(`JSON.stringify({
  mode: document.querySelector('.stage')?.dataset.mode,
  chip: document.getElementById('status-chip')?.textContent,
  title: document.getElementById('orb-title')?.textContent,
  orbState: document.getElementById('orb-state')?.textContent,
  msgs: [...document.querySelectorAll('.msg')].map(m => ({
    role: m.dataset.role, status: m.dataset.status,
    text: (m.querySelector('.msg-body')?.textContent || '').slice(0, 40),
  })),
  metrics: document.getElementById('metrics')?.textContent,
  overflowX: document.documentElement.scrollWidth > window.innerWidth,
})`, sid);
console.log('after start:', snap);

const after = await send('Page.captureScreenshot', { format: 'png' }, sid);
if (after.result?.data) await writeFile('D:/DSH软件/moss-live/phone-live.png', Buffer.from(after.result.data, 'base64'));

console.log('errors:', errors.length ? errors : 'none');
child.kill();
process.exit(0);
