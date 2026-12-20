"""Стенд задачи 127: кейсы, магазин и РП-антиспам.

Проверяет три вещи, которые легко сломать незаметно:
1) математику кейса AG (шансы ровно как в задании, независимые броски, выплата);
2) связку сервер-клиент (эндпоинты, картинка кейса, витрина, магазин);
3) анти-спам РП (бот удаляет команду и ответ через 2 минуты).
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import cases  # noqa: E402
import shop_catalog  # noqa: E402

OK = 0
FAIL = 0


def check(condition, title, extra=""):
    global OK, FAIL
    if condition:
        OK += 1
        print(f"ok   — {title}")
    else:
        FAIL += 1
        print(f"FAIL — {title} {extra}")


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


# ---------------------------------------------------------------- цена/призы --
check(cases.CASE_PRICE == 1500, "кейс стоит 1500 коинов")

WANTED = [
    ("coins", 100000, 0.1),
    ("coins", 50000, 0.5),
    ("capsule", "galactic", 1),
    ("capsule", "diamond", 5),
    ("capsule", "ruby", 20),
    ("capsule", "uniq_capsule", 50),
    ("capsule", "capsule", 90),
    ("coins", 800, 15),
    ("coins", 100, 80),
    ("coins", 50, 85),
    ("coins", 0, 50),
]
got = []
for roll in cases.CASE_ROLLS:
    key = roll.get("item_id") if roll["kind"] == "capsule" else roll.get("amount")
    got.append((roll["kind"], key, roll["chance"]))
check(got == WANTED, "все 11 призов и шансы совпадают с заданием", got)

total = sum(roll["chance"] for roll in cases.CASE_ROLLS)
check(abs(total - 396.6) < 1e-9,
      "сумма шансов 396.6% — ужимается пропорционально (один приз)")

table = cases.table_payload()
check(table["price"] == cases.CASE_PRICE, "витрина отдаёт цену")
check(table.get("single") is True, "витрина говорит: один приз за открытие")
check(len(table["rewards"]) == 11, "в витрине все 11 призов")
check(all("title" in item and "emoji" in item for item in table["rewards"]),
      "у каждого приза есть название и эмодзи")
# Задача 130: проценты — внутренняя информация, клиенту их не отдаём.
check(all("chance" not in item for item in table["rewards"]),
      "шансы НЕ уходят на клиент (задача 130)")
check("chance" not in json.dumps(table), "в ответе витрины нет ни одного процента")
check("independent" not in table, "витрина больше не обещает независимые призы")

# --------------------------------------------------- один приз за открытие ----
# Заказчик: «выпадает только один предмет, а не 10, 50 и 80».
always = cases.roll_bundle(lambda n: 0)
check(len(always) == 1, "за открытие ровно ОДИН приз", len(always))
check(always[0]["kind"] == "coins" and always[0]["amount"] == 100000,
      "первый по таблице приз — джекпот 100 000 коинов", always)

last = cases.roll_bundle(lambda n: n - 1)
check(len(last) == 1 and last[0]["kind"] == "coins" and last[0]["amount"] == 0,
      "последний жребий — «0 коинов» (пустота), а не пустой список", last)

# Вероятности: веса = проценты заказчика, нормированные на 396.6.
probs = cases.probabilities()
check(abs(sum(share for _, share in probs) - 1.0) < 1e-9,
      "сумма вероятностей = 1 (один приз всегда выпадает)")
check(abs(probs[0][0]["chance"] - 0.1) < 1e-9 and probs[0][1] * 100 < 0.05,
      "100 000 коинов — самый редкий приз (<0.05%)", probs[0][1] * 100)
common = [p for p in probs if p[0].get("item_id") == "capsule"][0]
check(common[1] * 100 > 20, "обычная капсула — самая частая из капсул", common[1] * 100)
coins_100 = [p for p in probs if p[0]["kind"] == "coins" and p[0]["amount"] == 100][0]
check(coins_100[1] * 100 > 15, "100 коинов выпадают часто (>15%)", coins_100[1] * 100)
empty = probs[-1]
check(empty[0]["kind"] == "coins" and empty[0]["amount"] == 0 and empty[1] > 0.05,
      "пустота — реальный исход (>5%)", empty[1])

pay = cases.payout([{"kind": "coins", "amount": 800}, {"kind": "capsule", "item_id": "ruby"},
                    {"kind": "coins", "amount": 50}])
check(pay == {"coins": 850, "items": ["ruby"]}, "выплата складывает коины и собирает капсулы", pay)
check(cases.payout([]) == {"coins": 0, "items": []}, "пустое открытие не падает")
check(cases.payout([{"kind": "coins", "amount": 0}]) == {"coins": 0, "items": []},
      "приз «0 коинов» ничего не начисляет")

# --------------------------------------------------------------- экономика --
ev = cases.expected_value()
rtp = cases.rtp()
check(250 < ev < 600, f"средняя выплата за один приз ({ev})")
check(15 < rtp < 45, f"возврат кейса при одном призе ({rtp}%)")

# распределение: 200k открытий, проверяем, что частоты совпадают с теорией
import random  # noqa: E402
rng = random.randrange
n = 200000
hits = {str(i): 0 for i in range(len(cases.CASE_ROLLS))}
coins_sum = 0
for _ in range(n):
    bundle = cases.roll_bundle(lambda m: rng(m))
    assert len(bundle) == 1
    for roll in bundle:
        hits[str(cases.CASE_ROLLS.index(roll))] += 1
    coins_sum += cases.payout(bundle)["coins"]
worst = 0.0
for (prize, share), i in zip(probs, range(len(cases.CASE_ROLLS))):
    fact = hits[str(i)] * 100 / n
    worst = max(worst, abs(fact - share * 100))
check(worst < 1.0, f"фактические частоты совпадают с теорией (макс. отклонение {worst:.2f} п.п.)")
avg_coins = coins_sum / n
theory_coins = sum(share * (p.get("amount") or 0) for p, share in probs)
check(abs(avg_coins - theory_coins) < 40,
      f"средние коины за открытие ≈ {theory_coins:.0f} ({avg_coins:.1f})")

# ------------------------------------------------------------------- сервер --
api = read("api.py")
check('@app.post("/api/open_case")' in api, "есть POST /api/open_case")
check('@app.get("/api/case_info")' in api, "есть GET /api/case_info (витрина с сервера)")
check('require_game_open("chests"' in api, "кейс уважает рубильник «Кейсов»")
check("cases.CASE_PRICE" in api, "цена берётся из общего конфига")
check("idempotency_lookup(idem_key)" in api and '"open_case"' in api,
      "открытие кейса идемпотентно (двойной тап не спишет дважды)")
check("CASE_RATE_LIMIT" in api, "есть защита от «долблю открытие»")
check("inventory.extend(pay" in api, "капсулы из кейса падают в инвентарь")
check('"coins_spent": cases.CASE_PRICE' in api and "stats_note(user_id, **case_deltas)" in api,
      "расход на кейс попадает в статистику")
check("case_ag.webp" in api, "картинка кейса отдаётся статикой")

# ---------------------------------------------------------------- мини-апп --
index = read("miniapp/index.html")
check("🎁 Кейсы" in index, "вкладка называется «Кейсы»")
check("> Сундуки<" not in index and "📦 Сундуки" not in index, "старое название «Сундуки» убрано из вёрстки")
check('data-tab="chests"' in index and '>Кейсы</span>' in index, "в нижнем меню тоже «Кейсы»")
check('id="chest-buttons"' in index and "chest-card--compact" in index,
      "два прежних кейса стоят компактными карточками")
check("case-card" in index and 'src="case_ag.webp' in index, "внутри вкладки большой кейс AG")
check('id="case-prizes"' in index, "под кейсом витрина призов")
# Задача 128: сам кейс живёт во внутренней вкладке, в списке — только вход.
check('id="case-entry"' in index and "openCaseView()" in index,
      "в списке кейсов — плитка-вход во внутреннюю вкладку")
check('id="case-view" hidden' in index, "внутренняя вкладка кейса спрятана по умолчанию")
check('id="chests-main"' in index, "список кейсов и экран кейса переключаются")
check("Открыть за 1 500 🪙" not in index and "Открыть за 1500 <img" in index,
      "кнопка внутри — «Открыть за 1500» со своей монетой")
check("case-entry-price" in index and 'src="coin.png"' in index,
      "на входе цена 1500 с нашей монетой")
check("🪙" not in index.split('id="case-view"')[1].split('</section>')[0],
      "в витрине кейса нет эмодзи-монеты — только coin.png")
check('id="case-modal"' in index, "есть окно результата открытия")
check("case-shards" in index and "case-rays" in index,
      "анимация открытия (осколки, лучи, волна, вспышка) возвращена")
check("Открыть ещё" not in index and "case-again-btn" not in index,
      "внутри окна нет второй кнопки «Открыть ещё»")
check("Один приз за открытие" in index, "игроку написано: один приз за открытие")
check("AG CASE" not in index.split('id="case-view"')[1].split("</section>")[0],
      "внутри экрана кейса нет дубля заголовка «AG CASE»")

case_img = ROOT / "miniapp" / "case_ag.webp"
check(case_img.exists() and case_img.stat().st_size > 20000, "картинка кейса лежит в miniapp/")

css = read("miniapp/style.css")
check(".chest-container { display: grid; grid-template-columns: 1fr 1fr;" in css,
      "сундуки стоят в ряд (grid 1fr 1fr)")
check("caseShake" in css and "caseFall" in css and "caseRaysIn" in css,
      "CSS анимации открытия возвращён")
check(".case-prize-chance" not in css, "в витрине нет блока с процентами")
check(".case-win--single" in css, "результат — одна крупная карточка приза")

js = read("miniapp/app.js")
check("function openAgCase" in js and "/api/open_case" in js, "клиент открывает кейс через сервер")
check("function openCaseView" in js and "function closeCaseView" in js,
      "внутренняя вкладка открывается и закрывается")
check("function caseCoinImg" in js and "COIN_IMG_SRC" in js,
      "монета в кейсе — своя картинка (coin.png), а не эмодзи")
check("🪙" not in js.split("function caseCoinImg")[1].split("async function loadCaseInfo")[0],
      "в витрине и результате кейса нет эмодзи-монеты")
check("function caseSpawnShards" in js, "разлёт осколков возвращён в код")
check("caseChanceText" not in js and "renderCasePrizes" in js,
      "витрина призов рисуется из ответа сервера и без процентов")
check("caseOnePrizeHtml" in js, "клиент показывает ровно один приз")
check("caseOpening" in js and "caseSetOpenBusy" in js,
      "кнопка не открывает два кейса одним тапом")

# ------------------------------------------------------------------ магазин --
check(shop_catalog.SHOP_ITEMS["capsule"]["total_limit"] == 3000,
      "в магазине +2000 обычных капсул (1000 → 3000)")
check(all(shop_catalog.SHOP_ITEMS[item]["total_limit"] in (3000, 500, 200, 100, 25, None)
          for item in shop_catalog.SHOP_ITEMS),
      "тиражи остальных капсул не менялись")

buy = js[js.index("async function buyItem"):]
buy = buy[:buy.index("// ================= АПГРЕЙД")] if "// ================= АПГРЕЙД" in buy else buy
check('showWin("✅ Успешно куплено!")' not in js, "покупка больше не показывает окно на 1.5 секунды")
check("patchShopCard(itemId)" in buy, "карточка обновляется на месте, без полной перерисовки")
check("scheduleShopRefresh(1500)" in buy, "каталог перечитывается фоном, а не блокирует следующую покупку")
check("balance = balanceBefore" in buy, "неудачная покупка откатывает баланс")
check("isProcessing" in buy, "двойной тап по «Купить» по-прежнему не списывает дважды")

# ------------------------------------------------------------------- РП ------
bot = read("bot.py")
check("RP_REPLY_TTL" in bot and "int(os.getenv(\"RP_REPLY_TTL\") or 120)" in bot,
      "ответ РП живёт 2 минуты (можно переопределить env)")
check("async def _rp_delete_command" in bot, "бот удаляет саму РП-команду")
check("async def rp_reply" in bot, "ответ РП отправляется через rp_reply (с таймером)")
check(bot.count("await rp_reply(message,") >= 8, "все ветки РП отвечают через rp_reply")
check("await _rp_delete_command(message)" in bot, "удаление команды подключено в хендлере")
check("_RP_CLEANUP_TASKS.add(task)" in bot, "задачи на удаление не теряются до выполнения")

# ------------------------------------------------------------- дорога -------
check("function roadFlushQueuedStep" in js and "setTimeout(roadFlushQueuedStep, 150)" in js,
      "отложенный шаг докручивается сам (не теряется)")
check("async function roadSyncRound" in js, "если клиент потерял раунд — состояние перечитывается")
check("Сервер не ответил — нажмите «Шаг» ещё раз" in js, "зависший запрос шага честно отпускает кнопку")
check("road.stepInFlight" in js, "одновременных шагов не бывает")
# Задача 129 отменила решение 127: заказчик потребовал, чтобы настройки АВТО
# были видны ТОЛЬКО при включённом тумблере и не занимали места, а подпись
# «выключено — не применяется» была убрана.
check('id="road-auto-box" hidden' in index,
      "панель «Шаги/Раунды» скрыта, пока АВТО выключено")
check("road-auto-hint" not in index and "road-auto-hint" not in js,
      "подписи «выключено — не применяется» больше нет")
check(".road-auto-box[hidden]" in css, "скрытая панель не занимает места")
check("box.hidden = !on" in js, "тумблер АВТО показывает и прячет настройки")

# ------------------------------------------------- дорога: видна админам ----
check("function roadIsAdminKnown" in js and "showForAdmin" in js,
      "админ видит карточку дороги, даже если состояние не загрузилось")
check("roadRetryGate" in js and 'id="road-gate-retry"' in index,
      "на заставке есть «Попробовать снова» вместо вечной загрузки")
check("Не удалось загрузить игру: сервер не ответил" in js,
      "ошибка загрузки игры объяснена игроку")
check("function roadLoadState(force)" in js, "состояние можно перечитать принудительно")

print()
print(f"ИТОГО: {OK} ok, {FAIL} fail")
sys.exit(1 if FAIL else 0)
