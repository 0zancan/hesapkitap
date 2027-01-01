const assert = require("node:assert/strict");
const test = require("node:test");
const { frequentExpenses, parseBankMessage, parseSpokenExpense } = require("../../quick-text");

test("bank messages give the amount spent, not the limit left", () => {
  const cases = [
    ["1234 ile biten kartinizla 05.01.2027 14:22 tarihinde MIGROS TICARET isyerinden 1.245,90 TL harcama yapilmistir. Kullanilabilir limit 12.000,00 TL", [1245.9, "Migros Ticaret", 1]],
    ["Bonus kartınızla 05/01/2027 tarihinde SHELL PETROL işyerinde 900,00 TL tutarında alışveriş yapıldı.", [900, "Shell Petrol", 1]],
    ["Kullanılabilir bakiye 5.000,00 TL. 250 TL harcama yapıldı.", [250, "", 1]],
    ["Kartınızdan 3.000,00 TL 3 taksit işlem yapıldı", [3000, "", 3]],
    ["Doğrulama kodunuz 482913", [0, "", 1]],
    ["", [0, "", 1]]
  ];
  cases.forEach(([text, [amount, description, installments]]) =>
    assert.deepEqual(parseBankMessage(text), { amount, description, installments }, text));
});

test("speech gives an amount and a description", () => {
  const cases = [
    ["market iki yüz elli lira", 250, "Market"], ["250 lira market", 250, "Market"], ["kahve 85,5", 85.5, "Kahve"],
    ["bin beş yüz lira kira", 1500, "Kira"], ["1.250 TL araba lastiği", 1250, "Araba lastiği"], ["2 ekmek 30 lira", 30, "2 ekmek"],
    ["3 bin lira tamir", 3000, "Tamir"], ["merhaba", 0, "Merhaba"]
  ];
  cases.forEach(([text, amount, description]) => assert.deepEqual(parseSpokenExpense(text), { amount, description }, text));
});

test("frequent expenses use the newest amount", () => {
  const item = (description, date, amount, more) => ({ type: "expense", description, date, amount, ...more });
  const list = frequentExpenses([
    item("Market", "2027-01-02", 10), item("market ", "2027-01-05", 20), item("Kahve", "2027-01-03", 5),
    item("Telefon", "2027-01-03", 5, { installments: 3 }), item("Telefon", "2027-01-04", 5, { installments: 3 }),
    item("Eski", "2026-01-03", 5), item("Eski", "2026-01-04", 5)
  ], "2027-01-10");
  assert.deepEqual(list.map(record => record.amount), [20]);
});
