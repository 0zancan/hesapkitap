// Savings calculations shared by the site (loaded as a plain script) and the daily
// GitHub Actions run (required by Node). Keep this file free of DOM and Firebase calls.

const SAVING_ASSETS = [
  { id: "gram-altin", name: "Gram altın", unit: "gr", group: "Altın ve gümüş", symbol: "GRA" },
  { id: "altin-22", name: "22 ayar altın (bilezik)", unit: "gr", group: "Altın ve gümüş", symbol: "YIA" },
  { id: "ceyrek-altin", name: "Çeyrek altın", unit: "adet", group: "Altın ve gümüş", symbol: "CEYREKALTIN" },
  { id: "yarim-altin", name: "Yarım altın", unit: "adet", group: "Altın ve gümüş", symbol: "YARIMALTIN" },
  { id: "tam-altin", name: "Tam altın", unit: "adet", group: "Altın ve gümüş", symbol: "TAMALTIN" },
  { id: "ata-altin", name: "Cumhuriyet / Ata altını", unit: "adet", group: "Altın ve gümüş", symbol: "ATAALTIN" },
  { id: "gumus", name: "Gümüş", unit: "gr", group: "Altın ve gümüş", symbol: "GUMUS" },
  { id: "usd", name: "Dolar", unit: "USD", group: "Döviz", symbol: "USD" },
  { id: "eur", name: "Euro", unit: "EUR", group: "Döviz", symbol: "EUR" },
  { id: "gbp", name: "Sterlin", unit: "GBP", group: "Döviz", symbol: "GBP" }
];

// Public price feed; only prices are requested and no user data is sent.
const MARKET_PRICES_URL = "https://finans.truncgil.com/api/v1/rates";
// Keeps the buying price: what the owner would receive when selling today.
function parseMarketPrices(response) {
  const updatedAt = response?.meta?.updated_at;
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(updatedAt || "")) throw new Error("Unexpected price response");
  const prices = {};
  SAVING_ASSETS.forEach(asset => {
    const price = Number(response.data?.[asset.symbol]?.buying);
    if (Number.isFinite(price) && price > 0) prices[asset.id] = price;
  });
  if (!Object.keys(prices).length) throw new Error("No usable prices in the response");
  return { updatedAt, prices };
}

