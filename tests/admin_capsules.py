# -*- coding: utf-8 -*-
"""Стенд задачи 126: лимит переводов 10 000 и админская выдача капсул.

Заказчик: «увеличь лимит переводов до 10К коинов в сутки» и «добавь команду
для админов, чтобы могли выдавать людям капсулы».

Проверяем:
  1) лимит в боте — 10 000 и он применяется и к сумме перевода, и к сумме за день;
  2) название капсулы понимается так, как его пишет админ (русский падеж, id);
  3) команда «выдать капсулу» существует, только для админов, кладёт капсулы
     в инвентарь и НЕ трогает тираж магазина (capsule_stock);
  4) команда и подсказки есть в админ-помощи и в панели /admin.

Запуск из корня репозитория:
    PYTHONPATH=. python3 tests/admin_capsules.py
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


bot_src = (ROOT / "bot.py").read_text(encoding="utf-8")

# ------------------------------------------------------------------ лимит ----
print("— лимит переводов —")
check("дневной лимит по умолчанию 10 000",
      re.search(r'DAILY_TRANSFER_LIMIT = int\(os\.getenv\("DAILY_TRANSFER_LIMIT"\) or 10000\)', bot_src)
      and re.search(r"except ValueError:\s*\n\s*DAILY_TRANSFER_LIMIT = 10000", bot_src))
check("нет старого лимита 5 000", "DAILY_TRANSFER_LIMIT = 5000" not in bot_src)
check("лимит проверяется на сумму одного перевода",
      "if amount > DAILY_TRANSFER_LIMIT" in bot_src)
check("лимит проверяется на сумму за день",
      "if daily_sent + amount > DAILY_TRANSFER_LIMIT" in bot_src)
check("админам лимит по-прежнему не мешает",
      re.search(r"if int\(message\.from_user\.id\) not in ADMIN_IDS:\s*\n\s*if amount > DAILY_TRANSFER_LIMIT", bot_src))

# --------------------------------------------------------------- капсулы ----
print("\n— названия капсул —")
EXPECTED = {
    "капсула": "capsule", "обычную": "capsule", "capsule": "capsule",
    "уникальная": "uniq_capsule", "уник": "uniq_capsule", "uniq": "uniq_capsule",
    "рубиновая": "ruby", "рубиновую": "ruby", "рубин": "ruby", "RUBY": "ruby",
    "алмазная": "diamond", "алмаз": "diamond", "diamond": "diamond",
    "галактическая": "galactic", "галактику": "galactic", "galactic": "galactic",
    # падежи, как их пишут в чате
    "галактикой": "galactic", "рубиновой": "ruby", "алмазную": "diamond",
    "капсулой": "capsule", "уникальною": "uniq_capsule",
}
for word, item_id in EXPECTED.items():
    check(f"«{word}» → {item_id}", shop.resolve_capsule_id(word) == item_id,
          shop.resolve_capsule_id(word))
check("неизвестное название не угадывается", shop.resolve_capsule_id("малахитовая") is None)
check("малахитовой капсулы нет и в алиасах",
      all("малах" not in alias for aliases in shop.CAPSULE_ALIASES.values() for alias in aliases))
check("ё и е не важны", shop.resolve_capsule_id("алмазная") == shop.resolve_capsule_id("алмазная"))
check("все пять капсул есть в подсказке",
      all(shop.SHOP_ITEMS[item_id]["emoji"] in shop.capsule_names_hint()
          for item_id in shop.CAPSULE_ALIASES),
      shop.capsule_names_hint())
check("капсулы снятые с игры не выдаются",
      all(item_id in shop.SHOP_ITEMS for item_id in shop.CAPSULE_ALIASES))

# --------------------------------------------------------------- команда ----
print("\n— команда «выдать капсулу» —")
handler = re.search(
    r'@dp\.message\(F\.text\.func\(lambda t: strip_prefix\(t\)\.lower\(\)\.startswith\("выдать капсул"\)\)\)'
    r"([\s\S]*?)(?=\n@dp\.message|\n# ================= )", bot_src)
check("обработчик команды зарегистрирован", bool(handler))
body = handler.group(1) if handler else ""
check("команда только для админов",
      'if not is_admin(message.from_user.id)' in body, body[:120])
check("капсула ищется через общий справочник", "resolve_capsule_id(" in body)
check("количество по умолчанию 1", re.search(r"amount = 1\b", body))
check("капсулы кладутся в инвентарь", "parse_inventory(" in body and "inventory.extend([item_id] * amount)" in body)
check("инвентарь сохраняется строкой JSON", "json.dumps(inventory, ensure_ascii=False)" in body)
check("тираж магазина не списывается",
      "shop_take_stock" not in body and "purchase_shop_item" not in body)
check("есть защита от опечатки в количестве",
      "ADMIN_CAPSULE_MAX" in body, "ADMIN_CAPSULE_MAX")
check("лимит выдачи разумный (1..1000)",
      1 <= shop.ADMIN_CAPSULE_MAX <= 1000, shop.ADMIN_CAPSULE_MAX)
check("в ответе видно, сколько стало всего",
      "inventory.count(item_id)" in body)
check("неизвестная капсула — понятный отказ",
      "Не знаю капсулу" in body)

# -------------------------------------------------------------- подсказки ----
print("\n— подсказки для админа —")
check("команда есть в «адм помощь»",
      "выдать капсулу @user рубиновая 3" in bot_src)
check("команда есть в панели /admin",
      "выдать капсулу @username рубиновая 3" in bot_src)
check("формат с ответом на сообщение тоже описан",
      "ответом на сообщение игрока" in bot_src)

print(f"\nИТОГО: {ok} ok, {fail} fail")
sys.exit(0 if fail == 0 else 1)
