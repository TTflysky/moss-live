#!/usr/bin/env node
// moss-pc-agent: 本地 MCP JSON-RPC 服务，把 Windows 电脑操作暴露成工具给 moss-live 手机端桥接。
// 运行：node moss-pc-agent.mjs

import { DesktopTasks, Workflows, planLines } from './tasks.mjs';
import { nativeWorker } from './native.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createWinFlow } from './skydive-pc/src/win-flow.mjs';
import { shortcut as parseDesktopShortcut } from './skydive-pc/src/commands.js';
import { createDshSdkSession } from './dsh-sdk-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.MOSS_PC_CONFIG || path.join(__dirname, 'config.json');
const PS1 = path.join(__dirname, 'ui-tools.ps1');
const DAEMON = path.join(__dirname, 'ui-daemon.ps1');

const defaults = {
  host: '0.0.0.0',
  port: 8788,
  token: 'moss-local-change-me',
  workspace: path.join(os.homedir(), 'moss-workspace'),
  allowShell: false,
  ffmpegPath: 'D:\\ffmpeg\\bin\\ffmpeg.exe',
};

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return { ...defaults, ...raw };
  } catch (err) {
    console.warn(`[moss-pc] 读取 ${CONFIG_PATH} 失败，使用默认配置：${err.message}`);
    return { ...defaults };
  }
}

const config = loadConfig();
const WORKSPACE = path.resolve(config.workspace || defaults.workspace);
try { fs.mkdirSync(WORKSPACE, { recursive: true }); } catch {}

const dshSession = createDshSdkSession({
  getConfig: () => config.dsh || {},
  defaultCwd: WORKSPACE,
});
dshSession.startProbe();
const tasks = new DesktopTasks();
const workflows = new Workflows(path.join(path.dirname(CONFIG_PATH), 'workflows.json'));
let observation;
function endObservation(action) {
  if (!observation) return;
  clearTimeout(observation.timer);
  observation = null;
  native.request({ Action: 'unobserve' });
  workflows.change({ action });
}
async function observeApplications() {
  if (observation || workflows.recording) throw Error('ALREADY_RECORDING');
  if (!native.state.ready) throw Error('NATIVE_OFFLINE');
  workflows.change({ action: 'record' });
  const session = observation = {};
  try {
    await apps();
    if (session !== observation) throw Error('OBSERVATION_CANCELLED');
    const start = await native.request({ Action: 'observe' });
    if (!start.ok || session !== observation) throw Error('OBSERVATION_CANCELLED');
    session.origin = start.window;
    session.timer = setTimeout(() => {
      if (session === observation) endObservation(workflows.recording.length ? 'finish' : 'discard');
    }, 300000);
  } catch (err) {
    if (session === observation) endObservation('discard');
    throw err;
  }
}
const native = nativeWorker(config.nativeWorker === false ? null : path.join(__dirname, 'DesktopWorker.exe'), reason => {
  if (reason === 'DOUBLE_ESCAPE' || tasks.active?.armed) stopDshAgent(reason);
  if (reason === 'TAKEOVER_DISCONNECTED') endObservation('discard');
}, event => {
  if (observation?.origin != null && event.window !== observation.origin) {
    workflows.observeApplication(event.app, appsCache);
  }
});
let appsCache = [];
let appsUpdated = 0;
let refreshing;
async function apps(query = '', all = false) {
  if (Date.now() - appsUpdated > 300000) {
    refreshing ??= runPowerShellOneShot(PS1, { Action: 'listapps', Max: 4096 }).then(result => {
      if (!result.ok) throw Error(result.error);
      appsCache = [].concat(result.apps || []);
      appsUpdated = Date.now();
    }).finally(() => { refreshing = null; });
    await refreshing;
  }
  const q = String(query).trim().toLowerCase();
  const matches = appsCache.filter(a => [a.name, a.appid].some(s => String(s).toLowerCase().includes(q)));
  const items = all ? matches : matches.slice(0, 40);
  return { ok: true, count: items.length, apps: items, updatedAt: appsUpdated };
}

const taskTelemetry = [];
function deriveTiming(metric) {
  const { startedAt, speechEnd, firstActionMs, firstDispatchMs, stoppedAt, stopSent, finishedAt } = metric;
  if (Number.isFinite(speechEnd)) {
    if (Number.isFinite(firstActionMs)) metric.speechToActionMs = startedAt + firstActionMs - speechEnd;
    if (Number.isFinite(firstDispatchMs)) metric.speechToDispatchMs = startedAt + firstDispatchMs - speechEnd;
  }
  if (Number.isFinite(stoppedAt)) {
    if (Number.isFinite(stopSent)) metric.stopToGateMs = stoppedAt - stopSent;
    metric.stopToFinishMs = finishedAt - stoppedAt;
  }
}

function recordTaskMetric(metric) {
  deriveTiming(metric);
  taskTelemetry.push({ ...metric, at: Date.now() });
  if (taskTelemetry.length > 500) taskTelemetry.splice(0, taskTelemetry.length - 500);
}

// 最近一次截图的坐标映射：模型给出的坐标是截图图片像素，转换成电脑屏幕坐标
let lastScreenMeta = null;

function toScreenCoords(x, y) {
  const ix = Number(x);
  const iy = Number(y);
  if (!Number.isFinite(ix) || !Number.isFinite(iy)) throw new Error('坐标无效');
  const m = lastScreenMeta;
  if (m && m.imageWidth > 0 && m.imageHeight > 0) {
    return {
      x: Math.round(m.screenX + ix * m.screenWidth / m.imageWidth),
      y: Math.round(m.screenY + iy * m.screenHeight / m.imageHeight),
      imageX: Math.round(ix),
      imageY: Math.round(iy),
    };
  }
  return { x: Math.round(ix), y: Math.round(iy), imageX: Math.round(ix), imageY: Math.round(iy) };
}

let screenInfoPromise = null;
function getScreenInfo() {
  if (!screenInfoPromise) {
    screenInfoPromise = runPowerShellFile(PS1, { Action: 'screeninfo' }, 8000).then((r) => {
      if (r && r.ok) return r;
      screenInfoPromise = null;
      return { ok: false, error: (r && r.error) || 'SCREEN_INFO_FAILED' };
    }).catch((err) => {
      screenInfoPromise = null;
      return { ok: false, error: err.message };
    });
  }
  return screenInfoPromise;
}

function clampInt(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

function resolvePath(p) {
  const raw = String(p || '').trim();
  if (!raw) throw new Error('路径为空');
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(WORKSPACE, raw);
}

function runPowerShellOneShot(script, args = [], timeoutMs = 15000) {
  return new Promise((resolve) => {
    const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', script];
    for (const [k, v] of Object.entries(args)) {
      if (v === undefined || v === null || v === '') continue;
      psArgs.push('-' + k, String(v));
    }
    let stdout = '';
    let stderr = '';
    let finished = false;
    const child = spawn('powershell.exe', psArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (finished) return;
      try { child.kill(); } catch {}
      finished = true;
      resolve({ ok: false, error: 'POWERSHELL_TIMEOUT' });
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); if (stdout.length > 16000000) stdout = stdout.slice(-16000000); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok: false, error: 'SPAWN_ERROR: ' + err.message });
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const text = stdout.trim().replace(/^\uFEFF/, '');
      const start = text.indexOf('{');
      const candidate = start > 0 ? text.slice(start) : text;
      try {
        resolve(JSON.parse(candidate));
      } catch {
        resolve({
          ok: false,
          error: 'BAD_PS_OUTPUT',
          exitCode: code,
          stdout: (stdout + '\n' + stderr).trim().slice(0, 4000),
        });
      }
    });
  });
}

let psDaemon = null;
let psBuffer = '';
let psPending = null;
let psQueue = Promise.resolve();
let psDaemonStderr = '';

