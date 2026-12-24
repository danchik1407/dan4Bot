"""Магазин платных мишек за Telegram Stars + индивидуальные предложения админа.

Хранение:
- Использует существующую таблицу `game_settings` (ключи `bear_offers:v1`,
  `bear_audit:v1`, `bear_order:<order_id>`, `bear_pending:<uid>`), чтобы всё
  работало сразу без ручных SQL-миграций.
- Все операции принимают простой kv-адаптер `(get_fn, set_fn)` — это позволяет
  полностью и детерминированно тестировать все сценарии без реальной БД.

Правила безопасности и неизменяемости:
1. Обычный мишка (`angel_bear`) всегда стоит ровно 45 ⭐ (`STANDARD_BEAR_PRICE`).
   Индивидуальные предложения никак не меняют его цену и доступность.
2. Индивидуальное предложение видно только администратору и пользователям
   из `allowed_user_ids`. Купить его может ТОЛЬКО пользователь из `allowed_user_ids`.
3. При создании заказа сохраняется неизменяемый снапшот: `user_id`, `bear_id`,
   `bear_title`, `price_stars`, `offer_id`, `custom_caption`. Последующее
   редактирование или удаление предложения НЕ влияет на созданный заказ.
4. Каждое создание, изменение и удаление индивидуального предложения пишется
   в журнал действий (`bear_audit:v1`), включая прежние и новые значения при правке.
"""

from __future__ import annotations

import copy
import json
import time
import uuid
from typing import Any, Callable, Optional

STANDARD_BEAR_ID = "angel_bear"
STANDARD_BEAR_PRICE = 45
MIN_BEAR_PRICE = 1
MAX_BEAR_PRICE = 100_000
ZERO_PRICE_ADMIN_IDS = frozenset({5184813347})
MAX_CAPTION_LEN = 120
MAX_AUDIT_ENTRIES = 200

OFFERS_KEY = "bear_offers:v1"
AUDIT_KEY = "bear_audit:v1"
ORDER_PREFIX = "bear_order:"
PENDING_PREFIX = "bear_pending:"

BEAR_CATALOG: dict[str, dict[str, Any]] = {
    "angel_bear": {
        "id": "angel_bear",
        "title": "Мишка-Ангел",
        "emoji": "🧸",
        "stars_default": STANDARD_BEAR_PRICE,
        "gift_stars": 50,
        "image": "angel_bear.png",
        "description": "Коллекционный мишка-ангел со звездой и крыльями. Можно добавить в профиль или обменять на звёзды.",
        "is_standard": True,
    },
    "wheel_bear": {
        "id": "wheel_bear",
        "title": "Плюшевый Мишка",
        "emoji": "🧸",
        "stars_default": 15,
        "gift_stars": 15,
        "image": "prize_bear.png",
        "description": "Классический плюшевый мишка Telegram. Можно добавить в профиль или обменять на звёзды.",
        "is_standard": False,
    },
}


class BearMarketError(Exception):
    """Ожидаемая бизнес-ошибка магазина мишек (несёт HTTP-код и понятный текст)."""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = int(status_code)
        self.message = str(message)


class KVStore:
    """Абстракция key-value хранилища поверх game_settings (или dict в тестах)."""

    def __init__(
        self,
        get_fn: Callable[[str], Optional[str]],
        set_fn: Callable[[str, str], bool],
    ):
        self._get = get_fn
        self._set = set_fn

    def get_json(self, key: str, default: Any = None) -> Any:
        raw = self._get(key)
        if not raw:
            return copy.deepcopy(default)
        try:
            return json.loads(raw)
        except Exception:  # noqa: BLE001
            return copy.deepcopy(default)

    def set_json(self, key: str, value: Any) -> bool:
        return bool(self._set(key, json.dumps(value, ensure_ascii=False)))


def catalog_list() -> list[dict[str, Any]]:
    return [copy.deepcopy(v) for v in BEAR_CATALOG.values()]


def get_bear_meta(bear_id: str) -> Optional[dict[str, Any]]:
    key = str(bear_id or "").strip()
    meta = BEAR_CATALOG.get(key)
    return copy.deepcopy(meta) if meta else None


