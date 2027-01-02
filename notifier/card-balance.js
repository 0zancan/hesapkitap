// Cards followed by their total debt instead of by purchase. The owner enters the debt the bank
// shows; each card has one record per statement, which every update overwrites. The record is an
// ordinary expense due with that statement, so forecasts, the calendar, and reminders need nothing
// special. It carries { cardBalance: "statement", balanceUpdates: [{ date, amount, paid }], periodStart }.
// Pure like finance.js.
if (typeof module !== "undefined") Object.assign(globalThis, require("./finance"), require("./portfolio"));

const MAX_BALANCE_UPDATES = 62;

function findCardStatement(card, transactions, month) {
  return transactions.find(item => item.cardBalance === "statement" && item.cardId === card.id && item.budgetMonth === month);
}

// The day the statement due in this month is closed.
function statementCloseDate(card, dueMonth) {
  const month = card.dueDay > card.statementDay ? dueMonth : monthOffset(dueMonth, -1);
  return dueDateForMonth("transactions", { payDay: card.statementDay }, month);
}

// Everything the update form and the overview show about one card.
function cardBalanceState(card, transactions, today) {
  const openMonth = cardDueMonth(card, today);
  const closedMonth = monthOffset(openMonth, -1);
  const payments = cardPayments(card, transactions);
  const openRecord = findCardStatement(card, transactions, openMonth);
  const closedRecord = findCardStatement(card, transactions, closedMonth);
  const isClosedPaid = Boolean(closedRecord) && isTransactionRealizedForMonth(closedRecord, closedMonth);
  const sum = items => items.reduce((total, item) => total + item.amount, 0);
  const closedItems = payments.filter(item => item.month < openMonth);
  const closedDueDate = dueDateForMonth("transactions", { payDay: card.dueDay }, closedMonth);
  const updates = [...(openRecord?.balanceUpdates || [])].sort((a, b) => a.date.localeCompare(b.date));
  const lastUpdate = [...updates, ...(closedRecord?.balanceUpdates || [])].reduce((last, item) => item.date > last ? item.date : last, "");
  const closeDate = statementCloseDate(card, openMonth);
  const futureRecords = transactions.filter(item => item.cardBalance === "statement" && item.cardId === card.id && item.budgetMonth > openMonth);
  const future = payments.filter(item => item.month > openMonth);

  const open = openRecord ? Number(openRecord.amount) || 0 : 0;
  // Between updates only: installments are charged at once at the start of a period, so the first
  // amount says nothing about the speed.
  const days = updates.length > 1 ? daysUntil(updates.at(-1).date, updates[0].date) : 0;
  const added = days > 0 ? updates.slice(1).reduce((total, item) => total + (Number(item.paid) || 0), 0) + updates.at(-1).amount - updates[0].amount : 0;
  const daily = days >= 3 && added > 0 ? added / days : 0;
  const daysLeft = Math.max(0, daysUntil(closeDate, today));
  const sinceUpdate = updates.length ? Math.max(0, daysUntil(today, updates.at(-1).date)) : 0;
  return {
    openMonth, closedMonth, openRecord, closedRecord, closedItems, closedDueDate, closeDate, updates, lastUpdate, daily, open, daysLeft,
    total: sum(payments), future: sum(future), futureRecords,
    futureOthers: sum(future.filter(item => !futureRecords.includes(item.record))),
    openOthers: sum(payments.filter(item => item.month === openMonth && item.record !== openRecord)),
    closedOthers: sum(closedItems.filter(item => item.record !== closedRecord)),
    closedAmount: sum(closedItems),
    // A closed statement can be entered until its payment day, or while something of it is unpaid.
    takesClosed: closedItems.length > 0 || (!closedRecord && closedDueDate >= today),
    needsFinalAmount: Boolean(closedRecord) && !isClosedPaid && !closedRecord.isFinal,
    isTracked: Boolean(openRecord || closedRecord),
    projected: daily ? open + daily * (daysLeft + sinceUpdate) : null
  };
}

