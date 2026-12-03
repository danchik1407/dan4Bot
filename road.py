# -*- coding: utf-8 -*-
"""Задача 122: игра «Перейди дорогу» (Chicken Road) — серверная логика.

Здесь ТОЛЬКО правила: сложности, таблица множителей, provably fair бросок и
расчёт выплаты. Ни FastAPI, ни aiogram, ни базы — поэтому модуль можно звать из
api.py, из бота, из тестов и из симуляции RTP
(`python3 tests/road_rtp_sim.py`).

Почему отдельный файл: правила должны быть одинаковыми для витрины, для
начисления и для проверки честности. Если бы таблица жила в api.py, тесты и
симуляция тянули бы за собой FastAPI.

Модель:

* у сложности одна вероятность выживания на шаге `p`;
* множитель после n шагов `mult(n) = RTP / p^n`, вниз до сотых;
* значит EV любой стратегии вывода = RTP = 96% (это и подтверждает симуляция);
* исход шага — HMAC-SHA256(server_seed, "client_seed:nonce:step"), берём
  64 бита и сравниваем с p — игроку нечего подкрутить, а после раунда
  server_seed раскрывается и всё проверяется вручную.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import secrets

# Обещание игроку: сколько из поставленного возвращается в среднем.
# Это ЦЕЛЬ: у лёгкой сложности она чуть выше (96.74%), иначе первый же шаг
# давал бы не x1.00, а x0.99 — мелочь, но игрок такое замечает.
RTP = 0.96

# Максимум шагов в раунде и потолок выплаты — тоже правило игры, а не UI.
MAX_STEPS = 20
MAX_PAYOUT = 1_000_000

MIN_BET = 1
MAX_BET = 10_000

# Названия в UI приходят отсюда, чтобы клиент и сервер не разъезжались.
# p — вероятность пройти шаг, rtp — сколько возвращает сложность. Множитель
# первого шага = rtp / p: 1.01 / 1.12 / 1.33 / 1.74.
DIFFICULTIES = {
    "easy": {"title": "Лёгкая", "p": 0.95, "rtp": 0.96},
    # Задача 123: заказчик сказал «сливать на высоких сложностях должно часто» —
    # риск подняли. Раньше на «Хардкоре» выживало 66% шагов, теперь 55%, на
    # «Тяжёлой» 72% вместо 81%. Множители пересчитываются сами (RTP/p^n), так
    # что высокий риск сразу становится дороже.
    "medium": {"title": "Средняя", "p": 0.85, "rtp": 0.96},
    "heavy": {"title": "Тяжёлая", "p": 0.72, "rtp": 0.96},
    "hardcore": {"title": "Хардкор", "p": 0.55, "rtp": 0.96},
}
DIFFICULTY_IDS = tuple(DIFFICULTIES)

# Первый шаг делается сразу за старт (заказчик: «герой уже стоит на первой
# полосе»). Переключатель — чтобы можно было вернуть «сначала старт, потом шаг».
AUTO_FIRST_STEP = True


def difficulty_or_none(key):
    return DIFFICULTIES.get(str(key or "").strip().lower())


def survival(difficulty: str) -> float:
    return float(DIFFICULTIES[difficulty]["p"])


def difficulty_rtp(difficulty: str) -> float:
    return float(DIFFICULTIES[difficulty]["rtp"])


def multiplier(difficulty: str, steps: int) -> float:
    """Множитель после `steps` безопасных шагов (0 шагов = x1.00)."""
    steps = max(0, min(int(steps or 0), MAX_STEPS))
    if steps == 0:
        return 1.0
    raw = difficulty_rtp(difficulty) / (survival(difficulty) ** steps)
    # Вниз до сотых: обещать «x1.079» и платить 1.07 нельзя. Эпсилон — от
    # двоичной погрешности (0.96/0.888889 даёт 1.0799999… вместо ровных 1.08).
    return math.floor(raw * 100 + 1e-6) / 100


def multiplier_table(difficulty: str) -> list[float]:
    """Полная таблица для витрины: шаг 1..MAX_STEPS."""
    return [multiplier(difficulty, n) for n in range(1, MAX_STEPS + 1)]


def table_payload() -> list[dict]:
    """Конфиг для клиента: сложности и их таблицы (клиент ничего не считает)."""
    return [
        {"id": key, "title": cfg["title"], "steps": MAX_STEPS,
         "rtp": cfg["rtp"], "multipliers": multiplier_table(key)}
        for key, cfg in DIFFICULTIES.items()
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


def step_safe(server_seed: str, client_seed: str, nonce, step: int, difficulty: str) -> bool:
    return step_roll(server_seed, client_seed, nonce, step) < survival(difficulty)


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
        "rolls": [
            {"step": n, "roll": round(step_roll(server_seed, client_seed, nonce, n), 10),
             "safe": step_safe(server_seed, client_seed, nonce, n, difficulty)}
            for n in range(1, int(step or 0) + 2)
        ] if server_seed else [],
        "formula": "HMAC_SHA256(server_seed, \"client_seed:nonce:step\")[:8] / 2^64 < p",
    }
