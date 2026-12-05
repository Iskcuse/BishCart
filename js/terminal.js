// Терминал на ручке тележки: скан → чек → реклама → оплата → статус лампы.
(function () {
  const SC = window.SC, $ = SC.$, CFG = window.SC_CONFIG;

  // ---------- состояние ----------
  const params = new URLSearchParams(location.search);
  let cartId = params.get("cart") || localStorage.getItem("sc_cart") || "7";
  localStorage.setItem("sc_cart", cartId);

  const S = {
    session: SC.uid(),
    items: [],               // {key,id,name,price,qty,cat,emoji,age18,weight,disc,adId,base}
    age18Confirmed: false,
    aiAlerts: [],            // {id,t,label,state:"fix"|"open"|"ok"}
    payment: "none",         // none | pending | paid | failed
    paidAt: null,
    lastCat: null,
    ad: null
  };

  const cloud = new SC.Cloud();
  const ads = new SC.AdEngine();
  const lamp = new SC.Lamp(updateLampUI);
  let watcher = null, scanner = null;

  // ---------- расчёты ----------
  const lineSum = (it) => Math.round(it.price * it.qty * (1 - (it.disc || 0) / 100));
  const total = () => S.items.reduce((s, it) => s + lineSum(it), 0);
  const saved = () => S.items.reduce((s, it) => s + (it.price * it.qty - lineSum(it)), 0);
  const count = () => S.items.reduce((s, it) => s + it.qty, 0);
  const age18Pending = () => S.items.some((i) => i.age18) && !S.age18Confirmed;
  const openAI = () => S.aiAlerts.filter((a) => a.state === "open" || a.state === "fix");

  // Логика лампы:
  //  не горит — всё нормально / ничего не случилось
  //  жёлтый   — нужна проверка сотрудником (18+ или сигнал ИИ)
  //  зелёный  — оплачено и проверок нет
  //  красный  — оплата не прошла, нужен сотрудник
  function status() {
    if (S.payment === "failed") return "R";
    if (age18Pending() || openAI().length) return "Y";
    if (S.payment === "paid") return "G";
    return "O";
  }
  const STATUS_TEXT = { O: "Покупка идёт", Y: "Нужна проверка", G: "Оплачено", R: "Нужен сотрудник" };
  const STATUS_COLOR = { O: "transparent", Y: "#facc15", G: "#22c55e", R: "#ef4444" };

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
        return `<div class="item ${it.key === lastAddedKey ? "new" : ""}" data-key="${it.key}">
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
    $("#save").textContent = saved() ? "Экономия по акциям: " + SC.fmt(saved()) : "";
    $("#payBtn").disabled = !S.items.length || S.payment === "paid";
  }
  const plural = (n, a, b, c) => (n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? b : c);

  // ---------- UI: реклама ----------
  let welcomeTimer = null;
  function renderAd(force) {
    const pick = ads.pick(S.items, S.lastCat);
    if (!pick) {
      if (S.ad && !S.ad.welcome && !force) { /* оставим прошлую до новой */ }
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

  // ---------- UI: статус ----------
  let lastStatus = null;
  function renderStatus() {
    const st = status();
    document.body.dataset.lamp = st;
    document.documentElement.style.setProperty("--lamp", STATUS_COLOR[st]);
    $("#statusDot").className = "dot " + st;
    let txt = STATUS_TEXT[st];
    if (st === "Y") txt = age18Pending() ? "18+: нужен сотрудник" : "ИИ: нужна проверка";
    $("#statusText").textContent = txt;
    lamp.send(st);
    if (st !== lastStatus) { lastStatus = st; }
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
    return {
      cartId, session: S.session, status: status(), payment: S.payment, total: total(), saved: saved(), count: count(),
      age18Pending: age18Pending(), aiOpen: openAI().length,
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
  function addProduct(d, source = "scan") {
    if (S.payment === "paid") { SC.beep("bad"); toast("Покупка уже оплачена. Для новой — обратитесь к сотруднику.", "warn"); return; }
    if (S.payment === "pending") closeModal("payModal"), (S.payment = "none");
    const base = SC.product(d.i) || {};
    const it = {
      key: d.w ? d.i + "-" + (d.l || SC.uid()) : d.i,
      id: d.i, name: d.n || base.name, cat: d.c || base.cat, emoji: base.emoji, age18: !!(d.a || base.age18),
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
    if (watcher) watcher.grant();
    // если покупатель досканировал товар после сигнала ИИ — снимаем сигнал
    const fix = S.aiAlerts.find((a) => a.state === "fix");
    if (fix) { fix.state = "ok"; toast("👍 Спасибо! Сигнал ИИ снят.", "good"); }

    SC.beep(it.age18 ? "warn" : "ok");
    lamp.send("S");
    if (it.age18 && !S.age18Confirmed) toast(`🔞 ${SC.esc(it.name)}: товар 18+.<br><small>Сотрудник подтвердит возраст на выходе.</small>`, "warn", 3500);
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
      toast(`🚫 Недействительный QR!<br><small>Подпись не совпадает — код подделан${r.data ? `: «${SC.esc(r.data.n)}» за ${SC.fmt(r.data.p)}` : ""}</small>`, "bad", 4500);
      cloud.event({ type: "fake_qr", cartId, name: r.data && r.data.n, session: S.session });
    } else {
      toast("Это не товарный QR магазина", "warn");
    }
  }

  // ---------- удаление ----------
  let rmKey = null;
  $("#items").addEventListener("click", (e) => {
    const el = e.target.closest(".item"); if (!el || S.payment === "paid") return;
    rmKey = el.dataset.key;
    const it = S.items.find((i) => i.key === rmKey);
    $("#rmTitle").textContent = "Убрать «" + it.name + "»?";
    openModal("rmModal");
  });
  $("#rmNo").onclick = () => closeModal("rmModal");
  $("#rmYes").onclick = () => {
    const it = S.items.find((i) => i.key === rmKey);
    if (it) { it.qty--; if (it.qty <= 0 || it.weight) S.items = S.items.filter((i) => i !== it); }
    if (watcher) watcher.grant();
    cloud.event({ type: "remove", cartId, product: it && it.id, session: S.session });
    closeModal("rmModal"); SC.beep("ok"); render();
  };

  // ---------- ИИ ----------
  function onAI(ev) {
    if (ev.type === "ok") {
      $("#aiLast").textContent = "✓ Товар уложен" + (ev.label ? ` (${ev.label})` : "");
    } else if (ev.type === "suspicious") {
      const a = { id: SC.uid(), t: Date.now(), label: ev.label, state: "fix" };
      S.aiAlerts.push(a);
      SC.beep("warn");
      const what = ev.label ? `«${ev.label}»` : "предмет";
      if (S.payment === "paid") toast(`🧠 В оплаченной корзине появился ${what}.<br><small>Сотрудник проверит на выходе.</small>`, "warn", 4500);
      else toast(`🧠 Кажется, ${what} положили без сканирования.<br><small>Пожалуйста, отсканируйте товар — сигнал снимется.</small>`, "warn", 4500);
      $("#aiLast").textContent = "⚠ Изменение без скана" + (ev.label ? ` (${ev.label})` : "");
      cloud.event({ type: "ai_alert", cartId, label: ev.label || null, afterPay: S.payment === "paid", session: S.session });
      // даём время досканировать, потом сигнал «для охраны»
      setTimeout(() => { if (a.state === "fix") { a.state = "open"; render(); } }, CFG.ai.fixWindowSec * 1000);
      render();
    } else if (ev.type === "reset") {
      $("#aiLast").textContent = "Тележка двигается — перезапомнил корзину";
    }
  }
  function aiUiLoop() {
    if (watcher) {
      watcher.draw($("#overlay"));
      $("#aiBar").style.width = Math.min(100, watcher.motion * 400) + "%";
      const n = watcher.detections.filter((d) => d.cls !== "person").length;
      $("#aiState").textContent = `Нейросеть: ${watcher.modelState}` + (watcher.model ? ` · предметов в кадре: ${n}` : "");
    }
    requestAnimationFrame(aiUiLoop);
  }

  // ---------- оплата ----------
  $("#payBtn").onclick = () => {
    if (!S.items.length) return;
    S.payment = "pending";
    $("#payTotal").textContent = SC.fmt(total());
    $("#payQR").innerHTML = SC.qrSvg(`SMARTCART-PAY|store=globus|cart=${cartId}|sum=${total()}|order=${S.session}`);
    openModal("payModal");
    cloud.event({ type: "pay_start", cartId, total: total(), session: S.session });
    pushCloud();
  };
  $("#payCancel").onclick = () => { S.payment = "none"; closeModal("payModal"); render(); };
  $("#payOk").onclick = () => paymentResult(true);
  $("#payFail").onclick = () => paymentResult(false);

  function paymentResult(ok) {
    closeModal("payModal");
    S.payment = ok ? "paid" : "failed";
    if (ok) { S.paidAt = Date.now(); SC.beep("pay"); cloud.event({ type: "payment_ok", cartId, total: total(), saved: saved(), count: count(), session: S.session }); }
    else { SC.beep("bad"); cloud.event({ type: "payment_fail", cartId, total: total(), session: S.session }); }
    openModal("doneModal");
    render();
  }

  function receiptData() {
    return {
      c: cartId, s: S.session, t: total(), n: count(), st: status(), pay: S.payment,
      a18: age18Pending() ? 1 : 0, a18c: S.age18Confirmed ? 1 : 0, ai: openAI().length,
      i: S.items.map((i) => [i.name, i.qty, lineSum(i), i.age18 ? 1 : 0]), ts: S.paidAt || Date.now()
    };
  }
  function renderDone() {
    const st = status();
    const paid = S.payment === "paid";
    $("#doneIcon").textContent = !paid ? "❌" : st === "G" ? "✅" : "🟡";
    $("#doneTitle").textContent = paid ? "Оплачено — " + SC.fmt(total()) : "Оплата не прошла";
    $("#doneText").textContent = paid
      ? "Спасибо за покупку! Проходите с тележкой через зону выхода и оставьте её в ряду у касс."
      : "Ничего страшного: сотрудник уже видит красную лампу и поможет оплатить.";
    const reasons = [];
    if (age18Pending()) reasons.push("подтверждение возраста (товар 18+)");
    if (openAI().length) reasons.push("быстрая проверка корзины (сигнал ИИ)");
    const b = $("#doneBanner");
    b.className = "banner " + st;
    b.innerHTML = st === "G" ? "🟢 Лампа зелёная — проходите, охрана видит, что всё оплачено."
      : st === "Y" ? "🟡 Подойдите к сотруднику на выходе: " + reasons.join(" и ") + "."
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
  $("#staffBtn").onclick = () => { pin = ""; drawPin(); openModal("pinModal"); };
  $("#pinClose").onclick = () => closeModal("pinModal");

  function openStaff() {
    const st = status();
    $("#staffInfo").innerHTML = `Тележка ${cartId} · статус: <b>${STATUS_TEXT[st]}</b> · ${count()} тов. на ${SC.fmt(total())}`
      + (openAI().length ? `<br>Сигналов ИИ: ${openAI().length} (${openAI().map((a) => a.label || "предмет").join(", ")})` : "");
    const btns = [];
    if (age18Pending()) btns.push(["confirm18", "🔞 Возраст подтверждён", "green"]);
    if (openAI().length) btns.push(["clearAI", "🧠 Корзина проверена — снять сигналы", "green"]);
    if (S.payment === "failed") btns.push(["markPaid", "💵 Оплачено на кассе", "primary"]);
    btns.push(["reset", "🔄 Новая покупка (сброс тележки)", ""]);
    btns.push(["close", "Закрыть", ""]);
    $("#staffBtns").innerHTML = btns.map(([k, t, c]) => `<button class="b ${c}" data-act="${k}">${t}</button>`).join("");
    openModal("staffModal");
  }
  $("#staffBtns").onclick = (e) => {
    const act = e.target.dataset.act; if (!act) return;
    if (act !== "close") staffAction(act, "terminal");
    closeModal("staffModal");
  };
  function staffAction(act, from) {
    if (act === "confirm18") { S.age18Confirmed = true; toast("🔞 Возраст подтверждён сотрудником", "good"); cloud.event({ type: "age_confirm", cartId, from, session: S.session }); }
    if (act === "clearAI") { S.aiAlerts.forEach((a) => (a.state = "ok")); toast("🧠 Корзина проверена", "good"); cloud.event({ type: "ai_cleared", cartId, from, session: S.session }); }
    if (act === "markPaid") { S.payment = "paid"; S.paidAt = Date.now(); toast("💵 Оплата принята", "good"); cloud.event({ type: "payment_ok", cartId, total: total(), saved: saved(), count: count(), cash: true, session: S.session }); }
    if (act === "reset") return resetCart();
    SC.beep("ok");
    render();
  }
  cloud.onCommand(cartId, (c) => staffAction(c.type, "staff-phone"));

  function resetCart() {
    cloud.event({ type: "reset", cartId, session: S.session });
    Object.assign(S, { session: SC.uid(), items: [], age18Confirmed: false, aiAlerts: [], payment: "none", paidAt: null, lastCat: null, ad: null });
    ads.reset();
    if (watcher) watcher.rebase();
    ["doneModal", "payModal", "staffModal"].forEach(closeModal);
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
  $("#lampBtn").onclick = async () => {
    if (!lamp.supported) return toast("Bluetooth в браузере недоступен. Нужен Chrome на Android и HTTPS.", "warn", 4000);
    try { await lamp.connect(); toast("💡 Лампа подключена", "good"); renderStatus(); lamp.send(status(), true); }
    catch (e) { if (e.name !== "NotFoundError") toast("Не удалось подключить лампу: " + e.message, "bad", 4000); }
  };

  // ---------- демо-панель (3 тапа по логотипу) ----------
  let taps = 0, tapT = null;
  $("#logo").onclick = () => { taps++; clearTimeout(tapT); tapT = setTimeout(() => (taps = 0), 600); if (taps >= 3) { taps = 0; openDemo(); } };
  function openDemo() {
    $("#demoProducts").innerHTML = (window.SC_PRODUCTS || []).map((p) => `<button class="b" data-p="${p.id}">${p.emoji} ${SC.esc(p.name.split(" ").slice(0, 2).join(" "))}</button>`).join("");
    $("#demoInfo").textContent = `Сканер: ${scanner ? scanner.mode : "—"} · облако: ${cloud.mode} · сессия ${S.session}`;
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
    if (d === "cart") { const n = prompt("Номер тележки:", cartId); if (n) { localStorage.setItem("sc_cart", n); location.search = "?cart=" + encodeURIComponent(n); } }
    if (d === "reset") resetCart();
    if (d === "close" || d === "reset") closeModal("demoModal");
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
    try {
      scanner = new SC.Scanner($("#video"), onCode, { facing: "environment" });
      const mode = await scanner.start();
      if (mode === "нет") toast("Нет распознавателя QR (проверьте интернет)", "warn", 4000);
      if (CFG.ai.enabled) {
        watcher = new SC.BasketWatcher($("#video"), CFG.ai);
        watcher.onEvent = onAI;
        watcher.onStatus = (s) => { if (s !== "готова") toast("Нейросеть не загрузилась — работает только детектор изменений", "warn", 3500); };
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
})();
