const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { webcrypto } = require("node:crypto");
const { buildAndroidAI } = require("../scripts/build-android-ai.cjs");
const { ModelService } = require("../desktop/ai-service.cjs");
const { LedgerAgent } = require("../desktop/ledger-agent.cjs");
const { LedgerStore } = require("../desktop/storage.cjs");

const copy = (value) => JSON.parse(JSON.stringify(value));
const webScope = ["android", "g-test"];
const deskScope = ["private-desktop-path", "g-desk"];
const config = {
  base: "https://fake.example/private-endpoint",
  token: "only-local",
  model: "mock",
};
const state = () => ({
  schemaVersion: 2,
  categories: [
    { id: "meal", name: "食", type: "expense", color: "#994488", icon: "食" },
  ],
  entries: [],
  finance: {
    initialCapital: 0,
    initialDate: "2026-01-01",
    transfers: [],
    projects: [],
  },
});
const proposal = {
  tool_calls: [
    {
      type: "function",
      id: "mock-request",
      function: {
        name: "propose_entries",
        arguments: JSON.stringify({
          reason: "请核对",
          changes: [
            {
              action: "create",
              fields: {
                type: "expense",
                categoryId: "meal",
                date: "2026-12-12",
                description: "晚饭",
                amount: 23,
              },
            },
          ],
        }),
      },
    },
  ],
};
async function desktop(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ai-sync-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new LedgerStore(path.join(root, "ledger"));
  await store.save(state());
  const service = new ModelService(root, {}, async () =>
    Response.json({
      choices: [{ message: proposal }],
      usage: { prompt_tokens: 20, completion_tokens: 8 },
    }),
  );
  await service.configure({ ...config, token: "" });
  const agent = new LedgerAgent(root, service);
  return { root, store, service, agent };
}
function phone(initial) {
  const files = new Map();
  const requests = [];
  const device = {
    scope: webScope,
    state: copy(Object.fromEntries(Object.entries(initial).reverse())),
    files,
    requests,
  };
  const window = {
    LedgerAccounting: require("../src/accounting.js"),
    LedgerSchema: require("../src/ledger-schema.js"),
    ledgerApi: {
      load: async () => copy(device.state),
      save: async (next, { scope, previous }) => {
        assert.deepEqual(scope, device.scope);
        assert.deepEqual(previous, device.state);
        device.state = copy(next);
      },
    },
    ledgerNative: async (method, args) => {
      if (method === "aiScope") return copy(device.scope);
      if (method === "aiRead")
        return files.has(args) ? copy(files.get(args)) : null;
      if (method === "aiWrite") {
        assert.match(args.name, /^[a-zA-Z0-9._-]{1,150}$/);
        if (args.value === null) files.delete(args.name);
        else files.set(args.name, copy(args.value));
        return true;
      }
      if (method === "aiRequest") {
        requests.push(copy(args));
        const result =
          args.method === "GET"
            ? { data: [{ id: "mock", input_modalities: ["image", "text"] }] }
            : {
                choices: [{ message: proposal }],
                usage: { prompt_tokens: 20, completion_tokens: 8 },
              };
        return { status: 200, body: JSON.stringify(result) };
      }
      assert.fail("未知原生调用 " + method);
    },
  };
  const sandbox = {
    window,
    crypto: webcrypto,
    URL,
    TextEncoder,
    structuredClone,
    AbortSignal,
  };
  vm.runInNewContext(buildAndroidAI(), sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });
  return { ...device, api: window.ledgerApi, device };
}
test("Android 打包脚本通过原生桥获取模型、读图建草稿，桌面继续核对并确认入账", async (t) => {
  const { store, agent, service } = await desktop(t);
  const { api, requests, device } = phone(await store.load());
  assert.deepEqual(copy(await api.cloudAI()), { chats: [], usage: [] });
  await api.aiConfigure(config);
  assert.equal((await api.aiInfo()).hasToken, true);
  assert.equal((await api.aiModels())[0].image, true);
  assert.equal(requests[0].headers.Authorization, "Bearer " + config.token);
  const { scope, chatId } = await api.aiHistory();
  const { proposal: draft } = await api.aiTurn({
    scope,
    chatId,
    text: "晚饭",
    mode: "record",
    images: ["data:image/png;base64,AAAA"],
  });
  assert.equal(device.state.entries.length, 0);
  assert.equal(draft.changes[0].after.amount, 23);
  assert.equal((await api.aiUsage(1)).totals.calls, 1);
  const cloud = copy(await api.cloudAI());
  assert.doesNotMatch(
    JSON.stringify(cloud),
    /only-local|private-endpoint|base64|g-test/,
  );
  assert.equal(cloud.usage.length, 1);
  await agent.cloudSetAI(deskScope, cloud);
  assert.equal((await service.info()).hasToken, false);
  assert.equal((await service.usage(1, deskScope)).totals.calls, 1);
  assert.equal((await service.usage(1, ["other", "book"])).totals.calls, 0);
  assert.equal((await agent.view(deskScope)).chatId, chatId);
  const next = await agent.apply(deskScope, store, draft.id);
  assert.equal(next.entries[0].amount, 23);
  await api.cloudSetAI(await agent.cloudAI(deskScope), scope, cloud);
  assert.equal((await api.aiHistory()).proposal, null);
  assert.equal((await api.aiUsage(1)).totals.calls, 1);
  assert.equal((await api.aiInfo()).hasToken, true);
  await assert.rejects(api.cloudSetAI(cloud, scope, cloud), /重新同步/);
  device.scope = ["android", "g-new"];
  await assert.rejects(api.aiTurn({ scope, chatId }), /切换/);
  assert.deepEqual(copy(await api.cloudAI()), { chats: [], usage: [] });
});
test("桌面草稿在 Android 修改并确认，保留本机活跃会话并同步删除", async (t) => {
  const { agent, store } = await desktop(t);
  const book = await store.load();
  await agent.turn(deskScope, book, { mode: "record", text: "测试" });
  const cloud = await agent.cloudAI(deskScope);
  assert.doesNotMatch(
    JSON.stringify(cloud),
    /private-desktop-path|private-endpoint/,
  );
  const { api, device } = phone(book);
  await api.cloudSetAI(copy(cloud));
  const { scope, chatId, proposal: draft } = await api.aiHistory();
  const other = await api.aiManageChat({ scope, chatId, action: "create" });
  await api.aiManageChat({
    scope,
    chatId: other.chatId,
    id: other.chatId,
    title: "临时",
    action: "rename",
  });
  await api.cloudSetAI(await api.cloudAI());
  assert.equal((await api.aiHistory()).chatId, other.chatId);
  await api.aiManageChat({
    scope,
    chatId: other.chatId,
    id: chatId,
    action: "switch",
  });
  const updated = await api.aiSaveDraft({
    scope,
    chatId,
    id: draft.id,
    index: 0,
    after: { ...draft.changes[0].after, amount: 29 },
  });
  await api.aiApply({ scope, chatId, id: updated.id, items: [{ index: 0 }] });
  assert.equal(device.state.entries[0].amount, 29);
  await assert.rejects(
    api.aiApply({ scope, chatId, id: updated.id, items: [{ index: 0 }] }),
    /失效/,
  );
  await api.cloudSetAI({ chats: [], usage: cloud.usage });
  assert.equal((await api.aiChats({ scope })).chats.length, 1);
  assert.equal((await api.cloudAI()).chats.length, 0);
});
test("历史用量须显式绑定，Linux 缺少安全密钥环时拒绝保存 Token", async (t) => {
  const { root, service } = await desktop(t);
  await service.chat(await service.config(), [], [], "record");
  assert.equal((await service.cloudUsage(deskScope)).length, 0);
  assert.equal(await service.bindLegacyUsage(deskScope), 1);
  assert.equal(await service.bindLegacyUsage(deskScope), 0);
  assert.equal((await service.cloudUsage(deskScope)).length, 1);
  const unsafe = new ModelService(root, {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "basic_text",
    encryptString: () => assert.fail("不可使用基本文本后端"),
  });
  await assert.rejects(unsafe.configure(config), /密钥环/);
  assert.equal((await unsafe.info()).hasToken, false);
});
