// What the savings page shows. State, prices, and saving are in savings.js, calculations in
// notifier/portfolio.js, and charts in charts.js.

const SAVING_HISTORY_PAGE = 40;
const STALE_PRICE_DAYS = 30;
const SAVING_GROUPS = ["Altın ve madenler", "Döviz", "Kendi eklediklerim"];

let savingTab = "overview";
let shownSavings = SAVING_HISTORY_PAGE;
let detailAssetId = null;
let lastSavingsValue = null;

function formatShare(value) {
  return `%${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 }).format(Math.abs(value))}`;
}

// Rising, falling, or flat: an arrow goes with the color so that neither stands alone.
function trendOf(value) {
  if (Math.abs(value) < 0.005) return { arrow: "•", style: "flat" };
  return value > 0 ? { arrow: "▲", style: "up" } : { arrow: "▼", style: "down" };
}

function setPill(element, value, text) {
  const { arrow, style } = trendOf(value);
  element.hidden = false;
  element.classList.remove("up", "down", "flat");
  element.classList.add(style);
  element.textContent = `${arrow} ${text}`;
}

function profitPill(profit, cost) {
  const { arrow, style } = trendOf(profit);
  return `<span class="profit-pill ${style}">${arrow} ${escapeHtml(cost > 0 ? formatShare(profit / cost * 100) : installmentCurrency.format(profit))}</span>`;
}

// A round mark for each asset: what is written on it tells gold coins and currencies apart.
function assetBadge(asset) {
  const marks = {
    "gram-altin": "gr", "altin-22": "22", "altin-18": "18", "altin-14": "14", "has-altin": "24", "ceyrek-altin": "¼",
    "yarim-altin": "½", "tam-altin": "1", "ata-altin": "A", "resat-altin": "R", "gremse-altin": "2½", "besli-altin": "5",
    gumus: "Ag", platin: "Pt", paladyum: "Pd", usd: "$", eur: "€", gbp: "£", chf: "Fr"
  };
  const kind = ["gumus", "platin", "paladyum"].includes(asset.id) ? "silver"
    : asset.group === SAVING_GROUPS[0] ? "gold" : asset.group === SAVING_GROUPS[1] ? "currency" : "custom";
  const initials = asset.name.split(/\s+/).slice(0, 2).map(word => word[0] || "").join("").toLocaleUpperCase("tr");
  const mark = marks[asset.id] || (kind === "currency" ? asset.unit : initials);
  return `<span class="asset-badge ${kind}${mark.length > 2 ? " small" : ""}" aria-hidden="true">${escapeHtml(mark)}</span>`;
}

// A small line without axes, only for the direction. The figures stand beside it.
function sparkline(values, width = 96, height = 30) {
  if (values.length < 2) return "";
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const points = values.map((value, index) =>
    `${(index / (values.length - 1) * (width - 4) + 2).toFixed(1)} ${(height - 3 - (value - low) / span * (height - 6)).toFixed(1)}`);
  return `<svg class="sparkline ${values.at(-1) < values[0] ? "down" : "up"}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
    <path class="spark-area" d="M${points.join("L")}L${width - 2} ${height}L2 ${height}Z"/><path class="spark-line" d="M${points.join("L")}"/></svg>`;
}

function recentPrices(row, days = 30) {
  const today = localDate();
  const since = shiftDate(today, -days);
  return [
    ...Object.keys(savingPriceDays).filter(day => day >= since && day < today && savingPriceDays[day][row.assetId] > 0).sort()
      .map(day => savingPriceDays[day][row.assetId]),
    row.price
  ];
}

function groupValues(rows) {
  return SAVING_GROUPS.map(name => ({
    name,
    value: rows.filter(row => (savingAsset(row.assetId).group || SAVING_GROUPS[2]) === name).reduce((sum, row) => sum + row.value, 0)
  }));
}

function renderSavings() {
  const today = localDate();
  const { holdings, saleProfits } = calculateHoldings(savings);
  const portfolio = valueHoldings(holdings, savingSettings.prices, marketPrices);
  const owned = portfolio.rows.filter(row => row.quantity > 0).sort((a, b) => b.value - a.value);
  const change = todayChange(savings, owned, marketPrices, today);
  const canEdit = canEditWorkspace();

  document.getElementById("savingEmpty").hidden = savings.length > 0;
  document.getElementById("savingHero").hidden = savings.length === 0;
  document.querySelectorAll("#savingsView [data-open-saving]").forEach(button => { button.hidden = !canEdit; });
  document.querySelectorAll("#savingsView .goal-edit").forEach(element => { element.hidden = !canEdit; });
  document.getElementById("savingSellButton").hidden = !canEdit || owned.length === 0;

  recordPrices();
  renderSavingHero(portfolio, owned, change);
  renderSavingsPanel(portfolio, owned, change);
  renderSavingWarnings(owned);
  renderSavingGoal(portfolio);
  renderSavingCharts(portfolio, owned, change);
  renderHoldings(portfolio, owned);
  renderTargets(owned);
  renderSoldAssets(portfolio);
  renderCustomAssets();
  renderSavingAnalysis(portfolio, owned, saleProfits);
  renderSavingOptions();
  renderSavingHistory(saleProfits);
  renderPriceAlarms();
  renderMarketList();
  renderMarketStatus();
  renderSavingDetail(portfolio);
  refreshMarketPrices();
}

