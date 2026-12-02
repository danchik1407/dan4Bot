# -*- coding: utf-8 -*-
"""Стенд задачи 121: новый прайс доната (STAR PACKS + бонусы за крупный донат).

Заказчик прислал таблицу; проверяем, что и витрина (api.STARS_PACKAGES), и
начисление в боте (bot.STARS_PACKAGES / STARS_COINS_BY_STARS) совпадают с ней.

Запуск из корня репозитория:
    python3 tests/stars_prices.py
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Эталон заказчика: звёзды → (коины пакета, бонус за крупный донат).
EXPECTED = {
    1: (40, 0),
    5: (200, 0),
    10: (420, 0),
    25: (1000, 0),
    50: (2150, 500),
    100: (4400, 1000),
    250: (12250, 3000),
    500: (26000, 6000),
    1000: (54500, 10000),
}

ok = 0
fail = 0


def check(name, cond, extra=""):
    global ok, fail
    if cond:
        ok += 1
        print(f"ok   — {name}")
    else:
        fail += 1
        print(f"FAIL — {name} {extra}")


api_src = (ROOT / "api.py").read_text(encoding="utf-8")
bot_src = (ROOT / "bot.py").read_text(encoding="utf-8")

# ---- витрина API -------------------------------------------------------
api_packages = {}
for m in re.finditer(
        r'\{"id": "stars_(\d+)", "stars": \d+, "coins": (\d+), "bonus": (\d+)\}', api_src):
    api_packages[int(m.group(1))] = (int(m.group(2)), int(m.group(3)))

print("— витрина (api.STARS_PACKAGES) —")
check("пакетов ровно 9", len(api_packages) == 9, sorted(api_packages))
for stars, (coins, bonus) in EXPECTED.items():
    got = api_packages.get(stars)
    check(f"{stars}★ → {coins} коинов + {bonus} бонус", got == (coins, bonus), got)

check("бонус только от 50★", sorted(s for s, (_c, b) in api_packages.items() if b > 0)
      == [50, 100, 250, 500, 1000])
check("чем больше звёзд, тем больше коинов",
      all(api_packages[b][0] > api_packages[a][0]
          for a, b in zip(sorted(api_packages), sorted(api_packages)[1:])))

# ---- начисление в боте -------------------------------------------------
def bot_dict(name):
    """Достаёт словарь из bot.py без импорта (aiogram в песочнице нет).

    Значения там — цифры и суммы («2150 + 500»), ключи — строка или число.
    """
    start = bot_src.index(f"{name} = {{")
    chunk = bot_src[start:bot_src.index("}", start)]
    chunk = chunk[chunk.index("{"):]  # отрезаем «NAME = » перед значением
    lines = [ln for ln in chunk.splitlines() if not ln.strip().startswith("#")]
    result = {}
    for part in " ".join(lines).split(","):
        part = part.strip().lstrip("{").strip()
        m = (re.match(r'^"([a-z0-9_]+)":\s*([0-9][0-9+ ]*)$', part)
             or re.match(r"^(\d+):\s*([0-9][0-9+ ]*)$", part))
        if not m:
            continue
        result[m.group(1)] = int(eval(m.group(2), {"__builtins__": {}}))  # noqa: S307
    return result


print("\n— начисление (bot.STARS_PACKAGES) —")
bot_packages = bot_dict("STARS_PACKAGES")
for stars, (coins, bonus) in EXPECTED.items():
    check(f"бот платит за {stars}★ ровно {coins + bonus}",
          bot_packages.get(f"stars_{stars}") == coins + bonus,
          bot_packages.get(f"stars_{stars}"))

print("\n— старые инвойсы —")
check("coins_1000 (5★) → 200", bot_packages.get("coins_1000") == 200, bot_packages.get("coins_1000"))
check("coins_5000 (25★) → 1000", bot_packages.get("coins_5000") == 1000, bot_packages.get("coins_5000"))
check("coins_15000 (50★) → 2650", bot_packages.get("coins_15000") == 2650, bot_packages.get("coins_15000"))
check("легаси-карта api: coins_1000→5★, coins_5000→25★, coins_15000→50★",
      re.search(r'legacy = \{"coins_1000": 5, "coins_5000": 25, "coins_15000": 50\}', api_src)
      is not None)

print("\n— фолбэк по числу звёзд —")
by_stars = bot_dict("STARS_COINS_BY_STARS")
for stars, (coins, bonus) in EXPECTED.items():
    check(f"{stars}★ без payload → {coins + bonus}",
          by_stars.get(str(stars)) == coins + bonus, by_stars.get(str(stars)))

print("\n— витрина клиента —")
app_src = (ROOT / "miniapp/app.js").read_text(encoding="utf-8")
check("клиент берёт пакеты с сервера, а не из своих цифр",
      "/api/stars_packages" in app_src and not re.search(r"stars_1000\":\s*\d+", app_src))
check("клиент показывает бонус отдельной плашкой", "topup-bonus" in app_src)

print(f"\nИТОГО: {ok} ok, {fail} fail")
sys.exit(1 if fail else 0)
