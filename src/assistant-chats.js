window.createChatPanel = ({ manage, discard, getScope, markdown }) => {
  const $ = (selector) => document.querySelector(selector);
  const library = $("#ai-chat-library"),
    toggle = $("#ai-chat-history"),
    list = $("#ai-chat-list"),
    search = $("#ai-chat-search"),
    dialog = $("#ai-chat-dialog"),
    input = $("#ai-chat-name"),
    confirm = $("#ai-chat-confirm");
  const dates = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  let searchVersion = 0,
    timer,
    onConfirm;
  function node(tag, text, className) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    item.textContent = text;
    return item;
  }
  function ask({ title, detail, action, name }, run) {
    const rename = name !== undefined;
    $("#ai-chat-dialog-heading").textContent = title;
    $("#ai-chat-dialog-copy").textContent = detail;
    input.hidden = !rename;
    input.value = name || "";
    input.setCustomValidity("");
    confirm.textContent = action;
    confirm.className = rename ? "primary-button" : "danger-button";
    onConfirm = run;
    dialog.showModal();
    if (rename) input.select();
    else $("#ai-chat-cancel").focus();
  }
  input.oninput = () => input.setCustomValidity("");
  $("#ai-chat-cancel").onclick = () => dialog.close();
  $("#ai-chat-form").onsubmit = (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!input.hidden && (!name || Array.from(name).length > 80)) {
      input.setCustomValidity("请输入 1 至 80 个字符。");
      input.reportValidity();
      return;
    }
    const run = onConfirm;
    dialog.close();
    run(name);
  };
  function renderRow(chat, active) {
    const row = node("div", "", "chat-row");
    row.setAttribute("role", "listitem");
    row.dataset.chatId = chat.id;
    const open = node("button", "", "chat-open");
    open.type = "button";
    open.dataset.chatAction = "open";
    open.title = chat.title;
    open.setAttribute("aria-current", String(active));
    open.onclick = () => manage("switch", chat.id);
    const meta = node("span", "", "chat-meta");
    if (active) meta.append(node("b", "当前"));
    if (chat.hasDraft) meta.append(node("b", "有草稿", "has-draft"));
    meta.append(node("time", dates.format(chat.updatedAt)));
    const preview = document.createElement("template");
    preview.innerHTML = markdown.render(chat.preview || "");
    open.append(
      node("strong", chat.title),
      node(
        "span",
        preview.content.textContent.trim() || "暂无消息",
        "chat-excerpt",
      ),
      meta,
    );
    const actions = node("div", "", "chat-row-actions");
    const rename = node("button", "改名");
    rename.type = "button";
    rename.dataset.chatAction = "rename";
    rename.setAttribute("aria-label", "重命名“" + chat.title + "”");
    rename.onclick = () =>
      ask(
        {
          title: "重命名聊天",
          detail: "用一个方便查找的名字，最多 80 个字符。",
          action: "保存",
          name: chat.title,
        },
        (name) => manage("rename", chat.id, name),
      );
    const remove = node("button", "删除");
    remove.type = "button";
    remove.dataset.chatAction = "delete";
    remove.setAttribute("aria-label", "删除“" + chat.title + "”");
    remove.onclick = () =>
      ask(
        {
          title: "删除聊天？",
          detail:
            "将永久删除“" +
            chat.title +
            "”的聊天记录" +
            (chat.hasDraft ? "及其未写入的草稿" : "") +
            "。已记账的内容会保留。",
          action: "删除聊天",
        },
        () => manage("delete", chat.id),
      );
    actions.append(rename, remove);
    row.append(open, actions);
    return row;
  }
  async function refresh() {
    clearTimeout(timer);
    const version = ++searchVersion,
      scope = getScope();
    const query = search.value.trim();
    try {
      const result = await window.ledgerApi.aiChats({ scope, query });
      if (version !== searchVersion || result.scope !== getScope()) return;
      list.replaceChildren(
        ...result.chats.map((chat) =>
          renderRow(chat, chat.id === result.activeId),
        ),
      );
      if (!result.chats.length) {
        list.append(
          node(
            "p",
            query ? "没有匹配的聊天，换个关键词试试。" : "还没有聊天记录。",
            "ai-empty",
          ),
        );
      }
    } catch {
      if (version === searchVersion)
        list.replaceChildren(
          node("p", "读取聊天历史失败，请重新打开历史重试。", "ai-empty"),
        );
    }
  }
  function showLibrary(open) {
    clearTimeout(timer);
    searchVersion++;
    library.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "返回聊天" : "聊天历史";
    $("#ai-chat").classList.toggle("browsing-chats", open);
    search.value = "";
    list.replaceChildren();
    if (open) {
      search.focus();
      refresh();
    }
  }
  search.oninput = () => {
    clearTimeout(timer);
    searchVersion++;
    list.replaceChildren();
    timer = setTimeout(refresh, 120);
  };
  toggle.onclick = () => {
    showLibrary(library.hidden);
    if (library.hidden) $("#assistant-text").focus();
  };
  $("#ai-new-chat").onclick = () => manage("create");
  return {
    refresh,
    close() {
      if (library.hidden) return false;
      showLibrary(false);
      return true;
    },
    reset() {
      if (dialog.open) dialog.close();
      onConfirm = undefined;
      showLibrary(false);
    },
    confirmDiscard(proposal) {
      ask(
        {
          title: "清空当前草稿？",
          detail:
            "将移除本次聊天中全部 " +
            proposal.changes.length +
            " 项草稿，包括未勾选的项目。聊天记录和已记账内容会保留，之后的对话从这里重新开始。",
          action: "清空草稿",
        },
        () => discard(proposal.id),
      );
    },
  };
};
