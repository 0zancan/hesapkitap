const firebaseConfig = window.HESAPKITAP_FIREBASE_CONFIG || {};
const firebaseReady = Boolean(
  window.firebase &&
  firebaseConfig.apiKey &&
  firebaseConfig.projectId &&
  !firebaseConfig.projectId.startsWith("YOUR_")
);
const appView = document.getElementById("appView");
const authView = document.getElementById("authView");
const setupMessage = document.getElementById("firebaseSetupMessage");
const toast = document.getElementById("toast");
const monthInput = document.getElementById("startMonth");
const compactLayout = window.matchMedia("(max-width: 600px)");
const localPreview = ["localhost", "127.0.0.1"].includes(window.location.hostname);
const currency = new Intl.NumberFormat("tr-TR", {
  style: "currency",
  currency: "TRY",
  maximumFractionDigits: 0
});
const installmentCurrency = new Intl.NumberFormat("tr-TR", {
  style: "currency",
  currency: "TRY",
  maximumFractionDigits: 2
});

let auth = null;
let db = null;
let currentUser = null;
let activeWorkspaceUid = null;
let activeWorkspaceRole = "owner";
let workspaces = [];
let transactions = [];
let recurringCosts = [];
let plannedCosts = [];
let percentageCalculations = [];
let monthlyCashByMonth = {};
const monthlyCashStatuses = new Map();
const monthlyCashSaveTimers = new Map();
const monthlyCashWriteQueues = new Map();
let outgoingInvitations = [];
let incomingInvitations = [];
let sharedMembers = [];
let sharingError = "";
let transactionBudgetMonthCustomized = false;
let transactionAmountMode = "total";
let plannedAmountMode = "total";
let editingRecord = null;
let toastTimer;
let dataLoadId = 0;
// Recurring costs could not be marked paid before this month, so earlier months are not overdue.
const RECURRING_PAYMENT_TRACKING_START = "2027-01";

function localMonth(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function localDate(date = new Date()) {
  return `${localMonth(date)}-${String(date.getDate()).padStart(2, "0")}`;
}

monthInput.value = localMonth();
document.getElementById("transactionDate").value = localDate();
document.getElementById("transactionBudgetMonth").value = localMonth();
document.getElementById("recurringStart").value = localMonth();
document.getElementById("plannedStart").value = localMonth();

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

function monthOffset(month, offset) {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(year, monthNumber - 1 + offset, 1);
  return localMonth(date);
}

function monthLabel(month, year = false) {
  const [yyyy, mm] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("tr-TR", {
    month: "short",
    ...(year ? { year: "2-digit" } : {})
  }).format(new Date(yyyy, mm - 1, 1));
}

function userCollection(ownerUid, name) {
  if (!currentUser || !db) throw new Error("Oturum açık değil.");
  return db.collection("users").doc(ownerUid).collection(name);
}

function collection(name) {
  if (!activeWorkspaceUid) throw new Error("Aktif hesap seçili değil.");
  return userCollection(activeWorkspaceUid, name);
}

function canEditWorkspace() {
  return activeWorkspaceRole === "owner" || activeWorkspaceRole === "editor";
}

function isPersonalWorkspace() {
  return currentUser && activeWorkspaceUid === currentUser.uid;
}

function getAmountMode(formName) {
  return formName === "transaction" ? transactionAmountMode : plannedAmountMode;
}

function setAmountMode(formName, mode) {
  const safeMode = mode === "perInstallment" ? "perInstallment" : "total";
  if (formName === "transaction") transactionAmountMode = safeMode;
  else plannedAmountMode = safeMode;
  document.querySelectorAll(`input[name="${formName}AmountMode"]`).forEach(input => {
    input.checked = input.value === safeMode;
  });
}

function getTotalAmount(inputAmount, installments, mode) {
  return mode === "perInstallment"
    ? Number((inputAmount * installments).toFixed(2))
    : inputAmount;
}

function sharingLoadErrorMessage(error) {
  const message = String(error?.message || "");
  if (error?.code === "failed-precondition" || message.includes("COLLECTION_GROUP_ASC index")) {
    return "Ortak hesapları bulmak için Firebase dizini hazırlanıyor. Birkaç dakika sonra sayfayı yenileyip tekrar dene.";
  }
  if (error?.code === "permission-denied") {
    return "Firebase erişim izni vermedi. Oturumunu ve Firestore kurallarını kontrol edip tekrar dene.";
  }
  return "Firebase paylaşım verileri yüklenemedi. İnternet bağlantını kontrol edip sayfayı yenile.";
}

function isValidMonth(month) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ""));
}

function applyStartMonthPreference(month) {
  monthInput.value = month;
  if (!transactionBudgetMonthCustomized) {
    document.getElementById("transactionBudgetMonth").value = month;
  }
}

function renderStartMonthPreference(savedMonth) {
  const automatic = !isValidMonth(savedMonth);
  document.getElementById("autoStartMonth").checked = automatic;
  document.getElementById("saveStartMonthButton").hidden = automatic;
  document.getElementById("startMonthSaveStatus").textContent = automatic
    ? "Uygulama her açılışta içinde bulunduğun ayı gösterir."
    : `Varsayılan ay: ${monthLabel(savedMonth, true)}`;
}

async function fetchStartMonthPreference(ownerUid) {
  if (localPreview) return localStorage.getItem(`hesapkitap:default-month:${ownerUid}`) || "";
  try {
    const snapshot = await userCollection(ownerUid, "settings").doc("dashboard").get();
    return snapshot.exists ? snapshot.data().defaultStartMonth || "" : "";
  } catch (error) {
    console.error("HesapKitap default month load error:", error);
    showToast(error.code === "permission-denied"
      ? "Varsayılan ay ayarını okumak için Firestore kurallarının güncellenmesi gerekiyor."
      : "Varsayılan ay ayarı yüklenemedi. Bağlantını kontrol edip tekrar dene.");
    return "";
  }
}

async function loadUserData({ applyStartMonth = false } = {}) {
  const ownerUid = activeWorkspaceUid;
  const loadId = ++dataLoadId;
  // A slow response must not replace the records of a workspace opened in the meantime.
  const isStale = () => loadId !== dataLoadId || ownerUid !== activeWorkspaceUid;
  const records = snapshot => snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  const load = (name, field) => userCollection(ownerUid, name).orderBy(field, "desc").get().then(records);
  const optional = (request, label, permissionMessage, failureMessage) => request.catch(error => {
    console.error(`HesapKitap ${label} load error:`, error);
    if (!isStale()) showToast(error.code === "permission-denied" ? permissionMessage : failureMessage);
    return null;
  });
  let loaded;
  try {
    loaded = await Promise.all([
      load("transactions", "date"),
      load("recurringCosts", "createdAt"),
      load("plannedCosts", "createdAt"),
      localPreview ? null : optional(
        load("percentageCalculations", "createdAt"),
        "percentage calculations",
        "Yüzde hesapları için Firestore kuralları güncellenmeli.",
        "Yüzde hesapları yüklenemedi. Bağlantını kontrol edip tekrar dene."
      ),
      localPreview ? null : optional(
        userCollection(ownerUid, "monthlyCash").get().then(records),
        "monthly cash",
        "Aylık nakit için Firestore kurallarının güncellenmesi gerekiyor.",
        "Aylık nakit bilgisi yüklenemedi. Bağlantını kontrol edip tekrar dene."
      ),
      applyStartMonth ? fetchStartMonthPreference(ownerUid) : null
    ]);
  } catch (error) {
    if (isStale()) return;
    throw error;
  }
  if (isStale()) return;
  const [loadedTransactions, loadedRecurring, loadedPlanned, loadedPercentages, loadedCash, savedMonth] = loaded;
  transactions = loadedTransactions;
  recurringCosts = loadedRecurring;
  plannedCosts = loadedPlanned;
  if (!localPreview) {
    percentageCalculations = loadedPercentages || [];
    monthlyCashByMonth = Object.fromEntries((loadedCash || [])
      .filter(item => item.amount != null)
      .map(item => [item.id, Number(item.amount) || 0]));
  }
  if (applyStartMonth) {
    applyStartMonthPreference(isValidMonth(savedMonth) ? savedMonth : localMonth());
    renderStartMonthPreference(savedMonth);
  }
  render();
}

async function loadWorkspaces() {
  const personalWorkspace = {
    ownerUid: currentUser.uid,
    role: "owner",
    ownerName: "Kişisel hesabım"
  };
  sharingError = "";
  try {
    const snapshot = await db.collectionGroup("members")
      .where("memberUid", "==", currentUser.uid)
      .get();
    const sharedWorkspaces = snapshot.docs
      .map(doc => doc.data())
      .filter(member => member.ownerUid && member.ownerUid !== currentUser.uid)
      .map(member => ({
        ownerUid: member.ownerUid,
        ownerName: member.ownerName || member.ownerEmail || "Ortak hesap",
        role: member.role === "editor" ? "editor" : "viewer"
      }));
    workspaces = [personalWorkspace, ...sharedWorkspaces];
  } catch (error) {
    console.error("HesapKitap workspace load error:", error);
    sharingError = sharingLoadErrorMessage(error);
    workspaces = [personalWorkspace];
  }

  const savedWorkspaceUid = localStorage.getItem(`hesapkitap:workspace:${currentUser.uid}`);
  const activeWorkspace = workspaces.find(workspace => workspace.ownerUid === savedWorkspaceUid)
    || personalWorkspace;
  activeWorkspaceUid = activeWorkspace.ownerUid;
  activeWorkspaceRole = activeWorkspace.role;
  renderWorkspaceSelector();
  updateWorkspaceAccess();
}

function renderWorkspaceSelector() {
  const selector = document.getElementById("workspaceSelect");
  selector.innerHTML = workspaces.map(workspace => {
    const label = workspace.ownerUid === currentUser.uid
      ? "Kişisel hesabım"
      : `${workspace.ownerName} · ${workspace.role === "editor" ? "Düzenleme" : "Görüntüleme"}`;
    return `<option value="${escapeHtml(workspace.ownerUid)}">${escapeHtml(label)}</option>`;
  }).join("");
  selector.value = activeWorkspaceUid;
}

function updateWorkspaceAccess() {
  const personalWorkspace = isPersonalWorkspace();
  const canEdit = canEditWorkspace();
  const workspace = workspaces.find(item => item.ownerUid === activeWorkspaceUid);
  const roleBadge = document.getElementById("workspaceRoleBadge");
  const sharedNotice = document.getElementById("sharedWorkspaceNotice");
  const accessNotice = document.getElementById("workspaceAccessNotice");
  const sharingErrorNotice = document.getElementById("sharingRulesNotice");
  const retrySharingButton = document.getElementById("retrySharingButton");
  const previewNotice = document.getElementById("localPreviewNotice");

  previewNotice.hidden = !localPreview;
  previewNotice.textContent = localPreview
    ? "Yerel önizleme: yeni hareketler, yüzde hesapları ve aylık nakit yalnızca bu sekmede tutulur; bulut verin değiştirilmez. Davet ve yetki işlemleri kapalıdır."
    : "";
  roleBadge.textContent = personalWorkspace
    ? "Kişisel hesap"
    : workspace?.role === "editor" ? "Düzenleme yetkisi" : "Görüntüleme yetkisi";
  sharedNotice.hidden = personalWorkspace;
  sharedNotice.textContent = personalWorkspace
    ? ""
    : "Paylaşılan hesabın paylaşım ayarlarını yalnızca hesap sahibi yönetebilir.";
  accessNotice.hidden = canEdit;
  accessNotice.textContent = canEdit
    ? ""
    : "Bu paylaşılan hesabı görüntüleyebilirsin; kayıt ekleme ve silme yetkin yok.";
  sharingErrorNotice.hidden = !sharingError;
  sharingErrorNotice.textContent = sharingError;
  retrySharingButton.hidden = !sharingError;
  document.getElementById("workspaceSharingControls").hidden = !personalWorkspace;
  document.querySelectorAll("#inviteForm input, #inviteForm select, #inviteForm button").forEach(control => {
    control.disabled = localPreview || Boolean(sharingError);
  });

  document.querySelectorAll("#transactionsView .entry-form, #recurringView .entry-form, #plannedView .entry-form, #percentageView .entry-form").forEach(form => {
    Array.from(form.elements).forEach(control => {
      control.disabled = !canEdit;
    });
  });
  document.getElementById("monthlyCashInput").disabled = !canEdit;
  document.getElementById("saveStartMonthButton").disabled = !canEdit;
  document.getElementById("autoStartMonth").disabled = !canEdit;
  updateInstallmentEntry();
  renderSharing();
}