function renderSavingHero(portfolio, owned, change) {
  const format = value => installmentCurrency.format(value);
  const value = document.getElementById("savingsValue");
  value.textContent = format(portfolio.value);
  // A short flash when prices move the total while the page is open.
  if (lastSavingsValue != null && Math.abs(lastSavingsValue - portfolio.value) > 0.005) {
    value.classList.remove("rose", "fell");
    void value.offsetWidth;
    value.classList.add(portfolio.value > lastSavingsValue ? "rose" : "fell");
  }
  lastSavingsValue = portfolio.value;
  document.getElementById("savingsCost").textContent = format(portfolio.cost);
  document.getElementById("savingsProfit").textContent = formatProfit(portfolio.profit, portfolio.cost);
  document.getElementById("savingsRealized").textContent = formatProfit(portfolio.realized, 0);

  const pill = document.getElementById("savingToday");
  pill.hidden = !change;
  if (change) setPill(pill, change.amount, `${formatProfit(change.amount, 0)} (${formatShare(change.percent)}) bugün`);

  const today = localDate();
  const since = shiftDate(today, -30);
  const firstPriceDay = Object.keys(savingPriceDays).sort()[0];
  const start = firstPriceDay > since ? firstPriceDay : since;
  const history = firstPriceDay && start < today ? portfolioHistory(savings, savingPriceDays, start, today, portfolio, 40) : [];
  document.getElementById("savingSpark").innerHTML = history.length > 1
    ? `${sparkline(history.map(point => point.value), 150, 54)}<small>son ${daysUntil(today, start)} gün</small>` : "";

  renderMixBar(document.getElementById("savingMix"), owned);

  const { "gram-altin": gold, usd, eur } = marketPrices?.prices || {};
  const number = (amount, digits) => Privacy.isHidden() ? "•••" : new Intl.NumberFormat("tr-TR", { maximumFractionDigits: digits }).format(amount);
  const equivalents = [
    [gold, 1, "gram altın"], [usd, 0, "dolar"], [eur, 0, "euro"]
  ].filter(([price]) => price > 0).map(([price, digits, name]) => `<span>≈ <b>${number(portfolio.value / price, digits)}</b> ${name}</span>`);
  const element = document.getElementById("savingEquivalents");
  element.hidden = !(portfolio.value > 0 && equivalents.length);
  element.innerHTML = equivalents.join("");
}

// The distribution in one bar, in the colors of the donut.
function renderMixBar(container, owned) {
  const total = owned.reduce((sum, row) => sum + row.value, 0);
  const parts = total > 0 ? savingDonutParts(owned) : [];
  container.hidden = parts.length === 0;
  container.setAttribute("aria-label", parts.map(part => `${part.name} ${sharePercent(part.value, total)}`).join(", "));
  container.innerHTML = parts.map(part =>
    `<span style="flex-grow: ${Math.max(part.value / total, 0.012)}; background: ${part.color}" title="${escapeHtml(part.name)}"></span>`).join("");
}

function renderSavingsPanel(portfolio, owned, change) {
  document.getElementById("savingsPanel").hidden = portfolio.value <= 0;
  document.getElementById("savingsPanelValue").textContent = installmentCurrency.format(portfolio.value);
  document.getElementById("savingsPanelProfit").textContent = `Kâr / zarar ${formatProfit(portfolio.profit, portfolio.cost)}`;
  renderMixBar(document.getElementById("savingsPanelMix"), owned);
  const pill = document.getElementById("savingsPanelToday");
  pill.hidden = !change;
  if (change) setPill(pill, change.amount, `${formatShare(change.percent)} bugün`);
}

function renderSavingWarnings(owned) {
  const today = localDate();
  const stale = owned.filter(row => row.source !== "market" && daysUntil(today, row.priceDate) > STALE_PRICE_DAYS);
  const container = document.getElementById("savingWarnings");
  container.hidden = stale.length === 0;
  container.innerHTML = stale.slice(0, 3).map(row => `<div class="note-row warn"><i>!</i>
    <p>${escapeHtml(savingAsset(row.assetId).name)} fiyatı ${daysUntil(today, row.priceDate)} gündür aynı; toplam değer yanlış olabilir.
    <button type="button" data-holding-open="${escapeHtml(row.assetId)}">Fiyatı güncelle</button></p></div>`).join("");
}

function goalRing(percent) {
  const length = 2 * Math.PI * 42;
  const filled = Math.min(Math.max(percent, 0), 100) / 100 * length;
  return `<svg viewBox="0 0 100 100"><circle class="ring-track" cx="50" cy="50" r="42"/>
    ${filled > 0 ? `<circle class="ring-value" cx="50" cy="50" r="42" stroke-dasharray="${filled.toFixed(1)} ${length.toFixed(1)}" transform="rotate(-90 50 50)"/>` : ""}
    <text x="50" y="56" text-anchor="middle">${percent >= 100 ? "✓" : `%${Math.floor(percent + 1e-9)}`}</text></svg>`;
}

