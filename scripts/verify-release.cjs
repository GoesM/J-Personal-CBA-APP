// Verify embedded files, not only versioned archive names. No publishing here.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const asar = require("@electron/asar");
const { version } = require("../package.json");
const base = "J-Personal-CBA-" + version;
const archives = [
  "build-" + version + "/" + base + "-win-x64.zip",
  "linux-" + version + "/" + base + "-linux-x64.tar.gz",
  base + "-Android.apk",
].map((f) => path.resolve("release", f));
const dir = path.resolve("release", "v" + version);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jcba-verify-"));
function check(value, why) {
  if (!value) throw Error(why);
}
try {
  execFileSync(
    "python",
    ["-B", "scripts/verify-archives.py", tmp, version, ...archives],
    { stdio: "inherit" },
  );
  const files = ["src", "desktop"].flatMap((folder) =>
    fs
      .readdirSync(folder, { recursive: true })
      .map((f) => path.join(folder, f))
      .filter((f) => fs.statSync(f).isFile()),
  );
  for (const platform of ["win", "linux"]) {
    const pkg = path.join(tmp, platform + ".asar");
    check(
      JSON.parse(asar.extractFile(pkg, "package.json")).version === version,
      "Version mismatch",
    );
    for (const f of files)
      check(
        asar.extractFile(pkg, f).equals(fs.readFileSync(f)),
        platform + " stale file " + f,
      );
    for (const f of asar.listPackage(pkg))
      check(
        !/(?:^|[/\\])(?:env|server|backups|generations|ai-chats|storage-location\.json|ai-settings\.json|ledger\.json|ai-usage\.jsonl)(?:[/\\]|$)|\.(?:p12|jks|dpapi|sqlite3)$/i.test(
          f,
        ),
        "Private resource in desktop package",
      );
  }
  const sums = [];
  fs.mkdirSync(dir, { recursive: true });
  for (const src of archives) {
    const name = path.basename(src);
    fs.copyFileSync(src, path.join(dir, name));
    sums.push(
      createHash("sha256")
        .update(fs.readFileSync(path.join(dir, name)))
        .digest("hex") +
        "  " +
        name,
    );
  }
  fs.writeFileSync(path.join(dir, "SHA256SUMS.txt"), sums.join("\n") + "\n");
  console.log("Verified three-platform release v" + version);
} finally {
  for (const name of ["win.asar", "linux.asar"])
    fs.rmSync(path.join(tmp, name), { force: true });
  fs.rmdirSync(tmp);
}
