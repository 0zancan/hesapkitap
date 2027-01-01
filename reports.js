// Monthly report page. Calculations are in notifier/finance.js.

function renderReports() {
  const format = value => installmentCurrency.format(value);
  const input = document.getElementById("reportMonth");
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

function stepReportMonth(offset) {
  const input = document.getElementById("reportMonth");
  input.value = monthOffset(input.value, offset);
  renderReports();
}

function bindReportEvents() {
  document.getElementById("reportMonth").addEventListener("change", renderReports);
  document.getElementById("reportPrevious").addEventListener("click", () => stepReportMonth(-1));
  document.getElementById("reportNext").addEventListener("click", () => stepReportMonth(1));
}
