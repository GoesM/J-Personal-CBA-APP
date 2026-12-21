(() => {
  const views = new WeakMap();
  const ns = "http://www.w3.org/2000/svg";
  const axisLeft = 58;
  const axisRight = 8;
  const precision = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const compact = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const series = {
    income: { label: "实际收入", color: "var(--annual-income, #4e8065)" },
    expense: { label: "实际支出", color: "var(--annual-expense, #d39b78)" },
    net: { label: "净结余", color: "var(--annual-net, #426397)" },
  };
  const netTitle = (mode) => (mode === "monthly" ? "当月净额" : "年内累计");
  function text(tag, content, className) {
    const result = document.createElement(tag);
    if (content != null) result.textContent = content;
    if (className) result.className = className;
    return result;
  }
  function svg(tag, attrs) {
    const result = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs))
      result.setAttribute(key, String(value));
    return result;
  }
  function shortMoney(val) {
    const amount = Math.abs(val);
    const [unit, divisor] =
      amount >= 1e8 ? ["亿", 1e8] : amount >= 1e4 ? ["万", 1e4] : ["", 1];
    return compact.format(amount / divisor) + unit;
  }
  const sign = (value) => (value === 0 ? "" : value < 0 ? "−" : "+");
  function exact(value, signed) {
    return (
      (signed ? sign(value) : "") + "¥ " + precision.format(Math.abs(value))
    );
  }
  function scale(values, top, bottom) {
    let min = Math.min(0, ...values),
      max = Math.max(0, ...values);
    if (min === max) max = 1;
    const rough = Math.max(0.01, (max - min) / 3);
    const base = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].find((x) => x * base >= rough) * base;
    const first = Math.floor(min / step),
      last = Math.ceil(max / step);
    const ticks = Array.from(
      { length: last - first + 1 },
      (_, i) => (i + first) * step,
    );
    return {
      ticks,
      y: (value) =>
        bottom -
        ((value - first * step) / ((last - first) * step)) * (bottom - top),
    };
  }

  function render(panel, year, months) {
    const previous = views.get(panel);
    previous?.observer?.disconnect();
    const sameYear = previous?.year === year;
    const priorScroll = sameYear ? previous.scroller?.scrollLeft || 0 : 0;
    const today = new Date(),
      current = today.getMonth();
    const hasRecords = months.some((month) => month.hasRecords);
    let cents = 0;
    const data = months.map((month, i) => {
      cents += Math.round(month.net * 100);
      const future =
        Number(year) > today.getFullYear() ||
        (Number(year) === today.getFullYear() && i > current);
      return {
        ...month,
        visible: !future || month.hasRecords,
        cumulative: cents / 100,
      };
    });
    const latest = data.findLastIndex((month) => month.hasRecords);
    const view = {
      year,
      mode: sameYear ? previous.mode : "monthly",
      month: sameYear
        ? previous.month
        : Number(year) === today.getFullYear()
          ? current
          : Math.max(0, latest),
    };
    views.set(panel, view);
    panel.replaceChildren();
    if (!hasRecords) {
      panel.append(text("p", year + " 年暂无账目。", "annual-trend-empty"));
      return;
    }
    const controls = text("div", null, "annual-trend-controls");
    const legend = text("div", null, "annual-trend-legend");
    for (const [name, style] of Object.entries(series)) {
      const key = text("span");
      key.dataset.series = name;
      const swatch = text("i");
      swatch.style.backgroundColor = style.color;
      swatch.setAttribute("aria-hidden", "true");
      key.append(swatch, document.createTextNode(style.label));
      legend.append(key);
    }
    const modes = text("div", null, "annual-trend-modes");
    modes.setAttribute("role", "group");
    modes.setAttribute("aria-label", "净额走势");
    for (const mode of ["monthly", "cumulative"]) {
      const button = text("button", netTitle(mode));
      button.type = "button";
      button.dataset.trendMode = mode;
      button.onclick = () => {
        if (view.mode === mode) return;
        view.mode = mode;
        draw();
        update();
      };
      modes.append(button);
    }
    controls.append(legend, modes);
    const scroller = text("div", null, "annual-trend-scroller");
    view.scroller = scroller;
    const board = text("div", null, "annual-trend-board");
    const flowLabel = text("p", "实际收支（元）", "annual-plot-caption");
    const netLabel = text("p", null, "annual-plot-caption");
    const flow = svg("svg", {
      class: "annual-flow-plot",
      width: "100%",
      height: 132,
      "aria-hidden": "true",
    });
    const net = svg("svg", {
      class: "annual-net-plot",
      width: "100%",
      height: 108,
      "aria-hidden": "true",
    });
    const monthList = text("div", null, "annual-trend-months");
    monthList.setAttribute("role", "group");
    monthList.setAttribute("aria-label", "逐月净结余");
    monthList.style.marginLeft = axisLeft + "px";
    monthList.style.marginRight = axisRight + "px";
    const rowLabel = text("span", "当月净额", "annual-net-row-label");
    rowLabel.setAttribute("aria-hidden", "true");
    monthList.append(rowLabel);
    const monthButtons = data.map((month, index) => {
      const button = text("button");
      button.type = "button";
      button.dataset.trendMonth = index;
      button.dataset.sign = !month.visible
        ? "empty"
        : month.net > 0
          ? "positive"
          : month.net < 0
            ? "negative"
            : "zero";
      button.append(
        text("strong", month.label),
        text(
          "small",
          month.visible ? sign(month.net) + shortMoney(month.net) : "—",
        ),
      );
      button.setAttribute(
        "aria-label",
        year +
          " 年 " +
          month.label +
          (month.visible
            ? "，实际收入 " +
              exact(month.income) +
              "，实际支出 " +
              exact(month.expense) +
              "，当月净额 " +
              exact(month.net, true) +
              "，年内累计 " +
              exact(month.cumulative, true)
            : "，尚无记录"),
      );
      button.onmouseover =
        button.onfocus =
        button.onclick =
          () => select(index);
      button.onkeydown = (e) => {
        const next = {
          ArrowLeft: index - 1,
          ArrowRight: index + 1,
          Home: 0,
          End: 11,
        }[e.key];
        if (next === undefined) return;
        e.preventDefault();
        const target = monthButtons[Math.max(0, Math.min(11, next))];
        target.focus({ preventScroll: true });
        const box = target.getBoundingClientRect(),
          viewport = scroller.getBoundingClientRect();
        if (box.left < viewport.left)
          scroller.scrollLeft += box.left - viewport.left;
        else if (box.right > viewport.right)
          scroller.scrollLeft += box.right - viewport.right;
      };
      monthList.append(button);
      return button;
    });
    const readout = text("div", null, "annual-trend-readout");
    const period = text("div", null, "annual-readout-period");
    const periodTitle = text("strong"),
      range = text("small");
    period.append(periodTitle, range);
    const metrics = text("dl");
    const cells = ["实际收入", "实际支出", "当月净额", "年内累计"].map(
      (label) => {
        const pair = text("div"),
          value = text("dd");
        pair.append(text("dt", label), value);
        metrics.append(pair);
        return value;
      },
    );
    readout.append(period, metrics);
    board.append(flowLabel, flow, netLabel, net, monthList);
    scroller.append(board);
    panel.append(controls, scroller, readout);

    let bandWidth = 0;
    const activeBands = [];
    function select(index) {
      if (index === view.month) return;
      view.month = index;
      update();
    }
    function update() {
      const idx = view.month,
        item = data[idx];
      for (const child of modes.children)
        child.setAttribute(
          "aria-pressed",
          String(child.dataset.trendMode === view.mode),
        );
      monthButtons.forEach((btn, i) => {
        btn.setAttribute("aria-pressed", String(i === idx));
        btn.tabIndex = i === idx ? 0 : -1;
      });
      for (const band of activeBands)
        band.setAttribute("x", axisLeft + idx * bandWidth);
      periodTitle.textContent =
        year +
        " 年 " +
        item.label +
        (!item.visible ? " · 尚无记录" : !item.hasRecords ? " · 无账目" : "");
      range.textContent = item.range;
      [item.income, item.expense, item.net, item.cumulative].forEach((v, i) => {
        cells[i].textContent = item.visible ? exact(v, i >= 2) : "—";
      });
      cells[3].parentElement.hidden = view.mode !== "cumulative";
    }
    function draw() {
      const width = board.clientWidth || 800,
        right = width - axisRight;
      bandWidth = (right - axisLeft) / 12;
      const x = (i) => axisLeft + (i + 0.5) * bandWidth;
      const hFlow = 132,
        hNet = 108;
      const amounts = data.flatMap((m) => [m.income, m.expense]);
      const values = data.map((m) =>
        view.mode === "monthly" ? m.net : m.cumulative,
      );
      netLabel.textContent =
        (view.mode === "monthly" ? "当月净额" : "年内累计净额") + "（元）";
      const flowAxis = scale(amounts, 10, hFlow - 7);
      const netAxis = scale(
        values.filter((v, i) => data[i].visible),
        10,
        hNet - 8,
      );
      activeBands.length = 0;
      function grid(chart, height, axis) {
        chart.setAttribute("viewBox", "0 0 " + width + " " + height);
        const band = svg("rect", {
          x: axisLeft + view.month * bandWidth,
          y: 0,
          width: bandWidth,
          height,
          rx: 4,
          fill: "#f0f4ed",
        });
        chart.replaceChildren(band);
        activeBands.push(band);
        for (const tick of axis.ticks) {
          const y = axis.y(tick);
          chart.append(
            svg("line", {
              x1: axisLeft,
              x2: right,
              y1: y,
              y2: y,
              stroke: tick === 0 ? "#82968b" : "#dce4dc",
              "stroke-dasharray": tick === 0 ? "none" : "3 4",
            }),
          );
          const label = svg("text", {
            x: axisLeft - 8,
            y: y + 3,
            fill: "#68796e",
            "font-size": 10,
            "text-anchor": "end",
          });
          label.textContent = (tick < 0 ? "−" : "") + shortMoney(tick);
          chart.append(label);
        }
      }
      grid(flow, hFlow, flowAxis);
      grid(net, hNet, netAxis);
      const bar = Math.min(21, bandWidth * 0.28);
      data.forEach((month, index) => {
        for (const [name, offset] of [
          ["income", -bar - 1],
          ["expense", 1],
        ]) {
          if (!month.visible || month[name] === 0) continue;
          const y = flowAxis.y(month[name]);
          flow.append(
            svg("rect", {
              x: x(index) + offset,
              y,
              width: bar,
              height: flowAxis.y(0) - y,
              fill: series[name].color,
              "data-series": name,
              "data-month": index,
              "data-value": month[name],
            }),
          );
        }
      });
      let path = "";
      for (let i = 0; i < data.length; i++) {
        if (!data[i].visible) continue;
        path +=
          (i && data[i - 1].visible ? " L" : " M") +
          x(i) +
          " " +
          netAxis.y(values[i]);
      }
      net.append(
        svg("path", {
          d: path,
          fill: "none",
          stroke: series.net.color,
          "stroke-width": 2.2,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      );
      data.forEach((m, i) => {
        if (m.visible)
          net.append(
            svg("circle", {
              cx: x(i),
              cy: netAxis.y(values[i]),
              r: 3.1,
              fill: "white",
              stroke: series.net.color,
              "stroke-width": 1.7,
              "data-month": i,
              "data-value": values[i],
            }),
          );
      });
      for (const [chart, h] of [
        [flow, hFlow],
        [net, hNet],
      ]) {
        data.forEach((m, i) =>
          chart.append(
            svg("rect", {
              x: axisLeft + i * bandWidth,
              y: 0,
              width: bandWidth,
              height: h,
              fill: "transparent",
              "data-hit-month": i,
            }),
          ),
        );
      }
    }
    for (const chart of [flow, net]) {
      chart.onmouseover = chart.onclick = (event) => {
        const month = event.target.closest("[data-hit-month]");
        if (month) select(Number(month.dataset.hitMonth));
      };
    }
    draw();
    update();
    scroller.scrollLeft = priorScroll;
    if (window.ResizeObserver) {
      let width = board.clientWidth;
      view.observer = new ResizeObserver(() => {
        if (board.clientWidth === width || !board.clientWidth) return;
        width = board.clientWidth;
        draw();
      });
      view.observer.observe(board);
    }
  }
  window.annualTrend = { render };
})();
