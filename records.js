// The record list on the overview: filters, sorting, totals, and working on several records at once.

const RECORDS_PER_PAGE = 50;
const RECORD_FILTERS = {
  transactionSearch: "", transactionMonthFilter: "all", transactionCategoryFilter: "all",
  transactionTypeFilter: "all", transactionCardFilter: "all"
};
let shownRecords = RECORDS_PER_PAGE;
let selectingRecords = false;
let selectedRecords = new Set();

function clearTransactionFilters() {
  Object.entries(RECORD_FILTERS).forEach(([id, value]) => { document.getElementById(id).value = value; });
  document.getElementById("hideRealizedTransactions").checked = false;
  shownRecords = RECORDS_PER_PAGE;
}

function hasTransactionFilter() {
  return document.getElementById("hideRealizedTransactions").checked
    || Object.entries(RECORD_FILTERS).some(([id, value]) => document.getElementById(id).value !== value);
}

// With a month chosen, an installment purchase counts with that month's installment.
function shownAmount(record, month) {
  return month !== "all" && record.type === "expense" ? transactionExpenseForMonth(record, month) : Number(record.amount) || 0;
}

// The payment a record stands for in the list: that of the chosen month, else its next unpaid one.
// Returns { month, date, isDone }; the date is "" when no day is known.
function recordPayment(record, month) {
  const months = record.type === "expense" ? transactionInstallmentMonths(record) : [];
  const shown = (months.includes(month) ? month : months.find(item => !isTransactionRealizedForMonth(record, item)) || months.at(-1))
    || transactionBudgetMonth(record);
  const card = record.type === "expense" && record.cardBalance !== "payment" && cards.find(item => item.id === record.cardId);
  return {
    month: shown,
    date: shown ? dueDateForMonth("transactions", card ? { ...record, payDay: card.dueDay } : record, shown) : record.date || "",
    isDone: months.length > 1 ? isTransactionRealizedForMonth(record, shown) : record.realized === true
  };
}

// What waits to be paid comes first, the nearest day on top; then what is done, the latest on top.
function sortByPayment(records, month) {
  const payments = new Map(records.map(record => [record, recordPayment(record, month)]));
  const key = record => payments.get(record).date || `${payments.get(record).month}-99`;
  return records.sort((a, b) => {
    const isDone = payments.get(a).isDone;
    return isDone - payments.get(b).isDone || (isDone ? -1 : 1) * key(a).localeCompare(key(b));
  });
}

function filteredTransactions() {
  const value = id => document.getElementById(id).value;
  const month = value("transactionMonthFilter");
  const category = value("transactionCategoryFilter");
  const type = value("transactionTypeFilter");
  const card = value("transactionCardFilter");
  const hideRealized = document.getElementById("hideRealizedTransactions").checked;
  const words = normalizeText(value("transactionSearch")).split(/\s+/).filter(Boolean);
  const [field, direction] = value("transactionSort").split("-");
  const sign = direction === "asc" ? 1 : -1;
  const found = transactions
    .filter(item => month === "all" || (item.type === "expense"
      ? transactionInstallmentMonths(item).includes(month)
      : transactionBudgetMonth(item) === month))
    .filter(item => type === "all" || (item.type === "income") === (type === "income"))
    .filter(item => category === "all"
      || (item.type !== "income" && (findCategory(item)?.id || "") === category))
    .filter(item => card === "all" || (item.type !== "income" && item.cardId === card))
    .filter(item => !hideRealized || (month === "all"
      ? !isTransactionFullyRealized(item)
      : !isTransactionRealizedForMonth(item, month)))
    .filter(item => matchesSearch(item, words));
  return field === "due" ? sortByPayment(found, month) : found.sort((a, b) => sign * (field === "amount"
      ? shownAmount(a, month) - shownAmount(b, month)
      : String(a.date).localeCompare(String(b.date))));
}

function renderRecordSummary(records) {
  const month = document.getElementById("transactionMonthFilter").value;
  const sum = type => records.filter(item => (item.type === "income") === (type === "income"))
    .reduce((total, item) => total + shownAmount(item, month), 0);
  const [income, expense] = [sum("income"), sum("expense")];
  const format = value => installmentCurrency.format(value);
  document.getElementById("transactionTotals").textContent = records.length
    ? [...(income ? [`Gelir ${format(income)}`] : []), ...(expense ? [`Gider ${format(expense)}`] : []),
      ...(income && expense ? [`Fark ${format(income - expense)}`] : [])].join(" · ")
    : "";
  document.getElementById("clearTransactionFilters").hidden = !hasTransactionFilter();
  document.getElementById("downloadFiltered").hidden = records.length === 0;
  const cardFilter = document.getElementById("transactionCardFilter");
  cardFilter.closest("label").hidden = cards.length === 0;
  const more = document.getElementById("showMoreRecords");
  more.hidden = records.length <= shownRecords;
  more.textContent = `Daha fazla göster (${records.length - shownRecords} kayıt daha)`;
}

