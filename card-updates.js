// "Kart borcunu güncelle": the owner types the debt the bank shows, and the statement records follow.
// Calculations are in notifier/card-balance.js.

const CARD_ENTRY_KEY = "hesapkitap:card-entry";
let cardUpdateId = "";

// The bank shows both the spending of the period and the whole debt; people follow one of them.
function usesCardTotal() {
  return document.querySelector('input[name="cardEntry"]:checked')?.value === "total";
}

function cardUpdateAge(date) {
  if (!date) return "Henüz girilmedi";
  const days = daysUntil(localDate(), date);
  return days <= 0 ? "Bugün güncellendi" : days === 1 ? "Dün güncellendi" : `${days} gün önce güncellendi`;
}

function cardUpdateInput() {
  const value = id => document.getElementById(id).value;
  const amount = parseAmount(value("cardTotal"));
  return {
    ...(usesCardTotal() ? { total: amount } : { period: amount }),
    closed: parseAmount(value("cardClosed")),
    status: document.querySelector('input[name="cardClosedStatus"]:checked')?.value || "",
    part: parseAmount(value("cardPart")),
    paid: parseAmount(value("cardPaid")),
    future: parseAmount(value("cardFuture")),
    futureMonths: Number(value("cardFutureMonths")) || 1,
    replacedIds: [...document.querySelectorAll("#cardReplace input:checked")].map(input => input.value)
  };
}

function cardUpdateError({ error, amount }) {
  const text = installmentCurrency.format(amount || 0);
  return {
    status: "Kesilen ekstreyi ödeyip ödemediğini seç.",
    closed: "Kesilen ekstrenin tutarını yaz.",
    part: "Ödediğin kısmı yaz; ekstre tutarından az olmalı.",
    closedItems: `Bu ekstrede tek tek kayıtlı ${text} harcama var; ekstre bundan az olamaz.`,
    short: usesCardTotal()
      ? `Toplam borç en az ${text} olmalı: ödenmemiş ekstre, tek tek kayıtlı harcamalar ve gelecek taksitler toplamı geçiyor.`
      : `Bu dönemde tek tek kayıtlı ${text} harcama var; dönem içi bundan az olamaz.`
  }[error];
}

// Shows what the typed numbers mean before they are saved.
function updateCardPreview() {
  const card = cards.find(item => item.id === cardUpdateId);
  if (!card) return;
  const input = cardUpdateInput();
  const today = localDate();
  const state = cardBalanceState(card, transactions, today);
  const format = value => installmentCurrency.format(value);
  document.getElementById("cardPartField").hidden = input.status !== "part";
  document.getElementById("cardPartHelp").textContent = usesCardTotal() ? "Kalanı yeni döneme geçer." : "Kalanı ödenmemiş ekstre olarak durur.";
  document.getElementById("cardTotalLabel").textContent = usesCardTotal() ? "Şu anki toplam borç (₺)" : "Dönem içi toplam (₺)";
  document.getElementById("cardFuturePart").hidden = !usesCardTotal();
  const preview = document.getElementById("cardPreview");
  const isBlank = !document.getElementById("cardTotal").value.trim();
  const plan = isBlank ? { error: "" } : planCardBalance(card, transactions, today, input);
  const lines = [];
  if (plan.error) lines.push(cardUpdateError(plan));
  else if (!isBlank) {
    lines.push(`Bu dönem ${format(plan.open + state.openOthers)}: ${formatDay(state.closeDate)} günü kesilir, ${formatDay(dueDateForMonth("transactions", { payDay: card.dueDay }, state.openMonth))} gününe kadar ödenir.`);
    const isTotal = usesCardTotal();
    const change = isTotal ? input.total - state.total : input.period - state.open - state.openOthers;
    if (state.lastUpdate && Math.abs(change) >= 0.01) lines.push(`Son girdiğinden ${format(Math.abs(change))} ${change > 0 ? "fazla" : "az"}.`);
    if (isTotal && card.limit > 0) lines.push(`Limitinden ${format(Math.max(0, card.limit - input.total))} kalır.`);
  }
  preview.hidden = !lines.length;
  preview.classList.toggle("bad", Boolean(plan.error));
  preview.textContent = lines.join(" ");
}

