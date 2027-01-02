// Marking payments as paid, keeping the entered cash in step with them, and undo.

// { auto, reserve }: "auto" moves the entered cash when a payment or income is marked,
// "reserve" is what should be left at the end of the month.
let cashSettings = {};
let cashSettingsLoaded = false;

// Changes this month's entered cash. Returns false when there is none or not enough.
function changeCash(difference) {
  const month = localMonth();
  if (!difference || monthlyCashByMonth[month] == null) return false;
  const amount = Math.round((monthlyCashByMonth[month] + difference) * 100) / 100;
  if (amount < 0) return false;
  monthlyCashByMonth[month] = amount;
  scheduleMonthlyCashSave(month, amount);
  return true;
}

function canChangeCash(difference) {
  return monthlyCashByMonth[localMonth()] != null && monthlyCashByMonth[localMonth()] + difference >= 0;
}

// Gives back what the record took from the entered cash. "cashTaken" is that amount, negative
// for income. Monthly payments keep theirs in "cashTakenMonths".
function returnCash(record) {
  return changeCash(Number(record?.cashTaken) || 0);
}

function paymentAmount({ kind, record, month }) {
  if (kind === "recurringCosts") return recurringCostForMonth(record, month);
  if (kind === "plannedCosts") return plannedCostForMonth(record, month);
  return record.type === "income" ? Number(record.amount) || 0 : transactionExpenseForMonth(record, month);
}

function isMonthly({ kind, record }) {
  return kind !== "transactions" || (record.type !== "income" && Number(record.installments) > 1);
}

// Updates that mark payments as paid or unpaid. items: [{ kind, record, month }]
// Returns { entries, difference }, where "difference" is the change of the entered cash.
function paymentEntries(items, paid, movesCash) {
  const updates = new Map();
  let difference = 0;
  items.forEach(item => {
    const { kind, record, month } = item;
    const key = `${kind}:${record.id}`;
    const taken = record.type === "income" ? -paymentAmount(item) : paymentAmount(item);
    if (!isMonthly(item)) {
      const data = { realized: paid };
      if (paid && movesCash) {
        data.cashTaken = taken;
        difference -= taken;
      } else if (!paid && record.cashTaken) {
        difference += record.cashTaken;
        data.cashTaken = 0;
      }
      updates.set(key, { kind, record, data });
      return;
    }
    if (!updates.has(key)) {
      updates.set(key, {
        kind,
        record,
        months: [],
        data: {
          ...(kind === "transactions" ? { realized: false } : {}),
          realizedMonths: kind === "transactions"
            ? realizedMonthsForTransaction(record)
            : Array.isArray(record.realizedMonths) ? record.realizedMonths : []
        }
      });
    }
    const { data, months } = updates.get(key);
    months.push(month);
    data.realizedMonths = data.realizedMonths.filter(value => value !== month).concat(paid ? month : []);
    const previousTaken = Number(record.cashTakenMonths?.[month]) || 0;
    if (paid && movesCash) {
      data.cashTakenMonths = { ...(data.cashTakenMonths || record.cashTakenMonths), [month]: taken };
      difference -= taken;
    } else if (!paid && previousTaken) {
      data.cashTakenMonths = { ...(data.cashTakenMonths || record.cashTakenMonths), [month]: 0 };
      difference += previousTaken;
    }
  });
  const entries = [...updates.values()].map(({ months, ...entry }) => entry.kind === "transactions" || localPreview
    ? entry
    // Another device may have marked another month in the meantime.
    : { ...entry, cloudData: { ...entry.data, realizedMonths: firebase.firestore.FieldValue[paid ? "arrayUnion" : "arrayRemove"](...months) } });
  return { entries, difference };
}

