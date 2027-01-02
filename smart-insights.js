// The insight cards, the lines under sections, and the "ask your account" window.
// What they say is calculated in notifier/advisor.js; nothing leaves the device.

const SMART_PAGES = ["dashboard", "transactions", "recurring", "planned", "calendar", "debts", "cards", "savings", "categories", "reports", "tools", "percentage", "notifications", "settings", "sharing", "help"];
// For pages that are about the app rather than the records.
const SMART_TIPS = {
  sharing: { tone: "", title: "Önce yalnızca görüntüleme yetkisi ver", text: "Karşındaki kişi kayıtlarını görür ama değiştiremez. Birlikte girmeye başlayınca yetkiyi yükseltebilirsin.", why: "Genel bir öneridir; kayıtlarına bakılmaz." },
  help: { tone: "", title: "Aramak yerine sor", text: "\"Markete ne kadar harcadım?\" ya da \"Borcum ne zaman biter?\" diye yaz; yanıtı kayıtlarından çıksın.", why: "Yanıtlar kayıtlarından hesaplanır." }
};
// Where each section line goes.
const SECTION_LINES = {
  upcomingTotals: "#upcomingTotals", cashFlowChart: "#cashFlowChart", categoryDonutLine: "#categoryPanel .category-layout",
  paceDetail: "#paceDetail", netWorthPanelDetail: "#netWorthPanelDetail", savingsPanelLine: "#savingsPanel .savings-panel-line",
  overdueNote: "#overduePanel .section-heading"
};
const SPARK_ICON = '<svg class="icon" aria-hidden="true"><use href="#icon-spark"/></svg>';
const smartPosition = {};
const smartMarkup = {};
let smartInsights = {};
let smartState = null;

// Read once per render; questions and entry hints use the same records.
function smartData() {
  return {
    ledger: currentLedger(), categories, cards, savings,
    holdings: savingsLoaded ? currentPortfolio().rows.filter(row => row.quantity > 0) : [],
    goal: Number(savingSettings.goal) || 0,
    netWorthDays: Object.fromEntries(Object.entries(netWorthDays).map(([date, day]) => [date, (day.cash || 0) + day.savings - day.debt])),
    assetName: id => savingAssets().find(asset => asset.id === id)?.name || "bu varlık",
    today: localDate(),
    format: value => currency.format(value)
  };
}

function createSmartCards() {
  SMART_PAGES.forEach(page => {
    const card = htmlElement("section", { className: "smart-card" });
    card.dataset.smart = page;
    card.hidden = true;
    card.setAttribute("aria-label", "Akıllı içgörü");
    document.querySelector(`#${page}View > .${page === "dashboard" ? "hero" : "page-heading"}`).after(card);
  });
  Object.entries(SECTION_LINES).forEach(([key, selector]) => {
    const line = htmlElement("p", { className: "smart-line" });
    line.dataset.smartLine = key;
    line.hidden = true;
    document.querySelector(selector).after(line);
  });
}

function renderSmartInsights() {
  const data = smartData();
  const facts = collectFacts(data);
  smartState = { data, facts };
  smartInsights = Object.fromEntries(SMART_PAGES.map(page => [page, SMART_TIPS[page] ? [SMART_TIPS[page]] : buildPageInsights(page, data, facts)]));
  SMART_PAGES.forEach(renderSmartCard);
  const lines = buildSectionInsights(data, facts);
  Object.keys(SECTION_LINES).forEach(key => {
    const line = document.querySelector(`[data-smart-line="${key}"]`);
    line.hidden = !lines[key];
    if (lines[key]) line.innerHTML = `${SPARK_ICON}<span>${escapeHtml(lines[key])}</span>`;
  });
  updateEntryInsights();
}

function smartScore() {
  const score = budgetScore(smartState.facts);
  const briefing = buildBriefing(smartState.data, smartState.facts);
  if (!score && !briefing) return "";
  const level = score && (score.score >= 60 ? "good" : score.score >= 40 ? "warn" : "bad");
  return `<div class="smart-summary">
    ${score ? `<div class="score-ring ${level}" style="--score: ${score.score}" role="img" aria-label="Bütçe puanı 100 üzerinden ${score.score}"><strong>${score.score}</strong><small>${score.label}</small></div>` : ""}
    <p>${escapeHtml(briefing || score.tip)}</p>
  </div>
  ${score ? `<details class="smart-details" data-smart-details="score"><summary>Bütçe puanın neden ${score.score}?</summary><ul class="score-parts">${score.parts.map(part =>
    `<li><span>${part.name}</span><div class="category-bar ${part.value < 0.4 ? "over" : part.value < 0.75 ? "near" : ""}"><span style="width: ${Math.round(part.value * 100)}%"></span></div><small>${escapeHtml(part.detail)}</small></li>`).join("")}</ul><p>${escapeHtml(score.tip)}</p></details>` : ""}`;
}

