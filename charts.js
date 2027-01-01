// Charts drawn as plain SVG: the donut is shared, the others belong to the savings page.
// Calculations are in notifier/finance.js and notifier/portfolio.js.

const DONUT_PARTS = 5;
const SERIES_COLORS = [1, 2, 3, 4, 5].map(slot => `var(--series-${slot})`);
const OTHER_COLOR = "var(--series-other)";

let savingRange = "all";
let drawSavingCharts = () => {};
let drawForecastChart = () => {};
let drawTrendChart = () => {};

function svgElement(name, attributes = {}, text = "") {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
  if (text) element.textContent = text;
  return element;
}

function htmlElement(name, { className = "", text = "" } = {}, children = []) {
  const element = document.createElement(name);
  if (className) element.className = className;
  if (text) element.textContent = text;
  element.append(...children);
  return element;
}

function compactAmount(value) {
  if (Privacy.isHidden()) return "₺•••";
  const amount = new Intl.NumberFormat("tr-TR", { notation: "compact", maximumFractionDigits: 1 }).format(Math.abs(value));
  return `${value < 0 ? "-" : ""}₺${amount}`;
}

function shortDay(date, withYear) {
  return new Intl.DateTimeFormat("tr-TR", {
    day: "numeric", month: "short", ...(withYear ? { year: "2-digit" } : {}), timeZone: "UTC"
  }).format(new Date(date));
}

// Rows are [amount, label, line key class]. x is in chart pixels.
function showChartTooltip(container, title, rows, x) {
  let tooltip = container.querySelector(".chart-tooltip");
  if (!tooltip) {
    tooltip = htmlElement("div", { className: "chart-tooltip" });
    container.append(tooltip);
  }
  tooltip.replaceChildren(
    htmlElement("span", { text: title }),
    ...rows.map(([amount, label, key]) => htmlElement("div", {}, [
      ...(key ? [htmlElement("i", { className: `line-key ${key}` })] : []),
      htmlElement("strong", { text: amount }),
      ...(label ? [htmlElement("span", { text: label })] : [])
    ]))
  );
  const left = x + 12 + tooltip.offsetWidth > container.clientWidth ? x - 12 - tooltip.offsetWidth : x + 12;
  tooltip.style.left = `${Math.max(0, Math.min(left, container.clientWidth - tooltip.offsetWidth))}px`;
}

function hideChartTooltip(container) {
  container.querySelector(".chart-tooltip")?.remove();
}

// Shows the tooltip of one mark on hover, touch, and keyboard focus.
function bindMarkTooltip(container, mark, title, rows, x) {
  const show = () => showChartTooltip(container, title, rows, x);
  const hide = () => hideChartTooltip(container);
  mark.setAttribute("tabindex", "0");
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", `${title}: ${rows.map(row => row[0]).join(", ")}`);
  ["pointerenter", "pointerdown", "focus"].forEach(type => mark.addEventListener(type, show));
  ["pointerleave", "blur"].forEach(type => mark.addEventListener(type, hide));
}

// An item keeps its color when the ranking changes: colors follow a fixed order,
// and only a clash between visible items moves one of them to a free color.
function seriesColors(order, visibleIds) {
  const colors = new Map();
  const visible = order.filter(id => visibleIds.includes(id));
  visible.forEach(id => {
    const preferred = SERIES_COLORS[order.indexOf(id)];
    if (preferred) colors.set(id, preferred);
  });
  visible.filter(id => !colors.has(id)).forEach(id => {
    colors.set(id, SERIES_COLORS.find(color => ![...colors.values()].includes(color)));
  });
  return colors;
}

// Items are { id, name, value } sorted by value. The smallest ones are folded into one part.
function donutParts(items, order, unit) {
  const shown = items.slice(0, DONUT_PARTS);
  const rest = items.slice(DONUT_PARTS);
  const colors = seriesColors(order, shown.map(item => item.id));
  const parts = shown.map(item => ({ ...item, color: colors.get(item.id) || "var(--series-none)" }));
  if (rest.length) {
    parts.push({
      name: rest.length === 1 ? rest[0].name : `Diğer (${rest.length} ${unit})`,
      value: rest.reduce((sum, item) => sum + item.value, 0),
      color: OTHER_COLOR
    });
  }
  return parts;
}

function sharePercent(value, total) {
  const percent = value / total * 100;
  return percent > 0 && percent < 1 ? "<%1" : `%${Math.round(percent)}`;
}

