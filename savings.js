// Savings page: purchases and sales of gold, currencies, and other assets.
// Calculations are in notifier/portfolio.js, drawing in savings-view.js, and charts in charts.js.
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
  editingAlarmId = null;
  lastSavingsValue = null;
  closeSavingSheets();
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
  return ["#tools", "#debts"].includes(location.hash) || location.hash === "#savings" && (savingTab === "market" || document.getElementById("savingSheet").open);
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
  renderSmartInsights();
  if (document.getElementById("savingSheet").open) updateSavingEntry();
}

function formatMarketTime(updatedAt) {
  return `${formatDay(updatedAt.slice(0, 10))} ${updatedAt.slice(11, 16)}`;
}

// The feed's clock is Turkish time.
function marketAge(updatedAt) {
  const minutes = Math.round((Date.now() - Date.parse(`${updatedAt.slice(0, 10)}T${updatedAt.slice(11, 16)}:00+03:00`)) / 60000);
  if (!(minutes >= 0 && minutes < 1440)) return "";
  return minutes < 1 ? " (şimdi)" : minutes < 60 ? ` (${minutes} dk önce)` : ` (${Math.floor(minutes / 60)} saat önce)`;
}

function renderMarketStatus() {
  const automatic = needsMarketPrices() || savings.some(record => savingAsset(record.assetId).symbol);
  const last = marketPrices ? ` Son bilinen fiyatlar: ${formatMarketTime(marketPrices.updatedAt)}.` : "";
  const text = marketStatus === "loading"
    ? "Fiyatlar alınıyor…"
    : marketStatus === "failed"
      ? `Güncel fiyatlara ulaşılamadı.${last}`
      : marketPrices ? `Fiyatlar: ${formatMarketTime(marketPrices.updatedAt)}${marketAge(marketPrices.updatedAt)}` : "";
  document.getElementById("marketDot").className = `market-dot ${marketStatus === "loading" ? "loading"
    : marketStatus !== "failed" && marketPrices?.updatedAt.slice(0, 10) === localDate() ? "live" : "old"}`;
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
  const recent = [...new Set([...savings].sort((a, b) => b.date.localeCompare(a.date)).map(record => record.assetId))].slice(0, 4);
  document.getElementById("savingAssetChips").innerHTML = (recent.length ? recent : ["gram-altin", "ceyrek-altin", "usd", "eur"]).map(id =>
    `<button type="button" data-pick-asset="${escapeHtml(id)}">${assetBadge(savingAsset(id))}${escapeHtml(savingAsset(id).name)}</button>`).join("");
  const years = [...new Set(savings.map(record => record.date.slice(0, 4)))].sort().reverse();
  const yearFilter = document.getElementById("savingYearFilter");
  if (!yearFilter.options.length) yearFilter.innerHTML = '<option value="all" selected></option>';
  setSelectOptions(yearFilter, `<option value="all">Tümü</option>${years.map(year => `<option value="${year}">${year}</option>`).join("")}`, "all");
  setSelectOptions(filter, `<option value="all">Tümü</option>${used.map(asset =>
    `<option value="${escapeHtml(asset.id)}">${escapeHtml(asset.name)}</option>`).join("")}`, "all");
  const places = purchasePlaces(savings).map(place => place.name).filter(Boolean);
  document.getElementById("savingPlaceChips").innerHTML = places.slice(0, 3).map(place =>
    `<button type="button" data-pick-place="${escapeHtml(place)}">${escapeHtml(place)}</button>`).join("");
  document.getElementById("savingPlaces").innerHTML = [...new Set(savings.map(record => record.place).filter(Boolean))]
    .map(place => `<option value="${escapeHtml(place)}"></option>`).join("");
  updateSavingEntry();
}

function savingAmountMode() {
  return document.querySelector('input[name="savingAmountMode"]:checked').value;
}

function savingSide() {
  return document.querySelector('input[name="savingSide"]:checked').value;
}

// What the owner would pay when buying and get when selling. Past days only have the buying price.
function referencePrice(assetId, date, side) {
  const price = priceOnDay(assetId, date, localDate(), marketPrices, savingPriceDays);
  const selling = date === localDate() && side === "buy" ? marketPrices?.details?.[assetId]?.selling : null;
  return price && selling ? selling : price;
}

function heldWithoutEdited(assetId) {
  return calculateHoldings(savings.filter(record => record.id !== editingSavingId)).holdings
    .find(holding => holding.assetId === assetId) || { quantity: 0, cost: 0 };
}

