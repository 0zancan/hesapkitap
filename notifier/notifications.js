const {
  DEFAULT_CATEGORIES,
  buildMonthlyReport,
  calculateLedgerForecast,
  readExpectedSpending,
  daysUntil,
  describeChange,
  findOverdueExpenses,
  findUpcomingItems,
  groupCardPayments,
  longMonthLabel,
  monthOffset,
  summarizeCategories
} = require("./finance");
const { cardUpdatesDue } = require("./card-balance");
const { remindersDue } = require("./journal");
const { SAVING_ASSETS, isAlarmReached } = require("./portfolio");

const currency = new Intl.NumberFormat("tr-TR", {
  style: "currency",
  currency: "TRY",
  maximumFractionDigits: 2,
  trailingZeroDisplay: "stripIfInteger"
});

function todayInIstanbul(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul" }).format(now);
}

function total(items) {
  return currency.format(items.reduce((sum, item) => sum + item.amount, 0));
}

function dayText(days) {
  if (days === 0) return "Bugün";
  return days === 1 ? "Yarın" : `${days} gün sonra`;
}

function itemLine(item, today) {
  return `${dayText(daysUntil(item.dueDate, today))}: ${item.record.description || "Kayıt"} ${currency.format(item.amount)}`;
}

function buildNotifications(ledger, preferences, today) {
  const notifications = [];
  const upcoming = groupCardPayments(findUpcomingItems(ledger, today), ledger.cards);
  const dueIn = (item, days) => item.dueDate && days.includes(daysUntil(item.dueDate, today));

  if (preferences.payments) {
    const payments = upcoming.filter(item => !item.isIncome && dueIn(item, [0, preferences.daysBefore]));
    if (payments.length) {
      notifications.push({
        title: payments.length === 1 ? "Yaklaşan ödeme" : `${payments.length} yaklaşan ödeme: ${total(payments)}`,
        body: payments.map(item => itemLine(item, today)).join("\n"),
        tag: "payments"
      });
    }
    // The day after a statement closes, its exact amount is known at the bank.
    const closed = cardUpdatesDue(ledger.cards || [], ledger.transactions, today)
      .filter(item => item.kind === "final" && daysUntil(today, item.closedOn) === 1);
    if (closed.length) {
      notifications.push({
        title: `${closed.map(item => item.card.name).join(", ")} ekstresi kesildi`,
        body: "Bankadaki ekstre tutarını gir; ödeme günü doğru tutarla hatırlatılsın.",
        tag: "statements",
        view: "cards"
      });
    }
  }

  if (preferences.income) {
    const income = upcoming.filter(item => item.isIncome && dueIn(item, [0]));
    if (income.length) {
      notifications.push({
        title: "Bugün gelir günü",
        body: `${income.map(item => `${item.record.description || "Gelir"} ${currency.format(item.amount)}`).join("\n")}\nYattıysa işaretle.`,
        tag: "income"
      });
    }
  }

  // Devices registered before reminders existed have no such preference; treat them as on.
  if (preferences.reminders !== false) {
    const due = remindersDue(ledger.reminders || [], today);
    const when = item => {
      const days = daysUntil(item.date, today);
      return days < 0 ? `${-days} gün geçti, yapıldı olarak işaretlenmedi` : days < 2 ? `${dayText(days)} son gün` : `${days} gün kaldı`;
    };
    const line = item => `${when(item)}${item.amount ? ` · yaklaşık ${currency.format(item.amount)}` : ""}`;
    if (due.length) {
      notifications.push({
        title: due.length === 1 ? due[0].title : `${due.length} hatırlatıcı`,
        body: due.length === 1 ? line(due[0]) : due.map(item => `${item.title}: ${line(item)}`).join("\n"),
        tag: "reminders",
        view: "journal"
      });
    }
  }

  const isMonday = new Date(today).getUTCDay() === 1;
  if (preferences.weekly && isMonday) {
    const late = [
      ...groupCardPayments(findOverdueExpenses(ledger, today), ledger.cards),
      ...upcoming.filter(item => !item.isIncome && item.dueDate && daysUntil(item.dueDate, today) < 0)
    ];
    const negative = calculateLedgerForecast(ledger, today.slice(0, 7), today).find(month => month.net < 0);
    const lines = [];
    if (late.length) lines.push(`${late.length} geciken ödeme: ${total(late)}`);
    if (negative) {
      lines.push(`Bu gidişle ${longMonthLabel(negative.month)} sonunda bakiyen ${currency.format(negative.net)} olacak.`);
    }
    cardUpdatesDue(ledger.cards || [], ledger.transactions, today).filter(item => item.kind === "stale")
      .forEach(({ card, days }) => lines.push(`${card.name} borcunu ${days} gündür güncellemedin.`));
    if (lines.length) notifications.push({ title: "Haftalık özet", body: lines.join("\n"), tag: "weekly" });
  }
  return notifications;
}

