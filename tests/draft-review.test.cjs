const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LedgerAgent } = require("../desktop/ledger-agent.cjs");
const { LedgerStore } = require("../desktop/storage.cjs");
const A = require("../src/accounting.js");

const book = ["核对测试", "gen"];
const expense = {
  type: "expense",
  categoryId: "daily",
  date: "2026-12-07",
  description: "房租",
  amount: 3600,
};
const create = (review, fields = {}) => ({
  action: "create",
  fields: { ...expense, ...fields },
  review,
});
const pending = {
  source: "微信支付",
  ref: "W01",
  time: "09:15",
  question: "租金是否包含替室友垫付的部分？",
  choices: [
    {
      label: "替小王垫 1800 元",
      fields: {
        special: [{ id: "rent", kind: "lent", party: "小王", amount: 1800 }],
      },
    },
    { label: "全部自己付", fields: { special: [] } },
  ],
};
async function fixture(t, entries = []) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ledger-review-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new LedgerStore(path.join(root, "ledger"));
  await store.save({
    schemaVersion: 2,
    entries,
    categories: [
      {
        id: "daily",
        name: "生活",
        type: "expense",
        color: "#112233",
        icon: "支",
      },
      {
        id: "other",
        name: "其他",
        type: "income",
        color: "#223344",
        icon: "收",
      },
    ],
    finance: {
      initialCapital: 0,
      initialDate: "2026-01-01",
      projects: [],
      transfers: [],
    },
  });
  const requests = [],
    replies = [];
  const open = () =>
    new LedgerAgent(root, {
      config: async () => ({ model: "test" }),
      chat: async (_, messages, tools) => {
        requests.push(structuredClone({ messages, tools }));
        assert(replies.length, "模型没有预设的下一轮回复");
        return {
          tool_calls: [
            {
              id: "plan",
              type: "function",
              function: {
                name: "propose_entries",
                arguments: JSON.stringify({
                  changes: replies.shift(),
                  reason: "请核对",
                }),
              },
            },
          ],
        };
      },
    });
  const agent = open();
  const { chatId } = await agent.view(book);
  const turn = async (...plans) => {
    replies.push(...plans);
    return (
      await agent.turn(book, await store.load(), {
        chatId,
        mode: "record",
        text: "整理本批账单",
      })
    ).proposal;
  };
  const save = async (id, edits) =>
    agent.saveEdit(book, await store.load(), { chatId, id, edits });
  const apply = (id, indices, finishReview) =>
    agent.apply(book, store, {
      chatId,
      id,
      items: indices.map((index) => ({ index })),
      finishReview,
    });
  return { agent, chatId, store, open, requests, turn, save, apply };
}

test("部分写入不得清除尚未回答的行，即使客户端误传了结束核对", async (t) => {
  const { turn, apply, agent } = await fixture(t);
  const p = await turn([
    create(pending),
    create({ source: "支付宝" }, { description: "早餐", amount: 15 }),
  ]);
  const state = await apply(p.id, [1], true);
  assert.deepEqual(
    state.entries.map((e) => e.description),
    ["早餐"],
  );
  assert.deepEqual(
    (await agent.draft(book)).changes.map((r) => r.review),
    [pending],
  );
});

