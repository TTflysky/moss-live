package com.mosslive.app;

import android.util.Log;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;

/**
 * 实时声纹门控（支持多个声纹档案）。
 *
 * 原理：麦克风音频延迟 900 ms 发送；每段连续说话先攒约 600 ms 跑 CAM++ 声纹比对，
 * 只要和任一启用的声纹档案相似度达到阈值就放行整段，否则发静音。
 * 这样别人说话不会被模型听到；代价是约 0.9 秒延迟，关掉门控即恢复直通。
 */
final class VoiceprintFilter {
    interface Observer {
        void onDecision(String id, String name, float similarity, boolean matched);
    }

    private static final String TAG = "MLS";
    static final int FRAME_SAMPLES = 320;          // 20 ms @16k
    private static final int DELAY_FRAMES = 45;    // 900 ms 延迟，给声纹推理留时间
    private static final int VERIFY_FRAMES = 30;   // 600 ms 语音开始比对
    private static final int MIN_VERIFY_FRAMES = 8; // 短句 160 ms 也尝试比对
    private static final int HANGOVER_FRAMES = 12; // 240 ms 尾音
    private static final int MAX_STORE_FRAMES = 48;

    private static final int PENDING = 0;
    private static final int ACCEPT = 1;
    private static final int REJECT = 2;

    private static final class Segment {
        int state = PENDING;
        volatile float similarity = 0f;
        int frames = 0;
        int voiced = 0;
        boolean verifyStarted = false;
        final List<short[]> audio = new ArrayList<short[]>();

        void add(short[] frame) {
            frames++;
            if (audio.size() < MAX_STORE_FRAMES) audio.add(frame.clone());
        }
    }

    private static final class Slot {
        final short[] audio;
        final Segment seg;

        Slot(short[] audio, Segment seg) {
            this.audio = audio;
            this.seg = seg;
        }
    }

    private final VoiceprintModel model;
    private final Observer observer;
    private final ExecutorService worker;
    private List<VoiceprintStore.Profile> profiles;
    private float threshold;
    private boolean wantedEnabled;
    private boolean enabled;

    private final ArrayDeque<Slot> delay = new ArrayDeque<Slot>();
    private Segment current;
    private int silenceCount;
    private float noiseFloor = 0.002f;

    VoiceprintFilter(VoiceprintModel model, List<VoiceprintStore.Profile> profiles,
                     boolean enabled, String level, Observer observer) {
        this.model = model;
        this.observer = observer;
        this.profiles = copyProfiles(profiles);
        this.wantedEnabled = enabled;
        this.enabled = enabled && hasEnabledTemplate();
        this.threshold = VoiceprintStore.threshold(level);
        this.worker = Executors.newSingleThreadExecutor(new ThreadFactory() {
            @Override
            public Thread newThread(Runnable r) {
                Thread t = new Thread(r, "mls-vp");
                t.setDaemon(true);
                return t;
            }
        });
    }

    private static List<VoiceprintStore.Profile> copyProfiles(List<VoiceprintStore.Profile> src) {
        List<VoiceprintStore.Profile> out = new ArrayList<VoiceprintStore.Profile>();
        if (src != null) {
            for (VoiceprintStore.Profile p : src) {
                if (p != null && p.template != null) out.add(p);
            }
        }
        return out;
    }

    private boolean hasEnabledTemplate() {
        for (VoiceprintStore.Profile p : profiles) {
            if (p.enabled && p.template != null) return true;
        }
        return false;
    }

    synchronized void setEnabled(boolean on) {
        wantedEnabled = on;
        boolean next = on && hasEnabledTemplate();
        if (this.enabled != next) {
            this.enabled = next;
            resetLocked();
        }
    }

    synchronized void setProfiles(List<VoiceprintStore.Profile> profiles) {
        this.profiles = copyProfiles(profiles);
        this.enabled = wantedEnabled && hasEnabledTemplate();
        resetLocked();
    }

    synchronized void setLevel(String level) {
        this.threshold = VoiceprintStore.threshold(level);
    }

    synchronized void reset() {
        resetLocked();
    }

    private void resetLocked() {
        delay.clear();
        current = null;
        silenceCount = 0;
        noiseFloor = 0.002f;
    }

    void shutdown() {
        worker.shutdownNow();
    }

