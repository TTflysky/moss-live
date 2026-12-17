package com.mosslive.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

/**
 * 最小 WebSocket 帧编解码，两端共用。
 * maskIn：读到的帧必须带掩码（服务端视角）；maskOut：写出的帧要打掩码（客户端视角）。
 * RFC 6455：客户端发的帧必须掩码，服务端发的帧不得掩码。
 */
final class WsConn {
    private static final int OP_CONT = 0x0;
    private static final int OP_TEXT = 0x1;
    private static final int OP_BIN = 0x2;
    private static final int OP_CLOSE = 0x8;
    private static final int OP_PING = 0x9;
    private static final int OP_PONG = 0xA;

    private final Socket sock;
    private final InputStream in;
    private final OutputStream out;
    private final boolean maskIn;
    private final boolean maskOut;
    private final SecureRandom random = new SecureRandom();
    private volatile boolean closed = false;

    // 分片累积
    private int fragOp = -1;
    private ByteArrayOutputStream frag = null;

    WsConn(Socket sock, boolean maskIn, boolean maskOut) throws IOException {
        this.sock = sock;
        this.in = sock.getInputStream();
        this.out = sock.getOutputStream();
        this.maskIn = maskIn;
        this.maskOut = maskOut;
    }

    static final class Frame {
        final int opcode;
        final byte[] payload;
        Frame(int opcode, byte[] payload) {
            this.opcode = opcode;
            this.payload = payload;
        }
    }

    boolean isClosed() {
        return closed;
    }

    /** 阻塞读一帧，自动处理分片与 ping。返回 null 表示连接结束。 */
    Frame read() throws IOException {
        while (true) {
            int b0 = in.read();
            if (b0 < 0) return null;
            int b1 = in.read();
            if (b1 < 0) return null;

            boolean fin = (b0 & 0x80) != 0;
            int opcode = b0 & 0x0F;
            boolean masked = (b1 & 0x80) != 0;
            long len = b1 & 0x7F;

            if (len == 126) {
                int hi = in.read();
                int lo = in.read();
                if (hi < 0 || lo < 0) return null;
                len = ((hi & 0xFF) << 8) | (lo & 0xFF);
            } else if (len == 127) {
                len = 0;
                for (int i = 0; i < 8; i++) {
                    int b = in.read();
                    if (b < 0) return null;
                    len = (len << 8) | (b & 0xFF);
                }
            }
            if (len > 16L * 1024 * 1024) throw new IOException("frame too large: " + len);
            if (maskIn && !masked) throw new IOException("unmasked client frame");
            if (!maskIn && masked) {
                // 对端不规范地打了掩码：照常解，别直接断
            }

            byte[] mask = null;
            if (masked) {
                mask = new byte[4];
                readFully(mask, 0, 4);
            }
            byte[] payload = new byte[(int) len];
            if (len > 0) readFully(payload, 0, (int) len);
            if (masked) {
                for (int i = 0; i < payload.length; i++) {
                    payload[i] ^= mask[i & 3];
                }
            }

            switch (opcode) {
                case OP_PING:
                    send(OP_PONG, payload);
                    continue;
                case OP_PONG:
                    continue;
                case OP_CLOSE:
                    closed = true;
                    return new Frame(OP_CLOSE, payload);
                case OP_TEXT:
                case OP_BIN:
                    if (fin) {
                        frag = null;
                        fragOp = -1;
                        return new Frame(opcode, payload);
                    }
                    fragOp = opcode;
                    frag = new ByteArrayOutputStream();
                    frag.write(payload);
                    continue;
                case OP_CONT:
                    if (frag == null) continue;
                    frag.write(payload);
                    if (!fin) continue;
                    byte[] whole = frag.toByteArray();
                    int op = fragOp;
                    frag = null;
                    fragOp = -1;
                    return new Frame(op, whole);
                default:
                    continue;
            }
        }
    }

    private void readFully(byte[] buf, int off, int len) throws IOException {
        int got = 0;
        while (got < len) {
            int n = in.read(buf, off + got, len - got);
            if (n < 0) throw new IOException("stream ended");
            got += n;
        }
    }

    void sendText(String text) throws IOException {
        send(OP_TEXT, text.getBytes("UTF-8"));
    }

    void sendBinary(byte[] data) throws IOException {
        send(OP_BIN, data);
    }

    synchronized void send(int opcode, byte[] payload) throws IOException {
        if (closed) return;
        byte[] data = payload == null ? new byte[0] : payload;
        int len = data.length;

        ByteArrayOutputStream head = new ByteArrayOutputStream(14);
        head.write(0x80 | opcode);

        int maskBit = maskOut ? 0x80 : 0;
        if (len < 126) {
            head.write(maskBit | len);
        } else if (len < 65536) {
            head.write(maskBit | 126);
            head.write((len >>> 8) & 0xFF);
            head.write(len & 0xFF);
        } else {
            head.write(maskBit | 127);
            for (int i = 7; i >= 0; i--) {
                head.write((int) ((((long) len) >>> (8 * i)) & 0xFF));
            }
        }

        byte[] frame;
        if (maskOut) {
            byte[] mask = new byte[4];
            random.nextBytes(mask);
            head.write(mask, 0, 4);
            byte[] masked = new byte[len];
            for (int i = 0; i < len; i++) masked[i] = (byte) (data[i] ^ mask[i & 3]);
            byte[] h = head.toByteArray();
            frame = new byte[h.length + len];
            System.arraycopy(h, 0, frame, 0, h.length);
            System.arraycopy(masked, 0, frame, h.length, len);
        } else {
            byte[] h = head.toByteArray();
            frame = new byte[h.length + len];
            System.arraycopy(h, 0, frame, 0, h.length);
            System.arraycopy(data, 0, frame, h.length, len);
        }
        out.write(frame);
        out.flush();
    }

    void close(int code, String reason) {
        if (closed) return;
        closed = true;
        try {
            byte[] r = reason == null ? new byte[0] : reason.getBytes("UTF-8");
            byte[] payload = new byte[2 + r.length];
            payload[0] = (byte) ((code >>> 8) & 0xFF);
            payload[1] = (byte) (code & 0xFF);
            System.arraycopy(r, 0, payload, 2, r.length);
            send(OP_CLOSE, payload);
        } catch (Exception ignored) {
        }
        try {
            sock.close();
        } catch (IOException ignored) {
        }
    }

    void destroy() {
        closed = true;
        try {
            sock.close();
        } catch (IOException ignored) {
        }
    }

    static String acceptKey(String key) {
        try {
            MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
            byte[] digest = sha1.digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes("UTF-8"));
            return android.util.Base64.encodeToString(digest, android.util.Base64.NO_WRAP);
        } catch (Exception e) {
            throw new IllegalStateException("SHA-1 不可用", e);
        }
    }

    static String randomKey() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        return android.util.Base64.encodeToString(b, android.util.Base64.NO_WRAP);
    }

    static byte[] concat(byte[] a, byte[] b) {
        byte[] r = Arrays.copyOf(a, a.length + b.length);
        System.arraycopy(b, 0, r, a.length, b.length);
        return r;
    }
}
