// Run by .github/workflows/firestore-rules.yml. Firebase rejects rules that do not compile,
// and the published rules then stay as they were.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { getSecurityRules } = require("firebase-admin/security-rules");
const { run } = require("./firebase");

run(async () => {
  const source = readFileSync(join(__dirname, "../firestore.rules"), "utf8");
  await getSecurityRules().releaseFirestoreRulesetFromSource(source);
  const published = await getSecurityRules().getFirestoreRuleset();
  if (published.source[0]?.content !== source) {
    throw Object.assign(new Error(), { code: "published rules differ from firestore.rules" });
  }
  console.log("Firestore rules published and verified.");
});
