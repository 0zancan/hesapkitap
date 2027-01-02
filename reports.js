// Monthly report page. Calculations are in notifier/finance.js.

function renderReports() {
  const format = value => installmentCurrency.format(value);
  const input = document.getElementById("reportMonth");
  renderYear();
  renderTrend();
  renderWeekdays();
  // The last full month says more than the one that has just begun.
  if (!isValidMonth(input.value)) input.value = monthOffset(localMonth(), -1);
  const month = input.value;
  const report = buildMonthlyReport(currentLedger(), categories, savings, month);
  const previousLabel = longMonthLabel(report.previousMonth);
  const isCashUsed = Boolean(report.cash || report.previous.cash);
  const setMetric = (id, value, previous, isRiseGood = true, isComparable = true) => {
    const pill = document.getElementById(`${id}Pill`);
    const change = previous > 0 ? Math.round((value / previous - 1) * 100) : 0;
    pill.hidden = !(isComparable && previous > 0 && value > 0 && change !== 0);
    pill.className = `change-pill ${(change > 0) === isRiseGood ? "good" : "bad"}`;
    pill.textContent = `${change > 0 ? "▲" : "▼"} %${Math.abs(change)}`;
    document.getElementById(id).textContent = format(value);
    document.getElementById(`${id}Change`).textContent = `${monthLabel(report.previousMonth, true)}: ${format(previous)}`;
  };
  // Cash on hand and recorded income are different things, so they are not compared.
  setMetric("reportIncome", report.shownIncome, report.previous.shownIncome, true, !isCashUsed);
  document.getElementById("reportIncomeLabel").textContent = report.cash ? "Eldeki nakit" : "Gelir";
  setMetric("reportExpenses", report.expenses, report.previous.expenses, false);
  setMetric("reportLeft", report.shownLeft, report.previous.shownLeft, true, !isCashUsed);
  setMetric("reportSaved", report.saved, report.previous.saved);
  document.getElementById("reportLeft").classList.toggle("negative", report.shownLeft < 0);
  document.getElementById("reportTitle").textContent = longMonthLabel(month);
  renderReportKinds(month);

  const sentences = [];
  if (report.isEmpty) sentences.push("Bu ay için kayıt yok.");
  else {
    if (report.cash) {
      sentences.push(report.shownLeft < 0
        ? `Bu ay için gelir kaydın yok. Eldeki nakdin giderlerine ${format(-report.shownLeft)} yetmiyor.`
        : `Bu ay için gelir kaydın yok. Eldeki nakdinden giderler çıkınca ${format(report.shownLeft)} kalıyor.`);
    } else sentences.push(report.left < 0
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

// Regular costs, installments, and the rest, which is the easiest part to change.
function renderReportKinds(month) {
  const format = value => installmentCurrency.format(value);
  const ledger = currentLedger();
  const kinds = expenseKinds(ledger, month);
  const total = kinds.regular + kinds.installments + kinds.other;
  const percent = value => Math.round(value / total * 100);
  const rows = [["Düzenli", kinds.regular], ["Taksit", kinds.installments], ["Diğer", kinds.other]];
  document.getElementById("reportKinds").innerHTML = total > 0 ? `<p class="kind-bar" aria-hidden="true">${rows.map(([, value], index) =>
    value > 0 ? `<i style="flex: ${value / total}; background: var(--series-${index + 1})"></i>` : "").join("")}</p>` + rows.map(([name, value], index) =>
    `<div><span><i class="swatch" style="background: var(--series-${index + 1})"></i>${name}</span><strong>${escapeHtml(format(value))}</strong><small>%${percent(value)}</small></div>`).join("") : "";
  const largest = largestExpenses(ledger, month);
  document.getElementById("largestPanel").hidden = largest.length === 0;
  document.getElementById("largestList").innerHTML = largest.map(({ record, amount }) =>
    `<li style="--share: ${amount / largest[0].amount * 100}%"><span>${escapeHtml(record.description || "Gider")}</span><strong>${escapeHtml(format(amount))}</strong><small>%${percent(amount)}</small></li>`).join("");
}

function renderTrend() {
  const select = document.getElementById("trendCategory");
  if (!select.options.length) select.innerHTML = '<option value="all" selected></option>';
  setSelectOptions(select, `<option value="all">Bütün giderler</option>${categoryOptions("Kategorisiz")}`, "all");
  const months = categoryTrend(currentLedger(), categories, select.value, localDate());
  const format = value => currency.format(value);
  // This month is not over, so it is left out of the average.
  const past = months.slice(0, -1);
  const active = past.slice(Math.max(0, past.findIndex(item => item.total > 0)));
  const hasPast = active.some(item => item.total > 0);
  const average = hasPast ? active.reduce((total, item) => total + item.total, 0) / active.length : 0;
  const current = months.at(-1).total;
  document.getElementById("trendSummary").textContent = hasPast
    ? `Aylık ortalaman ${format(average)}. Bu ay şimdiden ${format(current)}.`
    : current > 0 ? `Bu ay ${format(current)}; karşılaştıracak geçmiş ay yok.` : "Son 12 ayda bu kategoride gider yok.";
  drawTrendChart = () => drawMonthBars(document.getElementById("trendChart"), months, `${select.selectedOptions[0].textContent}, son 12 ay`);
  drawTrendChart();
}

function renderWeekdays() {
  const { weeks, averages } = weekdaySpending(transactions, localDate());
  const largest = Math.max(...averages);
  const names = ["Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi", "Pazar"];
  // Less than two weeks would only show which days happened to be busy.
  document.getElementById("weekdayPanel").hidden = largest <= 0 || weeks < 2;
  const format = value => currency.format(value);
  document.getElementById("weekdaySummary").textContent =
    `En çok ${names[averages.indexOf(largest)].toLocaleLowerCase("tr")} günleri harcıyorsun: ortalama ${format(largest)}.`;
  document.getElementById("weekdayBars").innerHTML = averages.map((value, index) => `<div${value === largest ? ' class="top"' : ""}>
    <span>${names[index]}</span>
    <div class="category-bar"><span style="width: ${largest > 0 ? value / largest * 100 : 0}%"></span></div>
    <strong>${escapeHtml(format(value))}</strong>
  </div>`).join("");
  document.getElementById("weekdayNote").textContent = `Son ${weeks} haftanın tek seferlik harcamaları; taksit, kredi ve düzenli giderler sayılmaz.`;
}

async function shareReport() {
  const text = id => document.getElementById(id).textContent;
  const message = [
    `${text("reportTitle")} özeti`, text("reportSummary"),
    `${text("reportIncomeLabel")}: ${text("reportIncome")}`, `Gider: ${text("reportExpenses")}`, `Artan: ${text("reportLeft")}`
  ].join("\n");
  await shareText(message);
}

// Opens the phone's share menu, or copies where there is none.
async function shareText(message) {
  try {
    if (navigator.share) await navigator.share({ text: message });
    else {
      await navigator.clipboard.writeText(message);
      showToast("Özet kopyalandı; istediğin yere yapıştır.");
    }
  } catch (error) {
    // Closing the share menu is not a failure.
    if (error.name === "AbortError") return;
    console.error("HesapKitap share error:", error);
    showToast("Özet paylaşılamadı.");
  }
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
  const cashMonths = reports.filter(report => report.cash).length;
  document.getElementById("yearSummary").textContent = active && cashMonths
    ? `Gider ${format(sum("expenses"))}, kayıtlı gelir ${format(sum("income"))}. ${cashMonths} ayda gelir kaydı yok; orada eldeki nakit gösteriliyor.`
    : active
    ? `Gelir ${format(sum("income"))}, gider ${format(sum("expenses"))}. ${sum("left") < 0 ? "Açık" : "Artan"} ${format(Math.abs(sum("left")))}; aylık ortalama gider ${format(sum("expenses") / active)}.`
    : "Bu yıl için kayıt yok.";
  const finished = reports.filter(report => !report.isEmpty && !report.cash && report.month < currentMonth).sort((a, b) => b.left - a.left);
  const [best, worst] = finished.length > 2 ? [finished[0], finished.at(-1)] : [];
  const largest = Math.max(1, ...reports.flatMap(report => [report.shownIncome, report.expenses]));
  const bar = (value, style) => `<div class="year-bar ${style}"><span style="width: ${value / largest * 100}%"></span></div>`;
  document.getElementById("yearTable").innerHTML = active ? `<div class="table-scroll"><table class="data-table year-table">
    <thead><tr><th>Ay</th><th><span class="visually-hidden">Gelir ve gider çubukları</span></th><th class="numeric-cell">Gelir</th><th class="numeric-cell">Gider</th><th class="numeric-cell">Kalan</th></tr></thead>
    <tbody>${reports.map(report => `<tr class="${report === best ? "best" : report === worst ? "worst" : ""}">
      <td>${escapeHtml(monthLabel(report.month))}${report === best ? '<small class="month-tag">en iyi</small>' : report === worst ? '<small class="month-tag worst">en zor</small>' : ""}</td>
      <td class="year-bars">${bar(report.shownIncome, report.cash ? "cash" : "income")}${bar(report.expenses, "expense")}</td>
      <td class="numeric-cell">${escapeHtml(format(report.shownIncome))}${report.cash ? "<small>nakit</small>" : ""}</td>
      <td class="numeric-cell">${escapeHtml(format(report.expenses))}</td>
      <td class="numeric-cell signed-value${report.shownLeft < 0 ? " negative" : ""}">${escapeHtml(format(report.shownLeft))}</td>
    </tr>`).join("")}</tbody>
  </table></div>` : "";
  const totals = new Map();
  reports.forEach(report => report.categories.forEach(({ name, spent }) => totals.set(name, (totals.get(name) || 0) + spent)));
  const top = [...totals].filter(([, spent]) => spent > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  document.getElementById("yearCategories").innerHTML = top.map(([name, spent]) =>
    `<li style="--share: ${spent / top[0][1] * 100}%"><span>${escapeHtml(name)}</span><strong>${escapeHtml(format(spent))}</strong><small>%${Math.round(spent / sum("expenses") * 100)}</small></li>`).join("");
  document.getElementById("yearCategoriesPanel").hidden = top.length === 0;
}

function stepReportMonth(offset) {
  const input = document.getElementById("reportMonth");
  input.value = monthOffset(input.value, offset);
  renderReports();
}

function bindReportEvents() {
  document.getElementById("trendCategory").addEventListener("change", renderTrend);
  document.getElementById("shareReport").addEventListener("click", shareReport);
  document.getElementById("printReport").addEventListener("click", () => window.print());
  redrawOnResize("trendChart", () => drawTrendChart());
  document.getElementById("reportYear").addEventListener("change", renderYear);
  document.getElementById("reportMonth").addEventListener("change", renderReports);
  document.getElementById("reportPrevious").addEventListener("click", () => stepReportMonth(-1));
  document.getElementById("reportNext").addEventListener("click", () => stepReportMonth(1));
}
