package com.mosslive.app;

import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaFormat;
import android.os.Bundle;
import android.util.Log;
import android.view.Surface;

import java.nio.ByteBuffer;

/**
 * VP8 视频编码器。
 * - createSurface(): 屏幕共享用，VirtualDisplay 直接画进编码器输入 Surface。
 * - createBuffer(): 摄像头用，把旋转/镜像后的 I420 帧喂进编码器。
 * 输出帧通过 FrameSink 回调给会话层（带关键帧标志）。
 */
final class Vp8Encoder {
    interface FrameSink {
        void onFrame(byte[] data, boolean keyFrame);
        void onError(String message);
    }

    private static final String TAG = "MLS";
    private static final String MIME = "video/x-vnd.on2.vp8";

    private final MediaCodec codec;
    private final Surface surface;
    private final boolean surfaceMode;
    private final int colorFormat;
    private final int width;
    private final int height;
    private final FrameSink sink;
    private final Thread drainThread;
    private final Object inputLock = new Object();
    private volatile boolean running = true;

    private Vp8Encoder(MediaCodec codec, Surface surface, boolean surfaceMode,
                       int colorFormat, int width, int height, FrameSink sink) {
        this.codec = codec;
        this.surface = surface;
        this.surfaceMode = surfaceMode;
        this.colorFormat = colorFormat;
        this.width = width;
        this.height = height;
        this.sink = sink;
        this.drainThread = new Thread(new Runnable() {
            @Override
            public void run() {
                drainLoop();
            }
        }, "mls-vp8-out");
        this.drainThread.setDaemon(true);
        this.drainThread.start();
    }

    static boolean isSupported() {
        try {
            return selectEncoder(false) != null;
        } catch (Throwable t) {
            return false;
        }
    }

    private static MediaCodecInfo selectEncoder(boolean surfaceMode) {
        MediaCodecInfo fallback = null;
        MediaCodecList list = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
        for (MediaCodecInfo info : list.getCodecInfos()) {
            if (!info.isEncoder()) continue;
            boolean has = false;
            for (String t : info.getSupportedTypes()) {
                if (MIME.equalsIgnoreCase(t)) { has = true; break; }
            }
            if (!has) continue;
            MediaCodecInfo.CodecCapabilities caps;
            try {
                caps = info.getCapabilitiesForType(MIME);
            } catch (Throwable t) {
                continue;
            }
            if (surfaceMode) {
                // surface 输入需要 COLOR_FormatSurface
                boolean ok = false;
                for (int f : caps.colorFormats) {
                    if (f == MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface) { ok = true; break; }
                }
                if (!ok) continue;
            } else {
                if (pickBufferColorFormat(caps) < 0) continue;
            }
            boolean hw = false;
            try { hw = info.isHardwareAccelerated(); } catch (Throwable ignored) {}
            if (hw) return info;
            if (fallback == null) fallback = info;
        }
        return fallback;
    }

    private static int pickBufferColorFormat(MediaCodecInfo.CodecCapabilities caps) {
        int flexible = -1;
        int planar = -1;
        int semi = -1;
        for (int f : caps.colorFormats) {
            if (f == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible) flexible = f;
            else if (f == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar) planar = f;
            else if (f == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar) semi = f;
        }
        if (flexible >= 0) return flexible;
        if (planar >= 0) return planar;
        if (semi >= 0) return semi;
        return -1;
    }

