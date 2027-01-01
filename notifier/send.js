// Run by .github/workflows/notifications.yml. The repository is public and so are its workflow
// logs: never print error messages, user ids, tokens, or financial data.
const { cert, initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { notifyAllDevices, sendTestToAllDevices, todayInIstanbul } = require("./notifications");

async function main() {
  const key = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!key) {
    console.log("::warning::The FIREBASE_SERVICE_ACCOUNT secret is not set; nothing was sent.");
    return;
  }
  let serviceAccount;
  try {
    serviceAccount = JSON.parse(key);
    initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
  } catch {
    throw Object.assign(new Error(), { code: "invalid FIREBASE_SERVICE_ACCOUNT secret" });
  }
  const result = process.env.SEND_TEST === "true"
    ? await sendTestToAllDevices(getFirestore(), getMessaging())
    : await notifyAllDevices(getFirestore(), getMessaging(), todayInIstanbul());
  console.log(`Notifications sent: ${result.sent}. Failed devices: ${result.failed}.`);
  // A failed run makes GitHub email the repository owner.
  if (result.failed) process.exitCode = 1;
}

main().catch(error => {
  console.error(`::error::Notifications could not be sent (${error?.code ?? "unknown error"}).`);
  process.exitCode = 1;
});
