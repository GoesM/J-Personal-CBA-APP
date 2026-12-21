const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LedgerAgent } = require("../desktop/ledger-agent.cjs");

const state = {
  schemaVersion: 2,
  entries: [],
  categories: [
    { id: "food", type: "expense", name: "食", color: "#998877", icon: "食" },
  ],
  finance: {
    initialCapital: 0,
    initialDate: "2026-01-01",
    projects: [],
    transfers: [],
  },
};
const scope = ["test", "receipts"];
const image = "data:image/png;base64,iVBORw0KGgo=";
const prompt = {
  mode: "record",
  text: "把12.8到今天的账目整理成草稿",
  images: [image],
  bill: "商户,金额\n餐厅,32",
};
const providerError = (kind, status = 400) =>
  Object.assign(Error("服务诊断 " + kind), { kind, status });
const tool = (name, args, id = "call-1") => ({
  tool_calls: [
    {
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});
const planned = (fields, id) =>
  tool("propose_entries", {
    changes: [{ action: id ? "update" : "create", id, fields }],
    reason: "请核对",
  });
async function scenario(t, responses, capability = null) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ledger-vision-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const requests = [];
  const agent = new LedgerAgent(dir, {
    config: async () => ({ model: "test" }),
    imageCapability: () => capability,
    chat: async (c, messages, tools, mode) => {
      requests.push(structuredClone({ messages, tools, mode }));
      const next = responses.shift();
      assert(next, "unexpected request");
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { agent, requests };
}
test("支持截图与工具的模型直读账单，仅发送一次获得草稿", async (t) => {
  const { agent, requests } = await scenario(
    t,
    [planned({ description: "晚餐", amount: 32 })],
    true,
  );
  const { proposal } = await agent.turn(scope, state, prompt);
  assert.equal(proposal.changes[0].after.amount, 32);
  assert.equal(requests.length, 1);
  assert(requests[0].tools.length);
  assert(
    requests[0].messages.at(-1).content.some((p) => p.image_url?.url === image),
  );
});
test("截图首次通用 400 或回传工具结果冲突只拆分一次，保留用户修改、指令、账单及每页文字", async (t) => {
  for (const replay of [false, true]) {
    await t.test(replay ? "工具结果回传冲突" : "首次 400", async (t) => {
      const replies = [planned({ description: "原始事项" })];
      const { agent, requests } = await scenario(t, replies);
      const initial = await agent.turn(scope, state, {
        mode: "record",
        text: "记一笔",
      });
      const row = initial.proposal.changes[0].after;
      await agent.saveEdit(scope, state, {
        id: initial.proposal.id,
        index: 0,
        after: { ...row, description: "人工核对的餐厅" },
      });
      if (replay) replies.push(tool("query_ledger", { view: "entries" }));
      replies.push(
        providerError(replay ? "invalid_messages" : "bad_request"),
        { content: JSON.stringify(["图中消费 32 元", "图中退款 4 元"]) },
        planned({ amount: 32 }, row.id),
      );
      const result = await agent.turn(scope, state, {
        ...prompt,
        images: [image, image],
      });
      const vision = requests.at(-2),
        planning = requests.at(-1);
      assert.equal(vision.tools.length, 0);
      assert.equal(
        vision.messages.at(-1).content.filter((x) => x.type === "image_url")
          .length,
        2,
      );
      assert(!JSON.stringify(vision.messages).includes("人工核对的餐厅"));
      assert.equal(planning.mode, "record");
      assert(planning.tools.some((x) => x.function.name === "propose_entries"));
      const text = JSON.stringify(planning.messages);
      for (const part of [
        "12.8",
        "餐厅,32",
        "人工核对的餐厅",
        "图中消费 32 元",
        "图中退款 4 元",
      ])
        assert(text.includes(part));
      assert(!text.includes("base64"));
      assert(!planning.messages.some((x) => x.role === "tool"));
      assert.equal(result.proposal.changes.length, 1);
      assert.equal(result.proposal.changes[0].after.id, row.id);
      assert.equal(
        result.proposal.changes[0].after.description,
        "人工核对的餐厅",
      );
      assert.equal(result.proposal.changes[0].after.amount, 32);
      assert(!JSON.stringify(await agent.history(scope)).includes("图中退款"));
      assert.equal(requests.length, replay ? 5 : 4);
    });
  }
});
test("文本模型、不可辨认图片和原始服务错误不会生成草稿或反复请求", async (t) => {
  const { agent, requests } = await scenario(t, [], false);
  await assert.rejects(agent.turn(scope, state, prompt), /仅支持文本/);
  assert.equal(requests.length, 0);
  for (const [kind, status] of [
    ["invalid_image", 400],
    ["service_error", 401],
    ["service_error", 429],
    ["invalid_tools", 400],
    ["request_too_large", 413],
    ["image_unsupported", 400],
  ]) {
    const cause = providerError(kind, status),
      { agent, requests } = await scenario(t, [cause]);
    await assert.rejects(agent.turn(scope, state, prompt), (e) => e === cause);
    assert.equal(requests.length, 1);
    assert.equal(await agent.draft(scope), null);
  }
  for (const [transcription, match] of [
    ['["可读",""]', /第 2 张/],
    ["只有泛泛的回答", /可核对/],
  ]) {
    const { agent, requests } = await scenario(t, [
      providerError("image_tools_conflict"),
      { content: transcription },
    ]);
    await assert.rejects(
      agent.turn(scope, state, { ...prompt, images: [image, image] }),
      match,
    );
    assert.equal(requests.length, 2);
    assert.equal(await agent.draft(scope), null);
  }
  const last = providerError("tools_unsupported");
  const retry = await scenario(t, [
    providerError("image_tools_conflict"),
    { content: '["账单清晰"]' },
    last,
  ]);
  await assert.rejects(
    retry.agent.turn(scope, state, prompt),
    (e) => e === last,
  );
  assert.equal(retry.requests.length, 3);
  const followup = await scenario(t, [
    { content: "请补充日期" },
    providerError("service_error", 429),
  ]);
  await assert.rejects(
    followup.agent.turn(scope, state, prompt),
    /service_error/,
  );
  assert.equal(await followup.agent.draft(scope), null);
});
