// Shared by the site (loaded as a plain script) and the notifier (required as a
// module), so reminders always agree with what the app shows. Keep it free of DOM and Firebase.
// A ledger is { transactions, recurringCosts, plannedCosts, monthlyCashByMonth }.

// Recurring costs could not be marked paid before this month, so earlier months are not overdue.
const RECURRING_PAYMENT_TRACKING_START = "2027-01";

function localMonth(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function localDate(date = new Date()) {
  return `${localMonth(date)}-${String(date.getDate()).padStart(2, "0")}`;
}

function monthOffset(month, offset) {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(year, monthNumber - 1 + offset, 1);
  return localMonth(date);
}

function monthLabel(month, year = false) {
  const [yyyy, mm] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("tr-TR", {
    month: "short",
    ...(year ? { year: "2-digit" } : {})
  }).format(new Date(yyyy, mm - 1, 1));
}

function isValidMonth(month) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ""));
}

function monthsBetween(startMonth, month) {
  return (Number(month.slice(0, 4)) - Number(startMonth.slice(0, 4))) * 12
    + Number(month.slice(5, 7)) - Number(startMonth.slice(5, 7));
}

function recurringAmountAt(cost, month) {
  const change = (Array.isArray(cost.amountChanges) ? cost.amountChanges : [])
    .filter(item => item.month <= month)
    .sort((a, b) => a.month.localeCompare(b.month))
    .pop();
  return Number(change ? change.amount : cost.amount) || 0;
}

function recurringCostForMonth(cost, month) {
  if (!cost.startMonth || cost.startMonth > month) return 0;
  if (cost.endMonth && cost.endMonth < month) return 0;
  return recurringAmountAt(cost, month);
}

// Applies a new amount from the given month on; earlier months and later changes stay as they are.
function changeRecurringAmount(cost, startMonth, fromMonth, amount) {
  const changes = Array.isArray(cost.amountChanges) ? cost.amountChanges : [];
  if (fromMonth <= startMonth) {
    return { amount, amountChanges: changes.filter(item => item.month > startMonth) };
  }
  return {
    amount: Number(cost.amount) || 0,
    amountChanges: [...changes.filter(item => item.month !== fromMonth), { month: fromMonth, amount }]
      .sort((a, b) => a.month.localeCompare(b.month))
  };
}

// Due date of a record in a budget month, or "" when its payment day is unknown.
function dueDateForMonth(kind, record, month) {
  if (Number(record.payDay) >= 1) {
    const [year, monthNumber] = month.split("-").map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    return `${month}-${String(Math.min(Number(record.payDay), lastDay)).padStart(2, "0")}`;
  }
  const hasInstallments = record.type === "expense" && Number(record.installments) > 1;
  return kind === "transactions" && !hasInstallments ? record.date || "" : "";
}

function daysUntil(date, today) {
  return Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
}

// Unpaid expenses and pending income of this month, plus whatever falls due within the given days.
// Planned costs are left out because they may never happen.
function findUpcomingItems({ transactions, recurringCosts }, today, days = 30) {
  const currentMonth = today.slice(0, 7);
  const items = [];
  const lastMonth = new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 7);
  const months = Array.from({ length: monthsBetween(currentMonth, lastMonth) + 1 }, (_, index) => monthOffset(currentMonth, index));
  months.forEach(month => {
    const add = (kind, record, amount, realized) => {
      if (amount <= 0 || realized) return;
      const dueDate = dueDateForMonth(kind, record, month);
      if (dueDate ? daysUntil(dueDate, today) > days : month !== currentMonth) return;
      items.push({ kind, record, month, amount, dueDate, isIncome: record.type === "income" });
    };
    transactions.forEach(transaction => add(
      "transactions",
      transaction,
      transaction.type === "income"
        ? transactionBudgetMonth(transaction) === month ? Number(transaction.amount) || 0 : 0
        : transactionExpenseForMonth(transaction, month),
      isTransactionRealizedForMonth(transaction, month)
    ));
    recurringCosts.forEach(cost => add(
      "recurringCosts", cost, recurringCostForMonth(cost, month), isCostRealizedForMonth(cost, month)
    ));
  });
  return items.sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
}

