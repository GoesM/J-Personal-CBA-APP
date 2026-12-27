const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LedgerAgent } = require("../desktop/ledger-agent.cjs");
const {
  ModelService,
  modelImageSupport,
} = require("../desktop/ai-service.cjs");
async function temp(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ledger-model-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
test("读图请求省略 tools，下一步账本请求声明工具，两次成功调用分别计量", async (t) => {
  const root = await temp(t),
    requests = [];
  const service = new ModelService(root, {}, async (url, opts) => {
    requests.push(JSON.parse(opts.body));
    return Response.json({
      choices: [{ message: { content: "摘要" } }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    });
  });
  const config = { base: "https://api.deepseek.com", model: "deepseek-flash" };
  const images = [
    {
      role: "user",
      content: [
        { type: "text", text: "读取账单" },
        { type: "image_url", image_url: { url: "data:image/png;base64,Qg==" } },
      ],
    },
  ];
  await service.chat(config, images, [], "record");
  const tools = [
    {
      type: "function",
      function: { name: "query_ledger", parameters: { type: "object" } },
    },
  ];
  await service.chat(
    config,
    [{ role: "user", content: "识别摘要" }],
    tools,
    "record",
  );
  assert.deepEqual(requests[0].messages, images);
  assert(!("tools" in requests[0]));
  assert.deepEqual(requests[1].tools, tools);
  const report = await service.usage(1);
  assert.equal(report.totals.calls, 2);
  assert.equal(report.totals.input, 2);
});
test("智填预留长输出，智问保持原上限，模型声明的较低上限仅作用于对应服务和模型", async (t) => {
  const requests = [];
  const service = new ModelService(await temp(t), {}, async (url, opts) => {
    if (url.endsWith("/models"))
      return Response.json({
        data: [{ id: "short", max_output_tokens: 2048 }],
      });
    requests.push(JSON.parse(opts.body));
    return Response.json({
      choices: [{ message: { content: "完成" }, finish_reason: "stop" }],
    });
  });
  const config = { base: "https://first.test", model: "short" };
  await service.configure(config);
  await service.models();
  await service.chat(config, [], [], "record");
  await service.chat({ ...config, model: "long" }, [], [], "record");
  await service.chat(
    { ...config, base: "https://other.test" },
    [],
    [],
    "record",
  );
  await service.chat({ ...config, model: "long" }, [], [], "ask");
  assert.deepEqual(
    requests.map((r) => r.max_tokens),
    [2048, 16384, 16384, 4096],
  );
});
test("输出预算被拒时降低上限重试一次，工具及输入不变，仅计量实际生成", async (t) => {
  for (const [diagnostic, limit, next = limit] of [
    ["max_tokens must be in [1, 8192]", 8192],
    ["max_tokens is too large", 4096],
    ["max_tokens: model supports at most 2,048 completion tokens", 2048],
    ["maximum context length exceeded, 16384 in the completion", 4096, 16384],
  ]) {
    const requests = [];
    const service = new ModelService(await temp(t), {}, async (_, opts) => {
      requests.push(JSON.parse(opts.body));
      if (requests.length === 1)
        return Response.json(
          { error: { message: diagnostic } },
          { status: 400 },
        );
      return Response.json({
        choices: [{ message: { content: "已整理" } }],
        usage: { prompt_tokens: 100, completion_tokens: 300 },
      });
    });
    const config = { base: "https://chat.test", model: "test" };
    const messages = [{ role: "user", content: "整理账单" }];
    const tools = [{ type: "function", function: { name: "propose_entries" } }];
    for (let i = 0; i < 2; i++)
      await service.chat(config, messages, tools, "record");
    assert.deepEqual(
      requests.map((r) => r.max_tokens),
      [16384, limit, next],
    );
    assert.deepEqual(requests[1], { ...requests[0], max_tokens: limit });
    const report = await service.usage(1);
    assert.equal(report.totals.calls, 2);
    assert.equal(report.totals.output, 600);
  }
});
test("即使截断回复的工具参数能解析，也不覆盖已保存的草稿和对话", async (t) => {
  const root = await temp(t);
  let calls = 0;
  const service = new ModelService(root, {}, async () => {
    calls++;
    return Response.json({
      choices: [
        {
          finish_reason: calls === 1 ? "tool_calls" : "length",
          message: {
            tool_calls: [
              {
                id: "plan",
                type: "function",
                function: {
                  name: "propose_entries",
                  arguments: JSON.stringify({
                    changes: [
                      {
                        action: "create",
                        fields: { description: "午餐", amount: 30 },
                      },
                    ],
                    reason: "待核对",
                  }),
                },
              },
            ],
          },
        },
      ],
    });
  });
  await service.configure({ base: "https://test.example", model: "test" });
  const agent = new LedgerAgent(root, service);
  const scope = ["测试", "临时"];
  const turn = () =>
    agent.turn(
      scope,
      { categories: [], entries: [] },
      { mode: "record", text: "整理交易" },
    );
  await turn();
  const before = await agent.view(scope);
  await assert.rejects(turn(), /草稿未更新/);
  assert.deepEqual(await agent.view(scope), before);
  assert.equal(calls, 2);
  assert.equal((await service.usage(1)).totals.unmetered, 2);
});
test("截断的工具调用或文字先计入费用再报错，不交付残缺答复且不再次扣费", async (t) => {
  const root = await temp(t);
  const responses = [
    {
      finish_reason: "length",
      message: {
        tool_calls: [
          {
            function: {
              name: "propose_entries",
              arguments: '{"changes":[{"private":"敏感信息',
            },
          },
        ],
      },
    },
    { finish_reason: "max_tokens", message: { content: "敏感信息" } },
    { stop_reason: "MAX_OUTPUT_TOKENS" },
  ];
  const service = new ModelService(root, {}, async () =>
    Response.json({
      choices: [responses.shift()],
      usage: { prompt_tokens: 100, completion_tokens: 2048 },
    }),
  );
  const config = {
    base: "https://test.example",
    model: "m",
    prices: { m: { input: 2, cached: 1, output: 5 } },
  };
  for (const mode of ["record", "ask", "record"]) {
    await assert.rejects(service.chat(config, [], [], mode), (error) => {
      assert.equal(error.kind, "output_truncated");
      assert.match(
        error.message,
        mode === "record" ? /草稿未更新.*分批/ : /答复不完整/,
      );
      assert.doesNotMatch(error.message, /敏感信息/);
      return true;
    });
  }
  const { totals } = await service.usage(1);
  assert.equal(totals.calls, 3);
  assert.equal(totals.output, 6144);
  assert.equal(totals.cost, (3 * (100 * 2 + 2048 * 5)) / 1e6);
  assert.doesNotMatch(
    await fs.readFile(path.join(root, "ai-usage.jsonl"), "utf8"),
    /敏感信息/,
  );
});
test("官方模型能力与实际服务地址匹配，可发现的图片能力跨重启保留", async (t) => {
  const root = await temp(t);
  const service = new ModelService(root, {}, async () =>
    Response.json({
      data: [
        { id: "a", input_modalities: ["text"] },
        { id: "b", architecture: { input_modalities: ["text", "image"] } },
        { id: "unknown" },
      ],
    }),
  );
  const base = "https://custom.test/v1";
  await service.configure({ base, model: "" });
  assert.deepEqual(await service.models(), [
    { id: "a", image: false },
    { id: "b", image: true },
    { id: "unknown", image: null },
  ]);
  await service.configure({ base, model: "b" });
  assert.equal((await new ModelService(root, {}).info()).image, true);
  await service.configure({ base: "https://another.test", model: "b" });
  assert.equal((await service.info()).image, null);
  assert.equal(
    modelImageSupport("https://api.deepseek.com/v1", "deepseek-flash"),
    true,
  );
  assert.equal(
    modelImageSupport(
      "https://api.deepseek.com",
      "deepseek-v4-flash-vision-exp",
    ),
    true,
  );
  assert.equal(
    modelImageSupport("https://api.deepseek.com", "deepseek-v4-pro"),
    false,
  );
  assert.equal(modelImageSupport(base, "deepseek-v4-pro"), null);
  assert.equal(
    modelImageSupport("https://api.deepseek.com", "deepseek-flash", {
      input_modalities: ["text"],
    }),
    false,
  );
});
test("请求失败按返回原因提示，错误内容不得回显 Token、图片、聊天或账本内容", async (t) => {
  const root = await temp(t);
  const privateText = "午餐报销999元 private-key data:image/png;base64,Qg==";
  for (const [status, message, kind] of [
    [400, "This model does not support image inputs", "image_unsupported"],
    [400, "Invalid image format for PNG", "invalid_image"],
    [400, "Image width exceeds 8192", "image_dimensions"],
    [400, "Tool calling is not supported", "tools_unsupported"],
    [422, "invalid schema in tools[0].function.parameters", "invalid_tools"],
    [400, "missing reasoning_content in assistant message", "invalid_messages"],
    [400, "maximum context length is exceeded", "context_length"],
    [413, "entity is too large", "request_too_large"],
    [400, "unknown option", "bad_request"],
    [401, "image modality not supported", "service_error"],
  ]) {
    const param = kind === "bad_request" ? "max_tokens" : "messages[0].content";
    const service = new ModelService(root, {}, async () =>
      Response.json(
        {
          error: {
            message: message + " " + privateText,
            code: "invalid_request_error",
            param,
          },
        },
        { status },
      ),
    );
    await assert.rejects(
      service.chat(
        { base: "https://example.test", model: "test" },
        [],
        [],
        "record",
      ),
      (e) => {
        assert.equal(e.status, status);
        assert.equal(e.kind, kind);
        assert(e.message.includes(param));
        assert.match(e.message, /invalid_request_error/);
        assert.doesNotMatch(e.message, /private-key|午餐|base64/);
        if (kind === "bad_request") assert.doesNotMatch(e.message, /图片|工具/);
        return true;
      },
    );
  }
  const service = new ModelService(
    root,
    {},
    async () => new Response(privateText, { status: 400 }),
  );
  await assert.rejects(
    service.models(),
    (e) => e.kind === "bad_request" && !e.message.includes(privateText),
  );
  assert.equal((await service.usage(1)).totals.calls, 0);
});
