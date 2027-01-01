// The + button: a short form for an expense made just now.

// Accepts "1.250,50", "12.5", and sums such as "120+45,5". Returns 0 when it is not an amount.
function parseAmount(text) {
  const total = String(text).replace(/[₺\s]/g, "").split("+").filter(Boolean).reduce((sum, part) => {
    const plain = part.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(part) ? part.replaceAll(".", "") : part;
    return sum + (/^\d+([.,]\d*)?$/.test(plain) ? Number(plain.replace(",", ".")) : NaN);
  }, 0);
  return Number.isFinite(total) ? Math.round(total * 100) / 100 : 0;
}

// Changes this month's entered cash. Returns false when there is none or not enough.
function changeCash(difference) {
  const month = localMonth();
  if (monthlyCashByMonth[month] == null) return false;
  const amount = Math.round((monthlyCashByMonth[month] + difference) * 100) / 100;
  if (amount < 0) return false;
  monthlyCashByMonth[month] = amount;
  scheduleMonthlyCashSave(month, amount);
  return true;
}

// Gives back what the record took from the entered cash. "cashTaken" is that amount.
function returnCash(record) {
  return Number(record?.cashTaken) ? changeCash(Number(record.cashTaken)) : false;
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
  updateQuickAdd();
  document.getElementById("quickAdd").showModal();
  document.getElementById("quickAmount").focus();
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