function renderCardFilter() {
  const filter = document.getElementById("transactionCardFilter");
  if (!filter.options.length) filter.innerHTML = '<option value="all" selected></option>';
  setSelectOptions(filter, `<option value="all">Tümü</option>${cards.map(card =>
    `<option value="${escapeHtml(card.id)}">${escapeHtml(card.name)}</option>`).join("")}`, "all");
}

function setSelectingRecords(selecting) {
  selectingRecords = selecting && canEditWorkspace();
  selectedRecords = new Set();
  renderTransactions();
}

function renderSelectionBar(records) {
  // Records hidden by a filter must not be changed unseen.
  selectedRecords = new Set(records.filter(item => selectedRecords.has(item.id)).map(item => item.id));
  const button = document.getElementById("selectRecords");
  button.hidden = !canEditWorkspace() || transactions.length === 0;
  button.textContent = selectingRecords ? "Seçimi bitir" : "Birden çok seç";
  document.getElementById("selectionBar").hidden = !selectingRecords;
  document.getElementById("selectionCount").textContent = `${selectedRecords.size} seçili`;
  document.querySelectorAll("#selectionBar [data-selection]").forEach(control => { control.disabled = selectedRecords.size === 0; });
  const category = document.getElementById("selectionCategory");
  category.innerHTML = `<option value="none">Kategori ver…</option>${categoryOptions("Kategorisiz")}`;
}

function chosenRecords() {
  return transactions.filter(item => selectedRecords.has(item.id));
}

async function categorizeSelection(event) {
  const categoryId = event.target.value;
  const records = chosenRecords().filter(item => item.type !== "income");
  event.target.value = "none";
  if (categoryId === "none" || !canEditWorkspace()) return;
  if (!records.length) {
    showToast("Kategori yalnızca giderlere verilir.");
    return;
  }
  const previous = records.map(record => ({ kind: "transactions", record, data: { categoryId: record.categoryId || "" } }));
  await runSelection(async () => {
    await updateRecords(records.map(record => ({ kind: "transactions", record, data: { categoryId } })));
    setSelectingRecords(false);
    render();
    showToast(`${records.length} giderin kategorisi değişti.`, {
      label: "Geri al",
      run: () => runSelection(async () => {
        await updateRecords(previous);
        render();
        showToast("Geri alındı.");
      })
    });
  });
}

async function paySelection() {
  const month = document.getElementById("transactionMonthFilter").value;
  // Of an installment purchase only one installment is marked: the chosen month's, or the next unpaid one.
  const items = chosenRecords().flatMap(record => {
    const months = record.type === "expense" ? transactionInstallmentMonths(record) : [transactionBudgetMonth(record)];
    const target = month !== "all" ? month : months.find(item => !isTransactionRealizedForMonth(record, item));
    return target && !isTransactionRealizedForMonth(record, target) ? [{ kind: "transactions", record, month: target }] : [];
  });
  if (!items.length) {
    showToast("Seçtiklerinin hepsi zaten işaretli.");
    return;
  }
  await runSelection(async () => {
    selectingRecords = false;
    await setPaid(items, true, `${items.length} kayıt gerçekleşti olarak işaretlendi.`);
  });
}

async function deleteSelection() {
  const records = chosenRecords();
  if (!confirm(`${records.length} kayıt silinsin mi?`)) return;
  await runSelection(async () => {
    selectingRecords = false;
    await deleteTransactions(records);
  });
}

