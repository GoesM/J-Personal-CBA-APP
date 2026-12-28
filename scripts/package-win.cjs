const { spawnSync } = require("node:child_process");
const { version } = require("../package.json");
const result = spawnSync(
  process.execPath,
  [
    require.resolve("electron-builder/cli.js"),
    "--win",
    "dir",
    "zip",
    "--x64",
    "--publish",
    "never",
    "--config.directories.output=release/build-" + version,
  ],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
