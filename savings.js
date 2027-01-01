// Savings page: purchases and sales of gold, currencies, and other assets.
// Calculations are in notifier/portfolio.js and charts in charts.js.
// Loaded before app.js; shared helpers and state from app.js are only used at run time.

const MARKET_PRICES_KEY = "hesapkitap:market-prices";
const MARKET_REFRESH_MS = 10 * 60 * 1000;
const MARKET_RETRY_MS = 60 * 1000;

let marketPrices = readStoredMarketPrices();
let marketFetchedAt = 0;
let marketAttemptedAt = 0;
let marketStatus = "";

let savings = [];
let savingSettings = {};
let savingPriceDays = {};
let savingsLoaded = false;
let editingSavingId = null;

function resetSavings() {
  savings = [];
  savingSettings = {};
  savingPriceDays = {};
  priceAlarms = [];
  savingsLoaded = false;
  if (editingSavingId) resetSavingForm();
}

function readStoredMarketPrices() {
  try {
    const stored = JSON.parse(localStorage.getItem(MARKET_PRICES_KEY));
    return stored?.updatedAt && stored.prices ? stored : null;
  } catch {
    return null;
  }
}

// Pages that show gold or currency prices even to someone without savings.
function needsMarketPrices() {
  return ["#tools", "#debts"].includes(location.hash);
}

async function refreshMarketPrices({ force = false } = {}) {
  const now = Date.now();
  if (marketStatus === "loading") return;
  if (!needsMarketPrices() && !priceAlarms.length && !savings.some(record => savingAsset(record.assetId).symbol)) return;
  if (!force && (now - marketFetchedAt < MARKET_REFRESH_MS || now - marketAttemptedAt < MARKET_RETRY_MS)) return;
  marketAttemptedAt = now;
  marketStatus = "loading";
  renderMarketStatus();
  try {
    // The feed occasionally drops a connection, so try once more before giving up.
    marketPrices = await fetchMarketPrices().catch(fetchMarketPrices);
    marketFetchedAt = Date.now();
    marketStatus = "";
    try {
      localStorage.setItem(MARKET_PRICES_KEY, JSON.stringify(marketPrices));
    } catch {
      // Prices still work for this visit when storage is unavailable.
    }
  } catch (error) {
    console.error("HesapKitap market price error:", error);
    marketStatus = "failed";
  }
  renderSavings();
  renderDebts();
  renderConverter();
}

function formatMarketTime(updatedAt) {
  return `${formatDay(updatedAt.slice(0, 10))} ${updatedAt.slice(11, 16)}`;
}

function renderMarketStatus() {
  const automatic = savings.some(record => savingAsset(record.assetId).symbol);
  const last = marketPrices ? ` Son bilinen fiyatlar: ${formatMarketTime(marketPrices.updatedAt)}.` : "";
  const text = marketStatus === "loading"
    ? "Fiyatlar alınıyor…"
    : marketStatus === "failed"
      ? `Güncel fiyatlara ulaşılamadı.${last}`
      : marketPrices ? `Altın ve döviz alış fiyatları: ${formatMarketTime(marketPrices.updatedAt)}` : "";
  document.getElementById("marketStatus").hidden = !automatic;
  document.getElementById("marketStatusText").textContent = text;
  document.getElementById("refreshPrices").disabled = marketStatus === "loading";
}

// Reads daily records kept in one settings document per year.
async function loadDailyHistory(ownerUid, documentId) {
  const years = [];
  for (let year = HISTORY_START_YEAR; year <= Number(localDate().slice(0, 4)); year += 1) years.push(year);
  const history = await Promise.all(years.map(year =>
    userCollection(ownerUid, "settings").doc(documentId(year)).get()));
  return Object.assign({}, ...history.map(snapshot => snapshot.data()?.days || {}));
}

