package com.mosslive.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Point;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import android.view.Surface;
import android.view.WindowManager;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** 屏幕共享：MediaProjection -> VirtualDisplay 直接画到 VP8 编码器输入 Surface。 */
final class ScreenStreamer {
    interface Listener {
        void onFrame(byte[] data, boolean keyFrame);
        void onError(String message);
    }

    private static final String TAG = "MLS";

    private final MediaProjection projection;
    private final VirtualDisplay display;
    private final Vp8Encoder encoder;
    private final HandlerThread thread;
    private final Listener listener;
    private final AtomicBoolean released = new AtomicBoolean(false);

    private ScreenStreamer(MediaProjection projection, VirtualDisplay display,
                           Vp8Encoder encoder, HandlerThread thread, Listener listener) {
        this.projection = projection;
        this.display = display;
        this.encoder = encoder;
        this.thread = thread;
        this.listener = listener;
    }

    static ScreenStreamer start(Context ctx, int resultCode, Intent data, int maxLongSide,
                                int fps, int bitrateKbps, int keyMs, Listener listener) throws Exception {
        maxLongSide = Math.max(128, Math.min(1920, maxLongSide));
        WindowManager wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
        int sw = 1080, sh = 1920;
        DisplayMetrics dm = new DisplayMetrics();
        if (Build.VERSION.SDK_INT >= 30 && wm != null) {
            Rect b = wm.getMaximumWindowMetrics().getBounds();
            sw = Math.max(1, b.width());
            sh = Math.max(1, b.height());
            dm.densityDpi = ctx.getResources().getDisplayMetrics().densityDpi;
        } else if (wm != null) {
            Display d = wm.getDefaultDisplay();
            Point p = new Point();
            d.getRealSize(p);
            sw = Math.max(1, p.x);
            sh = Math.max(1, p.y);
            dm.densityDpi = ctx.getResources().getDisplayMetrics().densityDpi;
        }
        float scale = Math.min(1f, (float) maxLongSide / Math.max(sw, sh));
        int w = Math.max(128, ((int) (sw * scale)) & ~1);
        int h = Math.max(128, ((int) (sh * scale)) & ~1);

        MediaProjectionManager mpm = (MediaProjectionManager) ctx.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mpm == null) throw new IllegalStateException("没有屏幕共享服务");
        final MediaProjection mp = mpm.getMediaProjection(resultCode, data);
        if (mp == null) throw new IllegalStateException("屏幕共享授权无效或已过期");

        final HandlerThread t = new HandlerThread("mls-screen");
        t.start();
        final Handler handler = new Handler(t.getLooper());
        final CountDownLatch latch = new CountDownLatch(1);
        final Throwable[] error = new Throwable[1];
        final Vp8Encoder[] encRef = new Vp8Encoder[1];
        final VirtualDisplay[] vdRef = new VirtualDisplay[1];
        final int fw = w, fh = h, fdpi = dm.densityDpi;

        handler.post(new Runnable() {
            @Override
            public void run() {
                try {
                    Vp8Encoder enc = Vp8Encoder.createSurface(fw, fh, fps, bitrateKbps, keyMs,
                            new Vp8Encoder.FrameSink() {
                                @Override
                                public void onFrame(byte[] frame, boolean keyFrame) {
                                    if (listener != null) listener.onFrame(frame, keyFrame);
                                }

                                @Override
                                public void onError(String message) {
                                    if (listener != null) listener.onError("屏幕编码中断：" + message);
                                }
                            });
                    encRef[0] = enc;
                    VirtualDisplay vd = mp.createVirtualDisplay("moss-screen", fw, fh, fdpi,
                            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                            enc.getInputSurface(), null, handler);
                    if (vd == null) {
                        enc.stop();
                        error[0] = new IllegalStateException("无法创建虚拟屏幕");
                    } else {
                        vdRef[0] = vd;
                        Log.i(TAG, "screen capture started " + fw + "x" + fh + " fps=" + fps
                                + " bitrate=" + bitrateKbps + "kbps");
                    }
                } catch (Throwable e) {
                    error[0] = e;
                } finally {
                    latch.countDown();
                }
            }
        });

        if (!latch.await(4, TimeUnit.SECONDS)) {
            try { mp.stop(); } catch (Throwable ignored) {}
            t.quitSafely();
            throw new IllegalStateException("屏幕共享启动超时");
        }
        if (error[0] != null || vdRef[0] == null || encRef[0] == null) {
            try { if (encRef[0] != null) encRef[0].stop(); } catch (Throwable ignored) {}
            try { mp.stop(); } catch (Throwable ignored) {}
            t.quitSafely();
            throw new IllegalStateException(error[0] == null ? "屏幕共享启动失败" : error[0].getMessage());
        }

        final ScreenStreamer st = new ScreenStreamer(mp, vdRef[0], encRef[0], t, listener);
        mp.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                if (st.released.compareAndSet(false, true)) {
                    try { st.display.release(); } catch (Throwable ignored) {}
                    try { st.encoder.stop(); } catch (Throwable ignored) {}
                    try { st.thread.quitSafely(); } catch (Throwable ignored) {}
                    Listener l = st.listener;
                    if (l != null) l.onError("屏幕共享已结束");
                }
            }
        }, handler);
        return st;
    }

    void stop() {
        if (!released.compareAndSet(false, true)) return;
        try { display.release(); } catch (Throwable ignored) {}
        try { projection.stop(); } catch (Throwable ignored) {}
        try { encoder.stop(); } catch (Throwable ignored) {}
        try { thread.quitSafely(); } catch (Throwable ignored) {}
    }
}
