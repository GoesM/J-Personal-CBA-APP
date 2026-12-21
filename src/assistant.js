(() => {
  const $ = (s) => document.querySelector(s),
    drawer = $("#assistant-drawer"),
    api = window.ledgerApi;
  const el = (tag, text) => {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  };
  const status = (text) => {
    $("#assistant-status").textContent = text;
  };
  let mode = "record",
    busy = false,
    loadingFiles = 0,
    proposal = null,
    scope = null,
    chatId = null,
    connection = null,
    priceDirty = false;
  let imageRequestRejected = false;
  let files = [],
    drafts = { record: "", ask: "" };
  let workMode = "record",
    renderedProposal;
  let skipped = new Set();
  const unsent = new Map();
  let bookVersion = 0;
  let loaded = false,
    opener;
  const markdown = window.markdownit({ html: false, breaks: true });
  markdown.validateLink = (url) => /^https?:\/\//i.test(url);
  markdown.renderer.rules.image = (tokens, index) =>
    markdown.utils.escapeHtml(tokens[index].content || "图片");
  const chatPanel = window.createChatPanel({
    manage: manageChat,
    discard: discardDraft,
    getScope: () => scope,
    markdown,
  });
  $("#ai-history").addEventListener("click", (event) => {
    const link = event.target.closest(".ai-markdown a[href]");
    if (!link) return;
    event.preventDefault();
    api?.openWebLink?.(link.href).catch((e) => status(e.message));
  });
  function syncReview() {
    const active = !drawer.hidden && mode === "record";
    document.body.classList.toggle("ai-draft-open", active);
    $("#ai-draft-workspace").hidden = !active;
    const rows = proposal?.changes || [];
    const pending = rows.filter((c) => c.issue).length;
    $("#ai-draft-summary").textContent = rows.length
      ? rows.length + " 项" + (pending ? " · " + pending + " 项待补充" : "")
      : "暂无草稿";
    $("#ai-composer").hidden = false;
    $("#ai-review-actions").hidden = !rows.length;
    if (mode === "record") {
      $("#ai-send").textContent = rows.length ? "更新草稿" : "生成草稿";
      $("#assistant-label").textContent = rows.length
        ? "补充或调整草稿"
        : "你的处理要求";
      $("#assistant-text").placeholder = rows.length
        ? "例如：第二笔是替同事垫付的，金额改为 25 元。"
        : "例如：识别这张月付账单，核对已有订单，再准备还款记录。";
    }
    const count = $("#ai-proposal").querySelectorAll(
      "[data-select]:checked",
    ).length;
    $("#ai-apply").textContent = "确认写入 " + count + " 项";
    $("#ai-apply").disabled = busy || !count;
    $("#ai-discard").hidden = !rows.length;
    $("#ai-discard").disabled = busy;
    for (const check of $("#ai-proposal").querySelectorAll("[data-select]")) {
      check.disabled =
        busy || Boolean(rows[Number(check.dataset.select)]?.issue);
    }
    for (const button of $("#ai-proposal").querySelectorAll(".ai-draft-edit"))
      button.disabled = busy;
  }
  const buttons = [...drawer.querySelectorAll("[data-mode]")];
  const priceFields = ["input", "cached", "output"];
  function syncImageGuidance() {
    const withImages = files.some((f) => f.image);
    if (!withImages) imageRequestRejected = false;
    const textOnly = connection?.image === false;
    const blocked = withImages && textOnly;
    const hint = $("#ai-image-guidance");
    hint.hidden = !(blocked || (withImages && imageRequestRejected));
    hint.querySelector("small").textContent = blocked
      ? "当前模型仅支持文字。请切换到支持图片的模型，或移除截图后发送账单文字。"
      : imageRequestRejected
        ? "文字和截图已保留，可重试或调整模型。"
        : "";
    $("#ai-send").disabled = busy || blocked;
    $("#assistant-drop > small").textContent =
      textOnly && !withImages
        ? "当前模型支持文本账单（CSV、TXT）"
        : "拖入或粘贴截图，也可读取 CSV、TXT";
  }
  $("#ai-image-guidance button").onclick = () => enter("config");
  function setBusy(value) {
    busy = value;
    drawer.querySelectorAll("button,input,textarea,select").forEach((n) => {
      if (n.id !== "ai-hide") n.disabled = value;
    });
    syncReview();
    syncImageGuidance();
  }
  async function task(fn) {
    if (busy) return;
    const version = bookVersion;
    setBusy(true);
    status("");
    try {
      await fn();
    } catch (e) {
      if (version !== bookVersion) return;
      status(
        String(e.message || e).replace(
          /^Error invoking remote method '[^']+': Error: /,
          "",
        ),
      );
    } finally {
      setBusy(false);
      if (version !== bookVersion && !drawer.hidden) open(mode, opener);
    }
  }
  function show(panel) {
    chatPanel.close();
    if (["record", "ask"].includes(mode))
      drafts[mode] = $("#assistant-text").value;
    mode = panel;
    if (["record", "ask"].includes(mode)) workMode = mode;
    const titles = {
      ask: "AI 智问",
      record: "AI 智填",
      usage: "智能体用量",
      config: "模型设置",
    };
    $("#assistant-title").textContent = titles[mode];
    $("#ai-back").hidden = mode === workMode;
    $(".assistant-modes").hidden = mode !== workMode;
    $("#ai-back").textContent = "返回" + titles[workMode];
    drawer.dataset.view = mode;
    buttons.forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode)),
    );
    $("#ai-chat").hidden = !["record", "ask"].includes(mode);
    $("#ai-config").hidden = mode !== "config";
    $("#ai-usage").hidden = mode !== "usage";
    if (!$("#ai-chat").hidden) {
      $("#assistant-text").value = drafts[mode] || "";
      $("#assistant-label").textContent =
        mode === "ask" ? "问一问你的账本" : "你的处理要求";
      $("#assistant-text").placeholder =
        mode === "ask"
          ? "这个月实付多少？还有哪些垫付没有收回？"
          : "例如：识别这张月付账单，核对已有订单，再准备还款记录。";
      if (mode === "ask") $("#ai-send").textContent = "发送问题";
    }
    const empty = $("#ai-history .ai-empty");
    if (empty)
      empty.textContent =
        mode === "ask"
          ? "可以从「这个月现金流出了多少？」开始。"
          : "添加账单材料，或直接写下需要记录的事项。";
    syncReview();
  }
  $("#ai-back").onclick = () => enter(workMode);
  function paintConversation(rows) {
    const area = $("#ai-history");
    area.replaceChildren();
    for (const row of rows) {
      const item = el("article", "");
      item.className = "ai-message " + row.role;
      item.append(el("small", row.role === "user" ? "我" : "账本助手"));
      if (row.role === "assistant") {
        const content = el("div", "");
        content.className = "ai-markdown";
        content.innerHTML = markdown.render(String(row.text || ""));
        item.append(content);
      } else item.append(el("p", row.text));
      area.append(item);
    }
    if (rows.length === 0) {
      const empty = el(
        "div",
        mode === "ask"
          ? "可以从「这个月现金流出了多少？」开始。"
          : "添加账单材料，或直接写下需要记录的事项。",
      );
      empty.className = "ai-empty";
      area.append(empty);
    }
    const thread = $("#ai-thread");
    thread.scrollTop = thread.scrollHeight;
  }
  function renderChat(next) {
    if (scope !== next.scope) unsent.clear();
    else if (chatId && chatId !== next.chatId) {
      if (mode === workMode) drafts[mode] = $("#assistant-text").value;
      if (drafts.record || drafts.ask || files.length || skipped.size)
        unsent.set(chatId, { drafts, files, skipped, imageRequestRejected });
    }
    if (scope !== next.scope || chatId !== next.chatId) {
      scope = next.scope;
      chatId = next.chatId;
      const buffered = unsent.get(chatId);
      unsent.delete(chatId);
      skipped = buffered?.skipped || new Set();
      drafts = buffered?.drafts || { record: "", ask: "" };
      files = buffered?.files || [];
      imageRequestRejected = buffered?.imageRequestRejected || false;
      $("#assistant-text").value = drafts[workMode];
      paintFiles();
      renderedProposal = null;
      $("#ai-proposal").scrollTop = 0;
    }
    $("#ai-chat-title").textContent = next.title || "新对话";
    $("#ai-chat-title").title = next.title || "新对话";
    paintConversation(next.history);
    proposal = next.proposal;
    paintProposal();
    syncReview();
  }
  async function history() {
    const version = bookVersion;
    const next = await api.aiHistory();
    if (version !== bookVersion) return;
    renderChat(next);
    if (!$("#ai-chat-library").hidden) await chatPanel.refresh();
  }
  async function manageChat(action, id, title) {
    if (busy) return;
    if (loadingFiles) return status("请等待附件读取完成后再管理聊天。");
    const version = bookVersion;
    await task(async () => {
      const next = await api.aiManageChat({ scope, chatId, action, id, title });
      if (version !== bookVersion || next.scope !== scope) return;
      const opened = action === "create" || action === "switch";
      if (opened) chatPanel.close();
      renderChat(next);
      if (action === "delete") unsent.delete(id);
      if (!opened) {
        if (!$("#ai-chat-library").hidden) await chatPanel.refresh();
        return;
      }
      if (next.proposal && mode !== "record") show("record");
      if (mode === "record") $("#ai-show-draft").click();
    });
    if (version !== bookVersion || drawer.hidden) return;
    if ($("#ai-chat-library").hidden) $("#assistant-text").focus();
    else $("#ai-chat-search").focus();
  }
  function categoryLabel(entry) {
    return (
      window.ledgerAgentView?.categoryName(entry.categoryId) || "类别待补充"
    );
  }
  function amountLabel(amount) {
    return Number.isFinite(amount)
      ? "¥ " +
          amount.toLocaleString("zh-CN", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })
      : "金额待补充";
  }
  function flowLines(entry) {
    const lines = [];
    for (const part of entry.special || []) {
      if (!part) continue;
      lines.push(
        [
          window.LedgerAccounting.TAGS[part.kind]?.name || "往来类型待补充",
          part.party,
          amountLabel(part.amount),
          part.principal == null
            ? null
            : "核销本金 " + amountLabel(part.principal),
        ]
          .filter(Boolean)
          .join(" · "),
      );
    }
    if (entry.credit)
      lines.unshift(
        ["信用付款", entry.credit.party, amountLabel(entry.credit.amount)]
          .filter(Boolean)
          .join(" · "),
      );
    return lines;
  }
  function details(entry) {
    const type =
      { expense: "支出", income: "收入" }[entry.type] || "收支类型待补充";
    const lines = [
      entry.description || "事项待补充",
      [
        entry.date || "日期待补充",
        type,
        categoryLabel(entry),
        amountLabel(entry.amount),
      ].join(" · "),
    ];
    return [...lines, ...flowLines(entry)].join("\n");
  }
  function editRow(change, index) {
    if (busy) return;
    const version = bookVersion,
      expectedScope = scope,
      expectedChat = chatId,
      id = proposal.id;
    window.ledgerAgentView.editDraft(change.after, {
      changes: proposal.changes,
      onSave: async (after) => {
        if (
          busy ||
          version !== bookVersion ||
          expectedChat !== chatId ||
          id !== proposal?.id
        )
          throw Error("当前草稿已更新，请重新打开此项。");
        setBusy(true);
        try {
          const next = await api.aiSaveDraft({
            scope: expectedScope,
            chatId: expectedChat,
            id,
            index,
            after,
          });
          if (version !== bookVersion) return;
          proposal = next;
          paintProposal();
          if (!$("#ai-chat-library").hidden) await chatPanel.refresh();
          if (version !== bookVersion) return;
          status("草稿已更新，可以继续补充说明。");
        } finally {
          setBusy(false);
          if (version !== bookVersion && !drawer.hidden) open(mode, opener);
        }
      },
    });
  }
  function paintProposal() {
    const area = $("#ai-proposal");
    // A revision id changes for both model updates and manual edits.
    if (renderedProposal === proposal?.id && area.childElementCount) return;
    renderedProposal = proposal?.id;
    area.replaceChildren();
    const rows = proposal?.changes || [];
    const liveIds = new Set(rows.map((c) => (c.after || c.before).id));
    for (const id of skipped) if (!liveIds.has(id)) skipped.delete(id);
    if (!rows.length) {
      const prompt = el(
        "p",
        "在右侧描述收付款，或添加一张账单截图。第一份草稿会显示在这里。",
      );
      prompt.className = "ai-draft-empty";
      area.append(prompt);
      return;
    }
    rows.forEach((change, index) => {
      const entry = change.after || change.before;
      const card = el("article", ""),
        head = el("label", "");
      head.className = "ai-draft-head";
      card.dataset.index = index;
      const check = document.createElement("input");
      check.type = "checkbox";
      check.dataset.select = index;
      check.checked = !change.issue && !skipped.has(entry.id);
      check.disabled = Boolean(change.issue) || busy;
      check.setAttribute("aria-label", "写入第 " + (index + 1) + " 项");
      const op = change.before ? (change.after ? "修改" : "删除") : "新增";
      head.append(
        check,
        el("span", op),
        el("strong", entry.description || "待补充事项"),
        el("b", amountLabel(entry.amount)),
      );
      const meta = el(
        "p",
        [
          entry.date || "日期待补充",
          { expense: "支出", income: "收入" }[entry.type] || "收支类型待补充",
          categoryLabel(entry),
        ].join(" · "),
      );
      meta.className = "ai-draft-meta";
      card.append(head, meta);
      if (change.issue) {
        const hint = el("p", change.issue);
        hint.className = "ai-draft-issue";
        card.append(hint);
      }
      const flows = flowLines(entry);
      if (flows.length) {
        const list = el("ul", "");
        list.className = "ai-draft-flows";
        for (const line of flows.slice(0, 3)) list.append(el("li", line));
        card.append(list);
        if (flows.length > 3) {
          const more = el("details", "");
          more.append(el("summary", "其余 " + (flows.length - 3) + " 项往来"));
          const rest = el("ul", "");
          rest.className = "ai-draft-flows";
          for (const line of flows.slice(3)) rest.append(el("li", line));
          more.append(rest);
          card.append(more);
        }
      }
      if (change.before && change.after) {
        const body = el("details", "");
        body.append(
          el("summary", "对照原账目"),
          el("pre", details(change.before)),
        );
        card.append(body);
      }
      if (change.after) {
        const edit = el("button", "编辑草稿");
        edit.type = "button";
        edit.className = "secondary-button ai-draft-edit";
        edit.setAttribute("aria-label", "编辑第 " + (index + 1) + " 项草稿");
        edit.onclick = () => editRow(change, index);
        card.append(edit);
      }
      card.classList.toggle("skipped", skipped.has(entry.id));
      check.onchange = () => {
        if (check.checked) skipped.delete(entry.id);
        else skipped.add(entry.id);
        card.classList.toggle("skipped", !check.checked);
        syncReview();
      };
      area.append(card);
    });
  }
  $("#ai-apply").onclick = () =>
    task(async () => {
      const items = [
        ...$("#ai-proposal").querySelectorAll("[data-select]:checked"),
      ].map((check) => ({ index: Number(check.dataset.select) }));
      const version = bookVersion,
        id = proposal.id;
      const workspace = $(".app-shell");
      workspace.inert = true;
      try {
        await window.ledgerAgentView.ready();
        if (version !== bookVersion) return;
        const next = await api.aiApply({ scope, chatId, id, items });
        if (version !== bookVersion) return;
        window.ledgerAgentView.applied(next);
      } finally {
        workspace.inert = false;
      }
      await history();
      if (version === bookVersion)
        status(
          "已写入 " +
            items.length +
            " 项" +
            (proposal ? "，其余草稿可继续编辑。" : "。"),
        );
    });
  $("#ai-discard").onclick = () => {
    if (!busy && proposal) chatPanel.confirmDiscard(proposal);
  };
  function discardDraft(id) {
    task(async () => {
      const version = bookVersion;
      await api.aiDiscard({ scope, chatId, id });
      if (version !== bookVersion) return;
      skipped.clear();
      proposal = null;
      paintProposal();
      syncReview();
      await history();
    });
  }
  $("#assistant-text").onkeydown = (event) => {
    if (
      !event.isComposing &&
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      if (!busy) $("#ai-send").click();
    }
  };
  function models(items, current) {
    const s = $("#ai-model");
    s.replaceChildren();
    for (const m of items) {
      const o = el(
        "option",
        m.id +
          (m.image === true
            ? " · 支持图片"
            : m.image === false
              ? " · 仅文本"
              : " · 图片能力未知"),
      );
      o.value = m.id;
      s.append(o);
    }
    const selected = items.find((m) => m.id === current);
    if (selected) {
      s.value = current;
      if (
        typeof selected.image === "boolean" &&
        connection?.model === current
      ) {
        connection = { ...connection, image: selected.image };
        syncImageGuidance();
      }
    }
  }
  function paintRates(c) {
    const r = c?.rates;
    priceDirty = false;
    for (const k of priceFields) $("#ai-" + k).value = r?.[k] ?? "";
    $("#ai-price-hint").textContent = r
      ? r.basis + "。可输入自定义结算单价。"
      : "可填写单价；留空使用已知服务价格。";
  }
  async function info() {
    connection = await api.aiInfo();
    $("#ai-base").value = connection.base;
    $("#ai-token").value = "";
    $("#ai-token").placeholder = connection.hasToken
      ? "已在本机加密保存，留空沿用"
      : "输入服务商 Token";
    $("#ai-connection").textContent = connection.model
      ? new URL(connection.base).host + " · " + connection.model
      : "尚未选择模型";
    models(
      connection.model
        ? [{ id: connection.model, image: connection.image }]
        : [],
      connection.model,
    );
    paintRates(connection);
  }
  function enter(panel) {
    show(panel);
    status("");
    if (panel === "usage") return task(() => window.ledgerUsage.load());
    if (panel === "config")
      return task(async () => {
        await info();
        if (connection.hasToken) {
          try {
            models(await api.aiModels(), connection.model);
          } catch {
            status("可继续使用当前模型，或点击刷新重试。");
          }
        }
      });
    if (!busy) $("#assistant-text").focus();
  }
  buttons.forEach((b) => (b.onclick = () => enter(b.dataset.mode)));
  const divider = $("#ai-divider");
  let preferredWidth = Number(localStorage.getItem("ai-panel-width")) || 440;
  function fit(width = preferredWidth, remember = false) {
    const min = Math.min(334, Math.floor(innerWidth / 2));
    const max = Math.max(min, Math.min(840, innerWidth - 440));
    const actual = Math.round(Math.min(max, Math.max(min, width)));
    document.body.style.setProperty("--ai-panel-width", actual + "px");
    for (const [k, v] of Object.entries({ min, max, now: actual }))
      divider.setAttribute("aria-value" + k, v);
    divider.setAttribute("aria-valuetext", actual + " 像素");
    if (remember) {
      preferredWidth = actual;
      localStorage.setItem("ai-panel-width", actual);
    }
  }
  window.addEventListener("resize", () => fit());
  let drag = null;
  divider.onpointerdown = (e) => {
    if (e.button !== 0 || drag !== null) return;
    drag = e.pointerId;
    divider.setPointerCapture(drag);
    document.body.classList.add("ai-resizing");
  };
  divider.onpointermove = (e) => {
    if (e.pointerId === drag) fit(innerWidth - e.clientX);
  };
  divider.onpointerup = (e) => {
    if (e.pointerId === drag) {
      fit(innerWidth - e.clientX, true);
      divider.releasePointerCapture(drag);
    }
  };
  divider.onlostpointercapture = () => {
    drag = null;
    document.body.classList.remove("ai-resizing");
    fit();
  };
  divider.onkeydown = (e) => {
    const width = Number(divider.getAttribute("aria-valuenow"));
    const next = {
      ArrowLeft: width + 24,
      ArrowRight: width - 24,
      Home: 0,
      End: innerWidth,
    }[e.key];
    if (next != null) {
      e.preventDefault();
      fit(next, true);
    }
  };
  function visible(value) {
    drawer.hidden = !value;
    syncReview();
    document.body.classList.toggle("ai-panel-open", value);
    $("#ai-toggle").title = value
      ? "收起 AI 助手"
      : "打开 AI 助手，智填账单或查询账本";
    for (const b of document.querySelectorAll(
      'button[aria-controls="assistant-drawer"]',
    ))
      b.setAttribute("aria-expanded", String(value));
  }
  function hide() {
    chatPanel.close();
    visible(false);
    const target = opener?.getClientRects().length ? opener : $("#ai-toggle");
    target.focus({ preventScroll: true });
  }
  function open(panel, trigger) {
    opener = trigger || $("#ai-toggle");
    fit();
    const opening = drawer.hidden;
    visible(true);
    if (opening) $("#ai-hide").focus({ preventScroll: true });
    if (busy) return;
    if (loaded) {
      if (mode !== panel) enter(panel);
      else if (opening && !$("#ai-chat").hidden && !$("#ai-composer").hidden)
        $("#assistant-text").focus({ preventScroll: true });
      return;
    }
    show(panel);
    paintProposal();
    if (!api?.aiInfo) {
      status("请在 Windows 版拾光账本中连接模型服务。");
      return;
    }
    const version = bookVersion;
    task(async () => {
      await window.ledgerAgentView.ready();
      await info();
      await history();
      if (version !== bookVersion) return;
      loaded = true;
      if (!connection.model && mode !== "usage") {
        show("config");
        status("请获取可用模型并保存。");
      } else if (mode === "usage") await window.ledgerUsage.load();
    }).then(() => {
      if (drawer.hidden || busy || document.activeElement !== $("#ai-hide"))
        return;
      if (!$("#ai-config").hidden) $("#ai-base").focus({ preventScroll: true });
      else if (!$("#ai-chat").hidden && !$("#ai-composer").hidden)
        $("#assistant-text").focus({ preventScroll: true });
    });
  }
  $("#ai-toggle").onclick = (e) =>
    drawer.hidden ? open(mode, e.currentTarget) : hide();
  $("#ai-hide").onclick = hide;
  drawer.onkeydown = (e) => {
    if (e.key === "Escape" && !e.isComposing) {
      if (e.target === $("#ai-chat-search") && e.target.value) return;
      e.stopPropagation();
      if (chatPanel.close()) {
        $("#ai-chat-history").focus();
        return;
      }
      hide();
    }
  };
  window.addEventListener("ledger-scope-changed", () => {
    bookVersion++;
    loaded = false;
    scope = null;
    chatId = null;
    unsent.clear();
    chatPanel.reset();
    $("#ai-chat-title").textContent = "新对话";
    $("#ai-chat-title").title = "";
    skipped.clear();
    proposal = null;
    files = [];
    drafts = { record: "", ask: "" };
    $("#assistant-text").value = "";
    $("#ai-pending").hidden = true;
    paintConversation([]);
    paintFiles();
    paintProposal();
    syncReview();
    status("");
    if (!drawer.hidden && !busy) open(mode, opener);
  });
  $("#ai-discover").onclick = () =>
    task(async () => {
      const base = $("#ai-base").value.trim();
      const same = connection?.base === base.replace(/\/+$/, "");
      connection = await api.aiConfigure({
        base,
        token: $("#ai-token").value,
        model: same ? connection.model : "",
      });
      $("#ai-token").value = "";
      const items = await api.aiModels();
      models(items, connection.model);
      paintRates(await api.aiRates($("#ai-model").value));
      status(
        items.length ? "请选择模型，然后保存。" : "服务没有返回可用模型。",
      );
    });
  $("#ai-model").onchange = () =>
    task(async () => paintRates(await api.aiRates($("#ai-model").value)));
  for (const k of priceFields)
    $("#ai-" + k).oninput = () => {
      priceDirty = true;
    };
  $("#ai-save").onclick = () =>
    task(async () => {
      if (!$("#ai-model").value) throw Error("请先获取可用模型。");
      if ($("#ai-base").value.trim().replace(/\/+$/, "") !== connection.base)
        throw Error("请先获取新服务的模型列表。");
      const cfg = {
        base: connection.base,
        model: $("#ai-model").value,
        token: $("#ai-token").value,
      };
      if (priceDirty) {
        const inputs = priceFields.map((k) => $("#ai-" + k).value);
        if (inputs.every((x) => x === "")) cfg.rates = null;
        else if (inputs.some((x) => x === ""))
          throw Error("请填写全部三项单价，或清空使用参考价。");
        else
          cfg.rates = Object.fromEntries(
            priceFields.map((k, i) => [k, Number(inputs[i])]),
          );
      }
      await api.aiConfigure(cfg);
      await info();
      imageRequestRejected = false;
      show(workMode);
      status("模型设置已保存。");
    });
  $("#ai-period").onclick = (e) => {
    const btn = e.target.closest("[data-days]");
    if (btn) task(() => window.ledgerUsage.load(Number(btn.dataset.days)));
  };
  function paintFiles() {
    syncImageGuidance();
    const area = $("#assistant-images");
    area.replaceChildren();
    for (const f of files) {
      const tile = el("figure", "");
      if (f.image) {
        const img = document.createElement("img");
        img.src = f.image;
        img.alt = f.name;
        tile.append(img);
      } else {
        const preview = el("details", "");
        preview.append(el("summary", f.name), el("pre", f.text.slice(0, 1500)));
        tile.append(preview);
      }
      const rm = el("button", "×");
      rm.setAttribute("aria-label", "移除 " + f.name);
      rm.onclick = () => {
        files = files.filter((item) => item !== f);
        paintFiles();
      };
      tile.append(rm);
      area.append(tile);
    }
  }
  async function attach(items) {
    if (
      busy ||
      loadingFiles ||
      !$("#ai-chat-library").hidden ||
      $("#ai-chat").hidden
    )
      return;
    const version = bookVersion;
    loadingFiles++;
    try {
      for (const f of items) {
        if (files.length >= 6) throw Error("每次最多添加 6 个附件。");
        if (["image/png", "image/jpeg", "image/webp"].includes(f.type)) {
          if (f.size > 6 * 1024 * 1024) throw Error("单张图片上限为 6 MB。");
          const image = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => reject(Error("图片读取失败"));
            r.readAsDataURL(f);
          });
          if (version !== bookVersion) return;
          files.push({ name: f.name, image });
        } else if (/\.(csv|txt)$/i.test(f.name)) {
          if (f.size > 400000) throw Error("文本账单过大，请按月份拆分。");
          const bytes = await f.arrayBuffer();
          let text;
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          } catch {
            text = new TextDecoder("gb18030").decode(bytes);
          }
          if (version !== bookVersion) return;
          files.push({ name: f.name, text });
        } else throw Error("支持 PNG、JPEG、WebP、CSV、TXT。");
      }
    } catch (e) {
      if (version === bookVersion) status(e.message);
    } finally {
      loadingFiles--;
      paintFiles();
    }
  }
  $("#assistant-upload").onclick = () => $("#assistant-files").click();
  $("#assistant-files").onchange = (e) => {
    attach(Array.from(e.target.files));
    e.target.value = "";
  };
  drawer.ondragover = (e) => e.preventDefault();
  drawer.ondrop = (e) => {
    e.preventDefault();
    attach(e.dataTransfer.files);
  };
  drawer.onpaste = (e) => {
    if (e.clipboardData?.files.length) {
      e.preventDefault();
      attach(e.clipboardData.files);
    }
  };
  $("#ai-send").onclick = () =>
    task(async () => {
      if (loadingFiles) throw Error("正在读取附件。");
      if (!api?.aiTurn) throw Error("请在 Windows 版中使用智能体。");
      const version = bookVersion,
        expectedScope = scope;
      const text = $("#assistant-text").value.trim(),
        rawImages = files.filter((f) => f.image).map((f) => f.image),
        bill = files
          .filter((f) => f.text)
          .map((f) => f.name + "\n" + f.text)
          .join("\n");
      if (!text && !files.length) throw Error("请输入文字或添加账单。");
      if (rawImages.length && connection?.image === false)
        throw Error("当前模型仅支持文字，请切换模型或移除截图。");
      await window.ledgerAgentView.ready();
      if (version !== bookVersion) return;
      const pending = $("#ai-pending");
      pending.hidden = false;
      pending.replaceChildren(
        el("p", text || files.map((f) => f.name).join("、")),
        el(
          "small",
          mode === "ask" ? "正在查询账本…" : "正在核对材料并整理草稿…",
        ),
      );
      $("#ai-thread").scrollTop = $("#ai-thread").scrollHeight;
      try {
        const images =
          rawImages.length &&
          connection?.base &&
          new URL(connection.base).origin === "https://api.deepseek.com"
            ? await window.ledgerImages.prepare(rawImages)
            : rawImages;
        if (version !== bookVersion) return;
        await api.aiTurn({
          mode,
          text,
          images,
          bill,
          scope: expectedScope,
          chatId,
        });
      } catch (e) {
        if (version !== bookVersion) return;
        imageRequestRejected =
          rawImages.length > 0 &&
          /HTTP\s*(400|413|415|422)\b/i.test(e.message || "");
        // Keep the provider diagnosis if refreshing the local transcript also fails.
        await history().catch(() => {});
        throw e;
      } finally {
        pending.hidden = true;
        pending.replaceChildren();
      }
      if (version !== bookVersion) return;
      drafts[mode] = "";
      $("#assistant-text").value = "";
      files = [];
      paintFiles();
      await history();
      status("");
    });
})();
