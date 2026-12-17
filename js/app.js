// 界面层：只做 DOM、状态文案、时间线和设置持久化；协议细节全在 session.js。

import { createVoiceRouter } from './desktop-voice.js';
import { createOrb } from '/design/orb.js';
import { Session } from './session.js';
import { NativeSession, installNativeBridge, hasNativeBridge, getVoiceprintStatus } from './native-session.js';

const $ = (id) => document.getElementById(id);
const el = {
  stage: document.querySelector('.stage'),
  orb: $('orb'),
  orbState: $('orb-state'),
  orbTitle: $('orb-title'),
  orbHint: $('orb-hint'),
  chip: $('status-chip'),
  chipText: $('status-text'),
  stream: $('stream'),
  empty: $('stream-empty'),
  meta: $('session-meta'),
  audioTag: $('audio-tag'),
  metrics: $('metrics'),
  start: $('btn-start'),
  retry: $('btn-connection-retry'),
  mute: $('btn-mute'),
  fresh: $('btn-new'),
  hangup: $('btn-hangup'),
  settings: $('btn-settings'),
  monitorBtn: $('btn-monitor'),
  stopAgentBtn: $('btn-stop-agent'),
  monitorModal: $('monitor-modal'),
  monitorImg: $('monitor-img'),
  monitorClose: $('monitor-close'),
  monitorHint: $('monitor-hint'),
  sheet: $('sheet'),
  scrim: $('scrim'),
  close: $('sheet-close'),
  save: $('sheet-save'),
  reset: $('sheet-reset'),
  key: $('cfg-key'),
  keyHint: $('key-hint'),
  persona: $('cfg-persona'),
  language: $('cfg-language'),
  scenario: $('cfg-scenario'),
  voice: $('cfg-voice'),
  idle: $('cfg-idle'),
  wake: $('cfg-wake'),
  vpField: $('vp-field'),
  vpToggle: $('vp-toggle'),
  vpEnroll: $('vp-enroll'),
  vpStatus: $('vp-status'),
  vpLevel: $('cfg-vp-level'),
  vpPrompt: $('vp-prompt'),
  vpList: $('vp-list'),
  vpLive: $('vp-live'),
  vpProgress: $('vp-progress-bar'),
  vpLiveScore: $('vp-live-score'),
  scenarioDesc: $('cfg-scenario-desc'),
  videoBtn: $('btn-video'),
  videoCamera: $('video-camera'),
  videoScreen: $('video-screen'),
  videoOff: $('video-off'),
  videoStatus: $('video-status'),
  videoFps: $('cfg-video-fps'),
  videoBitrate: $('cfg-video-bitrate'),
  videoSide: $('cfg-video-side'),
  videoKey: $('cfg-video-key'),
  videoCameraFacing: $('cfg-video-camera'),
  videoFocus: $('cfg-video-focus'),
  videoInterval: $('cfg-video-interval'),
  videoQuality: $('cfg-video-quality'),
  outVolume: $('cfg-output-volume'),
  outSpeed: $('cfg-output-speed'),
  deliveryLead: $('cfg-delivery-lead'),
  memoryScope: $('cfg-memory-scope'),
  delegation: $('cfg-delegation'),
  userId: $('cfg-user-id'),
  sayText: $('cfg-say-text'),
  sayInterrupt: $('cfg-say-interrupt'),
  sayBtn: $('say-btn'),
  mossConsole: $('moss-console'),
  mossPricing: $('moss-pricing'),
  toolsEnabled: $('cfg-tools-enabled'),
  toolsExtra: $('cfg-tools-extra'),
  appendText: $('cfg-append-text'),
  appendThinking: $('append-thinking'),
  appendCommentary: $('append-commentary'),
  appendInstructions: $('append-instructions'),
  cancelResponse: $('cancel-response'),
  delegationObjective: $('cfg-delegation-objective'),
  delegationSubmit: $('delegation-submit'),
  delegationListBtn: $('delegation-list-btn'),
  delegationList: $('delegation-list'),
  fileIds: $('cfg-file-ids'),
  filesAttach: $('files-attach'),
  permStatus: $('perm-status'),
  permLocation: $('perm-location'),
  permAccessibility: $('perm-accessibility'),
  memoryEnabled: $('cfg-memory-enabled'),
  memoryExtract: $('memory-extract'),
  memoryClear: $('memory-clear'),
  memoryList: $('memory-list'),
  pcEnabled: $('cfg-pc-enabled'),
  pcVideo: $('cfg-pc-video'),
  deviceMode: $('cfg-device-mode'),
  pcUrl: $('cfg-pc-url'),
  pcToken: $('cfg-pc-token'),
  pcTest: $('pc-test'),
  pcStatus: $('pc-status'),
  toast: $('toast'),
  modelSub: $('model-sub'),
};

const STORE_KEY = 'moss-live.config.v1';

const DEFAULTS = {
  apiKey: '',
  personaName: 'moss-live',
  persona: '你是一个口语化的中文语音助手。回答简短、自然，像朋友聊天，不用列表和标题，除非用户明确要求。',
  instructions: '',
  language: 'zh',
  scenario: 'normal',
  voice: '',
  idleTimeout: 10,
  wake: 'speech',
  user: '',
  voiceprint: false,
  voiceprintLevel: 'normal',
  scenarioDesc: '',
  videoFps: 15,
  videoBitrateKbps: 800,
  videoMaxLongSide: 960,
  videoKeyframeMs: 5000,
  videoCameraFacing: 'back',
  videoFocus: 'auto',
  videoExtractSide: 512,
  videoJpegQuality: 0.75,
  videoIntervalMs: 1000,
  outputVolume: 0,
  outputSpeed: 1,
  deliveryLeadMs: 0,
  memoryScope: 'user',
  delegationType: 'none',
  userId: '',
  clientTools: true,
  extraToolsJson: '',
  memoryEnabled: true,
  pcMcpEnabled: false,
  pcMcpUrl: '',
  pcMcpToken: '',
  pcVideoEnabled: true,
  deviceMode: 'auto',
};

let config = loadConfig();
// 服务端状态：/healthz 拿到的密钥是否已配置、跑的是真上游还是本地模拟
let server = { hasKey: false, model: 'moss-live-1.1', mock: false, native: false, known: false };
let session = null;
let mode = 'idle';       // idle | connecting | live | paused | error
let startInFlight = false;
let retryNotBefore = 0;
let muted = false;
let micLevel = 0;
let agentBusy = false;
let speech = 'stopped';
let startedAt = 0;
let timer = 0;
let usage = null;
let deviceLabel = '';
// 声纹状态：vpState 是原生侧真实状态；vpDraft 是设置面板里待保存的选择
let vpState = {
  hasProfile: false, enabled: false, level: 'normal', updatedAt: 0, enrolling: false, profiles: [],
};
let vpDraft = { enabled: false, level: 'normal' };
let vpEditingId = null;
let vpEnrollSession = null;
let vpProgress = 0;
let vpLiveText = '';
let vpMatch = null;
let videoState = {
  source: 'off', active: false, negotiated: false, codec: '',
  fps: 0, bitrateKbps: 0, maxLongSide: 0, cameraFacing: 'back', focus: 'auto', message: '',
};
// 工具调用 / 委派任务（会话级）
const executedToolCalls = new Set();
const canceledToolCalls = new Set();
const pendingToolOutputs = new Map();
const pendingToolImages = new Map();
const pendingShotItems = new Map();
const delegationTasks = new Map();
let delegationRenderQueued = false;
let lastServerEvent = '';
let memories = [];
let memoryLoaded = false;
let memoryProcessing = false;
let permissionState = {};
let pendingLocations = new Map();
let pendingUris = new Map();
let pcTools = [];
const pcToolMap = new Map();
const desktopCalls = new Map();
let pcStatusText = '';
let pcLoading = null;
let pcScreenInfo = null;
let pcVideoDims = { w: 0, h: 0 };
let activeDevice = 'phone';
let pendingApps = new Map();

const BUILTIN_TOOLS = [
  {
    type: 'function',
    name: 'switch_device',
    description: '切换当前操作设备。系统可能已经根据用户语音里的“电脑/手机”自动切好了：先看当前可用工具，如果已经有目标设备的工具，就直接用它们完成用户请求，不要调用本工具；只有当前工具集缺少目标设备工具时才调用：{"device":"pc"} 切到电脑或 {"device":"phone"} 切到手机。调用后继续完成用户请求，不要只说一句“已切换”。',
    parameters: {
      type: 'object',
      properties: {
        device: { type: 'string', enum: ['phone', 'pc'], description: 'pc=电脑，phone=手机' },
      },
      required: ['device'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'get_current_time',
    description: '获取用户手机当前的本地日期、时间和时区。用户询问现在几点、今天日期时调用。',
    parameters: { type: 'object', properties: {} },
    execution_mode: 'sync',
    read_only: true,
  },
  {
    type: 'function',
    name: 'open_url',
    description: '在手机浏览器中打开一个公开的 http 或 https 网页，用于给用户展示链接。',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: '完整的 http/https 网址' } },
      required: ['url'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'get_location',
    description: '获取手机当前位置。用户问“我在哪”、找附近商家、查路线、点外卖前需要定位时调用。会触发系统定位权限弹窗。',
    parameters: {
      type: 'object',
      properties: {
        highAccuracy: { type: 'boolean', description: '是否要求高精度定位，默认 false' },
      },
    },
    execution_mode: 'sync',
    read_only: true,
  },
  {
    type: 'function',
    name: 'open_uri',
    description: '用系统打开一个 URI。支持 https 网页、geo:纬度,经度?q=关键词（地图搜索）、tel:号码（拨号盘）、sms:号码?body=内容（短信）、mailto:邮箱，以及已安装 App 的 URL scheme。打开外卖/地图/商家页用这个。',
    parameters: {
      type: 'object',
      properties: {
        uri: { type: 'string', description: '完整 URI，例如 geo:31.23,121.47?q=附近火锅' },
      },
      required: ['uri'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_open_app',
    description: '在用户这台手机上按中文应用名称或包名打开 App（例如 备忘录/华为备忘录/微信/相机/设置/计算器/短信）。这是手机端工具，不是电脑工具；用户说打开手机的某个 App 时用这个。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '手机应用名称或包名，例如“备忘录”“华为备忘录”“微信”' },
      },
      required: ['name'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_open_and_click',
    description: '一步完成手机操作：可选先打开指定 App（如“备忘录”），等界面加载后按文字/标题查找控件并点击（列表卡片会自动手势点击），最后返回点击后的界面控件快照。用户要求打开某个 App 里的某条笔记/某个人/某个设置项时优先用这个工具：传 app（应用名）和 text（目标笔记标题/文字）。',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: '可选：要先打开的 App 名称，例如“备忘录”' },
        text: { type: 'string', description: '要查找并点击的界面文字/笔记标题，例如“我是大老板”' },
        index: { type: 'integer', description: '同名匹配中的第几个，从 0 开始' },
      },
      required: ['text'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_flow',
    description: '在手机上一口气执行多步固定计划并自动验证（适合已知界面的连续操作：打开 App、点某条笔记/按钮、输入、滚动、返回）。plan 每行一步：open 应用名 / click 文字 / tap X Y / type 文字 / scroll up|down / back / home / wait 毫秒 / expect 文字 / snapshot / done。失败即停；返回每步回执和最终界面快照（ui）。可以把“打开备忘录里《标题》的笔记并确认打开”写成一次调用：open 备忘录\\nclick 标题\\nexpect 标题\\nsnapshot\\ndone。',
    parameters: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: '每行一步的计划，例如 open 备忘录\\nclick 我是大老板\\nexpect 我是大老板\\nsnapshot\\ndone' },
      },
      required: ['plan'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_ui_snapshot',
    description: '读取当前手机界面的无障碍控件树（文字、控件类型、可点击/可编辑/滚动、屏幕坐标 center）。操作手机 App 内部（如打开备忘录里的某条笔记、微信里某个人）前必须先调用它看清界面。需要系统无障碍服务已开启。',
    parameters: {
      type: 'object',
      properties: {
        maxElements: { type: 'integer', description: '最多返回控件数，1-160，默认 80' },
      },
    },
    execution_mode: 'sync',
    read_only: true,
  },
  {
    type: 'function',
    name: 'phone_tap',
    description: '按屏幕像素坐标点击手机界面（例如 phone_ui_snapshot 返回的 center 坐标）。用于列表项、图标、按钮、自绘界面。',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'integer', description: '屏幕 X 坐标' },
        y: { type: 'integer', description: '屏幕 Y 坐标' },
      },
      required: ['x', 'y'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_click_text',
    description: '按文字点击手机当前界面上的控件（匹配文字或 contentDescription，优先精确匹配，也可包含匹配）。找不到可点击元素时会返回坐标，可改用 phone_tap。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要点击的控件文字/标题' },
        index: { type: 'integer', description: '同名匹配中的第几个，从 0 开始' },
      },
      required: ['text'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_type_text',
    description: '把文字填入当前手机界面聚焦的输入框（或第一个可编辑框）。需要先点击输入框使其聚焦。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要输入的完整文字' },
      },
      required: ['text'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_scroll',
    description: '滚动当前手机界面的可滚动区域。',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['down', 'up'], description: 'down 向下翻看更多内容，up 向上' },
      },
      required: ['direction'],
    },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_back',
    description: '在手机上执行系统返回（后退）。',
    parameters: { type: 'object', properties: {} },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_home',
    description: '在手机上回到桌面主页。',
    parameters: { type: 'object', properties: {} },
    execution_mode: 'sync',
    read_only: false,
  },
  {
    type: 'function',
    name: 'phone_list_apps',
    description: '搜索或列出用户手机上已安装的可启动 App（按中文名称或包名模糊匹配），用于不确定准确应用名时。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：应用名称关键词，例如“备忘”“笔记”；省略列出部分常用 App' },
      },
    },
    execution_mode: 'sync',
    read_only: true,
  },
];

// 时间线：用户发言按 turn，模型回复按 runId
const timeline = [];
const byUserTurn = new Map();
const byRun = new Map();

const orb = createOrb(el.orb);
orb.start();
const orbVisualToggle = $('orb-visual-toggle');
let orbVisualMode = 'ring';
try { orbVisualMode = localStorage.getItem('moss-live.orb-visual') === 'wave' ? 'wave' : 'ring'; } catch {}
function setOrbVisualMode(mode) {
  orbVisualMode = mode === 'wave' ? 'wave' : 'ring';
  orb.setVisualMode(orbVisualMode);
  el.orb.parentElement.dataset.visual = orbVisualMode;
  orbVisualToggle?.setAttribute('aria-pressed', String(orbVisualMode === 'wave'));
  orbVisualToggle?.setAttribute('aria-label', orbVisualMode === 'wave' ? '切换到声环显示' : '切换到声纹显示');
  const label = $('orb-visual-label');
  if (label) label.textContent = orbVisualMode === 'wave' ? '声环' : '声纹';
  try { localStorage.setItem('moss-live.orb-visual', orbVisualMode); } catch {}
}
setOrbVisualMode(orbVisualMode);
orbVisualToggle?.addEventListener('click', () => setOrbVisualMode(orbVisualMode === 'ring' ? 'wave' : 'ring'));

document.addEventListener('pointerdown', (event) => {
  const target = event.target.closest('button, [role="button"]');
  if (!target || target.disabled) return;
  const rect = target.getBoundingClientRect();
  target.style.setProperty('--tap-x', `${event.clientX - rect.left}px`);
  target.style.setProperty('--tap-y', `${event.clientY - rect.top}px`);
  target.classList.remove('tap-active');
  requestAnimationFrame(() => target.classList.add('tap-active'));
  setTimeout(() => target.classList.remove('tap-active'), 420);
}, { passive: true });

/* ── 配置 ─────────────────────────────────────────── */

function loadConfig() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveConfig(next) {
  config = { ...config, ...next };
  try { localStorage.setItem(STORE_KEY, JSON.stringify(config)); } catch {}
}

