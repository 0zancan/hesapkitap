const assert = require("node:assert/strict");
const test = require("node:test");
const { buildNotifications, notifyAllDevices, sendTestToAllDevices, todayInIstanbul } = require("../notifications");

const all = { payments: true, income: true, weekly: true, daysBefore: 3 };
const ledger = overrides => ({
  transactions: [], recurringCosts: [], plannedCosts: [], monthlyCashByMonth: {}, ...overrides
});
const rent = { id: "r", type: "expense", description: "Kira", amount: 20000, startMonth: "2027-03", payDay: 11 };
const salary = { id: "s", type: "income", description: "Maaş", amount: 50000, startMonth: "2027-03", payDay: 31 };

test("payments are announced ahead and on the day only", () => {
  const data = ledger({ recurringCosts: [rent, salary] });
  const body = today => buildNotifications(data, all, today).map(item => item.body);
  assert.deepEqual(body("2027-03-08"), ["3 gün sonra: Kira ₺20.000"]);
  assert.deepEqual(body("2027-03-09"), []);
  assert.deepEqual(body("2027-03-11"), ["Bugün: Kira ₺20.000"]);
});

test("paid records and disabled preferences stay silent", () => {
  const paid = ledger({ recurringCosts: [{ ...rent, realizedMonths: ["2027-03"] }, salary] });
  assert.deepEqual(buildNotifications(paid, all, "2027-03-11"), []);
  const off = { ...all, payments: false };
  assert.deepEqual(buildNotifications(ledger({ recurringCosts: [rent, salary] }), off, "2027-03-11"), []);
});

test("income day is clamped to the end of the month", () => {
  const [income] = buildNotifications(ledger({ recurringCosts: [salary] }), all, "2027-04-30");
  assert.equal(income.title, "Bugün gelir günü");
  assert.equal(income.body, "Maaş ₺50.000\nYattıysa işaretle.");
});

test("next month's payment is announced before the month starts", () => {
  const data = ledger({ recurringCosts: [{ ...rent, payDay: 1, realizedMonths: ["2027-03"] }, salary] });
  assert.equal(buildNotifications(data, all, "2027-03-29")[0].body, "3 gün sonra: Kira ₺20.000");
});

test("weekly summary runs on Mondays with late payments and the first negative month", () => {
  const data = ledger({ recurringCosts: [{ ...rent, payDay: 2 }], monthlyCashByMonth: { "2027-03": 50000 } });
  assert.deepEqual(buildNotifications(data, all, "2027-03-15"), [{
    title: "Haftalık özet",
    body: "1 geciken ödeme: ₺20.000\nBu gidişle Mayıs 2027 sonunda bakiyen -₺10.000 olacak.",
    tag: "weekly"
  }]);
  assert.deepEqual(buildNotifications(data, all, "2027-03-16"), []);
});

test("the day is taken from Istanbul", () => {
  assert.equal(todayInIstanbul(new Date("2027-03-10T22:30:00Z")), "2027-03-11");
});

test("sending checks membership, removes dead tokens, and survives failures", async () => {
  const store = {
    "users/a/recurringCosts": { r: rent },
    "users/a/members": { b: {} },
    "users/a/notificationDevices": { d1: { ...all, token: "dead", workspaceUid: "a" }, d0: { ...all, token: "broken", workspaceUid: "a" } },
    "users/b/notificationDevices": { d2: { ...all, token: "member", workspaceUid: "a" } },
    "users/c/notificationDevices": { d3: { ...all, token: "stranger", workspaceUid: "a" }, d4: { ...all, token: "x", workspaceUid: "a/b" } }
  };
  const docs = path => Object.entries(store[path] || {}).map(([id, data]) => ({
    id,
    data: () => data,
    ref: { parent: { parent: { id: path.split("/")[1] } }, delete: async () => { delete store[path][id]; }, update: async data => { Object.assign(store[path][id], data); } }
  }));
  const db = {
    collection: path => ({ get: async () => ({ docs: docs(path) }) }),
    collectionGroup: name => ({
      get: async () => ({ docs: Object.keys(store).filter(path => path.endsWith(`/${name}`)).flatMap(docs) })
    }),
    doc: path => {
      const index = path.lastIndexOf("/");
      return { get: async () => ({ exists: Boolean(store[path.slice(0, index)]?.[path.slice(index + 1)]) }) };
    }
  };
  const sent = [];
  const messaging = { send: async message => {
    if (message.token === "dead") throw Object.assign(new Error("gone"), { code: "messaging/registration-token-not-registered" });
    if (message.token === "broken") throw new Error("unavailable");
    sent.push(message.token);
  } };
  const logged = [];
  const original = console.error;
  console.error = text => logged.push(text);
  const first = await notifyAllDevices(db, messaging, "2027-03-11");
  const second = await notifyAllDevices(db, messaging, "2027-03-11");
  console.error = original;
  assert.deepEqual(first, { sent: 1, failed: 1 });
  assert.deepEqual(second, { sent: 0, failed: 1 }, "a second run must not repeat reminders");
  assert.deepEqual(logged, ["Device failed: unknown error", "Device failed: unknown error"]);
  assert.deepEqual(sent, ["member"]);
  assert.deepEqual(Object.keys(store["users/a/notificationDevices"]), ["d0"]);
  delete store["users/a/notificationDevices"].d0;
  delete store["users/c/notificationDevices"];
  assert.deepEqual(await sendTestToAllDevices(db, messaging), { sent: 1, failed: 0 });
});
