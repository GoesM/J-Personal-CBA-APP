(() => {
  const $ = (q) => document.querySelector(q);
  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(label, action, style = "review-link") {
    const b = el("button", label, style);
    b.type = "button";
    b.onclick = action;
    return b;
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
  function flowLines(entry, targets) {
    const lines = [];
    for (const part of entry.special || []) {
      if (!part) continue;
      const target = targets?.get(part.targetId);
      lines.push(
        [
          window.LedgerAccounting.TAGS[part.kind]?.name || "往来类型待补充",
          part.party,
          amountLabel(part.amount),
          part.principal == null
            ? null
            : "核销本金 " + amountLabel(part.principal),
          target ? "关联 " + target.label : null,
        ]
          .filter(Boolean)
          .join(" · "),
      );
    }
    if (
      entry.type === "expense" &&
      entry.special?.length &&
      Number.isFinite(entry.amount) &&
      entry.special.every((p) => Number.isFinite(p.amount)) &&
      window.LedgerAccounting.actualAmount(entry) >= 0
    )
      lines.push(
        "自己承担 " + amountLabel(window.LedgerAccounting.actualAmount(entry)),
      );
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

  const entryOf = (row) => row.after || row.before;
  const opName = (row) => (!row.before ? "新增" : row.after ? "修改" : "删除");
  const reference = (row, index) =>
    row.review?.ref || "第 " + (index + 1) + " 项";
  const problem = (row) => row.review?.question || row.issue;
  const eligible = (row) => !problem(row) && !row.review?.skipReason;
  const displayDate = (row) =>
    [entryOf(row).date || "日期待补充", row.review?.time]
      .filter(Boolean)
      .join(" ");
  const creditName = (entry) =>
    entry.credit?.party || (entry.credit ? "信用方待补充" : "即付");
  const sourceName = (row) => row.review?.source || "其他账目";
  function paymentQuestion(row) {
    const choices = row.review?.choices || [];
    return (
      !!row.review?.question &&
      !row.issue &&
      !row.review?.skipReason &&
      row.after?.type === "expense" &&
      choices.length >= 2 &&
      choices.every(
        ({ fields }) =>
          Object.keys(fields).length === 1 &&
          "credit" in fields &&
          (fields.credit === null ||
            (fields.credit.party && fields.credit.amount === row.after.amount)),
      )
    );
  }

  function claimTargets(changes) {
    const targets = new Map();
    function add(entry, index) {
      if (!entry) return;
      const label = [
        index === undefined ? null : reference(changes[index], index),
        entry.date,
        entry.description,
      ]
        .filter(Boolean)
        .join(" ");
      if (entry.credit) targets.set(entry.id + ":credit", { label, index });
      for (const part of entry.special || []) {
        if (part.id && window.LedgerAccounting.TAGS[part.kind]?.claim)
          targets.set(part.id, { label, index });
      }
    }
    for (const entry of window.ledgerAgentView?.entries?.() || []) add(entry);
    changes.forEach((row, i) => {
      if (!row.review?.skipReason) add(row.after, i);
    });
    return targets;
  }

  // A preview reports the change to totals, including the reversal of original entries.
  function totals(changes) {
    const accounting = window.LedgerAccounting;
    const sums = { income: 0, expense: 0, cashIn: 0, cashOut: 0 };
    function add(entry, sign) {
      if (!entry) return;
      const cash = accounting.cashAmount(entry);
      sums[entry.type === "income" ? "cashIn" : "cashOut"] +=
        sign * accounting.cents(cash);
      for (const item of accounting.ordinaryEntries(entry))
        sums[item.type] += sign * accounting.cents(item.amount);
    }
    for (const row of changes) {
      add(row.before, -1);
      add(row.after, 1);
    }
    const box = el("dl", "", "review-totals");
    for (const [key, label] of Object.entries({
      expense: "实际支出",
      income: "实际收入",
      cashOut: "现金流出",
      cashIn: "现金流入",
    })) {
      const pair = el("div");
      pair.append(el("dt", label), el("dd", amountLabel(sums[key] / 100)));
      box.append(pair);
    }
    return box;
  }

  window.createDraftReview = ({ edit, save, refresh, send }) => {
    const area = $("#ai-proposal"),
      result = $("#ai-review-result");
    let revision,
      rows = [],
      selection,
      notes,
      excluded,
      opened,
      splits,
      targets;
    const warning = $("#ai-review-error");
    function warn(message = "") {
      warning.hidden = !message;
      warning.textContent = message;
    }
    let groups = [];
    function reset(saved) {
      notes = saved?.notes || new Map();
      excluded = saved?.excluded || new Map();
      opened = saved?.opened || new Map();
      splits = saved?.splits || new Map();
      warn();
      revision = null;
      rows = [];
      groups = [];
      selection = null;
      result.replaceChildren();
      area.replaceChildren();
      area.scrollTop = 0;
    }
    reset();
    const key = (i) => entryOf(rows[i]).id;
    const selected = (i) =>
      eligible(rows[i]) && !(excluded.get(key(i)) ?? !rows[i].after);
    const selectedIndices = () =>
      rows.flatMap((row, index) => (selected(index) ? [index] : []));
    function setSelected(index, on) {
      warn();
      excluded.set(key(index), !on);
      const card = area.querySelector('article[data-index="' + index + '"]');
      card.querySelector("[data-select]").checked = on;
      card.classList.toggle("skipped", !on);
    }
    function feedback() {
      if (splits.size)
        throw Error("请先在左侧确认刚修改的分摊金额，再发给 AI。");
      const messages = rows.flatMap((row, i) => {
        const note = notes.get(key(i))?.trim();
        if (!note) return [];
        return [reference(row, i) + "：" + note];
      });
      return messages.length
        ? "请按以下逐笔意见更新草稿，保留其余行和手动修改。\n" +
            messages.join("\n")
        : "";
    }
    function sent() {
      notes.clear();
      for (const input of area.querySelectorAll("[data-review-note]")) {
        input.value = "";
        input.hidden = true;
      }
      for (const btn of area.querySelectorAll("[data-review-exception]")) {
        btn.setAttribute("aria-expanded", "false");
        btn.textContent = "提修改";
      }
      selection = null;
    }
    function reveal(index, writeNote = false) {
      const card = area.querySelector('article[data-index="' + index + '"]');
      card.closest("details").open = true;
      if (writeNote) {
        const input = card.querySelector("[data-review-note]");
        if (input.hidden) card.querySelector("[data-review-exception]").click();
        input.focus();
      } else
        card.querySelector(".ai-draft-edit, [data-review-exception]")?.focus();
      card.scrollIntoView?.({ block: "nearest" });
    }
    function exception(card, row, index, actions) {
      const note = el("input", "", "review-note");
      const ref = reference(row, index);
      note.placeholder = "例如：这笔有 25 元帮同事垫付";
      note.maxLength = 300;
      note.dataset.reviewNote = index;
      note.setAttribute("aria-label", ref + " 的修改意见");
      note.value = notes.get(key(index)) || "";
      note.hidden = !note.value;
      const toggle = button(note.value ? "收起意见" : "提修改", () => {
        note.hidden = !note.hidden;
        toggle.textContent = note.hidden
          ? note.value.trim()
            ? "已提修改"
            : "提修改"
          : "收起意见";
        toggle.setAttribute("aria-expanded", String(!note.hidden));
        if (!note.hidden) note.focus();
      });
      toggle.setAttribute("aria-label", "给 AI 补充 " + ref + " 的修改意见");
      toggle.setAttribute("aria-expanded", String(!note.hidden));
      toggle.dataset.reviewException = index;
      actions.append(toggle);
      note.oninput = () => {
        if (note.value.trim()) notes.set(key(index), note.value);
        else notes.delete(key(index));
        refresh();
      };
      card.append(note);
    }
    function categoryPicker(row, index) {
      const entry = entryOf(row);
      const list = window.ledgerAgentView
        .categories?.()
        .filter((c) => c.type === entry.type);
      if (!row.after || !list?.length || row.review?.skipReason)
        return el("span", categoryLabel(entry));
      const select = el("select", "", "review-category");
      select.dataset.reviewCategory = index;
      select.setAttribute("aria-label", reference(row, index) + " 类别");
      if (!list.some((c) => c.id === entry.categoryId))
        select.add(new Option("选择类别", ""));
      for (const item of list) select.add(new Option(item.name, item.id));
      select.value = entry.categoryId || "";
      select.onchange = () => {
        const categoryId = select.value;
        select.value = entry.categoryId || "";
        if (categoryId && categoryId !== entry.categoryId)
          save([{ index, fields: { categoryId } }]);
      };
      return select;
    }
    function methods(indices, placeholder) {
      const parties = new Set([
        ...(window.ledgerAgentView.creditParties?.() || []),
        ...indices.map((i) => rows[i].after?.credit?.party).filter(Boolean),
        "花呗",
        "美团月付",
        "信用卡",
      ]);
      const select = el("select");
      if (placeholder) select.add(new Option(placeholder, ""));
      select.add(
        new Option(placeholder ? "即付 · 余额或银行卡" : "即付", "cash"),
      );
      for (const party of parties) select.add(new Option(party, party));
      return select;
    }
    function paymentEdit(index, value) {
      return {
        index,
        fields: {
          credit:
            value === "cash"
              ? null
              : { party: value, amount: rows[index].after.amount },
        },
        ...(paymentQuestion(rows[index]) ? { resolve: true } : {}),
      };
    }
    function paymentPicker(row, index) {
      const entry = entryOf(row);
      if (
        !row.after ||
        !(entry.amount > 0) ||
        (entry.credit && entry.credit.amount !== entry.amount)
      )
        return el("span", creditName(entry));
      const select = methods([index]);
      select.className = "review-category";
      select.dataset.reviewMethod = index;
      select.setAttribute("aria-label", reference(row, index) + " 付款方式");
      const value = entry.credit?.party || "cash";
      select.value = value;
      select.onchange = () => {
        const method = select.value;
        select.value = value;
        if (method && method !== value) save([paymentEdit(index, method)]);
      };
      return select;
    }
    function line(row, index) {
      const entry = entryOf(row),
        ref = reference(row, index);
      const card = el("article", "", "review-line");
      card.dataset.index = index;
      const label = el("label", "", "review-check"),
        check = el("input");
      check.type = "checkbox";
      check.dataset.select = index;
      check.disabled = !eligible(row);
      check.checked = selected(index);
      check.setAttribute(
        "aria-label",
        "写入 " + ref + " " + (entry.description || ""),
      );
      check.onchange = () => {
        setSelected(index, check.checked);
        refresh();
      };
      label.append(check, el("span", ref));
      const head = el("div", "", "ai-draft-head");
      const amount = amountLabel(entry.amount);
      const sign =
        entry.type === "income" ? "+" : entry.type === "expense" ? "−" : "";
      head.append(
        label,
        el("strong", entry.description || "待补充事项"),
        el("b", Number.isFinite(entry.amount) ? sign + amount : amount),
      );
      const meta = el("div", "", "ai-draft-meta");
      meta.append(
        el("span", displayDate(row)),
        el("span", opName(row), "review-op"),
        categoryPicker(row, index),
      );
      if (entry.type === "expense" && !row.review?.skipReason)
        meta.append(paymentPicker(row, index));
      card.append(head, meta);
      if (row.review?.skipReason)
        card.append(
          el("p", "已跳过 · " + row.review.skipReason, "review-skipped"),
        );
      else if (problem(row))
        card.append(el("p", problem(row), "ai-draft-issue"));
      if (
        entry.special?.length ||
        (entry.credit && entry.credit.amount !== entry.amount)
      ) {
        const lines = flowLines(entry, targets);
        const list = el("ul", "", "ai-draft-flows");
        for (const line of lines.slice(0, 3)) list.append(el("li", line));
        card.append(list);
        if (lines.length > 3) {
          const more = el("details"),
            rest = el("ul", "", "ai-draft-flows");
          for (const line of lines.slice(3)) rest.append(el("li", line));
          more.append(
            el("summary", "其余 " + (lines.length - 3) + " 项往来"),
            rest,
          );
          card.append(more);
        }
      }
      if (row.before && row.after) {
        const compare = el("details");
        compare.append(
          el("summary", "对照原账目"),
          el("pre", details(row.before)),
        );
        card.append(compare);
      }
      const actions = el("div", "", "review-line-actions");
      card.append(actions);
      if (row.review?.skipReason) {
        actions.append(
          button("恢复核对", () => save([{ index, include: true }])),
        );
      } else {
        if (row.after) {
          const full = button(
            "编辑草稿",
            () => edit(row, index),
            "ai-draft-edit",
          );
          full.setAttribute("aria-label", "编辑 " + ref + " 草稿");
          actions.append(full);
        }
        if (problem(row))
          actions.append(
            button("跳过", () => save([{ index, include: false }])),
          );
      }
      exception(card, row, index, actions);
      card.classList.toggle("skipped", !check.checked && !problem(row));
      return card;
    }
    function splitAmounts(item, row, index) {
      const entry = row.after;
      const parts = entry?.special;
      if (
        entry?.type !== "expense" ||
        !parts?.length ||
        !entry.amount ||
        !row.review?.question ||
        !parts.every(
          (p) => ["lent", "reimbursable"].includes(p.kind) && p.party,
        )
      )
        return;
      const { cents } = window.LedgerAccounting;
      const editor = el("details", "", "review-split");
      const signature = JSON.stringify([entry.amount, parts]);
      const pending = splits.get(key(index));
      const saved = pending?.signature === signature ? pending.values : null;
      if (!saved) splits.delete(key(index));
      editor.open = !!saved;
      editor.append(el("summary", "调整分摊金额"));
      const inputs = parts.map((p, i) => {
        const label = el(
          "label",
          (p.kind === "lent" ? "替 " + p.party + " 垫付" : p.party + " 报销") +
            "（元）",
        );
        const input = el("input");
        input.type = "number";
        input.min = "0";
        input.max = String(entry.amount);
        input.step = "0.01";
        input.value = saved?.[i] ?? String(p.amount ?? "");
        input.oninput = () => {
          update();
          refresh();
        };
        label.append(input);
        editor.append(label);
        return input;
      });
      const out = el("output");
      const apply = button(
        "确认分摊",
        () => {
          const special = parts
            .map((p, i) => ({ ...p, amount: cents(inputs[i].value) / 100 }))
            .filter((p) => p.amount > 0);
          save([{ index, resolve: true, fields: { special } }]);
        },
        "review-option",
      );
      function update() {
        const values = inputs.map((input) => input.value);
        const invalid = inputs.some(
          (input) =>
            !input.value ||
            input.valueAsNumber < 0 ||
            input.validity.stepMismatch,
        );
        const rest =
          cents(entry.amount) -
          values.reduce((sum, value) => sum + cents(value), 0);
        apply.disabled = invalid || rest < 0;
        out.textContent = invalid
          ? "请填写非负金额，最多两位小数"
          : rest < 0
            ? "超过账单金额 " + amountLabel(-rest / 100)
            : "本人承担 " + amountLabel(rest / 100);
        out.classList.toggle("review-delete", apply.disabled);
        if (values.some((value, i) => value !== String(parts[i].amount ?? "")))
          splits.set(key(index), { signature, values });
        else splits.delete(key(index));
      }
      editor.append(out, apply);
      update();
      item.append(editor);
    }
    function question(row, index) {
      const entry = entryOf(row);
      const item = el("div", "", "review-question");
      const headline = el("div", "", "review-question-head");
      headline.append(
        button(reference(row, index), () => reveal(index)),
        el("strong", entry.description || "待补充事项"),
        el("b", amountLabel(entry.amount)),
      );
      const meta = [sourceName(row), displayDate(row), categoryLabel(entry)];
      if (entry.type === "expense") meta.push(creditName(entry));
      item.append(headline, el("div", meta.join(" · "), "review-context"));
      if (
        entry.special?.length ||
        (entry.credit && entry.credit.amount !== entry.amount)
      )
        for (const line of flowLines(entry, targets))
          item.append(el("div", line, "review-final-flow"));
      item.append(el("p", problem(row)));
      if (
        row.issue &&
        row.review?.question &&
        row.issue !== row.review.question
      )
        item.append(el("small", row.issue));
      const actions = el("div", "", "review-solutions");
      for (const [choice, option] of (row.review?.choices || []).entries()) {
        const b = button(
          option.label,
          () => save([{ index, choice }]),
          "review-option",
        );
        b.dataset.reviewChoice = choice;
        actions.append(b);
      }
      if (
        row.review?.question &&
        !row.issue &&
        !row.review.choices?.some((c) => !Object.keys(c.fields).length)
      ) {
        const accept = button(
          "按当前值",
          () => save([{ index, resolve: true }]),
          "review-option",
        );
        accept.dataset.reviewAccept = index;
        actions.append(accept);
      }
      if (row.after) actions.append(button("自己填", () => edit(row, index)));
      actions.append(
        button("补充说明", () => reveal(index, true)),
        button("跳过", () => save([{ index, include: false }])),
      );
      item.append(actions);
      splitAmounts(item, row, index);
      return item;
    }
    function paymentOptions(indices, questions = false) {
      const bar = el("div", "", "review-payments");
      const select = methods(indices, "统一付款方式");
      select.dataset.reviewPayment = "";
      select.setAttribute(
        "aria-label",
        questions
          ? "为本组待确认支出设置付款方式"
          : "为本组勾选支出设置付款方式",
      );
      const apply = button("", () => {
        if (!select.value) return;
        const edits = affected().map((index) =>
          paymentEdit(index, select.value),
        );
        if (edits.length) save(edits);
      });
      apply.dataset.reviewBatch = "";
      const affected = () =>
        questions
          ? indices
          : indices.filter(
              (i) =>
                selected(i) &&
                rows[i].after?.type === "expense" &&
                rows[i].after.amount > 0,
            );
      function update() {
        const count = affected().length;
        apply.textContent = questions
          ? "确认这 " + count + " 笔付款方式"
          : "应用到勾选的 " + count + " 笔支出";
        apply.disabled = !select.value || !count;
      }
      select.onchange = update;
      bar.append(select, apply);
      return { bar, update };
    }
    function group(name, indices, expand) {
      const block = el("details", "", "review-group");
      block.dataset.reviewSource = name;
      block.open = opened.get(name) ?? expand;
      block.ontoggle = () => {
        if (block.isConnected) opened.set(name, block.open);
      };
      const head = el("summary");
      const counts = el("small");
      const subtotal = el("span", "", "review-subtotal");
      const label = el("div", "", "review-source-name");
      label.append(el("strong", name), subtotal);
      head.append(label, counts);
      const tools = el("div", "", "review-tools");
      const selectable = indices.filter(
        (i) => eligible(rows[i]) && rows[i].after,
      );
      const all = button("", () => {
        const on = !selectable.every(selected);
        for (const i of selectable) setSelected(i, on);
        refresh();
      });
      if (selectable.length) tools.append(all);
      const payments = indices.some((i) => rows[i].after?.type === "expense")
        ? paymentOptions(indices)
        : null;
      if (payments) tools.append(payments.bar);
      block.append(head);
      if (tools.childElementCount) block.append(tools);
      for (const i of indices) block.append(line(rows[i], i));
      area.append(block);
      return () => {
        const checked = indices.filter(selected);
        const count = checked.length;
        const amounts = [];
        if (count && !checked.some((i) => rows[i].before)) {
          for (const type of ["expense", "income"]) {
            const sum = checked.reduce(
              (total, i) =>
                total +
                (rows[i].after.type === type
                  ? window.LedgerAccounting.cents(rows[i].after.amount)
                  : 0),
              0,
            );
            if (sum)
              amounts.push(
                (type === "expense" ? "−" : "+") + amountLabel(sum / 100),
              );
          }
        }
        subtotal.textContent = amounts.length
          ? "已选流水 " + amounts.join("  ")
          : "";
        const pending = indices.filter(
          (i) => !rows[i].review?.skipReason && problem(rows[i]),
        ).length;
        counts.textContent =
          indices.length +
          " 条 · 已选 " +
          count +
          (pending ? " · 待核对 " + pending : "");
        all.textContent = selectable.every(selected)
          ? "取消全选"
          : "全选可写项";
        payments?.update();
      };
    }
    function render(proposal) {
      if (revision === proposal?.id && area.childElementCount) return;
      revision = proposal?.id;
      selection = null;
      result.replaceChildren();
      const scroll = area.scrollTop;
      warn();
      area.replaceChildren();
      groups = [];
      rows = proposal?.changes || [];
      targets = claimTargets(rows);
      const live = new Set(rows.map((_, i) => key(i)));
      for (const map of [notes, excluded])
        for (const id of map.keys()) if (!live.has(id)) map.delete(id);
      const unresolved = new Set(
        rows.flatMap((row, i) =>
          row.review?.question && !row.review?.skipReason ? [key(i)] : [],
        ),
      );
      for (const id of splits.keys())
        if (!unresolved.has(id)) splits.delete(id);
      if (!rows.length) {
        opened.clear();
        const empty = el("div", "", "ai-draft-empty");
        empty.append(
          el("strong", "从一张账单开始"),
          el(
            "p",
            "在右侧粘贴截图、添加文件或描述收付款。需要确认的地方会列在这里。",
          ),
        );
        area.append(empty);
        return;
      }
      const sources = new Map(),
        pending = [];
      rows.forEach((row, i) => {
        const name = sourceName(row);
        if (!sources.has(name)) sources.set(name, []);
        sources.get(name).push(i);
        if (!row.review?.skipReason && problem(row)) pending.push(i);
      });
      if (pending.length) {
        const panel = el("section", "", "review-pending");
        panel.append(el("h3", "需要你确认 · " + pending.length));
        const grouped = new Set();
        for (const [name, indices] of sources) {
          const questions = indices.filter((i) => paymentQuestion(rows[i]));
          if (questions.length < 2) continue;
          const batch = el("div", "", "review-question");
          const total = questions.reduce(
            (sum, i) =>
              sum + window.LedgerAccounting.cents(rows[i].after.amount),
            0,
          );
          batch.append(
            el(
              "strong",
              name +
                " · " +
                questions.length +
                " 笔付款方式待确认 · " +
                amountLabel(total / 100),
            ),
            el(
              "p",
              questions.map((i) => reference(rows[i], i)).join("、"),
              "review-context",
            ),
          );
          const controls = paymentOptions(questions, true);
          controls.update();
          const separate = el("details");
          separate.append(el("summary", "按笔查看或单独指定"));
          for (const i of questions) {
            grouped.add(i);
            separate.append(question(rows[i], i));
          }
          batch.append(controls.bar, separate);
          panel.append(batch);
        }
        const individual = pending.filter((i) => !grouped.has(i));
        const more = el("details");
        for (const [n, i] of individual.entries()) {
          if (n === 3)
            more.append(
              el("summary", "再看 " + (individual.length - 3) + " 个问题"),
            );
          (n < 3 ? panel : more).append(question(rows[i], i));
        }
        if (individual.length > 3) panel.append(more);
        area.append(panel);
      }
      const summary = el("div", "", "review-ledger-heading");
      summary.append(el("h3", "逐笔核对"));
      const skipped = rows.flatMap((row, i) =>
        row.review?.skipReason ? [i] : [],
      );
      if (skipped.length) {
        const reasons = el("details", "", "review-omitted");
        reasons.append(el("summary", skipped.length + " 条已跳过 · 查看原因"));
        for (const i of skipped) {
          const row = rows[i],
            entry = entryOf(row);
          const text = [
            reference(row, i),
            entry.description,
            amountLabel(entry.amount),
          ]
            .filter(Boolean)
            .join(" · ");
          const item = el("div");
          item.append(
            button(text, () => reveal(i)),
            el("span", row.review.skipReason),
          );
          reasons.append(item);
        }
        summary.append(reasons);
      }
      area.append(summary);
      for (const [name, indices] of sources)
        groups.push(
          group(name, indices, sources.size === 1 || rows.length <= 8),
        );
      area.scrollTop = scroll;
    }
    function sync(busy) {
      area.inert = busy;
      result.inert = busy;
      const count = selectedIndices().length;
      const pending = rows.filter(
        (r) => !r.review?.skipReason && problem(r),
      ).length;
      const dateRange = rows
        .map((r) => entryOf(r).date)
        .filter(Boolean)
        .sort();
      const range = [...new Set([dateRange[0], dateRange.at(-1)])]
        .filter(Boolean)
        .join(" 至 ");
      $("#ai-draft-title").textContent = selection ? "写入预览" : "账目草稿";
      $("#ai-draft-summary").textContent = rows.length
        ? [range, rows.length + " 条"].filter(Boolean).join(" · ")
        : "暂无草稿";
      $("#ai-review-count").textContent =
        "已选 " +
        count +
        " / " +
        rows.length +
        " 条" +
        (pending ? " · " + pending + " 条待核对" : "") +
        (splits.size ? " · 请先确认分摊" : "");
      area.hidden = !!selection;
      result.hidden = !selection;
      $("#ai-review-preview").hidden = !!selection;
      $("#ai-review-preview").disabled =
        busy || !count || !!notes.size || !!splits.size;
      $("#ai-review-send").hidden = !!selection || !notes.size;
      $("#ai-review-send").disabled = busy;
      $("#ai-review-send").textContent = "请 AI 调整 " + notes.size + " 条";
      $("#ai-apply").hidden = !selection;
      $("#ai-apply").textContent = "确认写入 " + count + " 项";
      $("#ai-apply").disabled = busy || !selection;
      $("#ai-review-back").hidden = !selection;
      $("#ai-review-back").disabled = busy;
      for (const update of groups) update();
    }
    function preview() {
      const indices = selectedIndices();
      if (!indices.length || notes.size || splits.size) return;
      const chosen = indices.map((i) => rows[i]);
      const original = window.ledgerAgentView.entries?.();
      for (const i of indices) {
        for (const part of rows[i].after?.special || []) {
          const target = targets.get(part.targetId);
          if (
            target?.index !== undefined &&
            !selected(target.index) &&
            !rows[target.index].before
          ) {
            warn(
              reference(rows[i], i) +
                " 关联了 " +
                reference(rows[target.index], target.index) +
                "，请同时勾选原账，或修改关联。",
            );
            return;
          }
        }
      }
      if (original) {
        const changed = new Set(chosen.map((row) => entryOf(row).id));
        try {
          window.LedgerAccounting.validate([
            ...original.filter((entry) => !changed.has(entry.id)),
            ...chosen.flatMap((row) => (row.after ? [row.after] : [])),
          ]);
        } catch (error) {
          warn(error.message);
          return;
        }
      }
      warn();
      const finalTargets = claimTargets(chosen);
      selection = { id: revision, indices };
      result.replaceChildren();
      const actions = ["新增", "修改", "删除"]
        .map((op) => [op, chosen.filter((x) => opName(x) === op).length])
        .filter(([, n]) => n)
        .map(([op, n]) => op + " " + n + " 笔");
      result.append(el("h3", actions.join(" · ")));
      result.append(totals(chosen));
      const remaining = rows.filter((_, i) => !selected(i));
      if (remaining.length) {
        if (remaining.every((r) => r.review?.skipReason)) {
          const finish = el("label", "", "review-finish");
          const discard = el("input");
          discard.type = "checkbox";
          discard.id = "ai-review-finish";
          discard.checked = true;
          finish.append(
            discard,
            el("span", "写入后清除 " + remaining.length + " 条已跳过的草稿"),
          );
          result.append(finish);
        } else
          result.append(
            el(
              "p",
              "未选的 " + remaining.length + " 条会保留在草稿中。",
              "review-remainder",
            ),
          );
      }
      const list = el("div", "", "review-final-list");
      for (const i of indices) {
        const row = rows[i],
          entry = entryOf(row);
        const item = el("div", "", "review-final-row");
        const heading = el("div", "", "review-question-head");
        heading.append(
          el("span", reference(row, i)),
          el("strong", opName(row) + " · " + (entry.description || "")),
          el("b", amountLabel(entry.amount)),
        );
        if (!row.after) heading.classList.add("review-delete");
        item.append(
          heading,
          el(
            "div",
            [
              sourceName(row),
              displayDate(row),
              entry.type === "expense" ? "支出" : "收入",
              categoryLabel(entry),
            ].join(" · "),
            "review-context",
          ),
        );
        for (const line of flowLines(entry, finalTargets))
          item.append(el("div", line, "review-final-flow"));
        if (row.before && row.after)
          item.append(el("pre", "原账 · " + details(row.before)));
        list.append(item);
      }
      result.append(list);
      refresh();
      result.scrollTop = 0;
      $("#ai-review-back").focus({ preventScroll: true });
    }
    $("#ai-review-preview").onclick = preview;
    $("#ai-review-back").onclick = () => {
      selection = null;
      refresh();
      $("#ai-review-preview").focus({ preventScroll: true });
    };
    $("#ai-review-send").onclick = send;
    return {
      reset,
      render,
      sync,
      feedback,
      sent,
      hasBuffer: () =>
        !!(notes.size || excluded.size || opened.size || splits.size),
      buffer: () => ({ notes, excluded, opened, splits }),
      confirmedSelection() {
        if (!selection || selection.id !== revision || notes.size) return null;
        return {
          items: selection.indices.map((index) => ({ index })),
          finishReview: !!$("#ai-review-finish")?.checked,
        };
      },
    };
  };
})();