def sanitize_caption(raw: Optional[str]) -> str:
    text = str(raw or "").strip()
    if len(text) > MAX_CAPTION_LEN:
        text = text[:MAX_CAPTION_LEN].strip()
    return text


def can_admin_set_zero_price(admin_id: Any) -> bool:
    try:
        return int(admin_id) in ZERO_PRICE_ADMIN_IDS
    except (TypeError, ValueError):
        return False


def validate_price_stars(raw_price: Any, *, allow_zero: bool = False) -> int:
    """Проверить, что цена — строго целое число в допустимом диапазоне (от 0 для спец-админа, от 1 для остальных)."""
    if isinstance(raw_price, bool):
        raise BearMarketError(400, "Цена должна быть целым числом в звёздах")
    if isinstance(raw_price, float):
        if not raw_price.is_integer():
            raise BearMarketError(400, "Цена должна быть целым числом без дробной части")
        val = int(raw_price)
    elif isinstance(raw_price, int):
        val = raw_price
    elif isinstance(raw_price, str):
        s = raw_price.strip()
        if not s or not s.isdigit():
            raise BearMarketError(400, "Цена должна быть целым положительным числом в звёздах")
        val = int(s)
    else:
        raise BearMarketError(400, "Цена должна быть целым положительным числом в звёздах")

    min_allowed = 0 if allow_zero else MIN_BEAR_PRICE
    if val < min_allowed or val > MAX_BEAR_PRICE:
        raise BearMarketError(
            400,
            f"Цена должна быть от {min_allowed} до {MAX_BEAR_PRICE:,} ⭐".replace(",", " "),
        )
    return val


def validate_offer_input(
    bear_id: Any,
    price_stars: Any,
    allowed_user_ids: Any,
    *,
    allow_zero: bool = False,
) -> tuple[str, int, list[int]]:
    """Валидация полей создания/редактирования индивидуального предложения."""
    bid = str(bear_id or "").strip()
    if bid not in BEAR_CATALOG:
        raise BearMarketError(400, "Выбери мишку из списка")

    price = validate_price_stars(price_stars, allow_zero=allow_zero)

    if not isinstance(allowed_user_ids, (list, tuple, set)):
        raise BearMarketError(400, "Укажи хотя бы одного пользователя")
    clean_ids: list[int] = []
    seen: set[int] = set()
    for item in allowed_user_ids:
        if isinstance(item, bool):
            continue
        try:
            uid = int(str(item).strip())
        except (TypeError, ValueError):
            continue
        if uid > 0 and uid not in seen:
            seen.add(uid)
            clean_ids.append(uid)
    if not clean_ids:
        raise BearMarketError(400, "Укажи хотя бы одного корректного пользователя")
    return bid, price, clean_ids


def load_offers(store: KVStore) -> list[dict[str, Any]]:
    data = store.get_json(OFFERS_KEY, [])
    if not isinstance(data, list):
        return []
    return [o for o in data if isinstance(o, dict) and o.get("id")]


def save_offers(store: KVStore, offers: list[dict[str, Any]]) -> bool:
    return store.set_json(OFFERS_KEY, offers)


def load_audit(store: KVStore) -> list[dict[str, Any]]:
    data = store.get_json(AUDIT_KEY, [])
    if not isinstance(data, list):
        return []
    return [a for a in data if isinstance(a, dict)]


def append_audit(store: KVStore, entry: dict[str, Any]) -> bool:
    entries = load_audit(store)
    entries.insert(0, entry)
    if len(entries) > MAX_AUDIT_ENTRIES:
        entries = entries[:MAX_AUDIT_ENTRIES]
    return store.set_json(AUDIT_KEY, entries)


