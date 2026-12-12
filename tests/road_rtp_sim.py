# -*- coding: utf-8 -*-
"""Задача 131: симуляция RTP игры «Перейди дорогу» на настоящем алгоритме.

Крутим раунды тем же броском, что и прод (road.step_roll + вероятности из
таблиц конфига), и считаем, сколько денег вернулось игроку при разных
стратегиях вывода: «забрать после 1/2/3/5/8 шагов» и «идти до конца таблицы».

Запуск:
    python3 tests/road_rtp_sim.py                   # 1 000 000 раундов на сложность
    python3 tests/road_rtp_sim.py --rounds 100000   # быстрый прогон

Ожидание: RTP ≈ 96–97 % при ЛЮБОМ шаге вывода. Это следует из формулы
p_1 = RTP / m_1, p_n = m_(n−1) / m_n: вероятность дойти до шага n равна
RTP / m_n, значит EV = (RTP / m_n) · m_n = RTP.
"""
import argparse
import math
import pathlib
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import road  # noqa: E402

DEPTHS = (1, 2, 3, 5, 8)
# Доля подписавшихся на вывод должна быть достаточной, иначе шумит выборка,
# а не игра: стратегии с попаданием реже 2 % печатаем, но в проверку не берём.
MIN_HIT = 0.02


def tolerance(mult: float, rounds: int) -> float:
    """Сколько может «шуметь» RTP на такой стратегии — статистика, не баг.

    Дисперсия одного раунда у стратегии «вывести на шаге d» = RTP·m − (RTP)²,
    потому что выигрыш m·bet выпадает с вероятностью RTP/m. Значит
    SE(RTP) = sqrt(RTP·m) / sqrt(rounds). Берём три сигмы и пол — 0.6 п.п.
    """
    se = math.sqrt(road.RTP * float(mult)) / math.sqrt(max(1, rounds))
    return max(0.006, 3.0 * se)


def simulate(difficulty: str, rounds: int, seed: str, bet: int = 100) -> dict:
    probs = road.survival_probs(difficulty)
    steps = len(probs)
    depths = list(DEPTHS) + [steps]
    strategies = {d: {"stake": 0, "win": 0, "wins": 0} for d in depths}
    died = [0] * (steps + 1)     # died[n] — погиб на шаге n
    t0 = time.time()

    for n in range(rounds):
        reached = 0
        for step in range(1, steps + 1):
            roll = road.step_roll(seed, "client", n, step)
            if roll >= probs[step - 1]:
                died[step] += 1
                break
            reached = step
        for depth in depths:
            strategies[depth]["stake"] += bet
            if reached >= depth:
                strategies[depth]["win"] += road.payout(bet, road.multiplier(difficulty, depth))
                strategies[depth]["wins"] += 1

    for depth in depths:
        st = strategies[depth]
        st["mult"] = road.multiplier(difficulty, depth)
        st["rtp"] = (st["win"] / st["stake"]) if st["stake"] else 0.0
        st["hit"] = st["wins"] / rounds
    return {
        "difficulty": difficulty,
        "title": road.DIFFICULTIES[difficulty]["title"],
        "steps": steps,
        "rounds": rounds,
        "bet": bet,
        "died_first": died[1] / rounds,
        "strategies": strategies,
        "depths": depths,
        "seconds": time.time() - t0,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=1_000_000)
    parser.add_argument("--seed", default="road-rtp-sim")
    parser.add_argument("--bet", type=int, default=100)
    args = parser.parse_args()

    print(f"Симуляция «Перейди дорогу»: {args.rounds:,} раундов на каждую сложность,"
          f" ставка {args.bet}")
    print(f"Конфиг: RTP={road.RTP:.0%}, макс. шагов={road.MAX_STEPS},"
          f" потолок выплаты={road.MAX_PAYOUT:,}")

    worst = 0.0
    failed = []
    for difficulty in road.DIFFICULTY_IDS:
        res = simulate(difficulty, args.rounds, args.seed, args.bet)
        print(f"\n{res['title']} ({difficulty}): таблица {road.multiplier_table(difficulty)}")
        print(f"  погиб на 1-м шаге: {res['died_first']:.1%}; шагов в раунде: {res['steps']}")
        print("  стратегия          множитель   дошли      RTP")
        for depth in res["depths"]:
            st = res["strategies"][depth]
            name = f"{depth} шаг(ов)" if depth < res["steps"] else "до конца"
            print(f"  {name:<18} x{st['mult']:<9.2f} {st['hit']:>7.2%}  {st['rtp']:>7.2%}")
            if st["hit"] < MIN_HIT:
                print(f"     (доходят {st['hit']:.2%} — пропуск проверки, мало данных)")
                continue
            delta = abs(st["rtp"] - road.RTP)
            worst = max(worst, delta)
            tol = tolerance(st["mult"], args.rounds)
            print(f"     допуск на шум: ±{tol:.2%}")
            if delta > tol:
                failed.append((difficulty, depth, round(st["rtp"], 4), round(tol, 4)))
        print(f"  ({res['seconds']:.1f} с)")

    print(f"\nМаксимальное отклонение RTP от 96 %: {worst:.2%}")
    if failed:
        print("ИТОГ: RTP ВЫШЕЛ ЗА ПРЕДЕЛЫ СТАТИСТИЧЕСКОГО ДОПУСКА:", failed[:6])
        return 1
    print("ИТОГ: RTP = 96 % на всех стратегиях и сложностях (в пределах шума выборки)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
