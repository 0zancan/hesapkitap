// Stores the day's prices and net worth of every workspace for the charts.
const { calculateNetWorth, netWorthHistoryId } = require("./finance");
const { loadLedger } = require("./notifications");
const { calculateHoldings, fetchMarketPrices, priceHistoryId, pricesToRecord, valueHoldings } = require("./portfolio");

async function recordDay(workspace, documentId, today, day) {
  if (!Object.keys(day).length) return;
  await workspace.collection("settings").doc(documentId(today.slice(0, 4)))
    .set({ days: { [today]: day } }, { merge: true });
}

// Returns null when the feed is unreachable. That is not a failure: the app fills in the day
// when it is opened, and alarms are checked again in the next run.
async function loadMarket(today, fetchPrices = fetchMarketPrices) {
  const market = await fetchPrices().catch(() => fetchPrices()).catch(() => null);
  if (market?.updatedAt.slice(0, 10) === today) return market;
  console.log("::warning::Current market prices are not available.");
  return null;
}

async function recordDailyHistory(db, today, market) {
  const groups = await Promise.all(["savings", "monthlyCash", "transactions", "recurringCosts"]
    .map(name => db.collectionGroup(name).select().get()));
  const workspaces = new Map(groups.flatMap(group => group.docs)
    .map(doc => doc.ref.parent.parent)
    .map(workspace => [workspace.path, workspace]));
  for (const workspace of workspaces.values()) {
    const [savings, settings, ledger] = await Promise.all([
      workspace.collection("savings").get(),
      workspace.collection("settings").doc("savings").get(),
      loadLedger(db, workspace.id)
    ]);
    const records = savings.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const prices = settings.data()?.prices;
    if (records.length) await recordDay(workspace, priceHistoryId, today, pricesToRecord(records, prices, market, today));
    const { value } = valueHoldings(calculateHoldings(records).holdings, prices, market);
    const { cash, debt } = calculateNetWorth(ledger, value, today);
    if (cash != null || value || debt) await recordDay(workspace, netWorthHistoryId, today, { cash, savings: value, debt });
  }
  console.log(`Daily history recorded for ${workspaces.size} workspace(s).`);
  return workspaces.size;
}

module.exports = { loadMarket, recordDailyHistory };