async function loadSavingSettings(ownerUid) {
  const [saved, alarms, priceDays] = await Promise.all([
    userCollection(ownerUid, "settings").doc("savings").get(),
    userCollection(ownerUid, "settings").doc("priceAlarms").get(),
    loadDailyHistory(ownerUid, priceHistoryId)
  ]);
  return { settings: saved.data() || {}, priceDays, alarms: alarms.data()?.items || [] };
}

// Stores today's prices for the charts. The daily GitHub Actions run does the same,
// so a day is recorded even when nobody opens the app.
async function recordPrices({ force = false } = {}) {
  if (!savingsLoaded || !canEditWorkspace() || !savings.length) return;
  const today = localDate();
  const day = pricesToRecord(savings, savingSettings.prices, marketPrices, today);
  const stored = savingPriceDays[today] || {};
  const changed = Object.keys(day).some(id => force ? day[id] !== stored[id] : !(id in stored));
  if (!changed) return;
  savingPriceDays = { ...savingPriceDays, [today]: { ...stored, ...day } };
  if (localPreview) return;
  try {
    await collection("settings").doc(priceHistoryId(today.slice(0, 4))).set({ days: { [today]: day } }, { merge: true });
  } catch (error) {
    console.error("HesapKitap price history error:", error);
  }
}

function currentPortfolio() {
  return valueHoldings(calculateHoldings(savings).holdings, savingSettings.prices, marketPrices);
}

function savingAssets() {
  return [
    ...SAVING_ASSETS,
    ...(savingSettings.customAssets || []).map(asset => ({ ...asset, group: "Kendi eklediklerim" }))
  ];
}

function savingAsset(id) {
  return savingAssets().find(asset => asset.id === id) || { id, name: "Bilinmeyen varlık", unit: "" };
}

function formatQuantity(quantity, unit) {
  if (Privacy.isHidden()) return `••• ${unit}`.trim();
  return `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 8 }).format(quantity)} ${unit}`.trim();
}

function formatProfit(profit, cost) {
  // Avoid showing "-₺0,00" for rounding leftovers.
  const rounded = Math.round(profit * 100) / 100 + 0;
  const percent = cost > 0
    ? ` (%${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 }).format(Math.abs(profit / cost * 100))})`
    : "";
  return `${rounded > 0 ? "+" : ""}${installmentCurrency.format(rounded)}${percent}`;
}

function profitClass(profit) {
  return profit < -0.005 ? "expense" : "income";
}

function formatDay(date) {
  return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(date));
}

