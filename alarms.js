// Price alarms on the savings page. The scheduled workflow checks them and sends the notification.

const MAX_PRICE_ALARMS = 20;
let priceAlarms = [];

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
    return `<div class="data-row">
      <div class="data-row-main">
        <div class="data-row-title">${escapeHtml(savingAsset(alarm.assetId).name)} ${escapeHtml(format(alarm.target))} ${alarm.direction === "below" ? "altına inince" : "üstüne çıkınca"}</div>
        <div class="data-row-meta">${escapeHtml(status)}</div>
      </div>
      ${reached ? '<span class="role-badge">Ulaştı</span>' : ""}
      ${canEditWorkspace() ? `<button class="table-action delete" type="button" data-delete-alarm="${escapeHtml(alarm.id)}">Sil</button>` : ""}
    </div>`;
  }).join("") || '<p class="empty-list">Henüz alarm yok.</p>';
  const notified = Boolean(notificationDevice) && notificationDevice.alarms !== false
    && notificationDevice.workspaceUid === activeWorkspaceUid;
  document.getElementById("alarmNotice").hidden = notified || localPreview;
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
  if (priceAlarms.length >= MAX_PRICE_ALARMS) {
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
  if (!await savePriceAlarms([...priceAlarms, alarm], "Alarm kuruldu.")) return;
  document.getElementById("alarmTarget").value = "";
  refreshMarketPrices();
}

function bindAlarmEvents() {
  document.getElementById("alarmForm").addEventListener("submit", addPriceAlarm);
  document.getElementById("alarmList").addEventListener("click", event => {
    const id = event.target.closest("[data-delete-alarm]")?.dataset.deleteAlarm;
    if (id) savePriceAlarms(priceAlarms.filter(alarm => alarm.id !== id), "Alarm silindi.");
  });
}
