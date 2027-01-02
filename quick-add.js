// The + button: a short form for an expense or income. One with a later date waits to be paid or received.

// Accepts "1.250,50", "12.5", and sums such as "120+45,5". Returns 0 when it is not an amount.
function parseAmount(text) {
  const total = String(text).replace(/[₺\s]/g, "").split("+").filter(Boolean).reduce((sum, part) => {
    const plain = part.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(part) ? part.replaceAll(".", "") : part;
    return sum + (/^\d+([.,]\d*)?$/.test(plain) ? Number(plain.replace(",", ".")) : NaN);
  }, 0);
  return Number.isFinite(total) ? Math.round(total * 100) / 100 : 0;
}

function quickType() {
  return document.querySelector('input[name="quickType"]:checked').value;
}

function updateQuickAdd() {
  const isIncome = quickType() === "income";
  const card = isIncome ? undefined : selectedCard("quickPayment");
  const amount = parseAmount(document.getElementById("quickAmount").value);
  const payment = document.getElementById("quickPayment").value;
  const date = document.getElementById("quickDate").value || localDate();
  const installments = card ? Number(document.getElementById("quickInstallments").value) || 1 : 1;
  const isLater = date > localDate();
  document.getElementById("quickPaymentLabel").textContent = isLater ? "Nasıl ödeyeceksin?" : "Nasıl ödedin?";
  document.querySelectorAll("[data-quick-expense]").forEach(element => { element.hidden = isIncome; });
  document.getElementById("quickInstallmentsField").hidden = !card;
  document.querySelectorAll("[data-quick-day]").forEach(button =>
    button.setAttribute("aria-pressed", String(quickDay(button.dataset.quickDay) === date)));
  const hints = [];
  if (document.getElementById("quickAmount").value.includes("+") && amount > 0) hints.push(`Toplam ${installmentCurrency.format(amount)}`);
  if (card) {
    if (installments > 1 && amount > 0) hints.push(`${installments} × ${installmentCurrency.format(amount / installments)}`);
    hints.push(`${monthLabel(cardDueMonth(card, date), true)} ekstresinde ödenir`);
  } else if (isLater) {
    hints.push(`${formatDay(date)} için ${isIncome ? "beklenen gelir" : "bekleyen ödeme"} olarak eklenir; Toplam Nakit şimdi değişmez`);
  } else if ((isIncome || payment === "cash") && monthlyCashByMonth[localMonth()] != null) {
    hints.push(!date.startsWith(localMonth()) ? "Geçmiş ay olduğu için Toplam Nakit değişmez"
      : isIncome ? "Toplam Nakit'e eklenir" : "Toplam Nakit'ten düşülür");
  }
  const hint = document.getElementById("quickHint");
  hint.hidden = hints.length === 0;
  hint.textContent = hints.join(" · ");
}

function quickDay(daysAgo) {
  if (daysAgo === "month") {
    const today = localDate();
    return dueDateForMonth("transactions", { payDay: Number(today.slice(8)) }, monthOffset(today.slice(0, 7), 1));
  }
  const date = new Date();
  date.setDate(date.getDate() - Number(daysAgo));
  return localDate(date);
}

function openQuickAdd() {
  if (!canEditWorkspace()) return;
  const payment = document.getElementById("quickPayment").value;
  document.getElementById("quickForm").reset();
  document.getElementById("quickPayment").value = payment;
  document.getElementById("quickDate").value = localDate();
  renderFrequentExpenses();
  updateQuickAdd();
  const dialog = document.getElementById("quickAdd");
  if (!dialog.open) dialog.showModal();
  document.getElementById("quickAmount").focus();
}

