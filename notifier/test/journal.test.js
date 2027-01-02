const test = require("node:test");
const assert = require("node:assert/strict");
const { REMINDER_PRESETS, nextReminderDate, presetDate, previousJournalExpense, reminderDatesInMonth, remindersDue, summarizeJournal } = require("../journal");
const { buildNotifications } = require("../notifications");

const tax = { title: "MTV", date: "2027-01-31", day: 31, repeat: 6, lead: 15 };

test("legal dates are filled in, and the 31st survives shorter months", () => {
  const preset = title => REMINDER_PRESETS.find(item => item.title === title);
  assert.equal(presetDate(preset("MTV"), "2027-01-02"), "2027-01-31");
  assert.equal(presetDate(preset("MTV"), "2027-08-01"), "2028-01-31");
  assert.equal(presetDate(preset("Kasko"), "2027-08-01"), "");
  assert.equal(nextReminderDate({ date: "2027-11-30", day: 31, repeat: 6 }, "2027-11-30"), "2028-05-31");
});

test("a job done late moves to a date that is still ahead", () => {
  assert.equal(nextReminderDate(tax, "2027-01-20"), "2027-07-31");
  assert.equal(nextReminderDate(tax, "2027-09-01"), "2028-01-31");
  assert.equal(nextReminderDate({ date: "2027-01-31", repeat: 0 }, "2027-01-20"), "");
});

test("repeats show in later months", () => {
  assert.deepEqual(["2026-07", "2027-01", "2027-02", "2027-07", "2028-01"].map(month => reminderDatesInMonth(tax, month)),
    [[], ["2027-01-31"], [], ["2027-07-31"], ["2028-01-31"]]);
  assert.deepEqual(reminderDatesInMonth({ date: "2027-01-31", repeat: 0 }, "2028-01"), []);
});

test("reminders go out ahead, on the day, and weekly when late", () => {
  const sent = ["2027-01-15", "2027-01-16", "2027-01-17", "2027-01-30", "2027-01-31", "2027-02-01", "2027-02-07"].filter(today => remindersDue([tax], today).length);
  assert.deepEqual(sent, ["2027-01-16", "2027-01-30", "2027-01-31", "2027-02-07"]);
  const ledger = { transactions: [], recurringCosts: [], plannedCosts: [], monthlyCashByMonth: {}, reminders: [{ ...tax, amount: 4500 }] };
  const [message] = buildNotifications(ledger, {}, "2027-01-30");
  assert.deepEqual([message.title, message.body, message.view], ["MTV", "Yarın son gün · yaklaşık ₺4.500", "journal"]);
  assert.deepEqual(buildNotifications(ledger, { reminders: false }, "2027-01-30"), []);
});

test("totals and the time before", () => {
  const expenses = [
    { id: "a", title: "Kasko", group: "Araç", date: "2026-03-01", amount: 20000 },
    { id: "b", title: "kasko ", group: "Araç", date: "2027-03-01", amount: 30000 },
    { id: "c", title: "Çatı", group: "Ev", date: "2027-02-01", amount: 90000 }
  ];
  const summary = summarizeJournal(expenses, "2027-03-10");
  assert.deepEqual([summary.total, summary.thisYear, summary.groups[0].name, summary.years[0].total], [140000, 120000, "Ev", 120000]);
  assert.equal(previousJournalExpense(expenses[1], expenses).id, "a");
  assert.equal(previousJournalExpense(expenses[0], expenses), null);
});
