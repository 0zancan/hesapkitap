// Reads an amount and a description from a bank message or from speech. No DOM here.

const NUMBER_WORDS = {
  sıfır: 0, bir: 1, iki: 2, üç: 3, dört: 4, beş: 5, altı: 6, yedi: 7, sekiz: 8, dokuz: 9,
  on: 10, yirmi: 20, otuz: 30, kırk: 40, elli: 50, altmış: 60, yetmiş: 70, seksen: 80, doksan: 90
};

// "iki yüz elli" → 250. Returns null when a word is not a number.
function parseNumberWords(words) {
  let total = 0;
  let current = 0;
  for (const word of words) {
    if (word === "bin") {
      total += (current || 1) * 1000;
      current = 0;
    } else if (word === "yüz") current = (current || 1) * 100;
    else if (word in NUMBER_WORDS) current += NUMBER_WORDS[word];
    else return null;
  }
  return words.length ? total + current : null;
}

function readNumber(text) {
  const plain = /,\d{1,2}$/.test(text) ? text.replaceAll(".", "").replace(",", ".")
    : /\.\d{1,2}$/.test(text) ? text.replaceAll(",", "")
      : text.replace(/[.,]/g, "");
  return Number(plain) || 0;
}

// Banks often write without Turkish letters, where "I" stands for "i".
function titleCase(text) {
  const locale = /[çğıöşüİĞÖŞÜÇ]/.test(text) ? "tr" : "en";
  return text.toLocaleLowerCase(locale).replace(/(^|[\s.-])(\p{L})/gu, (_, before, letter) => before + letter.toLocaleUpperCase(locale));
}

// { amount, description, installments }, with amount 0 when none was found.
function parseBankMessage(text) {
  const message = String(text || "").replace(/\s+/g, " ").trim();
  const amounts = [...message.matchAll(/(?:(₺|\bTL|\bTRY)\s?)?(\d[\d.,]*\d|\d)\s?(TL|TRY|₺|lira)?/giu)]
    .filter(match => match[1] || match[3])
    .map(match => ({ value: readNumber(match[2]), index: match.index, before: message.slice(Math.max(0, match.index - 40), match.index) }));
  // Messages often end with what is left on the card.
  const isBalance = ({ before }) => /(limit|bakiye|kalan|kullanılabilir|borc|borç)[^.!?]*$/iu.test(before);
  const found = amounts.find(item => item.value > 0 && !isBalance(item));
  const installments = Number(message.match(/(\d{1,2})\s*(?:taksit|ay taksit)/iu)?.[1]) || 1;
  const merchant = [
    /([^.,;:]{2,40}?)\s*(?:adlı|isimli)?\s*(?:işyeri|isyeri|iş yeri|üye işyeri)(?:nden|nde|ndeki|nda)?\b/iu,
    /\b(?:tarihinde|saatinde|saat \d{2}[:.]\d{2}(?:'?de|'?da)?)\s+([^;:]{2,40}?)(?:'?(?:den|dan|ten|tan|de|da|te|ta))?\s+(?:₺|\d)/iu,
    /(?:TL|TRY|₺)(?:'?l[ıi]k)?\s+(?:tutarında\s+)?([^.,;:]{2,40}?)\s+(?:harcama|alışveriş|alisveris|ödeme|odeme)/iu
  ].map(pattern => message.match(pattern)?.[1]).find(value => value && /\p{L}{2}/u.test(value));
  const description = (merchant || "")
    .replace(/.*\b(?:tarihinde|saatinde|ile|kartınızla|kartinizla|kartınızdan|no'?lu|numaralı)\s+/iu, "")
    .replace(/^[\d\s:./-]+/, "")
    .trim();
  return {
    amount: found?.value || 0,
    description: /^(tutarında|yapılan|internet|mobil)$/iu.test(description) ? "" : titleCase(description).slice(0, 60),
    installments: installments > 1 ? installments : 1
  };
}

// "market iki yüz elli lira", "250 lira market" or "kahve 85,5".
function parseSpokenExpense(text) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  const isCurrency = word => /^(tl|lira|liralık|türk|₺|liraya)$/iu.test(word);
  const lower = words.map(word => word.toLocaleLowerCase("tr").replace(/^₺/, ""));
  const isNumber = word => /^\d[\d.,]*$/.test(word) || word in NUMBER_WORDS || word === "yüz" || word === "bin";
  let best = null;
  for (let start = 0; start < lower.length; start += 1) {
    if (!isNumber(lower[start])) continue;
    let end = start;
    while (end < lower.length && isNumber(lower[end])) end += 1;
    const part = lower.slice(start, end);
    const value = part.length === 1 && /^\d/.test(part[0]) ? readNumber(part[0])
      : part[0].match(/^\d/) && part.slice(1).join(" ") === "bin" ? readNumber(part[0]) * 1000
        : parseNumberWords(part);
    const hasCurrency = isCurrency(lower[end] || "");
    if (value > 0 && (!best || (hasCurrency && !best.hasCurrency))) best = { value, start, end, hasCurrency };
    start = end;
  }
  if (!best) return { amount: 0, description: titleSentence(words.join(" ")) };
  const rest = [...words.slice(0, best.start), ...words.slice(best.end)].filter(word => !isCurrency(word));
  return { amount: best.value, description: titleSentence(rest.join(" ")) };
}

function titleSentence(text) {
  return text.charAt(0).toLocaleUpperCase("tr") + text.slice(1);
}

// What was spent most often lately, with the newest amount, for one-tap entry.
function frequentExpenses(transactions, today, limit = 6) {
  const since = new Date(Date.parse(today) - 120 * 86400000).toISOString().slice(0, 10);
  const groups = new Map();
  transactions
    .filter(item => item.type === "expense" && !item.cardBalance && !(Number(item.installments) > 1) && item.date >= since && item.date <= today)
    .forEach(record => {
      const key = String(record.description || "").trim().toLocaleLowerCase("tr");
      if (!key) return;
      const group = groups.get(key);
      if (!group) groups.set(key, { record, count: 1 });
      else {
        group.count += 1;
        if (record.date > group.record.date) group.record = record;
      }
    });
  return [...groups.values()].filter(group => group.count > 1)
    .sort((a, b) => b.count - a.count || b.record.date.localeCompare(a.record.date))
    .slice(0, limit).map(group => group.record);
}

if (typeof module !== "undefined") {
  module.exports = { frequentExpenses, parseBankMessage, parseSpokenExpense };
}
