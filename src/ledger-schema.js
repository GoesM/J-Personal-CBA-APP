(function (root, factory) {
  if (typeof module === "object" && module.exports)
    module.exports = factory(require("./accounting.js"));
  else root.LedgerSchema = factory(root.LedgerAccounting);
})(globalThis, function (Accounting) {
  "use strict";
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const colorPattern = /^#[0-9a-fA-F]{6}$/;
  const text = (value, max = 100) =>
    typeof value === "string" && value.length > 0 && value.length <= max;
  const validDate = (value) =>
    datePattern.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  const validAmount = (value, positive = false) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= (positive ? 0.01 : 0) &&
    value <= 1e9 &&
    Number.isInteger(Math.round(value * 100)) &&
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
  const assert = (condition, message) => {
    if (!condition) throw new Error(`账本格式错误：${message}`);
  };

  function financeEvents(finance) {
    const events = finance.transfers.map((item) => ({
      date: item.date,
      amount: item.type === "deposit" ? item.amount : -item.amount,
      priority: item.type === "deposit" ? 0 : 3,
    }));
    for (const project of finance.projects) {
      events.push({
        date: project.investedDate,
        amount: -project.invested,
        priority: 2,
      });
      if (project.status === "redeemed")
        events.push({
          date: project.redeemedDate,
          amount: project.redeemedAmount,
          priority: 1,
        });
    }
    return events.sort(
      (a, b) => a.date.localeCompare(b.date) || a.priority - b.priority,
    );
  }

  function validateState(state) {
    assert(
      state && typeof state === "object" && !Array.isArray(state),
      "根对象无效",
    );
    assert(state.schemaVersion === 2, "不支持的版本");
    assert(
      Array.isArray(state.categories) && state.categories.length <= 1000,
      "类别列表无效",
    );
    assert(
      Array.isArray(state.entries) && state.entries.length <= 100000,
      "账目列表无效",
    );
    const ids = new Set(),
      categories = new Map();
    for (const item of state.categories) {
      assert(text(item.id, 80) && !ids.has(item.id), "类别 ID 重复或无效");
      ids.add(item.id);
      assert(
        text(item.name, 12) && ["income", "expense"].includes(item.type),
        "类别名称或类型无效",
      );
      assert(
        colorPattern.test(item.color) && text(item.icon, 4),
        "类别颜色或图标无效",
      );
      categories.set(item.id, item);
    }
    if (state.flowStyles === undefined) state.flowStyles = {};
    assert(
      state.flowStyles &&
        typeof state.flowStyles === "object" &&
        !Array.isArray(state.flowStyles),
      "固定类别样式无效",
    );
    for (const [group, color] of Object.entries(state.flowStyles))
      assert(
        ["receivable", "payable", "reimbursement"].includes(group) &&
          typeof color === "string" &&
          colorPattern.test(color),
        "固定类别颜色无效",
      );
    if (state.partyPreferences === undefined) state.partyPreferences = {};
    assert(
      state.partyPreferences &&
        typeof state.partyPreferences === "object" &&
        !Array.isArray(state.partyPreferences),
      "常用往来方设置无效",
    );
    for (const group of ["credit", "reimbursement", "debt"]) {
      const prefs = state.partyPreferences[group];
      if (prefs === undefined) continue;
      assert(prefs && typeof prefs === "object", "常用往来方分组无效");
      for (const key of ["pinned", "hidden"]) {
        assert(
          Array.isArray(prefs[key]) &&
            prefs[key].length <= 1000 &&
            prefs[key].every(
              (name) => text(name, 60) && name.trim() === name,
            ) &&
            new Set(prefs[key]).size === prefs[key].length,
          "常用往来方名称无效或重复",
        );
      }
      assert(
        !prefs.pinned.some((name) => prefs.hidden.includes(name)),
        "常用往来方不能同时置顶与隐藏",
      );
    }
    if (state.analysisPreferences === undefined)
      state.analysisPreferences = { excludedCategoryIds: [] };
    const excluded = state.analysisPreferences?.excludedCategoryIds;
    assert(
      state.analysisPreferences?.basis === undefined ||
        ["actual", "cash"].includes(state.analysisPreferences.basis),
      "收支分析口径无效",
    );
    // Legacy cash mode is no longer a selectable income/expense interpretation.
    if (state.analysisPreferences.basis === "cash")
      state.analysisPreferences.basis = "actual";
    assert(
      Array.isArray(excluded) &&
        excluded.length <=
          state.categories.length + Accounting.adjustmentCategories.length &&
        excluded.every(
          (id) =>
            typeof id === "string" &&
            (categories.has(id) ||
              Accounting.adjustmentCategories.some((c) => c.id === id)),
        ) &&
        new Set(excluded).size === excluded.length,
      "分析图表的类别筛选无效",
    );
    ids.clear();
    for (const item of state.entries) {
      assert(text(item.id, 80) && !ids.has(item.id), "账目 ID 重复或无效");
      ids.add(item.id);
      assert(
        ["income", "expense"].includes(item.type) && validDate(item.date),
        "账目类型或日期无效",
      );
      assert(
        (validAmount(item.amount, true) ||
          (item.amount === 0 &&
            Array.isArray(item.special) &&
            item.special.some((p) => p?.principal > 0))) &&
          text(item.description, 80) &&
          colorPattern.test(item.color),
        "账目内容无效",
      );
      assert(
        categories.get(item.categoryId)?.type === item.type,
        "账目类别不存在或类型不匹配",
      );
    }
    Accounting.validate(state.entries);
    const finance = state.finance;
    assert(
      finance &&
        validAmount(finance.initialCapital) &&
        validDate(finance.initialDate),
      "资金池起始信息无效",
    );
    assert(
      Array.isArray(finance.transfers) && finance.transfers.length <= 100000,
      "资金划转列表无效",
    );
    assert(
      Array.isArray(finance.projects) && finance.projects.length <= 100000,
      "理财项目列表无效",
    );
    ids.clear();
    for (const item of finance.transfers) {
      assert(text(item.id, 80) && !ids.has(item.id), "划转 ID 重复或无效");
      ids.add(item.id);
      assert(
        ["deposit", "withdraw"].includes(item.type) &&
          validAmount(item.amount, true) &&
          validDate(item.date),
        "划转内容无效",
      );
      assert(
        typeof item.note === "string" && item.note.length <= 50,
        "划转备注无效",
      );
    }
    ids.clear();
    for (const item of finance.projects) {
      assert(text(item.id, 80) && !ids.has(item.id), "项目 ID 重复或无效");
      ids.add(item.id);
      assert(text(item.name, 30) && text(item.form, 20), "项目名称或形式无效");
      assert(
        validDate(item.investedDate) &&
          validAmount(item.invested, true) &&
          validAmount(item.currentValue),
        "项目投入或估值无效",
      );
      assert(
        item.maturityDate === "" ||
          (validDate(item.maturityDate) &&
            item.maturityDate >= item.investedDate),
        "项目到期日无效",
      );
      assert(
        item.annualRate === null ||
          (typeof item.annualRate === "number" &&
            Number.isFinite(item.annualRate) &&
            item.annualRate >= -100 &&
            item.annualRate <= 1000),
        "参考年化无效",
      );
      assert(["active", "redeemed"].includes(item.status), "项目状态无效");
      if (item.status === "redeemed")
        assert(
          validDate(item.redeemedDate) &&
            item.redeemedDate >= item.investedDate &&
            validAmount(item.redeemedAmount),
          "赎回信息无效",
        );
    }
    let pool = Math.round(finance.initialCapital * 100);
    for (const event of financeEvents(finance)) {
      assert(event.date >= finance.initialDate, "资金流水早于起始日期");
      pool += Math.round(event.amount * 100);
      assert(pool >= 0, `${event.date} 的资金池余额不能为负`);
    }
    return state;
  }

  return { validateState, financeEvents, assert, validDate };
});