// Unpaid expenses of past months. Planned costs are left out because they may never happen.
function findOverdueExpenses({ transactions, recurringCosts }, today) {
  const currentMonth = today.slice(0, 7);
  const overdue = [];
  transactions.forEach(transaction => {
    transactionInstallmentMonths(transaction).forEach(month => {
      if (month >= currentMonth || isTransactionRealizedForMonth(transaction, month)) return;
      overdue.push({
        kind: "transactions",
        record: transaction,
        month,
        amount: transactionExpenseForMonth(transaction, month)
      });
    });
  });
  recurringCosts.forEach(cost => {
    if (cost.type === "income" || !isValidMonth(cost.startMonth)) return;
    let month = cost.startMonth > RECURRING_PAYMENT_TRACKING_START
      ? cost.startMonth
      : RECURRING_PAYMENT_TRACKING_START;
    for (; month < currentMonth; month = monthOffset(month, 1)) {
      const amount = recurringCostForMonth(cost, month);
      if (amount > 0 && !isCostRealizedForMonth(cost, month)) {
        overdue.push({ kind: "recurringCosts", record: cost, month, amount });
      }
    }
  });
  return overdue.sort((a, b) => a.month.localeCompare(b.month));
}

function plannedCostForMonth(cost, month) {
  if (!isValidMonth(cost.startMonth)) return 0;
  const installmentCount = Math.max(1, Number(cost.installments) || 1);
  const installmentIndex = monthsBetween(cost.startMonth, month);
  if (installmentIndex < 0 || installmentIndex >= installmentCount) return 0;
  return (Number(cost.amount) || 0) / installmentCount;
}

function isCostRealizedForMonth(cost, month) {
  return Array.isArray(cost.realizedMonths) && cost.realizedMonths.includes(month);
}

// Entered cash is the money on hand now: it already includes received income and excludes
// paid expenses. It therefore replaces the carried balance, and the month's opening balance
// is derived from it. Months without entered cash start from the previous month's balance.
function calculateLedgerMonth(ledger, month, carriedBalance, today) {
  const { transactions, recurringCosts, plannedCosts, monthlyCashByMonth } = ledger;
  const result = {
    month,
    income: 0,
    realizedIncome: 0,
    expenses: 0,
    realizedExpenses: 0,
    transactionExpenses: 0,
    recurringExpenses: 0,
    plannedExpenses: 0,
    overdueExpenses: 0,
    // Kept apart from the recorded expenses, which it is not part of.
    expected: expectedSpendingForMonth(ledger, month, today)
  };
  const addExpense = (key, amount, realized) => {
    result[key] += amount;
    result.expenses += amount;
    if (realized) result.realizedExpenses += amount;
  };
  transactions.forEach(transaction => {
    if (transaction.type === "income") {
      if (transactionBudgetMonth(transaction) !== month) return;
      const amount = Number(transaction.amount) || 0;
      result.income += amount;
      if (transaction.realized === true) result.realizedIncome += amount;
      return;
    }
    addExpense(
      "transactionExpenses",
      transactionExpenseForMonth(transaction, month),
      isTransactionRealizedForMonth(transaction, month)
    );
  });
  recurringCosts.forEach(cost => {
    const amount = recurringCostForMonth(cost, month);
    const realized = isCostRealizedForMonth(cost, month);
    if (cost.type !== "income") {
      addExpense("recurringExpenses", amount, realized);
      return;
    }
    result.income += amount;
    if (realized) result.realizedIncome += amount;
  });
  plannedCosts.forEach(cost => addExpense(
    "plannedExpenses", plannedCostForMonth(cost, month), isCostRealizedForMonth(cost, month)
  ));
  const cash = monthlyCashByMonth[month];
  result.hasCash = cash != null;
  // Without entered cash, unpaid expenses were already deducted from the carried balance.
  if (result.hasCash) {
    findOverdueExpenses(ledger, today)
      .filter(item => item.month < month)
      .forEach(item => addExpense("overdueExpenses", item.amount, false));
  }
  result.opening = result.hasCash
    ? cash + result.realizedExpenses - result.realizedIncome
    : carriedBalance;
  // Round to kuruş so installment fractions do not accumulate; + 0 avoids "-0".
  result.net = Math.round((result.opening + result.income - result.expenses - result.expected) * 100) / 100 + 0;
  return result;
}

