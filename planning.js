// "Can I afford it?" on the planned costs page, and the payment calendar.

let afford = null;
let calendarMonth = localMonth();
let calendarDay = "";

function renderAfford() {
  const result = document.getElementById("affordResult");
  result.hidden = !afford;
  if (!afford) return;
  const format = value => installmentCurrency.format(value);
  const { lowestBefore, lowestAfter, newNegative, after } = simulatePurchase(currentLedger(), afford, localDate());
  const monthly = afford.amount / afford.installments;
  const verdict = newNegative.length ? "bad" : lowestAfter.net < 0 ? "warn" : lowestAfter.net < monthly ? "warn" : "good";
  result.className = `afford-result ${verdict}`;
  document.getElementById("affordVerdict").textContent = newNegative.length
    ? `✕ Zorlar: ${longMonthLabel(newNegative[0].month)} sonunda eksiye düşersin`
    : lowestAfter.net < 0 ? "! Zaten eksiye düşen ayların var, bu daha da artırır"
      : verdict === "warn" ? "! Olur ama sınırda kalırsın" : "✓ Karşılayabilirsin";
  const lines = [
    `${afford.installments > 1 ? `Ayda ${format(monthly)}, ${afford.installments} ay` : `${longMonthLabel(afford.startMonth)} ayında ${format(afford.amount)}`}.`,
    `Önümüzdeki 12 ayın en düşük ay sonu bakiyesi ${format(lowestBefore.net)} yerine ${format(lowestAfter.net)} olur (${longMonthLabel(lowestAfter.month)}).`
  ];
  const lastMonth = after.at(-1).month;
  if (monthOffset(afford.startMonth, afford.installments - 1) > lastMonth) {
    lines.push(`Taksitler ${longMonthLabel(lastMonth)} sonrasında da sürer.`);
  }
  if (!Object.keys(monthlyCashByMonth).length) lines.push("Toplam Nakit girmediğin için hesap sıfırdan başlıyor; girersen sonuç daha doğru olur.");
  document.getElementById("affordDetail").textContent = lines.join(" ");
  document.getElementById("affordPlan").hidden = !canEditWorkspace();
  const laterMonth = verdict === "good" ? "" : earliestAffordableMonth(currentLedger(), afford, localDate());
  const later = document.getElementById("affordLater");
  later.hidden = !laterMonth || laterMonth <= afford.startMonth;
  later.dataset.month = laterMonth;
  later.textContent = laterMonth ? `${longMonthLabel(laterMonth)} ayında alırsan rahat edersin; öyle hesapla` : "";
}

function submitAfford(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const value = id => document.getElementById(id).value;
  const installments = Number(value("affordInstallments"));
  afford = {
    amount: Number(value("affordAmount")), installments, startMonth: value("affordStart"), name: value("affordName").trim()
  };
  renderAfford();
}

function planAffordedPurchase() {
  resetEntryForm("plannedCosts");
  document.getElementById("plannedDescription").value = afford.name;
  document.getElementById("plannedAmount").value = afford.amount;
  document.getElementById("plannedInstallments").value = afford.installments;
  document.getElementById("plannedStart").value = afford.startMonth;
  updatePlannedInstallmentEntry();
  document.getElementById("plannedForm").scrollIntoView?.({ behavior: "smooth", block: "center" });
  showToast("Forma yazıldı; kontrol edip kaydet.");
}

function calendarItems(month) {
  const items = monthPayments(currentLedger(), month);
  // Paid and unpaid parts of a statement stay apart.
  return [false, true].flatMap(paid => groupCardPayments(items.filter(item => item.paid === paid), cards));
}

function renderCalendarRow(item) {
  const today = localDate();
  if (!item.paid && item.kind !== "plannedCosts") {
    return renderPaymentRow(item, item.dueDate ? dueLabel(item, today) : "Günü belli değil");
  }
  return `<div class="data-row">
    ${recordMark({ ...item.record, type: item.isIncome ? "income" : "expense" })}
    <div class="data-row-main">
      <div class="data-row-title">${escapeHtml(item.record.description || "Kayıt")}</div>
      <div class="data-row-meta">${item.paid ? item.isIncome ? "Yattı" : "Ödendi" : "Planlanan harcama"}</div>
    </div>
    <span class="data-row-amount ${item.isIncome ? "income" : "expense"}">${escapeHtml(installmentCurrency.format(item.amount))}</span>
  </div>`;
}

