// Same encrypted wire format and three-way reconciliation on all clients.
(function (root, factory) {
  if (typeof module === "object" && module.exports)
    module.exports = factory(require("./ledger-schema.js"));
  else root.LedgerCloud = factory(root.LedgerSchema);
})(globalThis, function (schema) {
  "use strict";
  const enc = new TextEncoder();
  function base64(bytes) {
    let raw = "";
    for (let i = 0; i < bytes.length; i += 0x6000)
      raw += String.fromCharCode(...bytes.subarray(i, i + 0x6000));
    return btoa(raw);
  }
  const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  function newKey() {
    return base64(crypto.getRandomValues(new Uint8Array(32)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .slice(0, -1);
  }
  function fieldError(field, message) {
    return Object.assign(Error(message), { field });
  }
  function parse(url, code, key) {
    url = url.trim().replace(/\/+$/, "") + "/";
    try {
      if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/(?:[\w~-]+\/)*$/i.test(url))
        throw Error();
      url = new URL(url).href;
    } catch {
      throw fieldError(
        "url",
        "请完整粘贴 HTTPS 服务地址，包括末尾的账本路径。",
      );
    }
    // Messaging apps sometimes insert wrapping spaces into long opaque strings.
    const compact = (s) => s.replace(/[\s\u200b-\u200d\u2060]/g, "");
    const match = /^cba1\.(ca|[a-f0-9]{64})\.([\w-]{43})$/.exec(compact(code));
    if (!match)
      throw fieldError(
        "code",
        "请填写完整的设备授权码。请从已连接设备的「添加设备」复制以 cba1. 开头的整段内容。",
      );
    key = compact(key);
    if (!/^[\w-]{43}$/.test(key))
      throw fieldError(
        "key",
        "恢复密钥应为 43 位。已有账本请从原设备的「查看恢复密钥」复制原密钥。",
      );
    return { url, pin: match[1], token: match[2], key };
  }
  function checkSupport() {
    if (
      !globalThis.crypto?.subtle ||
      typeof CompressionStream !== "function" ||
      typeof DecompressionStream !== "function"
    )
      throw Error(
        "当前环境不支持账本加密或解压。安卓请更新 Android System WebView 后重试。",
      );
  }
  async function aes(value) {
    const raw = bytes(value.replaceAll("-", "+").replaceAll("_", "/") + "=");
    if (raw.length !== 32) throw Error("恢复密钥无效");
    return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
      "encrypt",
      "decrypt",
    ]);
  }
  function params(iv, bookId, revision) {
    if (
      !/^[a-f0-9]{32}$/.test(bookId) ||
      !Number.isSafeInteger(revision) ||
      revision < 1
    )
      throw Error("云端账本版本无效");
    return {
      name: "AES-GCM",
      iv,
      additionalData: enc.encode("CBA:1:" + bookId + ":" + revision),
    };
  }
  async function seal(value, key, bookId, revision) {
    checkSupport();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const input = enc.encode(JSON.stringify(value));
    if (input.length > 100 * 1024 * 1024)
      throw Error("账本超过同步容量，请先整理聊天记录");
    const gzip = await new Response(
      new Blob([input]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer();
    const ciphertext = await crypto.subtle.encrypt(
      params(iv, bookId, revision),
      await aes(key),
      gzip,
    );
    const payload = new Uint8Array(12 + ciphertext.byteLength);
    payload.set(iv);
    payload.set(new Uint8Array(ciphertext), 12);
    if (payload.length > 24 * 1024 * 1024)
      throw Error("加密账本超过同步容量，本机记录已保留");
    return base64(payload);
  }
  async function open(blob, key, bookId, revision) {
    checkSupport();
    let gzip;
    try {
      const payload = bytes(blob);
      gzip = await crypto.subtle.decrypt(
        params(payload.slice(0, 12), bookId, revision),
        await aes(key),
        payload.slice(12),
      );
    } catch {
      throw fieldError(
        "key",
        "无法解密。请核对账本和原设备的恢复密钥，勿为已有账本生成新密钥。本机数据未覆盖。",
      );
    }
    const reader = new Blob([gzip])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"))
      .getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 100 * 1024 * 1024) {
        await reader.cancel();
        throw Error("解压数据过大");
      }
      chunks.push(value);
    }
    return validate(JSON.parse(await new Blob(chunks).text()));
  }
  function validate(data) {
    if (
      data?.version !== 1 ||
      ![
        "INTJ",
        "ENTJ",
        "INFJ",
        "ENFJ",
        "ISTJ",
        "ESTJ",
        "ISFJ",
        "ESFJ",
      ].includes(data.appearance)
    )
      throw Error("不支持的同步数据版本或形象");
    schema.validateState(data.state);
    for (const list of [data.chats, data.usage]) {
      if (
        !Array.isArray(list) ||
        !list.every((x) => typeof x?.id === "string" && x.id.length > 0) ||
        new Set(list.map((x) => x.id)).size !== list.length
      )
        throw Error("聊天或用量数据格式不正确");
    }
    if (
      data.chats.some(
        (c) =>
          !/^[\w-]{1,80}$/.test(c.id) ||
          typeof c.title !== "string" ||
          !Number.isSafeInteger(c.updatedAt) ||
          !Array.isArray(c.history) ||
          !Number.isInteger(c.contextStart) ||
          c.contextStart < 0 ||
          c.contextStart > c.history.length ||
          c.history.some(
            (row) =>
              !["user", "assistant"].includes(row?.role) ||
              typeof row.text !== "string" ||
              (row.context != null && typeof row.context !== "string"),
          ) ||
          (c.draft &&
            (typeof c.draft.id !== "string" ||
              typeof c.draft.base !== "string" ||
              !Array.isArray(c.draft.changes))),
      )
    )
      throw Error("聊天记录格式不正确");
    for (const row of data.usage) {
      if (
        typeof row.model !== "string" ||
        typeof row.known !== "boolean" ||
        ![row.time, row.input, row.output, row.cached].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        ) ||
        (row.cost != null && !Number.isFinite(row.cost)) ||
        typeof row.base !== "string"
      )
        throw Error("AI 用量记录无效");
      const u = new URL(row.base);
      if (
        u.origin !== row.base ||
        !(
          u.protocol === "https:" ||
          (u.protocol === "http:" &&
            ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
        )
      )
        throw Error("模型服务来源格式不正确");
    }
    return data;
  }
  function same(a, b) {
    if (a === b) return true;
    if (
      !a ||
      !b ||
      typeof a !== "object" ||
      typeof b !== "object" ||
      Array.isArray(a) !== Array.isArray(b)
    )
      return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
    );
  }
  const lists = {
    "state.categories": "类别",
    "state.entries": "账目",
    "state.finance.projects": "理财项目",
    "state.finance.transfers": "资金划转",
    chats: "AI 对话与草稿",
    usage: "模型用量",
  };
  const singles = {
    "state.analysisPreferences": "分析选项",
    "state.partyPreferences": "常用往来方",
    "state.flowStyles": "固定类别配色",
    appearance: "MBTI 形象",
    "state.finance.initialCapital": "起始资金",
    "state.finance.initialDate": "资金池起始日",
  };
  function at(o, k) {
    return k.split(".").reduce((obj, p) => obj?.[p], o);
  }
  function put(o, k, v) {
    const p = k.split("."),
      name = p.pop();
    p.reduce((obj, key) => obj[key], o)[name] = v;
  }
  const indexed = (o, k) => new Map((at(o, k) || []).map((e) => [e.id, e]));
  // Reconcile by identity, never by array offset, date or wall-clock timestamps.
  // A missing record that existed in the common ancestor is a deletion.
  function reconcile(base, local, remote, choices = new Map()) {
    const next = structuredClone(local),
      conflicts = [],
      different = [];
    let pending = 0;
    function choose(k, id, b, l, r) {
      const key = JSON.stringify([k, id]);
      const item = {
        key,
        label: lists[k] || singles[k],
        id,
        local: l,
        remote: r,
      };
      if (!same(l, b)) pending++;
      if (same(l, r)) return l;
      different.push(item);
      if (choices.has(key)) return choices.get(key) === "local" ? l : r;
      if (same(r, b)) return l;
      if (same(l, b)) return r;
      conflicts.push(item);
      return l;
    }
    for (const k of Object.keys(lists)) {
      const b = indexed(base, k),
        l = indexed(local, k),
        r = indexed(remote, k);
      const list = [];
      for (const id of new Set([...l.keys(), ...r.keys(), ...b.keys()])) {
        const v = choose(k, id, b.get(id), l.get(id), r.get(id));
        if (v !== undefined) list.push(v);
      }
      put(next, k, list);
    }
    for (const k of Object.keys(singles))
      put(next, k, choose(k, null, at(base, k), at(local, k), at(remote, k)));
    if (!conflicts.length) {
      try {
        validate(next);
      } catch (error) {
        // E.g. two different repayments would exceed one original principal.
        return {
          pending,
          conflicts: different.filter((item) =>
            JSON.parse(item.key)[0].startsWith("state."),
          ),
          reason: error.message,
          next: null,
        };
      }
    }
    return { next, conflicts, pending };
  }
  function equal(a, b) {
    if (!a || !b) return a === b;
    return (
      Object.keys(singles).every((k) => same(at(a, k), at(b, k))) &&
      Object.keys(lists).every((k) => {
        const map = indexed(a, k),
          list = at(b, k);
        return (
          map.size === list.length && list.every((e) => same(e, map.get(e.id)))
        );
      })
    );
  }
  async function call(request, config, path, method = "GET", body) {
    const { url, pin, token } = config;
    const { status, data } = await request({
      url,
      pin,
      token,
      path,
      method,
      body,
    });
    if (status === 401 || status === 403)
      throw fieldError(
        "code",
        "设备未获授权或已撤销。请在已连接设备的「设备管理」中重新添加本设备，使用新授权码。",
      );
    if (status === 404)
      throw fieldError(
        "url",
        "找不到同步服务（HTTP 404）。请核对服务地址是否包含完整的账本路径。",
      );
    if (status === 409 && path === "devices")
      throw Error("设备数量已达上限，请先撤销旧设备");
    if (status === 409) throw Error("另一台设备刚刚完成同步，稍后将自动重试");
    if (status === 413) throw Error("数据超出服务容量，账本仍保存在本机");
    if (status < 200 || status >= 300 || !data || typeof data !== "object")
      throw Error("同步服务暂不可用（HTTP " + status + "）");
    return data;
  }
  async function remoteState(request, cfg, base) {
    let info = await call(request, cfg, base ? "status" : "state");
    if (
      !/^[a-f0-9]{32}$/.test(info.bookId) ||
      (cfg.bookId && info.bookId !== cfg.bookId)
    )
      throw Error("服务返回的账本不匹配");
    if (base && info.revision === cfg.revision)
      return {
        data: base,
        bookId: info.bookId,
        revision: info.revision,
        blob: cfg.blob,
      };
    if (base) info = await call(request, cfg, "state");
    if (
      (cfg.bookId && info.bookId !== cfg.bookId) ||
      !Number.isSafeInteger(info.revision) ||
      info.revision < (cfg.revision || 0)
    )
      throw Error("云端账本或版本发生回退，已暂停同步");
    if (info.revision === 0 && info.blob !== null)
      throw Error("无效的初始账本");
    return {
      ...info,
      data: info.revision
        ? await open(info.blob, cfg.key, info.bookId, info.revision)
        : null,
    };
  }
  async function publish(request, cfg, cloud, next) {
    validate(next);
    let { bookId, revision, blob } = cloud;
    if (!equal(next, cloud.data)) {
      blob = await seal(next, cfg.key, bookId, revision + 1);
      const ack = await call(request, cfg, "state", "PUT", {
        baseRevision: revision,
        blob,
      });
      if (ack.revision !== revision + 1) throw Error("云端版本确认失败");
      revision++;
    }
    return { ...cfg, bookId, revision, blob, lastSync: Date.now() };
  }
  return {
    parse,
    checkSupport,
    newKey,
    seal,
    open,
    validate,
    same,
    equal,
    reconcile,
    call,
    remoteState,
    publish,
  };
});