function startPsDaemon() {
  if (psDaemon && psDaemon.exitCode === null) return psDaemon;
  psBuffer = '';
  psDaemonStderr = '';
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-File', DAEMON], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  psDaemon = child;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (psDaemon !== child) return;
    psBuffer += chunk;
    let idx;
    while ((idx = psBuffer.indexOf('\n')) >= 0) {
      const line = psBuffer.slice(0, idx).trim();
      psBuffer = psBuffer.slice(idx + 1);
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        console.warn('[moss-pc] helper non-json:', line.slice(0, 200));
        continue;
      }
      const pending = psPending;
      psPending = null;
      if (pending) pending.finish(obj);
    }
  });
  child.stderr.on('data', (d) => {
    psDaemonStderr = (psDaemonStderr + d).slice(-2000);
  });
  child.on('error', (err) => {
    console.warn('[moss-pc] helper spawn error:', err.message);
  });
  child.stdin.on('error', () => child.kill());
  child.on('exit', (code, signal) => {
    if (psDaemon !== child) return;
    psDaemon = null;
    const pending = psPending;
    psPending = null;
    if (pending) pending.finish({ ok: false, error: 'HELPER_EXITED:' + String(code) + ':' + String(signal) });
  });
  return child;
}

function daemonSend(args, timeoutMs) {
  return new Promise((resolve) => {
    const child = startPsDaemon();
    let settled = false;
    let timer = null;
    const finish = (obj) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (psPending && psPending.finish === finish) psPending = null;
      resolve(obj);
    };
    if (psPending) {
      finish({ ok: false, error: 'HELPER_BUSY' });
      return;
    }
    psPending = { finish };
    timer = setTimeout(() => {
      finish({ ok: false, error: 'HELPER_TIMEOUT' });
      if (psDaemon === child) psDaemon = null;
      try { child.kill(); } catch {}
    }, timeoutMs);
    try {
      child.stdin.write(JSON.stringify(args) + '\n', 'utf8');
    } catch (err) {
      finish({ ok: false, error: 'HELPER_WRITE: ' + err.message });
    }
  });
}

function daemonRequest(args, timeoutMs = 15000) {
  const task = tasks.current;
  const job = psQueue.then(async () => {
    if (task?.stopped || (task?.paused && task.state.tool === 'ask_dsh_agent') || (task && tasks.active !== task)) return { ok: false, error: 'STOPPED_BY_USER' };
    const action = !['listapps','listwindows','snapshot','screeninfo','screenshot'].includes(args.Action);
    const state = task?.state;
    if (action && state) {
      state.firstDispatchMs ??= Date.now() - state.startedAt;
      if (Number.isFinite(args.X) && Number.isFinite(args.Y)) {
        state.marker = { x: args.X, y: args.Y, at: Date.now() };
      }
    }
    let result;
    if (args.Action === 'mark') {
      result = await native.request(args);
    } else if (native.state.ready && ['movexy','clickxy','scrollxy','screeninfo','listwindows'].includes(args.Action)) {
      result = await native.request(args);
    } else if (native.state.ready && args.Action === 'openapp' && !args.AppArgs && appsUpdated > Date.now() - 300000 &&
        appsCache.filter(a => a.name === args.Target).length === 1) {
      const app = appsCache.find(a => a.name === args.Target);
      result = await native.request({ Action: 'launch', AppId: app.appid });
      if (result.ok) Object.assign(result, { target: app.name, started: app.name, appName: app.name });
    } else result = await daemonSend(args, timeoutMs);
    if (action && state && result.ok) {
      state.firstActionMs ??= Date.now() - state.startedAt;
      if (args.Action === 'click' && Number.isFinite(result.x) && Number.isFinite(result.y)) {
        state.marker = { x: result.x, y: result.y, at: Date.now() };
      }
    }
    return result;
  });
  psQueue = job.catch(() => undefined);
  return job;
}

// 所有 ui-tools.ps1 动作走常驻进程；仅其它脚本（如有）保留一次性 spawn 路径。
function runPowerShellFile(script, args = [], timeoutMs = 15000) {
  if (path.resolve(script) === path.resolve(PS1)) return daemonRequest(args, timeoutMs);
  return runPowerShellOneShot(script, args, timeoutMs);
}

function stopPsDaemon() {
  try {
    if (psDaemon) {
      try { psDaemon.stdin.end(); } catch {}
      try { psDaemon.kill(); } catch {}
    }
  } catch {}
  psDaemon = null;
}

process.on('exit', () => { native.close(); stopPsDaemon(); try { dshSession.shutdown(); } catch {} });
process.on('SIGINT', () => { stopPsDaemon(); try { dshSession.shutdown(); } catch {}; process.exit(0); });
process.on('SIGTERM', () => { stopPsDaemon(); try { dshSession.shutdown(); } catch {}; process.exit(0); });


function runShell(command) {
  return new Promise((resolve) => {
    if (!config.allowShell) {
      resolve({ ok: false, error: 'SHELL_DISABLED', hint: '在 desktop/config.json 里把 allowShell 改成 true 后重启电脑端' });
      return;
    }
    if (!command || !String(command).trim()) {
      resolve({ ok: false, error: 'EMPTY_COMMAND' });
      return;
    }
    let stdout = '';
    let stderr = '';
    let finished = false;
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', String(command)], {
      cwd: WORKSPACE,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (finished) return;
      try { child.kill(); } catch {}
      finished = true;
      resolve({ ok: false, error: 'COMMAND_TIMEOUT', stdout: stdout.slice(-8000), stderr: stderr.slice(-8000) });
    }, 25000);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); if (stdout.length > 100000) stdout = stdout.slice(-100000); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); if (stderr.length > 100000) stderr = stderr.slice(-100000); });
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, exitCode: code, stdout: stdout.slice(-20000), stderr: stderr.slice(-20000) });
    });
  });
}

const winFlow = createWinFlow({
  runAction: (args, timeoutMs) => runPowerShellFile(PS1, args, timeoutMs || 8000),
  getScreenInfo,
  changes: native,
  boundary: (lines, i) => tasks.boundary(lines, i),
});

