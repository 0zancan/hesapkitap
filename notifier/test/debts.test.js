const assert = require("node:assert/strict");
const test = require("node:test");
const { calculateNetWorth, currentCash, debtEndWithExtra, debtPayoff, extraForDebtEnd, listDebts } = require("../finance");

const ledger = {
  transactions: [
    { id: "phone", type: "expense", amount: 12000, installments: 12, budgetMonth: "2027-01", realizedMonths: ["2027-01", "2027-02"], categoryId: "own" },
    { id: "market", type: "expense", amount: 500, budgetMonth: "2027-03", categoryId: "own" },
    { id: "friend", type: "expense", amount: 3000, budgetMonth: "2027-05", categoryId: "elden-borc" },
    { id: "paid", type: "expense", amount: 3000, budgetMonth: "2027-02", categoryId: "elden-borc", realized: true },
    { id: "salary", type: "income", amount: 50000, budgetMonth: "2027-03" }
  ],
  recurringCosts: [
    { id: "house", type: "expense", amount: 10000, startMonth: "2026-06", endMonth: "2027-06", categoryId: "ev-kredisi", realizedMonths: ["2027-01", "2027-02"] },
    { id: "internet", type: "expense", amount: 400, startMonth: "2027-01", endMonth: "2027-12", categoryId: "own" },
    { id: "endless", type: "expense", amount: 100, startMonth: "2027-01", categoryId: "kredi-karti" }
  ],
  plannedCosts: [],
  monthlyCashByMonth: { "2027-03": 40000 }
};

test("debts list what is unpaid, the earliest end first", () => {
  const debts = listDebts(ledger);
  assert.deepEqual(debts.map(debt => [debt.record.id, debt.remaining, debt.paidCount, debt.count, debt.endMonth]), [
    ["friend", 3000, 0, 1, "2027-05"],
    ["house", 40000, 9, 13, "2027-06"],
    ["phone", 10000, 2, 12, "2027-12"]
  ]);
});

test("payoff reaches zero in the last month", () => {
  const payoff = debtPayoff(listDebts(ledger), "2027-03-10");
  assert.equal(payoff.length, 10);
  assert.deepEqual(payoff[0], { month: "2027-03", remaining: 53000 - 11000 });
  assert.deepEqual(payoff.at(-1), { month: "2027-12", remaining: 0 });
});

test("net worth uses cash on hand and is usable without entered cash", () => {
  assert.equal(currentCash(ledger, "2027-03-10"), 40000);
  assert.deepEqual(calculateNetWorth(ledger, 20000, "2027-03-10"), { cash: 40000, savings: 20000, debt: 53000, net: 7000 });
  const noCash = calculateNetWorth({ ...ledger, monthlyCashByMonth: {} }, 0, "2027-03-10");
  assert.deepEqual([noCash.cash, noCash.net], [null, -53000]);
});

test("extra payments end the debt earlier", () => {
  const debts = listDebts(ledger);
  const today = "2027-03-10";
  assert.equal(debtEndWithExtra(debts, 0, today), "2027-12");
  const extra = extraForDebtEnd(debts, "2027-06", today);
  assert.equal(extra, 1500);
  assert.equal(debtEndWithExtra(debts, extra, today), "2027-06");
  assert.equal(debtEndWithExtra(debts, extra - 1, today), "2027-07");
  assert.equal(debtEndWithExtra(debts, 100000, today), "2027-03");
});