function renderCardKnown() {
  const state = cardBalanceState(cards.find(item => item.id === cardUpdateId), transactions, localDate());
  document.getElementById("cardTotalHelp").textContent = state.lastUpdate
    ? `Kayıtlı: ${installmentCurrency.format(usesCardTotal() ? state.total : state.open + state.openOthers)} · ${cardUpdateAge(state.lastUpdate).toLocaleLowerCase("tr")}`
    : usesCardTotal() ? "Bankanın uygulamasındaki toplam borç, kesilmiş ekstre dahil." : "Son kesimden bugüne kadar yapılan harcama. Bankada \"dönem içi\" diye yazar.";
}

function openCardUpdate(id) {
  if (!canEditWorkspace()) return;
  const due = cardUpdatesDue(cards, transactions, localDate(), 1);
  const card = cards.find(item => item.id === id) || due[0]?.card || cards[0];
  if (!card) {
    location.hash = "#cards";
    showToast("Önce kartını ekle: adı, kesim günü ve son ödeme günü yeter.");
    return;
  }
  cardUpdateId = card.id;
  const today = localDate();
  const state = cardBalanceState(card, transactions, today);
  const format = value => installmentCurrency.format(value);
  const field = value => value > 0 ? String(Math.round(value * 100) / 100).replace(".", ",") : "";
  document.getElementById("cardUpdateForm").reset();
  document.getElementById("cardUpdateChoices").innerHTML = cards.length > 1 ? cards.map(item =>
    `<button type="button" data-update-card="${escapeHtml(item.id)}" aria-pressed="${item === card}">${escapeHtml(item.name)}</button>`).join("") : "";
  document.getElementById("cardUpdateTitle").textContent = cards.length > 1 ? "Kart borcunu güncelle" : `${card.name} borcunu güncelle`;
  document.querySelector(`input[name="cardEntry"][value="${localStorage.getItem(CARD_ENTRY_KEY) === "total" ? "total" : "period"}"]`).checked = true;
  renderCardKnown();
  document.getElementById("cardSame").hidden = !state.lastUpdate;
  const closedPart = document.getElementById("cardClosedPart");
  closedPart.hidden = !state.takesClosed;
  closedPart.open = state.needsFinalAmount || usesCardTotal();
  const closedOn = statementCloseDate(card, state.closedMonth);
  document.getElementById("cardClosedTitle").textContent = `${formatDay(closedOn)} ekstresi · son ödeme ${formatDay(state.closedDueDate)}`;
  document.getElementById("cardClosed").value = field(state.closedAmount);
  document.getElementById("cardClosedHelp").textContent = state.needsFinalAmount
    ? "Kesilmeden önceki son tutar yazılı; bankadaki ekstre tutarıyla düzelt." : "Ödenmemiş ekstren yoksa burayı boş bırak.";
  if (state.closedItems.length) document.querySelector('input[name="cardClosedStatus"][value="unpaid"]').checked = true;
  document.getElementById("cardFuture").value = field(state.future);
  document.getElementById("cardFutureMonths").value = state.futureRecords.length || "";
  document.getElementById("cardMore").open = state.future > 0;
  const replaceable = findReplaceable(card, transactions, today);
  document.getElementById("cardReplacePart").hidden = !replaceable.length;
  document.getElementById("cardReplace").innerHTML = replaceable.map(item => `<label class="switch-row"><input type="checkbox" value="${escapeHtml(item.id)}" /><span>${escapeHtml(`${item.description || "Gider"} · ${format(Number(item.amount))} · ${formatDay(item.date)}`)}</span></label>`).join("");
  const others = cardUpdatesDue(cards, transactions, today, 1).filter(item => item.card !== card);
  document.getElementById("cardUpdateNext").hidden = !others.length;
  document.getElementById("cardUpdateNext").dataset.next = others[0]?.card.id || "";
  if (others.length) document.getElementById("cardUpdateNext").textContent = `Kaydet, ${others[0].card.name} kartına geç`;
  updateCardPreview();
  const dialog = document.getElementById("cardUpdate");
  if (!dialog.open) dialog.showModal();
  document.getElementById("cardTotal").focus();
}

