"""«Игровые моменты» профиля (задача 74).

Заказчик: «профиль — это профиль, карман — это карман». В кармане лежит
имущество, а в профиле хочется видеть след игрока: сколько всего потратил,
какой апгрейд был лучшим, какая ставка была самой крупной, сколько вывел,
сколько открыл сундуков.

Правила модуля:

* **Только правда.** Каждое число либо приходит из существующего журнала
  (`upgrade_log`, `arena_payouts`, `shop_purchases`, `chest_claims`), либо
  прибавляется здесь в момент события. Ничего не «досчитываем на глазок».
* **Статистика не мешает игре.** Нет таблицы, нет сети, база ругается — все
  функции молча пишут в лог и живут дальше: игра важнее счётчиков.
* **Пишем прибавлениями.** Параллельные победы не должны терять друг друга,
  поэтому запись идёт в SQL-функцию `player_stats_add` (атомарный UPDATE).
* **Читаем одним запросом.** Профиль открывается часто: чтение — одна строка
  `player_stats` плюс самые крупные события.

Модуль без aiogram и без FastAPI: его зовут и api.py, и bot.py.
"""
from __future__ import annotations

import logging

logger = logging.getLogger("aura-stats")

STATS_TABLE = "player_stats"
EVENTS_TABLE = "player_events"
# Задача 80: история ставок и пополнений удалена полностью (заказчик: «убери
# полностью»). Таблица player_ledger больше не пишется и не читается; код
# add_ledger/read_ledger убран, чтобы не было мёртвых путей.
STATS_RPC = "player_stats_add"
MIGRATION_FILE = "supabase/migrations/20261202000000_player_stats.sql"
# Задача 79: если статистика не пишется, показываем игроку именно этот файл —
# он создаёт/дополняет таблицы и функции, даже если прошлая миграция пропущена.
FIX_MIGRATION_FILE = "supabase/migrations/20261203000000_stats_fix_and_love_cooldown_switch.sql"
ENSURE_RPC = "player_stats_ensure"
HEALTH_RPC = "player_stats_health"

# Счётчики, которые складываются.
SUM_FIELDS = (
    "coins_spent", "spent_upgrade", "spent_shop", "spent_crash", "spent_arena",
    "spent_mines", "spent_dice", "coins_earned", "won_crash", "won_arena",
    "won_mines", "won_dice", "won_upgrade", "won_chests", "won_love",
    "lost_games", "sent_transfer", "sent_transfer_cnt", "got_transfer",
    "chests_opened", "golden_chests", "upgrades_total", "upgrades_won", "mines_games",
    "games_played", "games_won",
)
# Рекорды: остаётся максимум.
MAX_FIELDS = (
    "best_crash_bet", "best_crash_win", "best_arena_bet", "best_arena_win",
    "best_mines_bet", "best_mines_win", "best_dice_bet", "best_dice_win",
    "best_transfer",
)


