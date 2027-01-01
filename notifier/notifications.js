const {
  calculateLedgerForecast,
  daysUntil,
  findOverdueExpenses,
  findUpcomingItems
} = require("./finance");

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
  const upcoming = findUpcomingItems(ledger, today);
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

  const isMonday = new Date(today).getUTCDay() === 1;
  if (preferences.weekly && isMonday) {
    const late = [
      ...findOverdueExpenses(ledger, today),
      ...upcoming.filter(item => !item.isIncome && item.dueDate && daysUntil(item.dueDate, today) < 0)
    ];
    const negative = calculateLedgerForecast(ledger, today.slice(0, 7), today).find(month => month.net < 0);
    const lines = [];
    if (late.length) lines.push(`${late.length} geciken ödeme: ${total(late)}`);
    if (negative) {
      const month = new Intl.DateTimeFormat("tr-TR", { month: "long", year: "numeric", timeZone: "UTC" })
        .format(new Date(`${negative.month}-01`));
      lines.push(`Bu gidişle ${month} sonunda bakiyen ${currency.format(negative.net)} olacak.`);
    }
    if (lines.length) notifications.push({ title: "Haftalık özet", body: lines.join("\n"), tag: "weekly" });
  }
  return notifications;
}

function buildMessage(token, { title, body, tag }) {
  return {
    token,
    data: { title, body, tag, view: "dashboard" },
    webpush: { headers: { TTL: "43200", Urgency: "high" } }
  };
}

async function loadLedger(db, workspaceUid) {
  const read = async name => (await db.collection(`users/${workspaceUid}/${name}`).get()).docs
    .map(doc => ({ ...doc.data(), id: doc.id }));
  const [transactions, recurringCosts, plannedCosts, monthlyCash] = await Promise.all(
    ["transactions", "recurringCosts", "plannedCosts", "monthlyCash"].map(read)
  );
  return {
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
  const { workspaceUid, lastSentOn, ...preferences } = device.data();
  const userUid = device.ref.parent.parent.id;
  if (lastSentOn === today || !await canReadWorkspace(db, userUid, workspaceUid)) return 0;
  const notifications = buildNotifications(await loadLedger(db, workspaceUid), preferences, today);
  const sent = await sendToDevice(messaging, device, notifications);
  if (sent) await device.ref.update({ lastSentOn: today });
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

module.exports = { buildNotifications, notifyAllDevices, sendTestToAllDevices, todayInIstanbul };