function calculateLedgerForecast(ledger, start, today) {
  const { monthlyCashByMonth } = ledger;
  // Carry on from the latest month with entered cash, so results do not depend on the start month.
  const firstMonth = Object.keys(monthlyCashByMonth)
    .filter(month => isValidMonth(month) && monthlyCashByMonth[month] != null && month <= start)
    .sort()
    .pop() || start;
  const lastMonth = monthOffset(start, 11);
  const forecast = [];
  let balance = 0;
  for (let month = firstMonth; month <= lastMonth; month = monthOffset(month, 1)) {
    const result = calculateLedgerMonth(ledger, month, balance, today);
    balance = result.net;
    if (month >= start) forecast.push(result);
  }
  return forecast;
}

function transactionExpenseForMonth(transaction, month) {
  const transactionMonth = transaction.budgetMonth || transaction.date?.slice(0, 7);
  if (!transactionMonth || transactionMonth > month) return 0;
  const installmentCount = Math.max(1, Number(transaction.installments) || 1);
  const installmentIndex = monthsBetween(transactionMonth, month);
  if (installmentIndex < 0 || installmentIndex >= installmentCount) return 0;
  return (Number(transaction.amount) || 0) / installmentCount;
}

function transactionInstallmentMonths(transaction) {
  if (transaction.type !== "expense") return [];
  const startMonth = transaction.budgetMonth || transaction.date?.slice(0, 7);
  if (!isValidMonth(startMonth)) return [];
  const installmentCount = Math.max(1, Number(transaction.installments) || 1);
  return Array.from({ length: installmentCount }, (_, index) => monthOffset(startMonth, index));
}

function realizedMonthsForTransaction(transaction) {
  if (Array.isArray(transaction.realizedMonths)) {
    return transaction.realizedMonths.filter(isValidMonth);
  }
  if (transaction.type === "expense" && transaction.realized === true) {
    return transactionInstallmentMonths(transaction).slice(0, 1);
  }
  return [];
}

function isTransactionRealizedForMonth(transaction, month) {
  if (transaction.type === "expense" && Number(transaction.installments) > 1) {
    return realizedMonthsForTransaction(transaction).includes(month);
  }
  return transaction.realized === true;
}

function isTransactionFullyRealized(transaction) {
  if (transaction.type === "expense" && Number(transaction.installments) > 1) {
    const months = transactionInstallmentMonths(transaction);
    return months.length > 0 && months.every(month => isTransactionRealizedForMonth(transaction, month));
  }
  return transaction.realized === true;
}

function transactionBudgetMonth(transaction) {
  return transaction.budgetMonth || transaction.date?.slice(0, 7) || "";
}

function dueLabel({ dueDate, month }, today) {
  if (!dueDate) return `${monthLabel(month, true)} · gün girilmemiş`;
  const days = daysUntil(dueDate, today);
  const date = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", timeZone: "UTC" })
    .format(new Date(dueDate));
  const distance = days === 0 ? "bugün"
    : days === 1 ? "yarın"
      : days > 1 ? `${days} gün kaldı` : `${-days} gün geçti`;
  return `${date} · ${distance}`;
}

// Used until the workspace saves its own list in settings/categories.
const DEFAULT_CATEGORIES = [
  { id: "ihtiyac-kredisi", name: "İhtiyaç Kredisi", limit: null },
  { id: "taksitli-nakit-avans", name: "Taksitli Nakit Avans", limit: null },
  { id: "ev-kredisi", name: "Ev Kredisi", limit: null },
  { id: "arac-kredisi", name: "Araç Kredisi", limit: null },
  { id: "kredi-karti", name: "Kredi Kartı", limit: null },
  { id: "elden-borc", name: "Elden Borç", limit: null }
];

// Everything still to be paid: unpaid transactions, and recurring costs that have an end month.
function remainingDebt(kind, record) {
  const months = kind === "transactions" ? transactionInstallmentMonths(record) : [];
  if (kind === "recurringCosts" && isValidMonth(record.startMonth) && isValidMonth(record.endMonth)) {
    let month = record.startMonth > RECURRING_PAYMENT_TRACKING_START
      ? record.startMonth
      : RECURRING_PAYMENT_TRACKING_START;
    for (; month <= record.endMonth; month = monthOffset(month, 1)) months.push(month);
  }
  return months.reduce((total, month) => {
    if (kind === "transactions") {
      return isTransactionRealizedForMonth(record, month) ? total : total + transactionExpenseForMonth(record, month);
    }
    return isCostRealizedForMonth(record, month) ? total : total + recurringCostForMonth(record, month);
  }, 0);
}