function renderFrequentExpenses() {
  const container = document.getElementById("quickFrequent");
  const records = frequentExpenses(transactions, localDate());
  container.hidden = records.length === 0 || quickType() === "income";
  container.replaceChildren(...records.map(record => {
    const button = htmlElement("button", { text: `${record.description} ${installmentCurrency.format(Number(record.amount))}` });
    button.type = "button";
    button.addEventListener("click", () => {
      fillQuickAdd({ amount: Number(record.amount), description: record.description });
      document.getElementById("quickCategory").value = findCategory(record)?.id || "";
      document.getElementById("quickPayment").value = cards.some(card => card.id === record.cardId) ? `card:${record.cardId}` : "cash";
      updateQuickAdd();
      document.getElementById("quickAmount").select();
    });
    return button;
  }));
}

function fillQuickAdd({ amount, description, installments = 1 }) {
  document.querySelector('input[name="quickType"][value="expense"]').checked = true;
  document.getElementById("quickAmount").value = amount ? String(amount).replace(".", ",") : "";
  document.getElementById("quickInstallments").value = installments;
  document.getElementById("quickDescription").value = description;
  document.getElementById("quickCategory").value = "";
  suggestQuickCategory();
  updateQuickAdd();
}

// The text is read on this device only; it is not sent or saved.
function fillFromBankMessage(text) {
  const expense = parseBankMessage(text);
  const message = normalizeText(text);
  const card = cards.find(item => message.includes(normalizeText(item.name)));
  if (card) document.getElementById("quickPayment").value = `card:${card.id}`;
  fillQuickAdd(expense);
  showToast(expense.amount ? "Mesajdan okundu; kontrol edip kaydet." : "Mesajda tutar bulunamadı. Kendin yazabilirsin.");
}

async function pasteBankMessage() {
  try {
    const text = await navigator.clipboard.readText();
    if (text.trim()) fillFromBankMessage(text);
    else showToast("Önce bankanın mesajını kopyala.");
  } catch (error) {
    console.warn("HesapKitap clipboard was not read:", error.name);
    showToast("Kopyalanan metin okunamadı. Tarayıcının pano iznini ver.");
  }
}

// Android's share menu hands the text to the service worker, which keeps it here until it is read.
async function openSharedText() {
  if (!window.caches) return;
  const cache = await caches.open("shared-text");
  const response = await cache.match("text");
  if (!response) return;
  await cache.delete("text");
  const text = await response.text();
  if (!canEditWorkspace()) return;
  openQuickAdd();
  fillFromBankMessage(text);
}

let speech = null;

