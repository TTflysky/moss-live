package com.mosslive.app;

import android.content.Context;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Log;
import android.util.Size;

import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 摄像头采集：Camera2 -> YUV_420_888 -> 旋转/镜像成 I420 -> VP8 编码。
 * 不依赖 OpenGL，640–960 长边、15–30 fps 足够实时视觉对话使用。
 */
final class CameraStreamer {
    interface Listener {
        void onFrame(byte[] data, boolean keyFrame);
        void onError(String message);
    }

    private static final String TAG = "MLS";

    private final Context appContext;
    private final String facing;
    private final int maxLongSide;
    private final int fps;
    private final int bitrateKbps;
    private final int keyMs;
    private final Listener listener;

    private HandlerThread thread;
    private Handler handler;
    private CameraDevice device;
    private CameraCaptureSession session;
    private ImageReader reader;
    private Vp8Encoder encoder;
    private int capW, capH, outW, outH, rotation;
    private boolean mirror;
    private byte[] yuvBuf;
    private long lastFrameNs = 0;
    private volatile boolean running = false;
    private final AtomicBoolean failed = new AtomicBoolean(false);

    CameraStreamer(Context ctx, String facing, int maxLongSide, int fps,
                   int bitrateKbps, int keyMs, Listener listener) {
        this.appContext = ctx.getApplicationContext();
        this.facing = "front".equals(facing) ? "front" : "back";
        this.maxLongSide = Math.max(128, Math.min(1920, maxLongSide));
        this.fps = Math.max(1, Math.min(30, fps));
        this.bitrateKbps = Math.max(16, Math.min(4000, bitrateKbps));
        this.keyMs = Math.max(1000, Math.min(60000, keyMs));
        this.listener = listener;
    }

    void start() {
        running = true;
        thread = new HandlerThread("mls-camera");
        thread.start();
        handler = new Handler(thread.getLooper());
        handler.post(new Runnable() {
            @Override
            public void run() {
                try {
                    init();
                } catch (Throwable t) {
                    fail("摄像头启动失败：" + t.getMessage());
                }
            }
        });
    }

    private void init() throws Exception {
        CameraManager cm = (CameraManager) appContext.getSystemService(Context.CAMERA_SERVICE);
        if (cm == null) throw new IllegalStateException("没有相机服务");
        String camId = null;
        CameraCharacteristics chars = null;
        for (String id : cm.getCameraIdList()) {
            CameraCharacteristics c = cm.getCameraCharacteristics(id);
            Integer f = c.get(CameraCharacteristics.LENS_FACING);
            if (f == null) continue;
            boolean isFront = f == CameraCharacteristics.LENS_FACING_FRONT;
            boolean wantFront = "front".equals(facing);
            if (isFront == wantFront) {
                camId = id;
                chars = c;
                break;
            }
        }
        if (camId == null) throw new IllegalStateException("没有找到" + ("front".equals(facing) ? "前置" : "后置") + "摄像头");

        Integer rot = chars.get(CameraCharacteristics.SENSOR_ORIENTATION);
        rotation = rot == null ? 0 : ((rot % 360) + 360) % 360;
        mirror = "front".equals(facing);

        StreamConfigurationMap map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
        if (map == null) throw new IllegalStateException("相机不支持预览输出");
        Size[] sizes = map.getOutputSizes(ImageFormat.YUV_420_888);
        if (sizes == null || sizes.length == 0) throw new IllegalStateException("没有可用的相机画面尺寸");
        Size best = null;
        long bestArea = -1;
        Size smallest = null;
        long smallestArea = Long.MAX_VALUE;
        for (Size s : sizes) {
            int longSide = Math.max(s.getWidth(), s.getHeight());
            long area = (long) s.getWidth() * s.getHeight();
            if (area < smallestArea) { smallestArea = area; smallest = s; }
            if (longSide <= maxLongSide && area > bestArea) {
                bestArea = area;
                best = s;
            }
        }
        if (best == null) best = smallest;
        capW = best.getWidth();
        capH = best.getHeight();
        boolean swap = rotation == 90 || rotation == 270;
        outW = (swap ? capH : capW) & ~1;
        outH = (swap ? capW : capH) & ~1;
        yuvBuf = new byte[outW * outH * 3 / 2];

        encoder = Vp8Encoder.createBuffer(outW, outH, fps, bitrateKbps, keyMs,
                new Vp8Encoder.FrameSink() {
                    @Override
                    public void onFrame(byte[] data, boolean keyFrame) {
                        Listener l = listener;
                        if (l != null) l.onFrame(data, keyFrame);
                    }

                    @Override
                    public void onError(String message) {
                        fail("摄像头编码中断：" + message);
                    }
                });

        reader = ImageReader.newInstance(capW, capH, ImageFormat.YUV_420_888, 3);
        reader.setOnImageAvailableListener(new ImageReader.OnImageAvailableListener() {
            @Override
            public void onImageAvailable(ImageReader r) {
                onCameraImage(r);
            }
        }, handler);

        cm.openCamera(camId, new CameraDevice.StateCallback() {
            @Override
            public void onOpened(CameraDevice camera) {
                device = camera;
                startSession();
            }

            @Override
            public void onDisconnected(CameraDevice camera) {
                fail("摄像头已断开");
            }

            @Override
            public void onError(CameraDevice camera, int error) {
                fail("摄像头错误 " + error);
            }
        }, handler);
    }