function updateSavingEntry() {
  const byId = id => document.getElementById(id);
  const format = value => installmentCurrency.format(value);
  const isSale = savingSide() === "sell";
  const assetId = byId("savingAsset").value;
  const isNew = assetId === "new";
  const quantity = Number(byId("savingQuantity").value);
  const amount = Number(byId("savingAmount").value);
  const fee = Number(byId("savingFee").value) || 0;
  const date = byId("savingDate").value;
  const isTotal = savingAmountMode() === "total";
  const asset = isNew ? { unit: byId("savingAssetUnit").value } : savingAsset(assetId);
  const held = isNew ? { quantity: 0, cost: 0 } : heldWithoutEdited(assetId);
  byId("savingNewAsset").hidden = !isNew;
  byId("savingAssetName").required = isNew;
  byId("savingQuantityLabel").textContent = asset.unit ? `Miktar (${asset.unit})` : "Miktar";
  byId("savingAmountLabel").textContent = isTotal ? "Toplam tutar (₺)" : "Birim fiyat (₺)";
  byId("savingPlaceLabel").textContent = isSale ? "Nereye sattın?" : "Nereden aldın?";
  byId("savingDate").max = localDate();
  byId("savingSheetTitle").textContent = editingSavingId ? "İşlemi düzenle" : isSale ? "Satış ekle" : "Alış ekle";
  byId("savingSubmit").textContent = editingSavingId ? "Değişiklikleri kaydet" : isSale ? "Satışı kaydet" : "Alışı kaydet";
  byId("savingSubmitMore").hidden = Boolean(editingSavingId);
  document.querySelectorAll("[data-pick-asset]").forEach(button =>
    button.setAttribute("aria-pressed", String(button.dataset.pickAsset === assetId)));
  document.querySelectorAll("[data-sell-share]").forEach(button => { button.hidden = !isSale || !(held.quantity > 0); });

  const reference = isNew ? null : referencePrice(assetId, date, isSale ? "sell" : "buy");
  const fillPrice = byId("fillPrice");
  fillPrice.hidden = !reference || isTotal;
  fillPrice.dataset.price = reference || "";
  fillPrice.textContent = reference ? `${date === localDate() ? "Bugünkü" : "O günkü"} fiyat: ${installmentCurrency.plain(reference)}` : "";
  // With only an amount of money in hand, the price tells how much it buys.
  const affordable = reference && isTotal && amount > 0 && !(quantity > 0) ? (amount - fee) / reference : 0;
  const rounded = asset.unit === "adet" ? Math.floor(affordable) : Math.floor(affordable * 100) / 100;
  const fillQuantity = byId("fillQuantity");
  fillQuantity.hidden = !(rounded > 0);
  fillQuantity.dataset.quantity = rounded;
  fillQuantity.textContent = `Bu parayla ${formatQuantity(rounded, asset.unit)}`;

  const lines = [];
  if (quantity > 0 && amount > 0) {
    const unitPrice = isTotal ? amount / quantity : amount;
    const total = quantity * unitPrice;
    lines.push(isTotal ? `Birim fiyat ${format(unitPrice)}` : `Toplam ${format(total)}`);
    if (isSale && held.quantity >= quantity - 1e-9) {
      const profit = total - fee - held.cost * (quantity / held.quantity);
      lines.push(`Bu satıştan ${formatProfit(profit, held.cost * (quantity / held.quantity))}`);
    }
    if (!isSale && held.quantity > 0) lines.push(`Ortalama maliyetin ${format(held.cost / held.quantity)} yerine ${format((held.cost + total + fee) / (held.quantity + quantity))} olur`);
  }
  if (isSale && !isNew) lines.push(`Elindeki miktar ${formatQuantity(held.quantity, asset.unit)}`);
  const preview = byId("savingPreview");
  preview.hidden = lines.length === 0;
  preview.replaceChildren(...lines.map((text, index) => htmlElement(index ? "span" : "strong", { text })));

  const canMoveCash = !editingSavingId && date.startsWith(localMonth()) && monthlyCashByMonth[localMonth()] != null;
  byId("savingCashField").hidden = !canMoveCash;
  byId("savingCashLabel").textContent = isSale ? "Bu parayı Toplam Nakit'e ekle" : "Bu parayı Toplam Nakit'ten düş";
}

