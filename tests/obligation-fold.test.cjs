const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const source = (name) =>
  fs.readFileSync(path.join(__dirname, "../src", name), "utf8");

test("往来按方向独立折叠，搜索和重绘保留展开状态与全组余额", async (t) => {
  const dom = new JSDOM(source("index.html"), {
    runScripts: "outside-only",
    url: "https://ledger.test/?page=analysis",
  });
  const w = dom.window;
  t.after(() => w.close());
  const q = (selector) => w.document.querySelector(selector);
  const control = (id) => q(`.obligation-fold[aria-controls="${id}"]`);
  function entry(id, type, kind, amount, party, targetId) {
    return {
      id,
      type,
      date: "2020-03-02",
      description: id,
      amount,
      categoryId: type,
      color: "#abcdef",
      special: [{ id: id + "-part", kind, amount, party, targetId }],
    };
  }
  const initial = JSON.stringify({
    schemaVersion: 2,
    categories: ["income", "expense"].map((type) => ({
      id: type,
      name: type,
      type,
      color: "#abcdef",
      icon: "元",
    })),
    entries: [
      entry("应还", "income", "borrowed", 88.88, "信用方"),
      entry("垫付午餐", "expense", "lent", 32, "小陈"),
      entry("垫付车费", "expense", "lent", 21, "小李"),
      entry("差旅", "expense", "reimbursable", 47, "单位"),
      entry("差旅到账", "income", "reimbursed", 47, "单位", "差旅-part"),
    ],
    finance: {
      initialCapital: 0,
      initialDate: "2020-01-01",
      transfers: [],
      projects: [],
    },
  });
  w.localStorage.setItem("shiguang-ledger-local-v2", initial);
  w.structuredClone = structuredClone;
  w.scrollTo = () => {};
  for (const name of ["accounting.js", "annual-trend.js", "app.js"])
    w.eval(source(name));
  await new Promise((resolve) => setImmediate(resolve));
  q('[data-analysis-tab="obligations"]').click();
  const pay = control("payables-list"),
    receive = control("receivables-list"),
    reimburse = control("reimbursements-list");
  for (const button of [pay, receive, reimburse]) {
    assert.equal(button.tagName, "BUTTON");
    assert.equal(button.type, "button");
    assert.equal(button.tabIndex, 0);
    assert.equal(button.getAttribute("aria-expanded"), "true");
  }
  receive.focus();
  receive.click();
  assert(q("#receivables-list").hidden);
  assert.equal(receive.getAttribute("aria-expanded"), "false");
  assert.match(receive.textContent, /别人欠我/);
  assert.match(receive.textContent, /53\.00/);
  assert(!q("#payables-list").hidden && !q("#reimbursements-list").hidden);
  assert.match(pay.textContent, /88\.88/);
  assert.match(reimburse.textContent, /0\.00/);
  const search = q("#obligations-search");
  search.value = "小陈";
  search.dispatchEvent(new w.Event("input"));
  assert.match(receive.textContent, /匹配 1 笔.*53\.00/);
  assert.match(pay.textContent, /匹配 0 笔.*88\.88/);
  assert.equal(w.document.activeElement, receive);
  assert(q("#receivables-list").hidden);
  receive.click();
  assert.match(q("#receivables-list").textContent, /垫付午餐/);
  assert.doesNotMatch(q("#receivables-list").textContent, /垫付车费/);
  reimburse.click();
  pay.click();
  search.value = "单位";
  search.dispatchEvent(new w.Event("input"));
  assert.match(reimburse.textContent, /匹配 0 笔/);
  q("#obligations-settled").click();
  assert.match(reimburse.textContent, /匹配 1 笔/);
  q('[data-analysis-tab="period"]').click();
  q('[data-period="year"]').click();
  q('[data-analysis-tab="obligations"]').click();
  assert(q("#payables-list").hidden && q("#reimbursements-list").hidden);
  assert(!q("#receivables-list").hidden);
  reimburse.click();
  assert.match(q("#reimbursements-list").textContent, /已结清/);
  assert.equal(w.localStorage.getItem("shiguang-ledger-local-v2"), initial);
});
