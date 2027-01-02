// Savings calculations shared by the site (loaded as a plain script) and the daily
// GitHub Actions run (required by Node). Keep this file free of DOM and Firebase calls.

const SAVING_ASSETS = [
  { id: "gram-altin", name: "Gram altın", unit: "gr", group: "Altın ve madenler", symbol: "GRA" },
  { id: "altin-22", name: "22 ayar altın (bilezik)", unit: "gr", group: "Altın ve madenler", symbol: "YIA" },
  { id: "altin-18", name: "18 ayar altın", unit: "gr", group: "Altın ve madenler", symbol: "18AYARALTIN" },
  { id: "altin-14", name: "14 ayar altın", unit: "gr", group: "Altın ve madenler", symbol: "14AYARALTIN" },
  { id: "has-altin", name: "Has altın", unit: "gr", group: "Altın ve madenler", symbol: "HAS" },
  { id: "ceyrek-altin", name: "Çeyrek altın", unit: "adet", group: "Altın ve madenler", symbol: "CEYREKALTIN" },
  { id: "yarim-altin", name: "Yarım altın", unit: "adet", group: "Altın ve madenler", symbol: "YARIMALTIN" },
  { id: "tam-altin", name: "Tam altın", unit: "adet", group: "Altın ve madenler", symbol: "TAMALTIN" },
  { id: "ata-altin", name: "Cumhuriyet / Ata altını", unit: "adet", group: "Altın ve madenler", symbol: "ATAALTIN" },
  { id: "resat-altin", name: "Reşat altını", unit: "adet", group: "Altın ve madenler", symbol: "RESATALTIN" },
  { id: "gremse-altin", name: "Gremse (2,5'luk) altın", unit: "adet", group: "Altın ve madenler", symbol: "GREMSEALTIN" },
  { id: "besli-altin", name: "Beşi bir yerde", unit: "adet", group: "Altın ve madenler", symbol: "BESLIALTIN" },
  { id: "gumus", name: "Gümüş", unit: "gr", group: "Altın ve madenler", symbol: "GUMUS" },
  { id: "platin", name: "Platin", unit: "gr", group: "Altın ve madenler", symbol: "GPL" },
  { id: "paladyum", name: "Paladyum", unit: "gr", group: "Altın ve madenler", symbol: "PAL" },
  { id: "usd", name: "Dolar", unit: "USD", group: "Döviz", symbol: "USD" },
  { id: "eur", name: "Euro", unit: "EUR", group: "Döviz", symbol: "EUR" },
  { id: "gbp", name: "Sterlin", unit: "GBP", group: "Döviz", symbol: "GBP" },
  { id: "chf", name: "İsviçre frangı", unit: "CHF", group: "Döviz", symbol: "CHF" },
  { id: "sar", name: "Suudi riyali", unit: "SAR", group: "Döviz", symbol: "SAR" },
  { id: "aed", name: "BAE dirhemi", unit: "AED", group: "Döviz", symbol: "AED" },
  { id: "kwd", name: "Kuveyt dinarı", unit: "KWD", group: "Döviz", symbol: "KWD" },
  { id: "cad", name: "Kanada doları", unit: "CAD", group: "Döviz", symbol: "CAD" },
  { id: "aud", name: "Avustralya doları", unit: "AUD", group: "Döviz", symbol: "AUD" },
  { id: "sek", name: "İsveç kronu", unit: "SEK", group: "Döviz", symbol: "SEK" },
  { id: "nok", name: "Norveç kronu", unit: "NOK", group: "Döviz", symbol: "NOK" },
  { id: "dkk", name: "Danimarka kronu", unit: "DKK", group: "Döviz", symbol: "DKK" }
];