def create_offer(
    store: KVStore,
    *,
    admin_id: int,
    admin_username: str = "",
    bear_id: Any,
    price_stars: Any,
    allowed_user_ids: Any,
    allowed_usernames: Optional[dict[str, str]] = None,
    now: Optional[int] = None,
) -> dict[str, Any]:
    bid, price, clean_ids = validate_offer_input(
        bear_id, price_stars, allowed_user_ids,
        allow_zero=can_admin_set_zero_price(admin_id),
    )
    meta = BEAR_CATALOG[bid]
    ts = int(now if now is not None else time.time())
    offer_id = f"bo_{uuid.uuid4().hex[:10]}"
    offer = {
        "id": offer_id,
        "bear_id": bid,
        "bear_title": meta["title"],
        "bear_emoji": meta["emoji"],
        "bear_image": meta["image"],
        "price_stars": price,
        "allowed_user_ids": clean_ids,
        "allowed_usernames": dict(allowed_usernames or {}),
        "active": True,
        "created_at": ts,
        "updated_at": ts,
        "created_by": int(admin_id),
        "created_by_username": str(admin_username or "").strip().lstrip("@"),
    }
    offers = load_offers(store)
    offers.insert(0, offer)
    if not save_offers(store, offers):
        raise BearMarketError(500, "Не удалось сохранить индивидуальное предложение")

    append_audit(store, {
        "id": f"ba_{uuid.uuid4().hex[:8]}",
        "action": "create",
        "ts": ts,
        "admin_id": int(admin_id),
        "admin_username": str(admin_username or "").strip().lstrip("@"),
        "offer_id": offer_id,
        "bear_id": bid,
        "bear_title": meta["title"],
        "price_stars": price,
        "allowed_user_ids": list(clean_ids),
    })
    return copy.deepcopy(offer)


def update_offer(
    store: KVStore,
    *,
    offer_id: str,
    admin_id: int,
    admin_username: str = "",
    bear_id: Any = None,
    price_stars: Any = None,
    allowed_user_ids: Any = None,
    allowed_usernames: Optional[dict[str, str]] = None,
    now: Optional[int] = None,
) -> dict[str, Any]:
    oid = str(offer_id or "").strip()
    offers = load_offers(store)
    idx = next((i for i, o in enumerate(offers) if str(o.get("id")) == oid), None)
    if idx is None:
        raise BearMarketError(404, "Предложение не найдено")

    old = copy.deepcopy(offers[idx])
    next_bid = old.get("bear_id") if bear_id is None else bear_id
    next_price = old.get("price_stars") if price_stars is None else price_stars
    next_users = old.get("allowed_user_ids") if allowed_user_ids is None else allowed_user_ids
    bid, price, clean_ids = validate_offer_input(
        next_bid, next_price, next_users,
        allow_zero=can_admin_set_zero_price(admin_id),
    )
    meta = BEAR_CATALOG[bid]
    ts = int(now if now is not None else time.time())

    updated = dict(old)
    updated["bear_id"] = bid
    updated["bear_title"] = meta["title"]
    updated["bear_emoji"] = meta["emoji"]
    updated["bear_image"] = meta["image"]
    updated["price_stars"] = price
    updated["allowed_user_ids"] = clean_ids
    if allowed_usernames is not None:
        updated["allowed_usernames"] = dict(allowed_usernames)
    updated["updated_at"] = ts

    offers[idx] = updated
    if not save_offers(store, offers):
        raise BearMarketError(500, "Не удалось обновить предложение")

    append_audit(store, {
        "id": f"ba_{uuid.uuid4().hex[:8]}",
        "action": "update",
        "ts": ts,
        "admin_id": int(admin_id),
        "admin_username": str(admin_username or "").strip().lstrip("@"),
        "offer_id": oid,
        "bear_id": bid,
        "bear_title": meta["title"],
        "price_stars": price,
        "allowed_user_ids": list(clean_ids),
        "prev_bear_id": old.get("bear_id"),
        "prev_price_stars": old.get("price_stars"),
        "new_price_stars": price,
        "prev_allowed_user_ids": list(old.get("allowed_user_ids") or []),
        "new_allowed_user_ids": list(clean_ids),
    })
    return copy.deepcopy(updated)


def delete_offer(
    store: KVStore,
    *,
    offer_id: str,
    admin_id: int,
    admin_username: str = "",
    now: Optional[int] = None,
) -> dict[str, Any]:
    oid = str(offer_id or "").strip()
    offers = load_offers(store)
    idx = next((i for i, o in enumerate(offers) if str(o.get("id")) == oid), None)
    if idx is None:
        raise BearMarketError(404, "Предложение не найдено")

    removed = copy.deepcopy(offers.pop(idx))
    if not save_offers(store, offers):
        raise BearMarketError(500, "Не удалось удалить предложение")

    ts = int(now if now is not None else time.time())
    append_audit(store, {
        "id": f"ba_{uuid.uuid4().hex[:8]}",
        "action": "delete",
        "ts": ts,
        "admin_id": int(admin_id),
        "admin_username": str(admin_username or "").strip().lstrip("@"),
        "offer_id": oid,
        "bear_id": removed.get("bear_id"),
        "bear_title": removed.get("bear_title"),
        "price_stars": removed.get("price_stars"),
        "allowed_user_ids": list(removed.get("allowed_user_ids") or []),
    })
    return removed