const TOOLS = [
  {
    name: 'pc_list_windows',
    description: '列出电脑上当前有可见窗口的程序（pid、进程名、窗口标题）。操作电脑前先看窗口列表。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'pc_ui_snapshot',
    description: '读取 Windows 当前活动窗口（或指定标题窗口）的 UI 自动化控件树：索引、类型、名称、AutomationId、位置和是否可用。用它理解界面后决定点哪个控件。',
    inputSchema: {
      type: 'object',
      properties: {
        maxElements: { type: 'integer', description: '最多返回控件数，1-120，默认 80' },
        windowTitle: { type: 'string', description: '可选：窗口标题包含的文字；省略取当前前台窗口' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'pc_click_control',
    description: '点击标准 Windows 窗口里的控件：优先按 name 精确匹配控件名称，或按 automationId 匹配；支持 invoke/select/toggle，找不到动作时按控件中心坐标点击。桌面图标、自绘界面、浏览器网页内部控件找不到时，改用 pc_screenshot + pc_mouse_click。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '控件可见名称（如“发送”“搜索”）' },
        automationId: { type: 'string', description: '控件 AutomationId（可选）' },
        index: { type: 'integer', description: '同名控件中的第几个，从 0 开始' },
        windowTitle: { type: 'string', description: '可选：目标窗口标题包含的文字' },
      },
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_screenshot',
    description: '截取当前电脑主屏幕并返回真实屏幕图片（MCP image content，约 1920×1080 JPEG）以及画面尺寸/坐标基准。操作画图、浏览器或自绘界面前，先调用本工具观察当前屏幕；图片坐标与桌面屏幕像素一致，之后用 pc_mouse_click / pc_mouse_drag 等操作，再调用本工具确认变化。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'pc_list_apps',
    description: '列出/搜索 Windows 开始菜单里可启动的应用（Get-StartApps：包含普通程序和 UWP 应用的显示名 + AppID）。打开程序前不确定准确名称时可先调用本工具。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：应用显示名或 AppID 关键词，例如“微信”“记事本”“chrome”' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'pc_flow',
    description: '在电脑上一次性执行多步固定计划并自动验证（dsh-skydive fork 的 Windows 通用流程引擎，走常驻 Helper）。plan 每行一步，支持：window 窗口标题片段 / open 目标路径或URL [| 启动参数] / focus [窗口标题] / ready 窗口标题 / mark X Y 仅标注 / find 控件名称 / invoke 元素序号或ID / click 元素ID 或整屏千分比坐标(0-999) [double|right] / type 文字 / paste 文字 / key 组合键(ctrl+s 等) / scroll up|down 行数 / wait 毫秒(1-2000) / expect 界面文字 / activate / show / done / refresh。失败即停；返回每步回执和最终 ui 快照。多步连续操作（填表、菜单、对话框）优先一次调用它；单步或视觉坐标点击继续用 pc_click_control / pc_mouse_*。',
    inputSchema: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: '每行一步的计划，例如 window 窗口标题\\nfind 控件名称\\ntype 内容\\nkey ctrl+s\\nexpect 结果\\ndone' },
        window: { type: 'string', description: '可选：初始目标窗口标题片段（也可用 window 指令设置）' },
      },
      required: ['plan'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_mouse_move',
    description: '把鼠标移动到指定位置。x/y 用最近一次 pc_screenshot 图片的像素坐标（没有截图时按屏幕像素）。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'integer', description: '截图图片 X 坐标' },
        y: { type: 'integer', description: '截图图片 Y 坐标' },
      },
      required: ['x', 'y'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_mouse_click',
    description: '按坐标点击鼠标（左键/右键/中键，支持单击/双击）。x/y 用最近一次桌面视频画面（画面叠加 10×10 网格）的像素坐标；点击桌面图标、任务栏、自绘界面、网页元素都可用。标准窗口控件优先用 pc_ui_snapshot + pc_click_control。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'integer', description: '视频画面 X 坐标' },
        y: { type: 'integer', description: '视频画面 Y 坐标' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: '按键，默认 left' },
        count: { type: 'integer', description: '点击次数，1 或 2（双击），默认 1' },
      },
      required: ['x', 'y'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_mouse_drag',
    description: '按住鼠标左键从 (x1,y1) 拖到 (x2,y2)，适合拖动窗口、滚动条、滑块、选中文本。坐标用最近一次 pc_screenshot 图片像素。',
    inputSchema: {
      type: 'object',
      properties: {
        x1: { type: 'integer' },
        y1: { type: 'integer' },
        x2: { type: 'integer' },
        y2: { type: 'integer' },
        durationMs: { type: 'integer', description: '拖动时长，默认 300ms' },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_scroll',
    description: '把鼠标移到指定坐标并滚动滚轮。坐标用最近一次 pc_screenshot 图片像素；delta 正数向上、负数向下（1 表示一格）。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'integer' },
        y: { type: 'integer' },
        delta: { type: 'integer', description: '滚动格数，正上负下' },
      },
      required: ['x', 'y', 'delta'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_type_text',
    description: '把一段文本输入当前焦点控件（用剪贴板粘贴，支持中文）。先确保目标输入框已聚焦。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要输入的完整文本' } },
      required: ['text'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_press_key',
    description: '发送键盘按键，SendKeys 语法：ENTER、TAB、ESC、^s（Ctrl+S）、%{F4}（Alt+F4）、{DOWN} 等。',
    inputSchema: {
      type: 'object',
      properties: { keys: { type: 'string', description: 'SendKeys 按键串' } },
      required: ['keys'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_open_app',
    description: '在电脑上打开程序、文件或网址。target 可直接传 Windows 应用显示名（任意 Get-StartApps 应用：自动解析开始菜单/AppID/UWP 快捷方式，如“微信”“记事本”“Chrome”等），也可传 exe 路径、文件名、https:// 链接或文件夹路径；args 可选参数。不确定显示名时先调用 pc_list_apps({query})。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '要打开的程序/文件/网址' },
        args: { type: 'string', description: '可选启动参数' },
      },
      required: ['target'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'pc_read_file',
    description: '读取电脑上的文本文件内容。相对路径基于配置的 workspace 目录。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径（绝对路径或相对 workspace）' },
        maxChars: { type: 'integer', description: '最多返回字符数，默认 12000，最大 30000' },
      },
      required: ['path'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'pc_write_file',
    description: '把文本写入电脑上的文件（覆盖；父目录会自动创建）。相对路径基于配置的 workspace 目录。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径（绝对路径或相对 workspace）' },
        content: { type: 'string', description: '完整文件内容' },
      },
      required: ['path', 'content'],
    },
    annotations: { readOnlyHint: false },
  },
];

if (config.allowShell) {
  TOOLS.push({
    name: 'pc_run_command',
    description: '在电脑上执行一条 PowerShell 命令（config.allowShell=true 时才可用），返回退出码和 stdout/stderr。',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string', description: '要执行的 PowerShell 命令' } },
      required: ['command'],
    },
    annotations: { readOnlyHint: false },
  });
}

const MOSS_TOOLS = [
  {
    name: 'desktop_quick',
    description: '将完全明确的单步桌面口令交给本机快速执行器。仅支持封闭白名单里的点击、输入、按键、缩放和滚动口令，不适合复合或含糊任务。',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '用户刚说出的完整、单一桌面操作口令' },
        window: { type: 'string', description: '可选目标窗口标题片段' },
        taskId: { type: 'string', description: '调用关联 ID，用于耗时诊断' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_apps',
    description: '读取本机应用索引，按名称查找已安装或可启动的 Windows 应用。此操作只读。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: '可选应用名称筛选词' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'desktop_open',
    description: '快速打开 Windows 应用、文件或网址，直接由本机执行，适合明确的单步启动指令。复杂、不确定或涉及多应用规划的电脑任务交给 ask_dsh_agent。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '应用显示名、可执行文件路径、文件/文件夹路径或 URL' },
        args: { type: 'string', description: '可选启动参数' },
        taskId: { type: 'string', description: '可选的调用关联 ID，用于耗时诊断' },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_flow',
    description: '通过本机 skydive-pc 流程引擎一次执行确定的 Windows 多步操作，每行一条受支持指令。适合目标清楚、步骤确定的操作。涉及不确定判断、跨应用搜索或复杂规划时使用 ask_dsh_agent。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start','status','pause','replace','resume','stop'], description: '默认 start。status 查询当前任务。控制需传 taskId。暂停到 paused 后可用 revision 替换剩余 plan 或 DSH 完整 objective，再 resume。' },
        objective: { type: 'string', description: '暂停后替换 DSH 任务的完整目标' },
        revision: { type: 'integer' },
        workflow: { type: 'string', description: '用户明确要求执行已保存工作流时，传入完整名称，替代 plan' },
        plan: { type: 'string', description: '新流程每行一步。ready 窗口标题 等待窗口，expect 标签 = 1 等待勾选。mark X Y 在主屏标注 0..999 的归一化位置，仅指示，不点击。' },
        background: { type: 'boolean', description: '异步受理，返回任务 ID。受理不等于执行完成。' },
        window: { type: 'string', description: '可选的目标窗口标题片段' },
        taskId: { type: 'string', description: '可选的调用关联 ID，用于耗时诊断' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ask_dsh_agent',
    description: '将需要不确定判断、跨应用探索、复杂规划或代码分析的电脑任务交给 DSH Harness。它会观察界面、规划、执行并验证。简单打开应用优先 desktop_open，确定步骤优先 desktop_flow。',
    inputSchema: {
      type: 'object',
      properties: {
        background: { type: 'boolean', description: '异步受理后使用 desktop_flow 的 status 查询状态' },
        objective: { type: 'string', description: '要 DSH Agent 在电脑上完成的任务，写清应用/窗口/目标与需要返回的结果' },
      },
      required: ['objective'],
    },
  },
];

let dshBusy = false;
let dshChild = null;
let dshStopCurrent = null;
async function runPcFlow(plan, windowTitle = '') {
  const lines = planLines(plan);
  const job = tasks.current;
  if (job && job.state.tool !== 'ask_dsh_agent' && !windowTitle) job.plan = lines;
  return winFlow.execute(plan, windowTitle, () => job?.stopped || (job?.paused && job.state.tool === 'ask_dsh_agent'));
}

function stopDshAgentLegacy() {
  tasks.stop();
  const stopper = dshStopCurrent;
  const child = dshChild;
  if (!stopper && !child) return false;
  if (stopper) {
    try { stopper(); } catch {}
    return true;
  }
  if (child) {
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 3000 }); } catch {}
    try { child.kill(); } catch {}
    return true;
  }
  return false;
}

