const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { ModelService, priceFactor } = require("../desktop/ai-service.cjs");
const { LedgerAgent, query, project } = require("../desktop/ledger-agent.cjs");
const { LedgerStore } = require("../desktop/storage.cjs");
async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ai-ledger-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
const seed = () => ({
  schemaVersion: 2,
  categories: [
    { id: "meal", name: "食", type: "expense", color: "#99aa88", icon: "食" },
  ],
  entries: [],
  finance: {
    initialCapital: 0,
    initialDate: "2026-01-01",
    projects: [],
    transfers: [],
  },
});
const create = {
  action: "create",
  fields: {
    type: "expense",
    amount: 20,
    date: "2026-11-02",
    description: "晚餐",
    categoryId: "meal",
  },
};
const call = (name, args) => ({
  tool_calls: [
    {
      type: "function",
      id: "f",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});
test("智填多轮只读查询后建草稿，按账本及快照确认，写入去重，智问禁止写入", async (t) => {
  const root = await directory(t),
    store = new LedgerStore(path.join(root, "ledger"));
  await store.save(seed());
  const queue = [],
    calls = [];
  const service = {
    config: async () => ({ model: "test" }),
    chat: async (c, m, tools) => {
      calls.push({ messages: structuredClone(m), tools });
      return queue.shift();
    },
  };
  const agent = new LedgerAgent(root, service),
    scope = ["one", "gen"],
    prompt = { mode: "record", text: "记晚餐" };
  queue.push(
    call("query_ledger", { view: "entries", search: "晚餐" }),
    call("propose_entries", { changes: [create], reason: "记录晚餐" }),
  );
  const { proposal } = await agent.turn(scope, await store.load(), prompt);
  assert.equal((await store.load()).entries.length, 0);
  assert.equal(calls[1].messages.at(-1).role, "tool");
  await assert.rejects(agent.apply(["two", "gen"], store, proposal.id), /失效/);
  const saved = await agent.apply(scope, store, proposal.id);
  assert.equal(saved.entries.length, 1);
  await assert.rejects(agent.apply(scope, store, proposal.id), /失效/);
  const change = {
    action: "update",
    id: saved.entries[0].id,
    fields: { amount: 18 },
  };
  queue.push(
    call("propose_entries", { changes: [change], reason: "改为18元" }),
  );
  const p = (await agent.turn(scope, await store.load(), prompt)).proposal;
  const other = await store.load();
  other.entries[0].amount = 17;
  await store.save(other);
  await assert.rejects(agent.apply(scope, store, p.id), /已有变化/);
  queue.push(call("propose_entries", { changes: [create], reason: "写账" }), {
    content: "仅查询",
  });
  const answer = await agent.turn(scope, await store.load(), {
    mode: "ask",
    text: "刚才那笔多少？",
  });
  assert.equal(answer.proposal, null);
  assert.deepEqual(
    calls.at(-1).tools.map((x) => x.function.name),
    ["query_ledger"],
  );
  assert(
    calls
      .at(-1)
      .messages.some((x) => String(x.content).includes("已写入（最终确认）")),
  );
  assert.equal(query(await store.load(), { view: "totals" }).expense, 17);
  assert.deepEqual(await agent.history(["two", "gen"]), []);
  assert.throws(() =>
    project(other, [{ ...create, fields: { ...create.fields, amount: -1 } }]),
  );
});
test("服务切换隔离 Token，逐轮按历史价格计费，时间范围与未知费用", async (t) => {
  const root = await directory(t),
    sent = [];
  const secure = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  };
  const server = async (url, opt) => {
    sent.push(opt);
    return {
      ok: true,
      json: async () =>
        url.endsWith("/models")
          ? { data: [{ id: "m", input_modalities: ["text", "image"] }] }
          : {
              choices: [{ message: { content: "好" } }],
              usage: {
                prompt_tokens: 1000000,
                completion_tokens: 100000,
                prompt_cache_hit_tokens: 100000,
              },
            },
    };
  };
  const service = new ModelService(root, secure, server);
  await service.configure({
    base: "https://first.example",
    model: "m",
    token: "test-secret",
    rates: { input: 2, cached: 1, output: 5 },
  });
  assert((await service.models())[0].image);
  assert.equal(sent[0].headers.Authorization, "Bearer test-secret");
  assert.equal((await service.info()).token, undefined);
  await service.chat(await service.config(), [], [], "ask");
  await service.configure({ base: "https://other.example", model: "m" });
  await service.chat(await service.config(), [], [], "record");
  assert.equal(sent.at(-1).headers.Authorization, undefined);
  const file = path.join(root, "ai-usage.jsonl");
  await fs.appendFile(
    file,
    JSON.stringify({
      time: Date.now() - 2 * 86400000,
      base: "https://first.example",
      model: "m",
      input: 20,
      output: 10,
      cached: 0,
      cost: 0.01,
      known: true,
    }) + "\n",
  );
  const day = await service.usage(1),
    week = await service.usage(7);
  assert.equal(day.buckets.length, 24);
  assert.equal(
    week.buckets.reduce((n, b) => n + b.calls, 0),
    week.totals.calls,
  );
  assert.equal(week.totals.calls, 3);
  assert.equal(week.recent.at(-1).cost, 0.01);
  assert.equal(day.models[0].cost, 2.4);
  assert.equal(day.models[1].unknown, 1);
  assert.equal(week.models[0].calls, 2);
  for (const d of [30, 365])
    assert.equal((await service.usage(d)).models[0].input, 1000020);
  assert.equal(
    priceFactor(
      { basis: "高峰参考价" },
      Date.parse("2026-11-27T09:20:00+08:00"),
    ),
    1,
  );
  assert.equal(
    priceFactor(
      { basis: "高峰参考价" },
      Date.parse("2026-11-28T09:20:00+08:00"),
    ),
    0.5,
  );
  await assert.rejects(
    service.configure({ base: "http://example.com" }),
    /HTTPS/,
  );
});

test("只写入核对勾选的账目，保留人工修订；先提问仍可确认原草稿", async (t) => {
  const root = await directory(t),
    store = new LedgerStore(path.join(root, "ledger"));
  await store.save(seed());
  const replies = [
    call("propose_entries", { changes: [create, create], reason: "两笔晚餐" }),
    { content: "已查询" },
  ];
  const agent = new LedgerAgent(root, {
    config: async () => ({ model: "m" }),
    chat: async () => replies.shift(),
  });
  const scope = ["ledger", "gen"];
  const { proposal } = await agent.turn(scope, await store.load(), {
    mode: "record",
    text: "两笔晚餐",
  });
  await agent.turn(scope, await store.load(), {
    mode: "ask",
    text: "核对余额",
  });
  const apply = (items) =>
    agent.apply(scope, store, { id: proposal.id, items });
  await assert.rejects(apply([]));
  await assert.rejects(apply([{ index: 1, edits: { amount: -1 } }]));
  await assert.rejects(apply([{ index: 1, edits: { type: "income" } }]));
  assert.equal((await store.load()).entries.length, 0);
  const result = await apply([
    { index: 1, edits: { amount: 16.8, description: "实际晚餐" } },
  ]);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].amount, 16.8);
  assert.equal(result.entries[0].id, proposal.changes[1].after.id);
});

