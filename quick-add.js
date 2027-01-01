// The + button: a short form for an expense made just now.

// Accepts "1.250,50", "12.5", and sums such as "120+45,5". Returns 0 when it is not an amount.
function parseAmount(text) {
  const total = String(text).replace(/[₺\s]/g, "").split("+").filter(Boolean).reduce((sum, part) => {
    const plain = part.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(part) ? part.replaceAll(".", "") : part;
    return sum + (/^\d+([.,]\d*)?$/.test(plain) ? Number(plain.replace(",", ".")) : NaN);
  }, 0);
  return Number.isFinite(total) ? Math.round(total * 100) / 100 : 0;
}

function updateQuickAdd() {
  const card = selectedCard("quickPayment");
  const amount = parseAmount(document.getElementById("quickAmount").value);
  const payment = document.getElementById("quickPayment").value;
  const installments = card ? Number(document.getElementById("quickInstallments").value) || 1 : 1;
  document.getElementById("quickInstallmentsField").hidden = !card;
  const hints = [];
  if (document.getElementById("quickAmount").value.includes("+") && amount > 0) hints.push(`Toplam ${installmentCurrency.format(amount)}`);
  if (card) {
    if (installments > 1 && amount > 0) hints.push(`${installments} × ${installmentCurrency.format(amount / installments)}`);
    hints.push(`${monthLabel(cardDueMonth(card, localDate()), true)} ekstresinde ödenir`);
  } else if (payment === "cash" && monthlyCashByMonth[localMonth()] != null) {
    hints.push("Toplam Nakit'ten düşülür");
  }
  const hint = document.getElementById("quickHint");
  hint.hidden = hints.length === 0;
  hint.textContent = hints.join(" · ");
}

function openQuickAdd() {
  if (!canEditWorkspace()) return;
  const payment = document.getElementById("quickPayment").value;
  document.getElementById("quickForm").reset();
  document.getElementById("quickPayment").value = payment;
  renderFrequentExpenses();
  updateQuickAdd();
  const dialog = document.getElementById("quickAdd");
  if (!dialog.open) dialog.showModal();
  document.getElementById("quickAmount").focus();
}

function renderFrequentExpenses() {
  const container = document.getElementById("quickFrequent");
  const records = frequentExpenses(transactions, localDate());
  container.hidden = records.length === 0;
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
  const today = localDate();
  const card = selectedCard("quickPayment");
  const isPaid = document.getElementById("quickPayment").value === "cash";
  const categoryId = document.getElementById("quickCategory").value;
  const installments = card ? Math.max(1, Number(document.getElementById("quickInstallments").value) || 1) : 1;
  const record = {
    type: "expense",
    date: today,
    budgetMonth: card ? cardDueMonth(card, today) : localMonth(),
    description: document.getElementById("quickDescription").value.trim()
      || categories.find(item => item.id === categoryId)?.name || "Harcama",
    categoryId,
    cardId: card?.id || "",
    realized: isPaid,
    amount,
    installmentInputMode: "total",
    installments,
    payDay: card?.dueDay || null
  };
  const button = document.getElementById("quickSubmit");
  button.disabled = true;
  try {
    const hasCash = isPaid && monthlyCashByMonth[localMonth()] >= amount;
    if (hasCash) record.cashTaken = amount;
    if (localPreview) transactions.push({ id: `preview-${Date.now()}`, ...record });
    else await collection("transactions").add({ ...record, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
    if (hasCash) {
      changeCash(-amount);
      await flushMonthlyCashSave(localMonth());
    }
    document.getElementById("quickAdd").close();
    if (localPreview) render();
    else await loadUserData();
    showToast(`${record.description} ${installmentCurrency.format(amount)} kaydedildi.`);
  } catch (error) {
    console.error("HesapKitap quick add error:", error);
    showToast("Kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    button.disabled = false;
  }
}

function bindQuickAddEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  const dialog = document.getElementById("quickAdd");
  on("quickAddButton", "click", openQuickAdd);
  on("quickForm", "submit", saveQuickAdd);
  on("quickForm", "input", updateQuickAdd);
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
