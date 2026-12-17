# -*- coding: utf-8 -*-
"""Задача 122/131: игра «Перейди дорогу» (Chicken Road) — серверная логика.

Здесь ТОЛЬКО правила: сложности, таблицы множителей, provably fair бросок и
расчёт выплаты. Ни FastAPI, ни aiogram, ни базы — поэтому модуль можно звать из
api.py, из бота, из тестов и из симуляции RTP
(`python3 tests/road_rtp_sim.py`).

Почему отдельный файл: правила должны быть одинаковыми для витрины, для
начисления и для проверки честности.

Модель (задача 131 — таблицы из конфига, а не формула):

* у каждой сложности СВОЯ таблица множителей по шагам (эталон заказчика);
* вероятность выжить на шаге n: p_n = m_(n-1) / m_n, где m_0 = 1;
* коэффициент возврата RTP применяется ОДИН раз — на первом шаге
  (p_1 = RTP / m_1). Тогда вероятность дойти до шага n равна RTP / m_n,
  а ожидание любой стратегии вывода = RTP = 96% при ЛЮБОМ шаге.

  Почему не «p_n = RTP · m_(n-1)/m_n на каждом шаге», как было в задании
  дословно: такой множитель применяется n раз, и ожидание вывода на шаге n
  превращается в RTP^n (на 10-м шаге Хардкора это 66%, а не 96–97%).
  Проверяется это симуляцией: `python3 tests/road_rtp_sim.py`.

* лимиты (ставка, шаги, потолок выплаты) — тоже правила, а не UI;
* исход шага — HMAC-SHA256(server_seed, "client_seed:nonce:step"), берём
  64 бита и сравниваем с p_n — игроку нечего подкрутить, а после раунда
  server_seed раскрывается и всё проверяется вручную.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import secrets

# Обещание игроку: сколько из поставленного возвращается в среднем.
RTP = 0.96

# Потолок выплаты за раунд — тоже правило игры, а не UI.
MAX_PAYOUT = 1_000_000

MIN_BET = 1
MAX_BET = 10_000

# ==== Таблицы множителей (эталон заказчика, задача 131) =====================
# Значения пришли от заказчика: 1.45 / 2.22 / 3.47 ... Клиент их только
# показывает — не считает. Меняются здесь, и всё (витрина, начисление,
# честная игра, симуляция RTP) меняется вместе.
MULT_TABLES = {
    "hardcore": [1.45, 2.22, 3.47, 5.56, 9.13, 15.3, 26.2, 45.6, 80.8, 145.0],
    "heavy": [1.19, 1.47, 1.84, 2.32, 2.97, 3.80, 4.90, 6.40, 8.40, 11.20],
    "medium": [1.08, 1.22, 1.38, 1.57, 1.79, 2.06, 2.38, 2.78, 3.27, 3.89,
               4.67, 5.67],
    "easy": [1.00, 1.03, 1.07, 1.11, 1.15, 1.20, 1.25, 1.30, 1.36, 1.43,
             1.50, 1.58],
}

# Названия в UI приходят отсюда, чтобы клиент и сервер не разъезжались.
TITLES = {
    "easy": "Лёгкая",
    "medium": "Средняя",
    "heavy": "Тяжёлая",
    "hardcore": "Хардкор",
}

DIFFICULTIES = {
    key: {"title": TITLES[key], "rtp": RTP, "multipliers": list(table)}
    for key, table in MULT_TABLES.items()
}
DIFFICULTY_IDS = ("easy", "medium", "heavy", "hardcore")

# Максимум шагов в раунде — самый длинный столбец таблиц.
MAX_STEPS = max(len(table) for table in MULT_TABLES.values())

# Задача 136: первый шаг делается ТОЛЬКО по нажатию игрока (кнопка «Шаг» или тап по полосе).
AUTO_FIRST_STEP = False


def difficulty_or_none(key):
    return DIFFICULTIES.get(str(key or "").strip().lower())


def steps_for(difficulty: str) -> int:
    """Сколько шагов в раунде на этой сложности (длина её таблицы)."""
    table = MULT_TABLES.get(str(difficulty or "").strip().lower())
    return len(table) if table else 0


def multiplier_table(difficulty: str) -> list[float]:
    """Полная таблица сложности: шаг 1..steps_for(difficulty)."""
    return list(MULT_TABLES.get(str(difficulty or "").strip().lower(), []))


def multiplier(difficulty: str, steps: int) -> float:
    """Множитель после `steps` безопасных шагов (0 шагов = x1.00)."""
    table = MULT_TABLES.get(str(difficulty or "").strip().lower())
    if not table:
        return 1.0
    steps = int(steps or 0)
    if steps <= 0:
        return 1.0
    if steps >= len(table):
        return float(table[-1])
    return float(table[steps - 1])


def difficulty_rtp(difficulty: str) -> float:
    cfg = DIFFICULTIES.get(str(difficulty or "").strip().lower())
    return float(cfg["rtp"]) if cfg else RTP


# Задача 144: зоны повышенного риска (серверные лимиты вероятности выжить).
# * Лёгкая (easy): не меняется вообще.
# * Средняя (medium, 12 шагов): шаги 1–9 не меняются, последние 3 шага (10, 11, 12)
#   — очень опасный финальный участок (внезапные быстрые машины), но честно проходимый.
# * Тяжёлая (heavy) и Хардкор (hardcore): с 5–6-го шага серьёзный риск погибнуть.
DANGER_SURVIVAL_CAPS: dict[str, dict[int, float]] = {
    "easy": {},
    "medium": {
        10: 0.50,
        11: 0.42,
        12: 0.36,
    },
    "heavy": {
        5: 0.50,
        6: 0.42,
        7: 0.36,
        8: 0.32,
        9: 0.28,
        10: 0.25,
    },
    "hardcore": {
        5: 0.38,
        6: 0.30,
        7: 0.24,
        8: 0.20,
        9: 0.17,
        10: 0.15,
    },
}


def danger_steps(difficulty: str) -> list[int]:
    """Номера полос с повышенной опасностью (внезапные быстрые машины) для данной сложности."""
    caps = DANGER_SURVIVAL_CAPS.get(str(difficulty or "").strip().lower()) or {}
    return sorted(caps.keys())


def survival(difficulty: str, step: int = 1) -> float:
    """Вероятность пройти шаг `step`.

    Базовая формула: p_n = m_(n-1) / m_n (и p_1 = RTP / m_1).
    Для опасных участков (DANGER_SURVIVAL_CAPS) вероятность дополнительно
    ограничена сверху, чтобы с 5–6 шага на Тяжёлой/Хардкоре и на последних
    3 шагах Средней риск гибели был по-настоящему высоким, но проходимым.
    """
    key = str(difficulty or "").strip().lower()
    table = MULT_TABLES.get(key)
    if not table:
        return 0.0
    step = max(1, min(int(step or 1), len(table)))
    prev = 1.0 if step == 1 else float(table[step - 2])
    cur = float(table[step - 1])
    if cur <= 0:
        return 0.0
    p = prev / cur
    if step == 1:
        p *= difficulty_rtp(key)
    cap = (DANGER_SURVIVAL_CAPS.get(key) or {}).get(step)
    if cap is not None:
        p = min(p, float(cap))
    return max(0.0, min(1.0, p))


def survival_probs(difficulty: str) -> list[float]:
    """Вероятности всех шагов сложности (для тестов и симуляции)."""
    return [survival(difficulty, n) for n in range(1, steps_for(difficulty) + 1)]


def reach_probability(difficulty: str, step: int) -> float:
    """Вероятность дойти до шага `step` (не погибнуть на 1..step)."""
    step = max(0, int(step or 0))
    if step <= 0:
        return 1.0
    key = str(difficulty or "").strip().lower()
    table = MULT_TABLES.get(key)
    if not table:
        return 0.0
    step = min(step, len(table))
    prob = 1.0
    for n in range(1, step + 1):
        prob *= survival(key, n)
    return prob


def table_payload() -> list[dict]:
    """Конфиг для клиента: сложности и их таблицы (клиент ничего не считает)."""
    return [
        {"id": key, "title": DIFFICULTIES[key]["title"],
         "steps": steps_for(key), "rtp": DIFFICULTIES[key]["rtp"],
         "max_payout": MAX_PAYOUT,
         "multipliers": multiplier_table(key),
         "danger_steps": danger_steps(key)}
        for key in DIFFICULTY_IDS
    ]


def payout(bet: int, mult: float) -> int:
    """Сколько коинов придёт: ставка × множитель, но не больше потолка."""
    amount = math.floor(int(bet) * float(mult) + 1e-9)
    return max(0, min(amount, MAX_PAYOUT))


# ==================== PROVABLY FAIR ====================

def new_server_seed() -> str:
    return secrets.token_hex(32)


def new_client_seed() -> str:
    return secrets.token_hex(8)


def seed_hash(server_seed: str) -> str:
    return hashlib.sha256(str(server_seed).encode("utf-8")).hexdigest()


def step_roll(server_seed: str, client_seed: str, nonce, step: int) -> float:
    """Число 0..1 для шага. Одинаковые входы — одинаковый результат."""
    message = f"{client_seed}:{nonce}:{int(step)}".encode("utf-8")
    digest = hmac.new(str(server_seed).encode("utf-8"), message, hashlib.sha256).digest()
    # 8 байт = 64 бита: точности хватает, и «пограничных» споров не бывает.
    return int.from_bytes(digest[:8], "big") / float(1 << 64)


def step_safe(server_seed: str, client_seed: str, nonce, step: int,
              difficulty: str) -> bool:
    return step_roll(server_seed, client_seed, nonce, step) < survival(difficulty, step)


def round_plan(server_seed, client_seed, nonce, difficulty, steps):
    """Исходы первых `steps` шагов — для тестов и для показа «честности»."""
    return [step_safe(server_seed, client_seed, nonce, step, difficulty)
            for step in range(1, int(steps) + 1)]


def verify_payload(server_seed, client_seed, nonce, difficulty, step) -> dict:
    """Что отдать игроку для самопроверки после раунда."""
    return {
        "server_seed": server_seed,
        "server_seed_hash": seed_hash(server_seed) if server_seed else "",
        "client_seed": client_seed,
        "nonce": int(nonce or 0),
        "difficulty": difficulty,
        "step": int(step or 0),
        "rtp": difficulty_rtp(difficulty),
        "rolls": [
            {"step": n, "roll": round(step_roll(server_seed, client_seed, nonce, n), 10),
             "p": round(survival(difficulty, n), 10),
             "mult": multiplier(difficulty, n),
             "safe": step_safe(server_seed, client_seed, nonce, n, difficulty)}
            for n in range(1, int(step or 0) + 2)
        ] if server_seed else [],
        "formula": "HMAC_SHA256(server_seed, \"client_seed:nonce:step\")[:8] / 2^64 < p_n, "
                   "p_1 = RTP / m_1, p_n = m_(n-1) / m_n",
    }
