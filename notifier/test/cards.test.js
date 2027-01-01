const assert = require("node:assert/strict");
const test = require("node:test");
const { cardDueMonth, groupCardPayments, summarizeCard } = require("../finance");
const { buildNotifications } = require("../notifications");

const card = { id: "c", name: "Bonus", limit: 10000, statementDay: 20, dueDay: 30 };
const early = { ...card, dueDay: 5 };
const purchase = (date, budgetMonth, amount, more) => ({ type: "expense", cardId: "c", payDay: 30, description: "x", date, budgetMonth, amount, ...more });
const transactions = [
  purchase("2027-03-02", "2027-03", 100),
  purchase("2027-03-20", "2027-03", 200),
  purchase("2027-03-21", "2027-04", 900, { installments: 3 }),
  purchase("2027-02-02", "2027-02", 50, { realized: true })
];

test("purchases are due after the statement they belong to", () => {
  assert.deepEqual(
    [cardDueMonth(card, "2027-03-20"), cardDueMonth(card, "2027-03-21"), cardDueMonth(early, "2027-03-20"), cardDueMonth(early, "2027-12-21")],
    ["2027-03", "2027-04", "2027-04", "2028-02"]
  );
});

test("card summary separates the closed statement from the open one", () => {
  const { due, ...summary } = summarizeCard(card, transactions, "2027-03-22");
  assert.equal(due.length, 2);
  assert.deepEqual(summary, {
    used: 1200, dueAmount: 300, dueDate: "2027-03-30", openAmount: 300, openDueDate: "2027-04-30", statementDate: "2027-04-20"
  });
});

test("one reminder is sent per statement", () => {
  const ledger = { transactions, recurringCosts: [], plannedCosts: [], monthlyCashByMonth: {}, cards: [card] };
  const [notification] = buildNotifications(ledger, { payments: true, daysBefore: 2 }, "2027-03-28");
  assert.equal(notification.body, "2 gün sonra: Bonus ekstresi ₺300");
  assert.equal(groupCardPayments([{ kind: "transactions", record: transactions[0], month: "2027-03", amount: 1 }], []).length, 1);
});
