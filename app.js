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
let transactions = [];
let recurringCosts = [];
let plannedCosts = [];
let toastTimer;

function localMonth(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function localDate(date = new Date()) {
  return `${localMonth(date)}-${String(date.getDate()).padStart(2, "0")}`;
}

monthInput.value = localMonth();
document.getElementById("transactionDate").value = localDate();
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

function collection(name) {
  if (!currentUser || !db) throw new Error("Oturum açık değil.");
  return db.collection("users").doc(currentUser.uid).collection(name);
}

async function loadUserData() {
  const [transactionSnapshot, recurringSnapshot, plannedSnapshot] = await Promise.all([
    collection("transactions").orderBy("date", "desc").get(),
    collection("recurringCosts").orderBy("createdAt", "desc").get(),
    collection("plannedCosts").orderBy("createdAt", "desc").get()
  ]);
  transactions = transactionSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  recurringCosts = recurringSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  plannedCosts = plannedSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  render();
}

function calculateForecast() {
  const start = monthInput.value || localMonth();
  return Array.from({ length: 12 }, (_, index) => {
    const month = monthOffset(start, index);
    let income = 0;
    let expenses = 0;

    transactions.forEach(transaction => {
      const transactionMonth = transaction.date?.slice(0, 7);
      if (transaction.type === "income") {
        if (transactionMonth === month) income += Number(transaction.amount) || 0;
        return;
      }
      if (!transactionMonth || transactionMonth > month) return;
      const installmentCount = Math.max(1, Number(transaction.installments) || 1);
      const installmentIndex = (Number(month.slice(0, 4)) - Number(transactionMonth.slice(0, 4))) * 12
        + Number(month.slice(5, 7)) - Number(transactionMonth.slice(5, 7));
      if (installmentIndex >= 0 && installmentIndex < installmentCount) {
        expenses += (Number(transaction.amount) || 0) / installmentCount;
      }
    });

    recurringCosts.forEach(cost => {
      if (cost.startMonth && cost.startMonth <= month) expenses += Number(cost.amount) || 0;
    });

    plannedCosts.forEach(cost => {
      if (!cost.startMonth || cost.startMonth > month) return;
      const installmentCount = Math.max(1, Number(cost.installments) || 1);
      const installmentIndex = (Number(month.slice(0, 4)) - Number(cost.startMonth.slice(0, 4))) * 12
        + Number(month.slice(5, 7)) - Number(cost.startMonth.slice(5, 7));
      if (installmentIndex >= 0 && installmentIndex < installmentCount) {
        expenses += (Number(cost.amount) || 0) / installmentCount;
      }
    });

    return { month, income, expenses, net: income - expenses };
  });
}

function renderMetrics(forecast) {
  const current = forecast[0];
  document.getElementById("incomeTotal").textContent = currency.format(current.income);
  document.getElementById("expenseTotal").textContent = currency.format(current.expenses);
  const net = document.getElementById("netTotal");
  net.textContent = currency.format(current.net);
  net.classList.toggle("negative", current.net < 0);
  document.getElementById("incomeHint").textContent = monthLabel(current.month, true);
}

function renderChart(forecast) {
  const svg = document.getElementById("cashFlowChart");
  const width = 900;
  const height = 250;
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
  const labels = forecast.map((item, index) => `
    <text class="chart-label" x="${x(index)}" y="${height - 5}" text-anchor="middle">${escapeHtml(monthLabel(item.month))}</text>
  `).join("");
  const circles = key => forecast.map((item, index) => `
    <circle class="chart-point-${key}" cx="${x(index)}" cy="${y(item[key])}" r="3.5">
      <title>${escapeHtml(monthLabel(item.month, true))}: ${escapeHtml(currency.format(item[key]))}</title>
    </circle>
  `).join("");
  svg.innerHTML = `${grid}<polyline class="chart-income" points="${points("income")}"></polyline>
    <polyline class="chart-expense" points="${points("expenses")}"></polyline>
    ${circles("income")}${circles("expenses")}${labels}`;
}

function renderForecast(forecast) {
  document.getElementById("forecastGrid").innerHTML = forecast.slice(0, 6).map(item => `
    <article class="forecast-month">
      <span>${escapeHtml(monthLabel(item.month, true))}</span>
      <strong class="${item.net < 0 ? "negative" : ""}">${escapeHtml(currency.format(item.net))}</strong>
      <small>Net kalan</small>
    </article>
  `).join("");
}

function renderTransactions() {
  const list = document.getElementById("transactionList");
  const recent = [...transactions].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 8);
  document.getElementById("transactionCount").textContent = transactions.length;
  list.innerHTML = recent.length ? recent.map(item => {
    const installments = Math.max(1, Number(item.installments) || 1);
    const installmentDetail = item.type === "expense" && installments > 1
      ? ` · ${installments} taksit · ${installmentCurrency.format((Number(item.amount) || 0) / installments)}/ay`
      : "";
    return `
      <div class="data-row">
        <div class="data-row-main">
          <div class="data-row-title">${escapeHtml(item.description || "Hareket")}</div>
          <div class="data-row-meta">${escapeHtml(item.date || "")}${installmentDetail}</div>
        </div>
        <span class="data-row-amount ${item.type === "income" ? "income" : "expense"}">${item.type === "income" ? "+" : "−"}${escapeHtml(currency.format(Number(item.amount) || 0))}</span>
        <button class="delete-entry" type="button" data-collection="transactions" data-id="${escapeHtml(item.id)}" aria-label="Hareketi sil">×</button>
      </div>
    `;
  }).join("") : '<p class="empty-list">Henüz hareket eklenmedi.</p>';
}