function monthsBetween(startMonth, month) {
  return (Number(month.slice(0, 4)) - Number(startMonth.slice(0, 4))) * 12
    + Number(month.slice(5, 7)) - Number(startMonth.slice(5, 7));
}

function recurringAmountAt(cost, month) {
  const change = (Array.isArray(cost.amountChanges) ? cost.amountChanges : [])
    .filter(item => item.month <= month)
    .sort((a, b) => a.month.localeCompare(b.month))
    .pop();
  return Number(change ? change.amount : cost.amount) || 0;
}

function recurringCostForMonth(cost, month) {
  if (!cost.startMonth || cost.startMonth > month) return 0;
  if (cost.endMonth && cost.endMonth < month) return 0;
  return recurringAmountAt(cost, month);
}

// Applies a new amount from the given month on; earlier months and later changes stay as they are.
function changeRecurringAmount(cost, startMonth, fromMonth, amount) {
  const changes = Array.isArray(cost.amountChanges) ? cost.amountChanges : [];
  if (fromMonth <= startMonth) {
    return { amount, amountChanges: changes.filter(item => item.month > startMonth) };
  }
  return {
    amount: Number(cost.amount) || 0,
    amountChanges: [...changes.filter(item => item.month !== fromMonth), { month: fromMonth, amount }]
      .sort((a, b) => a.month.localeCompare(b.month))
  };
}

// Due date of a record in a budget month, or "" when its payment day is unknown.
function dueDateForMonth(kind, record, month) {
  if (Number(record.payDay) >= 1) {
    const [year, monthNumber] = month.split("-").map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    return `${month}-${String(Math.min(Number(record.payDay), lastDay)).padStart(2, "0")}`;
  }
  const hasInstallments = record.type === "expense" && Number(record.installments) > 1;
  return kind === "transactions" && !hasInstallments ? record.date || "" : "";
}

function daysUntil(date) {
  return Math.round((Date.parse(date) - Date.parse(localDate())) / 86400000);
}

// Unpaid expenses and pending income of this month, plus whatever falls due within 30 days.
// Planned costs are left out because they may never happen.
function upcomingItems() {
  const currentMonth = localMonth();
  const items = [];
  [currentMonth, monthOffset(currentMonth, 1)].forEach(month => {
    const add = (kind, record, amount, realized) => {
      if (amount <= 0 || realized) return;
      const dueDate = dueDateForMonth(kind, record, month);
      if (dueDate ? daysUntil(dueDate) > 30 : month !== currentMonth) return;
      items.push({ kind, record, month, amount, dueDate, isIncome: record.type === "income" });
    };
    transactions.forEach(transaction => add(
      "transactions",
      transaction,
      transaction.type === "income"
        ? transactionBudgetMonth(transaction) === month ? Number(transaction.amount) || 0 : 0
        : transactionExpenseForMonth(transaction, month),
      isTransactionRealizedForMonth(transaction, month)
    ));
    recurringCosts.forEach(cost => add(
      "recurringCosts", cost, recurringCostForMonth(cost, month), isCostRealizedForMonth(cost, month)
    ));
  });
  return items.sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
}

// Unpaid expenses of past months. Planned costs are left out because they may never happen.
function overdueExpenses() {
  const currentMonth = localMonth();
  const overdue = [];
  transactions.forEach(transaction => {
    transactionInstallmentMonths(transaction).forEach(month => {
      if (month >= currentMonth || isTransactionRealizedForMonth(transaction, month)) return;
      overdue.push({
        kind: "transactions",
        record: transaction,
        month,
        amount: transactionExpenseForMonth(transaction, month)
      });
    });
  });
  recurringCosts.forEach(cost => {
    if (cost.type === "income" || !isValidMonth(cost.startMonth)) return;
    let month = cost.startMonth > RECURRING_PAYMENT_TRACKING_START
      ? cost.startMonth
      : RECURRING_PAYMENT_TRACKING_START;
    for (; month < currentMonth; month = monthOffset(month, 1)) {
      const amount = recurringCostForMonth(cost, month);
      if (amount > 0 && !isCostRealizedForMonth(cost, month)) {
        overdue.push({ kind: "recurringCosts", record: cost, month, amount });
      }
    }
  });
  return overdue.sort((a, b) => a.month.localeCompare(b.month));
}

function plannedCostForMonth(cost, month) {
  if (!isValidMonth(cost.startMonth)) return 0;
  const installmentCount = Math.max(1, Number(cost.installments) || 1);
  const installmentIndex = monthsBetween(cost.startMonth, month);
  if (installmentIndex < 0 || installmentIndex >= installmentCount) return 0;
  return (Number(cost.amount) || 0) / installmentCount;
}

function isCostRealizedForMonth(cost, month) {
  return Array.isArray(cost.realizedMonths) && cost.realizedMonths.includes(month);
}

// Entered cash is the money on hand now: it already includes received income and excludes
// paid expenses. It therefore replaces the carried balance, and the month's opening balance
// is derived from it. Months without entered cash start from the previous month's balance.
function calculateMonth(month, carriedBalance) {
  const result = {
    month,
    income: 0,
    realizedIncome: 0,
    expenses: 0,
    realizedExpenses: 0,
    transactionExpenses: 0,
    recurringExpenses: 0,
    plannedExpenses: 0,
    overdueExpenses: 0
  };
  const addExpense = (key, amount, realized) => {
    result[key] += amount;
    result.expenses += amount;
    if (realized) result.realizedExpenses += amount;
  };
  transactions.forEach(transaction => {
    if (transaction.type === "income") {
      if (transactionBudgetMonth(transaction) !== month) return;
      const amount = Number(transaction.amount) || 0;
      result.income += amount;
      if (transaction.realized === true) result.realizedIncome += amount;
      return;
    }
    addExpense(
      "transactionExpenses",
      transactionExpenseForMonth(transaction, month),
      isTransactionRealizedForMonth(transaction, month)
    );
  });
  recurringCosts.forEach(cost => {
    const amount = recurringCostForMonth(cost, month);
    const realized = isCostRealizedForMonth(cost, month);
    if (cost.type !== "income") {
      addExpense("recurringExpenses", amount, realized);
      return;
    }
    result.income += amount;
    if (realized) result.realizedIncome += amount;
  });
  plannedCosts.forEach(cost => addExpense(
    "plannedExpenses", plannedCostForMonth(cost, month), isCostRealizedForMonth(cost, month)
  ));
  const cash = monthlyCashByMonth[month];
  result.hasCash = cash != null;
  // Without entered cash, unpaid expenses were already deducted from the carried balance.
  if (result.hasCash) {
    overdueExpenses()
      .filter(item => item.month < month)
      .forEach(item => addExpense("overdueExpenses", item.amount, false));
  }
  result.opening = result.hasCash
    ? cash + result.realizedExpenses - result.realizedIncome
    : carriedBalance;
  // Round to kuruş so installment fractions do not accumulate; + 0 avoids "-0".
  result.net = Math.round((result.opening + result.income - result.expenses) * 100) / 100 + 0;
  return result;
}

function calculateForecast() {
  const start = monthInput.value || localMonth();
  // Carry on from the latest month with entered cash, so results do not depend on the start month.
  const firstMonth = Object.keys(monthlyCashByMonth)
    .filter(month => isValidMonth(month) && monthlyCashByMonth[month] != null && month <= start)
    .sort()
    .pop() || start;
  const lastMonth = monthOffset(start, 11);
  const forecast = [];
  let balance = 0;
  for (let month = firstMonth; month <= lastMonth; month = monthOffset(month, 1)) {
    const result = calculateMonth(month, balance);
    balance = result.net;
    if (month >= start) forecast.push(result);
  }
  return forecast;
}

function transactionExpenseForMonth(transaction, month) {
  const transactionMonth = transaction.budgetMonth || transaction.date?.slice(0, 7);
  if (!transactionMonth || transactionMonth > month) return 0;
  const installmentCount = Math.max(1, Number(transaction.installments) || 1);
  const installmentIndex = monthsBetween(transactionMonth, month);
  if (installmentIndex < 0 || installmentIndex >= installmentCount) return 0;
  return (Number(transaction.amount) || 0) / installmentCount;
}

function transactionInstallmentMonths(transaction) {
  if (transaction.type !== "expense") return [];
  const startMonth = transaction.budgetMonth || transaction.date?.slice(0, 7);
  if (!isValidMonth(startMonth)) return [];
  const installmentCount = Math.max(1, Number(transaction.installments) || 1);
  return Array.from({ length: installmentCount }, (_, index) => monthOffset(startMonth, index));
}

function realizedMonthsForTransaction(transaction) {
  if (Array.isArray(transaction.realizedMonths)) {
    return transaction.realizedMonths.filter(isValidMonth);
  }
  if (transaction.type === "expense" && transaction.realized === true) {
    return transactionInstallmentMonths(transaction).slice(0, 1);
  }
  return [];
}

function isTransactionRealizedForMonth(transaction, month) {
  if (transaction.type === "expense" && Number(transaction.installments) > 1) {
    return realizedMonthsForTransaction(transaction).includes(month);
  }
  return transaction.realized === true;
}

function isTransactionFullyRealized(transaction) {
  if (transaction.type === "expense" && Number(transaction.installments) > 1) {
    const months = transactionInstallmentMonths(transaction);
    return months.length > 0 && months.every(month => isTransactionRealizedForMonth(transaction, month));
  }
  return transaction.realized === true;
}

