package com.mosslive.app;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Log;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * 手机无障碍服务：给 MOSS 提供读取当前界面、点击文字/坐标、输入、滚动、返回/主页能力。
 * 用户需在系统设置 → 无障碍 中手动开启本服务。
 */
public class PhoneAccessibilityService extends AccessibilityService {
    private static final String TAG = "MLS";
    private static volatile PhoneAccessibilityService instance;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicBoolean gestureBusy = new AtomicBoolean(false);

    private interface Task {
        String run(PhoneAccessibilityService svc);
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        Log.i(TAG, "accessibility service connected");
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // 快照按需读取，不在事件回调里缓存，避免高频界面刷新造成负担
    }

    @Override
    public void onInterrupt() {
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        if (instance == this) instance = null;
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        super.onDestroy();
    }

    static boolean isReady() {
        return instance != null;
    }

    static boolean isEnabledInSettings(Context ctx) {
        try {
            String enabled = Settings.Secure.getString(ctx.getContentResolver(),
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (enabled == null) return false;
            String pkg = ctx.getPackageName();
            String cls = PhoneAccessibilityService.class.getName();
            return enabled.contains(pkg + "/" + cls) || enabled.contains(pkg + "/." + PhoneAccessibilityService.class.getSimpleName());
        } catch (Exception e) {
            return false;
        }
    }

    private static String errorJson(String code) {
        return errorJson(code, null);
    }

    private static String errorJson(String code, JSONObject extra) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", code);
            if (extra != null) {
                java.util.Iterator<String> it = extra.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    o.put(k, extra.get(k));
                }
            }
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"INTERNAL\"}";
        }
    }

    private static String callOnMain(Task task, long timeoutMs) {
        PhoneAccessibilityService svc = instance;
        if (svc == null) return errorJson("ACCESSIBILITY_DISABLED");
        if (Looper.myLooper() == Looper.getMainLooper()) {
            try {
                return task.run(svc);
            } catch (Throwable t) {
                return errorJson("TASK_FAILED");
            }
        }
        final AtomicReference<String> result = new AtomicReference<String>();
        final CountDownLatch latch = new CountDownLatch(1);
        boolean posted = svc.main.post(new Runnable() {
            @Override
            public void run() {
                try {
                    result.set(task.run(svc));
                } catch (Throwable t) {
                    result.set(errorJson("TASK_FAILED"));
                } finally {
                    latch.countDown();
                }
            }
        });
        if (!posted) return errorJson("SERVICE_BUSY");
        try {
            if (!latch.await(timeoutMs, TimeUnit.MILLISECONDS)) return errorJson("TIMEOUT");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return errorJson("INTERRUPTED");
        }
        String r = result.get();
        return r == null ? errorJson("NO_RESULT") : r;
    }

    static boolean hasText(final String query) {
        if (query == null || query.trim().isEmpty()) return false;
        String r = callOnMain(new Task() {
            @Override
            public String run(PhoneAccessibilityService svc) {
                return svc.doHasText(query) ? "1" : "0";
            }
        }, 1800);
        return "1".equals(r);
    }

    static String currentPackage() {
        return callOnMain(new Task() {
            @Override
            public String run(PhoneAccessibilityService svc) {
                try {
                    AccessibilityNodeInfo root = svc.getRootInActiveWindow();
                    return root == null || root.getPackageName() == null ? "" : root.getPackageName().toString();
                } catch (Exception e) {
                    return "";
                }
            }
        }, 1200);
    }

    static String snapshot(final int max) {
        return callOnMain(new Task() {
            @Override
            public String run(PhoneAccessibilityService svc) {
                return svc.buildSnapshot(max);
            }
        }, 2500);
    }

    static String tap(final double dx, final double dy) {
        final PhoneAccessibilityService svc = instance;
        if (svc == null) return errorJson("ACCESSIBILITY_DISABLED");
        final int x = (int) Math.round(dx);
        final int y = (int) Math.round(dy);
        if (x < 0 || y < 0) return errorJson("BAD_COORDINATES");
        if (!svc.gestureBusy.compareAndSet(false, true)) return errorJson("GESTURE_BUSY");
        final AtomicReference<String> result = new AtomicReference<String>();
        final CountDownLatch latch = new CountDownLatch(1);
        svc.main.post(new Runnable() {
            @Override
            public void run() {
                try {
                    Path path = new Path();
                    path.moveTo(x, y);
                    GestureDescription.StrokeDescription stroke =
                            new GestureDescription.StrokeDescription(path, 0L, 80L);
                    GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
                    boolean dispatched = svc.dispatchGesture(gesture, new GestureResultCallback() {
                        @Override
                        public void onCompleted(GestureDescription gd) {
                            svc.gestureBusy.set(false);
                            try {
                                JSONObject o = new JSONObject();
                                o.put("ok", true);
                                o.put("action", "tap");
                                o.put("x", x);
                                o.put("y", y);
                                result.set(o.toString());
                            } catch (Exception e) {
                                result.set(errorJson("INTERNAL"));
                            }
                            latch.countDown();
                        }

                        @Override
                        public void onCancelled(GestureDescription gd) {
                            svc.gestureBusy.set(false);
                            result.set(errorJson("GESTURE_CANCELLED"));
                            latch.countDown();
                        }
                    }, null);
                    if (!dispatched) {
                        svc.gestureBusy.set(false);
                        result.set(errorJson("DISPATCH_FAILED"));
                        latch.countDown();
                    }
                } catch (Throwable t) {
                    svc.gestureBusy.set(false);
                    result.set(errorJson("GESTURE_ERROR"));
                    latch.countDown();
                }
            }
        });
        try {
            if (!latch.await(2500, TimeUnit.MILLISECONDS)) {
                svc.gestureBusy.set(false);
                return errorJson("TIMEOUT");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            svc.gestureBusy.set(false);
            return errorJson("INTERRUPTED");
        }
        String r = result.get();
        return r == null ? errorJson("NO_RESULT") : r;
    }

    static String clickText(final String text, final int index) {
        String first = callOnMain(new Task() {
            @Override
            public String run(PhoneAccessibilityService svc) {
                return svc.doClickText(text, index);
            }
        }, 2500);
        // 有些 App（例如华为备忘录列表卡片）文字节点和父节点都没有 clickable，
        // 但坐标可用：自动退回手势点击该文字中心
        try {
            JSONObject o = new JSONObject(first);
            if (!o.optBoolean("ok") && "NOT_CLICKABLE".equals(o.optString("error")) && o.has("x") && o.has("y")) {
                int x = o.optInt("x");
                int y = o.optInt("y");
                String tapped = tap(x, y);
                JSONObject r = new JSONObject(tapped);
                if (r.optBoolean("ok")) {
                    r.put("action", "click_text_tap");
                    r.put("matched", text == null ? "" : text);
                }
                return r.toString();
            }
        } catch (Exception ignored) {
        }
        return first;
    }

    static String typeText(final String text) {
        return callOnMain(new Task() {
            @Override
            public String run(PhoneAccessibilityService svc) {
                return svc.doTypeText(text);
            }
        }, 2500);
    }

    static String scroll(final String direction) {
        return callOnMain(new Task() {
            @Override
            public String run(PhoneAccessibilityService svc) {
                return svc.doScroll(direction);
            }
        }, 2500);
    }

    static String globalAction(final String action) {
        return callOnMain(new Task() {
            @Override
            public String run(PhoneAccessibilityService svc) {
                int code;
                String name = action == null ? "" : action.trim().toLowerCase(java.util.Locale.ROOT);
                if ("home".equals(name)) code = GLOBAL_ACTION_HOME;
                else if ("back".equals(name)) code = GLOBAL_ACTION_BACK;
                else if ("recents".equals(name)) code = GLOBAL_ACTION_RECENTS;
                else return errorJson("BAD_ACTION");
                boolean ok = svc.performGlobalAction(code);
                try {
                    JSONObject o = new JSONObject();
                    o.put("ok", ok);
                    o.put("action", name);
                    if (!ok) o.put("error", "GLOBAL_ACTION_FAILED");
                    return o.toString();
                } catch (Exception e) {
                    return errorJson("INTERNAL");
                }
            }
        }, 2500);
    }

    private String buildSnapshot(int max) {
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root == null) return errorJson("NO_WINDOW");
            int limit = max <= 0 ? 80 : Math.max(1, Math.min(160, max));
            JSONArray elements = new JSONArray();
            collect(root, elements, limit, 0);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("package", root.getPackageName() == null ? "" : root.getPackageName().toString());
            o.put("count", elements.length());
            o.put("elements", elements);
            return o.toString();
        } catch (Exception e) {
            return errorJson("SNAPSHOT_FAILED");
        }
    }

    private void collect(AccessibilityNodeInfo node, JSONArray out, int max, int depth) {
        if (node == null || out.length() >= max || depth > 25) return;
        try {
            if (!node.isVisibleToUser()) return;
            String text = node.getText() == null ? "" : node.getText().toString().trim();
            String desc = node.getContentDescription() == null ? "" : node.getContentDescription().toString().trim();
            String cls = node.getClassName() == null ? "" : node.getClassName().toString();
            String shortCls = cls.substring(cls.lastIndexOf('.') + 1);
            boolean clickable = node.isClickable();
            boolean editable = node.isEditable();
            boolean scrollable = node.isScrollable();
            boolean focused = node.isFocused();
            boolean enabled = node.isEnabled();
            if (text.length() > 160) text = text.substring(0, 160);
            if (desc.length() > 120) desc = desc.substring(0, 120);
            Rect b = new Rect();
            node.getBoundsInScreen(b);
            boolean interesting = !text.isEmpty() || !desc.isEmpty() || clickable || editable
                    || scrollable || focused || "EditText".equals(shortCls) || "Button".equals(shortCls)
                    || "TextView".equals(shortCls) || "ImageButton".equals(shortCls);
            if (interesting && b.width() > 0 && b.height() > 0) {
                JSONObject item = new JSONObject();
                item.put("index", out.length());
                item.put("type", shortCls);
                item.put("text", text);
                if (!desc.isEmpty()) item.put("desc", desc);
                if (clickable) item.put("clickable", true);
                if (editable) item.put("editable", true);
                if (scrollable) item.put("scrollable", true);
                if (focused) item.put("focused", true);
                if (!enabled) item.put("enabled", false);
                try {
                    String id = node.getViewIdResourceName();
                    if (id != null && !id.isEmpty()) item.put("id", id);
                } catch (Exception ignored) {
                }
                JSONArray bounds = new JSONArray();
                bounds.put(b.left);
                bounds.put(b.top);
                bounds.put(b.right);
                bounds.put(b.bottom);
                item.put("bounds", bounds);
                JSONArray center = new JSONArray();
                center.put(b.centerX());
                center.put(b.centerY());
                item.put("center", center);
                out.put(item);
            }
            int n = node.getChildCount();
            for (int i = 0; i < n && out.length() < max; i++) {
                AccessibilityNodeInfo child = node.getChild(i);
                if (child != null) collect(child, out, max, depth + 1);
            }
        } catch (Exception ignored) {
        }
    }

    private boolean doHasText(String query) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return false;
        for (AccessibilityNodeInfo n : allNodes()) {
            try {
                if (!n.isVisibleToUser()) continue;
                String t = n.getText() == null ? "" : n.getText().toString().trim();
                String d = n.getContentDescription() == null ? "" : n.getContentDescription().toString().trim();
                if (t.contains(q) || d.contains(q)) return true;
            } catch (Exception ignored) {
            }
        }
        return false;
    }

    private List<AccessibilityNodeInfo> allNodes() {
        List<AccessibilityNodeInfo> out = new ArrayList<AccessibilityNodeInfo>();
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return out;
        ArrayDeque<AccessibilityNodeInfo> q = new ArrayDeque<AccessibilityNodeInfo>();
        q.add(root);
        while (!q.isEmpty() && out.size() < 3000) {
            AccessibilityNodeInfo n = q.poll();
            if (n == null) continue;
            out.add(n);
            try {
                int c = n.getChildCount();
                for (int i = 0; i < c; i++) {
                    AccessibilityNodeInfo ch = n.getChild(i);
                    if (ch != null) q.add(ch);
                }
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    private String doClickText(String query, int index) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return errorJson("EMPTY_QUERY");
        List<AccessibilityNodeInfo> exact = new ArrayList<AccessibilityNodeInfo>();
        List<AccessibilityNodeInfo> partial = new ArrayList<AccessibilityNodeInfo>();
        for (AccessibilityNodeInfo n : allNodes()) {
            try {
                if (!n.isVisibleToUser()) continue;
                String t = n.getText() == null ? "" : n.getText().toString().trim();
                String d = n.getContentDescription() == null ? "" : n.getContentDescription().toString().trim();
                if (t.equals(q) || d.equals(q)) exact.add(n);
                else if (t.contains(q) || d.contains(q)) partial.add(n);
            } catch (Exception ignored) {
            }
        }
        List<AccessibilityNodeInfo> all = new ArrayList<AccessibilityNodeInfo>();
        all.addAll(exact);
        all.addAll(partial);
        if (all.isEmpty()) return errorJson("TEXT_NOT_FOUND");
        int pick = index;
        if (pick < 0 || pick >= all.size()) pick = 0;
        AccessibilityNodeInfo node = all.get(pick);
        Rect b = new Rect();
        node.getBoundsInScreen(b);
        AccessibilityNodeInfo cur = node;
        for (int depth = 0; depth < 6 && cur != null; depth++) {
            try {
                if (cur.isClickable() && cur.isEnabled()) {
                    boolean ok = cur.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                    if (ok) {
                        JSONObject o = new JSONObject();
                        o.put("ok", true);
                        o.put("action", "click_text");
                        o.put("text", q);
                        o.put("matched", node.getText() == null ? q : node.getText().toString());
                        o.put("x", b.centerX());
                        o.put("y", b.centerY());
                        return o.toString();
                    }
                }
                cur = cur.getParent();
            } catch (Exception e) {
                break;
            }
        }
        JSONObject extra = new JSONObject();
        try {
            extra.put("x", b.centerX());
            extra.put("y", b.centerY());
        } catch (Exception ignored) {
        }
        return errorJson("NOT_CLICKABLE", extra);
    }

    private String doTypeText(String text) {
        if (text == null) text = "";
        AccessibilityNodeInfo target = null;
        for (AccessibilityNodeInfo n : allNodes()) {
            try {
                if (n.isVisibleToUser() && n.isEditable() && n.isFocused()) {
                    target = n;
                    break;
                }
            } catch (Exception ignored) {
            }
        }
        if (target == null) {
            for (AccessibilityNodeInfo n : allNodes()) {
                try {
                    if (n.isVisibleToUser() && n.isEditable() && n.isEnabled()) {
                        target = n;
                        break;
                    }
                } catch (Exception ignored) {
                }
            }
        }
        if (target == null) return errorJson("NO_EDITABLE_NODE");
        try {
            if (!target.isFocused()) target.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
            Bundle args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
            boolean ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
            JSONObject o = new JSONObject();
            o.put("ok", ok);
            o.put("action", "type_text");
            o.put("length", text.length());
            if (!ok) o.put("error", "SET_TEXT_FAILED");
            return o.toString();
        } catch (Exception e) {
            return errorJson("TYPE_FAILED");
        }
    }

    private String doScroll(String direction) {
        String dir = direction == null ? "down" : direction.trim().toLowerCase(java.util.Locale.ROOT);
        int action = ("up".equals(dir) || "backward".equals(dir))
                ? AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
                : AccessibilityNodeInfo.ACTION_SCROLL_FORWARD;
        AccessibilityNodeInfo scrollable = null;
        for (AccessibilityNodeInfo n : allNodes()) {
            try {
                if (n.isVisibleToUser() && n.isScrollable() && n.isEnabled()) {
                    scrollable = n;
                    break;
                }
            } catch (Exception ignored) {
            }
        }
        if (scrollable == null) return errorJson("NO_SCROLLABLE_NODE");
        boolean ok = scrollable.performAction(action);
        try {
            JSONObject o = new JSONObject();
            o.put("ok", ok);
            o.put("action", "scroll");
            o.put("direction", dir);
            if (!ok) o.put("error", "SCROLL_FAILED");
            return o.toString();
        } catch (Exception e) {
            return errorJson("INTERNAL");
        }
    }
}
