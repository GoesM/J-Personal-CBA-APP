const {
  randomUUID,
  localId,
  join,
  read,
  write,
  appendUsage,
  loadUsage,
  replaceUsage,
  protectToken,
  revealToken,
} = require("./ai-local.cjs");
const DEFAULT_BASE = "https://api.deepseek.com";
const DEFAULT_OUTPUT = 4096;
const DRAFT_OUTPUT = 16384;
function endpoint(input) {
  const u = new URL(input);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    throw Error("服务地址须使用 HTTPS，本机服务可用 HTTP。");
  return u.href.replace(/\/+$/, "");
}
const isDeepSeek = (base) => new URL(base).origin === DEFAULT_BASE;
function modelImageSupport(base, model, metadata) {
  const inputs =
    metadata?.input_modalities ?? metadata?.architecture?.input_modalities;
  if (Array.isArray(inputs) && inputs.length) return inputs.includes("image");
  if (isDeepSeek(base)) {
    if (
      [
        "deepseek-flash",
        "deepseek-v4-flash",
        "deepseek-v4-flash-vision-exp",
      ].includes(model)
    )
      return true;
    if (model === "deepseek-v4-pro") return false;
  }
  return null;
}
const requestHints = {
  image_unsupported:
    "当前模型不接受图片。请选择支持图片的模型，或粘贴账单文字。",
  tools_unsupported:
    "当前模型不接受工具调用。请在模型设置中选择支持工具调用的模型。",
  image_tools_conflict: "服务不接受在同一请求中同时使用图片和工具。",
  invalid_image: "服务无法读取图片。请重新导出 PNG、JPEG 或 WebP 截图后重试。",
  image_dimensions: "图片尺寸超出服务限制。请把长截图分段，再重新添加。",
  request_too_large: "请求体超过服务大小限制。请压缩图片或分批提交材料。",
  context_length: "本次输入超过模型上下文限制。请缩短描述或分批提交材料。",
  output_limit: "服务限制了单次输出长度。请分批提交或选择支持更长输出的模型。",
  invalid_tools: "服务未接受工具定义。请核对所选服务与模型的工具调用接口。",
  invalid_messages:
    "服务未接受对话消息格式。请检查所选服务是否兼容 Chat Completions。",
  invalid_model: "服务找不到所选模型。请刷新可用模型列表并重新选择。",
  bad_request: "服务拒绝了本次请求，返回的信息不足以确定具体字段。",
};
// Read only an explicit numeric ceiling. Provider text itself can contain private material.
function outputCeiling(detail) {
  const match = detail.match(
    /(?:at most|limited to|less than or equal to|<=|between\s+\d+\s+and|\[\s*\d+\s*,|上限(?:为|是)?|不能超过)\s*(\d{1,3},\d{3}|\d{1,6})\b/i,
  );
  return match ? Number(match[1].replace(",", "")) : 0;
}
function rejectedInput(detail, status) {
  if (status === 413) return "request_too_large";
  if (
    status === 404 &&
    /model_not_found|no such model|model.{0,40}(does not exist|not found)/i.test(
      detail,
    )
  )
    return "invalid_model";
  if (![400, 415, 422].includes(status)) return null;
  if (
    /request (body|entity|payload).{0,40}(too large|exceed)|payload.too.large|content length exceeded/i.test(
      detail,
    )
  )
    return "request_too_large";
  if (
    /context[_ ]length|context[_ ]window|maximum context|too many tokens|上下文.{0,12}(超|长)/i.test(
      detail,
    )
  )
    return "context_length";
  if (
    /max[_ ](?:(?:completion|output)[_ ])?tokens|output token limit|输出.{0,8}上限/i.test(
      detail,
    ) &&
    (outputCeiling(detail) ||
      /too (?:large|high)|exceed|out of range|must be (?:less|between)|超出|过大/i.test(
        detail,
      ))
  )
    return "output_limit";
  if (
    /model_not_found|no such model|model.{0,40}(does not exist|not found)/i.test(
      detail,
    )
  )
    return "invalid_model";
  if (
    /image.{0,60}(dimension|width|height|resolution)|(?:width|height|resolution).{0,24}(?:exceed|large)|图片.{0,10}(尺寸|分辨率)/i.test(
      detail,
    )
  )
    return "image_dimensions";
  if (
    /(tools?.{0,45}(with|alongside|together with) (images?|vision)|(?:images?|vision).{0,45}(with|alongside|together with) tools?)/i.test(
      detail,
    )
  )
    return "image_tools_conflict";
  if (
    /reasoning_content|tool_call_id|tool (?:result|response) message|messages? must alternate/i.test(
      detail,
    )
  )
    return "invalid_messages";
  if (
    /invalid_image|invalid.{0,12}(?:base64|image data)|image.{0,30}(decod|corrupt)|(?:unsupported|invalid).{0,8}(?:image (?:format|type)|mime)|image format.{0,12}(not supported|unsupported)|不支持.{0,4}图片格式/i.test(
      detail,
    )
  )
    return "invalid_image";
  if (
    /(?:image|vision|multimodal).{0,35}(?:not supported|not allowed|unsupported|only supported by)|(?:does not support|doesn't support|不支持|unsupported).{0,18}(?:images?|图像|图片|vision|image_url)|only text (?:input|content)|text.only model/i.test(
      detail,
    )
  )
    return "image_unsupported";
  if (
    /(?:tool calling|function calling|tools?).{0,28}(?:not supported|not allowed|unsupported)|(?:not support|doesn't support|不支持).{0,12}(?:tools?|function call|工具调用)/i.test(
      detail,
    )
  )
    return "tools_unsupported";
  if (
    /invalid_function_parameters|invalid tool|function.{0,28}schema|tools\[\d+\].{0,50}parameters/i.test(
      detail,
    )
  )
    return "invalid_tools";
  if (
    /image_url|invalid.{0,18}(?:image|picture)|image.{0,24}(?:invalid|format|unsupported)|unable to process.{0,8}image/i.test(
      detail,
    )
  )
    return "invalid_image";
  if (/messages\[|messages\.\d|invalid message/i.test(detail))
    return "invalid_messages";
  return "bad_request";
}
async function serviceError(res, route) {
  let detail = "",
    label = "";
  try {
    let data;
    if (typeof res.text === "function") {
      const raw = await res.text();
      try {
        data = JSON.parse(raw);
      } catch {
        detail = raw;
      }
    } else data = await res.json();
    if (data) {
      const error = data.error ?? data;
      detail =
        typeof error === "string"
          ? error
          : [error.code, error.type, error.param, error.message]
              .filter((v) => typeof v === "string")
              .join(" ");
      const knownCodes = [
        "invalid_request_error",
        "unsupported_parameter",
        "unsupported_value",
        "invalid_value",
        "invalid_type",
        "invalid_model",
        "model_not_found",
        "invalid_image",
        "context_length_exceeded",
        "invalid_function_parameters",
      ];
      if (knownCodes.includes(error.code))
        label += " 错误代码 " + error.code + "。";
      if (
        typeof error.param === "string" &&
        /^(model|tools|messages|max_tokens|max_completion_tokens|thinking|tool_choice)(?:\[\d{1,4}\]|\.(?:\d{1,4}|content|type|function|name|parameters|image_url|url|role|reasoning_content)){0,8}$/.test(
          error.param,
        )
      ) {
        label += " 涉及字段 " + error.param + "。";
      }
    }
  } catch {
    /* Some gateways reply without a body. */
  }
  // Provider diagnostics can echo an image, prompt or token. Display only our hints and known identifiers.
  detail = detail.slice(0, 3500);
  const kind = rejectedInput(detail, res.status);
  const hint =
    requestHints[kind] ||
    {
      401: "请检查 Token。",
      402: "请检查服务账户余额。",
      403: "请检查模型权限。",
      404: "请检查服务地址、模型名称与接口路径。",
      429: "请稍后重试或检查配额。",
    }[res.status] ||
    "请检查模型服务状态后重试。";
  const error = new Error(
    (route === "/models" ? "获取模型列表" : "模型请求") +
      "返回 HTTP " +
      res.status +
      "。" +
      hint +
      label,
  );
  error.kind = kind || "service_error";
  error.status = res.status;
  if (kind === "output_limit")
    error.outputCeiling = outputCeiling(detail) || DEFAULT_OUTPUT;
  // Some services count the requested completion budget against the context window.
  if (
    kind === "context_length" &&
    /max[_ ]tokens|completion|输出/i.test(detail)
  )
    error.outputCeiling = DEFAULT_OUTPUT;
  return error;
}
// A provider's URL path can itself contain a credential. Only send the origin
// and the billing fields, never the local scope or the service configuration.
function publicUsage(row) {
  const {
    id,
    time,
    mode,
    model,
    base,
    input,
    output,
    cached,
    known,
    cost,
    basis,
  } = row;
  if (
    typeof id !== "string" ||
    !id ||
    typeof model !== "string" ||
    ![time, input, output, cached].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    (cost != null && !Number.isFinite(cost)) ||
    typeof known !== "boolean"
  )
    throw Error("AI 用量记录无效，未合并。");
  return {
    id,
    time,
    ...(mode ? { mode } : {}),
    model,
    base: new URL(endpoint(base)).origin,
    input,
    output,
    cached,
    known,
    cost: cost ?? null,
    ...(basis ? { basis } : {}),
  };
}
function defaultRates(base, model) {
  if (!isDeepSeek(base)) return null;
  if (
    [
      "deepseek-flash",
      "deepseek-v4-flash",
      "deepseek-v4-flash-vision-exp",
    ].includes(model)
  )
    return { input: 2, cached: 0.04, output: 8, basis: "高峰参考价" };
  if (model === "deepseek-v4-pro")
    return { input: 9, cached: 0.3, output: 27, basis: "高峰参考价" };
  return null;
}
function priceFactor(rates, time) {
  if (rates?.basis !== "高峰参考价") return 1;
  const t = new Date(time + 8 * 3600000),
    day = t.getUTCDay(),
    h = t.getUTCHours();
  return day >= 1 && day <= 5 && ((h >= 9 && h < 12) || (h >= 14 && h < 18))
    ? 1
    : 0.5;
}
class ModelService {
  constructor(root, secure, transport = fetch) {
    this.root = root;
    this.file = join(root, "ai-settings.json");
    this.secure = secure;
    this.fetch = transport;
    this.discoveredImage = new Map();
    this.outputLimits = new Map();
  }
  async config() {
    return read(this.file, {
      base: DEFAULT_BASE,
      model: "",
      secret: "",
      prices: {},
    });
  }
  imageCapability(c) {
    const key = JSON.stringify([c.base, c.model]);
    if (this.discoveredImage.has(key)) return this.discoveredImage.get(key);
    return typeof c.image === "boolean"
      ? c.image
      : modelImageSupport(c.base, c.model);
  }
  async info() {
    const c = await this.config();
    return {
      base: c.base,
      model: c.model,
      image: this.imageCapability(c),
      hasToken: !!c.secret,
      rates: c.prices?.[c.model] || defaultRates(c.base, c.model),
    };
  }
  async configure({ base, token, model, rates }) {
    const prev = await this.config(),
      url = endpoint(base),
      same = url === prev.base;
    let secret = same ? prev.secret : "";
    if (typeof token === "string" && token.trim()) {
      secret = protectToken(this.secure, token.trim());
    }
    const prices = same ? { ...prev.prices } : {};
    if (rates && model) {
      for (const k of ["input", "cached", "output"])
        if (
          typeof rates[k] !== "number" ||
          !Number.isFinite(rates[k]) ||
          rates[k] < 0
        )
          throw Error("单价须为非负数。");
      prices[model] = {
        input: rates.input,
        cached: rates.cached,
        output: rates.output,
        basis: "自定义价格",
      };
    }
    if (rates === null && model) delete prices[model];
    const image = this.imageCapability({
      base: url,
      model,
      image: same && model === prev.model ? prev.image : undefined,
    });
    await write(this.file, {
      base: url,
      secret,
      model: model || "",
      image,
      prices,
    });
    return this.info();
  }
  async request(c, route, body) {
    const token = c.secret ? revealToken(this.secure, c.secret) : "";
    const res = await this.fetch(c.base + route, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(90000),
    });
    if (!res.ok) throw await serviceError(res, route);
    return res.json();
  }
  async models() {
    const c = await this.config();
    const result = await this.request(c, "/models");
    if (!Array.isArray(result.data)) throw Error("模型列表格式不正确。");
    return result.data
      .filter((m) => typeof m.id === "string")
      .map((m) => {
        const image = modelImageSupport(c.base, m.id, m);
        const key = JSON.stringify([c.base, m.id]);
        this.discoveredImage.set(key, image);
        const limit =
          m.max_output_tokens ??
          m.max_completion_tokens ??
          m.top_provider?.max_completion_tokens;
        if (Number.isSafeInteger(limit) && limit > 0)
          this.outputLimits.set(key, limit);
        return { id: m.id, image };
      });
  }
  async chat(c, messages, tools, mode) {
    const time = Date.now(),
      key = JSON.stringify([c.base, c.model]),
      body = {
        model: c.model,
        messages,
        ...(tools?.length ? { tools } : {}),
        max_tokens: Math.min(
          mode === "record" ? DRAFT_OUTPUT : DEFAULT_OUTPUT,
          this.outputLimits.get(key) ?? Infinity,
        ),
        ...(isDeepSeek(c.base) ? { thinking: { type: "disabled" } } : {}),
      };
    let result;
    try {
      result = await this.request(c, "/chat/completions", body);
    } catch (error) {
      // Retry only a rejected request, never a completion that could already be billed.
      const lower = error.outputCeiling;
      if (!lower || lower >= body.max_tokens) throw error;
      body.max_tokens = lower;
      result = await this.request(c, "/chat/completions", body);
      if (error.kind === "output_limit") this.outputLimits.set(key, lower);
    }
    const usage = result.usage,
      rates = c.prices?.[c.model] || defaultRates(c.base, c.model);
    const known =
      Number.isFinite(usage?.prompt_tokens) &&
      Number.isFinite(usage?.completion_tokens);
    const input = known ? usage.prompt_tokens : 0,
      output = known ? usage.completion_tokens : 0,
      cached = Math.min(
        input,
        usage?.prompt_cache_hit_tokens ??
          usage?.prompt_tokens_details?.cached_tokens ??
          0,
      );
    const cost =
      known && rates
        ? (((input - cached) * rates.input +
            cached * rates.cached +
            output * rates.output) *
            priceFactor(rates, time)) /
          1e6
        : null;
    await appendUsage(this.root, {
      id: randomUUID(),
      scope: c.usageScope ? localId(c.usageScope) : undefined,
      time,
      mode,
      model: c.model,
      base: c.base,
      input,
      output,
      cached,
      known,
      cost,
      basis: rates?.basis,
    });
    const choice = result.choices?.[0];
    const reason =
      choice?.finish_reason ??
      choice?.stop_reason ??
      result.finish_reason ??
      result.stop_reason;
    if (/^(?:length|max_(?:completion_|output_)?tokens)$/i.test(reason)) {
      const error = new Error(
        mode === "record"
          ? "模型输出达到长度上限，本轮草稿未更新。请按平台或日期分批提交账单，或选择支持更长输出的模型。"
          : "模型输出达到长度上限，答复不完整。请缩小提问范围或要求简短回答。",
      );
      error.kind = "output_truncated";
      throw error;
    }
    const message = choice?.message;
    if (!message) throw Error("服务未返回对话消息。");
    return message;
  }
  // Older logs cannot be attributed to a ledger safely without an explicit choice.
  async bindLegacyUsage(scope) {
    const rows = await loadUsage(this.root);
    let count = 0;
    for (const row of rows) {
      if (row.scope) continue;
      row.id ||= randomUUID();
      row.scope = localId(scope);
      count++;
    }
    if (count) await replaceUsage(this.root, rows);
    return count;
  }
  async cloudUsage(scope) {
    const id = localId(scope);
    return (await loadUsage(this.root))
      .filter((row) => row.scope === id)
      .map(publicUsage);
  }
  async applyCloudUsage(scope, usage) {
    const key = localId(scope);
    const rows = await loadUsage(this.root);
    const other = rows.filter((row) => row.scope !== key);
    await replaceUsage(this.root, [
      ...other,
      ...usage.map((row) => ({ ...publicUsage(row), scope: key })),
    ]);
  }
  async usage(days, scope) {
    if (![1, 7, 30, 365].includes(days)) throw Error("无效时间范围");
    const rows = await loadUsage(this.root);
    const usageKey = scope && localId(scope);
    const now = Date.now(),
      day = 86400000,
      start = now - days * day;
    const step = days === 1 ? day / 24 : days === 365 ? 7 * day : day;
    const empty = () => ({
      calls: 0,
      input: 0,
      output: 0,
      cached: 0,
      cost: 0,
      unknown: 0,
      unmetered: 0,
    });
    const totals = empty(),
      groups = new Map(),
      recent = [];
    const buckets = Array.from(
      { length: Math.ceil((days * day) / step) },
      (_, i) => ({
        start: start + i * step,
        end: Math.min(now, start + (i + 1) * step),
        ...empty(),
      }),
    );
    function count(group, row) {
      group.calls++;
      group.input += row.input;
      group.output += row.output;
      group.cached += row.cached;
      if (row.cost == null) group.unknown++;
      else group.cost += row.cost;
      if (!row.known) group.unmetered++;
    }
    for (const row of rows) {
      if (usageKey && row.scope && row.scope !== usageKey) continue;
      if (row.time < start || row.time > now) continue;
      const key = row.base + " | " + row.model;
      if (!groups.has(key))
        groups.set(key, { model: row.model, base: row.base, ...empty() });
      count(groups.get(key), row);
      count(totals, row);
      count(
        buckets[
          Math.min(buckets.length - 1, Math.floor((row.time - start) / step))
        ],
        row,
      );
      recent.push(row);
    }
    recent.sort((a, b) => b.time - a.time);
    return {
      totals,
      buckets,
      models: [...groups.values()],
      recent: recent.slice(0, 30),
    };
  }
}
module.exports = {
  ModelService,
  read,
  write,
  defaultRates,
  priceFactor,
  modelImageSupport,
  publicUsage,
};