// Saves and redraws. Throws when saving fails, so the caller can say what went wrong.
async function setPaid(items, paid, message = "") {
  const ownerUid = activeWorkspaceUid;
  const wantsCash = paid && cashSettings.auto === true;
  let { entries, difference } = paymentEntries(items, paid, wantsCash);
  const lacksCash = wantsCash && monthlyCashByMonth[localMonth()] != null && !canChangeCash(difference);
  if (wantsCash && !canChangeCash(difference)) ({ entries, difference } = paymentEntries(items, paid, false));
  const previous = entries.map(({ kind, record, data }) => ({
    kind,
    record,
    data: {
      ...("realized" in data ? { realized: record.realized === true } : {}),
      ...("realizedMonths" in data ? { realizedMonths: kind === "transactions" ? realizedMonthsForTransaction(record) : record.realizedMonths || [] } : {}),
      ...("cashTaken" in data ? { cashTaken: record.cashTaken || 0 } : {}),
      ...("cashTakenMonths" in data ? { cashTakenMonths: record.cashTakenMonths || {} } : {})
    }
  }));
  await updateRecords(entries);
  const isCashChanged = changeCash(difference);
  render();
  const cashText = isCashChanged
    ? `Toplam Nakit ${difference < 0 ? "−" : "+"}${installmentCurrency.format(Math.abs(difference))}.`
    : lacksCash ? "Toplam Nakit yetmediği için değiştirilmedi." : "";
  showToast([message || (paid ? "İşaretlendi." : "İşaret kaldırıldı."), cashText].filter(Boolean).join(" "), {
    label: "Geri al",
    run: async () => {
      if (ownerUid !== activeWorkspaceUid) return;
      try {
        // Records may have been loaded again since.
        await updateRecords(previous.map(entry => ({
          ...entry,
          record: recordsForCollection(entry.kind).find(item => item.id === entry.record.id) || entry.record
        })));
        if (isCashChanged) changeCash(-difference);
        showToast("Geri alındı.");
      } catch (error) {
        console.error("HesapKitap undo error:", error);
        showToast("Geri alınamadı. Lütfen tekrar dene.");
      }
      render();
    }
  });
}

async function togglePaid(input, item) {
  if (!canEditWorkspace()) return;
  if (!item.record) {
    showToast("Kayıt bulunamadı.");
    return;
  }
  const paid = input.checked;
  input.disabled = true;
  try {
    await setPaid([item], paid);
  } catch (error) {
    console.error("HesapKitap payment update error:", error);
    input.checked = !paid;
    showToast("Ödeme durumu kaydedilemedi. Lütfen tekrar dene.");
  } finally {
    input.disabled = false;
  }
}

async function payAllOverdue() {
  if (!canEditWorkspace()) return;
  const overdue = overdueExpenses();
  if (!overdue.length || !confirm(`${overdue.length} geciken ödemenin hepsi ödendi olarak işaretlensin mi?`)) return;
  const button = document.getElementById("payAllOverdueButton");
  button.disabled = true;
  try {
    await setPaid(overdue, true, "Geciken ödemeler ödendi olarak işaretlendi.");
  } catch (error) {
    console.error("HesapKitap overdue update error:", error);
    showToast("Geciken ödemeler işaretlenemedi. Lütfen tekrar dene.");
    render();
  } finally {
    button.disabled = false;
  }
}

async function deleteRecord(button) {
  const { collection: collectionName, id } = button.dataset;
  const record = recordsForCollection(collectionName).find(item => item.id === id);
  if (!record || !canEditWorkspace()) return;
  if (collectionName === "recurringCosts"
    && !confirm("Silersen bu kayıt geçmiş aylardan da kalkar. Yalnızca durdurmak istiyorsan vazgeçip Düzenle'den bitiş ayı gir. Yine de silinsin mi?")) return;
  if (localPreview) {
    const entries = recordsForCollection(collectionName);
    entries.splice(entries.indexOf(record), 1);
    render();
    showToast("Yerel önizlemede kaldırıldı; bulut kaydın değişmedi.");
    return;
  }
  const ownerUid = activeWorkspaceUid;
  const reference = userCollection(ownerUid, collectionName).doc(id);
  const reload = async cashDifference => {
    if (ownerUid !== activeWorkspaceUid) return false;
    const isCashChanged = changeCash(cashDifference);
    if (isCashChanged) await flushMonthlyCashSave(localMonth());
    await loadUserData();
    return isCashChanged;
  };
  try {
    if (editingRecord?.id === id) discardOpenEdit();
    await reference.delete();
    const isCashChanged = await reload(Number(record.cashTaken) || 0);
    showToast(isCashChanged ? "Kayıt silindi, Toplam Nakit geri alındı." : "Kayıt silindi.", {
      label: "Geri al",
      run: async () => {
        try {
          const { id: _, ...data } = record;
          await reference.set(data);
          await reload(isCashChanged ? -record.cashTaken : 0);
          showToast("Kayıt geri geldi.");
        } catch (error) {
          console.error("HesapKitap restore record error:", error);
          showToast("Kayıt geri alınamadı. Bağlantını kontrol et.");
        }
      }
    });
  } catch (error) {
    console.error("HesapKitap delete error:", error);
    showToast("Kayıt silinemedi. Lütfen tekrar dene.");
  }
}