// Each category is announced once a month at 80% and once at 100% of its limit. "sentAlerts" is
// what the device already received: { month, levels: { categoryId: 80 | 100 } }.
function buildLimitAlerts(ledger, categories, sentAlerts, today) {
  const month = today.slice(0, 7);
  const levels = sentAlerts?.month === month ? { ...sentAlerts.levels } : {};
  const lines = [];
  summarizeCategories(ledger, categories, month).forEach(({ id, name, limit, spent }) => {
    if (!(limit > 0)) return;
    const percent = Math.floor((spent / limit) * 100 + 1e-9);
    const level = percent >= 100 ? 100 : percent >= 80 ? 80 : 0;
    if (level <= (levels[id] || 0)) return;
    levels[id] = level;
    lines.push(`${name}: ${currency.format(spent)} / ${currency.format(limit)} (%${percent})`);
  });
  return {
    notifications: lines.length ? [{ title: "Kategori limiti", body: lines.join("\n"), tag: "limits" }] : [],
    limitAlerts: { month, levels }
  };
}

// Last month's report, sent once during the first week of a month.
function buildReportNotification(ledger, categories, savings, lastReport, today) {
  const month = monthOffset(today.slice(0, 7), -1);
  if (Number(today.slice(8)) > 7 || lastReport === month) return null;
  const report = buildMonthlyReport(ledger, categories, savings, month);
  if (report.isEmpty) return null;
  const lines = [
    `${report.cash ? "Eldeki nakit" : "Gelir"} ${currency.format(report.shownIncome)}, gider ${currency.format(report.expenses)}, ${report.shownLeft < 0 ? "açık" : "artan"} ${currency.format(Math.abs(report.shownLeft))}`
  ];
  if (report.previous.expenses > 0) {
    lines.push(`Toplam gider önceki aya göre ${describeChange(report.expenses, report.previous.expenses, currency.format)}.`);
  }
  report.categories.filter(row => row.id && row.previous > 0 && Math.abs(row.change) >= 1)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
    .slice(0, 2)
    .forEach(row => lines.push(`${row.name} ${describeChange(row.spent, row.previous, currency.format)}.`));
  if (report.saved > 0) lines.push(`Birikime ${currency.format(report.saved)} ekledin.`);
  return { title: `${longMonthLabel(month)} raporu`, body: lines.join("\n"), tag: "report", view: "reports" };
}

// "sentAlarms" holds the ids this device was already told about; each alarm is sent once.
function buildPriceAlarms(alarms, sentAlarms, market) {
  const known = new Set(Array.isArray(sentAlarms) ? sentAlarms : []);
  const reached = alarms.filter(alarm => !known.has(alarm.id) && isAlarmReached(alarm, market));
  const lines = reached.map(({ assetId, direction, target }) => {
    const name = SAVING_ASSETS.find(asset => asset.id === assetId)?.name || "Varlık";
    return `${name} ${currency.format(market.prices[assetId])} (hedef ${currency.format(target)}, ${direction === "below" ? "düştü" : "yükseldi"})`;
  });
  return {
    notifications: lines.length ? [{ title: "Fiyat alarmı", body: lines.join("\n"), tag: "alarms", view: "savings" }] : [],
    sentAlarms: alarms.map(alarm => alarm.id).filter(id => known.has(id) || reached.some(alarm => alarm.id === id))
  };
}

function buildMessage(token, { title, body, tag, view = "dashboard" }) {
  return {
    token,
    data: { title, body, tag, view },
    webpush: { headers: { TTL: "43200", Urgency: "high" } }
  };
}

async function loadCategories(db, workspaceUid) {
  const snapshot = await db.doc(`users/${workspaceUid}/settings/categories`).get();
  return snapshot.data()?.items || DEFAULT_CATEGORIES;
}

