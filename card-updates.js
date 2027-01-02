// "Kart borcunu güncelle": the owner types the debt the bank shows, and the statement records follow.
// Calculations are in notifier/card-balance.js.

let cardUpdateId = "";

function cardUpdateAge(date) {
  if (!date) return "Henüz girilmedi";
  const days = daysUntil(localDate(), date);
  return days <= 0 ? "Bugün güncellendi" : days === 1 ? "Dün güncellendi" : `${days} gün önce güncellendi`;
}

function cardUpdateInput() {
  const value = id => document.getElementById(id).value;
  return {
    total: parseAmount(value("cardTotal")),
    closed: parseAmount(value("cardClosed")),
    status: document.querySelector('input[name="cardClosedStatus"]:checked')?.value || "",
    part: parseAmount(value("cardPart")),
    paid: parseAmount(value("cardPaid")),
    future: parseAmount(value("cardFuture")),
    futureMonths: Number(value("cardFutureMonths")) || 1,
    replacedIds: [...document.querySelectorAll("#cardReplace input:checked")].map(input => input.value)
  };
}

function cardUpdateError({ error, amount }) {
  const text = installmentCurrency.format(amount || 0);
  return {
    status: "Kesilen ekstreyi ödeyip ödemediğini seç.",
    closed: "Kesilen ekstrenin tutarını yaz.",
    part: "Ödediğin kısmı yaz; ekstre tutarından az olmalı.",
    closedItems: `Bu ekstrede tek tek kayıtlı ${text} harcama var; ekstre bundan az olamaz.`,
    short: `Toplam borç en az ${text} olmalı: ödenmemiş ekstre, tek tek kayıtlı harcamalar ve gelecek taksitler toplamı geçiyor.`
  }[error];
}

// Shows what the typed numbers mean before they are saved.
function updateCardPreview() {
  const card = cards.find(item => item.id === cardUpdateId);
  if (!card) return;
  const input = cardUpdateInput();
  const today = localDate();
  const state = cardBalanceState(card, transactions, today);
  const format = value => installmentCurrency.format(value);
  document.getElementById("cardPartField").hidden = input.status !== "part";
  const preview = document.getElementById("cardPreview");
  const isBlank = !document.getElementById("cardTotal").value.trim();
  const plan = isBlank ? { error: "" } : planCardBalance(card, transactions, today, input);
  const lines = [];
  if (plan.error) lines.push(cardUpdateError(plan));
  else if (!isBlank) {
    lines.push(`Bu dönem ${format(plan.open + state.openOthers)}: ${formatDay(state.closeDate)} günü kesilir, ${formatDay(dueDateForMonth("transactions", { payDay: card.dueDay }, state.openMonth))} gününe kadar ödenir.`);
    const change = input.total - state.total;
    if (state.lastUpdate && Math.abs(change) >= 0.01) lines.push(`Son girdiğinden ${format(Math.abs(change))} ${change > 0 ? "fazla" : "az"}.`);
    if (card.limit > 0) lines.push(`Limitinden ${format(Math.max(0, card.limit - input.total))} kalır.`);
  }
  preview.hidden = !lines.length;
  preview.classList.toggle("bad", Boolean(plan.error));
  preview.textContent = lines.join(" ");
}

