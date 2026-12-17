package com.mosslive.app;

import android.util.Log;

import org.json.JSONObject;

import java.util.concurrent.CopyOnWriteArraySet;

/**
 * 会话事件总线。
 * 服务与 Activity 不同生命周期：Activity 可能被系统回收重建，服务还在跑。
 * 用这个单例承接，Activity 回来时重放最近一次状态快照即可。
 */
final class SessionBus {

    private static final String TAG = "MLS";

    interface Sink {
        void push(JSONObject event);
    }

    private static final CopyOnWriteArraySet<Sink> SINKS = new CopyOnWriteArraySet<Sink>();

    // 最近一次关键状态，供 Activity 重建后恢复界面
    private static volatile String stateName = "idle";
    private static volatile String sessionId = null;
    private static volatile boolean running = false;

    private SessionBus() {
    }

    static void add(Sink s) {
        SINKS.add(s);
        // 立刻补一次快照，避免界面停留在"未连接"
        try {
            JSONObject o = new JSONObject();
            o.put("type", "state");
            o.put("value", stateName);
            s.push(o);
            if (sessionId != null) {
                JSONObject a = new JSONObject();
                a.put("type", "attached");
                a.put("sessionId", sessionId);
                s.push(a);
            }
        } catch (Exception ignored) {
        }
    }

    static void remove(Sink s) {
        SINKS.remove(s);
    }

    static void publish(JSONObject event) {
        String type = event.optString("type", "");
        if ("state".equals(type)) {
            stateName = event.optString("value", stateName);
            running = "connecting".equals(stateName) || "live".equals(stateName) || "paused".equals(stateName);
        } else if ("attached".equals(type)) {
            sessionId = event.optString("sessionId", sessionId);
        }
        for (Sink s : SINKS) {
            try {
                s.push(event);
            } catch (Exception e) {
                Log.w(TAG, "sink push fail: " + e);
            }
        }
    }

    static boolean isRunning() {
        return running;
    }

    static String stateName() {
        return stateName;
    }
}
