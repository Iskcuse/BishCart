// ИИ-контроль корзины (работает прямо на телефоне, без облака).
//
// Что умеет:
//  1) Детектор изменений сцены: когда картинка «успокоилась» и отличается от прошлого спокойного кадра —
//     в корзине что-то изменилось. Тряску отсекаем: если изменился почти весь кадр — это не товар.
//  2) Эталон ПУСТОЙ корзины. С ним ИИ понимает:
//     • заполненность — какая доля дна корзины занята (сверка «корзина ↔ чек» перед оплатой);
//     • направление изменения — товар ПОЛОЖИЛИ или ВЫНУЛИ (подтверждение удаления из чека без сотрудника).
//  3) Ожидания по скану: каждый скан ждёт, что товар ляжет в корзину. Не лёг за N секунд — подсказка
//     «пробили дважды / передумали? убрать из чека».
//  4) Нейросеть COCO-SSD (TensorFlow.js) подписывает, ЧТО видно: бутылка, банан, яблоко…
//
// События onEvent({type}):
//   ok — ожидаемый товар лёг в корзину {key,label,labelScore}
//   suspicious — что-то положили без скана {label}
//   removal_ok — ожидаемое изъятие подтверждено {key}
//   removal_unverified — товар убран из чека, а изъятия камера не увидела {key}
//   removed — что-то вынули без правки чека (вернули на полку неотсканированное — это нормально)
//   unplaced — товар пробит, но в корзину не лёг {key}
//   reset — тележку тряхнуло / камеру сдвинуло, перезапомнили кадр
//   calibrated — запомнили пустую корзину
//   not_empty — новая покупка, а корзина не пустая {fill}
(function (root) {
  const SC = root ? (root.SC = root.SC || {}) : {};

  const RU = {
    bottle: "бутылка", banana: "банан", apple: "яблоко", orange: "апельсин", cup: "стакан", "wine glass": "бокал",
    sandwich: "сэндвич", broccoli: "брокколи", carrot: "морковь", donut: "пончик", cake: "торт", pizza: "пицца",
    "cell phone": "телефон", book: "книга / пачка", handbag: "сумка", backpack: "рюкзак", bowl: "миска",
    scissors: "ножницы", "teddy bear": "игрушка", vase: "ваза", remote: "пульт", mouse: "мышь", clock: "часы",
    toothbrush: "зубная щётка", "hot dog": "хот-дог", spoon: "ложка", knife: "нож", fork: "вилка", umbrella: "зонт",
    "sports ball": "мяч", person: "рука/человек", suitcase: "коробка"
  };
  SC.ruLabel = (c) => RU[c] || c;

  const EMPTY_KEY = "sc_empty_ref_v1";
  const store = {
    get() { try { return root && root.localStorage ? root.localStorage.getItem(EMPTY_KEY) : null; } catch (e) { return null; } },
    set(v) { try { if (root && root.localStorage) root.localStorage.setItem(EMPTY_KEY, v); } catch (e) {} },
    del() { try { if (root && root.localStorage) root.localStorage.removeItem(EMPTY_KEY); } catch (e) {} }
  };

  class BasketWatcher {
    constructor(video, opts) {
      this.video = video;
      this.cfg = Object.assign({
        minChange: 0.03, maxChange: 0.55, scanGraceSec: 10, removeWindowSec: 15,
        recentRemovalSec: 20, grid: [10, 8], cellThr: 16, cellFrac: 0.35, stableTicks: 4, motionThr: 0.012
      }, opts || {});
      this.W = 80; this.H = 60;
      if (video && typeof document !== "undefined") {
        this.cv = document.createElement("canvas"); this.cv.width = this.W; this.cv.height = this.H;
        this.cx = this.cv.getContext("2d", { willReadFrequently: true });
      }
      this.prev = null; this.bg = null; this.stableN = 0;
      this.adds = [];            // ожидания «товар ляжет в корзину» {key,t}
      this.removes = [];         // ожидания «товар вынут» {key,t}
      this.recentRemovals = [];  // изъятия, которые ещё никто не «заявил» {t}
      this.detections = []; this.model = null; this.modelState = "загрузка";
      this.onEvent = () => {}; this.onStatus = () => {};
      this.lastChangeBox = null; this.motion = 0; this.paused = false;
      this.fill = null; this.lastStableAt = 0; this.calibrating = false; this.checkEmpty = false;
      this.empty = this.loadEmpty();
    }

    // ---------- запуск ----------
    async start() { this.running = true; this.tick(); this.loadModel(); }
    async loadModel() {
      try {
        if (!root.cocoSsd || !root.tf) throw new Error("нет библиотек");
        try { await tf.setBackend("webgl"); } catch (e) {}
        this.model = await cocoSsd.load({ base: "lite_mobilenet_v2" });
        this.modelState = "готова";
        this.detectLoop();
      } catch (e) {
        this.modelState = "без нейросети";
        console.warn("COCO-SSD не загрузилась:", e);
      }
      this.onStatus(this.modelState);
    }
    async detectLoop() {
      if (!this.running) return;
      try {
        if (this.video.readyState >= 2 && !this.paused) {
          const preds = await this.model.detect(this.video, 8, 0.45);
          this.detections = preds.map((p) => ({ cls: p.class, score: p.score, box: p.bbox }));
          this.vw = this.video.videoWidth; this.vh = this.video.videoHeight;
        }
      } catch (e) {}
      setTimeout(() => this.detectLoop(), 600);
    }
    tick() {
      if (!this.running) return;
      try { if (this.video.readyState >= 2 && !this.paused) this.process(this.frame(), Date.now()); } catch (e) {}
      setTimeout(() => this.tick(), 250);
    }
    frame() {
      this.cx.drawImage(this.video, 0, 0, this.W, this.H);
      return BasketWatcher.toGray(this.cx.getImageData(0, 0, this.W, this.H).data);
    }
    static toGray(d) {
      const g = new Float32Array(d.length / 4);
      let sum = 0;
      for (let i = 0, j = 0; i < d.length; i += 4, j++) { g[j] = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; sum += g[j]; }
      const mean = sum / g.length;
      for (let j = 0; j < g.length; j++) g[j] -= mean; // компенсация автоэкспозиции
      return g;
    }

    // ---------- API для терминала ----------
    // покупатель пробил товар → ждём, что он ляжет в корзину
    expectAdd(key, now = Date.now()) { this.adds.push({ key, t: now }); }
    // true — товар ещё не успел лечь в корзину (ожидание снято), камера подтверждать изъятие не должна
    cancelAdd(key) { const i = this.adds.findIndex((a) => a.key === key); if (i >= 0) { this.adds.splice(i, 1); return true; } return false; }
    // покупатель убрал товар из чека → ждём, что камера увидит изъятие (или уже видела недавно)
    expectRemove(key, now = Date.now()) {
      this.recentRemovals = this.recentRemovals.filter((r) => now - r.t < this.cfg.recentRemovalSec * 1000);
      if (this.recentRemovals.length) {
        this.recentRemovals.shift();
        this.onEvent({ type: "removal_ok", key, early: true });
        return true;
      }
      this.removes.push({ key, t: now });
      return false;
    }
    grant() { this.expectAdd(null); } // совместимость со старым кодом
    rebase() { this.bg = null; this.stableN = 0; }
    // новая покупка: сбросить ожидания и проверить, что корзина пуста
    newSession() { this.adds = []; this.removes = []; this.recentRemovals = []; this.rebase(); this.checkEmpty = !!this.empty; }
    // запомнить пустую корзину (следующий спокойный кадр)
    calibrate() { this.calibrating = true; this.rebase(); }
    forgetEmpty() { this.empty = null; this.fill = null; store.del(); }
    loadEmpty() {
      const s = store.get(); if (!s) return null;
      try { const a = JSON.parse(s); return a.length === this.W * this.H ? Float32Array.from(a) : null; } catch (e) { return null; }
    }
    saveEmpty(g) { this.empty = Float32Array.from(g); store.set(JSON.stringify(Array.from(g, (v) => Math.round(v)))); }

    // ---------- обработка кадра (без DOM — тестируется в Node) ----------
    process(cur, now) {
      if (this.prev) {
        this.motion = this.diff(cur, this.prev, 22).frac;
        if (this.motion < this.cfg.motionThr) this.stableN++; else this.stableN = 0;
        if (this.stableN === this.cfg.stableTicks) this.onStable(cur, now);
      }
      this.prev = cur;
      this.expire(now);
    }
    diff(a, b, thr, box) {
      let n = 0, tot = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      const W = this.W, H = this.H;
      const bx0 = box ? Math.floor(box[0] * W) : 0, by0 = box ? Math.floor(box[1] * H) : 0;
      const bx1 = box ? Math.ceil((box[0] + box[2]) * W) : W, by1 = box ? Math.ceil((box[1] + box[3]) * H) : H;
      for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) {
        const j = y * W + x; tot++;
        if (Math.abs(a[j] - b[j]) > thr) {
          n++;
          if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
        }
      }
      return { frac: tot ? n / tot : 0, box: n ? [x0 / W, y0 / H, (x1 - x0 + 1) / W, (y1 - y0 + 1) / H] : null };
    }
    meanAbs(a, b, box) {
      const W = this.W, H = this.H;
      const x0 = Math.floor(box[0] * W), y0 = Math.floor(box[1] * H), x1 = Math.ceil((box[0] + box[2]) * W), y1 = Math.ceil((box[1] + box[3]) * H);
      let s = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const j = y * W + x; s += Math.abs(a[j] - b[j]); n++; }
      return n ? s / n : 0;
    }
    // доля занятых клеток дна корзины относительно эталона пустой корзины
    fillOf(cur) {
      if (!this.empty) return null;
      const [gx, gy] = this.cfg.grid;
      let occ = 0;
      for (let cy = 0; cy < gy; cy++) for (let cx = 0; cx < gx; cx++) {
        const box = [cx / gx, cy / gy, 1 / gx, 1 / gy];
        if (this.diff(cur, this.empty, this.cfg.cellThr, box).frac > this.cfg.cellFrac) occ++;
      }
      return occ / (gx * gy);
    }
    // товар положили или вынули? Сравниваем зону изменения с пустой корзиной:
    // стала ближе к пустой → вынули.
    direction(cur, bg, box) {
      if (!this.empty) return "add";
      const dc = this.meanAbs(cur, this.empty, box), db = this.meanAbs(bg, this.empty, box);
      return dc < db * 0.75 ? "remove" : "add";
    }
    onStable(cur, now) {
      this.lastStableAt = now;
      if (this.calibrating) {
        this.calibrating = false; this.saveEmpty(cur); this.bg = cur; this.fill = 0;
        this.onEvent({ type: "calibrated" });
        return;
      }
      this.fill = this.fillOf(cur);
      if (this.checkEmpty) {
        this.checkEmpty = false;
        if (this.fill != null && this.fill > (this.cfg.notEmptyFill || 0.1)) this.onEvent({ type: "not_empty", fill: this.fill });
      }
      if (!this.bg) { this.bg = cur; return; }
      const ch = this.diff(cur, this.bg, 30);
      // Тряска / сдвиг камеры. ВАЖНО: ожидания по сканам НЕ стираем, а заполненность считается
      // от эталона пустой корзины — поэтому «тряхнуть тележку, чтобы спрятать товар» больше не работает.
      if (ch.frac > this.cfg.maxChange) { this.bg = cur; this.onEvent({ type: "reset", fill: this.fill }); return; }
      if (ch.frac < this.cfg.minChange) return;
      const dir = this.direction(cur, this.bg, ch.box);
      this.bg = cur;
      this.lastChangeBox = { box: ch.box, t: now, dir };
      if (dir === "remove") {
        this.removes = this.removes.filter((r) => now - r.t < this.cfg.removeWindowSec * 1000);
        const r = this.removes.shift();
        if (r) this.onEvent({ type: "removal_ok", key: r.key, box: ch.box });
        else { this.recentRemovals.push({ t: now }); this.onEvent({ type: "removed", box: ch.box, fill: this.fill }); }
        return;
      }
      const lab = this.labelFor(ch.box);
      this.adds = this.adds.filter((a) => now - a.t < this.cfg.scanGraceSec * 3000);
      const a = this.adds.shift();
      if (a) this.onEvent({ type: "ok", key: a.key, label: lab && lab.label, labelCls: lab && lab.cls, labelScore: lab && lab.score, frac: ch.frac, box: ch.box, fill: this.fill });
      else this.onEvent({ type: "suspicious", label: lab && lab.label, labelCls: lab && lab.cls, frac: ch.frac, box: ch.box, fill: this.fill });
    }
    expire(now) {
      const grace = this.cfg.scanGraceSec * 1000;
      // «пробил, но не положил» — только если сейчас камера видит спокойную корзину (никто не возится с товаром)
      for (let i = 0; i < this.adds.length; i++) {
        const a = this.adds[i];
        if (now - a.t > grace && this.stableN >= this.cfg.stableTicks) {
          this.adds.splice(i--, 1);
          if (a.key) this.onEvent({ type: "unplaced", key: a.key });
        }
      }
      for (let i = 0; i < this.removes.length; i++) {
        const r = this.removes[i];
        if (now - r.t > this.cfg.removeWindowSec * 1000) { this.removes.splice(i--, 1); this.onEvent({ type: "removal_unverified", key: r.key }); }
      }
      this.recentRemovals = this.recentRemovals.filter((r) => now - r.t < this.cfg.recentRemovalSec * 1000);
    }
    labelFor(box) {
      if (!this.detections.length || !this.vw) return null;
      let best = null, bestScore = 0;
      for (const d of this.detections) {
        if (d.cls === "person") continue;
        const [x, y, w, h] = d.box;
        const bx = [x / this.vw, y / this.vh, w / this.vw, h / this.vh];
        const ix = Math.max(0, Math.min(box[0] + box[2], bx[0] + bx[2]) - Math.max(box[0], bx[0]));
        const iy = Math.max(0, Math.min(box[1] + box[3], bx[1] + bx[3]) - Math.max(box[1], bx[1]));
        const s = ix * iy * d.score + d.score * 0.01;
        if (s > bestScore) { bestScore = s; best = d; }
      }
      return best ? { label: SC.ruLabel(best.cls), cls: best.cls, score: best.score } : null;
    }
    // рисуем рамки нейросети и зону изменения поверх превью
    draw(canvas) {
      const ctx = canvas.getContext("2d");
      const W = canvas.width, H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      if (this.vw) {
        for (const d of this.detections) {
          const [x, y, w, h] = d.box;
          const sx = W / this.vw, sy = H / this.vh;
          ctx.strokeStyle = d.cls === "person" ? "rgba(255,255,255,.5)" : "#22d3ee";
          ctx.lineWidth = 2;
          ctx.strokeRect(x * sx, y * sy, w * sx, h * sy);
          ctx.fillStyle = "rgba(0,0,0,.6)";
          const t = SC.ruLabel(d.cls) + " " + Math.round(d.score * 100) + "%";
          ctx.font = "bold 11px system-ui";
          ctx.fillRect(x * sx, y * sy - 14, ctx.measureText(t).width + 6, 14);
          ctx.fillStyle = "#fff";
          ctx.fillText(t, x * sx + 3, y * sy - 3);
        }
      }
      if (this.lastChangeBox && Date.now() - this.lastChangeBox.t < 2500) {
        const [x, y, w, h] = this.lastChangeBox.box;
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = this.lastChangeBox.dir === "remove" ? "#38bdf8" : "#facc15"; ctx.lineWidth = 2;
        ctx.strokeRect(x * W, y * H, w * W, h * H);
        ctx.setLineDash([]);
      }
    }
  }
  SC.BasketWatcher = BasketWatcher;
  if (typeof module !== "undefined" && module.exports) module.exports = { BasketWatcher, ruLabel: SC.ruLabel };
})(typeof window !== "undefined" ? window : null);
