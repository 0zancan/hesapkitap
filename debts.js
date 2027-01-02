// Debts page: what is left to pay, when it ends, and net worth.
// Calculations are in notifier/finance.js.

let netWorthDays = {};
let netWorthLoaded = false;
let drawDebtCharts = () => {};

function resetNetWorth() {
  netWorthDays = {};
  netWorthLoaded = false;
}

// Keeps one value per day for the chart. The daily GitHub Actions run does the same.
async function recordNetWorth(netWorth) {
  const today = localDate();
  const usesMarket = savings.some(record => savingAsset(record.assetId).symbol);
  const pricesReady = !usesMarket || marketPrices?.updatedAt.slice(0, 10) === today;
  const isEmpty = netWorth.cash == null && !netWorth.savings && !netWorth.debt;
  if (!netWorthLoaded || !savingsLoaded || !canEditWorkspace() || !pricesReady || isEmpty || netWorthDays[today]) return;
  const day = { cash: netWorth.cash, savings: netWorth.savings, debt: netWorth.debt };
  netWorthDays = { ...netWorthDays, [today]: day };
  if (localPreview) return;
  try {
    await collection("settings").doc(netWorthHistoryId(today.slice(0, 4))).set({ days: { [today]: day } }, { merge: true });
  } catch (error) {
    console.error("HesapKitap net worth save error:", error);
  }
}

function renderNetWorth(netWorth) {
  const format = value => installmentCurrency.format(value);
  const isEmpty = netWorth.cash == null && !netWorth.savings && !netWorth.debt;
  const cash = netWorth.cash == null ? "Girilmedi" : format(netWorth.cash);
  document.getElementById("netWorthPanel").hidden = isEmpty;
  ["netWorthPanelValue", "netWorthValue"].forEach(id => {
    const element = document.getElementById(id);
    element.textContent = format(netWorth.net);
    element.classList.toggle("negative", netWorth.net < 0);
  });
  document.getElementById("netWorthPanelDetail").textContent =
    `Nakit ${cash} + birikim ${format(netWorth.savings)} − borç ${format(netWorth.debt)}`;
  document.getElementById("netWorthCash").textContent = cash;
  document.getElementById("netWorthSavings").textContent = format(netWorth.savings);
  document.getElementById("netWorthDebt").textContent = format(netWorth.debt);
}

function drawNetWorthLine(netWorth) {
  const today = localDate();
  const points = [
    // Days without entered cash are not comparable with days that have it.
    ...Object.entries(netWorthDays)
      .filter(([date, day]) => date < today && (day.cash != null || netWorth.cash == null)).sort(([a], [b]) => a.localeCompare(b))
      .map(([date, day]) => ({ date, net: (day.cash || 0) + day.savings - day.debt })),
    { date: today, net: netWorth.net }
  ];
  document.getElementById("netWorthNote").hidden = points.length > 1;
  drawLineChart(document.getElementById("netWorthLine"), points, {
    series: [{ key: "net", label: "net varlık", style: "value" }],
    label: `Net varlığın zaman içindeki değişimi. Bugün ${installmentCurrency.format(netWorth.net)}.`,
    startLabel: shortDay(points[0].date, points[0].date.slice(0, 4) !== today.slice(0, 4)),
    endLabel: "Bugün",
    title: point => formatDay(point.date)
  });
}

function drawDebtPayoff(debts, total) {
  const today = localDate();
  const payoff = debtPayoff(debts, today);
  // Each later point is the end of its month, placed on the first day of the next one.
  const points = [
    { date: today, remaining: total, title: "Bugün" },
    ...payoff.map(({ month, remaining }) => ({
      date: `${monthOffset(month, 1)}-01`, remaining, title: `${monthLabel(month, true)} sonu`
    }))
  ];
  drawLineChart(document.getElementById("debtPayoffLine"), points, {
    series: [{ key: "remaining", label: "kalan borç", style: "value" }],
    label: `Kalan borcun aylara göre azalışı. ${monthLabel(payoff.at(-1).month, true)} sonunda biter.`,
    startLabel: "Bugün",
    endLabel: monthLabel(payoff.at(-1).month, true),
    title: point => point.title,
    restIndex: 0
  });
}

// One row per card instead of one per purchase.
function groupCardDebts(debts) {
  const rows = debts.filter(debt => !cards.some(card => card.id === debt.record.cardId));
  cards.forEach(card => {
    const unpaid = cardPayments(card, transactions);
    if (!unpaid.length) return;
    rows.push({
      kind: "cards",
      record: { description: card.name, payDay: card.dueDay },
      unpaid,
      remaining: unpaid.reduce((total, item) => total + item.amount, 0),
      next: {
        month: unpaid[0].month,
        amount: unpaid.filter(item => item.month === unpaid[0].month).reduce((total, item) => total + item.amount, 0)
      },
      endMonth: unpaid.at(-1).month
    });
  });
  return rows.sort((a, b) => a.endMonth.localeCompare(b.endMonth) || b.remaining - a.remaining);
}

