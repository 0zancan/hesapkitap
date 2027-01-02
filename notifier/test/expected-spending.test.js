const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateLedgerForecast, expectedSpendingForMonth, readExpectedSpending } = require("../finance");
const { suggestExpectedSpending } = require("../insights");

// Closed on the 20th, paid on the 1st of the next month.
const card = { id: "k", name: "Wings", statementDay: 20, dueDay: 1 };
const statement = (month, amount, data = {}) => ({
  id: month, type: "expense", date: "2027-03-01", budgetMonth: month, amount, cardId: "k", cardBalance: "statement", payDay: 1, ...data
});
const ledger = (transactions, settings = { expected: 30000 }, cards = [card]) => ({
  transactions, recurringCosts: [], plannedCosts: [], monthlyCashByMonth: { "2027-03": 100000 },
  expectedSpending: readExpectedSpending(settings, cards, transactions)
});

test("expected spending is added to later months, on top of known installments", () => {
  const data = ledger([statement("2027-04", 50000, { balanceUpdates: [{ date: "2027-03-20", amount: 50000 }] }), statement("2027-05", 20000)]);
  const [march, april, may, june] = calculateLedgerForecast(data, "2027-03", "2027-03-20");
  assert.deepEqual([march, april, may, june].map(item => item.expected), [0, 0, 30000, 30000]);
  assert.deepEqual([april.expenses, may.expenses], [50000, 20000]);
  assert.deepEqual([march, april, may, june].map(item => item.net), [100000, 50000, 0, -30000]);
});

test("every update of the running period replaces a part of the estimate", () => {
  const at = (date, today) => expectedSpendingForMonth(ledger([statement("2027-04", 1, { balanceUpdates: [{ date, amount: 1 }] })]), "2027-04", today);
  // The period has 28 days, from 20 February to 20 March.
  assert.equal(at("2027-03-06", "2027-03-06"), 15000);
  assert.equal(at("2027-03-13", "2027-03-13"), 7500);
  // Days without an update are still unknown, also just after the statement day.
  assert.equal(at("2027-03-13", "2027-03-18"), 7500);
  assert.equal(at("2027-03-13", "2027-03-22"), 7500);
  const final = ledger([statement("2027-04", 1, { isFinal: true, balanceUpdates: [{ date: "2027-03-13", amount: 1 }] })]);
  assert.equal(expectedSpendingForMonth(final, "2027-04", "2027-03-22"), 0);
  assert.equal(expectedSpendingForMonth(final, "2027-05", "2027-03-22"), 30000);
});

test("cash spending follows the calendar month, and several cards share the amount", () => {
  const cash = ledger([], { expected: 31000, expectedPay: "cash" });
  assert.deepEqual(["2027-02", "2027-03", "2027-04"].map(month => expectedSpendingForMonth(cash, month, "2027-03-21")), [0, 10000, 31000]);
  const two = ledger([], { expected: 30000 }, [card, { ...card, id: "b" }]);
  assert.equal(expectedSpendingForMonth(two, "2027-06", "2027-03-21"), 30000);
});

test("it can be left out, and is suggested from the records", () => {
  assert.equal(readExpectedSpending({ expected: 5000, expectedOff: true }, [], []), null);
  assert.equal(readExpectedSpending({}, [], []), null);
  const daily = Array.from({ length: 20 }, (_, day) => ({ type: "expense", date: `2027-03-${String(day + 1).padStart(2, "0")}`, amount: 1000 }));
  assert.equal(suggestExpectedSpending(daily, "2027-03-20"), 30400);
  assert.equal(suggestExpectedSpending(daily.slice(0, 5), "2027-03-05"), null);
});