function quoteCmdArg(value) {
  return '"' + String(value).replace(/"/g, '') + '"';
}

function stopDshAgent(reason) {
  endObservation('discard');
  const stopped = tasks.stop(reason);
  return dshSession.stop() || stopped;
}

function runDshAgent(args) {
  return tasks.runHarness(args.objective || '', objective => dshSession.ask({ ...args, objective }), () => dshSession.stop());
}

function runDshAgentLegacy(args) {
  return new Promise((resolve) => {
    const dsh = config.dsh && typeof config.dsh === 'object' ? config.dsh : {};
    if (dsh.enabled === false || !dsh.command) {
      resolve({ ok: false, error: 'DSH_NOT_CONFIGURED' });
      return;
    }
    const objective = String((args && args.objective) || '').trim();
    if (!objective) {
      resolve({ ok: false, error: 'EMPTY_OBJECTIVE' });
      return;
    }
    if (dshBusy) {
      resolve({ ok: false, error: 'DSH_AGENT_BUSY' });
      return;
    }
    dshBusy = true;
    const started = Date.now();
    const profile = String(dsh.profile || 'moss-dsh');
    const timeoutMs = Math.max(10000, Number(dsh.timeoutMs) || 180000);
    const workDir = path.resolve(dsh.cwd || WORKSPACE);
    const cliArgs = ['--profile', profile, '--json'];
    if (dsh.approvalPolicy) cliArgs.push('--approval-policy', String(dsh.approvalPolicy));
    if (dsh.permissionMode) cliArgs.push('--permission-mode', String(dsh.permissionMode));
    cliArgs.push('-'); // read the task from stdin
    const commandLine = [quoteCmdArg(dsh.command), ...cliArgs.map(quoteCmdArg)].join(' ');
    let child;
    try {
      child = spawn(commandLine, [], {
        shell: true,
        cwd: workDir,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      dshBusy = false;
      resolve({ ok: false, error: 'DSH_SPAWN_FAILED: ' + String(err.message || err) });
      return;
    }
    let finished = false;
    let stdoutBuf = '';
    let stderrText = '';
    let finalText = '';
    let sessionId = '';
    let sawFinal = false;
    let eventCount = 0;
    const textParts = [];
    const finish = (obj) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      dshBusy = false;
      if (dshChild === child) {
        dshChild = null;
        dshStopCurrent = null;
      }
      resolve({ ...obj, session_id: sessionId, elapsed_ms: Date.now() - started });
    };
    const killTree = () => {
      try { spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 3000 }); } catch {}
      try { child.kill(); } catch {}
    };
    dshChild = child;
    dshStopCurrent = () => {
      finish({ ok: false, error: 'DSH_STOPPED', stopped: true });
      killTree();
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: 'DSH_TIMEOUT', stderr: stderrText.slice(-1500) });
      killTree();
    }, timeoutMs);
    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const evt = JSON.parse(trimmed);
        eventCount++;
        if (evt.type === 'session' && evt.sessionId) sessionId = String(evt.sessionId);
        if (evt.type === 'text' && typeof evt.text === 'string') textParts.push(evt.text);
        if (evt.type === 'final') {
          sawFinal = true;
          if (typeof evt.text === 'string') finalText = evt.text;
          if (evt.sessionId) sessionId = String(evt.sessionId);
        }
        if (evt.type === 'error') {
          console.warn('[moss-pc] dsh error event:', JSON.stringify(evt).slice(0, 400));
        }
      } catch {
        // Non-JSON lines are diagnostics.
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        handleLine(line);
      }
    });
    child.stderr.on('data', (chunk) => { stderrText = (stderrText + chunk).slice(-4000); });
    child.on('error', (err) => {
      finish({ ok: false, error: 'DSH_SPAWN_FAILED: ' + String(err.message || err) });
    });
    child.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      const reply = (sawFinal ? finalText : textParts.join('')).trim();
      if (sawFinal) {
        finish({ ok: true, reply, events: eventCount, exit_code: code });
      } else {
        finish({
          ok: false,
          error: 'DSH_NO_FINAL',
          exit_code: code,
          events: eventCount,
          reply: reply.slice(0, 2000),
          stderr: stderrText.slice(-2000),
        });
      }
    });
    try {
      const desktopPath = path.resolve(dsh.desktopPath || path.join(os.homedir(), 'Desktop'));
      const taskText = `环境提示：Windows 当前用户的桌面文件夹路径是 ${desktopPath}。需要保存到桌面的文件，可以在保存对话框的文件名输入框直接填写完整路径，不要靠拖动文件或逐个目录导航。请用电脑 GUI 工具实际执行并验证结果。\n\n用户任务：${objective}`;
      child.stdin.write(taskText, 'utf8');
      child.stdin.end();
    } catch (err) {
      finish({ ok: false, error: 'DSH_STDIN_FAILED: ' + String(err.message || err) });
      killTree();
    }
    console.log(`[moss-pc] ask_dsh_agent start profile=${profile} cwd=${workDir}`);
  });
}

