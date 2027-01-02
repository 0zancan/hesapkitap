// Observations about the records: spending pace, things worth a look, and breakdowns.
// Like finance.js, these functions are pure and use its helpers, which the browser loads as globals.
if (typeof module !== "undefined") Object.assign(globalThis, require("./finance"), require("./card-balance"));

function sumAmounts(items) {
  return items.reduce((total, item) => total + (Number(item.amount) || 0), 0);
}

function sameText(value) {
  return String(value || "").trim().toLocaleLowerCase("tr");
}

function daysInMonth(month) {
  const [year, number] = month.split("-").map(Number);
  return new Date(year, number, 0).getDate();
}

// Market, fuel, and the like: paid at once, and not a payment of a loan or a debt.
function isEverydayExpense(record) {
  return record.type !== "income" && !record.cardBalance && !(Number(record.installments) > 1) && Boolean(record.date)
    && (Boolean(record.cardId) || !DEBT_CATEGORY_IDS.includes(record.categoryId));
}

// With the spending seen in card debt updates, which has no description or category.
function everydaySpending(transactions) {
  return [...transactions.filter(isEverydayExpense), ...spreadCardSpending(transactions)];
}

// A month's everyday spending, from the last 90 days. Null with less than two weeks of records.
function suggestExpectedSpending(transactions, today) {
  const since = shiftDate(today, -90);
  const items = everydaySpending(transactions).filter(item => item.date > since && item.date <= today);
  const first = items.reduce((date, item) => item.date < date ? item.date : date, today);
  const days = daysUntil(today, first) + 1;
  return days >= 14 ? Math.round(sumAmounts(items) / days * 30.4 / 100) * 100 || null : null;
}

// Everyday spending by its own date, next to the same days of last month.
function spendingPace(transactions, today) {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8));
  const previousMonth = monthOffset(month, -1);
  const weekday = (new Date(today).getUTCDay() + 6) % 7;
  const weekStart = new Date(Date.parse(today) - weekday * 86400000).toISOString().slice(0, 10);
  const everyday = everydaySpending(transactions);
  const between = (start, end) => sumAmounts(everyday.filter(item => item.date >= start && item.date <= end));
  const spent = between(`${month}-01`, today);
  return {
    today: between(today, today),
    week: between(weekStart, today),
    month: spent,
    previousToDate: between(`${previousMonth}-01`, `${previousMonth}-${String(day).padStart(2, "0")}`),
    previousTotal: between(`${previousMonth}-01`, `${previousMonth}-31`),
    // The first days of a month say too little about the rest.
    projected: day >= 5 && spent > 0 ? spent / day * daysInMonth(month) : null
  };
}

// Limits that are passed, or will be if everyday spending goes on like this.
function findLimitRisks(ledger, categories, today) {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8));
  return summarizeCategories(ledger, categories, month).filter(row => row.limit > 0).map(row => {
    const everyday = sumAmounts(ledger.transactions.filter(item => isEverydayExpense(item)
      && item.categoryId === row.id && transactionBudgetMonth(item) === month && item.date.startsWith(month) && item.date <= today));
    const projected = day >= 5 ? row.spent - everyday + everyday / day * daysInMonth(month) : row.spent;
    return { id: row.id, name: row.name, limit: row.limit, spent: row.spent, projected };
  }).filter(row => row.projected > row.limit + 0.005);
}

// Records entered twice by mistake: same day, kind, amount, and description.
function findDuplicates(transactions, today) {
  const since = new Date(Date.parse(today) - 45 * 86400000).toISOString().slice(0, 10);
  const groups = new Map();
  transactions.filter(item => item.date >= since && !item.cardBalance).forEach(item => {
    const key = [item.type, item.date, Number(item.amount), sameText(item.description)].join("|");
    groups.set(key, [...(groups.get(key) || []), item]);
  });
  return [...groups.values()].filter(items => items.length > 1);
}

// An expense of the last two weeks that is at least twice its usual amount.
function findUnusualExpenses(transactions, today) {
  const shift = days => new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10);
  const everyday = transactions.filter(item => isEverydayExpense(item) && item.date <= today);
  return everyday.filter(item => item.date >= shift(14)).map(record => {
    const earlier = everyday.filter(item => item.date < record.date && item.date >= shift(200)
      && sameText(item.description) === sameText(record.description));
    return { record, usual: earlier.length >= 3 ? sumAmounts(earlier) / earlier.length : 0 };
  }).filter(({ record, usual }) => usual > 0 && Number(record.amount) >= usual * 2);
}

// Installments whose last payment is this month or the next.
function findEndingDebts(ledger, today) {
  const nextMonth = monthOffset(today.slice(0, 7), 1);
  return listDebts(ledger).filter(debt => debt.count > 1 && debt.endMonth <= nextMonth)
    .map(debt => ({ record: debt.record, endMonth: debt.endMonth, amount: debt.unpaid.at(-1).amount }));
}

// The first month, within a year, in which this can be bought without going below zero and with
// at least one installment to spare every month. "" when there is none.
function earliestAffordableMonth(ledger, { amount, installments }, today) {
  for (let offset = 0; offset < 12; offset += 1) {
    const startMonth = monthOffset(today.slice(0, 7), offset);
    const { lowestAfter } = simulatePurchase(ledger, { amount, installments, startMonth }, today);
    if (lowestAfter.net >= amount / installments) return startMonth;
  }
  return "";
}

