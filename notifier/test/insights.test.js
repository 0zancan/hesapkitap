const test = require("node:test");
const assert = require("node:assert/strict");
const {
  findDuplicates, findEndingDebts, findLimitRisks, findUnusualExpenses, isEverydayExpense, spendingPace
} = require("../insights");
const { findUpcomingItems } = require("../finance");

const expense = (date, amount, description = "Market", extra = {}) => ({
  id: `${date}-${amount}-${description}`, type: "expense", date, budgetMonth: date.slice(0, 7), amount, description, ...extra
});

test("everyday spending leaves out income, installments, and debts", () => {
  assert.equal(isEverydayExpense(expense("2027-03-01", 5)), true);
  assert.equal(isEverydayExpense(expense("2027-03-01", 5, "Market", { categoryId: "kredi-karti", cardId: "c" })), true);
  assert.equal(isEverydayExpense(expense("2027-03-01", 5, "Borç", { categoryId: "elden-borc" })), false);
  assert.equal(isEverydayExpense(expense("2027-03-01", 5, "Telefon", { installments: 3 })), false);
  assert.equal(isEverydayExpense({ ...expense("2027-03-01", 5), type: "income" }), false);
});

test("spending pace compares the same days of two months", () => {
  // 10 March 2027 is a Wednesday.
  const pace = spendingPace([
    expense("2027-03-10", 10), expense("2027-03-08", 20), expense("2027-03-07", 70),
    expense("2027-03-11", 1000), expense("2027-02-10", 40), expense("2027-02-11", 60)
  ], "2027-03-10");
  assert.deepEqual(pace, { today: 10, week: 30, month: 100, previousToDate: 40, previousTotal: 100, projected: 310 });
  assert.equal(spendingPace([expense("2027-03-02", 10)], "2027-03-03").projected, null);
  // The last day of a month covers the whole of a shorter month before it.
  assert.equal(spendingPace([expense("2027-02-28", 5)], "2027-03-31").previousToDate, 5);
});

test("limit risks keep fixed payments apart from the daily pace", () => {
  const categories = [{ id: "m", name: "Market", limit: 1000 }, { id: "k", name: "Kira", limit: 500 }];
  const ledger = {
    transactions: [expense("2027-03-02", 300, "A", { categoryId: "m" }), expense("2027-03-09", 100, "B", { categoryId: "m" })],
    recurringCosts: [{ id: "r", type: "expense", amount: 500, startMonth: "2027-01", categoryId: "k" }], plannedCosts: []
  };
  const [risk, ...rest] = findLimitRisks(ledger, categories, "2027-03-10");
  assert.equal(rest.length, 0);
  assert.equal(risk.id, "m");
  assert.equal(risk.projected, 1240);
  assert.equal(findLimitRisks(ledger, categories, "2027-03-04").length, 0);
});

test("duplicates and unusual amounts", () => {
  const items = [expense("2027-03-09", 50), { ...expense("2027-03-09", 50, " market "), id: "x" }, expense("2027-03-08", 50)];
  assert.deepEqual(findDuplicates(items, "2027-03-10").map(group => group.length), [2]);
  const history = [expense("2027-01-01", 100), expense("2027-01-10", 100), expense("2027-02-01", 100)];
  const unusual = findUnusualExpenses([...history, expense("2027-03-05", 250), expense("2027-03-06", 150)], "2027-03-10");
  assert.deepEqual(unusual.map(item => [item.record.amount, item.usual]), [[250, 100]]);
  assert.equal(findUnusualExpenses([...history.slice(1), expense("2027-03-05", 250)], "2027-03-10").length, 0);
});

test("installments about to end, and upcoming items further ahead", () => {
  const ledger = {
    transactions: [
      expense("2027-02-01", 300, "Ayakkabı", { installments: 3, realizedMonths: ["2027-02"] }),
      expense("2027-02-01", 1200, "Telefon", { installments: 12, payDay: 5 })
    ], recurringCosts: [], plannedCosts: []
  };
  assert.deepEqual(findEndingDebts(ledger, "2027-03-10").map(debt => [debt.record.description, debt.endMonth, debt.amount]), [["Ayakkabı", "2027-04", 100]]);
  const phone = days => findUpcomingItems(ledger, "2027-03-10", days).filter(item => item.record.description === "Telefon").map(item => item.month);
  assert.deepEqual(phone(7), ["2027-03"]);
  assert.deepEqual(phone(30), ["2027-03", "2027-04"]);
  assert.deepEqual(phone(90), ["2027-03", "2027-04", "2027-05", "2027-06"]);
  // 30 days from the end of January reach into March.
  const march = { transactions: [expense("2027-03-01", 5)], recurringCosts: [], plannedCosts: [] };
  assert.equal(findUpcomingItems(march, "2027-01-31").length, 1);
});

const {
  bestCardToday, earliestAffordableMonth, lowestCashDay, monthsToGoal, upcomingInstallments
} = require("../insights");
const { listDebts } = require("../finance");

