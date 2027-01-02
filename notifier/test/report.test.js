const assert = require("node:assert/strict");
const test = require("node:test");
const { buildMonthlyReport, describeChange } = require("../finance");
const { buildReportNotification } = require("../notifications");

const categories = [{ id: "card", name: "Kredi Kartı" }, { id: "fun", name: "Eğlence" }];
const ledger = {
  transactions: [
    { type: "expense", amount: 1000, budgetMonth: "2027-01", categoryId: "card" },
    { type: "expense", amount: 1200, budgetMonth: "2027-02", categoryId: "card" },
    { type: "expense", amount: 300, budgetMonth: "2027-02" }
  ],
  recurringCosts: [{ type: "income", amount: 5000, startMonth: "2027-01" }],
  plannedCosts: [
    { amount: 100, startMonth: "2027-02", categoryId: "fun", realizedMonths: ["2027-02"] },
    { amount: 999, startMonth: "2027-02", categoryId: "fun" }
  ],
  monthlyCashByMonth: {}
};
const savings = [
  { side: "buy", date: "2027-02-03", quantity: 2, unitPrice: 500, fee: 10 },
  { side: "sell", date: "2027-02-04", quantity: 1, unitPrice: 400 },
  { side: "buy", date: "2027-01-03", quantity: 1, unitPrice: 1 }
];

test("report compares a month with the one before it", () => {
  const report = buildMonthlyReport(ledger, categories, savings, "2027-02");
  assert.deepEqual([report.income, report.expenses, report.left, report.saved], [5000, 1600, 3400, 610]);
  assert.deepEqual([report.previous.income, report.previous.expenses, report.previous.left, report.previous.saved], [5000, 1000, 4000, 1]);
  assert.deepEqual(report.categories.map(row => [row.name, row.spent, row.previous]), [
    ["Kredi Kartı", 1200, 1000], ["Kategorisiz", 300, 0], ["Eğlence", 100, 0]
  ]);
  const format = value => `${value} TL`;
  assert.deepEqual(
    [describeChange(5, 5, format), describeChange(5, 0, format), describeChange(5, 10, format), describeChange(1001, 1000, format)],
    ["değişmedi", "5 TL yeni", "%50 azaldı", "%1 arttı"]
  );
});

test("report is sent once, in the first week", () => {
  const build = (lastReport, today) => buildReportNotification(ledger, categories, savings, lastReport, today);
  const report = build("2027-01", "2027-03-01");
  assert.equal(report.title, "Şubat 2027 raporu");
  assert.equal(report.body, "Gelir ₺5.000, gider ₺1.600, artan ₺3.400\nToplam gider önceki aya göre %60 arttı.\nKredi Kartı %20 arttı.\nBirikime ₺610 ekledin.");
  assert.equal(build("2027-02", "2027-03-02"), null);
  assert.equal(build(undefined, "2027-03-08"), null);
  assert.equal(buildReportNotification({ ...ledger, transactions: [], recurringCosts: [] }, categories, [], undefined, "2027-01-02"), null);
});

test("cash on hand stands in when no income is recorded", () => {
  const spent = { type: "expense", date: "2027-01-05", budgetMonth: "2027-01", description: "Market", amount: 300, installments: 1, realized: true };
  const cashLedger = { transactions: [spent], recurringCosts: [], plannedCosts: [], monthlyCashByMonth: { "2027-01": 1000 } };
  const report = buildMonthlyReport(cashLedger, [], [], "2027-01");
  // 1000 left after 300 was paid: the month began with 1300.
  assert.deepEqual([report.income, report.cash, report.shownIncome, report.shownLeft], [0, 1300, 1300, 1000]);
  const salary = { type: "income", date: "2027-01-01", budgetMonth: "2027-01", amount: 5000 };
  const paid = buildMonthlyReport({ ...cashLedger, transactions: [spent, salary] }, [], [], "2027-01");
  assert.deepEqual([paid.cash, paid.shownIncome, paid.shownLeft], [0, 5000, 4700]);
});
