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
    ("capsule", "galactic", 0.5),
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
check(got == WANTED, "все 9 призов и шансы совпадают с заданием", got)

total = sum(roll["chance"] for roll in cases.CASE_ROLLS)
check(abs(total - 395.5) < 1e-9,
      "сумма шансов 395.5% — значит это независимые броски, а не один выбор")

table = cases.table_payload()
check(table["price"] == cases.CASE_PRICE, "витрина отдаёт цену")
check(table.get("independent") is True, "витрина говорит: каждый приз разыгрывается отдельно")
check(len(table["rewards"]) == 9, "в витрине все 9 призов")
check(all("title" in item and "emoji" in item for item in table["rewards"]),
      "у каждого приза есть название и эмодзи")
check(table["rewards"][0]["chance"] == 0.5 and table["rewards"][5]["chance"] == 15,
      "шансы в витрине не нормализованы — как дал заказчик")

# ------------------------------------------------------------ независимость --
# rng, который «попадает» во всё: выпадают и капсула, и коины — значит броски
# действительно отдельные (при одном взвешенном выборе так быть не может).
always = cases.roll_bundle(lambda n: 0)
kinds = {roll["kind"] for roll in always}
check(kinds == {"capsule", "coins"}, "за одно открытие выпадают и капсула, и коины", kinds)
check(len(always) == len(cases.CASE_ROLLS), "при rng=0 выпадают все призы")

never = cases.roll_bundle(lambda n: n - 1)
check(never == [], "при rng=max не выпадает ничего (шанс 100% нет ни у кого)")

# 0 коинов — отдельный «пустой» приз коинов, его тоже надо учитывать
zero_coin = [roll for roll in cases.CASE_ROLLS if roll["kind"] == "coins" and roll["amount"] == 0]
check(len(zero_coin) == 1, "приз «0 коинов» описан явно")

pay = cases.payout([{"kind": "coins", "amount": 800}, {"kind": "capsule", "item_id": "ruby"},
                    {"kind": "coins", "amount": 50}])
check(pay == {"coins": 850, "items": ["ruby"]}, "выплата складывает коины и собирает капсулы", pay)
check(cases.payout([]) == {"coins": 0, "items": []}, "пустое открытие не падает")

# --------------------------------------------------------------- экономика --
ev = cases.expected_value()
rtp = cases.rtp()
check(800 < ev < 1400, f"средняя выплата в разумных пределах ({ev})")
check(55 < rtp < 85, f"возврат кейса 55-85% ({rtp}%)")

# распределение: 200k открытий, проверяем частоты капсул/коинов
import random  # noqa: E402
rng = random.randrange
n = 200000
hits = {str(i): 0 for i in range(len(cases.CASE_ROLLS))}
coins_sum = 0
for _ in range(n):
    bundle = cases.roll_bundle(lambda m: rng(m))
    for roll in bundle:
        hits[str(cases.CASE_ROLLS.index(roll))] += 1
    coins_sum += cases.payout(bundle)["coins"]
worst = 0.0
for i, roll in enumerate(cases.CASE_ROLLS):
    fact = hits[str(i)] * 100 / n
    worst = max(worst, abs(fact - roll["chance"]))
check(worst < 1.0, f"фактические частоты совпадают с заявленными (макс. отклонение {worst:.2f} п.п.)")
avg_coins = coins_sum / n
check(abs(avg_coins - 242.5) < 12, f"средние коины за открытие ≈ 242 ({avg_coins:.1f})")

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
check("stats_note(user_id, coins_spent=cases.CASE_PRICE)" in api,
      "расход на кейс попадает в статистику")
check("case_ag.webp" in api, "картинка кейса отдаётся статикой")

# ---------------------------------------------------------------- мини-апп --
index = read("miniapp/index.html")
check("🎁 Кейсы" in index, "вкладка называется «Кейсы»")
check("> Сундуки<" not in index and "📦 Сундуки" not in index, "старое название «Сундуки» убрано из вёрстки")
check('data-tab="chests"' in index and "Кейсы</div>" in index, "в нижнем меню тоже «Кейсы»")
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
check('id="case-modal"' in index and 'id="case-shards"' in index, "есть окно анимации открытия")
check("каждый приз разыгрывается отдельно" in index.lower(),
      "игроку написано, что призы независимы")

case_img = ROOT / "miniapp" / "case_ag.webp"
check(case_img.exists() and case_img.stat().st_size > 20000, "картинка кейса лежит в miniapp/")

css = read("miniapp/style.css")
check(".chest-container { display: grid; grid-template-columns: 1fr 1fr;" in css,
      "сундуки стоят в ряд (grid 1fr 1fr)")
check("@keyframes caseShake" in css and "@keyframes caseFall" in css,
      "анимация открытия: тряска + разлёт призов")
check(".case-prize-chance" in css, "шансы призов показаны в витрине")

js = read("miniapp/app.js")
check("function openAgCase" in js and "/api/open_case" in js, "клиент открывает кейс через сервер")
check("function openCaseView" in js and "function closeCaseView" in js,
      "внутренняя вкладка открывается и закрывается")
check("function caseCoinImg" in js and "COIN_IMG_SRC" in js,
      "монета в кейсе — своя картинка (coin.png), а не эмодзи")
check("🪙" not in js.split("function caseCoinImg")[1].split("async function loadCaseInfo")[0],
      "в витрине и результате кейса нет эмодзи-монеты")
check('caseShards' not in js or "case-shard-coin" in js,
      "осколки-монеты тоже рисуются картинкой")
check("caseChanceText" in js and "renderCasePrizes" in js, "витрина призов рисуется из ответа сервера")
check("caseOpening" in js, "кнопка не открывает два кейса одним тапом")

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
