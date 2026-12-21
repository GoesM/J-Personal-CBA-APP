const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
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