// One row per category plus a last row, with an empty id, for uncategorized expenses.
function summarizeCategories({ transactions, recurringCosts, plannedCosts }, categories, month) {
  const rows = [...categories, { id: "", name: "Kategorisiz", limit: null }]
    .map(category => ({ ...category, spent: 0, remaining: 0 }));
  const uncategorized = rows[rows.length - 1];
  const add = (kind, record, amount) => {
    if (record.type === "income") return;
    const row = rows.find(item => item.id === record.categoryId) || uncategorized;
    row.spent += amount;
    row.remaining += remainingDebt(kind, record);
  };
  transactions.forEach(item => add("transactions", item, transactionExpenseForMonth(item, month)));
  recurringCosts.forEach(item => add("recurringCosts", item, recurringCostForMonth(item, month)));
  plannedCosts.forEach(item => add("plannedCosts", item, plannedCostForMonth(item, month)));
  return rows;
}

// Debts are installments, recurring costs with an end month, and single payments in a debt category.
// Recurring costs in the user's own categories are commitments rather than debts.
const DEBT_CATEGORY_IDS = DEFAULT_CATEGORIES.map(category => category.id);

function isDebt(kind, record) {
  if (record.type === "income") return false;
  const inDebtCategory = DEBT_CATEGORY_IDS.includes(record.categoryId);
  if (kind === "transactions") return Number(record.installments) > 1 || Boolean(record.cardId) || inDebtCategory;
  return isValidMonth(record.endMonth) && (!record.categoryId || inDebtCategory);
}

function debtPayments(kind, record) {
  if (kind === "transactions") {
    return transactionInstallmentMonths(record).map(month => ({
      month,
      amount: transactionExpenseForMonth(record, month),
      paid: isTransactionRealizedForMonth(record, month)
    }));
  }
  const payments = [];
  for (let month = record.startMonth; isValidMonth(month) && month <= record.endMonth; month = monthOffset(month, 1)) {
    payments.push({
      month,
      amount: recurringCostForMonth(record, month),
      paid: month < RECURRING_PAYMENT_TRACKING_START || isCostRealizedForMonth(record, month)
    });
  }
  return payments;
}

// Debts with something left to pay, the one that ends first on top.
function listDebts({ transactions, recurringCosts }) {
  const sum = payments => payments.reduce((total, payment) => total + payment.amount, 0);
  return [
    ...transactions.map(record => ({ kind: "transactions", record })),
    ...recurringCosts.map(record => ({ kind: "recurringCosts", record }))
  ].filter(({ kind, record }) => isDebt(kind, record)).map(({ kind, record }) => {
    const payments = debtPayments(kind, record);
    const unpaid = payments.filter(payment => !payment.paid);
    return {
      kind,
      record,
      unpaid,
      total: sum(payments),
      remaining: sum(unpaid),
      count: payments.length,
      paidCount: payments.length - unpaid.length,
      next: unpaid[0],
      endMonth: unpaid.at(-1)?.month
    };
  }).filter(debt => debt.remaining > 0.005)
    .sort((a, b) => a.endMonth.localeCompare(b.endMonth) || b.remaining - a.remaining);
}

// Debt left at the end of each month if every payment is made on time, overdue ones this month.
function debtPayoff(debts, today) {
  const currentMonth = today.slice(0, 7);
  const lastMonth = debts.reduce((last, debt) => debt.endMonth > last ? debt.endMonth : last, currentMonth);
  const points = [];
  for (let month = currentMonth; month <= lastMonth; month = monthOffset(month, 1)) {
    points.push({
      month,
      remaining: debts.reduce((total, debt) => total + debt.unpaid
        .filter(payment => payment.month > month)
        .reduce((sum, payment) => sum + payment.amount, 0), 0)
    });
  }
  return points;
}

