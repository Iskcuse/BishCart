// Рекомендательный движок рекламы: выбирает акцию по содержимому корзины.
// Демо-версия: правила + оценка релевантности. В продакшене — модель на истории покупок
// (какие товары берут вместе), но интерфейс тот же: корзина → лучшая акция.
(function () {
  const SC = (window.SC = window.SC || {});
  SC.AdEngine = class {
    constructor() { this.shown = {}; this.welcomeIdx = 0; this.current = null; }
    reset() { this.shown = {}; this.current = null; }
    // items: строки чека; lastCat: категория последнего пробитого товара
    pick(items, lastCat) {
      const cats = {}; items.forEach((it) => (cats[it.cat] = (cats[it.cat] || 0) + it.qty));
      const inCart = new Set(items.map((i) => i.id));
      let best = null, bestScore = 0;
      for (const ad of window.SC_ADS || []) {
        if (inCart.has(ad.promo)) continue; // уже купил — не надоедаем
        let s = 0;
        ad.triggers.forEach((t) => { if (cats[t]) s += 1 + Math.min(cats[t], 3) * 0.2; if (t === lastCat) s += 1.5; });
        if (!s) continue;
        s += ad.discount / 100; // чуть выше — более щедрые акции
        if (this.current && this.current.id === ad.id) s += 0.3; // не дёргаем экран без причины
        if (s > bestScore) { bestScore = s; best = ad; }
      }
      if (best) {
        const matched = best.triggers.filter((t) => cats[t]);
        const why = items.filter((i) => matched.includes(i.cat)).map((i) => i.name.split(" ")[0].toLowerCase());
        return { ...best, why: "Подобрано к: " + [...new Set(why)].slice(0, 2).join(", ") };
      }
      return null;
    }
    nextWelcome() {
      const list = window.SC_WELCOME_ADS || [];
      const ad = list[this.welcomeIdx++ % list.length];
      return { ...ad, id: null, welcome: true };
    }
    // возвращает true, если это первый показ в этой покупке (для статистики)
    markShown(ad) {
      if (!ad || !ad.id || this.shown[ad.id]) return false;
      this.shown[ad.id] = Date.now();
      return true;
    }
    // если пробили рекламируемый товар после показа — конверсия + скидка
    conversionFor(productId) {
      return (window.SC_ADS || []).find((a) => a.promo === productId && this.shown[a.id]);
    }
  };
})();