function resetSavingForm() {
  editingSavingId = null;
  document.getElementById("savingForm").reset();
  document.getElementById("savingDate").value = localDate();
  updateSavingEntry();
}

function openSavingForm({ side = "buy", assetId } = {}) {
  if (!savingsWritable()) return;
  closeSavingSheets();
  resetSavingForm();
  document.querySelector(`input[name="savingSide"][value="${side}"]`).checked = true;
  // A sale starts with the largest holding.
  const first = side === "sell" ? currentPortfolio().rows.filter(row => row.quantity > 0).sort((a, b) => b.value - a.value)[0]?.assetId : undefined;
  if (assetId || first) document.getElementById("savingAsset").value = assetId || first;
  updateSavingEntry();
  const sheet = document.getElementById("savingSheet");
  sheet.showModal();
  sheet.scrollTop = 0;
  refreshMarketPrices();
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
    ...Object.fromEntries(["prices", "quantityGoals", "assetNotes"].map(key => [key, { ...savingSettings[key], ...data[key] }]))
  };
}

async function submitSaving(event) {
  event.preventDefault();
  const byId = id => document.getElementById(id);
  if (!byId("savingForm").reportValidity() || !savingsWritable()) return;
  const addsMore = event.submitter?.id === "savingSubmitMore";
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
    side: savingSide(),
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
  const edited = savings.find(item => item.id === editingSavingId);
  if (!edited && !confirmUnusualSaving(record)) return;
  // Positive when the purchase takes money from the entered cash.
  const signedTotal = Math.round((record.side === "sell" ? -(quantity * record.unitPrice - record.fee) : quantity * record.unitPrice + record.fee) * 100) / 100;
  const wantsCash = edited ? Boolean(edited.cashTaken) : !byId("savingCashField").hidden && byId("savingCash").checked;
  const cashDifference = (Number(edited?.cashTaken) || 0) - (wantsCash ? signedTotal : 0);
  if (!edited && wantsCash && !canChangeCash(cashDifference)) {
    showToast("Toplam Nakit'in buna yetmiyor. İşareti kaldırıp yine kaydedebilirsin.");
    return;
  }
  const movesCash = cashDifference !== 0 && canChangeCash(cashDifference);
  if (movesCash) record.cashTaken = wantsCash ? signedTotal : 0;
  const buttons = [byId("savingSubmit"), byId("savingSubmitMore")];
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (newAsset) await saveSavingSettings({ customAssets: [...(savingSettings.customAssets || []), newAsset] });
    let savedId = id;
    if (localPreview) {
      if (movesCash) changeCash(cashDifference);
      savings = [...savings.filter(item => item.id !== editingSavingId), { id, ...edited, ...record }];
    } else {
      const timestamp = firebase.firestore.FieldValue.serverTimestamp();
      if (editingSavingId) await collection("savings").doc(editingSavingId).update({ ...record, updatedAt: timestamp });
      else ({ id: savedId } = await collection("savings").add({ ...record, createdAt: timestamp }));
      if (movesCash) {
        changeCash(cashDifference);
        await flushMonthlyCashSave(localMonth());
      }
    }
    if (!addsMore) byId("savingSheet").close();
    const ownerUid = activeWorkspaceUid;
    resetSavingForm();
    if (localPreview) render();
    else await loadUserData();
    if (addsMore) {
      byId("savingAsset").value = record.assetId;
      byId("savingDate").value = record.date;
      byId("savingPlace").value = record.place;
      document.querySelector(`input[name="savingSide"][value="${record.side}"]`).checked = true;
      updateSavingEntry();
    }
    showToast(`${savingAsset(record.assetId).name} ${record.side === "sell" ? "satışı" : "alışı"} kaydedildi.`, edited ? undefined : {
      label: "Geri al",
      run: () => ownerUid === activeWorkspaceUid && removeSaving(savedId, false)
    });
  } catch (error) {
    console.error("HesapKitap saving save error:", error);
    showToast("Birikim kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    buttons.forEach(button => { button.disabled = !canEditWorkspace(); });
  }
}

// Asks before saving what looks like a slip: the same record twice or a price far from the market's.
function confirmUnusualSaving(record) {
  const isSame = savings.some(item => item.side === record.side && item.assetId === record.assetId && item.date === record.date
    && Math.abs(item.quantity - record.quantity) < 1e-9 && Math.abs(item.unitPrice - record.unitPrice) < 0.005);
  if (isSame && !confirm("Aynı işlem bu tarihte zaten kayıtlı. Yine de eklensin mi?")) return false;
  const reference = referencePrice(record.assetId, record.date, record.side);
  const gap = reference ? (record.unitPrice / reference - 1) * 100 : 0;
  return Math.abs(gap) <= 30 || confirm(
    `Yazdığın birim fiyat ${installmentCurrency.plain(record.unitPrice)}, o günkü fiyat ${installmentCurrency.plain(reference)}. Yine de kaydedilsin mi?`);
}