function colorSwatch(color) {
  const swatch = htmlElement("i", { className: "swatch" });
  swatch.style.background = color;
  return swatch;
}

function drawDonut(container, parts, { label, caption }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const size = 190;
  const center = size / 2;
  const radius = 78;
  const circumference = 2 * Math.PI * radius;
  const svg = svgElement("svg", { viewBox: `0 0 ${size} ${size}`, role: "group", "aria-label": label });
  let offset = 0;
  container.replaceChildren(svg);
  parts.forEach(part => {
    const length = part.value / total * circumference;
    const gap = parts.length > 1 ? Math.min(2, length / 2) : 0;
    const arc = svgElement("circle", {
      class: "donut-part", cx: center, cy: center, r: radius, fill: "none", "stroke-width": 24,
      "stroke-dasharray": `${length - gap} ${circumference - length + gap}`,
      "stroke-dashoffset": -offset, transform: `rotate(-90 ${center} ${center})`,
      "pointer-events": "stroke"
    });
    arc.style.stroke = part.color;
    bindMarkTooltip(container, arc, part.name, [[installmentCurrency.format(part.value), sharePercent(part.value, total)]], center - 60);
    svg.append(arc);
    offset += length;
  });
  svg.append(
    svgElement("text", { class: "donut-total", x: center, y: center + 1, "text-anchor": "middle" }, compactAmount(total)),
    svgElement("text", { x: center, y: center + 18, "text-anchor": "middle" }, caption)
  );
}

function drawSavingDonut(portfolio, owned) {
  const firstBought = [...new Set([...savings].sort((a, b) => a.date.localeCompare(b.date)).map(record => record.assetId))];
  const items = owned.map(row => ({ id: row.assetId, name: savingAsset(row.assetId).name, value: row.value }));
  const parts = donutParts(items, firstBought, "varlık");
  drawDonut(document.getElementById("savingDonut"), parts, { label: "Birikim dağılımı", caption: "toplam" });
  document.getElementById("savingDonutLegend").replaceChildren(...parts.map(part => htmlElement("li", {}, [
    colorSwatch(part.color),
    htmlElement("span", { text: part.name }),
    htmlElement("strong", { text: sharePercent(part.value, portfolio.value) }),
    htmlElement("small", { text: installmentCurrency.format(part.value) })
  ])));
}

// Draws the month's spending by category and returns the color and share of each category,
// so the list beside the chart can serve as its legend.
function drawCategoryDonut(rows) {
  const items = rows.filter(row => row.spent > 0).map(row => ({ id: row.id, name: row.name, value: row.spent }));
  const container = document.getElementById("categoryDonut");
  container.hidden = items.length === 0;
  if (!items.length) return new Map();
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const parts = donutParts(items, categories.map(category => category.id), "kategori");
  drawDonut(container, parts, { label: "Kategorilere göre gider dağılımı", caption: "gider" });
  return new Map(items.map(item => [item.id, {
    color: parts.find(part => part.id === item.id)?.color || OTHER_COLOR,
    share: sharePercent(item.value, total)
  }]));
}

function niceTicks(minimum, maximum, count = 4) {
  // A flat line sits in the middle of a small range around it.
  const padding = maximum > minimum ? 0 : Math.abs(maximum) * 0.05 || 1;
  const low = minimum - padding;
  const high = maximum + padding;
  const span = high - low;
  const rough = span / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(candidate => candidate >= rough);
  const ticks = [];
  for (let tick = Math.floor(low / step) * step; ; tick += step) {
    ticks.push(tick);
    if (tick >= high) return ticks;
  }
}

