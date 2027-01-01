const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { setGlobalOptions } = require("firebase-functions/v2");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { buildMessage, notifyAllDevices, todayInIstanbul } = require("./notifications");

initializeApp();
// A low instance limit keeps an unexpected burst of calls from creating costs.
setGlobalOptions({ region: "europe-west1", maxInstances: 2 });

exports.sendDailyNotifications = onSchedule({
  schedule: "0 9 * * *",
  timeZone: "Europe/Istanbul",
  timeoutSeconds: 300
}, () => notifyAllDevices(getFirestore(), getMessaging(), todayInIstanbul()));

exports.sendTestNotification = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Giriş yapmalısın.");
  const deviceId = request.data?.deviceId;
  if (typeof deviceId !== "string" || !/^[\w-]{1,64}$/.test(deviceId)) {
    throw new HttpsError("invalid-argument", "Cihaz bilgisi geçersiz.");
  }
  const device = await getFirestore()
    .doc(`users/${request.auth.uid}/notificationDevices/${deviceId}`)
    .get();
  if (!device.exists) throw new HttpsError("not-found", "Bu cihazda bildirimler açık değil.");
  await getMessaging().send(buildMessage(device.data().token, {
    title: "HesapKitap bildirimleri çalışıyor",
    body: "Ödeme ve gelir günlerini buradan hatırlatacağım.",
    tag: "test"
  }));
});