function renderSmartCard(page) {
  const card = document.querySelector(`[data-smart="${page}"]`);
  const insights = smartInsights[page];
  const summary = page === "dashboard" ? smartScore() : "";
  card.hidden = !insights.length && !summary;
  if (card.hidden) return;
  const index = Math.min(smartPosition[page] || 0, Math.max(0, insights.length - 1));
  const insight = insights[index];
  const markup = `<div class="smart-head"><span class="smart-mark">${SPARK_ICON}</span><strong>Akıllı içgörü</strong><button class="smart-ask" type="button" data-smart-ask>Hesabına sor</button></div>
    ${summary}
    ${insight ? `<div class="smart-body ${insight.tone}" aria-live="polite"><h2>${escapeHtml(insight.title)}</h2><p>${escapeHtml(insight.text)}</p></div>
    <div class="smart-foot">
      <details class="smart-details" data-smart-details="why"><summary>Nasıl hesaplandı?</summary><p>${escapeHtml(insight.why)}</p></details>
      ${insight.card ? `<button class="table-action" type="button" data-update-card="${escapeHtml(insight.card)}">${escapeHtml(insight.linkText)}</button>` : insight.link ? `<a class="table-action category-link" href="#${insight.link}">${escapeHtml(insight.linkText)}</a>` : insight.search ? `<button class="table-action" type="button" data-smart-search="${escapeHtml(insight.search)}">${escapeHtml(insight.linkText)}</button>` : ""}
      ${insights.length > 1 ? `<div class="smart-steps"><button type="button" data-smart-step="-1" aria-label="Önceki içgörü">‹</button><span>${index + 1}/${insights.length}</span><button type="button" data-smart-step="1" aria-label="Sonraki içgörü">›</button></div>` : ""}
    </div>` : ""}`;
  // An unchanged card keeps its opened details and does not animate again.
  if (smartMarkup[page] === markup) return;
  smartMarkup[page] = markup;
  card.innerHTML = markup;
}

function stepSmartCard(card, offset) {
  const page = card.dataset.smart;
  const count = smartInsights[page].length;
  smartPosition[page] = ((smartPosition[page] || 0) + offset + count) % count;
  renderSmartCard(page);
  card.querySelector(`[data-smart-step="${offset}"]`).focus({ preventScroll: true });
}

function openRecordsFor(text) {
  location.hash = "dashboard";
  updatePageView();
  searchRecords(text);
}

// A comment on the record being typed, in the quick form and the full one.
function updateEntryInsights() {
  if (!smartState) return;
  const value = id => document.getElementById(id).value;
  const show = (id, entry) => {
    const text = entry ? describeEntry(smartState.data, entry) : "";
    const line = document.getElementById(id);
    line.hidden = !text;
    line.innerHTML = text ? `${SPARK_ICON}<span>${escapeHtml(text)}</span>` : "";
  };
  const installments = id => Math.max(1, Number(value(id)) || 1);
  show("quickInsight", quickType() === "expense" && document.getElementById("quickAdd").open && {
    description: value("quickDescription").trim(), amount: parseAmount(value("quickAmount")), categoryId: value("quickCategory"),
    month: (value("quickDate") || localDate()).slice(0, 7),
    installments: selectedCard("quickPayment") ? installments("quickInstallments") : 1
  });
  const count = installments("transactionInstallments");
  show("transactionInsight", value("transactionType") === "expense" && !editingRecord && {
    description: value("transactionDescription").trim(), categoryId: value("transactionCategory"), installments: count,
    amount: getTotalAmount(Number(value("transactionAmount")), count, getAmountMode("transaction"))
  });
}

function addSmartMessage(className, text) {
  const message = htmlElement("div", { className: `smart-message ${className}`, text });
  const list = document.getElementById("smartMessages");
  list.append(message);
  list.scrollTop = list.scrollHeight;
  return message;
}

function askAccount(question) {
  const text = question.trim();
  if (!text) return;
  addSmartMessage("mine", text);
  const answer = addSmartMessage("answer waiting", "");
  answer.innerHTML = "<i></i><i></i><i></i>";
  const list = document.getElementById("smartMessages");
  const reply = answerQuestion(text, smartState.data, smartState.facts);
  const show = () => {
    answer.classList.remove("waiting");
    answer.replaceChildren(htmlElement("p", { text: reply.text }));
    if (reply.link || reply.search) {
      const button = htmlElement("button", { className: "table-action", text: reply.linkText });
      button.type = "button";
      button.addEventListener("click", () => {
        document.getElementById("smartAsk").close();
        if (reply.search) openRecordsFor(reply.search);
        else location.hash = reply.link;
      });
      answer.append(button);
    }
    list.scrollTop = list.scrollHeight;
  };
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) show();
  else setTimeout(show, 550);
}

function openSmartAsk() {
  const dialog = document.getElementById("smartAsk");
  const list = document.getElementById("smartMessages");
  if (!list.children.length) addSmartMessage("answer", "Merhaba! Harcamaların, borçların ve birikimin hakkında soru sorabilirsin.");
  dialog.showModal();
  list.scrollTop = list.scrollHeight;
  // On a phone the keyboard would cover the suggestions.
  if (matchMedia("(hover: hover)").matches) document.getElementById("smartQuestion").focus();
}

function resetSmartInsights() {
  document.getElementById("smartMessages").replaceChildren();
  Object.keys(smartPosition).forEach(page => delete smartPosition[page]);
}

function bindSmartEvents() {
  createSmartCards();
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  on("appView", "click", event => {
    const card = event.target.closest(".smart-card");
    if (!card) return;
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.smartStep) stepSmartCard(card, Number(button.dataset.smartStep));
    else if (button.dataset.smartSearch) openRecordsFor(button.dataset.smartSearch);
    else if ("smartAsk" in button.dataset) openSmartAsk();
  });
  document.getElementById("smartSuggestions").replaceChildren(...SUGGESTED_QUESTIONS.map(text => {
    const button = htmlElement("button", { text });
    button.type = "button";
    button.addEventListener("click", () => askAccount(text));
    return button;
  }));
  on("smartClose", "click", () => document.getElementById("smartAsk").close());
  on("smartForm", "submit", event => {
    event.preventDefault();
    const input = document.getElementById("smartQuestion");
    askAccount(input.value);
    input.value = "";
  });
  ["quickForm", "transactionForm"].forEach(id => {
    on(id, "input", updateEntryInsights);
    on(id, "change", updateEntryInsights);
    on(id, "click", () => setTimeout(updateEntryInsights));
  });
}