function renderSavings() {
  const format = value => installmentCurrency.format(value);
  const { holdings, saleProfits } = calculateHoldings(savings);
  const portfolio = valueHoldings(holdings, savingSettings.prices, marketPrices);
  const canEdit = canEditWorkspace();
  const disabled = canEdit ? "" : "disabled";
  const setProfit = (id, profit, cost) => {
    const element = document.getElementById(id);
    element.textContent = formatProfit(profit, cost);
    element.className = profit < -0.005 ? "negative" : "positive";
  };

  document.getElementById("savingsValue").textContent = format(portfolio.value);
  document.getElementById("savingsCost").textContent = format(portfolio.cost);
  setProfit("savingsProfit", portfolio.profit, portfolio.cost);
  setProfit("savingsRealized", portfolio.realized, 0);

  document.getElementById("savingsPanel").hidden = portfolio.value <= 0;
  document.getElementById("savingsPanelValue").textContent = format(portfolio.value);
  document.getElementById("savingsPanelProfit").textContent = `Kâr / zarar ${formatProfit(portfolio.profit, portfolio.cost)}`;

  const goal = Number(savingSettings.goal) || 0;
  const goalPercent = goal > 0 ? Math.floor(portfolio.value / goal * 100 + 1e-9) : 0;
  const pace = goal > portfolio.value ? monthsToGoal(savings, goal - portfolio.value, localDate()) : null;
  const paceText = pace ? pace.months > 600 ? "" : ` · ayda ortalama ${format(pace.monthly)} ekliyorsun; bu hızla ${longMonthLabel(monthOffset(localMonth(), pace.months))} gibi ulaşırsın` : "";
  document.getElementById("savingGoalProgress").innerHTML = goal > 0
    ? `<div class="category-bar"><span style="width: ${Math.min(goalPercent, 100)}%"></span></div>
       <p class="monthly-cash-note">${escapeHtml(portfolio.value >= goal
         ? `Hedefe ulaştın: ${format(goal)}`
         : `Hedef ${format(goal)} · %${goalPercent} · ${format(goal - portfolio.value)} kaldı${paceText}`)}</p>`
    : "";
  const goalInput = document.getElementById("savingGoal");
  if (document.activeElement !== goalInput) goalInput.value = goal || "";

  const owned = portfolio.rows.filter(row => row.quantity > 0).sort((a, b) => b.value - a.value);
  const holdingList = document.getElementById("holdingList");
  const typing = holdingList.contains(document.activeElement) && document.activeElement.matches("[data-price-input]")
    ? { assetId: document.activeElement.closest("[data-holding]").dataset.holding, value: document.activeElement.value }
    : null;
  holdingList.innerHTML = owned.map(row => {
    const asset = savingAsset(row.assetId);
    const share = portfolio.value > 0 ? Math.round(row.value / portfolio.value * 100) : 0;
    return `<div class="category-row" data-holding="${escapeHtml(row.assetId)}">
      <div class="category-row-head"><span>${escapeHtml(asset.name)} · ${escapeHtml(formatQuantity(row.quantity, asset.unit))}</span><span>${escapeHtml(format(row.value))}</span></div>
      <div class="category-bar"><span style="width: ${share}%"></span></div>
      <div class="holding-details">
        <span class="data-row-meta">Payı %${share} · Ortalama maliyet ${escapeHtml(format(row.cost / row.quantity))} · Toplam maliyet ${escapeHtml(format(row.cost))}</span>
        <span class="data-row-amount ${profitClass(row.profit)}">${escapeHtml(formatProfit(row.profit, row.cost))}</span>
      </div>
      <div class="holding-price">
        <label class="input-field"><span>Güncel birim fiyat (₺)</span><input data-price-input type="number" min="0" step="any" inputmode="decimal" value="${Number(row.price.toFixed(4))}" ${disabled} /></label>
        ${canEdit ? `<button class="table-action" type="button" data-save-price>${asset.symbol && row.source !== "entered" ? "Kendi fiyatımı kullan" : "Fiyatı güncelle"}</button>` : ""}
        ${canEdit && asset.symbol && row.source === "entered" ? '<button class="table-action" type="button" data-auto-price>Otomatiğe dön</button>' : ""}
      </div>
      <span class="data-row-meta">${{ entered: "Girdiğin fiyat", market: "Otomatik alış fiyatı", trade: "Son işlemindeki fiyat" }[row.source]} · ${escapeHtml(formatDay(row.priceDate))}</span>
    </div>`;
  }).join("") || '<p class="empty-list">Henüz birikim eklenmedi. Aşağıdan ilk alımını kaydet.</p>';
  // Keep what the user is typing when prices arrive.
  const typedInput = typing && holdingList.querySelector(`[data-holding="${CSS.escape(typing.assetId)}"] [data-price-input]`);
  if (typedInput) {
    typedInput.value = typing.value;
    typedInput.focus({ preventScroll: true });
  }

  recordPrices();
  renderSavingCharts(portfolio, owned);
  renderSavingOptions();
  renderSavingHistory(saleProfits);
  renderPriceAlarms();
  renderMarketStatus();
  refreshMarketPrices();
}