test("the tightest day of the month", () => {
  const ledger = {
    monthlyCashByMonth: { "2027-03": 1000 }, plannedCosts: [],
    transactions: [
      expense("2027-03-20", 300, "Fatura"), expense("2027-03-05", 100, "Gecikmiş"),
      { ...expense("2027-03-25", 5000, "Maaş"), type: "income" }, expense("2027-03-28", 50, "Son")
    ],
    recurringCosts: [{ id: "r", type: "expense", amount: 200, startMonth: "2027-03" }]
  };
  // 1000 − 100 late − 200 without a day, then the bill.
  assert.deepEqual(lowestCashDay(ledger, "2027-03-10"), { date: "2027-03-20", amount: 400 });
  assert.equal(lowestCashDay({ ...ledger, monthlyCashByMonth: {} }, "2027-03-10"), null);
});

test("the first month a purchase fits", () => {
  const ledger = {
    monthlyCashByMonth: { "2027-03": 0 }, plannedCosts: [], transactions: [],
    recurringCosts: [{ id: "m", type: "income", amount: 1000, startMonth: "2027-04" }]
  };
  assert.equal(earliestAffordableMonth(ledger, { amount: 1500, installments: 1 }, "2027-03-10"), "");
  const rich = { ...ledger, monthlyCashByMonth: { "2027-03": 1500 } };
  assert.equal(earliestAffordableMonth(rich, { amount: 1000, installments: 1 }, "2027-03-10"), "2027-04");
  assert.equal(earliestAffordableMonth(rich, { amount: 500, installments: 1 }, "2027-03-10"), "2027-03");
});

test("coming installments, the best card, and the savings pace", () => {
  const debts = listDebts({ transactions: [expense("2027-02-01", 300, "A", { installments: 3 })], recurringCosts: [] });
  assert.deepEqual(upcomingInstallments(debts, "2027-03-10", 3).map(item => item.amount), [200, 100, 0]);
  const cards = [
    { id: "a", name: "A", limit: 1000, statementDay: 20, dueDay: 30 },
    { id: "b", name: "B", limit: null, statementDay: 8, dueDay: 18 }
  ];
  assert.deepEqual([bestCardToday(cards, [], "2027-03-10")].map(({ card, dueDate, days }) => [card.id, dueDate, days]), [["b", "2027-04-18", 39]]);
  const full = [expense("2027-03-09", 1000, "X", { cardId: "a" })];
  assert.equal(bestCardToday([cards[0]], full, "2027-03-10"), null);
  const buy = (date, unitPrice, side = "buy") => ({ date, quantity: 1, unitPrice, side });
  assert.deepEqual(monthsToGoal([buy("2027-01-05", 300), buy("2027-02-05", 100, "sell"), buy("2027-03-02", 9999)], 350, "2027-03-10"), { months: 4, monthly: 100 });
  assert.equal(monthsToGoal([buy("2027-03-02", 5)], 10, "2027-03-10"), null);
});

const { categoryTrend, expenseKinds, largestExpenses, loanPayment, weekdaySpending } = require("../insights");

test("report helpers", () => {
  const ledger = {
    transactions: [expense("2027-03-02", 50, "Market", { categoryId: "m" }), expense("2027-02-02", 300, "Telefon", { installments: 3 })],
    recurringCosts: [{ id: "r", type: "expense", amount: 200, startMonth: "2027-03", description: "Kira" }],
    plannedCosts: [{ id: "p", amount: 999, installments: 1, startMonth: "2027-03", description: "Plan" }]
  };
  assert.deepEqual(largestExpenses(ledger, "2027-03", 2).map(item => item.record.description), ["Kira", "Telefon"]);
  assert.deepEqual(expenseKinds(ledger, "2027-03"), { regular: 200, installments: 100, other: 50 });
  const trend = id => categoryTrend(ledger, [{ id: "m", name: "Market" }], id, "2027-03-10").slice(-2).map(item => item.total);
  assert.deepEqual(trend("all"), [100, 350]);
  assert.deepEqual(trend("m"), [0, 50]);
});

test("weekday averages", () => {
  // Two Mondays and a Wednesday within ten days.
  const { weeks, averages } = weekdaySpending([expense("2027-03-01", 10), expense("2027-03-08", 30), expense("2027-03-10", 4)], "2027-03-10");
  assert.equal(weeks, 2);
  assert.deepEqual(averages, [20, 0, 2, 0, 0, 0, 0]);
});

test("loan payment", () => {
  assert.equal(loanPayment(1200, 0, 12), 100);
  // 100,000 at 1% a month over 12 months.
  assert.equal(loanPayment(100000, 1, 12).toFixed(2), "8884.88");
  assert.equal(loanPayment(100000, 1, 12, 0.3).toFixed(2), loanPayment(100000, 1.3, 12).toFixed(2));
});