function fillForm() {
  el.key.value = config.apiKey || '';
  el.persona.value = config.persona || '';
  el.language.value = config.language || 'auto';
  el.voice.value = config.voice || '';
  el.idle.value = String(config.idleTimeout ?? 10);
  el.wake.value = config.wake || 'speech';
  setSeg(el.scenario, config.scenario || 'normal');
  if (el.scenarioDesc) el.scenarioDesc.value = config.scenarioDesc || '';
  if (el.videoFps) el.videoFps.value = String(config.videoFps ?? 15);
  if (el.videoBitrate) el.videoBitrate.value = String(config.videoBitrateKbps ?? 800);
  if (el.videoSide) el.videoSide.value = String(config.videoMaxLongSide ?? 960);
  if (el.videoKey) el.videoKey.value = String(config.videoKeyframeMs ?? 5000);
  if (el.videoCameraFacing) el.videoCameraFacing.value = config.videoCameraFacing === 'front' ? 'front' : 'back';
  if (el.videoFocus) el.videoFocus.value = ['camera', 'screen'].includes(config.videoFocus) ? config.videoFocus : 'auto';
  if (el.videoInterval) el.videoInterval.value = String(config.videoIntervalMs ?? 1000);
  if (el.videoQuality) el.videoQuality.value = String(config.videoJpegQuality ?? 0.75);
  if (el.outVolume) el.outVolume.value = String(config.outputVolume ?? 0);
  if (el.outSpeed) el.outSpeed.value = String(config.outputSpeed ?? 1);
  if (el.deliveryLead) el.deliveryLead.value = String(config.deliveryLeadMs ?? 0);
  if (el.memoryScope) el.memoryScope.value = config.memoryScope === 'user' ? 'user' : 'session';
  if (el.delegation) el.delegation.value = ['server', 'client'].includes(config.delegationType) ? config.delegationType : 'none';
  if (el.userId) el.userId.value = config.userId || '';
  if (el.toolsEnabled) el.toolsEnabled.checked = config.clientTools !== false;
  if (el.toolsExtra) el.toolsExtra.value = config.extraToolsJson || '';
  if (el.memoryEnabled) el.memoryEnabled.checked = config.memoryEnabled !== false;
  if (el.pcEnabled) el.pcEnabled.checked = !!config.pcMcpEnabled;
  if (el.pcVideo) el.pcVideo.checked = config.pcVideoEnabled !== false;
  if (el.deviceMode) el.deviceMode.value = ['phone', 'pc'].includes(config.deviceMode) ? config.deviceMode : 'auto';
  $('cfg-local-voice').checked = !!config.localVoice;
  $('cfg-incremental').checked = !!config.incremental;
  $('cfg-takeover').checked = !!config.takeover;
  if (el.pcUrl) el.pcUrl.value = config.pcMcpUrl || '';
  if (el.pcToken) el.pcToken.value = config.pcMcpToken || '';
  if (hasNativeBridge()) {
    vpDraft.enabled = Boolean(config.voiceprint) && vpState.hasProfile;
    vpDraft.level = config.voiceprintLevel || 'normal';
    if (vpDraft.level !== 'loose' && vpDraft.level !== 'strict') vpDraft.level = 'normal';
  }
  applyKeyHint();
  renderVoiceprintUI();
  renderVideoUI();
  renderDelegationUI();
  loadMemoriesFromStore();
  renderMemoryUI();
  refreshPermissionUI();
  renderPcUI();
}

/** 密钥提示：服务端已配置时，这里留空就行 */
function applyKeyHint() {
  if (!el.keyHint) return;
  if (hasNativeBridge()) {
    if (config.apiKey) {
      el.keyHint.textContent = '已保存在手机本地，通话时由原生直连 MOSS 使用。';
      el.key.placeholder = 'sk-...';
    } else {
      el.keyHint.textContent = '留空使用应用内置密钥；也可以填你自己的 MOSS API Key（在官方控制台创建后粘贴到这里）。';
      el.key.placeholder = '留空 = 用应用内置密钥';
    }
    return;
  }
  if (config.apiKey) {
    el.keyHint.textContent = '已保存在本机浏览器，只由 Node 代理读取。';
    el.key.placeholder = 'sk-...';
    return;
  }
  if (server.hasKey) {
    el.keyHint.textContent = '服务端已配置密钥（server/config.json），这里留空即可；填了会覆盖服务端配置。';
    el.key.placeholder = '留空 = 用服务端配置';
    return;
  }
  el.keyHint.textContent = '服务端还没配置密钥，在这里填一个，或写进 server/config.json。';
  el.key.placeholder = 'sk-...';
}

function readForm() {
  const num = (input, fallback) => {
    const n = Number(input?.value);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    apiKey: el.key.value.trim(),
    persona: el.persona.value,
    language: el.language.value,
    scenario: currentSeg(el.scenario),
    voice: el.voice.value,
    idleTimeout: Number(el.idle.value) || 0,
    wake: el.wake.value,
    voiceprint: Boolean(vpDraft.enabled && vpEnabledCount() > 0),
    voiceprintLevel: vpDraft.level || 'normal',
    scenarioDesc: el.scenarioDesc?.value.trim() || '',
    videoFps: Math.max(1, Math.min(30, Math.round(num(el.videoFps, 15)))),
    videoBitrateKbps: Math.max(16, Math.min(4000, Math.round(num(el.videoBitrate, 800)))),
    videoMaxLongSide: Math.max(128, Math.min(1920, Math.round(num(el.videoSide, 960)))),
    videoKeyframeMs: Math.max(1000, Math.min(60000, Math.round(num(el.videoKey, 5000)))),
    videoCameraFacing: el.videoCameraFacing?.value === 'front' ? 'front' : 'back',
    videoFocus: ['camera', 'screen'].includes(el.videoFocus?.value) ? el.videoFocus.value : 'auto',
    videoIntervalMs: Math.max(200, Math.min(5000, Math.round(num(el.videoInterval, 1000)))),
    videoJpegQuality: Math.max(0.1, Math.min(1, num(el.videoQuality, 0.75))),
    outputVolume: Math.max(-20, Math.min(16, num(el.outVolume, 0))),
    outputSpeed: Math.max(0.5, Math.min(1.5, num(el.outSpeed, 1))),
    deliveryLeadMs: Math.max(0, Math.min(10000, Math.round(num(el.deliveryLead, 0)))),
    memoryScope: el.memoryScope?.value === 'user' ? 'user' : 'session',
    delegationType: ['server', 'client'].includes(el.delegation?.value) ? el.delegation.value : 'none',
    userId: el.userId?.value.trim() || '',
    clientTools: el.toolsEnabled ? el.toolsEnabled.checked : true,
    extraToolsJson: el.toolsExtra?.value.trim() || '',
    memoryEnabled: el.memoryEnabled ? el.memoryEnabled.checked : true,
    pcMcpEnabled: el.pcEnabled ? el.pcEnabled.checked : false,
    localVoice: $('cfg-local-voice').checked,
    incremental: $('cfg-incremental').checked,
    takeover: $('cfg-takeover').checked,
    pcMcpUrl: el.pcUrl?.value.trim() || '',
    pcMcpToken: el.pcToken?.value.trim() || '',
    pcVideoEnabled: el.pcVideo ? el.pcVideo.checked : true,
    deviceMode: ['phone', 'pc'].includes(el.deviceMode?.value) ? el.deviceMode.value : 'auto',
  };
}

function fmtTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function vpEnabledCount() {
  return (vpState.profiles || []).filter((p) => p.enabled).length;
}

function renderVoiceprintProfiles() {
  if (!el.vpList) return;
  const list = vpState.profiles || [];
  if (!list.length) {
    el.vpList.innerHTML = '';
    return;
  }
  el.vpList.innerHTML = list.map((p) => {
    const id = escapeHtml(p.id);
    if (vpEditingId === p.id) {
      return `<div class="vp-item" data-id="${id}">
        <input class="vp-name-input" type="text" maxlength="24" value="${escapeHtml(p.name)}" aria-label="声纹名称">
        <button type="button" class="vp-icon" data-action="save-rename" title="保存名称">✓</button>
        <button type="button" class="vp-icon" data-action="cancel-rename" title="取消">×</button>
      </div>`;
    }
    return `<div class="vp-item" data-id="${id}">
      <button type="button" class="vp-item-main" data-action="toggle" aria-pressed="${p.enabled ? 'true' : 'false'}" title="点击启用或停用（只匹配已启用的声纹）">
        <span class="vp-dot"></span><span class="vp-name">${escapeHtml(p.name)}</span>
      </button>
      <button type="button" class="vp-icon" data-action="rename" title="改名">✎</button>
      <button type="button" class="vp-icon" data-action="delete" title="删除">✕</button>
    </div>`;
  }).join('');
}

function renderVoiceprintUI() {
  if (!el.vpField) return;
  el.vpField.hidden = !hasNativeBridge();
  if (!hasNativeBridge()) return;

  setSeg(el.vpLevel, vpDraft.level);
  const enrolling = Boolean(vpState.enrolling);
  const has = Boolean(vpState.hasProfile) && (vpState.profiles || []).length > 0;
  const enabledCount = vpEnabledCount();
  el.vpEnroll.disabled = enrolling;
  el.vpEnroll.textContent = enrolling ? '正在录取…' : '添加声纹（4 秒）';
  el.vpPrompt.hidden = !enrolling;
  if (enrolling) {
    el.vpLive.textContent = vpLiveText || '';
    el.vpProgress.style.width = `${Math.round(Math.max(0, Math.min(1, vpProgress)) * 100)}%`;
    el.vpLiveScore.textContent = vpProgress > 0
      ? `声纹采集中 ${Math.round(vpProgress * 100)}%`
      : '正在连接实时字幕…';
  } else {
    vpLiveText = '';
    vpProgress = 0;
    if (el.vpLive) el.vpLive.textContent = '';
    if (el.vpProgress) el.vpProgress.style.width = '0%';
  }

  const canToggle = has && enabledCount > 0 && !enrolling;
  el.vpToggle.disabled = !canToggle;
  const shownOn = Boolean(vpDraft.enabled && enabledCount > 0);
  el.vpToggle.setAttribute('aria-pressed', String(shownOn));
  el.vpToggle.textContent = shownOn ? '已开启' : '已关闭';

  if (enrolling) {
    el.vpStatus.textContent = '正在录入新声纹，请朗读下方句子（约 4 秒），字幕会跟着你显示。';
  } else if (!has) {
    el.vpStatus.textContent = '未录入。点「添加声纹」，录完可以改名字，也可以继续添加多个声纹。';
  } else if (enabledCount === 0) {
    el.vpStatus.textContent = `已保存 ${vpState.profiles.length} 个声纹，但全部停用了；至少启用一个才会过滤。`;
  } else {
    const names = vpState.profiles.filter((p) => p.enabled).map((p) => p.name).join('、');
    el.vpStatus.textContent = `已保存 ${vpState.profiles.length} 个声纹，启用 ${enabledCount} 个（${names}）。点声纹行切换启停，✎ 改名，✕ 删除。`;
  }
  renderVoiceprintProfiles();
}

/* ── 长期记忆：本地库 + 规则提炼 + 注入 ────────────────── */

function memoryTypeLabel(type) {
  return ({ profile: '身份', preference: '偏好', project: '项目', general: '记忆' })[type] || '记忆';
}

function loadMemoriesFromStore() {
  if (memoryLoaded) return;
  let raw = '';
  try {
    if (hasNativeBridge() && typeof window.MLS?.loadMemories === 'function') {
      raw = window.MLS.loadMemories() || '';
    }
  } catch {}
  if (!raw) {
    try { raw = localStorage.getItem('moss-live.memory.v1') || '[]'; } catch { raw = '[]'; }
  }
  try {
    const arr = JSON.parse(raw);
    memories = Array.isArray(arr) ? arr.filter((m) => m && typeof m.content === 'string' && m.content.trim()) : [];
  } catch {
    memories = [];
  }
  memoryLoaded = true;
  renderMemoryUI();
}

function persistMemories() {
  const raw = JSON.stringify(memories);
  try {
    if (hasNativeBridge() && typeof window.MLS?.saveMemories === 'function') {
      window.MLS.saveMemories(raw);
    } else {
      localStorage.setItem('moss-live.memory.v1', raw);
    }
  } catch (err) {
    console.warn('[moss-live] 保存记忆失败', err);
  }
}

