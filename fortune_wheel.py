# -*- coding: utf-8 -*-
"""Мини-игра «Колесо Фортуны» (AuraGame) — серверная логика и конфиг.

Здесь живут только чистые правила без FastAPI, aiogram и Supabase:
* 15 секторов с весами (сумма = 100.00%, 10 000 базисных пунктов):
    - 1 × 🐻 Мишка (0.5%)
    - 1 × ❤️ Сердце (0.5%)
    - 3 × 150 коинов (16% суммарно)
    - 10 × 15 коинов (83% суммарно)
* золотой билет (gold): гарантированный крупный сектор (🐻 Мишка, ❤️ Сердце или 150 коинов);
* суточный сброс ровно в 00:00 по UTC+3 (МСК), единое серверное время для всех;
* генерация кодов билетов и разбор параметров команды `+билет` / `/plus_bilet`.
"""
from __future__ import annotations

import datetime
import re
import secrets
from typing import Callable, Optional

# Единая зона сброса для всех игроков: UTC+3 (МСК).
WHEEL_TZ = datetime.timezone(datetime.timedelta(hours=3))

# Идентификаторы особых призов в инвентаре (выдаются админом вручную).
ITEM_BEAR = "wheel_bear"
ITEM_HEART = "wheel_heart"

# 15 секторов по часовой стрелке от 12 часов (индекс 0..14).
# Сумма weight = 10000 (100.00%).
# Раскладка равномерно распределяет крупные сектора по кругу, чтобы при
# вращении колесо выглядело живо и интригующе.
SECTORS: tuple[dict, ...] = (
    {"index": 0,  "kind": "gift",  "item_id": ITEM_BEAR,  "amount": 1,   "label": "Мишка",  "short": "Мишка", "emoji": "🐻", "weight": 50,  "tier": "legendary", "color": "#f59e0b"},
    {"index": 1,  "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#1e3a5f"},
    {"index": 2,  "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#162c49"},
    {"index": 3,  "kind": "coins", "item_id": None,       "amount": 150, "label": "150",    "short": "150",   "emoji": "🪙", "weight": 534, "tier": "rare",      "color": "#2563eb"},
    {"index": 4,  "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#1e3a5f"},
    {"index": 5,  "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#162c49"},
    {"index": 6,  "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#1e3a5f"},
    {"index": 7,  "kind": "gift",  "item_id": ITEM_HEART, "amount": 1,   "label": "Сердце", "short": "Сердце","emoji": "❤️", "weight": 50,  "tier": "legendary", "color": "#e11d48"},
    {"index": 8,  "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#162c49"},
    {"index": 9,  "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#1e3a5f"},
    {"index": 10, "kind": "coins", "item_id": None,       "amount": 150, "label": "150",    "short": "150",   "emoji": "🪙", "weight": 533, "tier": "rare",      "color": "#0284c7"},
    {"index": 11, "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#162c49"},
    {"index": 12, "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#1e3a5f"},
    {"index": 13, "kind": "coins", "item_id": None,       "amount": 150, "label": "150",    "short": "150",   "emoji": "🪙", "weight": 533, "tier": "rare",      "color": "#3b82f6"},
    {"index": 14, "kind": "coins", "item_id": None,       "amount": 15,  "label": "15",     "short": "15",    "emoji": "🪙", "weight": 830, "tier": "common",    "color": "#162c49"},
)

SECTOR_COUNT = len(SECTORS)  # 15
TOTAL_WEIGHT = sum(s["weight"] for s in SECTORS)  # 10000

# Золотой билет: гарантированный крупный сектор (Мишка, Сердце или 150 коинов).
GOLD_SECTOR_WEIGHTS: dict[int, int] = {
    0:  2000,   # 🐻 Мишка (20%)
    7:  2000,   # ❤️ Сердце (20%)
    3:  2000,   # 150 коинов (20%)
    10: 2000,   # 150 коинов (20%)
    13: 2000,   # 150 коинов (20%)
}

# Условный вес подарка при сортировке лидерборда «по выигранному».
GIFT_SCORE_VALUE = 500