function renderSavingGoal(portfolio) {
  const format = value => installmentCurrency.format(value);
  const byId = id => document.getElementById(id);
  const today = localDate();
  const goal = Number(savingSettings.goal) || 0;
  const { goalName, goalMonth, monthlyTarget } = savingSettings;
  const percent = goal > 0 ? portfolio.value / goal * 100 : 0;
  const missing = goal - portfolio.value;
  byId("savingGoalRing").hidden = !goal;
  byId("savingGoalRing").innerHTML = goal ? goalRing(percent) : "";
  byId("savingGoalRing").classList.toggle("done", percent >= 100);
  byId("savingGoalTitle").textContent = goalName || (goal ? "Birikim hedefin" : "Bir hedef koy");

  const lines = [];
  if (!goal) lines.push("Ne kadar biriktirmek istediğini yaz; ne kadar yol aldığını burada gör.");
  else if (missing <= 0) lines.push(`Tebrikler, ${format(goal)} hedefine ulaştın!`);
  else {
    lines.push(`${format(portfolio.value)} / ${format(goal)} · ${format(missing)} kaldı`);
    const monthsLeft = goalMonth ? monthsBetween(today.slice(0, 7), goalMonth) : 0;
    if (goalMonth) lines.push(monthsLeft > 0
      ? `${longMonthLabel(goalMonth)} için her ay ${format(missing / monthsLeft)} eklemen gerekiyor.`
      : `${longMonthLabel(goalMonth)} için süre doldu; hedef ayını değiştirebilirsin.`);
    const pace = monthsToGoal(savings, missing, today);
    if (pace && pace.months <= 600) {
      const arrival = monthOffset(today.slice(0, 7), pace.months);
      lines.push(`Ayda ortalama ${format(pace.monthly)} ekliyorsun; bu hızla ${longMonthLabel(arrival)} gibi ulaşırsın${monthsLeft > 0 ? arrival <= goalMonth ? ", zamanında" : ", hedeften geç" : ""}.`);
    }
  }
  byId("savingGoalProgress").innerHTML = `${goal > 0 ? `<div class="milestones" aria-hidden="true">${[25, 50, 75, 100].map(step =>
    `<span class="${percent >= step ? "reached" : ""}">%${step}</span>`).join("")}</div>` : ""}
    ${lines.map(line => `<p>${escapeHtml(line)}</p>`).join("")}`;

  const target = Number(monthlyTarget) || 0;
  const added = monthlyFlows(savings, today, 1)[0].bought;
  byId("savingMonthGoal").innerHTML = target > 0
    ? `<p class="month-goal"><span>Bu ay ${escapeHtml(format(added))} / ${escapeHtml(format(target))}</span><strong>${added >= target ? "Tamam ✓" : `${escapeHtml(format(target - added))} kaldı`}</strong></p>
       <div class="category-bar"><span style="width: ${Math.min(added / target * 100, 100)}%"></span></div>` : "";

  [["savingGoal", goal || ""], ["savingGoalName", goalName || ""], ["savingGoalMonth", goalMonth || ""], ["savingMonthlyTarget", target || ""]]
    .forEach(([id, value]) => { if (!byId("savingGoalForm").contains(document.activeElement)) byId(id).value = value; });
}

function renderHoldings(portfolio, owned) {
  const format = value => installmentCurrency.format(value);
  const order = document.getElementById("holdingSort").value;
  const isToday = marketPrices?.updatedAt.slice(0, 10) === localDate();
  const dailyChange = row => row.source === "market" && isToday ? marketPrices.details?.[row.assetId]?.change : undefined;
  const compare = {
    value: (a, b) => b.value - a.value,
    profit: (a, b) => b.profit - a.profit,
    percent: (a, b) => b.profit / (b.cost || 1) - a.profit / (a.cost || 1),
    today: (a, b) => (dailyChange(b) ?? -Infinity) - (dailyChange(a) ?? -Infinity) || 0,
    name: (a, b) => savingAsset(a.assetId).name.localeCompare(savingAsset(b.assetId).name, "tr")
  }[order];
  const colors = new Map(savingDonutParts(owned).map(part => [part.id, part.color]));
  document.getElementById("holdingList").innerHTML = [...owned].sort(compare).map(row => {
    const asset = savingAsset(row.assetId);
    const change = dailyChange(row);
    const trend = change == null ? null : trendOf(change);
    const goal = Number(savingSettings.quantityGoals?.[row.assetId]) || 0;
    const note = savingSettings.assetNotes?.[row.assetId];
    return `<button type="button" class="holding-card" data-holding="${escapeHtml(row.assetId)}" data-holding-open="${escapeHtml(row.assetId)}">
      ${assetBadge(asset)}
      <span class="holding-name"><strong>${escapeHtml(asset.name)}</strong><small>${escapeHtml(formatQuantity(row.quantity, asset.unit))} · ${escapeHtml(format(row.price))}${row.source === "entered" ? " (senin fiyatın)" : ""}</small></span>
      <span class="holding-spark">${sparkline(recentPrices(row))}</span>
      <span class="holding-value"><strong>${escapeHtml(format(row.value))}</strong><span>${profitPill(row.profit, row.cost)}</span></span>
      <span class="holding-foot"><span class="category-bar"><span style="width: ${portfolio.value > 0 ? row.value / portfolio.value * 100 : 0}%; background: ${colors.get(row.assetId) || OTHER_COLOR}"></span></span>
        <small>${[
          `Payı ${sharePercent(row.value, portfolio.value)}`,
          ...(trend ? [`bugün ${trend.arrow} ${formatShare(change)}`] : []),
          ...(goal ? [row.quantity >= goal ? "hedef tamam ✓" : `hedefin %${Math.floor(row.quantity / goal * 100)} kadarı`] : []),
          ...(note ? [escapeHtml(note)] : [])
        ].join(" · ")}</small></span>
    </button>`;
  }).join("") || '<p class="empty-list">Elinde varlık yok. İlk alımını "Alış" düğmesiyle ekle.</p>';
}

