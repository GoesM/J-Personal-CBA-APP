const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const source = (name) =>
  fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
const nextFrame = () => new Promise((resolve) => setImmediate(resolve));

test("切换聊天保留各自的待发送材料与勾选，清空需确认，换账本后忽略迟到的搜索", async (t) => {
  const dom = new JSDOM(source("index.html"), {
    url: "https://ledger.test",
    runScripts: "outside-only",
  });
  const w = dom.window,
    q = (selector) => w.document.querySelector(selector);
  t.after(() => w.close());
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const first = {
    scope: "甲",
    chatId: "A",
    title: "午饭",
    history: [{ role: "user", text: "午饭 20 元" }],
    proposal: {
      id: "p1",
      changes: [{ after: { id: "row-1", description: "午饭", amount: 20 } }],
    },
  };
  const second = {
    scope: "甲",
    chatId: "B",
    title: "新对话",
    history: [],
    proposal: null,
  };
  let current = first,
    discarded,
    resolveSearch;
  w.ledgerAgentView = { ready: async () => {}, categoryName: () => "食" };
  const list = {
    scope: "甲",
    activeId: "B",
    chats: [
      {
        id: "A",
        title: "午饭",
        updatedAt: Date.now(),
        preview: "支出 **20** 元",
        hasDraft: true,
      },
    ],
  };
  w.ledgerApi = {
    aiInfo: async () => ({ base: "https://model.test", model: "test" }),
    aiHistory: async () => current,
    aiChats: async () => list,
    aiManageChat: async (request) => {
      assert.equal(request.scope, current.scope);
      assert.equal(request.chatId, current.chatId);
      current = request.action === "create" ? second : first;
      return current;
    },
    aiDiscard: async (request) => {
      discarded = { ...request };
      current = { ...current, proposal: null };
    },
  };
  for (const file of [
    "../node_modules/markdown-it/dist/browser/markdown-it.umd.min.js",
    "assistant-workspace.js",
    "assistant-chats.js",
    "assistant-review.js",
    "assistant.js",
  ])
    w.eval(source(file));
  assert.equal(
    w.document.querySelectorAll(
      '.app-shell button[aria-controls="assistant-drawer"]',
    ).length,
    1,
  );
  q("#ai-toggle").click();
  await nextFrame();
  q("#assistant-text").value = "费用平摊";
  const drop = new w.Event("drop", { cancelable: true });
  Object.defineProperty(drop, "dataTransfer", {
    value: {
      files: [
        {
          name: "午餐.txt",
          arrayBuffer: async () => new TextEncoder().encode("明细").buffer,
        },
      ],
    },
  });
  w.TextDecoder = TextDecoder;
  q("#assistant-drawer").dispatchEvent(drop);
  await nextFrame();
  q("[data-select]").click();
  q("#ai-new-chat").click();
  await nextFrame();
  assert.equal(q("#assistant-text").value, "");
  assert.equal(q("#assistant-images figure"), null);
  assert.equal(q("#ai-discard").hidden, true);
  q("#ai-chat-history").click();
  await nextFrame();
  assert.equal(q(".chat-excerpt").textContent, "支出 20 元");
  q('[data-chat-action="open"]').click();
  await nextFrame();
  assert.equal(q("#assistant-text").value, "费用平摊");
  assert.equal(q("#assistant-images summary").textContent, "午餐.txt");
  assert.equal(q("[data-select]").checked, false);
  q("#ai-discard").click();
  q("#ai-chat-cancel").click();
  assert.equal(discarded, undefined);
  q("#ai-discard").click();
  q("#ai-chat-confirm").click();
  await nextFrame();
  assert.deepEqual(discarded, { scope: "甲", chatId: "A", id: "p1" });
  assert.equal(q("#ai-proposal article"), null);
  assert.match(q("#ai-history").textContent, /午饭/);
  w.ledgerApi.aiChats = () =>
    new Promise((resolve) => {
      resolveSearch = resolve;
    });
  q("#ai-chat-history").click();
  current = { ...second, scope: "乙", chatId: "C" };
  w.dispatchEvent(new w.Event("ledger-scope-changed"));
  resolveSearch(list);
  await nextFrame();
  assert.equal(q("#ai-chat-list").childElementCount, 0);
  assert.equal(q("#ai-chat-library").hidden, true);
  assert.equal(q("#assistant-text").value, "");
  assert.equal(q("#assistant-images figure"), null);
});

