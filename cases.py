"""Кейсы (задача 127): платный кейс AG за 1500 коинов.

Заказчик дал список призов с шансами, и сумма этих шансов больше 100 %
(0.5 + 5 + 20 + 50 + 90 + 15 + 80 + 85 + 50 = 395.5). Значит это НЕ один
взвешенный выбор: КАЖДЫЙ приз разыгрывается отдельным броском, поэтому за одно
открытие может выпасть сразу капсула и коины (или ничего — если не выпало ни
одной капсулы и монеты выпали «0»). Так шансы остаются ровно такими, как в
задании, и их можно показать игроку как есть.

Модуль без FastAPI и без aiogram — его читают api.py и тесты, а таблицу призов
клиент получает с сервера (витрина не может разойтись с игрой).
"""
from __future__ import annotations

import secrets
from typing import Callable, Optional

CASE_ID = "ag_case"
CASE_TITLE = "Кейс AG"
CASE_SUBTITLE = "AG CASE · 1500 коинов за открытие"
CASE_PRICE = 1500

# chance — процент из задания заказчика. Порядок = порядок в витрине.
CASE_ROLLS = (
    {"kind": "capsule", "item_id": "galactic", "chance": 0.5},
    {"kind": "capsule", "item_id": "diamond", "chance": 5},
    {"kind": "capsule", "item_id": "ruby", "chance": 20},
    {"kind": "capsule", "item_id": "uniq_capsule", "chance": 50},
    {"kind": "capsule", "item_id": "capsule", "chance": 90},
    {"kind": "coins", "amount": 800, "chance": 15},
    {"kind": "coins", "amount": 100, "chance": 80},
    {"kind": "coins", "amount": 50, "chance": 85},
    {"kind": "coins", "amount": 0, "chance": 50},
)

# Проценты храним как целые десятые доли (0.5 % → 5 из 1000), чтобы бросок был
# на целых числах: secrets.randbelow(1000) < 5.
_CHANCE_SCALE = 10
_FULL = 100 * _CHANCE_SCALE


def _item_title(item_id: str) -> str:
    try:
        import shop_catalog
        item = shop_catalog.SHOP_ITEMS.get(item_id) or {}
        return str(item.get("name") or item_id)
    except Exception:  # noqa: BLE001 — без каталога всё равно отдадим id
        return item_id


def _item_price(item_id: str) -> float:
    try:
        import shop_catalog
        return float((shop_catalog.SHOP_ITEMS.get(item_id) or {}).get("price") or 0)
    except Exception:  # noqa: BLE001
        return 0.0


def _emoji(item_id: str) -> str:
    try:
        import shop_catalog
        return str((shop_catalog.SHOP_ITEMS.get(item_id) or {}).get("emoji") or "💊")
    except Exception:  # noqa: BLE001
        return "💊"


def _hit(percent: float, rng: Optional[Callable[[int], int]]) -> bool:
    """Один независимый бросок: выпал ли приз с шансом `percent` процентов."""
    edge = int(round(float(percent) * _CHANCE_SCALE))
    if edge <= 0:
        return False
    if edge >= _FULL:
        return True
    draw = rng(_FULL) if rng else secrets.randbelow(_FULL)
    return draw < edge


def roll_bundle(rng: Optional[Callable[[int], int]] = None) -> list[dict]:
    """Все независимые броски одного открытия.

    `rng(n)` — источник случайности (по умолчанию криптографический), чтобы
    тесты могли подставить детерминированную последовательность.
    """
    return [dict(roll) for roll in CASE_ROLLS if _hit(roll["chance"], rng)]


def reward_payload(reward: dict) -> dict:
    """Приз для клиента: без лишних полей, но с названием и эмодзи."""
    if reward["kind"] == "coins":
        amount = int(reward.get("amount") or 0)
        return {
            "kind": "coins",
            "amount": amount,
            "title": f"{amount} коинов",
            "emoji": "🪙",
            "chance": float(reward["chance"]),
        }
    item_id = str(reward.get("item_id") or "")
    return {
        "kind": "capsule",
        "item_id": item_id,
        "amount": 1,
        "title": _item_title(item_id),
        "emoji": _emoji(item_id),
        "chance": float(reward["chance"]),
    }


def table_payload() -> dict:
    """Витрина кейса: цена и все призы с шансами (клиент ничего не считает)."""
    return {
        "id": CASE_ID,
        "title": CASE_TITLE,
        "subtitle": CASE_SUBTITLE,
        "price": CASE_PRICE,
        "independent": True,   # «каждый приз разыгрывается отдельно»
        "rewards": [reward_payload(item) for item in CASE_ROLLS],
    }


def payout(bundle: list[dict]) -> dict:
    """Сводим выигрыш в то, что реально начислить: коины + список капсул."""
    coins = 0
    items: list[str] = []
    for reward in bundle:
        if reward["kind"] == "coins":
            coins += int(reward.get("amount") or 0)
        else:
            items.append(str(reward.get("item_id") or ""))
    return {"coins": coins, "items": [item for item in items if item]}


def expected_value() -> float:
    """Средняя выплата за открытие — для тестов и для отчёта заказчику."""
    value = 0.0
    for reward in CASE_ROLLS:
        share = float(reward["chance"]) / 100.0
        if reward["kind"] == "coins":
            value += share * float(reward.get("amount") or 0)
        else:
            value += share * _item_price(str(reward.get("item_id") or ""))
    return round(value, 2)


def rtp() -> float:
    """Доля возврата: средняя выплата / цена кейса (в процентах)."""
    return round(expected_value() / CASE_PRICE * 100, 2) if CASE_PRICE else 0.0
