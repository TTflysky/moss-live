#!/usr/bin/env node
// Stdio MCP bridge used by the DSH Agent (moss-dsh profile).
// It exposes the full PC tool set from moss-pc-agent's /agent-mcp endpoint.
// The MOSS-facing /mcp endpoint exposes high-level tools separately.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.MOSS_PC_CONFIG || path.join(__dirname, 'config.json');
let config = {};
try {
  config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (err) {
  process.stderr.write(`[mcp-bridge] config read failed: ${err.message}\n`);
}
const BASE = String(process.env.MOSS_PC_URL || config.mcpBaseUrl || `http://127.0.0.1:${config.port || 8788}`).replace(/\/$/, '');
const TOKEN = process.env.MOSS_PC_TOKEN || config.token || '';
let rpcId = 1;

async function agentRpc(method, params) {
  const res = await fetch(BASE + '/agent-mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}),
      ...(process.env.MOSS_DSH_SESSION ? { 'X-Moss-Dsh-Session': process.env.MOSS_DSH_SESSION } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params: params || {} }),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('invalid agent response: ' + text.slice(0, 300)); }
  if (data && data.error) throw new Error(data.error.message || JSON.stringify(data.error));
  return data && data.result !== undefined ? data.result : data;
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.id === undefined) return; // notifications need no reply
  const { id, method, params } = msg;
  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: (params && params.protocolVersion) || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'moss-pc-agent-dsh', version: '1.0.0' },
        },
      });
    } else if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'tools/list') {
      const result = await agentRpc('tools/list', {});
      send({ jsonrpc: '2.0', id, result });
    } else if (method === 'tools/call') {
      const result = await agentRpc('tools/call', params || {});
      send({ jsonrpc: '2.0', id, result });
    } else if (method === 'resources/list') {
      send({ jsonrpc: '2.0', id, result: { resources: [] } });
    } else if (method === 'prompts/list') {
      send({ jsonrpc: '2.0', id, result: { prompts: [] } });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
    }
  } catch (err) {
    const message = String(err && err.message || err);
    if (method === 'tools/call') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'AGENT_BRIDGE_ERROR: ' + message }) }], isError: true } });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message } });
    }
  }
}

// Support both newline-delimited JSON-RPC and Content-Length framing.
let buffer = Buffer.alloc(0);
let queue = Promise.resolve();
function drain() {
  for (;;) {
    if (buffer.length === 0) return;
    const textStart = buffer.toString('utf8', 0, Math.min(buffer.length, 32));
    const headerMatch = /^Content-Length:\s*(\d+)\r?\n/i.exec(textStart);
    if (headerMatch) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      const headerEndAlt = buffer.indexOf('\n\n');
      const sepLen = headerEnd >= 0 ? 4 : (headerEndAlt >= 0 ? 2 : -1);
      if (sepLen < 0) return;
      const start = headerEnd >= 0 ? headerEnd : headerEndAlt;
      const length = Number(headerMatch[1]);
      if (buffer.length < start + sepLen + length) return;
      const body = buffer.subarray(start + sepLen, start + sepLen + length).toString('utf8');
      buffer = buffer.subarray(start + sepLen + length);
      try { const msg = JSON.parse(body); queue = queue.then(() => handleMessage(msg)); } catch (err) { process.stderr.write('[mcp-bridge] bad message: ' + err.message + '\n'); }
      continue;
    }
    const nl = buffer.indexOf('\n');
    if (nl < 0) return;
    const line = buffer.subarray(0, nl).toString('utf8').trim();
    buffer = buffer.subarray(nl + 1);
    if (!line) continue;
    try { const msg = JSON.parse(line); queue = queue.then(() => handleMessage(msg)); } catch (err) { process.stderr.write('[mcp-bridge] bad line: ' + err.message + '\n'); }
  }
}
process.stdin.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); drain(); });
process.stdin.on('end', () => { queue.finally(() => process.exit(0)); });
process.stderr.write('[mcp-bridge] started -> ' + BASE + '/agent-mcp\n');
