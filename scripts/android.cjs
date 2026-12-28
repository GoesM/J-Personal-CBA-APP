// Android API 26+, no Gradle or dependency downloads. Run at repository root.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  cp = require("node:child_process"),
  crypto = require("node:crypto");
const { version } = require("../package.json");
const windows = process.platform === "win32";
const exe = (name) => name + (windows ? ".exe" : "");
const sdk =
  process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "E:/AndroidSdk";
const jdk = [
  process.env.JAVA_HOME,
  "E:/AndroidStudio/jbr",
  "E:/Android Studio/jbr",
].find((dir) => dir && fs.existsSync(path.join(dir, "bin", exe("javac"))));
if (!jdk) throw Error("请配置 JAVA_HOME（JDK 17 或 21）");
const java = (name) => path.join(jdk, "bin", exe(name));
const tools = path.join(
  sdk,
  "build-tools",
  process.env.CBA_BUILD_TOOLS || "36.1.0",
);
const jar = path.join(
  sdk,
  "platforms",
  process.env.CBA_ANDROID_PLATFORM || "android-36.1",
  "android.jar",
);
const staging = fs.mkdtempSync(path.join(os.tmpdir(), "cba-android-"));
const temp = (...p) => path.join(staging, ...p);
const smoke = process.argv.includes("--smoke");
const initKey = process.argv.includes("--init-signing");
const passEnv = "CBA_ANDROID_PASSWORD";
function run(file, args, secret) {
  const env = { ...process.env, JAVA_HOME: jdk };
  delete env[passEnv];
  if (secret) env[passEnv] = secret;
  const r = cp.spawnSync(file, args, {
    stdio: "inherit",
    env,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error("构建失败 " + path.basename(file));
}
// The password is never a command-line argument, inside an APK, or logged.
// Windows uses DPAPI, CI uses a pre-provisioned keystore and secret.
function protectPassword(plain) {
  if (!windows)
    throw Error("请设置 CBA_ANDROID_KEYSTORE 和 CBA_ANDROID_PASSWORD");
  const script = plain
    ? "$s=ConvertTo-SecureString $env:CBA_ANDROID_PASSWORD -AsPlainText -Force; ConvertFrom-SecureString $s"
    : "$s=ConvertTo-SecureString $env:CBA_ANDROID_PASSWORD; [System.Net.NetworkCredential]::new('', $s).Password";
  const value = plain || fs.readFileSync(passwordFile, "utf8");
  const r = cp.spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$env:PSModulePath = Join-Path $PSHOME 'Modules'; " + script,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, [passEnv]: value },
      windowsHide: true,
    },
  );
  if (r.status !== 0 || !r.stdout.trim()) throw Error("无法访问本机签名凭据");
  return r.stdout.trim();
}
const signingDir = path.resolve("env/android-signing");
const key =
  process.env.CBA_ANDROID_KEYSTORE || path.join(signingDir, "release.p12");