function renderSavingOptions() {
  const assets = savingAssets();
  const options = [...new Set(assets.map(asset => asset.group))].map(group =>
    `<optgroup label="${group}">${assets.filter(asset => asset.group === group).map(asset =>
      `<option value="${escapeHtml(asset.id)}">${escapeHtml(asset.name)}</option>`).join("")}</optgroup>`).join("");
  setSelectOptions(
    document.getElementById("savingAsset"),
    `${options}<option value="new">+ Başka bir varlık ekle</option>`,
    SAVING_ASSETS[0].id
  );
  const used = assets.filter(asset => savings.some(record => record.assetId === asset.id));
  const filter = document.getElementById("savingAssetFilter");
  setSelectOptions(filter, `<option value="all">Tümü</option>${used.map(asset =>
    `<option value="${escapeHtml(asset.id)}">${escapeHtml(asset.name)}</option>`).join("")}`, "all");
  document.getElementById("savingPlaces").innerHTML = [...new Set(savings.map(record => record.place).filter(Boolean))]
    .map(place => `<option value="${escapeHtml(place)}"></option>`).join("");
  updateSavingEntry();
}

function renderSavingHistory(saleProfits = calculateHoldings(savings).saleProfits) {
  const format = value => installmentCurrency.format(value);
  const assetId = document.getElementById("savingAssetFilter").value;
  const side = document.getElementById("savingSideFilter").value;
  const visible = savings
    .filter(record => assetId === "all" || record.assetId === assetId)
    .filter(record => side === "all" || record.side === side)
    .sort((a, b) => b.date.localeCompare(a.date));
  document.getElementById("savingHistory").innerHTML = visible.map(record => {
    const asset = savingAsset(record.assetId);
    const isSale = record.side === "sell";
    const details = [
      formatDay(record.date),
      `${formatQuantity(record.quantity, asset.unit)} × ${format(record.unitPrice)}`,
      ...(record.place ? [record.place] : []),
      ...(record.fee ? [`masraf ${format(record.fee)}`] : []),
      ...(record.note ? [record.note] : [])
    ];
    const profit = saleProfits.get(record.id);
    return `<div class="data-row saving-row">
      <div class="data-row-main">
        <div class="data-row-title"><span class="transaction-type ${isSale ? "expense" : "income"}">${isSale ? "Satış" : "Alış"}</span> ${escapeHtml(asset.name)}</div>
        <div class="data-row-meta">${escapeHtml(details.join(" · "))}</div>
      </div>
      <span class="data-row-amount">${escapeHtml(format(record.quantity * record.unitPrice))}${profit == null ? "" : `<small class="transaction-detail amount-cell ${profitClass(profit)}">${escapeHtml(formatProfit(profit, 0))}</small>`}</span>
      ${canEditWorkspace() ? `<div class="row-actions">
        <button class="table-action" type="button" data-edit-saving="${escapeHtml(record.id)}">Düzenle</button>
        <button class="table-action delete" type="button" data-delete-saving="${escapeHtml(record.id)}">Sil</button>
      </div>` : ""}
    </div>`;
  }).join("") || `<p class="empty-list">${savings.length ? "Bu filtreye uygun işlem yok." : "Henüz alış veya satış yok."}</p>`;
}

function savingAmountMode() {
  return document.querySelector('input[name="savingAmountMode"]:checked').value;
}

function updateSavingEntry() {
  const byId = id => document.getElementById(id);
  const isSale = byId("savingSide").value === "sell";
  const isNew = byId("savingAsset").value === "new";
  const quantity = Number(byId("savingQuantity").value);
  const amount = Number(byId("savingAmount").value);
  const isTotal = savingAmountMode() === "total";
  const asset = isNew ? { unit: byId("savingAssetUnit").value } : savingAsset(byId("savingAsset").value);
  byId("savingNewAsset").hidden = !isNew;
  byId("savingAssetName").required = isNew;
  byId("savingQuantityLabel").textContent = asset.unit ? `Miktar (${asset.unit})` : "Miktar";
  byId("savingAmountLabel").textContent = isTotal ? "Toplam tutar (₺)" : "Birim fiyat (₺)";
  byId("savingPlaceLabel").textContent = isSale ? "Nereye satıldı? (isteğe bağlı)" : "Nereden alındı? (isteğe bağlı)";
  byId("savingDate").max = localDate();
  byId("savingSubmit").textContent = editingSavingId ? "Değişiklikleri kaydet" : isSale ? "Satışı kaydet" : "Alışı kaydet";
  byId("cancelSavingEdit").hidden = !editingSavingId;
  const hints = [];
  if (quantity > 0 && amount > 0) {
    hints.push(isTotal
      ? `Birim fiyat ${installmentCurrency.format(amount / quantity)}`
      : `Toplam ${installmentCurrency.format(amount * quantity)}`);
  }
  if (isSale && !isNew) {
    const held = calculateHoldings(savings.filter(record => record.id !== editingSavingId)).holdings
      .find(holding => holding.assetId === asset.id)?.quantity || 0;
    hints.push(`Elindeki miktar ${formatQuantity(held, asset.unit)}`);
  }
  byId("savingPreview").textContent = hints.join(" · ");
  byId("savingPreview").hidden = hints.length === 0;
}