async function loadLedger(db, workspaceUid) {
  const read = async name => (await db.collection(`users/${workspaceUid}/${name}`).get()).docs
    .map(doc => ({ ...doc.data(), id: doc.id }));
  const [cards, cash, journal, transactions, recurringCosts, plannedCosts, monthlyCash] = await Promise.all([
    db.doc(`users/${workspaceUid}/settings/cards`).get(),
    db.doc(`users/${workspaceUid}/settings/cash`).get(),
    db.doc(`users/${workspaceUid}/settings/journal`).get(),
    ...["transactions", "recurringCosts", "plannedCosts", "monthlyCash"].map(read)
  ]);
  return {
    cards: cards.data()?.items || [],
    reminders: Object.values(journal.data()?.reminders || {}),
    expectedSpending: readExpectedSpending(cash.data(), cards.data()?.items || [], transactions),
    transactions,
    recurringCosts,
    plannedCosts,
    monthlyCashByMonth: Object.fromEntries(monthlyCash
      .filter(item => item.amount != null)
      .map(item => [item.id, Number(item.amount) || 0]))
  };
}

// The device document is written by the client, so its workspace must be checked here.
async function canReadWorkspace(db, userUid, workspaceUid) {
  if (typeof workspaceUid !== "string" || !/^[\w-]{1,128}$/.test(workspaceUid)) return false;
  if (userUid === workspaceUid) return true;
  return (await db.doc(`users/${workspaceUid}/members/${userUid}`).get()).exists;
}

// Returns the number of messages sent.
async function sendToDevice(messaging, device, notifications) {
  const { token } = device.data();
  if (typeof token !== "string" || !token) return 0;
  for (const notification of notifications) {
    try {
      await messaging.send(buildMessage(token, notification));
    } catch (error) {
      if (error.code !== "messaging/registration-token-not-registered") throw error;
      await device.ref.delete();
      return 0;
    }
  }
  return notifications.length;
}

async function notifyDevice(db, messaging, device, today) {
  const { workspaceUid, lastSentOn, limitAlerts, lastReport, ...preferences } = device.data();
  const userUid = device.ref.parent.parent.id;
  if (lastSentOn === today || !await canReadWorkspace(db, userUid, workspaceUid)) return 0;
  const ledger = await loadLedger(db, workspaceUid);
  const notifications = buildNotifications(ledger, preferences, today);
  const update = { lastSentOn: today };
  // Devices registered before limits existed have no "limits" preference; treat them as on.
  const categories = await loadCategories(db, workspaceUid);
  if (preferences.limits !== false) {
    const limits = buildLimitAlerts(ledger, categories, limitAlerts, today);
    notifications.push(...limits.notifications);
    update.limitAlerts = limits.limitAlerts;
  }
  if (preferences.report !== false) {
    const savings = (await db.collection(`users/${workspaceUid}/savings`).get()).docs.map(doc => doc.data());
    const report = buildReportNotification(ledger, categories, savings, lastReport, today);
    if (report) {
      notifications.push(report);
      update.lastReport = monthOffset(today.slice(0, 7), -1);
    }
  }
  const sent = await sendToDevice(messaging, device, notifications);
  if (sent) await device.ref.update(update);
  return sent;
}

async function forEachDevice(db, send) {
  const devices = await db.collectionGroup("notificationDevices").get();
  const result = { sent: 0, failed: 0 };
  for (const device of devices.docs) {
    try {
      result.sent += await send(device);
    } catch (error) {
      // One broken record must not stop the other devices. Logs are public, so print only the code.
      result.failed += 1;
      console.error(`Device failed: ${error?.code ?? "unknown error"}`);
    }
  }
  return result;
}

// Runs several times a day, independently of the once-a-day reminders.
function sendPriceAlarms(db, messaging, market) {
  return forEachDevice(db, async device => {
    const { workspaceUid, sentAlarms, alarms } = device.data();
    if (alarms === false || !await canReadWorkspace(db, device.ref.parent.parent.id, workspaceUid)) return 0;
    const snapshot = await db.doc(`users/${workspaceUid}/settings/priceAlarms`).get();
    const result = buildPriceAlarms(snapshot.data()?.items || [], sentAlarms, market);
    const sent = await sendToDevice(messaging, device, result.notifications);
    if (sent) await device.ref.update({ sentAlarms: result.sentAlarms });
    return sent;
  });
}

function notifyAllDevices(db, messaging, today) {
  return forEachDevice(db, device => notifyDevice(db, messaging, device, today));
}

function sendTestToAllDevices(db, messaging) {
  return forEachDevice(db, device => sendToDevice(messaging, device, [{
    title: "HesapKitap bildirimleri çalışıyor",
    body: "Ödeme ve gelir günlerini buradan hatırlatacağım.",
    tag: "test"
  }]));
}

module.exports = {
  buildLimitAlerts,
  buildNotifications,
  buildPriceAlarms,
  buildReportNotification,
  loadLedger,
  notifyAllDevices,
  sendPriceAlarms,
  sendTestToAllDevices,
  todayInIstanbul
};