function normalizeMemoryText(s) {
  return String(s || '')
    .replace(/^[\s，,。.；;：:、\-—]+|[\s，,。.；;：:、\-—]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function memoryKeyOf(s) {
  return normalizeMemoryText(s).replace(/[，。,.!！？?；;：:\s]/g, '').toLowerCase();
}

function addMemory(type, content, source) {
  let text = normalizeMemoryText(content);
  if (!text || text.length < 3) return 0;
  if (text.length > 160) text = text.slice(0, 160);
  const key = memoryKeyOf(text);
  const now = Date.now();
  const existing = memories.find((m) => memoryKeyOf(m.content) === key);
  if (existing) {
    existing.updatedAt = now;
    if (source) existing.source = source;
    return 0;
  }
  memories.push({
    id: 'm-' + now + '-' + Math.random().toString(36).slice(2, 7),
    type: type || 'general',
    content: text,
    source: source || '',
    createdAt: now,
    updatedAt: now,
  });
  if (memories.length > 200) memories = memories.slice(memories.length - 200);
  return 1;
}

function classifyMemory(text) {
  const s = String(text || '');
  if (/(我叫|我的名字|我住在|我家在|我在.*工作|我是.*(师|员|医生|老师|老板|经理|博主|主播))/.test(s)) return 'profile';
  if (/(喜欢|爱|偏好|习惯|讨厌|不喜欢|不吃|爱吃|爱喝)/.test(s)) return 'preference';
  if (/(正在|最近在|准备|打算).*(做|搞|开发|经营|学习|写|拍|筹备)|项目/.test(s)) return 'project';
  return 'general';
}

function extractMemoriesFromUserText(text, sourceId) {
  const raw = String(text || '').trim();
  if (!raw) return 0;
  let added = 0;
  const parts = raw.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/g) || [raw];
  for (const sentenceRaw of parts) {
    const sentence = sentenceRaw.trim();
    const s = normalizeMemoryText(sentence);
    if (!s || s.length < 4) continue;
    const explicit = s.match(/(?:请)?(?:你)?(?:记住|记一下|记着|别忘了|要记得)[：:，,\s]*(.+)$/);
    if (explicit && explicit[1] && normalizeMemoryText(explicit[1]).length >= 3) {
      const content = normalizeMemoryText(explicit[1]);
      added += addMemory(classifyMemory(content), content, sourceId);
      continue;
    }
    const isQuestion = /[？?]\s*$/.test(sentence) || (/[？?]/.test(sentence) && /(几点|多少|怎么|如何|哪里|哪儿|什么|谁|几号|星期几|天气|吗)/.test(s));
    if (isQuestion) continue;
    let hit = false;
    let m = s.match(/(?:我叫|我的名字(?:是|叫)|我名字叫)([^\s，。！？；,:：]{1,16})/);
    if (m) {
      added += addMemory('profile', '我的名字是' + normalizeMemoryText(m[1]), sourceId);
      hit = true;
    }
    m = s.match(/(?:我住在|我家在|我老家在)([^，。！？；]{2,24})/);
    if (m) {
      added += addMemory('profile', '我住在' + normalizeMemoryText(m[1]), sourceId);
      hit = true;
    }
    m = s.match(/我在([^，。！？；]{2,24})(?:工作|上班)/);
    if (m) {
      added += addMemory('profile', '我在' + normalizeMemoryText(m[1]) + '工作', sourceId);
      hit = true;
    }
    if (/(?:喜欢|爱|偏好|习惯|讨厌|不喜欢|不吃|爱吃|爱喝)/.test(s) && /^我/.test(s)) {
      added += addMemory('preference', s, sourceId);
      hit = true;
    }
    m = s.match(/我是(?:一个|一名|做|干)?([^，。！？；]{2,20})/);
    if (m && /(师|员|生|工|老板|医生|老师|摄影|设计|开发|程序|经理|销售|主播|博主)/.test(m[1])) {
      added += addMemory('profile', s, sourceId);
      hit = true;
    } else {
      m = s.match(/我(?:是)?做([^，。！？；]{2,20})的/);
      if (m) {
        added += addMemory('profile', '我从事' + normalizeMemoryText(m[1]) + '工作', sourceId);
        hit = true;
      }
    }
    m = s.match(/我(?:正在|最近在|准备|打算)(?:做|搞|开发|经营|学习|写|拍|筹备)([^，。！？；]{2,40})/);
    if (m) {
      added += addMemory('project', s, sourceId);
      hit = true;
    }
    if (!hit && /(以后|今后|每次|下次|从现在起)/.test(s) && /(我|你)/.test(s) && s.length >= 6) {
      added += addMemory('general', s, sourceId);
    }
  }
  return added;
}

function processedSessionIds() {
  try {
    const arr = JSON.parse(localStorage.getItem('moss-live.memory.sessions.v1') || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveProcessedSessionIds(ids) {
  try { localStorage.setItem('moss-live.memory.sessions.v1', JSON.stringify(ids.slice(-200))); } catch {}
}

async function extractMemoriesFromHistory(opts = {}) {
  const quiet = opts.quiet === true;
  const force = opts.force === true;
  if (memoryProcessing) return 0;
  memoryProcessing = true;
  loadMemoriesFromStore();
  let added = 0;
  let checked = 0;
  try {
    if (hasNativeBridge() && typeof window.MLS?.listSessions === 'function') {
      let list = [];
      try { list = JSON.parse(window.MLS.listSessions() || '[]'); } catch {}
      let processed = processedSessionIds();
      const doneSet = new Set(processed);
      for (const item of list) {
        if (!item || !item.id) continue;
        if (!force && doneSet.has(item.id)) continue;
        let raw = '';
        try { raw = window.MLS.readSession(item.id) || ''; } catch {}
        let sessionAdded = 0;
        for (const line of raw.split(/\n+/)) {
          if (!line.trim()) continue;
          let rec;
          try { rec = JSON.parse(line); } catch { continue; }
          if (rec && rec.type === 'user' && rec.text) {
            sessionAdded += extractMemoriesFromUserText(rec.text, item.id);
          }
        }
        added += sessionAdded;
        checked++;
        if (!doneSet.has(item.id)) {
          doneSet.add(item.id);
          processed.push(item.id);
        }
      }
      saveProcessedSessionIds(processed);
      if (added > 0) persistMemories();
    }
  } finally {
    memoryProcessing = false;
    renderMemoryUI();
    if (!quiet) {
      if (added > 0) toast(`已提炼 ${added} 条长期记忆。`);
      else if (checked > 0) toast(`检查了 ${checked} 个会话，没有新的长期记忆。`);
      else toast('没有新的对话记录可提炼。');
    }
  }
  return added;
}

function buildMemoryContext() {
  loadMemoriesFromStore();
  if (config.memoryEnabled === false || !memories.length) return '';
  const order = { profile: 0, preference: 1, project: 2, general: 3 };
  const items = [...memories].sort((a, b) =>
    ((order[a.type] ?? 9) - (order[b.type] ?? 9)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
  const lines = [];
  let chars = 0;
  for (const m of items) {
    const line = `- [${memoryTypeLabel(m.type)}] ${m.content}`;
    if (lines.length >= 24 || chars + line.length > 1800) continue;
    lines.push(line);
    chars += line.length + 1;
  }
  if (!lines.length) return '';
  return '【长期记忆】以下信息来自用户之前保存的长期偏好和事实，只在相关时自然使用；不要逐条复述，也不要主动提及“记忆库”。\n' + lines.join('\n');
}

function renderMemoryUI() {
  if (!el.memoryList) return;
  if (!memories.length) {
    el.memoryList.innerHTML = '';
    return;
  }
  const sorted = [...memories].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  el.memoryList.innerHTML = sorted.map((m) => `
    <div class="delegation-item memory-item" data-memory-id="${escapeHtml(m.id)}">
      <div class="memory-item-body">
        <span class="memory-type">${escapeHtml(memoryTypeLabel(m.type))}</span>
        <span class="memory-content">${escapeHtml(m.content)}</span>
      </div>
      <button class="vp-icon" type="button" data-del-memory="${escapeHtml(m.id)}" title="删除这条记忆">✕</button>
    </div>`).join('');
}

function applyMemoryContext() {
  config.memoryContext = buildMemoryContext();
  if (session && session.attached) {
    try { session.config = config; session.applySession(); } catch {}
  }
}

/* ── 权限中心 ─────────────────────────────────────────── */

function permissionLabel(v) {
  return v === 1 ? '已授权' : v === 2 ? '已拒绝（可再次申请）' : '未授权';
}

function renderPermissionUI() {
  if (!el.permStatus) return;
  const loc = permissionState.location;
  const cam = permissionState.camera;
  const mic = permissionState.microphone;
  const acc = permissionState.accessibility;
  const accLabel = acc === 1 ? '已开启' : acc === 2 ? '已配置（连接中）' : '未开启';
  el.permStatus.textContent = `定位：${permissionLabel(loc)} · 相机：${permissionLabel(cam)} · 麦克风：${permissionLabel(mic)} · 无障碍：${accLabel}`;
  el.permStatus.dataset.granted = String(loc === 1);
  if (el.permLocation) {
    el.permLocation.disabled = loc === 1;
    el.permLocation.textContent = loc === 1 ? '定位已授权' : '授权定位';
  }
  if (el.permAccessibility) {
    el.permAccessibility.disabled = acc === 1;
    el.permAccessibility.textContent = acc === 1 ? '无障碍已开启' : '开启无障碍';
  }
}

async function refreshPermissionUI() {
  if (!el.permStatus) return;
  if (!hasNativeBridge() || typeof window.MLS?.permissionStatus !== 'function') {
    el.permStatus.textContent = '定位权限在手机 APK 内可用';
    if (el.permLocation) el.permLocation.disabled = true;
    return;
  }
  try {
    permissionState = JSON.parse(window.MLS.permissionStatus() || '{}');
  } catch {
    permissionState = {};
  }
  renderPermissionUI();
}

function renderVideoUI() {
  if (!el.videoStatus) return;
  const live = mode === 'live' || mode === 'paused';
  const native = hasNativeBridge();
  if (el.videoCamera) el.videoCamera.disabled = !native || !live;
  if (el.videoScreen) el.videoScreen.disabled = !native || !live;
  if (el.videoOff) el.videoOff.disabled = !native || !live;
  let s = videoState;
  if (hasNativeBridge() && !live) {
    s = { ...s, negotiated: false, active: false, source: 'off', message: '' };
  }
  let text;
  if (!native) {
    text = '画面采集在手机 APK 中可用；网页版使用语音对话。';
  } else if (!live) {
    text = '开始对话后可打开画面；摄像头和屏幕都会实时上传给 MOSS。';
  } else if (s.active) {
    const label = s.source === 'camera' ? '摄像头' : '屏幕共享';
    text = `${label}已开启（${s.codec || 'vp8'}${s.fps ? ' · ' + s.fps + 'fps' : ''}${s.bitrateKbps ? ' · ' + s.bitrateKbps + 'kbps' : ''}）${s.message ? ' · ' + s.message : ''}`;
  } else if (s.message) {
    text = s.message;
  } else if (!s.negotiated) {
    text = '正在协商视频编码…';
  } else {
    text = '画面未开启。可以开摄像头或共享屏幕。';
  }
  el.videoStatus.textContent = text;
  if (el.videoBtn) {
    const on = Boolean(s.active);
    el.videoBtn.setAttribute('aria-pressed', String(on));
    const span = el.videoBtn.querySelector('span');
    if (span) span.textContent = on ? (s.source === 'camera' ? '摄像头' : '屏幕') : '画面';
  }
}

/* ── 工具调用 / 委派 / 上下文追加 ─────────────────── */

function parseExtraTools() {
  const raw = (config.extraToolsJson || '').trim();
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x) => x && typeof x === 'object' && typeof x.name === 'string' && x.name.trim());
  } catch (err) {
    console.warn('[moss-live] 工具定义 JSON 解析失败', err);
    return [];
  }
}

function activeTools() {
  const list = [];
  const switchTool = BUILTIN_TOOLS.find((t) => t.name === 'switch_device');
  if (switchTool) list.push(switchTool);
  if (config.clientTools !== false) {
    list.push(...BUILTIN_TOOLS.filter((t) => t.name === 'get_current_time'));
    list.push(...parseExtraTools());
    if (activeDevice === 'phone') {
      list.push(...BUILTIN_TOOLS.filter((t) => t.name !== 'get_current_time' && t.name !== 'switch_device'));
    }
  }
  if (activeDevice === 'pc' && config.pcMcpEnabled) {
    if (!list.some((t) => t.name === 'get_current_time')) list.push(...BUILTIN_TOOLS.filter((t) => t.name === 'get_current_time'));
    list.push(...pcTools);
  }
  return list;
}

function desiredDeviceForStart() {
  const mode = config.deviceMode || 'auto';
  if (mode === 'phone') return 'phone';
  if (mode === 'pc') return 'pc';
  return config.pcMcpEnabled ? 'pc' : 'phone';
}

function applyActiveDevice(device, opts = {}) {
  const next = device === 'pc' ? 'pc' : 'phone';
  if (next === activeDevice && !opts.force) return;
  if (next === 'phone' && activeDevice === 'pc') voice.stop();
  activeDevice = next;
  config.tools = activeTools();
  syncPcNativeConfig();
  if (session && session.attached) {
    try {
      session.config = config;
      session.applySession();
      console.log('[moss-live] 当前操作对象切换为', activeDevice, '工具数', config.tools.length);
    } catch {}
  }
}

/** 根据用户当前语音指令切换设备，同时启动/停止对应的电脑视频流。 */
function switchActiveDevice(device, opts = {}) {
  const next = device === 'pc' ? 'pc' : 'phone';
  applyActiveDevice(next, { force: true });
  if (next === 'phone') {
    try {
      if (videoState.active && videoState.origin === 'pc') window.MLS?.disableVideo?.();
    } catch {}
  }
}

/** 从用户语音转写里识别明确设备词；同时出现时取最后提到的设备。 */
function detectDeviceIntent(text) {
  const t = String(text || '');
  if (!t) return null;
  const lastIndexOf = (re) => {
    let last = -1;
    let m;
    while ((m = re.exec(t)) !== null) {
      last = m.index;
      if (m[0].length === 0) re.lastIndex++;
    }
    return last;
  };
  const pcAt = lastIndexOf(/(电脑|计算机|台式机|笔记本(?:电脑)?|\bpc\b)/gi);
  const phoneAt = lastIndexOf(/(手机|安卓|iphone|苹果手机|移动端|\bphone\b)/gi);
  if (pcAt < 0 && phoneAt < 0) return null;
  if (pcAt < 0) return 'phone';
  if (phoneAt < 0) return 'pc';
  return pcAt > phoneAt ? 'pc' : 'phone';
}

let clockSync;
async function pcRequest(path, body) {
  const base = pcMonitorBaseUrl();
  if (!base) throw Error('PC_NOT_CONFIGURED');
  const headers = { 'Content-Type': 'application/json' };
  if (config.pcMcpToken) headers.Authorization = 'Bearer ' + config.pcMcpToken;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(base + path, { cache: 'no-store', headers, signal: ctrl.signal,
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) });
    const result = await res.json();
    if (!result.ok) throw Error(result.error || 'PC_REQUEST_FAILED');
    return result;
  } finally { clearTimeout(timer); }
}

async function prepareVoice(base) {
  const samples = [];
  for (let i = 0; i < 3; i++) {
    const start = Date.now();
    const { now } = await pcRequest('/clock');
    const end = Date.now();
    samples.push({ offset: now - (start + end) / 2, error: (end - start) / 2 });
  }
  if (base !== pcMonitorBaseUrl()) return;
  clockSync = samples.sort((a, b) => a.error - b.error)[0];
  if (config.localVoice) {
    const [index, library] = await Promise.allSettled([pcRequest('/apps?all=1'), pcRequest('/workflows?names=1')]);
    if (base !== pcMonitorBaseUrl()) return;
    if (index.status === 'fulfilled') voice.setApps(index.value.apps.map(app => app.name));
    if (library.status === 'fulfilled') voice.setWorkflows(library.value.names || []);
  }
}

async function changeFlow(action, taskId) {
  try {
    if (!taskId) taskId = (await pcRequest('/tasks')).task?.taskId;
    return JSON.stringify(await pcRequest('/tasks', { action, taskId }));
  } catch (err) { return JSON.stringify({ ok: false, error: err.message }); }
}

const voice = createVoiceRouter({
  enabled: () => config.localVoice && activeDevice === 'pc' && config.pcMcpEnabled && mode === 'live' && !document.hidden,
  incremental: () => config.incremental,
  dispatch: callPcTool,
  control: changeFlow,
  timing: (taskId, field, at) => {
    if (clockSync) pcRequest('/telemetry', { taskId, [field]: at + clockSync.offset }).catch(() => {});
  },
  cancel: taskId => pcRequest('/tasks', { action: 'stop', taskId, revised: true }).catch(() => {}),
  notify: text => toast(text),
});

function maybeStopFromUserText(text) {
  const t = String(text || '');
  if (!t) return;
  const pause = /^暂停(?:电脑)?(?:任务|操作)?[。！!]*$/.test(t.trim());
  if (!(pause && !config.localVoice) && !/(停止|停下|停手|别动|别点了|别操作|不要操作|不要点了|取消操作|取消任务|取消电脑|我来操作|我来接管|够了|\bstop\b|\bcancel\b|\bhalt\b)/i.test(t)) return;
  const now = Date.now();
  if (now - lastStopSignalAt < 1200) return;
  lastStopSignalAt = now;
  stopDshAgentRemote().then((r) => {
    if (r && r.stopped) toast('已按语音指令停止电脑操作。', '');
  }).catch(() => {});
}

let lastStopSignalAt = 0;

function stopDshAgentRemote() {
  voice.stop();
  return new Promise((resolve) => {
    const base = pcMonitorBaseUrl();
    if (!base) {
      resolve({ ok: false, error: 'PC_NOT_CONFIGURED' });
      return;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (config.pcMcpToken) headers.Authorization = 'Bearer ' + config.pcMcpToken;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const stopSent = clockSync && Date.now() + clockSync.offset;
    fetch(base + '/agent/stop', { method: 'POST', headers, body: '{}', signal: ctrl.signal })
      .then((res) => res.json().then((j) => ({ status: res.status, j })))
      .then(({ status, j }) => {
        if (j?.taskId && stopSent) pcRequest('/telemetry', { taskId: j.taskId, stopSent }).catch(() => {});
        resolve(status === 200 ? j : { ok: false, error: (j && j.error) || ('HTTP_' + status) });
      })
      .catch((err) => resolve({ ok: false, error: String((err && err.message) || err) }))
      .finally(() => clearTimeout(timer));
  });
}

function maybeAutoSwitchFromUserText(text) {
  const intent = detectDeviceIntent(text);
  if (!intent) return;
  if (intent === 'pc') {
    if (!config.pcMcpEnabled || !config.pcMcpUrl) return;
    if (activeDevice !== 'pc') switchActiveDevice('pc');
  } else if (activeDevice !== 'phone') {
    switchActiveDevice('phone');
  }
}

function phoneOpenApp(name) {
  return new Promise((resolve) => {
    if (!hasNativeBridge() || typeof window.MLS?.openApp !== 'function') {
      resolve({ ok: false, error: 'PHONE_APP_UNAVAILABLE' });
      return;
    }
    const id = 'app-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const timer = setTimeout(() => {
      if (!pendingApps.has(id)) return;
      pendingApps.delete(id);
      resolve({ ok: false, error: 'TIMEOUT' });
    }, 10000);
    pendingApps.set(id, { resolve, timer });
    try {
      window.MLS.openApp(String(name || '').trim(), id);
    } catch (err) {
      clearTimeout(timer);
      pendingApps.delete(id);
      resolve({ ok: false, error: String(err.message || err) });
    }
  });
}

/* ── 原生工具：定位、系统 URI ─────────────────────────── */

function nativeLocation(highAccuracy) {
  return new Promise((resolve) => {
    if (!hasNativeBridge() || typeof window.MLS?.getLocation !== 'function') {
      resolve({ ok: false, error: 'LOCATION_UNAVAILABLE' });
      return;
    }
    const id = 'loc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const timer = setTimeout(() => {
      if (!pendingLocations.has(id)) return;
      pendingLocations.delete(id);
      resolve({ ok: false, error: 'TIMEOUT' });
    }, 25000);
    pendingLocations.set(id, { resolve, timer });
    try {
      window.MLS.getLocation(!!highAccuracy, id);
    } catch (err) {
      clearTimeout(timer);
      pendingLocations.delete(id);
      resolve({ ok: false, error: String(err.message || err) });
    }
  });
}

function openUriNative(uri) {
  return new Promise((resolve) => {
    const id = 'uri-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const timer = setTimeout(() => {
      if (!pendingUris.has(id)) return;
      pendingUris.delete(id);
      resolve({ ok: false, error: 'TIMEOUT' });
    }, 12000);
    pendingUris.set(id, { resolve, timer });
    try {
      if (hasNativeBridge() && typeof window.MLS?.openUri === 'function') {
        window.MLS.openUri(uri, id);
      } else if (/^https?:\/\//i.test(uri)) {
        window.open(uri, '_blank', 'noopener');
        clearTimeout(timer);
        pendingUris.delete(id);
        resolve({ ok: true, uri });
      } else {
        clearTimeout(timer);
        pendingUris.delete(id);
        resolve({ ok: false, error: 'OPEN_URI_UNAVAILABLE' });
      }
    } catch (err) {
      clearTimeout(timer);
      pendingUris.delete(id);
      resolve({ ok: false, error: String(err.message || err) });
    }
  });
}

/* ── 电脑端 MCP（电脑助手通过手机工具桥执行） ───────────── */

function normalizePcUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  try {
    const parsed = new URL(u);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    if (!/\/mcp\/?$/.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') + '/mcp';
    }
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return '';
  }
}

async function mcpRpc(method, params, timeoutMs = 15000) {
  const url = normalizePcUrl(config.pcMcpUrl);
  if (!url) throw new Error('电脑 MCP 地址为空');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (config.pcMcpToken) headers.Authorization = 'Bearer ' + config.pcMcpToken;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now() + Math.floor(Math.random() * 1000),
        method,
        params: params || {},
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data && data.error) throw new Error(data.error.message || JSON.stringify(data.error));
    return data && data.result !== undefined ? data.result : data;
  } finally {
    clearTimeout(timer);
  }
}

