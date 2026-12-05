// Общие функции BishCart: подпись QR, сканер камеры, звук, облако.
(function () {
  const SC = (window.SC = window.SC || {});

  // ---------- мелочи ----------
  SC.$ = (s, r = document) => r.querySelector(s);
  SC.fmt = (n) => Math.round(n).toLocaleString("ru-RU") + " сом";
  SC.esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  SC.uid = () => Math.random().toString(36).slice(2, 8).toUpperCase();
  SC.product = (id) => (window.SC_PRODUCTS || []).find((p) => p.id === id);


  // ---------- режим правки макета: ?edit=1 — любой текст на экране можно поменять кликом ----------
  if (/[?&]edit=1/.test(location.search)) {
    const on = () => {
      document.designMode = "on";
    };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", on) : on();
  }

  // ---------- base64url ----------
  const enc = new TextEncoder(), dec = new TextDecoder();
  SC.b64u = {
    fromBytes(bytes) {
      let s = ""; bytes = new Uint8Array(bytes);
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    },
    toBytes(str) {
      str = str.replace(/-/g, "+").replace(/_/g, "/");
      while (str.length % 4) str += "=";
      const bin = atob(str), out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    },
    fromText: (t) => SC.b64u.fromBytes(enc.encode(t)),
    toText: (s) => dec.decode(SC.b64u.toBytes(s))
  };

  // ---------- подписанные QR товаров ----------
  // Формат: SC1.<данные base64url>.<подпись ECDSA P-256 base64url>
  // Данные: {i:id, n:название, p:цена, c:категория, a:1 если 18+, w:вес кг (весовые)}
  const ALG = { name: "ECDSA", namedCurve: "P-256" };
  const SIG = { name: "ECDSA", hash: "SHA-256" };
  let pubKeyPromise = null;
  SC.pubKey = () => (pubKeyPromise ||= crypto.subtle.importKey("jwk", window.SC_PUBLIC_KEY, ALG, false, ["verify"]));

  SC.signProduct = async (data, privJwk) => {
    const key = await crypto.subtle.importKey("jwk", privJwk, ALG, false, ["sign"]);
    const body = SC.b64u.fromText(JSON.stringify(data));
    const sig = await crypto.subtle.sign(SIG, key, enc.encode(body));
    return "SC1." + body + "." + SC.b64u.fromBytes(sig);
  };

  // → {ok:true, data} | {ok:false, reason:"fake"|"foreign"|"receipt", raw}
  SC.parseProductQR = async (text) => {
    if (text.startsWith("SCR1.")) return { ok: false, reason: "receipt", raw: text };
    const parts = text.split(".");
    if (parts.length !== 3 || parts[0] !== "SC1") return { ok: false, reason: "foreign", raw: text };
    try {
      const valid = await crypto.subtle.verify(SIG, await SC.pubKey(), SC.b64u.toBytes(parts[2]), enc.encode(parts[1]));
      const data = JSON.parse(SC.b64u.toText(parts[1]));
      return valid ? { ok: true, data } : { ok: false, reason: "fake", data, raw: text };
    } catch (e) {
      let data = null;
      try { data = JSON.parse(SC.b64u.toText(parts[1])); } catch (e2) {}
      return { ok: false, reason: "fake", data, raw: text };
    }
  };

  // ---------- чек для охранника ----------
  SC.encodeReceipt = (r) => "SCR1." + SC.b64u.fromText(JSON.stringify(r));
  SC.decodeReceipt = (text) => {
    if (!text.startsWith("SCR1.")) return null;
    try { return JSON.parse(SC.b64u.toText(text.slice(5))); } catch (e) { return null; }
  };

  // ---------- генерация картинки QR (библиотека qrcode-generator) ----------
  SC.qrSvg = (text, cell = 4, margin = 2) => {
    if (!window.qrcode) return '<div style="padding:20px;color:#111;font:14px system-ui">QR не создан: нет интернета для библиотеки</div>';
    qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
    const qr = qrcode(0, "M");
    qr.addData(text, "Byte");
    qr.make();
    return qr.createSvgTag({ cellSize: cell, margin, scalable: true });
  };

  // ---------- звук и вибрация ----------
  let actx = null;
  SC.unlockAudio = () => { try { actx ||= new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch (e) {} };
  SC.beep = (type = "ok") => {
    try {
      SC.unlockAudio();
      const seq = { ok: [[1760, 0.09]], bad: [[220, 0.18], [180, 0.25]], warn: [[880, 0.12], [660, 0.12], [880, 0.12]], pay: [[1046, 0.1], [1318, 0.1], [1568, 0.2]] }[type];
      let t = actx.currentTime;
      seq.forEach(([f, d]) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = type === "bad" ? "sawtooth" : "square";
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + d);
        o.connect(g).connect(actx.destination);
        o.start(t); o.stop(t + d + 0.02);
        t += d + 0.03;
      });
      if (navigator.vibrate) navigator.vibrate(type === "ok" ? 60 : type === "pay" ? [80, 60, 80] : [200, 100, 200]);
    } catch (e) {}
  };

  // ---------- камера + распознавание QR ----------
  // Использует встроенный BarcodeDetector Chrome (быстро), иначе — jsQR.
  SC.Scanner = class {
    constructor(video, onCode, opts = {}) {
      this.video = video; this.onCode = onCode;
      this.facing = opts.facing || "environment";
      this.cooldownMs = opts.cooldownMs ?? 2500;
      this.last = {}; this.running = false;
      this.canvas = document.createElement("canvas");
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    }
    async start() {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: this.facing }, width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      this.video.srcObject = this.stream;
      this.video.setAttribute("playsinline", "");
      this.video.muted = true;
      await this.video.play();
      // пробуем автофокус на близкие предметы
      try {
        const track = this.stream.getVideoTracks()[0];
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        if (caps.focusMode && caps.focusMode.includes("continuous")) await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
      } catch (e) {}
      if ("BarcodeDetector" in window) {
        try {
          const fmts = await BarcodeDetector.getSupportedFormats();
          if (fmts.includes("qr_code")) this.detector = new BarcodeDetector({ formats: ["qr_code"] });
        } catch (e) {}
      }
      this.mode = this.detector ? "BarcodeDetector" : window.jsQR ? "jsQR" : "нет";
      this.running = true;
      this.loop();
      return this.mode;
    }
    stop() { this.running = false; this.stream && this.stream.getTracks().forEach((t) => t.stop()); }
    async loop() {
      if (!this.running) return;
      try {
        if (this.video.readyState >= 2) {
          let codes = [];
          if (this.detector) {
            codes = (await this.detector.detect(this.video)).map((c) => c.rawValue);
          } else if (window.jsQR) {
            const w = 640, h = Math.round((this.video.videoHeight / this.video.videoWidth) * 640) || 360;
            this.canvas.width = w; this.canvas.height = h;
            this.ctx.drawImage(this.video, 0, 0, w, h);
            const img = this.ctx.getImageData(0, 0, w, h);
            const r = jsQR(img.data, w, h, { inversionAttempts: "dontInvert" });
            if (r) codes = [r.data];
          }
          const now = Date.now();
          for (const c of codes) {
            if (!c) continue;
            if (this.last[c] && now - this.last[c] < this.cooldownMs) { this.last[c] = now; continue; }
            this.last[c] = now;
            this.onCode(c);
          }
        }
      } catch (e) { /* кадр пропускаем */ }
      setTimeout(() => this.loop(), this.detector ? 120 : 200);
    }
  };

  // ---------- облако: Firebase или локально (BroadcastChannel) ----------
  // Одинаковый интерфейс: setCart, event, onCarts, onEvents, sendCommand, onCommand
  SC.Cloud = class {
    constructor() {
      const cfg = window.SC_CONFIG && window.SC_CONFIG.firebase;
      this.mode = "local";
      if (cfg && window.firebase) {
        try {
          firebase.initializeApp(cfg);
          this.db = firebase.database();
          this.mode = "firebase";
        } catch (e) { console.warn("Firebase не поднялся, работаем локально", e); }
      }
      if (this.mode === "local") {
        this.bc = "BroadcastChannel" in window ? new BroadcastChannel("bishcart") : null;
        this.handlers = { carts: [], events: [], cmd: [] };
        if (this.bc) this.bc.onmessage = (m) => this._local(m.data);
      }
    }
    _local(msg) {
      if (msg.type === "cart") this.handlers.carts.forEach((h) => h({ [msg.cart.cartId]: msg.cart }, true));
      if (msg.type === "event") this.handlers.events.forEach((h) => h(msg.ev));
      if (msg.type === "cmd") this.handlers.cmd.forEach((h) => h(msg.cartId, msg.cmd));
    }
    _post(msg) { if (this.bc) this.bc.postMessage(msg); }
    setCart(cart) {
      if (this.mode === "firebase") this.db.ref("carts/" + cart.cartId).set(cart).catch(() => {});
      else this._post({ type: "cart", cart });
    }
    event(ev) {
      ev.ts = Date.now();
      if (this.mode === "firebase") this.db.ref("events").push(ev).catch(() => {});
      else this._post({ type: "event", ev });
    }
    onCarts(h) {
      if (this.mode === "firebase") this.db.ref("carts").on("value", (s) => h(s.val() || {}, false));
      else this.handlers.carts.push(h);
    }
    onEvents(h) {
      if (this.mode === "firebase") this.db.ref("events").limitToLast(500).on("child_added", (s) => h(s.val()));
      else this.handlers.events.push(h);
    }
    sendCommand(cartId, cmd) {
      cmd.ts = Date.now();
      if (this.mode === "firebase") this.db.ref("commands/" + cartId).push(cmd).catch(() => {});
      else this._post({ type: "cmd", cartId, cmd });
    }
    onCommand(cartId, h) {
      if (this.mode === "firebase") {
        const ref = this.db.ref("commands/" + cartId);
        ref.on("child_added", (s) => { const c = s.val(); s.ref.remove(); if (Date.now() - (c.ts || 0) < 60000) h(c); });
      } else this.handlers.cmd.push((id, c) => id === cartId && h(c));
    }
    clearAll() {
      if (this.mode === "firebase") return Promise.all(["carts", "events", "commands"].map((p) => this.db.ref(p).remove()));
    }
  };
})();
