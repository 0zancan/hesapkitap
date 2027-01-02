// Overview extras: notes worth a look, spending pace, and choosing what the page shows.
// Calculations are in notifier/insights.js.

const DISMISSED_NOTES_KEY = "hesapkitap:dismissed-notes";
const HIDDEN_SECTIONS_KEY = "hesapkitap:hidden-sections";
const OVERVIEW_SECTIONS = [
  ["notesPanel", "Notlar"], ["reminderPanel", "Hatırlatıcılar"], ["cardPanel", "Kart borçları"], ["pacePanel", "Harcama temposu"], ["upcomingPanel", "Yaklaşan ödemeler"],
  ["forecastPanel", "12 aylık tahmin"], ["netWorthPanel", "Net varlık"], ["savingsPanel", "Birikimler"],
  ["categoryPanel", "Kategoriler"], ["transactionsPanel", "Hareketler"]
];
let upcomingDays = 30;

// Small lists kept on this device only.
function readStoredList(key) {
  try {
    const list = JSON.parse(localStorage.getItem(key));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function storeList(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // The choice still holds for this visit's render when storage is unavailable.
  }
}

// Each note is { key, icon, text, link, linkText }. The key changes when there is something new to say.
function buildNotes() {
  const today = localDate();
  const ledger = currentLedger();
  const format = value => installmentCurrency.format(value);
  const notes = [];
  const negative = calculateLedgerForecast(ledger, today.slice(0, 7), today).find(month => month.net < 0);
  if (negative) {
    notes.push({
      key: `negative:${negative.month}`, icon: "▼", tone: "bad",
      text: `Bu gidişle ${longMonthLabel(negative.month)} sonunda ${format(-negative.net)} açık var. Ertelenebilecek bir ödeme ya da plan var mı bak.`,
      link: "planned", linkText: "Planlar"
    });
  }
  cardUpdatesDue(cards, transactions, today).forEach(({ card, kind, days, closedOn }) => notes.push(kind === "final" ? {
    key: `card-final:${card.id}:${closedOn}`, icon: "!", tone: "warn",
    text: `${card.name} ekstresi ${formatDay(closedOn)} günü kesildi. Kesin tutarını gir ki ödeme günü doğru hatırlatılsın.`,
    card: card.id, linkText: "Tutarı gir"
  } : {
    key: `card-stale:${card.id}:${shiftDate(today, -days)}`, icon: "!", tone: "",
    text: `${card.name} borcunu ${days} gündür güncellemedin. Bankadaki son tutarı yazarsan ay sonu tahmini tazelenir.`,
    card: card.id, linkText: "Güncelle"
  }));
  findLimitRisks(ledger, categories, today).forEach(row => notes.push({
    key: `limit:${row.id}:${today.slice(0, 7)}:${row.spent > row.limit}`, icon: "!", tone: row.spent > row.limit ? "bad" : "warn",
    text: row.spent > row.limit
      ? `${row.name} limitini ${format(row.spent - row.limit)} aştın.`
      : `${row.name} bu hızla limitini aşacak: ay sonu tahmini ${format(row.projected)}, limit ${format(row.limit)}.`,
    link: "categories", linkText: "Kategoriler"
  }));
  findDuplicates(transactions, today).forEach(([record, ...others]) => notes.push({
    key: `duplicate:${[record, ...others].map(item => item.id).sort().join(",")}`, icon: "⧉", tone: "warn",
    text: `${record.description} ${format(Number(record.amount))}, ${formatDay(record.date)} tarihinde ${others.length + 1} kez kayıtlı. Yanlışlıkla mı girildi?`,
    search: record.description, linkText: "Kayıtları gör"
  }));
  findUnusualExpenses(transactions, today).forEach(({ record, usual }) => notes.push({
    key: `unusual:${record.id}`, icon: "↑", tone: "warn",
    text: `${record.description} bu kez ${format(Number(record.amount))}; genelde ${format(usual)} civarında.`,
    search: record.description, linkText: "Kayıtları gör"
  }));
  findEndingDebts(ledger, today).forEach(({ record, endMonth, amount }) => notes.push({
    key: `ending:${record.id}`, icon: "✓", tone: "good",
    text: `${record.description} ${longMonthLabel(endMonth)} ayında bitiyor. Sonra her ay ${format(amount)} sana kalacak.`,
    link: "debts", linkText: "Borçlar"
  }));
  const backedUpOn = localStorage.getItem(LAST_BACKUP_KEY);
  const isOld = !backedUpOn || daysUntil(today, backedUpOn) > 30;
  if (isOld && isPersonalWorkspace() && transactions.length + recurringCosts.length >= 10) {
    notes.push({
      key: `backup:${today.slice(0, 7)}`, icon: "⤓", tone: "",
      text: backedUpOn ? "Bu cihazda bir aydan uzun süredir yedek almadın." : "Bu cihazda henüz yedek almadın.",
      link: "settings", linkText: "Yedek al"
    });
  }
  return notes;
}

function renderNotes() {
  const dismissed = readStoredList(DISMISSED_NOTES_KEY);
  const notes = buildNotes().filter(note => !dismissed.includes(note.key));
  document.getElementById("notesPanel").hidden = notes.length === 0;
  document.getElementById("noteList").innerHTML = notes.map(note => `<div class="note-row ${note.tone}">
    <i aria-hidden="true">${note.icon}</i>
    <p>${escapeHtml(note.text)} ${note.link
      ? `<a href="#${note.link}">${note.linkText}</a>`
      : note.card ? `<button type="button" data-update-card="${escapeHtml(note.card)}">${note.linkText}</button>`
      : `<button type="button" data-note-search="${escapeHtml(note.search)}">${note.linkText}</button>`}</p>
    <button class="note-close" type="button" data-dismiss-note="${escapeHtml(note.key)}" aria-label="Bu notu kapat">✕</button>
  </div>`).join("");
}

function dismissNote(key) {
  const list = readStoredList(DISMISSED_NOTES_KEY);
  storeList(DISMISSED_NOTES_KEY, [...list, key].slice(-200));
  renderNotes();
  showToast("Not kapatıldı.", {
    label: "Geri al",
    run: () => {
      storeList(DISMISSED_NOTES_KEY, readStoredList(DISMISSED_NOTES_KEY).filter(item => item !== key));
      renderNotes();
    }
  });
}

function renderPace() {
  const format = value => currency.format(value);
  const pace = spendingPace(transactions, localDate());
  const isEmpty = !pace.month && !pace.week && !pace.previousTotal;
  document.getElementById("pacePanel").hidden = isEmpty;
  if (isEmpty) return;
  document.getElementById("paceToday").textContent = format(pace.today);
  document.getElementById("paceWeek").textContent = format(pace.week);
  document.getElementById("paceMonth").textContent = format(pace.month);
  const difference = pace.month - pace.previousToDate;
  const sentences = [];
  if (pace.previousToDate > 0) {
    sentences.push(Math.abs(difference) < 1
      ? "Geçen ayın bu gününe kadar harcadığınla aynı."
      : `Geçen ayın bu gününe göre ${format(Math.abs(difference))} ${difference > 0 ? "fazla" : "az"} harcadın.`);
  }
  if (pace.projected) {
    sentences.push(`Bu hızla ay sonunda ${format(pace.projected)} olur${pace.previousTotal > 0 ? `; geçen ay toplam ${format(pace.previousTotal)} idi` : ""}.`);
  }
  document.getElementById("paceDetail").textContent = sentences.join(" ") || "Birkaç gün sonra ay sonu tahmini burada görünecek.";
}

function applyOverviewSections() {
  const hidden = readStoredList(HIDDEN_SECTIONS_KEY);
  OVERVIEW_SECTIONS.forEach(([id]) => document.getElementById(id).toggleAttribute("data-section-off", hidden.includes(id)));
}

function renderSectionChoices() {
  const hidden = readStoredList(HIDDEN_SECTIONS_KEY);
  document.getElementById("sectionChoices").innerHTML = OVERVIEW_SECTIONS.map(([id, name]) =>
    `<label class="switch-row"><input type="checkbox" data-section="${id}" ${hidden.includes(id) ? "" : "checked"} /><span>${name}</span></label>`).join("");
}

// Opens the record list with this text in the search box.
function searchRecords(text) {
  clearTransactionFilters();
  document.getElementById("transactionSearch").value = text;
  renderTransactions();
  const panel = document.getElementById("transactionsPanel");
  panel.removeAttribute("data-section-off");
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function bindOverviewEvents() {
  applyOverviewSections();
  renderSectionChoices();
  document.getElementById("noteList").addEventListener("click", event => {
    const { dismissNote: key, noteSearch } = event.target.dataset;
    if (key) dismissNote(key);
    if (noteSearch) searchRecords(noteSearch);
  });
  document.getElementById("upcomingRange").addEventListener("click", event => {
    const button = event.target.closest("[data-days]");
    if (!button) return;
    upcomingDays = Number(button.dataset.days);
    renderUpcoming();
  });
  document.getElementById("sectionChoices").addEventListener("change", event => {
    const { section } = event.target.dataset;
    const others = readStoredList(HIDDEN_SECTIONS_KEY).filter(id => id !== section);
    storeList(HIDDEN_SECTIONS_KEY, event.target.checked ? others : [...others, section]);
    applyOverviewSections();
  });
}
