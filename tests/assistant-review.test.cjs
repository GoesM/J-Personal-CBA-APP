const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const source = (file) =>
  fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
const nextFrame = () => new Promise((resolve) => setImmediate(resolve));
const categories = [
  { id: "food", type: "expense", name: "餐饮", color: "#778899" },
  { id: "travel", type: "expense", name: "交通", color: "#99aa88" },
  { id: "other", type: "expense", name: "其他", color: "#ee8855" },
  { id: "salary", type: "income", name: "工资", color: "#aabbcc" },
];

function expense(ref, source, time, description, amount, review = {}) {
  return {
    before: null,
    after: {
      id: "test-entry-" + ref,
      type: "expense",
      date: "2026-06-10",
      description,
      amount,
      categoryId: "food",
      color: categories[0].color,
    },
    review: { ref, source, time, ...review },
  };
}

function previewTotals(all) {
  return Object.fromEntries(
    all("#ai-review-result dt").map((term) => [
      term.textContent,
      term.nextElementSibling.textContent,
    ]),
  );
}

async function setup(t, additionalRows = []) {
  const dom = new JSDOM(source("index.html"), {
    url: "https://ledger.test",
    runScripts: "outside-only",
  });
  const w = dom.window,
    q = (selector) => w.document.querySelector(selector),
    all = (selector) => [...w.document.querySelectorAll(selector)];
  t.after(() => w.close());
  w.structuredClone = structuredClone;
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  // 平台交错排列，防止分组展示后把组内序号当作原草稿下标。
  let draft = {
    id: "draft-0",
    changes: [
      expense("A01", "支付宝", "08:05", "早餐", 8.5),
      expense("W01", "微信支付", "09:10", "园区服务", 3, {
        question: "园区这笔是接驳车还是饮料？",
        choices: [
          { label: "接驳车", fields: { categoryId: "travel" } },
          { label: "饮料", fields: { categoryId: "food" } },
        ],
      }),
      expense("A02", "支付宝", "12:40", "午餐", 18),
      expense("A03", "支付宝", "12:40", "重复的午餐", 18, {
        skipReason: "与上一张截图重复",
      }),
      ...additionalRows,
    ],
  };
  const context = { scope: "test-book", chatId: "test-chat" };
  const saves = [],
    turns = [],
    applies = [],
    rendered = [];
  w.ledgerAgentView = {
    ready: async () => {},
    entries: () => [],
    categoryName: (id) => categories.find((c) => c.id === id)?.name,
    categories: () => categories,
    creditParties: () => ["花呗", "美团月付"],
    applied: (state) => rendered.push(state),
  };
  w.ledgerApi = {
    aiInfo: async () => ({ base: "https://model.test", model: "mock" }),
    aiHistory: async () => ({
      ...context,
      history: [],
      proposal: structuredClone(draft),
    }),
    aiSaveDraft: async (request) => {
      saves.push(structuredClone(request));
      for (const { index, fields, choice, resolve } of request.edits) {
        const { after, review } = draft.changes[index];
        Object.assign(after, fields);
        if (choice != null) Object.assign(after, review.choices[choice].fields);
        if (choice != null || resolve) {
          delete review.question;
          delete review.choices;
        }
      }
      draft.id = "draft-" + saves.length;
      return structuredClone(draft);
    },
    aiTurn: async (request) => {
      turns.push(structuredClone(request));
    },
    aiApply: async (request) => {
      applies.push(structuredClone(request));
      const entries = request.items.map(
        ({ index }) => draft.changes[index].after,
      );
      const selected = new Set(request.items.map(({ index }) => index));
      const changes = draft.changes.filter(
        (row, index) =>
          !selected.has(index) &&
          !(request.finishReview && row.review.skipReason),
      );
      draft = changes.length ? { id: "remaining", changes } : null;
      return { entries };
    },
  };
  for (const file of [
    "accounting.js",
    "../node_modules/markdown-it/dist/browser/markdown-it.umd.min.js",
    "assistant-workspace.js",
    "assistant-chats.js",
    "assistant-review.js",
    "assistant.js",
  ])
    w.eval(source(file));
  q("#ai-toggle").click();
  await nextFrame();
  function change(input, value, event = "change") {
    input.value = value;
    input.dispatchEvent(new w.Event(event, { bubbles: true }));
  }
  return {
    q,
    all,
    change,
    context,
    saves,
    turns,
    applies,
    rendered,
    api: w.ledgerApi,
  };
}

