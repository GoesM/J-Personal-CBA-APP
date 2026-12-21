(() => {
  const $ = (s) => document.querySelector(s);
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const labels = { tokens: "Token", cost: "估算费用", calls: "调用次数" };
  const colors = { tokens: "#28664f", cost: "#9b6133", calls: "#4e6895" };
  let metric = "tokens",
    days = 1,
    report;
  const money = (v) =>
    "¥ " +
    v.toLocaleString("zh-CN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 8,
    });
  const value = (r, key) => (key === "tokens" ? r.input + r.output : r[key]);
  function formatted(r, key) {
    const unknown =
      key === "cost" ? r.unknown : key === "tokens" ? r.unmetered : 0;
    if (unknown && unknown === r.calls) return "待定";
    return (
      (key === "cost" ? money(r.cost) : value(r, key).toLocaleString("zh-CN")) +
      (unknown ? "（部分）" : "")
    );
  }
  function stamp(ms, withHour = false) {
    return new Date(ms).toLocaleString("zh-CN", {
      month: "numeric",
      day: "numeric",
      ...(withHour
        ? { hour: "2-digit", minute: "2-digit", hour12: false }
        : {}),
    });
  }
  function svgNode(tag, attrs) {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }
  function chart(buckets) {
    const box = node("div", null, "usage-chart");
    const detail = node("output"),
      heading = node("h3", labels[metric] + "趋势");
    box.append(heading);
    if (!report.totals.calls) {
      box.append(node("p", "这段时间还没有模型调用。", "usage-empty"));
      return box;
    }
    const vals = buckets.map((r) =>
      formatted(r, metric) === "待定" ? null : value(r, metric),
    );
    const max = Math.max(1e-12, ...vals.filter((v) => v !== null));
    const x = (i) => 7 + (i * 306) / (vals.length - 1);
    const y = (v) => 93 - (v / max) * 80;
    const svg = svgNode("svg", {
      viewBox: "0 0 320 100",
      preserveAspectRatio: "none",
      "aria-hidden": "true",
    });
    for (const height of [13, 53, 93])
      svg.append(
        svgNode("line", {
          x1: 7,
          x2: 313,
          y1: height,
          y2: height,
          stroke: "#dde5df",
          "stroke-dasharray": "3 4",
        }),
      );
    let path = "";
    vals.forEach((v, i) => {
      if (v === null) return;
      path +=
        (i === 0 || vals[i - 1] === null ? " M" : " L") + x(i) + " " + y(v);
    });
    svg.append(
      svgNode("path", {
        d: path,
        fill: "none",
        stroke: colors[metric],
        "stroke-width": 2.4,
        "vector-effect": "non-scaling-stroke",
      }),
    );
    vals.forEach((v, i) => {
      if (v !== null && buckets[i].calls)
        svg.append(
          svgNode("circle", {
            cx: x(i),
            cy: y(v),
            r: 2.4,
            fill: colors[metric],
          }),
        );
    });
    const cursor = svgNode("line", {
      y1: 5,
      y2: 96,
      stroke: colors[metric],
      opacity: 0.55,
    });
    svg.append(cursor);
    const scrub = node("input");
    scrub.type = "range";
    scrub.min = 0;
    scrub.max = vals.length - 1;
    scrub.setAttribute("aria-label", "查看趋势各时段");
    scrub.className = "usage-scrub";
    const graph = node("div", null, "usage-plot");
    graph.append(svg, scrub);
    function select(index) {
      const r = buckets[index];
      scrub.value = index;
      const label =
        stamp(r.start, true) +
        " — " +
        stamp(r.end, true) +
        " · " +
        labels[metric] +
        " " +
        formatted(r, metric);
      detail.textContent = label;
      scrub.setAttribute("aria-valuetext", label);
      cursor.setAttribute("x1", x(index));
      cursor.setAttribute("x2", x(index));
    }
    scrub.oninput = () => select(Number(scrub.value));
    graph.onpointermove = (e) => {
      const rect = graph.getBoundingClientRect();
      select(
        Math.max(
          0,
          Math.min(
            vals.length - 1,
            Math.round(
              ((((e.clientX - rect.left) / rect.width) * 320 - 7) / 306) *
                (vals.length - 1),
            ),
          ),
        ),
      );
    };
    select(buckets.findLastIndex((r) => r.calls));
    const axis = node("div", null, "usage-axis");
    axis.append(
      node("span", stamp(buckets[0].start, days === 1)),
      node("span", stamp(buckets.at(-1).end, days === 1)),
    );
    box.append(graph, axis, detail);
    return box;
  }
  function paint() {
    const area = $("#ai-usage-result"),
      { totals: t, models, recent, buckets } = report;
    const cards = node("div", null, "usage-cards");
    for (const [key, label] of Object.entries(labels)) {
      const button = node("button");
      button.type = "button";
      button.dataset.metric = key;
      button.style.setProperty("--metric-color", colors[key]);
      button.setAttribute("aria-pressed", String(key === metric));
      button.append(node("span", label), node("strong", formatted(t, key)));
      button.onclick = () => {
        metric = key;
        paint();
        area.querySelector('[data-metric="' + key + '"]').focus();
      };
      cards.append(button);
    }
    const breakdown = node(
      "small",
      "输入 " +
        t.input.toLocaleString() +
        "（缓存命中 " +
        t.cached.toLocaleString() +
        "） · 输出 " +
        t.output.toLocaleString() +
        " · " +
        t.calls +
        " 次调用",
    );
    area.replaceChildren(cards, breakdown, chart(buckets));
    if (t.unknown || t.unmetered)
      area.append(
        node(
          "small",
          t.unknown + " 次费用待定，" + t.unmetered + " 次未返回 Token 用量。",
        ),
      );
    if (!recent.length) return;
    const group = node("details", null, "usage-models");
    group.append(node("summary", "按模型汇总 · " + models.length));
    for (const r of models) {
      const entry = node("div");
      entry.append(
        node("strong", r.model),
        node(
          "small",
          new URL(r.base).host +
            " · " +
            r.calls +
            " 次 · " +
            formatted(r, "tokens") +
            " Token · " +
            formatted(r, "cost"),
        ),
      );
      if (r.calls > r.unmetered) {
        entry.append(
          node(
            "small",
            "输入 " +
              r.input.toLocaleString() +
              "（缓存命中 " +
              r.cached.toLocaleString() +
              "） · 输出 " +
              r.output.toLocaleString(),
          ),
        );
      }
      group.append(entry);
    }
    area.append(group, node("h3", "最近调用"));
    const list = node("ol", null, "usage-recent");
    for (const r of recent) {
      const item = node("li"),
        left = node("div"),
        right = node("div");
      left.append(
        node(
          "strong",
          (r.mode === "ask"
            ? "智问"
            : r.mode === "record"
              ? "智填"
              : "模型调用") +
            " · " +
            r.model,
        ),
        node("small", stamp(r.time, true) + " · " + new URL(r.base).host),
      );
      right.append(
        node("strong", r.cost == null ? "费用待定" : money(r.cost)),
        node(
          "small",
          r.known
            ? (r.input + r.output).toLocaleString() + " Token"
            : "Token 待定",
        ),
      );
      item.append(left, right);
      list.append(item);
    }
    area.append(list);
  }
  window.ledgerUsage = {
    async load(period = days) {
      const next = await window.ledgerApi.aiUsage(period);
      days = period;
      report = next;
      for (const btn of $("#ai-period").querySelectorAll("button"))
        btn.setAttribute(
          "aria-pressed",
          String(Number(btn.dataset.days) === days),
        );
      paint();
    },
  };
})();