function renderDebtRow(debt) {
  const { kind, record, next } = debt;
  const today = localDate();
  const percent = debt.total > 0 ? Math.floor((1 - debt.remaining / debt.total) * 100 + 1e-9) : 0;
  // A single payment may be budgeted for a later month than its own date.
  const recordDate = dueDateForMonth(kind, record, next.month);
  const dueDate = recordDate.startsWith(next.month) ? recordDate : "";
  const isLate = next.month < today.slice(0, 7) || (dueDate && dueDate < today);
  const details = [
    ...(categoryName(record) ? [categoryName(record)] : []),
    kind === "cards" ? "Kredi kartı"
      : debt.count > 1 ? `${debt.count} taksitin ${debt.paidCount} tanesi ödendi` : "Tek ödeme",
    ...(kind === "cards" ? [`ekstre ${installmentCurrency.format(next.amount)}`] : debt.count > 1 ? [`taksit ${installmentCurrency.format(next.amount)}`] : []),
    `${isLate ? "geciken" : "sıradaki"} ${dueDate ? formatDay(dueDate) : monthLabel(next.month, true)}`,
    `bitiş ${monthLabel(debt.endMonth, true)}`
  ];
  const monthsLeft = monthsBetween(today.slice(0, 7), debt.endMonth);
  return `<div class="category-row debt-row">
    <div class="category-row-head">${debt.count > 1 ? `<span class="debt-ring" aria-hidden="true">${goalRing(percent)}</span>` : recordMark(record)}<span class="debt-name">${escapeHtml(record.description || "Borç")}${monthsLeft <= 2 ? `<em class="finish-flag">${monthsLeft > 0 ? `${monthsLeft} ay sonra bitiyor` : "Bu ay bitiyor"}</em>` : ""}</span><span class="debt-left">${debt.count > 1 ? `<small>%${percent} bitti</small>` : ""}${escapeHtml(installmentCurrency.format(debt.remaining))}</span></div>
    <div class="holding-details">
      <span class="data-row-meta">${escapeHtml(details.join(" · "))}</span>
      ${kind === "cards" ? '<a class="table-action category-link" href="#cards">Kart</a>' : canEditWorkspace() ? `<div class="debt-actions"><button class="table-action" type="button" data-edit-collection="${kind}" data-id="${escapeHtml(record.id)}">Düzenle</button>${debt.unpaid.length > 1 ? `<button class="table-action" type="button" data-close-debt="${kind}:${escapeHtml(record.id)}">Kalanı kapattım</button>` : ""}</div>` : ""}
    </div>
  </div>`;
}

function renderExtraPayment() {
  const today = localDate();
  const debts = groupCardDebts(listDebts(currentLedger()));
  const extra = Number(document.getElementById("extraPayment").value);
  const payoff = debts.length ? debtPayoff(debts, today) : [];
  document.getElementById("extraPanel").hidden = payoff.length < 2;
  if (payoff.length < 2) return;
  const lastMonth = payoff.at(-1).month;
  const result = document.getElementById("extraResult");
  if (extra > 0) {
    const endMonth = debtEndWithExtra(debts, extra, today);
    const saved = monthsBetween(endMonth, lastMonth);
    result.textContent = saved > 0
      ? `Borcun ${longMonthLabel(lastMonth)} yerine ${longMonthLabel(endMonth)} sonunda biter; ${saved} ay erken.`
      : "Bu tutar bitiş ayını değiştirmiyor; biraz artırıp dene.";
  } else {
    // A third of the way earlier is a goal that stays within reach.
    const goal = payoff[Math.max(0, Math.floor(payoff.length * 2 / 3) - 1)];
    result.textContent = `Örneğin ${longMonthLabel(goal.month)} sonunda bitirmek için taksitlerin dışında ayda ${installmentCurrency.format(Math.ceil(extraForDebtEnd(debts, goal.month, today)))} ödemen gerekir.`;
  }
}

function renderDebtMonths(debts) {
  const today = localDate();
  const format = value => installmentCurrency.format(value);
  const months = upcomingInstallments(debts, today);
  const largest = Math.max(1, ...months.map(item => item.amount));
  document.getElementById("debtMonthsPanel").hidden = debts.length === 0;
  document.getElementById("debtMonths").innerHTML = months.map(({ month, amount }) => `<div>
    <span>${escapeHtml(monthLabel(month, true))}</span>
    <div class="category-bar"><span style="width: ${amount / largest * 100}%"></span></div>
    <strong>${escapeHtml(format(amount))}</strong>
  </div>`).join("");
  // Next month is whole; this month may already be partly paid.
  const nextMonth = monthOffset(today.slice(0, 7), 1);
  const income = recurringCosts.filter(cost => cost.type === "income")
    .reduce((total, cost) => total + recurringCostForMonth(cost, nextMonth), 0);
  const ratio = document.getElementById("debtRatio");
  ratio.hidden = !(income > 0);
  ratio.textContent = income > 0
    ? `${longMonthLabel(nextMonth)} taksitlerin, düzenli gelirinin %${Math.round(months[1].amount / income * 100)} kadarı.` : "";
}

