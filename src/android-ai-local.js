// Included by scripts/build-android-ai.cjs in the trusted, local WebView.
// The native bridge encrypts the whole record with Android Keystore before
// writing it. No token, chat, or draft goes to localStorage.
const native = (method, args) => window.ledgerNative(method, args);
const read = async (name, fallback) =>
  (await native("aiRead", name)) ?? fallback;
const write = (name, value) => native("aiWrite", { name, value });
const usageFile = "ai-usage.json";
const loadUsage = () => read(usageFile, []);
function localId(key) {
  const id = Array.isArray(key) ? key[1] : key;
  if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id))
    throw Error("账本或 AI 对话编号无效");
  return id;
}
async function digest(text) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
module.exports = {
  read,
  write,
  localId,
  digest,
  join: (...parts) => parts.filter(Boolean).join("."),
  remove: (name) => write(name, null),
  randomUUID: () => crypto.randomUUID(),
  loadUsage,
  appendUsage: async (_, row) =>
    write(usageFile, [...(await loadUsage()), row]),
  replaceUsage: (_, rows) => write(usageFile, rows),
  // These data are protected as part of ai-settings.json by aiWrite / aiRead.
  protectToken: (_, token) => token,
  revealToken: (_, token) => token,
};