    private void startSession() {
        try {
            CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            b.addTarget(reader.getSurface());
            b.set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO);
            try {
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            } catch (Throwable ignored) {}
            final CaptureRequest req = b.build();
            device.createCaptureSession(Collections.singletonList(reader.getSurface()),
                    new CameraCaptureSession.StateCallback() {
                        @Override
                        public void onConfigured(CameraCaptureSession s) {
                            if (!running) return;
                            session = s;
                            try {
                                s.setRepeatingRequest(req, null, handler);
                                Vp8Encoder enc = encoder;
                                if (enc != null) enc.requestKeyFrame();
                                Log.i(TAG, "camera started cap=" + capW + "x" + capH
                                        + " out=" + outW + "x" + outH + " rot=" + rotation
                                        + " mirror=" + mirror + " fps=" + fps);
                            } catch (Throwable t) {
                                fail("摄像头预览启动失败：" + t.getMessage());
                            }
                        }

                        @Override
                        public void onConfigureFailed(CameraCaptureSession s) {
                            fail("摄像头会话配置失败");
                        }
                    }, handler);
        } catch (Throwable t) {
            fail("摄像头会话启动失败：" + t.getMessage());
        }
    }

    private void onCameraImage(ImageReader r) {
        if (!running) return;
        Image img = null;
        try {
            img = r.acquireLatestImage();
        } catch (Throwable ignored) {
        }
        if (img == null) return;
        long now = System.nanoTime();
        long minGap = 1000000000L / Math.max(1, fps);
        if (now - lastFrameNs < minGap) {
            try { img.close(); } catch (Throwable ignored) {}
            return;
        }
        lastFrameNs = now;
        try {
            Image.Plane[] ps = img.getPlanes();
            convert(ps, img.getWidth(), img.getHeight(), rotation, mirror, yuvBuf, outW, outH);
            Vp8Encoder enc = encoder;
            if (enc != null) enc.encodeI420(yuvBuf, outW, outH, now / 1000L);
        } catch (Throwable t) {
            Log.w(TAG, "camera frame convert failed: " + t);
        } finally {
            try { img.close(); } catch (Throwable ignored) {}
        }
    }

    /** YUV_420_888（可能 NV12/NV21）-> 旋转/镜像后的 I420。 */
    private static void convert(Image.Plane[] ps, int capW, int capH, int rot, boolean mirror,
                                byte[] out, int outW, int outH) {
        ByteBuffer yb = ps[0].getBuffer();
        int yr = ps[0].getRowStride();
        int yp = ps[0].getPixelStride();
        ByteBuffer ub = ps[1].getBuffer();
        int ur = ps[1].getRowStride();
        int up = ps[1].getPixelStride();
        ByteBuffer vb = ps[2].getBuffer();
        int vr = ps[2].getRowStride();
        int vp = ps[2].getPixelStride();

        int ySize = outW * outH;
        boolean swap = rot == 90 || rot == 270;
        for (int y = 0; y < outH; y++) {
            int rowOut = y * outW;
            for (int x = 0; x < outW; x++) {
                int xo = mirror ? outW - 1 - x : x;
                int yo = y;
                int sx, sy;
                switch (rot) {
                    case 90: sx = yo; sy = capH - 1 - xo; break;
                    case 180: sx = capW - 1 - xo; sy = capH - 1 - yo; break;
                    case 270: sx = capW - 1 - yo; sy = xo; break;
                    default: sx = xo; sy = yo;
                }
                out[rowOut + x] = yb.get(sy * yr + sx * yp);
            }
        }
        int cw = outW / 2;
        int ch = outH / 2;
        int cSize = cw * ch;
        int scW = capW / 2;
        int scH = capH / 2;
        for (int y = 0; y < ch; y++) {
            int rowOut = y * cw;
            for (int x = 0; x < cw; x++) {
                int xo = mirror ? cw - 1 - x : x;
                int yo = y;
                int sx, sy;
                switch (rot) {
                    case 90: sx = yo; sy = scH - 1 - xo; break;
                    case 180: sx = scW - 1 - xo; sy = scH - 1 - yo; break;
                    case 270: sx = scW - 1 - yo; sy = xo; break;
                    default: sx = xo; sy = yo;
                }
                out[ySize + rowOut + x] = ub.get(sy * ur + sx * up);
                out[ySize + cSize + rowOut + x] = vb.get(sy * vr + sx * vp);
            }
        }
    }

    private void fail(String msg) {
        if (!failed.compareAndSet(false, true)) return;
        Log.w(TAG, msg);
        running = false;
        cleanupOnHandler();
        Listener l = listener;
        if (l != null) l.onError(msg);
    }

    private void cleanupOnHandler() {
        try { if (session != null) session.close(); } catch (Throwable ignored) {}
        session = null;
        try { if (device != null) device.close(); } catch (Throwable ignored) {}
        device = null;
        try { if (reader != null) reader.close(); } catch (Throwable ignored) {}
        reader = null;
    }

    void stop() {
        if (!running && thread == null) return;
        running = false;
        Handler h = handler;
        if (h != null) {
            final CountDownLatch latch = new CountDownLatch(1);
            h.post(new Runnable() {
                @Override
                public void run() {
                    cleanupOnHandler();
                    latch.countDown();
                }
            });
            try { latch.await(800, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        }
        Vp8Encoder enc = encoder;
        encoder = null;
        if (enc != null) enc.stop();
        if (thread != null) thread.quitSafely();
        thread = null;
    }
}
