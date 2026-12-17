"""Кейсы (задача 127): платный кейс AG за 1500 коинов.

Заказчик дал список призов с шансами, и сумма этих шансов больше 100 %
(0.5 + 5 + 20 + 50 + 90 + 15 + 80 + 85 + 50 = 395.5). Раньше из этого сделали
независимые броски — за одно открытие могло выпасть сразу несколько призов.

Задача 130: заказчик потребовал «выпадает ТОЛЬКО ОДИН предмет, а не 10, 50 и
80». Поэтому теперь ОДИН взвешенный выбор: веса — ровно те проценты, что дал
заказчик, и они ужимаются пропорционально (сумма 395.5 → 100 %), чтобы
соотношение редкости осталось точно его: галактическая по-прежнему в 180 раз
реже обычной капсулы, монеты — частые, «пусто» — такое же частое, как
уникальная капсула. Итоговые вероятности считает `probabilities()` — их видно в
отчёте, а игроку они НЕ показываются (задача 130: «зачем людям знать проценты,
это наша информация»).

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
# Обновление: добавлены 100 000 коинов (0.1%) и 50 000 коинов (0.5%),
# галактическая капсула поднята с 0.5% до 1%.
CASE_ROLLS = (
    {"kind": "coins", "amount": 100000, "chance": 0.1},
    {"kind": "coins", "amount": 50000, "chance": 0.5},
    {"kind": "capsule", "item_id": "galactic", "chance": 1},
    {"kind": "capsule", "item_id": "diamond", "chance": 5},
    {"kind": "capsule", "item_id": "ruby", "chance": 20},
    {"kind": "capsule", "item_id": "uniq_capsule", "chance": 50},
    {"kind": "capsule", "item_id": "capsule", "chance": 90},
    {"kind": "coins", "amount": 800, "chance": 15},
    {"kind": "coins", "amount": 100, "chance": 80},
    {"kind": "coins", "amount": 50, "chance": 85},
    {"kind": "coins", "amount": 0, "chance": 50},
)

# Проценты храним как целые десятые доли (0.1 % → 1 из 1000), чтобы бросок был
# на целых числах: secrets.randbelow(total).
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


# «Пусто»: игрок получает 0 коинов. Раньше это был отдельный бросок с шансом
# 50 %, теперь — остаток после всех призов (задача 130: один приз за открытие).
EMPTY_PRIZE = {"kind": "coins", "amount": 0, "chance": 0.0}


def _is_empty(prize: dict) -> bool:
    return prize["kind"] == "coins" and int(prize.get("amount") or 0) == 0


def _hit(percent: float, rng: Optional[Callable[[int], int]]) -> bool:
    """Один независимый бросок: выпал ли приз с шансом `percent` процентов."""
    edge = int(round(float(percent) * _CHANCE_SCALE))
    if edge <= 0:
        return False
    if edge >= _FULL:
        return True
    draw = rng(_FULL) if rng else secrets.randbelow(_FULL)
    return draw < edge


def _weights() -> list[tuple[dict, int]]:
    """Целочисленные веса призов (в десятых долях процента)."""
    return [(dict(prize), int(round(float(prize["chance"]) * _CHANCE_SCALE)))
            for prize in CASE_ROLLS]


def roll_prize(rng: Optional[Callable[[int], int]] = None) -> dict:
    """ОДИН приз за открытие (задача 130): один взвешенный выбор.

    Веса — проценты заказчика как есть, поэтому редкое остаётся редким, а
    частое частым. `rng(n)` — источник случайности (по умолчанию
    криптографический), чтобы тесты могли подставить свой.
    """
    table = [(prize, weight) for prize, weight in _weights() if weight > 0]
    if not table:
        return dict(EMPTY_PRIZE)
    total = sum(weight for _, weight in table)
    draw = rng(total) if rng else secrets.randbelow(total)
    edge = 0
    for prize, weight in table:
        edge += weight
        if draw < edge:
            return dict(prize)
    return dict(table[-1][0])


def roll_bundle(rng: Optional[Callable[[int], int]] = None) -> list[dict]:
    """Призы одного открытия — всегда ровно один (список ради совместимости)."""
    return [roll_prize(rng)]


def probabilities() -> list[tuple[dict, float]]:
    """Итоговая вероятность каждого приза (доли, не проценты).

    Веса = проценты заказчика, нормированные на их сумму (395.5). Сумма всех
    долей = 1, поэтому `roll_prize` всегда отдаёт ровно один приз.
    """
    table = _weights()
    total = sum(weight for _, weight in table) or 1
    return [(prize, weight / total) for prize, weight in table]


def _prize_value(prize: dict) -> float:
    if prize["kind"] == "coins":
        return float(prize.get("amount") or 0)
    return _item_price(str(prize.get("item_id") or ""))


def reward_payload(reward: dict) -> dict:
    """Приз для клиента: без лишних полей, но с названием и эмодзи."""
    if reward["kind"] == "coins":
        amount = int(reward.get("amount") or 0)
        return {
            "kind": "coins",
            "amount": amount,
            "title": f"{amount} коинов",
            "emoji": "🪙",
        }
    item_id = str(reward.get("item_id") or "")
    return {
        "kind": "capsule",
        "item_id": item_id,
        "amount": 1,
        "title": _item_title(item_id),
        "emoji": _emoji(item_id),
    }


def table_payload() -> dict:
    """Витрина кейса: цена и призы. БЕЗ процентов (задача 130).

    Заказчик: «проценты людям не обязательно знать, это наша информация».
    Поэтому шансы остаются только здесь, на сервере, и в отчёте/тестах.
    """
    rewards = [reward_payload(item) for item in CASE_ROLLS if not _is_empty(item)]
    rewards.append(reward_payload(EMPTY_PRIZE))
    return {
        "id": CASE_ID,
        "title": CASE_TITLE,
        "subtitle": CASE_SUBTITLE,
        "price": CASE_PRICE,
        "single": True,        # один приз за открытие
        "rewards": rewards,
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
    """Средняя выплата за ОДНО открытие — для тестов и для отчёта заказчику."""
    value = 0.0
    for prize, share in probabilities():
        value += share * _prize_value(prize)
    return round(value, 2)


def rtp() -> float:
    """Доля возврата: средняя выплата / цена кейса (в процентах)."""
    return round(expected_value() / CASE_PRICE * 100, 2) if CASE_PRICE else 0.0
