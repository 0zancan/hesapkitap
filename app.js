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
const currency = Privacy.amountFormat({
  style: "currency",
  currency: "TRY",
  maximumFractionDigits: 0
});
const installmentCurrency = Privacy.amountFormat({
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
let categories = DEFAULT_CATEGORIES;
// Saving replaces the whole list, so it is refused when the current one could not be loaded.
let categoriesLoaded = false;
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
let notificationDevice = null;
let notificationError = "";

monthInput.value = localMonth();
document.getElementById("transactionDate").value = localDate();
document.getElementById("transactionBudgetMonth").value = localMonth();
document.getElementById("recurringStart").value = localMonth();
document.getElementById("plannedStart").value = localMonth();

// action: { label, run }
function showToast(message, action) {
  // An open dialog covers everything outside it.
  (document.querySelector("dialog[open]") || document.body).append(toast);
  toast.textContent = message;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action.label;
    button.addEventListener("click", () => {
      toast.classList.remove("show");
      action.run();
    }, { once: true });
    toast.append(button);
  }
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), action ? 7000 : 2600);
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
  // Only a newly opened account shows placeholders; later loads keep what is on the screen.
  if (applyStartMonth) document.documentElement.classList.add("is-loading");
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
      applyStartMonth ? fetchStartMonthPreference(ownerUid) : null,
      optional(
        userCollection(ownerUid, "settings").doc("categories").get()
          .then(snapshot => snapshot.exists ? snapshot.data().items : DEFAULT_CATEGORIES),
        "categories",
        "Kategoriler için Firestore kurallarının güncellenmesi gerekiyor.",
        "Kategoriler yüklenemedi. Bağlantını kontrol edip sayfayı yenile."
      ),
      optional(
        Promise.all([load("savings", "date"), loadSavingSettings(ownerUid)]),
        "savings",
        "Birikimler için Firestore kurallarının güncellenmesi gerekiyor.",
        "Birikimler yüklenemedi. Bağlantını kontrol edip sayfayı yenile."
      ),
      optional(
        loadDailyHistory(ownerUid, netWorthHistoryId),
        "net worth",
        "Net varlık geçmişi için Firestore kurallarının güncellenmesi gerekiyor.",
        "Net varlık geçmişi yüklenemedi."
      ),
      optional(
        userCollection(ownerUid, "settings").doc("cards").get().then(snapshot => snapshot.data()?.items || []),
        "cards",
        "Kartlar için Firestore kurallarının güncellenmesi gerekiyor.",
        "Kartlar yüklenemedi. Bağlantını kontrol edip sayfayı yenile."
      ),
      optional(
        userCollection(ownerUid, "settings").doc("cash").get().then(snapshot => snapshot.data() || {}),
        "cash settings",
        "Nakit ayarı için Firestore kurallarının güncellenmesi gerekiyor.",
        "Nakit ayarı yüklenemedi. Bağlantını kontrol edip sayfayı yenile."
      ),
      optional(
        userCollection(ownerUid, "settings").doc("journal").get().then(snapshot => snapshot.data() || {}),
        "journal",
        "Büyük harcamalar için Firestore kurallarının güncellenmesi gerekiyor.",
        "Büyük harcamalar yüklenemedi. Bağlantını kontrol edip sayfayı yenile."
      )
    ]);
  } catch (error) {
    if (isStale()) return;
    document.documentElement.classList.remove("is-loading");
    throw error;
  }
  if (isStale()) return;
  document.documentElement.classList.remove("is-loading");
  const [loadedTransactions, loadedRecurring, loadedPlanned, loadedPercentages, loadedCash, savedMonth, loadedCategories, loadedSavings, loadedNetWorth, loadedCards, loadedCashSettings, loadedJournal] = loaded;
  transactions = loadedTransactions;
  recurringCosts = loadedRecurring;
  plannedCosts = loadedPlanned;
  savingsLoaded = Boolean(loadedSavings);
  if (loadedSavings) {
    savings = loadedSavings[0];
    savingSettings = loadedSavings[1].settings;
    savingPriceDays = loadedSavings[1].priceDays;
    priceAlarms = loadedSavings[1].alarms;
  }
  cashSettingsLoaded = Boolean(loadedCashSettings);
  cashSettings = loadedCashSettings || {};
  setJournal(loadedJournal);
  cardsLoaded = Boolean(loadedCards);
  cards = loadedCards || [];
  netWorthLoaded = Boolean(loadedNetWorth);
  netWorthDays = loadedNetWorth || {};
  categoriesLoaded = Boolean(loadedCategories);
  if (loadedCategories) categories = loadedCategories;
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
  markLoaded();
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
  document.getElementById("workspacePicker").hidden = workspaces.length < 2;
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

  document.querySelectorAll("#transactionsView .entry-form, #recurringView .entry-form, #plannedView .entry-form, #percentageView .entry-form, #categoriesView .entry-form, #savingsView .entry-form, #cardsView .entry-form").forEach(form => {
    Array.from(form.elements).forEach(control => {
      control.disabled = !canEdit;
    });
  });
  document.getElementById("quickAddButton").hidden = !canEdit;
  document.getElementById("monthlyCashInput").disabled = !canEdit;
  document.getElementById("saveStartMonthButton").disabled = !canEdit;
  document.getElementById("autoStartMonth").disabled = !canEdit;
  updateInstallmentEntry();
  renderSharing();
}

function currentLedger() {
  return {
    transactions, recurringCosts, plannedCosts, monthlyCashByMonth,
    expectedSpending: readExpectedSpending(cashSettings, cards, transactions)
  };
}

function calculateForecast() {
  return calculateLedgerForecast(currentLedger(), monthInput.value || localMonth(), localDate());
}

function overdueExpenses() {
  return findOverdueExpenses(currentLedger(), localDate());
}

function upcomingItems() {
  return findUpcomingItems(currentLedger(), localDate(), upcomingDays);
}