    /**
     * 处理一帧 20 ms 音频。直接写入 out（长度必须为 FRAME_SAMPLES）。
     * 门控开启时延迟 900 ms：匹配任一启用的档案则输出原音，其余输出全 0。
     */
    synchronized void process(short[] in, short[] out) {
        if (!enabled || model == null || !hasEnabledTemplate()) {
            System.arraycopy(in, 0, out, 0, FRAME_SAMPLES);
            return;
        }

        float rms = rms(in);
        if (rms < noiseFloor) noiseFloor += (rms - noiseFloor) * 0.05f;
        else if (rms < 0.015f) noiseFloor += (rms - noiseFloor) * 0.001f;
        if (noiseFloor < 0.0005f) noiseFloor = 0.0005f;
        // 灵敏收音：比噪声底略高就当成语音段，实际是否放行仍由声纹决定
        boolean voiced = rms > Math.max(noiseFloor * 1.3f, 0.0012f);

        Segment frameSeg = null;
        if (voiced) {
            if (current == null) current = new Segment();
            current.add(in);
            current.voiced++;
            silenceCount = 0;
            frameSeg = current;
            if (current.state == PENDING && current.frames >= VERIFY_FRAMES && !current.verifyStarted) {
                startVerify(current);
            }
        } else if (current != null) {
            silenceCount++;
            current.add(in);
            frameSeg = current;
            if (silenceCount >= HANGOVER_FRAMES) {
                if (current.state == PENDING) {
                    if (current.frames >= MIN_VERIFY_FRAMES && !current.verifyStarted) {
                        startVerify(current);
                    } else {
                        current.state = REJECT;
                    }
                }
                current = null;
                silenceCount = 0;
            }
        }

        delay.addLast(new Slot(in.clone(), frameSeg));
        if (delay.size() > DELAY_FRAMES) {
            Slot slot = delay.removeFirst();
            if (slot.seg != null && slot.seg.state == ACCEPT) {
                System.arraycopy(slot.audio, 0, out, 0, FRAME_SAMPLES);
            } else {
                Arrays.fill(out, (short) 0);
            }
        } else {
            Arrays.fill(out, (short) 0);
        }
    }

    private void startVerify(final Segment seg) {
        if (seg.verifyStarted) return;
        seg.verifyStarted = true;
        int n = seg.audio.size();
        if (n == 0) {
            seg.state = REJECT;
            return;
        }
        final short[] pcm = new short[n * FRAME_SAMPLES];
        for (int i = 0; i < n; i++) {
            System.arraycopy(seg.audio.get(i), 0, pcm, i * FRAME_SAMPLES, FRAME_SAMPLES);
        }
        final int len = pcm.length;
        final float th = this.threshold;
        final List<VoiceprintStore.Profile> snapshot = copyProfiles(this.profiles);
        final int voicedMs = seg.voiced * 20;
        worker.execute(new Runnable() {
            @Override
            public void run() {
                float[] emb = model.embed(pcm, len);
                String bestId = null;
                String bestName = null;
                float bestSim = -1f;
                if (emb != null) {
                    for (VoiceprintStore.Profile p : snapshot) {
                        if (!p.enabled || p.template == null) continue;
                        float sim = VoiceprintModel.cosine(emb, p.template);
                        if (sim > bestSim) {
                            bestSim = sim;
                            bestId = p.id;
                            bestName = p.name;
                        }
                    }
                }
                if (bestSim < 0f) bestSim = 0f;
                boolean ok = emb != null && bestId != null && bestSim >= th;
                seg.similarity = bestSim;
                seg.state = ok ? ACCEPT : REJECT;
                Log.i(TAG, "voiceprint " + (ok ? "accept" : "reject")
                        + " sim=" + String.format(Locale.US, "%.3f", bestSim)
                        + " th=" + String.format(Locale.US, "%.2f", th)
                        + " profile=" + (bestName == null ? "-" : bestName)
                        + " voicedMs=" + voicedMs + " totalMs=" + (len / 16));
                Observer ob = observer;
                if (ob != null) {
                    try {
                        ob.onDecision(bestId, bestName, bestSim, ok);
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    private static float rms(short[] x) {
        double acc = 0;
        for (int i = 0; i < x.length; i++) {
            double v = x[i] / 32768.0;
            acc += v * v;
        }
        return (float) Math.sqrt(acc / x.length);
    }
}
