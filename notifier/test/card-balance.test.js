const test = require("node:test");
const assert = require("node:assert/strict");
const { cardBalanceState, cardUpdatesDue, convertToStatement, findCardRecords, findReplaceable, futureStatement, planCardBalance, planFutureStatement, spreadCardSpending } = require("../card-balance");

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
  // 2000 more in 5 days, then 23 more days.
  assert.equal(state.daily, 400);
  assert.equal(state.projected, 5000 + 400 * 23);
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
  assert.equal(Math.round(spreadCardSpending(records).reduce((total, item) => total + item.amount, 0)), 1500);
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
  assert.match(advisor.buildPageInsights("cards", data, facts)[0].title, /Bonus ekstresi 14200 TL/);
  assert.match(advisor.answerQuestion("Kart borcum ne kadar?", data, facts).text, /^Toplam kart borcun 5000 TL: Bonus 5000 TL\./);
  assert.match(advisor.answerQuestion("Nereden kısabilirim?", data, facts).text, /günde ortalama 400 TL/);
});

test("the spending of the period is enough on its own", () => {
  let records = save([], "2027-03-15", { period: 3000 });
  records = save(records, "2027-03-20", { period: 5000 });
  assert.deepEqual(records.map(item => [item.budgetMonth, item.amount]), [["2027-04", 5000]]);
  // After the 12th a new period starts; the old one waits for its final amount and its payment.
  records = save(records, "2027-04-14", { period: 700 });
  assert.deepEqual(records.map(item => [item.budgetMonth, item.amount, item.realized]), [["2027-04", 5000, false], ["2027-05", 700, false]]);
  assert.equal(cardUpdatesDue([card], records, "2027-04-14")[0].kind, "final");
  records = save(records, "2027-04-15", { period: 900, closed: 5200, status: "unpaid" });
  assert.deepEqual(records.map(item => item.amount), [5200, 900]);
  // A part was paid: the rest stays due with its statement.
  const part = save(records, "2027-04-16", { period: 900, closed: 5200, status: "part", part: 2000 });
  assert.deepEqual(part.map(item => [item.cardBalance, item.amount, item.realized]), [["statement", 3200, false], ["statement", 900, false], ["payment", 2000, true]]);
  assert.equal(cardBalanceState(card, part, "2027-04-16").total, 4100);
  const paid = save(records, "2027-04-16", { period: 950, closed: 5200, status: "paid" });
  assert.deepEqual(paid.map(item => [item.amount, item.realized]), [[5200, true], [950, false]]);
  assert.equal(planCardBalance(card, records, "2027-04-16", { period: 900, closed: 5200 }).error, "status");
});

test("a record updated by hand becomes the statement of its card", () => {
  const wings = { id: "w", name: "Wings", statementDay: 22, dueDay: 1 };
  const byHand = { id: "h", type: "expense", date: "2027-02-01", budgetMonth: "2027-02", description: "Akbank wings", amount: 81000, installments: 1, realized: false };
  const other = { ...byHand, id: "o", description: "Diş", date: "2027-02-05" };
  const loan = { ...byHand, id: "l", description: "Akbank ihtiyaç kredisi" };
  assert.deepEqual(findCardRecords([other, loan, byHand]).filter(item => item.isLikely).map(item => item.record.id), ["h"]);
  const data = convertToStatement(wings, byHand, [byHand], "2027-01-02");
  const records = [{ ...byHand, ...data }];
  const state = cardBalanceState(wings, records, "2027-01-02");
  assert.deepEqual([state.openMonth, state.open, state.closeDate], ["2027-02", 81000, "2027-01-22"]);
  assert.equal(convertToStatement(wings, other, records, "2027-01-02"), null);
  const plan = planCardBalance(wings, records, "2027-01-04", { period: 84500 });
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.changes[0].data.amount, 84500);
});

test("later statements can be set and changed one by one", () => {
  const apply = (records, today, name, amount) => {
    const { changes } = planFutureStatement(card, records, today, name, amount);
    const result = records.map(item => ({ ...item }));
    changes.forEach(({ record, data }) => {
      const found = record && result.find(item => item.id === record.id);
      if (!found) result.push({ id: `f${nextId += 1}`, ...data });
      else if (data) Object.assign(found, data);
      else result.splice(result.indexOf(found), 1);
    });
    return result;
  };
  const installment = { id: "t", type: "expense", date: "2027-03-14", budgetMonth: "2027-04", description: "Telefon", amount: 6000, cardId: "k", installments: 6 };
  let records = save([installment], "2027-03-15", { period: 3000 });
  records = apply(records, "2027-03-15", "2027-05", 4000);
  assert.equal(month(records, "2027-05").amount, 3000);
  assert.equal(futureStatement(card, records, "2027-05").amount, 4000);
  assert.deepEqual(planFutureStatement(card, records, "2027-03-15", "2027-05", 500), { error: "short", amount: 1000 });
  records = apply(records, "2027-03-16", "2027-05", 4500);
  assert.equal(records.filter(item => item.budgetMonth === "2027-05").length, 1);
  // Updating the open period leaves the later ones alone.
  records = save(records, "2027-03-17", { period: 3200 });
  assert.equal(month(records, "2027-05").amount, 3500);
  // Its turn comes: what was expected is replaced by what the bank shows.
  records = save(records, "2027-04-20", { period: 5000 });
  assert.equal(month(records, "2027-05").amount, 4000);
  assert.equal(month(records, "2027-05").startAmount, 3500);
  assert.equal(month(apply(records, "2027-04-20", "2027-06", 2000), "2027-06").amount, 1000);
  assert.equal(month(apply(apply(records, "2027-04-20", "2027-06", 2000), "2027-04-20", "2027-06", 1000), "2027-06"), undefined);
});
