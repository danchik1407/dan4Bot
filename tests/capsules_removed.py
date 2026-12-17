# -*- coding: utf-8 -*-
"""Стенд задачи 120: малахитовой и изумрудной капсул в игре больше нет.

Запуск из корня репозитория:
    PYTHONPATH=. python3 tests/capsules_removed.py
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import shop_catalog as shop  # noqa: E402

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
app_src = (ROOT / "miniapp/app.js").read_text(encoding="utf-8")
bot_src = (ROOT / "bot.py").read_text(encoding="utf-8")

print("— каталог магазина —")
for item_id in ("malachite", "emerald"):
    check(f"{item_id} нет в SHOP_ITEMS", item_id not in shop.SHOP_ITEMS)
    check(f"{item_id} нет в LEGACY_ITEMS", item_id not in shop.LEGACY_ITEMS)
    check(f"inventory_item('{item_id}') → None", shop.inventory_item(item_id) is None)

visible_ids = set(shop.visible_inventory_items(True))
shop_ids = set(shop.visible_shop_items(True))
check("админу не показываются остатки", not ({"malachite", "emerald"} & visible_ids), sorted(visible_ids))
check("в витрине остались только 5 капсул", shop_ids == {
    "capsule", "uniq_capsule", "ruby", "diamond", "galactic"}, sorted(shop_ids))
check("остались ровно 5 капсул в игре", set(shop.SHOP_ITEMS) == shop_ids, sorted(shop.SHOP_ITEMS))
check("доход и цена капсул соответствуют текущему балансу",
      shop.SHOP_ITEMS["galactic"]["price"] == 10000
      and shop.PASSIVE_INCOME_RATES == {
          "capsule": 0.1, "uniq_capsule": 0.25, "ruby": 0.5, "diamond": 1.0, "galactic": 5.0,
      }
      and shop.SHOP_ITEMS["diamond"]["price"] == 5000)

print("\n— сервер —")
check("в пути апгрейда нет снятых капсул",
      "malachite" not in api_src and "emerald" not in api_src)
check("целей апгрейда осталось 5", len(re.findall(r'"(capsule|uniq_capsule|ruby|diamond|galactic)":', api_src)) >= 5)

print("\n— клиент —")
check("в app.js нет снятых капсул",
      "malachite" not in app_src and "emerald" not in app_src)
catalog = app_src[app_src.index("const UPGRADE_ITEM_CATALOG"):]
catalog = catalog[:catalog.index("];")]
check("в чипах целей 5 капсул", catalog.count("{ id:") == 5, catalog.count("{ id:"))

print("\n— бот —")
check("визард промо не падает на снятой капсуле",
      re.search(r"reward_item = inventory_item\(data\.get\('item_id'\)\) or \{\}", bot_src) is not None)

print(f"\nИТОГО: {ok} ok, {fail} fail")
sys.exit(1 if fail else 0)