test("智填可以边对话边编辑不完整草稿，多轮保留勾选，只确认所选项", async () => {
  const dom = new JSDOM(source("index.html"), {
    url: "https://ledger.test",
    runScripts: "outside-only",
  });
  const w = dom.window,
    q = (sel) => w.document.querySelector(sel);
  let draft = null,
    opened,
    applied = 0,
    seenByNextTurn,
    scope = "a";
  const expense = {
    id: "one",
    type: "expense",
    description: "午餐",
    categoryId: "food",
  };
  const other = {
    id: "two",
    type: "expense",
    amount: 4,
    date: "2026-12-08",
    description: "地铁",
    categoryId: "travel",
  };
  const rows = () =>
    Array.from(w.document.querySelectorAll("#ai-proposal article"));
  w.eval(source("accounting.js"));
  w.ledgerAgentView = {
    ready: async () => {},
    categoryName: (id) =>
      ({ food: "餐饮", travel: "交通", income: "收入类别" })[id],
    editDraft: (entry, options) => {
      opened = { entry, options };
    },
    applied: () => {
      applied++;
    },
  };
  w.ledgerApi = {
    aiInfo: async () => ({ base: "https://model.test", model: "mock" }),
    aiHistory: async () => ({ scope, proposal: draft, history: [] }),
    aiTurn: async (request) => {
      assert.equal(request.mode, "record");
      if (!draft) {
        draft = {
          id: "v1",
          changes: [
            { after: expense, issue: "请补充金额与日期" },
            { after: other },
          ],
        };
      } else {
        seenByNextTurn = structuredClone(draft.changes[0].after);
        draft = { ...draft, id: "v3" };
      }
    },
    aiSaveDraft: async ({ scope: book, id, index, after }) => {
      assert.equal(book, scope);
      assert.equal(id, "v1");
      assert.equal(index, 0);
      draft = { id: "v2", changes: [{ after }, { after: other }] };
      return draft;
    },
    aiApply: async (request) => {
      assert.equal(request.id, "v3");
      assert.deepEqual(
        Array.from(request.items, (it) => it.index),
        [0],
      );
      draft = { id: "v4", changes: [{ after: other }] };
      return { entries: [seenByNextTurn] };
    },
  };
  try {
    for (const file of [
      "../node_modules/markdown-it/dist/browser/markdown-it.umd.min.js",
      "assistant-chats.js",
      "assistant-review.js",
      "assistant.js",
    ])
      w.eval(source(file));
    q("#ai-toggle").click();
    await nextFrame();
    assert.equal(q("#ai-draft-workspace").hidden, false);
    q("#assistant-text").value = "午餐还没填金额，地铁 4 元";
    q("#ai-send").click();
    await nextFrame();
    assert.equal(rows().length, 2);
    assert.equal(q("#ai-composer").hidden, false);
    assert.equal(q("#ai-send").textContent, "更新草稿");
    assert.equal(rows()[0].querySelector("[data-select]").disabled, true);
    assert.match(rows()[0].textContent, /请补充金额与日期/);
    rows()[1].querySelector("[data-select]").click();
    rows()[0].querySelector(".ai-draft-edit").click();
    const edited = {
      ...opened.entry,
      date: "2026-12-08",
      type: "income",
      amount: 12,
      categoryId: "income",
      description: "同事还款",
      special: [
        {
          kind: "recovered",
          party: "小张",
          amount: 12,
          targetId: "internal-claim-id",
        },
      ],
    };
    assert.equal(opened.options.changes.length, 2);
    await opened.options.onSave(edited);
    assert.equal(rows()[0].querySelector("[data-select]").checked, true);
    assert.equal(rows()[1].querySelector("[data-select]").checked, false);
    q("#ai-hide").click();
    q("#ai-toggle").click();
    q("#assistant-text").value = "保留我修改的类型和类别";
    q("#ai-send").click();
    await nextFrame();
    assert.match(
      rows()[0].querySelector(".ai-draft-flows li").textContent,
      /债务（收回） · 小张 · ¥ 12.00/,
    );
    assert.doesNotMatch(rows()[0].textContent, /internal-claim-id/);
    assert.deepEqual(seenByNextTurn, edited);
    assert.equal(applied, 0);
    assert.match(rows()[0].textContent, /同事还款/);
    q("#ai-review-preview").click();
    assert.equal(applied, 0);
    q("#ai-apply").click();
    await nextFrame();
    assert.equal(applied, 1);
    assert.equal(rows().length, 1);
    assert.match(rows()[0].textContent, /地铁/);
    rows()[0].querySelector(".ai-draft-edit").click();
    scope = "b";
    draft = null;
    w.dispatchEvent(new w.Event("ledger-scope-changed"));
    await nextFrame();
    assert.equal(rows().length, 0);
    await assert.rejects(opened.options.onSave(edited), /当前草稿已更新/);
  } finally {
    w.close();
  }
});