// The day of this month with the least money left, or null when this month's cash is not entered.
// To stay on the safe side, overdue expenses and expenses without a day leave today, and income
// that is late or has no day arrives on the last day.
function lowestCashDay(ledger, today) {
  const month = today.slice(0, 7);
  const cash = ledger.monthlyCashByMonth[month];
  if (cash == null) return null;
  const lastDay = `${month}-${String(daysInMonth(month)).padStart(2, "0")}`;
  const changes = new Map();
  const add = (date, amount) => changes.set(date, (changes.get(date) || 0) + amount);
  findOverdueExpenses(ledger, today).forEach(item => add(today, -item.amount));
  monthPayments(ledger, month).filter(item => !item.paid).forEach(item => {
    const isAhead = item.dueDate >= today;
    add(isAhead ? item.dueDate : item.isIncome ? lastDay : today, item.isIncome ? item.amount : -item.amount);
  });
  let balance = Number(cash);
  let lowest = { date: today, amount: balance };
  [...changes].sort(([a], [b]) => a.localeCompare(b)).forEach(([date, change]) => {
    balance += change;
    if (balance < lowest.amount - 0.005) lowest = { date, amount: balance };
  });
  return lowest;
}

// Installments left to pay in each of the coming months; overdue ones count in the first.
function upcomingInstallments(debts, today, count = 6) {
  const first = today.slice(0, 7);
  return Array.from({ length: count }, (_, index) => {
    const month = monthOffset(first, index);
    return {
      month,
      amount: sumAmounts(debts.flatMap(debt => debt.unpaid)
        .filter(payment => payment.month === month || (index === 0 && payment.month < month)))
    };
  });
}

// The card on which a purchase made today is paid the latest. Full cards are left out.
function bestCardToday(cards, transactions, today) {
  return cards.map(card => {
    const { used, openDueDate } = summarizeCard(card, transactions, today);
    return { card, dueDate: openDueDate, days: daysUntil(openDueDate, today), free: card.limit > 0 ? card.limit - used : Infinity };
  }).filter(({ free }) => free > 0).sort((a, b) => b.days - a.days)[0] || null;
}

// Months until the goal at the pace of the last six full months. Null when nothing was added.
function monthsToGoal(savings, missing, today) {
  const end = `${today.slice(0, 7)}-01`;
  const start = `${monthOffset(today.slice(0, 7), -6)}-01`;
  const recent = savings.filter(record => record.date < end && record.date >= start);
  if (!recent.length) return null;
  // Someone who began two months ago is measured over two months.
  const first = recent.reduce((date, record) => record.date < date ? record.date : date, end);
  const months = monthsBetween(first.slice(0, 7), end.slice(0, 7));
  const added = recent.reduce((total, record) =>
    total + (record.side === "sell" ? -1 : 1) * Number(record.quantity) * Number(record.unitPrice), 0) / months;
  return added > 0 ? { months: Math.max(1, Math.ceil(missing / added)), monthly: added } : null;
}

// The largest single payments of a month. Planned costs count only once they are marked paid.
function largestExpenses(ledger, month, count = 5) {
  return monthPayments(ledger, month).filter(item => !item.isIncome && (item.kind !== "plannedCosts" || item.paid))
    .sort((a, b) => b.amount - a.amount).slice(0, count);
}

// How much of a month's spending was already decided: regular costs and installments.
function expenseKinds(ledger, month) {
  const kinds = { regular: 0, installments: 0, other: 0 };
  largestExpenses(ledger, month, Infinity).forEach(({ kind, record, amount }) => {
    kinds[kind === "recurringCosts" ? "regular" : Number(record.installments) > 1 ? "installments" : "other"] += amount;
  });
  return kinds;
}

// Average everyday spending per weekday, Monday first, over the last 12 weeks or since the first record.
function weekdaySpending(transactions, today) {
  const start = new Date(Date.parse(today) - 83 * 86400000).toISOString().slice(0, 10);
  const recent = transactions.filter(item => isEverydayExpense(item) && item.date >= start && item.date <= today);
  const first = recent.reduce((date, item) => item.date < date ? item.date : date, today);
  const weeks = Math.ceil((daysUntil(today, first) + 1) / 7);
  const totals = Array(7).fill(0);
  recent.forEach(item => { totals[(new Date(item.date).getUTCDay() + 6) % 7] += Number(item.amount) || 0; });
  return { weeks, averages: totals.map(total => total / weeks) };
}

// Spending in one category over the last 12 months, this month included. "all" adds up everything.
function categoryTrend(ledger, categories, categoryId, today) {
  return Array.from({ length: 12 }, (_, index) => {
    const month = monthOffset(today.slice(0, 7), index - 11);
    const paid = { ...ledger, plannedCosts: ledger.plannedCosts.filter(cost => isCostRealizedForMonth(cost, month)) };
    const rows = summarizeCategories(paid, categories, month).filter(row => categoryId === "all" || row.id === categoryId);
    return { month, total: rows.reduce((total, row) => total + row.spent, 0) };
  });
}

// Equal monthly payment of a loan. "rate" is the monthly interest in percent, "tax" a share of it.
function loanPayment(amount, rate, months, tax = 0) {
  const monthly = rate / 100 * (1 + tax);
  return monthly > 0 ? amount * monthly / (1 - (1 + monthly) ** -months) : amount / months;
}

if (typeof module !== "undefined") {
  module.exports = {
    largestExpenses, expenseKinds, weekdaySpending, categoryTrend, loanPayment,
    earliestAffordableMonth, lowestCashDay, upcomingInstallments, bestCardToday, monthsToGoal,
    sumAmounts, sameText, daysInMonth, isEverydayExpense, everydaySpending, suggestExpectedSpending, spendingPace, findLimitRisks, findDuplicates, findUnusualExpenses, findEndingDebts
  };
}