    private static MediaFormat buildFormat(int width, int height, int fps, int bitrateKbps,
                                           int keyMs, int colorFormat) throws Exception {
        MediaFormat fmt = MediaFormat.createVideoFormat(MIME, width, height);
        fmt.setInteger(MediaFormat.KEY_COLOR_FORMAT, colorFormat);
        fmt.setInteger(MediaFormat.KEY_BIT_RATE, Math.max(16, bitrateKbps) * 1000);
        fmt.setInteger(MediaFormat.KEY_FRAME_RATE, Math.max(1, Math.min(30, fps)));
        int keySec = Math.max(1, Math.min(60, (int) Math.ceil(keyMs / 1000.0)));
        fmt.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, keySec);
        // 部分设备只认 CBR
        fmt.setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR);
        return fmt;
    }

    static Vp8Encoder createSurface(int width, int height, int fps, int bitrateKbps,
                                    int keyMs, FrameSink sink) throws Exception {
        width = even(width);
        height = even(height);
        MediaCodecInfo info = selectEncoder(true);
        if (info == null) throw new IllegalStateException("本机没有可用的 VP8 视频编码器");
        MediaFormat fmt = buildFormat(width, height, fps, bitrateKbps, keyMs,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        MediaCodec codec = MediaCodec.createByCodecName(info.getName());
        codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        Surface s = codec.createInputSurface();
        codec.start();
        Log.i(TAG, "vp8 surface encoder " + info.getName() + " " + width + "x" + height
                + " fps=" + fps + " bitrate=" + bitrateKbps + "kbps");
        return new Vp8Encoder(codec, s, true,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface, width, height, sink);
    }

    static Vp8Encoder createBuffer(int width, int height, int fps, int bitrateKbps,
                                   int keyMs, FrameSink sink) throws Exception {
        width = even(width);
        height = even(height);
        MediaCodecInfo info = selectEncoder(false);
        if (info == null) throw new IllegalStateException("本机没有可用的 VP8 视频编码器");
        MediaCodecInfo.CodecCapabilities caps = info.getCapabilitiesForType(MIME);
        int cf = pickBufferColorFormat(caps);
        MediaFormat fmt = buildFormat(width, height, fps, bitrateKbps, keyMs, cf);
        MediaCodec codec = MediaCodec.createByCodecName(info.getName());
        codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
        codec.start();
        Log.i(TAG, "vp8 buffer encoder " + info.getName() + " " + width + "x" + height
                + " fps=" + fps + " bitrate=" + bitrateKbps + "kbps colorFmt=" + cf);
        return new Vp8Encoder(codec, null, false, cf, width, height, sink);
    }

    private static int even(int v) {
        return (v / 2) * 2;
    }

    Surface getInputSurface() {
        return surface;
    }

    void requestKeyFrame() {
        try {
            Bundle b = new Bundle();
            b.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
            codec.setParameters(b);
        } catch (Throwable ignored) {
        }
    }

    /** 摄像头路径：喂一帧 I420（宽高必须和构造时一致），返回是否成功入队。 */
    boolean encodeI420(byte[] yuv, int w, int h, long ptsUs) {
        if (surfaceMode || yuv == null || w != width || h != height) return false;
        int expected = w * h * 3 / 2;
        if (yuv.length < expected) return false;
        synchronized (inputLock) {
            if (!running) return false;
            try {
                int idx = codec.dequeueInputBuffer(8000);
                if (idx < 0) return false;
                int size = expected;
                boolean wrote = false;
                if (colorFormat == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible) {
                    try {
                        Image img = codec.getInputImage(idx);
                        if (img != null) {
                            copyI420ToImage(img, yuv, w, h);
                            wrote = true;
                        }
                    } catch (Throwable ignored) {}
                }
                if (!wrote) {
                    ByteBuffer buf = codec.getInputBuffer(idx);
                    if (buf == null) {
                        codec.queueInputBuffer(idx, 0, 0, ptsUs, 0);
                        return false;
                    }
                    buf.clear();
                    if (colorFormat == MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar) {
                        // NV12: Y 平面 + 交错 UV
                        int ySize = w * h;
                        buf.put(yuv, 0, ySize);
                        int uOff = ySize;
                        int vOff = ySize + ySize / 4;
                        int n = ySize / 4;
                        for (int i = 0; i < n; i++) {
                            buf.put(yuv[uOff + i]);
                            buf.put(yuv[vOff + i]);
                        }
                    } else {
                        buf.put(yuv, 0, expected);
                    }
                }
                codec.queueInputBuffer(idx, 0, size, ptsUs, 0);
                return true;
            } catch (Throwable t) {
                Log.w(TAG, "vp8 encode input failed: " + t);
                return false;
            }
        }
    }

    private static void copyI420ToImage(Image img, byte[] yuv, int w, int h) {
        Image.Plane[] planes = img.getPlanes();
        int ySize = w * h;
        copyPlane(planes[0], yuv, 0, w, h);
        copyPlane(planes[1], yuv, ySize, w / 2, h / 2);
        copyPlane(planes[2], yuv, ySize + ySize / 4, w / 2, h / 2);
    }

    private static void copyPlane(Image.Plane plane, byte[] src, int srcOff, int pw, int ph) {
        ByteBuffer b = plane.getBuffer();
        int rowStride = plane.getRowStride();
        int pixelStride = plane.getPixelStride();
        for (int r = 0; r < ph; r++) {
            int base = srcOff + r * pw;
            int row = r * rowStride;
            if (pixelStride == 1) {
                b.position(row);
                b.put(src, base, pw);
            } else {
                for (int c = 0; c < pw; c++) {
                    b.put(row + c * pixelStride, src[base + c]);
                }
            }
        }
    }

    private void drainLoop() {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        while (running) {
            try {
                int idx = codec.dequeueOutputBuffer(info, 10000);
                if (idx == MediaCodec.INFO_TRY_AGAIN_LATER
                        || idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED
                        || idx == MediaCodec.INFO_OUTPUT_BUFFERS_CHANGED) {
                    continue;
                }
                if (idx < 0) continue;
                byte[] out = null;
                if (info.size > 0) {
                    ByteBuffer buf = codec.getOutputBuffer(idx);
                    if (buf != null) {
                        buf.position(info.offset);
                        buf.limit(info.offset + info.size);
                        out = new byte[info.size];
                        buf.get(out);
                    }
                }
                boolean key = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                boolean config = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
                codec.releaseOutputBuffer(idx, false);
                if (out != null && out.length > 0 && !config) {
                    FrameSink s = sink;
                    if (s != null) s.onFrame(out, key);
                }
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
            } catch (Throwable t) {
                if (running) {
                    Log.w(TAG, "vp8 drain failed: " + t);
                    FrameSink s = sink;
                    if (s != null) s.onError("视频编码中断：" + t.getMessage());
                }
                break;
            }
        }
    }

    void stop() {
        if (!running) return;
        running = false;
        try {
            codec.stop();
        } catch (Throwable ignored) {
        }
        try {
            codec.release();
        } catch (Throwable ignored) {
        }
        try {
            if (surface != null) surface.release();
        } catch (Throwable ignored) {
        }
        try {
            drainThread.join(600);
        } catch (InterruptedException ignored) {
        }
    }
}