def _int(value, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def add_stats(supabase_client, user_id, **deltas) -> bool:
    """Прибавить счётчики. Лишние поля отбрасываются, нули не пишем.

    Возвращает True, если запись подтверждена базой. False — не ошибка игры:
    значит просто нет миграции или база занята.
    """
    uid = _int(user_id, None) if user_id is not None else None
    if uid is None:
        return False
    payload = {}
    for key, value in deltas.items():
        if key in SUM_FIELDS or key in MAX_FIELDS:
            amount = _int(value, 0)
            if amount:
                payload[key] = amount
    if not payload:
        return False
    # Основной путь: атомарная функция (одна строка на игрока, без гонок).
    try:
        supabase_client.rpc(STATS_RPC, {"p_user_id": uid, "p_delta": payload}).execute()
        return True
    except Exception as exc:  # noqa: BLE001 — нет миграции или RPC недоступна
        logger.debug("player_stats_add недоступна (%s) — пишем прямым апдейтом", exc)
    # Резерв: функции нет. Читаем строку и прибавляем сами; параллельное событие
    # теоретически может потеряться, но лучше так, чем никак.
    try:
        rows = (supabase_client.table(STATS_TABLE).select("*")
                .eq("user_id", uid).limit(1).execute().data) or []
        existed = bool(rows)
        row = dict(rows[0]) if existed else {"user_id": uid}
        for key, value in payload.items():
            if key in MAX_FIELDS:
                row[key] = max(_int(row.get(key), 0), _int(value))
            else:
                row[key] = _int(row.get(key), 0) + _int(value)
        row["user_id"] = uid
        try:
            supabase_client.table(STATS_TABLE).upsert(row, on_conflict="user_id").execute()
            return True
        except Exception as upsert_exc:  # noqa: BLE001 — старая таблица без unique index (42P10)
            logger.debug("player_stats upsert fallback (%s): пробую update/insert", upsert_exc)
            if existed:
                upd = {k: v for k, v in row.items() if k != "user_id"}
                supabase_client.table(STATS_TABLE).update(upd).eq("user_id", uid).execute()
            else:
                supabase_client.table(STATS_TABLE).insert(row).execute()
            return True
    except Exception as exc:  # noqa: BLE001 — статистика не должна ронять игру
        logger.warning("Статистика профиля не записана (user_id=%s): %s. "
                       "Примените %s", uid, exc, FIX_MIGRATION_FILE)
        return False


def _fmt_num(val: int) -> str:
    return f"{max(0, _int(val, 0)):,}".replace(",", " ")


# Определения достижений профиля: считаются строго по реальным счётчикам базы.
ACHIEVEMENT_DEFS: tuple[dict, ...] = (
    {"id": "first_game", "icon": "🎮", "title": "Первый шаг",
     "desc": "Сыграть первую игру", "metric": "games_played", "target": 1},
    {"id": "gamer_25", "icon": "🔥", "title": "В ритме игры",
     "desc": "Сыграть 25 игр", "metric": "games_played", "target": 25},
    {"id": "winner_10", "icon": "🏆", "title": "Полоса удачи",
     "desc": "Одержать 10 побед", "metric": "games_won", "target": 10},
    {"id": "mines_10", "icon": "💣", "title": "Сапёр",
     "desc": "Сыграть 10 каток в Мины", "metric": "mines_games", "target": 10},
    {"id": "cases_5", "icon": "🎁", "title": "Охотник за кейсами",
     "desc": "Открыть 5 кейсов или сундуков", "metric": "chests_opened", "target": 5},
    {"id": "upgrade_win_1", "icon": "⚡", "title": "Алхимик",
     "desc": "Сделать удачный апгрейд", "metric": "upgrades_won", "target": 1},
    {"id": "spent_10k", "icon": "💸", "title": "Крупный игрок",
     "desc": "Потратить 10 000 коинов", "metric": "coins_spent", "target": 10000, "money": True},
    {"id": "earned_25k", "icon": "💎", "title": "Магнат",
     "desc": "Заработать 25 000 коинов", "metric": "coins_earned", "target": 25000, "money": True},
    {"id": "capsules_3", "icon": "💊", "title": "Коллекционер",
     "desc": "Собрать 3 капсулы в Кармане", "metric": "capsules_owned", "target": 3},
    {"id": "refs_3", "icon": "👥", "title": "Душа компании",
     "desc": "Пригласить 3 друзей", "metric": "referrals_count", "target": 3},
)


def compute_achievements(stat_row: dict | None, extras: dict | None = None) -> list[dict]:
    """Посчитать прогресс и статус всех достижений игрока по реальным счётчикам."""
    src = dict(stat_row or {})
    if isinstance(extras, dict):
        src.update(extras)
    out = []
    for item in ACHIEVEMENT_DEFS:
        target = max(1, _int(item["target"], 1))
        current = max(0, _int(src.get(item["metric"]), 0))
        clamped = min(current, target)
        pct = min(100, int(round((clamped / target) * 100)))
        unlocked = current >= target
        progress_text = f"{_fmt_num(clamped)} / {_fmt_num(target)}"
        out.append({
            "id": item["id"],
            "icon": item["icon"],
            "title": item["title"],
            "desc": item["desc"],
            "current": current,
            "target": target,
            "pct": pct,
            "unlocked": unlocked,
            "progress_text": progress_text,
        })
    return out


def add_event(supabase_client, user_id, kind: str, title: str,
              amount: int = 0, meta: dict | None = None) -> bool:
    """Записать «момент» игрока: апгрейд, перевод, приз.

    Миграция держит на игрока 20 последних событий, поэтому лента не растёт.
    """
    uid = _int(user_id, None) if user_id is not None else None
    if uid is None or kind not in ("upgrade", "transfer", "prize"):
        return False
    payload = {
        "user_id": uid,
        "kind": kind,
        "title": str(title or "")[:180],
        "amount": max(0, _int(amount, 0)),
        "meta": meta or {},
    }
    try:
        supabase_client.table(EVENTS_TABLE).insert(payload).execute()
        return True
    except Exception as exc:  # noqa: BLE001 — нет таблицы: живём дальше
        logger.debug("player_events не записаны (user_id=%s): %s", uid, exc)
        return False


def read_stats(supabase_client, user_id) -> dict:
    """Счётчики игрока. Пустой словарь — профиль открывается всегда.

    Задача 79: если строки ещё нет, создаём её функцией player_stats_ensure —
    иначе самый первый профиль выглядел как «статистика не работает» (ready=False),
    хотя всё в порядке, игрок просто новый.
    """
    uid = _int(user_id, None) if user_id is not None else None
    if uid is None:
        return {}
    try:
        rows = (supabase_client.table(STATS_TABLE).select("*")
                .eq("user_id", uid).limit(1).execute().data) or []
        if rows:
            return rows[0]
    except Exception as exc:  # noqa: BLE001 — нет таблицы: профиль покажет «—»
        logger.debug("player_stats недоступны (user_id=%s): %s", uid, exc)
        return {}
    # Строки нет — просим функцию создать её. Нет функции/миграции — молча
    # возвращаемся, профиль покажет «статистика начнёт копиться».
    try:
        created = supabase_client.rpc(ENSURE_RPC, {"p_user_id": uid}).execute()
        data = created.data
        if isinstance(data, list) and data:
            return data[0]
        if isinstance(data, dict):
            return data
    except Exception as exc:  # noqa: BLE001
        logger.debug("player_stats_ensure недоступна (user_id=%s): %s", uid, exc)
    return {}


def health(supabase_client) -> dict:
    """Проверка «миграция применена?» — для честного текста в профиле.

    Возвращает {'ok': True, ...} или {'ok': False, 'reason': ...}. Никогда не
    бросает исключение: профиль открывается даже при мёртвой базе.
    """
    try:
        res = supabase_client.rpc(HEALTH_RPC, {}).execute()
        data = res.data
        if isinstance(data, list) and data:
            data = data[0]
        if isinstance(data, dict) and data:
            return norm_health(data)
        return {"ok": False, "reason": "health rpc вернул пустоту"}
    except Exception as exc:  # noqa: BLE001
        # Задача 90: старая версия функции (до миграции 20261207000000) отвечает
        # только {"ok": true} без полей — раньше это уже считалось «всё хорошо»,
        # но при первом же рассинхроне схемы вылезала жёлтая плашка «статистика
        # не пишется», хотя цифры считались. Теперь «не прочитали health» — это
        # НЕ повод пугать игрока: пусть решает health_uncertain().
        return {"ok": False, "reason": str(exc)[:200], "unknown": True}


# Задача 90: какие поля health обязателен, чтобы честно сказать «всё пишется».
HEALTH_KEYS = ("stats_table", "rpc", "mines_games", "events_amount", "admin_audit")
UNKNOWN_HEALTH = {"ok": False, "reason": "", "unknown": True}


def norm_health(data: dict) -> dict:
    """Привести ответ health к полному виду.

    Функция в базе могла быть создана старой миграцией: тогда части полей нет.
    Отсутствие поля — не ошибка: считаем его «неизвестным» и не пугаем игрока.
    """
    out = dict(data)
    if "ok" not in out:
        out["ok"] = bool(out.get("stats_table")) or bool(out.get("rpc"))
    out["unknown"] = False
    return out


def health_uncertain(first: dict, second: dict) -> bool:
    """Показывать ли игроку «статистика не пишется».

    Правило задачи 90 (заказчик: «миграции есть, стата считается, но иногда
    вылезает эта хрень»): предупреждаем ТОЛЬКО если база дважды подряд уверенно
    сказала «не готово». Один сбойный или неполный ответ health — молчим:
    счётчики при этом всё равно пишутся (stats_note/add_stats живут отдельно).
    """
    if not isinstance(first, dict) or not isinstance(second, dict):
        return False
    for state in (first, second):
        if state.get("unknown"):
            return False
        if state.get("ok"):
            return False
    return True


def best_event(supabase_client, user_id, kind: str) -> dict | None:
    """Самый крупный «момент» нужного вида (плашка «Лучший апгрейд»)."""
    uid = _int(user_id, None) if user_id is not None else None
    if uid is None:
        return None
    try:
        rows = (supabase_client.table(EVENTS_TABLE)
                .select("title, amount, meta, created_at")
                .eq("user_id", uid).eq("kind", kind)
                .order("amount", desc=True).limit(1).execute().data) or []
    except Exception:  # noqa: BLE001
        return None
    if not rows:
        return None
    row = rows[0]
    created = row.get("created_at")
    return {"title": row.get("title") or "", "amount": _int(row.get("amount"), 0),
            "meta": row.get("meta") or {},
            "created_at": created.isoformat() if hasattr(created, "isoformat") else created}
