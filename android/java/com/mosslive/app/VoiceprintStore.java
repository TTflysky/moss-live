package com.mosslive.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/** 声纹档案（多档案，可改名/启停/删除）与开关、灵敏度的本地持久化。 */
final class VoiceprintStore {
    private static final String PREFS = "moss_voiceprint";
    private static final String K_PROFILES = "profiles";
    private static final String K_ENABLED = "enabled";
    private static final String K_LEVEL = "level";
    // 旧版单模板字段，首次读取时迁移到 profiles
    private static final String K_EMB = "embedding";
    private static final String K_UPDATED = "updatedAt";

    static final class Profile {
        public String id;
        public String name;
        public float[] template;
        public boolean enabled;
        public long createdAt;
        public long updatedAt;
    }

    private VoiceprintStore() {
    }

    private static SharedPreferences p(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String encode(float[] emb) {
        ByteBuffer bb = ByteBuffer.allocate(emb.length * 4).order(ByteOrder.LITTLE_ENDIAN);
        for (float v : emb) bb.putFloat(v);
        return Base64.encodeToString(bb.array(), Base64.NO_WRAP);
    }

    private static float[] decode(String b64) {
        if (b64 == null) return null;
        try {
            byte[] raw = Base64.decode(b64, Base64.NO_WRAP);
            if (raw.length != VoiceprintModel.EMB_DIM * 4) return null;
            ByteBuffer bb = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);
            float[] emb = new float[VoiceprintModel.EMB_DIM];
            for (int i = 0; i < emb.length; i++) emb[i] = bb.getFloat();
            return emb;
        } catch (Exception e) {
            return null;
        }
    }

