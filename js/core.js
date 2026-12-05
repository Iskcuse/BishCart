// Чистая логика SmartCart без DOM: чек, риск-скор ИИ, сверка корзины, геозоны.
// Работает и в браузере (window.SC.core), и в Node (require) — поэтому её можно тестировать.
(function (root) {
  const core = {};

  // ---------- чек ----------
  core.lineSum = (it) => Math.round(it.price * it.qty * (1 - (it.disc || 0) / 100));
  core.total = (items) => items.reduce((s, it) => s + core.lineSum(it), 0);
  core.count = (items) => items.reduce((s, it) => s + it.qty, 0);
  // сколько ещё нужно заплатить (дозаказ после оплаты)
  core.amountDue = (items, paidSum) => Math.max(0, core.total(items) - (paidSum || 0));

  // ---------- сверка «корзина ↔ чек» ----------
  // size — какую долю дна корзины (в %) занимает товар. Весовые: size за 1 кг.
  core.DEFAULT_SIZE = 4;
  core.expectedFill = (items, products) => {
    let s = 0;
    for (const it of items) {
      const p = (products || []).find((x) => x.id === it.id) || {};
      const size = p.size || core.DEFAULT_SIZE;
      s += it.weight ? size * Math.max(0.3, it.w || 1) : size * it.qty;
    }
    return Math.min(1, s / 100);
  };
  // observed — доля занятого дна по камере (0..1) или null, если камера не видит.
  // «more» — в корзине заметно больше, чем в чеке. «less» не тревожно: товары лежат стопкой.
  core.fillCheck = (expected, observed, slack = 0.12) => {
    if (observed == null || isNaN(observed)) return { verdict: "unknown", expected, observed: null };
    const allowed = expected + Math.max(slack, expected * 0.6);
    const verdict = observed > allowed ? "more" : observed < expected * 0.4 - 0.05 ? "less" : "ok";
    return { verdict, expected, observed, allowed };
  };

  // ---------- риск-скор: ИИ решает, кого проверять ----------
  core.RISK_WEIGHTS = {
    openAlert: 40,          // положили без скана и не досканировали
    fixedAlert: 5,          // положили без скана, но сами досканировали
    unverifiedRemoval: 25,  // убрали из чека, а камера не видела, что товар вынули
    acceptedUnplaced: 5,    // убрали по подсказке ИИ «пробили, но не положили»
    labelMismatch: 40,      // пробили одно, а камера видит другое (напр., шоколад → бутылка)
    fillMore: 50,           // при оплате в корзине заметно больше, чем в чеке
    fakeQr: 50,             // пытались пробить поддельный QR
    tamper: 100             // насадку пытались снять
  };
  core.RISK_TEXT = {
    openAlert: "товар положили без скана",
    fixedAlert: "товар досканировали после подсказки",
    unverifiedRemoval: "товар убран из чека без подтверждения камерой",
    acceptedUnplaced: "убран товар, который ИИ не видел в корзине",
    labelMismatch: "камера видит не тот товар, что пробит",
    fillMore: "в корзине больше товаров, чем в чеке",
    fakeQr: "попытка пробить поддельный QR",
    tamper: "насадку пытались снять"
  };
  // signals: {openAlert: n, unverifiedRemoval: n, ...}
  core.riskScore = (signals, weights) => {
    const W = Object.assign({}, core.RISK_WEIGHTS, weights || {});
    let score = 0;
    const reasons = [];
    for (const k of Object.keys(W)) {
      const n = +(signals && signals[k]) || 0;
      if (!n) continue;
      score += W[k] * n;
      reasons.push({ code: k, n, points: W[k] * n, text: core.RISK_TEXT[k] || k });
    }
    reasons.sort((a, b) => b.points - a.points);
    return { score: Math.min(100, score), reasons };
  };

  // Выборочная проверка (как в Tesco/Walmart): небольшой % честных покупок проверяют случайно,
  // чтобы ловить то, что не видит камера. Детерминированно от id сессии — перезагрузка не «перебросит кубик».
  core.auditDraw = (seed, rate) => {
    if (!rate) return false;
    let h = 2166136261;
    for (const ch of String(seed)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    return (h % 10000) / 10000 < rate;
  };

  // Цвет лампы:
  //  A — тревога (ушла за геозону / снимают насадку): мигает красный+жёлтый + сирена
  //  R — оплата не прошла
  //  Y — нужна проверка: 18+, риск ≥ порога или выборочная проверка
  //  G — оплачено, долга нет, проверок нет
  //  O — покупка идёт
  core.lampStatus = (s) => {
    if (s.alarm) return "A";
    if (s.payment === "failed") return "R";
    if (s.age18Pending) return "Y";
    if (s.risk >= (s.threshold ?? 40)) return "Y";
    if (s.payment === "paid" && !(s.due > 0)) return s.audit ? "Y" : "G";
    return "O";
  };

  // ---------- геозоны ----------
  const R = 6371000, rad = (d) => (d * Math.PI) / 180;
  core.distance = (a, b) => {
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  core.inPolygon = (p, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [yi, xi] = poly[i], [yj, xj] = poly[j];
      if ((yi > p.lat) !== (yj > p.lat) && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  core.inZone = (p, z) => (z.polygon ? core.inPolygon(p, z.polygon) : core.distance(p, z.center) <= z.radius);
  // какая зона: "store" | "parking" | "outside"
  core.zoneOf = (p, zones) => {
    if (zones.store && core.inZone(p, zones.store)) return "store";
    if (zones.parking && core.inZone(p, zones.parking)) return "parking";
    return "outside";
  };

  // Геозабор с защитой от «прыжков» GPS:
  //  - показания хуже maxAccuracy метров игнорируем (в здании GPS неточный — значит, тревоги не будет);
  //  - зону меняем только после confirm одинаковых показаний подряд.
  // Правила: в магазине — всегда можно; на парковке — только оплаченная тележка; дальше — тревога.
  core.GeoFence = class {
    constructor(cfg) {
      this.cfg = Object.assign({ maxAccuracy: 40, confirm: 3 }, cfg);
      this.zone = "store"; this.cand = null; this.candN = 0; this.last = null;
    }
    update(pos, paid) {
      if (pos.accuracy != null && pos.accuracy > this.cfg.maxAccuracy) return this.state(paid, "неточный GPS — пропуск");
      this.last = pos;
      const z = core.zoneOf(pos, this.cfg.zones);
      if (z === this.zone) { this.cand = null; this.candN = 0; }
      else if (z === this.cand) { if (++this.candN >= this.cfg.confirm) { this.zone = z; this.cand = null; this.candN = 0; } }
      else { this.cand = z; this.candN = 1; if (this.cfg.confirm <= 1) { this.zone = z; this.cand = null; this.candN = 0; } }
      return this.state(paid);
    }
    state(paid, note) {
      const z = this.zone;
      const alarm = z === "outside" || (z === "parking" && !paid);
      const reason = z === "outside" ? "тележка покинула территорию магазина"
        : z === "parking" && !paid ? "неоплаченная тележка вывезена на парковку" : null;
      return { zone: z, alarm, reason, note: note || null, pos: this.last };
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = core;
  if (root) { root.SC = root.SC || {}; root.SC.core = core; }
})(typeof window !== "undefined" ? window : null);
