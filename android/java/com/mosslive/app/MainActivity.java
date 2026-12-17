package com.mosslive.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * 界面壳：WebView 只负责显示与点击，真正的实时会话在 SessionService 里用原生线程跑。
 * 这样切到别的 App（看资料、聊天）时界面被节流也不影响通话。
 */
public class MainActivity extends Activity {

    private static final String TAG = "MLS";
    private static final int REQ_MIC = 4101;
    private static final int REQ_NOTIF = 4103;
    private static final int REQ_CAMERA = 4104;
    private static final int REQ_SCREEN = 4105;
    private static final int REQ_LOCATION = 4106;
    private static final int MAX_BUFFER = 2000;

    private boolean pendingCameraEnable = false;
    private boolean pendingLocationPermission = false;
    private String pendingLocationReqId = null;
    private boolean pendingLocationHigh = false;
    private LocationManager locationManager;
    private LocationListener activeLocationListener;
    private Runnable locationTimeout;
    private String activeLocationReqId;

    private WebView web;
    private AssetServer server;
    private ApkUpdateManager appUpdates;
    private boolean pageReady = false;
    private boolean resumed = false;
    private String pendingStartConfig = null;
    private boolean autostartAfterPerm = false;
    private final Handler ui = new Handler(Looper.getMainLooper());

