const assert = require("node:assert/strict");
const test = require("node:test");
const { monthlyPurchases, portfolioHistory, portfolioOn, pricesToRecord, profitSince } = require("../portfolio");
const { loadMarket } = require("../history");
const { buildPriceAlarms } = require("../notifications");

const buy = (date, quantity, unitPrice, assetId = "usd") => ({ id: date + assetId, side: "buy", date, quantity, unitPrice, assetId });
const sell = (date, quantity, unitPrice) => ({ ...buy(date, quantity, unitPrice), id: `s${date}`, side: "sell" });
const records = [buy("2027-01-01", 100, 50), buy("2027-01-10", 100, 54), sell("2027-01-12", 50, 60)];
const days = { "2027-01-05": { usd: 52 }, "2027-01-11": { usd: 55 } };

test("a past value uses the latest price known on that date", () => {
  const value = date => portfolioOn(records, days, date).value;
  assert.equal(value("2026-12-31"), 0);
  assert.equal(value("2027-01-04"), 5000);
  assert.equal(value("2027-01-09"), 5200);
  assert.equal(value("2027-01-10"), 10800);
  assert.equal(value("2027-01-11"), 11000);
  assert.equal(value("2027-01-12"), 9000);
});

test("history starts at the first day, ends with the live value, and stays small", () => {
  const live = { value: 1, cost: 2, realized: 3 };
  const short = portfolioHistory(records, days, "2027-01-10", "2027-01-12", live);
  assert.deepEqual(short.map(point => point.date), ["2027-01-10", "2027-01-11", "2027-01-12"]);
  assert.equal(short.at(-1).value, 1);
  const long = portfolioHistory(records, days, "2022-01-01", "2027-01-12", live);
  assert.ok(long.length <= 152);
  assert.equal(long[0].date, "2022-01-01");
  assert.equal(portfolioHistory(records, days, "2027-01-12", "2027-01-12", live).length, 1);
});

test("price effect ignores new purchases and needs stored prices", () => {
  const two = records.slice(0, 2);
  const live = { value: 200 * 55, cost: 10400, realized: 0 };
  assert.equal(profitSince(two, days, "2027-01-05", live), 400);
  assert.equal(profitSince(two, days, "2027-01-04", live), null);
  assert.equal(profitSince(two, {}, "2027-01-05", live), null);
});

test("monthly purchases cover the last twelve months", () => {
  const months = monthlyPurchases([...records, buy("2026-02-03", 1, 10), buy("2026-01-31", 1, 99)], "2027-01-12");
  assert.equal(months.length, 12);
  assert.deepEqual([months[0], months[11]], [{ month: "2026-02", total: 10 }, { month: "2027-01", total: 10400 }]);
});

test("own prices replace market prices and an old feed is not recorded", () => {
  const market = { updatedAt: "2027-01-12 09:00", prices: { usd: 61, eur: 70 } };
  assert.deepEqual(pricesToRecord(records, {}, market, "2027-01-12"), { usd: 61, eur: 70 });
  const own = { usd: { price: 59, date: "2027-01-12", manual: true } };
  assert.deepEqual(pricesToRecord(records, own, market, "2027-01-12"), { usd: 59, eur: 70 });
  assert.deepEqual(pricesToRecord(records, {}, market, "2027-01-13"), {});
});

test("an unreachable or old feed is not used", async () => {
  let calls = 0;
  assert.equal(await loadMarket("2027-01-12", async () => { calls += 1; throw new Error("down"); }), null);
  assert.equal(calls, 2);
  const market = { updatedAt: "2027-01-12 09:00", prices: {} };
  assert.equal(await loadMarket("2027-01-12", async () => market), market);
  assert.equal(await loadMarket("2027-01-13", async () => market), null);
});

test("a price alarm is sent once, in its own direction", () => {
  const market = { updatedAt: "2027-01-12 09:00", prices: { "gram-altin": 6500, usd: 50 } };
  const alarms = [
    { id: "a", assetId: "gram-altin", direction: "above", target: 6500 },
    { id: "b", assetId: "gram-altin", direction: "above", target: 7000 },
    { id: "c", assetId: "usd", direction: "below", target: 51 },
    { id: "d", assetId: "eur", direction: "below", target: 51 }
  ];
  const first = buildPriceAlarms(alarms, undefined, market);
  assert.equal(first.notifications[0].body, "Gram altın ₺6.500 (hedef ₺6.500, yükseldi)\nDolar ₺50 (hedef ₺51, düştü)");
  assert.deepEqual(first.sentAlarms, ["a", "c"]);
  assert.deepEqual(buildPriceAlarms(alarms, first.sentAlarms, market).notifications, []);
  assert.deepEqual(buildPriceAlarms(alarms.slice(1), first.sentAlarms, market).sentAlarms, ["c"]);
});