function renderPcUI() {
  const connected = !!config.pcMcpEnabled && !!pcToolMap.size;
  if (el.monitorBtn) el.monitorBtn.hidden = !connected;
  if (el.stopAgentBtn) el.stopAgentBtn.hidden = !connected;
  if (el.pcStatus) {
    el.pcStatus.textContent = !config.pcMcpEnabled
      ? '未启用'
      : (pcStatusText || (config.pcMcpUrl ? '未连接（保存或测试连接）' : '请填写电脑端地址'));
  }
}

function computePcVideoDims() {
  pcVideoDims = { w: 0, h: 0 };
  if (!pcScreenInfo || !pcScreenInfo.width || !pcScreenInfo.height) return;
  const maxSide = Math.max(320, Math.min(1920, Number(config.videoMaxLongSide) || 960));
  const sw = Number(pcScreenInfo.width);
  const sh = Number(pcScreenInfo.height);
  let vw, vh;
  if (sw >= sh) {
    vw = Math.min(sw, maxSide);
    vh = Math.round(sh * vw / sw / 2) * 2;
  } else {
    vh = Math.min(sh, maxSide);
    vw = Math.round(sw * vh / sh / 2) * 2;
  }
  vw = Math.max(2, vw - (vw % 2));
  vh = Math.max(2, vh - (vh % 2));
  pcVideoDims = { w: vw, h: vh };
}

function buildPcHint() {
  if (activeDevice === 'phone') {
    return '【当前操作对象：用户的手机】你只能操作这台手机。可用手机工具：phone_open_app（按中文应用名打开 App）、phone_list_apps（搜索已安装 App）、phone_ui_snapshot（读取当前界面文字和控件坐标）、phone_tap（按坐标点）、phone_click_text（按文字点）、phone_type_text（输入文字）、phone_scroll（滚动）、phone_back / phone_home、get_location、open_uri / open_url。用户要连续多步操作手机（打开 App 里某条笔记并确认、点进去再滚动/输入/返回等）时，优先一次调用 phone_flow，把完整 plan 写好，例如 "open 备忘录\nclick 我是大老板\nexpect 我是大老板\nsnapshot\ndone"；原生会一口气执行、自动等待控件并失败即停，返回每步回执和最终 ui，不要每步都停下来等我催。单步或未知界面用 phone_open_and_click / phone_ui_snapshot → phone_click_text / phone_tap → phone_scroll / phone_type_text。若工具返回 ACCESSIBILITY_DISABLED，告诉用户到设置页「权限中心」或系统无障碍里开启 moss-live 的无障碍服务，不要直接放弃。当前默认目标设备是手机，但用户可随时要求操作电脑：系统通常会根据用户语音里的“电脑”自动切换；先看当前工具集，若已经有 pc_* 工具就直接用它们执行，若没有电脑工具再调用 switch_device({device:"pc"}) 并立即继续完成，不要回答只能操作手机或只说“已切换”。';
  }
  return '【当前操作对象：用户的电脑】明确滚动、缩放、切换标签用 desktop_quick，查询应用用 desktop_apps。打开后输入前用 ready 窗口标题 等待窗口。简单明确的单步启动指令（打开应用、文件或网址）调用 desktop_open({target:"..."})，本机直接执行。执行工作流时传 desktop_flow({workflow:"完整名称"})。长任务可设 background:true，受理后查询 desktop_flow({action:"status"})。用户插话修改时用 taskId 暂停任务，等到 paused 后以 revision 替换剩余 plan 或完整 objective 并继续。指示位置可用 mark X Y，仅标注不点击。目标和步骤均明确的固定多步任务调用 desktop_flow({plan:"逐行写操作"})，一次执行并返回逐步回执。需要看屏幕判断、探索未知界面、跨应用规划或代码分析时才调用 ask_dsh_agent({objective:"..."})，交由当前 DSH Harness 观察、规划、执行并验证。不要调用不存在的工具或声称未验证的操作已完成。直连桌面工具与 Harness 解耦，DSH 不可用时仍可执行 desktop_open 和 desktop_flow。用户随时可以要求操作手机，先查看当前工具集，有 phone_* 工具就直接调用，没有再 switch_device({device:"phone"}) 并继续完成。';
  const hasVideo = !!(config.pcMcpEnabled && config.pcVideoEnabled !== false && config.pcMcpUrl);
  if (hasVideo) {
    const w = pcVideoDims.w || Math.max(320, Math.min(1920, Number(config.videoMaxLongSide) || 960));
    const h = pcVideoDims.h || Math.round(w * 9 / 16 / 2) * 2;
    const cw = Math.round(w / 10);
    const ch = Math.round(h / 10);
    return `【当前操作对象：用户的电脑】你的实时画面输入来自用户电脑桌面的共享视频流（约 ${w}×${h} 像素，画面上叠加了 10×10 网格，每格约 ${cw}×${ch} 像素）。鼠标工具 pc_mouse_move / pc_mouse_click / pc_mouse_drag / pc_scroll 的 x、y 坐标使用这个视频画面的像素坐标（左上角 0,0，x 向右，y 向下）。操作电脑时按循环执行：先看当前画面 → 标准窗口控件优先用 pc_ui_snapshot + pc_click_control（精确坐标）；桌面图标、任务栏、网页内容和自绘界面用 pc_mouse_click（双击用 count:2）/ pc_mouse_move / pc_mouse_drag / pc_scroll，再配合 pc_type_text / pc_press_key / pc_open_app → 每次操作后观察最新画面确认结果，再继续直到完成。多步连续操作（填表、菜单、对话框、打开窗口后的连续动作）优先一次调用 pc_flow，把完整 plan 写好（window/open/focus/find/invoke/click/type/paste/key/scroll/wait/expect/activate/show/done）；原生会一口气执行、自动等待并失败即停，返回每步回执和最终 ui，不要每步都停下等我催。打开电脑程序直接调用 pc_open_app({target:"应用显示名"})：它自动解析 Windows 开始菜单/AppsFolder 应用（适用于任意已安装程序，如微信、记事本、Chrome）；不确定名称先用 pc_list_apps({query:"关键词"})，不要开终端搜索 exe 或打开资源管理器翻找。画面是实时视频，可能比操作晚几百毫秒到一秒；点击前确认目标在当前画面里的位置；不要只描述计划，也不要声称看不到屏幕。当前默认目标设备是电脑，但用户可随时要求操作手机：系统通常会根据用户语音里的“手机”自动切换；先看当前工具集，若已经有 phone_* 工具就直接用它们执行，若没有手机工具再调用 switch_device({device:"phone"}) 并立即继续完成，不要回答只能操作电脑或只说“已切换”。`;
  }
  return '【当前操作对象：用户的电脑】当前只启用了电脑 UI 自动化工具，没有桌面视频画面；操作前用 pc_list_windows 和 pc_ui_snapshot 获取窗口/控件文字树，单步用 pc_click_control / pc_type_text / pc_press_key / pc_open_app，多步连续操作优先一次调用 pc_flow（固定计划自动执行并返回每步回执与最终 ui），打开程序直接用 pc_open_app({target:"应用显示名"})（自动解析开始菜单/AppsFolder，不确定先用 pc_list_apps({query})），不要声称看得到桌面画面。当前默认目标设备是电脑，但用户可随时要求操作手机：系统通常会根据语音里的“手机”自动切换；先看当前工具集，已有 phone_* 工具就直接操作，缺少时再调用 switch_device({device:"phone"}) 并继续，不要回答只能操作电脑。';
}

function syncPcNativeConfig() {
  // PC 模型视频输入已停用：电脑由 DSH Agent 自己观察；用户监控画面走独立的 /monitor.jpg。
  config.pcVideoUrl = '';
  config.pcVideoToken = '';
  config.pcVideoAutoStart = false;
  config.pcHint = buildPcHint();
}

async function loadPcTools() {
  if (!config.pcMcpEnabled) {
    pcTools = [];
    pcToolMap.clear();
    pcStatusText = '';
    pcScreenInfo = null;
    computePcVideoDims();
    syncPcNativeConfig();
    renderPcUI();
    return [];
  }
  const url = normalizePcUrl(config.pcMcpUrl);
  if (!url) {
    pcTools = [];
    pcToolMap.clear();
    pcStatusText = '地址为空或格式不对';
    pcScreenInfo = null;
    computePcVideoDims();
    syncPcNativeConfig();
    renderPcUI();
    return [];
  }
  if (pcLoading) return pcLoading;
  pcStatusText = '连接中…';
  renderPcUI();
  pcLoading = (async () => {
    try {
      const result = await mcpRpc('tools/list', {}, 15000);
      const list = result && Array.isArray(result.tools) ? result.tools : [];
      const nextTools = [];
      pcToolMap.clear();
      for (const t of list) {
        if (!t || typeof t.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(t.name)) continue;
        const def = {
          type: 'function',
          name: t.name,
          description: String(t.description || ('电脑工具 ' + t.name)).slice(0, 800),
          parameters: t.inputSchema && typeof t.inputSchema === 'object'
            ? t.inputSchema
            : { type: 'object', properties: {} },
          execution_mode: 'sync',
          read_only: !!(t.annotations && t.annotations.readOnlyHint),
        };
        nextTools.push(def);
        pcToolMap.set(t.name, { remote: t.name });
      }
      pcTools = nextTools;
      clockSync = null;
      voice.setApps([]);
      voice.setWorkflows([]);
      prepareVoice(pcMonitorBaseUrl()).catch(() => {});
      pcScreenInfo = null;
      try {
        const base = normalizePcUrl(config.pcMcpUrl).replace(/\/mcp$/, '');
        const headers = {};
        if (config.pcMcpToken) headers.Authorization = 'Bearer ' + config.pcMcpToken;
        const sr = await fetch(base + '/screen', { headers });
        if (sr.ok) {
          const j = await sr.json();
          if (j && j.ok) {
            pcScreenInfo = { x: Number(j.x) || 0, y: Number(j.y) || 0, width: Number(j.width), height: Number(j.height) };
          }
        }
      } catch {}
      computePcVideoDims();
      const hasAgentBridge = nextTools.some((t) => t.name === 'ask_dsh_agent');
      pcStatusText = hasAgentBridge
        ? '已连接：本机桌面直连 + 可选 DSH Harness'
        : `已连接：${nextTools.length} 个工具`
          + (config.pcVideoEnabled !== false && pcVideoDims.w ? ` · 桌面视频 ${pcVideoDims.w}×${pcVideoDims.h}` : '');
      return nextTools;
    } catch (err) {
      pcTools = [];
      pcToolMap.clear();
      pcScreenInfo = null;
      pcStatusText = '连接失败：' + (err.message || err);
      console.warn('[moss-live] PC MCP 连接失败', err);
      return [];
    } finally {
      pcLoading = null;
      computePcVideoDims();
      syncPcNativeConfig();
      renderPcUI();
    }
  })();
  return pcLoading;
}

async function callPcTool(name, args, turn, call) {
  const meta = pcToolMap.get(name);
  if (!meta) return JSON.stringify({ error: '电脑工具未加载', name });
  try {
    const mcpTimeout = name === 'ask_dsh_agent' ? 450000 : name === 'desktop_flow' ? 180000 : 30000;
    const taskId = turn?.id || 'moss-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const callArgs = { ...(args || {}) };
    const control = name === 'desktop_flow' && args?.action && args.action !== 'start';
    const tracked = !control && ['desktop_quick','desktop_open','desktop_flow','ask_dsh_agent'].includes(name);
    if (tracked) {
      if (turn && !turn.id) turn.firstToolId ??= taskId;
      callArgs.taskId = taskId;
      if (call?.call_id) {
        desktopCalls.set(String(call.call_id), taskId);
        if (desktopCalls.size > 128) desktopCalls.delete(desktopCalls.keys().next().value);
      }
      callArgs.takeover = !!config.takeover;
    }
    const timing = {};
    if (clockSync && turn) {
      timing.dispatch = Date.now() + clockSync.offset;
      timing.syncErrorMs = clockSync.error;
      for (const field of ['speechEnd','subtitle','intentAt','modelToolAt','replyAudioAt']) {
        if (turn[field]) timing[field] = turn[field] + clockSync.offset;
      }
    }
    const startedAt = performance.now();
    const result = await mcpRpc('tools/call', { name: meta.remote, arguments: callArgs, _meta: { timing } }, mcpTimeout);
    const clientElapsedMs = Math.round(performance.now() - startedAt);
    if (tracked && clockSync) {
      const receipt = { taskId, clientElapsedMs, clientReceived: Date.now() + clockSync.offset };
      for (const field of ['speechEnd','subtitle','modelToolAt','replyAudioAt']) {
        if (turn?.[field]) receipt[field] = turn[field] + clockSync.offset;
      }
      pcRequest('/telemetry', receipt).catch(() => {});
    }
    let text = '';
    if (result && Array.isArray(result.content)) {
      const texts = result.content
        .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text);
      if (texts.length) text = texts.join('\n');
      else if (result.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
      else text = JSON.stringify(result || {});
    } else if (typeof result === 'string') {
      text = result;
    } else {
      text = JSON.stringify(result || {});
    }
    if (tracked) {
      try {
        const metric = JSON.parse(text);
        if (metric && typeof metric === 'object' && !Array.isArray(metric)) {
          metric.taskId = metric.taskId || taskId;
          metric.clientElapsedMs = clientElapsedMs;
          text = JSON.stringify(metric);
        }
      } catch {}
    }
    if (name === 'pc_screenshot') {
      try {
        const j = JSON.parse(text);
        if (j && j.ok && j.image_base64) {
          return {
            __pcScreenshot: {
              imageBase64: j.image_base64,
              mime: j.mime || 'image/jpeg',
              width: Number(j.image_width) || 0,
              height: Number(j.image_height) || 0,
              screenX: Number(j.screen_x) || 0,
              screenY: Number(j.screen_y) || 0,
              screenWidth: Number(j.screen_width) || 0,
              screenHeight: Number(j.screen_height) || 0,
            },
          };
        }
      } catch {}
    }
    return text;
  } catch (err) {
    return JSON.stringify({ error: '电脑工具执行失败：' + (err.message || err) });
  }
}

function sendSessionMessage(msg) {
  if (!session || !(mode === 'live' || mode === 'paused')) {
    toast('先开始对话，再使用这个操作。', 'error');
    return false;
  }
  try {
    if (typeof session.sendJSON === 'function') session.sendJSON(msg);
    else if (typeof session.send === 'function') session.send(msg);
    else throw new Error('当前会话不支持发送');
    return true;
  } catch (err) {
    toast('发送失败：' + err.message, 'error');
    return false;
  }
}