def now_msk(now: Optional[datetime.datetime] = None) -> datetime.datetime:
    """Текущее время в UTC+3."""
    if now is None:
        return datetime.datetime.now(WHEEL_TZ)
    if now.tzinfo is None:
        return now.replace(tzinfo=datetime.timezone.utc).astimezone(WHEEL_TZ)
    return now.astimezone(WHEEL_TZ)


def wheel_day(now: Optional[datetime.datetime] = None) -> str:
    """Дата текущего игрового дня в UTC+3 (YYYY-MM-DD)."""
    return now_msk(now).strftime("%Y-%m-%d")


def seconds_until_reset(now: Optional[datetime.datetime] = None) -> int:
    """Сколько секунд осталось до 00:00 UTC+3 следующего дня."""
    cur = now_msk(now)
    next_day = (cur + datetime.timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return max(0, int((next_day - cur).total_seconds()))


def next_reset_ts(now: Optional[datetime.datetime] = None) -> int:
    """Unix-timestamp ближайшего сброса в 00:00 UTC+3."""
    cur = now_msk(now)
    next_day = (cur + datetime.timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return int(next_day.timestamp())


def roll_sector(gold: bool = False, rng: Optional[Callable[[int], int]] = None) -> dict:
    """Выбрать один из 15 секторов по весам (или из крупных при золотом билете)."""
    if gold:
        pool = [(SECTORS[idx], w) for idx, w in GOLD_SECTOR_WEIGHTS.items() if w > 0]
    else:
        pool = [(s, int(s["weight"])) for s in SECTORS if int(s["weight"]) > 0]
    total = sum(w for _, w in pool)
    draw = rng(total) if rng is not None else secrets.randbelow(total)
    edge = 0
    for sector, weight in pool:
        edge += weight
        if draw < edge:
            return dict(sector)
    return dict(pool[-1][0])


def public_sectors() -> list[dict]:
    """Сектора для рендера колеса на клиенте (без внутренних весов)."""
    out = []
    for s in SECTORS:
        out.append({
            "index": s["index"],
            "kind": s["kind"],
            "item_id": s["item_id"],
            "amount": s["amount"],
            "label": s["label"],
            "short": s["short"],
            "emoji": s["emoji"],
            "tier": s["tier"],
            "color": s["color"],
        })
    return out


def prize_title(sector: dict) -> str:
    """Человекочитаемое название приза."""
    if sector.get("kind") == "gift":
        if sector.get("item_id") == ITEM_BEAR:
            return "🐻 Мишка"
        if sector.get("item_id") == ITEM_HEART:
            return "❤️ Сердце"
        return f"{sector.get('emoji') or '🎁'} {sector.get('label') or 'Подарок'}"
    amt = int(sector.get("amount") or 0)
    return f"{amt} коинов"


def parse_fwheel_ref_code(raw: str) -> Optional[int]:
    """Извлечь referrer_id из deep-link `fwheel_<id>` / `start=fwheel_<id>`."""
    text = str(raw or "").strip()
    if not text:
        return None
    if "startapp=" in text:
        text = text.split("startapp=", 1)[1]
    elif "start=" in text:
        text = text.split("start=", 1)[1]
    text = text.split("&", 1)[0].strip()
    if not text.lower().startswith("fwheel_"):
        return None
    tail = text[7:].strip()
    if tail.isdigit() and int(tail) > 0:
        return int(tail)
    return None


def generate_ticket_code(prefix: str = "FW") -> str:
    """Сгенерировать читаемый код билета (без похожих символов 0/O/1/I)."""
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    body = "".join(secrets.choice(alphabet) for _ in range(6))
    return f"{prefix}-{body}"


def parse_ttl_seconds(token: str) -> Optional[int]:
    """Разобрать срок жизни билета: `30m`, `24h`, `7d` (или `24ч`, `7д`, `30м`)."""
    m = re.fullmatch(r"(\d+)\s*([mhdмчд])", str(token or "").strip().lower())
    if not m:
        return None
    val = int(m.group(1))
    unit = m.group(2)
    if val <= 0:
        return None
    if unit in ("m", "м"):
        return val * 60
    if unit in ("h", "ч"):
        return val * 3600
    if unit in ("d", "д"):
        return val * 86400
    return None


def parse_ticket_args(raw_args: str) -> dict:
    """Разобрать параметры команды `/plus_bilet` / `+билет`.

    Примеры:
      `/plus_bilet 1 @user`
      `/plus_bilet 5`
      `/plus_bilet 1 @user gold 24h`
      `+билет 3 золотой 7d`
      `+билет 1 123456789`
    """
    tokens = [t.strip() for t in str(raw_args or "").split() if t.strip()]
    max_uses: Optional[int] = None
    target: Optional[str] = None
    ticket_type = "normal"
    ttl_seconds: Optional[int] = None

    for tok in tokens:
        low = tok.lower().replace("ё", "е")
        if low in ("gold", "golden", "золото", "золотой", "золотая", "голд"):
            ticket_type = "gold"
            continue
        if low in ("normal", "обычный", "обычная", "простой"):
            ticket_type = "normal"
            continue
        ttl = parse_ttl_seconds(tok)
        if ttl is not None:
            ttl_seconds = ttl
            continue
        if tok.startswith("@") and len(tok) > 1:
            target = tok
            continue
        if tok.isdigit():
            num = int(tok)
            if max_uses is None and 1 <= num <= 10000:
                max_uses = num
            elif target is None and num >= 10000:
                target = str(num)
            elif max_uses is None:
                max_uses = num
            else:
                target = str(num)
            continue
        if target is None:
            target = tok

    if max_uses is None:
        max_uses = 1
    max_uses = max(1, min(10000, int(max_uses)))

    return {
        "max_uses": max_uses,
        "target": target,
        "ticket_type": ticket_type,
        "ttl_seconds": ttl_seconds,
    }


# ==================== ВЫДАЧА ПРОКРУТОК АДМИНОМ ====================
# Задача 132: админская команда «прокрутка @user» выдаёт доп. прокрутку сразу,
# без кода-билета и без активации игроком. Механика колеса не меняется: это те
# же самые бонусные прокрутки (fwheel_bonus_spins), что и за билет/реферала.
MAX_GRANT_SPINS = 100

GOLD_WORDS = ("gold", "golden", "золото", "золотой", "золотая", "золотые", "голд")
NORMAL_WORDS = ("normal", "обычная", "обычную", "обычный", "простая", "простой")


def parse_grant_spins_args(raw_args: str) -> dict:
    """Разобрать параметры команды «прокрутка @user [кол-во] [золотая]».

    Примеры:
      прокрутка @user            — 1 обычная прокрутка
      прокрутка @user 3          — 3 обычные
      прокрутка 123456789 2      — 2 обычные по числовому id
      прокрутка @user 1 золотая  — 1 золотая (гарантированный крупный сектор)

    Возвращает {"count", "kind", "target"}; count уже ограничен 1..MAX_GRANT_SPINS.
    """
    tokens = [t.strip() for t in str(raw_args or "").split() if t.strip()]
    count: Optional[int] = None
    target: Optional[str] = None
    kind = "normal"

    for tok in tokens:
        low = tok.lower().replace("ё", "е")
        if low in GOLD_WORDS:
            kind = "gold"
            continue
        if low in NORMAL_WORDS:
            kind = "normal"
            continue
        if tok.startswith("@") and len(tok) > 1:
            if target is None:
                target = tok
            continue
        if tok.isdigit():
            num = int(tok)
            # Число от 10000 — это Telegram ID, а не количество: id игроков
            # восьмизначные, а больше 100 прокруток за раз всё равно нельзя.
            if target is None and num >= 10000:
                target = str(num)
            elif count is None:
                count = num
            elif target is None:
                target = str(num)
            continue
        if target is None:
            target = tok

    if count is None:
        count = 1
    count = max(1, min(int(MAX_GRANT_SPINS), int(count)))

    return {"count": count, "kind": kind, "target": target}


def grant_spins_text(count: int, kind: str = "normal") -> str:
    """Подпись для ответа админу: «1 обычная прокрутка» / «3 золотые прокрутки»."""
    cnt = max(1, int(count or 1))
    if str(kind or "").strip().lower() == "gold":
        if cnt % 10 == 1 and cnt % 100 != 11:
            return f"{cnt} золотая прокрутка"
        if 2 <= cnt % 10 <= 4 and not (12 <= cnt % 100 <= 14):
            return f"{cnt} золотые прокрутки"
        return f"{cnt} золотых прокруток"
    if cnt % 10 == 1 and cnt % 100 != 11:
        return f"{cnt} обычная прокрутка"
    if 2 <= cnt % 10 <= 4 and not (12 <= cnt % 100 <= 14):
        return f"{cnt} обычные прокрутки"
    return f"{cnt} обычных прокруток"


def leaderboard_score(coins_won: int, bears_won: int = 0, hearts_won: int = 0) -> int:
    """Суммарный рейтинг «по выигранному» для сортировки участников."""
    return int(coins_won or 0) + (int(bears_won or 0) + int(hearts_won or 0)) * GIFT_SCORE_VALUE


# ==================== НЕЗАБРАННЫЕ КОИНЫ В КАРМАНЕ ====================
# Каждый выигрыш коинов с Колеса Фортуны хранится отдельным токеном
# `fwcoin:<id>:<amount>:<ts>` в users.inventory: призы НЕ объединяются,
# копятся отдельными строками с зелёной кнопкой «Забрать» в Кармане и
# работают сразу без ручной миграции базы.
COIN_CLAIM_PREFIX = "fwcoin:"


def make_coin_claim_token(
    amount: int,
    claim_id: Optional[str] = None,
    created_at: Optional[int] = None,
) -> tuple[str, dict]:
    """Сформировать токен отдельного незабранного выигрыша коинов."""
    amt = max(0, int(amount or 0))
    cid = re.sub(r"[^a-zA-Z0-9_-]", "", str(claim_id or "")) or secrets.token_hex(6)
    ts = int(created_at if created_at is not None else datetime.datetime.now(datetime.timezone.utc).timestamp())
    token = f"{COIN_CLAIM_PREFIX}{cid}:{amt}:{ts}"
    return token, {"id": cid, "amount": amt, "created_at": ts}


def parse_coin_claim_token(raw) -> Optional[dict]:
    """Разобрать один токен `fwcoin:<id>:<amount>:<ts>` → dict или None."""
    if not isinstance(raw, str) or not raw.startswith(COIN_CLAIM_PREFIX):
        return None
    parts = raw[len(COIN_CLAIM_PREFIX):].split(":")
    if len(parts) < 2:
        return None
    cid = parts[0].strip()
    if not cid:
        return None
    try:
        amt = int(parts[1])
    except (TypeError, ValueError):
        return None
    if amt <= 0:
        return None
    ts = 0
    if len(parts) >= 3:
        try:
            ts = int(parts[2])
        except (TypeError, ValueError):
            ts = 0
    return {"id": cid, "amount": amt, "created_at": ts}


def parse_coin_claims(inventory) -> list[dict]:
    """Извлечь все отдельные незабранные выигрыши коинов (новые сверху, без слияния)."""
    claims: list[dict] = []
    for entry in (inventory or []):
        parsed = parse_coin_claim_token(entry)
        if parsed is not None:
            claims.append(parsed)
    claims.reverse()
    return claims


def pop_coin_claim(inventory, claim_id: str) -> tuple[list, Optional[dict]]:
    """Удалить ровно один незабранный выигрыш по claim_id и вернуть (новый_inv, claim)."""
    target = str(claim_id or "").strip()
    if not target:
        return list(inventory or []), None
    out: list = []
    found: Optional[dict] = None
    for entry in (inventory or []):
        if found is None:
            parsed = parse_coin_claim_token(entry)
            if parsed is not None and parsed["id"] == target:
                found = parsed
                continue
        out.append(entry)
    return out, found


def pop_all_coin_claims(inventory) -> tuple[list, list[dict], int]:
    """Удалить все незабранные выигрыши коинов и вернуть (новый_inv, список_claims, сумма)."""
    out: list = []
    claimed: list[dict] = []
    total = 0
    for entry in (inventory or []):
        parsed = parse_coin_claim_token(entry)
        if parsed is not None:
            claimed.append(parsed)
            total += int(parsed.get("amount") or 0)
        else:
            out.append(entry)
    return out, claimed, total