async function runSelection(change) {
  try {
    await change();
  } catch (error) {
    console.error("HesapKitap selection error:", error);
    showToast("Kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
    render();
  }
}

// Deletes records together, and can put them back. Cash taken by them is returned.
async function deleteTransactions(records) {
  const ownerUid = activeWorkspaceUid;
  if (records.some(record => record.id === editingRecord?.id)) discardOpenEdit();
  const cash = records.reduce((total, record) => total + (Number(record.cashTaken) || 0), 0);
  const apply = async (change, cashDifference) => {
    if (!localPreview) await writeInBatches(records, change);
    if (ownerUid !== activeWorkspaceUid) return false;
    const isCashChanged = changeCash(cashDifference);
    if (localPreview) return isCashChanged;
    if (isCashChanged) await flushMonthlyCashSave(localMonth());
    await loadUserData();
    return isCashChanged;
  };
  const reference = record => userCollection(ownerUid, "transactions").doc(record.id);
  const isCashChanged = await apply((batch, record) => batch.delete(reference(record)), cash);
  if (localPreview) transactions = transactions.filter(item => !records.some(record => record.id === item.id));
  render();
  showToast(`${records.length} kayıt silindi${isCashChanged ? ", Toplam Nakit geri alındı" : ""}.`, {
    label: "Geri al",
    run: () => runSelection(async () => {
      if (localPreview) transactions = [...transactions, ...records];
      await apply((batch, { id, ...data }) => batch.set(reference({ id }), data), isCashChanged ? -cash : 0);
      render();
      showToast("Kayıtlar geri geldi.");
    })
  });
}

// Firestore accepts at most 500 writes in one batch.
async function writeInBatches(items, write) {
  for (let index = 0; index < items.length; index += 400) {
    const batch = db.batch();
    items.slice(index, index + 400).forEach(item => write(batch, item));
    await batch.commit();
  }
}

function downloadFilteredRecords() {
  const month = document.getElementById("transactionMonthFilter").value;
  const rows = filteredTransactions().map(item => [
    item.date, item.type === "income" ? "Gelir" : "Gider", item.description, categoryName(item),
    cards.find(card => card.id === item.cardId)?.name || "", shownAmount(item, month),
    item.type === "income" ? 1 : Number(item.installments) || 1, transactionBudgetMonth(item), item.note || ""
  ]);
  downloadFile(`hesapkitap-liste-${localDate()}.csv`, toCsv(
    ["Tarih", "Tür", "Açıklama", "Kategori", "Kart", "Tutar", "Taksit", "Bütçe ayı", "Not"], rows
  ), "text/csv;charset=utf-8");
}

// Earlier descriptions, newest first, offered while typing.
function renderDescriptionSuggestions() {
  const names = new Map();
  [...transactions].sort((a, b) => String(b.date).localeCompare(String(a.date))).forEach(({ description }) => {
    const key = normalizeText(description);
    if (key && !names.has(key)) names.set(key, description);
  });
  document.getElementById("descriptionSuggestions").replaceChildren(...[...names.values()].slice(0, 80).map(name => {
    const option = document.createElement("option");
    option.value = name;
    return option;
  }));
}

// Offers the amount of the last record with the same description.
function suggestLastAmount() {
  const button = document.getElementById("lastAmountButton");
  const description = normalizeText(document.getElementById("transactionDescription").value);
  const type = document.getElementById("transactionType").value;
  const last = !editingRecord && description && transactions
    .filter(item => item.type === type && !(Number(item.installments) > 1) && normalizeText(item.description) === description)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
  button.hidden = !last;
  if (!last) return;
  button.dataset.amount = last.amount;
  button.textContent = `Geçen seferki tutarı yaz: ${installmentCurrency.format(Number(last.amount))}`;
}

function bindRecordEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  [...Object.keys(RECORD_FILTERS), "transactionSort", "hideRealizedTransactions"].forEach(id =>
    on(id, id === "transactionSearch" ? "input" : "change", () => {
      shownRecords = RECORDS_PER_PAGE;
      renderTransactions();
    }));
  on("clearTransactionFilters", "click", () => {
    clearTransactionFilters();
    renderTransactions();
  });
  on("showMoreRecords", "click", () => {
    shownRecords += RECORDS_PER_PAGE;
    renderTransactions();
  });
  on("downloadFiltered", "click", downloadFilteredRecords);
  on("selectRecords", "click", () => setSelectingRecords(!selectingRecords));
  on("selectionCategory", "change", categorizeSelection);
  on("selectionPaid", "click", paySelection);
  on("selectionDelete", "click", deleteSelection);
  on("transactionList", "change", event => {
    const id = event.target.dataset.selectRecord;
    if (!id) return;
    if (event.target.checked) selectedRecords.add(id);
    else selectedRecords.delete(id);
    renderSelectionBar(filteredTransactions());
  });
  on("transactionDescription", "input", suggestLastAmount);
  on("transactionType", "change", suggestLastAmount);
  on("lastAmountButton", "click", event => {
    document.getElementById("transactionAmount").value = event.currentTarget.dataset.amount;
    event.currentTarget.hidden = true;
    updateInstallmentEntry();
  });
}
