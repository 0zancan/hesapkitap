// Turns the records into sentences: a score, a briefing, observations for each page, and answers to
// questions. No outside service is involved; everything is a fixed calculation on the records.
// Pure like finance.js. "data" is { ledger, categories, cards, savings, holdings, goal, netWorthDays,
// assetName, today, format }, where format writes an amount and may hide it.
if (typeof module !== "undefined") Object.assign(globalThis, require("./finance"), require("./portfolio"), require("./card-balance"), require("./insights"));



function percentText(value) {
  return `%${Math.round(value * 100)}`;
}

function dayLabel(date) {
  return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(date));
}

// Without Turkish letters and cases, so that "MARKETE" matches "Market".
function plainText(text) {
  return String(text || "").trim().toLocaleLowerCase("tr").replaceAll("ı", "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// Expenses with the same description in the last days, the largest total first.
function findHabits(transactions, today, days = 30) {
  const since = shiftDate(today, 1 - days);
  const groups = new Map();
  transactions.filter(item => isEverydayExpense(item) && item.date >= since && item.date <= today).forEach(item => {
    const key = sameText(item.description);
    const group = groups.get(key) || { name: item.description, count: 0, total: 0 };
    groups.set(key, { ...group, count: group.count + 1, total: group.total + (Number(item.amount) || 0) });
  });
  return [...groups.values()].map(group => ({ ...group, average: group.total / group.count, yearly: group.total * 365 / days }))
    .sort((a, b) => b.total - a.total);
}

// Everyday spending per category up to this day, next to the same days of last month.
function categoryPace({ transactions }, categories, today) {
  const month = today.slice(0, 7);
  const previous = monthOffset(month, -1);
  const everyday = transactions.filter(isEverydayExpense);
  const between = (id, start, end) => sumAmounts(everyday.filter(item => item.categoryId === id && item.date >= start && item.date <= end));
  return categories.map(({ id, name }) => {
    const spent = between(id, `${month}-01`, today);
    const before = between(id, `${previous}-01`, `${previous}-${today.slice(8)}`);
    return { id, name, spent, before, change: spent - before };
  });
}

// Everything several pages need, calculated once.
function collectFacts(data) {
  const { ledger, categories, savings, holdings, today } = data;
  const month = today.slice(0, 7);
  const sumMonthly = (isIncome, atMonth) => ledger.recurringCosts.filter(cost => (cost.type === "income") === isIncome)
    .reduce((total, cost) => total + recurringCostForMonth(cost, atMonth), 0);
  const reports = [-1, -2, -3].map(offset => buildMonthlyReport(ledger, categories, savings, monthOffset(month, offset)))
    .filter(report => report.income > 0 && report.expenses > 0);
  const average = key => reports.length ? reports.reduce((total, report) => total + report[key], 0) / reports.length : 0;
  const debts = listDebts(ledger);
  const forecast = calculateLedgerForecast(ledger, month, today);
  const overdue = findOverdueExpenses(ledger, today);
  const savingsValue = holdings.reduce((total, row) => total + row.value, 0);
  const cardStates = (data.cards || []).map(card => ({ card, state: cardBalanceState(card, ledger.transactions, today) }));
  return {
    cardStates,
    // Someone who enters the whole debt does not record every purchase.
    followsCards: cardStates.some(({ state }) => state.isTracked),
    month, reports, debts, forecast, overdue, savingsValue,
    income: average("income"), expenses: average("expenses"), left: average("left"),
    regularIncome: sumMonthly(true, month), regularExpense: sumMonthly(false, month),
    cash: currentCash(ledger, today),
    hasCash: forecast[0].hasCash,
    installments: upcomingInstallments(debts, today, 12),
    nextIncome: sumMonthly(true, monthOffset(month, 1)),
    pace: spendingPace(ledger.transactions, today),
    habits: findHabits(ledger.transactions, today),
    categoryPace: categoryPace(ledger, categories, today),
    upcoming: findUpcomingItems(ledger, today, 30).filter(item => item.dueDate >= today)
  };
}

// 0–100 from whatever can be measured, or null when too little is known.
function budgetScore(facts) {
  const parts = [];
  const add = (name, weight, value, detail, tip) => parts.push({ name, weight, value: Math.min(1, Math.max(0, value)), detail, tip });
  if (facts.hasCash) {
    const lowest = Math.min(...facts.forecast.slice(0, 3).map(item => item.net));
    add("Ay sonu dengesi", 30, facts.forecast[0].net < 0 ? 0 : lowest < 0 ? 0.5 : 1,
      lowest < 0 ? "önümüzdeki 3 ayda eksiye düşen ay var" : "önümüzdeki 3 ay artıda",
      "Ertelenebilecek bir ödemeyi ileri almak ay sonunu rahatlatır.");
  }
  if (facts.income > 0) {
    const rate = facts.left / facts.income;
    add("Artırma oranı", 25, rate / 0.2, rate > 0 ? `gelirinin ${percentText(rate)} kadarı artıyor` : "gelirinden fazla harcıyorsun",
      "Gelirinin beşte birini artırmak bu puanı tamamlar.");
  }
  if (facts.nextIncome > 0) {
    const load = facts.installments[1].amount / facts.nextIncome;
    add("Taksit yükü", 20, 1 - (load - 0.1) / 0.4, load > 0 ? `gelecek ay gelirinin ${percentText(load)} kadarı taksit` : "gelecek ay taksit yok",
      "Yeni taksite girmeden en küçük borcu bitirmek yükü azaltır.");
  }
  if (facts.expenses > 0 && (facts.cash != null || facts.savingsValue > 0)) {
    const months = Math.max(0, (facts.cash || 0) + facts.savingsValue) / facts.expenses;
    add("Güvence", 15, months / 3, `nakit ve birikimin ${formatCount(months)} aylık gidere yeter`, "Üç aylık gider kadar birikim rahat bir güvencedir.");
  }
  if (parts.length) {
    add("Ödeme düzeni", 10, facts.overdue.length ? 0 : 1,
      facts.overdue.length ? `${facts.overdue.length} gecikmiş ödeme görünüyor` : "gecikmiş ödeme yok", "Ödediklerini işaretlemek bu puanı geri getirir.");
  }
  if (parts.length < 3) return null;
  const weight = parts.reduce((total, part) => total + part.weight, 0);
  const score = Math.round(parts.reduce((total, part) => total + part.value * part.weight, 0) / weight * 100);
  const weakest = parts.reduce((worst, part) => part.weight * (1 - part.value) > worst.weight * (1 - worst.value) ? part : worst);
  return {
    score, parts, tip: weakest.value < 1 ? weakest.tip : "Bu düzeni korumaya devam et.",
    label: score >= 80 ? "Çok iyi" : score >= 60 ? "İyi" : score >= 40 ? "Dikkat" : "Zorlanıyor"
  };
}

function formatCount(value) {
  return new Intl.NumberFormat("tr-TR", { maximumFractionDigits: value < 10 ? 1 : 0 }).format(value);
}

// A few sentences on where the month stands.
function buildBriefing(data, facts) {
  const { format, today } = data;
  const sentences = [];
  const { net } = facts.forecast[0];
  if (facts.hasCash) {
    sentences.push(net < 0
      ? `${longMonthLabel(facts.month)} sonunda ${format(-net)} açık görünüyor.`
      : `${longMonthLabel(facts.month)} sonunda elinde ${format(net)} kalacak gibi görünüyor.`);
  }
  const { pace } = facts;
  if (pace.previousToDate > 0) {
    const difference = pace.month - pace.previousToDate;
    const main = [...facts.categoryPace].sort((a, b) => (b.change - a.change) * Math.sign(difference))[0];
    const isMain = main && main.change * difference > 0 && Math.abs(main.change) >= Math.abs(difference) * 0.4;
    if (Math.abs(difference) >= pace.previousToDate * 0.05) {
      sentences.push(`Günlük harcaman geçen ayın bu gününe göre ${format(Math.abs(difference))} ${difference > 0 ? "fazla" : "az"}${isMain ? `; farkın çoğu ${main.name} tarafında` : ""}.`);
    } else sentences.push("Günlük harcaman geçen ayla aynı tempoda.");
  }
  const next = facts.upcoming.filter(item => !item.isIncome && daysUntil(item.dueDate, today) <= 10).sort((a, b) => b.amount - a.amount)[0];
  if (next) sentences.push(`Önündeki 10 günün en büyük ödemesi ${next.record.description || "gider"}: ${format(next.amount)}, ${dayLabel(next.dueDate)}.`);
  return sentences.join(" ");
}

// What the debt updates say: an amount to enter, the statement to expect, and the speed.
function cardDebtInsights({ cards, ledger, today, format }, facts) {
  const list = [];
  const [due] = cardUpdatesDue(cards, ledger.transactions, today);
  if (due?.kind === "final") list.push({ tone: "warn", title: `${due.card.name} ekstresi kesildi, tutarını gir`, text: `${dayLabel(due.closedOn)} günü kesildi; kayıtlı tutar kesilmeden önceki son bilgin.`, why: "Kesim günü geçmiş, kesin ekstre tutarı girilmemiş.", card: due.card.id, linkText: "Tutarı gir" });
  else if (due) list.push({ tone: "warn", title: `${due.card.name} borcu ${due.days} gündür aynı`, text: "Bankadaki son tutarı yazarsan ekstre ve ay sonu tahmini tazelenir.", why: "Son borç güncellemesinin tarihine bakılır.", card: due.card.id, linkText: "Güncelle" });
  const measured = facts.cardStates.filter(({ state }) => state.projected).sort((a, b) => b.state.projected - a.state.projected)[0];
  if (measured) {
    const { card, state } = measured;
    const estimate = state.projected + state.openOthers;
    list.push({ tone: "", title: `${card.name} ekstresi ${format(estimate)} civarında kesilir`, text: `Borcun günde ortalama ${format(state.daily)} artıyor; kesime ${state.daysLeft} gün var.`, why: "Bu dönemin güncellemeleri arasındaki artış günlere bölünür, kalan güne uzatılır.", card: card.id, linkText: "Güncelle" });
    const previous = Number(state.closedRecord?.amount) || 0;
    if (previous > 0 && Math.abs(estimate / previous - 1) >= 0.1) list.push({ tone: estimate > previous ? "warn" : "good", title: `${card.name} bu dönem ${percentText(Math.abs(estimate / previous - 1))} daha ${estimate > previous ? "yüksek" : "düşük"} gidiyor`, text: `Geçen ekstre ${format(previous)} idi; bu hızla ${format(estimate)} olur.`, why: "Tahmini ekstre bir önceki ekstreyle karşılaştırılır.", link: "cards", linkText: "Kartlar" });
  }
  return list;
}

// Each builder returns { title, text, why, tone, link, linkText } entries, the most useful first.
const PAGE_INSIGHTS = {
  dashboard(data, facts) {
    const { format, today, ledger } = data;
    const list = [];
    const payday = facts.upcoming.filter(item => item.isIncome && item.kind === "recurringCosts")[0];
    if (payday && facts.cash != null) {
      const due = sumAmounts([...facts.overdue, ...facts.upcoming.filter(item => !item.isIncome && item.dueDate < payday.dueDate)]);
      const days = Math.max(1, daysUntil(payday.dueDate, today));
      const left = facts.cash - due;
      list.push(left < 0
        ? { tone: "bad", title: `${payday.record.description} gününe kadar ${format(-left)} eksik`, text: `${dayLabel(payday.dueDate)} gününe kadar ${format(due)} ödeme var, elinde ${format(facts.cash)} görünüyor.`, why: "Toplam Nakit eksi o güne kadarki ödenmemiş ve gecikmiş ödemeler.", link: "calendar", linkText: "Takvim" }
        : { tone: "good", title: `${payday.record.description} için ${days} gün var`, text: `O güne kadarki ödemeler çıkınca elinde ${format(left)} kalıyor; günde ${format(left / days)} eder.`, why: "Toplam Nakit eksi o güne kadarki ödenmemiş ödemeler, kalan güne bölünür.", link: "calendar", linkText: "Takvim" });
    }
    if (facts.income > 0) {
      const rate = facts.left / facts.income;
      list.push(rate >= 0.2
        ? { tone: "good", title: `Gelirinin ${percentText(rate)} kadarı sana kalıyor`, text: `Son ${facts.reports.length} tam ayda ayda ortalama ${format(facts.left)} arttı. Bunu birikime çevirirsen yılda ${format(facts.left * 12)} eder.`, why: "Son tam ayların gelirinden gideri çıkarılır, ortalaması alınır.", link: "savings", linkText: "Birikimler" }
        : rate > 0
          ? { tone: "warn", title: `Gelirinin yalnızca ${percentText(rate)} kadarı artıyor`, text: `%20 için ayda ${format(facts.income * 0.2 - facts.left)} daha az harcaman yeter.`, why: "Son tam ayların gelirinden gideri çıkarılır; %20 yaygın bir hedeftir.", link: "reports", linkText: "Raporlar" }
          : { tone: "bad", title: "Gelirinden fazla harcıyorsun", text: `Son ${facts.reports.length} tam ayda ayda ortalama ${format(-facts.left)} açık verdin.`, why: "Son tam ayların gelirinden gideri çıkarılır.", link: "reports", linkText: "Raporlar" });
    }
    list.push(...cardDebtInsights(data, facts));
    const everyday = facts.habits.reduce((total, item) => ({ sum: total.sum + item.total, count: total.count + item.count }), { sum: 0, count: 0 });
    const small = facts.habits.filter(item => item.count >= 4 && item.average < everyday.sum / everyday.count / 2)[0];
    if (small) {
      list.push({ tone: "", title: `Küçük ama sık: ${small.name}`, text: `Son 30 günde ${small.count} kez, toplam ${format(small.total)}. Böyle giderse yılda ${format(small.yearly)}.`, why: "Aynı açıklamalı harcamalar sayılır, 30 günlük toplam yıla çevrilir.", search: small.name, linkText: "Kayıtları gör" });
    }
    if (facts.expenses > 0 && facts.cash != null) {
      const months = (facts.cash + facts.savingsValue) / facts.expenses;
      if (months > 0) list.push({ tone: months >= 3 ? "good" : "warn", title: `Gelirin kesilse ${formatCount(months)} ay idare edersin`, text: `Nakit ve birikimin toplam ${format(facts.cash + facts.savingsValue)}; aylık ortalama giderin ${format(facts.expenses)}.${months < 3 ? ` Üç aylık güvence için ${format(facts.expenses * 3 - facts.cash - facts.savingsValue)} daha gerekir.` : ""}`, why: "Nakit artı birikim, son tam ayların ortalama giderine bölünür.", link: "debts", linkText: "Net varlık" });
    }
    const { averages, weeks } = weekdaySpending(ledger.transactions, today);
    const weekend = averages[5] + averages[6];
    const week = averages.reduce((total, value) => total + value, 0);
    if (weeks >= 4 && week > 0 && weekend / week >= 0.4) {
      list.push({ tone: "", title: "Hafta sonları harcaman artıyor", text: `Günlük harcamalarının ${percentText(weekend / week)} kadarı cumartesi ve pazara denk geliyor: hafta sonu başına ortalama ${format(weekend)}.`, why: `Son ${weeks} haftanın tek seferlik harcamaları.`, link: "reports", linkText: "Günlere bak" });
    }
    const spentDays = new Set(ledger.transactions.filter(item => isEverydayExpense(item) && item.date.startsWith(facts.month) && item.date <= today).map(item => item.date));
    const quiet = Number(today.slice(8)) - spentDays.size;
    if (!facts.followsCards && spentDays.size >= 3 && quiet >= 3) {
      list.push({ tone: "good", title: `Bu ay ${quiet} gün hiç harcamadın`, text: "Harcamasız günleri artırmak, tek tek kısmaktan genelde daha kolaydır.", why: "Ayın geçen günlerinden harcama kaydı olanlar çıkarılır.", link: "calendar", linkText: "Takvim" });
    }
    return list;
  },
  transactions({ ledger, cards, today, format, categories }, facts) {
    const list = [];
    const everyday = ledger.transactions.filter(item => isEverydayExpense(item) && item.date <= today);
    if (facts.followsCards) list.push(...cardDebtInsights({ cards, ledger, today, format }, facts));
    if (!everyday.length) return list;
    const last = everyday.reduce((date, item) => item.date > date ? item.date : date, "");
    const gap = daysUntil(today, last);
    if (!facts.followsCards && gap >= 3) list.push({ tone: "warn", title: `${gap} gündür gider yazmadın`, text: `Son kaydın ${dayLabel(last)}. Unuttuğun bir harcama varsa şimdi ekle.`, why: "En yeni tek seferlik giderin tarihine bakılır." });
    const [top] = facts.habits;
    if (top?.count >= 2) list.push({ tone: "", title: `En çok ${top.name} için harcıyorsun`, text: `Son 30 günde ${top.count} kez, toplam ${format(top.total)}; her seferinde ortalama ${format(top.average)}.`, why: "Aynı açıklamalı harcamalar toplanır.", search: top.name, linkText: "Kayıtları gör" });
    const recent = everyday.filter(item => item.date > shiftDate(today, -30));
    const empty = recent.filter(item => !categories.some(category => category.id === item.categoryId));
    if (recent.length >= 5 && empty.length / recent.length >= 0.2) {
      list.push({ tone: "warn", title: `${empty.length} harcamanın kategorisi yok`, text: `Son 30 günün ${percentText(empty.length / recent.length)} kadarı. Kategori verirsen grafikler ve limitler daha doğru çalışır.`, why: "Kategorisi boş son harcamalar sayılır.", link: "categories", linkText: "Kategoriler" });
    }
    if (recent.length >= 5) list.push({ tone: "", title: `Bir harcaman ortalama ${format(sumAmounts(recent) / recent.length)}`, text: `Son 30 günde ${recent.length} harcama yazdın; en büyüğü ${recent.reduce((top, item) => Number(item.amount) > Number(top.amount) ? item : top).description}.`, why: "Son 30 günün tek seferlik harcamaları." });
    return list;
  },
  recurring({ ledger, format, today }, facts) {
    const list = [];
    const active = ledger.recurringCosts.map(cost => ({ cost, amount: recurringCostForMonth(cost, facts.month) })).filter(item => item.amount > 0);
    const costs = active.filter(item => item.cost.type !== "income").sort((a, b) => b.amount - a.amount);
    if (costs.length) {
      const total = facts.regularExpense;
      list.push({ tone: "", title: `Her güne ${format(total * 12 / 365)} düşüyor`, text: `Hiç dışarı çıkmasan bile düzenli giderlerin günde bu kadar. Saat başı ${format(total * 12 / 8760)}.`, why: "Aylık düzenli giderin 12 katı, 365 güne bölünür." });
      if (costs.length > 1) list.push({ tone: "", title: `En büyüğü ${costs[0].cost.description}`, text: `Düzenli giderlerinin ${percentText(costs[0].amount / total)} kadarı; yılda ${format(costs[0].amount * 12)}.`, why: "Bu ay geçerli düzenli giderler karşılaştırılır." });
      const small = costs.filter(item => item.amount <= total * 0.1);
      if (small.length >= 2) list.push({ tone: "warn", title: `${small.length} küçük ödeme yılda ${format(sumAmounts(small) * 12)} ediyor`, text: `${small.slice(0, 3).map(item => item.cost.description).join(", ")}${small.length > 3 ? " ve diğerleri" : ""}. Kullanmadığın varsa durdurmak en kolay tasarruftur.`, why: "Toplamın onda birini geçmeyen düzenli giderler." });
    }
    const raises = active.filter(item => item.cost.type !== "income").map(({ cost, amount }) => ({ cost, amount, before: recurringCostForMonth(cost, monthOffset(facts.month, -12)) || (cost.startMonth <= facts.month ? recurringAmountAt(cost, cost.startMonth) : 0) }))
      .filter(item => item.before > 0 && item.amount > item.before * 1.05).sort((a, b) => b.amount / b.before - a.amount / a.before);
    if (raises.length) list.push({ tone: "warn", title: `${raises[0].cost.description} ${percentText(raises[0].amount / raises[0].before - 1)} arttı`, text: `Son bir yılda ${format(raises[0].before)} iken ${format(raises[0].amount)} oldu; yıla etkisi ${format((raises[0].amount - raises[0].before) * 12)}.`, why: "Girdiğin tutar değişiklikleri karşılaştırılır." });
    const undated = active.filter(item => !item.cost.payDay);
    if (undated.length) list.push({ tone: "warn", title: `${undated.length} kaydın günü belli değil`, text: `${undated.slice(0, 3).map(item => item.cost.description).join(", ")}: ayın kaçında olduğunu yazarsan takvimde görünür ve hatırlatılır.`, why: "Ödeme günü boş olan düzenli kayıtlar." });
    const lastRaise = active.filter(item => item.cost.type === "income").map(({ cost }) => (cost.amountChanges || []).filter(change => change.month <= facts.month).map(change => change.month).sort().pop() || cost.startMonth).sort().pop();
    if (lastRaise && monthsBetween(lastRaise, today.slice(0, 7)) >= 12) list.push({ tone: "warn", title: `Gelirin ${monthsBetween(lastRaise, today.slice(0, 7))} aydır aynı`, text: "Zam aldıysan tutarı güncelle; tahminler ona göre değişir.", why: "Düzenli gelirin son tutar değişikliğine bakılır." });
    return list;
  },
  planned({ ledger, format, today }, facts) {
    const list = [];
    const plans = ledger.plannedCosts.filter(cost => isValidMonth(cost.startMonth) && !(cost.realizedMonths || []).length).sort((a, b) => a.startMonth.localeCompare(b.startMonth));
    const ahead = plans.filter(cost => cost.startMonth > facts.month);
    if (ahead.length) {
      const [first] = ahead;
      const months = monthsBetween(facts.month, first.startMonth);
      list.push({ tone: "good", title: `${first.description} için ayda ${format(Number(first.amount) / months)}`, text: `${longMonthLabel(first.startMonth)} ayına ${months} ay var. Her ay bu kadar ayırırsan taksitsiz karşılarsın.`, why: "Planın tutarı, başlayacağı aya kadar kalan aya bölünür." });
    }
    const risky = facts.hasCash && plans.find(cost => facts.forecast.some(item => item.month === cost.startMonth && item.net < 0));
    if (risky) list.push({ tone: "bad", title: `${risky.description} dar bir aya denk geliyor`, text: `${longMonthLabel(risky.startMonth)} sonunda hesabın eksiye düşüyor; birkaç ay ertelemek işe yarayabilir.`, why: "12 aylık tahminde o ayın sonu sıfırın altında." });
    if (plans.length > 1 && facts.left > 0) {
      const total = sumAmounts(plans);
      list.push({ tone: "", title: `Planların toplamı ${format(total)}`, text: `Bugünkü artırma hızınla ${formatCount(Math.ceil(total / facts.left))} ayda biriktirirsin.`, why: "Planların toplamı, son tam aylardaki ortalama artana bölünür." });
    }
    if (facts.hasCash) {
      const best = facts.forecast.slice(1).find((item, index, rest) => rest.slice(index).every(later => later.net > 0));
      const now = facts.forecast.every(item => item.net > 0);
      if (!now && best) list.push({ tone: "", title: `Büyük alışveriş için ${longMonthLabel(best.month)} daha rahat`, text: `O aydan sonra hesabın hep artıda görünüyor; ay sonunda ${format(best.net)} kalıyor.`, why: "12 aylık tahminde hep artıda kalınan ilk ay." });
    }
    return list;
  },
  calendar({ ledger, format, today }, facts) {
    const list = [];
    const items = monthPayments(ledger, facts.month).filter(item => !item.isIncome && item.dueDate);
    if (!items.length) return list;
    const total = sumAmounts(items);
    const byDay = new Map();
    items.forEach(item => byDay.set(item.dueDate, (byDay.get(item.dueDate) || 0) + item.amount));
    const [day, amount] = [...byDay].sort((a, b) => b[1] - a[1])[0];
    list.push({ tone: "", title: `Ayın en ağır günü ${dayLabel(day)}`, text: `O gün ${format(amount)} çıkıyor; ayın ödemelerinin ${percentText(amount / total)} kadarı.`, why: "Bu ayın günü belli ödemeleri günlere göre toplanır." });
    const week = facts.upcoming.filter(item => !item.isIncome && daysUntil(item.dueDate, today) <= 7);
    list.push(week.length
      ? { tone: "warn", title: `7 gün içinde ${format(sumAmounts(week))} ödeme var`, text: `${week.length} ödeme; ilki ${week[0].record.description}, ${dayLabel(week[0].dueDate)}.`, why: "Bekleyen ödemelerin günlerine bakılır." }
      : { tone: "good", title: "Önümüzdeki 7 gün boş", text: "Günü belli bekleyen bir ödemen yok.", why: "Bekleyen ödemelerin günlerine bakılır." });
    const early = sumAmounts(items.filter(item => Number(item.dueDate.slice(8)) <= 15)) / total;
    if (early >= 0.65 || early <= 0.35) list.push({ tone: "", title: `Ödemelerin ayın ${early >= 0.65 ? "ilk" : "ikinci"} yarısında toplanıyor`, text: `${percentText(Math.max(early, 1 - early))} kadarı ayın ${early >= 0.65 ? "15'ine kadar" : "15'inden sonra"}. Birkaçının gününü değiştirtmek ayı dengeler.`, why: "Ödemeler ayın 15'inden önce ve sonra diye ayrılır." });
    return list;
  },
  debts({ format, netWorthDays, today }, facts) {
    const list = [];
    const running = facts.debts.filter(debt => debt.count > 1);
    if (!facts.debts.length) return [{ tone: "good", title: "Borcun yok", text: "Kredi, taksit ya da elden borç kaydın kalmamış.", why: "Ödenmemiş taksit ve borç kayıtlarına bakılır." }];
    const [next, after] = [facts.installments[1], facts.installments.find((item, index) => index > 1 && item.amount < facts.installments[1].amount - 0.5)];
    if (next.amount > 0 && after) list.push({ tone: "good", title: `${longMonthLabel(after.month)} ayında nefes alırsın`, text: `Aylık taksitlerin ${format(next.amount)} yerine ${format(after.amount)} olur; ayda ${format(next.amount - after.amount)} boşa çıkar.`, why: "Gelecek ayın taksitleri sonraki aylarla karşılaştırılır." });
    const smallest = [...running].sort((a, b) => a.remaining - b.remaining)[0];
    if (running.length > 1) list.push({ tone: "", title: `En çabuk kapanacak borç: ${smallest.record.description}`, text: `${format(smallest.remaining)} ödeyip kapatırsan her ay ${format(smallest.next.amount)} serbest kalır. Küçükten başlamak motivasyonu artırır.`, why: "Kalan tutarı en küçük taksitli borç." });
    const total = sumAmounts(facts.debts.map(debt => ({ amount: debt.remaining })));
    if (facts.nextIncome > 0 && next.amount > 0) {
      const load = next.amount / facts.nextIncome;
      list.push({ tone: load > 0.4 ? "bad" : load > 0.25 ? "warn" : "good", title: `Gelirinin ${percentText(load)} kadarı taksite gidiyor`, text: load > 0.4 ? "Bu yüksek bir oran; yeni taksite girmeden önce birini bitirmek iyi olur." : load > 0.25 ? "İdare edilebilir ama yeni taksit eklerken dikkat et." : "Rahat bir seviyede.", why: "Gelecek ayın taksitleri düzenli gelirine bölünür." });
    }
    if (facts.savingsValue > 0) list.push(facts.savingsValue >= total
      ? { tone: "good", title: `Birikimin borcunun ${formatCount(facts.savingsValue / total)} katı`, text: `Bütün borcunu bugün kapatsan ${format(facts.savingsValue - total)} birikimin kalırdı.`, why: "Birikimlerin güncel değeri kalan borca bölünür." }
      : { tone: "", title: `Birikimin borcunun ${percentText(facts.savingsValue / total)} kadarını karşılıyor`, text: `Aradaki fark ${format(total - facts.savingsValue)}.`, why: "Birikimlerin güncel değeri kalan borca bölünür." });
    const trend = netWorthTrend(netWorthDays, today);
    if (trend && Math.abs(trend.change) >= 1) list.push({ tone: trend.change > 0 ? "good" : "warn", title: `Net varlığın ${trend.days} günde ${format(Math.abs(trend.change))} ${trend.change > 0 ? "arttı" : "azaldı"}`, text: `Günde ortalama ${format(Math.abs(trend.change) / trend.days)}.`, why: "Kayıtlı ilk ve son net varlık karşılaştırılır (en çok 30 gün)." });
    return list;
  },
  cards({ cards, ledger, format, today }, facts) {
    const list = [];
    if (!cards.length) return !ledger.transactions.length ? [] : [{ tone: "", title: "Kartını ekle, borcunu tek sayıyla izle", text: "Kesim ve son ödeme gününü bir kez yaz; sonra bankada gördüğün toplam borcu güncellemen yeter.", why: "Henüz kart eklenmemiş." }];
    list.push(...cardDebtInsights({ cards, ledger, today, format }, facts));
    const summaries = cards.map(card => ({ card, ...summarizeCard(card, ledger.transactions, today) }));
    const limited = summaries.filter(item => item.card.limit > 0);
    const limit = limited.reduce((total, item) => total + Number(item.card.limit), 0);
    const used = limited.reduce((total, item) => total + item.used, 0);
    if (limit > 0) list.push({ tone: used / limit > 0.8 ? "bad" : used / limit > 0.5 ? "warn" : "good", title: `Kart limitlerinin ${percentText(used / limit)} kadarı dolu`, text: `Toplam ${format(limit)} limitin ${format(limit - used)} kadarı boş.`, why: "Kartlara yazılmış ödenmemiş harcamalar limitlere bölünür." });
    const closing = summaries.map(item => ({ ...item, days: daysUntil(item.statementDate, today) })).filter(item => item.days >= 0 && item.days <= 7).sort((a, b) => a.days - b.days)[0];
    if (closing) list.push({ tone: "", title: `${closing.card.name} ekstresi ${closing.days ? `${closing.days} gün sonra` : "bugün"} kesiliyor`, text: "Acil olmayan alışverişi kesimden sonraya bırakırsan ödemesi bir sonraki ekstreye geçer.", why: "Hesap kesim gününe bakılır." });
    const recent = everydaySpending(ledger.transactions).filter(item => item.date > shiftDate(today, -30) && item.date <= today);
    const onCard = sumAmounts(recent.filter(item => item.cardId));
    if (onCard > 0) {
      list.push({ tone: "", title: `Günlük harcamanın ${percentText(onCard / sumAmounts(recent))} kadarı kartla`, text: `Son 30 günde kartla ${format(onCard)}, nakit ya da banka kartıyla ${format(sumAmounts(recent) - onCard)}.`, why: "Son 30 günün tek seferlik harcamaları ve kart borcundaki artışlar." });
    }
    const late = summaries.find(item => item.dueAmount > 0 && item.dueDate < today);
    if (late) list.unshift({ tone: "bad", title: `${late.card.name} ekstresinin günü geçmiş`, text: `${format(late.dueAmount)} ödenmemiş görünüyor. Ödediysen "Ekstreyi ödedim"e bas; ödemediysen gecikme faizi işler.`, why: "Son ödeme günü geçmiş, işaretlenmemiş kart harcamaları." });
    else if (facts.cash != null) {
      const due = summaries.reduce((total, item) => total + item.dueAmount, 0);
      if (due > 0) list.push(facts.cash >= due
        ? { tone: "good", title: "Nakdin ekstrelere yetiyor", text: `Ödenecek ${format(due)}, elinde ${format(facts.cash)} var.`, why: "Kesilmiş ekstreler Toplam Nakit ile karşılaştırılır." }
        : { tone: "bad", title: `Ekstreler için ${format(due - facts.cash)} eksik`, text: `Ödenecek ${format(due)}, elinde ${format(facts.cash)} var.`, why: "Kesilmiş ekstreler Toplam Nakit ile karşılaştırılır." });
    }
    return list;
  },
  savings({ savings, holdings, goal, assetName, format, today }, facts) {
    const list = [];
    const total = facts.savingsValue;
    if (!(total > 0)) return list;
    const sorted = [...holdings].filter(row => row.value > 0).sort((a, b) => b.value - a.value);
    if (sorted.length > 1 && sorted[0].value / total >= 0.6) list.push({ tone: "warn", title: `Birikiminin ${percentText(sorted[0].value / total)} kadarı ${assetName(sorted[0].assetId)}`, text: "Fiyatı değişince toplamın da büyük oynar. Dağıtmak istersen hedef dağılım koyabilirsin.", why: "En büyük varlığın değeri toplama bölünür." });
    const best = sorted.filter(row => row.cost > 0).sort((a, b) => b.profit / b.cost - a.profit / a.cost)[0];
    if (best?.profit > 0) list.push({ tone: "good", title: `En iyi giden: ${assetName(best.assetId)}`, text: `Aldığından bu yana ${percentText(best.profit / best.cost)} kazandırdı: ${format(best.profit)}.`, why: "Güncel değer ile ortalama maliyet karşılaştırılır. Geçmiş kazanç geleceği göstermez." });
    const purchases = savings.filter(record => record.side !== "sell");
    const last = purchases.reduce((date, record) => record.date > date ? record.date : date, "");
    const gap = last ? daysUntil(today, last) : 0;
    if (gap > 45) list.push({ tone: "warn", title: `Son alışının üzerinden ${gap} gün geçti`, text: facts.left > 0 ? `Ayda ortalama ${format(facts.left)} artırıyorsun; bir kısmını düzenli eklemek birikimi hızlandırır.` : "Küçük ama düzenli eklemek birikimi hızlandırır.", why: "En yeni alış kaydının tarihine bakılır." });
    if (goal > total) {
      const pace = monthsToGoal(savings, goal - total, today);
      if (pace && pace.months > 1 && pace.months <= 600) {
        const faster = Math.ceil((goal - total) / (pace.monthly * 1.2));
        if (faster < pace.months) list.push({ tone: "", title: `Ayda ${format(pace.monthly * 0.2)} fazlası ${pace.months - faster} ay kazandırır`, text: `Hedefine ${pace.months} ay yerine ${faster} ayda ulaşırsın.`, why: "Son ayların ortalama alışı %20 artırılarak hesaplanır; fiyat değişimi sayılmaz." });
      }
    }
    if (facts.expenses > 0) list.push({ tone: "", title: `Birikimin ${formatCount(total / facts.expenses)} aylık giderin kadar`, text: `Aylık ortalama giderin ${format(facts.expenses)}.`, why: "Toplam değer, son tam ayların ortalama giderine bölünür." });
    return list;
  },
  categories({ ledger, categories, format, today }, facts) {
    const list = [];
    const months = facts.reports;
    const averageOf = id => months.reduce((total, report) => total + (report.categories.find(row => row.id === id)?.spent || 0), 0) / months.length;
    if (months.length) {
      const rows = categories.map(category => ({ ...category, average: averageOf(category.id) })).filter(row => row.average > 0);
      const free = rows.filter(row => !(row.limit > 0) && !DEBT_CATEGORY_IDS.includes(row.id) && !ledger.recurringCosts.some(cost => cost.categoryId === row.id)).sort((a, b) => b.average - a.average)[0];
      if (free) list.push({ tone: "", title: `${free.name} için limit önerisi: ${format(Math.ceil(free.average * 0.95 / 100) * 100)}`, text: `Aylık ortalaman ${format(free.average)}; %5 altını hedeflemek fark ettirmeden tasarruf ettirir.`, why: "Son tam ayların kategori ortalamasının %95'i, yüze yuvarlanır." });
      const loose = rows.find(row => row.limit > 0 && row.average < row.limit * 0.6);
      if (loose) list.push({ tone: "", title: `${loose.name} limiti bol`, text: `Limitin ${format(loose.limit)}, ortalaman ${format(loose.average)}. Limiti düşürmek seni erken uyarır.`, why: "Son tam ayların ortalaması limitin %60'ından az." });
      const tight = rows.find(row => row.limit > 0 && row.average > row.limit);
      if (tight) list.push({ tone: "warn", title: `${tight.name} limiti gerçekçi değil`, text: `Ortalaman ${format(tight.average)}, limitin ${format(tight.limit)}. Ya limiti yükselt ya da haftalık ${format(tight.limit / 4.3)} ile sınırla.`, why: "Son tam ayların ortalaması limitten fazla." });
    }
    const rise = [...facts.categoryPace].filter(row => row.before > 0 && row.change > row.before * 0.2).sort((a, b) => b.change - a.change)[0];
    if (rise) list.push({ tone: "warn", title: `${rise.name} hızlandı`, text: `Bu ay şimdiye kadar ${format(rise.spent)}; geçen ayın bu gününde ${format(rise.before)} idi.`, why: "Tek seferlik harcamalar aynı güne kadar karşılaştırılır." });
    const fall = [...facts.categoryPace].filter(row => row.before > 0 && row.change < -row.before * 0.2).sort((a, b) => a.change - b.change)[0];
    if (fall) list.push({ tone: "good", title: `${fall.name} tarafında iyi gidiyorsun`, text: `Geçen ayın bu gününe göre ${format(-fall.change)} daha az.`, why: "Tek seferlik harcamalar aynı güne kadar karşılaştırılır." });
    return list;
  },
  reports({ ledger, format }, facts) {
    const list = [];
    const [last] = facts.reports;
    if (!last) return list;
    const kinds = expenseKinds(ledger, last.month);
    const total = kinds.regular + kinds.installments + kinds.other;
    if (total > 0) {
      const fixed = (kinds.regular + kinds.installments) / total;
      list.push({ tone: "", title: `Giderinin ${percentText(fixed)} kadarı baştan belli`, text: `${longMonthLabel(last.month)} ayında düzenli giderler ve taksitler ${format(kinds.regular + kinds.installments)}. Kısabileceğin kısım ${format(kinds.other)}.`, why: "Düzenli giderler ve taksitler, toplam gidere bölünür." });
      if (kinds.other > 0) list.push({ tone: "good", title: `%10 kısmak yılda ${format(kinds.other * 1.2)} eder`, text: "Yalnızca günlük harcamalardan onda bir kısmak bile yıl sonunda fark ettirir.", why: "Son ayın esnek giderinin onda biri, 12 ile çarpılır." });
    }
    if (facts.reports.length > 1) {
      const best = facts.reports.reduce((top, report) => report.left > top.left ? report : top);
      list.push({ tone: "", title: `Son ayların en iyisi ${longMonthLabel(best.month)}`, text: `${format(best.left)} arttı. Ortalaman ${format(facts.left)}.`, why: "Son tam ayların geliri ve gideri karşılaştırılır." });
      const rises = last.categories.filter(row => row.previous > 0 && row.change > row.previous * 0.1).sort((a, b) => b.change - a.change);
      if (rises.length) list.push({ tone: "warn", title: `${rises[0].name} en çok artan kalem`, text: `${longMonthLabel(last.month)} ayında ${format(rises[0].change)} arttı.`, why: "Kategoriler bir önceki ayla karşılaştırılır." });
    }
    return list;
  },
  tools({ format }, facts) {
    const list = [];
    if (facts.regularIncome > 0) {
      const free = facts.nextIncome - facts.regularExpense - facts.installments[1].amount;
      list.push(free > 0
        ? { tone: "good", title: `Yeni bir taksit ${format(free / 3)} tutarını geçmesin`, text: `Düzenli gelirinden sabitler ve taksitler çıkınca ayda ${format(free)} kalıyor; üçte birini aşmayan taksit günlük harcamalarına yer bırakır.`, why: "Düzenli gelir eksi düzenli giderler ve gelecek ayın taksitleri." }
        : { tone: "bad", title: "Yeni taksite yer yok", text: `Düzenli gelirin, sabit gider ve taksitlerin ${format(-free)} altında kalıyor.`, why: "Düzenli gelir eksi düzenli giderler ve gelecek ayın taksitleri." });
    }
    return list;
  },
  percentage({ format }, facts) {
    return facts.regularIncome > 0 ? [{ tone: "", title: `Gelirine %30 zam gelse ayda ${format(facts.regularIncome * 0.3)} fazla`, text: `${format(facts.regularIncome)} olan düzenli gelirin ${format(facts.regularIncome * 1.3)} olurdu. Giderlerin de aynı oranda artarsa elinde ${format((facts.regularIncome - facts.regularExpense) * 1.3)} kalır.`, why: "Düzenli gelir ve düzenli giderler 1,3 ile çarpılır." }] : [];
  },
  notifications({ today }, facts) {
    const list = [];
    const dated = facts.upcoming.filter(item => !item.isIncome);
    if (dated.length) list.push({ tone: "", title: `Sıradaki ödeme ${dated[0].record.description}`, text: `${dayLabel(dated[0].dueDate)}${daysUntil(dated[0].dueDate, today) === 0 ? ", yani bugün" : `, ${daysUntil(dated[0].dueDate, today)} gün sonra`}. 30 gün içinde günü belli ${dated.length} ödemen var.`, why: "Bekleyen ödemelerin günlerine bakılır." });
    return list;
  },
  settings({ ledger, savings }) {
    const count = ledger.transactions.length + ledger.recurringCosts.length + ledger.plannedCosts.length + savings.length;
    const first = ledger.transactions.map(item => item.date).filter(Boolean).sort()[0];
    return count >= 10 ? [{ tone: "", title: `${count} kaydın var`, text: `${first ? `İlki ${longMonthLabel(first.slice(0, 7))} ayından. ` : ""}Ayda bir yedek almak bu emeği korur.`, why: "Bütün kayıtlar sayılır." }] : [];
  }
};

// Change over the last 30 recorded days, or null while there is under a week.
function netWorthTrend(days, today) {
  const dates = Object.keys(days || {}).filter(date => date >= shiftDate(today, -30) && date <= today).sort();
  if (dates.length < 2) return null;
  const length = daysUntil(dates.at(-1), dates[0]);
  return length >= 7 ? { days: length, change: days[dates.at(-1)] - days[dates[0]] } : null;
}

function buildPageInsights(page, data, facts) {
  return PAGE_INSIGHTS[page] ? PAGE_INSIGHTS[page](data, facts) : [];
}

// One sentence for a section, by the id of the element it follows.
function buildSectionInsights(data, facts) {
  const { ledger, categories, format, today } = data;
  const lines = {};
  const week = facts.upcoming.filter(item => !item.isIncome && daysUntil(item.dueDate, today) <= 7);
  if (week.length) {
    const top = week.reduce((best, item) => item.amount > best.amount ? item : best);
    lines.upcomingTotals = `7 gün içinde ${format(sumAmounts(week))} çıkacak; en büyüğü ${top.record.description || "gider"}.`;
  }
  if (facts.hasCash || facts.regularIncome > 0) {
    const [first] = facts.forecast;
    const low = facts.forecast.reduce((worst, item) => item.net < worst.net ? item : worst);
    const turn = first.net < 0 && facts.forecast.find(item => item.net >= 0);
    const end = facts.forecast.at(-1);
    lines.cashFlowChart = turn ? `${longMonthLabel(turn.month)} ayından itibaren artıya geçiyorsun; en dar ay ${longMonthLabel(low.month)}.`
      : low.net < 0 ? `En dar ay ${longMonthLabel(low.month)}: ${format(-low.net)} açık.`
        : `Hiçbir ay eksiye düşmüyorsun; ${longMonthLabel(end.month)} sonunda ${format(end.net)} birikmiş olur.`;
  }
  const rows = summarizeCategories(ledger, categories, facts.month).filter(row => row.spent > 0).sort((a, b) => b.spent - a.spent);
  if (rows.length > 1) {
    const total = rows.reduce((sum, row) => sum + row.spent, 0);
    lines.categoryDonutLine = `Giderinin ${percentText((rows[0].spent + rows[1].spent) / total)} kadarı iki kalemde: ${rows[0].name} ve ${rows[1].name}.`;
  }
  const monthHabit = findHabits(ledger.transactions, today, Number(today.slice(8)))[0];
  if (monthHabit?.count > 1) lines.paceDetail = `Bu ay en çok ${monthHabit.name}: ${monthHabit.count} kez, ${format(monthHabit.total)}.`;
  const trend = netWorthTrend(data.netWorthDays, today);
  if (trend && Math.abs(trend.change) >= 1) lines.netWorthPanelDetail = `Son ${trend.days} günde ${format(Math.abs(trend.change))} ${trend.change > 0 ? "arttı" : "azaldı"}.`;
  if (facts.savingsValue > 0 && facts.expenses > 0) lines.savingsPanelLine = `Bu, ${formatCount(facts.savingsValue / facts.expenses)} aylık giderine denk.`;
  if (facts.overdue.length > 1) {
    const top = facts.overdue.reduce((best, item) => item.amount > best.amount ? item : best);
    lines.overdueNote = `En eskisi ${longMonthLabel(facts.overdue[0].month)}, en büyüğü ${top.record.description || "gider"}. Ödediklerini işaretlersen ay sonu tahmini düzelir.`;
  }
  return lines;
}

// What a record being typed would mean. "" when there is nothing to add.
function describeEntry(data, { description, amount, categoryId, installments = 1, month = data.today.slice(0, 7) }) {
  const { ledger, categories, format, today } = data;
  if (!(amount > 0)) return "";
  const sentences = [];
  const earlier = ledger.transactions.filter(item => isEverydayExpense(item) && sameText(item.description) === sameText(description) && item.date > shiftDate(today, -200));
  if (description && earlier.length >= 3 && installments === 1) {
    const usual = sumAmounts(earlier) / earlier.length;
    const gap = amount / usual - 1;
    sentences.push(Math.abs(gap) < 0.15 ? `${description} için her zamanki tutarın.` : `${description} için genelde ${format(usual)} ödüyorsun; bu ${gap >= 1 ? `onun ${formatCount(gap + 1)} katı` : `${percentText(Math.abs(gap))} ${gap > 0 ? "fazla" : "az"}`}.`);
  }
  const category = summarizeCategories(ledger, categories, month).find(row => row.id && row.id === categoryId);
  if (category?.limit > 0) {
    const left = category.limit - category.spent - amount / installments;
    sentences.push(left >= 0 ? `${category.name} limitinden ${format(left)} kalır.` : `${category.name} limitini ${format(-left)} aşar.`);
  }
  if (sentences.length < 2 && amount / installments >= 100) {
    const [current] = calculateLedgerForecast(ledger, month, today);
    // Spending that was expected is already taken off.
    const net = current.net - Math.max(0, amount / installments - current.expected);
    if (current.hasCash) sentences.push(net >= 0 ? `Ay sonunda elinde ${format(net)} kalır.` : `Ay sonu açığın ${format(-net)} olur.`);
  }
  return sentences.join(" ");
}

const MONTH_NAMES = ["ocak", "subat", "mart", "nisan", "mayis", "haziran", "temmuz", "agustos", "eylul", "ekim", "kasim", "aralik"];

// The period a question is about: { label, from, to } for days or { label, months }.
function readPeriod(text, today) {
  const month = today.slice(0, 7);
  const weekStart = shiftDate(today, -((new Date(today).getUTCDay() + 6) % 7));
  if (/\bbugun/.test(text)) return { label: "Bugün", from: today, to: today };
  if (/\bdun\b/.test(text)) return { label: "Dün", from: shiftDate(today, -1), to: shiftDate(today, -1) };
  if (/gecen hafta/.test(text)) return { label: "Geçen hafta", from: shiftDate(weekStart, -7), to: shiftDate(weekStart, -1) };
  if (/bu hafta/.test(text)) return { label: "Bu hafta", from: weekStart, to: today };
  if (/gecen ay/.test(text)) return { label: "Geçen ay", months: [monthOffset(month, -1)] };
  const yearMonths = (year, count) => Array.from({ length: count }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`);
  if (/gecen (yil|sene)/.test(text)) return { label: "Geçen yıl", months: yearMonths(Number(month.slice(0, 4)) - 1, 12) };
  if (/bu (yil|sene)/.test(text)) return { label: "Bu yıl", months: yearMonths(month.slice(0, 4), Number(month.slice(5))) };
  const named = MONTH_NAMES.findIndex(name => new RegExp(`\\b${name}(ta|te|da|de|in|un|i|ayi)?\\b`).test(text));
  if (named >= 0) {
    const inYear = `${month.slice(0, 4)}-${String(named + 1).padStart(2, "0")}`;
    const shown = inYear > month ? monthOffset(inYear, -12) : inYear;
    return { label: longMonthLabel(shown), months: [shown] };
  }
  return { label: "Bu ay", months: [month] };
}

// An amount in a question: "15.000", "15 bin", "2,5 bin".
function readQuestionAmount(text) {
  const match = text.match(/(\d[\d.]*(?:,\d+)?)\s*(bin|milyon)?/);
  if (!match) return 0;
  const number = Number(match[1].replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
  return number * ({ bin: 1000, milyon: 1000000 }[match[2]] || 1) || 0;
}

const SUGGESTED_QUESTIONS = [
  "Durumum nasıl?", "Nereden kısabilirim?", "Ay sonunda ne kalır?", "Borcum ne zaman biter?", "Kart borcum ne kadar?",
  "En çok nereye harcıyorum?", "Yaklaşan ödemelerim ne?", "15.000 liralık telefon alabilir miyim?", "Birikimim ne durumda?"
];

// Answers from the records: { text, link, linkText }. Unknown questions say so.
function answerQuestion(question, data, facts) {
  const { ledger, categories, format, today, goal } = data;
  const text = plainText(question).replace(/[?!'’"]/g, " ").replace(/\s+/g, " ");
  const has = pattern => pattern.test(text);
  const amount = readQuestionAmount(text);

  if (has(/alabilir|alsam|yeter mi|karsila/) && amount > 0) {
    const installments = Number(text.match(/(\d+) taksit/)?.[1]) || 1;
    const price = readQuestionAmount(text.replace(/\d+ taksit\w*/, ""));
    if (!facts.hasCash) return { text: "Bunu söyleyebilmem için önce bu ayın Toplam Nakit tutarını gir.", link: "dashboard", linkText: "Genel bakış" };
    if (price > 0) {
      const { lowestAfter, newNegative } = simulatePurchase(ledger, { amount: price, installments, startMonth: facts.month }, today);
      const later = newNegative.length || lowestAfter.net < 0 ? earliestAffordableMonth(ledger, { amount: price, installments }, today) : "";
      return {
        text: !newNegative.length && lowestAfter.net >= 0
          ? `Evet, ${format(price)} ${installments > 1 ? `${installments} taksitle ` : ""}bütçeni eksiye düşürmüyor. En dar ayında (${longMonthLabel(lowestAfter.month)}) elinde ${format(lowestAfter.net)} kalır.`
          : `Şu an zorlar: ${longMonthLabel(lowestAfter.month)} sonunda ${format(-lowestAfter.net)} açığın olur.${later ? ` ${longMonthLabel(later)} ayında alırsan rahat edersin.` : " Önümüzdeki 12 ayda rahat bir ay görünmüyor."}`,
        link: "planned", linkText: "Alabilir miyim?"
      };
    }
  }
  if (has(/kis(abil|ay|ma|i?nti)|tasarruf|azalt|nasil biriktir/)) {
    const ideas = facts.habits.filter(item => item.count >= 2).slice(0, 3);
    const fastest = facts.cardStates.filter(({ state }) => state.daily > 0).sort((a, b) => b.state.daily - a.state.daily)[0];
    if (!ideas.length && fastest) return { text: `${fastest.card.name} borcun günde ortalama ${format(fastest.state.daily)} artıyor. Kesime kalan ${fastest.state.daysLeft} günde bunu beşte bir azaltmak ekstreni ${format(fastest.state.daily * 0.2 * fastest.state.daysLeft)} düşürür.`, link: "cards", linkText: "Kartlar" };
    if (!ideas.length) return { text: "Öneri verebilmem için son 30 günde birkaç günlük harcama kaydı gerekiyor." };
    const total = sumAmounts(ideas.map(item => ({ amount: item.total })));
    return { text: `Son 30 günde en çok tekrarlayanlar: ${ideas.map(item => `${item.name} (${item.count} kez, ${format(item.total)})`).join(", ")}. Bunları beşte bir azaltmak ayda ${format(total * 0.2)}, yılda ${format(total * 0.2 * 12)} bırakır.`, link: "reports", linkText: "Raporlar" };
  }
  if (has(/\bkart|ekstre/) && facts.cardStates.length) {
    const rows = facts.cardStates.map(({ card, state }) => `${card.name} ${format(state.total)}${state.closedAmount > 0 ? ` (${format(state.closedAmount)} kesilmiş ekstre, son gün ${dayLabel(state.closedDueDate)})` : ""}`);
    const estimates = facts.cardStates.filter(({ state }) => state.projected).map(({ card, state }) => `${card.name} ${format(state.projected + state.openOthers)}`);
    return { text: `Toplam kart borcun ${format(facts.cardStates.reduce((total, { state }) => total + state.total, 0))}: ${rows.join(", ")}.${estimates.length ? ` Bu hızla sıradaki ekstre tahmini: ${estimates.join(", ")}.` : ""}`, link: "cards", linkText: "Kartlar" };
  }
  if (has(/\bborc|taksit|\bkredi/)) {
    if (!facts.debts.length) return { text: "Ödenmemiş borcun görünmüyor." };
    const total = facts.debts.reduce((sum, debt) => sum + debt.remaining, 0);
    const last = facts.debts.reduce((end, debt) => debt.endMonth > end ? debt.endMonth : end, "");
    return { text: `${format(total)} borcun var ve hepsi ${longMonthLabel(last)} sonunda bitiyor. Gelecek ay ${format(facts.installments[1].amount)} ödeyeceksin. İlk bitecek olan ${facts.debts[0].record.description}.`, link: "debts", linkText: "Borçlar" };
  }
  if (has(/ay sonu|ne kal|kac para kal|elimde/)) {
    return facts.hasCash
      ? { text: facts.forecast[0].net >= 0 ? `Bekleyen gelir ve ödemelerle ay sonunda elinde ${format(facts.forecast[0].net)} kalır.` : `Ay sonunda ${format(-facts.forecast[0].net)} açık görünüyor.`, link: "dashboard", linkText: "Genel bakış" }
      : { text: "Bunu hesaplamak için bu ayın Toplam Nakit tutarını gir.", link: "dashboard", linkText: "Genel bakış" };
  }
  if (has(/yaklasan|siradaki|odemelerim|ne odeyecegim|ne zaman ode/)) {
    const next = facts.upcoming.filter(item => !item.isIncome).slice(0, 3);
    return { text: next.length ? `Sıradakiler: ${next.map(item => `${item.record.description} ${format(item.amount)} (${dayLabel(item.dueDate)})`).join(", ")}.${facts.overdue.length ? ` Ayrıca ${facts.overdue.length} gecikmiş ödeme görünüyor.` : ""}` : "30 gün içinde günü belli bekleyen ödemen yok.", link: "calendar", linkText: "Takvim" };
  }

  // A category or a place by name, as in "markete ne kadar harcadım".
  const words = text.split(" ");
  const stem = name => plainText(name).split(/\s+/)[0].replace(/(lar|ler)$/, "");
  const isNamed = name => stem(name).length >= 3 && words.some(word => word.startsWith(stem(name)));
  const category = categories.find(item => isNamed(item.name));
  const place = category ? null : [...new Map(ledger.transactions.filter(item => item.type !== "income" && item.description).map(item => [sameText(item.description), item.description])).values()].find(isNamed);
  const period = readPeriod(text, today);
  const spentOn = filter => period.months
    ? period.months.reduce((total, month) => total + ledger.transactions.filter(filter).reduce((sum, item) => sum + (item.type === "income" ? 0 : transactionExpenseForMonth(item, month)), 0), 0)
    : sumAmounts(ledger.transactions.filter(item => item.type !== "income" && filter(item) && item.date >= period.from && item.date <= period.to));
  if (category || place) {
    const filter = category ? item => item.categoryId === category.id : item => sameText(item.description) === sameText(place);
    const regular = category && period.months ? ledger.recurringCosts.filter(cost => cost.type !== "income" && cost.categoryId === category.id)
      .reduce((total, cost) => total + period.months.reduce((sum, month) => sum + recurringCostForMonth(cost, month), 0), 0) : 0;
    const spent = spentOn(filter) + regular;
    const limit = category?.limit > 0 && period.label === "Bu ay" ? ` Limitin ${format(category.limit)}${spent > category.limit ? ", aşmışsın." : `; ${format(category.limit - spent)} kaldı.`}` : "";
    return { text: `${period.label} ${category?.name || place} için ${spent > 0 ? `${format(spent)} harcadın` : "kayıtlı harcaman yok"}.${limit}`, ...(place ? { search: place, linkText: "Kayıtları gör" } : { link: "categories", linkText: "Kategoriler" }) };
  }
  if (has(/birikim|altin|doviz|dolar|hedef/)) {
    if (!(facts.savingsValue > 0)) return { text: "Henüz birikim kaydın yok.", link: "savings", linkText: "Birikimler" };
    const profit = data.holdings.reduce((total, row) => total + row.profit, 0);
    return { text: `Birikimin ${format(facts.savingsValue)} değerinde; ${profit >= 0 ? `${format(profit)} kârdasın` : `${format(-profit)} zarardasın`}.${goal > facts.savingsValue ? ` Hedefine ${format(goal - facts.savingsValue)} kaldı.` : goal > 0 ? " Hedefine ulaştın!" : ""}`, link: "savings", linkText: "Birikimler" };
  }
  if (has(/abonelik|duzenli|sabit/)) return { text: `Düzenli giderlerin ayda ${format(facts.regularExpense)}, yılda ${format(facts.regularExpense * 12)}.${facts.regularIncome > 0 ? ` Düzenli gelirinin ${percentText(facts.regularExpense / facts.regularIncome)} kadarı.` : ""}`, link: "recurring", linkText: "Düzenliler" };
  if (has(/en cok|nereye/)) {
    const report = buildMonthlyReport(ledger, categories, [], period.months?.at(-1) || facts.month);
    const top = report.categories.filter(row => row.spent > 0).slice(0, 3);
    return { text: top.length ? `${period.months?.length > 1 ? longMonthLabel(period.months.at(-1)) : period.label} en çok: ${top.map(row => `${row.name} ${format(row.spent)} (${percentText(row.spent / report.expenses)})`).join(", ")}.` : "Bu dönem için gider yok.", link: "reports", linkText: "Raporlar" };
  }
  if (has(/harca|gider/)) {
    const spent = period.months ? period.months.reduce((total, month) => total + buildMonthlyReport(ledger, categories, [], month).expenses, 0) : spentOn(() => true);
    return { text: `${period.label} ${period.months ? "toplam giderin" : "harcaman"} ${format(spent)}.`, link: "reports", linkText: "Raporlar" };
  }
  if (has(/gelir|maas|kazan/)) {
    const income = (period.months || [facts.month]).reduce((total, month) => total + buildMonthlyReport(ledger, categories, [], month).income, 0);
    const cash = income > 0 || (period.months?.length || 1) > 1 ? 0 : cashInsteadOfIncome(ledger, period.months?.[0] || facts.month, 0);
    if (cash) return { text: `${period.months ? period.label : "Bu ay"} için gelir kaydın yok; girdiğin Toplam Nakit'e göre ay başında elinde ${format(cash)} vardı.`, link: "transactions", linkText: "Gelir ekle" };
    return { text: `${period.months ? period.label : "Bu ay"} gelirin ${format(income)}.`, link: "reports", linkText: "Raporlar" };
  }
  if (has(/durum|nasil|ozet|puan/)) {
    const score = budgetScore(facts);
    const briefing = buildBriefing(data, facts);
    return { text: [score ? `Bütçe puanın ${score.score}: ${score.label.toLocaleLowerCase("tr")}.` : "", briefing, score?.tip || ""].filter(Boolean).join(" ") || "Yorum yapabilmem için biraz daha kayıt gerekiyor." };
  }
  return { isUnknown: true, text: "Bunu anlayamadım. Bir kategori adıyla (\"markete geçen ay ne kadar harcadım\") ya da aşağıdaki sorulardan biriyle deneyebilirsin." };
}

if (typeof module !== "undefined") {
  module.exports = {
    SUGGESTED_QUESTIONS, collectFacts, budgetScore, buildBriefing, buildPageInsights, buildSectionInsights, describeEntry,
    answerQuestion, findHabits, categoryPace, netWorthTrend, readPeriod, readQuestionAmount
  };
}
