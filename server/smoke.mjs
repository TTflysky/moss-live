// 端到端冒烟：用假密钥走一遍 浏览器→代理→上游，确认错误路径与事件通道都通。
// 用法：node server/smoke.mjs [fakeKey]
// 复用本目录的零依赖 ws 客户端，手写 Origin 头（代理只接受同源请求）。
import { connect } from './ws.mjs';

const key = process.argv[2] || 'sk-invalid-test-key';
const started = Date.now();
const seen = [];

const ws = await connect(`ws://127.0.0.1:8899/rt?key=${encodeURIComponent(key)}`, {
  headers: {
    Origin: 'http://127.0.0.1:8899',
    // 真实浏览器的握手头也带上，代理与上游都对得上
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  },
  timeoutMs: 10000,
});

console.log('browser→proxy: open');
ws.send(JSON.stringify({ action: 'attach_session', session_id: null }));

ws.on('message', (data, isBinary) => {
  if (isBinary) {
    console.log('← <binary>', data.length, 'bytes');
    return;
  }
  const text = data.toString('utf8');
  console.log('←', text.slice(0, 400));
  seen.push(text);
});

ws.on('close', (code) => {
  console.log(`close code=${code} elapsed=${Date.now() - started}ms`);
  console.log('events:', seen.length);
  process.exit(0);
});

setTimeout(() => {
  console.log('timeout, no close');
  process.exit(1);
}, 20000);
