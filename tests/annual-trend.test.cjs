const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { validateState } = require("../desktop/storage.cjs");

const source = (name) =>
  fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
const categories = ["income", "expense"].map((type) => ({
  id: type,
  name: type === "income" ? "收入" : "消费",
  type,
  icon: "元",
  color: "#8ba9cf",
}));
function entry(id, date, type, amount, extra = {}) {
  return {
    id,
    date,
    type,
    amount,
    categoryId: type,
    description: id,
    color: "#8ba9cf",
    ...extra,
  };
}
function scenario() {
  return [
    entry("去年", "2027-12-30", "income", 600),
    entry("工资", "2028-01-05", "income", 100),
    entry("混合信用消费", "2028-01-05", "expense", 80.3, {
      credit: { party: "月付", amount: 80.3 },
      special: [
        { id: "垫付", kind: "lent", party: "朋友", amount: 30.1 },
        { id: "待报销", kind: "reimbursable", party: "单位", amount: 10.08 },
      ],
    }),
    entry("优惠结清", "2028-02-03", "expense", 70, {
      special: [
        {
          id: "结算",
          kind: "repaid",
          party: "月付",
          amount: 70,
          principal: 80.3,
          targetId: "混合信用消费:credit",
        },
      ],
    }),
    entry("垫付收回及报销", "2028-02-10", "income", 40.18, {
      special: [
        {
          id: "收回",
          kind: "recovered",
          party: "朋友",
          amount: 30.1,
          targetId: "垫付",
        },
        {
          id: "报销",
          kind: "reimbursed",
          party: "单位",
          amount: 10.08,
          targetId: "待报销",
        },
      ],
    }),
    entry("二月生活费", "2028-02-29", "expense", 70.33),
    entry("三月收入", "2028-03-01", "income", 2),
    entry("三月消费", "2028-03-01", "expense", 2),
    entry("未来月份仅有借入本金", "2028-10-10", "income", 50, {
      special: [
        { id: "十月借款", kind: "borrowed", party: "朋友", amount: 50 },
      ],
    }),
    entry("已登记未来收入", "2028-12-31", "income", 3),
  ];
}
async function open(t, entries = []) {
  const dom = new JSDOM(source("index.html"), {
    runScripts: "outside-only",
    url: "https://local.test/",
  });
  const w = dom.window;
  t.after(() => w.close());
  const NativeDate = w.Date,
    now = new NativeDate(2028, 2, 10, 12).getTime();
  w.Date = class extends NativeDate {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  };
  w.structuredClone = structuredClone;
  w.scrollTo = () => {};
  w.localStorage.setItem(
    "shiguang-ledger-local-v2",
    JSON.stringify(
      validateState({
        schemaVersion: 2,
        categories,
        entries,
        finance: {
          initialCapital: 0,
          initialDate: "2027-01-01",
          projects: [],
          transfers: [],
        },
      }),
    ),
  );
  for (const script of ["accounting.js", "annual-trend.js", "app.js"])
    w.eval(source(script));
  await new Promise((resolve) => setImmediate(resolve));
  const $ = (s) => w.document.querySelector(s),
    all = (s) => Array.from(w.document.querySelectorAll(s));
  $('[data-page="analysis"]').click();
  $('[data-period="year"]').click();
  const pointValues = () =>
    new Map(
      all(".annual-net-plot circle[data-month]").map((e) => [
        Number(e.dataset.month),
        Number(e.dataset.value),
      ]),
    );
  return { w, $, all, pointValues };
}

test("年度曲线按实际收支逐分计算，拆出本金、计入优惠，十二月累计与总览一致", async (t) => {
  const { $, all, pointValues, w } = await open(t, scenario());
  assert.equal($("#annual-trend-panel").hidden, false);
  assert.equal($("#analysis-year").value, "2028");
  assert.deepEqual(
    all("button[data-trend-month]").map((el) => Number(el.dataset.trendMonth)),
    Array.from({ length: 12 }, (_, i) => i),
  );
  assert.deepEqual(
    [...pointValues()],
    [
      [0, 59.88],
      [1, -60.03],
      [2, 0],
      [9, 0],
      [11, 3],
    ],
  );
  const y = (month) =>
    Number(
      $('.annual-net-plot circle[data-month="' + month + '"]').getAttribute(
        "cy",
      ),
    );
  assert(
    y(0) < y(2) && y(2) < y(1),
    "正结余、零结余、负结余应依次落在不同高度",
  );
  assert.match($("#analysis-net").textContent, /2\.85/);
  assert.match($("#analysis-income").textContent, /115\.30/);
  assert.match($("#analysis-expense").textContent, /112\.45/);
  assert.match($("#analysis-cash-out").textContent, /142\.33/);
  $('[data-trend-month="1"]').click();
  const detail = $(".annual-trend-readout").textContent;
  assert.match(detail, /10\.30/);
  assert.match(detail, /70\.33/);
  assert.match(detail, /60\.03/);
  // Excluding every ordinary category affects the donuts only.
  $(
    '[data-distribution-action="none"][data-distribution-type="expense"]',
  ).click();
  $(
    '[data-distribution-action="none"][data-distribution-type="income"]',
  ).click();
  assert.deepEqual(
    [...pointValues()],
    [
      [0, 59.88],
      [1, -60.03],
      [2, 0],
      [9, 0],
      [11, 3],
    ],
  );
  $('[data-trend-mode="cumulative"]').click();
  assert.equal(
    $('[data-trend-mode="cumulative"]').getAttribute("aria-pressed"),
    "true",
  );
  assert.deepEqual(
    [...pointValues()],
    [
      [0, 59.88],
      [1, -0.15],
      [2, -0.15],
      [9, -0.15],
      [11, 2.85],
    ],
  );
  $('[data-trend-month="3"]').click();
  assert.match($(".annual-trend-readout").textContent, /尚无记录/);
  $('[data-trend-month="11"]').click();
  assert.match($(".annual-trend-readout").textContent, /2\.85/);
  $("#analysis-year").value = "2027";
  $("#analysis-year").dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.equal(pointValues().get(0), 0);
  assert.equal(pointValues().get(11), 600);
  assert.match($("#analysis-net").textContent, /600\.00/);
});

test("空年和每周视图：空状态、月度切换及闰年周边界", async (t) => {
  const { $, all, w } = await open(t);
  assert($(".annual-trend-empty"));
  assert.match($("#analysis-net").textContent, /0\.00/);
  assert.doesNotMatch($("#analysis-status").textContent, /结余为正|结余为负/);
  $('[data-period="month"]').click();
  assert($("#annual-trend-panel").hidden);
  assert.equal($("#trend-title").textContent, "每周收支");
  $("#analysis-month").value = "2028-02";
  $("#analysis-month").dispatchEvent(new w.Event("change", { bubbles: true }));
  assert.equal(all("#trend-chart .trend-group").length, 5);
  assert.match(
    all("#trend-chart .trend-group").at(-1).textContent,
    /2028-02-29 至 2028-02-29/,
  );
});
