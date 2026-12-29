(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function confirmAction(title, desc, action = "确认", fields = []) {
    const dlg = el("dialog", undefined, "cloud-dialog");
    const buttons = el("div", undefined, "cloud-actions");
    const ok = el("button", action, "primary-button"),
      cancel = el("button", action ? "取消" : "关闭", "secondary-button");
    ok.id = "cloud-accept";
    dlg.append(el("h2", title), el("p", desc));
    for (const [name, value] of fields) {
      const label = el("label", name),
        input = el("textarea");
      input.readOnly = true;
      input.value = value;
      input.rows = value.length > 60 ? 4 : 2;
      input.onfocus = () => input.select();
      label.append(input);
      dlg.append(label);
    }
    buttons.append(cancel);
    if (action) buttons.append(ok);
    dlg.append(buttons);
    document.body.append(dlg);
    return new Promise((resolve) => {
      dlg.onclose = () => {
        const accepted = dlg.returnValue === "ok";
        dlg.remove();
        resolve(accepted);
      };
      ok.onclick = () => dlg.close("ok");
      cancel.onclick = () => dlg.close();
      dlg.showModal();
      cancel.focus();
    });
  }
  const ai = (data) => ({ chats: data.chats, usage: data.usage });
  const summary = (data) =>
    data.state.entries.length +
    " 笔账目、" +
    data.state.finance.projects.length +
    " 个理财项目、" +
    data.chats.length +
    " 段对话";
  function explain(value) {
    if (value === undefined) return "已删除";
    if (typeof value !== "object") return String(value);
    const { date, description, amount, type, name, title, updatedAt } = value;
    const brief = [
      date,
      description,
      name,
      title,
      updatedAt,
      type === "expense" ? "支出" : type === "income" ? "收入" : "",
      amount != null ? "¥ " + amount : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return brief || JSON.stringify(value).slice(0, 100);
  }
  let initialized = false;
  window.startLedgerCloud = function (view) {
    const api = window.ledgerApi,
      core = window.LedgerCloud;
    if (!api?.cloudRead || !core || initialized) return;
    initialized = true;
    const panel = $("#cloud-panel");
    panel.hidden = false;
    if (api.platform !== "win32") {
      const shortcut = $("#create-character-shortcut");
      shortcut.hidden = true;
      shortcut.nextElementSibling.hidden = true;
    }
    const note = $(".privacy-note");
    const form = $("#cloud-form"),
      feedback = $("#cloud-feedback"),
      connect = $("#cloud-connect"),
      cancel = $("#cloud-cancel");
    let stopPreview = null;
    let cfg = null,
      scope,
      base = null,
      busy = false,
      epoch = 0,
      timer,
      again = false,
      pending = 0,
      blocked = false;
    let currentVersion = api.version || "";
    const errors = (e) =>
      String(e?.message ?? e ?? "").replace(
        /^Error invoking remote method '[^']+': Error: /,
        "",
      );
    function showFeedback(title, detail, state, field) {
      feedback.hidden = !title;
      feedback.replaceChildren();
      for (const input of form.querySelectorAll("input")) {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
        if (field && input.id === "cloud-" + field) {
          input.setAttribute("aria-invalid", "true");
          input.setAttribute("aria-describedby", feedback.id);
        }
      }
      if (!title) return;
      feedback.dataset.state = state;
      if (detail) feedback.append(el("strong", title), detail);
      else feedback.textContent = title;
      if (api.platform === "android" || state === "error")
        feedback.scrollIntoView?.({ block: "center" });
    }
    function status(badge, detail, field) {
      const failed = ["连接未完成", "等待重试", "读取失败"].includes(badge);
      $("#cloud-badge").textContent = badge;
      $("#cloud-badge").dataset.state = failed ? "error" : "normal";
      $("#cloud-status").textContent = detail;
      if (!form.hidden && !cfg && badge !== "仅本机") {
        showFeedback(badge, detail, failed ? "error" : "info", field);
        if (failed) connect.textContent = "重新连接并预览";
      }
      $("#cloud-last").textContent = cfg?.lastSync
        ? "上次同步 " +
          new Date(cfg.lastSync).toLocaleString() +
          " · 版本 " +
          cfg.revision +
          " · " +
          pending +
          " 项待同步"
        : "";
      $("#cloud-on").hidden = !cfg;
      $("#cloud-off").hidden = !!cfg || !$("#cloud-vault").hidden;
      note.textContent = cfg ? "云同步 · " + badge : "账本保存在本机";
    }
    function clearForm() {
      form.hidden = true;
      showFeedback();
      connect.textContent = "连接并预览";
      $("#cloud-setup").hidden = false;
      for (const id of ["#cloud-code", "#cloud-key", "#cloud-name"])
        $(id).value = "";
      $("#cloud-manager").hidden = true;
      $("#cloud-list").replaceChildren();
    }
    function clearConflict() {
      blocked = false;
      $("#cloud-conflicts").hidden = true;
      $("#cloud-conflicts").replaceChildren();
    }
    function schedule(delay = 1000) {
      if (!cfg || blocked) return;
      clearTimeout(timer);
      timer = setTimeout(() => run(() => sync()), delay);
    }
    function check(stamp) {
      if (stamp !== epoch) throw Error("账本已切换");
    }
    async function run(fn) {
      if (busy) {
        again = true;
        return;
      }
      const stamp = epoch;
      busy = true;
      panel.inert = true;
      try {
        await fn();
      } catch (e) {
        if (stamp === epoch) {
          if (e === stopped)
            status("已停止预览", "未写入账本。可检查输入后重新连接。");
          else
            status(
              cfg ? "等待重试" : "连接未完成",
              errors(e).trim() || "未能完成同步，请检查网络和服务地址后重试。",
              e?.field,
            );
        }
      } finally {
        busy = false;
        panel.inert = false;
        if (again) {
          again = false;
          schedule();
        }
      }
    }
    async function start() {
      stopPreview?.();
      const stamp = ++epoch;
      clearTimeout(timer);
      clearConflict();
      clearForm();
      cfg = null;
      base = null;
      pending = 0;
      $("#cloud-url").value = "";
      status("仅本机", "尚未启用联网同步。");
      try {
        const info = await api.info();
        check(stamp);
        scope = info.scope;
        currentVersion = info.version || currentVersion;
        $("#update-label").textContent = "J人-记账APP " + currentVersion;
        const protection = await api.vaultStatus?.();
        check(stamp);
        const setup = protection === "setup";
        $("#cloud-vault").hidden = !setup && protection !== "locked";
        if (!$("#cloud-vault").hidden) {
          $("#vault-tip").textContent = setup
            ? "未检测到系统密钥环。启用同步或保存模型密钥前，请设置至少 12 个字符的本机口令。它与账本恢复密钥各自独立。"
            : "请输入本机口令以使用同步和模型密钥。仍可离线记账。";
          $("#vault-again").hidden = !setup;
          $("#vault-open").textContent = setup ? "设置本机口令" : "解锁";
          status(setup ? "仅本机" : "等待解锁", "");
          return;
        }
        status("仅本机", "尚未启用联网同步。");
        const saved = await api.cloudRead(scope);
        check(stamp);
        if (!saved) return;
        const ancestor = saved.blob
          ? await core.open(saved.blob, saved.key, saved.bookId, saved.revision)
          : null;
        check(stamp);
        cfg = saved;
        base = ancestor;
        status("等待同步", "正在检查账本更新…");
        schedule(150);
      } catch (e) {
        if (stamp === epoch) status("读取失败", errors(e));
      }
    }
    async function snapshot() {
      const localScope = scope;
      const [state, appearance, chat] = await Promise.all([
        view.snapshot(),
        api.getAppearance(),
        api.cloudAI(localScope),
      ]);
      return core.validate({ version: 1, state, appearance, ...chat });
    }
    const stopped = new Error("已停止预览");
    // Only race read-only work. A cancelled or late reply must never open a
    // confirmation dialog, save credentials, publish data or affect a retry.
    async function preview(pair, stamp) {
      let timeout,
        active = true,
        stage = "读取本机账本";
      const interrupted = new Promise((_, reject) => {
        stopPreview = () => reject(stopped);
        timeout = setTimeout(
          () => reject(Error(stage + "超时（30 秒）。请稍后重试。")),
          30000,
        );
      });
      const inputs = form.querySelectorAll(
        "input, #cloud-connect, #cloud-generate",
      );
      for (const control of inputs) control.disabled = true;
      connect.textContent = "正在连接…";
      cancel.textContent = "停止预览";
      panel.inert = false;
      async function read() {
        status("准备预览", "正在读取本机账本…");
        const local = await snapshot();
        if (!active) throw stopped;
        check(stamp);
        stage = "连接云端";
        status("正在连接", "正在验证设备授权并读取云端账本…");
        const remote = await core.remoteState(
          async (request) => {
            const response = await api.cloudRequest(request);
            if (!active) throw stopped;
            check(stamp);
            if (response.data?.blob) {
              stage = "解密和核对账本";
              status("正在预览", "正在本机解密并核对账本…");
            }
            return response;
          },
          pair,
          null,
        );
        return { local, remote };
      }
      try {
        return await Promise.race([read(), interrupted]);
      } catch (e) {
        if (e === stopped || /[\u4e00-\u9fff]/.test(errors(e))) throw e;
        throw Error(stage + "失败。请重试，若仍失败请检查应用与系统组件版本。");
      } finally {
        active = false;
        clearTimeout(timeout);
        stopPreview = null;
        panel.inert = true;
        for (const control of inputs) control.disabled = false;
        connect.textContent = "连接并预览";
        cancel.textContent = "取消";
      }
    }
    function renderConflict(result, local, remote, pair, choices) {
      blocked = true;
      const wrap = $("#cloud-conflicts");
      wrap.hidden = false;
      wrap.replaceChildren();
      const decisions = new Map(choices);
      const cause =
        result.reason || "两台设备修改了相同内容，请逐项选择保留的版本。";
      status("需要核对", cause);
      wrap.append(el("h3", "核对 " + result.conflicts.length + " 项差异"));
      for (const [i, c] of result.conflicts.entries()) {
        const row = el("fieldset");
        row.append(el("legend", c.label + " · " + (i + 1)));
        for (const [side, title] of [
          ["local", "本机"],
          ["remote", "云端"],
        ]) {
          const option = el("label"),
            input = el("input");
          input.type = "radio";
          input.name = "conflict-" + i;
          input.checked = decisions.get(c.key) === side;
          input.onchange = () => decisions.set(c.key, side);
          option.append(input, el("span", title + " · " + explain(c[side])));
          row.append(option);
        }
        const details = el("details");
        details.append(
          el("summary", "查看完整差异"),
          el(
            "pre",
            JSON.stringify(
              { 本机: c.local ?? "已删除", 云端: c.remote ?? "已删除" },
              null,
              2,
            ),
          ),
        );
        row.append(details);
        wrap.append(row);
      }
      const apply = el("button", "确认并同步", "primary-button");
      apply.onclick = () =>
        run(async () => {
          if (result.conflicts.some((c) => !decisions.has(c.key)))
            throw Error("请为每一项选择要保留的版本");
          await sync(pair, {
            local,
            revision: remote.revision,
            choices: decisions,
          });
        });
      wrap.append(apply);
      view.toast("同步有冲突，请在「数据与备份」中核对");
    }
    async function sync(pair = null, resolution = null) {
      const localScope = scope;
      const stamp = epoch,
        settings = pair || cfg;
      if (!settings) return;
      const old = pair ? null : base;
      let local, remote;
      if (pair && !resolution) {
        ({ local, remote } = await preview(pair, stamp));
        pending = 0;
      } else {
        local = await snapshot();
        check(stamp);
        pending = old ? core.reconcile(old, local, old).pending : 0;
        status("同步中", "正在检查云端版本…");
        remote = await core.remoteState(api.cloudRequest, settings, old);
      }
      check(stamp);
      let next = local;
      let choices = new Map();
      if (resolution) {
        if (
          resolution.revision === remote.revision &&
          core.equal(resolution.local, local)
        )
          choices = resolution.choices;
        else {
          clearConflict();
          throw Error("核对期间账本已更新，请重新预览后再选择。");
        }
      }
      const untouched =
        local.state.entries.length === 0 &&
        !local.state.finance.projects.length &&
        !local.state.finance.transfers.length &&
        !local.state.finance.initialCapital &&
        !local.chats.length &&
        !local.usage.length &&
        core.same(local.state.categories, view.seed().categories) &&
        !Object.keys(local.state.flowStyles).length &&
        !Object.values(local.state.partyPreferences).some(
          (p) => p.pinned.length || p.hidden.length,
        ) &&
        !local.state.analysisPreferences.excludedCategoryIds.length;
      if (pair && !resolution) {
        const desc = remote.data
          ? "云端有 " +
            summary(remote.data) +
            "。本机有 " +
            summary(local) +
            (untouched
              ? "，将下载云端账本并应用其偏好。"
              : "，将按记录合并。相同记录如有差异，需要你选择。")
          : "云端为空。本机有 " +
            summary(local) +
            "，将加密后上传。请先妥善保存恢复密钥，遗失后服务器无法找回。";
        status("预览完成", "请核对两端记录，确认后才会同步。");
        const accepted = await confirmAction("首次同步", desc, "确认连接");
        check(stamp);
        if (!accepted) {
          status("已取消连接", "未写入账本，可修改后重新预览。");
          return;
        }
        status("同步中", "正在核对并保存连接…");
      }
      if (remote.data) {
        if (!old && untouched) next = remote.data;
        else {
          const result = core.reconcile(old, local, remote.data, choices);
          if (result.conflicts.length) {
            renderConflict(result, local, remote, pair, choices);
            return;
          }
          if (!result.next) throw Error(result.reason || "合并校验失败");
          next = result.next;
        }
      }
      clearConflict();
      if (!core.equal(await snapshot(), local))
        throw Error("检测到新记录，将在稍后重新核对");
      check(stamp);
      const aiDiff = !core.same(ai(local), ai(next));
      const stateDiff = !core.equal(
        { ...local, ...ai(next), appearance: next.appearance },
        next,
      );
      function safe() {
        check(stamp);
        if (
          (stateDiff || aiDiff) &&
          document.querySelector(
            ".modal-backdrop:not(.hidden),dialog[open],#assistant-drawer:not([hidden])",
          )
        )
          throw Error(
            "已保留本机修改，关闭编辑窗口或收起 AI 助手后将继续同步。",
          );
      }
      safe();
      if (pair) {
        // Protect credentials before the first network write. A failed attempt can be retried safely.
        await api.cloudWrite(
          { ...settings, bookId: remote.bookId, revision: 0, blob: null },
          scope,
        );
        check(stamp);
        cfg = { ...settings, bookId: remote.bookId, revision: 0, blob: null };
        clearForm();
      }
      const saved = await core.publish(
        api.cloudRequest,
        settings,
        remote,
        next,
      );
      safe();
      const shell = $(".app-shell");
      shell.inert = true;
      try {
        if (!core.equal(await snapshot(), local))
          throw Error("本机有新修改，将重新合并");
        safe();
        if (stateDiff)
          await view.apply(
            structuredClone(next.state),
            local.state,
            localScope,
          );
        if (aiDiff) {
          await api.cloudSetAI(ai(next), localScope, ai(local));
          window.dispatchEvent(new Event("cloud-chats-changed"));
        }
        if (next.appearance !== local.appearance) {
          await api.setAppearance(next.appearance, localScope);
          view.renderCharacter(next.appearance);
        }
        if (
          cfg.revision !== saved.revision ||
          saved.lastSync - (cfg.lastSync || 0) > 300000
        )
          await api.cloudWrite(saved, localScope);
        check(stamp);
        base = structuredClone(next);
        cfg = saved;
        pending = 0;
        status("已同步", "账本已与私人云同步，传输内容已端到端加密。");
      } finally {
        shell.inert = false;
      }
    }
    async function devices() {
      const stamp = epoch;
      const wrap = $("#cloud-list");
      const data = await core.call(api.cloudRequest, cfg, "devices");
      check(stamp);
      wrap.replaceChildren();
      for (const { id, name, current } of data.devices) {
        const row = el("div", undefined, "cloud-line");
        row.append(el("span", name + (current ? "（本机）" : "")));
        if (!current) {
          const revoke = el("button", "撤销", "secondary-button");
          revoke.onclick = () =>
            run(async () => {
              if (
                await confirmAction(
                  "撤销设备",
                  "撤销「" +
                    name +
                    "」后，该设备将不能继续同步。已下载的本机副本仍会保留。",
                  "撤销授权",
                )
              ) {
                await core.call(api.cloudRequest, cfg, "revoke", "POST", {
                  id,
                });
                check(stamp);
                await devices();
              }
            });
          row.append(revoke);
        }
        wrap.append(row);
      }
      $("#cloud-manager").hidden = false;
    }
    $("#vault-open").onclick = () =>
      run(async () => {
        const pass = $("#vault-pass").value;
        const confirm = $("#vault-check").value;
        $("#vault-pass").value = $("#vault-check").value = "";
        if (!$("#vault-again").hidden && pass !== confirm)
          throw Error("两次输入的口令不一致");
        await api.vaultUnlock(pass);
        await start();
      });
    $("#cloud-setup").onclick = () => {
      form.hidden = false;
      $("#cloud-setup").hidden = true;
      $("#cloud-url").focus();
    };
    cancel.onclick = () => {
      if (stopPreview) return stopPreview();
      clearForm();
      clearConflict();
      status("仅本机", "尚未启用联网同步。");
    };
    $("#cloud-generate").onclick = async () => {
      const key = core.newKey();
      if (
        await confirmAction(
          "保存新账本恢复密钥",
          "仅用于尚无记录的云端账本。请离线备份此密钥，新设备配对时需要使用。",
          "我已保存",
          [["恢复密钥", key]],
        )
      ) {
        $("#cloud-key").value = key;
        form.oninput();
      }
    };
    form.oninput = () => {
      if (!busy && !feedback.hidden) {
        showFeedback();
        connect.textContent = "连接并预览";
        status("仅本机", "尚未启用联网同步。");
      }
    };
    connect.onclick = () =>
      run(() => {
        clearConflict();
        document.activeElement?.blur();
        const pair = core.parse(
          $("#cloud-url").value,
          $("#cloud-code").value,
          $("#cloud-key").value,
        );
        core.checkSupport();
        return sync(pair);
      });
    $("#cloud-now").onclick = () => run(() => sync());
    $("#cloud-devices").onclick = () =>
      run(async () => {
        if (!$("#cloud-manager").hidden) $("#cloud-manager").hidden = true;
        else await devices();
      });
    $("#cloud-add").onclick = () =>
      run(async () => {
        const name = $("#cloud-name").value.trim();
        const stamp = epoch;
        if (!name) throw Error("请填写新设备名称");
        const { token } = await core.call(
          api.cloudRequest,
          cfg,
          "devices",
          "POST",
          { name },
        );
        check(stamp);
        $("#cloud-name").value = "";
        await confirmAction(
          "授权 " + name,
          "授权码只显示一次，请通过私密渠道交付。恢复密钥请单独传递。",
          null,
          [
            ["服务地址", cfg.url],
            ["设备授权码", "cba1." + cfg.pin + "." + token],
          ],
        );
        await devices();
      });
    $("#cloud-recovery").onclick = () =>
      run(() =>
        confirmAction(
          "恢复密钥",
          "请离线妥善保存。不要将密钥和授权码一起发送或公开。",
          null,
          [
            ["服务地址", cfg.url],
            ["恢复密钥", cfg.key],
          ],
        ),
      );
    $("#cloud-disconnect").onclick = () =>
      run(async () => {
        if (
          await confirmAction(
            "断开此账本的同步",
            "本机账本与云端数据均会保留。请确认已备份恢复密钥。以后可使用新设备授权码重新连接。",
            "断开连接",
          )
        ) {
          await api.cloudWrite(null, scope);
          await start();
        }
      });
    const update = $("#check-update");
    update.onclick = async () => {
      update.disabled = true;
      try {
        const { version, url } = await api.checkUpdate();
        const v = version.replace(/^v/, "");
        const newer =
          v.localeCompare(currentVersion, "en", { numeric: true }) > 0;
        $("#update-label").textContent = newer
          ? "可更新至 " + v
          : "当前已是最新版本 · " + currentVersion;
        if (
          newer &&
          (await confirmAction(
            "发现新版 " + v,
            "前往发布页下载适合此设备的版本。",
            "打开发布页",
          ))
        )
          await api.openWebLink(url);
      } catch (e) {
        $("#update-label").textContent = errors(e);
      } finally {
        update.disabled = false;
      }
    };
    window.addEventListener("ledger-saved", () => schedule(800));
    window.addEventListener("online", () => schedule(200));
    window.addEventListener("ledger-scope-changed", () => void start());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) schedule(300);
    });
    setInterval(() => {
      if (!document.hidden) schedule(200);
    }, 45000);
    void start();
  };
})();
