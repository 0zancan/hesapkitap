const test = require("node:test");
const assert = require("node:assert/strict");
const { cardBalanceState, cardUpdatesDue, findReplaceable, planCardBalance, spreadCardSpending } = require("../card-balance");

// Closed on the 12th, paid on the 22nd.
const card = { id: "k", name: "Bonus", statementDay: 12, dueDay: 22 };
let nextId = 0;

// Applies a plan the way the app does.
function save(records, today, input) {
  const plan = planCardBalance(card, records, today, input);
  assert.equal(plan.error, undefined);
  const result = records.map(item => ({ ...item }));
  const find = record => result.find(item => item.id === record.id);
  plan.changes.forEach(({ record, data, isPaid }) => {
    if (!record) result.push({ id: `n${nextId += 1}`, ...data, realized: Boolean(isPaid) });
    else if (data) Object.assign(find(record), data);
    else result.splice(result.indexOf(find(record)), 1);
  });
  plan.payments.forEach(({ record }) => { find(record).realized = true; });
  return result;
}
const month = (records, name) => records.find(item => item.cardBalance === "statement" && item.budgetMonth === name);

test("updates overwrite one record until the statement closes", () => {
  let records = save([], "2027-03-15", { total: 3000, status: "paid" });
  records = save(records, "2027-03-20", { total: 5000, status: "paid" });
  assert.equal(records.length, 1);
  assert.equal(records[0].budgetMonth, "2027-04");
  assert.equal(records[0].amount, 5000);
  assert.equal(records[0].payDay, 22);
  assert.deepEqual(records[0].balanceUpdates, [{ date: "2027-03-15", amount: 3000 }, { date: "2027-03-20", amount: 5000 }]);
  const state = cardBalanceState(card, records, "2027-03-22");
  assert.equal(state.total, 5000);
  assert.equal(state.closeDate, "2027-04-12");
  // 5000 over the 8 days from 13 March, then 23 more days.
  assert.equal(state.daily, 625);
  assert.equal(state.projected, 5000 + 625 * 23);
});

test("the last statement is kept apart until it is paid", () => {
  assert.equal(planCardBalance(card, [], "2027-03-15", { total: 10000 }).error, "status");
  assert.equal(planCardBalance(card, [], "2027-03-15", { total: 10000, status: "unpaid" }).error, "closed");
  let records = save([], "2027-03-15", { total: 10000, closed: 8000, status: "unpaid" });
  assert.equal(month(records, "2027-03").amount, 8000);
  assert.equal(month(records, "2027-04").amount, 2000);
  assert.equal(cardBalanceState(card, records, "2027-03-15").total, 10000);
  records = save(records, "2027-03-21", { total: 2500, closed: 8000, status: "paid" });
  assert.equal(month(records, "2027-03").realized, true);
  assert.equal(month(records, "2027-04").amount, 2500);
  assert.equal(cardBalanceState(card, records, "2027-03-21").takesClosed, false);
  // Once its day has passed an unknown statement is not asked about.
  assert.equal(cardBalanceState(card, [], "2027-03-23").takesClosed, false);
});

test("closing a period asks for the final amount and starts a new one", () => {
  const records = save([], "2027-03-10", { total: 7000, status: "" });
  assert.equal(month(records, "2027-03").amount, 7000);
  assert.deepEqual(cardUpdatesDue([card], records, "2027-03-12"), []);
  const [due] = cardUpdatesDue([card], records, "2027-03-13");
  assert.equal(due.kind, "final");
  assert.equal(due.closedOn, "2027-03-12");
  const after = save(records, "2027-03-14", { total: 7900, closed: 7400, status: "unpaid" });
  assert.equal(month(after, "2027-03").amount, 7400);
  assert.equal(month(after, "2027-04").amount, 500);
  assert.deepEqual(cardUpdatesDue([card], after, "2027-03-17"), []);
  assert.equal(cardUpdatesDue([card], after, "2027-03-18")[0].kind, "stale");
});

test("the unpaid part of a statement moves to the next one and is not spending", () => {
  const records = save([], "2027-03-15", { total: 10000, closed: 8000, status: "unpaid" });
  assert.equal(planCardBalance(card, records, "2027-03-20", { total: 9000, closed: 8000, status: "part", part: 8000 }).error, "part");
  const after = save(records, "2027-03-20", { total: 7500, closed: 8000, status: "part", part: 3000 });
  assert.equal(month(after, "2027-03").amount, 3000);
  assert.equal(month(after, "2027-03").realized, true);
  assert.equal(month(after, "2027-04").amount, 7500);
  const spent = spreadCardSpending(after).reduce((total, item) => total + item.amount, 0);
  assert.equal(Math.round(spent), 2500);
});

