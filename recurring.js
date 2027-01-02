// Lists of regular and planned records, and the one-tap actions on them.

function renderRecurringSummary() {
  const month = localMonth();
  const format = value => currency.format(value);
  const sum = (type, atMonth) => recurringCosts.filter(cost => (cost.type === "income") === (type === "income"))
    .reduce((total, cost) => total + recurringCostForMonth(cost, atMonth), 0);
  const income = sum("income", month);
  const expense = sum("expense", month);
  const yearly = Array.from({ length: 12 }, (_, index) => sum("expense", monthOffset(month, index)))
    .reduce((total, value) => total + value, 0);
  document.getElementById("recurringSummary").hidden = recurringCosts.length === 0;
  document.getElementById("recurringIncome").textContent = format(income);
  document.getElementById("recurringExpense").textContent = format(expense);
  document.getElementById("recurringYear").textContent = format(yearly);
  const share = document.getElementById("recurringShare");
  share.hidden = !(income > 0);
  const bar = share.querySelector(".category-bar");
  bar.className = `category-bar${expense > income ? " over" : expense > income * 0.7 ? " near" : ""}`;
  bar.firstElementChild.style.width = `${income > 0 ? Math.min(100, expense / income * 100) : 0}%`;
  document.getElementById("recurringLeft").textContent = income > 0
    ? income >= expense
      ? `Düzenli gelirinin %${Math.round(expense / income * 100)} kadarı düzenli giderlere gidiyor; geriye ayda ${format(income - expense)} kalıyor.`
      : `Düzenli giderlerin düzenli gelirinden ayda ${format(expense - income)} fazla.`
    : "";
}

// Active ones by payment day; the ones that ended are kept apart.
function renderRecurringList() {
  renderRecurringSummary();
  const month = localMonth();
  const hasEnded = cost => Boolean(cost.endMonth) && cost.endMonth < month;
  const byDay = (a, b) => (Number(a.payDay) || 99) - (Number(b.payDay) || 99) || String(a.description).localeCompare(String(b.description), "tr");
  const ended = recurringCosts.filter(hasEnded).sort((a, b) => b.endMonth.localeCompare(a.endMonth));
  renderSimpleList("recurringList", recurringCosts.filter(cost => !hasEnded(cost)).sort(byDay), "recurringCosts");
  renderSimpleList("endedRecurringList", ended, "recurringCosts");
  document.getElementById("endedRecurring").hidden = ended.length === 0;
  document.getElementById("endedRecurringTitle").textContent = `Bitenler (${ended.length})`;
}

// Buttons besides edit and delete.
function simpleListActions(kind, item) {
  const id = escapeHtml(item.id);
  const month = localMonth();
  if (kind === "plannedCosts") {
    return `<button class="table-action" type="button" data-buy-planned="${id}">Aldım</button>`;
  }
  return !item.endMonth && item.startMonth <= month
    ? `<button class="table-action" type="button" data-stop-recurring="${id}">Durdur</button>`
    : "";
}

async function stopRecurring(id) {
  const record = recurringCosts.find(item => item.id === id);
  const month = localMonth();
  if (!record || !canEditWorkspace()) return;
  if (!confirm(`${record.description}: ${longMonthLabel(month)} son ay olsun mu? Geçmiş aylar değişmez.`)) return;
  const change = async (endMonth, message, action) => {
    const current = recurringCosts.find(item => item.id === id);
    if (!current) return;
    await updateRecords([{ kind: "recurringCosts", record: current, data: { endMonth } }]);
    render();
    showToast(message, action);
  };
  await runSelection(() => change(month, `${record.description} ${longMonthLabel(month)} sonunda duracak.`, {
    label: "Geri al", run: () => runSelection(() => change("", "Geri alındı."))
  }));
}

// A plan that came true becomes a real expense with the same installments.
async function buyPlanned(id) {
  const plan = plannedCosts.find(item => item.id === id);
  if (!plan || !canEditWorkspace()) return;
  if (editingRecord?.id === id) discardOpenEdit();
  const installments = Math.max(1, Number(plan.installments) || 1);
  const paidMonths = Array.isArray(plan.realizedMonths) ? plan.realizedMonths : [];
  const today = localDate();
  const record = {
    type: "expense",
    date: today,
    // Months already marked paid belong to the plan's own schedule.
    budgetMonth: paidMonths.length || plan.startMonth > localMonth() && installments > 1 ? plan.startMonth : localMonth(),
    description: plan.description,
    categoryId: plan.categoryId || "",
    cardId: "",
    realized: installments === 1 && paidMonths.length > 0,
    ...(installments > 1 ? { realizedMonths: paidMonths } : {}),
    amount: Number(plan.amount),
    installmentInputMode: plan.installmentInputMode || "total",
    installments,
    payDay: null,
    note: ""
  };
  const ownerUid = activeWorkspaceUid;
  const newId = crypto.randomUUID();
  const { id: _, ...planData } = plan;
  const swap = async isBought => {
    if (localPreview) {
      transactions = transactions.filter(item => item.id !== newId).concat(isBought ? { id: newId, ...record } : []);
      plannedCosts = plannedCosts.filter(item => item.id !== id).concat(isBought ? [] : plan);
      render();
      return;
    }
    const batch = db.batch();
    const expense = userCollection(ownerUid, "transactions").doc(newId);
    const planned = userCollection(ownerUid, "plannedCosts").doc(id);
    if (isBought) {
      batch.set(expense, { ...record, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
      batch.delete(planned);
    } else {
      batch.set(planned, planData);
      batch.delete(expense);
    }
    await batch.commit();
    if (ownerUid === activeWorkspaceUid) await loadUserData();
  };
  await runSelection(async () => {
    await swap(true);
    showToast(`${plan.description} gider olarak kaydedildi, plandan çıktı.`, {
      label: "Geri al",
      run: () => runSelection(async () => {
        await swap(false);
        showToast("Plana geri döndü.");
      })
    });
  });
}

function bindRecurringEvents() {
  document.addEventListener("click", event => {
    const { stopRecurring: stopId, buyPlanned: planId } = event.target.dataset || {};
    if (stopId) stopRecurring(stopId);
    if (planId) buyPlanned(planId);
  });
}