function editSaving(id) {
  const record = savings.find(item => item.id === id);
  if (!record || !canEditWorkspace()) return;
  fillSavingForm(record);
  editingSavingId = id;
  updateSavingEntry();
}

// The same trade again, dated today.
function repeatSaving(id) {
  const record = savings.find(item => item.id === id);
  if (!record || !canEditWorkspace()) return;
  fillSavingForm({ ...record, date: localDate(), note: "" });
}

function fillSavingForm(record) {
  const set = (inputId, value) => { document.getElementById(inputId).value = value; };
  openSavingForm({ side: record.side });
  set("savingAsset", record.assetId);
  set("savingDate", record.date);
  set("savingQuantity", record.quantity);
  set("savingAmount", record.unitPrice);
  set("savingFee", record.fee || "");
  set("savingPlace", record.place || "");
  set("savingNote", record.note || "");
  updateSavingEntry();
}

async function deleteSaving(id) {
  if (!savingsWritable()) return;
  const next = savings.filter(item => item.id !== id);
  const { oversold } = calculateHoldings(next);
  if (oversold) {
    showOversold(oversold);
    return;
  }
  await removeSaving(id, true);
}

// Deletes one record and gives back the cash it took. The toast can put both back.
async function removeSaving(id, canUndo) {
  const record = savings.find(item => item.id === id);
  if (!record || !savingsWritable()) return;
  if (calculateHoldings(savings.filter(item => item.id !== id)).oversold) {
    showToast("Bu alıştan sonra satış var; önce satışı sil.");
    return;
  }
  const ownerUid = activeWorkspaceUid;
  const { id: _, ...data } = record;
  const apply = async (change, cash) => {
    if (!localPreview) await change(userCollection(ownerUid, "savings").doc(id));
    if (ownerUid !== activeWorkspaceUid) return false;
    const isCashChanged = changeCash(cash);
    if (isCashChanged && !localPreview) await flushMonthlyCashSave(localMonth());
    if (!localPreview) await loadUserData();
    return isCashChanged;
  };
  try {
    if (editingSavingId === id) closeSavingSheets();
    const cash = Number(record.cashTaken) || 0;
    const isCashChanged = await apply(reference => reference.delete(), cash);
    if (localPreview) savings = savings.filter(item => item.id !== id);
    render();
    showToast(`İşlem silindi${isCashChanged ? ", Toplam Nakit düzeltildi" : ""}.`, canUndo ? {
      label: "Geri al",
      run: async () => {
        try {
          await apply(reference => reference.set(data), isCashChanged ? -cash : 0);
          if (localPreview) savings = [...savings, record];
          render();
          showToast("İşlem geri geldi.");
        } catch (error) {
          console.error("HesapKitap saving undo error:", error);
          showToast("Geri alınamadı. Bağlantını kontrol et.");
        }
      }
    } : undefined);
  } catch (error) {
    console.error("HesapKitap saving delete error:", error);
    showToast("İşlem silinemedi. Lütfen tekrar dene.");
  }
}

