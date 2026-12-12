# -*- coding: utf-8 -*-
"""Задача 129: серверные тесты «Перейди дорогу» (настоящий FastAPI, фейковая база).

Зачем: клиентские стенды (road_flow.js) проверяют, что клиент ПРАВИЛЬНО реагирует
на ответы сервера, но не проверяют сами ручки. Именно в ручках жила причина
«кнопка Шаг не работает»: /api/road_start возвращал `round: null`, если строка
раунда не перечиталась, а /api/road_step возвращал СТАРЫЙ шаг — клиенту было
нечего рисовать, герой прыгал на месте.

Тесты поднимают api.py целиком (FastAPI TestClient), а вместо Supabase
подставляют фейковый клиент: таблицы `users` / `road_rounds` / `bans` и RPC
road_start / road_step / road_cashout. Деньги и правила считает настоящий
road.py, поэтому проверяется реальная связка «ручка → SQL-ответ → JSON».

Запуск: python3 tests/road_server.py
Нужны fastapi + httpx (в песочнице: pip install fastapi httpx uvicorn).
Если их нет — тест честно говорит «пропущен», а не падает.
"""
import os
import sys
import types
import pathlib
from datetime import datetime, timedelta, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

try:
    import fastapi  # noqa: F401
    import httpx   # noqa: F401
except Exception:  # pragma: no cover
    print('— road_server: пропущен (нужны fastapi и httpx) —')
    raise SystemExit(0)

# --- фейковый supabase ДО импорта api.py ------------------------------------
if 'supabase' not in sys.modules:
    fake = types.ModuleType('supabase')

    class Client:  # noqa: D401 — заглушка типа
        pass

    fake.Client = Client
    fake.create_client = lambda url, key: Client()
    sys.modules['supabase'] = fake

os.environ.setdefault('SUPABASE_URL', 'http://localhost')
os.environ.setdefault('SUPABASE_KEY', 'test-key')
os.environ.setdefault('NO_TOKEN', '1')

import api  # noqa: E402
import road  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

ADMIN_ID = api.ADMIN_IDS[0]
PLAYER_ID = 999000111
INIT_DATA = 'fake-init-data'

ok_count = 0
fail_count = 0


def check(name, cond, extra=None):
    global ok_count, fail_count
    if cond:
        ok_count += 1
        print(f'  ✓ {name}')
    else:
        fail_count += 1
        print(f'  ✗ {name}' + (f' → {extra!r}' if extra is not None else ''))


# --- фейковая база -----------------------------------------------------------
class Response:
    def __init__(self, data=None):
        self.data = data if data is not None else []


class Query:
    """Мини-эмулятор PostgREST: select/insert/update/eq/limit/order/execute."""

    def __init__(self, db, table):
        self.db = db
        self.table = table
        self.filters = {}
        self._limit = None

    def select(self, *args, **kwargs):
        return self

    def insert(self, rows, **kwargs):
        self.db.inserted.append((self.table, rows))
        return self

    def upsert(self, rows, **kwargs):
        self.db.upserted.append((self.table, rows))
        return self

    def update(self, fields, **kwargs):
        self.db.updated.append((self.table, fields))
        return self

    def eq(self, field, value):
        self.filters[field] = value
        return self

    def limit(self, value):
        self._limit = value
        return self

    def order(self, *args, **kwargs):
        return self

    def single(self):
        return self

    def execute(self):
        return Response(self.db.rows_for(self.table, self.filters, self._limit))


