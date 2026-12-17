package com.mosslive.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * 实时语音会话：WebSocket + 麦克风采集 + 扬声器播放，全部在原生跑。
 *
 * 为什么不放在 WebView 里：切到别的 App 后 Chromium 会节流 WebView 的 JS 定时器，
 * 而播放回执要靠定时器按音频时钟结算，一被节流模型就会等回执等到超时。
 * 原生线程不受这个限制，配合前台服务可以一边看资料一边聊。
 *
 * 协议细节（路径、tagged-v1、回执时机）与网页版一致，见 README。
 */
public class RealtimeSession {

    private static final String TAG = "MLS";
    private static final String HOST = "api.mosi.cn";
    private static final int PORT = 443;
    private static final String PATH = "/v1/realtime";

    private static final int MIC_RATE = 16000;
    private static final int MIC_FRAME_BYTES = 640;   // 20 ms
    private static final int OUT_RATE = 48000;
    private static final int OUT_CHUNK_FRAMES_GUESS = 0; // 由实际数据决定

    public interface Listener {
        void onEvent(JSONObject event);
    }

    private final String apiKey;
    private final String model;
    private final JSONObject config;
    private final Listener listener;
    private final AudioManager audioManager;
    private final Context appContext;
    private final boolean enrollOnly;
    private final java.util.concurrent.ExecutorService videoExec =
            java.util.concurrent.Executors.newSingleThreadExecutor(new java.util.concurrent.ThreadFactory() {
                @Override
                public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "mls-video");
                    t.setDaemon(true);
                    return t;
                }
            });

    // 视频 / 会话能力配置
    private boolean hasVideoCodec = false;
    private volatile boolean videoNegotiated = false;
    private String videoCodec = "";
    private int videoFps = 15;
    private int videoBitrateKbps = 800;
    private int videoKeyframeMs = 5000;
    private int videoMaxLongSide = 960;
    private int videoNegFps = 30;
    private int videoNegBitrate = 4000;
    private int videoNegMaxLongSide = 1920;
    private int videoFpsRequested = 15;
    private int videoBitrateRequested = 800;
    private int videoKeyframeRequested = 5000;
    private int videoMaxLongSideRequested = 960;
    private String videoCameraFacing = "back";
    private String videoFocus = "auto";
    private int videoExtractSide = 512;
    private double videoJpegQuality = 0.75;
    private int videoIntervalMs = 1000;
    private double outputVolume = 0;
    private double outputSpeed = 1;
    private int deliveryLeadMs = 0;
    private boolean outputConfigSent = false;
    private String memoryScope = "session";
    private String userId = "";
    private String delegationType = "none";
    private volatile long micSampleCount = 0;
    private volatile String activeVideoSource = "off";
    private volatile String activeVideoOrigin = "none";
    private volatile String desiredVideoSource = null;
    private CameraStreamer cameraStreamer;
    private ScreenStreamer screenStreamer;
    private String sessionLogId = null;
    private boolean sessionClosedLogged = false;
    private String pcVideoUrl = "";
    private String pcVideoToken = "";
    private boolean pcVideoAutoStart = true;
    private volatile boolean pcVideoActive = false;
    private volatile HttpURLConnection pcVideoConn;
    private volatile long pcVideoGen = 0;

    // 声纹门控
    private volatile VoiceprintFilter vpFilter;
    private volatile boolean vpEnabled;
    private volatile String vpLevel = "normal";
    private volatile boolean vpEnrolling;
    private int vpEnrollTargetFrames = 200;
    private final List<short[]> vpEnrollFrames = new ArrayList<short[]>();
    private final Object vpLock = new Object();
    private final java.util.concurrent.ExecutorService vpExec =
            java.util.concurrent.Executors.newSingleThreadExecutor(new java.util.concurrent.ThreadFactory() {
                @Override
                public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "mls-vp-ctl");
                    t.setDaemon(true);
                    return t;
                }
            });

    private WsConn ws;
    private AudioRecord record;
    private AudioTrack track;
    private AudioDeviceInfo commOutDevice;
    private AudioDeviceInfo commInDevice;
    private volatile String deviceLabel = "默认";

    private volatile boolean running;
    private volatile boolean muted;
    private volatile boolean audioReady;
    private volatile boolean sessionUpdated;
    private volatile boolean mediaConfigured;
    private volatile boolean micStateSent;
    private final java.util.concurrent.CountDownLatch attachedLatch = new java.util.concurrent.CountDownLatch(1);
    // 界面桥（主线程）发来的控制消息不能直接写 socket，Android 会抛 NetworkOnMainThreadException
    private final java.util.concurrent.ExecutorService control =
            java.util.concurrent.Executors.newSingleThreadExecutor(new java.util.concurrent.ThreadFactory() {
                @Override
                public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "mls-ctl");
                    t.setDaemon(true);
                    return t;
                }
            });

    private void sendControl(String json) {
        control.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    if (ws != null) ws.sendText(json);
                    else Log.w(TAG, "sendControl ignored: ws is null");
                } catch (Exception e) {
                    Log.w(TAG, "sendControl failed: " + e);
                }
            }
        });
    }

    private void sendControlSync(String json) {
        try {
            java.util.concurrent.Future<?> f = control.submit(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (ws != null) ws.sendText(json);
                    } catch (Exception ignored) {
                    }
                }
            });
            f.get(400, java.util.concurrent.TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        }
    }

    // 下行：待写队列 + 已排队块边界
    private final LinkedBlockingQueue<Chunk> writeQueue = new LinkedBlockingQueue<Chunk>();
    private final ArrayDeque<PendingCtx> ctxQueue = new ArrayDeque<PendingCtx>();
    private final List<Chunk> unacked = new ArrayList<Chunk>();
    private final Object ackLock = new Object();

    private long writtenFrames = 0;
    private long epochBaseFrames = 0;
    private final java.util.Set<String> doneRuns = new java.util.HashSet<String>();
    private final java.util.Set<String> ackedRuns = new java.util.HashSet<String>();
    private long playedMsTotal = 0;

    private String sessionId = null;
    private int audioBytes = 0;

    private static final class PendingCtx {
        String runId, turnId, chunkId;
    }

    private static final class Chunk {
        String runId, turnId, chunkId;
        byte[] pcm;
        long startFrame, endFrame;
        int frames;
        boolean acked;
    }

    public RealtimeSession(Context context, String apiKey, String model, JSONObject config,
                           AudioManager audioManager, Listener listener) {
        this.appContext = context.getApplicationContext();
        this.apiKey = apiKey;
        this.model = model;
        this.config = config;
        this.audioManager = audioManager;
        this.listener = listener;
        this.enrollOnly = config.optBoolean("enrollOnly", false);
    }

    private static int clampInt(int v, int lo, int hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    private static double clampDouble(double v, double lo, double hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    private void loadLocalConfig() {
        memoryScope = "user".equals(config.optString("memoryScope", "session")) ? "user" : "session";
        delegationType = config.optString("delegationType", "none");
        if (!"server".equals(delegationType) && !"client".equals(delegationType)) delegationType = "none";
        if ("user".equals(memoryScope)) {
            userId = config.optString("userId", "");
            if (userId == null || userId.trim().isEmpty()) userId = stableUserId();
        } else {
            userId = "";
        }
        videoFpsRequested = clampInt(config.optInt("videoFps", 15), 1, 30);
        videoBitrateRequested = clampInt(config.optInt("videoBitrateKbps", 800), 16, 4000);
        videoKeyframeRequested = clampInt(config.optInt("videoKeyframeMs", 5000), 1000, 60000);
        videoMaxLongSideRequested = clampInt(config.optInt("videoMaxLongSide", 960), 128, 1920);
        videoFps = videoFpsRequested;
        videoBitrateKbps = videoBitrateRequested;
        videoKeyframeMs = videoKeyframeRequested;
        videoMaxLongSide = videoMaxLongSideRequested;
        videoCameraFacing = "front".equals(config.optString("videoCameraFacing", "back")) ? "front" : "back";
        videoFocus = config.optString("videoFocus", "auto");
        if (!"camera".equals(videoFocus) && !"screen".equals(videoFocus)) videoFocus = "auto";
        videoExtractSide = clampInt(config.optInt("videoExtractSide", 512), 128, 1920);
        videoJpegQuality = clampDouble(config.optDouble("videoJpegQuality", 0.75), 0.1, 1.0);
        videoIntervalMs = clampInt(config.optInt("videoIntervalMs", 1000), 200, 5000);
        outputVolume = clampDouble(config.optDouble("outputVolume", 0), -20, 16);
        outputSpeed = clampDouble(config.optDouble("outputSpeed", 1), 0.5, 1.5);
        deliveryLeadMs = clampInt(config.optInt("deliveryLeadMs", 0), 0, 10000);
        if (deliveryLeadMs > 0 && deliveryLeadMs < 300) deliveryLeadMs = 300;
        hasVideoCodec = !enrollOnly && Vp8Encoder.isSupported();
        pcVideoUrl = config.optString("pcVideoUrl", "");
        pcVideoToken = config.optString("pcVideoToken", "");
        pcVideoAutoStart = config.optBoolean("pcVideoAutoStart", true);
        Log.i(TAG, "local config memoryScope=" + memoryScope + " delegation=" + delegationType
                + " videoCodec=" + hasVideoCodec + " fps=" + videoFpsRequested
                + " bitrate=" + videoBitrateRequested + " maxLongSide=" + videoMaxLongSideRequested
                + " pcVideo=" + (!pcVideoUrl.isEmpty()));
    }

    private String stableUserId() {
        SharedPreferences sp = appContext.getSharedPreferences("moss_live_prefs", Context.MODE_PRIVATE);
        String id = sp.getString("userId", null);
        if (id == null || id.trim().isEmpty()) {
            id = "android-" + java.util.UUID.randomUUID().toString();
            sp.edit().putString("userId", id).apply();
        }
        return id;
    }

    // ── 生命周期 ────────────────────────────────────────────

    public void start() throws Exception {
        running = true;
        loadLocalConfig();
        if (!enrollOnly) {
            sessionLogId = SessionStore.newId();
            try {
                JSONObject meta = new JSONObject();
                meta.put("type", "meta");
                meta.put("ts", System.currentTimeMillis());
                meta.put("model", model);
                meta.put("memoryScope", memoryScope);
                meta.put("delegation", delegationType);
                meta.put("user", userId);
                SessionStore.append(appContext, sessionLogId, meta);
            } catch (Exception ignored) {
            }
        }
        openUpstream();
        startReader();
        // 文档要求先建会话、收到 session_attached 后再开始发送音频
        try {
            if (!attachedLatch.await(8, java.util.concurrent.TimeUnit.SECONDS)) {
                throw new IOException("等待 session_attached 超时");
            }
        } catch (InterruptedException e) {
            throw new IOException("等待 session_attached 被中断");
        }
        if (!running) return;
        startAudio();
        initVoiceprint();
        startPlayer();
        startMicWriter();
        audioReady = true;
        maybeEnableMic();
        startPinger();
        emit("state", "value", "connecting");
    }

    // ── 声纹门控 ────────────────────────────────────────────

    private VoiceprintFilter.Observer vpObserver() {
        return new VoiceprintFilter.Observer() {
            @Override
            public void onDecision(String id, String name, float similarity, boolean matched) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("type", "voiceprintMatch");
                    o.put("id", id == null ? "" : id);
                    o.put("name", name == null ? "" : name);
                    o.put("similarity", (double) similarity);
                    o.put("matched", matched);
                    listener.onEvent(o);
                } catch (Exception ignored) {
                }
            }
        };
    }

    private VoiceprintFilter makeFilter(VoiceprintModel mm,
                                        List<VoiceprintStore.Profile> profiles,
                                        String level, boolean enabled) {
        return new VoiceprintFilter(mm, profiles, enabled, level, vpObserver());
    }

    private void initVoiceprint() {
        if (enrollOnly) {
            vpEnabled = false;
            return;
        }
        boolean want = config.optBoolean("voiceprint", VoiceprintStore.enabled(appContext));
        String level = config.optString("voiceprintLevel", VoiceprintStore.level(appContext));
        if (!"loose".equals(level) && !"strict".equals(level)) level = "normal";
        vpLevel = level;
        VoiceprintStore.setLevel(appContext, level);
        List<VoiceprintStore.Profile> profiles = VoiceprintStore.profiles(appContext);
        boolean hasEnabled = false;
        for (VoiceprintStore.Profile p : profiles) {
            if (p.enabled && p.template != null) { hasEnabled = true; break; }
        }
        if (want && hasEnabled) {
            long t0 = System.currentTimeMillis();
            VoiceprintModel mm = VoiceprintModel.get(appContext);
            if (mm != null) {
                vpFilter = makeFilter(mm, profiles, level, true);
                vpEnabled = true;
                Log.i(TAG, "voiceprint active level=" + level + " profiles=" + profiles.size()
                        + " loadMs=" + (System.currentTimeMillis() - t0));
            } else {
                vpEnabled = false;
                warn("voiceprint", "声纹模型加载失败，已按普通模式运行");
            }
        } else {
            vpEnabled = false;
        }
        VoiceprintStore.setEnabled(appContext, vpEnabled);
    }

    /** 界面设置变更：开启/关闭声纹、切换灵敏度。可在任意线程调用。 */
    public void setVoiceprint(final boolean enabled, final String levelIn) {
        final String level = ("loose".equals(levelIn) || "strict".equals(levelIn)) ? levelIn : "normal";
        vpExec.execute(new Runnable() {
            @Override
            public void run() {
                VoiceprintStore.setLevel(appContext, level);
                vpLevel = level;
                List<VoiceprintStore.Profile> profiles = VoiceprintStore.profiles(appContext);
                boolean hasEnabled = false;
                for (VoiceprintStore.Profile p : profiles) {
                    if (p.enabled && p.template != null) { hasEnabled = true; break; }
                }
                if (enabled) {
                    if (!hasEnabled) {
                        vpEnabled = false;
                        VoiceprintStore.setEnabled(appContext, false);
                        warn("voiceprint", "还没有启用的声纹，请先添加或启用一个声纹");
                        emitVoiceprint(false, 0f);
                        return;
                    }
                    VoiceprintModel mm = VoiceprintModel.get(appContext);
                    if (mm == null) {
                        vpEnabled = false;
                        warn("voiceprint", "声纹模型加载失败");
                        emitVoiceprint(false, 0f);
                        return;
                    }
                    VoiceprintFilter f = vpFilter;
                    if (f == null) {
                        vpFilter = makeFilter(mm, profiles, level, true);
                    } else {
                        f.setLevel(level);
                        f.setProfiles(profiles);
                        f.setEnabled(true);
                    }
                    vpEnabled = true;
                    VoiceprintStore.setEnabled(appContext, true);
                } else {
                    vpEnabled = false;
                    VoiceprintFilter f = vpFilter;
                    if (f != null) f.setEnabled(false);
                    VoiceprintStore.setEnabled(appContext, false);
                }
                Log.i(TAG, "voiceprint set enabled=" + enabled + " level=" + level + " active=" + vpEnabled);
                emitVoiceprint(false, 0f);
            }
        });
    }

    /** 声纹档案增删改/启停后刷新门控与界面状态。 */
    public void refreshVoiceprintProfiles() {
        vpExec.execute(new Runnable() {
            @Override
            public void run() {
                List<VoiceprintStore.Profile> profiles = VoiceprintStore.profiles(appContext);
                boolean hasEnabled = false;
                for (VoiceprintStore.Profile p : profiles) {
                    if (p.enabled && p.template != null) { hasEnabled = true; break; }
                }
                VoiceprintFilter f = vpFilter;
                if (!hasEnabled) {
                    vpEnabled = false;
                    if (f != null) {
                        f.setProfiles(profiles);
                        f.setEnabled(false);
                    }
                    VoiceprintStore.setEnabled(appContext, false);
                } else if (VoiceprintStore.enabled(appContext)) {
                    VoiceprintModel mm = VoiceprintModel.get(appContext);
                    if (mm != null) {
                        if (f == null) {
                            vpFilter = makeFilter(mm, profiles, vpLevel, true);
                        } else {
                            f.setProfiles(profiles);
                            f.setEnabled(true);
                        }
                        vpEnabled = true;
                    }
                } else if (f != null) {
                    f.setProfiles(profiles);
                }
                emitVoiceprint(false, 0f);
            }
        });
    }

    public void clearVoiceprint() {
        vpExec.execute(new Runnable() {
            @Override
            public void run() {
                vpEnabled = false;
                VoiceprintStore.clear(appContext);
                VoiceprintFilter f = vpFilter;
                if (f != null) {
                    f.setProfiles(VoiceprintStore.profiles(appContext));
                    f.setEnabled(false);
                }
                emitVoiceprint(false, 0f);
            }
        });
    }

    /** 录入声纹：本地采集 N 秒作为新档案；同时把原音发给上游做实时字幕。 */
    public void startVoiceprintEnroll(int seconds) {
        int frames = Math.max(150, Math.min(600, seconds * 50)); // 3–12 秒
        synchronized (vpLock) {
            vpEnrollFrames.clear();
            vpEnrollTargetFrames = frames;
            vpEnrolling = true;
        }
        VoiceprintFilter f = vpFilter;
        if (f != null) f.reset();
        Log.i(TAG, "voiceprint enroll start frames=" + frames + " enrollOnly=" + enrollOnly);
        emitVoiceprint(true, 0f);
    }

    private void scheduleEnrollClose() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try { Thread.sleep(1000); } catch (InterruptedException ignored) {}
                try {
                    stop();
                    emit("state", "value", "closed");
                } catch (Exception ignored) {
                }
            }
        }, "mls-enroll-stop");
        t.setDaemon(true);
        t.start();
    }

    private void finishVoiceprintEnroll(List<short[]> captured) {
        int n = captured.size();
        short[] pcm = new short[n * VoiceprintFilter.FRAME_SAMPLES];
        for (int i = 0; i < n; i++) {
            System.arraycopy(captured.get(i), 0, pcm, i * VoiceprintFilter.FRAME_SAMPLES,
                    VoiceprintFilter.FRAME_SAMPLES);
        }
        VoiceprintModel mm = VoiceprintModel.get(appContext);
        float[] emb = mm == null ? null : mm.embed(pcm, pcm.length);
        if (emb == null) {
            Log.w(TAG, "voiceprint enroll failed: embedding null");
            warn("voiceprint", "声纹录入失败，请靠近麦克风重试");
            emitVoiceprint(false, 0f);
            if (enrollOnly) scheduleEnrollClose();
            return;
        }
        VoiceprintStore.Profile added = VoiceprintStore.addProfile(
                appContext, VoiceprintStore.nextName(appContext), emb);
        VoiceprintStore.setEnabled(appContext, true);
        vpEnabled = true;
        if (!enrollOnly) {
            List<VoiceprintStore.Profile> profiles = VoiceprintStore.profiles(appContext);
            VoiceprintFilter f = vpFilter;
            if (f == null) {
                vpFilter = makeFilter(mm, profiles, vpLevel, true);
            } else {
                f.setLevel(vpLevel);
                f.setProfiles(profiles);
                f.setEnabled(true);
            }
        }
        Log.i(TAG, "voiceprint enrolled id=" + added.id + " name=" + added.name
                + " frames=" + n + " dim=" + emb.length);
        emitVoiceprint(false, 0f);
        if (enrollOnly) scheduleEnrollClose();
    }

    private void emitVoiceprint(boolean enrolling, float similarity) {
        try {
            JSONObject o = VoiceprintStore.statusJson(appContext);
            o.put("type", "voiceprint");
            o.put("enrolling", enrolling);
            o.put("enabled", vpEnabled && VoiceprintStore.hasEnabledProfile(appContext));
            if (similarity > 0f) o.put("similarity", similarity);
            listener.onEvent(o);
        } catch (Exception ignored) {
        }
    }

    private void parseVideoConfigured(JSONObject d) {
        JSONObject video = d.optJSONObject("video");
        JSONObject stream = video == null ? null : video.optJSONObject("stream");
        String codec = stream == null ? "" : stream.optString("codec", "");
        if (codec.isEmpty()) {
            videoNegotiated = false;
            Log.w(TAG, "video not negotiated");
            return;
        }
        videoCodec = codec;
        videoNegFps = clampInt(stream.optInt("fps", videoFpsRequested), 1, 30);
        videoNegBitrate = clampInt(stream.optInt("bitrate_kbps", videoBitrateRequested), 16, 4000);
        videoNegMaxLongSide = clampInt(stream.optInt("max_long_side", videoMaxLongSideRequested), 128, 1920);
        videoFps = Math.min(videoFpsRequested, videoNegFps);
        videoBitrateKbps = Math.min(videoBitrateRequested, videoNegBitrate);
        videoMaxLongSide = Math.min(videoMaxLongSideRequested, videoNegMaxLongSide);
        videoKeyframeMs = clampInt(videoKeyframeRequested, 1000, 60000);
        videoNegotiated = true;
        Log.i(TAG, "video negotiated codec=" + videoCodec + " fps=" + videoFps
                + " bitrate=" + videoBitrateKbps + "kbps keyMs=" + videoKeyframeMs
                + " maxLongSide=" + videoMaxLongSide);
    }

    private void sendOutputConfigIfNeeded() {
        if (outputConfigSent) return;
        boolean need = Math.abs(outputVolume) > 0.01 || Math.abs(outputSpeed - 1.0) > 0.001
                || deliveryLeadMs >= 300;
        if (need) sendOutputConfigNow();
    }

    private void sendOutputConfigNow() {
        try {
            JSONObject o = new JSONObject();
            o.put("action", "media.output.configure");
            o.put("volume_db", outputVolume);
            o.put("speed", outputSpeed);
            o.put("delivery_lead_ms", deliveryLeadMs);
            WsConn w = ws;
            if (w != null) w.sendText(o.toString());
            outputConfigSent = true;
            Log.i(TAG, "media.output.configure vol=" + outputVolume + " speed=" + outputSpeed
                    + " lead=" + deliveryLeadMs);
        } catch (Exception e) {
            Log.w(TAG, "output configure failed: " + e);
        }
    }

    public void setOutputConfig(final double vol, final double speed, final int leadIn) {
        outputVolume = clampDouble(vol, -20, 16);
        outputSpeed = clampDouble(speed, 0.5, 1.5);
        int lead = clampInt(leadIn, 0, 10000);
        if (lead > 0 && lead < 300) lead = 300;
        deliveryLeadMs = lead;
        control.execute(new Runnable() {
            @Override
            public void run() {
                sendOutputConfigNow();
            }
        });
    }

    private JSONObject videoStateEvent(String source, boolean enabled) throws Exception {
        JSONObject o = new JSONObject();
        o.put("action", "video.state");
        o.put("source", source);
        o.put("enabled", enabled);
        return o;
    }

    private JSONObject videoFocusEvent(String focus) throws Exception {
        JSONObject o = new JSONObject();
        o.put("action", "video.stream_focus");
        o.put("source", (focus == null || focus.isEmpty()) ? "auto" : focus);
        return o;
    }

    private void sendEventSync(JSONObject o) {
        try {
            WsConn w = ws;
            if (w != null) w.sendText(o.toString());
        } catch (Exception e) {
            Log.w(TAG, "send event failed: " + e);
        }
    }

    private void sendVideoFrame(String source, byte[] data, boolean key) {
        WsConn w = ws;
        if (w == null || !running || data == null || data.length == 0) return;
        try {
            byte[] pkt = new byte[10 + data.length];
            pkt[0] = "camera".equals(source) ? (byte) 0x05 : (byte) 0x06;
            long cnt = micSampleCount;
            for (int i = 0; i < 8; i++) pkt[1 + i] = (byte) ((cnt >>> (8 * i)) & 0xFF);
            pkt[9] = (byte) (key ? 1 : 0);
            System.arraycopy(data, 0, pkt, 10, data.length);
            w.sendBinary(pkt);
        } catch (Exception e) {
            Log.w(TAG, "video frame send failed: " + e);
        }
    }

    private void emitVideoState(String source, boolean active, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "videoState");
            o.put("source", source == null ? "off" : source);
            o.put("active", active);
            o.put("negotiated", videoNegotiated);
            o.put("codec", videoCodec);
            o.put("fps", videoNegotiated ? videoFps : videoFpsRequested);
            o.put("bitrateKbps", videoNegotiated ? videoBitrateKbps : videoBitrateRequested);
            o.put("maxLongSide", videoNegotiated ? videoMaxLongSide : videoMaxLongSideRequested);
            o.put("cameraFacing", videoCameraFacing);
            o.put("focus", videoFocus);
            o.put("origin", activeVideoOrigin == null ? "none" : activeVideoOrigin);
            if (message != null) o.put("message", message);
            listener.onEvent(o);
        } catch (Exception ignored) {
        }
    }

    /** 设置页修改视频参数：下一次打开摄像头/屏幕时按新参数生效（不超过服务端协商上限）。 */
    public void setVideoSettings(int fps, int bitrate, int keyMs, int maxLongSide,
                                 String facing, String focus, int extractSide,
                                 double jpegQuality, int intervalMs) {
        videoFpsRequested = clampInt(fps, 1, 30);
        videoBitrateRequested = clampInt(bitrate, 16, 4000);
        videoKeyframeRequested = clampInt(keyMs, 1000, 60000);
        videoMaxLongSideRequested = clampInt(maxLongSide, 128, 1920);
        videoCameraFacing = "front".equals(facing) ? "front" : "back";
        String f = (focus == null || focus.isEmpty()) ? "auto" : focus;
        videoFocus = ("camera".equals(f) || "screen".equals(f)) ? f : "auto";
        videoExtractSide = clampInt(extractSide, 128, 1920);
        videoJpegQuality = clampDouble(jpegQuality, 0.1, 1.0);
        videoIntervalMs = clampInt(intervalMs, 200, 5000);
        if (videoNegotiated) {
            videoFps = Math.min(videoFpsRequested, videoNegFps);
            videoBitrateKbps = Math.min(videoBitrateRequested, videoNegBitrate);
            videoMaxLongSide = Math.min(videoMaxLongSideRequested, videoNegMaxLongSide);
            videoKeyframeMs = videoKeyframeRequested;
        } else {
            videoFps = videoFpsRequested;
            videoBitrateKbps = videoBitrateRequested;
            videoMaxLongSide = videoMaxLongSideRequested;
            videoKeyframeMs = videoKeyframeRequested;
        }
        Log.i(TAG, "video settings updated fps=" + videoFps + " bitrate=" + videoBitrateKbps
                + " side=" + videoMaxLongSide + " facing=" + videoCameraFacing + " focus=" + videoFocus);
    }

    public void startCameraVideo() {
        desiredVideoSource = "camera";
        videoExec.execute(new Runnable() {
            @Override
            public void run() {
                if (!running) return;
                if (!videoNegotiated) {
                    emitVideoState("off", false, "视频编码还在协商，请稍后再试");
                    return;
                }
                startCameraInternal();
            }
        });
    }

    private void startCameraInternal() {
        if (!running) return;
        if (!videoNegotiated) {
            emitVideoState("off", false, "视频编码还在协商，请稍后再试");
            return;
        }
        if (appContext.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            warn("video", "需要相机权限");
            emitVideoState("off", false, "需要相机权限");
            return;
        }
        stopActiveVideoInternal(true);
        try { sendEventSync(videoFocusEvent(videoFocus)); } catch (Exception ignored) {}
        try { sendEventSync(videoStateEvent("camera", true)); } catch (Exception ignored) {}
        final CameraStreamer[] self = new CameraStreamer[1];
        CameraStreamer cs = new CameraStreamer(appContext, videoCameraFacing, videoMaxLongSide,
                videoFps, videoBitrateKbps, videoKeyframeMs, new CameraStreamer.Listener() {
            @Override
            public void onFrame(byte[] data, boolean keyFrame) {
                sendVideoFrame("camera", data, keyFrame);
            }

            @Override
            public void onError(final String message) {
                videoExec.execute(new Runnable() {
                    @Override
                    public void run() {
                        if (cameraStreamer == self[0]) {
                            Log.w(TAG, "camera stream stopped: " + message);
                            stopActiveVideoInternal(true);
                            warn("video", message);
                        }
                    }
                });
            }
        });
        self[0] = cs;
        cameraStreamer = cs;
        activeVideoSource = "camera";
        activeVideoOrigin = "phone";
        try {
            cs.start();
        } catch (Throwable t) {
            cameraStreamer = null;
            activeVideoSource = "off";
            activeVideoOrigin = "none";
            try { sendEventSync(videoStateEvent("camera", false)); } catch (Exception ignored) {}
            warn("video", "摄像头启动失败：" + t.getMessage());
            emitVideoState("off", false, t.getMessage());
            return;
        }
        emitVideoState("camera", true, null);
        Log.i(TAG, "camera video enabled");
    }

    public void startScreenVideo(final int resultCode, final Intent data) {
        videoExec.execute(new Runnable() {
            @Override
            public void run() {
                if (!running) return;
                if (!videoNegotiated) {
                    warn("video", "视频编码还在协商，请稍后再试");
                    emitVideoState("off", false, "视频编码还在协商");
                    return;
                }
                stopActiveVideoInternal(true);
                desiredVideoSource = "screen";
                try { sendEventSync(videoFocusEvent(videoFocus)); } catch (Exception ignored) {}
                try { sendEventSync(videoStateEvent("screen", true)); } catch (Exception ignored) {}
                final ScreenStreamer[] self = new ScreenStreamer[1];
                try {
                    ScreenStreamer ss = ScreenStreamer.start(appContext, resultCode, data,
                            videoMaxLongSide, videoFps, videoBitrateKbps, videoKeyframeMs,
                            new ScreenStreamer.Listener() {
                        @Override
                        public void onFrame(byte[] frame, boolean keyFrame) {
                            sendVideoFrame("screen", frame, keyFrame);
                        }

                        @Override
                        public void onError(final String message) {
                            videoExec.execute(new Runnable() {
                                @Override
                                public void run() {
                                    if (screenStreamer == self[0]) {
                                        Log.w(TAG, "screen stream stopped: " + message);
                                        stopActiveVideoInternal(true);
                                        warn("video", message);
                                    }
                                }
                            });
                        }
                    });
                    self[0] = ss;
                    screenStreamer = ss;
                    activeVideoSource = "screen";
                    activeVideoOrigin = "phone";
                    emitVideoState("screen", true, "手机屏幕共享");
                    Log.i(TAG, "screen video enabled");
                } catch (Throwable t) {
                    try { sendEventSync(videoStateEvent("screen", false)); } catch (Exception ignored) {}
                    warn("video", "屏幕共享启动失败：" + t.getMessage());
                    emitVideoState("off", false, t.getMessage());
                }
            }
        });
    }

    public void stopVideo() {
        desiredVideoSource = null;
        videoExec.execute(new Runnable() {
            @Override
            public void run() {
                stopActiveVideoInternal(true);
            }
        });
    }

    private void startPcVideoInternal() {
        if (!running) return;
        if (!videoNegotiated) {
            emitVideoState("off", false, "视频编码还在协商，请稍后再试");
            return;
        }
        if (pcVideoUrl == null || pcVideoUrl.isEmpty()) return;
        stopActiveVideoInternal(true);
        try { sendEventSync(videoFocusEvent("screen")); } catch (Exception ignored) {}
        try { sendEventSync(videoStateEvent("screen", true)); } catch (Exception ignored) {}
        final long gen = ++pcVideoGen;
        final String url = buildPcVideoUrl();
        pcVideoActive = true;
        activeVideoSource = "screen";
        activeVideoOrigin = "pc";
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                receivePcVideo(url, gen);
            }
        }, "mls-pc-video");
        t.setDaemon(true);
        t.start();
        Log.i(TAG, "pc video start url=" + url);
        emitVideoState("screen", true, "电脑桌面视频");
    }

    private String buildPcVideoUrl() {
        String u = pcVideoUrl;
        if (u == null) return "";
        String sep = u.contains("?") ? "&" : "?";
        int fps = Math.max(1, Math.min(8, videoFps));
        return u + sep + "maxSide=" + videoMaxLongSide + "&fps=" + fps
                + "&bitrate=" + videoBitrateKbps;
    }

    private void receivePcVideo(String url, long gen) {
        int fails = 0;
        while (running && pcVideoActive && gen == pcVideoGen) {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(20000);
                conn.setUseCaches(false);
                if (pcVideoToken != null && !pcVideoToken.isEmpty()) {
                    conn.setRequestProperty("Authorization", "Bearer " + pcVideoToken);
                }
                conn.connect();
                int code = conn.getResponseCode();
                if (code != 200) throw new IOException("HTTP " + code);
                pcVideoConn = conn;
                DataInputStream in = new DataInputStream(new BufferedInputStream(conn.getInputStream()));
                fails = 0;
                Log.i(TAG, "pc video connected " + url);
                while (running && pcVideoActive && gen == pcVideoGen) {
                    int len = in.readInt();
                    if (len <= 0 || len > 2000000) throw new IOException("bad frame len " + len);
                    int flags = in.readUnsignedByte();
                    byte[] frame = new byte[len];
                    in.readFully(frame);
                    sendVideoFrame("screen", frame, (flags & 1) != 0);
                }
            } catch (Exception e) {
                if (running && pcVideoActive && gen == pcVideoGen) {
                    Log.w(TAG, "pc video stream ended: " + e);
                }
            } finally {
                pcVideoConn = null;
                try { if (conn != null) conn.disconnect(); } catch (Exception ignored) {}
            }
            if (!running || !pcVideoActive || gen != pcVideoGen) break;
            fails++;
            if (fails >= 3) {
                if (gen == pcVideoGen && "screen".equals(activeVideoSource) && pcVideoActive) {
                    activeVideoSource = "off";
                    activeVideoOrigin = "none";
                    emitVideoState("off", false, "电脑桌面视频中断，请检查电脑端 ffmpeg 和网络");
                }
                Log.w(TAG, "pc video stopped after " + fails + " failures");
                break;
            }
            try { Thread.sleep(1200); } catch (InterruptedException e) { break; }
        }
    }

    private void stopActiveVideoInternal(boolean notifyServer) {
        String old = activeVideoSource;
        pcVideoActive = false;
        pcVideoGen++;
        HttpURLConnection pcConn = pcVideoConn;
        pcVideoConn = null;
        if (pcConn != null) {
            try { pcConn.disconnect(); } catch (Throwable ignored) {}
        }
        CameraStreamer c = cameraStreamer;
        cameraStreamer = null;
        if (c != null) {
            try { c.stop(); } catch (Throwable ignored) {}
        }
        ScreenStreamer s = screenStreamer;
        screenStreamer = null;
        if (s != null) {
            try { s.stop(); } catch (Throwable ignored) {}
        }
        if (notifyServer && old != null && !"off".equals(old)) {
            try { sendEventSync(videoStateEvent(old, false)); } catch (Exception ignored) {}
        }
        activeVideoSource = "off";
        activeVideoOrigin = "none";
        if (!"off".equals(old)) emitVideoState("off", false, null);
    }

    /** 从手机屏幕共享切回电脑桌面时，重新拉起电脑视频流。 */
    public void restartPcVideo() {
        desiredVideoSource = null;
        videoExec.execute(new Runnable() {
            @Override
            public void run() {
                if (running && !pcVideoUrl.isEmpty()) startPcVideoInternal();
            }
        });
    }

    /** session.updated 与 media.configured 都成功后，才按文档打开麦克风。 */
    private void maybeEnableMic() {
        if (!running || micStateSent || !audioReady || !sessionUpdated || !mediaConfigured) return;
        try {
            JSONObject o = new JSONObject();
            o.put("action", "mic_state");
            o.put("enabled", !muted);
            ws.sendText(o.toString());
            micStateSent = true;
            Log.i(TAG, "mic_state enabled=" + (!muted));
        } catch (Exception e) {
            Log.w(TAG, "mic_state send failed: " + e);
        }
    }

    public void stop() {
        if (!running) return;
        running = false;
        try {
            if (sessionLogId != null && !sessionClosedLogged) {
                JSONObject rec = new JSONObject();
                rec.put("type", "stopped");
                rec.put("ts", System.currentTimeMillis());
                SessionStore.append(appContext, sessionLogId, rec);
                sessionClosedLogged = true;
            }
        } catch (Exception ignored) {
        }
        try {
            if (ws != null && !ws.isClosed()) {
                JSONObject o = new JSONObject();
                o.put("action", "session.close");
                sendControlSync(o.toString());
            }
        } catch (Exception ignored) {
        }
        try {
            if (record != null) {
                record.stop();
                record.release();
            }
        } catch (Exception ignored) {
        }
        try {
            if (track != null) {
                track.pause();
                track.flush();
                track.release();
            }
        } catch (Exception ignored) {
        }
        try {
            if (ws != null) ws.close(1000, "");
        } catch (Exception ignored) {
        }
        vpEnrolling = false;
        try {
            VoiceprintFilter f = vpFilter;
            if (f != null) {
                f.reset();
                f.shutdown();
            }
        } catch (Exception ignored) {
        }
        vpFilter = null;
        vpExec.shutdownNow();
        desiredVideoSource = null;
        try { stopActiveVideoInternal(false); } catch (Exception ignored) {}
        videoExec.shutdownNow();
        releaseAudioMode();
        emit("state", "value", "idle");
    }

    public void setMuted(boolean m) {
        muted = m;
        Log.i(TAG, "setMuted " + m);
        if (micStateSent) {
            try {
                JSONObject o = new JSONObject();
                o.put("action", "mic_state");
                o.put("enabled", !m);
                sendControl(o.toString());
            } catch (Exception ignored) {
            }
        }
    }

    public void sendCommand(String json) {
        Log.i(TAG, "send " + (json.length() > 180 ? json.substring(0, 180) : json));
        sendControl(json);
    }

    // ── 上游连接 ────────────────────────────────────────────

    private void openUpstream() throws Exception {
        SSLSocket up = (SSLSocket) SSLSocketFactory.getDefault().createSocket();
        up.connect(new InetSocketAddress(HOST, PORT), 10000);
        up.setSoTimeout(15000);
        up.startHandshake();

        String path = PATH + "?model=" + model;
        if ("user".equals(memoryScope) && userId != null && !userId.isEmpty()) {
            path += "&user=" + java.net.URLEncoder.encode(userId, "UTF-8");
        }
        String req = "GET " + path + " HTTP/1.1\r\n"
                + "Host: " + HOST + "\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + WsConn.randomKey() + "\r\n"
                + "Sec-WebSocket-Version: 13\r\n"
                + "Authorization: Bearer " + apiKey + "\r\n"
                + "User-Agent: moss-live-android/1.1\r\n\r\n";
        OutputStream out = up.getOutputStream();
        out.write(req.getBytes("UTF-8"));
        out.flush();

        String head = readHead(up.getInputStream());
        String statusLine = head == null || head.isEmpty() ? "" : head.split("\r\n")[0];
        if (!statusLine.contains("101")) {
            up.close();
            if (statusLine.contains("429")) {
                throw new IOException("上游请求频率受限（HTTP 429），请 " + retryAfterSeconds(head) + " 秒后再试");
            }
            throw new IOException(statusLine.contains("403")
                    ? "密钥被拒，检查 assets/moss.json"
                    : "上游握手失败：" + statusLine);
        }
        up.setSoTimeout(0);
        ws = new WsConn(up, false, true);
        Log.i(TAG, "upstream connected");
        // 第一条必须是 attach_session，否则上游不会回 session_attached
        try {
            JSONObject attach = new JSONObject();
            attach.put("action", "attach_session");
            attach.put("session_id", JSONObject.NULL);
            attach.put("memory_scope", memoryScope);
            if (!"none".equals(delegationType)) {
                JSONObject dg = new JSONObject();
                dg.put("type", delegationType);
                attach.put("delegation", dg);
            }
            ws.sendText(attach.toString());
        } catch (Exception e) {
            throw new IOException("attach_session 发送失败: " + e);
        }
    }

    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(512);
        int state = 0;
        while (buf.size() < 8192) {
            int b = in.read();
            if (b < 0) break;
            buf.write(b);
            if ((state == 0 || state == 2) && b == '\r') state++;
            else if ((state == 1 || state == 3) && b == '\n') state++;
            else state = b == '\r' ? 1 : 0;
            if (state == 4) break;
        }
        return new String(buf.toByteArray(), "UTF-8");
    }

    private static int retryAfterSeconds(String head) {
        if (head != null) {
            for (String line : head.split("\r\n")) {
                if (!line.toLowerCase(java.util.Locale.US).startsWith("retry-after:")) continue;
                try {
                    int seconds = Integer.parseInt(line.substring(line.indexOf(':') + 1).trim());
                    return Math.max(2, Math.min(60, seconds));
                } catch (NumberFormatException ignored) { }
            }
        }
        return 5;
    }

    // ── 音频设备 ────────────────────────────────────────────

    private static final int TYPE_BLE_HEADSET = 26; // API 31+，蓝牙 LE 耳机

    private static boolean isBtDevice(AudioDeviceInfo d) {
        if (d == null) return false;
        int t = d.getType();
        if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return true;
        return Build.VERSION.SDK_INT >= 31 && t == TYPE_BLE_HEADSET;
    }

    private AudioDeviceInfo findOutput(int... types) {
        if (audioManager == null) return null;
        for (AudioDeviceInfo d : audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            for (int t : types) {
                if (d.getType() == t) return d;
            }
        }
        return null;
    }

    private AudioDeviceInfo findInput(int... types) {
        if (audioManager == null) return null;
        for (AudioDeviceInfo d : audioManager.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            for (int t : types) {
                if (d.getType() == t) return d;
            }
        }
        return null;
    }

    private AudioDeviceInfo findBtOutput() {
        if (audioManager == null) return null;
        for (AudioDeviceInfo d : audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            if (isBtDevice(d)) return d;
        }
        return null;
    }

    private AudioDeviceInfo findBtInput() {
        if (audioManager == null) return null;
        for (AudioDeviceInfo d : audioManager.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            if (isBtDevice(d)) return d;
        }
        return null;
    }

    /**
     * 选路由：蓝牙耳机（SCO）> 有线/USB 耳机 > 外放；输入同理优先耳机麦。
     * 之前无条件 setSpeakerphoneOn(true) 会把耳机顶掉，蓝牙没走 SCO 时系统还会报"音频被占用"。
     */
    private void configureRouting() {
        if (audioManager == null) {
            deviceLabel = "默认";
            return;
        }
        try {
            audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        } catch (Exception ignored) {
        }

        AudioDeviceInfo bt = null;
        if (Build.VERSION.SDK_INT >= 31) {
            // Android 12+：蓝牙耳机只连了 A2DP 时，getDevices 里看不到 SCO 设备，
            // 但 getAvailableCommunicationDevices() 会给出可用的蓝牙通话设备，
            // 用它 setCommunicationDevice 才能把 SCO 通话通道拉起来。
            try {
                List<AudioDeviceInfo> available = audioManager.getAvailableCommunicationDevices();
                for (AudioDeviceInfo d : available) {
                    if (isBtDevice(d)) {
                        bt = d;
                        break;
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "getAvailableCommunicationDevices failed: " + e);
            }
        }
        if (bt == null) bt = findBtOutput();
        if (bt == null && findOutput(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) != null) {
            // 只连上媒体通道（A2DP）时，蓝牙耳麦还没有通话通道；拉起 SCO 等它出现在设备列表里
            try {
                audioManager.startBluetoothSco();
            } catch (Exception ignored) {
            }
            for (int i = 0; i < 12 && bt == null; i++) {
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    break;
                }
                bt = findBtOutput();
            }
        }

        AudioDeviceInfo wired = findOutput(
                AudioDeviceInfo.TYPE_WIRED_HEADSET,
                AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                AudioDeviceInfo.TYPE_USB_HEADSET,
                AudioDeviceInfo.TYPE_USB_DEVICE);
        AudioDeviceInfo speaker = findOutput(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER);

        AudioDeviceInfo targetOut = bt != null ? bt : (wired != null ? wired : speaker);

        if (Build.VERSION.SDK_INT >= 31) {
            // Android 12+：直接指定通信设备，系统负责路由（蓝牙耳机需先有 SCO 设备）
            try {
                if (targetOut != null) {
                    boolean ok = audioManager.setCommunicationDevice(targetOut);
                    Log.i(TAG, "setCommunicationDevice type=" + targetOut.getType() + " ok=" + ok);
                    if (isBtDevice(targetOut)) {
                        // setCommunicationDevice 触发 SCO 建链是异步的，等它把蓝牙输入/输出设备挂上
                        for (int i = 0; i < 12; i++) {
                            AudioDeviceInfo realOut = findBtOutput();
                            if (realOut != null && findBtInput() != null) {
                                // 用真正挂上的 SCO 输出设备替换通信设备记录，后面 setPreferredDevice 才选得中
                                targetOut = realOut;
                                break;
                            }
                            try {
                                Thread.sleep(100);
                            } catch (InterruptedException e) {
                                break;
                            }
                        }
                    }
                } else {
                    audioManager.clearCommunicationDevice();
                    audioManager.setSpeakerphoneOn(true);
                }
            } catch (Exception e) {
                Log.w(TAG, "setCommunicationDevice failed: " + e);
            }
        } else {
            try {
                if (bt != null) {
                    audioManager.setSpeakerphoneOn(false);
                    audioManager.startBluetoothSco();
                    audioManager.setBluetoothScoOn(true);
                } else if (wired != null) {
                    audioManager.setSpeakerphoneOn(false);
                } else {
                    audioManager.setSpeakerphoneOn(true);
                }
            } catch (Exception e) {
                Log.w(TAG, "legacy routing failed: " + e);
            }
        }

        commOutDevice = targetOut;

        // 输入：优先耳机麦（蓝牙 SCO / 有线 / USB），再退回内置麦克风
        AudioDeviceInfo inDev = null;
        if (bt != null) inDev = findBtInput();
        if (inDev == null && wired != null) {
            inDev = findInput(
                    AudioDeviceInfo.TYPE_WIRED_HEADSET,
                    AudioDeviceInfo.TYPE_USB_HEADSET,
                    AudioDeviceInfo.TYPE_USB_DEVICE);
        }
        if (inDev == null) inDev = findInput(AudioDeviceInfo.TYPE_BUILTIN_MIC);
        commInDevice = inDev;

        if (bt != null) deviceLabel = "蓝牙耳机";
        else if (wired != null) deviceLabel = "有线耳机";
        else deviceLabel = "外放";
        Log.i(TAG, "routing out=" + (targetOut == null ? -1 : targetOut.getType())
                + " in=" + (inDev == null ? -1 : inDev.getType()) + " label=" + deviceLabel);
    }

    private AudioRecord createRecord(int source, int bufSize) {
        try {
            return new AudioRecord(source, MIC_RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, bufSize);
        } catch (Exception e) {
            Log.w(TAG, "AudioRecord create failed (" + source + "): " + e);
            return null;
        }
    }

    private void startAudio() throws Exception {
        configureRouting();

        int micBuf = Math.max(AudioRecord.getMinBufferSize(MIC_RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), MIC_FRAME_BYTES * 8);

        record = createRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, micBuf);
        if (record == null || record.getState() != AudioRecord.STATE_INITIALIZED) {
            if (record != null) record.release();
            // 少数机型不支持 VOICE_COMMUNICATION，退回普通麦克风
            record = createRecord(MediaRecorder.AudioSource.MIC, micBuf);
        }
        if (record == null || record.getState() != AudioRecord.STATE_INITIALIZED) {
            throw new IOException("麦克风打不开，可能被其他应用占用");
        }

        try {
            if (commInDevice != null) {
                boolean ok = record.setPreferredDevice(commInDevice);
                Log.i(TAG, "record preferred in type=" + commInDevice.getType() + " ok=" + ok);
            }
        } catch (Exception e) {
            Log.w(TAG, "record setPreferredDevice failed: " + e);
        }

        try {
            record.startRecording();
        } catch (Exception e) {
            // 蓝牙 SCO 没建立 / 被其他应用抢占：退回内置麦克风再试一次
            Log.w(TAG, "startRecording failed: " + e);
            try { record.release(); } catch (Exception ignored) {}
            record = createRecord(MediaRecorder.AudioSource.MIC, micBuf);
            if (record == null || record.getState() != AudioRecord.STATE_INITIALIZED) {
                throw new IOException("麦克风被占用，请关掉其他正在录音的应用");
            }
            record.startRecording();
            deviceLabel = "内置麦";
            commInDevice = null;
        }

        if (Build.VERSION.SDK_INT >= 24) {
            try {
                AudioDeviceInfo routed = record.getRoutedDevice();
                if (routed != null) {
                    Log.i(TAG, "record routed type=" + routed.getType());
                    if (isBtDevice(routed)) deviceLabel = "蓝牙耳机";
                    else if (routed.getType() == AudioDeviceInfo.TYPE_WIRED_HEADSET
                            || routed.getType() == AudioDeviceInfo.TYPE_USB_HEADSET) deviceLabel = "耳机麦克风";
                }
            } catch (Exception ignored) {
            }
        }

        int outBuf = AudioTrack.getMinBufferSize(OUT_RATE,
                AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        outBuf = Math.max(outBuf * 4, OUT_RATE * 2 * 2); // 至少约 2 秒
        AudioTrack.Builder b = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(OUT_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build())
                .setTransferMode(AudioTrack.MODE_STREAM)
                .setBufferSizeInBytes(outBuf);
        track = b.build();
        try {
            if (commOutDevice != null) {
                boolean ok = track.setPreferredDevice(commOutDevice);
                Log.i(TAG, "track preferred out type=" + commOutDevice.getType() + " ok=" + ok);
            }
        } catch (Exception e) {
            Log.w(TAG, "track setPreferredDevice failed: " + e);
        }
        track.play();
        emit("device", "label", deviceLabel);
    }

    private void releaseAudioMode() {
        try {
            if (audioManager != null) {
                if (Build.VERSION.SDK_INT >= 31) {
                    try { audioManager.clearCommunicationDevice(); } catch (Exception ignored) {}
                } else {
                    try {
                        audioManager.stopBluetoothSco();
                        audioManager.setBluetoothScoOn(false);
                    } catch (Exception ignored) {}
                }
                audioManager.setMode(AudioManager.MODE_NORMAL);
                audioManager.setSpeakerphoneOn(false);
            }
        } catch (Exception ignored) {
        }
    }

    // ── 麦克风 → 上行 ───────────────────────────────────────

    private void startMicWriter() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                byte[] frameBytes = new byte[MIC_FRAME_BYTES];
                short[] inFrame = new short[VoiceprintFilter.FRAME_SAMPLES];
                short[] outFrame = new short[VoiceprintFilter.FRAME_SAMPLES];
                long lastLevel = 0;
                long lastVpProgress = 0;
                while (running) {
                    AudioRecord r = record;
                    if (r == null) break;
                    int n;
                    try {
                        n = r.read(frameBytes, 0, MIC_FRAME_BYTES);
                    } catch (Exception e) {
                        // 挂断时 record 被释放，读线程安静退出
                        Log.w(TAG, "record read stopped: " + e);
                        break;
                    }
                    if (n <= 0) {
                        if (!running) break;
                        try { Thread.sleep(10); } catch (InterruptedException e) { break; }
                        continue;
                    }

                    int samples = Math.min(n / 2, VoiceprintFilter.FRAME_SAMPLES);
                    for (int i = 0; i < samples; i++) {
                        inFrame[i] = (short) ((frameBytes[i * 2] & 0xFF) | (frameBytes[i * 2 + 1] << 8));
                    }
                    for (int i = samples; i < VoiceprintFilter.FRAME_SAMPLES; i++) inFrame[i] = 0;
                    micSampleCount += samples;

                    boolean enrollingNow = vpEnrolling;
                    if (enrollingNow) {
                        // 录入期间：音频原样上行，MOSS 实时转写字幕；模型回复在 enrollOnly 下被忽略
                        boolean done = false;
                        List<short[]> captured = null;
                        int count = 0;
                        int target = vpEnrollTargetFrames;
                        synchronized (vpLock) {
                            if (vpEnrolling) {
                                vpEnrollFrames.add(inFrame.clone());
                                count = vpEnrollFrames.size();
                                target = vpEnrollTargetFrames;
                                if (count >= target) {
                                    vpEnrolling = false;
                                    done = true;
                                    captured = new ArrayList<short[]>(vpEnrollFrames);
                                    vpEnrollFrames.clear();
                                }
                            }
                        }
                        System.arraycopy(inFrame, 0, outFrame, 0, VoiceprintFilter.FRAME_SAMPLES);
                        long nowP = System.currentTimeMillis();
                        if (nowP - lastVpProgress > 120 || done) {
                            lastVpProgress = nowP;
                            try {
                                JSONObject po = new JSONObject();
                                po.put("type", "vpProgress");
                                po.put("ratio", Math.min(1.0, target <= 0 ? 0.0 : (double) count / target));
                                po.put("level", rms(inFrame));
                                listener.onEvent(po);
                            } catch (Exception ignored) {
                            }
                        }
                        if (done && captured != null) {
                            final List<short[]> cap = captured;
                            vpExec.execute(new Runnable() {
                                @Override
                                public void run() {
                                    finishVoiceprintEnroll(cap);
                                }
                            });
                        }
                    } else {
                        VoiceprintFilter f = vpFilter;
                        if (f != null) f.process(inFrame, outFrame);
                        else System.arraycopy(inFrame, 0, outFrame, 0, VoiceprintFilter.FRAME_SAMPLES);
                    }

                    // tagged-v1：音频帧前加 0x00
                    byte[] tagged = new byte[VoiceprintFilter.FRAME_SAMPLES * 2 + 1];
                    if (!muted) {
                        for (int i = 0; i < VoiceprintFilter.FRAME_SAMPLES; i++) {
                            int s = (int) (outFrame[i] * 1.4f); // 轻微增益，让小声更容易被服务端 VAD/ASR 收到
                            if (s > 32767) s = 32767;
                            if (s < -32768) s = -32768;
                            tagged[1 + i * 2] = (byte) (s & 0xFF);
                            tagged[2 + i * 2] = (byte) ((s >> 8) & 0xFF);
                        }
                    }
                    try {
                        if (ws != null) ws.sendBinary(tagged);
                        audioBytes += tagged.length - 1;
                    } catch (Exception e) {
                        break;
                    }

                    long now = System.currentTimeMillis();
                    if (now - lastLevel > 100) {
                        lastLevel = now;
                        emit("mic", "level", muted ? 0 : rms(inFrame));
                    }
                }
            }
        }, "mls-mic");
        t.setDaemon(true);
        t.start();
    }

    private static double rms(short[] x) {
        long acc = 0;
        for (int i = 0; i < x.length; i++) {
            acc += (long) x[i] * x[i];
        }
        double r = Math.sqrt((double) acc / Math.max(1, x.length)) / 32768.0;
        return Math.min(1, r * 4);
    }

    // ── 下行播放 + 回执 ─────────────────────────────────────

    private void startPlayer() {
        Thread writer = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        Chunk c = writeQueue.take();
                        if (c.pcm == null) continue;
                        synchronized (ackLock) {
                            c.startFrame = writtenFrames;
                            c.frames = c.pcm.length / 2;
                            c.endFrame = c.startFrame + c.frames;
                            writtenFrames = c.endFrame;
                            unacked.add(c);
                        }
                        track.write(c.pcm, 0, c.pcm.length);
                    } catch (InterruptedException e) {
                        return;
                    } catch (Exception e) {
                        Log.w(TAG, "write fail: " + e);
                    }
                }
            }
        }, "mls-out");
        writer.setDaemon(true);
        writer.start();

        // 按播放头结算，播完一块就回一块
        Thread monitor = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        Thread.sleep(40);
                    } catch (InterruptedException e) {
                        return;
                    }
                    if (!running) return;
                    long headAbs;
                    try {
                        synchronized (ackLock) {
                            headAbs = epochBaseFrames + (track.getPlaybackHeadPosition() & 0xFFFFFFFFL);
                        }
                    } catch (Exception e) {
                        // AudioTrack 被释放（挂断）后读取播放头会抛异常，安静退出
                        Log.w(TAG, "playhead read failed: " + e);
                        return;
                    }
                    List<Chunk> done = new ArrayList<Chunk>();
                    synchronized (ackLock) {
                        for (int i = 0; i < unacked.size(); i++) {
                            Chunk c = unacked.get(i);
                            if (c.endFrame <= headAbs) {
                                done.add(c);
                                unacked.remove(i);
                                i--;
                            } else {
                                break;
                            }
                        }
                    }
                    for (Chunk c : done) {
                        playedMsTotal += (long) (c.frames * 1000L / OUT_RATE);
                        sendPlayback("playback.chunk.completed", c.runId, c.turnId, c.chunkId);
                        maybeFinishRun(c.runId, c.turnId);
                    }
                    emitPlayhead();
                }
            }
        }, "mls-ack");
        monitor.setDaemon(true);
        monitor.start();
    }

    private void startPinger() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        Thread.sleep(20000);
                    } catch (InterruptedException e) {
                        return;
                    }
                    try {
                        if (ws != null) ws.send(0x9, new byte[0]);
                    } catch (Exception ignored) {
                    }
                }
            }
        }, "mls-ping");
        t.setDaemon(true);
        t.start();
    }

    private void emitPlayhead() {
        try {
            boolean busy;
            long queuedMs = 0;
            synchronized (ackLock) {
                busy = !unacked.isEmpty() || !writeQueue.isEmpty();
                if (!unacked.isEmpty()) {
                    long head = epochBaseFrames + (track.getPlaybackHeadPosition() & 0xFFFFFFFFL);
                    long lastEnd = unacked.get(unacked.size() - 1).endFrame;
                    if (lastEnd > head) queuedMs = (lastEnd - head) * 1000L / OUT_RATE;
                }
                // 每 100ms 最多发一次，避免刷屏
                long now = System.currentTimeMillis();
                if (now - lastPlayheadAt < 100) return;
                lastPlayheadAt = now;
            }
            JSONObject o = new JSONObject();
            o.put("type", "playhead");
            o.put("busy", busy);
            o.put("queuedMS", queuedMs);
            o.put("playedMS", playedMsTotal);
            o.put("audioBytes", audioBytes);
            listener.onEvent(o);
        } catch (Exception ignored) {
        }
    }

    private long lastPlayheadAt = 0;

    // ── 下行事件 ────────────────────────────────────────────

    private void startReader() {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    WsConn.Frame f;
                    try {
                        f = ws.read();
                    } catch (Exception e) {
                        if (running) Log.w(TAG, "read end: " + e.getMessage());
                        break;
                    }
                    if (f == null) break;
                    if (f.opcode == 0x8) break;
                    if (f.opcode == 0x2) {
                        onAudio(f.payload);
                        continue;
                    }
                    if (f.opcode != 0x1) continue;
                    try {
                        onEvent(new JSONObject(new String(f.payload, "UTF-8")));
                    } catch (Exception e) {
                        Log.w(TAG, "bad event: " + e);
                    }
                }
                if (running) emit("state", "value", "closed");
            }
        }, "mls-in");
        t.setDaemon(true);
        t.start();
    }

    private void onAudio(byte[] pcm) {
        if (enrollOnly) return; // 录声纹临时会话用服务端播放，音频不需要在本机播
        PendingCtx ctx;
        synchronized (ctxQueue) {
            ctx = ctxQueue.poll();
        }
        Chunk c = new Chunk();
        if (ctx != null) {
            c.runId = ctx.runId;
            c.turnId = ctx.turnId;
            c.chunkId = ctx.chunkId;
        }
        c.pcm = pcm;
        writeQueue.offer(c);
    }

    private void onEvent(JSONObject msg) {
        String action = msg.optString("action", "");
        JSONObject d = msg.optJSONObject("data");
        if (d == null) d = new JSONObject();
        // 录声纹临时会话：只要输入字幕/会话状态，模型回复与输出一律不给界面也不播
        if (enrollOnly && (action.startsWith("output.transcript") || action.startsWith("response.")
                || "voice_changed".equals(action))) {
            return;
        }

        try {
            if ("session_attached".equals(action)) {
                sessionId = d.optString("session_id", null);
                Log.i(TAG, "attached " + sessionId);
                try {
                    JSONObject rec = new JSONObject();
                    rec.put("type", "attached");
                    rec.put("ts", System.currentTimeMillis());
                    rec.put("sessionId", sessionId == null ? "" : sessionId);
                    rec.put("memoryScope", d.optString("memory_scope", ""));
                    rec.put("delegation", d.optString("delegation", ""));
                    SessionStore.append(appContext, sessionLogId, rec);
                } catch (Exception ignored) {
                }
                JSONObject o = new JSONObject();
                o.put("type", "attached");
                o.put("sessionId", sessionId);
                listener.onEvent(o);
                sendBootstrap();
                attachedLatch.countDown();

            } else if ("session.updated".equals(action)) {
                if (!d.optString("error", "").isEmpty()) {
                    Log.w(TAG, "session.updated error: " + d.optString("error"));
                    warn("session.updated", d.optString("error"));
                } else {
                    sessionUpdated = true;
                    Log.i(TAG, "session.updated ok reply_language=" + d.optString("reply_language", "")
                            + " tools=" + d.optJSONArray("tools"));
                    JSONObject o = new JSONObject();
                    o.put("type", "configured");
                    o.put("kind", "session");
                    o.put("data", d);
                    listener.onEvent(o);
                    maybeEnableMic();
                }

            } else if ("media.configured".equals(action)) {
                if (!d.optString("error", "").isEmpty()) {
                    Log.w(TAG, "media.configured error: " + d.optString("error"));
                    warn("media.configured", d.optString("error"));
                } else {
                    mediaConfigured = true;
                    Log.i(TAG, "media.configured ok");
                    parseVideoConfigured(d);
                    sendOutputConfigIfNeeded();
                    JSONObject o = new JSONObject();
                    o.put("type", "configured");
                    o.put("kind", "media");
                    o.put("data", d);
                    listener.onEvent(o);
                    emitVideoState(activeVideoSource, !"off".equals(activeVideoSource), null);
                    maybeEnableMic();
                    if ("camera".equals(desiredVideoSource)) {
                        videoExec.execute(new Runnable() {
                            @Override
                            public void run() {
                                startCameraInternal();
                            }
                        });
                    }
                    if (videoNegotiated && !pcVideoUrl.isEmpty() && pcVideoAutoStart) {
                        videoExec.execute(new Runnable() {
                            @Override
                            public void run() {
                                startPcVideoInternal();
                            }
                        });
                    }
                }

            } else if ("media.output.configured".equals(action)) {
                JSONObject o = new JSONObject();
                o.put("type", "outputConfig");
                o.put("data", d);
                listener.onEvent(o);

            } else if ("input.speech.started".equals(action) || "input.speech.stopped".equals(action)) {
                JSONObject speechEvent = new JSONObject();
                speechEvent.put("type", "speech");
                speechEvent.put("phase", action.endsWith("started") ? "started" : "stopped");
                speechEvent.put("at", System.currentTimeMillis());
                listener.onEvent(speechEvent);

            } else if ("input.transcript.updated".equals(action) || "input.transcript.done".equals(action)
                    || "input.transcript.revised".equals(action)) {
                if (action.endsWith(".done") || action.endsWith(".revised")) {
                    Log.i(TAG, "user: " + d.optString("text", ""));
                    try {
                        JSONObject rec = new JSONObject();
                        rec.put("type", "user");
                        rec.put("ts", System.currentTimeMillis());
                        rec.put("text", d.optString("text", ""));
                        rec.put("turn", d.optString("turn", ""));
                        if (action.endsWith(".revised")) rec.put("revised", true);
                        SessionStore.append(appContext, sessionLogId, rec);
                    } catch (Exception ignored) {
                    }
                }
                JSONObject o = new JSONObject();
                o.put("type", "transcript");
                o.put("side", "user");
                o.put("at", System.currentTimeMillis());
                o.put("revised", action.endsWith(".revised"));
                o.put("turn", d.optString("turn", "current"));
                o.put("text", d.optString("text", ""));
                o.put("done", action.endsWith(".done") || action.endsWith(".revised"));
                listener.onEvent(o);

            } else if ("output.transcript.updated".equals(action) || "output.transcript.done".equals(action)) {
                if (action.endsWith(".done")) {
                    Log.i(TAG, "agent: " + d.optString("text", ""));
                    try {
                        JSONObject rec = new JSONObject();
                        rec.put("type", "agent");
                        rec.put("ts", System.currentTimeMillis());
                        rec.put("text", d.optString("text", ""));
                        rec.put("runId", d.optString("run_id", ""));
                        rec.put("turnId", d.optString("turn_id", ""));
                        SessionStore.append(appContext, sessionLogId, rec);
                    } catch (Exception ignored) {
                    }
                }
                JSONObject o = new JSONObject();
                o.put("type", "transcript");
                o.put("side", "agent");
                o.put("runId", d.optString("run_id", "current"));
                o.put("turnId", d.optString("turn_id", ""));
                o.put("text", d.optString("text", ""));
                o.put("done", action.endsWith(".done"));
                listener.onEvent(o);

            } else if ("response.created".equals(action) || "response.audio.started".equals(action)) {
                JSONObject o = new JSONObject();
                o.put("type", "run");
                o.put("kind", action.endsWith("created") ? "created" : "started");
                o.put("at", System.currentTimeMillis());
                o.put("runId", d.optString("run_id", ""));
                o.put("turnId", d.optString("turn_id", ""));
                listener.onEvent(o);

            } else if ("response.audio.context".equals(action)) {
                PendingCtx c = new PendingCtx();
                c.runId = d.optString("run_id", "");
                c.turnId = d.optString("turn_id", "");
                c.chunkId = d.optString("chunk_id", "");
                synchronized (ctxQueue) {
                    if (ctxQueue.size() > 512) ctxQueue.poll();
                    ctxQueue.offer(c);
                }

            } else if ("response.audio.done".equals(action)) {
                String runId = d.optString("run_id", "");
                String turnId = d.optString("turn_id", "");
                synchronized (ackLock) {
                    doneRuns.add(runId);
                }
                maybeFinishRun(runId, turnId);

            } else if ("response.audio.stop".equals(action)) {
                stopRun(d.optString("run_id", ""), d.optString("turn_id", ""), d.optString("reason", "interrupted"));

            } else if ("response.interrupted".equals(action)) {
                Log.i(TAG, "interrupted: " + d.optString("text", ""));
                JSONObject o = new JSONObject();
                o.put("type", "run");
                o.put("kind", "interrupted");
                o.put("runId", d.optString("run_id", ""));
                o.put("turnId", d.optString("turn_id", ""));
                o.put("text", d.optString("text", ""));
                listener.onEvent(o);

            } else if ("response.ended".equals(action)) {
                JSONObject o = new JSONObject();
                o.put("type", "run");
                o.put("kind", "ended");
                o.put("runId", d.optString("run_id", ""));
                o.put("turnId", d.optString("turn_id", ""));
                o.put("status", d.optString("status", "completed"));
                listener.onEvent(o);

            } else if ("session.paused".equals(action)) {
                Log.i(TAG, "paused reason=" + d.optString("reason", "") + " idle=" + d.optInt("idle_timeout_s", 0));
                emit("state", "value", "paused");

            } else if ("session.resumed".equals(action)) {
                Log.i(TAG, "resumed reason=" + d.optString("reason", "") + " pausedMs=" + d.optLong("paused_ms", 0));
                emit("state", "value", "live");

            } else if ("session.closed".equals(action)) {
                Log.i(TAG, "closed usage=" + d.optJSONObject("usage"));
                try {
                    JSONObject rec = new JSONObject();
                    rec.put("type", "closed");
                    rec.put("ts", System.currentTimeMillis());
                    rec.put("usage", d.optJSONObject("usage"));
                    SessionStore.append(appContext, sessionLogId, rec);
                    sessionClosedLogged = true;
                } catch (Exception ignored) {
                }
                JSONObject o = new JSONObject();
                o.put("type", "usage");
                o.put("usage", d.optJSONObject("usage"));
                listener.onEvent(o);
                running = false;
                emit("state", "value", "closed");

            } else if ("session.closing".equals(action)) {
                Log.w(TAG, "closing " + d.optString("reason", ""));
                warn("closing", d.optString("reason", "服务端预告关闭"));

            } else if ("voice_changed".equals(action)) {
                emit("voice", "name", d.optString("name", ""));

            } else if ("response.function_call_arguments.done".equals(action)
                    || "response.done".equals(action)
                    || "response.function_call.cancel_requested".equals(action)
                    || action.startsWith("conversation.")
                    || action.startsWith("session.files.")
                    || action.startsWith("session.delegation.")
                    || action.startsWith("session.tool_task.")
                    || action.startsWith("session.thinking.")
                    || action.startsWith("session.commentary.")
                    || action.startsWith("session.instructions.")) {
                Log.i(TAG, "serverEvent " + action);
                JSONObject o = new JSONObject();
                o.put("type", "serverEvent");
                o.put("action", action);
                o.put("data", d);
                listener.onEvent(o);

            } else if ("error".equals(action)) {
                Log.w(TAG, "server error " + d.optString("code", "error") + " " + d.optString("message", ""));
                warn(d.optString("code", "error"), d.optString("message", "未知错误"));
            }
        } catch (Exception e) {
            Log.w(TAG, "event fail " + action + ": " + e);
        }
    }

    private void stopRun(String runId, String turnId, String reason) {
        long partial;
        synchronized (ackLock) {
            long headAbs;
            try {
                headAbs = epochBaseFrames + (track.getPlaybackHeadPosition() & 0xFFFFFFFFL);
            } catch (Exception e) {
                headAbs = epochBaseFrames;
            }
            partial = 0;
            for (Chunk c : unacked) {
                if (runId.equals(c.runId) && headAbs > c.startFrame) {
                    long played = Math.min(headAbs, c.endFrame) - c.startFrame;
                    if (played > 0) partial = played * 1000L / OUT_RATE;
                }
            }
            unacked.clear();
            writeQueue.clear();
            ctxQueue.clear();
            epochBaseFrames = writtenFrames;
            doneRuns.add(runId);
            ackedRuns.add(runId);
        }
        try {
            track.pause();
            track.flush();
            track.play();
        } catch (Exception ignored) {
        }
        JSONObject o = new JSONObject();
        try {
            o.put("action", "playback.stopped");
            o.put("run_id", runId);
            o.put("turn_id", turnId == null ? "" : turnId);
            o.put("played_audio_ms", partial);
            o.put("reason", reason == null ? "interrupted" : reason);
        } catch (Exception ignored) {
        }
        try {
            ws.sendText(o.toString());
        } catch (Exception ignored) {
        }
    }

    private void maybeFinishRun(String runId, String turnId) {
        boolean finished;
        synchronized (ackLock) {
            finished = doneRuns.contains(runId) && !ackedRuns.contains(runId);
            for (Chunk c : unacked) {
                if (runId.equals(c.runId)) {
                    finished = false;
                    break;
                }
            }
            if (finished) ackedRuns.add(runId);
        }
        if (finished) sendPlayback("playback.completed", runId, turnId, null);
    }

    // ── 协议发送 ────────────────────────────────────────────

    private void sendBootstrap() {
        // 见下方 sendBootstrap0：这里保持方法名一致，避免混淆
        sendBootstrap0();
    }

    private void sendBootstrap0() {
        sendAction("media.mode", "binary_protocol", "tagged-v1");

        try {
            JSONObject session = new JSONObject();
            String persona = config.optString("persona", "");
            if (!persona.isEmpty()) {
                JSONObject p = new JSONObject();
                p.put("name", config.optString("personaName", "moss-live"));
                p.put("prompt", persona);
                session.put("persona", p);
            }
            String lang = config.optString("language", "auto");
            if (!lang.isEmpty() && !"auto".equals(lang)) session.put("reply_language", lang);
            String instructions = config.optString("instructions", "");
            String memoryContext = config.optString("memoryContext", "");
            if (!memoryContext.isEmpty()) {
                instructions = instructions.isEmpty() ? memoryContext : instructions + "\n\n" + memoryContext;
            }
            String pcHint = config.optString("pcHint", "");
            if (!pcHint.isEmpty()) {
                instructions = instructions.isEmpty() ? pcHint : instructions + "\n\n" + pcHint;
            }
            if (!instructions.isEmpty()) session.put("instructions", instructions);
            String scenario = config.optString("scenario", "normal");
            String scenarioDesc = config.optString("scenarioDesc", "");
            if ((!scenario.isEmpty() && !"normal".equals(scenario)) || !scenarioDesc.isEmpty()) {
                JSONObject sc = new JSONObject();
                if (!scenario.isEmpty()) sc.put("preset", scenario);
                if (!scenarioDesc.isEmpty()) sc.put("description", scenarioDesc);
                session.put("scenario", sc);
            }
            JSONArray tools = config.optJSONArray("tools");
            if (tools != null) {
                session.put("tools", tools);
                Log.i(TAG, "session tools=" + tools.length());
            }
            int idle = config.optInt("idleTimeout", 10);
            if (enrollOnly) {
                JSONObject wake = new JSONObject();
                wake.put("type", "none");
                session.put("wake_policy", wake);
            } else if (idle >= 5) {
                session.put("idle_timeout_s", Math.min(60, idle));
                JSONObject wake = new JSONObject();
                wake.put("type", config.optString("wake", "speech"));
                session.put("wake_policy", wake);
            }
            JSONObject o = new JSONObject();
            o.put("action", "session.update");
            o.put("session", session);
            ws.sendText(o.toString());
        } catch (Exception ignored) {
        }

        try {
            JSONObject out = new JSONObject();
            out.put("format", "pcm16");
            out.put("sample_rate", OUT_RATE);
            JSONObject in = new JSONObject();
            in.put("format", "pcm16");
            in.put("sample_rate", MIC_RATE);
            JSONObject o = new JSONObject();
            o.put("action", "media.configure");
            o.put("profile", "standard");
            o.put("output_audio", out);
            o.put("input_audio", in);
            o.put("playback", enrollOnly ? "server" : "client");
            if (hasVideoCodec) {
                JSONObject stream = new JSONObject();
                JSONArray codecs = new JSONArray();
                codecs.put("vp8");
                stream.put("codecs", codecs);
                stream.put("fps", videoFpsRequested);
                stream.put("bitrate_kbps", videoBitrateRequested);
                stream.put("keyframe_interval_ms", videoKeyframeRequested);
                stream.put("max_long_side", videoMaxLongSideRequested);
                JSONObject video = new JSONObject();
                video.put("stream", stream);
                video.put("max_long_side", videoExtractSide);
                video.put("jpeg_quality", videoJpegQuality);
                video.put("interval_ms", videoIntervalMs);
                o.put("video", video);
            }
            ws.sendText(o.toString());
        } catch (Exception ignored) {
        }

        try {
            JSONObject ctx = new JSONObject();
            ctx.put("time_zone", java.util.TimeZone.getDefault().getID());
            JSONObject o = new JSONObject();
            o.put("action", "client_context.update");
            o.put("context", ctx);
            ws.sendText(o.toString());
        } catch (Exception ignored) {
        }

        String voice = config.optString("voice", "");
        if (!voice.isEmpty()) {
            sendAction("change_voice", "voice_name", voice);
        }
    }

    private void sendAction(String action, String key, Object value) {
        try {
            JSONObject o = new JSONObject();
            o.put("action", action);
            o.put(key, value);
            ws.sendText(o.toString());
        } catch (Exception ignored) {
        }
    }

    private void sendPlayback(String action, String runId, String turnId, String chunkId) {
        try {
            JSONObject o = new JSONObject();
            o.put("action", action);
            o.put("run_id", runId);
            o.put("turn_id", turnId == null ? "" : turnId);
            if (chunkId != null) o.put("chunk_id", chunkId);
            ws.sendText(o.toString());
        } catch (Exception ignored) {
        }
    }

    // ── 通知 JS ────────────────────────────────────────────

    private void emit(String type, String key, Object value) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", type);
            o.put(key, value);
            listener.onEvent(o);
        } catch (Exception ignored) {
        }
    }

    private void warn(String code, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "warning");
            o.put("code", code);
            o.put("message", message);
            listener.onEvent(o);
        } catch (Exception ignored) {
        }
    }

    public String getSessionId() {
        return sessionId;
    }
}
