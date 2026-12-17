// moss-live 本地服务：静态资源 + WebSocket 代理 + PWA。
// 浏览器原生 WebSocket 设不了 Authorization 头，密钥必须留在服务端：
// 浏览器 ws → 本进程 → Bearer → wss://api.mosi.cn/v1/realtime
//
// 同时起两个监听：
//   HTTP  :8899  只绑 127.0.0.1，给本机桌面浏览器用
//   HTTPS :8443  绑 0.0.0.0，给手机用（getUserMedia 只在 HTTPS 下可用）
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptUpgrade, connect as wsConnect } from './ws.mjs';
import { MockUpstream } from './mock-upstream.mjs';
import { appendFileSync } from 'node:fs';

// MOSS_LIVE_TRACE=1 时把上游事件（不含音频）落到 server/trace.log，排查协议问题用
const TRACE = process.env.MOSS_LIVE_TRACE === '1';
const TRACE_FILE = join(fileURLToPath(new URL('.', import.meta.url)), 'trace.log');

function trace(dir, payload) {
  if (!TRACE) return;
  try {
    appendFileSync(TRACE_FILE, `${new Date().toISOString()} ${dir} ${payload}\n`);
  } catch {}
}

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const UPSTREAM = 'wss://api.mosi.cn/v1/realtime';

/** 读 server/config.json：密钥放这里，环境变量优先。 */
const CONFIG = await loadConfig();

const MODEL = process.env.MOSS_LIVE_MODEL || CONFIG.model || 'moss-live-1.1';
const ENV_KEY = (process.env.MOSS_API_KEY || CONFIG.apiKey || '').trim();
const MOCK = process.env.MOSS_LIVE_MOCK === '1';
const HTTP_PORT = Number(process.env.PORT || 8899);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const HOST = process.env.HOST || '127.0.0.1';
const CERT_FILE = process.env.TLS_CERT || join(ROOT, 'server', 'certs', 'cert.pem');
const KEY_FILE = process.env.TLS_KEY || join(ROOT, 'server', 'certs', 'key.pem');

async function loadConfig() {
  try {
    const text = await readFile(new URL('./config.json', import.meta.url), 'utf8');
    return JSON.parse(text);
  } catch {
    return {};
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * 同源校验：Origin 的主机名必须和请求的 Host 一致。
 * 手机从 192.168.x.x 进来时，Origin 就是那个地址，比写死白名单更稳。
 */
function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const o = new URL(origin);
    const host = String(req.headers.host || '').split(':')[0];
    return o.hostname === host || LOOPBACK.has(o.hostname);
  } catch {
    return false;
  }
}

function safeJoin(root, pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const full = join(root, clean);
  return full.startsWith(root) ? full : null;
}

async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://local');
  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = safeJoin(ROOT, pathname);
  if (!file) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const info = await stat(file);
    if (info.isDirectory()) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(file);
    const ext = extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // Service Worker 和清单必须不被缓存，否则更新不生效
      'Cache-Control': ext === '.html' || ext === '.webmanifest' || file.endsWith('sw.js') ? 'no-cache' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404');
  }
}

function handleRequest(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end('method not allowed');
    return;
  }
  if (req.url.startsWith('/healthz')) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ ok: true, model: MODEL, hasKey: Boolean(ENV_KEY), mock: MOCK }));
    return;
  }
  serveStatic(req, res).catch(() => res.writeHead(500).end('server error'));
}

function handleUpgrade(req, socket, head) {
  const url = new URL(req.url, 'http://local');
  if (url.pathname !== '/rt') {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  if (!isSameOrigin(req)) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  const key = (url.searchParams.get('key') || ENV_KEY || '').trim();
  if (!key) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return;
  }
  const browser = acceptUpgrade(req, socket, head);
  if (!browser) return;
  relay(browser, key, url).catch((err) => {
    console.error('[relay] 未捕获异常:', err);
    try { browser.softClose(1011, 'relay failure'); } catch {}
  });
}

