const fs = require("node:fs/promises");
const { constants, readFileSync } = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt,
} = require("node:crypto");

const derive = promisify(scrypt);
// Format v1 fixes the KDF parameters; never read resource limits from disk.
const KDF = { N: 1 << 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const KEY = Buffer.from("CBA.LOCAL.KEY.1\0");
const SECRET = Buffer.from("CBA.LOCAL.SECRET.1\0");
const SALT_BYTES = 32,
  KEY_BYTES = 32,
  IV_BYTES = 12,
  TAG_BYTES = 16;
const HEADER_BYTES = KEY.length + SALT_BYTES;
const FILE_BYTES = HEADER_BYTES + IV_BYTES + KEY_BYTES + TAG_BYTES;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW || 0);

function beginsWith(data, prefix) {
  return (
    Buffer.isBuffer(data) && data.subarray(0, prefix.length).equals(prefix)
  );
}
function seal(key, header, data) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(header);
  return Buffer.concat([
    header,
    iv,
    cipher.update(data),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
function open(key, packet, header) {
  const start = header.length + IV_BYTES;
  if (!beginsWith(packet, header) || packet.length < start + TAG_BYTES)
    throw Error("本机加密数据格式无效");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    packet.subarray(header.length, start),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(header);
  decipher.setAuthTag(packet.subarray(-TAG_BYTES));
  const bytes = decipher.update(packet.subarray(start, -TAG_BYTES));
  try {
    return Buffer.concat([bytes, decipher.final()]);
  } finally {
    bytes.fill(0);
  }
}

class LocalVault {
  #key = null;
  #record = null;
  #busy = false;
  #invalid = false;

  constructor(root, safeStorage, platform = process.platform) {
    this.file = path.join(root, "local-vault.bin");
    this.system = safeStorage;
    this.linux = platform === "linux";
  }
  #native() {
    if (!this.linux) return true;
    const backend = this.system.getSelectedStorageBackend?.();
    return (
      !!backend &&
      backend !== "basic_text" &&
      backend !== "unknown" &&
      this.system.isEncryptionAvailable()
    );
  }
  #fail() {
    this.#invalid = true;
    this.#key?.fill(0);
    this.#key = null;
    throw Error("本机密钥文件损坏或发生变化，请恢复原文件后重启。");
  }
  async #load() {
    let handle;
    try {
      handle = await fs.open(this.file, READ_FLAGS);
    } catch (error) {
      if (error.code === "ENOENT" && !this.#record) return;
      this.#fail();
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== FILE_BYTES) this.#fail();
      const raw = await handle.readFile();
      if (
        raw.length !== FILE_BYTES ||
        !beginsWith(raw, KEY) ||
        (this.#record && !this.#record.equals(raw))
      )
        this.#fail();
      this.#record = raw;
    } finally {
      await handle.close();
    }
  }
  async status() {
    if (!this.linux) return "system";
    if (this.#invalid) this.#fail();
    await this.#load();
    // A previously configured vault may still hold credentials even when
    // the system keyring has become available since the previous session.
    if (this.#record) return this.#key ? "unlocked" : "locked";
    return this.#native() ? "system" : "setup";
  }
  async #create(record) {
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + "." + randomBytes(16).toString("hex") + ".tmp";
    try {
      const options = { flag: "wx", mode: 0o600, flush: true };
      await fs.writeFile(tmp, record, options);
      try {
        // link is an atomic no-replace operation even across app instances.
        await fs.link(tmp, this.file);
      } catch (error) {
        // Some mounted home directories cannot create links. Even there,
        // never replace existing metadata or use a key before readback.
        if (!["ENOTSUP", "EPERM", "EOPNOTSUPP"].includes(error.code))
          throw error;
        await fs.writeFile(this.file, record, options);
      }
      this.#record = record;
    } catch (error) {
      if (error.code === "EEXIST")
        throw Error("本机口令已经设置，请用原口令解锁。");
      throw error;
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
  async unlock(passphrase) {
    if (this.#busy) throw Error("正在解锁，请稍候。");
    this.#busy = true;
    let password, derived, key;
    try {
      const status = await this.status();
      if (status === "system") return status;
      if (
        typeof passphrase !== "string" ||
        Array.from(passphrase.trim()).length < 12
      )
        throw Error("本机解锁口令至少需要 12 个字符。");
      const header = this.#record
        ? this.#record.subarray(0, HEADER_BYTES)
        : Buffer.concat([KEY, randomBytes(SALT_BYTES)]);
      password = Buffer.from(passphrase, "utf8");
      derived = await derive(
        password,
        header.subarray(KEY.length),
        KEY_BYTES,
        KDF,
      );
      if (status === "setup") {
        key = randomBytes(KEY_BYTES);
        await this.#create(seal(derived, header, key));
      } else {
        try {
          key = open(derived, this.#record, header);
        } catch {
          throw Error("本机口令错误或密钥文件损坏，未更改已保存的凭据。");
        }
      }
      // A different process might have changed the file during scrypt.
      await this.#load();
      this.#key?.fill(0);
      this.#key = key;
      key = null;
      return "unlocked";
    } finally {
      key?.fill(0);
      password?.fill(0);
      derived?.fill(0);
      this.#busy = false;
    }
  }
  isEncryptionAvailable() {
    if (!this.linux) return this.system.isEncryptionAvailable();
    if (this.#invalid) return false;
    return this.#record ? !!this.#key : this.#native();
  }
  getSelectedStorageBackend() {
    if (this.linux && this.#key && !this.#native()) return "local-vault";
    return this.system.getSelectedStorageBackend?.();
  }
  #check() {
    if (this.#invalid) this.#fail();
    if (this.#record && !this.#key) throw Error("请先输入本机口令解锁。");
    if (!this.#record) return;
    // safeStorage is synchronous. Refuse to save credentials to an orphaned
    // key if the file was removed or changed while the app was running.
    try {
      if (this.#record.equals(readFileSync(this.file, { flag: READ_FLAGS })))
        return;
    } catch {
      /* A missing or unreadable file also invalidates the session. */
    }
    this.#fail();
  }
  encryptString(text) {
    this.#check();
    if (this.#native()) return this.system.encryptString(text);
    if (!this.#key) throw Error("请先设置本机解锁口令。");
    return seal(this.#key, SECRET, text);
  }
  decryptString(data) {
    this.#check();
    if (!this.linux || (!beginsWith(data, SECRET) && this.#native()))
      return this.system.decryptString(data);
    if (!this.#key) throw Error("请先输入本机口令解锁。");
    let bytes;
    try {
      bytes = open(this.#key, data, SECRET);
      return bytes.toString("utf8");
    } catch {
      throw Error("无法解密本机凭据，请检查原密钥文件或系统密钥环。");
    } finally {
      bytes?.fill(0);
    }
  }
}
module.exports = { LocalVault };