// Writes { id, before, after } changes in one step; null means that the record does not exist.
async function writeCardChanges(ownerUid, changes) {
  if (localPreview) {
    changes.forEach(({ id, before, after }) => {
      if (before) transactions.splice(transactions.findIndex(item => item.id === id), 1);
      if (after) transactions.push({ id, ...after });
    });
    return;
  }
  const batch = db.batch();
  const reference = id => userCollection(ownerUid, "transactions").doc(id);
  changes.forEach(({ id, after }) => {
    if (after) batch.set(reference(id), after);
    else batch.delete(reference(id));
  });
  await batch.commit();
}

// The whole records before and after a plan, and how it changes the entered cash.
function cardPlanChanges(plan) {
  const wantsCash = cashSettings.auto === true;
  const plain = ({ id, ...data }) => data;
  const merged = new Map();
  plan.changes.forEach(({ record, data, isPaid }, index) => {
    const id = record?.id || `card-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`;
    const after = data && { ...(record ? plain(record) : {}), ...data, ...(isPaid ? { realized: true } : {}) };
    merged.set(id, { id, before: record ? plain(record) : null, after });
  });
  let difference = 0;
  // Money sent to the card on the way leaves the entered cash, like any other payment.
  merged.forEach(({ before, after }) => {
    if (wantsCash && !before && after?.cardBalance === "payment" && canChangeCash(difference - after.amount)) {
      after.cashTaken = after.amount;
      difference -= after.amount;
    }
  });
  const items = plan.payments.map(item => ({ ...item, record: { ...item.record, ...merged.get(item.record.id)?.after } }));
  let paid = paymentEntries(items, true, wantsCash);
  if (wantsCash && !canChangeCash(difference + paid.difference)) paid = paymentEntries(items, true, false);
  paid.entries.forEach(({ record, data }) => {
    const original = transactions.find(item => item.id === record.id);
    merged.set(record.id, { id: record.id, before: plain(original), after: { ...plain(record), ...data } });
  });
  return { changes: [...merged.values()], difference: difference + paid.difference };
}

async function saveCardUpdate(event) {
  event.preventDefault();
  const card = cards.find(item => item.id === cardUpdateId);
  const totalInput = document.getElementById("cardTotal");
  const input = cardUpdateInput();
  if (!card || !canEditWorkspace()) return;
  if (!((input.total ?? input.period) > 0) && !/^\s*0+([.,]0*)?\s*$/.test(totalInput.value)) {
    showToast("Tutarı rakamla yaz. Örneğin 12.450,90");
    totalInput.focus();
    return;
  }
  const plan = planCardBalance(card, transactions, localDate(), input);
  if (plan.error) {
    updateCardPreview();
    showToast(cardUpdateError(plan));
    return;
  }
  const next = event.submitter?.dataset.next || "";
  const buttons = [document.getElementById("cardUpdateSubmit"), document.getElementById("cardUpdateNext")];
  buttons.forEach(button => { button.disabled = true; });
  await commitCardChanges(cardPlanChanges(plan), `${card.name} ${installmentCurrency.format(input.total ?? input.period)} olarak güncellendi.`, () => {
    document.getElementById("cardUpdate").close();
    if (next) openCardUpdate(next);
  });
  buttons.forEach(button => { button.disabled = false; });
}

