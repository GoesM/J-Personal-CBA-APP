const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");

test("长截图按顺序完整分页，保留普通图片并在超过六页时提示分批", async () => {
  const draws = [];
  const sizes = { normal: [100, 80], long: [80, 8193], wide: [16385, 90] };
  class Image {
    async decode() {
      [this.naturalWidth, this.naturalHeight] = sizes[this.src];
    }
  }
  const window = {};
  const document = {
    createElement: () => ({
      getContext: () => ({
        fillRect() {},
        drawImage(img, x, y, width, height) {
          draws.push([img.src, x, y, width, height]);
        },
      }),
      toDataURL: () => "data:image/png;base64,AAAA",
    }),
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "../src/assistant-images.js"), "utf8"),
    { window, document, Image },
  );
  const pages = await window.ledgerImages.prepare(["normal", "long", "wide"]);
  assert.equal(pages[0], "normal");
  assert.equal(pages.length, 6);
  assert.deepEqual(draws, [
    ["long", 0, 0, 80, 4096],
    ["long", 0, 4096, 80, 4097],
    ["wide", 0, 0, 5461, 90],
    ["wide", 5461, 0, 5462, 90],
    ["wide", 10923, 0, 5462, 90],
  ]);
  await assert.rejects(
    window.ledgerImages.prepare(["normal", "long", "wide", "normal"]),
    /超过 6 页/,
  );
  await assert.rejects(
    window.ledgerImages.prepare(["invalid"]),
    /截图无法读取/,
  );
});