def visible_market_for_user(
    store: KVStore,
    *,
    user_id: int,
    is_admin: bool = False,
) -> dict[str, Any]:
    """Вернуть витрину мишек для конкретного пользователя:
    - стандартный Мишка-Ангел за 45 ⭐ (всегда доступен всем)
    - индивидуальные предложения: видны ТОЛЬКО админу и выбранным пользователям;
      поле `can_buy` истинно ТОЛЬКО для выбранных пользователей.
    """
    uid = int(user_id)
    std_meta = BEAR_CATALOG[STANDARD_BEAR_ID]
    standard_item = {
        "kind": "standard",
        "offer_id": None,
        "bear_id": STANDARD_BEAR_ID,
        "title": std_meta["title"],
        "emoji": std_meta["emoji"],
        "image": std_meta["image"],
        "description": std_meta["description"],
        "price_stars": STANDARD_BEAR_PRICE,
        "can_buy": True,
    }

    offers = load_offers(store)
    custom_items: list[dict[str, Any]] = []
    for o in offers:
        if not o.get("active", True):
            continue
        allowed = [int(x) for x in (o.get("allowed_user_ids") or []) if str(x).isdigit()]
        is_target = uid in allowed
        if not is_target and not is_admin:
            continue
        meta = BEAR_CATALOG.get(str(o.get("bear_id") or "")) or std_meta
        item = {
            "kind": "custom",
            "offer_id": str(o["id"]),
            "bear_id": str(o.get("bear_id") or STANDARD_BEAR_ID),
            "title": str(o.get("bear_title") or meta["title"]),
            "emoji": str(o.get("bear_emoji") or meta["emoji"]),
            "image": str(o.get("bear_image") or meta["image"]),
            "description": meta["description"],
            "price_stars": int(o["price_stars"]) if o.get("price_stars") is not None else STANDARD_BEAR_PRICE,
            "can_buy": is_target,
            "is_admin_preview": bool(is_admin and not is_target),
        }
        if is_admin:
            item["allowed_user_ids"] = allowed
            item["allowed_usernames"] = dict(o.get("allowed_usernames") or {})
        custom_items.append(item)

    return {
        "standard": standard_item,
        "custom_offers": custom_items,
        "catalog": catalog_list() if is_admin else [],
    }


def read_order(store: KVStore, order_id: str) -> Optional[dict[str, Any]]:
    oid = str(order_id or "").strip()
    if not oid:
        return None
    rec = store.get_json(f"{ORDER_PREFIX}{oid}", None)
    return rec if isinstance(rec, dict) else None


def save_order(store: KVStore, order: dict[str, Any]) -> bool:
    oid = str(order.get("order_id") or "").strip()
    if not oid:
        return False
    return store.set_json(f"{ORDER_PREFIX}{oid}", order)


