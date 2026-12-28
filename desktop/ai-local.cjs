// Device-local storage and credentials. Android supplies a Keystore-backed
// implementation of this interface, with no dependency on Electron or Node.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const digest = (text) => createHash("sha256").update(text).digest("hex");
const localId = (key) => digest(JSON.stringify(key));

async function readText(file, fallback) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}
async function read(file, fallback) {
  const data = await readText(file, null);
  return data === null ? fallback : JSON.parse(data);
}
async function writeText(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, data, { flag: "wx", mode: 0o600 });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
async function appendUsage(root, row) {
  await fs.mkdir(root, { recursive: true });
  await fs.appendFile(
    path.join(root, "ai-usage.jsonl"),
    JSON.stringify(row) + "\n",
    { mode: 0o600 },
  );
}
async function loadUsage(root) {
  const data = await readText(path.join(root, "ai-usage.jsonl"), "");
  return data
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
function replaceUsage(root, rows) {
  return writeText(
    path.join(root, "ai-usage.jsonl"),
    rows.map((row) => JSON.stringify(row) + "\n").join(""),
  );
}
function checkKeyring(secure) {
  if (
    !secure.isEncryptionAvailable() ||
    secure.getSelectedStorageBackend?.() === "basic_text"
  )
    throw Error("请先启用系统密钥环或安全存储，当前系统无法加密保存 Token。");
}
function protectToken(secure, token) {
  checkKeyring(secure);
  return secure.encryptString(token).toString("base64");
}
function revealToken(secure, secret) {
  checkKeyring(secure);
  return secure.decryptString(Buffer.from(secret, "base64"));
}
module.exports = {
  join: path.join,
  digest,
  localId,
  randomUUID,
  read,
  write: (file, data) => writeText(file, JSON.stringify(data)),
  remove: (file) => fs.rm(file, { force: true }),
  appendUsage,
  loadUsage,
  replaceUsage,
  protectToken,
  revealToken,
};
