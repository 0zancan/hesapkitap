const test = require("node:test");
const assert = require("node:assert/strict");
const advisor = require("../advisor");

const today = "2027-03-10";
const expense = (date, description, amount, categoryId = "market", extra = {}) =>
  ({ id: `${date}${description}`, type: "expense", date, budgetMonth: date.slice(0, 7), description, amount, categoryId, installments: 1, realized: true, ...extra });
const paid = ["2027-01", "2027-02", "2027-03"];

function sample(changes = {}) {
  return {
    ledger: {
      transactions: [
        expense("2027-02-03", "Migros", 1000), expense("2027-02-20", "Migros", 1000), expense("2027-03-02", "Migros", 1000),
        expense("2027-03-04", "Migros", 1000), expense("2027-03-08", "Kahve", 100, "yemek"),
        expense("2027-01-05", "Telefon", 12000, "", { installments: 6, realizedMonths: paid, payDay: 20 })
      ],
      recurringCosts: [
        { id: "m", type: "income", description: "Maaş", amount: 40000, startMonth: "2026-12", payDay: 1, realizedMonths: paid },
        { id: "k", type: "expense", description: "Kira", amount: 15000, startMonth: "2026-12", payDay: 5, realizedMonths: paid }
      ],
      plannedCosts: [], monthlyCashByMonth: { "2027-03": 30000 }
    },
    categories: [{ id: "market", name: "Market", limit: 3000 }, { id: "yemek", name: "Yeme içme", limit: null }],
    cards: [], savings: [], holdings: [], goal: 0, netWorthDays: {}, assetName: id => id, today,
    format: value => `${Math.round(value)} TL`, ...changes
  };
}
const ask = (question, data = sample()) => advisor.answerQuestion(question, data, advisor.collectFacts(data)).text;

test("the score weighs only what can be measured", () => {
  const score = advisor.budgetScore(advisor.collectFacts(sample()));
  assert.equal(score.parts.length, 5);
  // 30000 cash covers 30000 / 17000 months: the cushion is the only incomplete part.
  assert.equal(score.score, 94);
  assert.match(score.tip, /Üç aylık/);
  const empty = sample({ ledger: { transactions: [], recurringCosts: [], plannedCosts: [], monthlyCashByMonth: {} } });
  assert.equal(advisor.budgetScore(advisor.collectFacts(empty)), null);
  assert.equal(advisor.buildBriefing(empty, advisor.collectFacts(empty)), "");
});

test("every page stays silent without records", () => {
  const empty = sample({ ledger: { transactions: [], recurringCosts: [], plannedCosts: [], monthlyCashByMonth: {} } });
  const facts = advisor.collectFacts(empty);
  ["dashboard", "transactions", "recurring", "planned", "calendar", "cards", "savings", "categories", "reports", "tools", "percentage", "notifications", "settings", "help"]
    .forEach(page => assert.deepEqual(advisor.buildPageInsights(page, empty, facts), [], page));
  assert.deepEqual(advisor.buildSectionInsights(empty, facts), {});
});

test("no sentence contains a broken number", () => {
  const data = sample({
    cards: [{ id: "c", name: "Bonus", limit: 10000, statementDay: 12, dueDay: 22 }],
    savings: [{ side: "buy", assetId: "usd", date: "2027-01-10", quantity: 100, unitPrice: 40 }],
    holdings: [{ assetId: "usd", value: 5000, cost: 4000, profit: 1000 }], goal: 20000,
    netWorthDays: { "2027-02-20": 1000, "2027-03-09": 2500 }
  });
  data.ledger.plannedCosts = [{ description: "Tatil", amount: 9000, installments: 1, startMonth: "2027-06" }, { description: "Koltuk", amount: 1000, installments: 1, startMonth: "2027-04" }];
  const facts = advisor.collectFacts(data);
  const pages = ["dashboard", "transactions", "recurring", "planned", "calendar", "debts", "cards", "savings", "categories", "reports", "tools", "percentage", "notifications"];
  pages.forEach(page => {
    const insights = advisor.buildPageInsights(page, data, facts);
    assert.ok(insights.length, page);
    insights.forEach(item => assert.doesNotMatch(`${item.title} ${item.text} ${item.why}`, /NaN|undefined|Infinity|null|-\d/, page));
  });
  Object.values(advisor.buildSectionInsights(data, facts)).forEach(line => assert.doesNotMatch(line, /NaN|undefined|Infinity/));
});

test("habits are counted over the last 30 days", () => {
  const [top] = advisor.findHabits(sample().ledger.transactions, today);
  assert.deepEqual([top.name, top.count, top.total, top.average], ["Migros", 3, 3000, 1000]);
});

test("the entry hint compares with the usual amount, the limit, and the month end", () => {
  const data = sample();
  assert.equal(advisor.describeEntry(data, { description: "migros", amount: 1500, categoryId: "market" }),
    "migros için genelde 1000 TL ödüyorsun; bu %50 fazla. Market limitini 500 TL aşar.");
  assert.equal(advisor.describeEntry(data, { description: "Ayakkabı", amount: 2000, categoryId: "" }), "Ay sonunda elinde 28000 TL kalır.");
  assert.equal(advisor.describeEntry(data, { description: "Migros", amount: 0 }), "");
});

test("questions about a category, a place, and a period", () => {
  assert.equal(ask("Markete ne kadar harcadım?"), "Bu ay Market için 2000 TL harcadın. Limitin 3000 TL; 1000 TL kaldı.");
  assert.equal(ask("geçen ay market"), "Geçen ay Market için 2000 TL harcadın.");
  assert.equal(ask("KAHVEYE bu yıl ne verdim"), "Bu yıl Kahve için 100 TL harcadın.");
  assert.equal(ask("dün ne kadar harcadım"), "Dün harcaman 0 TL.");
  assert.equal(ask("Şubatta ne kadar harcadım?"), "Şubat 2027 toplam giderin 19000 TL.");
  assert.equal(ask("yeme içmeye aralıkta ne gitti"), "Aralık 2026 Yeme içme için kayıtlı harcaman yok.");
});

test("questions about debts, the month end, and purchases", () => {
  assert.match(ask("Borcum ne zaman biter?"), /^6000 TL borcun var ve hepsi Haziran 2027 sonunda bitiyor\. Gelecek ay 2000 TL/);
  assert.match(ask("Ay sonunda ne kalır?"), /30000 TL/);
  assert.match(ask("15 bin liralık telefon alabilir miyim"), /^Evet, 15000 TL/);
  assert.match(ask("60.000 liralık 12 taksit alabilir miyim"), /^Evet, 60000 TL 12 taksitle/);
  assert.match(ask("90.000 TL'lik motor alabilir miyim"), /^Şu an zorlar: Mart 2027 sonunda 60000 TL açığın olur\./);
  assert.match(ask("Nereden kısabilirim?"), /Migros \(3 kez, 3000 TL\).*ayda 600 TL/);
  assert.equal(advisor.answerQuestion("hava nasıl olacak yarın acaba uzaylılar", sample(), advisor.collectFacts(sample())).isUnknown, undefined);
  assert.equal(advisor.answerQuestion("uzaylılar", sample(), advisor.collectFacts(sample())).isUnknown, true);
});

test("amounts in questions", () => {
  assert.equal(advisor.readQuestionAmount("15.000 liralik"), 15000);
  assert.equal(advisor.readQuestionAmount("2,5 bin"), 2500);
  assert.equal(advisor.readQuestionAmount("yok"), 0);
});
