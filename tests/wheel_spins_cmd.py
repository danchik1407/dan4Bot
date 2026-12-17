# -*- coding: utf-8 -*-
"""Задача 132: админская команда выдачи прокруток Колеса Фортуны.

Заказчик: «добавь команду, чтобы я выдавал по одной прокрутке людям в колесе
фортуны». Механику игры НЕ меняем: это те же бонусные прокрутки
(fwheel_bonus_spins), которые уже используют билет и реферал.

Что проверяем:
  1) разбор параметров «прокрутка @user [кол-во] [золотая]» — как его пишет
     админ (русский/латиница, id, ответом на сообщение);
  2) сама выдача: сначала атомарный RPC fwheel_grant_spins, а если миграции
     ещё нет — прямой upsert, который НЕ затирает уже накопленные прокрутки;
  3) команда есть в коде, только для админов, есть в «адм помощь»;
  4) механика колеса не тронута: сектора, веса, суточный лимит, билеты и
     fwheel_spin_tx остались прежними.

Запуск из корня репозитория:
    python3 tests/wheel_spins_cmd.py
"""
import ast
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import fortune_wheel as fw  # noqa: E402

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


bot_src = (ROOT / "bot.py").read_text(encoding="utf-8")
tree = ast.parse(bot_src)


def grab(func_name):
    """Исходник функции из bot.py (чтобы проверять её кодом, а не глазами)."""
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == func_name:
            return ast.get_source_segment(bot_src, node)
    raise AssertionError(f"в bot.py нет функции {func_name}")


print("— разбор команды —")
cases = [
    ("@user", {"count": 1, "kind": "normal", "target": "@user"}),
    ("@user 3", {"count": 3, "kind": "normal", "target": "@user"}),
    ("3", {"count": 3, "kind": "normal", "target": None}),
    ("@user 1 золотая", {"count": 1, "kind": "gold", "target": "@user"}),
    ("@user gold 2", {"count": 2, "kind": "gold", "target": "@user"}),
    ("123456789 2", {"count": 2, "kind": "normal", "target": "123456789"}),
    ("123456789", {"count": 1, "kind": "normal", "target": "123456789"}),
    ("@user обычная", {"count": 1, "kind": "normal", "target": "@user"}),
    ("", {"count": 1, "kind": "normal", "target": None}),
]
for raw, want in cases:
    got = fw.parse_grant_spins_args(raw)
    check(f"«{raw}» → {want}", got == want, got)

check("больше 100 за раз не выдаётся", fw.parse_grant_spins_args("500")["count"] == 100,
      fw.parse_grant_spins_args("500"))
check("ноль превращается в одну прокрутку", fw.parse_grant_spins_args("0")["count"] == 1,
      fw.parse_grant_spins_args("0"))

print("\n— подписи в ответе админу —")
check("1 обычная", fw.grant_spins_text(1) == "1 обычная прокрутка", fw.grant_spins_text(1))
check("3 обычные", fw.grant_spins_text(3) == "3 обычные прокрутки", fw.grant_spins_text(3))
check("5 обычных", fw.grant_spins_text(5) == "5 обычных прокруток", fw.grant_spins_text(5))
check("11 обычных", fw.grant_spins_text(11) == "11 обычных прокруток", fw.grant_spins_text(11))
check("1 золотая", fw.grant_spins_text(1, "gold") == "1 золотая прокрутка")
check("3 золотые", fw.grant_spins_text(3, "gold") == "3 золотые прокрутки")

print("\n— выдача: RPC и запасной upsert —")


class FakeRPC:
    def __init__(self, rows=None, boom=False):
        self.rows = rows
        self.boom = boom
        self.calls = []

    def execute(self):
        if self.boom:
            raise RuntimeError("function public.fwheel_grant_spins does not exist")
        return type("Res", (), {"data": self.rows})()


class FakeTable:
    def __init__(self, store, rows=None):
        self.store = store
        self.rows = rows or []
        self.upserted = None
        self.filters = {}

    def select(self, *_a, **_k):
        return self

    def eq(self, key, value):
        self.filters[key] = value
        return self

    def limit(self, *_a):
        return self

    def execute(self):
        rows = [r for r in self.rows if r.get("user_id") == self.filters.get("user_id")]
        return type("Res", (), {"data": rows if rows else []})()

    def upsert(self, payload, on_conflict=None):
        self.upserted = dict(payload)
        self.store.append(self.upserted)
        return self


class FakeSupabase:
    def __init__(self, bonus_rows=None, rpc_rows=None, rpc_boom=False):
        self.bonus_rows = bonus_rows or []
        self.rpc_rows = rpc_rows
        self.rpc_boom = rpc_boom
        self.upserts = []
        self.rpc_args = None
        self.table_name = None

    def table(self, name):
        self.table_name = name
        assert name == "fwheel_bonus_spins", name
        return FakeTable(self.upserts, self.bonus_rows)

    def rpc(self, name, params):
        assert name == "fwheel_grant_spins", name
        self.rpc_args = params
        return FakeRPC(self.rpc_rows, self.rpc_boom)


def run_grant(fake, uid=555, normal=1, gold=0):
    ns = {"supabase": fake, "logger": type("L", (), {"debug": lambda *a, **k: None})(),
          "datetime": __import__("datetime").datetime,
          "timezone": __import__("datetime").timezone}
    exec(grab("_spin_grant_read_bonus_sync"), ns)     # noqa: S102 — тестовый стенд
    exec(grab("_spin_grant_sync"), ns)                # noqa: S102
    return ns["_spin_grant_sync"](uid, normal, gold)


