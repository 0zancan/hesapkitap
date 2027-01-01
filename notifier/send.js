// Run by .github/workflows/notifications.yml.
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { run } = require("./firebase");
const { recordDailyHistory } = require("./history");
const { notifyAllDevices, sendTestToAllDevices, todayInIstanbul } = require("./notifications");

run(async () => {
  const result = process.env.SEND_TEST === "true"
    ? await sendTestToAllDevices(getFirestore(), getMessaging())
    : await notifyAllDevices(getFirestore(), getMessaging(), todayInIstanbul());
  console.log(`Notifications sent: ${result.sent}. Failed devices: ${result.failed}.`);
  if (process.env.SEND_TEST !== "true") await recordDailyHistory(getFirestore(), todayInIstanbul());
  // A failed run makes GitHub email the repository owner.
  if (result.failed) process.exitCode = 1;
});
