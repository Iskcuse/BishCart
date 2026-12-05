// Тесты ИИ-контроля корзины на синтетических кадрах (80×60): дно корзины-сетка + товары-прямоугольники.
const test = require("node:test");
const assert = require("node:assert/strict");
const { BasketWatcher } = require("../js/ai.js");
const core = require("../js/core.js");

const W = 80, H = 60;
let seed = 1;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

// objs: [{x,y,w,h,v}] · shade — яркая тень/свет на правой половине · shift — сдвиг камеры
function scene(objs = [], { shade = 0, shift = 0 } = {}) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const xs = x + shift;
    let v = 80 + ((xs % 6 < 2 || y % 6 < 2) ? 45 : 0); // прутья корзины
    for (const o of objs) if (x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h) v = o.v + ((x + y) % 4) * 4;
    if (x >= 40) v += shade;
    v += (rnd() - 0.5) * 6; // шум сенсора
    const i = (y * W + x) * 4;
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  return BasketWatcher.toGray(d);
}
const juice = { x: 10, y: 10, w: 16, h: 14, v: 220 };
const bottle = { x: 50, y: 30, w: 12, h: 20, v: 30 };

function make(cfg) {
  const w = new BasketWatcher(null, Object.assign({ scanGraceSec: 10, removeWindowSec: 15 }, cfg));
  w.events = [];
  w.onEvent = (e) => w.events.push(e);
  w.t = 0;
  w.run = (objs, ms, opts) => { for (const end = w.t + ms; w.t < end; w.t += 250) w.process(scene(objs, opts), w.t); };
  w.types = () => w.events.map((e) => e.type);
  return w;
}
function calibrated(cfg) {
  const w = make(cfg);
  w.calibrate();
  w.run([], 2000);
  assert.ok(w.types().includes("calibrated"), "запомнил пустую корзину");
  w.events.length = 0;
  return w;
}

test("калибровка: пустая корзина → заполненность 0", () => {
  const w = calibrated();
  w.run([], 2000);
  assert.equal(w.fill, 0);
});

test("скан → товар лёг в корзину → ok (сотрудник не нужен)", () => {
  const w = calibrated();
  w.expectAdd("p001", w.t);
  w.run([juice], 2500);
  assert.deepEqual(w.types(), ["ok"]);
  assert.equal(w.events[0].key, "p001");
  assert.ok(w.fill > 0 && w.fill < 0.15, "заполненность " + w.fill);
});

test("положили без скана → suspicious", () => {
  const w = calibrated();
  w.run([bottle], 2500);
  assert.deepEqual(w.types(), ["suspicious"]);
});

test("ментор №1: убрал из чека и вынул товар → ИИ подтверждает изъятие", () => {
  const w = calibrated();
  w.expectAdd("p001", w.t); w.run([juice], 2500);
  w.events.length = 0;
  w.expectRemove("p001", w.t);
  w.run([], 2500);
  assert.deepEqual(w.types(), ["removal_ok"]);
});

test("ментор №1: сначала вынул, потом убрал из чека — тоже подтверждено", () => {
  const w = calibrated();
  w.expectAdd("p001", w.t); w.run([juice], 2500);
  w.events.length = 0;
  w.run([], 2500);
  assert.deepEqual(w.types(), ["removed"]);
  assert.equal(w.expectRemove("p001", w.t + 3000), true);
  assert.deepEqual(w.types(), ["removed", "removal_ok"]);
});

test("ментор №1: убрал из чека, а товар остался в корзине → removal_unverified", () => {
  const w = calibrated();
  w.expectAdd("p001", w.t); w.run([juice], 2500);
  w.events.length = 0;
  w.expectRemove("p001", w.t);
  w.run([juice], 16000);
  assert.deepEqual(w.types(), ["removal_unverified"]);
});

test("ментор №1: пробил дважды, положил один → ИИ подсказывает убрать лишний", () => {
  const w = calibrated();
  w.expectAdd("p001", w.t); w.expectAdd("p001", w.t + 300);
  w.run([juice], 12000);
  assert.deepEqual(w.types(), ["ok", "unplaced"]);
  assert.equal(w.events[1].key, "p001");
});

test("пробил и сразу передумал (не клал) → cancelAdd, изъятие ждать не нужно", () => {
  const w = calibrated();
  w.expectAdd("p003", w.t);
  w.run([], 1000);
  assert.equal(w.cancelAdd("p003"), true);
  w.run([], 12000);
  assert.deepEqual(w.types(), [], "ни подсказок, ни тревог");
});

test("ментор №2: пробил 1 товар, а корзина полная → сверка при оплате ловит", () => {
  const w = calibrated();
  w.expectAdd("p002", w.t); w.run([juice], 2500);
  // докладываем много товаров, каждый раз — дальше от камеры, «по-тихому»
  const many = [juice, bottle, { x: 30, y: 5, w: 18, h: 20, v: 200 }, { x: 5, y: 35, w: 30, h: 20, v: 160 }, { x: 62, y: 4, w: 16, h: 22, v: 240 }];
  w.run(many, 3000);
  const exp = core.expectedFill([{ id: "p002", qty: 1 }], [{ id: "p002", size: 2 }]);
  const fc = core.fillCheck(exp, w.fill);
  assert.equal(fc.verdict, "more", `занято ${w.fill}, по чеку ${exp}`);
});

test("дыра «тряхнуть тележку»: тень + товар одновременно → reset, но сверка не обманута", () => {
  const w = calibrated();
  w.run([bottle], 2500, { shade: 70 }); // свет сменился так, что «изменился весь кадр»
  assert.ok(w.types().includes("reset"), "старая версия тут стирала все ожидания и «забывала» товар");
  const fc = core.fillCheck(0, w.fill);
  assert.equal(fc.verdict, "more", "заполненность считается от пустой корзины → к оплате будет проверка");
});

test("новая покупка с непустой корзиной → not_empty", () => {
  const w = calibrated();
  w.run([juice, bottle], 2500);
  w.events.length = 0;
  w.newSession();
  w.run([juice, bottle], 2500);
  assert.ok(w.types().includes("not_empty"));
});

test("без эталона пустой корзины всё работает по-старому (без сверки и изъятий)", () => {
  const w = make();
  w.run([], 2000);
  w.expectAdd("p001", w.t);
  w.run([juice], 2500);
  assert.deepEqual(w.types(), ["ok"]);
  assert.equal(w.fill, null);
});
