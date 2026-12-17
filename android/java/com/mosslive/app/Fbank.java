package com.mosslive.app;

import java.util.Arrays;

/**
 * Kaldi 风格 80 维 fbank（与 sherpa-onnx 给 3D-Speaker CAM++ 提取特征的方式对齐）：
 * 16 kHz，25 ms 帧（400 采样），10 ms 帧移（160），Povey 窗，20–7600 Hz 80 mel，
 * 对数 mel 能量后按整段做 global-mean 归一化。
 * 纯 Java 实现，无 Android 依赖，方便桌面单测。
 */
final class Fbank {

    static final int SAMPLE_RATE = 16000;
    static final int FRAME_LEN = 400;
    static final int FRAME_SHIFT = 160;
    static final int NFFT = 512;
    static final int NMEL = 80;
    static final float LOW_FREQ = 20f;
    static final float HIGH_FREQ = 7600f;
    private static final float PREEMPH = 0.97f;
    private static final float LOG_FLOOR = 1e-10f;

    private static final float[] WINDOW = new float[FRAME_LEN];
    private static final float[][] MEL = new float[NMEL][NFFT / 2 + 1];

    static {
        for (int i = 0; i < FRAME_LEN; i++) {
            double w = 0.5 - 0.5 * Math.cos(2.0 * Math.PI * i / (FRAME_LEN - 1));
            WINDOW[i] = (float) Math.pow(w, 0.85);
        }
        double melLow = mel(LOW_FREQ);
        double melHigh = mel(HIGH_FREQ);
        double delta = (melHigh - melLow) / (NMEL + 1);
        for (int m = 0; m < NMEL; m++) {
            double left = hz(melLow + m * delta);
            double center = hz(melLow + (m + 1) * delta);
            double right = hz(melLow + (m + 2) * delta);
            for (int j = 0; j <= NFFT / 2; j++) {
                double f = j * (double) SAMPLE_RATE / NFFT;
                double w = 0;
                if (f > left && f <= center) w = (f - left) / (center - left);
                else if (f > center && f < right) w = (right - f) / (right - center);
                MEL[m][j] = (float) w;
            }
        }
    }

    private Fbank() {
    }

    private static double mel(double f) {
        return 1127.0 * Math.log(1.0 + f / 700.0);
    }

    private static double hz(double m) {
        return 700.0 * (Math.exp(m / 1127.0) - 1.0);
    }

    /**
     * @param pcm 16 kHz 单声道 PCM16
     * @param len 有效采样数
     * @return frames × 80 特征（行优先展平）
     */
    static float[][] compute(short[] pcm, int len) {
        if (len <= 0) return new float[0][NMEL];
        int nframes = (int) Math.ceil((double) len / FRAME_SHIFT);
        float[][] feats = new float[nframes][NMEL];
        float[] frame = new float[FRAME_LEN];
        float[] re = new float[NFFT];
        float[] im = new float[NFFT];
        float[] power = new float[NFFT / 2 + 1];

        for (int t = 0; t < nframes; t++) {
            int start = t * FRAME_SHIFT - FRAME_LEN / 2;
            float mean = 0;
            for (int i = 0; i < FRAME_LEN; i++) {
                int idx = start + i;
                // 边界镜像（centered frame）；仅影响首尾几帧
                if (idx < 0) idx = -idx;
                if (idx >= len) idx = 2 * len - 2 - idx;
                if (idx < 0) idx = 0;
                if (idx >= len) idx = len - 1;
                float v = pcm[idx] / 32768f;
                frame[i] = v;
                mean += v;
            }
            mean /= FRAME_LEN;
            for (int i = 0; i < FRAME_LEN; i++) frame[i] -= mean;

            // 预加重：反向遍历等价于 Kaldi 的 in-place
            for (int i = FRAME_LEN - 1; i >= 1; i--) frame[i] -= PREEMPH * frame[i - 1];
            frame[0] *= (1f - PREEMPH);

            Arrays.fill(re, 0f);
            Arrays.fill(im, 0f);
            for (int i = 0; i < FRAME_LEN; i++) re[i] = frame[i] * WINDOW[i];
            fft(re, im, NFFT);
            for (int j = 0; j <= NFFT / 2; j++) {
                power[j] = re[j] * re[j] + im[j] * im[j];
            }
            for (int m = 0; m < NMEL; m++) {
                float energy = 0f;
                float[] w = MEL[m];
                for (int j = 0; j <= NFFT / 2; j++) {
                    if (w[j] != 0f) energy += w[j] * power[j];
                }
                feats[t][m] = (float) Math.log(Math.max(energy, LOG_FLOOR));
            }
        }

        // global mean（整段每维减均值）
        for (int m = 0; m < NMEL; m++) {
            float sum = 0f;
            for (int t = 0; t < nframes; t++) sum += feats[t][m];
            float avg = sum / nframes;
            for (int t = 0; t < nframes; t++) feats[t][m] -= avg;
        }
        return feats;
    }

    private static void fft(float[] re, float[] im, int n) {
        int j = 0;
        for (int i = 1; i < n; i++) {
            int bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) {
                float tr = re[i]; re[i] = re[j]; re[j] = tr;
                float ti = im[i]; im[i] = im[j]; im[j] = ti;
            }
        }
        for (int span = 2; span <= n; span <<= 1) {
            double ang = -2.0 * Math.PI / span;
            float wlenR = (float) Math.cos(ang);
            float wlenI = (float) Math.sin(ang);
            for (int i = 0; i < n; i += span) {
                float wR = 1f, wI = 0f;
                int half = span >> 1;
                for (int k = 0; k < half; k++) {
                    float uR = re[i + k], uI = im[i + k];
                    float vR = re[i + k + half] * wR - im[i + k + half] * wI;
                    float vI = re[i + k + half] * wI + im[i + k + half] * wR;
                    re[i + k] = uR + vR;
                    im[i + k] = uI + vI;
                    re[i + k + half] = uR - vR;
                    im[i + k + half] = uI - vI;
                    float nwR = wR * wlenR - wI * wlenI;
                    wI = wR * wlenI + wI * wlenR;
                    wR = nwR;
                }
            }
        }
    }
}
