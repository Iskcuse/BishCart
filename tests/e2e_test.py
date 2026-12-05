"""Сквозные тесты SmartCart в настоящем Chrome.

Камера — фейковая (флаг Chrome), а кадры для ИИ подменяются синтетической «корзиной»,
поэтому сценарии детерминированы: положили товар, вынули, наполнили корзину и т. д.

Запуск:  python3 tests/e2e_test.py          (нужны playwright и Chrome/Chromium)
"""
import http.server, json, os, socketserver, sys, threading, time
from functools import partial
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8765
CHROME = next((p for p in ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"] if os.path.exists(p)), None)

# Синтетическая корзина 80×60, как в tests/ai.test.js
SCENE_JS = """
window.__objs = [];
window.__shade = 0;
const OBJ = {
  juice:  {x:10,y:10,w:16,h:14,v:220}, bottle:{x:50,y:30,w:12,h:20,v:30},
  a:{x:30,y:5,w:18,h:20,v:200}, b:{x:5,y:35,w:30,h:20,v:160}, c:{x:62,y:4,w:16,h:22,v:240}
};
window.__set = (names) => { window.__objs = names.map((n) => OBJ[n]); };
window.__frame = () => {
  const W = 80, H = 60, d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 80 + ((x % 6 < 2 || y % 6 < 2) ? 45 : 0);
    for (const o of window.__objs) if (x >= o.x && x < o.x + o.w && y >= o.y && y < o.y + o.h) v = o.v + ((x + y) % 4) * 4;
    v += (Math.random() - 0.5) * 6;
    const i = (y * W + x) * 4; d[i] = d[i+1] = d[i+2] = v; d[i+3] = 255;
  }
  return SC.BasketWatcher.toGray(d);
};
"""

results = []
def check(name, cond, info=""):
    results.append((name, bool(cond), info))
    print(("  ✅ " if cond else "  ❌ ") + name + (f"  [{info}]" if info and not cond else ""))


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    handler = partial(Quiet, directory=ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def new_terminal(ctx, errors, cart="7"):
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(f"[{cart}] {e}"))
    page.goto(f"http://127.0.0.1:{PORT}/index.html?cart={cart}")
    page.evaluate("localStorage.removeItem('sc_empty_ref_v1')")
    page.reload()
    page.evaluate(SCENE_JS)
    # ускоряем таймеры для теста
    page.evaluate("Object.assign(SC_CONFIG.ai, {scanGraceSec: 3, removeWindowSec: 4, fixWindowSec: 3})")
    page.click("#startBtn")
    page.wait_for_function("window.__SC_TEST__.watcher", timeout=10000)
    page.evaluate("""() => { const w = __SC_TEST__.watcher; w.frame = () => window.__frame();
                             w.cfg.scanGraceSec = 3; w.cfg.removeWindowSec = 4; __SC_TEST__.S.audit = false; }""")
    page.wait_for_function("__SC_TEST__.watcher.empty", timeout=8000)  # калибровка пустой корзины
    return page


def add(page, pid):
    page.evaluate("""(id) => { const p = SC.product(id); __SC_TEST__.addProduct({i:p.id, n:p.name, p:p.price, c:p.cat, a: p.age18 ? 1 : 0}, 'test'); }""", pid)


def pay(page, ok=True):
    page.click("#payBtn")
    page.wait_for_timeout(200)
    if page.is_visible("#auditModal.open"):
        return "audit"
    page.click("#payOk" if ok else "#payFail")
    page.wait_for_timeout(300)
    return page.evaluate("__SC_TEST__.status()")


def st(page, expr):
    return page.evaluate(expr)


def main():
    if not CHROME:
        print("Нет Chrome — пропуск E2E"); return 0
    httpd = serve()
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True, args=[
            "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 600}, permissions=["camera", "geolocation"])

        print("\n▶ Базовый сценарий: скан → положил → оплата → зелёный")
        t = new_terminal(ctx, errors)
        add(t, "p001"); t.evaluate("__set(['juice'])"); t.wait_for_timeout(2200)
        check("ИИ: «товар уложен»", "Товар уложен" in t.inner_text("#aiLast"), t.inner_text("#aiLast"))
        check("сверка корзина↔чек видна покупателю", "совпадает" in t.inner_text("#fillRow"), t.inner_text("#fillRow"))
        check("после оплаты лампа зелёная", pay(t) == "G")
        t.screenshot(path=os.path.join(ROOT, "tests", "shots", "01_paid_green.png"))

        print("\n▶ Ментор №1а: пробил дважды, положил один → ИИ предлагает убрать, сотрудник не нужен")
        t.evaluate("__SC_TEST__.S.items.length = 0")
        t.evaluate("document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'))")
        t.evaluate("(() => { const T = __SC_TEST__; Object.assign(T.S, {payment:'none', paidSum:0}); })()")
        t.evaluate("__set([])"); t.wait_for_timeout(1500); t.evaluate("__SC_TEST__.watcher.adds.length = 0; __SC_TEST__.watcher.removes.length = 0")
        add(t, "p003"); add(t, "p003")
        t.evaluate("__set(['bottle'])")
        t.wait_for_selector("#suggest .sg", timeout=8000)
        check("подсказка «пробили дважды?» появилась", t.is_visible("#suggest .sg"))
        t.screenshot(path=os.path.join(ROOT, "tests", "shots", "02_double_scan_hint.png"))
        t.click("#suggest [data-sg=rm]")
        qty = st(t, "__SC_TEST__.S.items.find(i => i.id==='p003').qty")
        check("лишняя штука убрана одним нажатием", qty == 1, qty)
        check("риск ниже порога → оплата даёт зелёный", pay(t) == "G", st(t, "JSON.stringify(__SC_TEST__.risk())"))

        print("\n▶ Ментор №1б: убрать товар из чека — QR + камера видит изъятие")
        t2 = new_terminal(ctx, errors, cart="8")
        add(t2, "p012"); t2.evaluate("__set(['bottle'])"); t2.wait_for_timeout(2200)
        add(t2, "p002"); t2.evaluate("__set(['bottle','juice'])"); t2.wait_for_timeout(2200)
        t2.click("#items .item[data-key=p012]")
        check("окно удаления просит QR товара", t2.is_visible("#rmModal.open"))
        t2.evaluate("__set(['juice'])")   # достал вино из корзины
        t2.wait_for_timeout(1800)
        add(t2, "p012")                   # поднёс QR вина
        t2.wait_for_timeout(800)
        names = st(t2, "__SC_TEST__.S.items.map(i => i.id).join(',')")
        check("вино убрано из чека", names == "p002", names)
        check("ИИ подтвердил изъятие", st(t2, "__SC_TEST__.S.stats.verifiedRemovals") == 1)
        t2.evaluate("__SC_TEST__.S.age18Confirmed = true")
        check("лампа после оплаты зелёная — сотрудник не нужен", pay(t2) == "G", st(t2, "JSON.stringify(__SC_TEST__.risk())"))

        print("\n▶ Ментор №1в: «убрал» из чека, но товар остался в корзине")
        t3 = new_terminal(ctx, errors, cart="9")
        add(t3, "p011"); t3.evaluate("__set(['bottle'])"); t3.wait_for_timeout(2200)
        add(t3, "p001"); t3.evaluate("__set(['bottle','juice'])"); t3.wait_for_timeout(2200)
        t3.click("#items .item[data-key=p011]"); t3.click("#rmYes")
        t3.wait_for_timeout(5500)
        check("удаление без подтверждения → баллы риска", st(t3, "__SC_TEST__.S.sig.unverifiedRemoval") == 1)
        check("одно такое удаление ещё не зовёт сотрудника", st(t3, "__SC_TEST__.status()") == "O")

        print("\n▶ Ментор №2: пробил 1 товар, а корзина полная")
        t4 = new_terminal(ctx, errors, cart="10")
        add(t4, "p002"); t4.evaluate("__set(['juice'])"); t4.wait_for_timeout(2200)
        t4.evaluate("__set(['juice','bottle','a','b','c'])"); t4.wait_for_timeout(5000)
        r = pay(t4)
        check("при оплате всплывает ИИ-сверка", r == "audit", r)
        t4.screenshot(path=os.path.join(ROOT, "tests", "shots", "03_fill_audit.png"))
        t4.click("#auditPay"); t4.click("#payOk"); t4.wait_for_timeout(300)
        check("оплатил «как есть» → жёлтая, а не зелёная", st(t4, "__SC_TEST__.status()") == "Y")
        reasons = st(t4, "__SC_TEST__.risk().reasons.map(r => r.code).join(',')")
        check("в причинах — несовпадение корзины и чека", "fillMore" in reasons, reasons)
        t4.screenshot(path=os.path.join(ROOT, "tests", "shots", "04_yellow_after_audit.png"))

        print("\n▶ Дозаказ после оплаты (захотел взять что-то ещё)")
        t.evaluate("document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'))")
        paid = st(t, "__SC_TEST__.S.paidSum")
        add(t, "p006")
        extra = st(t, "SC.core.lineSum(__SC_TEST__.S.items.find(i => i.id==='p006'))")
        check("после оплаты можно добавить товар — к доплате только он", extra > 0 and st(t, "__SC_TEST__.due()") == extra, st(t, "__SC_TEST__.due()"))
        check("лампа гаснет, пока не доплачено", st(t, "__SC_TEST__.status()") == "O")
        check("кнопка «Доплатить»", "Доплатить" in t.inner_text("#payBtn"), t.inner_text("#payBtn"))
        t.evaluate("__set(['bottle','a'])"); t.wait_for_timeout(2200)
        pay(t)
        check("после доплаты снова зелёная", st(t, "__SC_TEST__.status()") == "G" and st(t, "__SC_TEST__.S.paidSum") == paid + extra)

        print("\n▶ Ментор №3: геозона — парковка и тревога")
        t.evaluate("document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'))")
        t.evaluate("for (let i=0;i<3;i++) __SC_TEST__.onGeo(__SC_TEST__.demoPoint('parking'))")
        check("оплаченная тележка на парковке — без тревоги", st(t, "__SC_TEST__.status()") == "G" and st(t, "__SC_TEST__.geo().zone") == "parking")
        t.evaluate("for (let i=0;i<3;i++) __SC_TEST__.onGeo(__SC_TEST__.demoPoint('outside'))")
        check("за парковкой — тревога", st(t, "__SC_TEST__.status()") == "A" and t.is_visible("#alarm.open"))
        t.screenshot(path=os.path.join(ROOT, "tests", "shots", "05_geo_alarm.png"))
        t.evaluate("for (let i=0;i<3;i++) __SC_TEST__.onGeo(__SC_TEST__.demoPoint('store'))")
        check("вернули в магазин — тревога снята", st(t, "__SC_TEST__.status()") == "G")
        t4.evaluate("document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'))")
        t3.evaluate("for (let i=0;i<3;i++) __SC_TEST__.onGeo(__SC_TEST__.demoPoint('parking'))")
        check("НЕоплаченная тележка на парковке — тревога", st(t3, "__SC_TEST__.status()") == "A")
        t3.evaluate("for (let i=0;i<3;i++) __SC_TEST__.onGeo({lat:0,lng:0,accuracy:150})")
        check("неточный GPS (в здании) не меняет зону", st(t3, "__SC_TEST__.geo().zone") == "parking")

        print("\n▶ Ментор №3: попытка снять насадку")
        t2.evaluate("document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'))")
        t2.evaluate("SC.$('#logo').click(); SC.$('#logo').click(); SC.$('#logo').click()")
        t2.click("[data-demo=tamper]")
        check("вскрытие крепления → тревога", st(t2, "__SC_TEST__.status()") == "A")
        t2.click("#alarmStaff")
        for k in "1234": t2.click(f"#pinPad [data-k='{k}']")
        t2.wait_for_selector("#staffModal.open")
        t2.click("[data-act=clearAlarm]")
        check("сотрудник снял тревогу по PIN", st(t2, "__SC_TEST__.status()") == "G")

        print("\n▶ Возврат после оплаты через сотрудника (пробил дважды и уже заплатил)")
        t2.evaluate("""(() => { const p = SC.product('p004'); __SC_TEST__.addProduct({i:p.id,n:p.name,p:p.price,c:p.cat}); __SC_TEST__.addProduct({i:p.id,n:p.name,p:p.price,c:p.cat}); })()""")
        t2.evaluate("__set(['juice','a'])"); t2.wait_for_timeout(2000)
        pay(t2)
        before = st(t2, "__SC_TEST__.S.paidSum")
        t2.evaluate("document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'))")
        t2.click("#staffBtn")
        for k in "1234": t2.click(f"#pinPad [data-k='{k}']")
        t2.wait_for_selector("#staffModal.open")
        t2.click("[data-act='refund:p004']")
        check("возврат уменьшил оплаченную сумму", st(t2, "__SC_TEST__.S.paidSum") == before - 75, f"{before} → {st(t2, '__SC_TEST__.S.paidSum')}")

        print("\n▶ Экран охраны и панель магазина")
        dash = ctx.new_page(); dash.on("pageerror", lambda e: errors.append(f"[dashboard] {e}"))
        dash.goto(f"http://127.0.0.1:{PORT}/dashboard.html")
        staff = ctx.new_page(); staff.on("pageerror", lambda e: errors.append(f"[staff] {e}"))
        staff.goto(f"http://127.0.0.1:{PORT}/staff.html")
        dash.wait_for_timeout(300)
        t3.evaluate("for (let i=0;i<3;i++) __SC_TEST__.onGeo(__SC_TEST__.demoPoint('outside'))")
        add(t3, "p001"); t3.wait_for_timeout(1200)
        check("панель видит тревогу геозоны", "за территорией" in dash.inner_text("#cartsT") or "покинула" in dash.inner_text("#feed"), dash.inner_text("#feed")[:300])
        check("охрана видит тележку с тревогой", "ТРЕВОГА" in staff.inner_text("#carts"), staff.inner_text("#carts")[:300])
        t.evaluate("document.querySelectorAll('.modal.open').forEach(m=>m.classList.remove('open'))")
        add(t, "p010"); t.evaluate("__set(['bottle','a','juice'])"); t.wait_for_timeout(2200); pay(t); dash.wait_for_timeout(500)
        check("KPI «вышли без сотрудника» считает реальную оплату", dash.inner_text("#kFree") == "100%", dash.inner_text("#kFree"))
        check("KPI «чек исправлен без сотрудника»", dash.inner_text("#kFix") != "", dash.inner_text("#kFix"))
        dash.click("#simBtn"); dash.wait_for_timeout(8000); dash.click("#simBtn")
        dash.screenshot(path=os.path.join(ROOT, "tests", "shots", "06_dashboard.png"), full_page=True)
        staff.screenshot(path=os.path.join(ROOT, "tests", "shots", "07_staff.png"), full_page=True)

        check("нет JS-ошибок на страницах", not errors, "; ".join(errors[:5]))
        browser.close()
    httpd.shutdown()
    failed = [r for r in results if not r[1]]
    print(f"\nИтого: {len(results) - len(failed)}/{len(results)} проверок пройдено")
    return 1 if failed else 0


if __name__ == "__main__":
    os.makedirs(os.path.join(ROOT, "tests", "shots"), exist_ok=True)
    sys.exit(main())