function formatToolResult(v) {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

async function executeClientTool(name, args, call) {
  const arg = args && typeof args === 'object' ? args : {};
  if (name === 'get_current_time') {
    const now = new Date();
    return JSON.stringify({
      date: now.toLocaleDateString('zh-CN'),
      time: now.toLocaleTimeString('zh-CN', { hour12: false }),
      iso: now.toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    });
  }
  if (name === 'switch_device') {
    const dev = String(arg.device || arg.target || '').toLowerCase();
    if (dev !== 'phone' && dev !== 'pc') {
      return JSON.stringify({ ok: false, error: 'BAD_DEVICE' });
    }
    if (dev === 'pc') {
      if (!config.pcMcpEnabled || !config.pcMcpUrl) {
        return JSON.stringify({ ok: false, error: 'PC_MCP_NOT_CONFIGURED' });
      }
      if (!pcTools.length) {
        try { await loadPcTools(); } catch {}
      }
      if (!pcTools.length) {
        return JSON.stringify({ ok: false, error: 'PC_TOOLS_UNAVAILABLE', detail: pcStatusText });
      }
    }
    if (dev === activeDevice) {
      return JSON.stringify({
        ok: true,
        activeDevice,
        alreadyActive: true,
        tools: config.tools.map((t) => t.name),
        note: '当前已经是目标设备，系统可能已按语音自动切换；直接使用现有工具继续完成用户请求，不要重复切换。',
      });
    }
    switchActiveDevice(dev, { force: true });
    return JSON.stringify({
      ok: true,
      activeDevice,
      deviceLabel: dev === 'pc' ? '用户的电脑' : '用户的手机',
      tools: config.tools.map((t) => t.name),
      hint: config.pcHint,
    });
  }
  if (name === 'phone_open_app') {
    const res = await phoneOpenApp(arg.name || arg.app || '');
    if (res && res.ok) {
      res.next = '应用已打开。如果用户要求在 App 内打开某条笔记/某个页面或继续操作，下一步必须立即调用 phone_ui_snapshot 读取当前手机界面，再用 phone_click_text 或 phone_tap 点击；不要只口头回复“我这就去找”就结束。';
    }
    return JSON.stringify(res);
  }
  if (name === 'phone_open_and_click') {
    if (!hasNativeBridge() || typeof window.MLS?.phoneOpenAndClick !== 'function') {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return window.MLS.phoneOpenAndClick(String(arg.app || ''), String(arg.text || ''), Number(arg.index) || 0);
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_flow') {
    if (!hasNativeBridge() || typeof window.MLS?.phoneFlow !== 'function') {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return window.MLS.phoneFlow(String(arg.plan || ''));
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_ui_snapshot') {
    if (!hasNativeBridge() || typeof window.MLS?.phoneUiSnapshot !== 'function') {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return window.MLS.phoneUiSnapshot(Number(arg.maxElements) || 80);
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_tap') {
    if (!hasNativeBridge() || typeof window.MLS?.phoneTap !== 'function') {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return window.MLS.phoneTap(Number(arg.x), Number(arg.y));
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_click_text') {
    if (!hasNativeBridge() || typeof window.MLS?.phoneClickText !== 'function') {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return window.MLS.phoneClickText(String(arg.text || ''), Number(arg.index) || 0);
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_type_text') {
    if (!hasNativeBridge() || typeof window.MLS?.phoneTypeText !== 'function') {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return window.MLS.phoneTypeText(String(arg.text || ''));
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_scroll') {
    if (!hasNativeBridge() || typeof window.MLS?.phoneScroll !== 'function') {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return window.MLS.phoneScroll(String(arg.direction || 'down'));
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_back' || name === 'phone_home') {
    if (!hasNativeBridge()) {
      return JSON.stringify({ ok: false, error: 'ACCESSIBILITY_UNAVAILABLE' });
    }
    try {
      return name === 'phone_back' ? window.MLS.phoneBack() : window.MLS.phoneHome();
    } catch (err) {
      return JSON.stringify({ ok: false, error: String(err.message || err) });
    }
  }
  if (name === 'phone_list_apps') {
    if (!hasNativeBridge() || typeof window.MLS?.listApps !== 'function') {
      return JSON.stringify({ apps: [], error: 'PHONE_APP_UNAVAILABLE' });
    }
    try {
      const all = JSON.parse(window.MLS.listApps(String(arg.query || '')) || '[]');
      return JSON.stringify({ count: all.length, apps: all.slice(0, 20) });
    } catch (err) {
      return JSON.stringify({ apps: [], error: String(err.message || err) });
    }
  }
  if (name === 'get_location') {
    const high = arg.highAccuracy === true || arg.high_accuracy === true;
    const loc = await nativeLocation(high);
    if (loc && loc.ok) {
      return JSON.stringify({
        ok: true,
        latitude: loc.latitude,
        longitude: loc.longitude,
        accuracy: loc.accuracy,
        provider: loc.provider,
        time: loc.time,
      });
    }
    return JSON.stringify({ ok: false, error: (loc && loc.error) || 'LOCATION_FAILED' });
  }
  if (name === 'open_url') {
    const url = String(arg.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return JSON.stringify({ error: '只支持 http 或 https 网址' });
    }
    if (hasNativeBridge() && typeof window.MLS?.openUri === 'function') {
      return JSON.stringify(await openUriNative(url));
    }
    try {
      window.open(url, '_blank', 'noopener');
      return JSON.stringify({ ok: true, opened: url });
    } catch (err) {
      return JSON.stringify({ error: '打开网址失败：' + (err.message || err) });
    }
  }
  if (name === 'open_uri') {
    const uri = String(arg.uri || '').trim();
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(uri)) {
      return JSON.stringify({ error: 'URI 格式不对，需要 scheme:...' });
    }
    if (/^(javascript|file|content|intent):/i.test(uri)) {
      return JSON.stringify({ error: '这个 URI 类型不支持' });
    }
    const res = await openUriNative(uri);
    return JSON.stringify(res);
  }
  if (config.pcMcpEnabled && pcToolMap.has(name)) {
    if (activeDevice !== 'pc' || mode !== 'live') return JSON.stringify({ ok: false, error: 'PC_INACTIVE' });
    return await voice.modelCall(name, arg, call);
  }
  return JSON.stringify({
    error: `工具 ${name} 尚未在客户端实现执行器`,
    name,
    arguments: arg,
  });
}

function handleFunctionCall(call) {
  if (!call || !call.call_id) return;
  const callId = String(call.call_id);
  const name = String(call.name || '');
  if (executedToolCalls.has(callId) || canceledToolCalls.has(callId)) return;
  executedToolCalls.add(callId);
  let args = {};
  let parseError = '';
  try {
    args = call.arguments ? JSON.parse(call.arguments) : {};
  } catch (err) {
    parseError = String(err.message || err);
  }
  toast(`工具调用：${name || '未知工具'}`);
  const run = parseError
    ? Promise.resolve(JSON.stringify({ error: '工具参数 JSON 解析失败：' + parseError }))
    : Promise.resolve(executeClientTool(name, args, call));
  run.then((result) => {
    if (canceledToolCalls.has(callId)) return;
    let shot = null;
    let outputText;
    if (result && result.__pcScreenshot) {
      shot = result.__pcScreenshot;
      outputText = JSON.stringify({
        ok: true,
        width: shot.width,
        height: shot.height,
        screen: { x: shot.screenX, y: shot.screenY, width: shot.screenWidth, height: shot.screenHeight },
        note: '屏幕截图会附在随后的用户图片消息中；鼠标工具坐标使用这张截图的图片像素坐标。',
      });
    } else {
      outputText = formatToolResult(result);
    }
    pendingToolOutputs.set(callId, name);
    if (shot) pendingToolImages.set(callId, shot);
    sendSessionMessage({
      action: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output: outputText },
    });
  }).catch((err) => {
    if (canceledToolCalls.has(callId)) return;
    pendingToolOutputs.set(callId, name);
    sendSessionMessage({
      action: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify({ error: '工具执行异常：' + (err.message || err) }),
      },
    });
  });
}

function upsertDelegationTask(id, patch) {
  const taskId = String(id || '');
  if (!taskId) return;
  const prev = delegationTasks.get(taskId) || { task_id: taskId };
  if (patch.sequence != null && prev.sequence != null && Number(patch.sequence) < Number(prev.sequence)) return;
  const next = { ...prev, ...patch, task_id: taskId, updatedAt: Date.now() };
  delegationTasks.set(taskId, next);
  renderDelegationUI();
}

function renderDelegationUI() {
  if (!el.delegationList) return;
  const tasks = [...delegationTasks.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!tasks.length) {
    el.delegationList.innerHTML = '';
    return;
  }
  el.delegationList.innerHTML = tasks.map((t) => {
    const id = escapeHtml(t.task_id || '');
    const status = escapeHtml(t.status || '');
    const terminal = ['succeeded', 'failed', 'cancelled'].includes(t.status);
    const message = t.message ? `<div class="delegation-message">${escapeHtml(String(t.message))}</div>` : '';
    const files = Array.isArray(t.files) && t.files.length
      ? `<div class="delegation-result">文件：${t.files.map((f) => escapeHtml(String(f?.name || f?.file_id || f))).join('、')}</div>`
      : '';
    const result = t.result
      ? `<div class="delegation-result">结果：${escapeHtml(String(t.result).slice(0, 1200))}</div>`
      : '';
    const metrics = t.metrics ? `<div class="delegation-result">进度统计：${escapeHtml(JSON.stringify(t.metrics))}</div>` : '';
    const cancel = (!terminal && t.status !== 'client_pending')
      ? `<button class="delegation-cancel" type="button" data-cancel-task="${id}">取消任务</button>`
      : '';
    return `<div class="delegation-item"><div class="delegation-head"><span class="delegation-id">${id}</span><span class="delegation-status">${status}</span></div>${message}${files}${result}${metrics}${cancel}</div>`;
  }).join('');
}

function handleServerEvent(action, data) {
  const d = data && typeof data === 'object' ? data : {};
  lastServerEvent = action || '';
  if (action === 'response.function_call_arguments.done') {
    handleFunctionCall(d);
    return;
  }
  if (action === 'response.done') {
    const output = Array.isArray(d.response?.output) ? d.response.output : [];
    for (const item of output) {
      if (item && item.type === 'function_call') handleFunctionCall({ run_id: d.run_id, turn_id: d.turn_id, ...item });
    }
    return;
  }
  if (action === 'response.function_call.cancel_requested') {
    if (d.call_id) {
      canceledToolCalls.add(String(d.call_id));
      const taskId = desktopCalls.get(String(d.call_id));
      if (taskId) pcRequest('/tasks', { action: 'stop', taskId }).catch(() => {});
      pendingToolOutputs.delete(String(d.call_id));
    }
    toast(d.reason ? `已请求取消工具调用：${d.reason}` : '已请求取消工具调用');
    return;
  }
  if (action === 'conversation.item.created') {
    const item = d.item || {};
    if (item.type === 'function_call_output' && item.call_id) {
      const callId = String(item.call_id);
      if (pendingToolOutputs.has(callId)) {
        pendingToolOutputs.delete(callId);
        const shot = pendingToolImages.get(callId);
        if (shot) {
          pendingToolImages.delete(callId);
          const messageId = 'shot-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
          const dataUrl = `data:${shot.mime || 'image/jpeg'};base64,${shot.imageBase64}`;
          const ok = sendSessionMessage({
            action: 'conversation.item.create',
            item: {
              id: messageId,
              type: 'message',
              role: 'user',
              content: [
                {
                  type: 'input_text',
                  text: `这是电脑屏幕的最新截图（pc_screenshot 返回）。请结合图片判断桌面、图标、窗口和控件的位置；鼠标工具的坐标使用这张截图的像素坐标（图片尺寸 ${shot.width}x${shot.height}）。每次操作后重新调用 pc_screenshot 检查结果。`,
                },
                { type: 'input_image', image_url: dataUrl },
              ],
            },
          });
          if (!ok) {
            sendSessionMessage({ action: 'response.create', response: { call_ids: [callId] } });
          } else {
            const entry = { callId };
            entry.timer = setTimeout(() => {
              if (!pendingShotItems.has(messageId)) return;
              pendingShotItems.delete(messageId);
              sendSessionMessage({ action: 'response.create', response: { call_ids: [callId] } });
            }, 6000);
            pendingShotItems.set(messageId, entry);
          }
        } else {
          sendSessionMessage({ action: 'response.create', response: { call_ids: [callId] } });
        }
      }
      return;
    }
    if (item.type === 'message' && item.role === 'user' && pendingShotItems.size > 0) {
      let key = item.id && pendingShotItems.has(String(item.id)) ? String(item.id) : null;
      if (!key) key = pendingShotItems.keys().next().value;
      const entry = pendingShotItems.get(key);
      if (entry) {
        clearTimeout(entry.timer);
        pendingShotItems.delete(key);
        sendSessionMessage({ action: 'response.create', response: { call_ids: [entry.callId] } });
      }
      return;
    }
    return;
  }
  if (action === 'session.delegation.submitted') {
    const id = String(d.delegation_id || '');
    upsertDelegationTask(id, {
      task_id: id, status: 'submitted', admission: d.admission || '',
      message: '平台已受理，等待任务更新',
    });
    toast(`委派任务已提交（${d.admission || '已受理'}）`);
    return;
  }
  if (action === 'session.delegation.updated') {
    const id = String(d.task_id || '');
    if (!id) return;
    if (d.heartbeat) return;
    upsertDelegationTask(id, {
      task_id: id, status: d.status || '', message: d.message || '',
      result: d.result || '', files: Array.isArray(d.files) ? d.files : [],
      sequence: d.sequence, event_type: d.event_type || '', metrics: d.metrics || null,
    });
    if (['succeeded', 'failed', 'cancelled'].includes(d.status)) {
      toast(`委派任务${d.status === 'succeeded' ? '完成' : d.status === 'failed' ? '失败' : '已取消'}`);
    }
    return;
  }
  if (action === 'session.delegation.listed') {
    const tasks = Array.isArray(d.tasks) ? d.tasks : [];
    for (const t of tasks) {
      if (!t || !t.task_id) continue;
      upsertDelegationTask(String(t.task_id), {
        task_id: String(t.task_id), status: t.status || '', message: t.message || '',
        result: t.result || '', files: Array.isArray(t.files) ? t.files : [],
        sequence: t.sequence, event_type: t.event_type || '', metrics: t.metrics || null,
      });
    }
    renderDelegationUI();
    toast(`已刷新任务列表（${tasks.length} 个）`);
    return;
  }
  if (action === 'session.delegation.created') {
    const dg = d.delegation || {};
    const id = String(dg.id || '');
    upsertDelegationTask(id, {
      task_id: id, status: 'client_pending',
      message: '收到客户端委派任务（client 模式需要自备执行器）：' + (d.objective || ''),
    });
    toast('收到客户端委派任务，需自备执行器。');
    return;
  }
  if (action === 'session.delegation.cancelled') {
    const id = String(d.delegation_id || '');
    upsertDelegationTask(id, { task_id: id, status: 'cancelled', message: d.reason || '已取消' });
    return;
  }
  if (action === 'session.files.attached') {
    const files = Array.isArray(d.files) ? d.files : [];
    toast(`文件已关联：${files.length} 个`);
    return;
  }
  if (action === 'session.tool_task.updated') {
    toast(`工具任务已更新：${d.state || '已更新'}`);
    return;
  }
  if (action === 'session.thinking.appended' || action === 'session.commentary.appended'
      || action === 'session.instructions.appended') {
    return;
  }
}

function requestVideo(kind) {
  if (!hasNativeBridge()) {
    toast('画面采集仅在手机 APK 中支持。', 'error');
    return;
  }
  if (!(mode === 'live' || mode === 'paused')) {
    toast('先开始对话，再打开画面。', 'error');
    return;
  }
  videoState = { ...videoState, message: kind === 'screen' ? '正在申请屏幕共享权限…' : '正在申请摄像头权限…' };
  renderVideoUI();
  try {
    if (kind === 'screen') window.MLS.enableScreen();
    else window.MLS.enableCamera();
  } catch (err) {
    videoState.message = '';
    renderVideoUI();
    toast('开启画面失败：' + err.message, 'error');
  }
}

function syncVoiceprintFromNative() {
  if (!hasNativeBridge()) return;
  const st = getVoiceprintStatus();
  vpState = {
    ...vpState,
    hasProfile: Boolean(st.hasProfile),
    enabled: Boolean(st.enabled),
    level: st.level || 'normal',
    updatedAt: st.updatedAt || 0,
    enrolling: false,
    profiles: Array.isArray(st.profiles) ? st.profiles : [],
  };
  vpDraft.enabled = Boolean(st.enabled && st.hasProfile);
  vpDraft.level = st.level || 'normal';
  if (vpState.enabled) {
    config.voiceprint = true;
    config.voiceprintLevel = vpState.level;
    saveConfig({});
  }
  renderVoiceprintUI();
}

let vpEnrollWatchdog = 0;

/** 声纹状态变化（录入中/录入完成/档案增删改/开关切换） */
function handleVoiceprintEvent(vp) {
  const wasEnrolling = Boolean(vpState.enrolling);
  const prevIds = new Set((vpState.profiles || []).map((p) => p.id));
  const profiles = Array.isArray(vp.profiles) ? vp.profiles : (vpState.profiles || []);
  vpState = { ...vpState, ...vp, profiles, enrolling: Boolean(vp.enrolling) };
  if (!vp.enrolling) {
    if (vp.hasProfile) {
      vpDraft.enabled = Boolean(vp.enabled);
      vpDraft.level = vp.level || vpDraft.level;
      config.voiceprint = Boolean(vp.enabled);
      config.voiceprintLevel = vpDraft.level;
      saveConfig({});
    } else {
      vpDraft.enabled = false;
      config.voiceprint = false;
      saveConfig({});
    }
    if (wasEnrolling) {
      clearTimeout(vpEnrollWatchdog);
      vpLiveText = '';
      vpProgress = 0;
      const added = profiles.find((p) => !prevIds.has(p.id));
      if (added) {
        vpEditingId = added.id;
        toast('新声纹已保存，可以给它改个名字。');
      } else if (vp.hasProfile) {
        toast('声纹已就绪：只回应已启用的声纹（约多 0.9 秒延迟）。');
      }
    }
  } else if (!wasEnrolling) {
    vpProgress = 0;
    vpLiveText = '';
    vpEditingId = null;
    toast('开始录入声纹，请朗读屏幕上的句子。');
  }
  renderVoiceprintUI();
}

function setSeg(container, value) {
  for (const btn of container.querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.value === value));
  }
}

function currentSeg(container) {
  const on = container.querySelector('button[aria-pressed="true"]');
  return on?.dataset.value || 'normal';
}

/* ── 状态显示 ─────────────────────────────────────── */

const MODE_TEXT = {
  idle:       { orb: 'idle',       title: '点一下开始',   hint: '戴上耳机效果最好，直接开口说话就行。', chip: '未连接' },
  connecting: { orb: 'connecting', title: '正在接通',     hint: '建连、协商音频、打开麦克风，大约两三秒。', chip: '连接中' },
  live:       { orb: 'listening',  title: '我在听',       hint: '直接开口，随时插话都能打断我。', chip: '已连接' },
  paused:     { orb: 'paused',     title: '已待机',       hint: '说一句话就能唤醒我。', chip: '待机中' },
  error:      { orb: 'error',      title: '连接有问题',   hint: '看一眼下面的提示，或重新开始。', chip: '出错' },
};

function setMode(next) {
  if (mode === 'live' && next !== 'live') voice.stop();
  mode = next;
  el.stage.dataset.mode = next;
  el.stage.dataset.turn = next === 'live' ? (agentBusy ? 'speaking' : 'listening') : '';
  const t = MODE_TEXT[next] || MODE_TEXT.idle;
  el.chip.dataset.state = next;
  el.chipText.textContent = t.chip;
  el.orbState.textContent = next === 'live' ? (agentBusy ? 'speaking' : speech === 'started' ? 'you' : 'ready') : t.orb;
  renderOrbTitle(t);
  el.orb.setAttribute('aria-label', `语音状态：${t.title}`);

  const live = next === 'live' || next === 'paused';
  el.start.hidden = live;
  if (el.retry) el.retry.hidden = next !== 'error';
  el.mute.hidden = !live;
  if (el.videoBtn) el.videoBtn.hidden = !live;
  el.fresh.hidden = !live;
  el.hangup.hidden = !live;
  if (!live && videoState.active) {
    videoState = { ...videoState, active: false, source: 'off', message: '' };
  }
  el.start.disabled = next === 'connecting';
  el.start.querySelector('span').textContent = next === 'error' ? '重新连接' : next === 'connecting' ? '连接中…' : '开始对话';
  renderVideoUI();
}

function renderOrbTitle(t = MODE_TEXT[mode]) {
  el.stage.dataset.turn = mode === 'live' ? (agentBusy ? 'speaking' : 'listening') : '';
  if (mode === 'live') {
    if (agentBusy) {
      el.orbTitle.textContent = '正在回答';
      el.orbTitle.dataset.tone = 'agent';
      el.orbHint.textContent = '直接开口就能打断我';
      el.orbState.textContent = 'speaking';
      orb.setState('speaking');
      return;
    }
    if (speech === 'started') {
      el.orbTitle.textContent = '我在听你说';
      el.orbTitle.dataset.tone = 'user';
      el.orbHint.textContent = '说完停一下，我就接。';
      el.orbState.textContent = 'you';
      orb.setState('listening');
      return;
    }
    el.orbTitle.textContent = muted ? '麦克风已静音' : '我在听';
    el.orbTitle.dataset.tone = '';
    el.orbHint.textContent = muted ? '点麦克风按钮恢复，我现在听不到你。' : '直接开口，随时插话都能打断我。';
    el.orbState.textContent = muted ? 'muted' : 'ready';
    orb.setState('listening');
    return;
  }
  el.orbTitle.textContent = t.title;
  el.orbTitle.dataset.tone = '';
  el.orbHint.textContent = t.hint;
  el.orbState.textContent = t.orb;
  orb.setState(t.orb);
}

/* ── 时间线渲染 ───────────────────────────────────── */

function stamp() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function upsertUser({ turn, text, done }) {
  const key = turn || 'current';
  let item = byUserTurn.get(key);
  if (!item || (item.done && !done && text && !text.startsWith(item.text.slice(0, 6)))) {
    item = { kind: 'user', turn: key, text: '', done: false, at: stamp(), node: null };
    byUserTurn.set(key, item);
    timeline.push(item);
  }
  item.text = text || item.text;
  item.done = Boolean(done);
  if (!item.node) item.node = mount(item);
  paint(item);
  scrollIfNearBottom();
}

function upsertAgent({ runId, turnId, text, done }) {
  const key = runId || 'current';
  let item = byRun.get(key);
  if (!item) {
    item = { kind: 'agent', runId: key, turnId, text: '', done: false, at: stamp(), status: 'streaming', node: null };
    byRun.set(key, item);
    timeline.push(item);
  }
  if (text !== undefined) item.text = text;
  if (turnId) item.turnId = turnId;
  if (done) item.done = true;
  if (!item.node) item.node = mount(item);
  paint(item);
  scrollIfNearBottom();
}

function mount(item) {
  const wrap = document.createElement('div');
  wrap.className = 'msg';
  wrap.dataset.role = item.kind;
  wrap.innerHTML = `
    <div class="msg-head">
      <span class="msg-who">${item.kind === 'user' ? '你' : 'moss-live'}</span>
      <span class="msg-time">${item.at}</span>
      <span class="tag" hidden></span>
    </div>
    <div class="msg-body"></div>`;
  el.stream.appendChild(wrap);
  el.empty.hidden = true;
  return wrap;
}

function paint(item) {
  if (!item.node) return;
  const body = item.node.querySelector('.msg-body');
  const tag = item.node.querySelector('.tag');
  const text = item.text || '';
  if (body.textContent !== text) body.textContent = text;

  if (item.kind === 'user') {
    item.node.dataset.status = item.done ? 'done' : 'draft';
    tag.hidden = true;
  } else if (item.status === 'interrupted') {
    item.node.dataset.status = 'interrupted';
    tag.hidden = false;
    tag.textContent = '已打断';
  } else if (item.done) {
    item.node.dataset.status = 'done';
    tag.hidden = true;
  } else {
    item.node.dataset.status = 'streaming';
    tag.hidden = false;
    tag.textContent = '说话中';
  }
}

function markInterrupted(runId, heardText) {
  const item = byRun.get(runId);
  if (!item) return;
  item.status = 'interrupted';
  if (heardText) item.text = heardText;
  item.done = true;
  paint(item);
}
function scrollIfNearBottom() {
  const s = el.stream;
  const near = s.scrollHeight - s.scrollTop - s.clientHeight < 120;
  if (near) s.scrollTop = s.scrollHeight;
}

function clearTimeline() {
  timeline.length = 0;
  byUserTurn.clear();
  byRun.clear();
  for (const node of el.stream.querySelectorAll('.msg')) node.remove();
  for (const node of el.stream.querySelectorAll('.session-summary')) node.remove();
  el.empty.hidden = false;
}

/* ── 指标 ─────────────────────────────────────────── */

function renderMetrics(info = {}) {
  const parts = [];
  if (mode === 'live' || mode === 'paused') {
    const secs = startedAt ? Math.floor((performance.now() - startedAt) / 1000) : 0;
    parts.push(`<span>通话 <b>${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}</b></span>`);
  }
  if (micLevel > 0.02 && !muted) parts.push(`<span>输入 <b>${Math.round(micLevel * 100)}%</b></span>`);
  if (info.queuedMS > 0) parts.push(`<span>待播 <b>${Math.round(info.queuedMS)} ms</b></span>`);
  if (vpState.enabled && (mode === 'live' || mode === 'paused')) {
    if (vpMatch) {
      const nm = escapeHtml(vpMatch.name || (vpMatch.matched ? '已匹配' : '未匹配'));
      parts.push(`<span class="device">声纹 <b>${nm} ${Math.round((vpMatch.similarity || 0) * 100)}%</b></span>`);
    } else {
      parts.push('<span class="device">声纹 <b>监听中</b></span>');
    }
  }
  if (deviceLabel) parts.push(`<span class="device">设备 <b>${escapeHtml(deviceLabel.slice(0, 22))}</b></span>`);
  el.metrics.innerHTML = parts.join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function toast(message, tone = 'info') {
  el.toast.textContent = message;
  el.toast.dataset.tone = tone;
  el.toast.dataset.show = 'true';
  clearTimeout(toast.handle);
  toast.handle = setTimeout(() => {
    el.toast.dataset.show = 'false';
  }, tone === 'error' ? 6000 : 3600);
}

function syncSessionTools(target) {
  if (!target || session !== target) return;
  config.tools = activeTools();
  config.memoryContext = buildMemoryContext();
  target.config = config;
  const signature = JSON.stringify(config.tools);
  if (mode === 'live' && target._appliedToolsSignature !== signature) {
    target._appliedToolsSignature = signature;
    target.applySession();
  }
}

/* ── 会话 ─────────────────────────────────────────── */

async function start() {
  if (startInFlight || mode === 'connecting' || mode === 'live' || mode === 'paused') return;
  if (Date.now() < retryNotBefore) {
    const seconds = Math.ceil((retryNotBefore - Date.now()) / 1000);
    toast(`上游刚返回限流，请 ${seconds} 秒后再试。`, 'error');
    return;
  }
  // 服务端配了密钥（server/config.json 或环境变量）时，浏览器这边不需要任何输入
  if (!config.apiKey && !server.hasKey) {
    openSheet();
    el.key.focus();
    toast('先填一个 MOSS API Key，或者写进 server/config.json。', 'error');
    return;
  }
  startInFlight = true;
  setMode('connecting');
  clearTimeline();
  usage = null;
  startedAt = 0;
  muted = false;
  agentBusy = false;
  speech = 'stopped';
  vpMatch = null;
  executedToolCalls.clear();
  canceledToolCalls.clear();
  pendingToolOutputs.clear();
  pendingToolImages.clear();
  for (const entry of pendingShotItems.values()) clearTimeout(entry.timer);
  pendingShotItems.clear();
  delegationTasks.clear();
  renderDelegationUI();
  loadMemoriesFromStore();
  voice.reset();
  desktopCalls.clear();
  activeDevice = desiredDeviceForStart();
  syncPcNativeConfig();
  config.tools = activeTools();
  config.memoryContext = buildMemoryContext();
  videoState = { source: 'off', active: false, negotiated: false, codec: '', fps: 0, bitrateKbps: 0, maxLongSide: 0, cameraFacing: config.videoCameraFacing === 'front' ? 'front' : 'back', focus: config.videoFocus || 'auto', message: '' };
  el.mute.setAttribute('aria-pressed', 'false');
  session = createSession();
  const startingSession = session;
  startingSession._appliedToolsSignature = JSON.stringify(config.tools);
  if (config.pcMcpEnabled) {
    loadPcTools().then(() => syncSessionTools(startingSession)).catch(() => {});
  }

  try {
    await startingSession.connect();
  } catch (err) {
    startInFlight = false;
    startingSession.dispose?.();
    if (session === startingSession) session = null;
    setMode('error');
    el.orbHint.textContent = err.message;
    toast(err.message, 'error');
  } finally {
    startInFlight = false;
  }
}

/** 会话回调：启动新会话与挂回已有原生会话共用这一套 */
function createHandlers() {
  return {
      state: (next, detail) => {
        if (next === 'live') {
          if (!startedAt) startedAt = performance.now();
          startInFlight = false;
          setMode('live');
          syncSessionTools(session);
          renderOrbTitle();
        } else if (next === 'paused') {
          setMode('paused');
        } else if (next === 'idle') {
          if (mode === 'connecting') return;
          const wasActive = mode === 'live' || mode === 'paused' || mode === 'connecting';
          if (mode !== 'error') setMode('idle');
          startedAt = 0;
          if (wasActive) setTimeout(() => { extractMemoriesFromHistory({ quiet: true }); }, 700);
        } else if (next === 'closed') {
          setMode('idle');
          if (vpEnrollSession) {
            try { vpEnrollSession.dispose(); } catch {}
            vpEnrollSession = null;
          }
          setTimeout(() => { extractMemoriesFromHistory({ quiet: true }); }, 700);
        } else {
          if (next === 'error') {
            startInFlight = false;
            session?.dispose?.();
            session = null;
          }
          if (next === 'error' && vpState.enrolling) {
            vpState.enrolling = false;
            clearTimeout(vpEnrollWatchdog);
            renderVoiceprintUI();
          }
          setMode(next, detail);
        }
      },
      attached: ({ session_id }) => {
        el.meta.textContent = session_id ? `会话 ${session_id.slice(0, 8)} · 就绪` : '会话就绪';
      },
      configured: ({ kind, data }) => {
        if (kind === 'media' && data.output_audio) {
          el.audioTag.textContent = `${String(data.output_audio.format || 'pcm16').toUpperCase()} ${Math.round((data.output_audio.sample_rate || 48000) / 1000)}k`;
        }
        if (kind === 'session' && data.reply_language) {
          el.meta.textContent = `会话 ${session?.sessionId?.slice(0, 8) || '—'} · ${data.reply_language}`;
        }
      },
      speech: (phase, at) => {
        voice.speech(phase, at);
        speech = phase;
        if (!agentBusy) renderOrbTitle();
      },
      transcript: (evt) => {
        // 录声纹的临时会话：字幕只进录入面板，不写进正式对话时间线
        if (evt.side === 'user' && (vpState.enrolling || vpEnrollSession)) {
          if (vpState.enrolling) {
            vpLiveText = evt.text || '';
            if (el.vpLive) el.vpLive.textContent = vpLiveText;
          }
          return;
        }
        if (evt.side === 'user') {
          upsertUser(evt);
          if (evt.at && Date.now() - evt.at > 2000) return;
          maybeAutoSwitchFromUserText(evt.text || '');
          maybeStopFromUserText(evt.text || '');
          voice.transcript(evt);
        }
        else upsertAgent(evt);
      },
      run: (evt) => {
        if (evt.kind === 'created' || evt.kind === 'started') {
          voice.response(evt);
          agentBusy = true;
          // 真实上游先给音频、后给字幕，这时气泡还没内容：
          // 只在有字时创建气泡，避免屏幕上一串空气泡。
          renderOrbTitle();
        } else if (evt.kind === 'interrupted') {
          agentBusy = false;
          markInterrupted(evt.runId, evt.text);
          renderOrbTitle();
        } else if (evt.kind === 'ended') {
          if (evt.status === 'aborted') {
            const item = byRun.get(evt.runId);
            if (item && !item.text) {
              item.node?.remove();
              byRun.delete(evt.runId);
              const at = timeline.indexOf(item);
              if (at >= 0) timeline.splice(at, 1);
            }
          }
          const item = byRun.get(evt.runId);
          if (item) {
            item.done = true;
            paint(item);
          }
          agentBusy = false;
          renderOrbTitle();
        } else if (evt.kind === 'stop') {
          markInterrupted(evt.runId);
        }
      },
      playhead: (info) => {
        renderMetrics(info);
        const speaking = info.busy;
        if (speaking !== agentBusy && mode === 'live') {
          agentBusy = speaking;
          renderOrbTitle();
        }
        if (speaking) orb.setLevel(0.62);
      },
      micLevel: (lvl) => {
        micLevel = lvl;
        if (speech === 'started' || (mode === 'live' && !agentBusy)) orb.setLevel(lvl);
      },
      micState: () => {},
      deviceLabel: (label) => {
        deviceLabel = label;
        renderMetrics();
      },
      voiceChanged: (name) => toast(`音色已切换：${name.slice(0, 8)}…`),
      voiceprint: (vp) => handleVoiceprintEvent(vp),
      voiceprintMatch: (m) => {
        vpMatch = m;
        if (mode === 'live' || mode === 'paused') renderMetrics();
      },
      videoState: (v) => {
        const prev = videoState;
        videoState = { ...videoState, ...v };
        if (v.active) {
          if (v.origin === 'pc') applyActiveDevice('pc');
          else if (v.origin === 'phone') applyActiveDevice('phone');
          else if (v.source === 'camera') applyActiveDevice('phone');
        } else if (v.source === 'off') {
          // PC 操作委托给 DSH Agent；MOSS 模型不再使用电脑视频流。用户监控画面由独立监控面板获取。
        }
        renderVideoUI();
      },
      outputConfig: () => {},
      serverEvent: (evt) => handleServerEvent(evt.action, evt.data),
      vpProgress: ({ ratio, level }) => {
        vpProgress = ratio;
        if (!vpState.enrolling) return;
        if (el.vpProgress) el.vpProgress.style.width = `${Math.round(ratio * 100)}%`;
        if (el.vpLiveScore) {
          el.vpLiveScore.textContent = ratio > 0
            ? `声纹采集中 ${Math.round(ratio * 100)}%（音量 ${Math.round(level * 100)}%）`
            : '正在连接实时字幕…';
        }
      },
      relayStatus: ({ model, mock }) => {
        el.modelSub.textContent = mock ? `${model} · 本地模拟` : `${model} · 实时语音`;
        el.modelSub.dataset.mock = mock ? 'true' : 'false';
        if (mock) toast('本地模拟上游：界面与协议都是真的，声音是生成的测试音频。');
      },
      usage: (u) => {
        usage = u;
        renderSummary(u);
      },
      warning: ({ code, message }) => {
        console.warn('[moss-live]', code, message);
        if (code === 'start' && /429|请求频率受限|请求过于频繁/.test(message || '')) {
          const seconds = Number(/(\d+)\s*秒/.exec(message || '')?.[1]) || 5;
          retryNotBefore = Date.now() + Math.max(5, Math.min(60, seconds)) * 1000;
        }
        toast(message, 'error');
        if (vpState.enrolling && code !== 'voiceprint') {
          vpState.enrolling = false;
          clearTimeout(vpEnrollWatchdog);
          if (vpEnrollSession) {
            try { vpEnrollSession.dispose(); } catch {}
            vpEnrollSession = null;
          }
          renderVoiceprintUI();
        }
      },
  };
}

/** 原生包用 NativeSession（音频在服务里跑），网页版用 Session（音频在页面里跑） */
function createSession() {
  const on = createHandlers();
  if (hasNativeBridge()) return new NativeSession({ config, on });
  return new Session({ config, on });
}

/** 界面被回收后重建、原生服务仍在通话：直接挂回去 */
function attachRunning() {
  if (session) return;
  session = createSession();
  muted = false;
  speech = 'stopped';
  agentBusy = false;
  startedAt = performance.now();
  setMode('live');
  renderOrbTitle();
  el.meta.textContent = '进行中的会话';
  toast('已回到进行中的通话。');
}

function renderSummary(u) {
  const box = document.createElement('div');
  box.className = 'session-summary';
  const rows = [];
  if (u?.audio_duration_ms != null) rows.push(['语音时长', `${Math.round(u.audio_duration_ms / 1000)} 秒`]);
  if (u?.video_duration_ms != null) rows.push(['视频时长', `${Math.round(u.video_duration_ms / 1000)} 秒`]);
  if (u?.web_search_calls != null) rows.push(['联网搜索', `${u.web_search_calls} 次`]);
  rows.push(['本地播放', `${Math.round((session?.player?.playedMS || 0) / 1000)} 秒`]);
  rows.push(['上行音频', `${((session?.audioBytes || 0) / 32000).toFixed(1)} 秒`]);
  box.innerHTML = `<strong>这次通话结束</strong><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
  el.stream.appendChild(box);
  el.empty.hidden = true;
  scrollIfNearBottom();
}

async function stop() {
  voice.reset();
  if (!session) return;
  setMode('idle');
  await session.close();
  session?.dispose();
  session = null;
  agentBusy = false;
  startedAt = 0;
  renderOrbTitle();
}

/* ── 交互 ─────────────────────────────────────────── */

el.start.addEventListener('click', start);
el.retry?.addEventListener('click', start);
el.hangup.addEventListener('click', stop);
el.fresh.addEventListener('click', async () => {
  await stop();
  start();
});

el.mute.addEventListener('click', () => {
  muted = !muted;
  el.mute.setAttribute('aria-pressed', String(muted));
  el.mute.querySelector('span').textContent = muted ? '已静音' : '麦克风';
  el.mute.querySelector('use').setAttribute('href', muted ? '#ic-mic-off' : '#ic-mic');
  session?.setMuted(muted);
  renderOrbTitle();
});



/* ── 设置抽屉 ─────────────────────────────────────── */

function openSheet() {
  fillForm();
  refreshUpdateVersion();
  orb.stop();
  el.sheet.dataset.open = 'true';
  el.scrim.dataset.open = 'true';
  el.settings.setAttribute('aria-expanded', 'true');
  el.key.type = 'password';
}

let updateApkUrl = '';
const updateField = $('app-update-field');
const updateButton = $('app-update-check');
const updateCancel = $('app-update-cancel');
const updateStatus = $('app-update-status');
const updateProgress = $('app-update-progress');

function refreshUpdateVersion() {
  if (!updateField) return;
  const native = hasNativeBridge() && typeof window.MLS?.checkAppUpdate === 'function';
  updateField.hidden = !native;
  if (native) $('app-version').textContent = '当前 ' + (window.MLS.appVersion() || '未知版本');
}

window.__mlsOnAppUpdate = (event) => {
  if (!updateStatus) return;
  const actions = {
    checking: '正在检查官方发行页…',
    unavailable: '没有可用的新版',
    available: `发现新版 ${event.version}，可下载安装`,
    downloading: `正在下载 ${event.percent}% · ${event.receivedMB} / ${event.totalMB} MB`,
    downloaded: '下载完成，正在打开 Android 安装确认…',
    awaitingPermission: '请允许 moss-live 安装未知应用，返回后会继续安装。',
    installing: '正在准备系统安装器…',
    installed: '安装完成，请重新打开应用。',
    error: `更新失败：${event.message || '请检查网络后重试。'}`,
    cancelled: '已取消下载。',
  };
  updateStatus.textContent = actions[event.action] || '更新状态已变化';
  if (event.currentVersion) $('app-version').textContent = '当前 ' + event.currentVersion;
  if (event.action === 'available') {
    updateApkUrl = event.url || '';
    updateButton.textContent = '下载安装 ' + event.version;
    updateButton.disabled = !updateApkUrl;
  }
  if (event.action === 'unavailable' || event.action === 'error' || event.action === 'cancelled') {
    updateApkUrl = '';
    updateButton.textContent = event.action === 'unavailable' ? '重新检查' : '检查更新';
    updateButton.disabled = false;
    updateCancel.hidden = true;
    updateProgress.hidden = true;
  }
  if (event.action === 'downloading') {
    updateProgress.hidden = false;
    if (event.totalMB === '未知') updateProgress.removeAttribute('value');
    else updateProgress.value = Number(event.percent) || 0;
    updateCancel.hidden = false;
    updateButton.disabled = true;
  }
  if (event.action === 'checking' || event.action === 'installing' || event.action === 'downloaded' || event.action === 'awaitingPermission') {
    updateButton.disabled = true;
  }
  if (event.action === 'downloaded' || event.action === 'awaitingPermission' || event.action === 'installed') {
    updateProgress.value = 100;
    updateCancel.hidden = true;
  }
  if (event.action === 'error') toast(event.message || '更新失败，请稍后重试。', 'error');
};

updateButton?.addEventListener('click', () => {
  if (updateApkUrl) window.MLS?.downloadAppUpdate?.(updateApkUrl);
  else window.MLS?.checkAppUpdate?.();
});
updateCancel?.addEventListener('click', () => window.MLS?.cancelAppUpdate?.());

function closeSheet() {
  el.sheet.dataset.open = 'false';
  el.scrim.dataset.open = 'false';
  el.settings.setAttribute('aria-expanded', 'false');
  if (!document.hidden) orb.start();
}

el.settings.addEventListener('click', () => (el.sheet.dataset.open === 'true' ? closeSheet() : openSheet()));
el.close.addEventListener('click', closeSheet);
el.scrim.addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && el.sheet.dataset.open === 'true') closeSheet();
});

el.scenario.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-value]');
  if (!btn) return;
  setSeg(el.scenario, btn.dataset.value);
});

if (el.videoBtn) {
  el.videoBtn.addEventListener('click', () => {
    openSheet();
    setTimeout(() => {
      try { document.getElementById('video-field')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch {}
    }, 320);
  });
}
if (el.videoCamera) el.videoCamera.addEventListener('click', () => requestVideo('camera'));
if (el.videoScreen) el.videoScreen.addEventListener('click', () => requestVideo('screen'));
if (el.videoOff) {
  el.videoOff.addEventListener('click', () => {
    if (!hasNativeBridge()) return;
    const s = SessionServiceCurrent();
    if (window.MLS && window.MLS.disableVideo) window.MLS.disableVideo();
    videoState = { ...videoState, message: '' };
    renderVideoUI();
  });
}

function SessionServiceCurrent() {
  return Boolean(session);
}

if (el.sayBtn) {
  el.sayBtn.addEventListener('click', () => {
    const text = el.sayText?.value.trim() || '';
    if (!text) {
      toast('先输入要播报的文字。', 'error');
      return;
    }
    if (!session?.attached || !(mode === 'live' || mode === 'paused')) {
      toast('先开始对话，再使用主动播报。', 'error');
      return;
    }
    const msg = {
      action: 'response.create',
      event_id: 'say-' + Date.now(),
      response: { speech: text, interrupt: Boolean(el.sayInterrupt?.checked) },
    };
    try {
      if (typeof session.sendJSON === 'function') session.sendJSON(msg);
      else if (typeof session.send === 'function') session.send(msg);
      else throw new Error('当前会话不支持发送');
      toast('已发送播报。');
      if (el.sayText) el.sayText.value = '';
    } catch (err) {
      toast('播报失败：' + err.message, 'error');
    }
  });
}

function openExternalUrl(url) {
  if (hasNativeBridge() && window.MLS && window.MLS.openExternal) {
    window.MLS.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener');
  }
}
if (el.mossConsole) el.mossConsole.addEventListener('click', () => openExternalUrl('https://platform.moss.cn/'));
if (el.mossPricing) el.mossPricing.addEventListener('click', () => openExternalUrl('https://platform.moss.cn/pricing'));

function newEventId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sendContextAppend(action, prefix) {
  const text = Array.from((el.appendText?.value || '').trim()).slice(0, 2000).join('');
  if (!text) {
    toast('先输入要追加的文本。', 'error');
    return;
  }
  const msg = { action, event_id: newEventId(prefix), content: text };
  if (action === 'session.commentary.append') msg.status = 'completed';
  if (sendSessionMessage(msg)) {
    el.appendText.value = '';
    toast('已发送上下文追加。');
  }
}
if (el.appendThinking) el.appendThinking.addEventListener('click', () => sendContextAppend('session.thinking.append', 'think'));
if (el.appendCommentary) el.appendCommentary.addEventListener('click', () => sendContextAppend('session.commentary.append', 'comm'));
if (el.appendInstructions) el.appendInstructions.addEventListener('click', () => sendContextAppend('session.instructions.append', 'instr'));
if (el.cancelResponse) {
  el.cancelResponse.addEventListener('click', () => {
    if (sendSessionMessage({ action: 'response.cancel' })) toast('已请求取消当前回复。');
  });
}

if (el.delegationSubmit) {
  el.delegationSubmit.addEventListener('click', () => {
    const objective = (el.delegationObjective?.value || '').trim();
    if (!objective) {
      toast('先输入委派任务目标。', 'error');
      return;
    }
    const bytes = new TextEncoder().encode(objective).length;
    if (bytes > 16000) {
      toast('委派目标太长（最多 16000 字节）。', 'error');
      return;
    }
    if (sendSessionMessage({
      action: 'session.delegation.submit',
      event_id: newEventId('delsub'),
      objective,
    })) {
      toast('已提交委派任务请求。');
    }
  });
}
if (el.delegationListBtn) {
  el.delegationListBtn.addEventListener('click', () => {
    if (sendSessionMessage({ action: 'session.delegation.list' })) toast('已请求任务列表。');
  });
}
if (el.filesAttach) {
  el.filesAttach.addEventListener('click', () => {
    const raw = (el.fileIds?.value || '').trim();
    const ids = raw.split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean);
    if (!ids.length) {
      toast('先填写已上传的文件 ID。', 'error');
      return;
    }
    if (sendSessionMessage({
      action: 'session.files.attach',
      event_id: newEventId('files'),
      file_ids: ids,
    })) {
      toast('已请求关联文件。');
    }
  });
}
if (el.delegationList) {
  el.delegationList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cancel-task]');
    if (!btn) return;
    const id = btn.dataset.cancelTask;
    if (sendSessionMessage({ action: 'session.delegation.cancel', delegation_id: id })) {
      toast('已发送取消任务请求。');
    }
  });
}

if (el.permLocation) {
  el.permLocation.addEventListener('click', () => {
    if (!hasNativeBridge() || typeof window.MLS?.requestLocationPermission !== 'function') {
      toast('定位权限在手机 APK 内可用。', 'error');
      return;
    }
    try {
      window.MLS.requestLocationPermission();
      toast('已请求定位权限，请在系统弹窗里选择。');
    } catch (err) {
      toast('发起定位授权失败：' + (err.message || err), 'error');
    }
  });
}
if (el.permAccessibility) {
  el.permAccessibility.addEventListener('click', () => {
    if (!hasNativeBridge() || typeof window.MLS?.openAccessibilitySettings !== 'function') {
      toast('无障碍设置在手机 APK 内可用。', 'error');
      return;
    }
    try {
      window.MLS.openAccessibilitySettings();
      toast('请在系统无障碍列表里找到 moss-live 并开启，返回后自动刷新。');
    } catch (err) {
      toast('打开无障碍设置失败：' + (err.message || err), 'error');
    }
  });
}

if (el.memoryList) {
  el.memoryList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del-memory]');
    if (!btn) return;
    const id = btn.dataset.delMemory;
    const before = memories.length;
    memories = memories.filter((m) => m.id !== id);
    if (memories.length === before) return;
    persistMemories();
    renderMemoryUI();
    config.memoryContext = buildMemoryContext();
    if (session?.attached) {
      try { session.config = config; session.applySession(); } catch {}
    }
    toast('已删除这条记忆。');
  });
}
if (el.memoryClear) {
  el.memoryClear.addEventListener('click', () => {
    if (!memories.length) {
      toast('当前没有长期记忆。');
      return;
    }
    memories = [];
    persistMemories();
    renderMemoryUI();
    config.memoryContext = '';
    if (session?.attached) {
      try { session.config = config; session.applySession(); } catch {}
    }
    toast('已清空长期记忆。');
  });
}
if (el.memoryExtract) {
  el.memoryExtract.addEventListener('click', async () => {
    if (!hasNativeBridge()) {
      toast('历史记录提炼在手机 APK 内可用。', 'error');
      return;
    }
    const old = el.memoryExtract.textContent;
    el.memoryExtract.disabled = true;
    el.memoryExtract.textContent = '提炼中…';
    try {
      await extractMemoriesFromHistory({ quiet: false, force: true });
      config.memoryContext = buildMemoryContext();
      if (session?.attached) {
        try { session.config = config; session.applySession(); } catch {}
      }
    } finally {
      el.memoryExtract.disabled = false;
      el.memoryExtract.textContent = old;
    }
  });
}

if (el.pcTest) {
  el.pcTest.addEventListener('click', async () => {
    if (!hasNativeBridge()) {
      toast('电脑 MCP 只在手机 APK 中可用。', 'error');
      return;
    }
    config.pcMcpUrl = el.pcUrl ? el.pcUrl.value.trim() : '';
    config.pcMcpToken = el.pcToken ? el.pcToken.value.trim() : '';
    config.pcMcpEnabled = true;
    if (el.pcEnabled) el.pcEnabled.checked = true;
    el.pcTest.disabled = true;
    pcStatusText = '连接中…';
    renderPcUI();
    try {
      const tools = await loadPcTools();
      config.tools = activeTools();
      if (session) {
        try { session.config = config; } catch {}
      }
      if (tools && tools.length) {
        toast(`电脑 MCP 已连接：${tools.length} 个工具`);
      } else {
        toast(pcStatusText || '电脑 MCP 连接失败', 'error');
      }
    } finally {
      el.pcTest.disabled = false;
      renderPcUI();
    }
  });
}

el.vpToggle.addEventListener('click', () => {
  if (!vpState.hasProfile) {
    toast('还没录入声纹，先点「添加声纹」。', 'error');
    return;
  }
  if (vpEnabledCount() === 0) {
    toast('先启用至少一个声纹。', 'error');
    return;
  }
  vpDraft.enabled = !vpDraft.enabled;
  renderVoiceprintUI();
});

el.vpLevel.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-value]');
  if (!btn) return;
  vpDraft.level = btn.dataset.value;
  renderVoiceprintUI();
});

function commitVpRename(id, value) {
  if (!id || !hasNativeBridge()) return;
  const name = String(value || '').trim();
  if (!name) {
    vpEditingId = null;
    renderVoiceprintUI();
    return;
  }
  const p = (vpState.profiles || []).find((x) => x.id === id);
  if (p) p.name = name;
  vpEditingId = null;
  renderVoiceprintUI();
  window.MLS?.renameVoiceprintProfile?.(id, name);
}

el.vpList.addEventListener('click', (e) => {
  if (!hasNativeBridge() || vpState.enrolling) return;
  const item = e.target.closest('.vp-item');
  const btn = e.target.closest('[data-action]');
  if (!item || !btn) return;
  const id = item.dataset.id;
  const action = btn.dataset.action;
  if (action === 'toggle') {
    const p = (vpState.profiles || []).find((x) => x.id === id);
    if (p) window.MLS?.setVoiceprintProfileEnabled?.(id, !p.enabled);
  } else if (action === 'rename') {
    vpEditingId = id;
    renderVoiceprintUI();
    const input = el.vpList.querySelector('.vp-name-input');
    if (input) {
      input.focus();
      input.select();
    }
  } else if (action === 'save-rename') {
    const input = item.querySelector('.vp-name-input');
    if (input) commitVpRename(id, input.value);
  } else if (action === 'cancel-rename') {
    vpEditingId = null;
    renderVoiceprintUI();
  } else if (action === 'delete') {
    window.MLS?.deleteVoiceprintProfile?.(id);
    toast('已删除该声纹。');
  }
});

el.vpList.addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('vp-name-input')) return;
  const item = e.target.closest('.vp-item');
  const id = item?.dataset.id;
  if (e.key === 'Enter') {
    e.preventDefault();
    commitVpRename(id, e.target.value);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    vpEditingId = null;
    renderVoiceprintUI();
  }
});

el.vpEnroll.addEventListener('click', async () => {
  if (!hasNativeBridge() || vpState.enrolling) return;
  const hadCall = Boolean(session) || mode !== 'idle';
  vpState.enrolling = true;
  vpDraft.enabled = true;
  vpProgress = 0;
  vpLiveText = '';
  vpEditingId = null;
  renderVoiceprintUI();

  if (vpEnrollSession) {
    try { vpEnrollSession.dispose(); } catch {}
    vpEnrollSession = null;
  }
  if (session) {
    try { await session.close(); } catch {}
    try { session.dispose?.(); } catch {}
    session = null;
  }
  if (hadCall) {
    setMode('idle');
    toast('已结束当前通话，开始录入声纹。');
  }
  // 录声纹要一条能收实时字幕的临时原生会话；先建监听对象再让原生启动
  vpEnrollSession = new NativeSession({ config: { ...config, enrollOnly: true }, on: createHandlers() });
  try {
    if (window.MLS && window.MLS.enrollVoiceprint) {
      window.MLS.enrollVoiceprint(4, JSON.stringify(config));
    } else {
      vpEnrollSession.dispose();
      vpEnrollSession = null;
      vpState.enrolling = false;
      renderVoiceprintUI();
      toast('当前环境不支持录制声纹。', 'error');
      return;
    }
  } catch (err) {
    vpState.enrolling = false;
    renderVoiceprintUI();
    toast('开始录入失败：' + err.message, 'error');
    return;
  }
  clearTimeout(vpEnrollWatchdog);
  vpEnrollWatchdog = setTimeout(() => {
    if (vpState.enrolling) {
      vpState.enrolling = false;
      try { window.MLS?.stop?.(); } catch {}
      renderVoiceprintUI();
      toast('录入超时，请重试。', 'error');
    }
  }, 25000);
});

el.save.addEventListener('click', async () => {
  const next = readForm();
  // 服务端已有密钥时，这里可以留空（表示沿用服务端配置）
  if (!next.apiKey && !server.hasKey) {
    el.key.parentElement.dataset.invalid = 'true';
    el.keyHint.textContent = '必填。到 platform.moss.cn 控制台创建 API Key，或写进 server/config.json。';
    el.key.focus();
    return;
  }
  el.key.parentElement.dataset.invalid = 'false';
  const oldDeviceMode = config.deviceMode;
  const voiceChanged = next.voice !== config.voice;
  saveConfig(next);
  if (config.pcMcpEnabled) {
    try { await loadPcTools(); } catch {}
  } else {
    pcTools = [];
    pcToolMap.clear();
    pcStatusText = '';
    pcScreenInfo = null;
    renderPcUI();
  }
  syncPcNativeConfig();
  if (session?.attached && (next.deviceMode !== oldDeviceMode || (!config.pcMcpEnabled && activeDevice === 'pc'))) {
    const desired = desiredDeviceForStart();
    if (desired !== activeDevice) switchActiveDevice(desired, { force: true });
  }
  config.tools = activeTools();
  config.memoryContext = buildMemoryContext();
  if (session) {
    try { session.config = config; } catch {}
  }
  if (hasNativeBridge() && window.MLS && window.MLS.setVoiceprint) {
    window.MLS.setVoiceprint(Boolean(next.voiceprint), next.voiceprintLevel || 'normal');
  }
  if (hasNativeBridge() && window.MLS && window.MLS.setVideoConfig) {
    window.MLS.setVideoConfig(JSON.stringify(next));
  }
  if (hasNativeBridge() && window.MLS && window.MLS.setOutputConfig) {
    window.MLS.setOutputConfig(Number(next.outputVolume) || 0, Number(next.outputSpeed) || 1, Math.round(Number(next.deliveryLeadMs) || 0));
  }
  closeSheet();
  if (session?.attached) {
    session.applySession();
    if (voiceChanged) session.changeVoice(next.voice);
    toast('设置已下发到当前会话。');
  } else {
    toast('已保存，下次接通时生效。');
  }
});

el.reset.addEventListener('click', () => {
  saveConfig({ ...DEFAULTS, apiKey: config.apiKey });
  pcTools = [];
  pcToolMap.clear();
  pcStatusText = '';
  config.tools = activeTools();
  config.memoryContext = buildMemoryContext();
  renderPcUI();
  if (session) {
    try { session.config = config; } catch {}
  }
  vpDraft.enabled = false;
  vpDraft.level = 'normal';
  if (hasNativeBridge() && window.MLS && window.MLS.setVoiceprint) {
    window.MLS.setVoiceprint(false, 'normal');
  }
  fillForm();
  toast('已恢复默认人设与参数。');
});

/* ── 启动 ─────────────────────────────────────────── */

setMode('idle');
renderMetrics();
setInterval(() => {
  if (mode === 'live' || mode === 'paused') renderMetrics();
}, 1000);

/** 问一下服务端：密钥配好了没、是不是本地模拟。 */
async function probeServer() {
  try {
    const res = await fetch('/healthz', { cache: 'no-store' });
    const info = await res.json();
    server = {
      hasKey: Boolean(info.hasKey),
      model: info.model || 'moss-live-1.1',
      mock: Boolean(info.mock),
      native: Boolean(info.native),
      known: true,
    };
    el.modelSub.textContent = `${server.model} · ${server.mock ? '本地模拟' : '实时语音'}`;
    el.modelSub.dataset.mock = server.mock ? 'true' : 'false';
    applyKeyHint();
  } catch {
    server.known = false;
  }
}

/** 注册 Service Worker，让「添加到主屏幕」装出来是个独立 App。 */
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  // 只有 HTTPS 或 localhost 才允许注册
  if (!window.isSecureContext) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch (err) {
    console.warn('[moss-live] Service Worker 注册失败', err);
  }
}

installNativeBridge();
window.__mlsOnLocation = (evt) => {
  const id = String(evt && evt.id || '');
  const waiter = pendingLocations.get(id);
  if (!waiter) return;
  clearTimeout(waiter.timer);
  pendingLocations.delete(id);
  waiter.resolve({
    ok: !!evt.ok,
    latitude: evt.latitude,
    longitude: evt.longitude,
    accuracy: evt.accuracy,
    provider: evt.provider,
    time: evt.time,
    error: evt.error || '',
  });
};
window.__mlsOnUriResult = (evt) => {
  const id = String(evt && evt.id || '');
  const waiter = pendingUris.get(id);
  if (!waiter) return;
  clearTimeout(waiter.timer);
  pendingUris.delete(id);
  waiter.resolve({ ok: !!evt.ok, error: evt.error || '' });
};
window.__mlsOnPermission = (evt) => {
  if (!evt) return;
  permissionState = {
    ...permissionState,
    location: evt.location,
    fineLocation: evt.fineLocation,
    coarseLocation: evt.coarseLocation,
    camera: evt.camera,
    microphone: evt.microphone,
    notifications: evt.notifications,
    accessibility: evt.accessibility,
  };
  renderPermissionUI();
};
window.__mlsOnAppResult = (evt) => {
  const id = String(evt && evt.id || '');
  const waiter = pendingApps.get(id);
  if (!waiter) return;
  clearTimeout(waiter.timer);
  pendingApps.delete(id);
  waiter.resolve({
    ok: !!evt.ok,
    label: evt.label || '',
    package: evt.package || '',
    error: evt.error || '',
  });
};
if (hasNativeBridge()) {
  window.__mlsOnVoiceprint = handleVoiceprintEvent;
  window.__mlsOnWarning = (evt) => {
    if (evt && evt.message) toast(evt.message, 'error');
  };
}

loadMemoriesFromStore();
renderMemoryUI();
renderPcUI();
refreshPermissionUI();
setTimeout(() => {
  if (hasNativeBridge()) extractMemoriesFromHistory({ quiet: true });
}, 1500);
if (config.pcMcpEnabled) {
  setTimeout(() => { loadPcTools(); }, 1200);
}

probeServer().then(() => {
  // 打包成 APK 时不注册 Service Worker：进程内服务每次都直读 assets，
  // 缓存只会让换包后还看到旧界面。
  if (!server.native) registerSW();
  try {
    if (hasNativeBridge()) syncVoiceprintFromNative();
  } catch (err) {
    console.warn('[moss-live] 同步声纹状态失败', err);
  }
  // APK 里界面被回收重建、而原生服务还在通话：直接挂回去
  try {
    if (hasNativeBridge() && window.MLS.isRunning && window.MLS.isRunning()) attachRunning();
  } catch (err) {
    console.warn('[moss-live] 挂回原生会话失败', err);
  }
});

function applyMonitorLayout(imgW, imgH) {
  if (!el.monitorImg) return;
  const view = el.monitorImg.parentElement;
  if (!view) return;
  const vw = view.clientWidth;
  const vh = view.clientHeight;
  if (!vw || !vh) return;
  const w = Number(imgW) || el.monitorImg.naturalWidth || 16;
  const h = Number(imgH) || el.monitorImg.naturalHeight || 9;
  const ratio = w > 0 && h > 0 ? w / h : 16 / 9;
  const portrait = window.innerHeight >= window.innerWidth;
  let dispW;
  let dispH;
  let rotate = 0;
  if (portrait && ratio >= 1) {
    // 竖屏拿手机看横屏电脑：把电脑画面旋转 90° 铺满竖屏。
    rotate = 90;
    dispH = Math.min(vw, vh / ratio);
    dispW = dispH * ratio;
  } else {
    dispW = Math.min(vw, vh * ratio);
    dispH = dispW / ratio;
  }
  el.monitorImg.style.width = Math.max(1, Math.round(dispW)) + 'px';
  el.monitorImg.style.height = Math.max(1, Math.round(dispH)) + 'px';
  el.monitorImg.style.transform = rotate ? `rotate(${rotate}deg)` : 'none';
}

function refreshMonitorLayoutSoon() {
  if (!monitorOpen) return;
  const run = () => {
    if (!monitorOpen || !el.monitorImg) return;
    applyMonitorLayout(el.monitorImg.naturalWidth, el.monitorImg.naturalHeight);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(run));
  else setTimeout(run, 60);
}

let monitorTimer = null;
let monitorOpen = false;
let monitorRequestId = 0;

function pcMonitorBaseUrl() {
  if (!config.pcMcpEnabled || !config.pcMcpUrl) return '';
  return normalizePcUrl(config.pcMcpUrl).replace(/\/mcp$/, '');
}

function schedulePcMonitor(delayMs) {
  if (monitorTimer) clearTimeout(monitorTimer);
  monitorTimer = null;
  if (!monitorOpen) return;
  monitorTimer = setTimeout(() => {
    monitorTimer = null;
    refreshPcMonitorFrame();
  }, delayMs);
}

function refreshPcMonitorFrame() {
  if (!monitorOpen) return;
  const base = pcMonitorBaseUrl();
  if (!base) return;
  const reqId = ++monitorRequestId;
  const token = encodeURIComponent(config.pcMcpToken || '');
  // 先把下一帧完整加载到离屏 Image 再替换，避免每帧设置 img.src 造成闪烁/空白。
  const next = new Image();
  let settled = false;
  const timeout = setTimeout(() => {
    if (settled) return;
    settled = true;
    if (reqId !== monitorRequestId || !monitorOpen) return;
    if (el.monitorHint) el.monitorHint.textContent = '画面获取超时：确认电脑端 Agent 在运行，且手机和电脑在同一网络。';
    schedulePcMonitor(1200);
  }, 4500);
  next.onload = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    if (reqId !== monitorRequestId || !monitorOpen) return;
    if (el.monitorImg) el.monitorImg.src = next.src;
    applyMonitorLayout(next.naturalWidth || 16, next.naturalHeight || 9);
    if (el.monitorHint) el.monitorHint.textContent = '电脑实时画面（只给用户看，MOSS 模型不会读取这路画面）';
    schedulePcMonitor(350);
  };
  next.onerror = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    if (reqId !== monitorRequestId || !monitorOpen) return;
    if (el.monitorHint) el.monitorHint.textContent = '画面获取失败：确认电脑端 Agent 在运行，且手机和电脑在同一网络。';
    schedulePcMonitor(1500);
  };
  next.src = `${base}/monitor.jpg?token=${token}&t=${Date.now()}`;
}

function openPcMonitor() {
  const base = pcMonitorBaseUrl();
  if (!base) {
    toast('先在设置里配置并启用电脑 MCP，才能看电脑画面。', 'error');
    return;
  }
  monitorOpen = true;
  refreshMonitorTask();
  monitorRequestId++;
  if (el.monitorModal) el.monitorModal.hidden = false;
  if (el.monitorHint) el.monitorHint.textContent = '正在连接电脑画面…';
  refreshMonitorLayoutSoon();
  refreshPcMonitorFrame();
}

function closePcMonitor() {
  monitorOpen = false;
  clearTimeout(taskTimer);
  monitorRequestId++;
  if (monitorTimer) clearTimeout(monitorTimer);
  monitorTimer = null;
  if (el.monitorModal) el.monitorModal.hidden = true;
  if (el.monitorImg) {
    el.monitorImg.removeAttribute('src');
    el.monitorImg.style.transform = 'none';
  }
}

window.addEventListener('resize', refreshMonitorLayoutSoon);
window.addEventListener('orientationchange', () => setTimeout(refreshMonitorLayoutSoon, 120));
try { screen.orientation?.addEventListener?.('change', refreshMonitorLayoutSoon); } catch {}

if (el.stopAgentBtn) el.stopAgentBtn.addEventListener('click', async () => {
  const r = await stopDshAgentRemote();
  if (r && r.stopped) toast('已发送急停：电脑操作正在停止。', '');
  else if (r && r.ok) toast('当前没有正在运行的电脑任务。', '');
  else toast('急停失败：' + ((r && r.error) || '检查电脑端 Agent 和网络'), 'error');
});

let taskTimer;
let monitorTask;
async function refreshMonitorTask() {
  clearTimeout(taskTimer);
  try {
    const { task } = await pcRequest('/tasks');
    monitorTask = task;
    const status = { running: '执行中', pausing: '正在暂停', paused: '已暂停', stopped: task?.reason === 'USER_TAKEOVER' ? '已接管' : '已停止',
      stopping: '正在停止', failed: '执行失败', completed: '已完成' };
    $('monitor-progress').textContent = task ? [status[task.status], task.total && (task.step + '/' + task.total), task.op].filter(Boolean).join(' · ') : '等待任务';
    $('monitor-pause').hidden = !task || !['pc_flow','desktop_flow','ask_dsh_agent'].includes(task.tool) || !['running','paused'].includes(task.status);
    $('monitor-pause').textContent = task?.status === 'paused' ? '继续' : '暂停';
    const dot = $('monitor-dot');
    const mark = task?.marker;
    dot.hidden = !mark || !pcScreenInfo || Date.now() + (clockSync?.offset || 0) - mark.at > 2500;
    if (!dot.hidden) {
      const x = (mark.x - pcScreenInfo.x) / pcScreenInfo.width;
      const y = (mark.y - pcScreenInfo.y) / pcScreenInfo.height;
      const rect = el.monitorImg.getBoundingClientRect();
      const view = dot.parentElement.getBoundingClientRect();
      const rotated = el.monitorImg.style.transform.includes('rotate');
      dot.style.left = rect.left - view.left + (rotated ? 1 - y : x) * rect.width + 'px';
      dot.style.top = rect.top - view.top + (rotated ? x : y) * rect.height + 'px';
    }
  } catch { $('monitor-progress').textContent = '任务状态不可用'; }
  if (monitorOpen) taskTimer = setTimeout(refreshMonitorTask, 350);
}
$('monitor-stop').onclick = async () => {
  const r = await stopDshAgentRemote();
  toast(r.ok ? (r.stopped ? '已请求接管' : '没有正在执行的任务') : '接管失败，请检查连接');
};
$('monitor-pause').onclick = async () => {
  if (!monitorTask) return;
  const result = JSON.parse(await changeFlow(monitorTask.status === 'paused' ? 'resume' : 'pause', monitorTask.taskId));
  if (!result.ok) toast(result.error);
};
if (el.monitorBtn) el.monitorBtn.addEventListener('click', openPcMonitor);
if (el.monitorClose) el.monitorClose.addEventListener('click', closePcMonitor);
if (el.monitorImg) {
  el.monitorImg.addEventListener('error', () => {
    if (monitorOpen && el.monitorHint) el.monitorHint.textContent = '画面获取失败：确认电脑端 Agent 在运行，且手机和电脑在同一网络。';
  });
}

// 手机上把页面滑出去不挂断，只是暂停上报；从无障碍设置等页面回来时刷新权限状态
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshPermissionUI();
  else if (config.localVoice) voice.stop();
});
window.addEventListener('focus', () => { refreshPermissionUI(); });

window.addEventListener('beforeunload', () => session?.dispose());
