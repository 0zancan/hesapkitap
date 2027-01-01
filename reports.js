// Monthly report page. Calculations are in notifier/finance.js.

function renderReports() {
  const format = value => installmentCurrency.format(value);
  const input = document.getElementById("reportMonth");
  renderYear();
  // The last full month says more than the one that has just begun.
  if (!isValidMonth(input.value)) input.value = monthOffset(localMonth(), -1);
  const month = input.value;
  const report = buildMonthlyReport(currentLedger(), categories, savings, month);
  const previousLabel = longMonthLabel(report.previousMonth);
  const setMetric = (id, value, previous) => {
    document.getElementById(id).textContent = format(value);
    document.getElementById(`${id}Change`).textContent = `${monthLabel(report.previousMonth, true)}: ${format(previous)}`;
  };
  setMetric("reportIncome", report.income, report.previous.income);
  setMetric("reportExpenses", report.expenses, report.previous.expenses);
  setMetric("reportLeft", report.left, report.previous.left);
  setMetric("reportSaved", report.saved, report.previous.saved);
  document.getElementById("reportLeft").classList.toggle("negative", report.left < 0);
  document.getElementById("reportTitle").textContent = longMonthLabel(month);

  const sentences = [];
  if (report.isEmpty) sentences.push("Bu ay için kayıt yok.");
  else {
    sentences.push(report.left < 0
      ? `Gelirinden ${format(-report.left)} fazla harcadın.`
      : `Gelirinden ${format(report.left)} arttı${report.income > 0 ? ` (yaklaşık %${Math.round(report.left / report.income * 100)})` : ""}.`);
    if (report.previous.expenses > 0) {
      sentences.push(`Toplam giderin ${previousLabel} ayına göre ${describeChange(report.expenses, report.previous.expenses, format)}.`);
    }
    const rises = report.categories.filter(row => row.change >= 1).sort((a, b) => b.change - a.change);
    if (rises.length && report.previous.expenses > 0) sentences.push(`En çok artan: ${rises[0].name} (+${format(rises[0].change)}).`);
  }
  if (month === localMonth()) sentences.push("Bu ay henüz bitmedi.");
  document.getElementById("reportSummary").textContent = sentences.join(" ");

  const largest = Math.max(1, ...report.categories.flatMap(row => [row.spent, row.previous]));
  document.getElementById("reportCategories").innerHTML = report.categories.map(row => `<div class="category-row">
    <div class="category-row-head"><span>${escapeHtml(row.name)}</span><span><small>${escapeHtml(describeChange(row.spent, row.previous, format))}</small>${escapeHtml(format(row.spent))}</span></div>
    <div class="category-bar"><span style="width: ${row.spent / largest * 100}%"></span></div>
    <div class="category-bar previous"><span style="width: ${row.previous / largest * 100}%"></span></div>
    <span class="data-row-meta">${escapeHtml(`${previousLabel}: ${format(row.previous)}`)}</span>
  </div>`).join("") || '<p class="empty-list">Karşılaştırılacak gider yok.</p>';
  document.getElementById("reportLegend").innerHTML = `<span><i></i>${escapeHtml(longMonthLabel(month))}</span><span><i class="previous"></i>${escapeHtml(previousLabel)}</span>`;
}

// Months of this year that have not come yet are left out.
function renderYear() {
  const format = value => currency.format(value);
  const input = document.getElementById("reportYear");
  const currentMonth = localMonth();
  const recordMonths = [
    ...transactions.map(transactionBudgetMonth), ...recurringCosts.map(cost => cost.startMonth), ...savings.map(record => record.date.slice(0, 7))
  ].filter(isValidMonth);
  const firstYear = Number(recordMonths.reduce((first, month) => month < first ? month : first, currentMonth).slice(0, 4));
  const thisYear = Number(currentMonth.slice(0, 4));
  const years = Array.from({ length: thisYear - firstYear + 1 }, (_, index) => thisYear - index);
  setSelectOptions(input, years.map(year => `<option value="${year}">${year}</option>`).join(""), String(thisYear));
  const ledger = currentLedger();
  const reports = Array.from({ length: 12 }, (_, index) => `${input.value}-${String(index + 1).padStart(2, "0")}`)
    .filter(month => month <= currentMonth)
    .map(month => buildMonthlyReport(ledger, categories, savings, month));
  const sum = key => reports.reduce((total, report) => total + report[key], 0);
  const active = reports.filter(report => !report.isEmpty).length;
  document.getElementById("yearSummary").textContent = active
    ? `Gelir ${format(sum("income"))}, gider ${format(sum("expenses"))}. ${sum("left") < 0 ? "Açık" : "Artan"} ${format(Math.abs(sum("left")))}; aylık ortalama gider ${format(sum("expenses") / active)}.`
    : "Bu yıl için kayıt yok.";
  const largest = Math.max(1, ...reports.flatMap(report => [report.income, report.expenses]));
  const bar = (value, style) => `<div class="year-bar ${style}"><span style="width: ${value / largest * 100}%"></span></div>`;
  document.getElementById("yearTable").innerHTML = active ? `<div class="table-scroll"><table class="data-table year-table">
    <thead><tr><th>Ay</th><th><span class="visually-hidden">Gelir ve gider çubukları</span></th><th class="numeric-cell">Gelir</th><th class="numeric-cell">Gider</th><th class="numeric-cell">Kalan</th></tr></thead>
    <tbody>${reports.map(report => `<tr>
      <td>${escapeHtml(monthLabel(report.month))}</td>
      <td class="year-bars">${bar(report.income, "income")}${bar(report.expenses, "expense")}</td>
      <td class="numeric-cell">${escapeHtml(format(report.income))}</td>
      <td class="numeric-cell">${escapeHtml(format(report.expenses))}</td>
      <td class="numeric-cell signed-value${report.left < 0 ? " negative" : ""}">${escapeHtml(format(report.left))}</td>
    </tr>`).join("")}</tbody>
  </table></div>` : "";
  const totals = new Map();
  reports.forEach(report => report.categories.forEach(({ name, spent }) => totals.set(name, (totals.get(name) || 0) + spent)));
  const top = [...totals].filter(([, spent]) => spent > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  document.getElementById("yearCategories").innerHTML = top.map(([name, spent]) =>
    `<li><span>${escapeHtml(name)}</span><strong>${escapeHtml(format(spent))}</strong><small>%${Math.round(spent / sum("expenses") * 100)}</small></li>`).join("");
  document.getElementById("yearCategoriesPanel").hidden = top.length === 0;
}

function stepReportMonth(offset) {
  const input = document.getElementById("reportMonth");
  input.value = monthOffset(input.value, offset);
  renderReports();
}

function bindReportEvents() {
  document.getElementById("reportYear").addEventListener("change", renderYear);
  document.getElementById("reportMonth").addEventListener("change", renderReports);
  document.getElementById("reportPrevious").addEventListener("click", () => stepReportMonth(-1));
  document.getElementById("reportNext").addEventListener("click", () => stepReportMonth(1));
}