async function saveSavingPrice() {
  const price = Number(document.querySelector("#detailForm [data-price-input]").value);
  if (!(price > 0)) {
    showToast("Geçerli bir fiyat gir.");
    return;
  }
  if (!savingsWritable()) return;
  try {
    await saveSavingSettings({ prices: { [detailAssetId]: { price, date: localDate(), manual: true } } });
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

// Saves into settings/savings and shows the result.
async function applySavingSettings(data, message) {
  if (!savingsWritable()) return false;
  try {
    await saveSavingSettings(data);
    document.activeElement?.blur();
    render();
    showToast(message);
    return true;
  } catch (error) {
    console.error("HesapKitap saving settings error:", error);
    showToast("Kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
    return false;
  }
}

async function saveSavingGoal(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const value = id => document.getElementById(id).value.trim();
  const isSaved = await applySavingSettings({
    goal: Number(value("savingGoal")) || null,
    goalName: value("savingGoalName"),
    goalMonth: value("savingGoalMonth"),
    monthlyTarget: Number(value("savingMonthlyTarget")) || null
  }, "Hedef kaydedildi.");
  if (isSaved) document.getElementById("savingGoalEdit").open = false;
}

async function saveSavingTargets(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const targets = Object.fromEntries([...form.querySelectorAll("[data-target-group]")]
    .map(input => [input.dataset.targetGroup, Number(input.value) || 0]));
  const total = Object.values(targets).reduce((sum, value) => sum + value, 0);
  if (total !== 0 && total !== 100) {
    showToast(`Yüzdelerin toplamı ${total}; 100 olmalı.`);
    return;
  }
  const isSaved = await applySavingSettings({ targetMix: targets }, total ? "Hedef dağılım kaydedildi." : "Hedef dağılım kaldırıldı.");
  if (isSaved) form.closest("details").open = false;
}

function saveAssetExtras(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const goal = Number(document.getElementById("detailGoalInput").value) || null;
  applySavingSettings({
    quantityGoals: { [detailAssetId]: goal },
    assetNotes: { [detailAssetId]: document.getElementById("detailNote").value.trim() }
  }, "Kaydedildi.");
}

function renameCustomAsset(id) {
  const asset = savingSettings.customAssets.find(item => item.id === id);
  const name = prompt("Yeni ad", asset.name)?.trim().slice(0, 40);
  if (!name || name === asset.name) return;
  if (savingAssets().some(item => item.id !== id && normalizeText(item.name) === normalizeText(name))) {
    showToast("Bu adda bir varlık zaten var.");
    return;
  }
  applySavingSettings({ customAssets: savingSettings.customAssets.map(item => item.id === id ? { ...item, name } : item) }, "Adı değişti.");
}

function removeCustomAsset(id) {
  if (savings.some(record => record.assetId === id)) return;
  applySavingSettings({ customAssets: savingSettings.customAssets.filter(item => item.id !== id) }, "Varlık silindi.");
}

function bindSavingEvents() {
  const byId = id => document.getElementById(id);
  const fill = (id, value) => {
    byId(id).value = value;
    updateSavingEntry();
  };
  byId("savingForm").addEventListener("submit", submitSaving);
  byId("savingForm").addEventListener("input", updateSavingEntry);
  byId("savingSheet").addEventListener("close", resetSavingForm);
  byId("savingGoalForm").addEventListener("submit", saveSavingGoal);
  byId("savingTargetForm").addEventListener("submit", saveSavingTargets);
  byId("detailForm").addEventListener("submit", saveAssetExtras);
  byId("savingsView").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    const data = button.dataset;
    if (data.openSaving) openSavingForm({ side: data.openSaving, assetId: data.asset });
    if (data.holdingOpen) openSavingDetail(data.holdingOpen);
    if (data.detailOpen === "alarm") startPriceAlarm(detailAssetId);
    else if (data.detailOpen) openSavingForm({ side: data.detailOpen, assetId: detailAssetId });
    if (data.marketAsset) startPriceAlarm(data.marketAsset);
    if (data.pickAsset) fill("savingAsset", data.pickAsset);
    if (data.pickPlace) fill("savingPlace", data.pickPlace);
    if (data.sellShare) {
      const { quantity } = heldWithoutEdited(byId("savingAsset").value);
      fill("savingQuantity", data.sellShare === "1" ? quantity : Number((quantity * data.sellShare).toFixed(8)));
    }
    if (button.id === "fillPrice") fill("savingAmount", data.price);
    if (button.id === "fillQuantity") fill("savingQuantity", data.quantity);
    if ("savePrice" in data) saveSavingPrice();
    if ("autoPrice" in data) useAutomaticPrice(detailAssetId);
    if (button.id === "refreshPrices") refreshMarketPrices({ force: true });
    if (data.repeatSaving) repeatSaving(data.repeatSaving);
    if (data.editSaving) editSaving(data.editSaving);
    if (data.deleteSaving) deleteSaving(data.deleteSaving);
    if (data.renameAsset) renameCustomAsset(data.renameAsset);
    if (data.removeAsset) removeCustomAsset(data.removeAsset);
  });
  // Prices stay current while the page is open, not only when it is opened.
  setInterval(() => {
    if (!document.hidden && location.hash === "#savings") refreshMarketPrices();
  }, MARKET_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshMarketPrices();
  });
  bindSavingCharts();
  bindSavingView();
  byId("savingDate").value = localDate();
}