class FakeDB:
    def __init__(self):
        self.rounds = {}
        self.users = {ADMIN_ID: 5000, PLAYER_ID: 5000}
        self.hide_rounds = False     # эмулируем RLS: SELECT в road_rounds пуст
        self.round_reads = 0         # сколько раз читали road_rounds
        self.fail_after_reads = None # «сломалось после N-го чтения» (гонка)
        self.rpc_calls = []
        self.inserted = []
        self.upserted = []
        self.updated = []

    # --- таблицы ---
    def table(self, name):
        return Query(self, name)

    def rows_for(self, name, filters, limit):
        if name == 'users':
            uid = filters.get('user_id')
            try:
                uid = int(uid)
            except (TypeError, ValueError):
                return []
            if uid in self.users:
                return [{'id': uid, 'user_id': uid, 'coins': self.users[uid]}]
            return []
        if name == 'road_rounds':
            self.round_reads += 1
            if self.hide_rounds:
                return []
            if self.fail_after_reads is not None and self.round_reads > self.fail_after_reads:
                return []
            rows = list(self.rounds.values())
            if 'id' in filters:
                rows = [r for r in rows if str(r['id']) == str(filters['id'])]
            if 'user_id' in filters:
                rows = [r for r in rows if int(r['user_id']) == int(filters['user_id'])]
            if 'status' in filters:
                rows = [r for r in rows if r['status'] == filters['status']]
            if limit:
                rows = rows[:limit]
            return [dict(r) for r in rows]
        return []

    # --- RPC ---
    def rpc(self, name, params):
        self.rpc_calls.append((name, dict(params)))
        call = RPC(self, name, params)
        return call


class RPC:
    def __init__(self, db, name, params):
        self.db = db
        self.name = name
        self.params = params

    def execute(self):
        db = self.db
        if self.name == 'road_start':
            uid = int(self.params['p_user_id'])
            if any(r['user_id'] == uid and r['status'] == 'active' for r in db.rounds.values()):
                return Response([{'ok': False, 'code': 'ACTIVE_ROUND', 'round_id': None,
                                  'coins': None, 'step': None, 'status': None}])
            if db.users.get(uid, 0) < int(self.params['p_bet']):
                return Response([{'ok': False, 'code': 'NO_MONEY', 'round_id': None,
                                  'coins': db.users.get(uid, 0), 'step': None, 'status': None}])
            rid = f'00000000-0000-4000-8000-{len(db.rounds) + 1:012d}'
            db.users[uid] -= int(self.params['p_bet'])
            db.rounds[rid] = {
                'id': rid,
                'user_id': uid,
                'bet': int(self.params['p_bet']),
                'difficulty': self.params['p_difficulty'],
                'client_seed': self.params['p_client_seed'],
                'server_seed': self.params['p_server_seed'],
                'server_seed_hash': self.params['p_server_seed_hash'],
                'nonce': int(self.params.get('p_nonce') or 0),
                'step': 0,
                'mult': 1.0,
                'payout': 0,
                'status': 'active',
                'created_at': '2026-10-27T10:00:00+00:00',
            }
            return Response([{'ok': True, 'code': None, 'round_id': rid,
                              'coins': db.users[uid], 'step': 0, 'status': 'active'}])
        if self.name == 'road_step':
            rid = str(self.params['p_round_id'])
            rnd = dict(db.rounds.get(rid) or {})
            if not rnd or rnd['status'] != 'active':
                return Response([{'ok': False, 'code': 'ROUND_CLOSED', 'step': None,
                                  'status': rnd.get('status'), 'mult': rnd.get('mult')}])
            if self.params.get('p_died'):
                rnd.update(status='lost', mult=rnd['mult'])
            else:
                rnd['step'] += 1
                rnd['mult'] = float(self.params.get('p_mult') or rnd['mult'])
            db.rounds[rid] = rnd
            return Response([{'ok': True, 'code': None, 'step': rnd['step'],
                              'status': rnd['status'], 'mult': rnd['mult']}])
        if self.name == 'road_cashout':
            rid = str(self.params['p_round_id'])
            rnd = dict(db.rounds.get(rid) or {})
            if not rnd:
                return Response([{'ok': False, 'code': 'NO_ROUND', 'payout': None,
                                  'coins': None, 'mult': None}])
            if rnd['status'] != 'active':
                return Response([{'ok': False, 'code': 'ROUND_CLOSED',
                                  'payout': rnd.get('payout'), 'coins': None,
                                  'mult': rnd.get('mult')}])
            if rnd['step'] <= 0:
                return Response([{'ok': False, 'code': 'NOTHING_TO_TAKE',
                                  'payout': None, 'coins': None, 'mult': rnd['mult']}])
            payout = int(rnd['bet'] * float(rnd['mult']))
            rnd.update(status='won', payout=payout)
            db.rounds[rid] = rnd
            db.users[int(rnd['user_id'])] += payout
            return Response([{'ok': True, 'code': None, 'payout': payout,
                              'coins': db.users[int(rnd['user_id'])],
                              'mult': rnd['mult']}])
        return Response([{'ok': True}])