function renderTargets(owned) {
  const targets = savingSettings.targetMix || {};
  const hasTargets = SAVING_GROUPS.some(name => targets[name] > 0);
  const format = value => installmentCurrency.format(value);
  const container = document.getElementById("savingTargets");
  const inputs = document.getElementById("savingTargetInputs");
  if (!inputs.childElementCount) {
    inputs.innerHTML = SAVING_GROUPS.map(name => `<label class="input-field"><span>${name} (%)</span>
      <input data-target-group="${name}" type="number" min="0" max="100" step="1" inputmode="numeric" placeholder="0" /></label>`).join("");
  }
  if (!inputs.contains(document.activeElement)) {
    inputs.querySelectorAll("input").forEach(input => { input.value = targets[input.dataset.targetGroup] || ""; });
  }
  container.innerHTML = hasTargets ? compareWithTargets(groupValues(owned), targets).map(group => {
    const isClose = Math.abs(group.share - group.target) < 3;
    const advice = isClose ? "Yerinde ✓" : group.difference > 0 ? `${format(group.difference)} fazla` : `${format(-group.difference)} eksik`;
    return `<div><span>${escapeHtml(group.name)}</span><strong>${escapeHtml(advice)}</strong>
      <div class="category-bar target-bar"><span style="width: ${Math.min(group.share, 100)}%"></span><i style="left: ${Math.min(group.target, 100)}%"></i></div>
      <small>Şimdi %${Math.round(group.share)} · hedef %${group.target}</small></div>`;
  }).join("") : '<p class="monthly-cash-note">Örneğin "%60 altın, %40 döviz" gibi bir hedef yaz; hangisinden ne kadar eksik olduğunu burada gör.</p>';
}

function renderSoldAssets(portfolio) {
  const sold = portfolio.rows.filter(row => row.quantity <= 0 && savings.some(record => record.assetId === row.assetId));
  document.getElementById("soldAssets").hidden = sold.length === 0;
  document.getElementById("soldAssetList").innerHTML = sold.sort((a, b) => b.realized - a.realized).map(row => {
    const asset = savingAsset(row.assetId);
    return `<div class="data-row">${assetBadge(asset)}<div class="data-row-main"><div class="data-row-title">${escapeHtml(asset.name)}</div>
      <div class="data-row-meta">Son satış ${escapeHtml(formatDay(row.lastDate))}</div></div>
      <span class="data-row-amount ${profitClass(row.realized)}">${escapeHtml(formatProfit(row.realized, 0))}</span></div>`;
  }).join("");
}

function renderCustomAssets() {
  const assets = savingSettings.customAssets || [];
  document.getElementById("customAssets").hidden = assets.length === 0 || !canEditWorkspace();
  document.getElementById("customAssetList").innerHTML = assets.map(asset => {
    const isUsed = savings.some(record => record.assetId === asset.id);
    const id = escapeHtml(asset.id);
    return `<div class="data-row">${assetBadge({ ...asset, group: SAVING_GROUPS[2] })}<div class="data-row-main"><div class="data-row-title">${escapeHtml(asset.name)}</div>
      <div class="data-row-meta">Birimi ${escapeHtml(asset.unit || "yok")}${isUsed ? "" : " · kullanılmıyor"}</div></div>
      <div class="row-actions"><button class="table-action" type="button" data-rename-asset="${id}">Adını değiştir</button>
      ${isUsed ? "" : `<button class="table-action delete" type="button" data-remove-asset="${id}">Sil</button>`}</div></div>`;
  }).join("");
}

function factTile(label, value, detail = "", style = "") {
  return `<div><span>${escapeHtml(label)}</span><strong class="${style}">${escapeHtml(value)}</strong>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</div>`;
}

