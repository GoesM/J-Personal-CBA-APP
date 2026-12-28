const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const tls = require("node:tls");
const {
  CloudStorage,
  cloudRequest,
  checkUpdate,
} = require("../desktop/cloud.cjs");
const { newKey } = require("../src/cloud-core.js");

// Opaque handles can only be resolved by this mock OS account.
function account() {
  const vault = new Map();
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString(value) {
      const handle = randomBytes(32);
      vault.set(handle.toString("hex"), value);
      return handle;
    },
    decryptString(handle) {
      const id = handle.toString("hex");
      if (!vault.has(id)) throw Error("当前用户无法读取此凭据");
      return vault.get(id);
    },
  };
}

async function isolated(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "jcba-scope-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const safe = account();
  return { root, safe, store: new CloudStorage(root, safe) };
}
const config = () => ({
  url: "https://ledger.example.org/cba/",
  pin: "ca",
  token: newKey(),
  key: newKey(),
  bookId: "b".repeat(32),
  revision: 2,
  blob: randomBytes(64).toString("base64"),
});
const scope = ["private-ledger-folder", "generation-a"];

test("每个账本路径和代次独立配对，退出只移除当前连接，不把恢复密钥明文写盘", async (t) => {
  const { root, safe, store } = await isolated(t);
  const other = ["different-folder", scope[1]];
  const changedGeneration = [scope[0], "generation-b"];
  const cfg = config(),
    cfg2 = config();
  assert.equal(await store.read(scope), null);
  await store.write(cfg, scope);
  assert.equal(await store.read(other), null);
  assert.equal(await store.read(changedGeneration), null);
  const file = store.filename(scope);
  const raw = await fs.readFile(file, "utf8");
  for (const secret of [cfg.token, cfg.key, cfg.url, ...scope]) {
    assert.equal(raw.includes(secret), false);
    assert.equal(file.includes(secret), false);
  }
  assert.equal(JSON.parse(raw).blob, cfg.blob);
  const reopened = new CloudStorage(root, safe);
  assert.deepEqual(await reopened.read([...scope]), cfg);
  await reopened.write(cfg2, other);
  await reopened.write({ ...cfg, revision: 3 }, scope);
  assert.equal((await store.read(scope)).revision, 3);
  assert.equal((await fs.readdir(path.dirname(file))).length, 2);
  await store.write(null, scope);
  assert.equal(await store.read(scope), null);
  assert.deepEqual(await store.read(other), cfg2);
});

test("误复制本机配对文件、切换系统账户、密钥环不可用时拒绝加载", async (t) => {
  const { root, store, safe } = await isolated(t);
  const other = [scope[0], "generation-b"];
  const cfg = config();
  await store.write(cfg, scope);
  await fs.copyFile(store.filename(scope), store.filename(other));
  await assert.rejects(store.read(other), /不匹配/);
  await assert.rejects(new CloudStorage(root, account()).read(scope));
  safe.isEncryptionAvailable = () => false;
  await assert.rejects(store.read(scope), /密钥环/);
  await assert.rejects(store.write(config(), scope), /密钥环/);
  // An offline book with no pairing must still open, even without a keyring.
  assert.equal(await store.read(["offline", "1"]), null);
  safe.isEncryptionAvailable = () => true;
  assert.deepEqual(await store.read(scope), cfg);
});

test("Linux basic_text 后端不能用于保存设备授权", async (t) => {
  const { safe, store } = await isolated(t);
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    safe.getSelectedStorageBackend = () => "basic_text";
    await assert.rejects(store.write(config(), scope), /密钥环/);
    assert.equal(await store.read(scope), null);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

function mockTransport(t, reply) {
  const calls = [];
  t.mock.method(https, "request", (endpoint, options, receive) => {
    const req = new EventEmitter();
    req.end = (bytes) => {
      calls.push({
        endpoint: endpoint.href,
        ...options,
        body: bytes && JSON.parse(bytes.toString()),
      });
      const result = reply();
      const response = [Buffer.from(JSON.stringify(result.data))];
      response.statusCode = result.status;
      receive(response);
    };
    return req;
  });
  return calls;
}

test("桌面同步接口仅支持预定义路由和方法，凭据只通过授权头发送，不跟随重定向", async (t) => {
  const cfg = config();
  const calls = mockTransport(t, () => ({
    status: 307,
    data: { href: "https://invalid.example.org/" },
  }));
  const input = {
    ...cfg,
    method: "POST",
    path: "devices",
    body: { name: "测试设备" },
  };
  for (const invalid of [
    { path: "../state" },
    { path: "__proto__" },
    { path: "https://invalid.example.org/" },
    { method: "DELETE" },
    { path: "status" },
    { token: "invalid" },
    { url: "http://example.org/cba" },
  ])
    await assert.rejects(cloudRequest({ ...input, ...invalid }));
  assert.equal(calls.length, 0);
  const result = await cloudRequest(input);
  assert.equal(result.status, 307);
  assert.equal(calls.length, 1);
  const sent = calls[0];
  assert.equal(sent.endpoint, cfg.url + "devices");
  assert.equal(sent.method, "POST");
  assert.equal(sent.headers.Authorization, "Bearer " + cfg.token);
  assert.equal(
    sent.headers["Content-Length"],
    Buffer.byteLength(JSON.stringify(input.body)),
  );
  assert.equal(sent.rejectUnauthorized, true);
  assert.deepEqual(sent.body, input.body);
  assert.ok(!JSON.stringify(sent).includes(cfg.key));
});

test("私有证书的指纹、地址或有效期有误时，发出请求头之前终止", async (t) => {
  const cfg = config();
  const certificate = {
    raw: randomBytes(64),
    subjectaltname: "DNS:ledger.example.org",
    valid_from: new Date(Date.now() - 3600000).toUTCString(),
    valid_to: new Date(Date.now() + 3600000).toUTCString(),
  };
  const pin = createHash("sha256").update(certificate.raw).digest("hex");
  const input = { ...cfg, pin, path: "status", method: "GET" };
  const calls = mockTransport(t, () => ({
    status: 200,
    data: { revision: 3 },
  }));
  let peer, socket;
  t.mock.method(tls, "connect", () => {
    socket = new EventEmitter();
    socket.getPeerCertificate = () => peer;
    socket.destroy = () => {
      socket.destroyed = true;
    };
    queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  for (const diff of [
    { raw: randomBytes(64) },
    { subjectaltname: "DNS:other.example.org" },
    { valid_to: new Date(0).toUTCString() },
    { valid_from: new Date(Date.now() + 300000).toUTCString() },
  ]) {
    peer = { ...certificate, ...diff };
    await assert.rejects(cloudRequest(input), /证书/);
    assert.equal(socket.destroyed, true);
    assert.equal(calls.length, 0);
  }
  peer = certificate;
  assert.equal((await cloudRequest(input)).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].createConnection(), socket);
  assert.equal(socket.destroyed, true);
});

test("检查新版本使用固定仓库地址，不发送配对信息，不使用远端指定的跳转目标", async (t) => {
  const data = { tag_name: "v1.2.3", html_url: "https://invalid.example.org/" };
  const calls = mockTransport(t, () => ({ status: 200, data }));
  assert.deepEqual(await checkUpdate(), {
    version: "1.2.3",
    url: "https://github.com/GoesM/J-Personal-CBA-APP/releases/latest",
  });
  assert.equal(
    calls[0].endpoint,
    "https://api.github.com/repos/GoesM/J-Personal-CBA-APP/releases/latest",
  );
  assert.equal(calls[0].headers.Authorization, undefined);
  data.tag_name = "invalid";
  await assert.rejects(checkUpdate());
});