test("首次追问也提供部分草稿；手工编辑在重启后随下一轮传给模型，分批写入保留剩余行", async (t) => {
  const root = await directory(t),
    store = new LedgerStore(path.join(root, "ledger"));
  await store.save(seed());
  const scope = ["book", "gen"];
  const replies = [],
    messages = [];
  const service = {
    config: async () => ({ model: "test" }),
    chat: async (c, m) => {
      messages.push(structuredClone(m));
      return replies.shift();
    },
  };
  let agent = new LedgerAgent(root, service);
  const turn = async (text) =>
    agent.turn(scope, await store.load(), { mode: "record", text });
  replies.push(
    { content: "晚餐是哪天？" },
    call("propose_entries", {
      changes: [
        {
          action: "create",
          fields: { type: "expense", description: "晚餐", amount: 25 },
        },
        { action: "create", fields: { type: "expense", description: "停车" } },
      ],
      reason: "能补充日期吗？",
    }),
  );
  const first = await turn("晚餐25元，另有一笔停车费");
  const [meal, parking] = first.proposal.changes;
  assert.match(meal.issue, /日期/);
  assert.equal(meal.after.amount, 25);
  await assert.rejects(agent.apply(scope, store, first.proposal.id), /待补全/);
  assert.equal((await store.load()).entries.length, 0);
  for (const badFields of [
    { description: {} },
    { amount: "25" },
    { credit: { party: {} } },
    { special: [{ kind: "lent", party: {} }] },
  ]) {
    await assert.rejects(
      agent.saveEdit(scope, await store.load(), {
        id: first.proposal.id,
        index: 0,
        after: { ...meal.after, ...badFields },
      }),
      /字段无效/,
    );
  }
  const filled = {
    ...meal.after,
    date: "2026-12-07",
    description: "手动改为小组聚餐",
    categoryId: "meal",
    special: [{ kind: "lent", party: "小王", amount: 10 }],
    credit: { party: "月付", amount: 25 },
  };
  const edited = await agent.saveEdit(scope, await store.load(), {
    id: first.proposal.id,
    index: 0,
    after: filled,
  });
  assert(!edited.changes[0].issue);
  assert.equal(edited.changes[1].after.id, parking.after.id);
  await assert.rejects(
    agent.saveEdit(scope, await store.load(), {
      id: first.proposal.id,
      index: 0,
      after: filled,
    }),
    /失效/,
  );
  agent = new LedgerAgent(root, service);
  assert.equal((await agent.draft(scope)).id, edited.id);
  assert.equal(await agent.draft(["other", "gen"]), null);
  replies.push(
    { content: "好的，已调整日期。" },
    call("propose_entries", {
      changes: [
        { action: "update", id: meal.after.id, fields: { date: "2026-12-06" } },
      ],
      reason: "已更新日期。",
    }),
  );
  const revised = await turn("聚餐的日期改为前天");
  assert(
    messages
      .at(-1)
      .some(
        (m) =>
          String(m.content).includes("手动改为小组聚餐") &&
          String(m.content).includes("小王"),
      ),
  );
  assert.equal(
    revised.proposal.changes[0].after.description,
    filled.description,
  );
  assert.equal(revised.proposal.changes[0].after.date, "2026-12-06");
  assert.deepEqual(
    revised.proposal.changes[0].after.special,
    edited.changes[0].after.special,
  );
  assert.deepEqual(revised.proposal.changes[0].after.credit, filled.credit);
  assert.deepEqual(revised.proposal.changes[1], edited.changes[1]);
  await agent.apply(scope, store, {
    id: revised.proposal.id,
    items: [{ index: 0 }],
  });
  const remaining = await agent.draft(scope);
  assert.equal(remaining.changes.length, 1);
  assert.equal(remaining.changes[0].after.id, parking.after.id);
  const complete = await agent.saveEdit(scope, await store.load(), {
    id: remaining.id,
    index: 0,
    after: {
      ...parking.after,
      categoryId: "meal",
      amount: 5,
      date: "2026-12-05",
    },
  });
  const saved = await agent.apply(scope, store, complete.id);
  assert.equal(saved.entries.length, 2);
  assert.equal(await agent.draft(scope), null);
});

