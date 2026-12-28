const test = require("node:test");
const assert = require("node:assert/strict");
const cloud = require("../src/cloud-core.js");
const accounting = require("../src/accounting.js");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const schema = require("../src/ledger-schema.js");

const bookId = "a".repeat(32);
const config = () =>
  cloud.parse(
    "https://ledger.example.org/cba",
    "cba1.ca." + "x".repeat(43),
    cloud.newKey(),
  );

function entry(id, amount = 20) {
  return {
    id,
    type: "expense",
    categoryId: "meal",
    date: "2026-09-01",
    amount,
    color: "#efe8cf",
    description: "测试午餐 " + id,
  };
}

function example() {
  return cloud.validate({
    version: 1,
    appearance: "INTJ",
    state: {
      schemaVersion: 2,
      categories: [
        {
          id: "meal",
          name: "餐饮",
          type: "expense",
          color: "#efe8cf",
          icon: "餐",
        },
        {
          id: "pay",
          name: "薪资",
          type: "income",
          color: "#9fe1af",
          icon: "收",
        },
      ],
      entries: [entry("lunch")],
      finance: {
        initialCapital: 100,
        initialDate: "2026-01-01",
        projects: [],
        transfers: [],
      },
    },
    chats: [
      {
        id: "ask-1",
        title: "午餐",
        customTitle: false,
        updatedAt: 1789000000000,
        contextStart: 0,
        history: [{ role: "user", text: "测试午餐多少钱？" }],
        draft: {
          id: "draft-1",
          base: "test",
          changes: [{ action: "add", entry: entry("draft", 15) }],
        },
      },
    ],
    usage: [
      {
        id: "usage-1",
        time: 1789000000000,
        mode: "record",
        model: "test",
        base: "https://ai.example.org",
        input: 24,
        output: 4,
        cached: 0,
        known: true,
        cost: 0.01,
      },
    ],
  });
}

test("轮询只接受版本信息，额外的未认证内容不可改写本地基线", async () => {
  const base = example(),
    cfg = { ...config(), bookId, revision: 5, blob: "cached" };
  const extra = example();
  extra.state.entries = [];
  const read = await cloud.remoteState(
    async () => ({
      status: 200,
      data: { bookId, revision: 5, data: extra, blob: "unknown" },
    }),
    cfg,
    base,
  );
  assert.ok(cloud.equal(read.data, base));
  assert.equal(read.blob, cfg.blob);
});

