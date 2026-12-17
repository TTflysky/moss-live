// 零依赖 WebSocket：只为本地代理用，够 RFC 6455 的 text / binary / ping / close。
// 用 Node 内置 net/tls/crypto，避免为了一个 demo 引入 ws 依赖。
import { createHash, randomBytes } from 'node:crypto';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OP = { CONT: 0x0, TEXT: 0x1, BIN: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

export function acceptKey(key) {
  return createHash('sha1').update(key + GUID).digest('base64');
}

/** 服务端：把 http 的 upgrade 事件接成一个 WebSocket 连接对象。 */
export function acceptUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return null;
  }
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    '',
    '',
  ].join('\r\n'));
  socket.setNoDelay(true);
  // 服务端往客户端发的帧一律不掩码（RFC 6455 §5.1）
  return new Conn(socket, { masking: false, head });
}

/** 客户端：连一个 ws:// 或 wss:// 地址，握手成功后返回连接对象。 */
export function connect(url, { headers = {}, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const isSecure = u.protocol === 'wss:';
    const key = randomBytes(16).toString('base64');
    const port = u.port || (isSecure ? 443 : 80);
    const path = `${u.pathname || '/'}${u.search || ''}`;
    const opts = { host: u.hostname, port: Number(port) };
    if (isSecure) opts.servername = u.hostname;

    const socket = (isSecure ? tlsConnect : netConnect)(opts, handshake);
    let buffer = Buffer.alloc(0);
    let upgraded = false;

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`websocket handshake timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    function handshake() {
      socket.write([
        `GET ${path} HTTP/1.1`,
        `Host: ${u.host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ].join('\r\n'));
    }

    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      if (upgraded) {
        conn?.feed(buffer);
        buffer = Buffer.alloc(0);
        return;
      }
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const headText = buffer.subarray(0, end).toString('latin1');
      const status = Number(headText.split('\r\n')[0].split(' ')[1] || 0);
      const body = buffer.subarray(end + 4);
      clearTimeout(timer);
      socket.off('data', onData);

      if (status !== 101) {
        // 上游拒绝时把错误体带出来：MOSS 会在 body 里给 code 和说明
        let bodyText = body.toString('utf8');
        const finishReject = () => {
          socket.destroy();
          const detail = headText.split('\r\n').slice(0, 6).join(' | ');
          let code = '';
          try {
            const parsed = JSON.parse(bodyText);
            code = parsed?.error?.code || parsed?.code || '';
            if (parsed?.error?.message) bodyText = parsed.error.message;
          } catch {}
          reject(Object.assign(
            new Error(`上游握手失败：HTTP ${status}${code ? ` (${code})` : ''} :: ${bodyText.slice(0, 300) || detail}`),
            { status, code, body: bodyText, headText },
          ));
        };
        if (body.length) {
          finishReject();
        } else {
          // 头部到了、body 还没到：再等一小会儿收完
          let collected = Buffer.alloc(0);
          const done = () => {
            clearTimeout(waitBody);
            socket.off('data', onBody);
            finishReject();
          };
          const onBody = (c) => {
            collected = Buffer.concat([collected, c]);
            if (collected.length >= 4096) done();
          };
          const waitBody = setTimeout(done, 1500);
          socket.on('data', onBody);
          socket.once('close', done);
        }
        return;
      }
      upgraded = true;
      conn = new Conn(socket, { masking: true });
      if (body.length) conn.feed(body);
      resolve(conn);
    }

    let conn = null;
    socket.on('data', onData);
    socket.on('error', (err) => {
      clearTimeout(timer);
      if (!upgraded) reject(err);
    });
    socket.on('close', () => {
      if (!upgraded) {
        clearTimeout(timer);
        reject(new Error('上游连接在握手完成前关闭'));
      }
    });
  });
}

class Conn extends EventEmitter {
  constructor(socket, { masking, head } = {}) {
    super();
    this.socket = socket;
    this.masking = masking;
    this.buf = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOp = 0;
    this.closed = false;
    this.softClosed = false;
    socket.on('data', (c) => this.feed(c));
    socket.on('close', () => this.finish(1006));
    socket.on('error', (err) => {
      // 只有上游被主动掐断时才会没人监听，避免 EventEmitter 直接抛崩进程
      if (this.listenerCount('error')) this.emit('error', err);
      this.finish(1006);
    });
    if (head && head.length) this.feed(head);
  }

  get readyState() {
    return this.closed ? 3 : this.socket.writable ? 1 : 2;
  }

  finish(code) {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', code);
  }

  feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const frame = readFrame(this.buf);
      if (!frame) return;
      this.buf = frame.rest;
      // 服务端（masking=false）必须拒绝未掩码的客户端帧（RFC 6455 §5.1）；
      // 客户端收到掩码帧是上游不规范，readFrame 已解掩码，照常处理。
      if (!this.masking && !frame.masked) {
        this.close(1002, 'unmasked client frame');
        this.buf = Buffer.alloc(0);
        return;
      }
      this.onFrame(frame);
    }
  }

  onFrame(f) {
    switch (f.opcode) {
      case OP.CONT:
      case OP.TEXT:
      case OP.BIN: {
        if (f.opcode !== OP.CONT) {
          this.fragments = [];
          this.fragmentOp = f.opcode;
        }
        if (f.payload.length) this.fragments.push(f.payload);
        if (f.fin) {
          const data = Buffer.concat(this.fragments);
          this.fragments = [];
          this.emit('message', data, this.fragmentOp === OP.BIN);
        }
        break;
      }
      case OP.PING:
        this.sendFrame(OP.PONG, f.payload);
        break;
      case OP.PONG:
        this.emit('pong');
        break;
      case OP.CLOSE: {
        const code = f.payload.length >= 2 ? f.payload.readUInt16BE(0) : 1005;
        this.sendFrame(OP.CLOSE, f.payload.subarray(0, 2));
        try { this.socket.end(); } catch {}
        this.finish(code);
        break;
      }
      default:
        break;
    }
  }

  send(text) {
    return this.sendFrame(OP.TEXT, Buffer.from(String(text), 'utf8'));
  }

  sendBinary(buf) {
    return this.sendFrame(OP.BIN, buf);
  }

  sendFrame(opcode, payload) {
    if (this.closed) return false;
    const data = payload || Buffer.alloc(0);
    const len = data.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | opcode;
    let body = data;
    if (this.masking) {
      // 掩码键必须每帧不同（RFC 6455 §5.3）。从一次性随机池里取 4 字节，
      // 省掉每帧一次 crypto 调用；池用完再换。
      if (!this.maskPool || this.maskOffset + 4 > this.maskPool.length) {
        this.maskPool = randomBytes(1024);
        this.maskOffset = 0;
      }
      const off = this.maskOffset;
      this.maskOffset += 4;
      const k0 = this.maskPool[off], k1 = this.maskPool[off + 1], k2 = this.maskPool[off + 2], k3 = this.maskPool[off + 3];
      header[1] |= 0x80;
      header = Buffer.concat([header, Buffer.from([k0, k1, k2, k3])]);
      body = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) {
        const k = i & 3;
        body[i] = data[i] ^ (k === 0 ? k0 : k === 1 ? k1 : k === 2 ? k2 : k3);
      }
    }
    try {
      this.socket.write(Buffer.concat([header, body]));
      return true;
    } catch {
      return false;
    }
  }

  ping() {
    return this.sendFrame(OP.PING, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    this.sendFrame(OP.CLOSE, payload);
    const timer = setTimeout(() => this.destroy(), 2000);
    this.socket.once('close', () => clearTimeout(timer));
  }

  /**
   * 先让缓冲里的消息落到内核，再半关连接。
   * 不发关闭帧：有的浏览器会先处理关闭帧、把紧随其后的消息丢掉。
   * 对端看到的是 1006 异常关闭，前端靠先收到的 JSON 事件判定原因。
   */
  softClose(_code = 1000, _reason = '') {
    if (this.closed) return;
    this.softClosed = true;
    this.closed = true;
    const socket = this.socket;
    const done = () => {
      try { socket.end(); } catch {}
      setTimeout(() => { try { socket.destroy(); } catch {} }, 800);
    };
    if (typeof socket.writableLength === 'number' && socket.writableLength === 0) done();
    else setTimeout(done, 120);
    this.emit('close', 1000);
  }

  destroy() {
    try { this.socket.destroy(); } catch {}
    this.finish(1006);
  }
}

function readFrame(buf) {
  if (buf.length < 2) return null;
  const b0 = buf[0];
  const b1 = buf[1];
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    off = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    const big = buf.readBigUInt64BE(2);
    if (big > BigInt(64 * 1024 * 1024)) throw new Error('frame too large');
    len = Number(big);
    off = 10;
  }
  let maskKey = null;
  if (masked) {
    if (buf.length < off + 4) return null;
    maskKey = buf.subarray(off, off + 4);
    off += 4;
  }
  if (buf.length < off + len) return null;
  const raw = buf.subarray(off, off + len);
  let payload;
  if (masked) {
    payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) payload[i] = raw[i] ^ maskKey[i & 3];
  } else {
    payload = Buffer.from(raw);
  }
  return { fin, opcode, masked, payload, rest: buf.subarray(off + len) };
}