function renderSimpleList(elementId, entries, kind) {
  const element = document.getElementById(elementId);
  element.innerHTML = entries.length ? entries.map(item => {
    const amount = Number(item.amount) || 0;
    const installments = Math.max(1, Number(item.installments) || 1);
    const detail = kind === "recurringCosts"
      ? `Aylık · ${item.startMonth || ""}`
      : `${installments} taksit · ${item.startMonth || ""}`;
    return `<div class="data-row">
      <div class="data-row-main">
        <div class="data-row-title">${escapeHtml(item.description || "Harcama")}</div>
        <div class="data-row-meta">${escapeHtml(detail)}</div>
      </div>
      <span class="data-row-amount expense">${escapeHtml(currency.format(kind === "recurringCosts" ? amount : amount / installments))}<small>${kind === "recurringCosts" ? "/ay" : "/taksit"}</small></span>
      <button class="delete-entry" type="button" data-collection="${kind}" data-id="${escapeHtml(item.id)}" aria-label="Kaydı sil">×</button>
    </div>`;
  }).join("") : '<p class="empty-list">Henüz kayıt eklenmedi.</p>';
}

function render() {
  const forecast = calculateForecast();
  renderMetrics(forecast);
  renderChart(forecast);
  renderForecast(forecast);
  renderTransactions();
  renderSimpleList("recurringList", recurringCosts, "recurringCosts");
  renderSimpleList("plannedList", plannedCosts, "plannedCosts");
}

