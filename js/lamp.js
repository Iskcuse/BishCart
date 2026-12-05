// Физическая лампа статуса на ESP32 по Bluetooth (Web Bluetooth, Chrome на Android).
// Команды: "O" — выкл, "Y" — жёлтый, "G" — зелёный, "R" — красный, "A" — тревога (мигание + сирена),
//          "S" — короткая вспышка при скане.
// Насадка → телефон (уведомления): "T" — крепление вскрыто, "t" — крепление закрыто.
(function () {
  const SC = (window.SC = window.SC || {});
  SC.Lamp = class {
    constructor(onChange) {
      this.onChange = onChange || (() => {});
      this.char = null; this.device = null; this.state = "O"; this.queue = Promise.resolve();
      this.onNotify = () => {};
    }
    get supported() { return !!navigator.bluetooth; }
    get connected() { return !!(this.device && this.device.gatt.connected && this.char); }
    async connect() {
      const cfg = window.SC_CONFIG.lamp;
      this.device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: cfg.namePrefix }],
        optionalServices: [cfg.service]
      });
      this.device.addEventListener("gattserverdisconnected", () => { this.char = null; this.onChange(false); this.reconnect(); });
      await this._attach();
    }
    async _attach() {
      const cfg = window.SC_CONFIG.lamp;
      const server = await this.device.gatt.connect();
      const svc = await server.getPrimaryService(cfg.service);
      this.char = await svc.getCharacteristic(cfg.characteristic);
      // старые прошивки без датчика вскрытия просто не имеют этой характеристики
      try {
        const tx = await svc.getCharacteristic(cfg.notify || "6e400003-b5a3-f393-e0a9-e50e24dcca9e");
        tx.addEventListener("characteristicvaluechanged", (e) => {
          const s = new TextDecoder().decode(e.target.value);
          for (const c of s) this.onNotify(c);
        });
        await tx.startNotifications();
      } catch (e) {}
      this.onChange(true);
      await this.send(this.state, true);
    }
    async reconnect(tries = 5) {
      for (let i = 0; i < tries && !this.connected; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        try { await this._attach(); } catch (e) {}
      }
    }
    send(cmd, force) {
      if (cmd !== "S") { if (!force && cmd === this.state) return this.queue; this.state = cmd; }
      if (!this.char) return this.queue;
      const data = new TextEncoder().encode(cmd);
      this.queue = this.queue.then(() =>
        (this.char.writeValueWithoutResponse ? this.char.writeValueWithoutResponse(data) : this.char.writeValue(data)).catch(() => {})
      );
      return this.queue;
    }
  };
})();