test("逐笔核对跨轮保留来源、编号、人工修订和选项结果，拒绝未决或已跳过行入账", async (t) => {
  const { turn, save, apply, requests, store, open, agent } = await fixture(t);
  const first = await turn([
    create(pending),
    create(
      { source: "支付宝", time: "19:03", skipReason: "已全额退款" },
      { description: "外卖" },
    ),
    create({ question: "支付方式？" }, { description: "杂货" }),
  ]);
  const schema = requests[0].tools.find(
    (t) => t.function.name === "propose_entries",
  ).function.parameters.properties.changes.items.properties;
  assert.deepEqual(
    schema.review.properties.choices.items.properties.fields,
    schema.fields,
  );
  assert.equal(schema.review.additionalProperties, false);
  assert.match(requests[0].messages[0].content, /M01:credit/);
  assert.deepEqual(first.changes[0].review, pending);
  assert.equal(first.changes[1].review.ref, "A01");
  await assert.rejects(apply(first.id, [0], true), /待核对/);
  await assert.rejects(apply(first.id, [1]), /已跳过/);
  await assert.rejects(agent.apply(book, store, first.id), /待核对/);
  const revised = await save(first.id, [
    { index: 0, fields: { description: "合租公寓房租" } },
    { index: 2, resolve: true },
  ]);
  assert.deepEqual(revised.changes[0].review, pending);
  assert(!revised.changes[2].review.question);
  await assert.rejects(save(first.id, [{ index: 0, choice: 0 }]), /失效/);
  const chosen = await save(revised.id, [
    { index: 0, choice: 0 },
    { index: 2, include: false },
  ]);
  assert.equal(A.actualAmount(chosen.changes[0].after), 1800);
  assert.deepEqual(chosen.changes[0].review, {
    ref: "W01",
    source: "微信支付",
    time: "09:15",
  });
  assert.deepEqual((await open().view(book)).proposal, chosen);
  const next = await turn([
    {
      action: "update",
      id: chosen.changes[0].after.id,
      fields: { date: "2026-12-06" },
      review: { ref: "W99" },
    },
    {
      action: "update",
      id: chosen.changes[2].after.id,
      review: { skipReason: "" },
    },
  ]);
  const sent = requests.at(-1).messages.at(-1).content;
  for (const text of [
    "合租公寓房租",
    "W01",
    "09:15",
    "小王",
    "已全额退款",
    "用户已排除",
  ])
    assert(sent.includes(text));
  assert.equal(next.changes[0].review.ref, "W01");
  assert.equal(next.changes[0].after.description, "合租公寓房租");
  assert.deepEqual(
    next.changes[0].after.special,
    chosen.changes[0].after.special,
  );
  assert(next.changes[2].review.skipReason);
  assert.equal((await store.load()).entries.length, 0);
  const final = await apply(next.id, [0], true);
  assert.equal(final.entries.length, 1);
  assert(!("review" in final.entries[0]));
  assert.equal(await open().draft(book), null);
  assert.match((await agent.history(book)).at(-1).text, /其余 2 项未写入/);
});

test("批量编辑只允许账目补丁，失败无部分写入，整行保存也能解决问题", async (t) => {
  const { agent, store, turn, save, open, chatId } = await fixture(t);
  const first = await turn([
    create(pending),
    create({ question: "还要补充吗？" }, { description: "公交" }),
  ]);
  for (const invalid of [
    { index: 0, choice: 1 },
    { index: -1, include: false },
    { index: 1, choice: 3 },
    { index: 1, resolve: "true" },
    { index: 1, fields: { id: "伪造" } },
    { index: 1, fields: { credit: { run: "x" } } },
    { index: 1, fields: { special: [{ kind: "lent", action: "delete" }] } },
    { index: 1, include: true, after: {} },
  ]) {
    await assert.rejects(save(first.id, [{ index: 0, choice: 0 }, invalid]));
    assert.deepEqual((await open().view(book)).proposal, first);
  }
  const edited = await agent.saveEdit(book, await store.load(), {
    id: first.id,
    chatId,
    index: 0,
    after: { ...first.changes[0].after, description: "月租" },
  });
  assert(
    !edited.changes[0].review.question && !edited.changes[0].review.choices,
  );
  assert.equal(edited.changes[1].review.question, "还要补充吗？");
  const invalidAmount = await save(edited.id, [
    { index: 0, fields: { amount: -1 } },
  ]);
  assert(invalidAmount.changes[0].issue);
  assert.equal((await store.load()).entries.length, 0);
});

test("批次内的信用付款及借还可跨行关联，按原方式部分写入后选项关联仍有效", async (t) => {
  const { turn, apply, save, store, open } = await fixture(t);
  const first = await turn([
    create(
      {
        source: "美团月付",
        ref: "M02",
        question: "本笔还款扣哪一笔？",
        choices: [
          {
            label: "还 M01",
            fields: {
              special: [
                {
                  kind: "repaid",
                  party: "美团月付",
                  targetId: "M01:credit",
                  amount: 27,
                },
              ],
            },
          },
        ],
      },
      { amount: 27, description: "月付还款", date: "2026-12-08" },
    ),
    create(
      {
        source: "美团月付",
        ref: "M01",
        question: "支付来源？",
        choices: [
          {
            label: "月付 27 元",
            fields: { credit: { party: "美团月付", amount: 27 } },
          },
          { label: "现金", fields: { credit: null } },
        ],
      },
      { description: "晚餐", amount: 27 },
    ),
    create(pending),
    create(
      { source: "微信支付" },
      {
        description: "小王还款",
        type: "income",
        categoryId: "other",
        amount: 1800,
        special: [
          { kind: "recovered", party: "小王", amount: 1800, targetId: "rent" },
        ],
      },
    ),
  ]);
  assert.equal(
    first.changes[0].review.choices[0].fields.special[0].targetId,
    first.changes[1].after.id + ":credit",
  );
  assert(first.changes[3].issue);
  const cleared = await save(first.id, [
    { index: 1, choice: 0 },
    { index: 2, choice: 0 },
  ]);
  assert(cleared.changes.every((row) => !row.issue));
  const paid = await apply(cleared.id, [1, 2, 3]);
  assert.equal(paid.entries.length, 3);
  const rest = await open().draft(book);
  assert.equal(rest.changes.length, 1);
  const selected = await save(rest.id, [{ index: 0, choice: 0 }]);
  assert(!selected.changes[0].issue);
  await apply(selected.id, [0]);
  const claims = A.claims((await store.load()).entries);
  assert.deepEqual(
    claims.map((c) => c.remaining),
    [0, 0],
  );
  assert.equal(await open().draft(book), null);
});