fake = FakeSupabase(rpc_rows=[{"ok": True, "normal_spins": 4, "gold_spins": 1}])
res = run_grant(fake, normal=1, gold=0)
check("RPC вызывается первым и с правильными аргументами",
      fake.rpc_args == {"p_user_id": 555, "p_normal": 1, "p_gold": 0}, fake.rpc_args)
check("RPC вернул итоги — берём их", res == (4, 1, "rpc"), res)
check("при рабочем RPC прямой upsert не нужен", not fake.upserts, fake.upserts)

fake = FakeSupabase(bonus_rows=[{"user_id": 555, "normal_spins": 2, "gold_spins": 0}],
                    rpc_boom=True)
res = run_grant(fake, normal=1, gold=0)
check("без миграции выдача не падает (запасной upsert)", res == (3, 0, "upsert"), res)
check("запасной путь ПРИБАВЛЯЕТ, а не затирает накопленное",
      fake.upserts and fake.upserts[0]["normal_spins"] == 3, fake.upserts)

fake = FakeSupabase(bonus_rows=[{"user_id": 555, "normal_spins": 0, "gold_spins": 1}],
                    rpc_boom=True)
res = run_grant(fake, normal=0, gold=2)
check("золотые прокрутки тоже прибавляются", res == (0, 3, "upsert"), res)

fake = FakeSupabase(rpc_rows=[{"ok": False, "code": "NOTHING_TO_GRANT"}], rpc_boom=False,
                    bonus_rows=[{"user_id": 555, "normal_spins": 1, "gold_spins": 0}])
try:
    run_grant(fake, normal=0, gold=0)
    raised = ""
except RuntimeError as exc:
    raised = str(exc)
check("ошибку RPC видит админ, а не глушит запасной путь",
      raised == "NOTHING_TO_GRANT", raised)
check("после ошибки RPC в базу ничего не записали", not fake.upserts, fake.upserts)

print("\n— команда в боте —")
check("есть хендлер cmd_admin_grant_spins", "async def cmd_admin_grant_spins" in bot_src)
check("команда /spin", 'Command("spin")' in bot_src)
check("команда /prokrutka", 'Command("prokrutka")' in bot_src)
check("работает по-русски: «прокрутка …»",
      "прокрутка" in grab("_is_spin_grant_command"))
check("только для админов",
      'if not is_admin(message.from_user.id)' in grab("cmd_admin_grant_spins"))
check("поддерживает ответ на сообщение игрока",
      "message.reply_to_message" in grab("cmd_admin_grant_spins"))
check("пишет ровно в таблицу бонусных прокруток", "fwheel_bonus_spins" in bot_src)
check("сообщает итог админу", "Всего у игрока" in grab("cmd_admin_grant_spins"))
check("уведомляет игрока в ЛС", "bot.send_message" in grab("cmd_admin_grant_spins"))
check("команда есть в «адм помощь»",
      "<code>прокрутка @user</code>" in bot_src)

cmd = grab("_is_spin_grant_command")
ns = {"strip_prefix": lambda t: str(t or "").lstrip("!/").strip(),
      "SPIN_GRANT_FIRST_WORDS": __import__("re").search(
          r"SPIN_GRANT_FIRST_WORDS = \((.*?)\)", bot_src, __import__("re").S).group(1)
      .replace("\n", " ").replace('"', "").replace(" ", "").split(",")}
exec(cmd, ns)  # noqa: S102
detect = ns["_is_spin_grant_command"]
for text, want in (("прокрутка @user", True), ("/прокрутка @user 2", True),
                   ("+прокрутка @user", True), ("спин @user", True),
                   ("прокрутки", True), ("прокрутить", False),
                   ("список банов", False), ("выдать капсулу @user рубиновая 3", False)):
    check(f"«{text}» → {want}", detect(text) is want, detect(text))

print("\n— механика колеса не тронута —")
check("секторов по-прежнему 15", fw.SECTOR_COUNT == 15, fw.SECTOR_COUNT)
check("сумма весов по-прежнему 10000", fw.TOTAL_WEIGHT == 10000, fw.TOTAL_WEIGHT)
check("золотой билет — те же 5 крупных секторов", len(fw.GOLD_SECTOR_WEIGHTS) == 5)
check("суточный сброс в UTC+3 остался", fw.WHEEL_TZ.utcoffset(None).total_seconds() == 10800)

migr = (ROOT / "supabase" / "migrations" / "20261228000000_fwheel_grant_spins.sql")
check("миграция с RPC лежит в репозитории", migr.exists())
sql = migr.read_text(encoding="utf-8") if migr.exists() else ""
check("RPC fwheel_grant_spins создаётся", "function public.fwheel_grant_spins(" in sql)
check("выдача атомарная (on conflict do update)", "on conflict (user_id) do update" in sql)
check("новых таблиц не добавлено",
      "create table" not in sql.lower(), sql.lower().count("create table"))
wheel_sql = (ROOT / "supabase" / "migrations" / "20261221000000_fortune_wheel.sql").read_text(encoding="utf-8")
check("старая миграция колеса не изменена (fwheel_spin_tx на месте)",
      "create or replace function public.fwheel_spin_tx(" in wheel_sql)
check("новый SQL не переопределяет механику прокрутки",
      "fwheel_spin_tx" not in sql and "fwheel_activate_ticket" not in sql)

print(f"\nИТОГО: {ok} ok, {fail} fail")
sys.exit(1 if fail else 0)
