#!/usr/bin/env node
// Open the local MOSS × DSH visual console in the default browser window.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let config = { port: 8788, token: '' };
try { config = { ...config, ...JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')) }; } catch {}
const url = `http://127.0.0.1:${config.port || 8788}/cockpit?token=${encodeURIComponent(config.token || '')}`;
const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start', '', url], {
  cwd: __dirname,
  detached: true,
  stdio: 'ignore',
  windowsHide: false,
});
child.unref();
console.log('Opening ' + url);