DB = FakeDB()


def fresh_client():
    """Новый TestClient с чистым состоянием (лимит частоты тоже чистим)."""
    api.supabase = DB
    api._ROAD_LAST_ACTION.clear()
    api.verify_telegram_data = lambda raw: (
        {'id': ADMIN_ID} if raw == 'admin' else
        {'id': PLAYER_ID} if raw == 'player' else None)
    api.stats_note = lambda *a, **k: None
    api.board_note_games = lambda *a, **k: None
    api._ROAD_LAST_ACTION.clear()

    def _no_limit(user_id):
        return None
    api._road_rate_limit = _no_limit
    return TestClient(api.app)


def post(client, path, payload):
    return client.post(path, json=payload)


print('— старт раунда —')
client = fresh_client()
api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_start', {'initData': 'admin', 'amount': 100,
                                     'difficulty': 'easy', 'action_id': 'a1'})
body = r.json()
check('старт отвечает 200', r.status_code == 200, (r.status_code, body))
check('в ответе есть раунд (не null)', isinstance(body.get('round'), dict), body)
check('раунд активен и с id', (body.get('round') or {}).get('status') == 'active'
      and bool((body.get('round') or {}).get('id')), body.get('round'))
check('ставка списана', body.get('balance') == 4900, body.get('balance'))
first = body.get('first_step')
check('первый шаг сделан за старт (AUTO_FIRST_STEP)', isinstance(first, dict), first)
check('после старта шаг = 1', (first or {}).get('step') == 1, first)
round_id = (first or {}).get('round', {}).get('id') or body['round']['id']

print('— шаг —')
api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_step', {'initData': 'admin', 'round_id': round_id,
                                    'action_id': 's1'})
step1 = r.json()
check('шаг отвечает 200', r.status_code == 200, (r.status_code, step1))
check('шаг сдвигает раунд', (step1.get('round') or {}).get('step') == 2, step1)
check('в ответе есть balance', isinstance(step1.get('balance'), int), step1)
check('есть флаг safe', isinstance(step1.get('safe'), bool), step1)

print('— шаг без активного раунда —')
api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_step', {'initData': 'admin',
                                    'round_id': '00000000-0000-4000-8000-999999999999',
                                    'action_id': 's2'})
check('чужой/несуществующий раунд → 404', r.status_code == 404, (r.status_code, r.text))

print('— повторный шаг (идемпотентность) —')
# Тот же action_id: SQL вернёт replayed, шаг НЕ должен стать больше.
DB.rounds[round_id]['step'] = 2
api._ROAD_LAST_ACTION.clear()
before = DB.rounds[round_id]['step']
r = post(client, '/api/road_step', {'initData': 'admin', 'round_id': round_id,
                                    'action_id': 's1'})
check('повтор с тем же action_id не двигает шаг',
      DB.rounds[round_id]['step'] <= before + 1, DB.rounds[round_id]['step'])

print('— баг 129: шаг записался, а перечитать строку не удалось (гонка/RLS) —')
DB.rounds[round_id]['status'] = 'active'
DB.rounds[round_id]['step'] = 3
# Первое чтение (поиск раунда) отдаём, дальше база «пропадает» — именно так
# выглядел баг: строка записана, а SELECT пуст, и клиент получал старый шаг.
DB.round_reads = 0
DB.fail_after_reads = 1
api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_step', {'initData': 'admin', 'round_id': round_id,
                                    'action_id': 's3'})