test("a payment before the statement closes is an expense of its own", () => {
  let records = save([], "2027-03-15", { total: 3000, status: "paid" });
  records = save(records, "2027-03-20", { total: 2000, status: "paid", paid: 2500 });
  const payment = records.find(item => item.cardBalance === "payment");
  assert.equal(payment.amount, 2500);
  assert.equal(payment.realized, true);
  assert.equal(Math.round(spreadCardSpending(records).reduce((total, item) => total + item.amount, 0)), 4500);
  // Ticking the open statement as paid means the same.
  month(records, "2027-04").realized = true;
  records = save(records, "2027-03-25", { total: 400 });
  assert.equal(month(records, "2027-04").amount, 400);
  assert.equal(records.filter(item => item.cardBalance === "payment").length, 2);
  assert.equal(cardBalanceState(card, records, "2027-03-25").total, 400);
});

test("later installments inside the total go to later statements", () => {
  let records = save([], "2027-03-15", { total: 9000, status: "paid", future: 6000, futureMonths: 3 });
  assert.deepEqual(records.map(item => [item.budgetMonth, item.amount]), [["2027-04", 3000], ["2027-05", 2000], ["2027-06", 2000], ["2027-07", 2000]]);
  records = save(records, "2027-03-16", { total: 7000, status: "paid", future: 4000, futureMonths: 2 });
  assert.deepEqual(records.map(item => item.amount), [3000, 2000, 2000]);
  // The next period starts with its installment, which is not new spending.
  records = save(records, "2027-04-14", { total: 7500, closed: 3000, status: "unpaid", future: 2000, futureMonths: 1 });
  assert.equal(month(records, "2027-05").amount, 2500);
  assert.equal(spreadCardSpending(records).filter(item => item.date > "2027-04-12").reduce((total, item) => total + item.amount, 0), 500);
});

test("purchases recorded one by one are part of the total", () => {
  const purchase = { id: "p", type: "expense", date: "2027-03-14", budgetMonth: "2027-04", description: "Market", amount: 1200, cardId: "k", installments: 1 };
  const byHand = { id: "h", type: "expense", date: "2027-03-01", budgetMonth: "2027-03", description: "Kart borcu", amount: 5000, categoryId: "kredi-karti", installments: 1 };
  const records = save([purchase, byHand], "2027-03-15", { total: 3000, status: "paid" });
  assert.equal(month(records, "2027-04").amount, 1800);
  assert.deepEqual(planCardBalance(card, [purchase], "2027-03-15", { total: 1000, status: "paid" }), { error: "short", amount: 1200 });
  assert.deepEqual(findReplaceable(card, records, "2027-03-15").map(item => item.id), ["p", "h"]);
  const replaced = save(records, "2027-03-15", { total: 3000, status: "paid", replacedIds: ["p", "h"] });
  assert.deepEqual(replaced.map(item => item.amount), [3000]);
});

test("reminders and insights follow the updates", () => {
  const { buildNotifications } = require("../notifications");
  const advisor = require("../advisor");
  const records = save(save([], "2027-03-15", { total: 3000, status: "paid" }), "2027-03-20", { total: 5000, status: "paid" });
  const ledger = { cards: [card], transactions: records, recurringCosts: [], plannedCosts: [], monthlyCashByMonth: {} };
  const preferences = { payments: true, weekly: true, daysBefore: 1 };
  const titles = today => buildNotifications(ledger, preferences, today).map(item => item.title);
  assert.deepEqual(titles("2027-04-13"), ["Bonus ekstresi kesildi"]);
  assert.deepEqual(titles("2027-04-14"), []);
  assert.deepEqual(titles("2027-04-21"), ["Yaklaşan ödeme"]);
  const monday = buildNotifications(ledger, preferences, "2027-03-29").at(-1);
  assert.match(monday.body, /Bonus borcunu 9 gündür güncellemedin/);

  const data = { ledger, categories: [], cards: [card], savings: [], holdings: [], goal: 0, netWorthDays: {}, today: "2027-03-22", format: value => `${Math.round(value)} TL` };
  const facts = advisor.collectFacts(data);
  assert.match(advisor.buildPageInsights("cards", data, facts)[0].title, /Bonus ekstresi 19375 TL/);
  assert.match(advisor.answerQuestion("Kart borcum ne kadar?", data, facts).text, /^Toplam kart borcun 5000 TL: Bonus 5000 TL\./);
  assert.match(advisor.answerQuestion("Nereden kısabilirim?", data, facts).text, /günde ortalama 625 TL/);
});
