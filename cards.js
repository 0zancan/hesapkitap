// Credit cards: statement day, due day, and limit. Calculations are in notifier/finance.js.

let cards = [];
let cardsLoaded = false;
let editingCardId = null;

function resetCards() {
  cards = [];
  cardsLoaded = false;
  closeCardEdit();
}

function renderCards() {
  const format = value => installmentCurrency.format(value);
  const today = localDate();
  document.querySelectorAll("[data-card-select]").forEach(select => {
    setSelectOptions(select, `${select.dataset.cardSelect}${cards.map(card =>
      `<option value="card:${escapeHtml(card.id)}">${escapeHtml(card.name)}</option>`).join("")}`, select.dataset.cardDefault);
  });
  const best = bestCardToday(cards, transactions, today);
  const bestText = document.getElementById("bestCard");
  bestText.hidden = !best;
  if (best) bestText.textContent = `Bugün ${best.card.name} ile alışveriş yaparsan ${formatDay(best.dueDate)} günü ödersin; ${best.days} gün vaden olur.`;
  renderCardSuggestions();
  document.getElementById("cardSheetButton").hidden = cards.length < 2 || !canEditWorkspace();
  document.getElementById("cardList").innerHTML = cards.map((card, index) => {
    const summary = summarizeCard(card, transactions, today);
    const percent = card.limit > 0 ? summary.used / card.limit * 100 : 0;
    const level = percent >= 100 ? " over" : percent >= 80 ? " near" : "";
    const state = cardBalanceState(card, transactions, today);
    const isLate = summary.dueDate && summary.dueDate < today;
    const id = escapeHtml(card.id);
    const openMonth = cardDueMonth(card, today);
    const statements = new Map();
    cardPayments(card, transactions).filter(item => item.month > openMonth)
      .forEach(item => statements.set(item.month, (statements.get(item.month) || 0) + item.amount));
    return `<div class="category-row card-row">
      <div class="bank-card look-${index % 5 + 1}">
        <div class="bank-card-top"><strong>${escapeHtml(card.name)}</strong><i class="bank-card-chip" aria-hidden="true"></i></div>
        <div class="bank-card-used"><small>Toplam borç${card.limit > 0 ? ` · %${Math.round(percent)} dolu` : ""}</small><b>${escapeHtml(format(summary.used))}</b></div>
        ${card.limit > 0 ? `<div class="category-bar${level}"><span style="width: ${Math.min(percent, 100)}%"></span></div>
        <span class="bank-card-limit">${escapeHtml(`Limit ${format(card.limit)} · kullanılabilir ${format(card.limit - summary.used)}`)}</span>` : ""}
      </div>
      <dl class="card-dates">
        <div><dt>Ödenecek ekstre</dt><dd${isLate ? ' class="late"' : ""}>${summary.dueAmount > 0 ? escapeHtml(`${format(summary.dueAmount)} · ${isLate ? "son gün geçti" : "son gün"} ${formatDay(summary.dueDate)}`) : "Yok"}</dd></div>
        <div><dt>Bu dönem</dt><dd>${escapeHtml(`${format(summary.openAmount)} · son ödeme ${formatDay(summary.openDueDate)}`)}</dd></div>
        <div><dt>Hesap kesimi</dt><dd>${escapeHtml(formatDay(summary.statementDate))}</dd></div>
        ${state.projected ? `<div><dt>Kesimde tahmini ekstre</dt><dd>${escapeHtml(currency.format(state.projected + state.openOthers))}</dd></div>` : ""}
        ${state.isTracked ? `<div><dt>Borç bilgisi</dt><dd>${escapeHtml(cardUpdateAge(state.lastUpdate))}</dd></div>` : ""}
      </dl>
      ${renderCardHistory(state)}
      ${statements.size ? `<details class="month-details card-statements"><summary>Sonraki ekstreler (${statements.size})</summary><dl class="card-dates">${[...statements].slice(0, 12).map(([month, amount]) =>
        `<div><dt>${escapeHtml(longMonthLabel(month))}</dt><dd>${escapeHtml(format(amount))}</dd></div>`).join("")}</dl></details>` : ""}
      ${canEditWorkspace() ? `<div class="row-actions card-actions">
        <button class="primary-button card-update-button" type="button" data-update-card="${id}">Dönem içini güncelle</button>
        ${summary.dueAmount > 0 ? `<button class="table-action" type="button" data-card-action="pay" data-id="${id}">Ekstreyi ödedim</button>` : ""}
        <button class="table-action" type="button" data-card-action="edit" data-id="${id}">Düzenle</button>
        <button class="table-action delete" type="button" data-card-action="delete" data-id="${id}">Sil</button>
      </div>` : ""}
    </div>`;
  }).join("") || '<p class="empty-list">Henüz kart eklenmedi. Aşağıdan ilk kartını ekle.</p>';
}