function renderSavingAnalysis(portfolio, owned, saleProfits) {
  const format = value => installmentCurrency.format(value);
  const today = localDate();
  const style = value => value < -0.005 ? "expense" : "income";
  const total = portfolio.profit + portfolio.realized;
  const yearly = annualReturn(savings, portfolio.value, today);
  const byProfit = [...owned].sort((a, b) => b.profit - a.profit);
  const [best, worst] = [byProfit[0], byProfit.at(-1)];
  const streak = savingStreak(savings, today);
  const fees = savings.reduce((sum, record) => sum + (Number(record.fee) || 0), 0);
  const firstDay = Object.keys(savingPriceDays).sort()[0];
  const highest = firstDay && firstDay < today
    ? portfolioHistory(savings, savingPriceDays, firstDay, today, portfolio, 400).reduce((top, point) => point.value > top.value ? point : top) : null;
  document.getElementById("savingFacts").innerHTML = savings.length ? [
    factTile("Toplam kazanç", formatProfit(total, 0), "elindekiler + satışlar", style(total)),
    factTile("Yıllık getiri", yearly == null ? "Henüz erken" : `${yearly < 0 ? "−" : ""}${formatShare(yearly)}`, yearly == null ? "ilk alıştan 3 ay sonra görünür" : "alış tarihlerine göre", yearly == null ? "" : style(yearly)),
    ...(best?.profit > 0.005 ? [factTile("En çok kazandıran", savingAsset(best.assetId).name, formatProfit(best.profit, best.cost), "")] : []),
    ...(worst?.profit < -0.005 ? [factTile("En çok kaybettiren", savingAsset(worst.assetId).name, formatProfit(worst.profit, worst.cost), "")] : []),
    factTile("Üst üste birikim", streak ? `${streak} ay` : "Ara verdin", streak ? "her ay alış yaptın" : "bu ay bir alışla yeniden başla"),
    ...(highest ? [factTile("En yüksek değer", format(highest.value), highest.date === today ? "bugün!" : formatDay(highest.date))] : []),
    ...(fees > 0 ? [factTile("Ödediğin masraf", format(fees), "işçilik ve komisyon")] : []),
    factTile("İşlem sayısı", String(savings.length), `${savings.filter(record => record.side === "sell").length} satış`)
  ].join("") : '<p class="empty-list">Birikim ekledikçe karnen burada oluşur.</p>';

  const months = monthlyFlows(savings, today);
  const bought = months.reduce((sum, item) => sum + item.bought, 0);
  const sold = months.reduce((sum, item) => sum + item.sold, 0);
  const active = months.slice(Math.max(0, months.findIndex(item => item.bought > 0)));
  document.getElementById("savingMonthsSummary").textContent = bought > 0
    ? `12 ayda ${format(bought)} aldın${sold > 0 ? `, ${format(sold)} sattın` : ""}. Aylık ortalama alış ${format(bought / active.length)}.` : "Son 12 ayda alış yok.";

  const years = yearlySavings(savings, saleProfits);
  document.getElementById("savingYears").innerHTML = years.length ? savingTable(["Yıl", "Alış", "Satış", "Satış kârı"], years.map(year =>
    [year.year, format(year.bought), format(year.sold), formatProfit(year.realized, 0)])) : '<p class="empty-list">Henüz işlem yok.</p>';
  const places = purchasePlaces(savings);
  document.getElementById("savingPlacePanel").hidden = !places.some(place => place.name);
  document.getElementById("savingPlaceList").innerHTML = savingTable(["Yer", "Alış", "Tutar", "Masraf"], places.map(place =>
    [place.name || "Belirtilmemiş", String(place.count), format(place.total), format(place.fees)]));

  const monthlyInput = document.getElementById("projectMonthly");
  if (!monthlyInput.value && document.activeElement !== monthlyInput) {
    monthlyInput.value = Number(savingSettings.monthlyTarget) || Math.round(bought / (active.length || 1)) || "";
  }
  renderSavingSimulations(portfolio);
}

