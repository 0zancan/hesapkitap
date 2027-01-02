// Large expenses kept to look back on, and dated jobs such as car tax and insurance. Both live in
// settings/journal as { expenses: { id: data }, reminders: { id: data } }. They are apart from the
// budget: an expense here may already be part of a card debt or a record.
// Pure like finance.js.
if (typeof module !== "undefined") Object.assign(globalThis, require("./finance"));

const JOURNAL_GROUPS = ["Araç", "Ev", "Bahçe", "Tamir", "Eşya", "Sağlık", "Tatil", "Diğer"];

// "dates" are [month, day] for jobs with the same legal dates every year.
const REMINDER_PRESETS = [
  { title: "MTV", group: "Araç", repeat: 6, lead: 15, dates: [[1, 31], [7, 31]] },
  { title: "Trafik sigortası", group: "Araç", repeat: 12, lead: 15 },
  { title: "Kasko", group: "Araç", repeat: 12, lead: 15 },
  { title: "Araç bakımı", group: "Araç", repeat: 12, lead: 7 },
  { title: "Araç muayenesi", group: "Araç", repeat: 24, lead: 15 },
  { title: "DASK", group: "Ev", repeat: 12, lead: 15 },
  { title: "Konut sigortası", group: "Ev", repeat: 12, lead: 15 },
  { title: "Emlak vergisi", group: "Ev", repeat: 6, lead: 15, dates: [[5, 31], [11, 30]] },
  { title: "Kombi bakımı", group: "Ev", repeat: 12, lead: 7 }
];

function presetDate(preset, today) {
  const year = Number(today.slice(0, 4));
  return (preset.dates || []).flatMap(([month, day]) => [year, year + 1].map(item =>
    `${item}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`)).filter(date => date >= today).sort()[0] || "";
}

// "day" keeps the 31st through shorter months.
function reminderDateAfter(reminder, steps = 1) {
  return dueDateForMonth("transactions", { payDay: reminder.day || Number(reminder.date.slice(8)) }, monthOffset(reminder.date.slice(0, 7), reminder.repeat * steps));
}

// The date to suggest once a job is done: the next one that is still ahead.
function nextReminderDate(reminder, today) {
  if (!(reminder.repeat > 0)) return "";
  let steps = 1;
  while (reminderDateAfter(reminder, steps) <= today) steps += 1;
  return reminderDateAfter(reminder, steps);
}

// The days a reminder falls on in a month, with its later repeats.
function reminderDatesInMonth(reminder, month) {
  const start = reminder.date.slice(0, 7);
  if (month === start) return [reminder.date];
  const distance = monthsBetween(start, month);
  return reminder.repeat > 0 && distance > 0 && distance % reminder.repeat === 0 ? [reminderDateAfter(reminder, distance / reminder.repeat)] : [];
}

function sortReminders(reminders) {
  return [...reminders].sort((a, b) => a.date.localeCompare(b.date));
}

// Reminders to send today: on the chosen day before, the day before, the day itself, and every
// week after it until the job is marked done.
function remindersDue(reminders, today) {
  return sortReminders(reminders).filter(item => {
    const days = daysUntil(item.date, today);
    return days === item.lead || days === 1 || days === 0 || (days < 0 && days % 7 === 0);
  });
}

// Totals per group, the largest first, and per year, the latest first.
function summarizeJournal(expenses, today) {
  const sum = items => items.reduce((total, item) => total + (Number(item.amount) || 0), 0);
  const collect = key => [...new Set(expenses.map(key))].map(name => {
    const items = expenses.filter(item => key(item) === name);
    return { name, total: sum(items), count: items.length };
  });
  const year = today.slice(0, 4);
  return {
    total: sum(expenses),
    thisYear: sum(expenses.filter(item => item.date.startsWith(year))),
    groups: collect(item => item.group).sort((a, b) => b.total - a.total),
    years: collect(item => item.date.slice(0, 4)).sort((a, b) => b.name.localeCompare(a.name))
  };
}

// The same job done before, such as last year's insurance.
function previousJournalExpense(expense, expenses) {
  const name = item => String(item.title).trim().toLocaleLowerCase("tr");
  return expenses.filter(item => item.id !== expense.id && item.group === expense.group && name(item) === name(expense) && item.date < expense.date)
    .sort((a, b) => b.date.localeCompare(a.date))[0] || null;
}

if (typeof module !== "undefined") {
  module.exports = { JOURNAL_GROUPS, REMINDER_PRESETS, presetDate, nextReminderDate, reminderDatesInMonth, remindersDue, sortReminders, summarizeJournal, previousJournalExpense };
}