// Net worth in gold and dollars, which says more over the years than an amount in lira.
function renderNetWorthEquivalent(netWorth) {
  const element = document.getElementById("netWorthEquivalent");
  const { "gram-altin": gold, usd } = marketPrices?.prices || {};
  element.hidden = !(netWorth.net > 0 && gold && usd);
  if (element.hidden) return;
  const number = (value, digits) => Privacy.isHidden() ? "•••" : new Intl.NumberFormat("tr-TR", { maximumFractionDigits: digits }).format(value);
  element.textContent = `Bugünkü fiyatla yaklaşık ${number(netWorth.net / gold, 1)} gram altın ya da ${number(netWorth.net / usd, 0)} dolar eder.`;
}

// For a debt paid off early: every installment left is marked paid.
async function closeDebt(key) {
  const debt = listDebts(currentLedger()).find(({ kind, record }) => `${kind}:${record.id}` === key);
  if (!debt || !canEditWorkspace()) return;
  const question = `${debt.record.description}: kalan ${debt.unpaid.length} taksit (${installmentCurrency.format(debt.remaining)}) ödendi olarak işaretlensin mi?`;
  if (!confirm(question)) return;
  try {
    await setPaid(debt.unpaid.map(({ month }) => ({ kind: debt.kind, record: debt.record, month })), true, "Borç kapatıldı.");
  } catch (error) {
    console.error("HesapKitap debt closing error:", error);
    showToast("Borç kapatılamadı. Lütfen tekrar dene.");
    render();
  }
}

function renderDebts() {
  renderExtraPayment();
  const today = localDate();
  const ledger = currentLedger();
  const debts = groupCardDebts(listDebts(ledger));
  const netWorth = calculateNetWorth(ledger, currentPortfolio().value, today);
  renderNetWorth(netWorth);
  renderNetWorthEquivalent(netWorth);
  recordNetWorth(netWorth);

  const dueThisMonth = debts.flatMap(debt => debt.unpaid)
    .filter(payment => payment.month <= today.slice(0, 7))
    .reduce((total, payment) => total + payment.amount, 0);
  const lastMonth = debts.reduce((last, debt) => debt.endMonth > last ? debt.endMonth : last, "");
  document.getElementById("debtTotal").textContent = installmentCurrency.format(netWorth.debt);
  document.getElementById("debtSummary").textContent = debts.length
    ? `${debts.length} borç · bu ay ödenecek ${installmentCurrency.format(dueThisMonth)} · hepsi ${monthLabel(lastMonth, true)} sonunda biter`
    : "Ödenmemiş borcun yok.";
  document.getElementById("debtPayoffLine").hidden = debts.length === 0;
  renderDebtMonths(debts);
  const order = document.getElementById("debtSort").value;
  const sorted = order === "end" ? debts : [...debts].sort((a, b) => (a.remaining - b.remaining) * (order === "small" ? 1 : -1));
  document.getElementById("debtList").innerHTML = sorted.map(renderDebtRow).join("")
    || '<p class="empty-list">Taksitli giderler ve bitiş ayı olan düzenli giderler burada görünür.</p>';

  const endless = recurringCosts.filter(cost => cost.type !== "income" && !cost.endMonth
    && DEBT_CATEGORY_IDS.includes(cost.categoryId));
  const hint = document.getElementById("debtHint");
  hint.hidden = endless.length === 0;
  hint.textContent = `Bitiş ayı girilmediği için hesaba katılmayanlar: ${endless.map(cost => cost.description).join(", ")}. Düzenli gelir/gider sayfasından bitiş ayını gir.`;

  drawDebtCharts = () => {
    drawNetWorthLine(netWorth);
    if (debts.length) drawDebtPayoff(debts, netWorth.debt);
  };
  if (document.getElementById("netWorthLine").clientWidth) drawDebtCharts();
}

function bindDebtEvents() {
  document.getElementById("debtSort").addEventListener("change", renderDebts);
  document.getElementById("debtList").addEventListener("click", event => {
    const button = event.target.closest("[data-close-debt]");
    if (button) closeDebt(button.dataset.closeDebt);
  });
  document.getElementById("extraPayment").addEventListener("input", renderExtraPayment);
  redrawOnResize("netWorthLine", () => drawDebtCharts());
}
