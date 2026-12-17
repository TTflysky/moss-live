package com.mosslive.app;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class ApkUpdateManager {
    interface Listener { void onEvent(JSONObject event); }

    private static final String RELEASE_API = "https://gitee.com/api/v5/repos/tang-changxu/moss-live/releases/latest";
    private static final String DOWNLOAD_PREFIX = "https://gitee.com/tang-changxu/moss-live/releases/download/";
    private static final String INSTALL_ACTION = "com.mosslive.app.APP_UPDATE_INSTALL";
    private static final long MAX_APK_BYTES = 180L * 1024L * 1024L;
    private final Activity activity;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean cancelled;
    private volatile boolean busy;
    private File pendingInstall;
    private boolean receiverRegistered;

    ApkUpdateManager(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
        File[] oldDownloads = activity.getCacheDir().listFiles();
        if (oldDownloads != null) for (File file : oldDownloads) {
            String name = file.getName();
            if (name.startsWith("moss-live-v") && (name.endsWith(".apk") || name.endsWith(".apk.partial"))) file.delete();
        }
    }

    String versionName() {
        try {
            if (Build.VERSION.SDK_INT >= 28) return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName;
            return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName;
        } catch (Exception e) { return ""; }
    }

    void check() {
        if (busy) return;
        busy = true;
        emit("checking");
        worker.execute(new Runnable() {
            @Override public void run() {
                HttpURLConnection connection = null;
                try {
                    connection = (HttpURLConnection) new URL(RELEASE_API).openConnection();
                    connection.setConnectTimeout(9000);
                    connection.setReadTimeout(12000);
                    connection.setRequestProperty("Accept", "application/json");
                    connection.setRequestProperty("User-Agent", "moss-live-android");
                    if (connection.getResponseCode() != 200) throw new IllegalStateException("发行页返回 HTTP " + connection.getResponseCode());
                    JSONObject release = new JSONObject(readText(connection.getInputStream(), 1024 * 1024));
                    String tag = release.optString("tag_name", "");
                    JSONArray assets = release.optJSONArray("assets");
                    String apkUrl = "";
                    String apkVersion = "";
                    if (assets != null) for (int i = 0; i < assets.length(); i++) {
                        JSONObject asset = assets.optJSONObject(i);
                        if (asset == null) continue;
                        String name = asset.optString("name", "");
                        Matcher match = Pattern.compile("^moss-live-v([0-9]+\\.[0-9]+\\.[0-9]+)\\.apk$").matcher(name);
                        if (match.matches()) {
                            apkVersion = match.group(1);
                            apkUrl = asset.optString("browser_download_url", "");
                            break;
                        }
                    }
                    if (!apkUrl.startsWith(DOWNLOAD_PREFIX) || apkVersion.isEmpty()) {
                        throw new IllegalStateException("发行页没有找到 moss-live APK");
                    }
                    String current = versionName();
                    busy = false;
                    if (compareVersions(apkVersion, current) > 0) emit("available", "version", apkVersion, "url", apkUrl, "currentVersion", current, "tag", tag);
                    else emit("unavailable", "currentVersion", current, "latestVersion", apkVersion);
                } catch (Exception e) {
                    busy = false;
                    emit("error", "message", safeMessage(e));
                } finally { if (connection != null) connection.disconnect(); }
            }
        });
    }

    void download(final String downloadUrl) {
        if (busy) return;
        if (downloadUrl == null || !downloadUrl.startsWith(DOWNLOAD_PREFIX) || !downloadUrl.matches("https://gitee\\.com/tang-changxu/moss-live/releases/download/[^\\s]+/moss-live-v[0-9]+\\.[0-9]+\\.[0-9]+\\.apk")) {
            emit("error", "message", "更新地址无效");
            return;
        }
        cancelled = false;
        busy = true;
        worker.execute(new Runnable() {
            @Override public void run() {
                HttpURLConnection connection = null;
                File output = null;
                try {
                    connection = (HttpURLConnection) new URL(downloadUrl).openConnection();
                    connection.setConnectTimeout(12000);
                    connection.setReadTimeout(20000);
                    connection.setInstanceFollowRedirects(true);
                    connection.setRequestProperty("User-Agent", "moss-live-android");
                    if (connection.getResponseCode() != 200) throw new IllegalStateException("APK 下载返回 HTTP " + connection.getResponseCode());
                    String finalHost = connection.getURL().getHost().toLowerCase(Locale.ROOT);
                    if (!finalHost.equals("gitee.com") && !finalHost.endsWith(".gitee.com")) throw new IllegalStateException("APK 下载域名无效");
                    final long total = connection.getContentLengthLong();
                    if (total > MAX_APK_BYTES) throw new IllegalStateException("APK 大小无效");
                    String fileName = downloadUrl.substring(downloadUrl.lastIndexOf('/') + 1);
                    output = new File(activity.getCacheDir(), fileName + ".partial");
                    File finalFile = new File(activity.getCacheDir(), fileName);
                    byte[] buffer = new byte[64 * 1024];
                    long received = 0;
                    long lastReport = 0;
                    try (InputStream input = connection.getInputStream(); FileOutputStream stream = new FileOutputStream(output)) {
                        int n;
                        while ((n = input.read(buffer)) != -1) {
                            if (cancelled) throw new InterruptedException("已取消");
                            received += n;
                            if (received > MAX_APK_BYTES) throw new IllegalStateException("APK 超出大小限制");
                            stream.write(buffer, 0, n);
                            long now = System.currentTimeMillis();
                            if (now - lastReport >= 180 || (total > 0 && received == total)) {
                                int percent = total > 0 ? (int) Math.min(100, received * 100 / total) : 0;
                                emit("downloading", "percent", percent, "receivedMB", mb(received), "totalMB", total > 0 ? mb(total) : "未知");
                                lastReport = now;
                            }
                        }
                        stream.getFD().sync();
                    }
                    if ((total > 0 && received != total) || received < 1024 * 1024L) throw new IllegalStateException("APK 文件校验或保存失败");
                    if (finalFile.exists() && !finalFile.delete()) throw new IllegalStateException("无法替换旧安装包");
                    if (!output.renameTo(finalFile)) throw new IllegalStateException("APK 文件保存失败");
                    output = finalFile;
                    if (!isPackageUpdate(finalFile)) throw new IllegalStateException("下载文件不是兼容的 moss-live 安装包");
                    emit("downloaded", "sha256", sha256(finalFile), "bytes", received);
                    main.post(new Runnable() {
                        @Override public void run() { prepareInstall(finalFile); }
                    });
                } catch (InterruptedException e) {
                    if (output != null) output.delete();
                    busy = false;
                    emit("cancelled");
                } catch (Exception e) {
                    if (output != null) output.delete();
                    busy = false;
                    emit("error", "message", safeMessage(e));
                } finally { if (connection != null) connection.disconnect(); }
            }
        });
    }

    void cancel() { cancelled = true; }

    void onResume() {
        if (pendingInstall == null) return;
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) return;
        File file = pendingInstall;
        pendingInstall = null;
        beginInstall(file);
    }

    private void prepareInstall(File apk) {
        if (Build.VERSION.SDK_INT >= 26 && !activity.getPackageManager().canRequestPackageInstalls()) {
            pendingInstall = apk;
            emit("awaitingPermission");
            try {
                Intent permission = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(permission);
            } catch (Exception e) { emit("error", "message", "无法打开安装权限设置"); }
            return;
        }
        beginInstall(apk);
    }

    private void beginInstall(File apk) {
        try {
            ensureReceiver();
            PackageInstaller installer = activity.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(activity.getPackageName());
            int id = installer.createSession(params);
            PackageInstaller.Session session = installer.openSession(id);
            try (FileInputStream input = new FileInputStream(apk); java.io.OutputStream output = session.openWrite("base.apk", 0, apk.length())) {
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = input.read(buffer)) != -1) output.write(buffer, 0, n);
                session.fsync(output);
            }
            Intent callback = new Intent(INSTALL_ACTION).setPackage(activity.getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent pending = PendingIntent.getBroadcast(activity, id, callback, flags);
            session.commit(pending.getIntentSender());
            session.close();
            emit("installing");
        } catch (Exception e) {
            busy = false;
            emit("error", "message", "无法启动安装器：" + safeMessage(e));
        }
    }

    private void ensureReceiver() {
        if (receiverRegistered) return;
        IntentFilter filter = new IntentFilter(INSTALL_ACTION);
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirmation = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirmation != null) activity.startActivity(confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } else if (status == PackageInstaller.STATUS_SUCCESS) {
                    busy = false;
                    emit("installed");
                } else {
                    busy = false;
                    emit("error", "message", intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) == null
                            ? "系统未能安装更新" : intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                }
            }
        };
        if (Build.VERSION.SDK_INT >= 33) activity.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else activity.registerReceiver(receiver, filter);
        receiverRegistered = true;
    }

    private boolean isPackageUpdate(File apk) {
        PackageManager pm = activity.getPackageManager();
        PackageManager packageManager = pm;
        android.content.pm.PackageInfo info = packageManager.getPackageArchiveInfo(apk.getAbsolutePath(), 0);
        return info != null && activity.getPackageName().equals(info.packageName)
                && info.versionCode > currentVersionCode();
    }

    private int currentVersionCode() {
        try {
            android.content.pm.PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? (int) info.getLongVersionCode() : info.versionCode;
        } catch (Exception e) { return Integer.MAX_VALUE; }
    }

    private static int compareVersions(String left, String right) {
        String[] a = left.split("\\."), b = right.split("\\.");
        for (int i = 0; i < 3; i++) {
            int x = i < a.length ? Integer.parseInt(a[i]) : 0;
            int y = i < b.length ? Integer.parseInt(b[i]) : 0;
            if (x != y) return x > y ? 1 : -1;
        }
        return 0;
    }

    private static String readText(InputStream input, int limit) throws Exception {
        java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int n;
        while ((n = input.read(buffer)) != -1) {
            if (output.size() + n > limit) throw new IllegalStateException("发行信息超出大小限制");
            output.write(buffer, 0, n);
        }
        return output.toString("UTF-8");
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int n;
            while ((n = input.read(buffer)) != -1) digest.update(buffer, 0, n);
        }
        StringBuilder result = new StringBuilder();
        for (byte value : digest.digest()) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return result.toString();
    }

    private static String mb(long bytes) { return String.format(Locale.ROOT, "%.1f", bytes / 1048576.0); }
    private static String safeMessage(Exception e) {
        String message = e.getMessage();
        return message == null || message.trim().isEmpty() ? "网络或安装出现问题" : message;
    }

    private void emit(String action, Object... values) {
        try {
            JSONObject event = new JSONObject();
            event.put("type", "appUpdate");
            event.put("action", action);
            for (int i = 0; i + 1 < values.length; i += 2) event.put(String.valueOf(values[i]), values[i + 1]);
            main.post(new Runnable() { @Override public void run() { listener.onEvent(event); } });
        } catch (Exception ignored) { }
    }
}