function resetSavingForm() {
  editingSavingId = null;
  document.getElementById("savingForm").reset();
  document.getElementById("savingDate").value = localDate();
  updateSavingEntry();
}

function showOversold(record) {
  const asset = savingAsset(record.assetId);
  showToast(`${formatDay(record.date)} tarihli ${asset.name} satışı o gün elindeki miktardan fazla oluyor.`);
}

function savingsWritable() {
  if (!canEditWorkspace()) return false;
  if (savingsLoaded) return true;
  showToast("Birikimler yüklenemediği için değiştirilemiyor. Sayfayı yenile.");
  return false;
}

// Merges the given fields into settings/savings.
async function saveSavingSettings(data) {
  if (!localPreview) await collection("settings").doc("savings").set(data, { merge: true });
  savingSettings = {
    ...savingSettings,
    ...data,
    prices: { ...savingSettings.prices, ...data.prices }
  };
}

async function submitSaving(event) {
  event.preventDefault();
  const byId = id => document.getElementById(id);
  if (!byId("savingForm").reportValidity() || !savingsWritable()) return;
  const quantity = Number(byId("savingQuantity").value);
  const amount = Number(byId("savingAmount").value);
  let assetId = byId("savingAsset").value;
  let newAsset = null;
  if (assetId === "new") {
    const name = byId("savingAssetName").value.trim();
    const existing = savingAssets().find(asset => normalizeText(asset.name) === normalizeText(name));
    if (!name) {
      showToast("Varlık adı boş olamaz.");
      return;
    }
    newAsset = existing ? null : { id: `v-${crypto.randomUUID()}`, name, unit: byId("savingAssetUnit").value.trim() };
    assetId = existing?.id || newAsset.id;
  }
  const record = {
    side: byId("savingSide").value,
    assetId,
    date: byId("savingDate").value,
    quantity,
    unitPrice: savingAmountMode() === "total" ? amount / quantity : amount,
    fee: Number(byId("savingFee").value) || 0,
    place: byId("savingPlace").value.trim(),
    note: byId("savingNote").value.trim()
  };
  const id = editingSavingId || `preview-${crypto.randomUUID()}`;
  const next = [...savings.filter(item => item.id !== editingSavingId), { id, ...record }];
  const { oversold } = calculateHoldings(next);
  if (oversold) {
    showOversold(oversold);
    return;
  }
  const button = byId("savingSubmit");
  button.disabled = true;
  try {
    if (newAsset) await saveSavingSettings({ customAssets: [...(savingSettings.customAssets || []), newAsset] });
    if (localPreview) {
      savings = next;
      render();
    } else {
      const timestamp = firebase.firestore.FieldValue.serverTimestamp();
      if (editingSavingId) await collection("savings").doc(editingSavingId).update({ ...record, updatedAt: timestamp });
      else await collection("savings").add({ ...record, createdAt: timestamp });
      await loadUserData();
    }
    resetSavingForm();
    showToast(record.side === "sell" ? "Satış kaydedildi." : "Alış kaydedildi.");
  } catch (error) {
    console.error("HesapKitap saving save error:", error);
    showToast("Birikim kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    button.disabled = !canEditWorkspace();
  }
}

function editSaving(id) {
  const record = savings.find(item => item.id === id);
  if (!record || !canEditWorkspace()) return;
  const set = (inputId, value) => { document.getElementById(inputId).value = value; };
  resetSavingForm();
  editingSavingId = id;
  set("savingSide", record.side);
  set("savingAsset", record.assetId);
  set("savingDate", record.date);
  set("savingQuantity", record.quantity);
  set("savingAmount", record.unitPrice);
  set("savingFee", record.fee || "");
  set("savingPlace", record.place || "");
  set("savingNote", record.note || "");
  updateSavingEntry();
  document.getElementById("savingForm").scrollIntoView?.({ behavior: "smooth", block: "center" });
}

async function deleteSaving(id) {
  if (!savingsWritable()) return;
  const next = savings.filter(item => item.id !== id);
  const { oversold } = calculateHoldings(next);
  if (oversold) {
    showOversold(oversold);
    return;
  }
  if (!confirm("Bu birikim işlemini silmek istediğine emin misin?")) return;
  try {
    if (!localPreview) await collection("savings").doc(id).delete();
    savings = next;
    if (editingSavingId === id) resetSavingForm();
    render();
    showToast("İşlem silindi.");
  } catch (error) {
    console.error("HesapKitap saving delete error:", error);
    showToast("İşlem silinemedi. Lütfen tekrar dene.");
  }
}

async function saveSavingPrice(button) {
  const row = button.closest("[data-holding]");
  const input = row.querySelector("[data-price-input]");
  const price = Number(input.value);
  if (!(price > 0)) {
    showToast("Geçerli bir fiyat gir.");
    return;
  }
  if (!savingsWritable()) return;
  try {
    await saveSavingSettings({ prices: { [row.dataset.holding]: { price, date: localDate(), manual: true } } });
    recordPrices({ force: true });
    render();
    showToast("Güncel fiyat kaydedildi.");
  } catch (error) {
    console.error("HesapKitap saving price error:", error);
    showToast("Fiyat kaydedilemedi. Lütfen tekrar dene.");
  }
}

async function useAutomaticPrice(assetId) {
  if (!savingsWritable()) return;
  try {
    await saveSavingSettings({ prices: { [assetId]: null } });
    recordPrices({ force: true });
    render();
    showToast("Otomatik fiyata dönüldü.");
  } catch (error) {
    console.error("HesapKitap automatic price error:", error);
    showToast("Fiyat değiştirilemedi. Lütfen tekrar dene.");
  }
}

async function saveSavingGoal(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity() || !savingsWritable()) return;
  const input = document.getElementById("savingGoal");
  try {
    await saveSavingSettings({ goal: Number(input.value) || null });
    input.blur();
    render();
    showToast(savingSettings.goal ? "Hedef kaydedildi." : "Hedef kaldırıldı.");
  } catch (error) {
    console.error("HesapKitap saving goal error:", error);
    showToast("Hedef kaydedilemedi. Lütfen tekrar dene.");
  }
}

function bindSavingEvents() {
  const byId = id => document.getElementById(id);
  byId("savingForm").addEventListener("submit", submitSaving);
  byId("savingForm").addEventListener("input", updateSavingEntry);
  byId("cancelSavingEdit").addEventListener("click", resetSavingForm);
  byId("savingGoalForm").addEventListener("submit", saveSavingGoal);
  byId("savingAssetFilter").addEventListener("change", () => renderSavingHistory());
  byId("savingSideFilter").addEventListener("change", () => renderSavingHistory());
  byId("savingsView").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    if ("savePrice" in button.dataset) saveSavingPrice(button);
    if ("autoPrice" in button.dataset) useAutomaticPrice(button.closest("[data-holding]").dataset.holding);
    if (button.id === "refreshPrices") refreshMarketPrices({ force: true });
    if (button.dataset.editSaving) editSaving(button.dataset.editSaving);
    if (button.dataset.deleteSaving) deleteSaving(button.dataset.deleteSaving);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshMarketPrices();
  });
  bindSavingCharts();
  byId("savingDate").value = localDate();
}
