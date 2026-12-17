package com.mosslive.app;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Random;

/** 对话记录落盘：每个会话一个 JSONL 文件，放在应用私有目录 files/sessions/。 */
final class SessionStore {
    private static final Object LOCK = new Object();
    private static final Random RND = new Random();

    private SessionStore() {
    }

    private static File dir(Context c) {
        File d = new File(c.getApplicationContext().getFilesDir(), "sessions");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static String newId() {
        String ts = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
        return "s-" + ts + "-" + Integer.toHexString(RND.nextInt(0xFFFF));
    }

    static void append(Context c, String id, JSONObject rec) {
        if (c == null || id == null || id.isEmpty() || rec == null) return;
        synchronized (LOCK) {
            FileOutputStream fos = null;
            try {
                File f = new File(dir(c), id + ".jsonl");
                fos = new FileOutputStream(f, true);
                fos.write((rec.toString() + "\n").getBytes(StandardCharsets.UTF_8));
                fos.flush();
            } catch (Exception ignored) {
            } finally {
                try {
                    if (fos != null) fos.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    static JSONArray list(Context c) {
        JSONArray arr = new JSONArray();
        try {
            File d = dir(c);
            File[] files = d.listFiles();
            if (files == null) return arr;
            List<File> list = new ArrayList<File>();
            for (File f : files) {
                if (f.isFile() && f.getName().endsWith(".jsonl")) list.add(f);
            }
            Collections.sort(list, new Comparator<File>() {
                @Override
                public int compare(File a, File b) {
                    return Long.compare(b.lastModified(), a.lastModified());
                }
            });
            for (File f : list) {
                JSONObject o = new JSONObject();
                o.put("id", f.getName().substring(0, f.getName().length() - 6));
                o.put("name", f.getName());
                o.put("size", f.length());
                o.put("mtime", f.lastModified());
                arr.put(o);
            }
        } catch (Exception ignored) {
        }
        return arr;
    }

    private static boolean safeId(String id) {
        return id != null && id.matches("[A-Za-z0-9._-]{1,96}");
    }

    static String read(Context c, String id) {
        if (!safeId(id)) return "";
        File f = new File(dir(c), id + ".jsonl");
        if (!f.exists() || !f.isFile()) return "";
        InputStream is = null;
        try {
            is = new FileInputStream(f);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toString("UTF-8");
        } catch (Exception e) {
            return "";
        } finally {
            try {
                if (is != null) is.close();
            } catch (Exception ignored) {
            }
        }
    }

    static boolean delete(Context c, String id) {
        if (!safeId(id)) return false;
        synchronized (LOCK) {
            File f = new File(dir(c), id + ".jsonl");
            return f.exists() && f.delete();
        }
    }
}
