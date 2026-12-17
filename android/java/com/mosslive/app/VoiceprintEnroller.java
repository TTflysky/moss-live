package com.mosslive.app;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.util.Log;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** 空闲时（没有通话）独立录一段声音完成声纹录入。 */
final class VoiceprintEnroller {
    private static final String TAG = "MLS";
    private static final int MIC_RATE = 16000;
    private static final int TYPE_BLE_HEADSET = 26;

    private VoiceprintEnroller() {
    }

    static void enroll(final Context ctx, final int seconds) {
        final Context app = ctx.getApplicationContext();
        new Thread(new Runnable() {
            @Override
            public void run() {
                publish(app, true, 0f);
                AudioManager am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
                AudioRecord rec = null;
                try {
                    int frames = Math.max(150, Math.min(600, seconds * 50));
                    configure(am);

                    int buf = Math.max(AudioRecord.getMinBufferSize(MIC_RATE,
                            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), 640 * 8);
                    rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, MIC_RATE,
                            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, buf);
                    if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                        try { rec.release(); } catch (Exception ignored) {}
                        rec = new AudioRecord(MediaRecorder.AudioSource.MIC, MIC_RATE,
                                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, buf);
                    }
                    if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                        warn(app, "麦克风打不开，无法录入声纹");
                        publish(app, false, 0f);
                        return;
                    }
                    AudioDeviceInfo in = pickInput(am);
                    if (in != null) {
                        try { rec.setPreferredDevice(in); } catch (Exception ignored) {}
                    }
                    rec.startRecording();

                    short[] pcm = new short[frames * 320];
                    int got = 0;
                    while (got < pcm.length) {
                        int n = rec.read(pcm, got, Math.min(320, pcm.length - got));
                        if (n <= 0) break;
                        got += n;
                    }
                    try { rec.stop(); } catch (Exception ignored) {}
                    try { rec.release(); } catch (Exception ignored) {}
                    rec = null;
                    release(am);

                    VoiceprintModel model = VoiceprintModel.get(app);
                    float[] emb = model == null ? null : model.embed(pcm, got);
                    if (emb == null) {
                        warn(app, "声纹录入失败，请靠近麦克风重试");
                        publish(app, false, 0f);
                        return;
                    }
                    VoiceprintStore.addProfile(app, VoiceprintStore.nextName(app), emb);
                    Log.i(TAG, "voiceprint enroll(idle) ok frames=" + frames + " dim=" + emb.length);
                    publish(app, false, 0f);
                } catch (Exception e) {
                    Log.w(TAG, "voiceprint enroll failed: " + e);
                    warn(app, "声纹录入失败：" + e.getMessage());
                    publish(app, false, 0f);
                } finally {
                    if (rec != null) {
                        try { rec.stop(); } catch (Exception ignored) {}
                        try { rec.release(); } catch (Exception ignored) {}
                    }
                    release(am);
                }
            }
        }, "mls-vp-enroll").start();
    }

    private static void configure(AudioManager am) {
        if (am == null) return;
        try { am.setMode(AudioManager.MODE_IN_COMMUNICATION); } catch (Exception ignored) {}
        AudioDeviceInfo bt = null;
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                List<AudioDeviceInfo> avail = am.getAvailableCommunicationDevices();
                for (AudioDeviceInfo d : avail) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                            || (Build.VERSION.SDK_INT >= 31 && t == TYPE_BLE_HEADSET)) {
                        bt = d;
                        break;
                    }
                }
            } catch (Exception ignored) {}
        }
        if (bt == null) {
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                if (d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) { bt = d; break; }
            }
        }
        if (bt == null) {
            boolean hasA2dp = false;
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                if (d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) hasA2dp = true;
            }
            if (hasA2dp) {
                try { am.startBluetoothSco(); } catch (Exception ignored) {}
                for (int i = 0; i < 12 && bt == null; i++) {
                    try { Thread.sleep(100); } catch (InterruptedException e) { break; }
                    for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                        if (d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) { bt = d; break; }
                    }
                }
            }
        }
        AudioDeviceInfo wired = null;
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            int t = d.getType();
            if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                    || t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_DEVICE) {
                wired = d;
                break;
            }
        }
        AudioDeviceInfo speaker = null;
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            if (d.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) { speaker = d; break; }
        }
        AudioDeviceInfo target = bt != null ? bt : (wired != null ? wired : speaker);
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                if (target != null) am.setCommunicationDevice(target);
                else am.setSpeakerphoneOn(true);
            } catch (Exception ignored) {}
        } else {
            try {
                if (bt != null) { am.setSpeakerphoneOn(false); am.startBluetoothSco(); am.setBluetoothScoOn(true); }
                else if (wired != null) am.setSpeakerphoneOn(false);
                else am.setSpeakerphoneOn(true);
            } catch (Exception ignored) {}
        }
    }

    private static AudioDeviceInfo pickInput(AudioManager am) {
        if (am == null) return null;
        AudioDeviceInfo builtin = null;
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            int t = d.getType();
            if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                    || (Build.VERSION.SDK_INT >= 31 && t == TYPE_BLE_HEADSET)) return d;
        }
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            int t = d.getType();
            if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_USB_HEADSET) return d;
            if (t == AudioDeviceInfo.TYPE_BUILTIN_MIC) builtin = d;
        }
        return builtin;
    }

    private static void release(AudioManager am) {
        if (am == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice();
            else {
                try { am.stopBluetoothSco(); am.setBluetoothScoOn(false); } catch (Exception ignored) {}
            }
            am.setMode(AudioManager.MODE_NORMAL);
            am.setSpeakerphoneOn(false);
        } catch (Exception ignored) {}
    }

    private static void publish(Context ctx, boolean enrolling, float sim) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "voiceprint");
            o.put("enrolling", enrolling);
            o.put("hasProfile", VoiceprintStore.hasProfile(ctx));
            o.put("enabled", VoiceprintStore.hasProfile(ctx) && VoiceprintStore.enabled(ctx));
            o.put("level", VoiceprintStore.level(ctx));
            o.put("updatedAt", VoiceprintStore.updatedAt(ctx));
            if (sim > 0f) o.put("similarity", sim);
            SessionBus.publish(o);
        } catch (Exception ignored) {}
    }

    private static void warn(Context ctx, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", "warning");
            o.put("code", "voiceprint");
            o.put("message", message);
            SessionBus.publish(o);
        } catch (Exception ignored) {}
    }
}