function renderCalendar() {
  const today = localDate();
  const items = calendarItems(calendarMonth);
  const [year, monthNumber] = calendarMonth.split("-").map(Number);
  const firstWeekday = (new Date(year, monthNumber - 1, 1).getDay() + 6) % 7;
  const dayCount = new Date(year, monthNumber, 0).getDate();
  if (!calendarDay.startsWith(calendarMonth)) calendarDay = calendarMonth === today.slice(0, 7) ? today : "";
  document.getElementById("calendarTitle").textContent = longMonthLabel(calendarMonth);
  const total = filter => items.filter(filter).reduce((sum, item) => sum + item.amount, 0);
  const format = value => installmentCurrency.format(value);
  const expenses = total(item => !item.isIncome);
  const unpaid = total(item => !item.isIncome && !item.paid);
  const income = total(item => item.isIncome);
  const cash = cashInsteadOfIncome(currentLedger(), calendarMonth, income);
  document.getElementById("calendarTotals").textContent = items.length
    ? `${cash ? "Eldeki nakit" : "Gelir"} ${format(cash || income)} · ödeme ${format(expenses)}${unpaid > 0 && unpaid < expenses ? ` (${format(unpaid)} bekliyor)` : unpaid > 0 ? "" : " (hepsi ödendi)"}`
    : "Bu ay için kayıt yok.";
  const isThisMonth = calendarMonth === today.slice(0, 7);
  document.getElementById("calendarToday").hidden = isThisMonth && calendarDay === today;
  const lowest = isThisMonth ? lowestCashDay(currentLedger(), today) : null;
  const lowestText = document.getElementById("calendarLowest");
  lowestText.hidden = !lowest;
  lowestText.classList.toggle("bad", lowest?.amount < 0);
  if (lowest) {
    lowestText.textContent = lowest.amount < 0
      ? `${formatDay(lowest.date)} günü ${format(-lowest.amount)} eksik kalıyor; o günden önce para bulman ya da bir ödemeyi ertelemen gerekir.`
      : `Bu ayın en dar günü ${formatDay(lowest.date)}: elinde ${format(lowest.amount)} kalır.`;
  }
  const reminders = calendarReminders(calendarMonth);
  const cells = Array.from({ length: firstWeekday }, () => "<span></span>");
  const expensesByDay = new Map();
  items.filter(item => !item.isIncome && item.dueDate).forEach(item => expensesByDay.set(item.dueDate, (expensesByDay.get(item.dueDate) || 0) + item.amount));
  const busiest = Math.max(1, ...expensesByDay.values());
  for (let day = 1; day <= dayCount; day += 1) {
    const date = `${calendarMonth}-${String(day).padStart(2, "0")}`;
    const dayItems = items.filter(item => item.dueDate === date);
    const sum = isIncome => dayItems.filter(item => item.isIncome === isIncome).reduce((total, item) => total + item.amount, 0);
    const [income, expense] = [sum(true), sum(false)];
    const isDone = dayItems.length > 0 && dayItems.every(item => item.paid);
    const label = [
      formatDay(date), ...(income ? [`gelir ${installmentCurrency.format(income)}`] : []),
      ...(expense ? [`ödeme ${installmentCurrency.format(expense)}`] : []), ...(isDone ? ["tamamlandı"] : []),
      ...reminders.filter(item => item.date === date).map(item => item.reminder.title)
    ].join(", ");
    const isWeekend = (firstWeekday + day - 1) % 7 >= 5;
    cells.push(`<button type="button" style="--heat: ${Math.round(expense / busiest * 100)}%" class="calendar-day${isWeekend ? " weekend" : ""}${expense ? " busy" : ""}${date === today ? " today" : ""}${isDone ? " done" : ""}" data-calendar-day="${date}" aria-pressed="${date === calendarDay}" aria-label="${escapeHtml(label)}">
      <b>${day}</b>${income ? `<i class="income">${escapeHtml(compactAmount(income))}</i>` : ""}${expense ? `<i class="expense">${escapeHtml(compactAmount(expense))}</i>` : ""}${reminders.some(item => item.date === date) ? '<svg class="icon calendar-bell" aria-hidden="true"><use href="#icon-bell"/></svg>' : ""}
    </button>`);
  }
  document.getElementById("calendarGrid").innerHTML =
    ["Pzt", "Sal", "Çar", "Per", "Cum", "Cmt", "Paz"].map(name => `<span class="calendar-weekday">${name}</span>`).join("") + cells.join("");
  const dayItems = items.filter(item => calendarDay && item.dueDate === calendarDay);
  document.getElementById("calendarDayTitle").textContent = calendarDay ? formatDay(calendarDay) : "Bir gün seç";
  document.getElementById("calendarDayList").innerHTML = [...dayItems.map(renderCalendarRow), ...reminders.filter(item => item.date === calendarDay).map(renderCalendarReminder)].join("")
    || `<p class="empty-list">${calendarDay ? "Bu günde ödeme veya gelir yok." : "Ayrıntıları görmek için takvimden bir güne dokun."}</p>`;
  const undated = items.filter(item => !item.dueDate);
  document.getElementById("calendarUndated").hidden = undated.length === 0;
  document.getElementById("calendarUndatedList").innerHTML = undated.map(renderCalendarRow).join("");
}