function resetCashSettings() {
  cashSettings = {};
  cashSettingsLoaded = false;
}

async function saveCashSettings(changes, message) {
  if (!canEditWorkspace() || !cashSettingsLoaded) {
    renderDailyBudget();
    return;
  }
  const ownerUid = activeWorkspaceUid;
  try {
    if (!localPreview) await userCollection(ownerUid, "settings").doc("cash").set(changes, { merge: true });
    if (ownerUid === activeWorkspaceUid) cashSettings = { ...cashSettings, ...changes };
    showToast(message);
  } catch (error) {
    console.error("HesapKitap cash setting save error:", error);
    showToast("Ayar kaydedilemedi. Lütfen tekrar dene.");
  }
  renderDailyBudget();
}

// The monthly spending that the forecast adds to every later month.
function renderExpectedSpending() {
  const amount = Number(cashSettings.expected) || 0;
  const isUsed = amount > 0 && cashSettings.expectedOff !== true;
  const canEdit = canEditWorkspace() && cashSettingsLoaded;
  const format = value => currency.format(value);
  const input = document.getElementById("expectedAmount");
  const select = document.getElementById("expectedPay");
  const suggestion = suggestExpectedSpending(transactions, localDate());
  if (!document.getElementById("expectedForm").contains(document.activeElement)) {
    input.value = amount ? String(amount).replace(".", ",") : "";
    select.value = cashSettings.expectedPay === "cash" ? "cash" : "card";
  }
  select.closest("label").hidden = !cards.length;
  document.getElementById("expectedForm").hidden = !canEdit;
  const toggle = document.getElementById("expectedOn");
  toggle.checked = isUsed;
  toggle.disabled = !canEdit;
  toggle.closest("label").hidden = !amount;
  const button = document.getElementById("expectedSuggestion");
  button.hidden = !canEdit || !suggestion || suggestion === amount;
  button.dataset.amount = suggestion || "";
  button.textContent = suggestion ? `Kayıtlarına göre ayda ${format(suggestion)} · kullan` : "";
  document.getElementById("expectedState").textContent = isUsed ? `Ayda ${format(amount)}` : amount ? "Kapalı" : "Girilmedi";
  document.getElementById("expectedBox").classList.toggle("needed", !amount);
  document.getElementById("expectedLegend").hidden = !isUsed;
  document.getElementById("expectedNote").textContent = isUsed
    ? "Gelecek aylara taksit ve düzenli giderlerin üstüne eklenir. İçinde olduğun dönemde, tutarını güncelledikçe azalır."
    : amount ? "Tahmin şu an yalnızca kayıtlı ödemeleri sayıyor." : "Tahmin şu an yalnızca kayıtlı ödemeleri sayıyor; gelecek aylarda yapacağın harcamalar içinde yok.";
}

async function saveExpectedSpending(event) {
  event.preventDefault();
  const typed = document.getElementById("expectedAmount").value.trim();
  const amount = parseAmount(typed);
  if (!(amount > 0) && !/^0*$/.test(typed)) {
    showToast("Rakamla yaz. Örneğin 30.000");
    return;
  }
  document.activeElement?.blur();
  await saveCashSettings({ expected: amount > 0 ? amount : 0, expectedOff: false, expectedPay: document.getElementById("expectedPay").value },
    amount > 0 ? "Beklenen harcama tahmine eklendi." : "Beklenen harcama kaldırıldı.");
  render();
}

