package com.mosslive.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;

/**
 * 前台服务：承载实时语音会话。
 *
 * WebView 切到后台会被 Chromium 节流（JS 定时器停摆，播放回执就断了），
 * 所以采集、播放、WebSocket 全在这里的原生线程跑，界面只是显示器。
 * 前台服务保证进程不被冻结，通知栏常驻可随时挂断。
 */
public class SessionService extends Service implements RealtimeSession.Listener {

    private static final String TAG = "MLS";
    private static final String CHANNEL_ID = "moss-live-call";
    private static final int NOTIF_ID = 4102;

    public static final String ACTION_START = "com.mosslive.app.START";
    public static final String ACTION_STOP = "com.mosslive.app.STOP";
    public static final String ACTION_STOP_CALL = "com.mosslive.app.STOP_CALL";

    private static volatile RealtimeSession session;
    private static volatile SessionService instance;
    private static volatile boolean alive = false;
    private int fgTypes = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
    // 界面传来的会话配置（人设/语言/音色等），随 start 意图带进来
    private static volatile String pendingConfigJson = null;

    /** 由 MainActivity 通过 JS 桥调用：带配置启动。 */
    static void startCall(Context ctx, String configJson) {
        pendingConfigJson = configJson;
        Intent i = new Intent(ctx, SessionService.class);
        i.setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.startForegroundService(i);
        } else {
            ctx.startService(i);
        }
    }

    static void stopCall(Context ctx) {
        // 直接在当前进程里停（同步生效），再让服务退出
        stopCall();
        try {
            ctx.stopService(new Intent(ctx, SessionService.class));
        } catch (Exception ignored) {
        }
    }

    static JSONObject lastConfig() {
        try {
            if (pendingConfigJson != null) return new JSONObject(pendingConfigJson);
        } catch (Exception ignored) {
        }
        return new JSONObject();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    static boolean isAlive() {
        return alive;
    }

    static RealtimeSession current() {
        return session;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();

        if (ACTION_STOP_CALL.equals(action)) {
            stopCall();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(action)) {
            stopCall();
            stopSelf();
            return START_NOT_STICKY;
        }

        // START_STICKY may redeliver a null intent after Android kills the process.
        // Never turn that service restart into a fresh paid realtime handshake.
        if (intent == null && session == null) {
            alive = false;
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if (!ACTION_START.equals(action) && session == null) {
            alive = false;
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        startForegroundSafely();
        alive = true;

        if (ACTION_START.equals(action) && session == null) {
            startSession();
        }
        return session == null ? START_NOT_STICKY : START_STICKY;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
    }

    /** 用户开启摄像头/屏幕共享前，把前台服务类型补上对应能力（Android 10+）。 */
    static void promoteForegroundType(int extra) {
        SessionService s = instance;
        if (s == null || Build.VERSION.SDK_INT < 29) return;
        try {
            s.fgTypes |= extra;
            s.startForeground(NOTIF_ID, s.buildNotification(), s.fgTypes);
        } catch (Throwable t) {
            Log.w(TAG, "promoteForegroundType failed: " + t);
        }
    }

    static void startScreenCapture(int resultCode, Intent data) {
        SessionService s = instance;
        RealtimeSession rs = session;
        if (s == null || rs == null) return;
        promoteForegroundType(ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        rs.startScreenVideo(resultCode, data);
    }

    static void startCameraCapture() {
        promoteForegroundType(ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA);
        RealtimeSession rs = session;
        if (rs != null) rs.startCameraVideo();
    }

    private void startForegroundSafely() {
        Notification n = buildNotification();
        fgTypes = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, n, fgTypes);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private Notification buildNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "实时语音通话",
                    NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("通话期间保持麦克风与扬声器工作");
            ch.setShowBadge(false);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent content = PendingIntent.getActivity(this, 0, open, piFlags);

        Intent hang = new Intent(this, SessionService.class);
        hang.setAction(ACTION_STOP_CALL);
        PendingIntent hangup = PendingIntent.getService(this, 1, hang, piFlags);

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setContentTitle("moss-live 通话中")
                .setContentText("点开继续对话")
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setOngoing(true)
                .setContentIntent(content)
                .addAction(new Notification.Action.Builder(null, "挂断", hangup).build());
        return b.build();
    }

    private void startSession() {
        String apiKey = "";
        String model = "moss-live-1.1";
        JSONObject config = new JSONObject();
        try {
            InputStream is = getAssets().open("moss.json");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            is.close();
            JSONObject cfg = new JSONObject(new String(bos.toByteArray(), "UTF-8"));
            apiKey = cfg.optString("apiKey", apiKey);
            model = cfg.optString("model", model);
            JSONObject c = cfg.optJSONObject("config");
            if (c != null) config = c;
        } catch (Exception e) {
            Log.w(TAG, "读 moss.json 失败: " + e);
        }
        // 界面设置优先（人设、语言、音色、待机、唤醒）
        try {
            JSONObject ui = lastConfig();
            if (ui.length() > 0) {
                String userKey = ui.optString("apiKey", "");
                if (userKey != null && !userKey.trim().isEmpty()) apiKey = userKey.trim();
                config = ui;
            }
        } catch (Exception ignored) {
        }

        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        final JSONObject activeConfig = config;
        final RealtimeSession s = new RealtimeSession(this, apiKey, model, activeConfig, am, this);
        session = s;
        publishState("connecting");
        // 建连、开设备都要阻塞，不能占主线程（会抛 NetworkOnMainThreadException）
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    s.start();
                    if (session != s) {
                        // 启动期间用户已经挂断
                        s.stop();
                        return;
                    }
                    if (activeConfig.optBoolean("enrollOnly", false)) {
                        // 临时声纹录入会话：接通后立刻开始采集/实时字幕
                        s.startVoiceprintEnroll(activeConfig.optInt("enrollSeconds", 4));
                    }
                    publishState("live");
                } catch (Exception e) {
                    Log.e(TAG, "会话启动失败: " + e);
                    warn("start", "会话启动失败：" + e.getMessage());
                    try { s.stop(); } catch (Exception ignored) {}
                    publishState("error");
                    if (session == s) session = null;
                }
            }
        }, "mls-start").start();
    }

    static void stopCall() {
        RealtimeSession s = session;
        session = null;
        if (s != null) {
            try {
                s.stop();
            } catch (Exception ignored) {
            }
        }
        publishState("idle");
    }

    private static void publishState(String value) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "state");
            o.put("value", value);
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    private void warn(String code, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "warning");
            o.put("code", code);
            o.put("message", message);
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onEvent(JSONObject event) {
        SessionBus.publish(event);
        // 会话自然结束（上游关闭 / 60 分钟上限）：清理前台状态
        if ("state".equals(event.optString("type")) && "closed".equals(event.optString("value"))) {
            session = null;
            try {
                stopForeground(true);
            } catch (Exception ignored) {
            }
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        alive = false;
        if (instance == this) instance = null;
        stopCall();
        super.onDestroy();
    }
}