test("按平台折叠明细，关键问题通过选项改草稿，预览并确认后才写入且跳过重复行", async (t) => {
  const { q, all, context, saves, turns, applies, rendered } = await setup(t);
  const groups = all("[data-review-source]");
  assert.equal(groups.length, 2);
  const alipay = groups.find((group) => group.textContent.includes("支付宝"));
  assert.match(alipay.textContent, /早餐/);
  assert.match(alipay.textContent, /午餐/);
  assert.doesNotMatch(alipay.textContent, /园区服务/);
  const open = alipay.open;
  alipay.querySelector("summary").click();
  assert.equal(alipay.open, !open);
  assert.match(q("#ai-proposal").textContent, /与上一张截图重复/);
  assert.match(q("#ai-proposal").textContent, /园区这笔是接驳车还是饮料/);
  assert.match(q('[data-review-choice="0"]').textContent, /接驳车/);
  assert.match(q('[data-review-choice="1"]').textContent, /饮料/);
  assert.ok(q("#ai-apply").hidden || q("#ai-apply").disabled);
  q("#ai-apply").click();
  await nextFrame();
  assert.equal(applies.length, 0);
  q('[data-review-choice="0"]').click();
  await nextFrame();
  assert.deepEqual(saves, [
    { ...context, id: "draft-0", edits: [{ index: 1, choice: 0 }] },
  ]);
  assert.equal(turns.length, 0);
  assert.equal(q("[data-review-choice]"), null);
  assert.equal(applies.length, 0);
  q("#ai-review-preview").click();
  await nextFrame();
  assert.equal(applies.length, 0);
  assert.equal(q("#ai-apply").hidden, false);
  assert.equal(q("#ai-apply").disabled, false);
  assert.doesNotMatch(q("#ai-review-result").textContent, /重复的午餐/);
  assert.equal(q("#ai-review-finish").checked, true);
  q("#ai-apply").click();
  await nextFrame();
  assert.equal(applies.length, 1);
  assert.equal(applies[0].scope, context.scope);
  assert.equal(applies[0].chatId, context.chatId);
  assert.equal(applies[0].id, "draft-1");
  assert.equal(applies[0].finishReview, true);
  assert.deepEqual(applies[0].items, [
    { index: 0 },
    { index: 1 },
    { index: 2 },
  ]);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].entries[1].categoryId, "travel");
});

test("未回答的问题和已跳过的行默认不写入，返回核对后可再次预览", async (t) => {
  const { q, applies } = await setup(t);
  q("#ai-review-preview").click();
  await nextFrame();
  assert.equal(q("#ai-review-result").hidden, false);
  assert.match(q("#ai-review-result").textContent, /早餐/);
  assert.doesNotMatch(
    q("#ai-review-result").textContent,
    /园区服务|重复的午餐/,
  );
  assert.equal(q("#ai-review-finish"), null);
  q("#ai-review-back").click();
  assert.equal(q("#ai-review-result").hidden, true);
  assert.equal(q("#ai-apply").hidden, true);
  q("#ai-review-preview").click();
  await nextFrame();
  assert.equal(applies.length, 0);
  q("#ai-apply").click();
  await nextFrame();
  assert.equal(applies.length, 1);
  assert.deepEqual(applies[0].items, [{ index: 0 }, { index: 2 }]);
  assert.ok(!applies[0].finishReview);
  assert.match(q("#ai-proposal").textContent, /园区这笔是接驳车还是饮料/);
});

test("批量改信用付款只影响本平台未跳过的支出，单笔改分类和接受原值均无需请求模型", async (t) => {
  const { q, all, change, saves, applies, turns } = await setup(t);
  const platform = () => q('[data-review-source="支付宝"]');
  platform().open = true;
  change(platform().querySelector("[data-review-payment]"), "花呗");
  platform().querySelector("[data-review-batch]").click();
  await nextFrame();
  assert.deepEqual(saves[0].edits, [
    { index: 0, fields: { credit: { party: "花呗", amount: 8.5 } } },
    { index: 2, fields: { credit: { party: "花呗", amount: 18 } } },
  ]);
  const category = platform().querySelector("[data-review-category]");
  assert.equal(category.querySelector('option[value="salary"]'), null);
  change(category, "other");
  await nextFrame();
  assert.equal(saves[1].id, "draft-1");
  assert.deepEqual(saves[1].edits, [
    { index: 0, fields: { categoryId: "other" } },
  ]);
  q("[data-review-accept]").click();
  await nextFrame();
  assert.equal(saves[2].id, "draft-2");
  assert.deepEqual(saves[2].edits, [{ index: 1, resolve: true }]);
  assert.equal(q("[data-review-choice]"), null);
  q("#ai-review-preview").click();
  const totals = previewTotals(all);
  assert.equal(totals["实际支出"], "¥ 29.50");
  assert.equal(totals["现金流出"], "¥ 3.00");
  assert.equal(turns.length, 0);
  assert.equal(applies.length, 0);
});