async function handleSubmit(event, collectionName, createRecord) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  try {
    await collection(collectionName).add({
      ...createRecord(),
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    form.reset();
    setFormDefaults();
    await loadUserData();
    showToast("Kaydedildi.");
  } catch (error) {
    console.error("HesapKitap save error:", error);
    showToast("Kaydedilemedi. Bağlantını ve Firebase kurallarını kontrol et.");
  }
}

function setFormDefaults() {
  document.getElementById("transactionDate").value = localDate();
  document.getElementById("transactionInstallments").value = "1";
  document.getElementById("recurringStart").value = localMonth();
  document.getElementById("plannedStart").value = monthInput.value || localMonth();
  document.getElementById("plannedInstallments").value = "1";
  updateInstallmentEntry();
}

function updateInstallmentEntry() {
  const type = document.getElementById("transactionType").value;
  const amount = Number(document.getElementById("transactionAmount").value);
  const installmentsInput = document.getElementById("transactionInstallments");
  const installments = Number(installmentsInput.value);
  const isExpense = type === "expense";
  const preview = document.getElementById("installmentPreview");

  installmentsInput.disabled = !isExpense;
  document.getElementById("transactionAmountLabel").textContent = isExpense ? "Toplam tutar (₺)" : "Tutar (₺)";
  document.getElementById("transactionSubmit").textContent = !isExpense
    ? "Geliri kaydet"
    : installments > 1 ? "Taksitli gideri ekle" : "Gideri kaydet";

  const showPreview = isExpense && amount > 0 && Number.isInteger(installments) && installments > 1;
  preview.hidden = !showPreview;
  preview.textContent = showPreview
    ? `${installments} ay boyunca ${installmentCurrency.format(amount / installments)} · Toplam ${installmentCurrency.format(amount)}`
    : "";
}

async function deleteRecord(button) {
  if (!confirm("Bu kaydı silmek istediğine emin misin?")) return;
  try {
    await collection(button.dataset.collection).doc(button.dataset.id).delete();
    await loadUserData();
    showToast("Kayıt silindi.");
  } catch (error) {
    console.error("HesapKitap delete error:", error);
    showToast("Kayıt silinemedi. Lütfen tekrar dene.");
  }
}

function bindEvents() {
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
      await auth.signOut();
      showToast("Çıkış yapıldı.");
    } catch (error) {
      console.error("HesapKitap sign-out error:", error);
      showToast("Çıkış yapılamadı. Lütfen tekrar dene.");
    }
  });
  document.getElementById("transactionForm").addEventListener("submit", event => handleSubmit(
    event,
    "transactions",
    () => ({
      type: document.getElementById("transactionType").value,
      date: document.getElementById("transactionDate").value,
      description: document.getElementById("transactionDescription").value.trim(),
      amount: Number(document.getElementById("transactionAmount").value),
      installments: document.getElementById("transactionType").value === "expense"
        ? Number(document.getElementById("transactionInstallments").value)
        : 1
    })
  ));
  document.getElementById("recurringForm").addEventListener("submit", event => handleSubmit(
    event,
    "recurringCosts",
    () => ({
      description: document.getElementById("recurringDescription").value.trim(),
      amount: Number(document.getElementById("recurringAmount").value),
      startMonth: document.getElementById("recurringStart").value
    })
  ));
  document.getElementById("plannedForm").addEventListener("submit", event => handleSubmit(
    event,
    "plannedCosts",
    () => ({
      description: document.getElementById("plannedDescription").value.trim(),
      amount: Number(document.getElementById("plannedAmount").value),
      installments: Number(document.getElementById("plannedInstallments").value),
      startMonth: document.getElementById("plannedStart").value
    })
  ));
  document.getElementById("transactionType").addEventListener("change", updateInstallmentEntry);
  document.getElementById("transactionAmount").addEventListener("input", updateInstallmentEntry);
  document.getElementById("transactionInstallments").addEventListener("input", updateInstallmentEntry);
  updateInstallmentEntry();
  monthInput.addEventListener("change", render);
  document.addEventListener("click", event => {
    const button = event.target.closest(".delete-entry");
    if (button) deleteRecord(button);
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
      transactions = [];
      recurringCosts = [];
      plannedCosts = [];
      appView.hidden = true;
      authView.hidden = false;
      return;
    }
    document.getElementById("accountLabel").textContent = user.displayName || user.email || "";
    authView.hidden = true;
    appView.hidden = false;
    try {
      await loadUserData();
    } catch (error) {
      console.error("HesapKitap load error:", error);
      showToast("Kayıtlar yüklenemedi. Firestore ve erişim kurallarını kontrol et.");
    }
  });
}

bindEvents();
configureFirebase();