const passwordFile = path.join(signingDir, "password.dpapi");
function signing() {
  if (initKey) {
    if (
      process.env.CBA_ANDROID_KEYSTORE ||
      process.env[passEnv] ||
      fs.existsSync(key) ||
      fs.existsSync(passwordFile)
    )
      throw Error("已有签名凭据，拒绝覆盖");
    const pass = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(signingDir, { recursive: true });
    fs.writeFileSync(passwordFile, protectPassword(pass), { flag: "wx" });
    run(
      java("keytool"),
      [
        "-genkeypair",
        "-keystore",
        key,
        "-storetype",
        "PKCS12",
        "-storepass:env",
        passEnv,
        "-alias",
        "release",
        "-keyalg",
        "RSA",
        "-keysize",
        "3072",
        "-validity",
        "12000",
        "-dname",
        "CN=J Personal CBA",
      ],
      pass,
    );
  }
  if (!fs.existsSync(key))
    throw Error(
      "缺少原有 Android 签名文件。仅首次创立项目时手动执行 --init-signing。",
    );
  return process.env[passEnv] || protectPassword();
}
function build() {
  const secret = signing();
  const [major, minor, patch] = version.split(".").map(Number);
  if (!/^\d+\.\d+\.\d+$/.test(version) || minor >= 1000 || patch >= 1000)
    throw Error("版本号无效");
  const code = major * 1000000 + minor * 1000 + patch;
  const icons = fs
    .readdirSync("src/assets/characters")
    .filter((x) => /^[IE][NS][TF]J$/.test(x));
  for (const dir of ["classes", "res/drawable-nodpi", "assets/src"])
    fs.mkdirSync(temp(dir), { recursive: true });
  const copy = (source, target = source) => {
    const dest = temp("assets", target);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest);
  };
  let aliases = "";
  for (const type of icons) {
    const icon = "src/assets/characters/" + type + "/icon.png";
    copy(icon);
    fs.copyFileSync(
      icon,
      temp("res/drawable-nodpi", type.toLowerCase() + ".png"),
    );
    aliases +=
      '<activity-alias android:name=".Icon' +
      type +
      '" android:targetActivity=".MainActivity" android:enabled="' +
      (type === "INTJ") +
      '" android:exported="true" android:icon="@drawable/' +
      type.toLowerCase() +
      '"><intent-filter><action android:name="android.intent.action.MAIN"/>' +
      '<category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity-alias>\n';
  }
  let manifest = fs
    .readFileSync("android/AndroidManifest.xml", "utf8")
    .replace("<!-- LAUNCHERS -->", aliases)
    .replace("@VERSION_NAME@", version)
    .replace("@VERSION_CODE@", String(code));
  if (smoke)
    manifest = manifest.replace(
      "<application ",
      '<application android:debuggable="true" ',
    );
  fs.writeFileSync(temp("AndroidManifest.xml"), manifest);
  let html = fs
    .readFileSync("src/index.html", "utf8")
    .replace(" · Windows", " · Android")
    .replace(
      "base-uri 'none'",
      "base-uri 'none'; frame-src 'none'; form-action 'none'",
    )
    .replace(
      '<script defer src="./accounting.js">',
      '<script defer src="./bridge.js"></script>\n    <script defer src="./accounting.js">',
    )
    .replace(
      '<script defer src="./assistant-images.js">',
      '<script defer src="./agent-bundle.js"></script>\n    <script defer src="./assistant-images.js">',
    );
  if (!html.includes("ledger-schema.js"))
    html = html.replace(
      '<script defer src="./annual-trend.js">',
      '<script defer src="./ledger-schema.js"></script><script defer src="./annual-trend.js">',
    );
  if (!html.includes("cloud-core.js"))
    html = html.replace(
      '<script defer src="./annual-trend.js">',
      '<script defer src="./cloud-core.js"></script><script defer src="./annual-trend.js">',
    );
  if (!html.includes("mobile.css"))
    html = html.replace(
      "</head>",
      '<link rel="stylesheet" href="./mobile.css"></head>',
    );
  if (!html.includes("mobile.js"))
    html = html.replace(
      "</head>",
      '<script defer src="./mobile.js"></script></head>',
    );
  if (!html.includes("agent-bundle.js") || !html.includes("bridge.js"))
    throw Error("Android 入口缺失");
  for (const [, name] of html.matchAll(
    /(?:src|href)="\.\/([\w.-]+\.(?:js|css))"/g,
  )) {
    if (name !== "bridge.js" && name !== "agent-bundle.js") copy("src/" + name);
  }
  copy("node_modules/markdown-it/dist/browser/markdown-it.umd.min.js");
  copy("node_modules/markdown-it/LICENSE", "notices/markdown-it.txt");
  copy("src/assets/characters/SOURCES.md", "notices/characters.txt");
  fs.writeFileSync(
    temp("assets/src/bridge.js"),
    fs
      .readFileSync("android/bridge.js", "utf8")
      .replace("@VERSION_NAME@", version),
  );
  fs.writeFileSync(
    temp("assets/src/agent-bundle.js"),
    require("./build-android-ai.cjs").buildAndroidAI(),
  );
  fs.writeFileSync(temp("assets/src/index.html"), html);
  const aapt = path.join(tools, exe("aapt2"));
  run(aapt, ["compile", "--dir", temp("res"), "-o", temp("res.zip")]);
  run(aapt, [
    "link",
    temp("res.zip"),
    "-o",
    temp("base.apk"),
    "-I",
    jar,
    "--manifest",
    temp("AndroidManifest.xml"),
  ]);
  const sources = fs
    .readdirSync("android/src")
    .filter((x) => x.endsWith(".java"))
    .map((file) => {
      let code = fs.readFileSync(path.resolve("android/src", file), "utf8");
      if (smoke && file === "MainActivity.java")
        code = code.replace(
          "web = new WebView(this);",
          "WebView.setWebContentsDebuggingEnabled(true); web = new WebView(this);",
        );
      fs.writeFileSync(temp(file), code);
      return temp(file);
    });
  run(java("javac"), [
    "-encoding",
    "UTF-8",
    "-source",
    "8",
    "-target",
    "8",
    "-classpath",
    jar,
    "-d",
    temp("classes"),
    ...sources,
  ]);
  run(java("jar"), ["cf", temp("code.jar"), "-C", temp("classes"), "."]);
  run(java("java"), [
    "-cp",
    path.join(tools, "lib/d8.jar"),
    "com.android.tools.r8.D8",
    "--lib",
    jar,
    "--min-api",
    "26",
    "--output",
    staging,
    temp("code.jar"),
  ]);
  run(java("jar"), [
    "uf",
    temp("base.apk"),
    "-C",
    staging,
    "classes.dex",
    "-C",
    staging,
    "assets",
  ]);
  run(path.join(tools, exe("zipalign")), [
    "-f",
    "4",
    temp("base.apk"),
    temp("aligned.apk"),
  ]);
  const outDir = smoke ? "env/Android-qa" : "release";
  fs.mkdirSync(outDir, { recursive: true });
  const output = path.resolve(
    outDir,
    smoke ? "android-test.apk" : "J-Personal-CBA-" + version + "-Android.apk",
  );
  const signer = ["-jar", path.join(tools, "lib/apksigner.jar")];
  run(
    java("java"),
    [
      ...signer,
      "sign",
      "--ks",
      key,
      "--ks-pass",
      "env:" + passEnv,
      "--ks-key-alias",
      "release",
      "--v4-signing-enabled",
      "false",
      "--out",
      temp("signed.apk"),
      temp("aligned.apk"),
    ],
    secret,
  );
  run(java("java"), [
    ...signer,
    "verify",
    "--verbose",
    "--print-certs",
    temp("signed.apk"),
  ]);
  fs.copyFileSync(temp("signed.apk"), output);
  console.log("Android", version, output);
}
try {
  build();
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
