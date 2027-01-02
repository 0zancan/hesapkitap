const assert = require("node:assert/strict");
const test = require("node:test");
const {
  annualReturn, assetStats, calculateHoldings, compareWithTargets, monthlyFlows, parseMarketPrices, priceOnDay,
  projectSavings, purchasePlaces, savingStreak, simulateSale, todayChange, valueHoldings, yearlySavings
} = require("../portfolio");

let nextId = 0;
const trade = (side, date, quantity, unitPrice, extra = {}) =>
  ({ id: `r${nextId += 1}`, side, date, quantity, unitPrice, assetId: "usd", ...extra });
const buy = (...rest) => trade("buy", ...rest);
const sell = (...rest) => trade("sell", ...rest);

test("the feed's selling price and daily change are kept beside the buying price", () => {
  const market = parseMarketPrices({
    meta: { updated_at: "2027-03-10 11:30:00" },
    data: { USD: { buying: 50, selling: 50.5, change: -1 }, EUR: { buying: 55, selling: 0 }, GBP: { buying: null, selling: 9 } }
  });
  assert.deepEqual(market.prices, { usd: 50, eur: 55 });
  assert.deepEqual(market.details, { usd: { selling: 50.5, change: -1 }, eur: {} });
});

test("today's change leaves out what was bought today", () => {
  const records = [buy("2027-03-01", 10, 80), buy("2027-03-10", 5, 109)];
  const market = { updatedAt: "2027-03-10 11:30:00", prices: { usd: 110 }, details: { usd: { change: 10 } } };
  const { rows } = valueHoldings(calculateHoldings(records).holdings, {}, market);
  const change = todayChange(records, rows, market, "2027-03-10");
  assert.equal(change.amount.toFixed(6), "100.000000");
  assert.equal(change.percent.toFixed(6), "10.000000");
  assert.equal(todayChange(records, rows, market, "2027-03-11"), null);
  assert.equal(todayChange(records.slice(1), rows, market, "2027-03-10"), null);
});

test("yearly return", () => {
  assert.equal(annualReturn([buy("2026-03-10", 1, 100)], 150, "2027-03-10").toFixed(3), "50.000");
  // Half the money was in for half the time; a sale counts as money received.
  const mixed = annualReturn([buy("2025-03-10", 1, 100), sell("2026-03-10", 1, 120)], 0, "2027-03-10");
  assert.equal(mixed.toFixed(3), "20.000");
  assert.equal(annualReturn([buy("2027-01-10", 1, 100)], 150, "2027-03-10"), null);
  assert.ok(annualReturn([buy("2026-03-10", 1, 100)], 80, "2027-03-10") < -19.9);
});

test("monthly, yearly, and per place totals", () => {
  const records = [
    buy("2026-12-01", 1, 100, { fee: 5, place: "Banka" }), buy("2027-02-01", 2, 100, { place: "Kuyumcu" }),
    sell("2027-03-01", 1, 150, { fee: 10 })
  ];
  assert.deepEqual(monthlyFlows(records, "2027-03-10", 2), [
    { month: "2027-02", bought: 200, sold: 0 }, { month: "2027-03", bought: 0, sold: 140 }
  ]);
  const { saleProfits } = calculateHoldings(records);
  const [latest, earlier] = yearlySavings(records, saleProfits);
  assert.deepEqual([latest.year, latest.bought, latest.sold, latest.realized.toFixed(2)], ["2027", 200, 140, "38.33"]);
  assert.deepEqual(earlier, { year: "2026", bought: 105, sold: 0, realized: 0 });
  assert.deepEqual(purchasePlaces(records).map(place => [place.name, place.total, place.fees]), [["Kuyumcu", 200, 0], ["Banka", 105, 5]]);
});

test("the streak survives a month that has just begun", () => {
  const records = ["2026-11-02", "2027-01-05", "2027-02-20"].map(date => buy(date, 1, 1));
  assert.equal(savingStreak(records, "2027-03-02"), 2);
  assert.equal(savingStreak([...records, buy("2027-03-01", 1, 1)], "2027-03-02"), 3);
  assert.equal(savingStreak(records, "2027-04-02"), 0);
});

test("one asset's history", () => {
  const records = [buy("2026-01-01", 1, 30), sell("2026-02-01", 1, 31), buy("2026-06-01", 2, 40), buy("2026-07-01", 1, 45)];
  const days = { "2027-01-05": { usd: 52 }, "2027-01-11": { usd: 50 }, "2027-01-12": { eur: 1 }, "2025-01-01": { usd: 1 } };
  const stats = assetStats(records, days, "usd", "2027-03-10");
  assert.equal(stats.heldSince, "2026-06-01");
  assert.deepEqual([stats.lowestPaid, stats.highestPaid], [30, 45]);
  assert.deepEqual([stats.low.price, stats.high.price, stats.prices.length], [50, 52, 2]);
});

test("simulations", () => {
  assert.deepEqual(simulateSale({ quantity: 10, cost: 1000 }, 5, 120), { proceeds: 600, profit: 100 });
  assert.deepEqual(
    compareWithTargets([{ name: "A", value: 750 }, { name: "B", value: 250 }, { name: "C", value: 0 }], { A: 50, B: 50 })
      .map(group => [group.name, group.share, group.difference]),
    [["A", 75, 250], ["B", 25, -250]]
  );
  assert.equal(projectSavings(1000, 100, 0, 1), 2200);
  assert.equal(projectSavings(1000, 0, 10, 2).toFixed(2), "1210.00");
  const market = { updatedAt: "2027-03-10 11:30:00", prices: { usd: 50 } };
  assert.equal(priceOnDay("usd", "2027-03-10", "2027-03-10", market, {}), 50);
  assert.equal(priceOnDay("usd", "2027-03-01", "2027-03-10", market, { "2027-03-01": { usd: 48 } }), 48);
  assert.equal(priceOnDay("usd", "2027-03-02", "2027-03-10", market, {}), null);
});
