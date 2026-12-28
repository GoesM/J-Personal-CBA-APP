(() => {
  "use strict";
  const pending = new Map();
  let seq = 0,
    beforeClose,
    writes = Promise.resolve();
  const call = (method, args) =>
    new Promise((resolve, reject) => {
      const id = String(++seq);
      const params = JSON.stringify(
        args && typeof args === "object" ? args : { value: args },
      );
      pending.set(id, { resolve, reject });
      try {
        CbaNative.invoke(id, method, params);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  window.ledgerNative = call;
  window.cbaReply = (id, error) => {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    try {
      const result = JSON.parse(CbaNative.take(id));
      if (error) throw Error(result);
      item.resolve(result);
    } catch (e) {
      item.reject(e);
    }
  };
  window.cbaExit = () =>
    beforeClose ? beforeClose() : CbaNative.invoke("0", "closeReady", "{}");
  const queue = (fn) => (writes = writes.catch(() => {}).then(fn));
  const validate = (value) => window.LedgerSchema.validateState(value);
  const api = (window.ledgerApi = {
    platform: "android",
    version: "@VERSION_NAME@",
    async load() {
      await writes.catch(() => {});
      const value = await call("load");
      return value === null ? null : validate(value);
    },
    save(state, { scope, previous } = {}) {
      const value = structuredClone(state);
      return queue(async () => {
        if (
          previous &&
          JSON.stringify(await call("load")) !== JSON.stringify(previous)
        )
          throw Error("账本已有更新，请重新核对后再确认。");
        validate(value);
        return call("save", { value, scope });
      });
    },
    info: async () => ({ ...(await call("info")), version: api.version }),
    getAppearance: () => call("getAppearance"),
    setAppearance: (value, scope) => call("setAppearance", { value, scope }),
    onBeforeClose: (cb) => {
      beforeClose = cb;
    },
    closeReady: () =>
      writes.finally(() => CbaNative.invoke("0", "closeReady", "{}")),
    openWebLink: (url) => call("openWebLink", url),
    checkUpdate: () => call("checkUpdate"),
    cloudRead: (scope) => call("cloudRead", { scope }),
    cloudWrite: (value, scope) => call("cloudWrite", { value, scope }),
    cloudRequest: (options) => call("cloudRequest", options),
    exportBackup: () => call("export"),
    async importBackup() {
      const { scope } = await api.info();
      const input = await call("import");
      if (input === null) return null;
      return restore(JSON.parse(input.replace(/^\uFEFF/, "")), scope);
    },
    async switchLedger() {
      const { scope } = await api.info();
      const backups = await call("backups");
      if (!backups.length) throw Error("本机暂无自动备份，请使用导入功能。");
      const id = await chooseBackup(backups);
      if (!id) return null;
      const state = await restore(await call("old", id), scope);
      return state && { state, info: await api.info() };
    },
  });
  async function restore(state, scope) {
    validate(state);
    if (
      !confirm(
        "将以备份中的 " +
          state.entries.length +
          " 笔记录替换本机账本，并断开当前云同步。恢复前自动备份现有账目。继续吗？",
      )
    )
      return null;
    await queue(() => call("restore", { value: state, scope }));
    return state;
  }
  function chooseBackup(backups) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "tool-dialog mobile-backups";
      const title = document.createElement("h2");
      title.textContent = "恢复自动备份";
      dialog.append(title);
      for (const id of [...backups, ""]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = id ? "secondary-button" : "text-button";
        button.textContent = id || "取消";
        button.onclick = () => dialog.close(id);
        dialog.append(button);
      }
      dialog.onclose = () => {
        dialog.remove();
        resolve(dialog.returnValue);
      };
      document.body.append(dialog);
      dialog.showModal();
    });
  }
})();
