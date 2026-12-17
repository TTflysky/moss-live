/* 声环渲染：振幅驱动的不规则声纹环 + 呼吸辉光 + 环绕粒子。
   只在 canvas 上画，不做任何 DOM 依赖，便于 demo 与正式页共用。 */

export const ORB_STATES = ['idle', 'connecting', 'listening', 'thinking', 'speaking', 'paused', 'error'];

const PALETTE = {
  // idle 也要能看出是品牌石灰，只是压暗、压饱和
  idle:       { hue: 118, sat: 0.10, light: 0.64, glow: 0.08, arc: 0.22, speed: 0.16 },
  connecting: { hue: 88,  sat: 0.18, light: 0.82, glow: 0.16, arc: 0.55, speed: 0.65 },
  listening:  { hue: 132, sat: 0.22, light: 0.86, glow: 0.28, arc: 0.92, speed: 0.42 },
  thinking:   { hue: 88,  sat: 0.20, light: 0.86, glow: 0.22, arc: 0.56, speed: 0.65 },
  speaking:   { hue: 84,  sat: 0.22, light: 0.91, glow: 0.30, arc: 0.95, speed: 0.42 },
  paused:     { hue: 82,  sat: 0.14, light: 0.73, glow: 0.12, arc: 0.28, speed: 0.12 },
  error:      { hue: 25,  sat: 0.24, light: 0.68, glow: 0.24, arc: 0.66, speed: 0.30 },
};

const mix = (a, b, t) => a + (b - a) * t;

/**
 * OKLCH → rgba 字符串。
 * 不直接把 oklch() 交给 canvas：Android WebView 对 canvas 里的 oklch 解析和桌面 Chrome
 * 不一致（会把颜色算成暗红），自己换算成 sRGB 最稳。
 * L 0..1，C 0..0.4，H 角度，a 0..1。
 */