function renderMonthlyCash(current, syncInput = true) {
  const month = current.month;
  const input = document.getElementById("monthlyCashInput");
  const queueKey = `${activeWorkspaceUid}:${month}`;
  const format = value => installmentCurrency.format(value);
  const net = current.net;
  if (syncInput) input.value = current.hasCash ? String(monthlyCashByMonth[month]) : "";
  document.getElementById("monthlyCashMonth").textContent = monthLabel(month, true);
  document.getElementById("monthlyCashIncome").textContent = format(current.opening + current.income);
  document.getElementById("monthlyCashIncomeDetail").textContent = current.hasCash
    ? `Toplam nakit ${format(monthlyCashByMonth[month])} + ödenmiş gider ${format(current.realizedExpenses)} + bekleyen gelir ${format(current.income - current.realizedIncome)}`
    : `Önceki aydan devreden ${format(current.opening)} + bu ayın geliri ${format(current.income)}`;
  document.getElementById("monthlyCashExpenses").textContent = format(current.expenses);
  document.getElementById("monthlyCashExpensesDetail").textContent =
    `Hareket ${format(current.transactionExpenses)} + sabit ${format(current.recurringExpenses)} + planlanan ${format(current.plannedExpenses)}${current.overdueExpenses > 0 ? ` + geciken ${format(current.overdueExpenses)}` : ""} · Ödenmiş ${format(current.realizedExpenses)}, bekleyen ${format(current.expenses - current.realizedExpenses)}`;
  const netElement = document.getElementById("monthlyCashNet");
  netElement.textContent = installmentCurrency.format(net);
  netElement.classList.toggle("negative", net < 0);
  document.getElementById("monthlyCashSaveStatus").textContent = monthlyCashStatuses.get(queueKey)
    || (localPreview
      ? "Yerel önizlemede, bu sekme açıkken saklanır."
      : monthlyCashByMonth[month] == null
        ? "Şu an elindeki toplam parayı gir."
        : "Kaydedildi.");
}

function setMonthlyCashStatus(message, ownerUid, month) {
  const queueKey = `${ownerUid}:${month}`;
  monthlyCashStatuses.set(queueKey, message);
  if (activeWorkspaceUid !== ownerUid || (monthInput.value || localMonth()) !== month) return;
  document.getElementById("monthlyCashSaveStatus").textContent = message;
}

