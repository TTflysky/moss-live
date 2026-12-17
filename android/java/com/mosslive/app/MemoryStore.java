package com.mosslive.app;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** 长期记忆库：应用私有文件 memory.json，由 JS 侧记忆提炼器读写。 */
final class MemoryStore {
    private static final Object LOCK = new Object();

    private MemoryStore() {
    }

    private static File file(Context c) {
        return new File(c.getApplicationContext().getFilesDir(), "memory.json");
    }

    static String read(Context c) {
        synchronized (LOCK) {
            File f = file(c);
            if (!f.exists()) return "[]";
            InputStream is = null;
            try {
                is = new FileInputStream(f);
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
                String s = bos.toString("UTF-8").trim();
                return s.isEmpty() ? "[]" : s;
            } catch (Exception e) {
                return "[]";
            } finally {
                try {
                    if (is != null) is.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    static void write(Context c, String json) {
        synchronized (LOCK) {
            File tmp = new File(c.getApplicationContext().getFilesDir(), "memory.json.tmp");
            File f = file(c);
            FileOutputStream fos = null;
            try {
                fos = new FileOutputStream(tmp, false);
                fos.write((json == null ? "[]" : json).getBytes(StandardCharsets.UTF_8));
                fos.flush();
                fos.close();
                fos = null;
                if (f.exists()) f.delete();
                if (!tmp.renameTo(f)) {
                    // 某些文件系统 rename 失败时退回直接覆盖
                    fos = new FileOutputStream(f, false);
                    fos.write((json == null ? "[]" : json).getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                    fos.close();
                    fos = null;
                    tmp.delete();
                }
            } catch (Exception ignored) {
                try {
                    if (fos != null) fos.close();
                } catch (Exception ignored2) {
                }
            }
        }
    }
}
