# -*- coding: utf-8 -*-
"""Задача 122: правила игры «Перейди дорогу» (road.py).

Проверяем то, что нельзя проверить глазами:
  * таблица множителей совпадает с референсом заказчика (и монотонно растёт);
  * бросок детерминирован: одинаковые сиды → одинаковый исход;
  * бросок не подделывается: перебор сидов даёт ожидаемую долю выживших;
  * лимиты ставки/шагов/выплаты соблюдаются;
  * verify_payload честно показывает то же, что считал сервер.

Запуск: python3 tests/road_logic.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import road  # noqa: E402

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


# Задача 123: заказчик попросил, чтобы на высоких сложностях «сливалось часто».
# Множитель первого шага = RTP / p, значит риск и цена шага жёстко связаны.
FIRST_MULT = {"easy": 1.01, "medium": 1.12, "heavy": 1.33, "hardcore": 1.74}
# Сколько процентов раундов должны умирать на первом шаге (1 − p).
FIRST_DEATH = {"easy": 0.05, "medium": 0.15, "heavy": 0.28, "hardcore": 0.45}

print("— таблица множителей —")
for key, expected in FIRST_MULT.items():
    got = road.multiplier_table(key)[0]
    check(f"{key}: первый шаг {expected}", abs(got - expected) <= 0.02, got)
    check(f"{key}: риск на шаге {1 - road.survival(key):.0%}",
          abs((1 - road.survival(key)) - FIRST_DEATH[key]) <= 0.03,
          1 - road.survival(key))

check("хардкор злее тяжёлой, тяжёлая злее средней, средняя злее лёгкой",
      road.survival("hardcore") < road.survival("heavy") < road.survival("medium")
      < road.survival("easy"))

for key in road.DIFFICULTY_IDS:
    table = road.multiplier_table(key)
    check(f"{key}: множитель растёт на каждом шаге",
          all(b > a for a, b in zip(table, table[1:])))
    check(f"{key}: таблица ровно из MAX_STEPS шагов", len(table) == road.MAX_STEPS)
    check(f"{key}: первый шаг не ниже x1.00", table[0] >= 1.0, table[0])

check("нулевой шаг = x1.00 (забрать без шагов нельзя)", road.multiplier("easy", 0) == 1.0)
check("множитель не считается выше MAX_STEPS",
      road.multiplier("hardcore", 999) == road.multiplier("hardcore", road.MAX_STEPS))

print("\n— provably fair —")
seed = "a" * 64
client = "player-seed"
check("бросок детерминирован",
      road.step_roll(seed, client, 7, 3) == road.step_roll(seed, client, 7, 3))
check("другой шаг — другой бросок",
      road.step_roll(seed, client, 7, 3) != road.step_roll(seed, client, 7, 4))
check("другой nonce — другой бросок",
      road.step_roll(seed, client, 7, 3) != road.step_roll(seed, client, 8, 3))
check("другой client_seed — другой бросок",
      road.step_roll(seed, "x", 7, 3) != road.step_roll(seed, "y", 7, 3))
check("бросок лежит в 0..1", all(0 <= road.step_roll(seed, client, 0, n) <= 1
                                 for n in range(1, 50)))
check("sha256(server_seed) = 64 hex",
      len(road.seed_hash(seed)) == 64 and road.seed_hash(seed) == road.seed_hash(seed))

# Частота выживания на большом числе независимых сидов должна совпасть с p.
for key in road.DIFFICULTY_IDS:
    hits = sum(1 for n in range(20000)
               if road.step_safe(f"seed{n}", "c", n, 1, key))
    expected = road.survival(key)
    check(f"{key}: доля выживших {hits / 20000:.3f} ≈ p {expected:.3f}",
          abs(hits / 20000 - expected) < 0.015)

print("\n— выплаты и лимиты —")
check("payout округляет вниз", road.payout(3, 1.57) == 4, road.payout(3, 1.57))
check("payout = ставка × множитель", road.payout(100, 2.5) == 250)
check("payout не больше потолка", road.payout(10_000_000, 3.0) == road.MAX_PAYOUT)
check("payout нулевой при нулевой ставке", road.payout(0, 5.0) == 0)
check("мин. ставка положительная", road.MIN_BET >= 1)
check("макс. ставка задана и больше минимума", road.MAX_BET > road.MIN_BET)
check("шагов не больше 20", road.MAX_STEPS <= 20)
check("зафиксированное число сложностей", road.DIFFICULTY_IDS ==
      ("easy", "medium", "heavy", "hardcore"))
check("первый шаг делается автоматически", road.AUTO_FIRST_STEP is True)

print("\n— проверка после раунда —")
payload = road.verify_payload(seed, client, 5, "medium", 2)
check("в раскрытии есть server_seed и его хеш",
      payload["server_seed"] == seed and payload["server_seed_hash"] == road.seed_hash(seed))
check("в раскрытии есть client_seed и nonce",
      payload["client_seed"] == client and payload["nonce"] == 5)
check("броски в раскрытии совпадают с расчётом",
      all(abs(item["roll"] - road.step_roll(seed, client, 5, item["step"])) < 1e-9
          for item in payload["rolls"]))
check("без сида броски не отдаются",
      road.verify_payload("", client, 5, "medium", 2)["rolls"] == [])

print("\n— витрина для клиента —")
table_payload = road.table_payload()
check("в витрине все сложности", [item["id"] for item in table_payload] ==
      list(road.DIFFICULTY_IDS))
check("у каждой сложности есть название и таблица",
      all(item["title"] and len(item["multipliers"]) == road.MAX_STEPS
          for item in table_payload))
check("у каждой сложности указан свой RTP",
      all(0.96 <= item["rtp"] <= 0.97 for item in table_payload))

print(f"\nИТОГО: {ok} ok, {fail} fail")
sys.exit(1 if fail else 0)
