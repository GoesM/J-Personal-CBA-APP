// Android uses the desktop model and agent logic, without loading Node.
const { ModelService, defaultRates } = require("./ai-service.cjs");
const { LedgerAgent } = require("./ledger-agent.cjs");
const api = window.ledgerApi;

async function transport(url, { method, body, headers }) {
  if (new URL(url).protocol !== "https:")
    throw Error("手机端模型服务须使用 HTTPS。");
  const result = await window.ledgerNative("aiRequest", {
    url,
    method,
    body,
    headers,
    timeoutMs: 90000,
  });
  return {
    status: result.status,
    ok: result.status >= 200 && result.status < 300,
    text: async () => result.body,
    json: async () => {
      try {
        return JSON.parse(result.body);
      } catch {
        throw Error("模型服务没有返回有效的 JSON。");
      }
    },
  };
}
const service = new ModelService("", null, transport);
const agent = new LedgerAgent("", service);
async function scopeOf(expected) {
  const scope = await window.ledgerNative("aiScope");
  const requested =
    typeof expected === "string" ? expected : JSON.stringify(expected);
  if (
    !Array.isArray(scope) ||
    scope.length !== 2 ||
    !scope[1] ||
    (requested !== undefined && requested !== JSON.stringify(scope))
  )
    throw Error("当前账本已切换，请重新操作。");
  return scope;
}
async function loadCurrent(scope) {
  const state = await api.load();
  await scopeOf(scope);
  if (!state) throw Error("请先打开账本。");
  return state;
}
Object.assign(api, {
  aiInfo: () => service.info(),
  aiConfigure(value) {
    if (new URL(value.base).protocol !== "https:")
      throw Error("手机端模型服务须使用 HTTPS。");
    return service.configure(value);
  },
  aiModels: () => service.models(),
  async aiRates(model) {
    const config = await service.config();
    return {
      rates: config.prices?.[model] || defaultRates(config.base, model),
    };
  },
  async aiUsage(days) {
    return service.usage(days, await scopeOf());
  },
  async aiHistory(value) {
    return agent.view(await scopeOf(value?.scope), value?.chatId);
  },
  async aiChats(value) {
    return agent.listChats(await scopeOf(value.scope), value.query);
  },
  async aiManageChat(value) {
    if (typeof value.chatId !== "string") throw Error("请先打开聊天记录");
    return agent.manageChat(await scopeOf(value.scope), value);
  },
  async aiSaveDraft(value) {
    const scope = await scopeOf(value.scope);
    return agent.saveEdit(scope, await loadCurrent(scope), value);
  },
  async aiTurn(value) {
    const scope = await scopeOf(value.scope);
    const result = await agent.turn(scope, await loadCurrent(scope), value);
    await scopeOf(scope);
    return result;
  },
  async aiDiscard(value) {
    return agent.discard(await scopeOf(value.scope), value);
  },
  async aiApply(value) {
    const scope = await scopeOf(value.scope);
    let previous;
    const store = {
      async load() {
        previous = await loadCurrent(scope);
        return previous;
      },
      async save(next) {
        await scopeOf(scope);
        await api.save(next, { scope, previous });
      },
    };
    return agent.apply(scope, store, value);
  },
  async cloudAI(scope) {
    return agent.cloudAI(await scopeOf(scope));
  },
  async cloudSetAI(value, scope, expected) {
    return agent.cloudSetAI(await scopeOf(scope), value, expected);
  },
});