// Single unpaid records that may be the same debt typed by hand: purchases of this period on this
// card, and expenses in the credit card category that belong to no card.
function findReplaceable(card, transactions, today) {
  const { openMonth, closedMonth } = cardBalanceState(card, transactions, today);
  return transactions.filter(item => item.type === "expense" && !item.cardBalance && !(Number(item.installments) > 1)
    && !isTransactionRealizedForMonth(item, transactionBudgetMonth(item))
    && (item.cardId === card.id ? transactionBudgetMonth(item) === openMonth
      : !item.cardId && item.categoryId === "kredi-karti" && transactionBudgetMonth(item) >= closedMonth));
}

const CARD_WORDS = /kart|ekstre|visa|master|troy|wings|axess|bonus|world|maximum|maximiles|paraf|bankkart|cardfinans|miles|saglam|advantage|neo\b|play\b|akbank|garanti|yapi ?kredi|ziraat|vakif|halkbank|is ?bank|denizbank|finansbank|qnb|teb\b|enpara|ing\b|hsbc|kuveyt|papara/;

// Unpaid single expenses that belong to no card, which may hold a card debt updated by hand.
// The likely ones carry "isLikely" and come first.
function findCardRecords(transactions) {
  const plain = text => String(text || "").toLocaleLowerCase("tr").replaceAll("ı", "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return transactions.filter(item => item.type === "expense" && !item.cardId && !item.cardBalance
    && !(Number(item.installments) > 1) && !item.realized && Number(item.amount) > 0)
    .map(record => ({ record, isLikely: record.categoryId === "kredi-karti"
      || (!DEBT_CATEGORY_IDS.includes(record.categoryId) && CARD_WORDS.test(plain(record.description)) && !/kredisi/.test(plain(record.description))) }))
    .sort((a, b) => b.isLikely - a.isLikely || b.record.date.localeCompare(a.record.date));
}

// The day a record is paid, which may be in another month than its budget month.
function recordDueDate(record) {
  return dueDateForMonth("transactions", record, transactionBudgetMonth(record));
}

// Makes a record typed by hand the statement of a card, with the same amount and payment month.
// Null when the card already has a statement in that month.
function convertToStatement(card, record, transactions, today) {
  const { openMonth } = cardBalanceState(card, transactions, today);
  const month = recordDueDate(record).slice(0, 7);
  if (findCardStatement(card, transactions, month)) return null;
  const isOpen = month === openMonth;
  return {
    budgetMonth: month, description: `${card.name} ekstresi`, categoryId: "kredi-karti", cardId: card.id, cardBalance: "statement",
    payDay: card.dueDay, date: isOpen ? today : record.date, realized: false, installments: 1,
    balanceUpdates: isOpen ? [{ date: today, amount: Number(record.amount) }] : [],
    ...(isOpen ? { periodStart: shiftDate(statementCloseDate(card, monthOffset(openMonth, -1)), 1), startAmount: 0 } : {})
  };
}

function newStatement(card, month, today) {
  return {
    type: "expense", date: today, budgetMonth: month, description: `${card.name} ekstresi`, categoryId: "kredi-karti",
    cardId: card.id, cardBalance: "statement", realized: false, installmentInputMode: "total", installments: 1, payDay: card.dueDay
  };
}

// What is known about a statement that has not begun: { record, others, amount }, where "others" are
// installments recorded one by one and "amount" is everything due with it.
function futureStatement(card, transactions, month) {
  const payments = cardPayments(card, transactions).filter(item => item.month === month);
  const record = findCardStatement(card, transactions, month);
  const sum = items => items.reduce((total, item) => total + item.amount, 0);
  return { record, others: sum(payments.filter(item => item.record !== record)), amount: sum(payments) };
}

