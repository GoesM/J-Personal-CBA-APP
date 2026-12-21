const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const html = fs.readFileSync(path.join(__dirname, "../src/index.html"), "utf8");
const script = fs.readFileSync(path.join(__dirname, "../src/app.js"), "utf8");
const accountingScript = fs.readFileSync(
  path.join(__dirname, "../src/accounting.js"),
  "utf8",
);
const { validateState } = require("../desktop/storage.cjs");
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

test("形象选择立即更新且记忆，保存失败保持原形象", async () => {
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const { window } = dom;
  window.scrollTo = () => {};
  window.structuredClone = structuredClone;
  window.eval(accountingScript);
  window.eval(script);
  await tick();
  const $ = (s) => window.document.querySelector(s);
  assert.equal(window.document.querySelectorAll(".character-option").length, 8);
  $('[data-type="ENFJ"]').click();
  await tick();
  assert.equal(window.localStorage.getItem("shiguang-appearance"), "ENFJ");
  assert.match($("#app-character").src, /ENFJ/);
  assert.equal($('[data-type="ENFJ"]').getAttribute("aria-pressed"), "true");
  window.ledgerApi = {
    setAppearance: async () => {
      throw new Error("disk full");
    },
  };
  $('[data-type="ISTJ"]').click();
  await tick();
  assert.match($("#app-character").src, /ENFJ/);
  assert.match($("#character-status").textContent, /保存失败/);
  assert.equal($('[data-type="ISTJ"]').disabled, false);
  dom.window.close();
});

test("已赎回项目自动显示单利年化与实际持有天数，包含盈亏、闰年和同日赎回", async () => {
  const project = (id, investedDate, redeemedDate, redeemedAmount) => ({
    id,
    name: id,
    form: "定期",
    invested: 1000,
    investedDate,
    redeemedDate,
    redeemedAmount,
    currentValue: redeemedAmount,
    maturityDate: "",
    annualRate: null,
    status: "redeemed",
  });
  let state = {
    schemaVersion: 2,
    categories: [],
    entries: [],
    analysisPreferences: { excludedCategoryIds: [] },
    finance: {
      initialCapital: 10000,
      initialDate: "2024-01-01",
      transfers: [],
      projects: [
        project("盈利一年", "2025-10-01", "2026-10-01", 1100),
        project("持有180天", "2026-04-04", "2026-10-01", 1050),
        project("亏损一年", "2025-10-01", "2026-10-01", 900),
        project("保本一年", "2025-10-01", "2026-10-01", 1000),
        project("跨闰年", "2024-01-01", "2025-01-01", 1100),
        project("同日赎回", "2026-10-01", "2026-10-01", 1001),
        project("全额亏损", "2025-10-01", "2026-10-01", 0),
        {
          ...project("赎回操作", "2025-10-01", "2026-10-01", 1100),
          status: "active",
          annualRate: 20,
        },
      ],
    },
  };
  validateState(state);
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const { window } = dom;
  const $ = (s) => window.document.querySelector(s);
  let saves = 0;
  window.scrollTo = () => {};
  window.structuredClone = structuredClone;
  window.ledgerApi = {
    load: async () => structuredClone(state),
    save: async (next) => {
      validateState(next);
      state = structuredClone(next);
      saves++;
    },
    info: async () => ({
      dataPath: "D:\\test-ledger",
      backupPath: "D:\\test-ledger\\backups",
    }),
    onBeforeClose: () => {},
    closeReady: () => {},
  };
  window.eval(accountingScript);
  window.eval(script);
  await tick();
  $('[data-page="finance"]').click();
  assert.equal($(".project-realized-yield"), null);
  $('[data-project-filter="redeemed"]').click();
  const cards = () => [...window.document.querySelectorAll(".project-card")];
  for (const [name, days, rate] of [
    ["盈利一年", 365, "10.00%"],
    ["持有180天", 180, "10.14%"],
    ["亏损一年", 365, "-10.00%"],
    ["保本一年", 365, "0.00%"],
    ["跨闰年", 366, "9.97%"],
    ["全额亏损", 365, "-100.00%"],
  ]) {
    const card = cards().find(
      (c) => c.querySelector(".project-title strong").textContent === name,
    );
    assert.equal(
      card.querySelector(".project-realized-yield strong").textContent,
      rate,
    );
    assert(card.textContent.includes(`持有 ${days} 天`));
  }
  const sameDay = cards().find((c) => c.textContent.includes("同日赎回"));
  assert.equal(
    sameDay.querySelector(".project-realized-yield strong").textContent,
    "无法计算",
  );
  assert(sameDay.textContent.includes("持有不足 1 天"));
  assert.equal(saves, 0, "查看历史项目只计算显示，不改写账本");
  $('[data-project-filter="active"]').click();
  $('[data-project-redeem="赎回操作"]').click();
  $("#redeem-date").value = "2026-10-01";
  $("#redeem-amount").value = "1100";
  $("#redeem-form").dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await tick();
  $('[data-project-filter="redeemed"]').click();
  const redeemed = cards().find(
    (c) => c.querySelector(".project-title strong").textContent === "赎回操作",
  );
  assert(redeemed.textContent.includes("参考年化 20%"));
  assert.equal(
    redeemed.querySelector(".project-realized-yield strong").textContent,
    "10.00%",
  );
  assert.equal(
    state.finance.projects.find((p) => p.id === "赎回操作").annualRate,
    20,
  );
  dom.window.close();
});