// Points are { date, ...values }. Series are [{ key, label, style }], the main one first.
// Points before "estimatedBefore" are drawn dashed. The marker rests on "restIndex".
function drawLineChart(container, points, options) {
  const { series, label, startLabel, endLabel, title, extraRow, estimatedBefore = "", restIndex = points.length - 1 } = options;
  const width = container.clientWidth;
  if (!width) return;
  const height = 220;
  const margin = { top: 10, right: 12, bottom: 24, left: 54 };
  const amounts = points.flatMap(point => series.map(({ key }) => point[key]));
  const ticks = niceTicks(Math.min(...amounts), Math.max(...amounts));
  const low = ticks[0];
  const high = ticks.at(-1);
  const startTime = Date.parse(points[0].date);
  const duration = Date.parse(points.at(-1).date) - startTime;
  const x = date => duration
    ? margin.left + (Date.parse(date) - startTime) / duration * (width - margin.left - margin.right)
    : (margin.left + width - margin.right) / 2;
  const y = value => height - margin.bottom - (value - low) / (high - low) * (height - margin.top - margin.bottom);
  const path = (items, key) => items.map((point, index) =>
    `${index ? "L" : "M"}${x(point.date).toFixed(1)} ${y(point[key]).toFixed(1)}`).join("");
  const svg = svgElement("svg", {
    class: "chart-interactive", viewBox: `0 0 ${width} ${height}`, height, tabindex: 0, role: "img",
    "aria-label": `${label} Ok tuşlarıyla noktalar arasında gezebilirsin.`
  });
  ticks.forEach(tick => svg.append(
    svgElement("line", { class: "grid-line", x1: margin.left, x2: width - margin.right, y1: y(tick), y2: y(tick) }),
    svgElement("text", { x: margin.left - 8, y: y(tick) + 4, "text-anchor": "end" }, compactAmount(tick))
  ));
  if (duration) svg.append(svgElement("text", { x: margin.left, y: height - 6 }, startLabel));
  svg.append(svgElement("text", {
    x: duration ? width - margin.right : x(points[0].date), y: height - 6, "text-anchor": duration ? "end" : "middle"
  }, endLabel));

  const estimatedCount = points.filter(point => point.date < estimatedBefore).length;
  const [main, ...others] = series;
  others.forEach(({ key, style }) => svg.append(svgElement("path", { class: `${style}-line`, d: path(points, key) })));
  if (estimatedCount) {
    svg.append(svgElement("path", { class: `${main.style}-line estimated`, d: path(points.slice(0, estimatedCount + 1), main.key) }));
  }
  if (points.length - estimatedCount > 1) {
    svg.append(svgElement("path", { class: `${main.style}-line`, d: path(points.slice(estimatedCount), main.key) }));
  }

  const crosshair = svgElement("line", { class: "crosshair", y1: margin.top, y2: height - margin.bottom });
  const markers = [...others, main].map(({ key, style }) => [svgElement("circle", { class: `marker ${style}`, r: 5 }), key]);
  svg.append(crosshair, ...markers.map(([marker]) => marker));
  let selected = restIndex;
  const place = index => {
    selected = index;
    const point = points[index];
    const left = x(point.date);
    crosshair.setAttribute("x1", left);
    crosshair.setAttribute("x2", left);
    markers.forEach(([marker, key]) => {
      marker.setAttribute("cx", left);
      marker.setAttribute("cy", y(point[key]));
    });
    return left;
  };
  const show = index => {
    const point = points[index];
    const left = place(index);
    crosshair.style.visibility = "visible";
    showChartTooltip(container, `${title(point)}${point.date < estimatedBefore ? " · tahmini" : ""}`, [
      ...series.map(({ key, label: name, style }) => [installmentCurrency.format(point[key]), name, style]),
      ...(extraRow ? extraRow(point) : [])
    ], left);
  };
  const reset = () => {
    place(restIndex);
    crosshair.style.visibility = "hidden";
    hideChartTooltip(container);
  };
  const follow = event => {
    const pointer = event.clientX - svg.getBoundingClientRect().left;
    show(points.reduce((best, point, index) =>
      Math.abs(x(point.date) - pointer) < Math.abs(x(points[best].date) - pointer) ? index : best, 0));
  };
  svg.addEventListener("pointermove", follow);
  svg.addEventListener("pointerdown", follow);
  svg.addEventListener("pointerleave", reset);
  svg.addEventListener("blur", reset);
  svg.addEventListener("focus", () => show(selected));
  svg.addEventListener("keydown", event => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    show(Math.max(0, Math.min(points.length - 1, selected + step)));
  });
  container.replaceChildren(svg);
  reset();
}

// Redraws when the container gets a new width, which includes its page being opened.
function redrawOnResize(elementId, draw) {
  let width = 0;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    if (width) draw();
  }).observe(document.getElementById(elementId));
}