test("单笔例外意见带原始编号发给 AI，失败后可带原文重试，全程不直接入账", async (t) => {
  const { q, change, context, turns, applies, api } = await setup(t);
  const send = api.aiTurn;
  api.aiTurn = async (request) => {
    await send(request);
    throw Error("模拟服务中断");
  };
  const platform = q('[data-review-source="支付宝"]');
  platform.open = true;
  platform.querySelector("[data-review-exception]").click();
  await nextFrame();
  q("#assistant-text").value = "其余记录不调整";
  change(q("[data-review-note]"), "早餐是替同学垫付的", "input");
  assert.equal(q("#ai-review-preview").disabled, true);
  assert.equal(turns.length, 0);
  assert.equal(applies.length, 0);
  q("#ai-review-send").click();
  await nextFrame();
  assert.equal(turns.length, 1);
  assert.equal(turns[0].mode, "record");
  assert.equal(turns[0].scope, context.scope);
  assert.equal(turns[0].chatId, context.chatId);
  assert.match(turns[0].text, /其余记录不调整/);
  assert.match(turns[0].text, /A01/);
  assert.match(turns[0].text, /早餐是替同学垫付的/);
  assert.match(q("#assistant-status").textContent, /模拟服务中断/);
  assert.equal(q("#assistant-text").value, "其余记录不调整");
  assert.equal(q("[data-review-note]").value, "早餐是替同学垫付的");
  api.aiTurn = send;
  q("#ai-review-send").click();
  await nextFrame();
  assert.equal(turns.length, 2);
  assert.equal(turns[1].text, turns[0].text);
  assert.equal(q("#assistant-text").value, "");
  assert.ok(!q("[data-review-note]")?.value);
  assert.equal(applies.length, 0);
});

test("多平台长账单默认收起逐笔明细，先显示三个关键问题，展开后可定位原行", async (t) => {
  const pending = Array.from({ length: 5 }, (_, i) =>
    expense("W0" + (i + 2), "微信支付", "16:0" + i, "消费" + i, 5, {
      question: "请核对消费" + i,
    }),
  );
  const { q, all } = await setup(t, pending);
  assert.ok(all("[data-review-source]").every((group) => !group.open));
  assert.equal(all(".review-pending > .review-question").length, 3);
  const more = q(".review-pending details");
  assert.equal(more.open, false);
  more.querySelector("summary").click();
  assert.equal(more.open, true);
  const last = all(".review-pending details .review-question").at(-1);
  assert.match(last.textContent, /请核对消费4/);
  const explain = [...last.querySelectorAll("button")].find(
    (button) => button.textContent === "补充说明",
  );
  explain.click();
  assert.equal(q('[data-review-source="微信支付"]').open, true);
  assert.equal(q('[data-review-source="支付宝"]').open, false);
  assert.equal(q('[data-review-note="8"]').hidden, false);
});

test("收回款漏选同批垫付时提示两笔编号，补选后预览显示关联原项并区分实际收支与现金流", async (t) => {
  const paid = expense("A04", "支付宝", "14:00", "双人拼车", 40.25);
  paid.after.special = [
    { id: "test-advance", kind: "lent", party: "同学甲", amount: 25.25 },
  ];
  const returned = expense("W02", "微信支付", "15:00", "同学返款", 25.25);
  Object.assign(returned.after, {
    type: "income",
    categoryId: "salary",
    color: categories[3].color,
    special: [
      {
        id: "test-repayment",
        kind: "recovered",
        targetId: "test-advance",
        party: "同学甲",
        amount: 25.25,
      },
    ],
  });
  const { q, all, applies } = await setup(t, [paid, returned]);
  q('[data-select="4"]').click();
  assert.equal(q('[data-select="5"]').checked, true);
  q("#ai-review-preview").click();
  await nextFrame();
  assert.equal(q("#ai-review-result").hidden, true);
  assert.equal(q("#ai-review-error").hidden, false);
  assert.match(q("#ai-review-error").textContent, /W02/);
  assert.match(q("#ai-review-error").textContent, /A04/);
  q('[data-select="4"]').click();
  q("#ai-review-preview").click();
  await nextFrame();
  assert.equal(q("#ai-review-result").hidden, false);
  assert.equal(q("#ai-review-error").hidden, true);
  const repayment = all(".review-final-row").find((item) =>
    item.textContent.includes("同学返款"),
  );
  assert.match(repayment.textContent, /双人拼车/);
  assert.doesNotMatch(repayment.textContent, /test-advance/);
  // 两餐共 26.50 元，车费本人承担 15 元，另外垫付的 25.25 元已收回。
  assert.deepEqual(previewTotals(all), {
    实际支出: "¥ 41.50",
    实际收入: "¥ 0.00",
    现金流出: "¥ 66.75",
    现金流入: "¥ 25.25",
  });
  assert.equal(applies.length, 0);
});

