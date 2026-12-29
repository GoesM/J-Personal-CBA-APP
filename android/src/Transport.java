package cn.goesm.jpersonalcba;

import java.io.*;
import java.net.*;
import java.security.*;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Iterator;
import javax.net.ssl.*;
import org.json.*;

final class Transport {
    static final int MiB = 1024 * 1024;
    static String read(InputStream source, int limit) throws IOException {
        if (source == null) return "";
        try (InputStream in = source; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) != -1;) {
                if ((long) out.size() + n > limit) throw new IOException("内容过大，无法读取");
                out.write(buf, 0, n);
            }
            return out.toString("UTF-8");
        }
    }
    static URL https(String raw) throws Exception {
        URI u = new URI(raw);
        if (!"https".equalsIgnoreCase(u.getScheme()) || u.getHost() == null ||
            u.getRawUserInfo() != null || u.getFragment() != null || raw.contains("\\"))
            throw new IOException("只支持有效的 HTTPS 地址");
        return u.toURL();
    }
    private static void pin(HttpsURLConnection connection, String pin) throws Exception {
        if ("ca".equals(pin)) return;
        if (!pin.matches("[a-f0-9]{64}")) throw new IOException("证书指纹无效");
        final byte[] expected = new byte[32];
        for (int i = 0; i < 32; i++) expected[i] = (byte) Integer.parseInt(pin.substring(i*2,i*2+2),16);
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{ new X509TrustManager() {
            public void checkClientTrusted(X509Certificate[] certs,String auth) throws CertificateException {
                throw new CertificateException("client");
            }
            public void checkServerTrusted(X509Certificate[] certs,String auth) throws CertificateException {
                if (certs == null || certs.length == 0) throw new CertificateException("证书缺失");
                certs[0].checkValidity();
                try {
                    if (!MessageDigest.isEqual(expected, MessageDigest.getInstance("SHA-256").digest(certs[0].getEncoded())))
                        throw new CertificateException("服务器证书指纹不符");
                } catch (NoSuchAlgorithmException e) { throw new CertificateException(e); }
            }
            public X509Certificate[] getAcceptedIssuers() {return new X509Certificate[0];}
        }}, new SecureRandom());
        connection.setSSLSocketFactory(tls.getSocketFactory());
    }
    static JSONObject call(String action, JSONObject options) throws Exception {
        boolean cloud = action.equals("cloudRequest");
        boolean update = action.equals("checkUpdate");
        String method = options.optString("method","GET");
        String url = options.optString("url");
        if (cloud) {
            String path = options.getString("path");
            if (!path.matches("state|status|devices|revoke") || !method.matches("GET|POST|PUT") ||
                !url.endsWith("/") || url.contains("?")) throw new IOException("同步请求无效");
            url += path;
        } else if (update) {
            method = "GET";
            url = "https://api.github.com/repos/GoesM/J-Personal-CBA-APP/releases/latest";
        } else if (!method.matches("GET|POST")) throw new IOException("仅支持 GET 或 POST");
        HttpsURLConnection con = (HttpsURLConnection) https(url).openConnection();
        try {
            int timeout = cloud ? 60000 : update ? 18000 : Math.max(5000,Math.min(360000, options.optInt("timeoutMs",180000)));
            con.setInstanceFollowRedirects(false);
            con.setUseCaches(false);
            con.setConnectTimeout(18000);
            con.setReadTimeout(timeout);
            con.setRequestMethod(method);
            con.setRequestProperty("User-Agent","J-Personal-CBA-Android");
            con.setRequestProperty("Accept", "application/json");
            con.setRequestProperty("Content-Type","application/json; charset=utf-8");
            if (cloud) {
                pin(con, options.getString("pin"));
                String token = options.getString("token");
                if (token.isEmpty() || token.matches("(?s).*\\s.*")) throw new IOException("设备授权码无效");
                con.setRequestProperty("Authorization", "Bearer " + token);
            } else if (!update) {
                JSONObject headers = options.optJSONObject("headers");
                if (headers != null) {
                    for (Iterator<String> it = headers.keys(); it.hasNext();) {
                        String h = it.next();
                        if (h.matches("(?i)Authorization|Content-Type"))
                            con.setRequestProperty(h, headers.getString(h));
                    }
                }
            }
            if (!method.equals("GET") && !options.isNull("body")) {
                byte[] data = options.get("body").toString().getBytes("UTF-8");
                con.setDoOutput(true);
                con.setFixedLengthStreamingMode(data.length);
                try (OutputStream out = con.getOutputStream()) {out.write(data);}
            }
            int status = con.getResponseCode();
            if (status >= 300 && status < 400) throw new IOException("请求被重定向，请检查服务地址");
            // The shared cloud client handles status codes. Proxy error pages
            // need not contain JSON and must not mask the actual HTTP error.
            if (cloud && status >= 400)
                return new JSONObject().put("status",status).put("data",new JSONObject());
            String body = read(status >= 400 ? con.getErrorStream() : con.getInputStream(),
                update ? 2*MiB : cloud ? 40*MiB : 8*MiB);
            if (update) {
                if (status != 200) throw new IOException("获取版本失败，HTTP " + status);
                String tag = new JSONObject(body).getString("tag_name");
                if (!tag.matches("v?[0-9]+\\.[0-9]+\\.[0-9]+")) throw new IOException("版本格式异常");
                return new JSONObject().put("version",tag.replaceFirst("^v",""))
                    .put("url","https://github.com/GoesM/J-Personal-CBA-APP/releases/tag/" + tag);
            }
            JSONObject result = new JSONObject().put("status",status);
            if (!cloud) return result.put("body",body);
            if (body.trim().isEmpty()) return result.put("data",new JSONObject());
            try {return result.put("data",new JSONTokener(body).nextValue());}
            catch (JSONException e) {throw new IOException("同步响应格式错误，HTTP " + status);}
        } catch (SSLException e) {
            throw new IOException("HTTPS 证书校验失败，请核对服务证书、指纹和设备时间");
        } catch (UnknownHostException e) {
            throw new IOException("无法解析服务地址，请检查域名和网络连接");
        } catch (SocketTimeoutException e) {
            throw new IOException("连接或读取服务超时，请检查网络后重试");
        } catch (ConnectException e) {
            throw new IOException("暂时无法连接服务，请检查网络后重试");
        } finally {con.disconnect();}
    }
}