    static List<Profile> profiles(Context c) {
        SharedPreferences sp = p(c);
        List<Profile> list = new ArrayList<Profile>();
        String raw = sp.getString(K_PROFILES, null);
        if (raw != null) {
            try {
                JSONArray arr = new JSONArray(raw);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    float[] emb = decode(o.optString("emb", null));
                    if (emb == null) continue;
                    Profile pr = new Profile();
                    pr.id = o.optString("id", "p" + i);
                    pr.name = o.optString("name", "声纹 " + (i + 1));
                    pr.template = emb;
                    pr.enabled = o.optBoolean("enabled", true);
                    pr.createdAt = o.optLong("createdAt", 0L);
                    pr.updatedAt = o.optLong("updatedAt", pr.createdAt);
                    list.add(pr);
                }
            } catch (Exception ignored) {
            }
        }
        if (list.isEmpty()) {
            String legacy = sp.getString(K_EMB, null);
            if (legacy != null) {
                float[] emb = decode(legacy);
                if (emb != null) {
                    long ts = sp.getLong(K_UPDATED, System.currentTimeMillis());
                    Profile pr = new Profile();
                    pr.id = "p" + ts;
                    pr.name = "我";
                    pr.template = emb;
                    pr.enabled = true;
                    pr.createdAt = ts;
                    pr.updatedAt = ts;
                    list.add(pr);
                    saveProfiles(c, list);
                    sp.edit().remove(K_EMB).remove(K_UPDATED).apply();
                }
            }
        }
        return list;
    }

    static void saveProfiles(Context c, List<Profile> list) {
        JSONArray arr = new JSONArray();
        for (Profile pr : list) {
            if (pr == null || pr.template == null) continue;
            try {
                JSONObject o = new JSONObject();
                o.put("id", pr.id);
                o.put("name", pr.name);
                o.put("emb", encode(pr.template));
                o.put("enabled", pr.enabled);
                o.put("createdAt", pr.createdAt);
                o.put("updatedAt", pr.updatedAt);
                arr.put(o);
            } catch (Exception ignored) {
            }
        }
        p(c).edit().putString(K_PROFILES, arr.toString()).apply();
    }

    static boolean hasProfile(Context c) {
        return !profiles(c).isEmpty();
    }

    static boolean hasEnabledProfile(Context c) {
        for (Profile pr : profiles(c)) if (pr.enabled) return true;
        return false;
    }

    static long updatedAt(Context c) {
        long t = 0;
        for (Profile pr : profiles(c)) t = Math.max(t, pr.updatedAt);
        return t;
    }

    static String nextName(Context c) {
        List<Profile> list = profiles(c);
        int n = list.size() + 1;
        while (true) {
            String cand = "声纹 " + n;
            boolean used = false;
            for (Profile pr : list) if (cand.equals(pr.name)) { used = true; break; }
            if (!used) return cand;
            n++;
        }
    }

    static Profile addProfile(Context c, String name, float[] emb) {
        List<Profile> list = profiles(c);
        long now = System.currentTimeMillis();
        Profile pr = new Profile();
        pr.id = "p" + now;
        while (true) {
            boolean dup = false;
            for (Profile x : list) if (pr.id.equals(x.id)) { dup = true; break; }
            if (!dup) break;
            now++;
            pr.id = "p" + now;
        }
        String nm = name == null ? "" : name.trim();
        pr.name = nm.isEmpty() ? nextName(c) : nm;
        pr.template = emb;
        pr.enabled = true;
        pr.createdAt = now;
        pr.updatedAt = now;
        list.add(pr);
        saveProfiles(c, list);
        setEnabled(c, true);
        return pr;
    }

    static boolean renameProfile(Context c, String id, String name) {
        String nm = name == null ? "" : name.trim();
        if (nm.isEmpty() || id == null) return false;
        if (nm.length() > 24) nm = nm.substring(0, 24);
        List<Profile> list = profiles(c);
        boolean ok = false;
        for (Profile pr : list) {
            if (id.equals(pr.id)) {
                pr.name = nm;
                pr.updatedAt = System.currentTimeMillis();
                ok = true;
                break;
            }
        }
        if (ok) saveProfiles(c, list);
        return ok;
    }

    static boolean setProfileEnabled(Context c, String id, boolean en) {
        List<Profile> list = profiles(c);
        boolean ok = false;
        for (Profile pr : list) {
            if (id.equals(pr.id)) {
                pr.enabled = en;
                pr.updatedAt = System.currentTimeMillis();
                ok = true;
                break;
            }
        }
        if (ok) saveProfiles(c, list);
        return ok;
    }

    static boolean deleteProfile(Context c, String id) {
        List<Profile> list = profiles(c);
        boolean ok = false;
        Iterator<Profile> it = list.iterator();
        while (it.hasNext()) {
            if (id.equals(it.next().id)) {
                it.remove();
                ok = true;
            }
        }
        if (ok) {
            saveProfiles(c, list);
            if (list.isEmpty()) p(c).edit().putBoolean(K_ENABLED, false).apply();
        }
        return ok;
    }

    static void clear(Context c) {
        p(c).edit().remove(K_PROFILES).remove(K_ENABLED).remove(K_EMB).remove(K_UPDATED).apply();
    }

    static boolean enabled(Context c) {
        return p(c).getBoolean(K_ENABLED, false) && hasEnabledProfile(c);
    }

    static void setEnabled(Context c, boolean v) {
        p(c).edit().putBoolean(K_ENABLED, v && hasEnabledProfile(c)).apply();
    }

    static String level(Context c) {
        String v = p(c).getString(K_LEVEL, "normal");
        if (!"loose".equals(v) && !"strict".equals(v)) v = "normal";
        return v;
    }

    static void setLevel(Context c, String v) {
        if (!"loose".equals(v) && !"strict".equals(v)) v = "normal";
        p(c).edit().putString(K_LEVEL, v).apply();
    }

    /** 余弦相似度阈值。CAM++ 实测同人约 0.6–0.9，异人约 0.2–0.3。 */
    static float threshold(String level) {
        if ("loose".equals(level)) return 0.28f;
        if ("strict".equals(level)) return 0.46f;
        return 0.36f;
    }

    static JSONObject statusJson(Context c) throws Exception {
        List<Profile> list = profiles(c);
        JSONObject o = new JSONObject();
        o.put("hasProfile", !list.isEmpty());
        o.put("enabled", enabled(c));
        o.put("level", level(c));
        o.put("updatedAt", updatedAt(c));
        JSONArray arr = new JSONArray();
        for (Profile pr : list) {
            JSONObject x = new JSONObject();
            x.put("id", pr.id);
            x.put("name", pr.name);
            x.put("enabled", pr.enabled);
            x.put("createdAt", pr.createdAt);
            x.put("updatedAt", pr.updatedAt);
            arr.put(x);
        }
        o.put("profiles", arr);
        return o;
    }
}
