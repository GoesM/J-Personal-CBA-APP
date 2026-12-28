const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const metadata = require("../package.json");
const read = (file) =>
  fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("三端显示同一正式名称，更名不改变现有配置目录和 Android 应用标识", () => {
  const name = metadata.build.productName;
  assert.equal(name, "J人-记账APP");
  assert.equal(metadata.name, "j-personal-cba-app");
  assert.equal(metadata.build.appId, "cn.goesm.jpersonalcba");
  const { document } = new JSDOM(read("src/index.html")).window;
  assert.equal(document.title, name);
  for (const selector of [".brand strong", ".mobile-brand", "#update-label"]) {
    assert.equal(document.querySelector(selector).textContent.trim(), name);
  }
  const manifest = read("android/AndroidManifest.xml");
  assert.ok(manifest.includes('android:label="' + name + '"'));
  assert.ok(manifest.includes('package="' + metadata.build.appId + '"'));
  assert.ok(
    read("README.md")
      .split(/\r?\n/)
      .includes("# " + name),
  );
});
