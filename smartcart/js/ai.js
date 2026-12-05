// ИИ-контроль корзины (работает прямо на телефоне, без облака).
// Два слоя:
//  1) Детектор изменений сцены: камера смотрит в корзину; когда картинка «успокоилась»
//     и отличается от прошлого спокойного кадра — в корзине что-то появилось/изменилось.
//     Тряску при движении тележки отсекаем: если изменился почти весь кадр — это не товар.
//  2) Нейросеть COCO-SSD (TensorFlow.js) подписывает, ЧТО видно: бутылка, банан, яблоко...
// Если изменение в корзине случилось без скана в последние N секунд — сигнал «положили без скана».
(function () {
  const SC = (window.SC = window.SC || {});

  const RU = {
    bottle: "бутылка", banana: "банан", apple: "яблоко", orange: "апельсин", cup: "стакан", "wine glass": "бокал",
    sandwich: "сэндвич", broccoli: "брокколи", carrot: "морковь", donut: "пончик", cake: "торт", pizza: "пицца",
    "cell phone": "телефон", book: "книга / пачка", handbag: "сумка", backpack: "рюкзак", bowl: "миска",
    scissors: "ножницы", "teddy bear": "игрушка", vase: "ваза", remote: "пульт", mouse: "мышь", clock: "часы",
    toothbrush: "зубная щётка", "hot dog": "хот-дог", spoon: "ложка", knife: "нож", fork: "вилка", umbrella: "зонт",
    "sports ball": "мяч", person: "рука/человек", suitcase: "коробка"
  };
  SC.ruLabel = (c) => RU[c] || c;

  SC.BasketWatcher = class {
    constructor(video, opts) {
      this.video = video;
      this.cfg = Object.assign({ minChange: 0.03, maxChange: 0.55, scanGraceSec: 10 }, opts || {});
      this.W = 80; this.H = 60;
      this.cv = document.createElement("canvas"); this.cv.width = this.W; this.cv.height = this.H;
      this.cx = this.cv.getContext("2d", { willReadFrequently: true });
      this.prev = null; this.bg = null; this.stableTicks = 0;
      this.credits = []; // таймстемпы сканов, «разрешающие» изменение корзины
      this.detections = []; this.model = null; this.modelState = "загрузка";
      this.onEvent = () => {}; this.onStatus = () => {};
      this.lastChangeBox = null; this.motion = 0; this.paused = false;
    }
    async start() {
      this.running = true;
      this.tick();
      this.loadModel();
    }
    async loadModel() {
      try {
        if (!window.cocoSsd || !window.tf) throw new Error("нет библиотек");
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
      const t0 = performance.now();
      try {
        if (this.video.readyState >= 2 && !this.paused) {
          const preds = await this.model.detect(this.video, 8, 0.45);
          this.detections = preds.map((p) => ({ cls: p.class, score: p.score, box: p.bbox }));
          this.vw = this.video.videoWidth; this.vh = this.video.videoHeight;
        }
      } catch (e) {}
      this.fps = 1000 / Math.max(1, performance.now() - t0);
      setTimeout(() => this.detectLoop(), 600);
    }
    // покупатель отсканировал товар / удалил товар из чека — изменение корзины ожидаемо
    grant() { this.credits.push(Date.now()); }
    rebase() { this.bg = null; this.stableTicks = 0; }

    frame() {
      this.cx.drawImage(this.video, 0, 0, this.W, this.H);
      const d = this.cx.getImageData(0, 0, this.W, this.H).data;
      const g = new Float32Array(this.W * this.H);
      let sum = 0;
      for (let i = 0, j = 0; i < d.length; i += 4, j++) { g[j] = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; sum += g[j]; }
      const mean = sum / g.length;
      for (let j = 0; j < g.length; j++) g[j] -= mean; // компенсация автоэкспозиции
      return g;
    }
    diff(a, b, thr) {
      let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (let j = 0; j < a.length; j++) {
        if (Math.abs(a[j] - b[j]) > thr) {
          n++;
          const x = j % this.W, y = (j / this.W) | 0;
          if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
        }
      }
      return { frac: n / a.length, box: n ? [x0 / this.W, y0 / this.H, (x1 - x0 + 1) / this.W, (y1 - y0 + 1) / this.H] : null };
    }
    tick() {
      if (!this.running) return;
      try {
        if (this.video.readyState >= 2 && !this.paused) {
          const cur = this.frame();
          if (this.prev) {
            this.motion = this.diff(cur, this.prev, 22).frac;
            if (this.motion < 0.012) this.stableTicks++; else this.stableTicks = 0;
            if (this.stableTicks === 4) this.onStable(cur); // ~1 сек тишины
          }
          this.prev = cur;
        }
      } catch (e) {}
      setTimeout(() => this.tick(), 250);
    }
    onStable(cur) {
      if (!this.bg) { this.bg = cur; return; }
      const ch = this.diff(cur, this.bg, 30);
      if (ch.frac > this.cfg.maxChange) { this.bg = cur; this.credits = []; this.onEvent({ type: "reset" }); return; }
      if (ch.frac < this.cfg.minChange) return;
      this.bg = cur;
      this.lastChangeBox = { box: ch.box, t: Date.now() };
      const label = this.labelFor(ch.box);
      const now = Date.now();
      this.credits = this.credits.filter((t) => now - t < this.cfg.scanGraceSec * 1000);
      if (this.credits.length) {
        this.credits.shift();
        this.onEvent({ type: "ok", label, frac: ch.frac, box: ch.box });
      } else {
        this.onEvent({ type: "suspicious", label, frac: ch.frac, box: ch.box });
      }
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
      return best ? SC.ruLabel(best.cls) : null;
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
        ctx.strokeStyle = "#facc15"; ctx.lineWidth = 2;
        ctx.strokeRect(x * W, y * H, w * W, h * H);
        ctx.setLineDash([]);
      }
    }
  };
})();
