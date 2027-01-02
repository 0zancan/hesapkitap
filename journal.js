// The page for large expenses to look back on and for dated jobs. Calculations are in notifier/journal.js.

const REPEAT_TEXT = { 0: "Tek sefer", 1: "Her ay", 3: "3 ayda bir", 6: "6 ayda bir", 12: "Her yıl", 24: "2 yılda bir" };
let journal = { expenses: {}, reminders: {} };
let journalLoaded = false;
let journalGroup = "";
let editingJournalId = null;
let doingReminderId = null;

function setJournal(data) {
  journalLoaded = Boolean(data);
  journal = { expenses: data?.expenses || {}, reminders: data?.reminders || {} };
}

function journalList(kind) {
  return Object.entries(journal[kind]).map(([id, item]) => ({ ...item, id }));
}

// changes: { expenses: { id: data }, reminders: { id: data } }, where null deletes. Each entry is
// written by itself, so two people can add at the same time. The dialog is closed once it is saved.
async function saveJournal(changes, message, { dialogId = "", undoable = true } = {}) {
  if (!canEditWorkspace() || !journalLoaded) {
    showToast("Kayıtlar henüz yüklenmedi. Bağlantını kontrol edip tekrar dene.");
    return;
  }
  const ownerUid = activeWorkspaceUid;
  const mapEntries = change => Object.fromEntries(Object.entries(changes).map(([kind, items]) =>
    [kind, Object.fromEntries(Object.entries(items).map(([id, item]) => [id, change(item, kind, id)]))]));
  const before = mapEntries((item, kind, id) => journal[kind][id] || null);
  try {
    if (!localPreview) {
      await userCollection(ownerUid, "settings").doc("journal")
        .set(mapEntries(item => item || firebase.firestore.FieldValue.delete()), { merge: true });
    }
  } catch (error) {
    console.error("HesapKitap journal save error:", error);
    showToast("Kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
    return;
  }
  if (dialogId) document.getElementById(dialogId).close();
  if (ownerUid !== activeWorkspaceUid) return;
  Object.entries(changes).forEach(([kind, items]) => Object.entries(items).forEach(([id, item]) => {
    if (item) journal[kind][id] = item;
    else delete journal[kind][id];
  }));
  renderJournal();
  renderCalendar();
  showToast(message, undoable ? { label: "Geri al", run: () => {
    if (ownerUid === activeWorkspaceUid) saveJournal(before, "Geri alındı.", { undoable: false });
  } } : undefined);
}

function reminderWhen(date) {
  const days = daysUntil(date, localDate());
  if (days === 0) return "bugün";
  if (days === 1) return "yarın";
  if (days < 0) return `${-days} gün geçti`;
  return days < 60 ? `${days} gün kaldı` : `${Math.round(days / 30.4)} ay kaldı`;
}

function renderReminderRow(reminder) {
  const days = daysUntil(reminder.date, localDate());
  const id = escapeHtml(reminder.id);
  const meta = [formatDay(reminder.date), REPEAT_TEXT[reminder.repeat], ...(reminder.amount ? [`yaklaşık ${installmentCurrency.format(reminder.amount)}`] : [])].join(" · ");
  return `<div class="data-row journal-row${days < 0 ? " late" : days <= reminder.lead ? " soon" : ""}">
    <span class="date-tile" aria-hidden="true"><b>${Number(reminder.date.slice(8))}</b><small>${escapeHtml(monthLabel(reminder.date.slice(0, 7)))}</small></span>
    <div class="data-row-main">
      <div class="data-row-title">${escapeHtml(reminder.title)} <em class="journal-when">${escapeHtml(reminderWhen(reminder.date))}</em></div>
      <div class="data-row-meta">${escapeHtml(meta)}</div>
      ${reminder.note ? `<div class="data-row-meta">${escapeHtml(reminder.note)}</div>` : ""}
    </div>
    ${canEditWorkspace() ? `<div class="journal-actions"><button class="table-action" type="button" data-do-reminder="${id}">Yapıldı</button><button class="table-action" type="button" data-edit-reminder="${id}">Düzenle</button></div>` : ""}
  </div>`;
}

function renderExpenseRow(expense, all) {
  const previous = previousJournalExpense(expense, all);
  const index = JOURNAL_GROUPS.indexOf(expense.group);
  return `<div class="data-row journal-row journal-expense">
    <span class="record-mark tone-${Math.max(0, index) % 5 + 1}" aria-hidden="true">${escapeHtml(expense.title.trim().charAt(0).toLocaleUpperCase("tr"))}</span>
    <div class="data-row-main">
      <div class="data-row-title">${escapeHtml(expense.title)}</div>
      <div class="data-row-meta">${escapeHtml(`${formatDay(expense.date)} · ${expense.group}`)}</div>
      ${expense.note ? `<div class="data-row-meta">${escapeHtml(expense.note)}</div>` : ""}
      ${previous ? `<div class="data-row-meta">Önceki: ${escapeHtml(`${formatDay(previous.date)}, ${installmentCurrency.format(previous.amount)}`)}</div>` : ""}
    </div>
    <span class="data-row-amount">${escapeHtml(installmentCurrency.format(expense.amount))}</span>
    ${canEditWorkspace() ? `<button class="table-action journal-edit" type="button" aria-label="${escapeHtml(expense.title)} kaydını düzenle" data-edit-expense="${escapeHtml(expense.id)}"><svg class="icon" aria-hidden="true"><use href="#icon-edit"/></svg></button>` : ""}
  </div>`;
}

function renderJournal() {
  const byId = id => document.getElementById(id);
  const today = localDate();
  const format = value => currency.format(value);
  const reminders = sortReminders(journalList("reminders"));
  byId("reminderList").innerHTML = reminders.map(renderReminderRow).join("")
    || '<p class="empty-list">Henüz hatırlatıcı yok. MTV, sigorta ya da bakım tarihini ekle, günü gelmeden haber vereyim.</p>';
  const isNotified = Boolean(notificationDevice) && notificationDevice.reminders !== false && notificationDevice.workspaceUid === activeWorkspaceUid;
  byId("reminderNotice").hidden = isNotified || !reminders.length || localPreview;
  document.querySelectorAll("[data-journal-add]").forEach(button => { button.hidden = !canEditWorkspace(); });

  const expenses = journalList("expenses").sort((a, b) => b.date.localeCompare(a.date));
  const summary = summarizeJournal(expenses, today);
  if (!summary.groups.some(group => group.name === journalGroup)) journalGroup = "";
  byId("journalTotal").textContent = expenses.length ? `Toplam ${format(summary.total)}` : "Harcama defteri";
  byId("journalSummary").textContent = expenses.length ? `Bu yıl ${format(summary.thisYear)} · ${expenses.length} kayıt` : "";
  byId("journalGroups").innerHTML = expenses.length ? [{ name: "", total: summary.total }, ...summary.groups].map(group =>
    `<button type="button" data-journal-group="${escapeHtml(group.name)}" aria-pressed="${group.name === journalGroup}"><span>${escapeHtml(group.name || "Hepsi")}</span><small>${escapeHtml(format(group.total))}</small></button>`).join("") : "";
  byId("journalSearch").closest("label").hidden = expenses.length < 6;
  const words = normalizeText(byId("journalSearch").value).split(/\s+/).filter(Boolean);
  const shown = expenses.filter(item => (!journalGroup || item.group === journalGroup)
    && words.every(word => normalizeText(`${item.title} ${item.group} ${item.note}`).includes(word)));
  byId("journalList").innerHTML = summarizeJournal(shown, today).years.map(year => `<section class="journal-year">
    <h3><span>${escapeHtml(year.name)}</span><strong>${escapeHtml(format(year.total))}</strong></h3>
    <div class="data-list compact-list">${shown.filter(item => item.date.startsWith(year.name)).map(item => renderExpenseRow(item, expenses)).join("")}</div>
  </section>`).join("") || `<p class="empty-list">${expenses.length ? "Buna uyan kayıt yok." : "Henüz kayıt yok. Araç tamiri, ev tadilatı, bahçe işi gibi büyük harcamalarını ekle; yıllar sonra da ne kadar tuttuğunu görürsün."}</p>`;

  const soon = reminders.filter(item => daysUntil(item.date, today) <= 30);
  byId("reminderPanel").hidden = soon.length === 0 || readStoredList(HIDDEN_SECTIONS_KEY).includes("reminderPanel");
  byId("reminderPanelList").innerHTML = soon.map(renderReminderRow).join("");
}

function openJournalDialog(id, focusId) {
  const dialog = document.getElementById(id);
  if (!dialog.open) dialog.showModal();
  document.getElementById(focusId).focus();
}

function amountText(value) {
  return value ? String(value).replace(".", ",") : "";
}

// Returns null after a message when what was typed is not an amount.
function readJournalAmount(id, isRequired) {
  const text = document.getElementById(id).value.trim();
  const amount = parseAmount(text);
  if (amount > 0 || (!isRequired && /^0*$/.test(text))) return amount;
  showToast("Tutarı rakamla yaz. Örneğin 12.500");
  document.getElementById(id).focus();
  return null;
}

function openJournalExpense(id = null) {
  if (!canEditWorkspace()) return;
  editingJournalId = id;
  const expense = journal.expenses[id] || { title: "", group: journalGroup || JOURNAL_GROUPS[0], date: localDate(), amount: 0, note: "" };
  const byId = name => document.getElementById(name);
  byId("journalExpenseTitle").textContent = id ? "Harcamayı düzenle" : "Büyük harcama ekle";
  byId("journalTitle").value = expense.title;
  byId("journalGroup").value = expense.group;
  byId("journalDate").value = expense.date;
  byId("journalDate").max = localDate();
  byId("journalAmount").value = amountText(expense.amount);
  byId("journalNote").value = expense.note;
  byId("journalDelete").hidden = !id;
  openJournalDialog("journalExpense", "journalTitle");
}

function openReminder(id = null) {
  if (!canEditWorkspace()) return;
  editingJournalId = id;
  fillReminder(journal.reminders[id] || { title: "", group: "Araç", date: "", repeat: 12, lead: 7, amount: 0, note: "" });
  document.getElementById("reminderTitle").textContent = id ? "Hatırlatıcıyı düzenle" : "Hatırlatıcı ekle";
  document.getElementById("reminderPresets").hidden = Boolean(id);
  document.getElementById("reminderDelete").hidden = !id;
  openJournalDialog("reminderSheet", "reminderName");
}

function fillReminder(reminder) {
  const fill = (id, value) => { document.getElementById(id).value = value; };
  fill("reminderName", reminder.title);
  fill("reminderGroup", reminder.group);
  fill("reminderDate", reminder.date);
  fill("reminderRepeat", reminder.repeat);
  fill("reminderLead", reminder.lead);
  fill("reminderAmount", amountText(reminder.amount));
  fill("reminderNote", reminder.note);
}

async function submitJournalExpense(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const amount = readJournalAmount("journalAmount", true);
  if (amount == null) return;
  const value = id => document.getElementById(id).value.trim();
  const expense = { title: value("journalTitle"), group: value("journalGroup"), date: value("journalDate"), amount, note: value("journalNote") };
  await saveJournal({ expenses: { [editingJournalId || crypto.randomUUID()]: expense } }, editingJournalId ? "Harcama güncellendi." : "Deftere eklendi.", { dialogId: "journalExpense" });
}

async function submitReminder(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const amount = readJournalAmount("reminderAmount", false);
  if (amount == null) return;
  const value = id => document.getElementById(id).value.trim();
  const date = value("reminderDate");
  const old = journal.reminders[editingJournalId];
  const preset = REMINDER_PRESETS.find(item => item.title === value("reminderName") && item.dates?.some(([month, day]) => `${date.slice(5)}` === `${String(month).padStart(2, "0")}-${day}`));
  const reminder = {
    title: value("reminderName"), group: value("reminderGroup"), date,
    // The last day of a month stays the last day: 30 November is followed by 31 May.
    day: old?.date === date ? old.day : preset ? 31 : Number(date.slice(8)),
    repeat: Number(value("reminderRepeat")), lead: Number(value("reminderLead")), amount, note: value("reminderNote")
  };
  await saveJournal({ reminders: { [editingJournalId || crypto.randomUUID()]: reminder } }, editingJournalId ? "Hatırlatıcı güncellendi." : "Hatırlatıcı eklendi.", { dialogId: "reminderSheet" });
}

// Marks a job done: what it cost goes to the expenses, and the reminder moves to its next date.
function openReminderDone(id) {
  const reminder = journal.reminders[id];
  if (!reminder || !canEditWorkspace()) return;
  doingReminderId = id;
  const byId = name => document.getElementById(name);
  byId("doneTitle").textContent = `${reminder.title} yapıldı`;
  byId("doneDate").value = localDate();
  byId("doneDate").max = localDate();
  byId("doneAmount").value = amountText(reminder.amount);
  byId("doneNextField").hidden = !(reminder.repeat > 0);
  byId("doneNext").value = nextReminderDate(reminder, localDate() > reminder.date ? localDate() : reminder.date);
  openJournalDialog("reminderDone", "doneAmount");
}

async function submitReminderDone(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const reminder = journal.reminders[doingReminderId];
  const amount = readJournalAmount("doneAmount", false);
  if (!reminder || amount == null) return;
  const next = reminder.repeat > 0 ? document.getElementById("doneNext").value : "";
  const keepsDay = next === nextReminderDate(reminder, localDate() > reminder.date ? localDate() : reminder.date);
  await saveJournal({
    reminders: { [doingReminderId]: next ? { ...reminder, date: next, day: keepsDay ? reminder.day : Number(next.slice(8)), amount: amount || reminder.amount } : null },
    ...(amount ? { expenses: { [crypto.randomUUID()]: { title: reminder.title, group: reminder.group, date: document.getElementById("doneDate").value, amount, note: "" } } } : {})
  }, next ? `Tamam. Sıradaki: ${formatDay(next)}` : "Tamamlandı.", { dialogId: "reminderDone" });
}

function deleteJournalEntry(kind, dialogId) {
  saveJournal({ [kind]: { [editingJournalId]: null } }, "Silindi.", { dialogId });
}

// Reminders of a month for the calendar, as { date, reminder }.
function calendarReminders(month) {
  return journalList("reminders").flatMap(reminder => reminderDatesInMonth(reminder, month).map(date => ({ date, reminder })));
}

function renderCalendarReminder({ date, reminder }) {
  return `<div class="data-row"><span class="record-mark" aria-hidden="true"><svg class="icon"><use href="#icon-bell"/></svg></span>
    <div class="data-row-main"><div class="data-row-title">${escapeHtml(reminder.title)}</div><div class="data-row-meta">Hatırlatıcı · ${escapeHtml(reminderWhen(date))}</div></div>
    <a class="table-action category-link" href="#journal">Aç</a></div>`;
}

function bindJournalEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  const groups = JOURNAL_GROUPS.map(name => `<option>${name}</option>`).join("");
  document.getElementById("journalGroup").innerHTML = groups;
  document.getElementById("reminderGroup").innerHTML = groups;
  document.getElementById("reminderPresets").innerHTML = REMINDER_PRESETS.map((preset, index) =>
    `<button type="button" data-reminder-preset="${index}">${preset.title}</button>`).join("");
  on("journalExpenseForm", "submit", submitJournalExpense);
  on("reminderForm", "submit", submitReminder);
  on("reminderDoneForm", "submit", submitReminderDone);
  on("journalDelete", "click", () => deleteJournalEntry("expenses", "journalExpense"));
  on("reminderDelete", "click", () => deleteJournalEntry("reminders", "reminderSheet"));
  on("journalSearch", "input", renderJournal);
  document.addEventListener("click", event => {
    const button = event.target.closest("button");
    const data = button?.dataset || {};
    if (data.journalAdd === "expense") openJournalExpense();
    if (data.journalAdd === "reminder") openReminder();
    if (data.editExpense) openJournalExpense(data.editExpense);
    if (data.editReminder) openReminder(data.editReminder);
    if (data.doReminder) openReminderDone(data.doReminder);
    if (data.closeJournal != null) button.closest("dialog").close();
    if (data.journalGroup != null) {
      journalGroup = data.journalGroup;
      renderJournal();
    }
    if (data.reminderPreset) {
      const preset = REMINDER_PRESETS[data.reminderPreset];
      fillReminder({ ...preset, date: presetDate(preset, localDate()), amount: 0, note: "" });
      document.getElementById("reminderDate").focus();
    }
  });
}
