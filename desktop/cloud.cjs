// Renderer calls name an API operation, never an arbitrary HTTP URL or headers.
const https = require("node:https");
const tls = require("node:tls");
const { isIP } = require("node:net");
const { createHash } = require("node:crypto");
const MAX = 33 * 1024 * 1024;
// A private certificate is accepted only on the paired host, for its original
// lifetime and exact DER hash. No HTTP bytes are sent before all checks pass.
function connectPinned(endpoint, pin, signal) {
  const host = endpoint.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port: Number(endpoint.port || 443),
      servername: isIP(host) ? undefined : host,
      minVersion: "TLSv1.2",
      rejectUnauthorized: false,
      signal,
    });
    socket.once("error", reject);
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate(),
        now = Date.now();
      if (
        !cert?.raw ||
        createHash("sha256").update(cert.raw).digest("hex") !== pin ||
        !(
          Date.parse(cert.valid_from) <= now && now <= Date.parse(cert.valid_to)
        ) ||
        tls.checkServerIdentity(host, cert)
      ) {
        socket.destroy();
        reject(Error("CERTIFICATE"));
        return;
      }
      resolve(socket);
    });
  });
}

async function request(endpoint, { token, pin, method, body } = {}) {
  const bytes = body === undefined ? null : Buffer.from(JSON.stringify(body));
  if (bytes?.length > MAX) throw Error("单次同步超过 33 MiB");
  const signal = AbortSignal.timeout(token ? 30000 : 10000);
  let socket, response, value;
  try {
    if (pin && pin !== "ca")
      socket = await connectPinned(endpoint, pin, signal);
    const headers = {
      "User-Agent": "J-Personal-CBA-APP",
      Accept: "application/json",
      "Cache-Control": "no-store",
    };
    if (token) headers.Authorization = "Bearer " + token;
    if (bytes) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = bytes.length;
    }
    response = await new Promise((resolve, reject) => {
      const req = https.request(
        endpoint,
        {
          method,
          headers,
          signal,
          ...(socket
            ? { createConnection: () => socket }
            : { agent: false, rejectUnauthorized: true }),
        },
        resolve,
      );
      req.once("error", reject);
      req.end(bytes);
    });
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      if ((size += chunk.length) > MAX) throw Error("SIZE");
      chunks.push(chunk);
    }
    try {
      value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {}
  } catch (e) {
    socket?.destroy();
    if (e.message === "SIZE") throw Error("服务器响应超过 33 MiB");
    if (e.message === "CERTIFICATE" || /CERT|SSL|TLS/.test(e.code || ""))
      throw Error("服务器证书校验失败，请核对地址与设备授权码");
    throw Error(
      token
        ? "云端连接失败，请检查网络与服务地址"
        : "暂时无法检查版本，请稍后重试",
    );
  } finally {
    socket?.destroy();
  }
  const status = response.statusCode;
  return { status, data: value };
}

const path = require("node:path");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const core = require("../src/cloud-core.js");
async function cloudRequest({ url, pin, token, path: route, method, body }) {
  const methods = {
    state: ["GET", "PUT"],
    status: ["GET"],
    devices: ["GET", "POST"],
    revoke: ["POST"],
  };
  if (!Object.hasOwn(methods, route) || !methods[route].includes(method))
    throw Error("不支持的账本操作");
  const parsed = core.parse(url, "cba1." + pin + "." + token, "a".repeat(43));
  return request(new URL(route, parsed.url), { pin, token, method, body });
}
async function checkUpdate() {
  const repo = "GoesM/J-Personal-CBA-APP";
  const { status, data } = await request(
    new URL("https://api.github.com/repos/" + repo + "/releases/latest"),
    { method: "GET" },
  );
  if (status !== 200 || !/^v?\d+\.\d+\.\d+$/.test(data?.tag_name))
    throw Error("无法读取发布信息，请稍后重试");
  return {
    version: data.tag_name.replace(/^v/, ""),
    url: "https://github.com/" + repo + "/releases/latest",
  };
}
// The local replica is already authenticated ciphertext. Only the small pairing
// envelope needs OS encryption. Never put either in the exportable book folder.
class CloudStorage {
  constructor(root, safeStorage) {
    this.root = path.join(root, "cloud");
    this.safe = safeStorage;
  }
  filename(scope) {
    return path.join(
      this.root,
      createHash("sha256").update(JSON.stringify(scope)).digest("hex") +
        ".json",
    );
  }
  ensure() {
    if (
      !this.safe.isEncryptionAvailable() ||
      (process.platform === "linux" &&
        this.safe.getSelectedStorageBackend?.() === "basic_text")
    )
      throw Error("请先启用并解锁系统密钥环，再连接云端。离线记账不受影响。");
  }
  async read(scope) {
    let raw;
    try {
      raw = await fs.readFile(this.filename(scope), "utf8");
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
    this.ensure();
    const { secret, blob } = JSON.parse(raw);
    const saved = JSON.parse(
      this.safe.decryptString(Buffer.from(secret, "base64")),
    );
    if (JSON.stringify(saved.scope) !== JSON.stringify(scope))
      throw Error("本机配对记录与当前账本不匹配");
    return { ...saved.cfg, blob };
  }
  async write(value, scope) {
    const file = this.filename(scope);
    if (value === null) {
      await fs.rm(file, { force: true });
      return;
    }
    this.ensure();
    const { blob, ...cfg } = value;
    const secret = this.safe
      .encryptString(JSON.stringify({ cfg, scope }))
      .toString("base64");
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID() + ".tmp";
    await fs.writeFile(temp, JSON.stringify({ secret, blob }), {
      flag: "wx",
      mode: 0o600,
    });
    await fs.rename(temp, file);
  }
}
module.exports = { cloudRequest, CloudStorage, checkUpdate };
