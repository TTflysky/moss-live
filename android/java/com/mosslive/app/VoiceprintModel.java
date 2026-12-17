package com.mosslive.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.FloatBuffer;
import java.util.Collections;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

/**
 * 3D-Speaker CAM++ 中文声纹模型（ONNX，本机推理）。
 * 输入 80 维 fbank [1, T, 80]，输出 192 维声纹 embedding（已 L2 归一化）。
 */
final class VoiceprintModel {
    private static final String TAG = "MLS";
    private static final String ASSET = "voiceprint/campplus_zh.onnx";
    static final int EMB_DIM = 192;

    private static volatile VoiceprintModel instance;

    private final OrtEnvironment env;
    private final OrtSession session;

    private VoiceprintModel(byte[] modelBytes) throws Exception {
        env = OrtEnvironment.getEnvironment();
        OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
        opts.setIntraOpNumThreads(2);
        opts.setInterOpNumThreads(1);
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        session = env.createSession(modelBytes, opts);
    }

    static VoiceprintModel get(Context ctx) {
        if (instance != null) return instance;
        synchronized (VoiceprintModel.class) {
            if (instance != null) return instance;
            try {
                AssetManager am = ctx.getApplicationContext().getAssets();
                byte[] data = readAsset(am, ASSET);
                VoiceprintModel m = new VoiceprintModel(data);
                instance = m;
                Log.i(TAG, "voiceprint model loaded, bytes=" + data.length);
                return m;
            } catch (Throwable t) {
                Log.e(TAG, "voiceprint model load failed", t);
                return null;
            }
        }
    }

    static byte[] readAsset(AssetManager am, String name) throws Exception {
        InputStream is = am.open(name);
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream(Math.max(4096, is.available()));
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toByteArray();
        } finally {
            try {
                is.close();
            } catch (Exception ignored) {
            }
        }
    }

    /** 16k 单声道 PCM16 → 192 维归一化声纹；太短或推理失败返回 null。 */
    synchronized float[] embed(short[] pcm, int len) {
        if (len < 1600) return null; // 少于 0.1 秒没法定声纹
        try {
            float[][] feats = Fbank.compute(pcm, len);
            int frames = feats.length;
            if (frames < 8) return null;
            int dim = Fbank.NMEL;
            FloatBuffer buf = FloatBuffer.allocate(frames * dim);
            for (int t = 0; t < frames; t++) buf.put(feats[t]);
            buf.flip();
            long[] shape = new long[]{1, frames, dim};
            try (OnnxTensor input = OnnxTensor.createTensor(env, buf, shape);
                 OrtSession.Result result = session.run(Collections.singletonMap("x", input))) {
                OnnxTensor out = (OnnxTensor) result.get(0);
                FloatBuffer fb = out.getFloatBuffer();
                float[] emb = new float[EMB_DIM];
                fb.get(emb);
                double norm = 0;
                for (float v : emb) norm += (double) v * v;
                norm = Math.sqrt(norm);
                if (norm < 1e-8) return null;
                float inv = (float) (1.0 / norm);
                for (int i = 0; i < emb.length; i++) emb[i] *= inv;
                return emb;
            }
        } catch (Throwable t) {
            Log.e(TAG, "voiceprint embed failed", t);
            return null;
        }
    }

    static float cosine(float[] a, float[] b) {
        if (a == null || b == null || a.length != b.length) return 0f;
        double dot = 0, na = 0, nb = 0;
        for (int i = 0; i < a.length; i++) {
            dot += (double) a[i] * b[i];
            na += (double) a[i] * a[i];
            nb += (double) b[i] * b[i];
        }
        if (na < 1e-12 || nb < 1e-12) return 0f;
        return (float) (dot / Math.sqrt(na * nb));
    }
}