function openCardUpdate(id) {
  if (!canEditWorkspace()) return;
  const due = cardUpdatesDue(cards, transactions, localDate(), 1);
  const card = cards.find(item => item.id === id) || due[0]?.card || cards[0];
  if (!card) {
    location.hash = "#cards";
    showToast("Önce kartını ekle: adı, kesim günü ve son ödeme günü yeter.");
    return;
  }
  cardUpdateId = card.id;
  const today = localDate();
  const state = cardBalanceState(card, transactions, today);
  const format = value => installmentCurrency.format(value);
  const field = value => value > 0 ? String(Math.round(value * 100) / 100).replace(".", ",") : "";
  document.getElementById("cardUpdateForm").reset();
  document.getElementById("cardUpdateChoices").innerHTML = cards.length > 1 ? cards.map(item =>
    `<button type="button" data-update-card="${escapeHtml(item.id)}" aria-pressed="${item === card}">${escapeHtml(item.name)}</button>`).join("") : "";
  document.getElementById("cardUpdateTitle").textContent = cards.length > 1 ? "Kart borcunu güncelle" : `${card.name} borcunu güncelle`;
  document.getElementById("cardTotalHelp").textContent = state.total > 0 || state.lastUpdate
    ? `Kayıtlı: ${format(state.total)}${state.lastUpdate ? ` · ${cardUpdateAge(state.lastUpdate).toLocaleLowerCase("tr")}` : ""}`
    : "Bankanın uygulamasında kartın altında yazan toplam borç.";
  document.getElementById("cardSame").hidden = !state.lastUpdate;
  document.getElementById("cardClosedPart").hidden = !state.takesClosed;
  const closedOn = statementCloseDate(card, state.closedMonth);
  document.getElementById("cardClosedTitle").textContent = `${formatDay(closedOn)} ekstresi · son ödeme ${formatDay(state.closedDueDate)}`;
  document.getElementById("cardClosed").value = field(state.closedAmount);
  document.getElementById("cardClosedHelp").textContent = state.needsFinalAmount
    ? "Kesilmeden önceki son tutar yazılı; bankadaki ekstre tutarıyla düzelt." : "Ekstre borcun yoksa \"Ödedim\"i seçmen yeter.";
  if (state.closedItems.length) document.querySelector('input[name="cardClosedStatus"][value="unpaid"]').checked = true;
  document.getElementById("cardFuture").value = field(state.future);
  document.getElementById("cardFutureMonths").value = state.futureRecords.length || "";
  document.getElementById("cardMore").open = state.future > 0;
  const replaceable = findReplaceable(card, transactions, today);
  document.getElementById("cardReplacePart").hidden = !replaceable.length;
  document.getElementById("cardReplace").innerHTML = replaceable.map(item => `<label class="switch-row"><input type="checkbox" value="${escapeHtml(item.id)}" /><span>${escapeHtml(`${item.description || "Gider"} · ${format(Number(item.amount))} · ${formatDay(item.date)}`)}</span></label>`).join("");
  const others = cardUpdatesDue(cards, transactions, today, 1).filter(item => item.card !== card);
  document.getElementById("cardUpdateNext").hidden = !others.length;
  document.getElementById("cardUpdateNext").dataset.next = others[0]?.card.id || "";
  if (others.length) document.getElementById("cardUpdateNext").textContent = `Kaydet, ${others[0].card.name} kartına geç`;
  updateCardPreview();
  const dialog = document.getElementById("cardUpdate");
  if (!dialog.open) dialog.showModal();
  document.getElementById("cardTotal").focus();
}

// Writes { id, before, after } changes in one step; null means that the record does not exist.
async function writeCardChanges(ownerUid, changes) {
  if (localPreview) {
    changes.forEach(({ id, before, after }) => {
      if (before) transactions.splice(transactions.findIndex(item => item.id === id), 1);
      if (after) transactions.push({ id, ...after });
    });
    return;
  }
  const batch = db.batch();
  const reference = id => userCollection(ownerUid, "transactions").doc(id);
  changes.forEach(({ id, after }) => {
    if (after) batch.set(reference(id), after);
    else batch.delete(reference(id));
  });
  await batch.commit();
}

// The whole records before and after a plan, and how it changes the entered cash.
function cardPlanChanges(plan) {
  const wantsCash = cashSettings.auto === true;
  const plain = ({ id, ...data }) => data;
  const merged = new Map();
  plan.changes.forEach(({ record, data, isPaid }, index) => {
    const id = record?.id || `card-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`;
    const after = data && { ...(record ? plain(record) : {}), ...data, ...(isPaid ? { realized: true } : {}) };
    merged.set(id, { id, before: record ? plain(record) : null, after });
  });
  let difference = 0;
  // Money sent to the card on the way leaves the entered cash, like any other payment.
  merged.forEach(({ before, after }) => {
    if (wantsCash && !before && after?.cardBalance === "payment" && canChangeCash(difference - after.amount)) {
      after.cashTaken = after.amount;
      difference -= after.amount;
    }
  });
  const items = plan.payments.map(item => ({ ...item, record: { ...item.record, ...merged.get(item.record.id)?.after } }));
  let paid = paymentEntries(items, true, wantsCash);
  if (wantsCash && !canChangeCash(difference + paid.difference)) paid = paymentEntries(items, true, false);
  paid.entries.forEach(({ record, data }) => {
    const original = transactions.find(item => item.id === record.id);
    merged.set(record.id, { id: record.id, before: plain(original), after: { ...plain(record), ...data } });
  });
  return { changes: [...merged.values()], difference: difference + paid.difference };
}