function oklchRgb(L, C, H, alpha) {
  const rad = (H * Math.PI) / 180;
  const a = C * Math.cos(rad);
  const b = C * Math.sin(rad);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  const enc = (x) => {
    const v = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(Math.max(0, x), 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  return `rgba(${enc(lr)}, ${enc(lg)}, ${enc(lb)}, ${alpha})`;
}

export function createOrb(canvas, { onFrame } = {}) {
  const ctx = canvas.getContext('2d', { alpha: true });
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = 0, h = 0, cx = 0, cy = 0, radius = 0;

  let state = 'idle';
  let level = 0;          // 0..1 目标电平
  let smooth = 0;         // 平滑后的电平
  let spin = 0;
  let t0 = performance.now();
  let raf = 0;
  let frameTimer = 0;
  let running = false;
  let visualMode = 'ring';
  const waveform = Array(64).fill(0);

  // 每个参数独立插值，切状态时颜色平滑过渡
  const cur = { hue: PALETTE.idle.hue, sat: PALETTE.idle.sat, light: PALETTE.idle.light, glow: PALETTE.idle.glow, arc: PALETTE.idle.arc, speed: PALETTE.idle.speed };

  // 声纹环采样点数
  const N = 96;

  const particles = Array.from({ length: 12 }, (_, i) => ({
    a: (i / 12) * Math.PI * 2,
    r: 1.06 + Math.random() * 0.2,
    s: 0.12 + Math.random() * 0.5,
    size: 0.9 + Math.random() * 2.1,
    lag: Math.random() * 0.7,
  }));

  function resize() {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = Math.max(1, rect.width);
    h = Math.max(1, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx = w / 2;
    cy = h / 2;
    radius = Math.min(w, h) * 0.285;
  }

  const targetOf = (name) => PALETTE[name] || PALETTE.idle;

  function draw(now) {
    const dt = Math.min(0.05, (now - t0) / 1000);
    t0 = now;
    const tg = targetOf(state);
    for (const k of Object.keys(cur)) cur[k] = mix(cur[k], tg[k], 1 - Math.pow(0.0025, dt));

    smooth += (level - smooth) * (level > smooth ? 0.35 : 0.12);
    spin += dt * cur.speed;

    const L = cur.light, S = cur.sat, H = cur.hue;
    const col = (alpha) => oklchRgb(L, S, H, alpha);
    // 盘面固定走深色 + 一点色相，只让外圈和辉光承担颜色。
    // 早先按亮度减 26% 取盘面色，暖色相会算成土黄/棕色，整块发脏。
    const colDeep = (alpha) => oklchRgb(0.22, Math.min(0.03, S * 0.22), H, alpha);

    ctx.clearRect(0, 0, w, h);

    // 1. 呼吸辉光
    const glowR = radius * (1.5 + smooth * 0.32);
    const g = ctx.createRadialGradient(cx, cy, radius * 0.2, cx, cy, glowR);
    g.addColorStop(0, col(cur.glow * (0.55 + smooth * 0.7)));
    g.addColorStop(0.45, col(cur.glow * 0.34));
    g.addColorStop(1, col(0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
    ctx.fill();

    // 2. 内圈实心盘（把中心文字托住）
    const disc = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 1.02);
    disc.addColorStop(0, colDeep(0.96));
    disc.addColorStop(0.82, colDeep(0.74));
    disc.addColorStop(1, colDeep(0));
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.02, 0, Math.PI * 2);
    ctx.fill();

    // 3. 声纹环：低频起伏的平滑闭合曲线，讲话时轻轻扩张
    const amp = radius * (0.014 + smooth * 0.085);
    const ringPath = (scale, extraAmp) => {
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const idx = i % N;
        const ang = (idx / N) * Math.PI * 2;
        // 低频为主：三组慢波叠加，避免高频锯齿
        const puls = Math.sin(ang * 2 + spin * 0.9) * 0.5
                   + Math.sin(ang * 3 - spin * 0.6 + 1.7) * 0.3
                   + Math.sin(ang * 5 + spin * 1.3) * 0.12;
        const r = radius * scale + (amp + extraAmp) * (puls + 0.35) * (0.55 + smooth * 0.9);
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    // 外层：低透明度的宽环，做体积
    ringPath(1.075, amp * 0.7);
    ctx.strokeStyle = col(0.10 + cur.arc * 0.18);
    ctx.lineWidth = 6;
    ctx.stroke();

    // 主环：一道细亮线
    ringPath(1, 0);
    ctx.strokeStyle = col(0.34 + cur.arc * 0.5);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 内环：反向相位，跟主环错开呼吸
    ringPath(0.86, amp * 0.5);
    ctx.strokeStyle = col(0.12 + cur.arc * 0.26);
    ctx.lineWidth = 1;
    ctx.stroke();

    // 4. 三道旋转弧：给出「正在工作」的方向感
    for (let k = 0; k < 3; k++) {
      const rr = radius * (1.17 + k * 0.115);
      const start = spin * (1 + k * 0.45) + k * 2.1;
      const span = Math.PI * (0.16 + cur.arc * 0.26 + smooth * 0.1);
      ctx.beginPath();
      ctx.arc(cx, cy, rr, start, start + span);
      ctx.strokeStyle = col((0.5 - k * 0.13) * cur.arc);
      ctx.lineWidth = 1.2;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 5. 环绕粒子
    for (const p of particles) {
      const ang = p.a + spin * p.s;
      const rr = radius * (p.r + smooth * 0.16 * (0.4 + p.lag));
      const x = cx + Math.cos(ang) * rr;
      const y = cy + Math.sin(ang) * rr;
      ctx.beginPath();
      ctx.arc(x, y, p.size * (0.7 + smooth * 0.9), 0, Math.PI * 2);
      ctx.fillStyle = col(0.18 + cur.arc * 0.42 * (0.5 + p.lag * 0.5));
      ctx.fill();
    }

    if (visualMode === 'wave') {
      ctx.beginPath();
      for (let i = 0; i < waveform.length; i++) {
        const x = cx - radius * 0.62 + i / (waveform.length - 1) * radius * 1.24;
        const envelope = Math.sin(Math.PI * i / (waveform.length - 1));
        const idleWave = Math.sin(i * 0.52 + spin * 2.2) * 0.025;
        const y = cy + (waveform[i] * 1.2 + idleWave) * radius * envelope;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = col(0.96);
      ctx.lineWidth = Math.max(2, radius * 0.018);
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    onFrame?.({ smooth, radius });

    if (running) frameTimer = setTimeout(() => { raf = requestAnimationFrame(draw); }, 1000 / 30);
  }

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  return {
    start() {
      if (running) return;
      running = true;
      waveform.fill(0);
      t0 = performance.now();
      raf = requestAnimationFrame(draw);
    },
    stop() {
      running = false;
      clearTimeout(frameTimer);
      cancelAnimationFrame(raf);
    },
    setState(next) {
      if (!ORB_STATES.includes(next)) return;
      state = next;
      canvas.dataset.orbState = next;
    },
    get state() { return state; },
    setLevel(v) {
      level = Math.max(0, Math.min(1, v || 0));
      waveform.push((Math.random() * 2 - 1) * (0.08 + level * 0.9));
      waveform.shift();
    },
    setVisualMode(next) { visualMode = next === 'wave' ? 'wave' : 'ring'; },
    dispose() { this.stop(); ro.disconnect(); },
  };
}
