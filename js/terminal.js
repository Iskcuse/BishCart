// Терминал на ручке тележки: скан → чек → реклама → ИИ-сверка → оплата → статус лампы → геозона.
(function () {
  const SC = window.SC, $ = SC.$, CFG = window.SC_CONFIG, core = SC.core;
  const RISK = Object.assign({ threshold: 40, randomAuditRate: 0 }, CFG.risk || {});
  const DISTINCT = new Set(["bottle", "banana", "apple", "orange", "broccoli", "carrot", "wine glass"]);

  // ---------- состояние ----------
  const params = new URLSearchParams(location.search);
  let cartId = params.get("cart") || localStorage.getItem("sc_cart") || "7";
  localStorage.setItem("sc_cart", cartId);

  const freshSignals = () => ({ fixedAlert: 0, unverifiedRemoval: 0, acceptedUnplaced: 0, labelMismatch: 0, fillMore: 0, fakeQr: 0, tamper: 0 });
  function freshSession() {
    const session = SC.uid();
    return {
      session,
      items: [],               // {key,id,name,price,qty,cat,emoji,age18,weight,w,disc,adId,base}
      age18Confirmed: false,
      aiAlerts: [],            // {id,t,label,state:"fix"|"open"|"ok"}
      payment: "none",         // none | pending | paid | failed
      paidAt: null,
      paidSum: 0,              // сколько уже оплачено (для дозаказа)
      lastCat: null,
      ad: null,
      sig: freshSignals(),     // сигналы риск-скора
      fill: null,              // результат ИИ-сверки «корзина ↔ чек»
      fillAck: false,          // покупатель сказал «всё пробито»
      audit: core.auditDraw(session, RISK.randomAuditRate),
      removeMode: null,        // {key} — ждём QR убираемого товара
      suggestions: [],         // {key} — «пробили, но не положили»
      stats: { verifiedRemovals: 0 }
    };
  }
  const S = freshSession();
  S.tamper = false;            // насадку пытались снять (переживает новую покупку до решения сотрудника)
  S.geoAckZone = null;         // сотрудник снял гео-тревогу для этой зоны

  const cloud = new SC.Cloud();
  const ads = new SC.AdEngine();
  const lamp = new SC.Lamp(updateLampUI);
  const fence = new core.GeoFence(CFG.geo || { zones: {} });
  let watcher = null, scanner = null, demoFill = null;

  // ---------- расчёты ----------
  const lineSum = core.lineSum;
  const total = () => core.total(S.items);
  const saved = () => S.items.reduce((s, it) => s + (it.price * it.qty - lineSum(it)), 0);
  const count = () => core.count(S.items);
  const due = () => core.amountDue(S.items, S.paidSum);
  const age18Pending = () => S.items.some((i) => i.age18) && !S.age18Confirmed;
  const openAI = () => S.aiAlerts.filter((a) => a.state === "open" || a.state === "fix");
  const paidNow = () => S.payment === "paid" && due() === 0;
  const geo = () => fence.state(paidNow());
  const geoAlarm = () => { const g = geo(); return g.alarm && S.geoAckZone !== g.zone; };
  const alarm = () => geoAlarm() || S.tamper;
  function risk() {
    return core.riskScore(Object.assign({}, S.sig, {
      openAlert: S.aiAlerts.filter((a) => a.state === "open").length,
      tamper: S.tamper ? 1 : 0
    }));
  }

  // Логика лампы — в js/core.js (lampStatus):
  //  A тревога · R оплата не прошла · Y проверка (18+, риск ИИ, выборочная) · G оплачено · O покупка идёт
  function status() {
    return core.lampStatus({ alarm: alarm(), payment: S.payment, age18Pending: age18Pending(), risk: risk().score, threshold: RISK.threshold, due: due(), audit: S.audit });
  }
  const STATUS_TEXT = { O: "Покупка идёт", Y: "Нужна проверка", G: "Оплачено", R: "Нужен сотрудник", A: "Тревога" };
  const STATUS_COLOR = { O: "transparent", Y: "#facc15", G: "#22c55e", R: "#ef4444", A: "#ef4444" };
  function checkReasons() {
    const r = [];
    if (age18Pending()) r.push("подтверждение возраста (товар 18+)");
    const rk = risk();
    if (rk.score >= RISK.threshold) rk.reasons.forEach((x) => r.push("ИИ: " + x.text));
    if (S.audit && paidNow() && !r.length) r.push("выборочная проверка — случайно выбирается " + Math.round(RISK.randomAuditRate * 100) + "% покупок");
    return r;
  }

  // ---------- UI: чек ----------
  let lastAddedKey = null;
  function renderItems() {
    const box = $("#items");
    if (!S.items.length) {
      box.innerHTML = '<div class="empty"><div class="big">📦</div>Корзина пуста.<br>Поднесите QR товара к камере.</div>';
    } else {
      box.innerHTML = S.items.map((it) => {
        const sub = [];
        sub.push(it.weight ? `${String(it.w).replace(".", ",")} кг × ${SC.fmt(it.base)}/кг` : `${it.qty} × ${SC.fmt(it.price)}`);
        if (it.disc) sub.push(`<span class="promo">акция −${it.disc}%</span>`);
        if (it.age18) sub.push(`<span class="a18">18+ ${S.age18Confirmed ? "✓ подтверждено" : "· подтвердит сотрудник"}</span>`);
        return `<div class="item ${it.key === lastAddedKey ? "new" : ""}" data-key="${SC.esc(it.key)}">
          <div class="em">${it.emoji || "🛍️"}</div>
          <div><div class="nm">${SC.esc(it.name)}</div><div class="sub">${sub.join(" · ")}</div></div>
          <div class="pr">${it.disc ? `<s>${SC.fmt(it.price * it.qty)}</s>` : ""}${SC.fmt(lineSum(it))}</div></div>`;
      }).join("");
      const el = box.querySelector(".item.new"); if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    lastAddedKey = null;
    const n = count();
    $("#count").textContent = n + " " + plural(n, "товар", "товара", "товаров");
    $("#total").textContent = SC.fmt(total());
    $("#save").textContent = (saved() ? "Экономия по акциям: " + SC.fmt(saved()) : "") + (S.paidSum && due() ? ` · оплачено ${SC.fmt(S.paidSum)}, доплатить ${SC.fmt(due())}` : "");
    const pb = $("#payBtn");
    pb.disabled = !S.items.length || paidNow();
    pb.textContent = S.paidSum && due() ? "Доплатить " + SC.fmt(due()) : paidNow() ? "Оплачено" : "Оплатить";
    renderFill();
    renderSuggest();
  }
  const plural = (n, a, b, c) => (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c);

  function observedFill() { return watcher && watcher.empty ? watcher.fill : demoFill; }
  function renderFill() {
    const obs = observedFill();
    if (obs == null) { $("#fillRow").textContent = ""; return; }
    const fc = core.fillCheck(core.expectedFill(S.items, window.SC_PRODUCTS), obs, CFG.ai.fillSlack);
    const mark = fc.verdict === "more" ? "⚠ в корзине больше, чем в чеке" : "✓ совпадает";
    $("#fillRow").textContent = `🧠 Корзина ↔ чек: занято ${Math.round(obs * 100)}% дна, по чеку ≈${Math.round(fc.expected * 100)}% · ${mark}`;
  }

  // «Пробили, но не положили» — ИИ сам предлагает исправить чек, без сотрудника
  function renderSuggest() {
    S.suggestions = S.suggestions.filter((s) => S.items.some((i) => i.key === s.key));
    $("#suggest").innerHTML = S.payment === "paid" ? "" : S.suggestions.map((s) => {
      const it = S.items.find((i) => i.key === s.key);
      return `<div class="sg" data-key="${SC.esc(s.key)}"><span>🧠 Камера не видела, чтобы <b>${SC.esc(it.name)}</b> положили в корзину. Пробили дважды или передумали?</span>
        <button class="go" data-sg="rm">Убрать 1 шт. из чека</button><button data-sg="keep">Он в корзине</button></div>`;
    }).join("");
  }
  $("#suggest").addEventListener("click", (e) => {
    const b = e.target.closest("[data-sg]"); if (!b) return;
    const key = b.closest(".sg").dataset.key;
    S.suggestions = S.suggestions.filter((s) => s.key !== key);
    if (b.dataset.sg === "rm") doRemove(key, "unplaced");
    else render();
  });

  // ---------- UI: реклама ----------
  let welcomeTimer = null;
  function renderAd(force) {
    const pick = ads.pick(S.items, S.lastCat);
    if (!pick) {
      if (!S.ad || !S.ad.welcome || force) showAd(ads.nextWelcome());
      if (!welcomeTimer) welcomeTimer = setInterval(() => { if (S.ad && S.ad.welcome) showAd(ads.nextWelcome()); }, 7000);
      return;
    }
    if (S.ad && S.ad.id === pick.id) return;
    showAd(pick);
  }
  function showAd(ad) {
    S.ad = ad;
    const el = $("#ad");
    el.classList.remove("swap"); void el.offsetWidth; el.classList.add("swap");
    el.style.setProperty("--adbg", ad.bg);
    $("#adEmoji").textContent = ad.emoji;
    $("#adTitle").textContent = ad.title;
    $("#adText").textContent = ad.text;
    $("#adBrand").textContent = ad.brand ? "Партнёр: " + ad.brand : CFG.storeName;
    $("#adDisc").innerHTML = ad.discount ? `<span class="ad-disc">−${ad.discount}%</span>` : "";
    $("#adWhy").textContent = ad.why ? ad.why + (ad.shelf ? " · " + ad.shelf : "") : "";
    const p = ad.promo && SC.product(ad.promo);
    $("#adPrice").innerHTML = p ? `<s>${SC.fmt(p.price)}</s><b>${SC.fmt(p.price * (1 - ad.discount / 100))}</b>` : "";
    if (ads.markShown(ad)) cloud.event({ type: "ad_shown", cartId, ad: ad.id, brand: ad.brand, session: S.session });
  }

  // ---------- UI: статус и тревога ----------
  let lastStatus = null, sirenT = null, lastAlarmKey = null;
  function renderStatus() {
    const st = status();
    document.body.dataset.lamp = st;
    document.documentElement.style.setProperty("--lamp", STATUS_COLOR[st]);
    $("#statusDot").className = "dot " + st;
    let txt = STATUS_TEXT[st];
    if (st === "Y") txt = age18Pending() ? "18+: нужен сотрудник" : risk().score >= RISK.threshold ? "ИИ: нужна проверка" : "Выборочная проверка";
    $("#statusText").textContent = txt;
    lamp.send(st);
    lastStatus = st;
    renderAlarm();
  }
  function renderAlarm() {
    const on = alarm();
    const g = geo();
    const key = on ? (S.tamper ? "tamper" : "geo:" + g.zone) : null;
    if (key !== lastAlarmKey) {
      if (key) {
        cloud.event({ type: S.tamper ? "tamper" : "geo_alarm", cartId, zone: g.zone, reason: S.tamper ? "насадку пытались снять" : g.reason, pos: g.pos ? { lat: g.pos.lat, lng: g.pos.lng } : null, paid: paidNow(), session: S.session });
      } else if (lastAlarmKey) {
        cloud.event({ type: "alarm_off", cartId, zone: g.zone, session: S.session });
      }
      lastAlarmKey = key;
    }
    $("#alarm").classList.toggle("open", on);
    if (on) {
      $("#alarmTitle").textContent = S.tamper ? "Насадку пытаются снять" : g.zone === "outside" ? "Тележка покинула территорию" : "Неоплаченная тележка на парковке";
      $("#alarmText").textContent = S.tamper ? "Крепление вскрыто без ключа сотрудника." : g.zone === "outside" ? "Вернитесь в зону магазина или на парковку." : "Оплатите покупки или вернитесь в магазин.";
      if (!sirenT) sirenT = setInterval(() => SC.beep("bad"), 1200);
    } else if (sirenT) { clearInterval(sirenT); sirenT = null; }
  }

  function render() {
    renderItems();
    renderAd();
    renderStatus();
    pushCloud();
    if ($("#doneModal").classList.contains("open")) renderDone();
  }

  let pushT = null;
  function snapshot() {
    const rk = risk(), g = geo();
    return {
      cartId, session: S.session, status: status(), payment: S.payment, total: total(), saved: saved(), count: count(),
      paidSum: S.paidSum, due: due(),
      age18Pending: age18Pending(), aiOpen: openAI().length,
      risk: rk.score, reasons: rk.reasons.map((r) => r.text), audit: !!(S.audit && paidNow()),
      zone: g.zone, alarm: alarm(), tamper: !!S.tamper, pos: g.pos ? { lat: g.pos.lat, lng: g.pos.lng } : null,
      items: S.items.map((i) => ({ id: i.id, name: i.name, qty: i.qty, sum: lineSum(i), cat: i.cat, disc: i.disc || 0, age18: !!i.age18 })),
      ad: S.ad && S.ad.id ? S.ad.id : null, updated: Date.now()
    };
  }
  function pushCloud() { clearTimeout(pushT); pushT = setTimeout(() => cloud.setCart(snapshot()), 300); }

  // ---------- всплывашки ----------
  function toast(text, kind = "", ms = 2600) {
    const t = document.createElement("div");
    t.className = "toast " + kind; t.innerHTML = text;
    $("#toasts").appendChild(t);
    setTimeout(() => t.remove(), ms);
    while ($("#toasts").children.length > 2) $("#toasts").firstChild.remove();
  }
  function hint(a, b) { $("#hint1").textContent = a; $("#hint2").textContent = b || ""; }

  // ---------- добавление товара ----------
  let lastScan = { key: null, t: 0 };
  function addProduct(d, source = "scan") {
    const base = SC.product(d.i) || {};
    const key = d.w ? d.i + "-" + (d.l || SC.uid()) : d.i;

    // режим удаления: QR убираемого товара
    if (S.removeMode) {
      if (key === S.removeMode.key || (!d.w && d.i === S.removeMode.key)) { closeModal("rmModal"); doRemove(S.removeMode.key, "qr"); S.removeMode = null; }
      else { SC.beep("warn"); toast(`Это другой товар: ${SC.esc(d.n || base.name)}.<br><small>Поднесите QR того товара, который убираете.</small>`, "warn"); }
      return;
    }

    // дозаказ: после оплаты можно взять ещё — появится сумма «доплатить»
    if (S.payment === "paid") { S.payment = "none"; toast(`🛒 Дозаказ: оплачено ${SC.fmt(S.paidSum)}, новый товар нужно доплатить.`, "", 3500); closeModal("doneModal"); }
    if (S.payment === "pending") closeModal("payModal"), (S.payment = "none");

    const it = {
      key, id: d.i, name: d.n || base.name, cat: d.c || base.cat, emoji: base.emoji, age18: !!(d.a || base.age18),
      weight: !!d.w, w: d.w, base: d.w ? Math.round(d.p / d.w) : d.p, price: d.p, qty: 1, disc: 0
    };
    const ex = S.items.find((x) => x.key === it.key);
    if (ex && !it.weight) ex.qty++;
    else if (ex && it.weight) { SC.beep("warn"); toast("Эта весовая этикетка уже в чеке", "warn"); return; }
    else S.items.push(it);
    const line = ex || it;

    // реклама сработала? → скидка + конверсия
    const conv = ads.conversionFor(it.id);
    if (conv && !line.disc) {
      line.disc = conv.discount; line.adId = conv.id;
      setTimeout(() => toast(`🎉 Скидка ${conv.discount}% по акции применена!`, "good"), 400);
      cloud.event({ type: "ad_conversion", cartId, ad: conv.id, brand: conv.brand, product: it.id, discountSum: Math.round(it.price * conv.discount / 100), session: S.session });
    }

    S.lastCat = it.cat;
    lastAddedKey = line.key;
    S.fillAck = false;
    // если покупатель досканировал товар после сигнала ИИ — снимаем сигнал (товар уже в корзине — ждать его не надо)
    const fix = S.aiAlerts.find((a) => a.state === "fix");
    if (fix) { fix.state = "ok"; S.sig.fixedAlert++; toast("👍 Спасибо! Сигнал ИИ снят.", "good"); }
    else if (watcher) watcher.expectAdd(line.key);

    const now = Date.now();
    const twice = !it.weight && lastScan.key === line.key && now - lastScan.t < 5000;
    lastScan = { key: line.key, t: now };

    SC.beep(it.age18 ? "warn" : "ok");
    lamp.send("S");
    if (twice) toast(`${it.emoji || "✅"} ${SC.esc(it.name)} × ${line.qty}<br><small>Пробили второй раз? Если случайно — ИИ сам предложит убрать лишний.</small>`, "", 3000);
    else if (it.age18 && !S.age18Confirmed) toast(`🔞 ${SC.esc(it.name)}: товар 18+.<br><small>Сотрудник подтвердит возраст на выходе.</small>`, "warn", 3500);
    else toast(`${it.emoji || "✅"} ${SC.esc(it.name)} — ${SC.fmt(it.price)}`, "", 1600);
    hint("Положите товар в корзину", "ИИ проверит, что в корзину попал отсканированный товар");
    setTimeout(() => hint("Поднесите QR товара к камере над корзиной", "Пик — товар в чеке. Затем положите его в корзину."), 4000);
    cloud.event({ type: "scan", cartId, product: it.id, name: it.name, price: it.price, cat: it.cat, age18: it.age18, source, session: S.session });
    render();
  }

  async function onCode(text) {
    const r = await SC.parseProductQR(text);
    if (r.ok) return addProduct(r.data);
    if (r.reason === "receipt") return; // это чек другой тележки
    SC.beep("bad");
    if (r.reason === "fake") {
      S.sig.fakeQr++;
      toast(`🚫 Недействительный QR!<br><small>Подпись не совпадает — код подделан${r.data ? `: «${SC.esc(r.data.n)}» за ${SC.fmt(r.data.p)}` : ""}</small>`, "bad", 4500);
      cloud.event({ type: "fake_qr", cartId, name: r.data && r.data.n, session: S.session });
      render();
    } else {
      toast("Это не товарный QR магазина", "warn");
    }
  }

  // ---------- удаление из чека с ИИ-подтверждением ----------
  // Раньше: удалить можно, но ИИ «прощал» любое изменение → можно убрать из чека и оставить в корзине.
  // Теперь: покупатель вынимает товар и подносит его QR. Камера подтверждает изъятие → сотрудник не нужен.
  // Не подтвердила → баллы риска (одно такое удаление не зажигает жёлтый, систематическое — да).
  $("#items").addEventListener("click", (e) => {
    const el = e.target.closest(".item"); if (!el) return;
    if (S.payment === "paid") { toast("Покупка оплачена. Вернуть товар и деньги поможет сотрудник.", "warn", 3500); return; }
    const it = S.items.find((i) => i.key === el.dataset.key); if (!it) return;
    if (S.paidSum && total() - Math.round(lineSum(it) / it.qty) < S.paidSum) { toast("Этот товар уже оплачен. Вернуть его и деньги поможет сотрудник.", "warn", 3500); return; }
    S.removeMode = { key: it.key };
    $("#rmTitle").textContent = "Убрать «" + it.name + "» из чека";
    $("#rmState").innerHTML = '<span class="spin"></span>Ждём QR товара…';
    openModal("rmModal");
  });
  $("#rmNo").onclick = () => { S.removeMode = null; closeModal("rmModal"); };
  $("#rmYes").onclick = () => { const k = S.removeMode && S.removeMode.key; S.removeMode = null; closeModal("rmModal"); if (k) doRemove(k, "manual"); };

  // how: "qr" — поднёс QR; "manual" — без QR; "unplaced" — по подсказке ИИ «не положили»
  function doRemove(key, how) {
    const it = S.items.find((i) => i.key === key); if (!it) return;
    it.qty--; if (it.qty <= 0 || it.weight) S.items = S.items.filter((i) => i !== it);
    S.fillAck = false;
    if (S.paidSum && due() === 0 && S.payment !== "paid") S.payment = "paid"; // убрали весь дозаказ
    let verify = "none";
    if (how === "unplaced") { S.sig.acceptedUnplaced++; if (watcher) watcher.cancelAdd(key); verify = "ai-unplaced"; }
    else if (watcher && watcher.cancelAdd(key)) verify = "never-placed"; // пробил и сразу передумал — в корзину не клал
    else if (watcher && watcher.empty) { verify = "waiting"; watcher.expectRemove(key); }
    else if (how === "manual") { S.sig.unverifiedRemoval++; verify = "no-camera"; }
    SC.beep("ok");
    if (verify === "waiting") toast(`↩ ${SC.esc(it.name)} убран из чека.<br><small>🧠 ИИ проверяет, что товар вынут из корзины…</small>`, "", 2600);
    else toast(`↩ ${SC.esc(it.name)} убран из чека`, "good", 2000);
    cloud.event({ type: "remove", cartId, product: it.id, how, verify, session: S.session });
    render();
  }

  // ---------- ИИ ----------
  function onAI(ev) {
    if (ev.type === "ok") {
      $("#aiLast").textContent = "✓ Товар уложен" + (ev.label ? ` (${ev.label})` : "");
      // сверка «что пробито ↔ что видит нейросеть»: пробит шоколад, а легла бутылка → подозрение
      const it = S.items.find((i) => i.key === ev.key);
      const p = it && SC.product(it.id);
      if (p && p.looks && ev.labelCls && DISTINCT.has(ev.labelCls) && (ev.labelScore || 0) >= (CFG.ai.labelMinScore || 0.6) && !p.looks.includes(ev.labelCls)) {
        S.sig.labelMismatch++;
        SC.beep("warn");
        toast(`🧠 Пробит «${SC.esc(p.name)}», а камера видит «${SC.esc(ev.label)}».<br><small>Если ошиблись — отсканируйте правильный товар.</small>`, "warn", 4500);
        cloud.event({ type: "ai_mismatch", cartId, product: p.id, seen: ev.labelCls, session: S.session });
      }
      render();
    } else if (ev.type === "suspicious") {
      const a = { id: SC.uid(), t: Date.now(), label: ev.label, state: "fix" };
      S.aiAlerts.push(a);
      SC.beep("warn");
      const what = ev.label ? `«${ev.label}»` : "предмет";
      if (S.payment === "paid") { a.state = "open"; toast(`🧠 В оплаченной корзине появился ${what}.<br><small>Сотрудник проверит на выходе.</small>`, "warn", 4500); }
      else toast(`🧠 Кажется, ${what} положили без сканирования.<br><small>Отсканируйте товар или выньте его — сигнал снимется.</small>`, "warn", 4500);
      $("#aiLast").textContent = "⚠ Изменение без скана" + (ev.label ? ` (${ev.label})` : "");
      cloud.event({ type: "ai_alert", cartId, label: ev.label || null, afterPay: S.payment === "paid", session: S.session });
      setTimeout(() => { if (a.state === "fix") { a.state = "open"; render(); } }, CFG.ai.fixWindowSec * 1000);
      render();
    } else if (ev.type === "removed") {
      // вынули что-то без правки чека: если был сигнал «без скана» — значит, неотсканированный товар вернули
      const fix = S.aiAlerts.find((a) => a.state === "fix") || S.aiAlerts.find((a) => a.state === "open" && S.payment !== "paid");
      if (fix) { fix.state = "ok"; toast("👍 Товар вынут — сигнал ИИ снят.", "good"); }
      $("#aiLast").textContent = "↩ Что-то вынули из корзины";
      render();
    } else if (ev.type === "removal_ok") {
      S.stats.verifiedRemovals++;
      $("#aiLast").textContent = "✓ ИИ подтвердил: товар вынут";
      toast("🧠 ИИ подтвердил: товар вынут. Сотрудник не нужен.", "good", 2400);
      cloud.event({ type: "removal_verified", cartId, key: ev.key, session: S.session });
      render();
    } else if (ev.type === "removal_unverified") {
      S.sig.unverifiedRemoval++;
      SC.beep("warn");
      toast("🧠 Камера не увидела, как товар вынули.<br><small>Если он остался в корзине — отсканируйте его снова.</small>", "warn", 4500);
      cloud.event({ type: "removal_unverified", cartId, key: ev.key, session: S.session });
      render();
    } else if (ev.type === "unplaced") {
      if (S.payment !== "paid" && S.items.some((i) => i.key === ev.key) && !S.suggestions.some((s) => s.key === ev.key)) {
        S.suggestions.push({ key: ev.key });
        SC.beep("warn");
        render();
      }
    } else if (ev.type === "reset") {
      $("#aiLast").textContent = "Тележка двигается — кадр перезапомнен (заполненность считается от пустой корзины)";
      render();
    } else if (ev.type === "calibrated") {
      toast("📷 Пустая корзина запомнена — ИИ-сверка включена", "good");
      render();
    } else if (ev.type === "not_empty") {
      SC.beep("warn");
      toast(`🧠 В корзине уже что-то лежит (${Math.round(ev.fill * 100)}% дна).<br><small>Освободите корзину перед новой покупкой.</small>`, "warn", 5000);
      cloud.event({ type: "not_empty", cartId, fill: ev.fill, session: S.session });
    }
  }
  function aiUiLoop() {
    if (watcher) {
      watcher.draw($("#overlay"));
      $("#aiBar").style.width = Math.min(100, watcher.motion * 400) + "%";
      const n = watcher.detections.filter((d) => d.cls !== "person").length;
      $("#aiState").textContent = `Нейросеть: ${watcher.modelState}` + (watcher.model ? ` · предметов: ${n}` : "") + (watcher.empty ? "" : " · нет эталона пустой корзины");
      if (++uiN % 30 === 0) renderFill();
    }
    requestAnimationFrame(aiUiLoop);
  }
  let uiN = 0;

  // ---------- оплата ----------
  $("#payBtn").onclick = () => {
    if (!S.items.length || paidNow()) return;
    // неисправленные сигналы «без скана» к оплате становятся сигналами для охраны
    S.aiAlerts.forEach((a) => { if (a.state === "fix") a.state = "open"; });
    // ИИ-сверка «корзина ↔ чек»: пробил 1 товар, а корзина полная → не дадим «зелёный»
    const obs = observedFill();
    S.fill = core.fillCheck(core.expectedFill(S.items, window.SC_PRODUCTS), obs, CFG.ai.fillSlack);
    if (S.fill.verdict === "more" && !S.fillAck) {
      $("#auditText").innerHTML = `Камера видит, что занято <b>≈${Math.round(S.fill.observed * 100)}%</b> дна корзины, а по чеку должно быть <b>≈${Math.round(S.fill.expected * 100)}%</b>.<br>Похоже, не все товары отсканированы.`;
      cloud.event({ type: "fill_mismatch", cartId, observed: S.fill.observed, expected: S.fill.expected, session: S.session });
      openModal("auditModal");
      render();
      return;
    }
    if (S.fill.verdict !== "more") S.sig.fillMore = 0;
    openPay();
  };
  $("#auditScan").onclick = () => { closeModal("auditModal"); hint("Отсканируйте оставшиеся товары", "Затем снова нажмите «Оплатить»"); };
  $("#auditPay").onclick = () => { S.fillAck = true; S.sig.fillMore = 1; closeModal("auditModal"); openPay(); };

  function openPay() {
    S.payment = "pending";
    const sum = due();
    $("#payTotal").textContent = SC.fmt(sum) + (S.paidSum ? " (доплата)" : "");
    $("#payQR").innerHTML = SC.qrSvg(`SMARTCART-PAY|store=globus|cart=${cartId}|sum=${sum}|order=${S.session}`);
    openModal("payModal");
    cloud.event({ type: "pay_start", cartId, total: sum, session: S.session });
    render();
  }
  $("#payCancel").onclick = () => { S.payment = "none"; closeModal("payModal"); render(); };
  $("#payOk").onclick = () => paymentResult(true);
  $("#payFail").onclick = () => paymentResult(false);

  function paymentResult(ok) {
    closeModal("payModal");
    const sum = due();
    S.payment = ok ? "paid" : "failed";
    if (ok) {
      S.paidSum = total(); S.paidAt = Date.now(); SC.beep("pay");
      cloud.event({ type: "payment_ok", cartId, total: sum, saved: saved(), count: count(), lamp: status(), topup: S.paidSum !== sum, session: S.session });
    } else { SC.beep("bad"); cloud.event({ type: "payment_fail", cartId, total: sum, session: S.session }); }
    openModal("doneModal");
    render();
  }

  function receiptData() {
    const rk = risk();
    return {
      c: cartId, s: S.session, t: total(), n: count(), st: status(), pay: S.payment, paid: S.paidSum, due: due(),
      a18: age18Pending() ? 1 : 0, a18c: S.age18Confirmed ? 1 : 0, ai: openAI().length,
      rk: rk.score, rs: rk.score >= RISK.threshold ? rk.reasons.map((r) => r.code) : [], au: S.audit && paidNow() ? 1 : 0,
      i: S.items.map((i) => [i.name, i.qty, lineSum(i), i.age18 ? 1 : 0]), ts: S.paidAt || Date.now()
    };
  }
  function renderDone() {
    const st = status();
    const paid = S.payment === "paid";
    $("#doneIcon").textContent = !paid ? "❌" : st === "G" ? "✅" : "🟡";
    $("#doneTitle").textContent = paid ? "Оплачено — " + SC.fmt(total()) : "Оплата не прошла";
    $("#doneText").textContent = paid
      ? "Спасибо за покупку! Можно довезти тележку до машины на парковке — потом верните её в ряд. Забыли что-то? Просто сканируйте — будет дозаказ."
      : "Ничего страшного: сотрудник уже видит красную лампу и поможет оплатить.";
    const reasons = checkReasons();
    const b = $("#doneBanner");
    b.className = "banner " + st;
    b.innerHTML = st === "G" ? "🟢 Лампа зелёная — проходите, охрана видит, что всё оплачено."
      : st === "Y" ? "🟡 Подойдите к сотруднику на выходе: " + reasons.join("; ") + "."
      : st === "A" ? "🚨 Тревога — сотрудник подойдёт к тележке."
      : "🔴 Лампа красная — сотрудник подойдёт к тележке.";
    $("#doneBtns").innerHTML = paid ? "" : '<button class="b primary" id="retryPay">Повторить оплату</button>';
    const rp = $("#retryPay"); if (rp) rp.onclick = () => { closeModal("doneModal"); S.payment = "none"; render(); $("#payBtn").click(); };
    $("#receiptQR").innerHTML = paid ? SC.qrSvg(SC.encodeReceipt(receiptData()), 4, 1) : '<div style="color:#111;display:flex;align-items:center;justify-content:center;height:100%;font-size:60px">🔴</div>';
  }

  // ---------- сотрудник ----------
  let pin = "";
  function buildPin() {
    $("#pinPad").innerHTML = [1, 2, 3, 4, 5, 6, 7, 8, 9, "⌫", 0, "OK"].map((k) => `<button data-k="${k}">${k}</button>`).join("");
    $("#pinPad").onclick = (e) => {
      const k = e.target.dataset.k; if (k === undefined) return;
      if (k === "⌫") pin = pin.slice(0, -1);
      else if (k === "OK") checkPin();
      else if (pin.length < 4) { pin += k; if (pin.length === 4) setTimeout(checkPin, 150); }
      drawPin();
    };
  }
  function drawPin() { [...$("#pinDots").children].forEach((d, i) => d.classList.toggle("f", i < pin.length)); }
  function checkPin() {
    if (pin === CFG.staffPin) { pin = ""; drawPin(); closeModal("pinModal"); openStaff(); }
    else if (pin.length === 4) { SC.beep("bad"); pin = ""; drawPin(); toast("Неверный PIN", "bad"); }
  }
  $("#staffBtn").onclick = $("#alarmStaff").onclick = () => { pin = ""; drawPin(); openModal("pinModal"); };
  $("#pinClose").onclick = () => closeModal("pinModal");

  function openStaff() {
    const st = status(), rk = risk();
    $("#staffInfo").innerHTML = `Тележка ${cartId} · статус: <b>${STATUS_TEXT[st]}</b> · ${count()} тов. на ${SC.fmt(total())}`
      + (S.paidSum ? ` · оплачено ${SC.fmt(S.paidSum)}` : "")
      + `<br>Риск-скор ИИ: <b>${rk.score}</b> / порог ${RISK.threshold}`
      + (rk.reasons.length ? `<br>${rk.reasons.map((r) => `• ${r.text}${r.n > 1 ? " ×" + r.n : ""} (+${r.points})`).join("<br>")}` : "")
      + (S.audit && paidNow() ? "<br>🎲 Выборочная проверка" : "")
      + (alarm() ? `<br>🚨 ${S.tamper ? "Попытка снять насадку" : geo().reason}` : "");
    const btns = [];
    if (alarm()) btns.push(["clearAlarm", "🚨 Снять тревогу", "red"]);
    if (age18Pending()) btns.push(["confirm18", "🔞 Возраст подтверждён", "green"]);
    if (openAI().length || rk.score || (S.audit && paidNow())) btns.push(["clearAI", "🧠 Корзина проверена — снять сигналы", "green"]);
    if (S.payment === "failed") btns.push(["markPaid", "💵 Оплачено на кассе", "primary"]);
    btns.push(["calib", "📷 Запомнить пустую корзину", ""]);
    btns.push(["reset", "🔄 Новая покупка (сброс тележки)", ""]);
    btns.push(["close", "Закрыть", ""]);
    $("#staffBtns").innerHTML = btns.map(([k, t, c]) => `<button class="b ${c}" data-act="${k}">${t}</button>`).join("")
      + (S.paidSum && S.items.length ? `<div style="width:100%" class="muted">Возврат после оплаты (пробили дважды, передумали):</div><div class="staffitems">${S.items.map((i) => `<button class="b small" data-act="refund:${SC.esc(i.key)}">↩ ${SC.esc(i.name)} (−${SC.fmt(Math.round(lineSum(i) / i.qty))})</button>`).join("")}</div>` : "");
    openModal("staffModal");
  }
  $("#staffBtns").onclick = (e) => {
    const act = e.target.dataset.act; if (!act) return;
    if (act !== "close") staffAction(act, "terminal");
    if (act.startsWith("refund:")) return openStaff();
    closeModal("staffModal");
  };
  function staffAction(act, from) {
    if (act === "confirm18") { S.age18Confirmed = true; toast("🔞 Возраст подтверждён сотрудником", "good"); cloud.event({ type: "age_confirm", cartId, from, session: S.session }); }
    if (act === "clearAI") {
      S.aiAlerts.forEach((a) => (a.state = "ok"));
      S.sig = freshSignals();
      S.audit = false; S.fillAck = true;
      toast("🧠 Корзина проверена", "good"); cloud.event({ type: "ai_cleared", cartId, from, session: S.session });
    }
    if (act === "markPaid") { const sum = due(); S.payment = "paid"; S.paidSum = total(); S.paidAt = Date.now(); toast("💵 Оплата принята", "good"); cloud.event({ type: "payment_ok", cartId, total: sum, saved: saved(), count: count(), cash: true, lamp: status(), session: S.session }); }
    if (act === "clearAlarm") { S.tamper = false; S.geoAckZone = geo().zone; toast("🚨 Тревога снята сотрудником", "good"); cloud.event({ type: "alarm_cleared", cartId, from, session: S.session }); }
    if (act === "calib") { if (watcher) { watcher.calibrate(); toast("📷 Освободите корзину — запоминаю…"); } else toast("Камера не запущена", "warn"); }
    if (act.startsWith("refund:")) {
      const key = act.slice(7), it = S.items.find((i) => i.key === key);
      if (it) {
        const unit = Math.round(lineSum(it) / it.qty);
        it.qty--; if (it.qty <= 0 || it.weight) S.items = S.items.filter((i) => i !== it);
        S.paidSum = Math.max(0, S.paidSum - unit);
        if (watcher) watcher.expectRemove(key);
        toast(`↩ Возврат ${SC.fmt(unit)}: ${SC.esc(it.name)}`, "good");
        cloud.event({ type: "refund", cartId, product: it.id, sum: unit, from, session: S.session });
      }
    }
    if (act === "reset") return resetCart();
    SC.beep("ok");
    render();
  }
  cloud.onCommand(cartId, (c) => staffAction(c.type, "staff-phone"));

  function resetCart() {
    cloud.event({ type: "reset", cartId, session: S.session });
    Object.assign(S, freshSession());
    S.geoAckZone = null;
    ads.reset();
    if (watcher) watcher.newSession();
    ["doneModal", "payModal", "staffModal", "auditModal", "rmModal"].forEach(closeModal);
    toast("Тележка готова к новой покупке", "good");
    render();
  }

  // ---------- модалки ----------
  function openModal(id) { $("#" + id).classList.add("open"); }
  function closeModal(id) { $("#" + id).classList.remove("open"); }

  // ---------- лампа ----------
  function updateLampUI(on) {
    $("#lampDot").className = "dot " + (on ? "on" : "");
    $("#lampText").textContent = on ? "Лампа подключена" : lamp.device ? "Лампа: переподключение…" : "Лампа: подключить";
  }
  // насадка сообщает о вскрытии крепления (датчик на ESP32)
  lamp.onNotify = (c) => { if (c === "T" && !S.tamper) { S.tamper = true; render(); } };
  $("#lampBtn").onclick = async () => {
    if (!lamp.supported) return toast("Bluetooth в браузере недоступен. Нужен Chrome на Android и HTTPS.", "warn", 4000);
    try { await lamp.connect(); toast("💡 Лампа подключена", "good"); renderStatus(); lamp.send(status(), true); }
    catch (e) { if (e.name !== "NotFoundError") toast("Не удалось подключить лампу: " + e.message, "bad", 4000); }
  };

  // ---------- геозона ----------
  function onGeo(pos) {
    const before = geo().zone;
    fence.update(pos, paidNow());
    const g = geo();
    if (g.zone !== before) {
      if (!g.alarm) S.geoAckZone = null;
      if (g.zone === "parking" && paidNow()) toast("🅿️ Парковка: можно довезти покупки до машины. Потом верните тележку в ряд.", "good", 4000);
      if (g.zone === "store" && before !== "store") toast("🏬 Тележка снова в магазине", "good");
    }
    render();
  }
  function startGeo() {
    if (!CFG.geo || !CFG.geo.enabled || !navigator.geolocation) return;
    navigator.geolocation.watchPosition(
      (p) => onGeo({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => {}, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
  }
  // точка в нужной зоне для демо: магазин — центр, парковка — между радиусами, снаружи — за парковкой
  function demoPoint(zone) {
    const z = CFG.geo.zones, c = z.store.center;
    const m = zone === "store" ? 0 : zone === "parking" ? (z.store.radius + z.parking.radius) / 2 : z.parking.radius + 150;
    return { lat: c.lat + m / 111320, lng: c.lng, accuracy: 8 };
  }

  // ---------- демо-панель (3 тапа по логотипу) ----------
  let taps = 0, tapT = null;
  $("#logo").onclick = () => { taps++; clearTimeout(tapT); tapT = setTimeout(() => (taps = 0), 600); if (taps >= 3) { taps = 0; openDemo(); } };
  function openDemo() {
    $("#demoProducts").innerHTML = (window.SC_PRODUCTS || []).map((p) => `<button class="b" data-p="${p.id}">${p.emoji} ${SC.esc(p.name.split(" ").slice(0, 2).join(" "))}</button>`).join("");
    $("#demoInfo").textContent = `Сканер: ${scanner ? scanner.mode : "—"} · облако: ${cloud.mode} · сессия ${S.session} · риск ${risk().score} · зона: ${geo().zone}`;
    openModal("demoModal");
  }
  $("#demoModal").onclick = async (e) => {
    const p = e.target.dataset.p, d = e.target.dataset.demo;
    if (p) {
      const pr = SC.product(p);
      const data = { i: pr.id, n: pr.name, p: pr.price, c: pr.cat };
      if (pr.age18) data.a = 1;
      if (pr.weight) { data.w = 1.2; data.p = Math.round(pr.price * 1.2); data.l = SC.uid(); }
      addProduct(data, "demo");
    }
    if (d === "fake") onCode("SC1." + SC.b64u.fromText(JSON.stringify({ i: "p012", n: "Вино красное 0,75 л", p: 1, c: "wine", a: 1 })) + ".AAAA");
    if (d === "ai") onAI({ type: "suspicious", label: "бутылка" });
    if (d === "rebase") { watcher && watcher.rebase(); toast("Корзина перезапомнена"); }
    if (d === "calib") { if (watcher) { watcher.calibrate(); toast("📷 Запоминаю пустую корзину…"); } else toast("Камера не запущена", "warn"); }
    if (d === "full") { demoFill = 0.6; toast("🧠 Демо: камера «видит» корзину, заполненную на 60%"); render(); }
    if (d === "unplaced") { const last = S.items[S.items.length - 1]; if (last) onAI({ type: "unplaced", key: last.key }); else toast("Сначала добавьте товар", "warn"); }
    if (d === "geoStore" || d === "geoPark" || d === "geoOut") {
      const zone = { geoStore: "store", geoPark: "parking", geoOut: "outside" }[d];
      for (let i = 0; i < (CFG.geo.confirm || 1); i++) onGeo(demoPoint(zone));
    }
    if (d === "tamper") { lamp.onNotify("T"); }
    if (d === "cart") { const n = prompt("Номер тележки:", cartId); if (n) { localStorage.setItem("sc_cart", n); location.search = "?cart=" + encodeURIComponent(n); } }
    if (d === "reset") resetCart();
    if (d === "close" || d === "reset" || d === "geoOut" || d === "geoPark" || d === "tamper") closeModal("demoModal");
  };

  // ---------- облако ----------
  function cloudUI() {
    $("#cloudDot").className = "dot " + (cloud.mode === "firebase" ? "on" : "");
    $("#cloudText").textContent = cloud.mode === "firebase" ? "Магазин онлайн" : "Локально";
  }

  // ---------- старт ----------
  $("#storeName").textContent = CFG.storeName;
  $("#cartNo").textContent = "№" + cartId;
  buildPin(); cloudUI(); render();

  $("#startBtn").onclick = async () => {
    SC.unlockAudio();
    try { await document.documentElement.requestFullscreen({ navigationUI: "hide" }); await screen.orientation.lock("landscape"); } catch (e) {}
    $("#start").style.display = "none";
    startGeo();
    try {
      scanner = new SC.Scanner($("#video"), onCode, { facing: "environment" });
      const mode = await scanner.start();
      if (mode === "нет") toast("Нет распознавателя QR (проверьте интернет)", "warn", 4000);
      if (CFG.ai.enabled) {
        watcher = new SC.BasketWatcher($("#video"), CFG.ai);
        watcher.onEvent = onAI;
        watcher.onStatus = (s) => { if (s !== "готова") toast("Нейросеть не загрузилась — работает детектор изменений и сверка корзины", "warn", 3500); };
        if (!watcher.empty) { watcher.calibrate(); toast("📷 Запоминаю пустую корзину — не кладите пока товары", "", 3500); }
        else watcher.newSession();
        watcher.start();
        aiUiLoop();
      }
    } catch (e) {
      toast("Камера недоступна: " + e.message + "<br><small>Нужен HTTPS и разрешение камеры. Демо-панель: 3 тапа по логотипу.</small>", "bad", 6000);
    }
  };

  // Не даём экрану гаснуть
  async function wake() { try { await navigator.wakeLock.request("screen"); } catch (e) {} }
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && wake());
  wake();

  // для автотестов
  window.__SC_TEST__ = { S, status, risk, due, geo, alarm, onAI, onGeo, demoPoint, addProduct, doRemove, get watcher() { return watcher; } };
})();