function renderMonthlyCash(current, syncInput = true) {
  const month = current.month;
  const input = document.getElementById("monthlyCashInput");
  const queueKey = `${activeWorkspaceUid}:${month}`;
  const format = value => installmentCurrency.format(value);
  const net = current.net;
  if (syncInput) input.value = current.hasCash ? String(monthlyCashByMonth[month]) : "";
  document.getElementById("shownMonth").textContent = longMonthLabel(month);
  document.getElementById("monthlyCashMonth").textContent = monthLabel(month, true);
  document.getElementById("monthlyCashIncome").textContent = format(current.opening + current.income);
  document.getElementById("monthlyCashIncomeDetail").textContent = current.hasCash
    ? `Toplam nakit ${format(monthlyCashByMonth[month])} + ödenmiş gider ${format(current.realizedExpenses)} + bekleyen gelir ${format(current.income - current.realizedIncome)}`
    : `Önceki aydan devreden ${format(current.opening)} + bu ayın geliri ${format(current.income)}`;
  document.getElementById("monthlyCashExpenses").textContent = format(current.expenses + current.expected);
  document.getElementById("monthlyCashExpensesDetail").textContent =
    `Hareket ${format(current.transactionExpenses)} + sabit ${format(current.recurringExpenses)} + planlanan ${format(current.plannedExpenses)}${current.overdueExpenses > 0 ? ` + geciken ${format(current.overdueExpenses)}` : ""}${current.expected > 0 ? ` + beklenen harcama ${format(current.expected)}` : ""} · Ödenmiş ${format(current.realizedExpenses)}, bekleyen ${format(current.expenses - current.realizedExpenses)}`;
  const netElement = document.getElementById("monthlyCashNet");
  netElement.textContent = installmentCurrency.format(net);
  netElement.classList.toggle("negative", net < 0);
  netElement.closest(".metric-card").classList.toggle("bad", net < 0);
  const progress = document.getElementById("paidProgress");
  const paid = current.expenses > 0 ? Math.min(1, current.realizedExpenses / current.expenses) : 0;
  progress.hidden = !(current.expenses > 0);
  progress.querySelector(".category-bar span").style.width = `${paid * 100}%`;
  progress.querySelector("small").textContent = paid >= 1 ? "Ayın bütün ödemeleri tamam" : `Ayın ödemelerinin %${Math.floor(paid * 100)} kadarı tamam`;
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
  renderDebts();
  renderAfford();
  renderSmartInsights();
  scheduleMonthlyCashSave(month, amount);
}

// Money that is there before this month's income: the entered cash, or what the first month inherits.
// Later months continue from the month before, which the chart shows as a line.
function startingMoney(item, index) {
  return item.hasCash || index === 0 ? Math.max(0, item.opening) : 0;
}