function drawValueLine(portfolio) {
  const today = localDate();
  const firstTrade = savings.reduce((first, record) => record.date < first ? record.date : first, today);
  const firstPriceDay = Object.keys(savingPriceDays).sort()[0] || today;
  const rangeStart = savingRange === "all" ? firstTrade : shiftDate(today, -Number(savingRange));
  const start = rangeStart > firstTrade ? rangeStart : firstTrade;
  const points = portfolioHistory(savings, savingPriceDays, start, today, portfolio);
  drawLineChart(document.getElementById("savingLine"), points, {
    series: [{ key: "value", label: "değer", style: "value" }, { key: "cost", label: "maliyet", style: "cost" }],
    label: `Birikim değeri ve maliyeti. Bugün değer ${installmentCurrency.format(portfolio.value)}, maliyet ${installmentCurrency.format(portfolio.cost)}.`,
    startLabel: shortDay(start, start.slice(0, 4) !== today.slice(0, 4)),
    endLabel: "Bugün",
    title: point => formatDay(point.date),
    extraRow: point => [[formatProfit(point.value - point.cost, point.cost), "fark"]],
    estimatedBefore: firstPriceDay
  });

  const note = document.getElementById("savingLineNote");
  note.hidden = points[0].date >= firstPriceDay;
  note.textContent = `Kesik çizgi tahminidir: ${formatDay(firstPriceDay)} öncesinde günlük fiyat kaydı olmadığı için alış ve satış fiyatların kullanıldı.`;

  const every = Math.ceil(points.length / 30);
  const rows = points.filter((_, index) => (points.length - 1 - index) % every === 0).reverse();
  document.getElementById("savingLineTable").replaceChildren(htmlElement("table", {}, [
    htmlElement("thead", {}, [htmlElement("tr", {}, ["Tarih", "Değer", "Maliyet"].map(text => htmlElement("th", { text })))]),
    htmlElement("tbody", {}, rows.map(point => htmlElement("tr", {}, [
      formatDay(point.date), installmentCurrency.format(point.value), installmentCurrency.format(point.cost)
    ].map(text => htmlElement("td", { text })))))
  ]));
}

function drawMonthlyPurchases() {
  drawMonthBars(document.getElementById("savingMonths"), monthlyPurchases(savings, localDate()), "Son 12 ayın alışları");
}

// months: [{ month, total }]
function drawMonthBars(container, months, label) {
  const width = container.clientWidth;
  if (!width) return;
  const height = 200;
  const margin = { top: 18, right: 4, bottom: 24, left: 4 };
  const highest = Math.max(...months.map(item => item.total));
  const slot = (width - margin.left - margin.right) / months.length;
  const barWidth = Math.min(24, slot - 6);
  const base = height - margin.bottom;
  const svg = svgElement("svg", { viewBox: `0 0 ${width} ${height}`, height, role: "group", "aria-label": label });
  svg.append(svgElement("line", { class: "grid-line", x1: margin.left, x2: width - margin.right, y1: base, y2: base }));
  container.replaceChildren(svg);
  const highestIndex = months.findIndex(item => highest > 0 && item.total === highest);
  months.forEach((item, index) => {
    const center = margin.left + slot * (index + 0.5);
    const barHeight = highest ? item.total / highest * (base - margin.top) : 0;
    const left = center - barWidth / 2;
    const radius = Math.min(4, barHeight);
    const group = svgElement("g", { class: "month-slot" });
    group.append(svgElement("rect", { x: center - slot / 2, y: 0, width: slot, height: base, fill: "transparent" }));
    if (barHeight) {
      group.append(svgElement("path", {
        class: "month-bar",
        d: `M${left} ${base}V${base - barHeight + radius}q0 ${-radius} ${radius} ${-radius}h${barWidth - 2 * radius}q${radius} 0 ${radius} ${radius}V${base}Z`
      }));
    }
    const name = monthLabel(item.month);
    svg.append(svgElement("text", { x: center, y: height - 7, "text-anchor": "middle" }, slot < 30 ? name.slice(0, 1) : name));
    if (index === highestIndex) {
      const edge = Math.max(24, Math.min(center, width - 24));
      svg.append(svgElement("text", { x: edge, y: base - barHeight - 6, "text-anchor": "middle" }, compactAmount(item.total)));
    }
    bindMarkTooltip(container, group, monthLabel(item.month), [[installmentCurrency.format(item.total), ""]], center);
    svg.append(group);
  });
  if (!highest) hideChartTooltip(container);
}

