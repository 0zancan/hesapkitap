// Shared by the scripts that GitHub Actions runs. The repository is public and so are its
// workflow logs: never print error messages, user ids, tokens, or financial data.
const { cert, initializeApp } = require("firebase-admin/app");

function connect() {
  const key = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!key) return false;
  try {
    const serviceAccount = JSON.parse(key);
    initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
  } catch {
    throw Object.assign(new Error(), { code: "invalid FIREBASE_SERVICE_ACCOUNT secret" });
  }
  return true;
}

async function run(task) {
  try {
    if (connect()) await task();
    else console.log("::warning::The FIREBASE_SERVICE_ACCOUNT secret is not set; nothing was done.");
  } catch (error) {
    console.error(`::error::Failed (${error?.code ?? "unknown error"}).`);
    process.exitCode = 1;
  }
}

module.exports = { run };