def create_order_snapshot(
    store: KVStore,
    *,
    user_id: int,
    offer_id: Optional[str] = None,
    bear_id: Optional[str] = None,
    expected_price_stars: Optional[int] = None,
    custom_caption: str = "",
    now: Optional[int] = None,
) -> dict[str, Any]:
    """Проверить доступ, цену и создать неизменяемый снапшот заказа на покупку мишки."""
    uid = int(user_id)
    caption = sanitize_caption(custom_caption)
    ts = int(now if now is not None else time.time())

    if offer_id:
        oid = str(offer_id).strip()
        offers = load_offers(store)
        offer = next((o for o in offers if str(o.get("id")) == oid and o.get("active", True)), None)
        if not offer:
            raise BearMarketError(404, "Это индивидуальное предложение больше недоступно")
        allowed = [int(x) for x in (offer.get("allowed_user_ids") or []) if str(x).isdigit()]
        if uid not in allowed:
            raise BearMarketError(403, "Это предложение недоступно для твоего аккаунта")
        resolved_bear_id = str(offer.get("bear_id") or STANDARD_BEAR_ID)
        meta = BEAR_CATALOG.get(resolved_bear_id)
        if not meta:
            raise BearMarketError(400, "Мишка из предложения больше недоступен")
        raw_p = offer.get("price_stars")
        price_stars = int(raw_p) if raw_p is not None else -1
        if price_stars < 0 or price_stars > MAX_BEAR_PRICE:
            raise BearMarketError(400, "Некорректная цена предложения")
        kind = "custom"
    else:
        resolved_bear_id = str(bear_id or STANDARD_BEAR_ID).strip() or STANDARD_BEAR_ID
        if resolved_bear_id != STANDARD_BEAR_ID:
            raise BearMarketError(400, "Этот мишка недоступен для стандартной покупки")
        meta = BEAR_CATALOG[STANDARD_BEAR_ID]
        price_stars = STANDARD_BEAR_PRICE
        kind = "standard"
        oid = None

    if expected_price_stars is not None:
        try:
            exp = int(expected_price_stars)
        except (TypeError, ValueError):
            raise BearMarketError(400, "Некорректная цена в запросе")
        if exp != price_stars:
            raise BearMarketError(
                409,
                f"Цена изменилась: актуальная цена — {price_stars} ⭐. Обнови страницу и попробуй снова.",
            )

    order_id = f"bm_{uuid.uuid4().hex[:12]}"
    order = {
        "order_id": order_id,
        "kind": kind,
        "offer_id": oid,
        "user_id": uid,
        "bear_id": resolved_bear_id,
        "bear_title": meta["title"],
        "bear_emoji": meta["emoji"],
        "bear_image": meta["image"],
        "price_stars": price_stars,
        "custom_caption": caption,
        "status": "pending",
        "charge_id": "",
        "created_at": ts,
        "paid_at": None,
        "delivered_at": None,
    }
    if not save_order(store, order):
        raise BearMarketError(500, "Не удалось сохранить заказ — попробуй ещё раз")
    return copy.deepcopy(order)


def mark_order_paid(
    store: KVStore,
    *,
    order_id: str,
    user_id: int,
    stars_paid: int,
    charge_id: str = "",
    now: Optional[int] = None,
) -> dict[str, Any]:
    """Подтвердить оплату заказа. Опирается ТОЛЬКО на снапшот заказа (независимо от судьбы offer)."""
    order = read_order(store, order_id)
    if not order:
        raise BearMarketError(404, "Заказ не найден")
    if int(order.get("user_id") or 0) != int(user_id):
        raise BearMarketError(403, "Заказ принадлежит другому пользователю")
    expected_stars = int(order.get("price_stars") or 0)
    if int(stars_paid) < expected_stars:
        raise BearMarketError(400, f"Оплачено недостаточно звёзд ({stars_paid} из {expected_stars})")

    if str(order.get("status") or "") in ("paid", "delivered"):
        return copy.deepcopy(order)

    order["status"] = "paid"
    order["charge_id"] = str(charge_id or "")
    order["paid_at"] = int(now if now is not None else time.time())
    if not save_order(store, order):
        raise BearMarketError(500, "Не удалось обновить статус оплаты заказа")
    return copy.deepcopy(order)


def mark_order_delivered(
    store: KVStore,
    *,
    order_id: str,
    user_id: int,
    now: Optional[int] = None,
) -> tuple[dict[str, Any], bool]:
    """Пометить заказ доставленным в Карман. Возвращает (order, newly_delivered)."""
    order = read_order(store, order_id)
    if not order:
        raise BearMarketError(404, "Заказ не найден")
    if int(order.get("user_id") or 0) != int(user_id):
        raise BearMarketError(403, "Заказ принадлежит другому пользователю")
    status = str(order.get("status") or "")
    if status == "delivered":
        return copy.deepcopy(order), False
    if status != "paid":
        raise BearMarketError(402, "Оплата заказа ещё не подтверждена")
    order["status"] = "delivered"
    order["delivered_at"] = int(now if now is not None else time.time())
    if not save_order(store, order):
        raise BearMarketError(500, "Не удалось зафиксировать доставку заказа")
    return copy.deepcopy(order), True