// Paying "extra" on top of the installments every month, always off the payments furthest away.
// Returns the last month with debt left to pay.
function debtEndWithExtra(debts, extra, today) {
  const payoff = debtPayoff(debts, today);
  return payoff.find(({ remaining }, index) => remaining - extra * (index + 1) <= 0.005)?.month || payoff.at(-1).month;
}

// Smallest extra monthly payment that ends the debts in the given month.
function extraForDebtEnd(debts, endMonth, today) {
  const payoff = debtPayoff(debts, today);
  const index = payoff.findIndex(({ month }) => month === endMonth);
  return index < 0 ? 0 : payoff[index].remaining / (index + 1);
}

// Money on hand today, or null when no cash was ever entered.
function currentCash(ledger, today) {
  const month = today.slice(0, 7);
  const entered = Object.entries(ledger.monthlyCashByMonth).some(([key, cash]) => key <= month && cash != null);
  if (!entered) return null;
  const current = calculateLedgerForecast(ledger, month, today)[0];
  return current.opening + current.realizedIncome - current.realizedExpenses;
}

function calculateNetWorth(ledger, savingsValue, today) {
  const cash = currentCash(ledger, today);
  const debt = listDebts(ledger).reduce((total, item) => total + item.remaining, 0);
  return { cash, savings: savingsValue, debt, net: (cash || 0) + savingsValue - debt };
}

function netWorthHistoryId(year) {
  return `netWorth-${year}`;
}

// Cards are { id, name, limit, statementDay, dueDay }. A purchase after the statement day goes to
// the next statement, and a statement is paid on the first due day after it.
function cardStatementMonth(card, date) {
  const month = date.slice(0, 7);
  return Number(date.slice(8)) > card.statementDay ? monthOffset(month, 1) : month;
}

function cardDueMonth(card, date) {
  const statementMonth = cardStatementMonth(card, date);
  return card.dueDay > card.statementDay ? statementMonth : monthOffset(statementMonth, 1);
}

// The day the statement due in this month is closed.
function statementCloseDate(card, dueMonth) {
  const month = card.dueDay > card.statementDay ? dueMonth : monthOffset(dueMonth, -1);
  return dueDateForMonth("transactions", { payDay: card.statementDay }, month);
}

// What the owner expects to spend a month besides installments and regular expenses, from
// settings/cash: { amount, cards }, where no cards means it is paid at once. Null when not used.
function readExpectedSpending(settings, cards, transactions) {
  const amount = Number(settings?.expected) || 0;
  if (!(amount > 0) || settings.expectedOff === true) return null;
  const tracked = cards.filter(card => transactions.some(item => item.cardBalance === "statement" && item.cardId === card.id));
  return { amount, cards: settings.expectedPay === "cash" ? [] : tracked.length ? tracked : cards };
}

// The part of a month's expected spending that is not in the records yet. Later months take all of
// it. The period that runs now takes the days after the last known amount, so every update
// replaces a piece of the estimate; a closed statement does too until its final amount is entered.
function expectedSpendingForMonth({ expectedSpending, transactions }, month, today) {
  if (!expectedSpending) return 0;
  const { amount, cards } = expectedSpending;
  const thisMonth = today.slice(0, 7);
  if (!cards.length) {
    if (month !== thisMonth) return month > thisMonth ? amount : 0;
    const lastDay = Number(dueDateForMonth("transactions", { payDay: 31 }, month).slice(8));
    return amount * (lastDay - Number(today.slice(8))) / lastDay;
  }
  return cards.reduce((total, card) => {
    const openMonth = cardDueMonth(card, today);
    if (month > openMonth) return total + amount / cards.length;
    if (month < monthOffset(openMonth, -1)) return total;
    const items = transactions.filter(item => item.type === "expense" && item.cardId === card.id && transactionBudgetMonth(item) === month);
    const statement = items.find(item => item.cardBalance === "statement");
    if (month < openMonth && (!statement || statement.isFinal || statement.realized === true
      || dueDateForMonth("transactions", { payDay: card.dueDay }, month) < today)) return total;
    const start = statementCloseDate(card, monthOffset(month, -1));
    const end = statementCloseDate(card, month);
    const lastUpdate = (statement?.balanceUpdates || []).reduce((last, item) => item.date > last ? item.date : last, "");
    // Without updates, purchases recorded one by one are known up to today.
    const known = lastUpdate || (items.some(item => !item.cardBalance && !(Number(item.installments) > 1)) ? today : start);
    const left = Math.min(1, Math.max(0, daysUntil(end, known) / daysUntil(end, start)));
    return total + amount / cards.length * left;
  }, 0);
}