test("录入多人垫付与花呗、从分析页部分收回、关联报销、阻止破坏关联", async () => {
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const { window } = dom;
  const $ = (s) => window.document.querySelector(s);
  let saved;
  window.scrollTo = () => {};
  window.structuredClone = structuredClone;
  window.ledgerApi = {
    load: async () => null,
    save: async (state) => {
      validateState(state);
      saved = structuredClone(state);
    },
    info: async () => ({
      dataPath: "D:\\ledger",
      backupPath: "D:\\ledger\\backups",
    }),
    onBeforeClose: () => {},
    closeReady: () => {},
  };
  window.eval(accountingScript);
  window.eval(script);
  await tick();
  const input = (element, value) => {
    element.value = value;
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const submit = async () => {
    $("#entry-form").dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await tick();
  };
  $("#top-add").click();
  input($("#entry-amount"), "100");
  $("#entry-description").value = "四人聚餐";
  for (const [i, party] of ["A", "B", "C"].entries()) {
    $('[data-add-special="lent"]').click();
    input($(`[data-special-index="${i}"] [data-special-field="party"]`), party);
    input($(`[data-special-index="${i}"] [data-special-field="amount"]`), "25");
  }
  $("#entry-credit-enabled").checked = true;
  $("#entry-credit-enabled").dispatchEvent(
    new window.Event("change", { bubbles: true }),
  );
  input($("#entry-credit-party"), "花呗");
  assert($("#entry-split-preview").textContent.includes("自己的实际支出"));
  assert($("#entry-split-preview").textContent.includes("25.00"));
  await submit();
  assert.equal(saved.entries.length, 1);
  assert.equal(saved.entries[0].special.length, 3);
  assert.equal(saved.entries[0].credit.amount, 100);
  assert($("#ledger-expense").textContent.includes("25.00"));
  $('[data-page="analysis"]').click();
  assert($("#payables-list").textContent.includes("花呗"));
  assert($("#receivables-list").textContent.includes("A"));
  const firstClaim = saved.entries[0].special[0].id;
  $(`[data-settle="${firstClaim}"]`).click();
  input($("#entry-amount"), "10");
  input($('[data-special-field="amount"]'), "10");
  await submit();
  assert.equal(saved.entries.length, 2);
  assert.equal(saved.entries[1].special[0].targetId, firstClaim);
  assert($("#receivables-list").textContent.includes("15.00"));
  assert($("#analysis-income").textContent.includes("0.00"));
  assert.equal($("#analysis-basis"), null);
  assert($("#analysis-income").textContent.includes("0.00"));
  assert($("#analysis-expense").textContent.includes("25.00"));
  assert($("#receivable-flow").textContent.includes("75.00"));
  assert($("#receivable-flow").textContent.includes("10.00"));
  assert($("#payable-flow").textContent.includes("100.00"));
  $("#top-add").click();
  input($("#entry-amount"), "60");
  $("#entry-description").value = "出差车费";
  $('[data-add-special="reimbursable"]').click();
  await submit();
  assert.equal(saved.entries.length, 3);
  const reimbursement = saved.entries[2].special[0].id;
  $(`[data-settle="${reimbursement}"]`).click();
  await submit();
  assert.equal(saved.entries.length, 4);
  assert.equal(saved.entries[3].special[0].targetId, reimbursement);
  assert($("#reimbursement-flow").textContent.includes("120.00"));
  assert($("#reimbursement-flow").textContent.includes("50.0%"));
  assert($("#analysis-income").textContent.includes("0.00"));
  assert($("#analysis-expense").textContent.includes("25.00"));
  $("#ledger-category").value = "system:reimbursed";
  $("#ledger-category").dispatchEvent(
    new window.Event("change", { bubbles: true }),
  );
  assert.equal($("#record-count").textContent, "1");
  $("#ledger-category").value = "all";
  $("#ledger-category").dispatchEvent(
    new window.Event("change", { bubbles: true }),
  );
  assert(!$("#reimbursements-list").textContent.includes("出差车费"));
  $("#obligations-settled").checked = true;
  $("#obligations-settled").dispatchEvent(
    new window.Event("change", { bubbles: true }),
  );
  assert($("#reimbursements-list").textContent.includes("已到账"));
  assert($("#reimbursements-list").textContent.includes("已结清"));
  $(`[data-entry-delete="${saved.entries[0].id}"]`).click();
  $("#confirm-delete").click();
  await tick();
  assert.equal(saved.entries.length, 4);
  assert($("#toast").textContent.includes("关联了“"));
  const originalId = saved.entries[0].id;
  $(`[data-entry-edit="${originalId}"]`).click();
  input($('[data-special-index="0"] [data-special-field="amount"]'), "5");
  await submit();
  assert($("#toast").textContent.includes("累计"));
  assert.equal(saved.entries[0].special[0].amount, 25);
  input($('[data-special-index="0"] [data-special-field="amount"]'), "25");
  $("#entry-description").value = "四人聚餐补充备注";
  await submit();
  const edited = saved.entries.find((e) => e.id === originalId);
  assert.equal(edited.special[0].id, firstClaim);
  assert.equal(edited.credit.amount, 100);
  assert($("#receivables-list").textContent.includes("15.00"));
  dom.window.close();
});

test("删除重复花呗借入时在确认框告知还款转关联并一起保存", async () => {
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const { window } = dom;
  const $ = (selector) => window.document.querySelector(selector);
  const entry = (id, type, amount, date, special = []) => ({
    id,
    type,
    amount,
    date,
    categoryId: type,
    description: id,
    color: "#e7f0e6",
    special,
  });
  const credit = entry("credit", "expense", 1200, "2026-09-15");
  credit.credit = { party: "花呗", amount: 1200 };
  const duplicate = entry("duplicate", "income", 1000, "2026-09-30", [
    { id: "loan", kind: "borrowed", party: "花呗", amount: 1000 },
  ]);
  const repayment = entry("repayment", "expense", 200, "2026-09-30", [
    {
      id: "paid",
      kind: "repaid",
      party: "花呗",
      amount: 200,
      targetId: "loan",
    },
  ]);
  let saved = {
    schemaVersion: 2,
    categories: ["expense", "income"].map((type) => ({
      id: type,
      type,
      name: type,
      color: "#e7f0e6",
      icon: "◌",
    })),
    entries: [credit, duplicate, repayment],
    finance: {
      initialCapital: 0,
      initialDate: "2026-01-01",
      transfers: [],
      projects: [],
    },
    analysisPreferences: { excludedCategoryIds: [] },
  };
  window.scrollTo = () => {};
  window.structuredClone = structuredClone;
  window.ledgerApi = {
    load: async () => structuredClone(saved),
    save: async (state) => {
      validateState(state);
      saved = structuredClone(state);
    },
    info: async () => ({
      dataPath: "D:\\ledger",
      backupPath: "D:\\ledger\\backups",
    }),
    onBeforeClose: () => {},
    closeReady: () => {},
  };
  window.eval(accountingScript);
  window.eval(script);
  await tick();
  $("#ledger-month").value = "2026-09";
  $("#ledger-month").dispatchEvent(
    new window.Event("change", { bubbles: true }),
  );
  $('[data-entry-delete="duplicate"]').click();
  assert($("#confirm-copy").textContent.includes("还款将转关联"));
  $("#confirm-delete").click();
  await tick();
  assert.equal(saved.entries.length, 2);
  assert.equal(
    saved.entries.find((item) => item.id === "repayment").special[0].targetId,
    "credit:credit",
  );
  assert($("#toast").textContent.includes("已转关联"));
  dom.window.close();
});

test("空白账本、收支记录、理财资金池与备份入口", async () => {
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const { window } = dom;
  const $ = (selector) => window.document.querySelector(selector);
  let saved = null;
  window.scrollTo = () => {};
  window.structuredClone = structuredClone;
  window.ledgerApi = {
    load: async () => null,
    save: async (value) => {
      saved = structuredClone(value);
    },
    info: async () => ({
      dataPath: "C:\\test\\ledger",
      backupPath: "C:\\test\\backups",
    }),
    moveLedger: async () => ({
      state: saved,
      info: {
        dataPath: "D:\\books\\history",
        backupPath: "D:\\books\\backups",
      },
    }),
    switchLedger: async () => ({
      state: {
        ...saved,
        categories: saved.categories.map((item, index) =>
          index === 0 ? { ...item, name: "食" } : item,
        ),
        entries: [],
        finance: { ...saved.finance, projects: [] },
      },
      info: {
        dataPath: "D:\\other\\ledger",
        backupPath: "D:\\other\\backups",
      },
    }),
    onBeforeClose: () => {},
    closeReady: () => {},
    exportBackup: async () => true,
    importBackup: async () => null,
    openDataFolder: async () => true,
  };
  window.eval(accountingScript);
  window.eval(script);
  await tick();
  assert.equal(saved.entries.length, 0);
  assert.equal(saved.finance.initialCapital, 0);
  assert.equal($("#record-count").textContent, "0");
  assert.equal(
    new Set(
      [...window.document.querySelectorAll("[id]")].map(
        (element) => element.id,
      ),
    ).size,
    window.document.querySelectorAll("[id]").length,
  );

  $("#top-add").click();
  $("#entry-amount").value = "12.50";
  $("#entry-description").value = "测试午餐";
  $("#entry-form").dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await tick();
  assert.equal(saved.entries[0].amount, 12.5);
  assert($("#ledger-list").textContent.includes("测试午餐"));

  $('[data-page="finance"]').click();
  $("#edit-capital").click();
  $("#capital-amount").value = "100";
  $("#capital-form").dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await tick();
  assert($("#finance-pool").textContent.includes("100.00"));

  $("#add-project").click();
  $("#project-name").value = "测试定期";
  $("#project-kind").value = "定期";
  $("#project-invested").value = "120";
  $("#project-value").value = "121";
  $("#project-form").dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await tick();
  assert.equal(saved.finance.projects.length, 0);
  assert($("#toast").textContent.includes("负数"));

  $("#project-invested").value = "80";
  $("#project-value").value = "81";
  $("#project-form").dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await tick();
  assert.equal(saved.finance.projects.length, 1);
  assert($("#finance-pool").textContent.includes("20.00"));

  $('[data-page="settings"]').click();
  assert($("#page-settings").classList.contains("active"));
  assert($("#data-path").textContent.includes("ledger"));
  $("#move-ledger").click();
  await tick();
  assert.equal($("#data-path").textContent, "D:\\books\\history");
  $("#switch-ledger").click();
  await tick();
  assert.equal($("#data-path").textContent, "D:\\other\\ledger");
  assert.equal($("#record-count").textContent, "0");
  assert($(".category-sections").textContent.includes("食"));
  dom.window.close();
});

test("配置路径失效时提供恢复入口且不保存空账本", async () => {
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const { window } = dom;
  const $ = (selector) => window.document.querySelector(selector);
  let savedCount = 0;
  window.scrollTo = () => {};
  window.structuredClone = structuredClone;
  window.ledgerApi = {
    load: async () => {
      throw new Error("已设置的账本文件不存在");
    },
    save: async () => {
      savedCount++;
    },
    switchLedger: async () => ({
      state: {
        schemaVersion: 2,
        categories: [],
        entries: [],
        finance: {
          initialCapital: 0,
          initialDate: "2026-10-01",
          transfers: [],
          projects: [],
        },
      },
      info: {
        dataPath: "D:\\recovered\\ledger",
        backupPath: "D:\\recovered\\backups",
      },
    }),
    onBeforeClose: () => {},
    closeReady: () => {},
  };
  window.eval(accountingScript);
  window.eval(script);
  await tick();
  assert($(".recovery-backdrop"));
  assert.equal(savedCount, 0);
  $("#choose-ledger").click();
  await tick();
  assert.equal($(".recovery-backdrop"), null);
  assert.equal($("#data-path").textContent, "D:\\recovered\\ledger");
  assert.equal(savedCount, 0);
  dom.window.close();
});

test("占比图按勾选类别计算，并记住当前账本的选择", async () => {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  let saved = {
    schemaVersion: 2,
    categories: [
      { id: "food", name: "食", type: "expense", color: "#e3a681", icon: "食" },
      {
        id: "travel",
        name: "行",
        type: "expense",
        color: "#87ad8f",
        icon: "行",
      },
      {
        id: "salary",
        name: "劳务",
        type: "income",
        color: "#8ba9cf",
        icon: "劳",
      },
    ],
    entries: [
      {
        id: "e1",
        type: "expense",
        date,
        categoryId: "food",
        description: "午餐",
        amount: 10,
        color: "#e7f0e6",
      },
      {
        id: "e2",
        type: "expense",
        date,
        categoryId: "travel",
        description: "车费",
        amount: 30,
        color: "#e7f0e6",
      },
      {
        id: "e3",
        type: "income",
        date,
        categoryId: "salary",
        description: "劳务",
        amount: 100,
        color: "#e7f0e6",
      },
    ],
    finance: {
      initialCapital: 0,
      initialDate: date,
      transfers: [],
      projects: [],
    },
    analysisPreferences: { excludedCategoryIds: [] },
  };
  const open = async () => {
    const dom = new JSDOM(html, {
      url: "http://localhost/",
      runScripts: "dangerously",
    });
    dom.window.scrollTo = () => {};
    dom.window.structuredClone = structuredClone;
    dom.window.ledgerApi = {
      load: async () => structuredClone(saved),
      save: async (state) => {
        saved = structuredClone(state);
      },
      info: async () => ({
        dataPath: "D:\\ledger",
        backupPath: "D:\\ledger\\backups",
      }),
      onBeforeClose: () => {},
      closeReady: () => {},
    };
    dom.window.eval(accountingScript);
    dom.window.eval(script);
    await tick();
    dom.window.document.querySelector('[data-page="analysis"]').click();
    return dom;
  };
  const dom = await open();
  const $ = (selector) => dom.window.document.querySelector(selector);
  assert($("#expense-distribution").textContent.includes("40.00"));
  const food = $('[data-distribution-category="food"]');
  assert(
    food
      .closest("label")
      .querySelector(".category-share")
      .textContent.includes("25%"),
  );
  food.checked = false;
  food.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  await tick();
  assert.deepEqual(saved.analysisPreferences.excludedCategoryIds, ["food"]);
  assert($("#expense-distribution").textContent.includes("30.00"));
  assert(!$("#expense-distribution").textContent.includes("食"));
  assert.equal(
    $('[data-distribution-category="food"]')
      .closest("label")
      .querySelector(".category-share"),
    null,
  );
  assert.equal($("#analysis-note"), null);
  assert($("#analysis-expense").textContent.includes("40.00"));
  $(
    '[data-distribution-action="none"][data-distribution-type="income"]',
  ).click();
  await tick();
  assert($("#income-distribution").textContent.includes("尚未选择"));
  $("#analysis-month").value = "2027-02";
  $("#analysis-month").dispatchEvent(
    new dom.window.Event("change", { bubbles: true }),
  );
  assert.equal(dom.window.document.querySelectorAll(".trend-group").length, 4);
  assert($("#trend-chart").textContent.includes("2027-02-22 至 2027-02-28"));
  assert($(".trend-bar").getAttribute("aria-label").includes("收入"));
  dom.window.close();

  const reopened = await open();
  assert.equal(
    reopened.window.document.querySelector(
      '[data-distribution-category="food"]',
    ).checked,
    false,
  );
  assert.equal(
    reopened.window.document.querySelector(
      '[data-distribution-category="salary"]',
    ).checked,
    false,
  );
  reopened.window.close();
});

test("关联新项置顶、排除已选原账目，取消或移除后可重新选择", async () => {
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const w = dom.window;
  w.scrollTo = () => {};
  w.structuredClone = structuredClone;
  w.eval(accountingScript);
  w.eval(script);
  await tick();
  const $ = (s) => w.document.querySelector(s);
  const change = (el, value) => {
    el.value = value;
    el.dispatchEvent(new w.Event("change", { bubbles: true }));
  };
  const input = (el, value) => {
    el.value = value;
    el.dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  const select = (i) => $(`[data-special-index="${i}"] select`);
  try {
    for (const [origin, settlement, type] of [
      ["borrowed", "repaid", "income"],
      ["lent", "recovered", "expense"],
      ["reimbursable", "reimbursed", "expense"],
    ]) {
      $("#top-add").click();
      $(`[data-entry-type="${type}"]`).click();
      input($("#entry-amount"), "100");
      $("#entry-description").value = origin;
      $(`[data-add-special="${origin}"]`).click();
      input($('[data-special-field="party"]'), "测试对方");
      $("#entry-form").dispatchEvent(
        new w.Event("submit", { bubbles: true, cancelable: true }),
      );
      await tick();
      $("#top-add").click();
      $(
        `[data-entry-type="${type === "income" ? "expense" : "income"}"]`,
      ).click();
      input($("#entry-amount"), "100");
      $(`[data-add-special="${settlement}"]`).click();
      const target = select(0).options[1].value;
      change(select(0), target);
      $(`[data-add-special="${settlement}"]`).click();
      assert.equal(
        $("#entry-special-rows").firstElementChild.dataset.specialIndex,
        "1",
      );
      assert.equal(w.document.activeElement, select(1));
      assert(![...select(1).options].some((o) => o.value === target));
      assert.equal(select(0).value, target);
      change(select(0), "");
      assert([...select(1).options].some((o) => o.value === target));
      change(select(1), target);
      assert(![...select(0).options].some((o) => o.value === target));
      $('[data-remove-special="1"]').click();
      assert([...select(0).options].some((o) => o.value === target));
    }
  } finally {
    w.close();
  }
});

test("类别自动染色、现金流、今日余额与分组常用方设置", async () => {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const make = (id, type, amount, extra = {}) => ({
    id,
    type,
    amount,
    date,
    categoryId: type,
    description: id,
    color: "#ffffff",
    ...extra,
  });
  let saved = {
    schemaVersion: 2,
    categories: ["income", "expense"].map((type) => ({
      id: type,
      name: type,
      type,
      color: "#123456",
      icon: "◌",
    })),
    entries: [
      make("信用消费", "expense", 100, {
        credit: { party: "花呗", amount: 100 },
      }),
      make("还款", "expense", 40, {
        special: [
          {
            id: "p",
            kind: "repaid",
            party: "花呗",
            amount: 40,
            targetId: "信用消费:credit",
          },
        ],
      }),
      make("垫付", "expense", 24, {
        special: [{ id: "l", kind: "lent", party: "朋友", amount: 12 }],
      }),
      make("收回", "income", 5, {
        special: [
          {
            id: "r",
            kind: "recovered",
            party: "朋友",
            amount: 5,
            targetId: "l",
          },
        ],
      }),
      make("差旅", "expense", 10, {
        special: [{ id: "t", kind: "reimbursable", party: "公司", amount: 10 }],
      }),
      make("未来借款", "income", 900, {
        date: "2099-01-01",
        special: [
          { id: "future", kind: "borrowed", party: "未来", amount: 900 },
        ],
      }),
    ],
    finance: {
      initialCapital: 0,
      initialDate: date,
      transfers: [],
      projects: [],
    },
    analysisPreferences: { excludedCategoryIds: [] },
  };
  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "dangerously",
  });
  const w = dom.window;
  w.scrollTo = () => {};
  w.structuredClone = structuredClone;
  w.ledgerApi = {
    load: async () => structuredClone(saved),
    save: async (s) => {
      validateState(s);
      saved = structuredClone(s);
    },
    info: async () => ({}),
    onBeforeClose: () => {},
  };
  w.eval(accountingScript);
  w.eval(fs.readFileSync(path.join(__dirname, "../src/annual-trend.js"), "utf8"));
  w.eval(script);
  await tick();
  const $ = (s) => w.document.querySelector(s);
  const emit = (selector, value, type = "change") => {
    const el = $(selector);
    el.value = value;
    el.dispatchEvent(new w.Event(type, { bubbles: true }));
  };
  try {
    assert.equal(
      $(".entry-row").style.getPropertyValue("--entry-category-color"),
      "#123456",
    );
    assert.equal($("#entry-colors"), null);
    assert.match($("#analysis-cash-in").textContent, /5.00/);
    assert.match($("#analysis-cash-out").textContent, /74.00/);
    assert.match($("#analysis-expense").textContent, /112.00/);
    const creditBadge = $('#page-ledger [data-flow-kind="credit"]');
    assert(creditBadge);
    assert(!/[↗↙]/.test(creditBadge.textContent));
    assert.match($("#page-ledger").textContent, /部分结清/);
    assert.match(
      $('#page-ledger [data-flow-kind="lent"]').textContent,
      /↗ 借出/,
    );
    const styleForm = $('[data-flow-style="receivable"]');
    styleForm.elements.hex.value = "#ef1234";
    styleForm.dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await tick();
    assert.equal(saved.flowStyles.receivable, "#ef1234");
    assert.equal(
      $('#page-ledger [data-flow-kind="lent"]').style.getPropertyValue(
        "--flow-color",
      ),
      "#ef1234",
    );
    assert.match($("#receivable-flow .donut").getAttribute("style"), /#ef1234/);
    assert.equal(
      $('#page-ledger [data-flow-kind="credit"]').style.getPropertyValue(
        "--flow-color",
      ),
      "#8864b4",
    );
    $('[data-flow-reset="receivable"]').click();
    await tick();
    assert.equal(saved.flowStyles.receivable, "#cc7938");
    const balances = $("#obligations-summary").textContent;
    assert.match(balances, /60.00/);
    assert(!$("#payables-list").textContent.includes("未来借款"));
    emit("#analysis-month", "2020-01");
    assert.equal($("#obligations-summary").textContent, balances);
    $('[data-analysis-tab="obligations"]').click();
    assert($("#analysis-period-content").classList.contains("hidden"));
    assert(!$("#analysis-obligations-content").classList.contains("hidden"));
    assert($(".analysis-controls").classList.contains("hidden"));
    $('[data-period="year"]').click();
    assert.equal($("#obligations-summary").textContent, balances);
    $('[data-category-edit="expense"]').click();
    emit("#category-color-hex", "#abcdef", "input");
    $("#category-form").dispatchEvent(
      new w.Event("submit", { bubbles: true, cancelable: true }),
    );
    await tick();
    assert.equal(
      saved.categories.find((c) => c.id === "expense").color,
      "#abcdef",
    );
    assert.equal(
      $(".entry-row").style.getPropertyValue("--entry-category-color"),
      "#abcdef",
    );
    $("#top-add").click();
    assert.match($("#credit-suggestions").innerHTML, /花呗/);
    assert(!$("#credit-suggestions").innerHTML.includes("朋友"));
    assert.match($("#reimbursement-suggestions").innerHTML, /公司/);
    assert(!$("#reimbursement-suggestions").innerHTML.includes("花呗"));
    emit("#party-name", "新信用卡", "input");
    $('[data-party-manage="pin"]').click();
    await tick();
    assert.equal($("#credit-suggestions").firstElementChild.value, "新信用卡");
    const quick = [...w.document.querySelectorAll(".party-quick button")].find(
      (b) => b.textContent.includes("新信用卡"),
    );
    quick.click();
    assert.equal($("#entry-credit-party").value, "新信用卡");
    emit("#party-name", "花呗", "input");
    $('[data-party-manage="hide"]').click();
    await tick();
    assert(!$("#credit-suggestions").innerHTML.includes("花呗"));
    assert.deepEqual(saved.partyPreferences.credit.hidden, ["花呗"]);
    $('[data-party-manage="restore"]').click();
    await tick();
    assert.match($("#credit-suggestions").innerHTML, /花呗/);
    emit("#party-group", "reimbursement");
    emit("#party-name", "新单位", "input");
    $('[data-party-manage="pin"]').click();
    await tick();
    assert.match($("#reimbursement-suggestions").innerHTML, /新单位/);
    assert(!$("#credit-suggestions").innerHTML.includes("新单位"));
  } finally {
    w.close();
  }
});

test("共编草稿复用记账表单，部分字段、信用付款、关联与取消均留在草稿中", async () => {
  const dom = new JSDOM(html, {
    url: "https://ledger.test",
    runScripts: "outside-only",
  });
  const w = dom.window,
    q = (selector) => w.document.querySelector(selector);
  const edit = (
    entry,
    changes = [],
    onSave = (next) => {
      result = structuredClone(next);
    },
  ) => w.ledgerAgentView.editDraft(entry, { changes, onSave });
  const input = (selector, value) => {
    const field = q(selector);
    field.value = value;
    field.dispatchEvent(new w.Event("input", { bubbles: true }));
    field.dispatchEvent(new w.Event("change", { bubbles: true }));
  };
  const submit = () => q("#entry-form button[type=submit]").click();
  let result;
  try {
    w.structuredClone = structuredClone;
    w.scrollTo = () => {};
    w.eval(accountingScript);
    w.eval(script);
    await tick();
    edit({ id: "row" });
    assert.equal(q("#entry-date").value, "");
    assert.equal(q("#entry-type").value, "");
    assert.equal(q("#entry-category").value, "");
    input("#entry-description", "聚餐");
    submit();
    await tick();
    assert.deepEqual(result, { id: "row", description: "聚餐" });
    edit(result);
    q('[data-entry-type="expense"]').click();
    input("#entry-category", "food");
    input("#entry-date", "2026-12-01");
    q('[data-add-special="lent"]').click();
    input('[data-special-field="party"]', "A");
    submit();
    await tick();
    assert(!("amount" in result) && !("amount" in result.special[0]));
    edit(result);
    input("#entry-amount", "80");
    input('[data-special-field="amount"]', "30");
    q("#entry-credit-enabled").click();
    input("#entry-credit-party", "月付");
    submit();
    await tick();
    assert.equal(result.amount, 80);
    assert.deepEqual(result.credit, { party: "月付", amount: 80 });
    assert.equal(result.special[0].amount, 30);
    const origin = result;
    edit(
      {
        id: "repayment",
        date: "2026-12-02",
        amount: 72,
        description: "还月付",
        type: "expense",
        categoryId: "food",
      },
      [{ after: origin }],
    );
    q('[data-add-special="repaid"]').click();
    input('[data-special-field="targetId"]', "row:credit");
    q("[data-close-balance]").click();
    submit();
    await tick();
    assert.equal(result.special[0].targetId, "row:credit");
    assert.equal(result.special[0].amount, 72);
    assert.equal(result.special[0].principal, 80);
    assert.equal(result.special[0].party, "月付");
    const savedResult = result;
    edit(origin);
    q('[data-entry-type="income"]').click();
    q("#entry-form .close-modal").click();
    assert.equal(savedResult, result);
    assert.equal(q("#record-count").textContent, "0");
    assert.equal(w.localStorage.getItem("shiguang-ledger-local-v2"), null);
    edit(origin, [], async () => {
      throw new Error("草稿版本已更新");
    });
    submit();
    await tick();
    assert(!q("#entry-modal").classList.contains("hidden"));
    assert.match(q("#toast").textContent, /草稿版本/);
    w.dispatchEvent(new w.Event("ledger-scope-changed"));
    assert(q("#entry-modal").classList.contains("hidden"));
    q("#top-add").click();
    assert.equal(q("#entry-form button[type=submit]").textContent, "保存账目");
    assert.equal(q("#entry-form").noValidate, false);
  } finally {
    w.close();
  }
});
