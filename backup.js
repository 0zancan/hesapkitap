// Backup and restore of the active workspace, and lists that open in Excel.

const BACKUP_COLLECTIONS = [
  ["transactions", "hareket"],
  ["recurringCosts", "düzenli kayıt"],
  ["plannedCosts", "plan"],
  ["percentageCalculations", "yüzde hesabı"],
  ["monthlyCash", "aylık nakit"],
  ["savings", "birikim işlemi"],
  ["settings", "ayar"]
];
const LAST_BACKUP_KEY = "hesapkitap:last-backup";

let openedBackup = null;

function downloadFile(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = htmlElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Firestore timestamps are stored as { __time: milliseconds }.
function encodeBackupValue(value) {
  if (typeof value?.toMillis === "function") return { __time: value.toMillis() };
  if (Array.isArray(value)) return value.map(encodeBackupValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encodeBackupValue(item)]));
  }
  return value;
}

function decodeBackupValue(value) {
  if (Array.isArray(value)) return value.map(decodeBackupValue);
  if (!value || typeof value !== "object") return value;
  if (typeof value.__time === "number") return firebase.firestore.Timestamp.fromMillis(value.__time);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeBackupValue(item)]));
}

// Reads from the server, so the backup also holds what another device just saved.
async function createBackup(ownerUid) {
  const snapshots = await Promise.all(BACKUP_COLLECTIONS.map(([name]) => userCollection(ownerUid, name).get()));
  return {
    app: "HesapKitap",
    version: 1,
    createdAt: new Date().toISOString(),
    workspace: ownerUid,
    collections: Object.fromEntries(BACKUP_COLLECTIONS.map(([name], index) => [
      name,
      Object.fromEntries(snapshots[index].docs.map(doc => [doc.id, encodeBackupValue(doc.data())]))
    ]))
  };
}

function saveBackupFile(backup, prefix = "hesapkitap-yedek") {
  const time = new Date(backup.createdAt);
  const stamp = `${localDate(time)}-${String(time.getHours()).padStart(2, "0")}${String(time.getMinutes()).padStart(2, "0")}`;
  downloadFile(`${prefix}-${stamp}.json`, JSON.stringify(backup), "application/json");
}

async function downloadBackup() {
  const button = document.getElementById("downloadBackup");
  button.disabled = true;
  try {
    await flushAllMonthlyCashSaves();
    saveBackupFile(await createBackup(activeWorkspaceUid));
    localStorage.setItem(LAST_BACKUP_KEY, localDate());
    renderBackupStatus();
    showToast("Yedek indirildi.");
  } catch (error) {
    console.error("HesapKitap backup error:", error);
    showToast("Yedek alınamadı. Bağlantını kontrol edip tekrar dene.");
  } finally {
    button.disabled = localPreview;
  }
}

function renderBackupStatus() {
  const last = localStorage.getItem(LAST_BACKUP_KEY);
  const days = last ? daysUntil(localDate(), last) : null;
  document.getElementById("backupStatus").textContent = last
    ? `Bu cihazda son yedek: ${formatDay(last)}${days > 30 ? " · bir aydan eski, yenisini almanda fayda var" : ""}`
    : "Bu cihazda henüz yedek alınmadı.";
  document.getElementById("downloadBackup").disabled = localPreview;
  document.getElementById("backupFile").disabled = localPreview || !canEditWorkspace();
}

function parseBackup(text) {
  const backup = JSON.parse(text);
  const isRecord = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const isValid = backup?.app === "HesapKitap" && backup.version === 1 && isRecord(backup.collections)
    && BACKUP_COLLECTIONS.every(([name]) => {
      const records = backup.collections[name] ?? {};
      return isRecord(records) && Object.entries(records).every(([id, record]) =>
        id && !id.includes("/") && id !== "." && id !== ".." && !/^__.*__$/.test(id) && isRecord(record));
    });
  if (!isValid) throw new Error("Not a HesapKitap backup");
  return backup;
}

async function openBackupFile(event) {
  const input = event.currentTarget;
  const [file] = input.files;
  input.value = "";
  if (!file) return;
  try {
    openedBackup = parseBackup(await file.text());
  } catch (error) {
    console.error("HesapKitap backup read error:", error);
    openedBackup = null;
    showToast("Bu dosya bir HesapKitap yedeği değil ya da bozulmuş.");
  }
  renderOpenedBackup();
}

