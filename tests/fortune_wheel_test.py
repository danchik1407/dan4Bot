# -*- coding: utf-8 -*-
"""Тест задачи 132: Колесо Фортуны v2, удаление созыва и обновление Кейса AG."""
import datetime
import pathlib
import random
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import fortune_wheel as fw  # noqa: E402
import cases  # noqa: E402
import shop_catalog  # noqa: E402
import game_flags  # noqa: E402

OK = 0
FAIL = 0


def check(cond, title, extra=""):
    global OK, FAIL
    if cond:
        OK += 1
        print(f"ok   — {title}")
    else:
        FAIL += 1
        print(f"FAIL — {title} {extra}")


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


# 1) Конфигурация 15 секторов и вероятности Колеса Фортуны
check(fw.SECTOR_COUNT == 15, "в колесе ровно 15 секторов", fw.SECTOR_COUNT)
check(fw.TOTAL_WEIGHT == 10000, "сумма весов ровно 100.00% (10000)", fw.TOTAL_WEIGHT)

bears = [s for s in fw.SECTORS if s.get("item_id") == fw.ITEM_BEAR]
hearts = [s for s in fw.SECTORS if s.get("item_id") == fw.ITEM_HEART]
c150 = [s for s in fw.SECTORS if s["kind"] == "coins" and s["amount"] == 150]
c15 = [s for s in fw.SECTORS if s["kind"] == "coins" and s["amount"] == 15]

check(len(bears) == 1 and sum(s["weight"] for s in bears) == 50, "🐻 Мишка: 1 сектор, 0.5%")
check(len(hearts) == 1 and sum(s["weight"] for s in hearts) == 50, "❤️ Сердце: 1 сектор, 0.5%")
check(len(c150) == 3 and sum(s["weight"] for s in c150) == 1600, "150 коинов: 3 сектора, 16%")
check(len(c15) == 10 and sum(s["weight"] for s in c15) == 8300, "15 коинов: 10 секторов, 83%")

pub = fw.public_sectors()
check(len(pub) == 15 and all("weight" not in s for s in pub), "публичные сектора не раскрывают веса")

# Монте-Карло 100k обычных прокруток
rng = random.Random(42)
counts = {"bear": 0, "heart": 0, "150": 0, "15": 0}
for _ in range(100000):
    s = fw.roll_sector(gold=False, rng=rng.randrange)
    if s.get("item_id") == fw.ITEM_BEAR:
        counts["bear"] += 1
    elif s.get("item_id") == fw.ITEM_HEART:
        counts["heart"] += 1
    elif s["amount"] == 150:
        counts["150"] += 1
    else:
        counts["15"] += 1
check(abs(counts["bear"] / 1000 - 0.5) < 0.12, "частота 🐻 Мишки ≈ 0.5%", counts["bear"] / 1000)
check(abs(counts["heart"] / 1000 - 0.5) < 0.12, "частота ❤️ Сердца ≈ 0.5%", counts["heart"] / 1000)
check(abs(counts["150"] / 1000 - 16.0) < 0.5, "частота 150 коинов ≈ 16%", counts["150"] / 1000)
check(abs(counts["15"] / 1000 - 83.0) < 0.5, "частота 15 коинов ≈ 83%", counts["15"] / 1000)

# Золотой билет: никогда не выпадает 15 коинов
gold_ok = all(fw.roll_sector(gold=True, rng=rng.randrange)["amount"] != 15 for _ in range(1000))
check(gold_ok, "золотой билет гарантирует крупный сектор (Мишка / Сердце / 150)")

# 2) Таймзона UTC+3 (сброс ровно в 00:00 МСК)
t_before = datetime.datetime(2026, 12, 17, 20, 59, 55, tzinfo=datetime.timezone.utc)  # 23:59:55 MSK
t_after = datetime.datetime(2026, 12, 17, 21, 0, 5, tzinfo=datetime.timezone.utc)    # 00:00:05 MSK next day
check(fw.wheel_day(t_before) == "2026-12-17", "23:59:55 МСК — текущий день")
check(fw.wheel_day(t_after) == "2026-12-18", "00:00:05 МСК — уже следующий день")
check(fw.seconds_until_reset(t_before) == 5, "до сброса ровно 5 секунд")

# 3) Deep-link и парсинг билетов
check(fw.parse_fwheel_ref_code("fwheel_12345") == 12345, "parse fwheel_12345")
check(fw.parse_fwheel_ref_code("start=fwheel_987654") == 987654, "parse start=fwheel_987654")
check(fw.parse_fwheel_ref_code("startapp=fwheel_42&x=1") == 42, "parse startapp=fwheel_42")
check(fw.parse_fwheel_ref_code("ref_123") is None, "обычный ref_ не путается с fwheel_")

