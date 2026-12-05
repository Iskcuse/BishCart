// Юнит-тесты чистой логики: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../js/core.js");

global.window = {};
require("../data/products.js");
const PRODUCTS = global.window.SC_PRODUCTS;
const item = (id, qty = 1, extra = {}) => {
  const p = PRODUCTS.find((x) => x.id === id);
  return Object.assign({ key: id, id, price: p.price, qty, disc: 0 }, extra);
};

test("чек: сумма со скидкой и дозаказ после оплаты", () => {
  const items = [item("p001", 2), item("p004", 1, { disc: 20 })];
  assert.equal(core.total(items), 240 + 60);
  assert.equal(core.count(items), 3);
  const paid = core.total(items);
  items.push(item("p003"));
  assert.equal(core.amountDue(items, paid), 40, "доплатить только за новый товар");
  assert.equal(core.amountDue(items, 10_000), 0, "долг не бывает отрицательным");
});

test("ментор №2: пробил 1 товар, а корзина полная → сверка «more»", () => {
  const exp = core.expectedFill([item("p002")], PRODUCTS); // шоколад: 2% дна
  assert.ok(exp > 0 && exp < 0.05);
  assert.equal(core.fillCheck(exp, 0.6).verdict, "more");
  assert.equal(core.fillCheck(exp, 0.05).verdict, "ok", "шум камеры в пределах запаса");
});

test("сверка: честная корзина и стопки не дают ложной тревоги", () => {
  const items = ["p001", "p003", "p006", "p008", "p010"].map((id) => item(id));
  items.push(Object.assign(item("p007"), { weight: true, w: 1.5 }));
  const exp = core.expectedFill(items, PRODUCTS);
  assert.equal(core.fillCheck(exp, exp).verdict, "ok");
  assert.equal(core.fillCheck(exp, exp * 1.3).verdict, "ok", "+30% — в пределах запаса");
  assert.notEqual(core.fillCheck(exp, exp * 0.3).verdict, "more", "товары стопкой — не тревога");
  assert.equal(core.fillCheck(exp, null).verdict, "unknown", "нет камеры — нет вердикта");
});

test("риск-скор: одно неподтверждённое удаление не зовёт сотрудника, два — зовут", () => {
  const t = 40;
  assert.ok(core.riskScore({ unverifiedRemoval: 1 }).score < t);
  assert.ok(core.riskScore({ unverifiedRemoval: 2 }).score >= t);
  assert.ok(core.riskScore({ openAlert: 1 }).score >= t, "положил без скана и не досканировал → проверка");
  assert.ok(core.riskScore({ fixedAlert: 3 }).score < t, "сам исправился → не наказываем");
  assert.ok(core.riskScore({ fillMore: 1 }).score >= t);
  const r = core.riskScore({ unverifiedRemoval: 1, fixedAlert: 1, fakeQr: 1 });
  assert.equal(r.reasons[0].code, "fakeQr", "причины отсортированы по весу");
  assert.equal(core.riskScore({ tamper: 5 }).score, 100, "скор ограничен сотней");
});

test("лампа: приоритеты A > R > Y > G > O", () => {
  const base = { payment: "paid", due: 0, age18Pending: false, risk: 0, threshold: 40, audit: false, alarm: false };
  assert.equal(core.lampStatus(base), "G");
  assert.equal(core.lampStatus({ ...base, audit: true }), "Y", "выборочная проверка");
  assert.equal(core.lampStatus({ ...base, risk: 45 }), "Y");
  assert.equal(core.lampStatus({ ...base, risk: 39 }), "G");
  assert.equal(core.lampStatus({ ...base, age18Pending: true }), "Y");
  assert.equal(core.lampStatus({ ...base, payment: "none", due: 40 }), "O", "дозаказ: лампа гаснет до доплаты");
  assert.equal(core.lampStatus({ ...base, payment: "failed" }), "R");
  assert.equal(core.lampStatus({ ...base, payment: "failed", alarm: true }), "A");
});

test("выборочная проверка: ≈3% покупок и стабильна для одной сессии", () => {
  let n = 0;
  for (let i = 0; i < 20000; i++) if (core.auditDraw("S" + i, 0.03)) n++;
  assert.ok(n > 20000 * 0.02 && n < 20000 * 0.04, "доля " + n / 20000);
  assert.equal(core.auditDraw("ABC123", 0.5), core.auditDraw("ABC123", 0.5));
  assert.equal(core.auditDraw("ABC123", 0), false);
});

// ---------- геозона (ментор №3) ----------
const C = { lat: 42.8447, lng: 74.5868 };
const at = (m, acc = 8) => ({ lat: C.lat + m / 111320, lng: C.lng, accuracy: acc });
const zones = { store: { center: C, radius: 80 }, parking: { center: C, radius: 250 } };

test("геозона: расстояние и полигон", () => {
  assert.ok(Math.abs(core.distance(C, at(100)) - 100) < 1);
  const poly = [[42.844, 74.586], [42.844, 74.588], [42.846, 74.588], [42.846, 74.586]];
  assert.ok(core.inPolygon(C, poly));
  assert.ok(!core.inPolygon(at(500), poly));
  assert.equal(core.zoneOf(at(0), zones), "store");
  assert.equal(core.zoneOf(at(150), zones), "parking");
  assert.equal(core.zoneOf(at(400), zones), "outside");
});

test("геозона: оплаченную тележку можно везти на парковку, неоплаченную — нет", () => {
  const paid = new core.GeoFence({ zones, confirm: 3 });
  for (let i = 0; i < 3; i++) paid.update(at(150), true);
  assert.deepEqual([paid.state(true).zone, paid.state(true).alarm], ["parking", false]);
  const unpaid = new core.GeoFence({ zones, confirm: 3 });
  for (let i = 0; i < 3; i++) unpaid.update(at(150), false);
  assert.equal(unpaid.state(false).alarm, true);
  assert.match(unpaid.state(false).reason, /неоплаченная/);
});

test("геозона: дальше парковки — тревога даже для оплаченной", () => {
  const f = new core.GeoFence({ zones, confirm: 3 });
  for (let i = 0; i < 3; i++) f.update(at(400), true);
  assert.equal(f.state(true).alarm, true);
  for (let i = 0; i < 3; i++) f.update(at(10), true);
  assert.equal(f.state(true).alarm, false, "вернули — тревога снята");
});

test("геозона: прыжки GPS и неточные показания не дают ложной тревоги", () => {
  const f = new core.GeoFence({ zones, confirm: 3, maxAccuracy: 40 });
  f.update(at(400), false); f.update(at(400), false); f.update(at(10), false);
  assert.equal(f.state(false).zone, "store", "2 выброса подряд — не смена зоны");
  for (let i = 0; i < 10; i++) f.update(at(400, 120), false);
  assert.equal(f.state(false).zone, "store", "точность 120 м (в здании) — игнорируем");
});
