const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const { LedgerAgent } = require("../desktop/ledger-agent.cjs");
const { write } = require("../desktop/ai-service.cjs");
const { LedgerStore } = require("../desktop/storage.cjs");
const book = ["账本甲", "generation-1"];
const otherBook = ["账本乙", "generation-2"];
const hash = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ledger-chat-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new LedgerStore(path.join(root, "data"));
  await store.save({
    schemaVersion: 2,
    entries: [],
    categories: [
      { id: "meal", name: "食", type: "expense", color: "#99aa88", icon: "食" },
    ],
    finance: {
      initialCapital: 0,
      initialDate: "2026-01-01",
      projects: [],
      transfers: [],
    },
  });
  const state = await store.load();
  const requests = [],
    responses = [];
  const service = {
    config: async () => ({ model: "test" }),
    chat: async (c, msgs) => {
      requests.push(structuredClone(msgs));
      const next = responses.shift();
      assert(next, "应有模拟模型响应");
      return next;
    },
  };
  const open = () => new LedgerAgent(root, service);
  return { root, store, state, requests, responses, open };
}
const legacyRow = {
  id: "legacy-entry",
  description: "旧草稿午饭",
  date: "2026-12-01",
  amount: 18,
  type: "expense",
  categoryId: "meal",
  color: "#99aa88",
};
test("旧版对话与未确认草稿整体迁移，会话管理按 ID 隔离且跨重启恢复", async (t) => {
  const { root, store, state, responses, requests, open } = await fixture(t);
  const oldMessages = [
    { role: "user", text: "垫付尾款", context: "旧对话私有上下文" },
    { role: "assistant", text: "到期后记得核对" },
  ];
  const draft = {
    id: "旧草稿",
    base: hash(state),
    changes: [{ before: null, after: legacyRow }],
  };
  const oldLog = path.join(root, "ai-history", hash(book) + ".json"),
    oldDraft = path.join(root, "ai-drafts", hash(book) + ".json");
  await write(oldLog, oldMessages);
  await write(oldDraft, draft);
  let agent = open();
  const [legacy, concurrentList] = await Promise.all([
    agent.view(book),
    agent.listChats(book),
  ]);
  assert.equal(concurrentList.chats.length, 1);
  assert.equal(legacy.chatId, concurrentList.activeId);
  assert.equal(legacy.title, "垫付尾款");
  assert.equal(legacy.proposal.id, draft.id);
  assert.equal(legacy.history.length, 2);
  assert.equal((await store.load()).entries.length, 0);
  await assert.rejects(fs.stat(oldLog), { code: "ENOENT" });
  await assert.rejects(fs.stat(oldDraft), { code: "ENOENT" });
  const manage = (action, chatId, id, title) =>
    agent.manageChat(book, { action, chatId, id, title });
  const fresh = await manage("create", legacy.chatId);
  assert.deepEqual(fresh.history, []);
  assert.equal(fresh.proposal, null);
  await assert.rejects(
    agent.apply(book, store, {
      id: draft.id,
      chatId: legacy.chatId,
      items: [{ index: 0 }],
    }),
    /切换/,
  );
  await assert.rejects(
    agent.apply(book, store, {
      id: draft.id,
      chatId: fresh.chatId,
      items: [{ index: 0 }],
    }),
    /失效/,
  );
  responses.push({ content: "已核对雪具押金" });
  await agent.turn(book, state, {
    chatId: fresh.chatId,
    mode: "ask",
    text: "查看滑雪支出",
  });
  const sent = JSON.stringify(requests.at(-1));
  assert(!sent.includes("旧草稿午饭") && !sent.includes("旧对话私有上下文"));
  assert.equal((await agent.view(book)).title, "查看滑雪支出");
  assert.deepEqual(
    (await agent.listChats(book, "雪具押金")).chats.map((c) => c.id),
    [fresh.chatId],
  );
  assert(
    (await agent.listChats(book, "雪具押金")).chats[0].preview.includes(
      "雪具押金",
    ),
  );
  assert.deepEqual(
    (await agent.listChats(book, "垫付尾款")).chats.map((c) => c.id),
    [legacy.chatId],
  );
  for (const id of [fresh.chatId, legacy.chatId])
    await manage("rename", fresh.chatId, id, "同名");
  assert.equal((await agent.listChats(book, "同名")).chats.length, 2);
  await assert.rejects(
    manage("rename", fresh.chatId, fresh.chatId, "   "),
    /标题/,
  );
  await assert.rejects(
    manage("rename", fresh.chatId, fresh.chatId, "项".repeat(81)),
    /标题/,
  );
  agent = open();
  assert.equal((await agent.view(book)).chatId, fresh.chatId);
  await manage("switch", fresh.chatId, legacy.chatId);
  assert.equal((await agent.draft(book)).id, draft.id);
  const written = await agent.apply(book, store, {
    id: draft.id,
    chatId: legacy.chatId,
    items: [{ index: 0 }],
  });
  assert.equal(written.entries.length, 1);
  assert.deepEqual(written.entries[0], legacyRow);
  await manage("delete", legacy.chatId, fresh.chatId);
  assert.equal((await agent.listChats(book, "雪具押金")).chats.length, 0);
  assert.equal((await agent.listChats(otherBook)).chats.length, 1);
  assert.equal((await agent.view(otherBook)).history.length, 0);
  const empty = await manage("delete", legacy.chatId, legacy.chatId);
  assert.notEqual(empty.chatId, legacy.chatId);
  assert.equal(empty.proposal, null);
  assert.deepEqual(empty.history, []);
  agent = open();
  assert.equal((await agent.view(book)).chatId, empty.chatId);
  assert.equal((await agent.listChats(book)).chats.length, 1);
  assert.equal((await store.load()).entries.length, 1);
});

