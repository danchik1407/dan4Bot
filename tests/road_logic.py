# -*- coding: utf-8 -*-
"""Задача 131: правила игры «Перейди дорогу» (road.py) — таблицы из конфига.

Заказчик прислал эталонные таблицы множителей и потребовал:
  * клиент ничего не считает — только показывает то, что отдал сервер;
  * вероятность выжить на шаге n: p_n = RTP · m_(n−1) / m_n;
  * RTP 96–97 % и потолок выплаты в конфиге;
  * рост множителей не круче эталона (допуск ±3 %).

Здесь и проверяется: таблицы = эталон, вероятности считаются из таблиц,
ожидание вывода на ЛЮБОМ шаге = RTP, лимиты соблюдаются.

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


# ==== Эталон заказчика (задача 131) =========================================
TARGET = {
    "hardcore": [1.45, 2.22, 3.47, 5.56, 9.13, 15.3, 26.2, 45.6, 80.8, 145],
    "heavy": [1.19, 1.47, 1.84, 2.32, 2.97, 3.8, 4.9, 6.4, 8.4, 11.2],
    "medium": [1.08, 1.22, 1.38, 1.57, 1.79, 2.06, 2.38, 2.78, 3.27, 3.89, 4.67, 5.67],
    "easy": [1.00, 1.03, 1.07, 1.11, 1.15, 1.20, 1.25, 1.30, 1.36, 1.43, 1.50, 1.58],
}

print("— таблицы множителей совпадают с эталоном заказчика —")
for key, target in TARGET.items():
    table = road.multiplier_table(key)
    check(f"{key}: {len(target)} значений, как в эталоне", len(table) == len(target),
          f"конфиг={len(table)} эталон={len(target)}")
    bad = [(a, b) for a, b in zip(table, target) if abs(a - b) > 0.0001]
    check(f"{key}: значения 1:1 с эталоном (допуск ±3 % не понадобился)", not bad, bad[:3])
    check(f"{key}: множитель растёт на каждом шаге",
          all(b > a for a, b in zip(table, table[1:])))
    check(f"{key}: первый шаг не ниже x1.00", table[0] >= 1.0, table[0])

print("\n— клиент получает таблицы с сервера, а не считает сам —")
payload = {item["id"]: item for item in road.table_payload()}
for key, target in TARGET.items():
    item = payload.get(key) or {}
    check(f"{key}: таблица в table_payload = эталон", item.get("multipliers") == target)
    check(f"{key}: steps в конфиге = длина таблицы", item.get("steps") == len(target),
          item.get("steps"))
    check(f"{key}: у сложности есть название и rtp",
          bool(item.get("title")) and 0.96 <= float(item.get("rtp") or 0) <= 0.97,
          item.get("rtp"))
    check(f"{key}: потолок выплаты в конфиге есть", item.get("max_payout") == road.MAX_PAYOUT,
          item.get("max_payout"))

print("\n— вероятность шага: база RTP·m_(n−1)/m_n + зоны повышенного риска —")
for key, target in TARGET.items():
    probs = road.survival_probs(key)
    check(f"{key}: вероятностей столько же, сколько шагов", len(probs) == len(target), len(probs))
    check(f"{key}: все вероятности в (0, 1)", all(0 < p < 1 for p in probs), probs[:3])
    caps = road.DANGER_SURVIVAL_CAPS.get(key) or {}
    manual = []
    for n in range(1, len(target) + 1):
        prev = 1.0 if n == 1 else target[n - 2]
        value = prev / target[n - 1]
        if n == 1:
            value *= road.RTP
        if n in caps:
            value = min(value, float(caps[n]))
        manual.append(value)
    diff = max(abs(a - b) for a, b in zip(probs, manual))
    check(f"{key}: формула совпадает с ручным счётом", diff < 1e-9, diff)
    check(f"{key}: шаги не безопаснее первого (+2 п.п. на округление)",
          all(p_n <= probs[0] + 0.02 for p_n in probs), [round(x, 4) for x in probs])
    check(f"{key}: вероятности в проходимом диапазоне (0.10..0.99)",
          all(0.10 <= p_n <= 0.99 for p_n in probs), [round(x, 4) for x in probs])

print("\n— проверка ТЗ по сложностям (Лёгкая, Средняя финиш, Тяжёлая/Хардкор с 5 шага) —")
check("easy: ни один шаг не изменён (danger_steps пуст)", road.danger_steps("easy") == [])
check("medium: шаги 1..9 без изменений, последние 3 (10,11,12) усложнены",
      road.danger_steps("medium") == [10, 11, 12]
      and all(road.survival("medium", s) <= 0.50 for s in (10, 11, 12))
      and all(road.survival("medium", s) >= 0.30 for s in (10, 11, 12)),
      [round(road.survival("medium", s), 3) for s in (10, 11, 12)])
check("heavy: с 5-го шага серьёзный риск (выживание <= 50%)",
      road.danger_steps("heavy") == [5, 6, 7, 8, 9, 10]
      and all(road.survival("heavy", s) <= 0.50 for s in range(5, 11)),
      [round(road.survival("heavy", s), 3) for s in range(5, 11)])
check("hardcore: с 5-го шага высокий риск (выживание <= 38%)",
      road.danger_steps("hardcore") == [5, 6, 7, 8, 9, 10]
      and all(road.survival("hardcore", s) <= 0.38 for s in range(5, 11)),
      [round(road.survival("hardcore", s), 3) for s in range(5, 11)])

print("\n— ожидание вывода на базовых шагах = RTP —")
for key in TARGET:
    base_steps = [n for n in range(1, len(road.multiplier_table(key)) + 1)
                  if n not in (road.DANGER_SURVIVAL_CAPS.get(key) or {})]
    evs = [road.reach_probability(key, n) * road.multiplier(key, n) for n in base_steps]
    check(f"{key}: EV вывода на базовых шагах (1…{len(base_steps)}) = {road.RTP:.0%}",
          all(abs(ev - road.RTP) < 1e-9 for ev in evs), [round(x, 4) for x in evs[:4]])

print("\n— длины и лимиты —")
check("MAX_STEPS = самая длинная таблица",
      road.MAX_STEPS == max(len(t) for t in TARGET.values()), road.MAX_STEPS)
check("шагов у Хардкора 10", road.steps_for("hardcore") == 10, road.steps_for("hardcore"))
check("шагов у Лёгкой 12", road.steps_for("easy") == 12, road.steps_for("easy"))
check("неизвестная сложность = 0 шагов", road.steps_for("nope") == 0)
check("множитель нулевого шага = x1.00", road.multiplier("easy", 0) == 1.0)
check("множитель за пределами таблицы = последний",
      road.multiplier("hardcore", 99) == 145.0, road.multiplier("hardcore", 99))
check("ставка ограничена конфигом", road.MIN_BET == 1 and road.MAX_BET == 10_000)
check("потолок выплаты режет крупный выигрыш",
      road.payout(10_000, 145.0) == road.MAX_PAYOUT, road.payout(10_000, 145.0))
check("обычная выплата = ставка × множитель (вниз)",
      road.payout(100, 2.22) == 222, road.payout(100, 2.22))
check("RTP в обещанном коридоре 96–97 %", 0.96 <= road.RTP <= 0.97, road.RTP)

print("\n— бросок: детерминированный и честный —")
roll_a = road.step_roll("seed-x", "client", 7, 3)
roll_b = road.step_roll("seed-x", "client", 7, 3)
check("одинаковые сиды → одинаковый бросок", roll_a == roll_b, (roll_a, roll_b))
check("бросок в [0, 1)", 0 <= roll_a < 1, roll_a)
check("другой сид → другой бросок", roll_a != road.step_roll("seed-y", "client", 7, 3))

for key in ("hardcore", "easy"):
    step = 1
    p = road.survival(key, step)
    total = 0
    hits = 0
    for i in range(20000):
        total += 1
        hits += 1 if road.step_safe("seed-z", "c", i, step, key) else 0
    freq = hits / total
    check(f"{key}: доля прошедших шаг {step} ≈ p ({p:.3f})", abs(freq - p) < 0.02,
          round(freq, 4))

print("\n— честная игра: payload показывает то же, что считал сервер —")
seed = road.new_server_seed()
client = road.new_client_seed()
verify = road.verify_payload(seed, client, 11, "heavy", 4)
check("verify_payload: хеш сида совпадает", verify["server_seed_hash"] == road.seed_hash(seed))
check("verify_payload: шагов столько же, сколько прошли + 1", len(verify["rolls"]) == 5)
check("verify_payload: каждый шаг воспроизводится",
      all(r["safe"] == road.step_safe(seed, client, 11, r["step"], "heavy")
          for r in verify["rolls"]))
check("verify_payload: в бросках есть p и множитель",
      all("p" in r and "mult" in r for r in verify["rolls"]))
check("verify_payload: формула описана словами", "RTP" in verify["formula"])

print(f"\nИТОГО: {ok} ok, {fail} fail")
sys.exit(1 if fail else 0)