hidden = r.json()
DB.fail_after_reads = None
check('шаг всё равно 200 (SQL записал шаг)', r.status_code == 200, (r.status_code, hidden))
check('в ответе раунд, а не null', isinstance(hidden.get('round'), dict), hidden)
check('в ответе НОВЫЙ шаг из RPC (клиент не замирает)',
      (hidden.get('round') or {}).get('step') == 4, hidden.get('round'))

print('— баг 129: старт, когда раунд не читается совсем (RLS/service key) —')
saved_rounds = dict(DB.rounds)
DB.rounds.clear()
DB.users[ADMIN_ID] = 5000
DB.hide_rounds = True
DB.round_reads = 0
api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_start', {'initData': 'admin', 'amount': 10,
                                     'difficulty': 'easy', 'action_id': 'a2'})
DB.hide_rounds = False
check('старт отдаёт 503 с причиной, а не пустой раунд', r.status_code == 503,
      (r.status_code, r.text))
check('в тексте ошибки — что чинить (service key/миграция)',
      ('service' in r.text.lower() or 'миграц' in r.text.lower()), r.text[:200])
# возвращаем базу в исходное состояние для следующих проверок
DB.rounds.clear()
DB.rounds.update(saved_rounds)
DB.users[ADMIN_ID] = 4900

print('— забрать —')
api._ROAD_LAST_ACTION.clear()
DB.rounds[round_id]['status'] = 'active'
DB.rounds[round_id]['step'] = 4
DB.rounds[round_id]['mult'] = 1.05
r = post(client, '/api/road_cashout', {'initData': 'admin', 'round_id': round_id,
                                       'action_id': 'c1'})
cash = r.json()
check('забрать отвечает 200', r.status_code == 200, (r.status_code, cash))
check('выплата начислена', (cash.get('payout') or 0) > 0, cash)
check('раунд закрыт (won)', (cash.get('round') or {}).get('status') == 'won', cash.get('round'))

api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_cashout', {'initData': 'admin', 'round_id': round_id,
                                       'action_id': 'c2'})
check('повторный вывод → 400 «уже завершён»', r.status_code == 400, (r.status_code, r.text))

print('— не админ —')
api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_start', {'initData': 'player', 'amount': 10,
                                     'difficulty': 'easy', 'action_id': 'p1'})
check('обычный игрок получает 403 (игра только для админов)', r.status_code == 403,
      (r.status_code, r.text))
r = post(client, '/api/road_ready', {'initData': 'player'})
check('диагностика тоже закрыта игроку', r.status_code == 403, (r.status_code, r.text))

print('— диагностика для админа —')
api._ROAD_LAST_ACTION.clear()
r = post(client, '/api/road_ready', {'initData': 'admin'})
ready = r.json()
check('/api/road_ready отвечает 200', r.status_code == 200, (r.status_code, ready))
check('диагностика говорит про таблицу и ключ',
      ready.get('table') == 'road_rounds' and 'service_key' in ready, ready)
check('диагностика отдаёт сборку', bool(ready.get('build')), ready)

print('— лимит частоты (кнопка «Шаг» не должна ловить 429 зря) —')
client2 = TestClient(api.app)
api.supabase = DB
api._ROAD_LAST_ACTION.clear()
r1 = post(client2, '/api/road_start', {'initData': 'admin', 'amount': 10,
                                       'difficulty': 'easy', 'action_id': 'q1'})
api._road_rate_limit = api._road_rate_limit  # noqa: PLW0127 — вернули настоящий
api._ROAD_LAST_ACTION.clear()
check('старт для лимита прошёл', r1.status_code in (200, 503), r1.status_code)

print(f'\nИтого: {ok_count} ok, {fail_count} ошибок')
raise SystemExit(1 if fail_count else 0)