async function callTool(name, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'desktop_quick': {
      if (/[\r\n]/.test(a.command)) return { ok: false, error: 'INVALID_SHORTCUT' };
      const step = parseDesktopShortcut(String(a.command || ''));
      if (!step) return { ok: false, error: 'QUICK_COMMAND_NOT_SUPPORTED', fallback: 'desktop_flow 或 ask_dsh_agent' };
      let line;
      if (step.op === 'type') line = 'type ' + step.text;
      else if (step.op === 'find') line = 'find ' + step.text;
      else if (step.op === 'key') line = 'key ' + [...(step.mods || []), step.key].join('+');
      else if (step.op === 'scroll') {
        if (step.dx) return { ok: false, error: 'QUICK_HORIZONTAL_SCROLL_UNSUPPORTED' };
        const direction = step.dy > 0 ? 'up' : 'down';
        const amount = Math.max(Math.abs(step.dy), 1);
        line = 'scroll ' + direction + ' ' + amount;
      } else return { ok: false, error: 'QUICK_COMMAND_NOT_SUPPORTED' };
      return await runPcFlow(line + '\ndone', String(a.window || ''));
    }
    case 'desktop_apps':
      return apps(a.query);
    case 'pc_list_windows':
      return await runPowerShellFile(PS1, { Action: 'listwindows' });
    case 'pc_ui_snapshot':
      return await runPowerShellFile(PS1, {
        Action: 'snapshot',
        Max: a.maxElements || 80,
        WindowTitle: a.windowTitle || '',
      });
    case 'pc_click_control':
      return await runPowerShellFile(PS1, {
        Action: 'click',
        Name: a.name || '',
        AutomationId: a.automationId || '',
        Index: a.index === undefined ? '' : a.index,
        WindowTitle: a.windowTitle || '',
      });
    case 'pc_type_text':
      return await runPowerShellFile(PS1, { Action: 'type', Text: a.text || '' });
    case 'pc_list_apps':
      return apps(a.query);
    case 'pc_flow':
      return await runPcFlow(String(a.plan || ''), String(a.window || a.windowTitle || ''));
    case 'desktop_open':
      if (a.indexed) {
        await apps();
        if (a.args || appsCache.filter(app => app.name === a.target).length !== 1) return { ok: false, error: 'APP_NOT_UNIQUE' };
      }
      if (!a.args && tasks.current) tasks.current.plan = ['open ' + a.target];
      return await callTool('pc_open_app', { target: a.target, args: a.args });
    case 'desktop_flow':
      return await runPcFlow(String(a.plan || ''), String(a.window || ''));
    case 'ask_dsh_agent':
      return await runDshAgent(a);
    case 'pc_press_key':
      return await runPowerShellFile(PS1, { Action: 'key', Keys: a.keys || '' });
    case 'pc_open_app':
      return await runPowerShellFile(PS1, {
        Action: 'openapp',
        Target: a.target || '',
        AppArgs: a.args || '',
      });
    case 'pc_screenshot': {
      const info = await getScreenInfo();
      if (!info || !info.ok) return { ok: false, error: 'SCREEN_INFO_FAILED', detail: info };
      if (!lastScreenMeta) {
        lastScreenMeta = {
          imageWidth: Number(info.width),
          imageHeight: Number(info.height),
          screenX: Number(info.x) || 0,
          screenY: Number(info.y) || 0,
          screenWidth: Number(info.width),
          screenHeight: Number(info.height),
        };
      }
      return {
        ok: true,
        image_width: lastScreenMeta.imageWidth,
        image_height: lastScreenMeta.imageHeight,
        screen_x: lastScreenMeta.screenX,
        screen_y: lastScreenMeta.screenY,
        screen_width: lastScreenMeta.screenWidth,
        screen_height: lastScreenMeta.screenHeight,
        note: '桌面画面由实时视频流持续传入；鼠标工具坐标使用 image_width×image_height 的画面像素坐标。',
      };
    }
    case 'pc_mouse_move': {
      try {
        const c = toScreenCoords(a.x, a.y);
        const out = await runPowerShellFile(PS1, { Action: 'movexy', X: c.x, Y: c.y });
        return { ...out, imageX: c.imageX, imageY: c.imageY };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    case 'pc_mouse_click': {
      try {
        const c = toScreenCoords(a.x, a.y);
        const out = await runPowerShellFile(PS1, {
          Action: 'clickxy',
          X: c.x,
          Y: c.y,
          Button: a.button || 'left',
          Count: Math.max(1, Math.min(3, Number(a.count) || 1)),
        });
        return { ...out, imageX: c.imageX, imageY: c.imageY };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    case 'pc_mouse_drag': {
      try {
        const c1 = toScreenCoords(a.x1, a.y1);
        const c2 = toScreenCoords(a.x2, a.y2);
        const out = await runPowerShellFile(PS1, {
          Action: 'dragxy',
          X: c1.x,
          Y: c1.y,
          X2: c2.x,
          Y2: c2.y,
          DurationMs: Math.max(80, Math.min(3000, Number(a.durationMs) || 300)),
        });
        return { ...out, imageFrom: [c1.imageX, c1.imageY], imageTo: [c2.imageX, c2.imageY] };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    case 'pc_scroll': {
      try {
        const c = toScreenCoords(a.x, a.y);
        const out = await runPowerShellFile(PS1, {
          Action: 'scrollxy',
          X: c.x,
          Y: c.y,
          Delta: Math.max(-10, Math.min(10, Number(a.delta) || 1)),
        });
        return { ...out, imageX: c.imageX, imageY: c.imageY };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    case 'pc_read_file': {
      try {
        const p = resolvePath(a.path);
        const st = fs.statSync(p);
        if (!st.isFile()) return { ok: false, error: 'NOT_A_FILE' };
        const max = Math.max(1000, Math.min(30000, Number(a.maxChars) || 12000));
        const buf = fs.readFileSync(p);
        const text = buf.toString('utf8');
        return {
          ok: true,
          path: p,
          size: st.size,
          truncated: text.length > max,
          content: text.slice(0, max),
        };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    case 'pc_write_file': {
      try {
        const p = resolvePath(a.path);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const content = String(a.content === undefined ? '' : a.content);
        fs.writeFileSync(p, content, 'utf8');
        return { ok: true, path: p, bytes: Buffer.byteLength(content, 'utf8') };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    case 'pc_run_command':
      return await runShell(a.command || '');
    default:
      return { ok: false, error: 'UNKNOWN_TOOL', name };
  }
}

function controlTask(body) {
  if (body.action === 'status') {
    return { ok: true, task: tasks.status(body.taskId) };
  }
  if (body.action === 'stop') {
    if (!body.taskId || tasks.active?.state.taskId !== body.taskId) throw Error('STALE_TASK');
    return { ok: true, stopped: stopDshAgent(body.revised ? 'VOICE_REVISED' : 'STOPPED_BY_USER') };
  }
  return { ok: true, task: tasks.control(body) };
}

async function callToolWithTelemetry(name, args = {}, timing = {}, harnessChild = false) {
  if (name === 'desktop_flow' && args.action && args.action !== 'start') return controlTask(args);
  const tool = [...MOSS_TOOLS, ...TOOLS].find(t => t.name === name);
  if (tool?.annotations?.readOnlyHint) {
    const start = Date.now();
    const result = await callTool(name, args);
    recordTaskMetric({ tool: name, elapsedMs: Date.now() - start, ok: result?.ok !== false });
    return result;
  }
  if (observation) return { ok: false, error: 'LEARNING_IN_PROGRESS' };
  if (name === 'desktop_flow' && args.workflow) {
    const item = workflows.items.find(w => w.name === args.workflow);
    if (!item || args.plan) return { ok: false, error: 'CHECK_WORKFLOW_NAME' };
    args = { ...args, plan: item.plan };
  }
  if (name === 'desktop_flow' || name === 'pc_flow') planLines(args.plan);
  const execute = async () => {
    const job = tasks.current;
    if (name === 'desktop_flow' && args.workflow && /^open /m.test(args.plan)) {
      await apps();
      const targets = planLines(args.plan).filter(line => line.startsWith('open '));
      if (targets.some(line => appsCache.filter(app => app.name === line.slice(5)).length !== 1)) {
        return { ok: false, error: 'APP_NOT_UNIQUE' };
      }
    }
    if (args.takeover === true && !job.armed) {
      job.armed = true;
      if (!native.state.input || !(await native.request({ Action: 'arm' })).ok) return { ok: false, error: 'TAKEOVER_UNAVAILABLE' };
    }
    if (job.stopped) return { ok: false, error: 'STOPPED_BY_USER' };
    if (job.paused && name === 'ask_dsh_agent') {
      job.state.status = 'paused';
      await new Promise(resolve => { job.wake = resolve; });
      if (job.stopped) return { ok: false, error: 'STOPPED_BY_USER' };
      if (job.objective) args.objective = job.objective;
    }
    return callTool(name, args);
  };
  const finish = (state, result, job) => {
    const executed = result?.steps?.length ?? job.plan?.length;
    workflows.learn(result?.ok && !job.stopped ? job.plan?.slice(0, executed) : null);
    if (job.armed && native.state.ready) native.request({ Action: 'disarm' });
    const metric = { ...state, ok: result?.ok !== false };
    delete metric.marker;
    for (const key of ['speechEnd','subtitle','intentAt','modelToolAt','dispatch','syncErrorMs','replyAudioAt']) {
      if (Number.isFinite(timing?.[key])) metric[key] = timing[key];
    }
    recordTaskMetric(metric);
  };
  return tasks.run(name, args, execute, finish, ['desktop_flow','ask_dsh_agent'].includes(name) && args.background === true, harnessChild);
}

function rpcResult(id, result) {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}
function rpcError(id, code, message) {
  return JSON.stringify({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });
}

function authOk(req, urlObj) {
  if (!config.token) return true;
  const auth = req.headers['authorization'] || '';
  if (auth === 'Bearer ' + config.token) return true;
  const qt = urlObj ? urlObj.searchParams.get('token') : '';
  return !!qt && qt === config.token;
}

async function handleVideoStream(req, res, urlObj) {
  try {
    const info = await getScreenInfo();
    if (!info || !info.ok) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: false, error: 'SCREEN_INFO_FAILED', detail: info }));
      return;
    }
    const maxSide = clampInt(urlObj.searchParams.get('maxSide'), 320, 1920, 960);
    const fps = clampInt(urlObj.searchParams.get('fps'), 1, 15, 5);
    const bitrate = clampInt(urlObj.searchParams.get('bitrate'), 100, 4000, 800);
    let vw, vh;
    if (info.width >= info.height) {
      vw = Math.min(info.width, maxSide);
      vh = Math.round(info.height * vw / info.width / 2) * 2;
    } else {
      vh = Math.min(info.height, maxSide);
      vw = Math.round(info.width * vh / info.height / 2) * 2;
    }
    vw = Math.max(2, vw - (vw % 2));
    vh = Math.max(2, vh - (vh % 2));
    lastScreenMeta = {
      imageWidth: vw,
      imageHeight: vh,
      screenX: Number(info.x) || 0,
      screenY: Number(info.y) || 0,
      screenWidth: Number(info.width),
      screenHeight: Number(info.height),
    };
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'X-Pc-Video-Width': String(vw),
      'X-Pc-Video-Height': String(vh),
      'X-Pc-Screen-Width': String(info.width),
      'X-Pc-Screen-Height': String(info.height),
    });
    const ffmpegPath = config.ffmpegPath || 'ffmpeg';
    const args = [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'gdigrab', '-framerate', String(fps), '-i', 'desktop',
      '-vf', `scale=${vw}:${vh}:flags=fast_bilinear,drawgrid=w=iw/10:h=ih/10:t=1:c=white@0.18`,
      '-pix_fmt', 'yuv420p',
      '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-auto-alt-ref', '0',
      '-b:v', `${bitrate}k`, '-minrate', `${bitrate}k`, '-maxrate', `${bitrate}k`,
      '-g', String(fps),
      '-f', 'ivf', 'pipe:1',
    ];
    console.log(`[moss-pc] video start ${vw}x${vh} fps=${fps} bitrate=${bitrate}k remote=${req.socket.remoteAddress}`);
    const ff = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = Buffer.alloc(0);
    let headerSkipped = false;
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      try { ff.kill('SIGKILL'); } catch {}
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    ff.on('error', (err) => {
      console.warn('[moss-pc] ffmpeg spawn failed:', err.message);
      cleanup();
      try { if (!res.writableEnded) res.end(); } catch {}
    });
    ff.stderr.on('data', (d) => {
      const s = d.toString('utf8').trim();
      if (s) console.warn('[moss-pc] ffmpeg:', s.slice(0, 300));
    });
    ff.stdout.on('data', (chunk) => {
      if (closed) return;
      buf = Buffer.concat([buf, chunk]);
      if (!headerSkipped) {
        if (buf.length < 32) return;
        if (buf.toString('ascii', 0, 4) !== 'DKIF') {
          console.warn('[moss-pc] bad ivf header');
          cleanup();
          try { res.end(); } catch {}
          return;
        }
        buf = buf.subarray(32);
        headerSkipped = true;
      }
      while (buf.length >= 12) {
        const size = buf.readUInt32LE(0);
        if (size <= 0 || size > 2000000) {
          console.warn('[moss-pc] bad ivf frame size', size);
          cleanup();
          try { res.end(); } catch {}
          return;
        }
        if (buf.length < 12 + size) break;
        const frame = buf.subarray(12, 12 + size);
        const key = (frame[0] & 1) === 0;
        const rec = Buffer.allocUnsafe(5 + size);
        rec.writeUInt32BE(size, 0);
        rec[4] = key ? 1 : 0;
        frame.copy(rec, 5);
        buf = buf.subarray(12 + size);
        try {
          res.write(rec);
        } catch {
          cleanup();
          return;
        }
      }
    });
    ff.on('close', (code) => {
      console.log(`[moss-pc] ffmpeg exit code=${code}`);
      cleanup();
      try { if (!res.writableEnded) res.end(); } catch {}
    });
  } catch (err) {
    console.warn('[moss-pc] video handler failed:', err.message);
    try {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    } catch {}
  }
}

function consoleHtml() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MOSS × DSH 控制台</title>
<style>
:root{color-scheme:dark}body{margin:0;background:#08111f;color:#e7f0ff;font-family:"Segoe UI","Microsoft YaHei",sans-serif}
.wrap{display:grid;grid-template-rows:auto 1fr;height:100vh}
header{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 20px;border-bottom:1px solid #1c2a44;background:#0b1628}
.title{font-size:18px;font-weight:700;letter-spacing:.02em}.sub{color:#8da4c4;font-size:12px;margin-top:4px}
.badge{padding:5px 12px;border-radius:999px;font-size:12px;background:#172844;color:#9cc3ff}.badge.running{background:#123927;color:#7dffb2}.badge.error{background:#4a1721;color:#ff9aaa}
.stop{background:#d83a4a;color:#fff;border:0;border-radius:10px;padding:11px 24px;font-size:15px;font-weight:700;cursor:pointer}
.stop:active{transform:translateY(1px)}
main{display:grid;grid-template-columns:1.05fr .95fr;min-height:0}.pane{min-height:0;display:flex;flex-direction:column;padding:16px 18px;gap:10px}
.pane+.pane{border-left:1px solid #1c2a44}.meta{display:flex;flex-wrap:wrap;gap:10px 24px;font-size:13px;color:#b8c9e2}
.meta b{color:#eaf3ff}.task{background:#0d1a2f;border:1px solid #203251;border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.5;white-space:pre-wrap;max-height:90px;overflow:auto}
.logtitle{font-size:12px;color:#8da4c4;margin-top:2px}.log{flex:1;min-height:0;overflow:auto;background:#06101c;border:1px solid #1c2a44;border-radius:12px;padding:10px}
.entry{padding:7px 8px;border-bottom:1px solid rgba(40,61,94,.45);font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.entry:last-child{border-bottom:0}.kind{display:inline-block;min-width:64px;margin-right:6px;color:#7ea9e5;font-weight:600}.kind.assistant{color:#8dffbc}.kind.tool{color:#ffd27d}.kind.error,.kind.stop{color:#ff93a3}.kind.task{color:#9bc7ff}.time{color:#57708f;margin-right:6px;font-size:11px}
.screen{flex:1;min-height:0;background:#02060c;border:1px solid #22334e;border-radius:12px;overflow:hidden;display:flex;align-items:center;justify-content:center}
.screen img{width:100%;height:100%;object-fit:contain}.hint{font-size:11px;color:#7890ae}
@media(max-width:900px){main{grid-template-columns:1fr}.pane+.pane{border-left:0;border-top:1px solid #1c2a44}.screen{min-height:42vh}}
</style></head><body><div class="wrap">
<header><div><div class="title">MOSS × DSH 控制台</div><div class="sub">独立常驻 DSH 会话 · 只读实时画面只给用户看 · 急停不经过 MOSS</div></div><div style="display:flex;gap:12px;align-items:center"><span id="status" class="badge">空闲</span><button id="stop" class="stop">急停</button></div></header>
<main><section class="pane"><div class="meta"><span>会话：<b id="session">—</b></span><span>模型：<b id="model">—</b></span><span>进程：<b id="provider">—</b></span><span>已耗时：<b id="elapsed">—</b></span></div><div class="task" id="task">尚未收到 MOSS 任务</div><div class="logtitle">DSH 会话事件流</div><div class="log" id="log"></div></section>
<section class="pane"><div class="logtitle">电脑实时画面（用户监控）</div><div class="screen"><img id="screen" alt="电脑画面"></div><div class="hint" id="hint">正在连接电脑画面…</div></section></main>
</div><script>
const token=new URLSearchParams(location.search).get('token')||'';
const $=id=>document.getElementById(id);let lastSig='';let imgBusy=false;
function esc(s){return String(s==null?'':s)}
function statusText(s){return s==='running'?'执行中':s==='starting'?'启动中':s==='error'?'错误':s==='idle'?'空闲':s||'空闲'}
function render(st){
  const s=$('status'); s.textContent=statusText(st.status); s.className='badge '+(st.status==='running'?'running':st.status==='error'?'error':'');
  $('session').textContent=st.sessionId||'—'; $('model').textContent=st.model||'—'; $('provider').textContent=st.provider||'—';
  $('task').textContent=st.task||'尚未收到 MOSS 任务';
  if(st.startedAt){const d=Math.floor((Date.now()-st.startedAt)/1000);$('elapsed').textContent=Math.floor(d/60)+'m '+String(d%60).padStart(2,'0')+'s';}
  const logs=st.log||[]; const sig=logs.length+'|'+(logs.length?logs[logs.length-1].t:0);
  if(sig!==lastSig){lastSig=sig;const box=$('log');box.innerHTML='';for(const e of logs){const row=document.createElement('div');row.className='entry';const k=document.createElement('span');k.className='kind '+e.kind;k.textContent=e.kind;const tm=document.createElement('span');tm.className='time';tm.textContent=new Date(e.t).toLocaleTimeString();const tx=document.createElement('span');tx.textContent=esc(e.text);row.append(tm,k,tx);box.append(row);}box.scrollTop=box.scrollHeight;}
}
async function poll(){try{const r=await fetch('/console/state?token='+encodeURIComponent(token),{cache:'no-store'});const st=await r.json();render(st);}catch(e){}setTimeout(poll,450);}
function refreshScreen(){if(imgBusy)return;imgBusy=true;const im=$('screen');im.onload=()=>{imgBusy=false;$('hint').textContent='电脑实时画面 · 只给用户看';};im.onerror=()=>{imgBusy=false;$('hint').textContent='画面获取失败：检查电脑端 Agent 与网络';};im.src='/monitor.jpg?token='+encodeURIComponent(token)+'&t='+Date.now();}
$('stop').onclick=async()=>{try{await fetch('/agent/stop?token='+encodeURIComponent(token),{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}'});}catch(e){}};
setInterval(refreshScreen,700);refreshScreen();poll();
</script></body></html>`;
}

function readJsonBody(req, limit = 32768) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > limit) { reject(new Error('BODY_TOO_LARGE')); try { req.destroy(); } catch {} }
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (err) { reject(new Error('INVALID_JSON')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const send = (status, body, contentType = 'application/json; charset=utf-8') => {
    res.writeHead(status, {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  };
  if (req.method === 'OPTIONS') {
    send(204, '');
    return;
  }
  const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
  const urlPath = urlObj.pathname;
  if (req.method === 'GET' && (urlPath === '/health' || urlPath === '/')) {
    const dsh = dshSession.getState();
    send(200, JSON.stringify({ ok: true, name: 'moss-pc-agent', tools: TOOLS.length, mossTools: MOSS_TOOLS.map(t => t.name), workspace: WORKSPACE, shell: !!config.allowShell, helper: psDaemon ? 'persistent' : 'off', flow: 'skydive-pc', dsh: !!(config.dsh && config.dsh.enabled !== false && config.dsh.command), dshBusy: dshSession.isBusy(), dshProbe: { status: dsh.status, lastProbeAt: dsh.probeAt, recovering: dsh.recovering, recoveryAttempt: dsh.recoveryAttempt, error: dsh.error } }));
    return;
  }
  if (req.method === 'POST' && urlPath === '/telemetry') {
    if (!authOk(req, urlObj)) return send(401, JSON.stringify({ ok: false, error: 'unauthorized' }));
    try {
      const body = await readJsonBody(req);
      const metric = tasks.recent.get(body.taskId);
      if (!metric) throw Error('UNKNOWN_TASK');
      for (const key of ['speechEnd', 'clientReceived', 'clientElapsedMs', 'stopSent', 'replyAudioAt', 'modelToolAt', 'subtitle']) {
        if (Number.isFinite(body[key])) metric[key] = body[key];
      }
      const saved = taskTelemetry.findLast(t => t.taskId === body.taskId);
      if (saved) {
        Object.assign(saved, metric);
        delete saved.marker;
        deriveTiming(saved);
      }
      send(200, JSON.stringify({ ok: true }));
    } catch (err) { send(400, JSON.stringify({ ok: false, error: err.message })); }
    return;
  }
  if (req.method === 'GET' && urlPath === '/telemetry') {
    if (!authOk(req, urlObj)) { send(401, JSON.stringify({ ok: false, error: 'unauthorized' })); return; }
    const metrics = taskTelemetry.slice(-100);
    function distribution(key) {
      const values = metrics.map(item => item[key]).filter(Number.isFinite).sort((a, b) => a - b);
      const percentile = p => values[Math.ceil(p * values.length) - 1] ?? null;
      return { count: values.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
    }
    send(200, JSON.stringify({ ok: true, ...distribution('elapsedMs'),
      speechToAction: distribution('speechToActionMs'), speechToDispatch: distribution('speechToDispatchMs'),
      stopToGate: distribution('stopToGateMs'), metrics }));
    return;
  }
  if (req.method === 'GET' && urlPath === '/apps') {
    if (!authOk(req, urlObj)) { send(401, JSON.stringify({ ok: false, error: 'unauthorized' })); return; }
    const query = String(urlObj.searchParams.get('q') || '').slice(0, 120);
    apps(query, urlObj.searchParams.get('all') === '1').then((result) => send(200, JSON.stringify(result)))
      .catch((error) => send(500, JSON.stringify({ ok: false, error: String(error.message || error) })));
    return;
  }
  if (req.method === 'GET' && (urlPath === '/console' || urlPath === '/console/' || urlPath === '/cockpit' || urlPath === '/cockpit/')) {
    if (!authOk(req, urlObj)) { send(401, 'unauthorized', 'text/plain; charset=utf-8'); return; }
    try { send(200, fs.readFileSync(path.join(__dirname, 'cockpit.html'), 'utf8'), 'text/html; charset=utf-8'); }
    catch (err) { send(500, 'cockpit.html missing: ' + String(err.message || err), 'text/plain; charset=utf-8'); }
    return;
  }
  if (req.method === 'GET' && urlPath === '/cockpit.css') {
    try { send(200, fs.readFileSync(path.join(__dirname, 'cockpit.css'), 'utf8'), 'text/css; charset=utf-8'); }
    catch { send(404, '', 'text/css; charset=utf-8'); }
    return;
  }
  if (req.method === 'GET' && urlPath === '/cockpit.js') {
    try { send(200, fs.readFileSync(path.join(__dirname, 'cockpit.js'), 'utf8'), 'application/javascript; charset=utf-8'); }
    catch { send(404, '', 'application/javascript; charset=utf-8'); }
    return;
  }
  if (['/tasks', '/workflows', '/config/model', '/clock'].includes(urlPath)) {
    if (!authOk(req, urlObj)) { send(401, JSON.stringify({ ok: false, error: 'unauthorized' })); return; }
    const reply = body => send(200, JSON.stringify({ ok: true, ...body }));
    try {
      if (urlPath === '/clock') return reply({ now: Date.now() });
      const post = req.method === 'POST';
      const body = post ? await readJsonBody(req) : {};
      if (urlPath === '/tasks') {
        if (post && body.action === 'start') return reply(await callToolWithTelemetry('desktop_flow', {
          plan: body.plan, background: true, taskId: body.taskId, takeover: body.takeover === true,
        }));
        if (post) return reply(controlTask(body));
        const id = urlObj.searchParams.get('id');
        return reply({ task: id ? tasks.status(id) : tasks.state, native: native.state });
      }
      if (urlPath === '/workflows') {
        if (post && body.action === 'run') {
          const item = workflows.items.find(w => w.id === body.id);
          if (!item) throw Error('UNKNOWN_WORKFLOW');
          return reply(await callToolWithTelemetry('desktop_flow', { workflow: item.name, background: true, takeover: body.takeover === true }));
        }
        if (post && tasks.active && ['record','observe','finish'].includes(body.action)) throw Error('DESKTOP_BUSY');
        if (post && body.action === 'observe') await observeApplications();
        else if (post && observation && ['finish','discard'].includes(body.action)) endObservation(body.action);
        else if (post) workflows.change(body);
        if (!post && urlObj.searchParams.get('names') === '1') return reply({ names: workflows.items.map(item => item.name) });
        return reply({ observing: !!observation, readOnly: !!workflows.readOnly, draft: workflows.draft, items: workflows.items, recording: workflows.recording?.length ?? null });
      }
      const dsh = { ...config.dsh };
      if (post) {
        if (dshSession.isBusy()) throw Error('DSH_BUSY');
        const mode = body.modelMode;
        if (!['custom', 'voice', 'follow'].includes(mode)) throw Error('INVALID_MODE');
        const model = String(body.model || '').trim().slice(0, 160);
        const provider = String(body.provider || dsh.provider || 'magpie').trim().slice(0, 64);
        const effort = String(body.reasoningEffort || (mode === 'voice' ? 'low' : 'high'));
        if (!['off','minimal','low','medium','high','xhigh','max'].includes(effort)) throw Error('INVALID_EFFORT');
        if (mode !== 'follow' && !model) throw Error('MODEL_REQUIRED');
        dsh.modelMode = mode;
        if (mode === 'voice') Object.assign(dsh, { voiceModel: model, voiceProvider: provider, voiceEffort: effort });
        if (mode === 'custom') Object.assign(dsh, { model, provider, reasoningEffort: effort });
        const disk = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};
        fs.writeFileSync(CONFIG_PATH + '.tmp', JSON.stringify({ ...disk, dsh }, null, 2) + '\n', 'utf8');
        fs.renameSync(CONFIG_PATH + '.tmp', CONFIG_PATH);
        config.dsh = dsh;
        dshSession.reset();
        dshSession.prewarm();
      }
      return reply({ resolved: await dshSession.describeModel(), config: {
        modelMode: dsh.modelMode || 'follow', provider: dsh.provider || 'magpie', model: dsh.model || '',
        reasoningEffort: dsh.reasoningEffort || 'high', voiceProvider: dsh.voiceProvider || dsh.provider || 'magpie',
        voiceModel: dsh.voiceModel || 'wb2api/cn:deepseek-v4.1-flash', voiceEffort: dsh.voiceEffort || 'low',
      } });
    } catch (err) { send(400, JSON.stringify({ ok: false, error: err.message })); }
    return;
  }
  if (req.method === 'GET' && urlPath === '/console/state') {
    if (!authOk(req, urlObj)) {
      send(401, JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    const st = dshSession.getState();
    const monToken = encodeURIComponent(config.token || '');
    send(200, JSON.stringify({
      ...st,
      busy: dshSession.isBusy() || !!tasks.active,
      desktopTask: tasks.state, native: native.state, draftId: workflows.draft?.id, observing: !!observation, recording: workflows.recording?.length ?? null,
      latestMetric: taskTelemetry.findLast(m => m.speechToActionMs != null) || taskTelemetry.at(-1),
      probe: { lastProbeAt: st.probeAt, recovering: st.recovering, recoveryAttempt: st.recoveryAttempt },
      monitor_url: '/monitor.jpg?token=' + monToken,
      agent: {
        ok: true, workspace: WORKSPACE, shell: !!config.allowShell,
        helper: psDaemon ? 'persistent' : 'off', flow: 'skydive-pc',
        tools: TOOLS.length, mossTools: MOSS_TOOLS.map(t => t.name), desktopTools: MOSS_TOOLS.filter(t => t.name.startsWith('desktop_')).map(t => t.name), harness: 'optional-dsh',
      },
    }));
    return;
  }
  if (req.method === 'GET' && urlPath === '/screen') {
    if (!authOk(req, urlObj)) {
      send(401, JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    (async () => {
      const info = await getScreenInfo();
      send(200, JSON.stringify(info || { ok: false }));
    })();
    return;
  }
  if (req.method === 'GET' && urlPath === '/monitor.jpg') {
    if (!authOk(req, urlObj)) {
      send(401, JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    runPowerShellFile(PS1, { Action: 'screenshot' }, 8000).then((r) => {
      if (!r || !r.ok || !r.image_base64) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: false, error: (r && r.error) || 'MONITOR_CAPTURE_FAILED' }));
        return;
      }
      const buf = Buffer.from(String(r.image_base64), 'base64');
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(buf);
    }).catch((err) => {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: String(err && err.message || err) }));
    });
    return;
  }
  if (req.method === 'GET' && urlPath === '/video') {
    if (!authOk(req, urlObj)) {
      send(401, JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    handleVideoStream(req, res, urlObj);
    return;
  }
  if ((req.method === 'POST' || req.method === 'GET') && (urlPath === '/agent/stop' || urlPath === '/stop-agent')) {
    if (!authOk(req, urlObj)) {
      send(401, JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }
    const taskId = tasks.active?.state.taskId;
    const stopped = stopDshAgent();
    send(200, JSON.stringify({ ok: true, stopped, taskId }));
    return;
  }
  if (req.method !== 'POST' || (urlPath !== '/mcp' && urlPath !== '/agent-mcp' && urlPath !== '/')) {
    send(404, JSON.stringify({ error: 'not_found' }));
    return;
  }
  const isAgentMcp = urlPath === '/agent-mcp';
  if (!authOk(req, urlObj)) {
    send(401, rpcError(null, -32001, 'unauthorized'));
    return;
  }
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 2 * 1024 * 1024) {
      try { req.destroy(); } catch {}
    }
  });
  req.on('end', async () => {
    let msg;
    try {
      msg = JSON.parse(body || '{}');
    } catch {
      send(400, rpcError(null, -32700, 'parse_error'));
      return;
    }
    const id = msg.id;
    const method = String(msg.method || '');
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    try {
      if (method === 'initialize') {
        send(200, rpcResult(id, {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'moss-pc-agent', version: '1.0.0' },
        }));
        return;
      }
      if (method === 'notifications/initialized' || method === 'ping') {
        send(200, rpcResult(id, {}));
        return;
      }
      if (method === 'tools/list') {
        send(200, rpcResult(id, { tools: isAgentMcp ? TOOLS : MOSS_TOOLS }));
        return;
      }
      if (method === 'tools/call') {
        const name = String(params.name || '');
        const session = req.headers['x-moss-dsh-session'];
        if (isAgentMcp && session && !dshSession.acceptsTool(session)) {
          send(200, rpcError(id, -32002, 'DSH_SESSION_INACTIVE'));
          return;
        }
        const registry = isAgentMcp ? TOOLS : MOSS_TOOLS;
        const tool = registry.find((t) => t.name === name);
        if (!tool) {
          send(200, rpcResult(id, { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'UNKNOWN_TOOL', name }) }], isError: true }));
          return;
        }
        if (isAgentMcp && name === 'pc_screenshot') {
          const shot = await runPowerShellFile(PS1, { Action: 'screenshot', ImageMax: 1920 }, 8000);
          if (!shot || !shot.ok || !shot.image_base64) {
            send(200, rpcResult(id, { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: (shot && shot.error) || 'SCREENSHOT_FAILED' }) }], isError: true }));
            return;
          }
          const iw = Number(shot.image_width) || 0;
          const ih = Number(shot.image_height) || 0;
          lastScreenMeta = {
            imageWidth: iw,
            imageHeight: ih,
            screenX: Number(shot.screen_x) || 0,
            screenY: Number(shot.screen_y) || 0,
            screenWidth: Number(shot.screen_width) || iw,
            screenHeight: Number(shot.screen_height) || ih,
          };
          const meta = {
            ok: true, image_width: iw, image_height: ih,
            screen_x: lastScreenMeta.screenX, screen_y: lastScreenMeta.screenY,
            screen_width: lastScreenMeta.screenWidth, screen_height: lastScreenMeta.screenHeight,
            note: '图片坐标与桌面屏幕像素一致；用 pc_mouse_click / pc_mouse_drag 操作后再截图确认。',
          };
          send(200, rpcResult(id, { content: [
            { type: 'text', text: JSON.stringify(meta) },
            { type: 'image', data: shot.image_base64, mimeType: 'image/jpeg' },
          ] }));
          return;
        }
        const output = await callToolWithTelemetry(name, params.arguments || {}, params._meta?.timing, !!(isAgentMcp && session));
        const text = typeof output === 'string' ? output : JSON.stringify(output);
        send(200, rpcResult(id, { content: [{ type: 'text', text }] }));
        return;
      }
      send(200, rpcError(id, -32601, 'method_not_found'));
    } catch (err) {
      send(200, rpcError(id, -32603, String(err && err.message || err)));
    }
  });
});

server.listen(config.port, config.host, () => {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(ifaces)) {
    for (const it of list || []) {
      if (it && it.family === 'IPv4' && !it.internal) ips.push(it.address);
    }
  }
  console.log(`[moss-pc] 监听 ${config.host}:${config.port}  workspace=${WORKSPACE}  shell=${config.allowShell ? 'on' : 'off'}`);
  console.log(`[moss-pc] 手机设置填写地址：`);
  for (const ip of ips) console.log(`  http://${ip}:${config.port}/mcp`);
  console.log(`  （本机测试）http://127.0.0.1:${config.port}/mcp`);
  console.log(`[moss-pc] token=${config.token ? '已设置' : '空'}`);
  apps().catch(() => {});
  const warmStart = Date.now();
  daemonRequest({ Action: 'screeninfo' }, 8000).then((r) => {
    if (r && r.ok) console.log(`[moss-pc] persistent helper ready in ${Date.now() - warmStart}ms`);
    else console.warn('[moss-pc] persistent helper warm failed:', r && r.error);
  }).catch((err) => console.warn('[moss-pc] persistent helper warm error:', err.message));
});
