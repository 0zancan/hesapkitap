// Run by .github/workflows/notifications.yml.
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { run } = require("./firebase");
const { loadMarket, recordDailyHistory } = require("./history");
const { notifyAllDevices, sendPriceAlarms, sendTestToAllDevices, todayInIstanbul } = require("./notifications");

run(async () => {
  const db = getFirestore();
  const messaging = getMessaging();
  const today = todayInIstanbul();
  const results = [];
  if (process.env.SEND_TEST === "true") {
    results.push(await sendTestToAllDevices(db, messaging));
  } else {
    results.push(await notifyAllDevices(db, messaging, today));
    const market = await loadMarket(today);
    if (market) {
      results.push(await sendPriceAlarms(db, messaging, market));
      await recordDailyHistory(db, today, market);
    }
  }
  const total = key => results.reduce((sum, result) => sum + result[key], 0);
  console.log(`Notifications sent: ${total("sent")}. Failed devices: ${total("failed")}.`);
  // A failed run makes GitHub email the repository owner.
  if (total("failed")) process.exitCode = 1;
});