// Income and expense side by side for each month, with the balance left at its end as a line.
function drawForecast(months) {
  const container = document.getElementById("cashFlowChart");
  const width = container.clientWidth;
  if (!width) return;
  const height = 250;
  const margin = { top: 12, right: 6, bottom: 24, left: 52 };
  const amounts = months.flatMap(item => [item.income, item.expenses, item.net, 0]);
  const ticks = niceTicks(Math.min(...amounts), Math.max(...amounts));
  const [low, high] = [ticks[0], ticks.at(-1)];
  const y = value => height - margin.bottom - (value - low) / (high - low) * (height - margin.top - margin.bottom);
  const slot = (width - margin.left - margin.right) / months.length;
  const barWidth = Math.min(14, (slot - 6) / 2);
  const svg = svgElement("svg", { viewBox: `0 0 ${width} ${height}`, height, role: "group", "aria-label": "Aylık gelir, gider ve ay sonu kalan tahmini" });
  ticks.forEach(tick => svg.append(
    svgElement("line", { class: tick === 0 ? "grid-line zero" : "grid-line", x1: margin.left, x2: width - margin.right, y1: y(tick), y2: y(tick) }),
    svgElement("text", { x: margin.left - 8, y: y(tick) + 4, "text-anchor": "end" }, compactAmount(tick))
  ));
  container.replaceChildren(svg);
  const center = index => margin.left + slot * (index + 0.5);
  const bar = (left, value, style) => {
    const size = y(0) - y(value);
    const radius = Math.min(3, size);
    return svgElement("path", {
      class: `flow-bar ${style}`,
      d: `M${left} ${y(0)}v${-(size - radius)}q0 ${-radius} ${radius} ${-radius}h${barWidth - 2 * radius}q${radius} 0 ${radius} ${radius}v${size - radius}Z`
    });
  };
  const groups = months.map((item, index) => {
    const group = svgElement("g", { class: "month-slot" });
    group.append(svgElement("rect", { x: center(index) - slot / 2, y: 0, width: slot, height: height - margin.bottom, fill: "transparent" }));
    if (item.income > 0) group.append(bar(center(index) - barWidth - 1, item.income, "income"));
    if (item.expenses > 0) group.append(bar(center(index) + 1, item.expenses, "expense"));
    const label = monthLabel(item.month);
    svg.append(svgElement("text", { x: center(index), y: height - 7, "text-anchor": "middle" }, slot < 30 ? label.slice(0, 1) : label), group);
    return group;
  });
  const line = svgElement("path", {
    class: "flow-net", d: months.map((item, index) => `${index ? "L" : "M"}${center(index)} ${y(item.net)}`).join("")
  });
  svg.append(line, ...months.map((item, index) =>
    svgElement("circle", { class: `flow-dot${item.net < 0 ? " negative" : ""}`, cx: center(index), cy: y(item.net), r: 3.5 })));
  groups.forEach((group, index) => {
    const item = months[index];
    bindMarkTooltip(container, group, longMonthLabel(item.month), [
      [installmentCurrency.format(item.income), "gelir", "value"],
      [installmentCurrency.format(item.expenses), "çıkış", "flow-expense"],
      [installmentCurrency.format(item.net), "ay sonu kalan", "flow-net"]
    ], center(index));
  });
  hideChartTooltip(container);
}

function drawChanges(portfolio) {
  const today = localDate();
  const firstPriceDay = Object.keys(savingPriceDays).sort()[0] || today;
  document.getElementById("savingChanges").replaceChildren(...[
    ["Dünden beri", 1], ["Son 7 gün", 7], ["Son 30 gün", 30]
  ].map(([label, days]) => {
    const profit = profitSince(savings, savingPriceDays, shiftDate(today, -days), portfolio);
    const wait = Math.round((Date.parse(shiftDate(firstPriceDay, days)) - Date.parse(today)) / 86400000);
    return htmlElement("div", {}, [
      htmlElement("span", { text: label }),
      profit == null
        ? htmlElement("span", { text: `${wait} gün sonra görünür` })
        : htmlElement("strong", { className: `data-row-amount ${profitClass(profit)}`, text: formatProfit(profit, 0) })
    ]);
  }));
}

function renderSavingCharts(portfolio, owned) {
  document.getElementById("savingCharts").hidden = portfolio.value <= 0;
  drawSavingCharts = () => {
    if (portfolio.value <= 0) return;
    drawSavingDonut(portfolio, owned);
    drawValueLine(portfolio);
    drawChanges(portfolio);
    drawMonthlyPurchases();
  };
  if (document.getElementById("savingLine").clientWidth) drawSavingCharts();
}

function bindSavingCharts() {
  document.getElementById("savingRange").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    savingRange = button.dataset.range;
    document.querySelectorAll("#savingRange button").forEach(item =>
      item.setAttribute("aria-pressed", String(item === button)));
    drawSavingCharts();
  });
  redrawOnResize("cashFlowChart", () => drawForecastChart());
  redrawOnResize("savingLine", () => drawSavingCharts());
}