// What is left after this month's payments, spread over its remaining days.
function renderDailyBudget() {
  const today = localDate();
  const month = today.slice(0, 7);
  const format = value => installmentCurrency.format(value);
  document.getElementById("autoCash").checked = cashSettings.auto === true;
  document.getElementById("autoCash").disabled = !canEditWorkspace() || !cashSettingsLoaded;
  const reserveInput = document.getElementById("cashReserve");
  reserveInput.disabled = !canEditWorkspace() || !cashSettingsLoaded;
  if (document.activeElement !== reserveInput) reserveInput.value = cashSettings.reserve || "";
  const current = calculateLedgerForecast(currentLedger(), month, today)[0];
  const lastDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
  const days = lastDay - Number(today.slice(8)) + 1;
  const reserve = Number(cashSettings.reserve) || 0;
  // The day's money is what expected spending is paid from, so that is not taken off here.
  const free = current.net + current.expected - reserve;
  const hasCash = current.hasCash;
  const amount = document.getElementById("dailyBudget");
  amount.textContent = hasCash ? format(Math.max(0, Math.floor(free / days))) : "—";
  amount.classList.toggle("negative", hasCash && free < 0);
  document.querySelector(".hero").classList.toggle("bad", hasCash && free < 0);
  const monthBar = document.getElementById("heroMonth");
  monthBar.style.setProperty("--passed", `${(lastDay - days + 1) / lastDay * 100}%`);
  monthBar.querySelector("small").textContent = days === 1 ? "Ayın son günü" : `Ayın ${lastDay - days + 1}. günü · ${days - 1} gün kaldı`;
  const pendingIncome = current.income - current.realizedIncome;
  const name = currentUser?.displayName?.split(" ")[0] || "";
  const hour = new Date().getHours();
  const greeting = hour < 5 ? "İyi geceler" : hour < 12 ? "Günaydın" : hour < 18 ? "İyi günler" : "İyi akşamlar";
  document.getElementById("heroGreeting").textContent = name ? `${greeting}, ${name}` : greeting;
  document.getElementById("heroNet").textContent = currency.format(current.net);
  document.getElementById("heroPending").textContent = currency.format(current.expenses - current.realizedExpenses);
  document.getElementById("heroIncome").textContent = currency.format(pendingIncome);
  document.getElementById("dailyBudgetDetail").textContent = !hasCash
    ? "Hesaplamak için bu ayın Toplam Nakit tutarını gir."
    : free < 0
      ? `Ay sonuna ${format(-free)} açık görünüyor${reserve ? " (ayırmak istediğin tutar dahil)" : ""}. Yeni harcama yapmamaya çalış.`
      : `Bekleyen ödemeler çıkınca ${days} güne ${format(free)} kalıyor${pendingIncome > 0.005 ? `; buna yatmasını beklediğin ${format(pendingIncome)} dahil` : ""}.`;
}

function bindPaymentEvents() {
  document.getElementById("autoCash").addEventListener("change", event => saveCashSettings(
    { auto: event.target.checked },
    event.target.checked ? "Ödendi/yattı işaretleyince Toplam Nakit de değişecek." : "Toplam Nakit'i yine sen güncelleyeceksin."
  ));
  document.getElementById("expectedForm").addEventListener("submit", saveExpectedSpending);
  document.getElementById("expectedSuggestion").addEventListener("click", event => {
    document.getElementById("expectedAmount").value = event.target.dataset.amount;
    document.getElementById("expectedForm").requestSubmit();
  });
  document.getElementById("expectedOn").addEventListener("change", async event => {
    const isOn = event.target.checked;
    await saveCashSettings({ expectedOff: !isOn }, isOn ? "Beklenen harcama tahmine katıldı." : "Tahmin yalnızca kayıtlı ödemeleri gösteriyor.");
    render();
  });
  document.getElementById("cashReserve").addEventListener("change", event => {
    if (event.target.reportValidity()) saveCashSettings({ reserve: Number(event.target.value) || 0 }, "Kaydedildi.");
  });
}