test("丢弃草稿保留可见历史，后续轮次从清空处分隔；改名和完整历史得以保留", async (t) => {
  const { root, state, responses, requests, open } = await fixture(t);
  const rows = Array.from({ length: 120 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    text: "以前的消费边界" + i,
  }));
  await write(path.join(root, "ai-history", hash(book) + ".json"), rows);
  const agent = open(),
    old = await agent.view(book);
  await agent.manageChat(book, {
    action: "rename",
    chatId: old.chatId,
    id: old.chatId,
    title: "手工标题",
  });
  responses.push({
    tool_calls: [
      {
        id: "p",
        function: {
          name: "propose_entries",
          arguments: JSON.stringify({
            reason: "已创建私有草稿",
            changes: [
              {
                action: "create",
                fields: { amount: 18, description: "不要再次带回此草稿" },
              },
            ],
          }),
        },
      },
    ],
  });
  const first = await agent.turn(book, state, {
    chatId: old.chatId,
    mode: "record",
    text: "老草稿材料",
  });
  await agent.discard(book, { chatId: old.chatId, id: first.proposal.id });
  const after = await agent.view(book);
  assert.equal(after.title, "手工标题");
  assert.equal(after.proposal, null);
  assert.equal(after.history.length, 123);
  assert.equal(after.history[0].text, rows[0].text);
  responses.push({ content: "重新开始。" });
  await agent.turn(book, state, {
    chatId: old.chatId,
    mode: "ask",
    text: "请从新的问题开始",
  });
  const next = JSON.stringify(requests.at(-1));
  assert(
    !/以前的消费边界|不要再次带回此草稿|老草稿材料|已创建私有草稿/.test(next),
  );
  assert(next.includes("请从新的问题开始"));
  assert.equal(
    (await agent.listChats(book, "以前的消费边界0")).chats.length,
    1,
  );
});

test("处理中禁止切换删除；完成后迟到的旧会话请求被拒绝", async (t) => {
  const { state, responses, requests, open } = await fixture(t);
  const agent = open(),
    first = await agent.view(book);
  let finish;
  responses.push(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = agent.turn(book, state, {
    chatId: first.chatId,
    mode: "ask",
    text: "进行中的问题",
  });
  for (const action of ["create", "delete", "rename", "switch"])
    await assert.rejects(
      agent.manageChat(book, {
        action,
        id: first.chatId,
        chatId: first.chatId,
        title: "重名",
      }),
      /请等待/,
    );
  assert.equal((await agent.listChats(book)).chats.length, 1);
  finish({ content: "原会话答复" });
  await pending;
  const second = await agent.manageChat(book, {
    action: "create",
    chatId: first.chatId,
  });
  await assert.rejects(
    agent.turn(book, state, {
      chatId: first.chatId,
      mode: "ask",
      text: "迟到",
    }),
    /切换/,
  );
  await assert.rejects(
    agent.manageChat(book, {
      action: "delete",
      chatId: first.chatId,
      id: second.chatId,
    }),
    /切换/,
  );
  assert.equal(requests.length, 1);
  assert.deepEqual((await agent.view(book)).history, []);
  assert.equal(
    (await agent.listChats(book, "原会话答复")).chats[0].id,
    first.chatId,
  );
});
