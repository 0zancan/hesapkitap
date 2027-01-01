// Observations about the records: spending pace, things worth a look, and breakdowns.
// Like finance.js, these functions are pure and use its helpers, which the browser loads as globals.
if (typeof module !== "undefined") Object.assign(globalThis, require("./finance"));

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
  return record.type !== "income" && !(Number(record.installments) > 1) && Boolean(record.date)
    && (Boolean(record.cardId) || !DEBT_CATEGORY_IDS.includes(record.categoryId));
}

// Everyday spending by its own date, next to the same days of last month.
function spendingPace(transactions, today) {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8));
  const previousMonth = monthOffset(month, -1);
  const weekday = (new Date(today).getUTCDay() + 6) % 7;
  const weekStart = new Date(Date.parse(today) - weekday * 86400000).toISOString().slice(0, 10);
  const everyday = transactions.filter(isEverydayExpense);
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
  transactions.filter(item => item.date >= since).forEach(item => {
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
if (typeof module !== "undefined") {
  module.exports = {
    isEverydayExpense, spendingPace, findLimitRisks, findDuplicates, findUnusualExpenses, findEndingDebts
  };
}