p1 = fw.parse_ticket_args("1 @user")
check(p1["max_uses"] == 1 and p1["target"] == "@user" and p1["ticket_type"] == "normal", "парсинг /plus_bilet 1 @user", p1)
p2 = fw.parse_ticket_args("5 gold 24h")
check(p2["max_uses"] == 5 and p2["target"] is None and p2["ticket_type"] == "gold" and p2["ttl_seconds"] == 86400,
      "парсинг открытого золотого билета на 24ч", p2)
code = fw.generate_ticket_code()
check(code.startswith("FW-") and len(code) == 9, "формат кода билета FW-XXXXXX", code)

# 4) Инвентарь и рубильник
check("wheel_bear" in shop_catalog.LEGACY_ITEMS and "wheel_heart" in shop_catalog.LEGACY_ITEMS,
      "🐻 Мишка и ❤️ Сердце зарегистрированы для отображения в кармане")
check("wheel_bear" not in shop_catalog.SHOP_ITEMS and "wheel_heart" not in shop_catalog.SHOP_ITEMS,
      "подарки колеса не продаются в магазине")
check("fwheel" in game_flags.MODE_IDS, "рубильник fwheel добавлен в game_flags")

# 5) Удаление созыва из bot.py
bot_src = read("bot.py")
check("summon_all_members" not in bot_src, "функция summon_all_members полностью удалена")
check("active_summons" not in bot_src, "словарь active_summons полностью удалён")
check("Сбор администраторов" not in bot_src and "Общий сбор!" not in bot_src,
      "сообщения созыва удалены из bot.py")
check('["setme", "changeme", "me", "позывной"]' in bot_src,
      "из cmd_misc удалены all/стоп/admins/админы, позывные сохранены")
check("Command(\"plus_bilet\")" in bot_src and "+билет" in bot_src,
      "добавлены команды создания билетов /plus_bilet и +билет")
check("handle_fwheel_start" in bot_src and "_mark_bot_started" in bot_src,
      "в /start добавлена отметка активности бота и deep-link Колеса Фортуны")

# 6) Проверка интеграции в api.py и miniapp/
api_src = read("api.py")
for ep in ("/api/fwheel/state", "/api/fwheel/spin", "/api/fwheel/leaderboard",
           "/api/fwheel/ref_bind", "/api/fwheel/mark_started"):
    check(ep in api_src, f"эндпоинт {ep} есть в api.py")

html_src = read("miniapp/index.html")
css_src = read("miniapp/style.css")
js_src = read("miniapp/app.js")
check(html_src.index('id="fwheel-banner"') < html_src.index("openGame('mines')"),
      "баннер Колеса Фортуны стоит НАД кнопкой «Мины»")
check('id="screen-fwheel"' in html_src and 'fwheel-live-badge' in html_src,
      "экран Колеса Фортуны и LIVE-индикатор есть в index.html")
check("До нового колеса:" in html_src and "Сегодня прокрутили:" not in html_src,
      "таймер есть на экране колеса, а «Сегодня прокрутили» убрано")
check("Прокрути колесо 1 раз — и другу начислится +1 прокрутка!" in js_src,
      "toast при переходе по deep-link приглашает прокрутить колесо 1 раз")
check("_user_existed_before_start" in bot_src and "_fwheel_complete_pending_referral_sync" in api_src,
      "реферал Колеса: проверка новизны в боте и начисление только после первого прокрута")
check("rows = [r for r in rows if not is_admin_id(r.get(\"user_id\"), ADMIN_IDS)]" in api_src,
      "админы исключены из постоянного лидерборда Колеса")
check("const duration = 8600;" in js_src and "fwheel-prize-coin" in js_src and "🪙" not in js_src.split("function fwheelRenderLeaderboard")[1].split("async function fwheelLoadLeaderboard")[0],
      "анимация колеса увеличена (8.6 сек), а в лидерборде фирменная AG-монета без жёлтой 🪙")
check("/api/fwheel/stars_invoice" in api_src and "/api/fwheel/spin_stars" in api_src and "FWHEEL_STAR_SPIN_COST = 2" in api_src,
      "добавлены эндпоинты повторной прокрутки колеса за 2 звезды в api.py")
check('id="fwheel-stars-modal"' in html_src and "Крутить за 2 звезды" in html_src and "⭐ За 2 звезды" in js_src,
      "кнопка «⭐ За 2 звезды» и подтверждение «Крутить за 2 звезды» добавлены в Mini App")
check("raw_payload.startswith(\"fwheel_spin:\")" in bot_src,
      "бот обрабатывает 2⭐ оплату Колеса Фортуны отдельно от пакетов коинов")
check("Завтра в 00:00" in js_src, "состояние баннера «Завтра в 00:00» присутствует")
check("wheel_tick" in js_src and "wheel_start" in js_src and "wheel_win_big" in js_src,
      "звуки Колеса Фортуны добавлены в playSound")
check(".fw-side-line" in css_src and ".fw-chevrons" in css_src and "fwLivePulse" in css_src,
      "анимации синих линий, шевронов и LIVE-пимпочки есть в style.css")