function stepCalendar(offset) {
  calendarMonth = monthOffset(calendarMonth, offset);
  renderCalendar();
}

// Lines longer than 75 bytes must be folded in an .ics file.
function foldCalendarLine(line) {
  const encoder = new TextEncoder();
  let size = 0;
  return Array.from(line).map(character => {
    const bytes = encoder.encode(character).length;
    if (size + bytes > 73) {
      size = bytes + 1;
      return `\r\n ${character}`;
    }
    size += bytes;
    return character;
  }).join("");
}

// Unpaid items of the next 12 months that have a day. The same payment keeps its UID, so
// importing a newer file updates the calendar instead of adding copies.
function buildCalendarFile(now = new Date()) {
  const today = localDate(now);
  const text = value => String(value).replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, "");
  const items = Array.from({ length: 12 }, (_, index) => calendarItems(monthOffset(today.slice(0, 7), index))).flat()
    .filter(item => !item.paid && item.dueDate >= today);
  const event = ({ uid, date, summary, description }) => [
    "BEGIN:VEVENT",
    `UID:${uid}@hesapkitap`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${date.replaceAll("-", "")}`,
    `SUMMARY:${text(summary)}`,
    "TRANSP:TRANSPARENT",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${text(description)}`,
    "TRIGGER:-PT15H",
    "END:VALARM",
    "END:VEVENT"
  ];
  const reminders = Array.from({ length: 12 }, (_, index) => calendarReminders(monthOffset(today.slice(0, 7), index))).flat()
    .filter(item => item.date >= today);
  const events = [
    ...items.flatMap(item => event({
      uid: `${item.kind}-${item.record.id}-${item.month}`, date: item.dueDate, description: item.record.description || "HesapKitap",
      summary: `${item.isIncome ? "Gelir" : "Ödeme"}: ${item.record.description || "Kayıt"} ${installmentCurrency.plain(item.amount)}`
    })),
    ...reminders.flatMap(({ date, reminder }) => event({
      uid: `reminder-${reminder.id}-${date.slice(0, 7)}`, date, description: reminder.title, summary: `Hatırlatıcı: ${reminder.title}`
    }))
  ];
  return {
    count: items.length + reminders.length,
    content: `${["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HesapKitap//TR", "CALSCALE:GREGORIAN", ...events, "END:VCALENDAR"].map(foldCalendarLine).join("\r\n")}\r\n`
  };
}

function downloadCalendar() {
  const { count, content } = buildCalendarFile();
  if (!count) {
    showToast("Günü belli olan bekleyen ödeme yok.");
    return;
  }
  downloadFile(`hesapkitap-odemeler-${localDate()}.ics`, content, "text/calendar;charset=utf-8");
  showToast(`${count} kayıt indirildi. Dosyayı açıp takvimine ekle.`);
}

function bindPlanningEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  document.getElementById("affordStart").value = localMonth();
  on("affordForm", "submit", submitAfford);
  on("affordPlan", "click", planAffordedPurchase);
  on("affordLater", "click", event => {
    document.getElementById("affordStart").value = event.currentTarget.dataset.month;
    afford = { ...afford, startMonth: event.currentTarget.dataset.month };
    renderAfford();
  });
  on("calendarToday", "click", () => {
    calendarMonth = localMonth();
    calendarDay = localDate();
    renderCalendar();
  });
  let touchStart = null;
  on("calendarGrid", "touchstart", event => { touchStart = event.touches[0]; });
  on("calendarGrid", "touchend", event => {
    const end = event.changedTouches[0];
    const distance = touchStart ? end.clientX - touchStart.clientX : 0;
    if (Math.abs(distance) > 60 && Math.abs(distance) > 2 * Math.abs(end.clientY - touchStart.clientY)) stepCalendar(distance < 0 ? 1 : -1);
    touchStart = null;
  });
  on("calendarPrevious", "click", () => stepCalendar(-1));
  on("calendarNext", "click", () => stepCalendar(1));
  on("calendarDownload", "click", downloadCalendar);
  on("calendarGrid", "click", event => {
    const button = event.target.closest("[data-calendar-day]");
    if (!button) return;
    calendarDay = button.dataset.calendarDay;
    renderCalendar();
    document.querySelector(`[data-calendar-day="${calendarDay}"]`).focus();
  });
}