// Sets the whole amount of a later statement; 0 takes it away. Same result as planCardBalance.
function planFutureStatement(card, transactions, today, month, amount) {
  const { record, others } = futureStatement(card, transactions, month);
  if (record && isTransactionRealizedForMonth(record, month)) return { error: "paid" };
  const own = Math.round((amount - others) * 100) / 100;
  if (own < 0) return { error: "short", amount: others };
  const changes = own > 0
    ? [record ? { record, data: { amount: own, updatedOn: today } }
      : { record: null, data: { ...newStatement(card, month, today), amount: own, updatedOn: today, balanceUpdates: [] } }]
    : record ? [{ record, data: null }] : [];
  return { changes, payments: [] };
}

// Turns what was typed into record changes. input: { period } for what the bank shows for the open
// period, or { total } for the whole debt, with { closed, status, part, paid, future,
// futureMonths, replacedIds }. "closed" is the whole last statement and "status" says whether it is
// "unpaid", "paid", or "part" (of which "part" was paid); "paid" went to the card before the
// statement closed; "future" is the part of the total that later statements ask for.
// Returns { error, amount } or { open, changes: [{ record, data }], payments }. A change without a
// record adds one, without data deletes it. "payments" are the items to mark as paid.
function planCardBalance(card, transactions, today, input) {
  const replaced = transactions.filter(item => (input.replacedIds || []).includes(item.id));
  const kept = transactions.filter(item => !replaced.includes(item));
  const state = cardBalanceState(card, kept, today);
  const { openMonth, closedMonth, closedOthers, takesClosed } = state;
  const round = value => Math.round(value * 100) / 100;
  const isPeriod = input.period != null;
  const closed = takesClosed ? Number(input.closed) || 0 : 0;
  // The period says nothing about the last statement, so that may be left as it is.
  const status = !takesClosed || (isPeriod && input.status !== "paid" && !(closed > 0)) ? "" : input.status;
  if (takesClosed && !status && (!isPeriod || closed > 0)) return { error: "status" };
  if (status === "unpaid" && !(closed > 0)) return { error: "closed" };
  if (status === "part" && !(input.part > 0 && input.part < closed && input.part >= closedOthers)) return { error: "part" };
  if (closed > 0 && closed < closedOthers - 0.005) return { error: "closedItems", amount: closedOthers };
  const closedLeft = takesClosed ? status === "unpaid" ? closed : 0 : closedOthers;
  const keepsFuture = input.future == null;
  const future = keepsFuture ? state.future : Number(input.future) || 0;
  const open = round(isPeriod ? input.period - state.openOthers : input.total - closedLeft - state.openOthers - future);
  if (open < 0) return { error: "short", amount: round((isPeriod ? input.period : input.total) - open) };

  const base = month => newStatement(card, month, today);
  const changes = replaced.map(record => ({ record, data: null }));
  const payments = [];
  // A bank shows the unpaid rest of a statement in the total, but not in the spending of the period.
  // So with a period the rest stays on the statement, and with a total it moves to the next one.
  const keepsRest = isPeriod && status === "part";
  const carried = status === "part" && !isPeriod ? closed - input.part : 0;
  if (keepsRest && closed - input.part < closedOthers) return { error: "part" };
  if (closed > 0 && status) {
    const amount = round((keepsRest ? closed - input.part : status === "part" ? input.part : closed) - closedOthers);
    if (state.closedRecord) changes.push({ record: state.closedRecord, data: { amount, isFinal: true } });
    else if (amount > 0) {
      // Dated on the day it was closed, so that it does not look like spending of today.
      const date = statementCloseDate(card, closedMonth);
      changes.push({ record: null, data: { ...base(closedMonth), date, amount, isFinal: true, balanceUpdates: [] }, isPaid: status !== "unpaid" && !keepsRest });
    }
    if (keepsRest) changes.push({
      record: null, isPaid: true,
      data: { ...base(closedMonth), cardBalance: "payment", description: `${card.name} ekstre ödemesi`, amount: round(input.part) }
    });
  }
  if (status === "paid" || (status === "part" && !keepsRest)) payments.push(...state.closedItems);

  let { openRecord } = state;
  let paid = (Number(input.paid) || 0) - carried;
  let previous = openRecord || {};
  if (openRecord && isTransactionRealizedForMonth(openRecord, openMonth)) {
    // Marked as paid before it closed: that was a payment on the way, and the period goes on.
    changes.push({ record: openRecord, data: { cardBalance: "payment", description: `${card.name} ara ödeme` } });
    paid += Number(openRecord.amount) || 0;
    openRecord = undefined;
  }
  const update = {
    amount: open, date: today,
    periodStart: previous.periodStart || shiftDate(statementCloseDate(card, closedMonth), 1),
    startAmount: previous.startAmount ?? (Number(previous.amount) || 0),
    balanceUpdates: addBalanceUpdate(previous.balanceUpdates, today, open, paid)
  };
  changes.push({ record: openRecord || null, data: openRecord ? update : { ...base(openMonth), ...update } });
  if (input.paid > 0) {
    changes.push({
      record: null, isPaid: true,
      data: { ...base(today.slice(0, 7)), cardBalance: "payment", description: `${card.name} ara ödeme`, amount: round(input.paid) }
    });
  }

  if (keepsFuture) return { open, changes, payments };
  const months = Math.min(36, Math.max(1, Math.round(Number(input.futureMonths)) || 1));
  const share = round(Math.max(0, future - state.futureOthers) / months);
  for (let index = 1; index <= Math.max(months, state.futureRecords.length); index += 1) {
    const month = monthOffset(openMonth, index);
    const record = state.futureRecords.find(item => item.budgetMonth === month);
    const amount = index <= months ? share : 0;
    if (amount > 0) changes.push(record ? { record, data: { amount } } : { record: null, data: { ...base(month), amount, balanceUpdates: [] } });
    else if (record) changes.push({ record, data: null });
  }
  return { open, changes, payments };
}

