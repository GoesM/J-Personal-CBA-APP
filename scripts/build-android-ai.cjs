// Package only the shared agent, never the Electron bridge or any local data.
// Statically composed functions also work with a CSP that forbids eval.
const fs = require("node:fs");
const path = require("node:path");

function buildAndroidAI() {
  const source = (name) =>
    fs.readFileSync(path.join(__dirname, "..", name), "utf8");
  const entries = [
    ["./ai-local.cjs", "src/android-ai-local.js"],
    ["./ai-service.cjs", "desktop/ai-service.cjs"],
    ["./draft-review.cjs", "desktop/draft-review.cjs"],
    ["./ledger-agent.cjs", "desktop/ledger-agent.cjs"],
    ["./android-ai.js", "src/android-ai.js"],
  ];
  return [
    '(() => { "use strict";',
    'const modules = new Map([["../src/accounting.js", window.LedgerAccounting], ["./storage.cjs", window.LedgerSchema]]);',
    'const require = id => { if (!modules.get(id)) throw Error("缺少 AI 依赖 " + id); return modules.get(id) };',
    ...entries.map(([key, file]) =>
      [
        "{ const module = {exports:{}}; (function (require,module) {",
        source(file),
        "})(require,module);",
        "modules.set(" + JSON.stringify(key) + ",module.exports); }",
      ].join("\n"),
    ),
    "})();",
  ].join("\n");
}

if (require.main === module) {
  const target = process.argv[2];
  if (!target) throw Error("请提供 Android AI 脚本的输出文件名");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buildAndroidAI());
}
module.exports = { buildAndroidAI };
