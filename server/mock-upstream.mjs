// 假上游：不连 api.mosi.cn，按 MOSS-Live 的协议在本地演一遍完整对话。
// 用途是验证前端链路（音频格式、回执顺序、字幕状态机），不产生任何真实计费。
// 用 MOSS_LIVE_MOCK=1 启动服务即可切到它。
import { EventEmitter } from 'node:events';

const OUT_RATE = 48000;
const CHUNK_MS = 320;          // 每块音频 320 ms，和服务端分片粒度同量级
const USER_TURNS = [
  '你好，帮我看一下今天的工作安排。',
  '下午三点那个评审会，我要准备什么？',
  '好，那就按你说的办。',
];
const AGENT_TURNS = [
  '下午三点有个评审会，主要过一版新的排产方案。',
  '带上上周的良率数据和两套备选排产表就够了，会上主要争论的是换型时间。',
  '没问题，我把会议链接和材料清单发到你的手机上。',
];

/**
 * 一个够 relay 用的上游连接：send/sendBinary/ping/destroy/readyState + 事件。
 * relay 只关心 message / close / error 三种事件。
 */
export class MockUpstream extends EventEmitter {
  constructor({ delayScale = 1 } = {}) {
    super();
    this.delayScale = delayScale;
    this.readyState = 1;
    this.turn = 0;
    this.runSeq = 0;
    this.chunkSeq = 0;
    this.timers = new Set();
    this.audioFrames = 0;
    this.receipts = { chunk: 0, completed: 0, stopped: 0 };
    // 模拟网络：握手后 150 ms 才回 session_attached
    this.later(() => this.emitText({
      action: 'session_attached',
      data: { session_id: `mock_${Date.now().toString(36)}`, memory_scope: 'session', delegation: 'none' },
    }), 150);
  }