test("仅文字模型保留澄清与可编辑空行；整行替换能清除拆分及信用付款", async (t) => {
  const root = await directory(t),
    scope = ["a", "1"],
    store = new LedgerStore(path.join(root, "ledger"));
  await store.save(seed());
  const replies = [
    { content: "需要补哪些信息？" },
    { content: "请告知金额与事项。" },
  ];
  const agent = new LedgerAgent(root, {
    config: async () => ({ model: "m" }),
    chat: async () => replies.shift(),
  });
  const turn = async (text) =>
    agent.turn(scope, await store.load(), { mode: "record", text });
  const first = await turn("帮我记一笔");
  const blank = first.proposal.changes[0].after;
  assert.deepEqual(Object.keys(blank), ["id"]);
  assert.match(first.reply, /草稿/);
  await assert.rejects(agent.apply(scope, store, first.proposal.id), /待补全/);
  replies.push(
    call("propose_entries", { changes: [create], reason: "晚餐20元" }),
  );
  const next = await turn("记晚餐");
  assert.equal(next.proposal.changes[0].after.id, blank.id);
  const row = next.proposal.changes[0].after;
  let saved = await agent.saveEdit(scope, await store.load(), {
    id: next.proposal.id,
    index: 0,
    after: {
      ...row,
      credit: { party: "花呗", amount: 20 },
      special: [{ kind: "lent", party: "同学", amount: 10 }],
    },
  });
  saved = await agent.saveEdit(scope, await store.load(), {
    id: saved.id,
    index: 0,
    after: row,
  });
  assert.equal(saved.changes[0].after.special, undefined);
  assert.equal(saved.changes[0].after.credit, undefined);
  replies.push({ content: "已经处理。" }, { content: "没问题。" });
  const unchanged = await turn("我再核实");
  assert.match(unchanged.reply, /草稿保留上一版/);
  assert.deepEqual(unchanged.proposal, saved);
  await agent.discard(scope, unchanged.proposal.id);
  assert.equal(await agent.draft(scope), null);
  assert.equal((await store.load()).entries.length, 0);
});