async function fetchMarketPrices() {
  const response = await fetch(MARKET_PRICES_URL, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Price request failed: ${response.status}`);
  return parseMarketPrices(await response.json());
}

// Alarms are { id, assetId, direction: "above" | "below", target }.
function isAlarmReached(alarm, market) {
  const price = market?.prices[alarm.assetId];
  if (!(price > 0) || !(alarm.target > 0)) return false;
  return alarm.direction === "below" ? price <= alarm.target : price >= alarm.target;
}

// Weighted average cost. Purchase fees raise the cost; sale fees lower the proceeds.
// Purchases count before sales made on the same day.
function calculateHoldings(records) {
  const holdings = new Map();
  const saleProfits = new Map();
  let oversold = null;
  [...records]
    .sort((a, b) => a.date.localeCompare(b.date) || (a.side === "sell") - (b.side === "sell"))
    .forEach(record => {
      const holding = holdings.get(record.assetId)
        || { assetId: record.assetId, quantity: 0, cost: 0, realized: 0, lastPrice: 0, lastDate: "" };
      holdings.set(record.assetId, holding);
      const quantity = Number(record.quantity) || 0;
      const total = quantity * (Number(record.unitPrice) || 0);
      const fee = Number(record.fee) || 0;
      holding.lastPrice = Number(record.unitPrice) || 0;
      holding.lastDate = record.date;
      if (record.side !== "sell") {
        holding.quantity += quantity;
        holding.cost += total + fee;
        return;
      }
      if (quantity > holding.quantity + 1e-9) {
        oversold ||= record;
        return;
      }
      const soldCost = holding.cost * (quantity / holding.quantity);
      const profit = total - fee - soldCost;
      saleProfits.set(record.id, profit);
      holding.realized += profit;
      holding.quantity -= quantity;
      holding.cost -= soldCost;
      if (holding.quantity < 1e-9) {
        holding.quantity = 0;
        holding.cost = 0;
      }
    });
  return { holdings: [...holdings.values()], saleProfits, oversold };
}

// Order: the user's own price, the market price, an older entered price, the last trade.
// A price older than the last trade is not used.
function valueHoldings(holdings, prices, market) {
  const marketDate = market?.updatedAt.slice(0, 10);
  const rows = holdings.map(holding => {
    const entered = prices?.[holding.assetId]?.date >= holding.lastDate ? prices[holding.assetId] : null;
    const marketPrice = marketDate >= holding.lastDate ? market.prices[holding.assetId] : null;
    const source = entered && (entered.manual || !marketPrice) ? "entered" : marketPrice ? "market" : "trade";
    const price = source === "entered" ? Number(entered.price) : source === "market" ? marketPrice : holding.lastPrice;
    const value = holding.quantity * price;
    return {
      ...holding,
      price,
      priceDate: source === "entered" ? entered.date : source === "market" ? marketDate : holding.lastDate,
      source,
      value,
      profit: value - holding.cost
    };
  });
  const sum = key => rows.reduce((total, row) => total + row[key], 0);
  return { rows, value: sum("value"), cost: sum("cost"), profit: sum("profit"), realized: sum("realized") };
}

// Daily prices are stored per asset rather than as a portfolio total, so the history
// stays correct when a purchase or sale is added, edited, or deleted later.
// One document per year keeps each document small.
const HISTORY_START_YEAR = 2027;

function priceHistoryId(year) {
  return `savingPrices-${year}`;
}

// Market prices of the day, replaced by the owner's own price where one is in use.
function pricesToRecord(records, prices, market, today) {
  const day = market?.updatedAt.slice(0, 10) === today ? { ...market.prices } : {};
  valueHoldings(calculateHoldings(records).holdings, prices, market).rows
    .filter(row => row.quantity > 0 && row.source === "entered")
    .forEach(row => { day[row.assetId] = row.price; });
  return day;
}

function shiftDate(date, days) {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

// Uses the latest price known on that date: a stored daily price or the last trade.
function portfolioOn(records, priceDays, date) {
  const days = Object.keys(priceDays).filter(day => day <= date).sort().reverse();
  const { holdings } = calculateHoldings(records.filter(record => record.date <= date));
  return holdings.reduce((total, holding) => {
    const day = holding.quantity > 0
      && days.find(item => item >= holding.lastDate && priceDays[item][holding.assetId] > 0);
    const price = day ? priceDays[day][holding.assetId] : holding.lastPrice;
    total.value += holding.quantity * price;
    total.cost += holding.cost;
    total.realized += holding.realized;
    return total;
  }, { date, value: 0, cost: 0, realized: 0 });
}

// Evenly spaced points from start to today. Today uses the live portfolio.
function portfolioHistory(records, priceDays, start, today, live, maxPoints = 150) {
  const length = Math.round((Date.parse(today) - Date.parse(start)) / 86400000);
  const step = Math.max(1, Math.ceil(length / maxPoints));
  const dates = [];
  for (let offset = length; offset > 0; offset -= step) dates.unshift(shiftDate(today, -offset));
  const ordered = [...new Set([start, ...dates])].filter(date => date < today).sort();
  return [
    ...ordered.map(date => portfolioOn(records, priceDays, date)),
    { date: today, value: live.value, cost: live.cost, realized: live.realized }
  ];
}

// Gain or loss caused by prices since a date; money added or withdrawn does not count.
function profitSince(records, priceDays, date, live) {
  const firstDay = Object.keys(priceDays).sort()[0];
  if (!firstDay || date < firstDay) return null;
  const then = portfolioOn(records, priceDays, date);
  return (live.value - live.cost + live.realized) - (then.value - then.cost + then.realized);
}

function monthlyPurchases(records, today, months = 12) {
  const [year, month] = today.split("-").map(Number);
  return Array.from({ length: months }, (_, index) => {
    const key = new Date(Date.UTC(year, month - months + index, 1)).toISOString().slice(0, 7);
    const total = records
      .filter(record => record.side !== "sell" && record.date.startsWith(key))
      .reduce((sum, record) => sum + record.quantity * record.unitPrice + (Number(record.fee) || 0), 0);
    return { month: key, total };
  });
}

if (typeof module !== "undefined") {
  module.exports = {
    SAVING_ASSETS,
    fetchMarketPrices,
    parseMarketPrices,
    isAlarmReached,
    calculateHoldings,
    valueHoldings,
    priceHistoryId,
    pricesToRecord,
    portfolioOn,
    portfolioHistory,
    profitSince,
    monthlyPurchases
  };
}