// Unpaid card payments as { kind, record, month, amount }.
function cardPayments(card, transactions) {
  return transactions.filter(item => item.type === "expense" && item.cardId === card.id)
    .flatMap(record => debtPayments("transactions", record)
      .filter(payment => !payment.paid)
      .map(({ month, amount }) => ({ kind: "transactions", record, month, amount })))
    .sort((a, b) => a.month.localeCompare(b.month));
}

function summarizeCard(card, transactions, today) {
  const openMonth = cardDueMonth(card, today);
  const payments = cardPayments(card, transactions);
  const sum = items => items.reduce((total, item) => total + item.amount, 0);
  const due = payments.filter(item => item.month < openMonth);
  const dueDate = month => dueDateForMonth("transactions", { payDay: card.dueDay }, month);
  return {
    used: sum(payments),
    due,
    dueAmount: sum(due),
    dueDate: due.length ? dueDate(due[0].month) : "",
    openAmount: sum(payments.filter(item => item.month === openMonth)),
    openDueDate: dueDate(openMonth),
    statementDate: dueDateForMonth("transactions", { payDay: card.statementDay }, cardStatementMonth(card, today))
  };
}

// Shows everything paid with one card in one month as a single statement.
function groupCardPayments(items, cards = []) {
  const groups = new Map();
  return items.reduce((result, item) => {
    const card = item.kind === "transactions" && cards.find(({ id }) => id === item.record.cardId);
    if (!card) return [...result, item];
    const key = `${card.id}:${item.month}`;
    if (groups.has(key)) {
      groups.get(key).amount += item.amount;
      return result;
    }
    const group = { ...item, kind: "cards", record: { id: card.id, type: "expense", description: `${card.name} ekstresi` } };
    groups.set(key, group);
    return [...result, group];
  }, []);
}

// What a purchase does to the next 12 months. Returns the months before and after it.
function simulatePurchase(ledger, { amount, installments, startMonth }, today) {
  const month = today.slice(0, 7);
  const before = calculateLedgerForecast(ledger, month, today);
  const after = calculateLedgerForecast({
    ...ledger,
    plannedCosts: [...ledger.plannedCosts, { amount, installments, startMonth }]
  }, month, today);
  const lowest = months => months.reduce((low, item) => item.net < low.net ? item : low);
  return {
    before,
    after,
    lowestBefore: lowest(before),
    lowestAfter: lowest(after),
    // Months that turn negative only because of this purchase.
    newNegative: after.filter((item, index) => item.net < 0 && before[index].net >= 0)
  };
}

// Every income and expense of a month with its day, paid or not. Planned costs have no day.
function monthPayments({ transactions, recurringCosts, plannedCosts }, month) {
  const items = [];
  const add = (kind, record, amount, paid) => {
    if (!(amount > 0)) return;
    const dueDate = dueDateForMonth(kind, record, month);
    items.push({
      kind, record, month, amount, paid, isIncome: record.type === "income",
      // A single payment may be budgeted for another month than its date.
      dueDate: dueDate.startsWith(month) ? dueDate : ""
    });
  };
  transactions.forEach(item => add(
    "transactions", item,
    item.type === "income"
      ? transactionBudgetMonth(item) === month ? Number(item.amount) || 0 : 0
      : transactionExpenseForMonth(item, month),
    isTransactionRealizedForMonth(item, month)
  ));
  recurringCosts.forEach(cost => add("recurringCosts", cost, recurringCostForMonth(cost, month), isCostRealizedForMonth(cost, month)));
  plannedCosts.forEach(cost => add("plannedCosts", cost, plannedCostForMonth(cost, month), isCostRealizedForMonth(cost, month)));
  return items;
}

