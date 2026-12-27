const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { validateState } = require("../desktop/storage.cjs");

const source = (name) =>
  fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
const receiptDate = "2025-12-28",
  laterDate = "2026-01-03";
function entry(id, type, date, amount, kind) {
  return {
    id,
    type,
    date,
    amount,
    description: id,
    categoryId: type,
    color: "#99aabb",
    ...(kind
      ? { special: [{ id: id + "-part", kind, party: "甲", amount }] }
      : {}),
  };
}
async function setup(t, entries) {
  let ledger = {
    schemaVersion: 2,
    entries,
    categories: ["income", "expense"].map((type) => ({
      id: type,
      type,
      name: type,
      color: "#99aabb",
      icon: "元",
    })),
    finance: {
      initialCapital: 0,
      initialDate: receiptDate,
      transfers: [],
      projects: [],
    },
  };
  const dom = new JSDOM(source("index.html"), {
    url: "https://ledger.test",
    runScripts: "outside-only",
  });
  const w = dom.window,
    q = (s) => w.document.querySelector(s),
    all = (s) => [...w.document.querySelectorAll(s)];
  t.after(() => w.close());
  w.structuredClone = structuredClone;
  w.scrollTo = () => {};
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.ledgerApi = {
    load: async () => structuredClone(ledger),
    save: async (next) => {
      validateState(next);
      ledger = structuredClone(next);
    },
    info: async () => ({ dataPath: "test", backupPath: "test" }),
    onBeforeClose: () => {},
  };
  for (const name of ["accounting.js", "ledger-tools.js", "app.js"])
    w.eval(source(name));
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  function change(selector, value) {
    const input = q(selector);
    input.value = value;
    input.dispatchEvent(new w.Event("change", { bubbles: true }));
  }
  await tick();
  change("#ledger-month", receiptDate.slice(0, 7));
  return {
    q,
    all,
    change,
    getEntries: () => ledger.entries,
    save: async () => {
      q("#entry-form button[type=submit]").click();
      await tick();
      assert(
        q("#entry-modal").classList.contains("hidden"),
        q("#toast").textContent,
      );
    },
  };
}
test("把已有普通收入关联到之后的可报销支出，保留收入日期、普通收入余款和可编辑关联", async (t) => {
  const { q, all, change, save, getEntries } = await setup(t, [
    entry("单位转账", "income", receiptDate, 100),
    entry("车票", "expense", laterDate, 28, "reimbursable"),
  ]);
  q('[data-entry-edit="单位转账"]').click();
  q('[data-add-special="reimbursed"]').click();
  assert(
    all('[data-special-field="targetId"] option').some(
      (option) => option.value === "车票-part",
    ),
    "单项关联应列出稍后发生的车票支出",
  );
  change('[data-special-field="targetId"]', "车票-part");
  await save();
  const receipt = getEntries().find((e) => e.id === "单位转账");
  assert.equal(receipt.date, receiptDate);
  assert.equal(receipt.amount, 100);
  assert.equal(receipt.special[0].amount, 28);
  assert.equal(receipt.special[0].party, "甲");
  assert.match(q("#ledger-income").textContent, /72\.00/);
  q('[data-entry-edit="单位转账"]').click();
  assert.equal(q('[data-special-field="targetId"]').value, "车票-part");
  assert.equal(q("#entry-date").value, receiptDate);
});
test("先到账的报销款支持批量关联之后两笔支出并逐笔显示", async (t) => {
  const { q, all, change, save, getEntries } = await setup(t, [
    entry("车票", "expense", laterDate, 28, "reimbursable"),
    entry("住宿", "expense", "2026-01-05", 72, "reimbursable"),
  ]);
  q("#top-add").click();
  q('[data-entry-type="income"]').click();
  change("#entry-date", receiptDate);
  q("#entry-amount").value = "100";
  q("#entry-description").value = "差旅预报销";
  q('[data-pick-claims="reimbursed"]').click();
  assert.deepEqual(
    all("#picker-list input")
      .map((e) => e.dataset.claim)
      .sort(),
    ["住宿-part", "车票-part"].sort(),
  );
  q("#picker-all").click();
  assert.match(q("#picker-count").textContent, /2 笔.*100.00/);
  q("#picker-apply").click();
  await save();
  const receipt = getEntries().find((e) => e.description === "差旅预报销");
  assert.equal(receipt.date, receiptDate);
  assert.deepEqual(
    receipt.special.map((p) => [p.targetId, p.amount]).sort(),
    [
      ["车票-part", 28],
      ["住宿-part", 72],
    ].sort(),
  );
  q('[data-entry-edit="' + receipt.id + '"]').click();
  assert.deepEqual(
    all('[data-special-field="targetId"]')
      .map((select) => select.value)
      .sort(),
    ["车票-part", "住宿-part"].sort(),
  );
});
test("还款与收回在单项和批量列表中均保留原账日期限制", async (t) => {
  const { q, all, change } = await setup(t, [
    entry("当日借入", "income", receiptDate, 20, "borrowed"),
    entry("之后借入", "income", laterDate, 20, "borrowed"),
    entry("当日借出", "expense", receiptDate, 30, "lent"),
    entry("之后借出", "expense", laterDate, 30, "lent"),
  ]);
  for (const [type, kind, expected] of [
    ["expense", "repaid", "当日借入-part"],
    ["income", "recovered", "当日借出-part"],
  ]) {
    q("#top-add").click();
    q('[data-entry-type="' + type + '"]').click();
    change("#entry-date", receiptDate);
    q('[data-add-special="' + kind + '"]').click();
    assert.deepEqual(
      all('[data-special-field="targetId"] option')
        .map((o) => o.value)
        .filter(Boolean),
      [expected],
    );
    q('[data-pick-claims="' + kind + '"]').click();
    assert.deepEqual(
      all("#picker-list input").map((e) => e.dataset.claim),
      [expected],
    );
    q("#claim-picker").close();
    q("#entry-form .close-modal").click();
  }
});