test("新设备收到真实界面的首次确认后下载，随后新增账目必须再次上传", async (t) => {
  const source = (name) =>
    fs.readFileSync(path.join(__dirname, "../src", name), "utf8");
  const dom = new JSDOM(source("index.html"), {
    url: "https://app.example.org/",
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  const w = dom.window,
    $ = (s) => w.document.querySelector(s);
  w.scrollTo = () => {};
  w.structuredClone = structuredClone;
  w.LedgerCloud = cloud;
  w.LedgerSchema = schema;
  w.LedgerAccounting = accounting;
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function (value) {
    this.open = false;
    this.returnValue = value;
    this.dispatchEvent(new w.Event("close"));
  };
  const cfg = config(),
    remote = example();
  remote.state.analysisPreferences.basis = "actual";
  let db,
    pairing,
    chat = { chats: [], usage: [] };
  const server = {
    bookId,
    revision: 1,
    blob: await cloud.seal(remote, cfg.key, bookId, 1),
  };
  w.ledgerApi = {
    platform: "win32",
    onBeforeClose: () => {},
    closeReady: () => {},
    info: async () => ({
      scope: ["book", "1"],
      dataPath: "book",
      backupPath: "backups",
    }),
    load: async () => null,
    save: async (doc) => {
      db = schema.validateState(structuredClone(doc));
    },
    getAppearance: async () => "INTJ",
    cloudAI: async () => structuredClone(chat),
    cloudSetAI: async (data) => {
      chat = structuredClone(data);
    },
    cloudRead: async () => null,
    cloudWrite: async (value) => {
      pairing = structuredClone(value);
    },
    cloudRequest: async ({ method, path, body }) => {
      if (path === "status")
        return { status: 200, data: { bookId, revision: server.revision } };
      if (method === "GET") return { status: 200, data: { ...server } };
      assert.equal(body.baseRevision, server.revision);
      server.blob = body.blob;
      return { status: 200, data: { revision: ++server.revision } };
    },
  };
  async function until(predicate) {
    for (let i = 0; i < 150; i++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail($("#cloud-status").textContent);
  }
  w.eval(source("cloud-ui.js"));
  w.eval(source("app.js"));
  await until(() => $("#cloud-setup").onclick && db);
  $("#cloud-setup").click();
  $("#cloud-url").value = cfg.url;
  $("#cloud-code").value = "cba1.ca." + cfg.token;
  $("#cloud-key").value = cfg.key;
  $("#cloud-connect").click();
  await until(() => $("#cloud-accept"));
  assert.equal(db.entries.length, 0);
  assert.equal(pairing, undefined);
  $("#cloud-accept").click();
  await until(() => !$("#cloud-panel").inert);
  assert.equal(pairing?.revision, 1, $("#cloud-status").textContent);
  assert.deepEqual(db.entries, remote.state.entries);
  assert.deepEqual(chat.chats, remote.chats);
  $("#top-add").click();
  $("#entry-amount").value = "13.25";
  $("#entry-description").value = "同步后新增";
  $("#entry-form").dispatchEvent(
    new w.Event("submit", { bubbles: true, cancelable: true }),
  );
  await until(
    () =>
      db.entries.length === 2 && $("#entry-modal").classList.contains("hidden"),
  );
  $("#cloud-now").click();
  await until(() => !$("#cloud-panel").inert);
  assert.equal(server.revision, 2, $("#cloud-status").textContent);
  const next = await cloud.open(server.blob, cfg.key, bookId, 2);
  assert.deepEqual(next.state.entries, db.entries);
  $("#cloud-disconnect").click();
  await until(() => $("#cloud-accept"));
  $("#cloud-accept").click();
  await until(() => !$("#cloud-panel").inert);
  assert.equal(pairing, null);
  assert.deepEqual(next.state.entries, db.entries);
  assert.equal(server.revision, 2);
});

test("配对校验 HTTPS、指纹、设备码与独立恢复密钥", () => {
  const cfg = config();
  assert.match(cfg.key, /^[a-zA-Z0-9_-]{43}$/);
  assert.notEqual(config().key, cfg.key);
  assert.equal(cfg.url, "https://ledger.example.org/cba/");
  const code = "cba1." + "b".repeat(64) + "." + cfg.token;
  assert.equal(cloud.parse(cfg.url, code, cfg.key).pin, "b".repeat(64));
  for (const url of [
    "http://ledger.example.org/cba",
    "https://user:pass@ledger.example.org/cba",
    "https://ledger.example.org/?foo",
    "file:///data",
  ])
    assert.throws(() => cloud.parse(url, code, cfg.key));
  assert.throws(() => cloud.parse(cfg.url, cfg.token, cfg.key));
  assert.throws(() => cloud.parse(cfg.url, code, cfg.key.slice(1)));
});

test("加密快照每次随机化，绑定账本与修订号，拒绝错误密钥和损坏的密文", async () => {
  const { key } = config(),
    doc = example();
  const blob = await cloud.seal(doc, key, bookId, 1);
  assert.notEqual(blob, await cloud.seal(doc, key, bookId, 1));
  assert.deepEqual(await cloud.open(blob, key, bookId, 1), doc);
  await assert.rejects(cloud.open(blob, cloud.newKey(), bookId, 1));
  await assert.rejects(cloud.open(blob, key, "b".repeat(32), 1));
  await assert.rejects(cloud.open(blob, key, bookId, 2));
  for (const index of [0, 13, -1]) {
    const raw = Buffer.from(blob, "base64");
    raw[index < 0 ? raw.length + index : index] ^= 1;
    await assert.rejects(cloud.open(raw.toString("base64"), key, bookId, 1));
  }
});

test("解密成功仍需验证债务、账目、会话和用量格式", async () => {
  const { key } = config();
  for (const corrupt of [
    (doc) => {
      doc.version = 999;
    },
    (doc) => {
      doc.appearance = "unknown";
    },
    (doc) => {
      doc.state.entries[0].categoryId = "missing";
    },
    (doc) => {
      doc.chats[0].history = "not an array";
    },
    (doc) => {
      doc.usage.push(structuredClone(doc.usage[0]));
    },
  ]) {
    const doc = example();
    corrupt(doc);
    // Seal deliberately malformed remote input without going through publish().
    const blob = await cloud.seal(doc, key, bookId, 1);
    await assert.rejects(cloud.open(blob, key, bookId, 1));
  }
});

test("三方合并按 ID 保留同日不同账目，合并形象、分类、理财、聊天与用量", () => {
  const base = example(),
    local = example(),
    remote = example();
  local.state.entries.push(entry("phone", 5));
  remote.state.entries.push(entry("linux", 8));
  remote.appearance = "ENTJ";
  remote.state.categories[0].color = "#cc6633";
  local.state.finance.transfers.push({
    id: "capital",
    type: "deposit",
    amount: 40,
    date: "2026-09-02",
    note: "追加资金",
  });
  local.chats[0].draft.changes[0].entry.amount = 30;
  remote.chats.push({
    ...remote.chats[0],
    id: "ask-2",
    title: "晚餐",
    draft: null,
  });
  remote.usage.push({ ...remote.usage[0], id: "usage-2", input: 10 });
  const { next, conflicts, pending } = cloud.reconcile(base, local, remote);
  assert.deepEqual(conflicts, []);
  assert.equal(pending, 3);
  assert.equal(next.appearance, remote.appearance);
  assert.deepEqual(next.state.categories, remote.state.categories);
  assert.deepEqual(next.state.finance, local.state.finance);
  assert.deepEqual(next.chats, [local.chats[0], remote.chats[1]]);
  assert.deepEqual(next.usage, remote.usage);
  assert.deepEqual(next.state.entries.map((e) => e.id).sort(), [
    "linux",
    "lunch",
    "phone",
  ]);
  assert.deepEqual(base, example());
  const reverse = cloud.reconcile(base, remote, local).next;
  assert.ok(cloud.equal(next, reverse));
  assert.equal(cloud.reconcile(next, next, reverse).pending, 0);
});

test("同一记录并发修改或编辑与删除冲突，支持分别保留本机或云端", () => {
  const base = example(),
    local = example(),
    remote = example();
  local.state.entries[0].amount = 12;
  remote.state.entries[0].amount = 16;
  local.chats.length = 0;
  remote.chats[0].history.push({ role: "assistant", text: "测试回复" });
  const { conflicts } = cloud.reconcile(base, local, remote);
  assert.equal(conflicts.length, 2);
  const choices = new Map(
    conflicts.map(({ key, id }) => [key, id === "lunch" ? "local" : "remote"]),
  );
  const resolved = cloud.reconcile(base, local, remote, choices);
  assert.deepEqual(resolved.conflicts, []);
  assert.deepEqual(resolved.next.state.entries, local.state.entries);
  assert.deepEqual(resolved.next.chats, remote.chats);
  const keepLocal = new Map(conflicts.map(({ key }) => [key, "local"]));
  assert.deepEqual(
    cloud.reconcile(base, local, remote, keepLocal).next.chats,
    [],
  );
  // A deletion wins automatically when the other replica did not touch this row.
  assert.deepEqual(cloud.reconcile(base, base, local).next.chats, []);
});

test("两台设备分别还款都合法但合并后超额时，必须手动处理关联冲突", () => {
  const base = example();
  base.state.entries[0].credit = { party: "测试月付", amount: 20 };
  const payment = (id, amount) => {
    const doc = structuredClone(base),
      row = entry(id, amount);
    row.special = [
      {
        id: "settle-" + id,
        kind: "repaid",
        party: "测试月付",
        amount,
        targetId: "lunch:credit",
      },
    ];
    doc.state.entries.push(row);
    return cloud.validate(doc);
  };
  const local = payment("a", 10.01),
    remote = payment("b", 10);
  const blocked = cloud.reconcile(base, local, remote);
  assert.equal(blocked.next, null);
  assert.match(blocked.reason, /累计结算.*超出.*0\.01/);
  assert.deepEqual(blocked.conflicts.map((item) => item.id).sort(), ["a", "b"]);
  const choices = new Map(blocked.conflicts.map(({ key }) => [key, "local"]));
  const resolved = cloud.reconcile(base, local, remote, choices);
  assert.deepEqual(resolved.conflicts, []);
  assert.equal(
    accounting.claims(resolved.next.state.entries)[0].remaining,
    9.99,
  );
  const exact = cloud.reconcile(base, local, payment("b", 9.99));
  assert.equal(accounting.claims(exact.next.state.entries)[0].remaining, 0);
});

test("删除原始可报销支出与新增提前到账记录相撞时不保留孤立关联", () => {
  const base = example();
  base.state.entries[0].special = [
    { id: "advance", kind: "reimbursable", party: "测试单位", amount: 20 },
  ];
  const local = structuredClone(base),
    remote = structuredClone(base);
  local.state.entries.length = 0;
  remote.state.entries.push({
    ...entry("refund"),
    type: "income",
    categoryId: "pay",
    date: "2026-08-28",
    special: [
      {
        id: "payment",
        kind: "reimbursed",
        party: "测试单位",
        amount: 20,
        targetId: "advance",
      },
    ],
  });
  cloud.validate(remote);
  const merged = cloud.reconcile(base, local, remote);
  assert.equal(merged.next, null);
  assert.match(merged.reason, /关联有效的原始账目/);
  const keepBoth = new Map(merged.conflicts.map(({ key }) => [key, "remote"]));
  assert.deepEqual(cloud.reconcile(base, local, remote, keepBoth).next, remote);
});

test("增量轮询不重复上传，离线两端并发写由修订号保护，重新合并后重试成功", async () => {
  let state = { bookId, revision: 0, blob: null };
  const calls = [];
  const request = async ({ path, method, body }) => {
    calls.push(method + " " + path);
    if (path === "status")
      return { status: 200, data: { bookId, revision: state.revision } };
    if (method === "GET") return { status: 200, data: { ...state } };
    assert.equal(path, "state");
    assert.equal(method, "PUT");
    assert.deepEqual(Object.keys(body).sort(), ["baseRevision", "blob"]);
    if (body.baseRevision !== state.revision)
      return { status: 409, data: { error: "revision_conflict" } };
    state = { bookId, revision: state.revision + 1, blob: body.blob };
    return { status: 200, data: { revision: state.revision } };
  };
  const first = config(),
    base = example();
  const empty = await cloud.remoteState(request, first);
  assert.equal(empty.data, null);
  const desktop = await cloud.publish(request, first, empty, base);
  const unchanged = await cloud.remoteState(request, desktop, base);
  await cloud.publish(request, desktop, unchanged, base);
  assert.deepEqual(calls, ["GET state", "PUT state", "GET status"]);
  const phone = { ...first, token: "y".repeat(43) };
  const read = await cloud.remoteState(request, phone);
  assert.deepEqual(read.data, base);
  const left = example(),
    right = example();
  left.state.entries.push(entry("desk"));
  right.state.entries.push(entry("mobile"));
  await cloud.publish(request, desktop, unchanged, left);
  await assert.rejects(cloud.publish(request, phone, read, right), /重试/);
  const latest = await cloud.remoteState(request, desktop, base);
  assert.deepEqual(calls.slice(-2), ["GET status", "GET state"]);
  const { next } = cloud.reconcile(base, right, latest.data);
  await cloud.publish(request, phone, latest, next);
  const final = await cloud.remoteState(request, desktop);
  assert.equal(final.revision, 3);
  assert.ok(cloud.equal(final.data, next));
  assert.equal(final.data.state.entries.length, 3);
});

test("账本不匹配、版本回退、异常确认和已撤销设备均不能报告同步成功", async () => {
  const cfg = { ...config(), bookId, revision: 3 };
  const mock =
    (data, status = 200) =>
    async () => ({ data, status });
  await assert.rejects(
    cloud.remoteState(mock({ bookId, revision: 1 }), cfg),
    /回退/,
  );
  await assert.rejects(
    cloud.remoteState(
      mock({ bookId: "c".repeat(32), revision: 3 }),
      cfg,
      example(),
    ),
  );
  await assert.rejects(
    cloud.remoteState(mock({ bookId, revision: 0, blob: "bad" }), config()),
  );
  for (const status of [401, 403, 413, 503]) {
    await assert.rejects(cloud.remoteState(mock({}, status), cfg));
  }
  await assert.rejects(
    cloud.call(mock({ error: "device_limit" }, 409), cfg, "devices", "POST", {
      name: "平板",
    }),
    /上限/,
  );
  await assert.rejects(
    cloud.publish(
      mock({ revision: 8 }),
      cfg,
      { bookId, revision: 3, data: null },
      example(),
    ),
    /版本确认/,
  );
  assert.equal(cfg.revision, 3);
});