async function saveCards(items, message) {
  if (!canEditWorkspace()) return false;
  if (!cardsLoaded) {
    showToast("Kartlar yüklenemediği için değiştirilemiyor. Sayfayı yenile.");
    return false;
  }
  const ownerUid = activeWorkspaceUid;
  try {
    if (!localPreview) await userCollection(ownerUid, "settings").doc("cards").set({ items });
    if (ownerUid === activeWorkspaceUid) {
      cards = items;
      render();
    }
    showToast(message);
    return true;
  } catch (error) {
    console.error("HesapKitap card save error:", error);
    showToast("Kart kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
    return false;
  }
}

async function submitCard(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const value = id => document.getElementById(id).value;
  const card = {
    id: editingCardId || crypto.randomUUID(),
    name: value("cardName").trim(),
    limit: Number(value("cardLimit")) || null,
    statementDay: Number(value("cardStatementDay")),
    dueDay: Number(value("cardDueDay"))
  };
  if (!card.name) {
    showToast("Kart adı boş olamaz.");
    return;
  }
  const previous = cards.find(item => item.id === card.id);
  const sourceId = previous ? "" : value("cardSource");
  const items = previous ? cards.map(item => item === previous ? card : item) : [...cards, card];
  if (!await saveCards(items, previous ? "Kart kaydedildi." : "Kart eklendi.")) return;
  closeCardEdit();
  if (sourceId) await convertCardRecord(card.id, sourceId);
  if (!previous || previous.dueDay === card.dueDay) return;
  // Purchases carry the payment day themselves.
  try {
    await updateRecords(transactions.filter(item => item.cardId === card.id)
      .map(record => ({ kind: "transactions", record, data: { payDay: card.dueDay } })));
    render();
  } catch (error) {
    console.error("HesapKitap card due day update error:", error);
    showToast("Eski harcamaların ödeme günü güncellenemedi. Kartı tekrar kaydet.");
  }
}

function closeCardEdit() {
  editingCardId = null;
  document.getElementById("cardForm").reset();
  document.getElementById("cardSubmit").textContent = "Kart ekle";
  document.getElementById("cancelCardEdit").hidden = true;
  document.getElementById("cardSourceField").hidden = false;
}

async function handleCardAction({ cardAction, id }) {
  const card = cards.find(item => item.id === id);
  if (!card) return;
  if (cardAction === "edit") {
    editingCardId = id;
    document.getElementById("cardName").value = card.name;
    document.getElementById("cardLimit").value = card.limit || "";
    document.getElementById("cardStatementDay").value = card.statementDay;
    document.getElementById("cardDueDay").value = card.dueDay;
    document.getElementById("cardSubmit").textContent = "Değişiklikleri kaydet";
    document.getElementById("cancelCardEdit").hidden = false;
    document.getElementById("cardSourceField").hidden = true;
    document.getElementById("cardForm").scrollIntoView?.({ behavior: "smooth", block: "center" });
    return;
  }
  if (cardAction === "delete") {
    if (!confirm(`${card.name} silinsin mi? Bu kartla girdiğin harcamalar silinmez, ayrı ayrı ödeme olarak görünür.`)) return;
    if (editingCardId === id) closeCardEdit();
    await saveCards(cards.filter(item => item.id !== id), "Kart silindi.");
    return;
  }
  const { due, dueAmount } = summarizeCard(card, transactions, localDate());
  if (confirm(`${card.name} için ${installmentCurrency.format(dueAmount)} ödendi olarak işaretlensin mi?`)) {
    await payCardItems(due);
  }
}

async function payCardItems(items) {
  try {
    await setPaid(items, true, "Ekstre ödendi olarak işaretlendi.");
  } catch (error) {
    console.error("HesapKitap card payment error:", error);
    showToast("Ekstre işaretlenemedi. Lütfen tekrar dene.");
    render();
  }
}

// From the checkbox of a statement on the overview.
function payCardStatement(input) {
  const card = cards.find(item => item.id === input.dataset.realizedCard);
  if (!card || !canEditWorkspace()) return;
  input.disabled = true;
  payCardItems(cardPayments(card, transactions).filter(item => item.month === input.dataset.cardMonth));
}

function selectedCard(selectId) {
  const { value } = document.getElementById(selectId);
  return cards.find(card => value === `card:${card.id}`);
}

// A card purchase is paid in the month its statement is due.
function applyCardToTransactionForm() {
  const card = selectedCard("transactionCard");
  const date = document.getElementById("transactionDate").value;
  if (!transactionBudgetMonthCustomized && date) {
    document.getElementById("transactionBudgetMonth").value = card ? cardDueMonth(card, date) : date.slice(0, 7);
  }
  updateInstallmentEntry();
}

function bindCardEvents() {
  document.getElementById("cardForm").addEventListener("submit", submitCard);
  document.getElementById("cancelCardEdit").addEventListener("click", closeCardEdit);
  document.getElementById("cardList").addEventListener("click", event => {
    const button = event.target.closest("[data-card-action]");
    if (button) handleCardAction(button.dataset);
  });
  document.getElementById("transactionCard").addEventListener("change", applyCardToTransactionForm);
  document.getElementById("transactionDate").addEventListener("change", () => {
    if (selectedCard("transactionCard")) applyCardToTransactionForm();
  });
  document.addEventListener("change", event => {
    if (event.target.matches("[data-realized-card]")) payCardStatement(event.target);
  });
}