  later(fn, ms) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (this.readyState === 1) fn();
    }, Math.round(ms * this.delayScale));
    this.timers.add(t);
    return t;
  }

  emitText(obj) {
    this.emit('message', Buffer.from(JSON.stringify(obj), 'utf8'), false);
  }

  send(text) {
    if (this.readyState !== 1) return true;
    let msg = {};
    try { msg = JSON.parse(text); } catch { return true; }
    const { action } = msg;
    switch (action) {
      case 'attach_session':
        break;

      case 'session.update':
        this.later(() => this.emitText({
          action: 'session.updated',
          data: { error: '', tools: [], reply_language: msg.session?.reply_language || '' },
        }), 60);
        break;

      case 'media.mode':
        this.later(() => this.emitText({
          action: 'media.configured',
          data: {
            profile: 'standard',
            output_audio: { format: 'pcm16', sample_rate: OUT_RATE, channels: 1, framing: 's16le' },
            input_audio: { format: 'pcm16', sample_rate: 16000, channels: 1 },
            video: {},
            playback: 'client',
          },
        }), 80);
        break;

      case 'media.configure':
        this.later(() => this.emitText({
          action: 'media.configured',
          data: {
            profile: 'standard',
            output_audio: { format: 'pcm16', sample_rate: OUT_RATE, channels: 1, framing: 's16le' },
            input_audio: { format: 'pcm16', sample_rate: 16000, channels: 1 },
            video: {},
            playback: 'client',
          },
        }), 90);
        break;

      case 'client_context.update':
        this.later(() => this.emitText({ action: 'client_context.updated', data: { accepted: true } }), 40);
        break;

      case 'mic_state':
        if (msg.enabled) this.startTurn();
        break;

      case 'change_voice':
        this.later(() => this.emitText({ action: 'voice_changed', data: { name: msg.voice_name } }), 60);
        break;

      case 'playback.chunk.completed':
        this.receipts.chunk++;
        break;
      case 'playback.completed':
        this.receipts.completed++;
        break;
      case 'playback.stopped':
        this.receipts.stopped++;
        break;

      case 'session.close':
        this.later(() => {
          this.emitText({
            action: 'session.closed',
            data: {
              session_id: `mock_${Date.now().toString(36)}`,
              usage: { audio_duration_ms: 42000, video_duration_ms: 0, web_search_calls: 0 },
            },
          });
          this.readyState = 3;
          this.emit('close', 1000);
        }, 120);
        break;

      default:
        break;
    }
    return true;
  }

  sendBinary() {
    if (this.readyState !== 1) return true;
    // 统计上行帧数，界面上看不出，但冒烟脚本要断言
    this.audioFrames++;
    return true;
  }

  ping() {
    return true;
  }

  /** 演一轮完整对话：用户说完 → 模型开口 → 被打断 → 下一轮 */
  startTurn() {
    if (this.turn >= USER_TURNS.length) {
      // 演完之后周期性放一段"主动播报"，让界面保持有动静
      this.later(() => this.speak(AGENT_TURNS[this.turn % AGENT_TURNS.length], { proactive: true }), 9000);
      return;
    }
    const userText = USER_TURNS[this.turn];
    const agentText = AGENT_TURNS[this.turn];
    const turnId = `turn_${this.turn + 1}`;
    this.turn++;

    // 1. 用户语音活动
    this.later(() => this.emitText({ action: 'input.speech.started', data: {} }), 400);
    let acc = '';
    const pieces = [...userText];
    pieces.forEach((ch, i) => {
      acc += ch;
      this.later(() => this.emitText({ action: 'input.transcript.updated', data: { text: acc, turn: turnId } }), 600 + i * 55);
    });
    this.later(() => this.emitText({ action: 'input.speech.stopped', data: {} }), 600 + pieces.length * 55 + 120);
    this.later(() => this.emitText({ action: 'input.transcript.done', data: { text: userText, turn: turnId } }), 600 + pieces.length * 55 + 200);

    // 2. 模型回复：先给音频，再流式给字幕，最后 done
    const replyAt = 600 + pieces.length * 55 + 700;
    this.later(() => this.speak(agentText, { interrupted: this.turn === 2 }), replyAt);
  }

  speak(text, { interrupted = false, proactive = false } = {}) {
    const runId = `run_${++this.runSeq}`;
    const turnId = `turn_${this.turn}`;
    this.later(() => this.emitText({ action: 'response.audio.started', data: { run_id: runId, turn_id: turnId, kind: 'speech' } }), 0);

    // 分块下发：每块 320 ms 的 PCM，前后各配一条 context
    const totalChunks = Math.min(9, Math.max(3, Math.ceil(text.length / 6)));
    const stopAfter = interrupted ? 3 : totalChunks;

    for (let i = 0; i < totalChunks; i++) {
      const chunkId = `chunk_${++this.chunkSeq}`;
      const at = 90 + i * CHUNK_MS;
      this.later(() => {
        this.emitText({
          action: 'response.audio.context',
          data: { run_id: runId, turn_id: turnId, chunk_id: chunkId, duration_ms: CHUNK_MS },
        });
        this.emit('message', this.pcmChunk(), true);
      }, at);

      if (i === stopAfter - 1 && interrupted) {
        // 打断：先让这块播完，再 stop，回执由前端按真实播放进度回传
        this.later(() => {
          this.emitText({
            action: 'response.audio.stop',
            data: { run_id: runId, turn_id: turnId, reason: 'interrupted_by_user' },
          });
          this.emitText({
            action: 'response.interrupted',
            data: { run_id: runId, turn_id: turnId, text: text.slice(0, Math.floor(text.length / 2)), reason: 'interrupted_by_user' },
          });
        }, at + 60);
        break;
      }
    }

    // 字幕：逐字推进（text 是完整快照）
    const start = 160;
    const chars = [...text];
    chars.forEach((_, i) => {
      const partial = chars.slice(0, i + 1).join('');
      this.later(() => this.emitText({
        action: 'output.transcript.updated',
        data: { text: partial, run_id: runId, turn_id: turnId },
      }), start + i * 70);
    });
    this.later(() => this.emitText({
      action: 'output.transcript.updated',
      data: { text: interrupted ? text.slice(0, Math.floor(chars.length / 2)) : text, run_id: runId, turn_id: turnId },
    }), start + chars.length * 70 + 60);

    if (!interrupted) {
      const doneAt = 90 + totalChunks * CHUNK_MS + 120;
      this.later(() => {
        this.emitText({ action: 'response.audio.done', data: { run_id: runId, turn_id: turnId } });
        this.emitText({ action: 'output.transcript.done', data: { text, run_id: runId, turn_id: turnId } });
        this.emitText({ action: 'response.ended', data: { run_id: runId, turn_id: turnId, status: 'completed' } });
        // 演完一轮，隔几秒再来一轮
        this.later(() => this.startTurn(), 2600);
      }, doneAt);
    } else {
      // 被打断后用户接着说
      this.later(() => this.startTurn(), 1400);
    }
    if (proactive) this.proactive = true;
  }

  /** 生成一块像样的语音：带音节起伏的正弦，听感是"嗡嗡的说话声"而不是纯音 */
  pcmChunk() {
    const n = (OUT_RATE * CHUNK_MS) / 1000;
    const buf = Buffer.alloc(n * 2);
    const base = 132 + (this.chunkSeq % 5) * 9;
    for (let i = 0; i < n; i++) {
      const t = i / OUT_RATE;
      const syl = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.1 * t);
      const env = Math.min(1, t / 0.03) * Math.min(1, (CHUNK_MS / 1000 - t) / 0.04);
      const v = syl * env * (
        0.5 * Math.sin(2 * Math.PI * base * t)
        + 0.28 * Math.sin(2 * Math.PI * base * 2 * t)
        + 0.12 * Math.sin(2 * Math.PI * base * 3 * t)
      );
      buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 0.28 * 32767), i * 2);
    }
    return buf;
  }

  destroy() {
    this.readyState = 3;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.emit('close', 1000);
  }
}