/**
 * 一条浏览器连接 ↔ 一条上游连接。
 * 先把浏览器侧的关闭/错误处理器挂好，再连上游：这样上游连不上、或者浏览器先跑了，
 * 都能走同一条 cleanup，不会留下定时器。
 */
async function relay(browser, key, url) {
  const upstreamUrl = new URL(UPSTREAM);
  upstreamUrl.searchParams.set('model', url.searchParams.get('model') || MODEL);
  const user = url.searchParams.get('user');
  if (user) upstreamUrl.searchParams.set('user', user);

  let upstream = null;
  let closed = false;
  let closingTimer = null;
  let heartbeat = null;
  const state = { sessionId: null, closing: false };
  // 上游握手要花几百毫秒，而浏览器一拿到 101 就会把 attach_session 等帧推过来。
  // 这段时间先把它们排进队列，等上游就绪再按序补发，否则第一批控制帧会丢。
  const backlog = [];
  let ready = false;

  const cleanup = (code = 1000, reason = '') => {
    if (closed) return;
    closed = true;
    clearTimeout(closingTimer);
    clearInterval(heartbeat);
    backlog.length = 0;
    try { upstream?.destroy(); } catch {}
    try { browser.close(code, reason); } catch {}
  };

  const toUpstream = (data, isBinary) => {
    if (!upstream || upstream.readyState !== 1) return;
    if (isBinary) {
      upstream.sendBinary(data);
      return;
    }
    const text = data.toString('utf8');
    let action = null;
    try { action = JSON.parse(text).action || null; } catch {}
    trace('>>', text.slice(0, 600));
    if (action === 'session.close') {
      // 主动挂断：发完 session.close 后最多等 5 秒拿最终用量
      state.closing = true;
      clearTimeout(closingTimer);
      closingTimer = setTimeout(() => cleanup(1000, 'closed by timeout'), 5200);
    }
    upstream.send(text);
  };

  // 先把浏览器侧接住，上游没就绪时排队
  browser.on('message', (data, isBinary) => {
    if (closed) return;
    if (ready) toUpstream(data, isBinary);
    else backlog.push([data, isBinary]);
  });

  browser.on('close', () => {
    if (closed) return;
    if (browser.softClosed) {
      // 本进程自己半关的（例如上游连不上），不需要再通知上游
      cleanup(1000, 'browser soft closed');
      return;
    }
    if (upstream && upstream.readyState === 1) {
      if (!state.closing) {
        try { upstream.send(JSON.stringify({ action: 'session.close' })); } catch {}
      }
      const t = setTimeout(() => cleanup(1000, 'client gone'), 1500);
      upstream.once('close', () => { clearTimeout(t); cleanup(1000, 'client gone'); });
    } else {
      cleanup(1000, 'client gone');
    }
  });
  browser.on('error', () => {
    if (closed) return;
    cleanup(1011, 'browser error');
  });

  try {
    upstream = MOCK
      ? new MockUpstream({ delayScale: 1 })
      : await wsConnect(upstreamUrl.href, {
        headers: {
          Authorization: `Bearer ${key}`,
          'User-Agent': 'moss-live-local/0.1',
        },
      });
  } catch (err) {
    if (closed) return;
    const msg = String(err.message || err);
    console.error('[relay] 上游连接失败:', msg);
    const message = err.status === 403
      ? `密钥被拒：${err.body || msg}`
      : err.status
        ? `上游返回 HTTP ${err.status}：${err.body || msg}`
        : msg;
    if (browser.readyState === 1) {
      browser.send(JSON.stringify({
        action: 'relay.error',
        data: { code: err.code || (err.status ? `http_${err.status}` : 'upstream_unreachable'), message },
      }));
      // 把错误帧送出去再半关：浏览器会收到 1006，但原因已经先到了
      browser.softClose(1011, 'upstream unreachable');
    } else {
      cleanup(1011, 'upstream unreachable');
    }
    return;
  }

  if (closed) {
    // 上游连上的同时浏览器已经跑了
    try { upstream.destroy(); } catch {}
    return;
  }

  console.log(`[relay] 已连上上游 ${MOCK ? '(本地模拟)' : ''}model=${upstreamUrl.searchParams.get('model')}`);

  // 告诉浏览器这次跑的是真上游还是本地模拟，界面据此显示演示角标
  browser.send(JSON.stringify({
    action: 'relay.status',
    data: { model: upstreamUrl.searchParams.get('model'), mock: MOCK },
  }));

  heartbeat = setInterval(() => {
    if (upstream.readyState !== 1) return;
    try { upstream.ping(); } catch {}
  }, 25000);

  upstream.on('message', (data, isBinary) => {
    if (browser.readyState !== 1) return;
    if (isBinary) {
      browser.sendBinary(data);
      return;
    }
    const text = data.toString('utf8');
    trace('<<', text.slice(0, 600));
    try {
      const msg = JSON.parse(text);
      if (msg.action === 'session_attached' && msg.data?.session_id) state.sessionId = msg.data.session_id;
    } catch {}
    browser.send(text);
  });

  upstream.on('close', (code) => {
    if (closed) return;
    console.log('[relay] 上游关闭', code);
    cleanup(1011, 'upstream closed');
  });
  upstream.on('error', (err) => {
    if (closed) return;
    console.error('[relay] 上游错误:', err.message);
    cleanup(1011, 'upstream error');
  });

  // 上游就绪：把等待期间攒下的浏览器帧按原序补发
  ready = true;
  if (backlog.length) {
    console.log(`[relay] 补发 ${backlog.length} 条握手期消息`);
    for (const [data, isBinary] of backlog.splice(0)) toUpstream(data, isBinary);
  }
}

