const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalVault } = require("../desktop/local-vault.cjs");
const { CloudStorage } = require("../desktop/cloud.cjs");
const { ModelService } = require("../desktop/ai-service.cjs");

const phrase = "仅供自动化测试的本机解锁口令";
const weakBackend = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "basic_text",
  encryptString: () => assert.fail("不能把凭据交给基本文本后端"),
  decryptString: () => assert.fail("不能用基本文本后端尝试解密"),
};
const native = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptString: (text) => Buffer.from("system:" + text),
  decryptString: (data) => data.toString().slice(7),
};
async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cba-vault-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  return root;
}
test("系统安全存储可用时直接委托系统，不另建本机密钥文件", async (t) => {
  const root = await temporary(t);
  for (const platform of ["win32", "darwin", "linux"]) {
    const vault = new LocalVault(root, native, platform);
    assert.equal(await vault.status(), "system");
    assert.equal(await vault.unlock(phrase), "system");
    assert.equal(vault.isEncryptionAvailable(), true);
    assert.equal(vault.getSelectedStorageBackend(), "gnome_libsecret");
    const secret = vault.encryptString("example");
    assert.deepEqual(secret, native.encryptString("example"));
    assert.equal(vault.decryptString(secret), "example");
  }
  assert.deepEqual(await fs.readdir(root), []);
});
test("Linux 无密钥环可自主设置口令，重启后凭据锁定，错误口令和变更密文均无法解密", async (t) => {
  const root = await temporary(t);
  const vault = new LocalVault(root, weakBackend, "linux");
  assert.equal(await vault.status(), "setup");
  assert.equal(vault.isEncryptionAvailable(), false);
  assert.throws(() => vault.encryptString("blocked"), /设置/);
  for (const short of ["12345678901", "🤔".repeat(8), " ".repeat(20), null])
    await assert.rejects(vault.unlock(short), /12/);
  assert.deepEqual(await fs.readdir(root), []);
  const action = vault.unlock(phrase);
  await assert.rejects(vault.unlock(phrase), /稍候/);
  assert.equal(await action, "unlocked");
  assert.equal(vault.isEncryptionAvailable(), true);
  assert.notEqual(vault.getSelectedStorageBackend(), "basic_text");
  const metadata = await fs.readFile(vault.file);
  assert(!metadata.includes(phrase));
  if (process.platform === "linux")
    assert.equal((await fs.stat(vault.file)).mode & 0o777, 0o600);
  const first = vault.encryptString("账本测试");
  assert(!first.equals(vault.encryptString("账本测试")));
  assert.equal(vault.decryptString(first), "账本测试");
  const scope = ["ledger", "test"];
  const cloud = new CloudStorage(root, vault);
  const cfg = { token: "dummy-cloud-secret", blob: "ciphertext" };
  await cloud.write(cfg, scope);
  const ai = new ModelService(root, vault);
  await ai.configure({
    base: "https://model.example",
    model: "test",
    token: "dummy-ai-secret",
  });
  const protectedModel = await ai.config();
  assert(!JSON.stringify(protectedModel).includes("dummy-ai-secret"));
  const protectedCloud = await fs.readFile(cloud.filename(scope));
  assert(!protectedCloud.includes(cfg.token));
  const reopened = new LocalVault(root, weakBackend, "linux");
  assert.equal(await reopened.status(), "locked");
  assert.equal(reopened.isEncryptionAvailable(), false);
  assert.throws(() => reopened.decryptString(first), /解锁/);
  await assert.rejects(
    reopened.unlock("这是错误的本机口令，仅用于自动化测试"),
    /错误/,
  );
  assert.equal(await reopened.status(), "locked");
  await assert.rejects(
    new CloudStorage(root, reopened).write({ token: "blocked" }, scope),
  );
  assert.deepEqual(await fs.readFile(cloud.filename(scope)), protectedCloud);
  assert.deepEqual(await fs.readFile(reopened.file), metadata);
  await reopened.unlock(phrase);
  assert.equal(await reopened.status(), "unlocked");
  assert.deepEqual(await new CloudStorage(root, reopened).read(scope), cfg);
  assert.equal(
    reopened.decryptString(Buffer.from(protectedModel.secret, "base64")),
    "dummy-ai-secret",
  );
  for (const position of [0, first.length - 1, first.length - 18]) {
    const changed = Buffer.from(first);
    changed[position] ^= 1;
    assert.throws(() => reopened.decryptString(changed), /无法解密/);
  }
  assert.throws(
    () => reopened.decryptString(first.subarray(0, -1)),
    /无法解密/,
  );
  const changed = Buffer.from(metadata);
  changed[changed.length - 1] ^= 1;
  await fs.writeFile(vault.file, changed);
  assert.throws(() => reopened.encryptString("blocked"), /损坏/);
  assert.equal(reopened.isEncryptionAvailable(), false);
  const damaged = new LocalVault(root, weakBackend, "linux");
  await assert.rejects(damaged.unlock(phrase), /损坏/);
  assert.deepEqual(await fs.readFile(vault.file), changed);
});
test("本机密钥文件不完整时不允许重建、写入或切换后端覆盖旧凭据", async (t) => {
  const root = await temporary(t);
  const vault = new LocalVault(root, weakBackend, "linux");
  await fs.writeFile(vault.file, "invalid");
  await assert.rejects(vault.status(), /损坏/);
  await assert.rejects(vault.unlock(phrase), /损坏/);
  assert.throws(() => vault.encryptString("blocked"), /损坏/);
  assert.equal(await fs.readFile(vault.file, "utf8"), "invalid");
});
