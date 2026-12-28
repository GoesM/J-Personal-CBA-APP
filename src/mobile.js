(() => {
  if (window.ledgerApi?.platform !== "android") return;
  document.documentElement.classList.add("android");
  const $ = (selector) => document.querySelector(selector);
  const make = (name, className, attrs = {}) => {
    const item = document.createElement(name);
    item.className = className;
    for (const [k, v] of Object.entries(attrs)) item.setAttribute(k, v);
    return item;
  };
  const button = (label, className, cb) => {
    const b = make("button", className, { type: "button" });
    b.textContent = label;
    b.onclick = cb;
    return b;
  };
  const icons = {
    ledger: [
      "明细",
      "M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 8h7M8 12h5M4 17h15",
    ],
    analysis: ["分析", "M3 20h18M5 16V9M12 16V4M19 16v-5"],
    finance: ["理财", "M2 17 9 10l4 4 8-9M15 5h6v6M3 20h18"],
    settings: [
      "我的",
      "M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2",
    ],
  };
  for (const [page, [label, path]] of Object.entries(icons)) {
    const nav = $('.nav-item[data-page="' + page + '"]');
    nav.innerHTML =
      '<svg viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" fill="none" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
      path +
      '"/></svg>' +
      label;
  }
  const plus = button("＋", "mobile-add", () => $("#top-add").click());
  plus.setAttribute("aria-label", "记一笔");
  $('.nav-item[data-page="finance"]').before(plus);
  const filters = $("#page-ledger .filter-row");
  const clear = $("#clear-filters");
  const search = button("查找与筛选", "text-button mobile-search", () => {
    filters.hidden = !filters.hidden;
    search.setAttribute("aria-expanded", String(!filters.hidden));
    refreshFilters();
  });
  function refreshFilters() {
    const filtered =
      $("#ledger-search").value ||
      $("#ledger-type").value !== "all" ||
      !["all", ""].includes($("#ledger-category").value);
    clear.hidden = !filtered;
    search.textContent = filters.hidden
      ? filtered
        ? "调整筛选"
        : "查找与筛选"
      : "收起";
  }
  filters.hidden = true;
  search.setAttribute("aria-expanded", "false");
  filters.addEventListener("input", refreshFilters);
  filters.addEventListener("change", refreshFilters);
  clear.addEventListener("click", refreshFilters);
  clear.after(search);
  refreshFilters();
  const portrait = $("#app-character").cloneNode();
  portrait.removeAttribute("id");
  $(".mobile-brand").prepend(portrait);
  new MutationObserver(() => {
    portrait.src = $("#app-character").src;
    portrait.alt = $("#app-character").alt;
  }).observe($("#app-character"), { attributes: true });
  const manage = button(
    "类别与配色",
    "secondary-button mobile-categories",
    () => $('.nav-item[data-page="categories"]').click(),
  );
  $("#page-settings .page-heading").append(manage);
  $("#page-categories .page-heading").prepend(
    button("‹ 我的", "text-button", () =>
      $('.nav-item[data-page="settings"]').click(),
    ),
  );
  $("#create-character-shortcut").nextElementSibling.textContent =
    "形象也将应用到手机桌面图标，部分启动器需要稍等片刻。";
  $("#character-options").previousElementSibling.textContent =
    "轻点选择喜欢的 J 型人格形象。";
  const storage = $("#data-path").closest("section");
  storage.querySelector("h2").textContent = "本地存储";
  storage.querySelector(".storage-explanation").textContent =
    "账目按日存入应用私有空间。卸载或清除数据会移除本机账本和密钥，请先导出备份并妥善保存恢复密钥。";
  $("#switch-ledger").textContent = "恢复本地自动备份";
  $("#assistant-drop small").textContent = "拍照、截图或 CSV / TXT";
  new MutationObserver(() => {
    if ($("#assistant-drop small").textContent.startsWith("拖入"))
      $("#assistant-drop small").textContent = "拍照、截图或 CSV / TXT";
  }).observe($("#assistant-drop small"), { childList: true });
  $(".ai-send-row small").textContent = "发送到所选模型";
  $("#ai-hide").textContent = "返回";
  const showChat = () => document.body.classList.remove("mobile-review");
  const review = button("看草稿", "mobile-review-button", () => {
    $("#ai-show-draft").click();
    document.body.classList.add("mobile-review");
  });
  $(".ai-head-actions").prepend(review);
  const chat = button(
    "‹ 返回对话",
    "secondary-button mobile-chat-button",
    showChat,
  );
  $("#ai-workspace-tabs").before(chat);
  $("#ai-hide").addEventListener("click", showChat);
  $("#ai-review-send").addEventListener("click", showChat);
  $("#ai-toggle").addEventListener("click", showChat);
  new MutationObserver(() => {
    const n = $("#ai-proposal").querySelectorAll(".review-line").length;
    review.textContent = n ? "草稿 " + n : "看草稿";
    review.classList.toggle("has-draft", !!n);
  }).observe($("#ai-proposal"), { childList: true, subtree: true });
  // Use the same dismissal controls as touch, so draft edits and modal focus
  // cleanup happen in one place.
  window.cbaBack = () => {
    const dialog = $("dialog[open]");
    if (dialog) {
      const cancel = dialog.querySelector(
        "[data-dismiss],#cloud-cancel-dialog",
      );
      if (cancel) cancel.click();
      else dialog.close();
    } else if ($(".modal-backdrop:not(.hidden)")) {
      $(".modal-backdrop:not(.hidden) .close-modal")?.click();
    } else if (document.body.classList.contains("mobile-review")) showChat();
    else if (!$("#assistant-drawer").hidden) $("#ai-hide").click();
    else if ($("#page-categories.active"))
      $('.nav-item[data-page="settings"]').click();
    else if ($("#page-ledger.active") && !filters.hidden) search.click();
    else if (!$("#page-ledger.active"))
      $('.nav-item[data-page="ledger"]').click();
    else return false;
    return true;
  };
  document.addEventListener("focusin", (ev) => {
    if (ev.target.matches("input[type=number]"))
      ev.target.setAttribute("inputmode", "decimal");
  });
  const recovery = () => {
    const retry = $("#choose-ledger");
    if (retry && retry.textContent !== "从本机备份恢复")
      retry.textContent = "从本机备份恢复";
  };
  new MutationObserver(recovery).observe(document.body, { childList: true });
  recovery();
})();
