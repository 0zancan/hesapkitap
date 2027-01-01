// Calculators. Nothing entered here is saved or sent.

function renderLoan() {
  const value = id => Number(document.getElementById(id).value);
  const [amount, rate, months] = [value("loanAmount"), value("loanRate"), value("loanMonths")];
  const isReady = amount > 0 && rate >= 0 && document.getElementById("loanRate").value !== "" && Number.isInteger(months) && months > 0 && months <= 360;
  document.getElementById("loanResult").hidden = !isReady;
  if (!isReady) return;
  const format = number => installmentCurrency.format(number);
  // Interest on a consumer loan carries 15% KKDF and 15% BSMV.
  const payment = loanPayment(amount, rate, months, document.getElementById("loanTax").checked ? 0.3 : 0);
  const total = payment * months;
  document.getElementById("loanPaymentValue").textContent = `Ayda ${format(payment)}`;
  document.getElementById("loanDetail").textContent =
    `Toplam ${format(total)} ödersin; ${format(total - amount)} faiz ve vergi. Her ₺100 için ${format(total / amount * 100)} geri ödersin.`;
}

// Carries the loan over to "Can I afford it?".
function checkLoanAgainstBudget() {
  const value = id => document.getElementById(id).value;
  const months = Number(value("loanMonths"));
  const payment = loanPayment(Number(value("loanAmount")), Number(value("loanRate")), months, document.getElementById("loanTax").checked ? 0.3 : 0);
  document.getElementById("affordName").value = "Kredi";
  document.getElementById("affordAmount").value = (payment * months).toFixed(2);
  document.getElementById("affordInstallments").value = Math.min(months, 120);
  location.hash = "planned";
  document.getElementById("affordForm").requestSubmit();
}

function renderSplit() {
  const amount = parseAmount(document.getElementById("splitAmount").value);
  const people = Number(document.getElementById("splitPeople").value);
  const tip = Number(document.getElementById("splitTip").value) || 0;
  const result = document.getElementById("splitResult");
  result.hidden = !(amount > 0 && Number.isInteger(people) && people > 0 && tip >= 0);
  if (result.hidden) return;
  const total = amount * (1 + tip / 100);
  result.textContent = `Kişi başı ${installmentCurrency.format(Math.ceil(total / people * 100) / 100)}${tip > 0 ? ` · bahşişle toplam ${installmentCurrency.format(total)}` : ""}`;
}

function renderConverter() {
  const marketAssets = SAVING_ASSETS.filter(asset => asset.symbol);
  const options = `<option value="try">Türk lirası</option>${marketAssets.map(asset =>
    `<option value="${asset.id}">${escapeHtml(asset.name)}</option>`).join("")}`;
  ["convertFrom", "convertTo"].forEach((id, index) => {
    const select = document.getElementById(id);
    if (!select.options.length) {
      select.innerHTML = options;
      select.value = index ? "gram-altin" : "try";
    }
  });
  const [from, to] = ["convertFrom", "convertTo"].map(id => document.getElementById(id).value);
  const price = id => id === "try" ? 1 : marketPrices?.prices[id];
  const amount = parseAmount(document.getElementById("convertAmount").value);
  const result = document.getElementById("convertResult");
  const isReady = amount > 0 && price(from) && price(to);
  result.hidden = !(amount > 0);
  if (amount > 0) {
    const converted = isReady ? amount * price(from) / price(to) : 0;
    result.textContent = !isReady ? "Güncel fiyat bekleniyor…"
      : to === "try" ? installmentCurrency.format(converted)
        : `${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: converted < 10 ? 4 : 2 }).format(converted)} ${marketAssets.find(asset => asset.id === to).unit}`;
  }
  document.getElementById("convertNote").textContent = marketPrices
    ? `Alış fiyatlarıyla hesaplanır (${formatMarketTime(marketPrices.updatedAt)}). Kuyumcu ve banka satış fiyatı daha yüksektir.`
    : marketStatus === "failed" ? "Güncel fiyatlara ulaşılamadı." : "Fiyatlar alınıyor…";
}

function bindToolEvents() {
  const on = (id, type, handler) => document.getElementById(id).addEventListener(type, handler);
  on("loanForm", "input", renderLoan);
  on("loanForm", "submit", event => event.preventDefault());
  on("loanCheck", "click", checkLoanAgainstBudget);
  on("splitForm", "input", renderSplit);
  on("splitForm", "submit", event => event.preventDefault());
  on("convertForm", "input", renderConverter);
  on("convertForm", "submit", event => event.preventDefault());
  on("convertSwap", "click", () => {
    const [from, to] = ["convertFrom", "convertTo"].map(id => document.getElementById(id));
    [from.value, to.value] = [to.value, from.value];
    renderConverter();
  });
  renderConverter();
}
