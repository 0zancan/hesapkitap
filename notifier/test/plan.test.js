const assert = require("node:assert/strict");
const test = require("node:test");
const { monthPayments, simulatePurchase } = require("../finance");

const ledger = {
  transactions: [
    { id: "late", type: "expense", date: "2027-02-27", budgetMonth: "2027-03", amount: 50 },
    { id: "phone", type: "expense", date: "2027-03-01", budgetMonth: "2027-03", amount: 300, installments: 3, payDay: 31, realizedMonths: ["2027-03"] }
  ],
  recurringCosts: [
    { id: "salary", type: "income", amount: 1000, startMonth: "2027-01", payDay: 1 },
    { id: "rent", type: "expense", amount: 900, startMonth: "2027-01" }
  ],
  plannedCosts: [{ id: "trip", amount: 200, installments: 1, startMonth: "2027-04" }],
  monthlyCashByMonth: { "2027-03": 100 }
};

test("a purchase is shown with its effect on the next months", () => {
  const result = simulatePurchase(ledger, { amount: 300, installments: 3, startMonth: "2027-04" }, "2027-03-10");
  assert.deepEqual(result.before.slice(0, 4).map(item => item.net), [-1650, -1850, -1850, -1750]);
  const rich = { ...ledger, monthlyCashByMonth: { "2027-03": 2000 } };
  const ok = simulatePurchase(rich, { amount: 300, installments: 3, startMonth: "2027-04" }, "2027-03-10");
  assert.deepEqual([ok.lowestBefore.net, ok.lowestAfter.net, ok.newNegative.map(item => item.month)], [50, -150, ["2027-04", "2027-05", "2027-06", "2027-07"]]);
});

test("calendar lists paid and unpaid items of a month", () => {
  const list = month => monthPayments(ledger, month).map(item => [item.record.id, item.dueDate, item.amount, item.paid]);
  assert.deepEqual(list("2027-03"), [
    ["late", "", 50, false], ["phone", "2027-03-31", 100, true], ["salary", "2027-03-01", 1000, false], ["rent", "", 900, false]
  ]);
  assert.deepEqual(list("2027-04"), [
    ["phone", "2027-04-30", 100, false], ["salary", "2027-04-01", 1000, false], ["rent", "", 900, false], ["trip", "", 200, false]
  ]);
});