// Public price feed; only prices are requested and no user data is sent.
const MARKET_PRICES_URL = "https://finans.truncgil.com/api/v1/rates";
// "prices" keeps the buying price: what the owner would receive when selling today.
// "details" has the price the owner would pay and the change since yesterday in percent.
function parseMarketPrices(response) {
  const updatedAt = response?.meta?.updated_at;
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(updatedAt || "")) throw new Error("Unexpected price response");
  const prices = {};
  const details = {};
  SAVING_ASSETS.forEach(asset => {
    const quote = response.data?.[asset.symbol];
    const price = Number(quote?.buying);
    if (!(Number.isFinite(price) && price > 0)) return;
    prices[asset.id] = price;
    const selling = Number(quote.selling);
    const change = quote.change == null ? NaN : Number(quote.change);
    details[asset.id] = {
      ...(Number.isFinite(selling) && selling >= price ? { selling } : {}),
      ...(Number.isFinite(change) && change > -100 ? { change } : {})
    };
  });
  if (!Object.keys(prices).length) throw new Error("No usable prices in the response");
  return { updatedAt, prices, details };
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

// Gain or loss since yesterday from the feed's daily change. What was bought today does not count.
// Null when no holding has one.
function todayChange(records, rows, market, today) {
  if (market?.updatedAt.slice(0, 10) !== today) return null;
  const before = new Map(calculateHoldings(records.filter(record => record.date < today)).holdings
    .map(holding => [holding.assetId, holding.quantity]));
  let amount = 0;
  let base = 0;
  rows.forEach(row => {
    const change = market.details?.[row.assetId]?.change;
    const quantity = Math.min(row.quantity, before.get(row.assetId) || 0);
    if (row.source !== "market" || change == null || !(quantity > 0)) return;
    const yesterday = row.price / (1 + change / 100);
    amount += quantity * (row.price - yesterday);
    base += quantity * yesterday;
  });
  return base > 0 ? { amount, percent: amount / base * 100 } : null;
}

// Yearly return that takes the date of every purchase and sale into account (XIRR), in percent.
// Null in the first three months, when a yearly rate would only mislead.
function annualReturn(records, value, today) {
  const flows = records.map(record => {
    const total = Number(record.quantity) * Number(record.unitPrice);
    const fee = Number(record.fee) || 0;
    return { date: record.date, amount: record.side === "sell" ? total - fee : -(total + fee) };
  });
  const first = flows.reduce((date, flow) => flow.date < date ? flow.date : date, today);
  if (Date.parse(today) - Date.parse(first) < 90 * 86400000) return null;
  const years = date => (Date.parse(today) - Date.parse(date)) / 86400000 / 365;
  // Everything carried to today at the given rate; it falls as the rate rises.
  const surplus = rate => flows.reduce((total, flow) => total + flow.amount * (1 + rate) ** years(flow.date), value);
  let [low, high] = [-0.99, 100];
  if (surplus(low) < 0 || surplus(high) > 0) return null;
  for (let step = 0; step < 100; step += 1) {
    const middle = (low + high) / 2;
    if (surplus(middle) > 0) low = middle;
    else high = middle;
  }
  return low * 100;
}

// Purchases and sales of each of the last months.
function monthlyFlows(records, today, months = 12) {
  return monthlyPurchases(records, today, months).map(({ month, total }) => ({
    month,
    bought: total,
    sold: records.filter(record => record.side === "sell" && record.date.startsWith(month))
      .reduce((sum, record) => sum + record.quantity * record.unitPrice - (Number(record.fee) || 0), 0)
  }));
}

function yearlySavings(records, saleProfits) {
  const years = new Map();
  records.forEach(record => {
    const key = record.date.slice(0, 4);
    const year = years.get(key) || { year: key, bought: 0, sold: 0, realized: 0 };
    years.set(key, year);
    const total = record.quantity * record.unitPrice;
    const fee = Number(record.fee) || 0;
    if (record.side === "sell") {
      year.sold += total - fee;
      year.realized += saleProfits.get(record.id) || 0;
    } else {
      year.bought += total + fee;
    }
  });
  return [...years.values()].sort((a, b) => b.year.localeCompare(a.year));
}