test("无关行无效或被排除时，不把同批有效借还误标为缺失原账", async (t) => {
  const { turn, save, apply } = await fixture(t);
  const first = await turn([
    create(
      { source: "微信支付" },
      {
        type: "income",
        categoryId: "other",
        description: "借款",
        amount: 100,
        special: [{ id: "debt", kind: "borrowed", party: "林", amount: 100 }],
      },
    ),
    create(
      { source: "微信支付" },
      {
        description: "还款",
        amount: 100,
        special: [
          { kind: "repaid", party: "林", amount: 100, targetId: "debt" },
        ],
      },
    ),
    create({ source: "支付宝" }, { description: "车票", date: "2026-11-31" }),
  ]);
  assert(!first.changes[0].issue);
  assert(!first.changes[1].issue);
  assert(first.changes[2].issue);
  const revised = await save(first.id, [{ index: 2, include: false }]);
  assert(!revised.changes[1].issue);
  assert(!revised.changes[2].issue);
  const result = await apply(revised.id, [0, 1], true);
  assert.equal(A.claims(result.entries)[0].remaining, 0);
});

test("有来源的账单与原账及同批新增逐项查重，用户允许后可恢复且下一轮不重置", async (t) => {
  const { turn, save, apply } = await fixture(t, [
    { ...expense, id: "known", color: "#112233", description: "店铺Ａ 餐费" },
  ]);
  const source = { source: "微信支付" };
  const first = await turn([
    create(source, { description: "店铺a餐费" }),
    create(source),
    create({ source: "支付宝" }),
    create(source, { amount: 3600.01 }),
    create(source, { type: "income", categoryId: "other" }),
    create(source, { date: "2026-12-08" }),
  ]);
  assert.match(first.changes[0].review.skipReason, /原账/);
  assert.match(first.changes[2].review.skipReason, /W02/);
  assert.equal(
    first.changes.filter((row) => !!row.review.skipReason).length,
    2,
  );
  const included = await save(first.id, [{ index: 2, include: true }]);
  const changed = await turn([
    {
      action: "update",
      id: included.changes[2].after.id,
      review: { time: "19:40" },
    },
  ]);
  assert(!changed.changes[2].review.skipReason);
  assert.equal((await apply(changed.id, [1, 2], true)).entries.length, 3);
});

test("同一平台不同时间的相同消费保留，重叠截图中的原时间仍可查重", async (t) => {
  const { turn } = await fixture(t);
  const { changes } = await turn(
    ["11:00", "13:20", "11:00"].map((time) =>
      create({ source: "微信支付", time }, { description: "咖啡", amount: 6 }),
    ),
  );
  assert(!changes[0].review.skipReason);
  assert(!changes[1].review.skipReason);
  assert.match(changes[2].review.skipReason, /W01/);
});

test("模型无效核对项回传错误，改正后才生成草稿，对话答复可解除疑点", async (t) => {
  const { turn, requests } = await fixture(t);
  const first = await turn(
    [create({ ...pending, time: "29:61" })],
    [create(pending), create(pending)],
    [
      create({
        ...pending,
        choices: [{ label: "执行", fields: { action: "delete" } }],
      }),
    ],
    [
      create({
        ...pending,
        choices: [{ label: "执行", fields: {}, script: "x" }],
      }),
    ],
    [create(pending)],
  );
  assert.equal(requests.length, 5);
  for (const request of requests.slice(1)) {
    const error = request.messages.at(-1);
    assert.equal(error.role, "tool");
    assert(JSON.parse(error.content).error);
  }
  assert.equal(first.changes.length, 1);
  const next = await turn([
    {
      action: "update",
      id: first.changes[0].after.id,
      fields: { special: [] },
      review: { question: "" },
    },
  ]);
  assert(!next.changes[0].review.question && !next.changes[0].review.choices);
  assert.equal(next.changes[0].review.ref, pending.ref);
});
