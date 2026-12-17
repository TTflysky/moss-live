#!/usr/bin/env node
// Resolve the model used by the latest interactive DSH desktop session.
// Pure Node implementation (requires Node 22+ built-in zlib zstd support), so the
// packaged cockpit application needs no Python installation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const sessionsRoot = process.env.DSH_SESSIONS_DIR || path.join(os.homedir(), '.dsh', 'sessions');

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const norm = full.replace(/\\/g, '/').toLowerCase();
      if (norm.includes('moss-pc-workspace')) continue;
      if (e.name.startsWith('moss-voice-') || e.name.startsWith('moss-dsh')) continue;
      walk(full, out);
    } else if (e.isFile() && (e.name === 'session.v4.jsonl.zstd' || e.name === 'session.v4.jsonl')) {
      try { out.push({ file: full, mtime: fs.statSync(full).mtimeMs }); } catch {}
    }
  }
}

function candidateConfigs(obj) {
  const list = [];
  if (!obj || typeof obj !== 'object') return list;
  const data = obj.data;
  if (data && typeof data === 'object') {
    const header = data.header;
    if (header && header.config && typeof header.config === 'object') list.push(header.config);
    if (data.route && typeof data.route === 'object') list.push(data.route);
    const src = data.source;
    if (src && typeof src === 'object') {
      if (src.model && typeof src.model === 'object') list.push(src.model);
      else if (typeof src.model === 'string' && typeof src.provider === 'string') list.push({ model: src.model, provider: src.provider });
    }
  }
  return list;
}

function scanText(text) {
  let latest = null;
  let lastEffort = '';
  for (const line of text.split(/\r?\n/)) {
    if (!line || (!line.includes('"model"') && !line.includes('"provider"'))) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    for (const cfg of candidateConfigs(obj)) {
      if (typeof cfg.model !== 'string' || !cfg.model) continue;
      if (typeof cfg.provider !== 'string' || !cfg.provider) continue;
      const effort = cfg.reasoningEffort || cfg.effort || '';
      if (effort) lastEffort = effort;
      latest = {
        provider: cfg.provider,
        model: cfg.model,
        reasoningEffort: effort || lastEffort,
      };
    }
  }
  return latest;
}

function main() {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    console.log(JSON.stringify({ ok: false, error: 'NODE_ZSTD_UNSUPPORTED' }));
    return;
  }
  const files = [];
  walk(sessionsRoot, files);
  files.sort((a, b) => b.mtime - a.mtime);
  const newest = files[0];
  if (!newest) { console.log(JSON.stringify({ ok: false, error: 'NO_DSH_SESSION_FOUND', root: sessionsRoot })); return; }
  try {
    let text;
    if (newest.file.endsWith('.zstd')) {
      const buf = fs.readFileSync(newest.file);
      // DSH appends each event as its own zstd frame; Node's one-shot decoder
      // stops after the first frame, so split on frame magic and decode each.
      const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
      const parts = [];
      let pos = buf.indexOf(magic, 0);
      while (pos >= 0) { parts.push(pos); pos = buf.indexOf(magic, pos + 4); }
      const slices = [];
      for (let i = 0; i < parts.length; i++) {
        const end = i + 1 < parts.length ? parts[i + 1] : buf.length;
        try { slices.push(zlib.zstdDecompressSync(buf.subarray(parts[i], end))); } catch {}
      }
      text = Buffer.concat(slices).toString('utf8');
    } else {
      text = fs.readFileSync(newest.file, 'utf8');
    }
    const cfg = scanText(text);
    if (!cfg) { console.log(JSON.stringify({ ok: false, error: 'NO_MODEL_METADATA', sessionId: path.basename(path.dirname(newest.file)) })); return; }
    console.log(JSON.stringify({
      ok: true, provider: cfg.provider, model: cfg.model, reasoningEffort: cfg.reasoningEffort,
      sessionId: path.basename(path.dirname(newest.file)), updatedAt: Math.round(newest.mtime),
    }));
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: 'READ_FAILED: ' + String(err && err.message || err) }));
  }
}
main();