test("单笔选择花呗仅更新该笔付款方式和全额信用金额", async (t) => {
  const { q, change, saves, turns, applies } = await setup(t, [
    expense("A04", "支付宝", "16:00", "下午茶", 12.35),
  ]);
  change(q('[data-review-method="4"]'), "花呗");
  await nextFrame();
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].edits, [
    { index: 4, fields: { credit: { party: "花呗", amount: 12.35 } } },
  ]);
  assert.equal(turns.length, 0);
  assert.equal(applies.length, 0);
});

test("集中回答同平台的付款疑问，保留分类疑问和其他平台付款方式", async (t) => {
  const items = [8, 18.54, 25].map((amount, i) =>
    expense(
      i === 2 ? "M01" : "A0" + (4 + i),
      i === 2 ? "美团月付" : "支付宝",
      "15:25",
      "餐饮" + i,
      amount,
      {
        question: "确认付款方式？",
        choices: [
          { label: "即付", fields: { credit: null } },
          { label: "花呗", fields: { credit: { party: "花呗", amount } } },
        ],
      },
    ),
  );
  const { q, change, saves, turns } = await setup(t, items);
  const batch = q(".review-pending .review-payments");
  assert.match(batch.parentElement.textContent, /26\.54/);
  change(batch.querySelector("select"), "花呗");
  batch.querySelector("button").click();
  await nextFrame();
  assert.deepEqual(
    saves[0].edits,
    items.slice(0, 2).map(({ after }, i) => ({
      index: 4 + i,
      fields: { credit: { party: "花呗", amount: after.amount } },
      resolve: true,
    })),
  );
  assert.match(q(".review-pending").textContent, /园区这笔/);
  assert.match(q(".review-pending").textContent, /M01/);
  assert.equal(turns.length, 0);
});

test("逐笔拆分实时计算本人承担金额，超出一分钱禁止确认，修正后保留明细编号和对方", async (t) => {
  const meal = expense("A04", "支付宝", "18:30", "聚餐", 50, {
    question: "请核对垫付和可报销金额",
  });
  const lent = { id: "test-lent", kind: "lent", party: "同学甲", amount: 20 };
  const claim = {
    id: "test-claim",
    kind: "reimbursable",
    party: "项目乙",
    amount: 10,
  };
  meal.after.special = [lent, claim];
  const { q, all, change, saves, turns, applies } = await setup(t, [meal]);
  const inputs = all('.review-split input[type="number"]');
  assert.deepEqual(
    inputs.map((input) => Number(input.value)),
    [20, 10],
  );
  const confirm = q(".review-split button");
  change(inputs[0], "23.47", "input");
  assert.match(q(".review-split").textContent, /16\.53/);
  change(inputs[1], "26.54", "input");
  assert.equal(confirm.disabled, true);
  confirm.click();
  await nextFrame();
  assert.equal(saves.length, 0);
  change(inputs[1], "17.28", "input");
  assert.match(q(".review-split").textContent, /9\.25/);
  assert.equal(confirm.disabled, false);
  confirm.click();
  await nextFrame();
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].edits, [
    {
      index: 4,
      resolve: true,
      fields: {
        special: [
          { ...lent, amount: 23.47 },
          { ...claim, amount: 17.28 },
        ],
      },
    },
  ]);
  assert.doesNotMatch(q("#ai-proposal").textContent, /请核对垫付和可报销金额/);
  assert.equal(turns.length, 0);
  assert.equal(applies.length, 0);
});