function toggleSpeech() {
  const button = document.getElementById("quickSpeak");
  if (speech) {
    speech.stop();
    return;
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  speech = new Recognition();
  speech.lang = "tr-TR";
  button.setAttribute("aria-pressed", "true");
  speech.onresult = event => fillQuickAdd(parseSpokenExpense(event.results[0][0].transcript));
  speech.onerror = event => showToast(event.error === "not-allowed"
    ? "Mikrofon izni verilmedi."
    : event.error === "no-speech" ? "Ses duyulmadı. Tekrar dene." : "Ses anlaşılamadı. Tekrar dene.");
  speech.onend = () => {
    speech = null;
    button.setAttribute("aria-pressed", "false");
  };
  speech.start();
}

function suggestQuickCategory() {
  const description = normalizeText(document.getElementById("quickDescription").value);
  const select = document.getElementById("quickCategory");
  if (!description || select.value) return;
  const match = expenseRecords().find(({ record }) => normalizeText(record.description) === description && findCategory(record));
  if (match) select.value = match.record.categoryId;
}

async function saveQuickAdd(event) {
  event.preventDefault();
  const amountInput = document.getElementById("quickAmount");
  const amount = parseAmount(amountInput.value);
  if (!(amount > 0)) {
    showToast("Tutarı rakamla yaz. Örneğin 250 ya da 120+45,50");
    amountInput.focus();
    return;
  }
  const isIncome = quickType() === "income";
  const addsMore = event.submitter?.id === "quickSubmitMore";
  const date = document.getElementById("quickDate").value || localDate();
  const card = isIncome ? undefined : selectedCard("quickPayment");
  const isPaid = date <= localDate() && (isIncome || document.getElementById("quickPayment").value === "cash");
  const categoryId = isIncome ? "" : document.getElementById("quickCategory").value;
  const installments = card ? Math.max(1, Number(document.getElementById("quickInstallments").value) || 1) : 1;
  const record = {
    type: isIncome ? "income" : "expense",
    date,
    budgetMonth: card ? cardDueMonth(card, date) : date.slice(0, 7),
    description: document.getElementById("quickDescription").value.trim()
      || categories.find(item => item.id === categoryId)?.name || (isIncome ? "Gelir" : "Harcama"),
    categoryId,
    cardId: card?.id || "",
    realized: isPaid,
    amount,
    installmentInputMode: "total",
    installments,
    payDay: card?.dueDay || null
  };
  const isKnown = transactions.some(item => item.type === record.type && item.date === date
    && Number(item.amount) === amount && normalizeText(item.description) === normalizeText(record.description));
  if (isKnown && !confirm(`${record.description} ${installmentCurrency.format(amount)} bu tarihte zaten kayıtlı. Yine de eklensin mi?`)) return;
  const buttons = [document.getElementById("quickSubmit"), document.getElementById("quickSubmitMore")];
  buttons.forEach(button => { button.disabled = true; });
  try {
    const cashTaken = isIncome ? -amount : amount;
    const movesCash = isPaid && date.startsWith(localMonth()) && canChangeCash(-cashTaken);
    if (movesCash) record.cashTaken = cashTaken;
    let id = `preview-${Date.now()}`;
    if (localPreview) transactions.push({ id, ...record });
    else ({ id } = await collection("transactions").add({ ...record, createdAt: firebase.firestore.FieldValue.serverTimestamp() }));
    if (movesCash) {
      changeCash(-cashTaken);
      await flushMonthlyCashSave(localMonth());
    }
    if (!addsMore) document.getElementById("quickAdd").close();
    if (localPreview) render();
    else await loadUserData();
    if (addsMore) openQuickAdd();
    const ownerUid = activeWorkspaceUid;
    showToast(`${record.description} ${installmentCurrency.format(amount)} kaydedildi.`, {
      label: "Geri al",
      run: () => ownerUid === activeWorkspaceUid && runSelection(() => deleteTransactions([{ ...record, id }]))
    });
  } catch (error) {
    console.error("HesapKitap quick add error:", error);
    showToast("Kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

function bindQuickAddEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  const dialog = document.getElementById("quickAdd");
  // On the savings page the + button records a purchase, on the cards page a debt.
  on("quickAddButton", "click", () => location.hash === "#savings" ? openSavingForm()
    : location.hash === "#journal" ? openJournalExpense()
    : location.hash === "#cards" && cards.length ? openCardSheet() : openQuickAdd());
  on("quickForm", "submit", saveQuickAdd);
  on("quickForm", "input", updateQuickAdd);
  document.querySelectorAll('input[name="quickType"]').forEach(input => input.addEventListener("change", renderFrequentExpenses));
  on("quickCardDebt", "click", () => {
    dialog.close();
    openCardSheet();
  });
  document.querySelectorAll("[data-quick-day]").forEach(button => button.addEventListener("click", () => {
    document.getElementById("quickDate").value = quickDay(button.dataset.quickDay);
    updateQuickAdd();
  }));
  on("quickDescription", "change", suggestQuickCategory);
  on("quickPaste", "click", pasteBankMessage);
  on("quickSpeak", "click", toggleSpeech);
  document.getElementById("quickSpeak").hidden = !(window.SpeechRecognition || window.webkitSpeechRecognition);
  dialog.addEventListener("close", () => speech?.abort());
  on("quickClose", "click", () => dialog.close());
  on("quickPlus", "click", () => {
    const input = document.getElementById("quickAmount");
    if (input.value && !input.value.endsWith("+")) input.value += "+";
    input.focus();
    updateQuickAdd();
  });
  // A click on the dialog itself is on its backdrop.
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
}
