// Stores the day's prices for the savings charts of every workspace that has savings.
const { fetchMarketPrices, priceHistoryId, pricesToRecord } = require("./portfolio");

async function recordDailyPrices(db, today, fetchPrices = fetchMarketPrices) {
  const market = await fetchPrices().catch(() => fetchPrices()).catch(() => null);
  // The app fills in the day when it is opened, so an unreachable feed is not a failure.
  if (!market) {
    console.log("::warning::Market prices could not be fetched.");
    return 0;
  }
  const workspaces = new Map();
  (await db.collectionGroup("savings").get()).docs.forEach(doc => {
    const workspace = doc.ref.parent.parent;
    if (!workspaces.has(workspace.path)) workspaces.set(workspace.path, { workspace, records: [] });
    workspaces.get(workspace.path).records.push({ id: doc.id, ...doc.data() });
  });
  let recorded = 0;
  for (const { workspace, records } of workspaces.values()) {
    const settings = (await workspace.collection("settings").doc("savings").get()).data();
    const day = pricesToRecord(records, settings?.prices, market, today);
    if (!Object.keys(day).length) continue;
    await workspace.collection("settings").doc(priceHistoryId(today.slice(0, 4)))
      .set({ days: { [today]: day } }, { merge: true });
    recorded += 1;
  }
  console.log(`Daily prices recorded for ${recorded} workspace(s).`);
  return recorded;
}

module.exports = { recordDailyPrices };
