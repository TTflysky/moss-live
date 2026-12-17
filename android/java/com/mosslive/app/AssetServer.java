package com.mosslive.app;

import android.content.res.AssetManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * 只监听 127.0.0.1 的极小服务，两件事：
 *   1) 从 assets/www 提供页面（127.0.0.1 属于安全上下文，WebView 才肯给麦克风）
 *   2) 在 /rt 上接受 WebSocket，替浏览器连 api.mosi.cn 并带上 Bearer 头
 * 浏览器原生 WebSocket 设不了自定义请求头，密钥只能在这一层。
 */
final class AssetServer {
    private static final String TAG = "MLS";
    private static final String UPSTREAM_HOST = "api.mosi.cn";
    private static final int UPSTREAM_PORT = 443;

    private final AssetManager assets;
    private final String apiKey;
    private final String model;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    private ServerSocket server;
    private volatile boolean running = true;

    AssetServer(AssetManager assets, String apiKey, String model) {
        this.assets = assets;
        this.apiKey = apiKey;
        this.model = model;
    }

    int start() throws IOException {
        // 固定端口保证页面 origin 稳定（localStorage 才能持久）；端口被占用时依次退让
        int[] preferred = {39289, 39290, 39291, 39292, 39293};
        for (int p : preferred) {
            try {
                server = new ServerSocket(p, 32, InetAddress.getByName("127.0.0.1"));
                break;
            } catch (IOException ignored) {
            }
        }
        if (server == null) server = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
        final int port = server.getLocalPort();
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    try {
                        final Socket s = server.accept();
                        pool.execute(new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    handle(s);
                                } catch (Exception e) {
                                    Log.w(TAG, "conn error: " + e);
                                } finally {
                                    try {
                                        s.close();
                                    } catch (IOException ignored) {
                                    }
                                }
                            }
                        });
                    } catch (IOException e) {
                        if (running) Log.w(TAG, "accept: " + e);
                        break;
                    }
                }
            }
        }, "mls-accept");
        t.setDaemon(true);
        t.start();
        return port;
    }

    void stop() {
        running = false;
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {
        }
        pool.shutdownNow();
    }

    // ── 单个连接 ────────────────────────────────────────────────

    private void handle(Socket sock) throws Exception {
        sock.setSoTimeout(15000);
        InputStream in = sock.getInputStream();
        String head = readHead(in);
        if (head == null || head.isEmpty()) return;

        String[] lines = head.split("\r\n");
        String[] reqLine = lines[0].split(" ");
        if (reqLine.length < 2) return;
        String method = reqLine[0];
        String path = reqLine[1];

        Map<String, String> headers = new HashMap<String, String>();
        for (int i = 1; i < lines.length; i++) {
            int c = lines[i].indexOf(':');
            if (c > 0) {
                headers.put(lines[i].substring(0, c).trim().toLowerCase(Locale.US),
                        lines[i].substring(c + 1).trim());
            }
        }

        String upgrade = headers.get("upgrade");
        if (upgrade != null && upgrade.toLowerCase(Locale.US).contains("websocket") && path.startsWith("/rt")) {
            sock.setSoTimeout(0);
            relay(sock, in, headers, path);
            return;
        }

        if (!"GET".equals(method) && !"HEAD".equals(method)) {
            writeStatus(sock, "405 Method Not Allowed");
            return;
        }
        serve(sock, path);
    }

    private void serve(Socket sock, String rawPath) throws IOException {
        String path = rawPath;
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        path = URLDecoder.decode(path, "UTF-8");

        if ("/healthz".equals(path)) {
            String body = "{\"ok\":true,\"model\":\"" + model + "\",\"hasKey\":" + (!apiKey.isEmpty())
                    + ",\"native\":true}";
            writeResponse(sock, 200, "application/json; charset=utf-8", body.getBytes("UTF-8"));
            return;
        }

        if ("/".equals(path)) path = "/index.html";
        if (path.contains("..")) {
            writeStatus(sock, "403 Forbidden");
            return;
        }
        String asset = "www" + path;
        byte[] data;
        try {
            data = readAsset(asset);
        } catch (IOException e) {
            Log.w(TAG, "asset 404: " + asset);
            writeStatus(sock, "404 Not Found");
            return;
        }
        writeResponse(sock, 200, mimeOf(path), data);
    }

    private byte[] readAsset(String name) throws IOException {
        InputStream is = assets.open(name);
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream(Math.max(1024, is.available()));
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toByteArray();
        } finally {
            try {
                is.close();
            } catch (IOException ignored) {
            }
        }
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".json")) return "application/json; charset=utf-8";
        if (p.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private void writeResponse(Socket sock, int code, String type, byte[] body) throws IOException {
        String reason = code == 200 ? "OK" : code == 404 ? "Not Found" : "Error";
        String head = "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Type: " + type + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "X-Content-Type-Options: nosniff\r\n"
                + "Connection: close\r\n\r\n";
        OutputStream out = sock.getOutputStream();
        out.write(head.getBytes("UTF-8"));
        if (body.length > 0) out.write(body);
        out.flush();
    }

    private void writeStatus(Socket sock, String status) throws IOException {
        String head = "HTTP/1.1 " + status + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        sock.getOutputStream().write(head.getBytes("UTF-8"));
        sock.getOutputStream().flush();
    }

    // ── WebSocket 代理 ─────────────────────────────────────────

    private void relay(Socket browserSock, InputStream browserIn, Map<String, String> headers, String path)
            throws Exception {
        String browserKey = headers.get("sec-websocket-key");
        if (browserKey == null) {
            writeStatus(browserSock, "400 Bad Request");
            return;
        }
        if (apiKey.isEmpty()) {
            rejectWithMessage(browserSock, browserKey, "应用内没有配置 API Key（assets/moss.json）");
            return;
        }

        // 先把上游连好，再告诉浏览器握手成功；这样浏览器第一批帧不会丢
        SSLSocket up = null;
        // 浏览器连的是本机的 /rt，上游要的是 /v1/realtime：
        // 必须重写路径，只保留 model 与 user，原样转发会拿到 404。
        String upstreamPath = buildUpstreamPath(path);
        Log.i(TAG, "upstream path: " + upstreamPath);
        try {
            up = (SSLSocket) SSLSocketFactory.getDefault().createSocket();
            up.connect(new InetSocketAddress(UPSTREAM_HOST, UPSTREAM_PORT), 10000);
            up.setSoTimeout(15000);
            up.startHandshake();

            String req = "GET " + upstreamPath + " HTTP/1.1\r\n"
                    + "Host: " + UPSTREAM_HOST + "\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Key: " + WsConn.randomKey() + "\r\n"
                    + "Sec-WebSocket-Version: 13\r\n"
                    + "Authorization: Bearer " + apiKey + "\r\n"
                    + "User-Agent: moss-live-android/1.0\r\n\r\n";
            up.getOutputStream().write(req.getBytes("UTF-8"));
            up.getOutputStream().flush();

            String respHead = readHead(up.getInputStream());
            String statusLine = respHead == null ? "" : respHead.split("\r\n")[0];
            if (statusLine == null || !statusLine.contains("101")) {
                String body = readBody(up.getInputStream(), respHead);
                String message = describeFailure(statusLine, body);
                Log.w(TAG, "upstream handshake failed: " + statusLine + " body=" + body);
                up.close();
                rejectWithMessage(browserSock, browserKey, message);
                return;
            }
            up.setSoTimeout(0);
        } catch (Exception e) {
            Log.w(TAG, "upstream connect failed: " + e);
            if (up != null) {
                try {
                    up.close();
                } catch (IOException ignored) {
                }
            }
            rejectWithMessage(browserSock, browserKey, "连不上 api.mosi.cn：" + e.getMessage());
            return;
        }

        // 握手成功：回复浏览器
        String accept = WsConn.acceptKey(browserKey);
        String resp = "HTTP/1.1 101 Switching Protocols\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
        OutputStream bout = browserSock.getOutputStream();
        bout.write(resp.getBytes("UTF-8"));
        bout.flush();
        Log.i(TAG, "relay ready: upstream 101");

        final WsConn bc = new WsConn(browserSock, true, false);
        final WsConn uc = new WsConn(up, false, true);

        // 心跳：上游连接空闲时会被中间设备掐断（手机切后台、Wi-Fi 休眠都算），
        // 每 20 秒打一次 ping 保活，和 Node 版行为一致。
        Thread ping = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    while (!uc.isClosed()) {
                        Thread.sleep(20000);
                        if (uc.isClosed()) break;
                        uc.send(0x9, new byte[0]);
                    }
                } catch (Exception ignored) {
                }
            }
        }, "mls-ping");
        ping.setDaemon(true);
        ping.start();

        // 上游 → 浏览器
        Thread down = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    while (true) {
                        WsConn.Frame f = uc.read();
                        if (f == null) break;
                        if (f.opcode == 0x8) {
                            bc.close(1000, "");
                            break;
                        }
                        if (f.opcode == 0x1) {
                            String t = new String(f.payload, "UTF-8");
                            if (t.contains("session_attached")) Log.i(TAG, "upstream attached");
                            else if (t.contains("input.transcript.done")) Log.i(TAG, "user said: " + t);
                            else if (t.contains("output.transcript.done")) Log.i(TAG, "agent said: " + t);
                        }
                        bc.send(f.opcode, f.payload);
                    }
                } catch (Exception e) {
                    Log.d(TAG, "down closed: " + e.getMessage());
                } finally {
                    bc.destroy();
                    uc.destroy();
                }
            }
        }, "mls-down");
        down.setDaemon(true);
        down.start();

        // 浏览器 → 上游
        try {
            while (true) {
                WsConn.Frame f = bc.read();
                if (f == null) break;
                if (f.opcode == 0x8) {
                    uc.close(1000, "");
                    break;
                }
                uc.send(f.opcode, f.payload);
            }
        } catch (Exception e) {
            Log.d(TAG, "up closed: " + e.getMessage());
        } finally {
            bc.destroy();
            uc.destroy();
        }
    }

    /** 把本机 /rt?model=..&user=.. 重写成上游的 /v1/realtime?...；key 参数不外传。 */
    private String buildUpstreamPath(String browserPath) {
        String modelId = model;
        String user = null;
        int q = browserPath.indexOf('?');
        if (q >= 0) {
            for (String kv : browserPath.substring(q + 1).split("&")) {
                int eq = kv.indexOf('=');
                if (eq <= 0) continue;
                String k = kv.substring(0, eq);
                String v;
                try {
                    v = URLDecoder.decode(kv.substring(eq + 1), "UTF-8");
                } catch (Exception e) {
                    v = kv.substring(eq + 1);
                }
                if ("model".equals(k) && !v.isEmpty()) modelId = v;
                else if ("user".equals(k) && !v.isEmpty()) user = v;
            }
        }
        StringBuilder sb = new StringBuilder("/v1/realtime?model=");
        try {
            sb.append(URLEncoder.encode(modelId, "UTF-8"));
            if (user != null) sb.append("&user=").append(URLEncoder.encode(user, "UTF-8"));
        } catch (Exception ignored) {
            sb.append(modelId);
        }
        return sb.toString();
    }

    /** 上游拒绝时：先给浏览器 101，再推一条 relay.error，前端就能显示具体原因。 */
    private void rejectWithMessage(Socket browserSock, String browserKey, String message) throws IOException {
        String accept = WsConn.acceptKey(browserKey);
        String resp = "HTTP/1.1 101 Switching Protocols\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
        OutputStream out = browserSock.getOutputStream();
        out.write(resp.getBytes("UTF-8"));
        out.flush();

        WsConn bc = new WsConn(browserSock, true, false);
        String json = "{\"action\":\"relay.error\",\"data\":{\"code\":\"upstream_rejected\",\"message\":"
                + quote(message) + "}}";
        bc.sendText(json);
        bc.close(1011, "upstream rejected");
    }

    private static String quote(String s) {
        if (s == null) return "\"\"";
        StringBuilder b = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"':
                    b.append("\\\"");
                    break;
                case '\\':
                    b.append("\\\\");
                    break;
                case '\n':
                    b.append("\\n");
                    break;
                case '\r':
                    b.append("\\r");
                    break;
                case '\t':
                    b.append("\\t");
                    break;
                default:
                    if (c < 0x20) {
                        b.append(String.format(Locale.US, "\\u%04x", (int) c));
                    } else {
                        b.append(c);
                    }
            }
        }
        return b.append('"').toString();
    }

    private static String describeFailure(String statusLine, String body) {
        if (statusLine == null) statusLine = "";
        String lower = body == null ? "" : body.toLowerCase(Locale.US);
        if (statusLine.contains("403") || lower.contains("auth")) {
            return "密钥被拒，检查 assets/moss.json 里的 apiKey";
        }
        if (statusLine.contains("401")) return "密钥无效或已过期";
        if (statusLine.contains("404")) return "上游路径不对（404）：应为 /v1/realtime";
        if (statusLine.contains("429")) return "请求太频繁，稍后再试";
        return "上游返回 " + statusLine + (body == null || body.isEmpty() ? "" : "：" + body);
    }

    /** 逐字节读 HTTP 头，保证不吞掉紧随其后的 WebSocket 帧。 */
    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(1024);
        int state = 0;
        while (buf.size() < 16384) {
            int b = in.read();
            if (b < 0) break;
            buf.write(b);
            if ((state == 0 || state == 2) && b == '\r') state++;
            else if ((state == 1 || state == 3) && b == '\n') state++;
            else state = b == '\r' ? 1 : 0;
            if (state == 4) break;
        }
        return new String(buf.toByteArray(), "UTF-8");
    }

    /** 非 101 时读响应体：优先 Content-Length，否则读到关闭。 */
    private static String readBody(InputStream in, String head) {
        try {
            int len = -1;
            if (head != null) {
                for (String line : head.split("\r\n")) {
                    String l = line.toLowerCase(Locale.US);
                    if (l.startsWith("content-length:")) {
                        try {
                            len = Integer.parseInt(line.substring(line.indexOf(':') + 1).trim());
                        } catch (NumberFormatException ignored) {
                        }
                    }
                }
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[2048];
            if (len > 0) {
                int left = len;
                while (left > 0) {
                    int n = in.read(buf, 0, Math.min(buf.length, left));
                    if (n < 0) break;
                    bos.write(buf, 0, n);
                    left -= n;
                }
            } else {
                long deadline = System.currentTimeMillis() + 1200;
                while (System.currentTimeMillis() < deadline) {
                    if (in.available() <= 0) {
                        Thread.sleep(20);
                        continue;
                    }
                    int n = in.read(buf);
                    if (n < 0) break;
                    bos.write(buf, 0, n);
                }
            }
            String text = new String(bos.toByteArray(), "UTF-8");
            return text.length() > 300 ? text.substring(0, 300) : text;
        } catch (Exception e) {
            return "";
        }
    }
}