# 7) Задача 135: отдельные незабранные призы в Кармане, квадратики в Профиле, КД рулетки в админке, новые ставки капсул
t1, c1 = fw.make_coin_claim_token(15, claim_id="c1", created_at=1000)
t2, c2 = fw.make_coin_claim_token(150, claim_id="c2", created_at=1005)
t3, c3 = fw.make_coin_claim_token(15, claim_id="c3", created_at=1010)
inv_sample = ["capsule", t1, "wheel_bear", t2, t3]
claims_parsed = fw.parse_coin_claims(inv_sample)
check(len(claims_parsed) == 3, "выигрыши коинов не объединяются (3 отдельных пункта)")
check([c["id"] for c in claims_parsed] == ["c3", "c2", "c1"], "новые выигрыши идут сверху в Кармане")
next_inv, popped = fw.pop_coin_claim(inv_sample, "c2")
check(popped is not None and popped["amount"] == 150, "pop_coin_claim забирает ровно выбранный выигрыш (150)")
check(len(fw.parse_coin_claims(next_inv)) == 2 and "wheel_bear" in next_inv and "capsule" in next_inv,
      "остальные выигрыши и предметы в инвентаре сохраняются")
_, popped_again = fw.pop_coin_claim(next_inv, "c2")
check(popped_again is None, "повторный забор того же claim_id не проходит")

check("/api/fwheel/claim_coin" in api_src and "/api/admin/set_fwheel_cooldown" in api_src,
      "эндпоинты /api/fwheel/claim_coin и /api/admin/set_fwheel_cooldown есть в api.py")
check("game_flags.closed(supabase, \"fwheel\")" in api_src,
      "в /api/fwheel/state исправлен вызов game_flags.closed")
check('fwheel-win-close' not in html_src,
      "в окне выигрыша колеса убрана кнопка «Забрать»")
check('id="pocket-claims-list"' in html_src and 'id="profile-gifts-section"' not in html_src,
      "в Кармане есть список призов с колеса, а из Профиля блок подарков убран")
check('id="admin-fwheelcd-card"' in html_src and 'toggleFwheelCooldown' in js_src,
      "в админ-панели добавлена кнопка КД на Колесо Фортуны")
check(shop_catalog.PASSIVE_INCOME_RATES == {
    "capsule": 0.1,
    "uniq_capsule": 0.25,
    "ruby": 0.5,
    "diamond": 1.0,
    "galactic": 5.0,
}, "новые почасовые ставки капсул (0.1 / 0.25 / 0.5 / 1 / 5) установлены")

# 8) Задача 136: 1% шанс дропа в чате, лидерборд без админов и со всеми игроками, превью 5 мини-игр, Road фиксы
import road as road_mod
check("COIN_DROP_CHANCE = 0.01" in bot_src, "шанс дропа за сообщение в чате = 1% (0.01)")
check(road_mod.AUTO_FIRST_STEP is False, "в «Перейди дорогу» отключён авто-первый шаг (AUTO_FIRST_STEP=False)")
check("roadClearPassedCars" in js_src, "машины на пройденных полосах в «Перейди дорогу» очищаются")
check("if not allow_admin and int(target) in ADMIN_IDS:" in api_src,
      "админы не записываются в newyear_board")
check("limit: int = 500" in api_src and "newyear_board?limit=500" in js_src,
      "лидерборд показывает всех игроков (limit=500), а не только 20–21")
for preview_id in ("mp-mines", "mp-crash", "mp-arena", "mp-road", "mp-upgrade"):
    check(f'id="{preview_id}"' in html_src, f"превью-анимация {preview_id} добавлена в главное меню")
check("initMenuPreviews" in js_src, "контроллер превью-анимаций меню добавлен в app.js")

# 9) Задача 146: синхронизация рефералов Колеса Фортуны с профилем и статистикой без дублей
check("def _merge_referral_rows(" in api_src and "def _sync_fwheel_referral_to_referrals_sync(" in api_src,
      "функции объединения и синхронизации рефералов Колеса с профилем добавлены в api.py")
check("_sync_fwheel_referral_to_referrals_sync(uid, referrer_id)" in api_src,
      "_fwheel_complete_pending_referral_sync синхронизирует новых рефералов в referrals")
check("def _merge_profile_referrals_bot(" in bot_src and 'fwheel_referrals' in bot_src,
      "!аурапрофиль и статистика бота учитывают fwheel_referrals без дублей")
check("data.fwheel_count" in js_src and "Из них по ссылке Колеса Фортуны" in js_src,
      "карточка рефералов в профиле Mini App отображает учтённые рефералы Колеса")
spin_stars_block = api_src.split("async def fwheel_spin_stars", 1)[1].split("\n@app.", 1)[0]
check("fortune_wheel.roll_sector(gold=False)" in spin_stars_block and "gold=True" not in spin_stars_block,
      "покупка прокрутки за 2 ⭐ всегда даёт обычную прокрутку (gold=False, не золотую)")

print(f"\nИТОГО: {OK} ok, {FAIL} fail")
sys.exit(1 if FAIL else 0)