async function persistMonthlyCash(ownerUid, month, amount) {
  if (localPreview) {
    setMonthlyCashStatus("Yerel önizlemede, bu sekme açıkken saklanır.", ownerUid, month);
    return;
  }
  const queueKey = `${ownerUid}:${month}`;
  const previousWrite = monthlyCashWriteQueues.get(queueKey) || Promise.resolve();
  const writeUpdate = () => db.collection("users").doc(ownerUid).collection("monthlyCash").doc(month).set({
    month,
    amount,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }, { merge: true });
  const write = previousWrite.then(writeUpdate, writeUpdate);
  monthlyCashWriteQueues.set(queueKey, write);
  setMonthlyCashStatus("Kaydediliyor…", ownerUid, month);
  try {
    await write;
    if (monthlyCashWriteQueues.get(queueKey) === write) {
      setMonthlyCashStatus("Kaydedildi.", ownerUid, month);
    }
  } catch (error) {
    console.error("HesapKitap monthly cash save error:", error);
    if (monthlyCashWriteQueues.get(queueKey) === write) {
      setMonthlyCashStatus("Kaydedilemedi.", ownerUid, month);
      showToast(error.code === "permission-denied"
        ? "Aylık nakit için Firestore kurallarının dağıtılması gerekiyor."
        : "Aylık nakit kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
    }
  } finally {
    if (monthlyCashWriteQueues.get(queueKey) === write) monthlyCashWriteQueues.delete(queueKey);
  }
}

function scheduleMonthlyCashSave(month, amount) {
  const ownerUid = activeWorkspaceUid;
  if (!ownerUid || !canEditWorkspace()) return;
  const queueKey = `${ownerUid}:${month}`;
  clearTimeout(monthlyCashSaveTimers.get(queueKey)?.timer);
  if (localPreview) {
    setMonthlyCashStatus("Yerel önizlemede, bu sekme açıkken saklanır.", ownerUid, month);
    return;
  }
  setMonthlyCashStatus("Değişiklik bekliyor…", ownerUid, month);
  const timer = setTimeout(() => {
    monthlyCashSaveTimers.delete(queueKey);
    persistMonthlyCash(ownerUid, month, amount);
  }, 600);
  monthlyCashSaveTimers.set(queueKey, { timer, ownerUid, month, amount });
}

function flushMonthlyCashSave(month) {
  const queueKey = `${activeWorkspaceUid}:${month}`;
  const pending = monthlyCashSaveTimers.get(queueKey);
  if (!pending) return Promise.resolve();
  clearTimeout(pending.timer);
  monthlyCashSaveTimers.delete(queueKey);
  return persistMonthlyCash(pending.ownerUid, pending.month, pending.amount);
}

async function flushAllMonthlyCashSaves() {
  const pendingSaves = Array.from(monthlyCashSaveTimers.values());
  pendingSaves.forEach(pending => {
    clearTimeout(pending.timer);
    monthlyCashSaveTimers.delete(`${pending.ownerUid}:${pending.month}`);
  });
  await Promise.all(pendingSaves.map(pending =>
    persistMonthlyCash(pending.ownerUid, pending.month, pending.amount)
  ));
}

function handleMonthlyCashInput(event) {
  const month = monthInput.value || localMonth();
  const rawAmount = event.currentTarget.value;
  if (rawAmount === "" && event.currentTarget.validity.badInput) return;
  // An empty field means "not entered", which is different from having zero cash.
  const amount = rawAmount === "" ? null : Number(rawAmount);
  if (amount !== null && (!Number.isFinite(amount) || amount < 0)) return;
  if (amount === null) delete monthlyCashByMonth[month];
  else monthlyCashByMonth[month] = amount;
  renderOverview(false);
  scheduleMonthlyCashSave(month, amount);
}

function renderChart(forecast) {
  const svg = document.getElementById("cashFlowChart");
  const compact = compactLayout.matches;
  const width = compact ? 340 : 900;
  const height = compact ? 190 : 250;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const left = 60;
  const right = 12;
  const top = 14;
  const bottom = 32;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const maxValue = Math.max(1, ...forecast.flatMap(item => [item.income, item.expenses]));
  const gridValues = [0, maxValue / 2, maxValue];
  const x = index => left + (plotWidth * index) / (forecast.length - 1);
  const y = value => top + plotHeight - (value / maxValue) * plotHeight;
  const points = key => forecast.map((item, index) => `${x(index)},${y(item[key])}`).join(" ");
  const grid = gridValues.map(value => `
    <line class="chart-gridline" x1="${left}" y1="${y(value)}" x2="${width - right}" y2="${y(value)}"></line>
    <text class="chart-label" x="${left - 8}" y="${y(value) + 3}" text-anchor="end">${escapeHtml(currency.format(value))}</text>
  `).join("");
  const labels = forecast.map((item, index) => compact && index % 2 ? "" : `
    <text class="chart-label" x="${x(index)}" y="${height - 5}" text-anchor="middle">${escapeHtml(monthLabel(item.month))}</text>
  `).join("");
  const circles = key => forecast.map((item, index) => `
    <circle class="chart-point-${key === "income" ? "income" : "expense"}" cx="${x(index)}" cy="${y(item[key])}" r="3.5">
      <title>${escapeHtml(monthLabel(item.month, true))}: ${escapeHtml(currency.format(item[key]))}</title>
    </circle>
  `).join("");
  svg.innerHTML = `${grid}<polyline class="chart-income" points="${points("income")}"></polyline>
    <polyline class="chart-expense" points="${points("expenses")}"></polyline>
    ${circles("income")}${circles("expenses")}${labels}`;
}

function renderForecast(forecast) {
  const formatter = compactLayout.matches ? currency : installmentCurrency;
  const format = value => escapeHtml(formatter.format(value));
  const balanceClass = value => `numeric-cell amount-cell ${value < 0 ? "expense" : "income"}`;
  document.getElementById("forecastTableBody").innerHTML = forecast.map(item => `
    <tr>
      <td>${escapeHtml(monthLabel(item.month, true))}</td>
      <td class="numeric-cell">${format(item.opening)}</td>
      <td class="numeric-cell amount-cell income">${format(item.income)}</td>
      <td class="numeric-cell amount-cell expense">${format(item.expenses)}</td>
      <td class="${balanceClass(item.net)}">${format(item.net)}</td>
    </tr>
  `).join("");
}

function transactionBudgetMonth(transaction) {
  return transaction.budgetMonth || transaction.date?.slice(0, 7) || "";
}

function renderTransactionMonthOptions() {
  const select = document.getElementById("transactionMonthFilter");
  const selectedMonth = select.value || "all";
  const months = [...new Set(transactions
    .flatMap(item => item.type === "expense"
      ? transactionInstallmentMonths(item)
      : [transactionBudgetMonth(item)])
    .filter(isValidMonth))]
    .sort((a, b) => b.localeCompare(a));
  select.innerHTML = `<option value="all">Tüm aylar</option>${months.map(month =>
    `<option value="${escapeHtml(month)}">${escapeHtml(monthLabel(month, true))}</option>`
  ).join("")}`;
  select.value = months.includes(selectedMonth) ? selectedMonth : "all";
}

function renderTransactions() {
  const list = document.getElementById("transactionList");
  renderTransactionMonthOptions();
  const selectedMonth = document.getElementById("transactionMonthFilter").value;
  const hideRealized = document.getElementById("hideRealizedTransactions").checked;
  const visibleTransactions = transactions
    .filter(item => selectedMonth === "all" || (item.type === "expense"
      ? transactionInstallmentMonths(item).includes(selectedMonth)
      : transactionBudgetMonth(item) === selectedMonth))
    .filter(item => !hideRealized || (selectedMonth === "all"
      ? !isTransactionFullyRealized(item)
      : !isTransactionRealizedForMonth(item, selectedMonth)))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  document.getElementById("transactionCount").textContent = visibleTransactions.length;
  const rows = visibleTransactions.map(item => {
    const installments = Math.max(1, Number(item.installments) || 1);
    const actualMonth = item.date?.slice(0, 7);
    const budgetMonth = item.budgetMonth || actualMonth;
    const installmentDetail = item.type === "expense" && installments > 1
      ? `<span class="transaction-detail">${installments} taksit × ${escapeHtml(installmentCurrency.format((Number(item.amount) || 0) / installments))}/ay</span>`
      : "";
    const installmentMonths = item.type === "expense" && installments > 1
      ? transactionInstallmentMonths(item).filter(month => selectedMonth === "all" || month === selectedMonth)
      : [];
    const realizedControl = installmentMonths.length
      ? `<div class="installment-realization-list">${installmentMonths.map(month => `
          <label class="realized-checkbox installment-realized-checkbox">
            <input type="checkbox" data-realized-installment="${escapeHtml(item.id)}" data-installment-month="${escapeHtml(month)}" aria-label="${escapeHtml(item.description || "Hareket")} ${escapeHtml(monthLabel(month, true))} taksiti gerçekleşti" ${isTransactionRealizedForMonth(item, month) ? "checked" : ""} ${canEditWorkspace() ? "" : "disabled"} />
            <span>${escapeHtml(monthLabel(month, true))} · ${escapeHtml(installmentCurrency.format((Number(item.amount) || 0) / installments))}</span>
          </label>
        `).join("")}</div>`
      : `<label class="realized-checkbox">
          <input type="checkbox" data-realized-transaction="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.description || "Hareket")} gerçekleşti" ${item.realized === true ? "checked" : ""} ${canEditWorkspace() ? "" : "disabled"} />
          <span>Gerçekleşti</span>
        </label>`;
    return `
      <tr>
        <td data-label="Tür"><span class="transaction-type ${item.type === "income" ? "income" : "expense"}">${item.type === "income" ? "Gelir" : "Gider"}</span></td>
        <td data-label="Tarih / bütçe">${escapeHtml(item.date || "")}<span class="transaction-detail">Bütçe: ${escapeHtml(budgetMonth ? monthLabel(budgetMonth, true) : "—")}</span></td>
        <td data-label="Açıklama">${escapeHtml(item.description || "Hareket")}</td>
        <td data-label="Tutar" class="numeric-cell amount-cell ${item.type === "income" ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(Number(item.amount) || 0))}${installmentDetail}</td>
        <td data-label="Taksit" class="numeric-cell">${item.type === "expense" ? installments : "—"}</td>
        <td data-label="Gerçekleşti">${realizedControl}</td>
        <td data-label="İşlemler">${canEditWorkspace() ? `<div class="table-actions">
          <button class="table-action" type="button" data-edit-collection="transactions" data-id="${escapeHtml(item.id)}">Düzenle</button>
          <button class="table-action" type="button" data-duplicate-transaction="${escapeHtml(item.id)}">Çoğalt</button>
          <button class="table-action delete delete-entry" type="button" data-collection="transactions" data-id="${escapeHtml(item.id)}">Sil</button>
        </div>` : ""}</td>
      </tr>
    `;
  }).join("");
  list.innerHTML = `<div class="table-scroll"><table class="data-table transactions-table">
    <thead><tr><th>Tür</th><th>Tarih / bütçe ayı</th><th>Açıklama</th><th class="numeric-cell">Tutar</th><th class="numeric-cell">Taksit</th><th>Gerçekleşti</th><th></th></tr></thead>
    <tbody>${rows || `<tr><td class="table-empty" colspan="7">${transactions.length ? "Bu filtreye uygun işlem yok." : "Henüz işlem eklenmedi."}</td></tr>`}</tbody>
  </table></div>`;
}

function renderOverdue() {
  const overdue = overdueExpenses();
  document.getElementById("overduePanel").hidden = overdue.length === 0;
  document.getElementById("payAllOverdueButton").hidden = !canEditWorkspace();
  document.getElementById("overdueTotal").textContent =
    installmentCurrency.format(overdue.reduce((total, item) => total + item.amount, 0));
  document.getElementById("overdueList").innerHTML = overdue
    .map(item => renderPaymentRow(item, monthLabel(item.month, true)))
    .join("");
}

function renderPaymentRow({ kind, record, month, amount, isIncome = false }, detail) {
  const id = escapeHtml(record.id);
  const target = kind === "recurringCosts"
    ? `data-realized-cost="${id}" data-cost-collection="recurringCosts" data-cost-month="${month}"`
    : record.type === "expense" && Number(record.installments) > 1
      ? `data-realized-installment="${id}" data-installment-month="${month}"`
      : `data-realized-transaction="${id}"`;
  return `<div class="data-row">
    <div class="data-row-main">
      <div class="data-row-title">${escapeHtml(record.description || (isIncome ? "Gelir" : "Gider"))}</div>
      <div class="data-row-meta">${escapeHtml(detail)}</div>
    </div>
    <span class="data-row-amount ${isIncome ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(amount))}</span>
    <label class="realized-checkbox"><input type="checkbox" ${target} ${canEditWorkspace() ? "" : "disabled"} /><span>${isIncome ? "Yattı" : "Ödendi"}</span></label>
  </div>`;
}

function dueLabel({ dueDate, month }) {
  if (!dueDate) return `${monthLabel(month, true)} · gün girilmemiş`;
  const days = daysUntil(dueDate);
  const date = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", timeZone: "UTC" })
    .format(new Date(dueDate));
  const distance = days === 0 ? "bugün"
    : days === 1 ? "yarın"
      : days > 1 ? `${days} gün kaldı` : `${-days} gün geçti`;
  return `${date} · ${distance}`;
}

function renderUpcoming() {
  const upcoming = upcomingItems();
  document.getElementById("upcomingList").innerHTML = upcoming.length
    ? upcoming.map(item => renderPaymentRow(item, dueLabel(item))).join("")
    : '<p class="empty-list">Önümüzdeki 30 günde bekleyen ödeme veya gelir yok.</p>';
}

async function payAllOverdue() {
  if (!canEditWorkspace()) return;
  const overdue = overdueExpenses();
  if (!overdue.length || !confirm(`${overdue.length} geciken ödemenin hepsi ödendi olarak işaretlensin mi?`)) return;
  const updates = new Map();
  overdue.forEach(({ kind, record, month }) => {
    const key = `${kind}:${record.id}`;
    if (kind === "transactions" && !(Number(record.installments) > 1)) {
      updates.set(key, { kind, record, data: { realized: true } });
      return;
    }
    const previousMonths = updates.get(key)?.data.realizedMonths
      || (kind === "transactions" ? realizedMonthsForTransaction(record) : record.realizedMonths || []);
    updates.set(key, {
      kind,
      record,
      data: {
        ...(kind === "transactions" ? { realized: false } : {}),
        realizedMonths: [...previousMonths, month]
      }
    });
  });
  const entries = [...updates.values()];
  const button = document.getElementById("payAllOverdueButton");
  button.disabled = true;
  try {
    const ownerUid = activeWorkspaceUid;
    // Firestore accepts at most 500 writes in one batch.
    for (let index = 0; index < entries.length; index += 400) {
      const chunk = entries.slice(index, index + 400);
      if (!localPreview) {
        const batch = db.batch();
        chunk.forEach(({ kind, record, data }) => batch.update(userCollection(ownerUid, kind).doc(record.id), {
          ...data,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        }));
        await batch.commit();
      }
      chunk.forEach(({ record, data }) => Object.assign(record, data));
    }
    showToast("Geciken ödemeler ödendi olarak işaretlendi.");
  } catch (error) {
    console.error("HesapKitap overdue update error:", error);
    showToast("Geciken ödemeler işaretlenemedi. Lütfen tekrar dene.");
  } finally {
    button.disabled = false;
    render();
  }
}

function recurringDetail(cost) {
  const period = `${cost.startMonth ? monthLabel(cost.startMonth, true) : "—"} – ${cost.endMonth ? monthLabel(cost.endMonth, true) : "devam ediyor"}`;
  const changes = (Array.isArray(cost.amountChanges) ? cost.amountChanges : [])
    .map(item => `${monthLabel(item.month, true)} itibarıyla ${installmentCurrency.format(Number(item.amount) || 0)}`);
  const payDay = Number(cost.payDay) >= 1 ? [`ayın ${cost.payDay}. günü`] : [];
  return [cost.type === "income" ? "Aylık gelir" : "Aylık gider", ...payDay, period, ...changes].join(" · ");
}

function renderSimpleList(elementId, entries, kind) {
  const element = document.getElementById(elementId);
  const month = monthInput.value || localMonth();
  const costForMonth = kind === "recurringCosts" ? recurringCostForMonth : plannedCostForMonth;
  element.innerHTML = entries.length ? entries.map(item => {
    const amount = kind === "recurringCosts"
      ? recurringAmountAt(item, item.endMonth && item.endMonth < month ? item.endMonth : month)
      : Number(item.amount) || 0;
    const isIncome = kind === "recurringCosts" && item.type === "income";
    const installments = Math.max(1, Number(item.installments) || 1);
    const detail = kind === "recurringCosts"
      ? recurringDetail(item)
      : `${installments} taksit · ${item.startMonth || ""}`;
    return `<div class="data-row">
      <div class="data-row-main">
        <div class="data-row-title">${escapeHtml(item.description || "Harcama")}</div>
        <div class="data-row-meta">${escapeHtml(detail)}</div>
        ${costForMonth(item, month) > 0 ? `<label class="realized-checkbox cost-realized-checkbox">
          <input type="checkbox" data-realized-cost="${escapeHtml(item.id)}" data-cost-collection="${kind}" data-cost-month="${escapeHtml(month)}" ${isCostRealizedForMonth(item, month) ? "checked" : ""} ${canEditWorkspace() ? "" : "disabled"} />
          <span>${escapeHtml(monthLabel(month, true))} ${isIncome ? "yattı" : "ödendi"}</span>
        </label>` : ""}
      </div>
      <span class="data-row-amount ${isIncome ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(kind === "recurringCosts" ? amount : amount / installments))}<small>${kind === "recurringCosts" ? "/ay" : "/taksit"}</small></span>
      ${canEditWorkspace() ? `<div class="row-actions">
        <button class="table-action" type="button" data-edit-collection="${kind}" data-id="${escapeHtml(item.id)}">Düzenle</button>
        <button class="table-action delete delete-entry" type="button" data-collection="${kind}" data-id="${escapeHtml(item.id)}">Sil</button>
      </div>` : ""}
    </div>`;
  }).join("") : '<p class="empty-list">Henüz kayıt eklenmedi.</p>';
}

function roleTitle(role) {
  return role === "editor" ? "Görüntüleme ve düzenleme" : "Sadece görüntüleme";
}

function renderSharing() {
  if (!currentUser) return;

  document.getElementById("outgoingInvitations").innerHTML = outgoingInvitations.length
    ? outgoingInvitations.map(invitation => `
      <div class="data-row">
        <div class="data-row-main">
          <div class="data-row-title">${escapeHtml(invitation.inviteeEmail)}</div>
          <div class="data-row-meta">Bekliyor · ${escapeHtml(roleTitle(invitation.role))}</div>
        </div>
        <button class="delete-entry" type="button" data-sharing-action="cancel-invitation" data-id="${escapeHtml(invitation.id)}" aria-label="Daveti iptal et" ${localPreview || sharingError ? "disabled" : ""}>×</button>
      </div>
    `).join("")
    : `<p class="empty-list">${sharingError ? "Paylaşım kuralları yayımlandığında davetler burada görünür." : "Bekleyen davet yok."}</p>`;

  document.getElementById("sharedMembers").innerHTML = sharedMembers.length
    ? sharedMembers.map(member => `
      <div class="data-row">
        <div class="data-row-main">
          <div class="data-row-title">${escapeHtml(member.displayName || member.email || "Hesap üyesi")}</div>
          <div class="data-row-meta">${escapeHtml(member.email || "")}</div>
        </div>
        <div class="member-access-controls">
          <select class="member-role-select" data-member-id="${escapeHtml(member.id)}" aria-label="${escapeHtml(member.email || "Üye")} yetkisi" ${localPreview || sharingError ? "disabled" : ""}>
            <option value="viewer" ${member.role === "viewer" ? "selected" : ""}>Sadece görüntüleme</option>
            <option value="editor" ${member.role === "editor" ? "selected" : ""}>Düzenleme</option>
          </select>
          <button class="delete-entry" type="button" data-sharing-action="remove-member" data-id="${escapeHtml(member.id)}" aria-label="${escapeHtml(member.email || "Üye")} erişimini kaldır" ${localPreview || sharingError ? "disabled" : ""}>×</button>
        </div>
      </div>
    `).join("")
    : `<p class="empty-list">${sharingError ? "Paylaşım kuralları yayımlandığında üyeler burada görünür." : "Henüz kimse eklenmedi."}</p>`;

  document.getElementById("incomingInvitationsSection").hidden = incomingInvitations.length === 0;
  document.getElementById("incomingInvitations").innerHTML = incomingInvitations.map(invitation => `
    <div class="data-row">
      <div class="data-row-main">
        <div class="data-row-title">${escapeHtml(invitation.ownerName || invitation.ownerEmail || "Ortak hesap")}</div>
        <div class="data-row-meta">${escapeHtml(roleTitle(invitation.role))}</div>
      </div>
      <button class="secondary-button invitation-accept" type="button" data-sharing-action="accept-invitation" data-id="${escapeHtml(invitation.id)}" ${localPreview || sharingError ? "disabled" : ""}>Kabul et</button>
    </div>
  `).join("");
}

function renderPercentageResults() {
  const amount = Number(document.getElementById("percentageAmount").value);
  const direction = document.querySelector('input[name="percentageDirection"]:checked')?.value || "increase";
  const body = document.getElementById("percentageResultsBody");
  document.getElementById("percentageResultsTitle").textContent =
    document.getElementById("percentageName").value.trim() || "Hesaplama sonuçları";
  document.getElementById("percentageResultLabel").textContent =
    direction === "increase" ? "Artış sonrası tutar" : "Azalış sonrası tutar";
  if (!Number.isFinite(amount) || amount <= 0) {
    body.innerHTML = '<tr><td class="table-empty" colspan="2">Tutar girince yüzde sonuçları burada görünecek.</td></tr>';
    return;
  }
  body.innerHTML = Array.from({ length: 100 }, (_, index) => {
    const percent = index + 1;
    const multiplier = direction === "increase" ? 1 + percent / 100 : 1 - percent / 100;
    const result = Number((amount * multiplier).toFixed(2));
    return `<tr><td>${percent}%</td><td class="numeric-cell amount-cell ${direction === "increase" ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(result))}</td></tr>`;
  }).join("");
}

function renderPercentageCalculations() {
  const list = document.getElementById("percentageCalculationList");
  list.innerHTML = percentageCalculations.length
    ? percentageCalculations.map(item => `
      <article class="data-row">
        <div class="data-row-main">
          <div class="data-row-title">${escapeHtml(item.name || "İsimsiz hesap")}</div>
          <div class="data-row-meta">${escapeHtml(installmentCurrency.format(Number(item.amount) || 0))} · ${item.direction === "decrease" ? "Azalış" : "Artış"}</div>
        </div>
        <div class="row-actions">
          <button class="table-action" type="button" data-open-percentage="${escapeHtml(item.id)}">Sonuçları gör</button>
          ${canEditWorkspace() ? `<button class="table-action delete delete-entry" type="button" data-collection="percentageCalculations" data-id="${escapeHtml(item.id)}">Sil</button>` : ""}
        </div>
      </article>
    `).join("")
    : '<p class="empty-list">Henüz kaydedilmiş hesap yok.</p>';
}

async function saveStartMonthPreference(month) {
  const automatic = month === "";
  const button = document.getElementById("saveStartMonthButton");
  const checkbox = document.getElementById("autoStartMonth");
  const ownerUid = activeWorkspaceUid;
  if (!automatic && !isValidMonth(month)) {
    checkbox.checked = button.hidden;
    showToast("Geçerli bir başlangıç ayı seç.");
    return;
  }
  if (!canEditWorkspace()) {
    showToast("Bu ortak hesapta varsayılan ayı değiştirme yetkin yok.");
    return;
  }
  button.disabled = true;
  checkbox.disabled = true;
  try {
    if (localPreview) {
      localStorage.setItem(`hesapkitap:default-month:${ownerUid}`, month);
    } else {
      await userCollection(ownerUid, "settings").doc("dashboard").set({
        defaultStartMonth: month,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    }
    if (ownerUid !== activeWorkspaceUid) return;
    if (automatic) {
      applyStartMonthPreference(localMonth());
      render();
    }
    renderStartMonthPreference(month);
    showToast(automatic
      ? "Uygulama artık her zaman içinde bulunduğun ayla açılacak."
      : "Varsayılan başlangıç ayı kaydedildi.");
  } catch (error) {
    console.error("HesapKitap default month save error:", error);
    if (ownerUid === activeWorkspaceUid) checkbox.checked = button.hidden;
    showToast(error.code === "permission-denied"
      ? "Varsayılan ay için Firestore kurallarının dağıtılması gerekiyor."
      : "Varsayılan ay kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    button.disabled = !canEditWorkspace();
    checkbox.disabled = !canEditWorkspace();
  }
}

function renderOverview(syncInput = true) {
  const forecast = calculateForecast();
  renderMonthlyCash(forecast[0], syncInput);
  renderChart(forecast);
  renderForecast(forecast);
}

function render() {
  renderOverview();
  renderOverdue();
  renderUpcoming();
  renderTransactions();
  renderSimpleList("recurringList", recurringCosts, "recurringCosts");
  renderSimpleList("plannedList", plannedCosts, "plannedCosts");
  renderPercentageCalculations();
  renderPercentageResults();
}

async function handleSubmit(event, collectionName, createRecord) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  if (editingRecord && editingRecord.collection !== collectionName) {
    showToast("Önce açık düzenlemeyi kaydet veya iptal et.");
    return;
  }
  const recordData = createRecord();
  const editing = editingRecord?.collection === collectionName ? editingRecord : null;
  if (editing && collectionName === "transactions") {
    const existing = transactions.find(item => item.id === editing.id);
    if (existing && recordData.type === "expense" && recordData.installments > 1) {
      const scheduledMonths = transactionInstallmentMonths(recordData);
      recordData.realizedMonths = realizedMonthsForTransaction(existing)
        .filter(month => scheduledMonths.includes(month));
      recordData.realized = false;
    } else if (existing && recordData.type === "expense") {
      recordData.realized = realizedMonthsForTransaction(existing).includes(
        recordData.budgetMonth || recordData.date?.slice(0, 7)
      );
      delete recordData.realizedMonths;
    } else {
      recordData.realized = existing?.realized === true;
      delete recordData.realizedMonths;
    }
  }
  if (localPreview) {
    const entries = recordsForCollection(collectionName);
    if (editing) {
      const index = entries.findIndex(entry => entry.id === editing.id);
      if (index < 0) {
        showToast("Düzenlenecek kayıt bulunamadı.");
        return;
      }
      entries[index] = { ...entries[index], ...recordData };
    } else {
      entries.push({
        id: `preview-${Date.now()}-${Math.random()}`,
        ...recordData
      });
    }
    finishEntryForm(form, collectionName, editing);
    render();
    showToast(editing
      ? "Yerel önizlemede değişiklik yapıldı; bulut kaydın değişmedi."
      : "Yerel önizleme: kayıt yalnızca bu sekmede tutuldu.");
    return;
  }
  try {
    if (editing) {
      await collection(collectionName).doc(editing.id).update({
        ...recordData,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    } else {
      await collection(collectionName).add({
        ...recordData,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
    finishEntryForm(form, collectionName, editing);
    await loadUserData();
    showToast(editing ? "Değişiklikler kaydedildi." : "Kaydedildi.");
  } catch (error) {
    console.error("HesapKitap save error:", error);
    showToast(editing
      ? "Değişiklikler kaydedilemedi. Bağlantını ve Firebase kurallarını kontrol et."
      : "Kaydedilemedi. Bağlantını ve Firebase kurallarını kontrol et.");
  }
}

function finishEntryForm(form, collectionName, wasEditing) {
  editingRecord = null;
  if (wasEditing) {
    form.reset();
    setFormDefaults(collectionName);
    return;
  }
  document.getElementById({
    transactions: "cancelTransactionEdit",
    recurringCosts: "cancelRecurringEdit",
    plannedCosts: "cancelPlannedEdit"
  }[collectionName]).hidden = true;
  if (collectionName === "transactions") updateInstallmentEntry();
  if (collectionName === "plannedCosts") updatePlannedInstallmentEntry();
}

function resetEntryForm(collectionName) {
  if (editingRecord?.collection === collectionName) editingRecord = null;
  const form = document.getElementById({
    transactions: "transactionForm",
    recurringCosts: "recurringForm",
    plannedCosts: "plannedForm"
  }[collectionName]);
  form.reset();
  setFormDefaults(collectionName);
}

async function savePercentageCalculation(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  if (!canEditWorkspace()) {
    showToast("Bu ortak hesapta kaydetme yetkin yok.");
    return;
  }
  const record = {
    name: document.getElementById("percentageName").value.trim(),
    amount: Number(document.getElementById("percentageAmount").value),
    direction: document.querySelector('input[name="percentageDirection"]:checked').value
  };
  if (!record.name) {
    showToast("Hesaplama için bir ad gir.");
    return;
  }
  if (localPreview) {
    percentageCalculations.unshift({
      id: `preview-${Date.now()}-${Math.random()}`,
      ...record,
      createdAt: localDate()
    });
    renderPercentageCalculations();
    showToast("Yerel önizlemede hesap kaydedildi; bulut verin değişmedi.");
    return;
  }
  const saveButton = document.getElementById("savePercentageButton");
  saveButton.disabled = true;
  try {
    await collection("percentageCalculations").add({
      ...record,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    await loadUserData();
    showToast("Yüzde hesabı kaydedildi.");
  } catch (error) {
    console.error("HesapKitap percentage calculation save error:", error);
    showToast(error.code === "permission-denied"
      ? "Yüzde hesabı için güncel Firestore kurallarının dağıtılması gerekiyor."
      : "Yüzde hesabı kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    saveButton.disabled = false;
  }
}

function openPercentageCalculation(recordId) {
  const record = percentageCalculations.find(item => item.id === recordId);
  if (!record) {
    showToast("Kaydedilmiş hesap bulunamadı.");
    return;
  }
  document.getElementById("percentageName").value = record.name || "";
  document.getElementById("percentageAmount").value = String(Number(record.amount) || "");
  document.querySelectorAll('input[name="percentageDirection"]').forEach(input => {
    input.checked = input.value === (record.direction === "decrease" ? "decrease" : "increase");
  });
  renderPercentageResults();
  document.getElementById("percentageResultsPanel").scrollIntoView?.({ behavior: "smooth", block: "start" });
}

function recordsForCollection(collectionName) {
  if (collectionName === "transactions") return transactions;
  if (collectionName === "recurringCosts") return recurringCosts;
  if (collectionName === "plannedCosts") return plannedCosts;
  if (collectionName === "percentageCalculations") return percentageCalculations;
  throw new Error(`Unknown record collection: ${collectionName}`);
}

function setFormDefaults(collectionName) {
  if (collectionName === "transactions") {
    document.getElementById("transactionDate").value = localDate();
    document.getElementById("transactionBudgetMonth").value = monthInput.value || localMonth();
    document.getElementById("transactionInstallments").value = "1";
    transactionBudgetMonthCustomized = false;
    setAmountMode("transaction", "total");
    updateInstallmentEntry();
  } else if (collectionName === "recurringCosts") {
    document.getElementById("recurringStart").value = localMonth();
    updateRecurringEntry();
  } else if (collectionName === "plannedCosts") {
    document.getElementById("plannedStart").value = monthInput.value || localMonth();
    document.getElementById("plannedInstallments").value = "1";
    setAmountMode("planned", "total");
    updatePlannedInstallmentEntry();
  }
  document.getElementById({
    transactions: "cancelTransactionEdit",
    recurringCosts: "cancelRecurringEdit",
    plannedCosts: "cancelPlannedEdit"
  }[collectionName]).hidden = true;
}

function updateInstallmentEntry() {
  const type = document.getElementById("transactionType").value;
  const amount = Number(document.getElementById("transactionAmount").value);
  const installmentsInput = document.getElementById("transactionInstallments");
  const installments = Number(installmentsInput.value);
  const isExpense = type === "expense";
  const preview = document.getElementById("installmentPreview");
  const mode = getAmountMode("transaction");
  const total = getTotalAmount(amount, installments, mode);
  const perInstallment = installments > 0 ? total / installments : 0;
  const modeField = document.getElementById("transactionAmountModeField");

  installmentsInput.disabled = !isExpense || !canEditWorkspace();
  document.getElementById("transactionInstallmentsField").hidden = !isExpense;
  document.querySelector(".transaction-amount-row").classList.toggle("single-column", !isExpense);
  modeField.hidden = !isExpense;
  modeField.disabled = !isExpense || !canEditWorkspace();
  document.getElementById("transactionAmountLabel").textContent = !isExpense
    ? "Tutar (₺)"
    : mode === "perInstallment" ? "Taksit başına tutar (₺)" : "Toplam tutar (₺)";
  document.getElementById("transactionSubmit").textContent = editingRecord?.collection === "transactions"
    ? "Değişiklikleri kaydet"
    : !isExpense ? "Geliri kaydet" : installments > 1 ? "Taksitli gideri ekle" : "Gideri kaydet";

  const payDayField = document.getElementById("transactionPayDayField");
  payDayField.hidden = !isExpense || !(installments > 1);
  document.getElementById("transactionPayDay").disabled = payDayField.hidden || !canEditWorkspace();

  const showPreview = isExpense && amount > 0 && Number.isInteger(installments) && installments > 1;
  preview.hidden = !showPreview;
  preview.textContent = showPreview
    ? mode === "perInstallment"
      ? `${installments} taksit × ${installmentCurrency.format(amount)} = Toplam ${installmentCurrency.format(total)}`
      : `Toplam ${installmentCurrency.format(total)} ÷ ${installments} = ${installmentCurrency.format(perInstallment)}/ay`
    : "";
}

function updateRecurringEntry() {
  const editing = editingRecord?.collection === "recurringCosts";
  const isIncome = document.getElementById("recurringType").value === "income";
  const startMonth = document.getElementById("recurringStart").value;
  const endInput = document.getElementById("recurringEnd");
  const endMonth = endInput.value;
  const amountFromInput = document.getElementById("recurringAmountFrom");
  document.getElementById("recurringAmountFromField").hidden = !editing;
  amountFromInput.required = editing;
  endInput.setCustomValidity(endMonth && endMonth < startMonth ? "Bitiş ayı başlangıç ayından önce olamaz." : "");
  document.getElementById("recurringSubmit").textContent = editing
    ? "Değişiklikleri kaydet"
    : isIncome ? "Düzenli gelir ekle" : "Sabit gider ekle";
}

function readPayDay(inputId) {
  return Number(document.getElementById(inputId).value) || null;
}

function readRecurringForm() {
  const startMonth = document.getElementById("recurringStart").value;
  const amount = Number(document.getElementById("recurringAmount").value);
  const record = {
    type: document.getElementById("recurringType").value,
    description: document.getElementById("recurringDescription").value.trim(),
    startMonth,
    endMonth: document.getElementById("recurringEnd").value,
    payDay: readPayDay("recurringPayDay")
  };
  const existing = editingRecord?.collection === "recurringCosts"
    ? recurringCosts.find(item => item.id === editingRecord.id)
    : null;
  if (!existing) return { ...record, amount, amountChanges: [] };
  const fromMonth = document.getElementById("recurringAmountFrom").value;
  if (amount === editingRecord.amount && fromMonth === editingRecord.amountFrom) return record;
  return { ...record, ...changeRecurringAmount(existing, startMonth, fromMonth, amount) };
}

function updatePlannedInstallmentEntry() {
  const amount = Number(document.getElementById("plannedAmount").value);
  const installments = Number(document.getElementById("plannedInstallments").value);
  const mode = getAmountMode("planned");
  const total = getTotalAmount(amount, installments, mode);
  const perInstallment = installments > 0 ? total / installments : 0;
  document.getElementById("plannedAmountLabel").textContent = mode === "perInstallment"
    ? "Taksit başına tutar (₺)"
    : "Toplam tutar (₺)";
  const submit = document.querySelector("#plannedForm button[type='submit']");
  submit.textContent = editingRecord?.collection === "plannedCosts" ? "Değişiklikleri kaydet" : "Plana ekle";
  const preview = document.getElementById("plannedInstallmentPreview");
  const showPreview = amount > 0 && Number.isInteger(installments) && installments > 1;
  preview.hidden = !showPreview;
  preview.textContent = !showPreview
    ? ""
    : mode === "perInstallment"
      ? `${installments} taksit × ${installmentCurrency.format(amount)} = Toplam ${installmentCurrency.format(total)}`
      : `Toplam ${installmentCurrency.format(total)} ÷ ${installments} = ${installmentCurrency.format(perInstallment)}/ay`;
}

function changeAmountMode(formName, nextMode) {
  const previousMode = getAmountMode(formName);
  const amountInput = document.getElementById(`${formName}Amount`);
  const installmentsInput = document.getElementById(formName === "transaction" ? "transactionInstallments" : "plannedInstallments");
  const amount = Number(amountInput.value);
  const installments = Number(installmentsInput.value);
  if (previousMode !== nextMode && amount > 0 && Number.isInteger(installments) && installments > 0) {
    const total = getTotalAmount(amount, installments, previousMode);
    const nextAmount = nextMode === "perInstallment" ? total / installments : total;
    amountInput.value = String(Number(nextAmount.toFixed(2)));
  }
  setAmountMode(formName, nextMode);
  if (formName === "transaction") updateInstallmentEntry();
  else updatePlannedInstallmentEntry();
}

function beginEdit(collectionName, recordId) {
  if (!canEditWorkspace()) return;
  const record = recordsForCollection(collectionName).find(item => item.id === recordId);
  if (!record) {
    showToast("Düzenlenecek kayıt bulunamadı.");
    return;
  }
  if (editingRecord) {
    const previousCollection = editingRecord.collection;
    editingRecord = null;
    const previousForm = document.getElementById({
      transactions: "transactionForm",
      recurringCosts: "recurringForm",
      plannedCosts: "plannedForm"
    }[previousCollection]);
    previousForm.reset();
    setFormDefaults(previousCollection);
  }

  const form = document.getElementById({
    transactions: "transactionForm",
    recurringCosts: "recurringForm",
    plannedCosts: "plannedForm"
  }[collectionName]);
  form.reset();
  editingRecord = { collection: collectionName, id: recordId };
  setFormDefaults(collectionName);

  if (collectionName === "transactions") {
    const installments = Math.max(1, Number(record.installments) || 1);
    const mode = record.installmentInputMode === "perInstallment" ? "perInstallment" : "total";
    document.getElementById("transactionType").value = record.type || "expense";
    document.getElementById("transactionDate").value = record.date || localDate();
    document.getElementById("transactionBudgetMonth").value = record.budgetMonth || record.date?.slice(0, 7) || localMonth();
    document.getElementById("transactionDescription").value = record.description || "";
    document.getElementById("transactionInstallments").value = String(installments);
    document.getElementById("transactionPayDay").value = record.payDay || "";
    document.getElementById("transactionAmount").value = String(
      mode === "perInstallment" ? (Number(record.amount) || 0) / installments : Number(record.amount) || 0
    );
    setAmountMode("transaction", mode);
    updateInstallmentEntry();
  } else if (collectionName === "recurringCosts") {
    document.getElementById("recurringDescription").value = record.description || "";
    const startMonth = record.startMonth || localMonth();
    const viewedMonth = monthInput.value || localMonth();
    const lastMonth = record.endMonth && record.endMonth < viewedMonth ? record.endMonth : viewedMonth;
    const amountFrom = lastMonth > startMonth ? lastMonth : startMonth;
    const amount = recurringAmountAt(record, amountFrom);
    Object.assign(editingRecord, { amount, amountFrom });
    document.getElementById("recurringType").value = record.type === "income" ? "income" : "expense";
    document.getElementById("recurringAmount").value = String(amount);
    document.getElementById("recurringAmountFrom").value = amountFrom;
    document.getElementById("recurringStart").value = startMonth;
    document.getElementById("recurringEnd").value = record.endMonth || "";
    document.getElementById("recurringPayDay").value = record.payDay || "";
    updateRecurringEntry();
  } else {
    const installments = Math.max(1, Number(record.installments) || 1);
    const mode = record.installmentInputMode === "perInstallment" ? "perInstallment" : "total";
    document.getElementById("plannedDescription").value = record.description || "";
    document.getElementById("plannedInstallments").value = String(installments);
    document.getElementById("plannedAmount").value = String(
      mode === "perInstallment" ? (Number(record.amount) || 0) / installments : Number(record.amount) || 0
    );
    document.getElementById("plannedStart").value = record.startMonth || localMonth();
    setAmountMode("planned", mode);
    updatePlannedInstallmentEntry();
  }

  document.getElementById({
    transactions: "cancelTransactionEdit",
    recurringCosts: "cancelRecurringEdit",
    plannedCosts: "cancelPlannedEdit"
  }[collectionName]).hidden = false;
  const targetView = {
    transactions: "transactions",
    recurringCosts: "recurring",
    plannedCosts: "planned"
  }[collectionName];
  if (targetView && window.location.hash !== `#${targetView}`) {
    window.location.hash = targetView;
    updatePageView();
  }
  form.scrollIntoView?.({ behavior: "smooth", block: "center" });
}

function duplicateTransaction(recordId) {
  if (!canEditWorkspace()) return;
  if (editingRecord) {
    showToast("Önce açık düzenlemeyi kaydet veya iptal et.");
    return;
  }
  const record = transactions.find(item => item.id === recordId);
  if (!record) {
    showToast("Çoğaltılacak hareket bulunamadı.");
    return;
  }
  const form = document.getElementById("transactionForm");
  form.reset();
  setFormDefaults("transactions");
  const installments = Math.max(1, Number(record.installments) || 1);
  const mode = record.installmentInputMode === "perInstallment" ? "perInstallment" : "total";
  document.getElementById("transactionType").value = record.type || "expense";
  document.getElementById("transactionDate").value = localDate();
  document.getElementById("transactionBudgetMonth").value = monthInput.value || localMonth();
  document.getElementById("transactionDescription").value = record.description || "";
  document.getElementById("transactionInstallments").value = String(installments);
  document.getElementById("transactionPayDay").value = record.payDay || "";
  document.getElementById("transactionAmount").value = String(
    mode === "perInstallment" ? (Number(record.amount) || 0) / installments : Number(record.amount) || 0
  );
  transactionBudgetMonthCustomized = false;
  setAmountMode("transaction", mode);
  updateInstallmentEntry();
  if (window.location.hash !== "#transactions") {
    window.location.hash = "transactions";
    updatePageView();
  }
  form.scrollIntoView?.({ behavior: "smooth", block: "center" });
  document.getElementById("transactionDescription").focus({ preventScroll: true });
  showToast("Hareket forma kopyalandı; yeni kayıt olarak kaydedebilirsin.");
}

function cancelEdit(collectionName) {
  if (editingRecord?.collection !== collectionName) return;
  editingRecord = null;
  const form = document.getElementById({
    transactions: "transactionForm",
    recurringCosts: "recurringForm",
    plannedCosts: "plannedForm"
  }[collectionName]);
  form.reset();
  setFormDefaults(collectionName);
}

function discardOpenEdit() {
  if (editingRecord) cancelEdit(editingRecord.collection);
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

async function loadSharingData() {
  if (!currentUser) return;
  if (sharingError) {
    outgoingInvitations = [];
    incomingInvitations = [];
    sharedMembers = [];
    renderSharing();
    return;
  }

  const email = normalizeEmail(currentUser.email);
  if (!email) {
    sharingError = "Google hesabının e-posta adresi alınamadı; paylaşım kullanılamıyor.";
    updateWorkspaceAccess();
    return;
  }

  try {
    const [membersSnapshot, sentSnapshot, receivedSnapshot] = await Promise.all([
      userCollection(currentUser.uid, "members").get(),
      db.collection("invitations").where("ownerUid", "==", currentUser.uid).get(),
      db.collection("invitations").where("inviteeEmail", "==", email).get()
    ]);
    sharedMembers = membersSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    outgoingInvitations = sentSnapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(invitation => invitation.status === "pending");
    incomingInvitations = receivedSnapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(invitation => invitation.status === "pending");
    sharingError = "";
  } catch (error) {
    console.error("HesapKitap sharing load error:", error);
    sharingError = sharingLoadErrorMessage(error);
    outgoingInvitations = [];
    incomingInvitations = [];
    sharedMembers = [];
  }
  updateWorkspaceAccess();
}

async function retrySharingData() {
  const button = document.getElementById("retrySharingButton");
  button.disabled = true;
  try {
    await loadWorkspaces();
    if (sharingError) {
      showToast("Paylaşım bilgileri henüz yüklenemedi. Biraz sonra tekrar dene.");
      return;
    }
    await loadUserData({ applyStartMonth: true });
    await loadSharingData();
    showToast(sharingError ? "Paylaşım bilgileri yüklenemedi." : "Paylaşım bilgileri güncellendi.");
  } catch (error) {
    console.error("HesapKitap sharing retry error:", error);
    showToast("Hesap verileri yenilenemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    button.disabled = false;
  }
}

async function sendInvitation(event) {
  event.preventDefault();
  if (localPreview) {
    showToast("Davet göndermek için yayımlanan uygulamayı kullan.");
    return;
  }
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  if (!isPersonalWorkspace()) {
    showToast("Davetleri yalnızca kendi hesabından yönetebilirsin.");
    return;
  }
  if (sharingError) {
    showToast("Paylaşım için güncel Firestore kuralları yayımlanmalı.");
    return;
  }

  const inviteeEmail = normalizeEmail(document.getElementById("inviteEmail").value);
  const role = document.getElementById("inviteRole").value;
  if (inviteeEmail === normalizeEmail(currentUser.email)) {
    showToast("Kendi hesabına davet gönderemezsin.");
    return;
  }
  if (sharedMembers.some(member => normalizeEmail(member.email) === inviteeEmail)) {
    showToast("Bu kişi zaten hesabına erişebiliyor.");
    return;
  }
  if (outgoingInvitations.some(invitation => invitation.inviteeEmail === inviteeEmail)) {
    showToast("Bu kişiye zaten bekleyen bir davetin var.");
    return;
  }

  try {
    await db.collection("invitations").add({
      ownerUid: currentUser.uid,
      ownerName: currentUser.displayName || currentUser.email || "HesapKitap kullanıcısı",
      ownerEmail: normalizeEmail(currentUser.email),
      inviteeEmail,
      role,
      status: "pending",
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    form.reset();
    document.getElementById("inviteRole").value = "viewer";
    await loadSharingData();
    showToast("Davet oluşturuldu. Karşı taraf HesapKitap'ta kabul edebilir.");
  } catch (error) {
    console.error("HesapKitap invitation create error:", error);
    showToast(error.code === "permission-denied"
      ? "Davet gönderilemedi. Güncel Firestore kuralları henüz yayımlanmamış olabilir."
      : "Davet gönderilemedi. Lütfen tekrar dene.");
  }
}

async function acceptInvitation(invitationId) {
  if (localPreview) {
    showToast("Davet kabul etmek için yayımlanan uygulamayı kullan.");
    return;
  }
  const invitationRef = db.collection("invitations").doc(invitationId);
  try {
    let ownerUid = "";
    await db.runTransaction(async transaction => {
      const invitationSnapshot = await transaction.get(invitationRef);
      if (!invitationSnapshot.exists) throw new Error("Davet artık mevcut değil.");
      const invitation = invitationSnapshot.data();
      if (
        invitation.status !== "pending" ||
        normalizeEmail(invitation.inviteeEmail) !== normalizeEmail(currentUser.email)
      ) {
        throw new Error("Bu davet artık kullanılamıyor.");
      }

      ownerUid = invitation.ownerUid;
      const memberRef = userCollection(ownerUid, "members").doc(currentUser.uid);
      const memberSnapshot = await transaction.get(memberRef);
      if (memberSnapshot.exists) throw new Error("Bu ortak hesaba zaten katılmışsın.");

      transaction.update(invitationRef, {
        status: "accepted",
        acceptedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      transaction.set(memberRef, {
        ownerUid,
        memberUid: currentUser.uid,
        role: invitation.role === "editor" ? "editor" : "viewer",
        invitationId,
        ownerName: invitation.ownerName || invitation.ownerEmail || "Ortak hesap",
        ownerEmail: invitation.ownerEmail || "",
        email: normalizeEmail(currentUser.email),
        displayName: currentUser.displayName || "",
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });

    localStorage.setItem(`hesapkitap:workspace:${currentUser.uid}`, ownerUid);
    discardOpenEdit();
    await loadWorkspaces();
    await loadUserData({ applyStartMonth: true });
    await loadSharingData();
    showToast("Ortak hesaba katıldın.");
  } catch (error) {
    console.error("HesapKitap invitation accept error:", error);
    showToast(error.code === "permission-denied"
      ? "Davet kabul edilemedi. Güncel Firestore kuralları henüz yayımlanmamış olabilir."
      : error.message || "Davet kabul edilemedi. Lütfen tekrar dene.");
  }
}

async function cancelInvitation(invitationId) {
  if (localPreview) {
    showToast("Davetleri yerel önizlemede yönetemezsin.");
    return;
  }
  if (!confirm("Bekleyen daveti iptal etmek istiyor musun?")) return;
  try {
    await db.collection("invitations").doc(invitationId).delete();
    await loadSharingData();
    showToast("Davet iptal edildi.");
  } catch (error) {
    console.error("HesapKitap invitation cancel error:", error);
    showToast("Davet iptal edilemedi. Lütfen tekrar dene.");
  }
}

async function updateMemberRole(select) {
  if (localPreview) {
    showToast("Üye yetkileri yerel önizlemede değiştirilemez.");
    return;
  }
  const role = select.value;
  if (!["viewer", "editor"].includes(role)) return;
  try {
    await userCollection(currentUser.uid, "members").doc(select.dataset.memberId).update({ role });
    await loadSharingData();
    showToast("Üye yetkisi güncellendi.");
  } catch (error) {
    console.error("HesapKitap member role update error:", error);
    await loadSharingData();
    showToast("Üye yetkisi güncellenemedi. Lütfen tekrar dene.");
  }
}

async function removeMember(memberId) {
  if (localPreview) {
    showToast("Üye erişimi yerel önizlemede değiştirilemez.");
    return;
  }
  if (!confirm("Bu kişinin ortak hesaba erişimini kaldırmak istiyor musun?")) return;
  try {
    await userCollection(currentUser.uid, "members").doc(memberId).delete();
    await loadWorkspaces();
    await loadSharingData();
    showToast("Hesap erişimi kaldırıldı.");
  } catch (error) {
    console.error("HesapKitap member removal error:", error);
    showToast("Hesap erişimi kaldırılamadı. Lütfen tekrar dene.");
  }
}

async function activateWorkspace(ownerUid) {
  const workspace = workspaces.find(item => item.ownerUid === ownerUid);
  if (!workspace) return;
  discardOpenEdit();
  activeWorkspaceUid = workspace.ownerUid;
  activeWorkspaceRole = workspace.role;
  localStorage.setItem(`hesapkitap:workspace:${currentUser.uid}`, workspace.ownerUid);
  transactions = [];
  recurringCosts = [];
  plannedCosts = [];
  percentageCalculations = [];
  monthlyCashByMonth = {};
  monthlyCashStatuses.clear();
  renderWorkspaceSelector();
  updateWorkspaceAccess();
  render();
  try {
    await loadUserData({ applyStartMonth: true });
  } catch (error) {
    console.error("HesapKitap workspace data load error:", error);
    showToast("Bu hesabın kayıtları yüklenemedi. Erişim yetkini kontrol et.");
  }
}

async function deleteRecord(button) {
  if (!confirm(button.dataset.collection === "recurringCosts"
    ? "Silersen bu kayıt geçmiş aylardan da kalkar. Yalnızca durdurmak istiyorsan vazgeçip Düzenle'den bitiş ayı gir. Yine de silinsin mi?"
    : "Bu kaydı silmek istediğine emin misin?")) return;
  if (localPreview) {
    const entries = recordsForCollection(button.dataset.collection);
    if (entries) {
      const index = entries.findIndex(entry => entry.id === button.dataset.id);
      if (index >= 0) entries.splice(index, 1);
      render();
      showToast("Yerel önizlemede kaldırıldı; bulut kaydın değişmedi.");
    }
    return;
  }
  try {
    await collection(button.dataset.collection).doc(button.dataset.id).delete();
    await loadUserData();
    showToast("Kayıt silindi.");
  } catch (error) {
    console.error("HesapKitap delete error:", error);
    showToast("Kayıt silinemedi. Lütfen tekrar dene.");
  }
}

async function updateTransactionRealized(input) {
  if (!canEditWorkspace()) return;
  const transaction = transactions.find(item => item.id === input.dataset.realizedTransaction);
  if (!transaction) {
    showToast("İşlem bulunamadı.");
    return;
  }
  const previousValue = transaction.realized === true;
  const realized = input.checked;
  if (localPreview) {
    transaction.realized = realized;
    render();
    return;
  }
  input.disabled = true;
  try {
    await collection("transactions").doc(transaction.id).update({
      realized,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    transaction.realized = realized;
    render();
  } catch (error) {
    console.error("HesapKitap transaction realization update error:", error);
    input.checked = previousValue;
    showToast("Gerçekleşme durumu kaydedilemedi. Lütfen tekrar dene.");
  } finally {
    input.disabled = false;
  }
}

async function updateTransactionInstallmentRealized(input) {
  if (!canEditWorkspace()) return;
  const transaction = transactions.find(item => item.id === input.dataset.realizedInstallment);
  const month = input.dataset.installmentMonth;
  if (!transaction || !isValidMonth(month) || !transactionInstallmentMonths(transaction).includes(month)) {
    showToast("Taksit bilgisi bulunamadı.");
    renderTransactions();
    return;
  }
  const previousMonths = realizedMonthsForTransaction(transaction);
  const realizedMonths = input.checked
    ? [...new Set([...previousMonths, month])]
    : previousMonths.filter(realizedMonth => realizedMonth !== month);
  const previousValue = previousMonths.includes(month);
  if (localPreview) {
    transaction.realizedMonths = realizedMonths;
    transaction.realized = false;
    render();
    return;
  }
  input.disabled = true;
  try {
    await collection("transactions").doc(transaction.id).update({
      realized: false,
      realizedMonths,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    transaction.realized = false;
    transaction.realizedMonths = realizedMonths;
    render();
  } catch (error) {
    console.error("HesapKitap installment realization update error:", error);
    input.checked = previousValue;
    showToast("Taksit gerçekleşme durumu kaydedilemedi. Lütfen tekrar dene.");
  } finally {
    input.disabled = false;
  }
}

async function updateCostRealized(input) {
  if (!canEditWorkspace()) return;
  const collectionName = input.dataset.costCollection;
  const month = input.dataset.costMonth;
  const cost = recordsForCollection(collectionName).find(item => item.id === input.dataset.realizedCost);
  if (!cost || !isValidMonth(month)) {
    showToast("Gider bulunamadı.");
    return;
  }
  const realized = input.checked;
  const previousMonths = Array.isArray(cost.realizedMonths) ? cost.realizedMonths : [];
  const realizedMonths = realized
    ? [...new Set([...previousMonths, month])]
    : previousMonths.filter(item => item !== month);
  if (localPreview) {
    cost.realizedMonths = realizedMonths;
    render();
    return;
  }
  input.disabled = true;
  try {
    await collection(collectionName).doc(cost.id).update({
      realizedMonths: realized
        ? firebase.firestore.FieldValue.arrayUnion(month)
        : firebase.firestore.FieldValue.arrayRemove(month),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    cost.realizedMonths = realizedMonths;
    render();
  } catch (error) {
    console.error("HesapKitap cost realization update error:", error);
    input.checked = !realized;
    showToast("Ödeme durumu kaydedilemedi. Lütfen tekrar dene.");
  } finally {
    input.disabled = false;
  }
}

function bindEvents() {
  compactLayout.addEventListener("change", () => {
    if (currentUser) renderOverview(false);
  });
  window.addEventListener("hashchange", updatePageView);
  updatePageView();
  document.getElementById("signInButton").addEventListener("click", async () => {
    if (!auth) return;
    try {
      await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
    } catch (error) {
      console.error("HesapKitap sign-in error:", error);
      showToast(error.code === "auth/popup-closed-by-user" ? "Giriş penceresi kapatıldı." : "Google ile giriş başarısız oldu.");
    }
  });
  document.getElementById("signOutButton").addEventListener("click", async () => {
    try {
      await flushAllMonthlyCashSaves();
      await auth.signOut();
      showToast("Çıkış yapıldı.");
    } catch (error) {
      console.error("HesapKitap sign-out error:", error);
      showToast("Çıkış yapılamadı. Lütfen tekrar dene.");
    }
  });
  document.getElementById("workspaceSelect").addEventListener("change", event => {
    activateWorkspace(event.target.value);
  });
  document.getElementById("inviteForm").addEventListener("submit", sendInvitation);
  document.getElementById("retrySharingButton").addEventListener("click", retrySharingData);
  document.getElementById("percentageForm").addEventListener("submit", savePercentageCalculation);
  document.getElementById("percentageAmount").addEventListener("input", renderPercentageResults);
  document.getElementById("percentageName").addEventListener("input", renderPercentageResults);
  document.querySelectorAll('input[name="percentageDirection"]').forEach(input => {
    input.addEventListener("change", renderPercentageResults);
  });
  document.getElementById("transactionForm").addEventListener("submit", event => handleSubmit(
    event,
    "transactions",
    () => ({
      type: document.getElementById("transactionType").value,
      date: document.getElementById("transactionDate").value,
      budgetMonth: document.getElementById("transactionBudgetMonth").value,
      description: document.getElementById("transactionDescription").value.trim(),
      realized: false,
      amount: getTotalAmount(
        Number(document.getElementById("transactionAmount").value),
        document.getElementById("transactionType").value === "expense"
          ? Number(document.getElementById("transactionInstallments").value)
          : 1,
        document.getElementById("transactionType").value === "expense"
          ? getAmountMode("transaction")
          : "total"
      ),
      installmentInputMode: document.getElementById("transactionType").value === "expense"
        ? getAmountMode("transaction")
        : "total",
      installments: document.getElementById("transactionType").value === "expense"
        ? Number(document.getElementById("transactionInstallments").value)
        : 1,
      payDay: document.getElementById("transactionPayDayField").hidden ? null : readPayDay("transactionPayDay")
    })
  ));
  document.getElementById("recurringForm").addEventListener("submit", event => handleSubmit(
    event,
    "recurringCosts",
    readRecurringForm
  ));
  ["recurringType", "recurringStart", "recurringEnd"].forEach(id => {
    document.getElementById(id).addEventListener("input", updateRecurringEntry);
  });
  document.getElementById("payAllOverdueButton").addEventListener("click", payAllOverdue);
  document.getElementById("plannedForm").addEventListener("submit", event => handleSubmit(
    event,
    "plannedCosts",
    () => ({
      description: document.getElementById("plannedDescription").value.trim(),
      amount: getTotalAmount(
        Number(document.getElementById("plannedAmount").value),
        Number(document.getElementById("plannedInstallments").value),
        getAmountMode("planned")
      ),
      installmentInputMode: getAmountMode("planned"),
      installments: Number(document.getElementById("plannedInstallments").value),
      startMonth: document.getElementById("plannedStart").value
    })
  ));
  document.getElementById("transactionType").addEventListener("change", updateInstallmentEntry);
  document.getElementById("transactionAmount").addEventListener("input", updateInstallmentEntry);
  document.getElementById("transactionInstallments").addEventListener("input", updateInstallmentEntry);
  document.getElementById("transactionBudgetMonth").addEventListener("input", () => {
    transactionBudgetMonthCustomized = true;
  });
  document.querySelectorAll('input[name="transactionAmountMode"]').forEach(input => {
    input.addEventListener("change", () => changeAmountMode("transaction", input.value));
  });
  document.getElementById("plannedAmount").addEventListener("input", updatePlannedInstallmentEntry);
  document.getElementById("plannedInstallments").addEventListener("input", updatePlannedInstallmentEntry);
  document.querySelectorAll('input[name="plannedAmountMode"]').forEach(input => {
    input.addEventListener("change", () => changeAmountMode("planned", input.value));
  });
  document.getElementById("cancelTransactionEdit").addEventListener("click", () => cancelEdit("transactions"));
  document.getElementById("cancelRecurringEdit").addEventListener("click", () => cancelEdit("recurringCosts"));
  document.getElementById("cancelPlannedEdit").addEventListener("click", () => cancelEdit("plannedCosts"));
  document.getElementById("resetTransactionForm").addEventListener("click", () => resetEntryForm("transactions"));
  document.getElementById("resetRecurringForm").addEventListener("click", () => resetEntryForm("recurringCosts"));
  document.getElementById("resetPlannedForm").addEventListener("click", () => resetEntryForm("plannedCosts"));
  document.getElementById("monthlyCashInput").addEventListener("input", handleMonthlyCashInput);
  document.getElementById("monthlyCashInput").addEventListener("change", () => {
    flushMonthlyCashSave(monthInput.value || localMonth());
  });
  document.getElementById("saveStartMonthButton").addEventListener("click", () => {
    saveStartMonthPreference(monthInput.value);
  });
  document.getElementById("autoStartMonth").addEventListener("change", event => {
    saveStartMonthPreference(event.target.checked ? "" : monthInput.value);
  });
  document.getElementById("transactionMonthFilter").addEventListener("change", renderTransactions);
  document.getElementById("hideRealizedTransactions").addEventListener("change", renderTransactions);
  document.addEventListener("change", event => {
    if (event.target.matches(".member-role-select")) updateMemberRole(event.target);
    if (event.target.matches("[data-realized-transaction]")) updateTransactionRealized(event.target);
    if (event.target.matches("[data-realized-cost]")) updateCostRealized(event.target);
    if (event.target.matches("[data-realized-installment]")) updateTransactionInstallmentRealized(event.target);
  });
  updateInstallmentEntry();
  monthInput.addEventListener("change", () => {
    if (!transactionBudgetMonthCustomized) {
      document.getElementById("transactionBudgetMonth").value = monthInput.value || localMonth();
    }
    if (!document.getElementById("autoStartMonth").checked) {
      document.getElementById("startMonthSaveStatus").textContent =
        "Seçtiğin ayı varsayılan yapmak için kaydet.";
    }
    render();
  });
  document.addEventListener("click", async event => {
    const sharingButton = event.target.closest("[data-sharing-action]");
    if (sharingButton) {
      const { sharingAction, id } = sharingButton.dataset;
      if (sharingAction === "accept-invitation") await acceptInvitation(id);
      if (sharingAction === "cancel-invitation") await cancelInvitation(id);
      if (sharingAction === "remove-member") await removeMember(id);
      return;
    }
    const duplicateButton = event.target.closest("[data-duplicate-transaction]");
    if (duplicateButton) {
      duplicateTransaction(duplicateButton.dataset.duplicateTransaction);
      return;
    }
    const editButton = event.target.closest("[data-edit-collection]");
    if (editButton) {
      beginEdit(editButton.dataset.editCollection, editButton.dataset.id);
      return;
    }
    const openPercentageButton = event.target.closest("[data-open-percentage]");
    if (openPercentageButton) {
      openPercentageCalculation(openPercentageButton.dataset.openPercentage);
      return;
    }
    const button = event.target.closest(".delete-entry");
    if (button) await deleteRecord(button);
  });
  updatePlannedInstallmentEntry();
}

function setupInstall() {
  const button = document.getElementById("installButton");
  let installPrompt = null;
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installPrompt = event;
    button.hidden = false;
  });
  window.addEventListener("appinstalled", () => {
    button.hidden = true;
  });
  button.addEventListener("click", () => {
    // A prompt can be shown only once; the browser sends a new one if it is dismissed.
    button.hidden = true;
    installPrompt?.prompt();
    installPrompt = null;
  });
  navigator.serviceWorker?.register("sw.js").catch(error => {
    console.error("HesapKitap service worker error:", error);
  });
}

function updatePageView() {
  const views = ["dashboard", "transactions", "recurring", "planned", "sharing", "percentage"];
  const requestedView = window.location.hash.slice(1);
  const activeView = views.includes(requestedView) ? requestedView : "dashboard";
  views.forEach(view => {
    document.getElementById(`${view}View`).hidden = view !== activeView;
  });
  document.querySelectorAll("[data-view-link]").forEach(link => {
    if (link.dataset.viewLink === activeView) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

function configureFirebase() {
  if (!firebaseReady) {
    setupMessage.hidden = false;
    setupMessage.textContent = "Firebase henüz bağlanmadı. firebase-config.js dosyasına Firebase Web uygulaması ayarlarını ekle.";
    document.getElementById("signInButton").disabled = true;
    document.getElementById("signInButton").title = "Önce Firebase yapılandırılmalı";
    return;
  }

  firebase.initializeApp(firebaseConfig);
  auth = firebase.auth();
  db = firebase.firestore();
  auth.onAuthStateChanged(async user => {
    currentUser = user;
    if (!user) {
      discardOpenEdit();
      dataLoadId += 1;
      activeWorkspaceUid = null;
      activeWorkspaceRole = "owner";
      workspaces = [];
      transactions = [];
      recurringCosts = [];
      plannedCosts = [];
      percentageCalculations = [];
      monthlyCashByMonth = {};
      monthlyCashStatuses.clear();
      outgoingInvitations = [];
      incomingInvitations = [];
      sharedMembers = [];
      sharingError = "";
      appView.hidden = true;
      authView.hidden = false;
      return;
    }
    document.getElementById("accountLabel").textContent = user.displayName || user.email || "";
    authView.hidden = true;
    appView.hidden = false;
    try {
      await loadWorkspaces();
      await loadUserData({ applyStartMonth: true });
      await loadSharingData();
    } catch (error) {
      console.error("HesapKitap load error:", error);
      showToast("Kayıtlar yüklenemedi. Firestore ve erişim kurallarını kontrol et.");
    }
  });
}

bindEvents();
setupInstall();
configureFirebase();
