// Price alarms on the savings page. The scheduled workflow checks them and sends the notification.

const MAX_PRICE_ALARMS = 20;
let priceAlarms = [];
let editingAlarmId = null;

function renderPriceAlarms() {
  const format = value => installmentCurrency.format(value);
  const marketAssets = SAVING_ASSETS.filter(asset => asset.symbol);
  setSelectOptions(document.getElementById("alarmAsset"), marketAssets.map(asset =>
    `<option value="${asset.id}">${escapeHtml(asset.name)}</option>`).join(""), marketAssets[0].id);
  document.getElementById("alarmList").innerHTML = priceAlarms.map(alarm => {
    const price = marketPrices?.prices[alarm.assetId];
    const reached = isAlarmReached(alarm, marketPrices);
    const distance = price ? Math.abs(alarm.target / price - 1) * 100 : 0;
    const status = !price
      ? "Güncel fiyat bekleniyor"
      : `Şu an ${format(price)}${reached ? "" : ` · %${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 }).format(distance)} ${alarm.direction === "below" ? "düşmesi" : "yükselmesi"} gerekiyor`}`;
    return `<div class="data-row alarm-row${reached ? " reached" : ""}">
      ${assetBadge(savingAsset(alarm.assetId))}
      <div class="data-row-main">
        <div class="data-row-title">${escapeHtml(savingAsset(alarm.assetId).name)} ${escapeHtml(format(alarm.target))} ${alarm.direction === "below" ? "altına inince" : "üstüne çıkınca"}</div>
        <div class="data-row-meta">${escapeHtml(status)}</div>
        <div class="category-bar${reached ? "" : " near"}" aria-hidden="true"><span style="width: ${reached ? 100 : Math.max(4, 100 - distance * 4)}%"></span></div>
      </div>
      ${reached ? '<span class="role-badge">Ulaştı</span>' : ""}
      ${canEditWorkspace() ? `<button class="table-action" type="button" data-edit-alarm="${escapeHtml(alarm.id)}">Düzenle</button><button class="table-action delete" type="button" data-delete-alarm="${escapeHtml(alarm.id)}">Sil</button>` : ""}
    </div>`;
  }).join("") || '<p class="empty-list">Henüz alarm yok.</p>';
  const notified = Boolean(notificationDevice) && notificationDevice.alarms !== false
    && notificationDevice.workspaceUid === activeWorkspaceUid;
  document.getElementById("alarmNotice").hidden = notified || localPreview;
  renderAlarmForm();
}

function renderAlarmForm() {
  const price = marketPrices?.prices[document.getElementById("alarmAsset").value];
  document.getElementById("alarmNow").textContent = price ? `Şimdi ${installmentCurrency.plain(price)}` : "";
  document.querySelectorAll("[data-alarm-percent]").forEach(button => { button.disabled = !price || !canEditWorkspace(); });
  document.getElementById("alarmSubmit").textContent = editingAlarmId ? "Alarmı güncelle" : "Alarm kur";
}

// Opens the form for one asset, from its details or the price list.
function startPriceAlarm(assetId, alarm) {
  if (!canEditWorkspace()) return;
  closeSavingSheets();
  setSavingTab("market");
  editingAlarmId = alarm?.id || null;
  document.getElementById("alarmAsset").value = assetId;
  document.getElementById("alarmDirection").value = alarm?.direction || "above";
  document.getElementById("alarmTarget").value = alarm?.target || "";
  renderAlarmForm();
  document.getElementById("alarmForm").scrollIntoView({ block: "center" });
  document.getElementById("alarmTarget").focus({ preventScroll: true });
}

function fillAlarmPercent(percent) {
  const price = marketPrices?.prices[document.getElementById("alarmAsset").value];
  if (!price) return;
  const target = price * (1 + percent / 100);
  document.getElementById("alarmDirection").value = percent < 0 ? "below" : "above";
  document.getElementById("alarmTarget").value = Number(target.toFixed(target > 1000 ? 0 : 2));
}

async function savePriceAlarms(items, message) {
  if (!savingsWritable()) return false;
  const ownerUid = activeWorkspaceUid;
  try {
    if (!localPreview) await userCollection(ownerUid, "settings").doc("priceAlarms").set({ items });
    if (ownerUid === activeWorkspaceUid) {
      priceAlarms = items;
      renderPriceAlarms();
    }
    showToast(message);
    return true;
  } catch (error) {
    console.error("HesapKitap price alarm save error:", error);
    showToast("Alarm kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
    return false;
  }
}

async function addPriceAlarm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  if (!editingAlarmId && priceAlarms.length >= MAX_PRICE_ALARMS) {
    showToast(`En fazla ${MAX_PRICE_ALARMS} alarm kurabilirsin. Kullanmadıklarını sil.`);
    return;
  }
  const alarm = {
    id: crypto.randomUUID(),
    assetId: document.getElementById("alarmAsset").value,
    direction: document.getElementById("alarmDirection").value,
    target: Number(document.getElementById("alarmTarget").value)
  };
  if (isAlarmReached(alarm, marketPrices)) {
    showToast(`Fiyat zaten ${installmentCurrency.format(marketPrices.prices[alarm.assetId])}. Başka bir fiyat ya da yön seç.`);
    return;
  }
  // An edited alarm gets a new id, so that it can notify again.
  const others = priceAlarms.filter(item => item.id !== editingAlarmId);
  if (!await savePriceAlarms([...others, alarm], editingAlarmId ? "Alarm güncellendi." : "Alarm kuruldu.")) return;
  editingAlarmId = null;
  renderAlarmForm();
  document.getElementById("alarmTarget").value = "";
  refreshMarketPrices();
}

function bindAlarmEvents() {
  document.getElementById("alarmForm").addEventListener("submit", addPriceAlarm);
  document.getElementById("alarmAsset").addEventListener("change", renderAlarmForm);
  document.querySelector(".alarm-quick").addEventListener("click", event => {
    const { alarmPercent } = event.target.dataset;
    if (alarmPercent) fillAlarmPercent(Number(alarmPercent));
  });
  document.getElementById("alarmList").addEventListener("click", event => {
    const editId = event.target.closest("[data-edit-alarm]")?.dataset.editAlarm;
    const edited = priceAlarms.find(alarm => alarm.id === editId);
    if (edited) startPriceAlarm(edited.assetId, edited);
    const id = event.target.closest("[data-delete-alarm]")?.dataset.deleteAlarm;
    if (id && id === editingAlarmId) editingAlarmId = null;
    if (id) savePriceAlarms(priceAlarms.filter(alarm => alarm.id !== id), "Alarm silindi.");
  });
}