// Where purchases were made: how often, for how much, and what was paid in fees.
function purchasePlaces(records) {
  const places = new Map();
  records.filter(record => record.side !== "sell").forEach(record => {
    const name = record.place || "";
    const place = places.get(name) || { name, count: 0, total: 0, fees: 0 };
    places.set(name, place);
    place.count += 1;
    place.fees += Number(record.fee) || 0;
    place.total += record.quantity * record.unitPrice + (Number(record.fee) || 0);
  });
  return [...places.values()].sort((a, b) => b.total - a.total);
}

// Months in a row with a purchase. A month that is not over yet does not break the row.
function savingStreak(records, today) {
  const months = new Set(records.filter(record => record.side !== "sell").map(record => record.date.slice(0, 7)));
  const [year, month] = today.split("-").map(Number);
  const key = offset => new Date(Date.UTC(year, month - 1 - offset, 1)).toISOString().slice(0, 7);
  let offset = months.has(key(0)) ? 0 : 1;
  let count = 0;
  while (months.has(key(offset))) {
    count += 1;
    offset += 1;
  }
  return count;
}

// What was paid for one asset and how its recorded price moved over the last year.
function assetStats(records, priceDays, assetId, today) {
  const own = records.filter(record => record.assetId === assetId);
  const paid = own.filter(record => record.side !== "sell").map(record => Number(record.unitPrice));
  const since = shiftDate(today, -365);
  const prices = Object.keys(priceDays).filter(day => day >= since && day <= today && priceDays[day][assetId] > 0).sort()
    .map(date => ({ date, price: priceDays[date][assetId] }));
  // The day the present holding began: after the last time everything was sold.
  let quantity = 0;
  let heldSince = "";
  [...own].sort((a, b) => a.date.localeCompare(b.date) || (a.side === "sell") - (b.side === "sell")).forEach(record => {
    if (quantity < 1e-9) heldSince = record.date;
    quantity += (record.side === "sell" ? -1 : 1) * Number(record.quantity);
  });
  return {
    heldSince,
    lowestPaid: paid.length ? Math.min(...paid) : null,
    highestPaid: paid.length ? Math.max(...paid) : null,
    prices,
    low: prices.length ? prices.reduce((best, item) => item.price < best.price ? item : best) : null,
    high: prices.length ? prices.reduce((best, item) => item.price > best.price ? item : best) : null
  };
}

// What selling part of a holding at a price brings, and the profit in it.
function simulateSale(row, quantity, price) {
  const proceeds = quantity * price;
  return { proceeds, profit: proceeds - row.cost * (quantity / row.quantity) };
}

// How much each group is above (+) or below (-) its target share, in lira.
function compareWithTargets(groups, targets) {
  const total = groups.reduce((sum, group) => sum + group.value, 0);
  return groups.filter(group => group.value > 0 || targets[group.name] > 0).map(group => ({
    ...group,
    share: total > 0 ? group.value / total * 100 : 0,
    target: Number(targets[group.name]) || 0,
    difference: group.value - total * (Number(targets[group.name]) || 0) / 100
  }));
}

// Value after some years when the same amount is added every month. "growth" is a yearly percentage.
function projectSavings(value, monthly, growth, years) {
  const rate = (1 + growth / 100) ** (1 / 12) - 1;
  const months = years * 12;
  const grown = value * (1 + rate) ** months;
  return grown + (rate ? monthly * ((1 + rate) ** months - 1) / rate : monthly * months);
}

// The price known for an asset on a day: today's market price or the one recorded that day.
function priceOnDay(assetId, date, today, market, priceDays) {
  if (date === today && market?.updatedAt.slice(0, 10) === today && market.prices[assetId]) return market.prices[assetId];
  return priceDays[date]?.[assetId] || null;
}

if (typeof module !== "undefined") {
  module.exports = {
    shiftDate,
    todayChange, annualReturn, monthlyFlows, yearlySavings, purchasePlaces, savingStreak, assetStats,
    simulateSale, compareWithTargets, projectSavings, priceOnDay,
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