/* ── 起监听 ──────────────────────────────────────── */

function lanAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, ip: a.address });
    }
  }
  return out;
}

// 桌面：只绑回环，避免局域网乱访问
const httpServer = createHttpServer(handleRequest);
httpServer.on('upgrade', handleUpgrade);
httpServer.listen(HTTP_PORT, HOST);

// 手机：必须 HTTPS，否则拿不到麦克风权限
let httpsServer = null;
const tlsReady = existsSync(CERT_FILE) && existsSync(KEY_FILE);
if (tlsReady) {
  const tls = { cert: await readFile(CERT_FILE), key: await readFile(KEY_FILE) };
  httpsServer = createHttpsServer(tls, handleRequest);
  httpsServer.on('upgrade', handleUpgrade);
  httpsServer.listen(HTTPS_PORT, '0.0.0.0');
} else {
  console.warn('  ! 没找到证书，手机端拿不到麦克风。先跑 python tools/make-cert.py');
}

setTimeout(() => {
  const lan = lanAddresses();
  console.log('');
  console.log('  moss-live · 实时语音对话');
  console.log('');
  console.log(`  电脑    http://${HOST}:${HTTP_PORT}`);
  if (httpsServer) {
    console.log('  手机    https://<本机局域网IP>:' + HTTPS_PORT);
    for (const { name, ip } of lan) {
      console.log(`          https://${ip}:${HTTPS_PORT}   (${name})`);
    }
    console.log('          首次打开会提示证书不受信任 → 选「继续访问」即可，仅本机自签。');
  }
  console.log('');
  console.log(`  模型    ${MODEL}`);
  if (MOCK) {
    console.log('  模式    本地模拟上游（MOSS_LIVE_MOCK=1），不连 api.mosi.cn，不产生计费');
  } else {
    console.log(`  密钥    ${ENV_KEY ? `已配置（${ENV_KEY.slice(0, 6)}…${ENV_KEY.slice(-4)}），只在本机进程里使用` : '未配置，请在界面设置里填或写进 server/config.json'}`);
  }
  console.log('');
}, 260);