function longMonthLabel(month) {
  return new Intl.DateTimeFormat("tr-TR", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${month}-01`));
}

// Income, expenses, and purchases of savings in one month, next to the month before it.
// Planned costs count only once they are marked paid.
function buildMonthlyReport(ledger, categories, savings, month) {
  const previousMonth = monthOffset(month, -1);
  const summarize = reportMonth => {
    const spentLedger = {
      ...ledger,
      plannedCosts: ledger.plannedCosts.filter(cost => isCostRealizedForMonth(cost, reportMonth))
    };
    const rows = summarizeCategories(spentLedger, categories, reportMonth);
    const income = ledger.transactions
      .filter(item => item.type === "income" && transactionBudgetMonth(item) === reportMonth)
      .reduce((total, item) => total + (Number(item.amount) || 0), 0)
      + ledger.recurringCosts.filter(cost => cost.type === "income")
        .reduce((total, cost) => total + recurringCostForMonth(cost, reportMonth), 0);
    const expenses = rows.reduce((total, row) => total + row.spent, 0);
    const saved = savings.filter(record => record.date.startsWith(reportMonth)).reduce((total, record) => {
      const amount = Number(record.quantity) * Number(record.unitPrice);
      const fee = Number(record.fee) || 0;
      return total + (record.side === "sell" ? fee - amount : amount + fee);
    }, 0);
    const cash = cashInsteadOfIncome(ledger, reportMonth, income);
    return { rows, income, expenses, left: income - expenses, saved, cash, shownIncome: cash || income, shownLeft: (cash || income) - expenses };
  };
  const current = summarize(month);
  const previous = summarize(previousMonth);
  const { rows, ...totals } = current;
  const { rows: previousRows, ...previousTotals } = previous;
  return {
    month,
    previousMonth,
    ...totals,
    previous: previousTotals,
    isEmpty: !totals.income && !totals.expenses && !totals.saved,
    categories: rows.map((row, index) => ({
      id: row.id,
      name: row.name,
      spent: row.spent,
      previous: previousRows[index].spent,
      change: row.spent - previousRows[index].spent
    })).filter(row => row.spent || row.previous).sort((a, b) => b.spent - a.spent)
  };
}

// Someone may only enter the cash on hand and no income. That money then stands in for the income
// of the month, plus what was already paid out of it. 0 when income is recorded or cash is not.
function cashInsteadOfIncome(ledger, month, income) {
  if (income > 0 || ledger.monthlyCashByMonth?.[month] == null) return 0;
  return Math.max(0, calculateLedgerMonth(ledger, month, 0, `${month}-01`).opening);
}

// "%20 arttı", "₺500 yeni" or "değişmedi".
function describeChange(value, previous, format) {
  const change = value - previous;
  if (Math.abs(change) < 0.5) return "değişmedi";
  if (previous <= 0) return `${format(change)} yeni`;
  if (value >= previous * 3) return `${Math.round(value / previous)} katına çıktı`;
  return `%${Math.max(1, Math.round(Math.abs(change) / previous * 100))} ${change > 0 ? "arttı" : "azaldı"}`;
}

if (typeof module !== "undefined") {
  module.exports = {
    DEFAULT_CATEGORIES,
    DEBT_CATEGORY_IDS,
    buildMonthlyReport,
    cashInsteadOfIncome,
    cardDueMonth,
    cardPayments,
    groupCardPayments,
    summarizeCard,
    simulatePurchase,
    monthPayments,
    describeChange,
    longMonthLabel,
    monthOffset,
    listDebts,
    debtPayoff,
    debtEndWithExtra,
    extraForDebtEnd,
    currentCash,
    calculateNetWorth,
    netWorthHistoryId,
    remainingDebt,
    summarizeCategories,
    localMonth,
    localDate,
    monthOffset,
    monthLabel,
    isValidMonth,
    monthsBetween,
    recurringAmountAt,
    recurringCostForMonth,
    changeRecurringAmount,
    dueDateForMonth,
    daysUntil,
    findUpcomingItems,
    findOverdueExpenses,
    plannedCostForMonth,
    isCostRealizedForMonth,
    calculateLedgerMonth,
    calculateLedgerForecast,
    statementCloseDate,
    readExpectedSpending,
    expectedSpendingForMonth,
    transactionExpenseForMonth,
    transactionInstallmentMonths,
    realizedMonthsForTransaction,
    isTransactionRealizedForMonth,
    isTransactionFullyRealized,
    transactionBudgetMonth,
    dueLabel
  };
}