// Updates of one day replace each other.
function addBalanceUpdate(updates, date, amount, paid = 0) {
  const sameDay = (updates || []).find(item => item.date === date);
  const total = (Number(sameDay?.paid) || 0) + paid;
  return [...(updates || []).filter(item => item.date !== date), { date, amount, ...(total ? { paid: total } : {}) }]
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_BALANCE_UPDATES);
}

// The rise between two updates, spread over the days in between, as everyday expenses.
// The first amount of a card that was not followed before is left out, since its days are unknown.
function spreadCardSpending(transactions) {
  return transactions.filter(item => item.cardBalance === "statement" && item.periodStart).flatMap(record => {
    const updates = [...(record.balanceUpdates || [])].sort((a, b) => a.date.localeCompare(b.date));
    const isFollowed = transactions.some(item => item.cardBalance === "statement" && item.cardId === record.cardId && item.budgetMonth < record.budgetMonth);
    let previous = isFollowed ? { date: shiftDate(record.periodStart, -1), amount: Number(record.startAmount) || 0 } : updates.shift();
    return updates.flatMap(update => {
      const spent = update.amount + (Number(update.paid) || 0) - previous.amount;
      const days = Math.max(1, daysUntil(update.date, previous.date));
      previous = update;
      return spent > 0 ? Array.from({ length: days }, (_, index) => ({
        type: "expense", cardId: record.cardId, date: shiftDate(update.date, -index), amount: spent / days
      })) : [];
    });
  });
}

// What to ask the owner about a followed card: { card, kind: "final" | "stale", days }.
function cardUpdatesDue(cards, transactions, today, staleDays = 4) {
  return cards.map(card => ({ card, state: cardBalanceState(card, transactions, today) }))
    .filter(({ state }) => state.isTracked)
    .map(({ card, state }) => ({
      card,
      kind: state.needsFinalAmount ? "final" : "stale",
      days: state.lastUpdate ? daysUntil(today, state.lastUpdate) : 0,
      closedOn: statementCloseDate(card, state.closedMonth)
    }))
    .filter(item => item.kind === "final" || (item.days >= staleDays && item.days <= 60));
}

if (typeof module !== "undefined") {
  module.exports = { statementCloseDate, cardBalanceState, findReplaceable, findCardRecords, recordDueDate, convertToStatement, futureStatement, planFutureStatement, planCardBalance, spreadCardSpending, cardUpdatesDue };
}
