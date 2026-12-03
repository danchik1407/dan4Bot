# -*- coding: utf-8 -*-
"""Задача 122: симуляция RTP игры «Перейди дорогу».

Проверяем не «на бумаге», а на настоящем алгоритме (road.step_roll):
для каждой сложности крутим раунды и считаем, сколько вернулось игроку при
разных стратегиях вывода — «забрать после 1/2/3/5/8 шагов» и «идти до конца».

Запуск:
    python3 tests/road_rtp_sim.py              # 1 000 000 раундов на сложность
    python3 tests/road_rtp_sim.py --rounds 50000   # быстрый прогон

Ожидание: RTP ≈ 96% для любой стратегии (это и есть смысл формулы
mult(n) = RTP / p^n). Небольшой разброс — статистика, а не баг.
"""
import argparse
import pathlib
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import road  # noqa: E402

DEPTHS = (1, 2, 3, 5, 8)
MAX_DEPTH = max(DEPTHS)   # глубже 8 шагов выборка 1M почти не заходит


def simulate(difficulty: str, rounds: int, seed: str) -> dict:
    """Один проход: для каждого раунда запоминаем, на каком шаге герой погиб."""
    bet = 100
    p = road.survival(difficulty)
    strategies = {d: {"stake": 0, "win": 0, "wins": 0} for d in DEPTHS}
    died_first = 0
    max_reached = 0
    t0 = time.time()
    for n in range(rounds):
        rolls = []
        survived_upto = 0
        for step in range(1, MAX_DEPTH + 1):
            roll = road.step_roll(seed, "client", n, step)
            if roll >= p:
                break
            rolls.append(roll)
            survived_upto = step
        else:
            survived_upto = MAX_DEPTH
        if survived_upto == 0:
            died_first += 1
        max_reached = max(max_reached, survived_upto)

        for depth in DEPTHS:
            if survived_upto >= depth:
                strategies[depth]["win"] += road.payout(
                    bet, road.multiplier(difficulty, depth))
                strategies[depth]["wins"] += 1
            strategies[depth]["stake"] += bet


    for depth in DEPTHS:
        st = strategies[depth]
        st["mult"] = road.multiplier(difficulty, depth)
        st["rtp"] = (st["win"] / st["stake"]) if st["stake"] else 0.0
        st["hit"] = st["wins"] / rounds
    return {
        "difficulty": difficulty,
        "title": road.DIFFICULTIES[difficulty]["title"],
        "p": p,
        "rounds": rounds,
        "died_first": died_first / rounds,
        "strategies": strategies,
        "seconds": time.time() - t0,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=1_000_000)
    parser.add_argument("--seed", default="road-rtp-sim")
    args = parser.parse_args()

    print(f"Симуляция «Перейди дорогу»: {args.rounds:,} раундов на каждую сложность")
    print(f"Конфиг: целевой RTP={road.RTP:.0%}, макс. шагов={road.MAX_STEPS}, "
          f"макс. выплата={road.MAX_PAYOUT:,}")
    worst = 0.0
    for difficulty in road.DIFFICULTY_IDS:
        res = simulate(difficulty, args.rounds, args.seed)
        print(f"\n{res['title']} ({difficulty}): выживаемость {res['p']:.4f}, "
              f"погиб на 1-м шаге {res['died_first']:.1%}, "
              f"таблица {road.multiplier_table(difficulty)[:6]} …")
        print("  стратегия   множитель   доля выигравших   RTP")
        for depth in DEPTHS:
            st = res["strategies"][depth]
            print(f"  {depth:>2} шаг(ов)      x{st['mult']:<9.2f} {st['hit']:>10.2%}       "
                  f"{st['rtp']:>7.2%}")
        print(f"  (максимум {road.MAX_STEPS} шагов — x{road.multiplier(difficulty, road.MAX_STEPS):.2f}, "
              f"вероятность дойти {road.survival(difficulty) ** road.MAX_STEPS:.2%})")
        # «20 шагов» в проверку не берём: на миллионе раундов это единицы
        # попаданий, и RTP там шумит сильнее самой игры.
        target = road.difficulty_rtp(difficulty)
        for depth in DEPTHS:
            # Задача 123: на высоких сложностях глубокая стратегия доходит до
            # вывода реже 2% раундов — там шумит выборка, а не игра. Такие
            # стратегии печатаем, но в проверку RTP не берём.
            if road.survival(difficulty) ** depth < 0.02:
                print(f"  ({depth} шагов: доходят {road.survival(difficulty) ** depth:.2%} —"
                      " пропуск, мало данных)")
                continue
            worst = max(worst, abs(res["strategies"][depth]["rtp"] - target))
    print(f"\nМаксимальное отклонение RTP от цели: {worst:.2%}")
    # Статистический допуск: на 1M раундов отклонение в 1% — это шум, в 0.4% — норма.
    ok = worst < 0.02
    print("ИТОГ:", "RTP сходится к цели" if ok else "RTP УШЁЛ ОТ ЦЕЛИ")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