function renderOpenedBackup() {
  document.getElementById("restorePanel").hidden = !openedBackup;
  if (!openedBackup) return;
  const counts = BACKUP_COLLECTIONS
    .map(([name, label]) => [Object.keys(openedBackup.collections[name] || {}).length, label])
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}`);
  const date = new Intl.DateTimeFormat("tr-TR", { dateStyle: "long", timeStyle: "short" })
    .format(new Date(openedBackup.createdAt));
  document.getElementById("restoreSummary").textContent = `${date} tarihli yedek: ${counts.join(", ") || "kayıt yok"}.${
    openedBackup.workspace === activeWorkspaceUid ? "" : " Dikkat: bu yedek başka bir hesaptan alınmış."}`;
}

// "missing" adds back what no longer exists; "replace" makes the workspace identical to the backup.
function planRestore(backup, current, mode) {
  const writes = [];
  const deletes = [];
  BACKUP_COLLECTIONS.forEach(([name]) => {
    const saved = backup.collections[name] || {};
    const existing = current.collections[name];
    Object.entries(saved).forEach(([id, data]) => {
      if (mode === "missing" ? !(id in existing) : JSON.stringify(data) !== JSON.stringify(existing[id])) {
        writes.push({ name, id, data });
      }
    });
    if (mode === "replace") {
      Object.keys(existing).filter(id => !(id in saved)).forEach(id => deletes.push({ name, id }));
    }
  });
  return { writes, deletes };
}

async function restoreBackup(mode) {
  if (!openedBackup || !canEditWorkspace()) return;
  const ownerUid = activeWorkspaceUid;
  const buttons = document.querySelectorAll("#restorePanel button");
  buttons.forEach(button => { button.disabled = true; });
  try {
    discardOpenEdit();
    await flushAllMonthlyCashSaves();
    const current = await createBackup(ownerUid);
    const { writes, deletes } = planRestore(openedBackup, current, mode);
    if (!writes.length && !deletes.length) {
      showToast("Her şey zaten yedekteki gibi; değişecek bir şey yok.");
      return;
    }
    if (!confirm(mode === "missing"
      ? `${writes.length} eksik kayıt geri eklenecek. Şu anki kayıtların değişmeyecek. Devam edilsin mi?`
      : `Hesap yedekteki hâline dönecek: ${writes.length} kayıt yazılacak, yedekte olmayan ${deletes.length} kayıt SİLİNECEK. Önce şu anki hâlinin yedeği indirilecek. Devam edilsin mi?`)) return;
    if (mode === "replace") saveBackupFile(current, "hesapkitap-geri-yukleme-oncesi");
    // Writes go first, so an interruption leaves extra records rather than missing ones.
    const steps = [...writes, ...deletes];
    for (let index = 0; index < steps.length; index += 400) {
      const batch = db.batch();
      steps.slice(index, index + 400).forEach(({ name, id, data }) => {
        const reference = userCollection(ownerUid, name).doc(id);
        if (data) batch.set(reference, decodeBackupValue(data));
        else batch.delete(reference);
      });
      await batch.commit();
    }
    openedBackup = null;
    renderOpenedBackup();
    if (ownerUid === activeWorkspaceUid) await loadUserData({ applyStartMonth: true });
    showToast("Yedek geri yüklendi.");
  } catch (error) {
    console.error("HesapKitap restore error:", error);
    showToast("Geri yükleme tamamlanamadı. Bağlantını kontrol edip aynı dosyayla tekrar dene.");
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

// Semicolons, decimal commas, and a byte order mark are what Turkish Excel expects.
function toCsv(header, rows) {
  const cell = value => {
    if (typeof value === "number") return String(Math.round(value * 1e8) / 1e8).replace(".", ",");
    const text = String(value ?? "");
    // Excel would run a text that starts like a formula.
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[";\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return `\ufeff${[header, ...rows].map(row => row.map(cell).join(";")).join("\r\n")}`;
}

function downloadRecordList() {
  const typeName = record => record.type === "income" ? "Gelir" : "Gider";
  const rows = [
    ...transactions.map(item => [
      "Hareket", typeName(item), item.date, transactionBudgetMonth(item), item.description, categoryName(item),
      Number(item.amount) || 0, item.type === "income" ? 1 : Number(item.installments) || 1,
      isTransactionFullyRealized(item) ? 0 : item.type === "income" ? Number(item.amount) || 0 : remainingDebt("transactions", item),
      ""
    ]),
    ...recurringCosts.map(item => [
      "Düzenli", typeName(item), "", item.startMonth, item.description, categoryName(item),
      recurringAmountAt(item, localMonth()), "", item.endMonth && item.type !== "income" ? remainingDebt("recurringCosts", item) : "",
      item.endMonth || "devam ediyor"
    ]),
    ...plannedCosts.map(item => [
      "Plan", "Gider", "", item.startMonth, item.description, categoryName(item),
      Number(item.amount) || 0, Number(item.installments) || 1, "", ""
    ])
  ].sort((a, b) => String(b[3]).localeCompare(String(a[3])));
  downloadFile(`hesapkitap-kayitlar-${localDate()}.csv`, toCsv(
    ["Kayıt", "Tür", "Tarih", "Bütçe / başlangıç ayı", "Açıklama", "Kategori", "Tutar", "Taksit", "Kalan", "Bitiş ayı"], rows
  ), "text/csv;charset=utf-8");
}

function downloadSavingList(records = savings) {
  const { saleProfits } = calculateHoldings(savings);
  const rows = [...records].sort((a, b) => b.date.localeCompare(a.date)).map(record => {
    const asset = savingAsset(record.assetId);
    return [
      record.date, record.side === "sell" ? "Satış" : "Alış", asset.name, record.quantity, asset.unit, record.unitPrice,
      record.quantity * record.unitPrice, Number(record.fee) || 0, saleProfits.get(record.id) ?? "", record.place, record.note
    ];
  });
  downloadFile(`hesapkitap-birikimler-${localDate()}.csv`, toCsv(
    ["Tarih", "İşlem", "Varlık", "Miktar", "Birim", "Birim fiyat", "Tutar", "Masraf", "Satış kârı", "Yer", "Not"], rows
  ), "text/csv;charset=utf-8");
}

function closeOpenedBackup() {
  openedBackup = null;
  renderOpenedBackup();
}

function bindBackupEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  on("downloadBackup", "click", downloadBackup);
  on("backupFile", "change", openBackupFile);
  on("restoreMissing", "click", () => restoreBackup("missing"));
  on("restoreAll", "click", () => restoreBackup("replace"));
  on("cancelRestore", "click", closeOpenedBackup);
  on("downloadRecords", "click", downloadRecordList);
  on("downloadSavings", "click", () => downloadSavingList());
}