function savingTable(headings, rows) {
  return `<table><thead><tr>${headings.map(text => `<th>${escapeHtml(text)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map(text => `<td>${escapeHtml(text)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function renderSavingSimulations(portfolio = currentPortfolio()) {
  const format = value => installmentCurrency.format(value);
  const value = id => Number(document.getElementById(id).value) || 0;
  const shock = value("shockRange");
  document.getElementById("shockLabel").textContent = shock === 0 ? "aynı kalırsa" : `%${Math.abs(shock)} ${shock < 0 ? "düşerse" : "artarsa"}`;
  const shocked = portfolio.value * (1 + shock / 100);
  document.getElementById("shockResult").textContent =
    `Birikimin ${format(shocked)} olur, kâr / zararın ${formatProfit(shocked - portfolio.cost, portfolio.cost)}.`;
  document.getElementById("projectResult").innerHTML = [1, 3, 5, 10].map(years => factTile(
    `${years} yıl sonra`, currency.format(projectSavings(portfolio.value, Math.max(0, value("projectMonthly")), Math.max(-50, value("projectGrowth")), years)),
    `${currency.format(Math.max(0, value("projectMonthly")) * years * 12)} eklemiş olursun`)).join("");
}

function filteredSavings() {
  const value = id => document.getElementById(id).value;
  const words = normalizeText(value("savingSearch")).split(/\s+/).filter(Boolean);
  const order = value("savingSort");
  const total = record => record.quantity * record.unitPrice;
  return savings
    .filter(record => value("savingAssetFilter") === "all" || record.assetId === value("savingAssetFilter"))
    .filter(record => value("savingSideFilter") === "all" || record.side === value("savingSideFilter"))
    .filter(record => value("savingYearFilter") === "all" || record.date.startsWith(value("savingYearFilter")))
    .filter(record => {
      const text = normalizeText([savingAsset(record.assetId).name, record.place, record.note, formatDay(record.date)].join(" "));
      return words.every(word => text.includes(word));
    })
    .sort((a, b) => order === "amount" ? total(b) - total(a)
      : order === "old" ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date));
}

function renderTradeRow(record, saleProfits, withActions) {
  const format = value => installmentCurrency.format(value);
  const asset = savingAsset(record.assetId);
  const isSale = record.side === "sell";
  const id = escapeHtml(record.id);
  const details = [
    formatDay(record.date),
    `${formatQuantity(record.quantity, asset.unit)} × ${format(record.unitPrice)}`,
    ...(record.place ? [record.place] : []),
    ...(record.fee ? [`masraf ${format(record.fee)}`] : []),
    ...(record.cashTaken ? ["nakitten"] : []),
    ...(record.note ? [record.note] : [])
  ];
  const profit = saleProfits.get(record.id);
  return `<div class="data-row saving-row">
    <span class="trade-mark ${isSale ? "sell" : "buy"}" aria-hidden="true">${isSale ? "↑" : "↓"}</span>
    <div class="data-row-main">
      <div class="data-row-title">${escapeHtml(asset.name)} <span class="trade-side">${isSale ? "satış" : "alış"}</span></div>
      <div class="data-row-meta">${escapeHtml(details.join(" · "))}</div>
    </div>
    <span class="data-row-amount">${escapeHtml(format(record.quantity * record.unitPrice))}${profit == null ? "" : `<small class="transaction-detail amount-cell ${profitClass(profit)}">${escapeHtml(formatProfit(profit, 0))}</small>`}</span>
    ${withActions && canEditWorkspace() ? `<div class="row-actions">
      <button class="table-action" type="button" data-repeat-saving="${id}">Tekrarla</button>
      <button class="table-action" type="button" data-edit-saving="${id}">Düzenle</button>
      <button class="table-action delete" type="button" data-delete-saving="${id}">Sil</button>
    </div>` : ""}
  </div>`;
}

function renderSavingHistory(saleProfits = calculateHoldings(savings).saleProfits) {
  const format = value => installmentCurrency.format(value);
  const records = filteredSavings();
  const sum = side => records.filter(record => (record.side === "sell") === (side === "sell"))
    .reduce((total, record) => total + record.quantity * record.unitPrice, 0);
  document.getElementById("savingHistoryTotals").textContent = records.length
    ? [`${records.length} işlem`, ...(sum("buy") ? [`alış ${format(sum("buy"))}`] : []), ...(sum("sell") ? [`satış ${format(sum("sell"))}`] : [])].join(" · ") : "";
  document.getElementById("savingCsv").hidden = records.length === 0;
  const byMonth = document.getElementById("savingSort").value !== "amount";
  let month = "";
  document.getElementById("savingHistory").innerHTML = records.slice(0, shownSavings).map(record => {
    const isNewMonth = byMonth && record.date.slice(0, 7) !== month;
    month = record.date.slice(0, 7);
    return `${isNewMonth ? `<h3 class="history-month">${escapeHtml(longMonthLabel(month))}</h3>` : ""}${renderTradeRow(record, saleProfits, true)}`;
  }).join("") || `<p class="empty-list">${savings.length ? "Bu filtreye uygun işlem yok." : "Henüz alış veya satış yok."}</p>`;
  const more = document.getElementById("savingMore");
  more.hidden = records.length <= shownSavings;
  more.textContent = `Daha fazla göster (${records.length - shownSavings} işlem daha)`;
}

// Prices are public, so they stay readable when amounts are hidden.
function renderMarketList() {
  const prices = marketPrices?.prices || {};
  const words = normalizeText(document.getElementById("marketSearch").value).split(/\s+/).filter(Boolean);
  const held = new Set(calculateHoldings(savings).holdings.filter(item => item.quantity > 0).map(item => item.assetId));
  const assets = SAVING_ASSETS.filter(asset => prices[asset.id])
    .filter(asset => words.every(word => normalizeText(`${asset.name} ${asset.unit}`).includes(word)))
    .sort((a, b) => held.has(b.id) - held.has(a.id));
  const format = value => installmentCurrency.plain(value);
  document.getElementById("marketList").innerHTML = assets.length ? `<div class="market-head" aria-hidden="true"><span>Varlık</span><span>Alış / satış</span><span>Bugün</span></div>${assets.map(asset => {
    const { selling, change } = marketPrices.details?.[asset.id] || {};
    const trend = trendOf(change || 0);
    const gap = selling ? (selling / prices[asset.id] - 1) * 100 : null;
    return `<button type="button" class="market-row" data-market-asset="${asset.id}" aria-label="${escapeHtml(asset.name)} için alarm kur">
      ${assetBadge(asset)}<span class="market-name"><strong>${escapeHtml(asset.name)}${held.has(asset.id) ? ' <em>sende var</em>' : ""}</strong>${gap == null ? "" : `<small>alış-satış farkı ${formatShare(gap)}</small>`}</span>
      <span class="market-price"><strong>${escapeHtml(format(prices[asset.id]))}</strong>${selling ? `<small>${escapeHtml(format(selling))}</small>` : ""}</span>
      ${change == null ? "<span></span>" : `<span class="profit-pill ${trend.style}">${trend.arrow} ${formatShare(change)}</span>`}
    </button>`;
  }).join("")}<p class="monthly-cash-note">Alarm kurmak için bir satıra dokun.</p>`
    : `<p class="empty-list">${words.length ? "Aradığın fiyat bulunamadı." : "Fiyatlar henüz alınamadı."}</p>`;
}

function setSavingTab(tab, { focus = false } = {}) {
  savingTab = tab;
  document.querySelectorAll("[data-saving-tab]").forEach(button => {
    const isActive = button.dataset.savingTab === tab;
    button.setAttribute("aria-selected", String(isActive));
    button.tabIndex = isActive ? 0 : -1;
    if (isActive && focus) button.focus();
  });
  document.querySelectorAll("[data-saving-part]").forEach(part => { part.hidden = part.dataset.savingPart !== tab; });
  if (tab === "market") refreshMarketPrices();
}

function openSavingDetail(assetId) {
  detailAssetId = assetId;
  const row = currentPortfolio().rows.find(item => item.assetId === assetId);
  if (!row) return;
  const byId = id => document.getElementById(id);
  byId("detailShare").value = 100;
  byId("detailSimPrice").value = Number(row.price.toFixed(4));
  byId("detailForm").querySelector("[data-price-input]").value = Number(row.price.toFixed(4));
  byId("detailGoalInput").value = savingSettings.quantityGoals?.[assetId] || "";
  byId("detailNote").value = savingSettings.assetNotes?.[assetId] || "";
  // Shown first: the chart needs a width.
  if (!byId("savingDetail").open) byId("savingDetail").showModal();
  byId("savingDetail").scrollTop = 0;
  renderSavingDetail();
}

// The fields are filled when the sheet opens and then left alone, so that new prices do not
// overwrite what is being typed.
function renderSavingDetail(portfolio = currentPortfolio()) {
  const byId = id => document.getElementById(id);
  const sheet = byId("savingDetail");
  if (!sheet.open) return;
  const row = portfolio.rows.find(item => item.assetId === detailAssetId);
  if (!row || !(row.quantity > 0)) {
    sheet.close();
    return;
  }
  const format = value => installmentCurrency.format(value);
  const asset = savingAsset(detailAssetId);
  const today = localDate();
  const canEdit = canEditWorkspace();
  const average = row.cost / row.quantity;
  const stats = assetStats(savings, savingPriceDays, detailAssetId, today);
  byId("detailBadge").innerHTML = assetBadge(asset);
  byId("detailName").textContent = asset.name;
  byId("detailQuantity").textContent = formatQuantity(row.quantity, asset.unit);
  byId("detailValue").textContent = format(row.value);
  byId("detailProfit").innerHTML = `${profitPill(row.profit, row.cost)} <small>${escapeHtml(formatProfit(row.profit, 0))}</small>`;
  sheet.querySelectorAll("[data-detail-open]").forEach(button => {
    button.hidden = !canEdit || button.dataset.detailOpen === "alarm" && !asset.symbol;
  });

  const source = { entered: "Girdiğin fiyat", market: "Otomatik alış fiyatı", trade: "Son işlemindeki fiyat" }[row.source];
  const gap = (row.price / average - 1) * 100;
  const facts = [
    ["Şimdiki fiyat", format(row.price), `${source}, ${formatDay(row.priceDate)}`],
    ["Ortalama maliyetin", format(average), Math.abs(gap) < 0.05 ? "fiyatla aynı" : `fiyat %${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 }).format(Math.abs(gap))} ${gap > 0 ? "üstünde" : "altında"}`],
    ["Toplam maliyet", format(row.cost), ""],
    ["Elinde", `${daysUntil(today, stats.heldSince)} gündür`, formatDay(stats.heldSince)],
    ["En ucuz / en pahalı alışın", `${format(stats.lowestPaid)} / ${format(stats.highestPaid)}`, ""],
    ...(stats.prices.length > 1 ? [["Son 1 yılda gördüğü", `${format(Math.min(stats.low.price, row.price))} – ${format(Math.max(stats.high.price, row.price))}`, "kayıtlı günlere göre"]] : []),
    ...(Math.abs(row.realized) > 0.005 ? [["Satışlardan", formatProfit(row.realized, 0), ""]] : [])
  ];
  byId("detailFacts").innerHTML = facts.map(([name, value, detail]) =>
    `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)}${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</dd></div>`).join("");

  const goal = Number(savingSettings.quantityGoals?.[detailAssetId]) || 0;
  byId("detailGoal").innerHTML = goal ? `<p class="month-goal"><span>Hedef ${escapeHtml(formatQuantity(goal, asset.unit))}</span><strong>${row.quantity >= goal ? "Tamam ✓"
    : `${escapeHtml(formatQuantity(Number((goal - row.quantity).toFixed(6)), asset.unit))} kaldı (${escapeHtml(format((goal - row.quantity) * row.price))})`}</strong></p>
    <div class="category-bar"><span style="width: ${Math.min(row.quantity / goal * 100, 100)}%"></span></div>` : "";

  byId("detailForm").querySelectorAll("input").forEach(input => { input.disabled = !canEdit; });
  byId("detailForm").querySelector('[type="submit"]').hidden = !canEdit;
  byId("detailForm").querySelector("[data-save-price]").hidden = !canEdit;
  byId("detailForm").querySelector("[data-save-price]").textContent = asset.symbol && row.source !== "entered" ? "Kendi fiyatımı kullan" : "Fiyatı güncelle";
  byId("detailForm").querySelector("[data-auto-price]").hidden = !(canEdit && asset.symbol && row.source === "entered");
  byId("detailGoalLabel").textContent = asset.unit ? `Hedef miktar (${asset.unit})` : "Hedef miktar";

  const own = savings.filter(record => record.assetId === detailAssetId).sort((a, b) => b.date.localeCompare(a.date));
  const { saleProfits } = calculateHoldings(savings);
  byId("detailTrades").innerHTML = own.slice(0, 4).map(record => renderTradeRow(record, saleProfits, false)).join("");
  byId("detailAllTrades").textContent = own.length > 4 ? `Hepsini gör (${own.length})` : "İşlemlerde göster";
  renderSaleSimulation(row);
  drawAssetPrice(row, stats.prices, average);
}

function renderSaleSimulation(row = currentPortfolio().rows.find(item => item.assetId === detailAssetId)) {
  const share = Number(document.getElementById("detailShare").value) / 100;
  const price = Number(document.getElementById("detailSimPrice").value);
  const quantity = row.quantity * share;
  const { proceeds, profit } = simulateSale(row, quantity, price);
  document.getElementById("detailShareLabel").textContent = `%${Math.round(share * 100)} · ${formatQuantity(Number(quantity.toFixed(4)), savingAsset(row.assetId).unit)}`;
  document.getElementById("detailSale").textContent = price > 0
    ? `Eline ${installmentCurrency.format(proceeds)} geçer, bunun kâr / zararı ${formatProfit(profit, row.cost * share)}.` : "Bir fiyat yaz.";
}

function closeSavingSheets() {
  ["savingSheet", "savingDetail"].forEach(id => {
    const sheet = document.getElementById(id);
    if (sheet.open) sheet.close();
  });
}

async function shareSavings() {
  const portfolio = currentPortfolio();
  const format = value => installmentCurrency.format(value);
  await shareText([
    `Birikim özeti, ${formatDay(localDate())}`, `Toplam değer: ${format(portfolio.value)}`,
    `Kâr / zarar: ${formatProfit(portfolio.profit, portfolio.cost)}`,
    ...portfolio.rows.filter(row => row.quantity > 0).sort((a, b) => b.value - a.value).map(row => {
      const asset = savingAsset(row.assetId);
      return `${asset.name}: ${formatQuantity(row.quantity, asset.unit)}, ${format(row.value)}`;
    })
  ].join("\n"));
}

function bindSavingView() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  on("savingTabs", "click", event => {
    const button = event.target.closest("[data-saving-tab]");
    if (button) setSavingTab(button.dataset.savingTab);
  });
  on("savingTabs", "keydown", event => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const tabs = [...document.querySelectorAll("[data-saving-tab]")].map(button => button.dataset.savingTab);
    setSavingTab(tabs[(tabs.indexOf(savingTab) + step + tabs.length) % tabs.length], { focus: true });
  });
  on("holdingSort", "change", renderSavings);
  ["savingAssetFilter", "savingSideFilter", "savingYearFilter", "savingSort", "savingSearch"].forEach(id =>
    on(id, id === "savingSearch" ? "input" : "change", () => {
      shownSavings = SAVING_HISTORY_PAGE;
      renderSavingHistory();
    }));
  on("savingMore", "click", () => {
    shownSavings += SAVING_HISTORY_PAGE;
    renderSavingHistory();
  });
  on("savingCsv", "click", () => downloadSavingList(filteredSavings()));
  on("shareSavings", "click", shareSavings);
  on("marketSearch", "input", renderMarketList);
  on("shockRange", "input", () => renderSavingSimulations());
  on("projectMonthly", "input", () => renderSavingSimulations());
  on("projectGrowth", "input", () => renderSavingSimulations());
  on("detailShare", "input", () => renderSaleSimulation());
  on("detailSimPrice", "input", () => renderSaleSimulation());
  on("detailAllTrades", "click", () => {
    document.getElementById("savingAssetFilter").value = detailAssetId;
    closeSavingSheets();
    setSavingTab("history");
    renderSavingHistory();
  });
  ["savingSheet", "savingDetail"].forEach(id => on(id, "click", event => {
    // A click outside the sheet lands on the dialog element itself.
    if (id === "savingDetail" && event.target === event.currentTarget || event.target.closest("[data-close-sheet]")) event.currentTarget.close();
  }));
  window.addEventListener("hashchange", () => {
    if (location.hash !== "#savings") closeSavingSheets();
  });
  setSavingTab(savingTab);
}