test("截图请求失败后可带着原文、原图和草稿切换模型，已知纯文本模型仅阻止图片发送", async () => {
  const dom = new JSDOM(source("index.html"), {
    url: "https://ledger.test",
    runScripts: "outside-only",
  });
  const w = dom.window,
    q = (sel) => w.document.querySelector(sel);
  const cfg = {
    base: "https://api.deepseek.com",
    model: "unreported",
    image: null,
    hasToken: true,
  };
  const models = [
    { id: "unreported", image: null },
    { id: "text", image: false },
    { id: "vision", image: true },
  ];
  const proposal = {
    id: "draft",
    changes: [
      { after: { id: "draft-1", description: "午餐" }, issue: "金额待补充" },
    ],
  };
  const turns = [],
    originals = [];
  w.ledgerAgentView = { ready: async () => {}, categoryName: () => "餐饮" };
  w.ledgerImages = {
    prepare: async (imgs) => {
      originals.push([...imgs]);
      return imgs.map(() => "normalized");
    },
  };
  w.ledgerApi = {
    aiInfo: async () => ({ ...cfg }),
    aiModels: async () => models,
    aiRates: async () => ({}),
    aiHistory: async () => ({ scope: "book", history: [], proposal }),
    aiConfigure: async ({ model }) =>
      Object.assign(cfg, {
        model,
        image: models.find((x) => x.id === model).image,
      }),
    aiTurn: async (req) => {
      turns.push(req);
      if (cfg.model !== "vision")
        throw Error("模型服务返回 HTTP 400。图片格式错误。");
    },
  };
  try {
    for (const file of [
      "../node_modules/markdown-it/dist/browser/markdown-it.umd.min.js",
      "assistant-chats.js",
      "assistant-review.js",
      "assistant.js",
    ])
      w.eval(source(file));
    q("#ai-toggle").click();
    await nextFrame();
    q("#assistant-text").value = "截图里的金额是多少？";
    const drop = new w.Event("drop", { cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: {
        files: [new w.File(["receipt"], "账单.png", { type: "image/png" })],
      },
    });
    q("#assistant-drawer").dispatchEvent(drop);
    await new Promise((resolve, reject) => {
      if (q("#assistant-images img")) return resolve();
      const timer = setTimeout(() => {
        obs.disconnect();
        reject(Error("附件读取超时"));
      }, 3000);
      const obs = new w.MutationObserver(() => {
        if (q("#assistant-images img")) {
          clearTimeout(timer);
          obs.disconnect();
          resolve();
        }
      });
      obs.observe(q("#assistant-images"), { childList: true });
    });
    q("#ai-send").click();
    await nextFrame();
    assert.match(q("#assistant-status").textContent, /HTTP 400/);
    assert.equal(q("#ai-image-guidance").hidden, false);
    assert.match(q("#ai-image-guidance").textContent, /截图已保留/);
    assert.match(q("#ai-proposal").textContent, /午餐/);
    q("#ai-image-guidance button").click();
    await nextFrame();
    async function chooseModel(id) {
      q("#ai-model").value = id;
      q("#ai-model").dispatchEvent(new w.Event("change"));
      await nextFrame();
      q("#ai-save").click();
      await nextFrame();
    }
    await chooseModel("text");
    assert.equal(q("#ai-send").disabled, true);
    assert.match(q("#ai-image-guidance").textContent, /仅支持文字/);
    q("#ai-send").click();
    await nextFrame();
    assert.equal(turns.length, 1);
    q("#ai-image-guidance button").click();
    await nextFrame();
    await chooseModel("vision");
    assert.equal(q("#ai-send").disabled, false);
    assert.equal(q("#ai-image-guidance").hidden, true);
    assert.equal(q("#assistant-text").value, "截图里的金额是多少？");
    assert.equal(q("#assistant-images img").alt, "账单.png");
    q("#ai-send").click();
    await nextFrame();
    assert.equal(turns.length, 2);
    assert.deepEqual(originals[0], originals[1]);
    assert.match(originals[1][0], /^data:image\/png/);
    assert.equal(turns[1].text, turns[0].text);
    assert.equal(turns[1].images[0], "normalized");
    assert.equal(q("#assistant-images img"), null);
    assert.equal(q("#assistant-text").value, "");
    q('[data-mode="config"]').click();
    await nextFrame();
    await chooseModel("text");
    assert.equal(q("#ai-send").disabled, false, "移除图片后可继续发送文字");
  } finally {
    w.close();
  }
});