    // 事件中转：界面可见时直接推给 JS；不可见（切后台）时攒着，回来一次性补齐
    private final Object bufferLock = new Object();
    private final ArrayDeque<String> pending = new ArrayDeque<String>();
    private SessionBus.Sink sink;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String apiKey = "";
        String model = "moss-live-1.1";
        try {
            InputStream is = getAssets().open("moss.json");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            is.close();
            JSONObject cfg = new JSONObject(new String(bos.toByteArray(), "UTF-8"));
            apiKey = cfg.optString("apiKey", "");
            model = cfg.optString("model", model);
        } catch (Exception e) {
            Log.w(TAG, "读 moss.json 失败: " + e);
        }

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.parseColor("#131613"));
            getWindow().setNavigationBarColor(Color.parseColor("#131613"));
        }

        try {
            server = new AssetServer(getAssets(), apiKey, model);
            int port = server.start();
            Log.i(TAG, "asset server on 127.0.0.1:" + port);

            web = new WebView(this);
            web.setBackgroundColor(Color.parseColor("#131613"));
            WebSettings s = web.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setDatabaseEnabled(true);
            s.setMediaPlaybackRequiresUserGesture(false);
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(false);
            s.setUseWideViewPort(true);
            s.setSupportZoom(false);
            s.setTextZoom(100);
            s.setCacheMode(WebSettings.LOAD_NO_CACHE);

            web.addJavascriptInterface(new Bridge(), "MLS");
            appUpdates = new ApkUpdateManager(this, new ApkUpdateManager.Listener() {
                @Override public void onEvent(org.json.JSONObject event) { deliverBackground(event.toString()); }
            });

            web.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    return !url.startsWith("http://127.0.0.1:");
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    pageReady = true;
                    attachSink();
                    flushPending();
                }
            });

            web.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onConsoleMessage(ConsoleMessage m) {
                    Log.d(TAG + "/web", m.message() + " @" + m.lineNumber());
                    return true;
                }
            });

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                WebView.setWebContentsDebuggingEnabled(true);
            }

            setContentView(web);
            web.loadUrl("http://127.0.0.1:" + port + "/");

            if (getIntent() != null && getIntent().getBooleanExtra("vptest", false)) {
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        runVoiceprintSelfTest();
                    }
                }, "mls-vptest").start();
            }
            if (getIntent() != null && getIntent().getBooleanExtra("vpfilter", false)) {
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        runVoiceprintFilterTest();
                    }
                }, "mls-vpfilter").start();
            }

            boolean autostart = getIntent() != null && getIntent().getBooleanExtra("autostart", false);
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                autostartAfterPerm = autostart;
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
            } else if (autostart) {
                ui.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        if (web != null) {
                            web.evaluateJavascript(
                                    "document.getElementById('btn-start') && document.getElementById('btn-start').click();",
                                    null);
                        }
                    }
                }, 1500);
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
            }
        } catch (Exception e) {
            Log.e(TAG, "启动失败: " + e, e);
        }
    }

    // ── 事件中转 ─────────────────────────────────────────────

    private boolean active() {
        return pageReady && resumed && web != null;
    }

    private void attachSink() {
        if (sink != null) return;
        sink = new SessionBus.Sink() {
            @Override
            public void push(JSONObject event) {
                relay(event);
            }
        };
        SessionBus.add(sink);
    }

    private void relay(JSONObject event) {
        String type = event.optString("type", "");
        // 高频进度事件只在界面可见时有意义，后台直接丢掉，免得挤占缓冲
        if ("playhead".equals(type) || "mic".equals(type)) {
            if (active()) {
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        deliver(event.toString());
                    }
                });
            }
            return;
        }
        String json = event.toString();
        // 工具调用/工具结果确认必须实时送到 JS，即使本应用在后台（例如正在操作备忘录）也要继续执行工具链
        if ("serverEvent".equals(type)) {
            final String toolJson = json;
            ui.post(new Runnable() {
                @Override
                public void run() {
                    deliverBackground(toolJson);
                }
            });
            return;
        }
        synchronized (bufferLock) {
            if (!active()) {
                // 字幕流式更新在后台按 key 合并，只留最新一条；其余照常入队
                if ("transcript".equals(type) && !event.optBoolean("done", false)) {
                    String side = event.optString("side", "");
                    String id = "user".equals(side) ? event.optString("turn", "") : event.optString("runId", "");
                    boolean merged = false;
                    Iterator<String> it = pending.descendingIterator();
                    while (it.hasNext()) {
                        String old = it.next();
                        if (old.contains("\"type\":\"transcript\"") && old.contains("\"side\":\"" + side + "\"")
                                && old.contains(id)) {
                            it.remove();
                            pending.addLast(json);
                            merged = true;
                            break;
                        }
                    }
                    if (!merged) {
                        pending.addLast(json);
                        trimPending();
                    }
                } else {
                    pending.addLast(json);
                    trimPending();
                }
                return;
            }
        }
        ui.post(new Runnable() {
            @Override
            public void run() {
                deliver(json);
            }
        });
    }

    private void trimPending() {
        while (pending.size() > MAX_BUFFER) pending.pollFirst();
    }

    private void deliver(String json) {
        if (!active()) {
            synchronized (bufferLock) {
                if (pending.size() >= MAX_BUFFER) pending.pollFirst();
                pending.addLast(json);
            }
            return;
        }
        // 用 JSONObject.quote 转义，避免 JSON 里的引号破坏 JS 字符串
        web.evaluateJavascript("window.__mlsEmit && window.__mlsEmit(" + json + ");", null);
    }

    /** 后台也要投递的工具类事件（例如操作另一个 App 时的 function call 闭环）。 */
    private void deliverBackground(String json) {
        if (!pageReady || web == null) {
            synchronized (bufferLock) {
                if (pending.size() >= MAX_BUFFER) pending.pollFirst();
                pending.addLast(json);
            }
            return;
        }
        web.evaluateJavascript("window.__mlsEmit && window.__mlsEmit(" + json + ");", null);
    }

    private void flushPending() {
        if (!active()) return;
        List<String> batch;
        synchronized (bufferLock) {
            if (pending.isEmpty()) return;
            batch = new ArrayList<String>(pending);
            pending.clear();
        }
        for (String json : batch) deliver(json);
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (appUpdates != null) appUpdates.onResume();
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                flushPending();
            }
        }, 120);
    }

    @Override
    protected void onPause() {
        resumed = false;
        super.onPause();
    }

    // ── JS 桥 ────────────────────────────────────────────────

    private final class Bridge {

        @JavascriptInterface
        public boolean isNative() {
            return true;
        }

        @JavascriptInterface
        public boolean isRunning() {
            return SessionBus.isRunning();
        }

        @JavascriptInterface
        public String state() {
            return SessionBus.stateName();
        }

        @JavascriptInterface
        public String appVersion() { return appUpdates == null ? "" : appUpdates.versionName(); }

        @JavascriptInterface
        public void checkAppUpdate() { if (appUpdates != null) appUpdates.check(); }

        @JavascriptInterface
        public void downloadAppUpdate(final String url) { if (appUpdates != null) appUpdates.download(url); }

        @JavascriptInterface
        public void cancelAppUpdate() { if (appUpdates != null) appUpdates.cancel(); }

        @JavascriptInterface
        public void start(final String configJson) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        pendingStartConfig = configJson;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                    } else {
                        SessionService.startCall(MainActivity.this, configJson);
                    }
                }
            });
        }

        @JavascriptInterface
        public void stop() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    SessionService.stopCall(MainActivity.this);
                }
            });
        }

        @JavascriptInterface
        public void setMuted(final boolean muted) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    RealtimeSession s = SessionService.current();
                    if (s != null) s.setMuted(muted);
                }
            });
        }

        @JavascriptInterface
        public void send(final String json) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    RealtimeSession s = SessionService.current();
                    if (s != null) s.sendCommand(json);
                }
            });
        }

        @JavascriptInterface
        public String voiceprintStatus() {
            try {
                return VoiceprintStore.statusJson(MainActivity.this).toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void setVoiceprint(final boolean enabled, final String level) {
            String lv = ("loose".equals(level) || "strict".equals(level)) ? level : "normal";
            boolean ok = enabled && VoiceprintStore.hasEnabledProfile(MainActivity.this);
            VoiceprintStore.setLevel(MainActivity.this, lv);
            VoiceprintStore.setEnabled(MainActivity.this, ok);
            RealtimeSession s = SessionService.current();
            if (s != null) s.setVoiceprint(ok, lv);
            else publishVoiceprintStatus();
        }

        @JavascriptInterface
        public void enrollVoiceprint(final int seconds, final String configJson) {
            // 录声纹走临时 enrollOnly 会话：音频照常上行，MOSS 给实时字幕；模型回复被忽略
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        JSONObject cfg = new JSONObject();
                        if (configJson != null && !configJson.isEmpty()) {
                            try { cfg = new JSONObject(configJson); } catch (Exception ignored) {}
                        }
                        cfg.put("enrollOnly", true);
                        cfg.put("enrollSeconds", seconds);
                        cfg.put("voiceprint", false);
                        final String cfgStr = cfg.toString();
                        boolean hadSession = SessionService.current() != null;
                        if (hadSession) SessionService.stopCall(MainActivity.this);
                        if (hadSession) {
                            // 给旧会话一点时间释放 AudioRecord/前台服务，再起声纹录入会话
                            ui.postDelayed(new Runnable() {
                                @Override
                                public void run() {
                                    SessionService.startCall(MainActivity.this, cfgStr);
                                }
                            }, 400);
                        } else {
                            SessionService.startCall(MainActivity.this, cfgStr);
                        }
                    } catch (Exception e) {
                        Log.w(TAG, "enrollVoiceprint failed: " + e);
                    }
                }
            });
        }

        @JavascriptInterface
        public void renameVoiceprintProfile(final String id, final String name) {
            if (VoiceprintStore.renameProfile(MainActivity.this, id, name)) {
                RealtimeSession s = SessionService.current();
                if (s != null) s.refreshVoiceprintProfiles();
                else publishVoiceprintStatus();
            }
        }

        @JavascriptInterface
        public void setVoiceprintProfileEnabled(final String id, final boolean enabled) {
            if (VoiceprintStore.setProfileEnabled(MainActivity.this, id, enabled)) {
                if (enabled) VoiceprintStore.setEnabled(MainActivity.this, true);
                else if (!VoiceprintStore.hasEnabledProfile(MainActivity.this)) {
                    VoiceprintStore.setEnabled(MainActivity.this, false);
                }
                RealtimeSession s = SessionService.current();
                if (s != null) s.refreshVoiceprintProfiles();
                else publishVoiceprintStatus();
            }
        }

        @JavascriptInterface
        public void deleteVoiceprintProfile(final String id) {
            if (VoiceprintStore.deleteProfile(MainActivity.this, id)) {
                RealtimeSession s = SessionService.current();
                if (s != null) s.refreshVoiceprintProfiles();
                else publishVoiceprintStatus();
            }
        }

        @JavascriptInterface
        public void clearVoiceprint() {
            VoiceprintStore.clear(MainActivity.this);
            RealtimeSession s = SessionService.current();
            if (s != null) s.clearVoiceprint();
            else publishVoiceprintStatus();
        }

        @JavascriptInterface
        public void enableCamera() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (SessionService.current() == null) {
                        publishWarning("video", "先开始对话，再打开摄像头");
                        return;
                    }
                    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        pendingCameraEnable = true;
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                        return;
                    }
                    SessionService.startCameraCapture();
                }
            });
        }

        @JavascriptInterface
        public void enableScreen() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (SessionService.current() == null) {
                        publishWarning("video", "先开始对话，再共享屏幕");
                        return;
                    }
                    try {
                        MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                        startActivityForResult(mpm.createScreenCaptureIntent(), REQ_SCREEN);
                    } catch (Exception e) {
                        publishWarning("video", "无法发起屏幕共享：" + e.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public void disableVideo() {
            RealtimeSession s = SessionService.current();
            if (s != null) s.stopVideo();
        }

        @JavascriptInterface
        public void startPcVideo() {
            RealtimeSession s = SessionService.current();
            if (s != null) s.restartPcVideo();
        }

        @JavascriptInterface
        public void setOutputConfig(final double volumeDb, final double speed, final int deliveryLeadMs) {
            RealtimeSession s = SessionService.current();
            if (s != null) s.setOutputConfig(volumeDb, speed, deliveryLeadMs);
        }

        @JavascriptInterface
        public void setVideoConfig(final String json) {
            try {
                JSONObject c = new JSONObject(json == null ? "{}" : json);
                RealtimeSession s = SessionService.current();
                if (s != null) {
                    s.setVideoSettings(c.optInt("videoFps", 15), c.optInt("videoBitrateKbps", 800),
                            c.optInt("videoKeyframeMs", 5000), c.optInt("videoMaxLongSide", 960),
                            c.optString("videoCameraFacing", "back"), c.optString("videoFocus", "auto"),
                            c.optInt("videoExtractSide", 512), c.optDouble("videoJpegQuality", 0.75),
                            c.optInt("videoIntervalMs", 1000));
                }
            } catch (Exception e) {
                Log.w(TAG, "setVideoConfig failed: " + e);
            }
        }

        @JavascriptInterface
        public void openExternal(final String url) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        String u = (url == null || url.isEmpty()) ? "https://platform.moss.cn/" : url;
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u)));
                    } catch (Exception e) {
                        publishWarning("link", "打开链接失败：" + e.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public String listSessions() {
            return SessionStore.list(MainActivity.this).toString();
        }

        @JavascriptInterface
        public String readSession(final String id) {
            return SessionStore.read(MainActivity.this, id);
        }

        @JavascriptInterface
        public boolean deleteSession(final String id) {
            return SessionStore.delete(MainActivity.this, id);
        }

        @JavascriptInterface
        public String loadMemories() {
            return MemoryStore.read(MainActivity.this);
        }

        @JavascriptInterface
        public void saveMemories(final String json) {
            MemoryStore.write(MainActivity.this, json);
        }

        @JavascriptInterface
        public String permissionStatus() {
            return permissionStatusJson();
        }

        @JavascriptInterface
        public void requestLocationPermission() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (hasLocationPermission()) {
                        publishPermissionStatus();
                        return;
                    }
                    try {
                        requestPermissions(new String[]{
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION
                        }, REQ_LOCATION);
                    } catch (Exception e) {
                        publishPermissionStatus();
                    }
                }
            });
        }

        @JavascriptInterface
        public void getLocation(final boolean highAccuracy, final String reqId) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (!hasLocationPermission()) {
                        pendingLocationPermission = true;
                        pendingLocationReqId = reqId;
                        pendingLocationHigh = highAccuracy;
                        try {
                            requestPermissions(new String[]{
                                    Manifest.permission.ACCESS_FINE_LOCATION,
                                    Manifest.permission.ACCESS_COARSE_LOCATION
                            }, REQ_LOCATION);
                        } catch (Exception e) {
                            pendingLocationPermission = false;
                            pendingLocationReqId = null;
                            publishLocationError(reqId, "PERMISSION_REQUEST_FAILED");
                        }
                        return;
                    }
                    startLocationRequest(reqId, highAccuracy);
                }
            });
        }

        @JavascriptInterface
        public String accessibilityStatus() {
            try {
                JSONObject o = new JSONObject();
                o.put("ready", PhoneAccessibilityService.isReady());
                o.put("configured", PhoneAccessibilityService.isEnabledInSettings(MainActivity.this));
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void openAccessibilitySettings() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Exception e) {
                        try {
                            startActivity(new Intent(Settings.ACTION_SETTINGS));
                        } catch (Exception ignored) {
                            publishWarning("accessibility", "打开系统无障碍设置失败：" + e.getMessage());
                        }
                    }
                }
            });
        }

        @JavascriptInterface
        public String phoneOpenAndClick(String appQuery, String textQuery, int index) {
            try {
                JSONObject out = new JSONObject();
                if (!PhoneAccessibilityService.isReady()) {
                    out.put("ok", false);
                    out.put("error", "ACCESSIBILITY_DISABLED");
                    return out.toString();
                }
                String app = appQuery == null ? "" : appQuery.trim();
                String text = textQuery == null ? "" : textQuery.trim();
                if (text.isEmpty()) {
                    out.put("ok", false);
                    out.put("error", "EMPTY_TEXT");
                    return out.toString();
                }
                if (!app.isEmpty()) {
                    final java.util.List<ResolveInfo> list = findLaunchableApps(app);
                    if (list.isEmpty()) {
                        out.put("ok", false);
                        out.put("error", "APP_NOT_FOUND");
                        out.put("app", app);
                        return out.toString();
                    }
                    ResolveInfo pick = list.get(0);
                    for (ResolveInfo ri : list) {
                        String label = String.valueOf(ri.loadLabel(getPackageManager()));
                        if (label.equalsIgnoreCase(app) || ri.activityInfo.packageName.equalsIgnoreCase(app)) {
                            pick = ri;
                            break;
                        }
                    }
                    final String label = String.valueOf(pick.loadLabel(getPackageManager()));
                    final String pkg = pick.activityInfo.packageName;
                    PackageManager pm = getPackageManager();
                    Intent launch = pm.getLaunchIntentForPackage(pkg);
                    if (launch == null) {
                        launch = new Intent(Intent.ACTION_MAIN);
                        launch.addCategory(Intent.CATEGORY_LAUNCHER);
                        launch.setClassName(pkg, pick.activityInfo.name);
                    }
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    final Intent launchFinal = launch;
                    final java.util.concurrent.CountDownLatch launched = new java.util.concurrent.CountDownLatch(1);
                    final boolean[] startOk = {true};
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                startActivity(launchFinal);
                            } catch (Exception e) {
                                startOk[0] = false;
                            } finally {
                                launched.countDown();
                            }
                        }
                    });
                    launched.await(2, java.util.concurrent.TimeUnit.SECONDS);
                    if (!startOk[0]) {
                        out.put("ok", false);
                        out.put("error", "START_APP_FAILED");
                        out.put("package", pkg);
                        return out.toString();
                    }
                    out.put("opened", new JSONObject().put("label", label).put("package", pkg));
                    // 等目标 App 成为当前窗口，再留一点渲染时间
                    boolean appeared = false;
                    for (int i = 0; i < 14; i++) {
                        Thread.sleep(250);
                        String cur = PhoneAccessibilityService.currentPackage();
                        if (pkg.equals(cur)) {
                            appeared = true;
                            break;
                        }
                    }
                    Thread.sleep(appeared ? 700 : 1000);
                }
                // 等目标文字真正出现在当前界面，避免加载动画/布局切换时盲点误触
                boolean present = false;
                for (int i = 0; i < 12; i++) {
                    if (PhoneAccessibilityService.hasText(text)) {
                        present = true;
                        break;
                    }
                    Thread.sleep(300);
                }
                // 有些 App 会恢复上次所在的子文件夹/二级页：目标不在当前页时尝试点“向上导航/返回”回上级再找
                if (!present) {
                    String[] upLabels = {"向上导航", "返回", "Navigate up"};
                    for (int up = 0; up < 2 && !present; up++) {
                        boolean wentUp = false;
                        for (String upLabel : upLabels) {
                            String r = PhoneAccessibilityService.clickText(upLabel, 0);
                            if (r != null && r.contains("\"ok\":true")) {
                                wentUp = true;
                                break;
                            }
                        }
                        if (!wentUp) break;
                        Thread.sleep(500);
                        for (int i = 0; i < 8; i++) {
                            if (PhoneAccessibilityService.hasText(text)) {
                                present = true;
                                break;
                            }
                            Thread.sleep(300);
                        }
                    }
                }
                String clickJson = "{\"ok\":false,\"error\":\"TEXT_NOT_FOUND\"}";
                if (present) {
                    Thread.sleep(350);
                    clickJson = PhoneAccessibilityService.clickText(text, index);
                    for (int retry = 0; retry < 2 && clickJson.contains("TEXT_NOT_FOUND"); retry++) {
                        Thread.sleep(450);
                        if (PhoneAccessibilityService.hasText(text)) {
                            clickJson = PhoneAccessibilityService.clickText(text, index);
                        }
                    }
                }
                JSONObject click = new JSONObject(clickJson);
                out.put("click", click);
                out.put("ok", click.optBoolean("ok", false));
                if (!out.optBoolean("ok")) out.put("error", click.optString("error", "TEXT_NOT_FOUND"));
                Thread.sleep(550);
                try {
                    String snap = PhoneAccessibilityService.snapshot(50);
                    JSONObject sj = new JSONObject(snap);
                    out.put("ui", new JSONObject()
                            .put("package", sj.optString("package", ""))
                            .put("count", sj.optInt("count", 0))
                            .put("elements", sj.optJSONArray("elements") == null ? new JSONArray() : sj.optJSONArray("elements")));
                } catch (Exception ignored) {
                }
                return out.toString();
            } catch (Exception e) {
                try {
                    return new JSONObject().put("ok", false).put("error", String.valueOf(e.getMessage())).toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"INTERNAL\"}";
                }
            }
        }

        private JSONObject flowError(String code) {
            try {
                return new JSONObject().put("ok", false).put("error", code == null ? "ERROR" : code);
            } catch (Exception e) {
                return new JSONObject();
            }
        }

        private JSONArray parseFlowPlan(String plan) throws Exception {
            if (plan == null || plan.trim().isEmpty()) throw new IllegalArgumentException("EMPTY_PLAN");
            if (plan.length() > 16384) throw new IllegalArgumentException("PLAN_TOO_LONG");
            String[] lines = plan.split("\\r?\\n");
            JSONArray steps = new JSONArray();
            for (int i = 0; i < lines.length; i++) {
                String line = lines[i].trim();
                if (line.isEmpty() || line.startsWith("#")) continue;
                if (steps.length() >= 32) throw new IllegalArgumentException("TOO_MANY_STEPS");
                String op;
                String rest = "";
                int sp = line.indexOf(' ');
                if (sp < 0) op = line.toLowerCase(java.util.Locale.ROOT);
                else {
                    op = line.substring(0, sp).toLowerCase(java.util.Locale.ROOT);
                    rest = line.substring(sp + 1).trim();
                }
                JSONObject s = new JSONObject();
                s.put("op", op);
                s.put("line", i + 1);
                if ("done".equals(op) || "back".equals(op) || "home".equals(op)) {
                    // no args
                } else if ("snapshot".equals(op)) {
                    int max = 50;
                    if (!rest.isEmpty()) {
                        try { max = Integer.parseInt(rest); } catch (Exception e) { throw new IllegalArgumentException("BAD_SNAPSHOT_LINE_" + (i + 1)); }
                    }
                    s.put("max", Math.max(10, Math.min(80, max)));
                } else if ("wait".equals(op)) {
                    int ms;
                    try { ms = Integer.parseInt(rest); } catch (Exception e) { throw new IllegalArgumentException("BAD_WAIT_LINE_" + (i + 1)); }
                    s.put("ms", Math.max(0, Math.min(5000, ms)));
                } else if ("scroll".equals(op)) {
                    String dir = rest.toLowerCase(java.util.Locale.ROOT);
                    if (!"up".equals(dir) && !"down".equals(dir)) throw new IllegalArgumentException("BAD_SCROLL_LINE_" + (i + 1));
                    s.put("direction", dir);
                } else if ("open".equals(op) || "click".equals(op)) {
                    if (rest.isEmpty()) throw new IllegalArgumentException("EMPTY_ARG_LINE_" + (i + 1));
                    s.put("text", rest);
                } else if ("type".equals(op)) {
                    s.put("text", rest);
                } else if ("tap".equals(op)) {
                    String[] parts = rest.split("\\s+");
                    if (parts.length != 2) throw new IllegalArgumentException("BAD_TAP_LINE_" + (i + 1));
                    try {
                        s.put("x", Double.parseDouble(parts[0]));
                        s.put("y", Double.parseDouble(parts[1]));
                    } catch (Exception e) {
                        throw new IllegalArgumentException("BAD_TAP_LINE_" + (i + 1));
                    }
                } else if ("expect".equals(op)) {
                    if (rest.isEmpty()) throw new IllegalArgumentException("EMPTY_EXPECT_LINE_" + (i + 1));
                    s.put("text", rest);
                } else {
                    throw new IllegalArgumentException("UNKNOWN_OP_LINE_" + (i + 1) + ":" + op);
                }
                steps.put(s);
            }
            if (steps.length() == 0) throw new IllegalArgumentException("EMPTY_PLAN");
            return steps;
        }

        private JSONObject flowOpenApp(String appQuery) throws Exception {
            String q = appQuery == null ? "" : appQuery.trim();
            if (q.isEmpty()) return flowError("EMPTY_APP");
            final java.util.List<ResolveInfo> list = findLaunchableApps(q);
            if (list.isEmpty()) {
                JSONObject e = flowError("APP_NOT_FOUND");
                e.put("app", q);
                return e;
            }
            ResolveInfo pick = list.get(0);
            for (ResolveInfo ri : list) {
                String label = String.valueOf(ri.loadLabel(getPackageManager()));
                if (label.equalsIgnoreCase(q) || ri.activityInfo.packageName.equalsIgnoreCase(q)) {
                    pick = ri;
                    break;
                }
            }
            final String label = String.valueOf(pick.loadLabel(getPackageManager()));
            final String pkg = pick.activityInfo.packageName;
            PackageManager pm = getPackageManager();
            Intent launch = pm.getLaunchIntentForPackage(pkg);
            if (launch == null) {
                launch = new Intent(Intent.ACTION_MAIN);
                launch.addCategory(Intent.CATEGORY_LAUNCHER);
                launch.setClassName(pkg, pick.activityInfo.name);
            }
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            final Intent launchFinal = launch;
            final java.util.concurrent.CountDownLatch launched = new java.util.concurrent.CountDownLatch(1);
            final boolean[] startOk = {true};
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        startActivity(launchFinal);
                    } catch (Exception e) {
                        startOk[0] = false;
                    } finally {
                        launched.countDown();
                    }
                }
            });
            launched.await(2, java.util.concurrent.TimeUnit.SECONDS);
            if (!startOk[0]) {
                JSONObject r = flowError("START_APP_FAILED");
                r.put("package", pkg);
                return r;
            }
            boolean appeared = false;
            for (int i = 0; i < 16; i++) {
                Thread.sleep(250);
                if (pkg.equals(PhoneAccessibilityService.currentPackage())) {
                    appeared = true;
                    break;
                }
            }
            Thread.sleep(appeared ? 700 : 1000);
            JSONObject r = new JSONObject();
            r.put("ok", true);
            r.put("label", label);
            r.put("package", pkg);
            return r;
        }

        private boolean flowWaitText(String text, long timeoutMs) throws Exception {
            long deadline = System.currentTimeMillis() + timeoutMs;
            while (System.currentTimeMillis() < deadline) {
                if (PhoneAccessibilityService.hasText(text)) return true;
                Thread.sleep(250);
            }
            return PhoneAccessibilityService.hasText(text);
        }

        private JSONObject flowClick(String text) throws Exception {
            if (text == null || text.trim().isEmpty()) return flowError("EMPTY_TEXT");
            boolean present = flowWaitText(text, 5000);
            if (!present) {
                String[] upLabels = {"向上导航", "返回", "Navigate up"};
                for (int up = 0; up < 2 && !present; up++) {
                    boolean went = false;
                    for (String upLabel : upLabels) {
                        String r = PhoneAccessibilityService.clickText(upLabel, 0);
                        if (r != null && r.contains("\"ok\":true")) {
                            went = true;
                            break;
                        }
                    }
                    if (!went) break;
                    Thread.sleep(500);
                    present = flowWaitText(text, 3000);
                }
            }
            if (!present) return flowError("TEXT_NOT_FOUND");
            Thread.sleep(350);
            String clickJson = PhoneAccessibilityService.clickText(text, 0);
            for (int retry = 0; retry < 2 && clickJson.contains("TEXT_NOT_FOUND"); retry++) {
                Thread.sleep(450);
                if (PhoneAccessibilityService.hasText(text)) {
                    clickJson = PhoneAccessibilityService.clickText(text, 0);
                }
            }
            JSONObject click = new JSONObject(clickJson);
            Thread.sleep(click.optBoolean("ok", false) ? 450 : 200);
            return click;
        }

        @JavascriptInterface
        public String phoneFlow(String plan) {
            JSONObject out = new JSONObject();
            try {
                if (!PhoneAccessibilityService.isReady()) return flowError("ACCESSIBILITY_DISABLED").toString();
                JSONArray steps = parseFlowPlan(plan);
                JSONArray trace = new JSONArray();
                JSONObject finalUi = null;
                boolean done = false;
                boolean failed = false;
                for (int i = 0; i < steps.length(); i++) {
                    JSONObject step = steps.optJSONObject(i);
                    if (step == null) continue;
                    String op = step.optString("op", "");
                    JSONObject r = new JSONObject();
                    r.put("op", op);
                    r.put("line", step.optInt("line", 0));
                    try {
                        if ("done".equals(op)) {
                            r.put("ok", true);
                            trace.put(r);
                            done = true;
                        } else if ("open".equals(op)) {
                            JSONObject o = flowOpenApp(step.optString("text", ""));
                            r.put("ok", o.optBoolean("ok", false));
                            if (o.has("error")) r.put("error", o.optString("error", "OPEN_FAILED"));
                            if (o.has("app")) r.put("app", o.optString("app", ""));
                            if (o.has("label")) r.put("label", o.optString("label", ""));
                            if (o.has("package")) r.put("package", o.optString("package", ""));
                        } else if ("click".equals(op)) {
                            JSONObject c = flowClick(step.optString("text", ""));
                            r = c;
                            r.put("op", "click");
                            r.put("line", step.optInt("line", 0));
                        } else if ("tap".equals(op)) {
                            JSONObject t = new JSONObject(PhoneAccessibilityService.tap(step.optDouble("x", 0), step.optDouble("y", 0)));
                            r.put("ok", t.optBoolean("ok", false));
                            if (t.has("error")) r.put("error", t.optString("error", ""));
                            Thread.sleep(350);
                        } else if ("type".equals(op)) {
                            JSONObject t = new JSONObject(PhoneAccessibilityService.typeText(step.optString("text", "")));
                            r.put("ok", t.optBoolean("ok", false));
                            if (t.has("error")) r.put("error", t.optString("error", ""));
                            Thread.sleep(200);
                        } else if ("scroll".equals(op)) {
                            JSONObject t = new JSONObject(PhoneAccessibilityService.scroll(step.optString("direction", "down")));
                            r.put("ok", t.optBoolean("ok", false));
                            if (t.has("error")) r.put("error", t.optString("error", ""));
                            Thread.sleep(250);
                        } else if ("back".equals(op) || "home".equals(op)) {
                            JSONObject t = new JSONObject(PhoneAccessibilityService.globalAction(op));
                            r.put("ok", t.optBoolean("ok", false));
                            if (t.has("error")) r.put("error", t.optString("error", ""));
                            Thread.sleep(500);
                        } else if ("wait".equals(op)) {
                            Thread.sleep(step.optInt("ms", 0));
                            r.put("ok", true);
                        } else if ("expect".equals(op)) {
                            boolean ok = flowWaitText(step.optString("text", ""), 5000);
                            r.put("ok", ok);
                            if (!ok) r.put("error", "EXPECT_TIMEOUT");
                        } else if ("snapshot".equals(op)) {
                            JSONObject ui = new JSONObject(PhoneAccessibilityService.snapshot(step.optInt("max", 50)));
                            r.put("ok", ui.optBoolean("ok", false));
                            if (r.optBoolean("ok", false)) {
                                r.put("count", ui.optInt("count", 0));
                                r.put("package", ui.optString("package", ""));
                                finalUi = ui;
                            } else {
                                r.put("error", ui.optString("error", "SNAPSHOT_FAILED"));
                            }
                        } else {
                            r.put("ok", false);
                            r.put("error", "UNKNOWN_OP");
                        }
                    } catch (Exception e) {
                        r.put("ok", false);
                        r.put("error", String.valueOf(e.getMessage()));
                    }
                    if (!done) trace.put(r);
                    if (!r.optBoolean("ok", false)) {
                        failed = true;
                        break;
                    }
                    if (done) break;
                }
                if (finalUi == null) {
                    try {
                        finalUi = new JSONObject(PhoneAccessibilityService.snapshot(50));
                    } catch (Exception ignored) {
                    }
                }
                out.put("ok", !failed);
                out.put("status", failed ? "failed" : (done ? "done" : "completed"));
                out.put("steps", trace);
                if (finalUi != null) out.put("ui", finalUi);
                if (failed) {
                    JSONObject last = trace.length() > 0 ? trace.optJSONObject(trace.length() - 1) : null;
                    out.put("error", last != null ? last.optString("error", "STEP_FAILED") : "STEP_FAILED");
                }
                return out.toString();
            } catch (Exception e) {
                try {
                    return new JSONObject().put("ok", false).put("error", String.valueOf(e.getMessage())).toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"INTERNAL\"}";
                }
            }
        }

        @JavascriptInterface
        public String phoneUiSnapshot(final int max) {
            return PhoneAccessibilityService.snapshot(max);
        }

        @JavascriptInterface
        public String phoneTap(final double x, final double y) {
            return PhoneAccessibilityService.tap(x, y);
        }

        @JavascriptInterface
        public String phoneClickText(final String text, final int index) {
            return PhoneAccessibilityService.clickText(text, index);
        }

        @JavascriptInterface
        public String phoneTypeText(final String text) {
            return PhoneAccessibilityService.typeText(text);
        }

        @JavascriptInterface
        public String phoneScroll(final String direction) {
            return PhoneAccessibilityService.scroll(direction);
        }

        @JavascriptInterface
        public String phoneBack() {
            return PhoneAccessibilityService.globalAction("back");
        }

        @JavascriptInterface
        public String phoneHome() {
            return PhoneAccessibilityService.globalAction("home");
        }

        @JavascriptInterface
        public String listApps(final String query) {
            try {
                return listLaunchableApps(query).toString();
            } catch (Exception e) {
                return "[]";
            }
        }

        @JavascriptInterface
        public void openApp(final String query, final String reqId) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        String q = query == null ? "" : query.trim();
                        java.util.List<ResolveInfo> list = findLaunchableApps(q);
                        if (list.isEmpty()) {
                            publishAppResult(reqId, false, "", "", "APP_NOT_FOUND");
                            return;
                        }
                        ResolveInfo pick = list.get(0);
                        String want = q.toLowerCase(java.util.Locale.ROOT);
                        for (ResolveInfo ri : list) {
                            String label = String.valueOf(ri.loadLabel(getPackageManager()));
                            String pkg = ri.activityInfo.packageName;
                            if (label.equalsIgnoreCase(q) || pkg.equalsIgnoreCase(q)) {
                                pick = ri;
                                break;
                            }
                        }
                        String label = String.valueOf(pick.loadLabel(getPackageManager()));
                        String pkg = pick.activityInfo.packageName;
                        PackageManager pm = getPackageManager();
                        Intent launch = pm.getLaunchIntentForPackage(pkg);
                        if (launch == null) {
                            launch = new Intent(Intent.ACTION_MAIN);
                            launch.addCategory(Intent.CATEGORY_LAUNCHER);
                            launch.setClassName(pkg, pick.activityInfo.name);
                        }
                        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        final Intent launchFinal = launch;
                        // 先把成功回执送达当前在前台的 WebView，再拉起目标 App（否则本应用退后台，事件会排队到超时）
                        publishAppResult(reqId, true, label, pkg, "");
                        ui.postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    startActivity(launchFinal);
                                } catch (Exception e) {
                                    publishWarning("app", "打开应用失败：" + e.getMessage());
                                }
                            }
                        }, 250);
                    } catch (Exception e) {
                        publishAppResult(reqId, false, "", "", String.valueOf(e.getMessage()));
                    }
                }
            });
        }

        @JavascriptInterface
        public void openUri(final String uri, final String reqId) {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        String u = uri == null ? "" : uri.trim();
                        if (u.isEmpty()) throw new IllegalArgumentException("空链接");
                        Intent it = new Intent(Intent.ACTION_VIEW, Uri.parse(u));
                        it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(it);
                        publishUriResult(reqId, true, "");
                    } catch (Exception e) {
                        publishUriResult(reqId, false, String.valueOf(e.getMessage()));
                    }
                }
            });
        }

        @JavascriptInterface
        public void log(String msg) {
            Log.d(TAG + "/js", msg);
        }
    }

    /** 调试：用包内 TTS 样本验证 ONNX 声纹模型在真机上能跑、结果与桌面一致。 */
    private void runVoiceprintSelfTest() {
        try {
            long t0 = System.currentTimeMillis();
            VoiceprintModel model = VoiceprintModel.get(this);
            if (model == null) {
                Log.e(TAG, "vptest model null");
                return;
            }
            long loadMs = System.currentTimeMillis() - t0;
            short[] h1 = readPcmWav("vptest/h1.wav");
            short[] h2 = readPcmWav("vptest/h2.wav");
            short[] z1 = readPcmWav("vptest/z1.wav");
            long t1 = System.currentTimeMillis();
            float[] e1 = model.embed(h1, h1.length);
            long inferMs = System.currentTimeMillis() - t1;
            float[] e2 = model.embed(h2, h2.length);
            float[] e3 = model.embed(z1, z1.length);
            float same = VoiceprintModel.cosine(e1, e2);
            float diff = VoiceprintModel.cosine(e1, e3);
            Log.i(TAG, "vptest loadMs=" + loadMs + " inferMs=" + inferMs
                    + " sameSpeaker=" + String.format(java.util.Locale.US, "%.3f", same)
                    + " otherSpeaker=" + String.format(java.util.Locale.US, "%.3f", diff)
                    + " dims=" + (e1 == null ? 0 : e1.length));
        } catch (Throwable t) {
            Log.e(TAG, "vptest failed", t);
        }
    }

    /** 调试：把 h1 当本人模板，实时喂 h2（本人另一句）与 z1（别人），看门控接受/拒绝。 */
    private void runVoiceprintFilterTest() {
        try {
            VoiceprintModel model = VoiceprintModel.get(this);
            if (model == null) {
                Log.e(TAG, "vpfilter model null");
                return;
            }
            short[] h1 = readPcmWav("vptest/h1.wav");
            short[] h2 = readPcmWav("vptest/h2.wav");
            short[] z1 = readPcmWav("vptest/z1.wav");
            float[] tpl = model.embed(h1, h1.length);
            if (tpl == null) {
                Log.e(TAG, "vpfilter template null");
                return;
            }
            VoiceprintStore.Profile testProfile = new VoiceprintStore.Profile();
            testProfile.id = "test-profile";
            testProfile.name = "本人";
            testProfile.template = tpl;
            testProfile.enabled = true;
            testProfile.createdAt = System.currentTimeMillis();
            testProfile.updatedAt = testProfile.createdAt;
            java.util.List<VoiceprintStore.Profile> testProfiles = new java.util.ArrayList<VoiceprintStore.Profile>();
            testProfiles.add(testProfile);
            VoiceprintFilter f = new VoiceprintFilter(model, testProfiles, true, "normal",
                    new VoiceprintFilter.Observer() {
                        @Override
                        public void onDecision(String id, String name, float sim, boolean matched) {
                            // 自测回调，不参与界面
                        }
                    });
            short[] frame = new short[VoiceprintFilter.FRAME_SAMPLES];
            short[] out = new short[VoiceprintFilter.FRAME_SAMPLES];

            long ownOut = 0, ownTotal = 0, otherOut = 0, otherTotal = 0;
            for (int off = 0; off + 320 <= h2.length; off += 320) {
                System.arraycopy(h2, off, frame, 0, 320);
                f.process(frame, out);
                ownTotal++;
                if (nonZero(out)) ownOut++;
                Thread.sleep(20);
            }
            for (int i = 0; i < 40; i++) {
                java.util.Arrays.fill(frame, (short) 0);
                f.process(frame, out);
                Thread.sleep(20);
            }
            for (int off = 0; off + 320 <= z1.length; off += 320) {
                System.arraycopy(z1, off, frame, 0, 320);
                f.process(frame, out);
                otherTotal++;
                if (nonZero(out)) otherOut++;
                Thread.sleep(20);
            }
            f.shutdown();
            Log.i(TAG, "vpfilter ownPass=" + ownOut + "/" + ownTotal
                    + " otherPass=" + otherOut + "/" + otherTotal);
        } catch (Throwable t) {
            Log.e(TAG, "vpfilter failed", t);
        }
    }

    private static boolean nonZero(short[] x) {
        for (short v : x) if (v != 0) return true;
        return false;
    }

    private short[] readPcmWav(String assetName) throws Exception {
        byte[] all = VoiceprintModel.readAsset(getAssets(), assetName);
        int pos = 12;
        int dataLen = 0;
        while (pos + 8 <= all.length) {
            String id = new String(all, pos, 4, "US-ASCII");
            int size = (all[pos + 4] & 0xFF) | ((all[pos + 5] & 0xFF) << 8)
                    | ((all[pos + 6] & 0xFF) << 16) | ((all[pos + 7] & 0xFF) << 24);
            if ("data".equals(id)) {
                dataLen = size;
                pos += 8;
                break;
            }
            pos += 8 + size;
        }
        if (dataLen <= 0) throw new IllegalStateException("no data chunk in " + assetName);
        short[] pcm = new short[dataLen / 2];
        for (int i = 0; i < pcm.length; i++) {
            pcm[i] = (short) ((all[pos + i * 2] & 0xFF) | (all[pos + i * 2 + 1] << 8));
        }
        return pcm;
    }

    private void publishVoiceprintStatus() {
        try {
            JSONObject o = VoiceprintStore.statusJson(this);
            o.put("type", "voiceprint");
            o.put("enrolling", false);
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    private void publishWarning(String code, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "warning");
            o.put("code", code);
            o.put("message", message);
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private int permissionState(String permission, int requestCode) {
        int s = checkSelfPermission(permission);
        if (s == PackageManager.PERMISSION_GRANTED) return 1;
        try {
            if (shouldShowRequestPermissionRationale(permission)) return 2;
        } catch (Exception ignored) {
        }
        return 0;
    }

    private JSONObject permissionStatusObject() {
        JSONObject o = new JSONObject();
        try {
            int fine = permissionState(Manifest.permission.ACCESS_FINE_LOCATION, REQ_LOCATION);
            int coarse = permissionState(Manifest.permission.ACCESS_COARSE_LOCATION, REQ_LOCATION);
            int loc = (fine == 1 || coarse == 1) ? 1 : (fine == 2 || coarse == 2 ? 2 : 0);
            o.put("location", loc);
            o.put("fineLocation", fine);
            o.put("coarseLocation", coarse);
            o.put("microphone", checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED ? 1 : 0);
            o.put("camera", checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ? 1 : 0);
            o.put("notifications", Build.VERSION.SDK_INT >= 33
                    ? (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED ? 1 : 0)
                    : 1);
            o.put("accessibility", PhoneAccessibilityService.isReady() ? 1
                    : (PhoneAccessibilityService.isEnabledInSettings(this) ? 2 : 0));
        } catch (Exception ignored) {
        }
        return o;
    }

    private String permissionStatusJson() {
        return permissionStatusObject().toString();
    }

    private void publishPermissionStatus() {
        try {
            JSONObject o = permissionStatusObject();
            o.put("type", "permission");
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    private void publishUriResult(String reqId, boolean ok, String error) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "uriResult");
            o.put("id", reqId == null ? "" : reqId);
            o.put("ok", ok);
            if (error != null && !error.isEmpty()) o.put("error", error);
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    private java.util.List<ResolveInfo> findLaunchableApps(String query) {
        PackageManager pm = getPackageManager();
        Intent intent = new Intent(Intent.ACTION_MAIN);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        java.util.List<ResolveInfo> raw = pm.queryIntentActivities(intent, 0);
        String q = query == null ? "" : query.trim().toLowerCase(java.util.Locale.ROOT);
        java.util.List<ResolveInfo> exact = new ArrayList<ResolveInfo>();
        java.util.List<ResolveInfo> partial = new ArrayList<ResolveInfo>();
        java.util.Set<String> seen = new java.util.HashSet<String>();
        for (ResolveInfo ri : raw) {
            try {
                if (ri.activityInfo == null) continue;
                String pkg = ri.activityInfo.packageName;
                if (!seen.add(pkg)) continue;
                String label = String.valueOf(ri.loadLabel(pm));
                if (q.isEmpty()
                        || label.toLowerCase(java.util.Locale.ROOT).equals(q)
                        || pkg.toLowerCase(java.util.Locale.ROOT).equals(q)) {
                    exact.add(ri);
                } else if (label.toLowerCase(java.util.Locale.ROOT).contains(q)
                        || pkg.toLowerCase(java.util.Locale.ROOT).contains(q)) {
                    partial.add(ri);
                }
            } catch (Exception ignored) {
            }
        }
        exact.addAll(partial);
        return exact;
    }

    private JSONArray listLaunchableApps(String query) {
        JSONArray arr = new JSONArray();
        try {
            java.util.List<ResolveInfo> list = findLaunchableApps(query);
            PackageManager pm = getPackageManager();
            for (int i = 0; i < list.size() && i < 30; i++) {
                ResolveInfo ri = list.get(i);
                JSONObject o = new JSONObject();
                o.put("label", String.valueOf(ri.loadLabel(pm)));
                o.put("package", ri.activityInfo.packageName);
                arr.put(o);
            }
        } catch (Exception ignored) {
        }
        return arr;
    }

    private void publishAppResult(String reqId, boolean ok, String label, String pkg, String error) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "appResult");
            o.put("id", reqId == null ? "" : reqId);
            o.put("ok", ok);
            o.put("label", label == null ? "" : label);
            o.put("package", pkg == null ? "" : pkg);
            if (error != null && !error.isEmpty()) o.put("error", error);
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    private void publishLocationError(String reqId, String error) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "location");
            o.put("id", reqId == null ? "" : reqId);
            o.put("ok", false);
            o.put("error", error == null ? "LOCATION_FAILED" : error);
            o.put("ts", System.currentTimeMillis());
            SessionBus.publish(o);
        } catch (Exception ignored) {
        }
    }

    private void publishLocationResult(String reqId, Location loc) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "location");
            o.put("id", reqId == null ? "" : reqId);
            o.put("ok", true);
            o.put("latitude", loc.getLatitude());
            o.put("longitude", loc.getLongitude());
            o.put("accuracy", loc.hasAccuracy() ? (double) loc.getAccuracy() : 0.0);
            o.put("provider", loc.getProvider() == null ? "" : loc.getProvider());
            o.put("time", loc.getTime());
            o.put("ts", System.currentTimeMillis());
            SessionBus.publish(o);
            Log.i(TAG, "location ok provider=" + loc.getProvider() + " acc=" + loc.getAccuracy());
        } catch (Exception ignored) {
        }
    }

    private void cancelActiveLocation() {
        if (locationTimeout != null) {
            ui.removeCallbacks(locationTimeout);
            locationTimeout = null;
        }
        if (activeLocationListener != null) {
            try {
                if (locationManager != null) locationManager.removeUpdates(activeLocationListener);
            } catch (Exception ignored) {
            }
            activeLocationListener = null;
        }
        activeLocationReqId = null;
    }

    private void startLocationRequest(final String reqId, final boolean highAccuracy) {
        cancelActiveLocation();
        if (!hasLocationPermission()) {
            publishLocationError(reqId, "PERMISSION_DENIED");
            return;
        }
        if (locationManager == null) {
            locationManager = (LocationManager) getSystemService(LOCATION_SERVICE);
        }
        if (locationManager == null) {
            publishLocationError(reqId, "LOCATION_SERVICE_UNAVAILABLE");
            return;
        }
        Location best = null;
        try {
            for (String p : locationManager.getProviders(true)) {
                if (!"gps".equals(p) && !"network".equals(p) && !"passive".equals(p)) continue;
                Location loc = locationManager.getLastKnownLocation(p);
                if (loc != null && (best == null || loc.getTime() > best.getTime())) best = loc;
            }
        } catch (Exception ignored) {
        }
        if (best != null && System.currentTimeMillis() - best.getTime() <= 120000) {
            publishLocationResult(reqId, best);
            return;
        }
        final java.util.List<String> providers = new ArrayList<String>();
        try {
            boolean gpsOn = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
            boolean netOn = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
            if (highAccuracy && gpsOn) providers.add(LocationManager.GPS_PROVIDER);
            if (netOn) providers.add(LocationManager.NETWORK_PROVIDER);
            if (!highAccuracy && gpsOn && providers.isEmpty()) providers.add(LocationManager.GPS_PROVIDER);
        } catch (Exception ignored) {
        }
        if (providers.isEmpty()) {
            publishLocationError(reqId, "LOCATION_DISABLED");
            return;
        }
        activeLocationReqId = reqId;
        final LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                if (activeLocationListener != this) return;
                cancelActiveLocation();
                publishLocationResult(reqId, location);
            }

            @Override
            public void onStatusChanged(String provider, int status, Bundle extras) {
            }

            @Override
            public void onProviderEnabled(String provider) {
            }

            @Override
            public void onProviderDisabled(String provider) {
            }
        };
        activeLocationListener = listener;
        try {
            for (String p : providers) {
                locationManager.requestLocationUpdates(p, 0L, 0f, listener, Looper.getMainLooper());
            }
        } catch (Exception e) {
            cancelActiveLocation();
            publishLocationError(reqId, "LOCATION_REQUEST_FAILED: " + e.getMessage());
            return;
        }
        locationTimeout = new Runnable() {
            @Override
            public void run() {
                if (activeLocationListener == listener) {
                    cancelActiveLocation();
                    publishLocationError(reqId, "TIMEOUT");
                }
            }
        };
        ui.postDelayed(locationTimeout, 12000);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_SCREEN) {
            if (resultCode == RESULT_OK && data != null) {
                SessionService.startScreenCapture(resultCode, data);
            } else {
                publishWarning("video", "已取消屏幕共享");
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_MIC) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (!granted) {
                pendingStartConfig = null;
                autostartAfterPerm = false;
                return;
            }
            if (pendingStartConfig != null) {
                SessionService.startCall(this, pendingStartConfig);
                pendingStartConfig = null;
            } else if (autostartAfterPerm) {
                autostartAfterPerm = false;
                web.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        web.evaluateJavascript(
                                "document.getElementById('btn-start') && document.getElementById('btn-start').click();", null);
                    }
                }, 800);
            }
        }
        if (requestCode == REQ_CAMERA) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            boolean wanted = pendingCameraEnable;
            pendingCameraEnable = false;
            if (wanted) {
                if (granted && SessionService.current() != null) {
                    SessionService.startCameraCapture();
                } else if (!granted) {
                    publishWarning("video", "需要相机权限才能开启摄像头");
                }
            }
        }
        if (requestCode == REQ_LOCATION) {
            boolean granted = hasLocationPermission();
            boolean wanted = pendingLocationPermission;
            String reqId = pendingLocationReqId;
            boolean high = pendingLocationHigh;
            pendingLocationPermission = false;
            pendingLocationReqId = null;
            publishPermissionStatus();
            if (wanted && reqId != null) {
                if (granted) startLocationRequest(reqId, high);
                else publishLocationError(reqId, "PERMISSION_DENIED");
            }
        }
    }

    @Override
    public void onBackPressed() {
        // 返回键退到后台，不结束通话也不销毁界面
        moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        cancelActiveLocation();
        if (sink != null) {
            SessionBus.remove(sink);
            sink = null;
        }
        // 不停止会话：界面销毁（比如系统回收）时前台服务继续通话，回来会重新挂上
        if (web != null) {
            web.loadUrl("about:blank");
            web.destroy();
            web = null;
        }
        if (server != null) server.stop();
        super.onDestroy();
    }
}