async function saveCardUpdate(event) {
  event.preventDefault();
  const card = cards.find(item => item.id === cardUpdateId);
  const totalInput = document.getElementById("cardTotal");
  const input = cardUpdateInput();
  if (!card || !canEditWorkspace()) return;
  if (!(input.total > 0) && !/^\s*0+([.,]0*)?\s*$/.test(totalInput.value)) {
    showToast("Toplam borcu rakamla yaz. Örneğin 12.450,90");
    totalInput.focus();
    return;
  }
  const plan = planCardBalance(card, transactions, localDate(), input);
  if (plan.error) {
    updateCardPreview();
    showToast(cardUpdateError(plan));
    return;
  }
  const next = event.submitter?.dataset.next || "";
  const ownerUid = activeWorkspaceUid;
  const buttons = [document.getElementById("cardUpdateSubmit"), document.getElementById("cardUpdateNext")];
  buttons.forEach(button => { button.disabled = true; });
  const apply = async (changes, difference) => {
    await writeCardChanges(ownerUid, changes);
    if (ownerUid !== activeWorkspaceUid) return;
    if (changeCash(difference)) await flushMonthlyCashSave(localMonth());
    if (localPreview) render();
    else await loadUserData();
  };
  try {
    const { changes, difference } = cardPlanChanges(plan);
    await apply(changes, difference);
    if (ownerUid !== activeWorkspaceUid) return;
    document.getElementById("cardUpdate").close();
    if (next) openCardUpdate(next);
    showToast(`${card.name} borcu ${installmentCurrency.format(input.total)} olarak güncellendi.${difference ? ` Toplam Nakit −${installmentCurrency.format(-difference)}.` : ""}`, {
      label: "Geri al",
      run: async () => {
        if (ownerUid !== activeWorkspaceUid) return;
        try {
          await apply(changes.map(({ id, before, after }) => ({ id, before: after, after: before })), -difference);
          showToast("Geri alındı.");
        } catch (error) {
          console.error("HesapKitap card undo error:", error);
          showToast("Geri alınamadı. Lütfen tekrar dene.");
        }
      }
    });
  } catch (error) {
    console.error("HesapKitap card update error:", error);
    showToast("Kart borcu kaydedilemedi. Bağlantını kontrol edip tekrar dene.");
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

// The line of updates in the open period, with its table.
function renderCardHistory(state) {
  if (!state.updates.length) return "";
  const format = value => installmentCurrency.format(value);
  const rows = [...state.updates].reverse().map((item, index, list) => {
    const previous = list[index + 1];
    const change = previous ? item.amount + (item.paid || 0) - previous.amount : 0;
    return `<div><dt>${escapeHtml(formatDay(item.date))}</dt><dd>${escapeHtml(format(item.amount))}${previous && Math.abs(change) >= 0.01 ? ` <small>${change > 0 ? "+" : "−"}${escapeHtml(format(Math.abs(change)))}</small>` : ""}</dd></div>`;
  });
  return `<details class="month-details card-statements"><summary>Bu dönemin güncellemeleri (${state.updates.length})</summary>${sparkline(state.updates.map(item => item.amount), 240, 44)}<dl class="card-dates">${rows.join("")}</dl></details>`;
}

// Card debts on the overview.
function renderCardPanel() {
  const today = localDate();
  const format = value => currency.format(value);
  const panel = document.getElementById("cardPanel");
  panel.hidden = cards.length === 0;
  if (panel.hidden) return;
  const due = cardUpdatesDue(cards, transactions, today);
  const rows = cards.map(card => ({ card, state: cardBalanceState(card, transactions, today) }));
  document.getElementById("cardPanelTotal").textContent = format(rows.reduce((total, { state }) => total + state.total, 0));
  document.getElementById("cardPanelList").innerHTML = rows.map(({ card, state }) => {
    const ask = due.find(item => item.card === card);
    const percent = card.limit > 0 ? state.total / card.limit * 100 : 0;
    const detail = ask?.kind === "final" ? "Ekstre kesildi, tutarını gir" : cardUpdateAge(state.lastUpdate);
    return `<div class="card-debt">
      <i class="card-debt-mark look-${cards.indexOf(card) % 5 + 1}" aria-hidden="true"><svg class="icon"><use href="#icon-card"/></svg></i>
      <div class="card-debt-name"><strong>${escapeHtml(card.name)}</strong><small class="${ask ? "due" : ""}">${escapeHtml(detail)}</small></div>
      <b>${escapeHtml(format(state.total))}</b>
      ${canEditWorkspace() ? `<button class="table-action" type="button" data-update-card="${escapeHtml(card.id)}">Güncelle</button>` : ""}
      ${card.limit > 0 ? `<div class="category-bar${percent >= 100 ? " over" : percent >= 80 ? " near" : ""}"><span style="width: ${Math.min(percent, 100)}%"></span></div>` : ""}
    </div>`;
  }).join("");
}

function bindCardUpdateEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  const dialog = document.getElementById("cardUpdate");
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-update-card]");
    if (button) openCardUpdate(button.dataset.updateCard);
  });
  on("cardUpdateForm", "submit", saveCardUpdate);
  on("cardUpdateForm", "input", updateCardPreview);
  on("cardSame", "click", () => {
    const card = cards.find(item => item.id === cardUpdateId);
    document.getElementById("cardTotal").value = String(Math.round(cardBalanceState(card, transactions, localDate()).total * 100) / 100).replace(".", ",");
    updateCardPreview();
  });
  on("cardUpdateClose", "click", () => dialog.close());
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
}