// Saves prepared changes, moves the entered cash with them, and offers to undo both.
async function commitCardChanges({ changes, difference }, message, done = () => {}) {
  const ownerUid = activeWorkspaceUid;
  const apply = async (items, cash) => {
    await writeCardChanges(ownerUid, items);
    if (ownerUid !== activeWorkspaceUid) return;
    if (changeCash(cash)) await flushMonthlyCashSave(localMonth());
    if (localPreview) render();
    else await loadUserData();
  };
  try {
    await apply(changes, difference);
    if (ownerUid !== activeWorkspaceUid) return;
    done();
    showToast(`${message}${difference ? ` Toplam Nakit −${installmentCurrency.format(-difference)}.` : ""}`, {
      label: "Geri al",
      run: async () => {
        if (ownerUid !== activeWorkspaceUid) return;
        try {
          await apply(changes.map(({ id, before, after }) => ({ id, before: after, after: before })), -difference);
          showToast("Geri alındı.");
        } catch (error) {
          console.error("HesapKitap card undo error:", error);
          showToast("Geri alınamadı. Lütfen tekrar dene.");
        }
      }
    });
  } catch (error) {
    console.error("HesapKitap card update error:", error);
    showToast("Kart borcu kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  }
}

// The usual way in: every card on one page, or the only card right away.
function openCardSheet() {
  if (!canEditWorkspace()) return;
  if (cards.length < 2) {
    openCardUpdate();
    return;
  }
  const today = localDate();
  const format = value => installmentCurrency.format(value);
  const field = value => value > 0 ? String(Math.round(value * 100) / 100).replace(".", ",") : "";
  document.getElementById("cardSheetList").innerHTML = cards.map((card, index) => {
    const state = cardBalanceState(card, transactions, today);
    const id = escapeHtml(card.id);
    return `<div class="card-sheet-row" data-sheet-card="${id}">
      <i class="card-debt-mark look-${index % 5 + 1}" aria-hidden="true"><svg class="icon"><use href="#icon-card"/></svg></i>
      <label class="input-field"><span>${escapeHtml(card.name)}</span><input data-sheet-period type="text" inputmode="decimal" autocomplete="off" placeholder="${escapeHtml(state.lastUpdate ? format(state.open + state.openOthers) : "0,00")}" /></label>
      <small data-sheet-hint>${escapeHtml(sheetHint(card, state))}</small>
      ${state.needsFinalAmount ? `<label class="input-field sheet-final"><span>${escapeHtml(formatDay(statementCloseDate(card, state.closedMonth)))} günü kesilen ekstre</span><input data-sheet-closed type="text" inputmode="decimal" autocomplete="off" value="${field(state.closedAmount)}" /><small class="input-help">Kesilmeden önceki son tutar yazılı; bankadakiyle düzelt.</small></label>` : ""}
    </div>`;
  }).join("");
  const dialog = document.getElementById("cardSheet");
  if (!dialog.open) dialog.showModal();
  document.querySelector("[data-sheet-period]").focus();
}

function sheetHint(card, state) {
  return `${state.lastUpdate ? cardUpdateAge(state.lastUpdate) : "Henüz girilmedi"} · kesim ${formatDay(state.closeDate)}`;
}

// Cards left empty stay as they are. Returns { plans, error }.
function readCardSheet() {
  const today = localDate();
  const plans = [];
  let failed = "";
  document.querySelectorAll("[data-sheet-card]").forEach(row => {
    const card = cards.find(item => item.id === row.dataset.sheetCard);
    const typed = row.querySelector("[data-sheet-period]").value.trim();
    const closedInput = row.querySelector("[data-sheet-closed]");
    const isClosedChanged = closedInput && closedInput.value !== closedInput.defaultValue;
    const hint = row.querySelector("[data-sheet-hint]");
    const state = cardBalanceState(card, transactions, today);
    hint.textContent = sheetHint(card, state);
    hint.classList.remove("due");
    if (!typed && !isClosedChanged) return;
    const period = typed ? parseAmount(typed) : state.open + state.openOthers;
    const isNumber = period > 0 || !typed || /^0+([.,]0*)?$/.test(typed);
    const plan = isNumber ? planCardBalance(card, transactions, today, {
      period, closed: closedInput ? parseAmount(closedInput.value) : 0, status: closedInput ? "unpaid" : ""
    }) : { error: "number" };
    if (plan.error) {
      hint.textContent = plan.error === "number" ? "Rakamla yaz. Örneğin 12.450,90" : plan.error === "short"
        ? `Tek tek kayıtlı ${installmentCurrency.format(plan.amount)} harcama var; dönem içi bundan az olamaz.` : cardUpdateError(plan);
      hint.classList.add("due");
      failed = failed || `${card.name}: ${hint.textContent}`;
      return;
    }
    const change = period - state.open - state.openOthers;
    if (state.lastUpdate && typed) hint.textContent = Math.abs(change) < 0.01 ? "Değişmedi" : `Son girdiğinden ${installmentCurrency.format(Math.abs(change))} ${change > 0 ? "fazla" : "az"}`;
    plans.push({ card, plan });
  });
  return { plans, failed };
}

function updateCardSheet() {
  const { plans } = readCardSheet();
  document.getElementById("cardSheetSubmit").textContent = plans.length ? `${plans.length} kartı kaydet` : "Kaydet";
}

async function saveCardSheet(event) {
  event.preventDefault();
  const { plans, failed } = readCardSheet();
  if (failed || !plans.length) {
    showToast(failed || "Değişen kartın yanına yeni tutarı yaz.");
    return;
  }
  const button = document.getElementById("cardSheetSubmit");
  button.disabled = true;
  await commitCardChanges(cardPlanChanges({
    changes: plans.flatMap(({ plan }) => plan.changes), payments: plans.flatMap(({ plan }) => plan.payments)
  }), plans.length > 1 ? `${plans.length} kart güncellendi.` : `${plans[0].card.name} güncellendi.`, () => document.getElementById("cardSheet").close());
  button.disabled = false;
}

// Fills the new card form from a debt record typed by hand.
function startCardFrom(recordId) {
  const record = transactions.find(item => item.id === recordId);
  if (!record || !canEditWorkspace()) return;
  closeCardEdit();
  document.getElementById("cardSource").value = recordId;
  document.getElementById("cardName").value = String(record.description || "").slice(0, 40);
  document.getElementById("cardDueDay").value = Number(recordDueDate(record).slice(8)) || "";
  document.getElementById("cardForm").scrollIntoView?.({ behavior: "smooth", block: "center" });
  document.getElementById("cardStatementDay").focus({ preventScroll: true });
}

async function convertCardRecord(cardId, recordId) {
  const card = cards.find(item => item.id === cardId);
  const record = transactions.find(item => item.id === recordId);
  if (!card || !record || !canEditWorkspace()) return;
  const data = convertToStatement(card, record, transactions, localDate());
  if (!data) {
    showToast(`${card.name} için o ayın ekstresi zaten var; kayıt olduğu gibi bırakıldı.`);
    return;
  }
  await commitCardChanges(cardPlanChanges({ changes: [{ record, data }], payments: [] }),
    `${record.description || "Kayıt"} artık ${card.name} kartına bağlı.`);
}

// Records that look like a card debt, with a way to turn each into a card or link it to one.
function renderCardSuggestions() {
  const records = findCardRecords(transactions);
  const likely = records.filter(item => item.isLikely).slice(0, 6);
  const panel = document.getElementById("cardSuggestions");
  panel.hidden = !likely.length || !canEditWorkspace();
  const today = localDate();
  const free = cards.filter(card => !cardBalanceState(card, transactions, today).isTracked);
  document.getElementById("cardSuggestionList").innerHTML = panel.hidden ? "" : likely.map(({ record }) => {
    const id = escapeHtml(record.id);
    return `<div class="card-suggestion"><div><strong>${escapeHtml(record.description || "Gider")}</strong><small>${escapeHtml(`${installmentCurrency.format(Number(record.amount))} · ${formatDay(recordDueDate(record))}`)}</small></div>
      ${free.map(card => `<button class="table-action" type="button" data-convert-card="${escapeHtml(card.id)}" data-convert-record="${id}">${escapeHtml(card.name)} kartına bağla</button>`).join("")}
      <button class="table-action" type="button" data-card-from="${id}">Yeni kart yap</button></div>`;
  }).join("");
  setSelectOptions(document.getElementById("cardSource"), `<option value="">Hayır, sıfırdan başlıyorum</option>${records.slice(0, 60).map(({ record }) =>
    `<option value="${escapeHtml(record.id)}">${escapeHtml(`${record.description || "Gider"} · ${currency.format(Number(record.amount))} · ${formatDay(recordDueDate(record))}`)}</option>`).join("")}`, "");
}

// The line of updates in the open period, with its table.
function renderCardHistory(state) {
  if (!state.updates.length) return "";
  const format = value => installmentCurrency.format(value);
  const rows = [...state.updates].reverse().map((item, index, list) => {
    const previous = list[index + 1];
    const change = previous ? item.amount + (item.paid || 0) - previous.amount : 0;
    return `<div><dt>${escapeHtml(formatDay(item.date))}</dt><dd>${escapeHtml(format(item.amount))}${previous && Math.abs(change) >= 0.01 ? ` <small>${change > 0 ? "+" : "−"}${escapeHtml(format(Math.abs(change)))}</small>` : ""}</dd></div>`;
  });
  return `<details class="month-details card-statements"><summary>Bu dönemin güncellemeleri (${state.updates.length})</summary>${sparkline(state.updates.map(item => item.amount), 240, 44)}<dl class="card-dates">${rows.join("")}</dl></details>`;
}

// Card debts on the overview.
function renderCardPanel() {
  const today = localDate();
  const format = value => currency.format(value);
  const panel = document.getElementById("cardPanel");
  const hasSuggestions = canEditWorkspace() && findCardRecords(transactions).some(item => item.isLikely);
  panel.hidden = cards.length === 0 && !hasSuggestions;
  if (panel.hidden) return;
  document.getElementById("cardPanelAll").hidden = !canEditWorkspace() || cards.length === 0;
  document.getElementById("cardPanelAll").textContent = cards.length > 1 ? "Kartları güncelle" : "Güncelle";
  document.getElementById("cardPanelHint").hidden = !hasSuggestions;
  const due = cardUpdatesDue(cards, transactions, today);
  const rows = cards.map(card => ({ card, state: cardBalanceState(card, transactions, today) }));
  document.getElementById("cardPanelTotal").textContent = format(rows.reduce((total, { state }) => total + state.total, 0));
  document.getElementById("cardPanelList").innerHTML = rows.map(({ card, state }) => {
    const ask = due.find(item => item.card === card);
    const percent = card.limit > 0 ? state.total / card.limit * 100 : 0;
    const detail = ask?.kind === "final" ? "Ekstre kesildi, tutarını gir" : cardUpdateAge(state.lastUpdate);
    const closed = state.closedAmount > 0 ? `${format(state.closedAmount)} kesilmiş ekstre, son gün ${dayLabel(state.closedDueDate)}` : "";
    return `<div class="card-debt">
      <i class="card-debt-mark look-${cards.indexOf(card) % 5 + 1}" aria-hidden="true"><svg class="icon"><use href="#icon-card"/></svg></i>
      <div class="card-debt-name"><strong>${escapeHtml(card.name)}</strong><small class="${ask ? "due" : ""}">${escapeHtml(detail)}</small>${closed ? `<small>${escapeHtml(closed)}</small>` : ""}</div>
      <b>${escapeHtml(format(state.total))}</b>
      ${canEditWorkspace() ? `<button class="table-action" type="button" data-update-card="${escapeHtml(card.id)}">Güncelle</button>` : ""}
      ${card.limit > 0 ? `<div class="category-bar${percent >= 100 ? " over" : percent >= 80 ? " near" : ""}"><span style="width: ${Math.min(percent, 100)}%"></span></div>` : ""}
    </div>`;
  }).join("");
}

function bindCardUpdateEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  const dialog = document.getElementById("cardUpdate");
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-update-card]");
    if (button) openCardUpdate(button.dataset.updateCard);
  });
  on("cardUpdateForm", "submit", saveCardUpdate);
  on("cardUpdateForm", "input", updateCardPreview);
  on("cardSame", "click", () => {
    const state = cardBalanceState(cards.find(item => item.id === cardUpdateId), transactions, localDate());
    document.getElementById("cardTotal").value = String(Math.round((usesCardTotal() ? state.total : state.open + state.openOthers) * 100) / 100).replace(".", ",");
    updateCardPreview();
  });
  document.querySelectorAll('input[name="cardEntry"]').forEach(input => input.addEventListener("change", () => {
    try {
      localStorage.setItem(CARD_ENTRY_KEY, input.value);
    } catch {
      // The choice still holds while the window is open.
    }
    if (usesCardTotal()) document.getElementById("cardClosedPart").open = true;
    renderCardKnown();
    updateCardPreview();
  }));
  document.addEventListener("click", event => {
    if (event.target.closest("[data-update-cards]")) openCardSheet();
    const convert = event.target.closest("[data-convert-record]");
    if (convert) convertCardRecord(convert.dataset.convertCard, convert.dataset.convertRecord);
    const source = event.target.closest("[data-card-from]");
    if (source) startCardFrom(source.dataset.cardFrom);
  });
  on("cardSheetForm", "submit", saveCardSheet);
  on("cardSheetForm", "input", updateCardSheet);
  on("cardSheetClose", "click", () => document.getElementById("cardSheet").close());
  on("cardSheet", "click", event => {
    if (event.target.id === "cardSheet") event.target.close();
  });
  on("cardSource", "change", event => startCardFrom(event.target.value));
  on("cardUpdateClose", "click", () => dialog.close());
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
}