function renderForecast(forecast) {
  const formatter = compactLayout.matches ? currency : installmentCurrency;
  const format = value => escapeHtml(formatter.format(value));
  const balanceClass = value => `numeric-cell amount-cell ${value < 0 ? "expense" : "income"}`;
  document.getElementById("forecastTableBody").innerHTML = forecast.map((item, index) => {
    const start = startingMoney(item, index);
    return `
    <tr class="${item.net < 0 ? "deficit" : index === 0 ? "current" : ""}">
      <td>${escapeHtml(monthLabel(item.month, true))}</td>
      <td class="numeric-cell">${start ? "—" : format(item.opening)}</td>
      <td class="numeric-cell amount-cell income">${format(start + item.income)}${start ? `<small>${item.hasCash ? "nakit" : "devreden"} dahil</small>` : ""}</td>
      <td class="numeric-cell amount-cell expense">${format(item.expenses + item.expected)}${item.expected > 0 ? `<small>${format(item.expected)} beklenen</small>` : ""}</td>
      <td class="${balanceClass(item.net)}">${format(item.net)}</td>
    </tr>
  `;
  }).join("");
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

// Every word must appear in the description, category, date, or amount.
function matchesSearch(item, words) {
  const amount = Number(item.amount) || 0;
  const amounts = [amount, amount / Math.max(1, Number(item.installments) || 1)];
  const text = normalizeText([
    item.description, transactionTags(item), item.note, item.date,
    ...amounts.flatMap(value => [installmentCurrency.plain(value), installmentCurrency.plain(value).replaceAll(".", "")])
  ].join(" "));
  return words.every(word => text.includes(word));
}

function transactionTags(item) {
  return [categoryName(item), cards.find(card => card.id === item.cardId)?.name].filter(Boolean).join(" · ");
}

// A round mark with the first letter, in the color of the category.
function recordMark(record) {
  const isIncome = record.type === "income";
  const index = categories.findIndex(item => item.id === record.categoryId);
  const style = isIncome ? " income" : index < 0 ? "" : ` tone-${index % 5 + 1}`;
  const letter = String(record.description || "?").trim().charAt(0).toLocaleUpperCase("tr");
  return `<span class="record-mark${style}" aria-hidden="true">${escapeHtml(letter)}</span>`;
}

// The word is left to screen readers where there is only room for the icon.
function iconLabel(icon, text) {
  return `<svg class="icon" aria-hidden="true"><use href="#icon-${icon}"/></svg><span>${text}</span>`;
}

function dayTitle(date) {
  if (!date) return "Tarihsiz";
  const days = daysUntil(date, localDate());
  if (days === 0 || days === -1) return days ? "Dün" : "Bugün";
  return new Intl.DateTimeFormat("tr-TR", {
    day: "numeric", month: "long", weekday: "long", timeZone: "UTC", ...(date.slice(0, 4) === localDate().slice(0, 4) ? {} : { year: "numeric" })
  }).format(new Date(date));
}

// A calendar leaf: a large line over a small one, in the color of the category.
function dateTile(record, top, bottom) {
  const index = categories.findIndex(item => item.id === record.categoryId);
  const style = record.type === "income" ? " income" : index < 0 ? "" : ` tone-${index % 5 + 1}`;
  return `<span class="date-tile${style}" aria-hidden="true"><b>${escapeHtml(top)}</b><small>${escapeHtml(bottom)}</small></span>`;
}

function renderTransactions() {
  const list = document.getElementById("transactionList");
  renderTransactionMonthOptions();
  const selectedMonth = document.getElementById("transactionMonthFilter").value;
  const visibleTransactions = filteredTransactions();
  document.getElementById("transactionCount").textContent = visibleTransactions.length;
  renderRecordSummary(visibleTransactions);
  renderSelectionBar(visibleTransactions);
  // Records sorted by date stand under their day, with the day's spending beside it.
  // By payment day there are only two parts: what waits, and what is done.
  const isByDate = document.getElementById("transactionSort").value.startsWith("date");
  const isByPayment = document.getElementById("transactionSort").value === "due";
  const spentOnDay = new Map();
  visibleTransactions.filter(item => item.type === "expense").forEach(item =>
    spentOnDay.set(item.date, (spentOnDay.get(item.date) || 0) + (Number(item.amount) || 0)));
  let headedDay = null;
  let headedPart = null;
  const dayHeading = item => {
    if (isByPayment) {
      const { isDone } = recordPayment(item, selectedMonth);
      if (isDone === headedPart) return "";
      headedPart = isDone;
      return `<tr class="day-row"><td colspan="7"><div><strong>${isDone ? "Gerçekleşenler" : "Bekleyenler"}</strong></div></td></tr>`;
    }
    if (!isByDate || item.date === headedDay) return "";
    headedDay = item.date;
    const spent = spentOnDay.get(item.date);
    return `<tr class="day-row"><td colspan="7"><div><strong>${escapeHtml(dayTitle(item.date))}</strong>${spent ? `<span>${escapeHtml(installmentCurrency.format(spent))}</span>` : ""}</div></td></tr>`;
  };
  const rows = visibleTransactions.slice(0, shownRecords).map(item => {
    const installments = Math.max(1, Number(item.installments) || 1);
    const actualMonth = item.date?.slice(0, 7);
    const budgetMonth = item.budgetMonth || actualMonth;
    const installmentDetail = item.type === "expense" && installments > 1
      ? `<span class="transaction-detail">${installments} taksit × ${escapeHtml(installmentCurrency.format((Number(item.amount) || 0) / installments))}/ay · ${realizedMonthsForTransaction(item).length}/${installments} ödendi</span>`
      : "";
    const installmentMonths = item.type === "expense" && installments > 1
      ? transactionInstallmentMonths(item).filter(month => selectedMonth === "all" || month === selectedMonth)
      : [];
    const payment = isByPayment && recordPayment(item, selectedMonth);
    const isLate = payment && !payment.isDone && payment.month && (payment.date || `${payment.month}-99`) < localDate();
    const dateCell = payment
      ? `<span class="record-date${isLate ? " due" : ""}">${escapeHtml(payment.date ? formatDay(payment.date) : payment.month ? `${monthLabel(payment.month, true)} · gün yok` : "Tarihsiz")}</span>${installments > 1 || payment.date.slice(0, 7) === budgetMonth ? "" : `<span class="transaction-detail">Bütçe: ${escapeHtml(budgetMonth ? monthLabel(budgetMonth, true) : "—")}</span>`}`
      : `<span class="record-date${isByDate ? " repeated" : ""}">${item.date ? escapeHtml(formatDay(item.date)) : ""}</span><span class="transaction-detail${budgetMonth === actualMonth ? " repeated" : ""}">Bütçe: ${escapeHtml(budgetMonth ? monthLabel(budgetMonth, true) : "—")}</span>`;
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
    return `${dayHeading(item)}
      <tr class="${item.type === "income" ? "is-income" : "is-expense"}">
        <td data-label="Tür"><span class="transaction-type ${item.type === "income" ? "income" : "expense"}">${item.type === "income" ? "Gelir" : "Gider"}</span></td>
        <td data-label="Tarih / bütçe">${dateCell}</td>
        <td data-label="Açıklama">${selectingRecords ? `<input type="checkbox" data-select-record="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.description || "Hareket")} seç" ${selectedRecords.has(item.id) ? "checked" : ""} />` : recordMark(item)}<div class="record-name">${escapeHtml(item.description || "Hareket")}${transactionTags(item) ? `<span class="transaction-detail">${escapeHtml(transactionTags(item))}</span>` : ""}${item.note ? `<span class="transaction-detail">Not: ${escapeHtml(item.note)}</span>` : ""}</div></td>
        <td data-label="Tutar" class="numeric-cell amount-cell ${item.type === "income" ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(Number(item.amount) || 0))}${installmentDetail}</td>
        <td data-label="Taksit" class="numeric-cell">${item.type === "expense" ? installments : "—"}</td>
        <td data-label="Gerçekleşti">${realizedControl}</td>
        <td data-label="İşlemler">${canEditWorkspace() ? `<div class="table-actions">
          <button class="table-action" type="button" data-edit-collection="transactions" data-id="${escapeHtml(item.id)}">${iconLabel("edit", "Düzenle")}</button>
          <button class="table-action" type="button" data-duplicate-transaction="${escapeHtml(item.id)}">${iconLabel("copy", "Çoğalt")}</button>
          <button class="table-action delete delete-entry" type="button" data-collection="transactions" data-id="${escapeHtml(item.id)}">${iconLabel("trash", "Sil")}</button>
        </div>` : ""}</td>
      </tr>
    `;
  }).join("");
  list.innerHTML = `<div class="table-scroll"><table class="data-table transactions-table">
    <thead><tr><th>Tür</th><th>${isByPayment ? "Ödeme günü" : "Tarih / bütçe ayı"}</th><th>Açıklama</th><th class="numeric-cell">Tutar</th><th class="numeric-cell">Taksit</th><th>Gerçekleşti</th><th></th></tr></thead>
    <tbody>${rows || `<tr><td class="table-empty" colspan="7">${transactions.length ? "Bu arama veya filtreye uygun işlem yok." : "Henüz işlem eklenmedi."}</td></tr>`}</tbody>
  </table></div>`;
}

function renderOverdue() {
  const overdue = groupCardPayments(overdueExpenses(), cards);
  document.getElementById("overduePanel").hidden = overdue.length === 0;
  document.getElementById("payAllOverdueButton").hidden = !canEditWorkspace();
  document.getElementById("overdueTotal").textContent =
    installmentCurrency.format(overdue.reduce((total, item) => total + item.amount, 0));
  document.getElementById("overdueList").innerHTML = overdue
    .map(item => renderPaymentRow(item, monthLabel(item.month, true)))
    .join("");
}

function renderPaymentRow({ kind, record, month, amount, dueDate, isIncome = false }, detail, withDate = false) {
  const id = escapeHtml(record.id);
  const target = kind === "cards"
    ? `data-realized-card="${id}" data-card-month="${month}"`
    : kind === "recurringCosts"
    ? `data-realized-cost="${id}" data-cost-collection="recurringCosts" data-cost-month="${month}"`
    : record.type === "expense" && Number(record.installments) > 1
      ? `data-realized-installment="${id}" data-installment-month="${month}"`
      : `data-realized-transaction="${id}"`;
  const row = { ...record, type: isIncome ? "income" : "expense" };
  return `<div class="data-row${withDate && dueDate <= shiftDate(localDate(), 1) ? " soon" : ""}">
    ${withDate && dueDate ? dateTile(row, String(Number(dueDate.slice(8))), monthLabel(dueDate.slice(0, 7))) : recordMark(row)}
    <div class="data-row-main">
      <div class="data-row-title">${escapeHtml(record.description || (isIncome ? "Gelir" : "Gider"))}</div>
      <div class="data-row-meta">${escapeHtml(detail)}</div>
    </div>
    <span class="data-row-amount ${isIncome ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(amount))}</span>
    <label class="realized-checkbox"><input type="checkbox" ${target} ${canEditWorkspace() ? "" : "disabled"} /><span>${isIncome ? "Yattı" : "Ödendi"}</span></label>
  </div>`;
}

function renderUpcoming() {
  const upcoming = groupCardPayments(upcomingItems(), cards);
  const sum = isIncome => upcoming.filter(item => item.isIncome === isIncome).reduce((total, item) => total + item.amount, 0);
  document.getElementById("upcomingTotals").textContent = upcoming.length
    ? `Ödenecek ${installmentCurrency.format(sum(false))} · gelecek ${installmentCurrency.format(sum(true))}` : "";
  document.querySelectorAll("#upcomingRange [data-days]").forEach(button =>
    button.setAttribute("aria-pressed", String(Number(button.dataset.days) === upcomingDays)));
  document.getElementById("upcomingList").innerHTML = upcoming.length
    ? upcoming.map(item => renderPaymentRow(item, dueLabel(item, localDate()), true)).join("")
    : `<p class="empty-list">Önümüzdeki ${upcomingDays} günde bekleyen ödeme veya gelir yok.</p>`;
}

// entries: [{ kind, record, data, cloudData }], where "cloudData" replaces data in Firestore.
async function updateRecords(entries) {
  const ownerUid = activeWorkspaceUid;
  // Firestore accepts at most 500 writes in one batch.
  for (let index = 0; index < entries.length; index += 400) {
    const chunk = entries.slice(index, index + 400);
    if (!localPreview) {
      const batch = db.batch();
      chunk.forEach(({ kind, record, data, cloudData = data }) => batch.update(userCollection(ownerUid, kind).doc(record.id), {
        ...cloudData,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }));
      await batch.commit();
    }
    chunk.forEach(({ record, data }) => Object.assign(record, data));
  }
}

function findCategory(record) {
  return categories.find(item => item.id === record.categoryId);
}

function categoryName(record) {
  return record.type === "income" ? "" : findCategory(record)?.name || "";
}

function normalizeText(text) {
  return String(text || "").trim().toLocaleLowerCase("tr");
}

function categoryOptions(emptyLabel) {
  return `<option value="">${emptyLabel}</option>${categories.map(item =>
    `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`
  ).join("")}`;
}

function expenseRecords() {
  return [
    ...transactions.map(record => ({ kind: "transactions", record })),
    ...recurringCosts.map(record => ({ kind: "recurringCosts", record })),
    ...plannedCosts.map(record => ({ kind: "plannedCosts", record }))
  ].filter(({ record }) => record.type !== "income");
}

function uncategorizedGroups() {
  const groups = new Map();
  expenseRecords().filter(({ record }) => !findCategory(record)).forEach(entry => {
    const key = normalizeText(entry.record.description);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  });
  return groups;
}

// Options are rebuilt on every render, so keep what is selected if it still exists.
function setSelectOptions(select, html, fallback) {
  const selected = select.value;
  select.innerHTML = html;
  select.value = selected;
  if (select.selectedIndex < 0) select.value = fallback;
}

function renderCategorySelects() {
  document.querySelectorAll("[data-category-select]").forEach(select => {
    setSelectOptions(select, categoryOptions("Kategorisiz"), "");
  });
  const filter = document.getElementById("transactionCategoryFilter");
  if (!filter.options.length) filter.innerHTML = '<option value="all" selected></option>';
  setSelectOptions(filter, `<option value="all">Tümü</option>${categoryOptions("Kategorisiz")}`, "all");
}

function renderCategories() {
  renderCategorySelects();
  const month = monthInput.value || localMonth();
  const format = value => installmentCurrency.format(value);
  const rows = summarizeCategories(currentLedger(), categories, month)
    .filter(row => row.spent > 0 || row.remaining > 0 || row.limit > 0)
    .sort((a, b) => b.spent - a.spent);
  const shares = drawCategoryDonut(rows);
  const largest = Math.max(1, ...rows.map(row => row.spent));
  document.getElementById("categoryPanel").hidden = rows.length === 0;
  document.getElementById("categoryMonth").textContent = monthLabel(month, true);
  document.getElementById("categorySummary").innerHTML = rows.map(row => {
    const share = shares.get(row.id);
    const percent = row.limit > 0 ? Math.floor((row.spent / row.limit) * 100 + 1e-9) : 0;
    const details = [
      ...(row.limit > 0 ? [`Limit ${format(row.limit)} · %${percent}`] : []),
      ...(row.remaining > 0 ? [`Toplam kalan ödeme ${format(row.remaining)}`] : [])
    ];
    return `<div class="category-row">
      <div class="category-row-head"><span>${share ? `<i class="swatch" style="background: ${share.color}"></i>` : ""}${escapeHtml(row.name)}</span><span>${share ? `<small>${escapeHtml(share.share)}</small>` : ""}${escapeHtml(format(row.spent))}</span></div>
      ${row.limit > 0 ? `<div class="category-bar ${percent >= 100 ? "over" : percent >= 80 ? "near" : ""}"><span style="width: ${Math.min(percent, 100)}%"></span></div>`
        : share ? `<div class="share-bar"><span style="width: ${row.spent / largest * 100}%; background: ${share.color}"></span></div>` : ""}
      ${details.length ? `<div class="data-row-meta">${escapeHtml(details.join(" · "))}</div>` : ""}
    </div>`;
  }).join("");

  const canEdit = canEditWorkspace();
  const disabled = canEdit ? "" : "disabled";
  document.getElementById("categoryList").innerHTML = categories.map(item => `
    <div class="category-edit-row" data-category-row="${escapeHtml(item.id)}">
      ${recordMark({ description: item.name, categoryId: item.id })}
      <label class="input-field"><span>Ad</span><input data-category-field="name" maxlength="40" value="${escapeHtml(item.name)}" ${disabled} /></label>
      <label class="input-field"><span>Aylık limit</span><input data-category-field="limit" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="Limitsiz" value="${item.limit > 0 ? Number(item.limit) : ""}" ${disabled} /></label>
      ${canEdit ? `<div class="row-actions">
        <button class="table-action" type="button" data-category-action="save">Kaydet</button>
        <button class="table-action delete" type="button" data-category-action="delete">Sil</button>
      </div>` : ""}
    </div>`).join("") || '<p class="empty-list">Henüz kategori yok.</p>';

  const groups = [...uncategorizedGroups()];
  document.getElementById("uncategorizedPanel").hidden = groups.length === 0 || categories.length === 0;
  document.getElementById("uncategorizedList").innerHTML = groups.map(([key, entries]) => `
    <div class="data-row">
      <div class="data-row-main">
        <div class="data-row-title">${escapeHtml(entries[0].record.description || "Gider")}</div>
        <div class="data-row-meta">${entries.length} kayıt</div>
      </div>
      <select data-uncategorized="${escapeHtml(key)}" aria-label="${escapeHtml(entries[0].record.description || "Gider")} kategorisi" ${disabled}>${categoryOptions("Kategori seç")}</select>
    </div>`).join("");
}

async function saveCategories(items, message) {
  if (!canEditWorkspace()) return false;
  if (!categoriesLoaded) {
    showToast("Kategoriler yüklenemediği için değiştirilemiyor. Sayfayı yenile.");
    return false;
  }
  const ownerUid = activeWorkspaceUid;
  try {
    if (!localPreview) {
      await userCollection(ownerUid, "settings").doc("categories").set({
        items,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
    if (ownerUid === activeWorkspaceUid) {
      categories = items;
      render();
    }
    showToast(message);
    return true;
  } catch (error) {
    console.error("HesapKitap category save error:", error);
    showToast("Kategoriler kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
    return false;
  }
}

function readCategory(nameInput, limitInput, id) {
  const name = nameInput.value.trim();
  if (!name) {
    showToast("Kategori adı boş olamaz.");
    return null;
  }
  if (!limitInput.reportValidity()) return null;
  if (categories.some(item => item.id !== id && normalizeText(item.name) === normalizeText(name))) {
    showToast("Bu adda bir kategori zaten var.");
    return null;
  }
  return { id, name, limit: Number(limitInput.value) || null };
}

async function addCategory(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const category = readCategory(
    document.getElementById("categoryName"),
    document.getElementById("categoryLimit"),
    `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  );
  if (category && await saveCategories([...categories, category], "Kategori eklendi.")) form.reset();
}

async function handleCategoryAction(button) {
  const row = button.closest("[data-category-row]");
  const id = row.dataset.categoryRow;
  if (button.dataset.categoryAction === "delete") {
    const count = expenseRecords().filter(({ record }) => record.categoryId === id).length;
    if (!confirm(count
      ? `Bu kategoride ${count} kayıt var. Kategori silinirse kayıtlar durur ama kategorisiz kalır. Silinsin mi?`
      : "Bu kategori silinsin mi?")) return;
    await saveCategories(categories.filter(item => item.id !== id), "Kategori silindi.");
    return;
  }
  const category = readCategory(
    row.querySelector('[data-category-field="name"]'),
    row.querySelector('[data-category-field="limit"]'),
    id
  );
  if (category) await saveCategories(categories.map(item => item.id === id ? category : item), "Kategori kaydedildi.");
}

async function categorizeGroup(select) {
  const categoryId = select.value;
  const entries = uncategorizedGroups().get(select.dataset.uncategorized);
  if (!categoryId || !entries || !canEditWorkspace()) return;
  select.disabled = true;
  try {
    await updateRecords(entries.map(entry => ({ ...entry, data: { categoryId } })));
    showToast(`${entries.length} kayda kategori verildi.`);
  } catch (error) {
    console.error("HesapKitap categorize error:", error);
    showToast("Kategori verilemedi. Lütfen tekrar dene.");
  } finally {
    render();
  }
}

// Fills in the category last used for the same description, unless one is already chosen.
function suggestCategory(formName) {
  const select = document.getElementById(`${formName}Category`);
  const description = normalizeText(document.getElementById(`${formName}Description`).value);
  if (!description || select.value || editingRecord) return;
  const match = expenseRecords().find(({ record }) =>
    normalizeText(record.description) === description && findCategory(record));
  if (match) select.value = match.record.categoryId;
}

function bindCategoryEvents() {
  document.getElementById("categoryForm").addEventListener("submit", addCategory);
  ["transaction", "recurring", "planned"].forEach(formName => {
    document.getElementById(`${formName}Description`).addEventListener("change", () => suggestCategory(formName));
  });
  document.getElementById("uncategorizedList").addEventListener("change", event => {
    if (event.target.matches("[data-uncategorized]")) categorizeGroup(event.target);
  });
  document.getElementById("categoryList").addEventListener("click", event => {
    const button = event.target.closest("[data-category-action]");
    if (button) handleCategoryAction(button);
  });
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
    const detail = (categoryName(item) ? `${categoryName(item)} · ` : "") + (kind === "recurringCosts"
      ? recurringDetail(item)
      : `${installments > 1 ? `${installments} taksit` : "Tek ödeme"} · ${item.startMonth ? longMonthLabel(item.startMonth) : ""}`);
    return `<div class="data-row">
      ${kind === "recurringCosts"
        ? item.payDay ? dateTile(item, String(item.payDay), "her ay") : recordMark(item)
        : item.startMonth ? dateTile(item, monthLabel(item.startMonth), item.startMonth.slice(0, 4)) : recordMark(item)}
      <div class="data-row-main">
        <div class="data-row-title">${escapeHtml(item.description || "Harcama")}</div>
        <div class="data-row-meta">${escapeHtml(detail)}</div>
        ${costForMonth(item, month) > 0 ? `<label class="realized-checkbox cost-realized-checkbox">
          <input type="checkbox" data-realized-cost="${escapeHtml(item.id)}" data-cost-collection="${kind}" data-cost-month="${escapeHtml(month)}" ${isCostRealizedForMonth(item, month) ? "checked" : ""} ${canEditWorkspace() ? "" : "disabled"} />
          <span>${escapeHtml(monthLabel(month, true))} ${isIncome ? "yattı" : "ödendi"}</span>
        </label>` : ""}
      </div>
      <span class="data-row-amount ${isIncome ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(kind === "recurringCosts" ? amount : amount / installments))}<small>${kind === "recurringCosts" ? "/ay" : installments > 1 ? "/taksit" : ""}</small>${kind === "recurringCosts" && !isIncome ? `<small class="yearly">yılda ${escapeHtml(currency.format(amount * 12))}</small>` : ""}</span>
      ${canEditWorkspace() ? `<div class="row-actions">
        <button class="table-action" type="button" data-edit-collection="${kind}" data-id="${escapeHtml(item.id)}">Düzenle</button>
        ${simpleListActions(kind, item)}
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
        ${recordMark({ description: invitation.inviteeEmail, categoryId: "" })}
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
        ${recordMark({ description: member.displayName || member.email, categoryId: "" })}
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
  drawForecastChart = () => drawForecast(forecast);
  drawForecastChart();
  renderForecast(forecast);
  renderExpectedSpending();
  renderDailyBudget();
}

function render() {
  renderCards();
  renderOverview();
  renderOverdue();
  renderCardPanel();
  renderUpcoming();
  renderNotes();
  renderPace();
  renderCategories();
  renderSavings();
  renderDebts();
  renderReports();
  renderAfford();
  renderJournal();
  renderCalendar();
  renderCardFilter();
  renderTransactions();
  renderDescriptionSuggestions();
  renderRecurringList();
  renderSimpleList("plannedList", plannedCosts, "plannedCosts");
  renderPercentageCalculations();
  renderPercentageResults();
  renderBackupStatus();
  renderSmartInsights();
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
  // An edited record that changed the entered cash keeps the cash in step with it.
  const previousCash = editing && collectionName === "transactions"
    ? Number(transactions.find(item => item.id === editing.id)?.cashTaken) || 0 : 0;
  if (previousCash) {
    const isStillPaid = recordData.realized && !(recordData.type === "expense" && recordData.installments > 1);
    recordData.cashTaken = !isStillPaid ? 0 : recordData.type === "income" ? -recordData.amount : recordData.amount;
    if (!canChangeCash(previousCash - recordData.cashTaken)) recordData.cashTaken = previousCash;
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
      if (previousCash && changeCash(previousCash - recordData.cashTaken)) {
        await flushMonthlyCashSave(localMonth());
      }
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
    document.getElementById("lastAmountButton").hidden = true;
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
  if (editingRecord) document.getElementById("lastAmountButton").hidden = true;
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
  document.getElementById("transactionCategoryField").hidden = !isExpense;
  document.querySelector(".transaction-amount-row").classList.toggle("single-column", !isExpense);
  modeField.hidden = !isExpense;
  modeField.disabled = !isExpense || !canEditWorkspace();
  document.getElementById("transactionAmountLabel").textContent = !isExpense
    ? "Tutar (₺)"
    : mode === "perInstallment" ? "Taksit başına tutar (₺)" : "Toplam tutar (₺)";
  document.getElementById("transactionSubmit").textContent = editingRecord?.collection === "transactions"
    ? "Değişiklikleri kaydet"
    : !isExpense ? "Geliri kaydet" : installments > 1 ? "Taksitli gideri ekle" : "Gideri kaydet";

  document.getElementById("transactionCardField").hidden = !isExpense || cards.length === 0;
  const payDayField = document.getElementById("transactionPayDayField");
  payDayField.hidden = !isExpense || !(installments > 1) || Boolean(selectedCard("transactionCard"));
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
  document.getElementById("recurringCategoryField").hidden = isIncome;
  document.getElementById("recurringAmountFromField").hidden = !editing;
  amountFromInput.required = editing;
  endInput.setCustomValidity(endMonth && endMonth < startMonth ? "Bitiş ayı başlangıç ayından önce olamaz." : "");
  document.getElementById("recurringSubmit").textContent = editing
    ? "Değişiklikleri kaydet"
    : isIncome ? "Düzenli gelir ekle" : "Sabit gider ekle";
}

function readCategoryId(formName) {
  return document.getElementById(`${formName}CategoryField`).hidden
    ? ""
    : document.getElementById(`${formName}Category`).value;
}

function readPayDay(inputId) {
  return Number(document.getElementById(inputId).value) || null;
}

function readTransactionPayment() {
  const card = document.getElementById("transactionType").value === "expense" && selectedCard("transactionCard");
  if (card) return { cardId: card.id, payDay: card.dueDay };
  return {
    cardId: "",
    payDay: document.getElementById("transactionPayDayField").hidden ? null : readPayDay("transactionPayDay")
  };
}

function readRecurringForm() {
  const startMonth = document.getElementById("recurringStart").value;
  const amount = Number(document.getElementById("recurringAmount").value);
  const record = {
    type: document.getElementById("recurringType").value,
    description: document.getElementById("recurringDescription").value.trim(),
    categoryId: readCategoryId("recurring"),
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

function selectTransactionCard(record) {
  const isKnown = cards.some(card => card.id === record.cardId);
  document.getElementById("transactionCard").value = isKnown ? `card:${record.cardId}` : "";
}

function beginEdit(collectionName, recordId) {
  if (!canEditWorkspace()) return;
  const record = recordsForCollection(collectionName).find(item => item.id === recordId);
  if (!record) {
    showToast("Düzenlenecek kayıt bulunamadı.");
    return;
  }
  if (record.cardBalance === "statement" && !record.realized && cards.some(card => card.id === record.cardId)) {
    openCardUpdate(record.cardId);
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
    document.getElementById("transactionCategory").value = findCategory(record)?.id || "";
    selectTransactionCard(record);
    // The month was already decided when the record was saved.
    transactionBudgetMonthCustomized = true;
    document.getElementById("transactionInstallments").value = String(installments);
    document.getElementById("transactionPayDay").value = record.payDay || "";
    document.getElementById("transactionNote").value = record.note || "";
    document.getElementById("transactionAmount").value = String(
      mode === "perInstallment" ? (Number(record.amount) || 0) / installments : Number(record.amount) || 0
    );
    setAmountMode("transaction", mode);
    updateInstallmentEntry();
  } else if (collectionName === "recurringCosts") {
    document.getElementById("recurringDescription").value = record.description || "";
    document.getElementById("recurringCategory").value = findCategory(record)?.id || "";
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
    document.getElementById("plannedCategory").value = findCategory(record)?.id || "";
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
  document.getElementById("transactionCategory").value = findCategory(record)?.id || "";
  selectTransactionCard(record);
  document.getElementById("transactionInstallments").value = String(installments);
  document.getElementById("transactionPayDay").value = record.payDay || "";
  document.getElementById("transactionAmount").value = String(
    mode === "perInstallment" ? (Number(record.amount) || 0) / installments : Number(record.amount) || 0
  );
  transactionBudgetMonthCustomized = false;
  setAmountMode("transaction", mode);
  if (selectedCard("transactionCard")) applyCardToTransactionForm();
  else updateInstallmentEntry();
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
  categories = DEFAULT_CATEGORIES;
  categoriesLoaded = false;
  resetSavings();
  resetNetWorth();
  resetSmartInsights();
  closeOpenedBackup();
  resetCards();
  resetCashSettings();
  setJournal(null);
  afford = null;
  renderWorkspaceSelector();
  updateWorkspaceAccess();
  render();
  renderNotifications();
  try {
    await loadUserData({ applyStartMonth: true });
  } catch (error) {
    console.error("HesapKitap workspace data load error:", error);
    showToast("Bu hesabın kayıtları yüklenemedi. Erişim yetkini kontrol et.");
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
      // The next person to sign in on this phone must not receive these reminders.
      await Promise.race([
        removeNotificationDevice().catch(error => console.error("HesapKitap device removal error:", error)),
        new Promise(resolve => setTimeout(resolve, 3000))
      ]);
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
      categoryId: readCategoryId("transaction"),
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
      ...readTransactionPayment(),
      note: document.getElementById("transactionNote").value.trim()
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
      categoryId: readCategoryId("planned"),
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
  document.addEventListener("change", event => {
    if (event.target.matches(".member-role-select")) updateMemberRole(event.target);
    const input = event.target;
    const { realizedTransaction, realizedInstallment, installmentMonth, realizedCost, costCollection, costMonth } = input.dataset;
    const transactionId = realizedTransaction || realizedInstallment;
    if (transactionId) {
      const record = transactions.find(item => item.id === transactionId);
      togglePaid(input, { kind: "transactions", record, month: installmentMonth || (record && transactionBudgetMonth(record)) });
    }
    if (realizedCost) {
      const record = recordsForCollection(costCollection).find(item => item.id === realizedCost);
      togglePaid(input, { kind: costCollection, record, month: costMonth });
    }
  });
  updateInstallmentEntry();
  monthInput.addEventListener("change", () => {
    if (!transactionBudgetMonthCustomized && !selectedCard("transactionCard")) {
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

function notificationDeviceRef() {
  let deviceId = localStorage.getItem("hesapkitap:device");
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    localStorage.setItem("hesapkitap:device", deviceId);
  }
  return userCollection(currentUser.uid, "notificationDevices").doc(deviceId);
}

async function notificationsSupported() {
  return Boolean(
    !localPreview
    && "Notification" in window
    && "serviceWorker" in navigator
    && window.firebase?.messaging
    && await firebase.messaging.isSupported()
  );
}

async function fetchMessagingToken() {
  return firebase.messaging().getToken({
    serviceWorkerRegistration: await navigator.serviceWorker.ready
  });
}

function readNotificationPreferences() {
  const checked = id => document.getElementById(id).checked;
  return {
    payments: checked("notifyPayments"),
    income: checked("notifyIncome"),
    weekly: checked("notifyWeekly"),
    limits: checked("notifyLimits"),
    alarms: checked("notifyAlarms"),
    report: checked("notifyReport"),
    reminders: checked("notifyReminders"),
    daysBefore: Number(document.getElementById("notifyDaysBefore").value)
  };
}

async function loadNotificationDevice() {
  const user = currentUser;
  notificationDevice = null;
  notificationError = "";
  if (await notificationsSupported()) {
    try {
      const snapshot = await notificationDeviceRef().get();
      if (currentUser !== user) return;
      if (snapshot.exists) {
        notificationDevice = snapshot.data();
        if (Notification.permission === "granted") {
          // The browser may replace the token at any time.
          const token = await fetchMessagingToken();
          if (currentUser !== user) return;
          if (token !== notificationDevice.token) {
            await notificationDeviceRef().update({ token });
            notificationDevice.token = token;
          }
        }
      }
    } catch (error) {
      console.error("HesapKitap notification load error:", error);
      notificationError = error.code === "permission-denied"
        ? "Bildirimler için güncel Firestore kurallarının dağıtılması gerekiyor."
        : "Bildirim ayarı yüklenemedi. Bağlantını kontrol edip sayfayı yenile.";
    }
  }
  await renderNotifications();
}

async function renderNotifications() {
  const supported = await notificationsSupported();
  const blocked = supported && Notification.permission === "denied";
  const enabled = supported && !blocked && Boolean(notificationDevice) && Notification.permission === "granted";
  const workspace = workspaces.find(item => item.ownerUid === (enabled ? notificationDevice.workspaceUid : activeWorkspaceUid));
  const workspaceName = workspace?.ownerName || "Artık erişemediğin bir hesap";
  const status = document.getElementById("notificationStatus");
  if (localPreview) status.textContent = "Bildirimler yerel önizlemede kapalıdır.";
  else if (!supported) status.textContent = "Bu tarayıcı bildirimleri desteklemiyor. Android'de Chrome kullan.";
  else if (blocked) status.textContent = "Bildirim izni engellenmiş. Telefonun uygulama ayarlarından HesapKitap veya Chrome bildirimlerine izin verip sayfayı yenile.";
  else if (notificationError) status.textContent = notificationError;
  else status.textContent = enabled
    ? `Bu cihazda açık. Hesap: ${workspaceName}. Her sabah kontrol edilir; bazen öğleni bulabilir.`
    : `Bu cihazda kapalı. Açarsan şu hesap için gelir: ${workspaceName}.`;
  const saveButton = document.getElementById("saveNotificationsButton");
  saveButton.textContent = enabled ? "Ayarları kaydet" : "Bu cihazda bildirimleri aç";
  saveButton.disabled = !supported || blocked;
  document.getElementById("testNotificationButton").hidden = !enabled;
  document.getElementById("disableNotificationsButton").hidden = !enabled;
  if (enabled) {
    document.getElementById("notifyPayments").checked = notificationDevice.payments;
    document.getElementById("notifyIncome").checked = notificationDevice.income;
    document.getElementById("notifyWeekly").checked = notificationDevice.weekly;
    document.getElementById("notifyLimits").checked = notificationDevice.limits !== false;
    document.getElementById("notifyReminders").checked = notificationDevice.reminders !== false;
    document.getElementById("notifyReport").checked = notificationDevice.report !== false;
    document.getElementById("notifyAlarms").checked = notificationDevice.alarms !== false;
    document.getElementById("notifyDaysBefore").value = String(notificationDevice.daysBefore);
  }
  renderPriceAlarms();
  renderJournal();
}

async function saveNotifications(event) {
  event.preventDefault();
  const button = document.getElementById("saveNotificationsButton");
  const preferences = readNotificationPreferences();
  button.disabled = true;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      showToast("Bildirim izni verilmedi.");
      return;
    }
    const device = {
      ...preferences,
      token: await fetchMessagingToken(),
      workspaceUid: activeWorkspaceUid
    };
    // Merging keeps the notifier's own record of what this device already received.
    await notificationDeviceRef().set({
      ...device,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    notificationDevice = device;
    notificationError = "";
    showToast("Bildirim ayarları kaydedildi.");
  } catch (error) {
    console.error("HesapKitap notification save error:", error);
    showToast(error.code === "permission-denied"
      ? "Bildirimler için güncel Firestore kurallarının dağıtılması gerekiyor."
      : "Bildirimler açılamadı. Bağlantını kontrol edip tekrar dene.");
  } finally {
    await renderNotifications();
  }
}

async function removeNotificationDevice() {
  if (!notificationDevice) return;
  await notificationDeviceRef().delete();
  notificationDevice = null;
  await firebase.messaging().deleteToken();
}

async function disableNotifications() {
  const button = document.getElementById("disableNotificationsButton");
  button.disabled = true;
  try {
    await removeNotificationDevice();
    showToast("Bu cihazda bildirimler kapatıldı.");
  } catch (error) {
    console.error("HesapKitap notification disable error:", error);
    showToast(notificationDevice ? "Bildirimler kapatılamadı. Lütfen tekrar dene." : "Bu cihazda bildirimler kapatıldı.");
  } finally {
    button.disabled = false;
    await renderNotifications();
  }
}

// Checks only this device's permission and display; the scheduled workflow sends the real ones.
async function showTestNotification() {
  try {
    const registration = await navigator.serviceWorker.ready;
    await registration.showNotification("HesapKitap", {
      body: "Hatırlatmalar bu şekilde görünecek.",
      tag: "test",
      icon: "icons/icon-192.png",
      badge: "icons/badge-96.png"
    });
  } catch (error) {
    console.error("HesapKitap test notification error:", error);
    showToast("Örnek bildirim gösterilemedi. Telefonun bildirim ayarlarını kontrol et.");
  }
}

function bindNotificationEvents() {
  document.getElementById("notificationForm").addEventListener("submit", saveNotifications);
  document.getElementById("testNotificationButton").addEventListener("click", showTestNotification);
  document.getElementById("disableNotificationsButton").addEventListener("click", disableNotifications);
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

// On small screens the full menu is a sheet opened from the bottom bar.
function setMenuOpen(open) {
  document.documentElement.classList.toggle("menu-open", open);
  document.getElementById("menuButton").setAttribute("aria-expanded", String(open));
}

function bindMenuEvents() {
  const isOpen = () => document.documentElement.classList.contains("menu-open");
  document.getElementById("menuButton").addEventListener("click", () => setMenuOpen(!isOpen()));
  document.getElementById("menuBackdrop").addEventListener("click", () => setMenuOpen(false));
  document.querySelectorAll("[data-view-link]").forEach(link => link.addEventListener("click", () => {
    setMenuOpen(false);
    window.scrollTo(0, 0);
  }));
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !isOpen()) return;
    setMenuOpen(false);
    document.getElementById("menuButton").focus();
  });
}

function updatePageView() {
  const views = ["dashboard", "transactions", "recurring", "planned", "sharing", "percentage", "notifications", "categories", "savings", "debts", "settings", "reports", "cards", "calendar", "journal", "tools", "help"];
  const requestedView = window.location.hash.slice(1);
  const activeView = views.includes(requestedView) ? requestedView : "dashboard";
  views.forEach(view => {
    document.getElementById(`${view}View`).hidden = view !== activeView;
  });
  document.querySelectorAll("[data-view-link]").forEach(link => {
    if (link.dataset.viewLink === activeView) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  // Charts can only be drawn once their page is visible, and some pages need today's prices.
  if (currentUser && needsMarketPrices()) refreshMarketPrices();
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
      notificationDevice = null;
      activeWorkspaceUid = null;
      activeWorkspaceRole = "owner";
      workspaces = [];
      transactions = [];
      recurringCosts = [];
      plannedCosts = [];
      percentageCalculations = [];
      monthlyCashByMonth = {};
      monthlyCashStatuses.clear();
      categories = DEFAULT_CATEGORIES;
      categoriesLoaded = false;
      resetSavings();
      resetNetWorth();
      resetSmartInsights();
      closeOpenedBackup();
      resetCards();
      setJournal(null);
      resetCashSettings();
      afford = null;
      selectingRecords = false;
      selectedRecords = new Set();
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
      await loadNotificationDevice();
      if (new URLSearchParams(location.search).has("quick")) {
        history.replaceState(null, "", "./");
        openQuickAdd();
      }
      openSharedText().catch(error => console.error("HesapKitap shared text error:", error));
    } catch (error) {
      console.error("HesapKitap load error:", error);
      showToast("Kayıtlar yüklenemedi. Firestore ve erişim kurallarını kontrol et.");
    }
  });
}

bindEvents();
bindMenuEvents();
bindNotificationEvents();
bindCategoryEvents();
bindSavingEvents();
bindDebtEvents();
bindBackupEvents();
bindAlarmEvents();
bindJournalEvents();
bindReportEvents();
bindCardEvents();
bindCardUpdateEvents();
bindPaymentEvents();
bindPlanningEvents();
bindQuickAddEvents();
bindRecordEvents();
bindRecurringEvents();
bindToolEvents();
bindSmartEvents();
bindRefreshEvents();
bindOverviewEvents();
setupInstall();
configureFirebase();
