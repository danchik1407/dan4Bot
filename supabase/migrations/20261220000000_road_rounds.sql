-- ############################################################################
-- Задача 122. Игра «Перейди дорогу» (Chicken Road): раунды и деньги.
--
-- Зачем таблицы, а не память: Render усыпляет сервис. Раунд, который жил бы в
-- словаре процесса, терялся бы вместе со ставкой. Поэтому состояние раунда
-- лежит в базе, а все движения денег идут ОДНОЙ функцией с блокировкой строки
-- баланса (select … for update) — иначе двойной тап или два воркера списали бы
-- ставку дважды.
--
-- Что здесь:
--   road_rounds  — сам раунд: ставка, сложность, сиды, шаг, множитель, статус;
--   road_actions — журнал действий (id действия), чтобы повтор запроса не
--                  списал и не начислил второй раз;
--   road_start / road_step / road_cashout — три перехода, все с идемпотентностью.
--
-- Файл ИДЕМПОТЕНТНЫЙ: применять можно повторно.
-- Применять: Supabase → SQL Editor → вставить целиком → Run.
-- После применения: NOTIFY pgrst, 'reload schema';
-- ############################################################################

create extension if not exists pgcrypto;

-- --- 1) Раунды ---------------------------------------------------------------
create table if not exists public.road_rounds (
    id               uuid primary key default gen_random_uuid(),
    user_id          bigint not null,
    bet              bigint not null check (bet > 0),
    difficulty       text not null,
    client_seed      text not null default '',
    server_seed      text not null,
    server_seed_hash text not null,
    nonce            bigint not null default 0,
    step             integer not null default 0,          -- сколько шагов прошёл
    mult             numeric(14, 2) not null default 1.00,
    payout           bigint not null default 0,
    status           text not null default 'active'
                     check (status in ('active', 'won', 'lost')),
    created_at       timestamptz not null default now(),
    finished_at      timestamptz
);

-- Один активный раунд на игрока: уникальный индекс, база сама не даст открыть
-- второй (гонка двух вкладок закончится ошибкой, а не двойной ставкой).
create unique index if not exists road_rounds_one_active_idx
    on public.road_rounds (user_id) where status = 'active';
create index if not exists road_rounds_user_idx
    on public.road_rounds (user_id, created_at desc);

-- --- 2) Журнал действий (идемпотентность) -----------------------------------
create table if not exists public.road_actions (
    action_id  text primary key,
    user_id    bigint not null,
    kind       text not null,
    created_at timestamptz not null default now()
);
create index if not exists road_actions_user_idx
    on public.road_actions (user_id, created_at desc);

-- --- 3) RLS: с клиента напрямую не читается --------------------------------
-- Клиент ходит только через сервер (service key в переменных Render). Политику
-- даём ровно service_role, anon/authenticated не видят ни строки.
alter table public.road_rounds  enable row level security;
alter table public.road_actions enable row level security;
drop policy if exists road_rounds_service on public.road_rounds;
create policy road_rounds_service on public.road_rounds
    for all to service_role using (true) with check (true);
drop policy if exists road_actions_service on public.road_actions;
create policy road_actions_service on public.road_actions
    for all to service_role using (true) with check (true);

-- --- 4) Старт раунда --------------------------------------------------------
-- Списывает ставку и открывает раунд. Возвращает новый баланс.
-- Повторный вызов с тем же action_id денег не трогает (replayed).
create or replace function public.road_start(
    p_user_id          bigint,
    p_action_id        text,
    p_bet              bigint,
    p_difficulty       text,
    p_client_seed      text,
    p_server_seed      text,
    p_server_seed_hash text,
    p_nonce            bigint default 0
)
returns table (ok boolean, code text, round_id uuid, coins bigint,
               step integer, status text)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_row_id bigint;
    v_coins  bigint;
    v_round  public.road_rounds;
    v_level  integer;
begin
    -- Идемпотентность: то же действие уже применяли — отдаём состояние как есть.
    insert into public.road_actions (action_id, user_id, kind)
    values (p_action_id, p_user_id, 'start')
    on conflict (action_id) do nothing;
    get diagnostics v_level = row_count;
    if v_level = 0 then
        select r.* into v_round from public.road_rounds r
         where r.user_id = p_user_id order by r.created_at desc limit 1;
        select u.coins into v_coins from public.users u
         where u.user_id = p_user_id order by u.coins desc nulls last limit 1;
        return query select true, 'replayed'::text, v_round.id,
                            coalesce(v_coins, 0), coalesce(v_round.step, 0),
                            coalesce(v_round.status, 'none');
        return;
    end if;

    if exists (select 1 from public.road_rounds r
                where r.user_id = p_user_id and r.status = 'active') then
        return query select false, 'ACTIVE_ROUND'::text, null::uuid,
                            null::bigint, null::integer, null::text;
        return;
    end if;

    if p_bet is null or p_bet <= 0 then
        return query select false, 'BAD_BET'::text, null::uuid, null::bigint,
                            null::integer, null::text;
        return;
    end if;

    -- Блокируем ИМЕННО ту строку, которую игрок видит (максимум коинов):
    -- в базе бывают старые дубли профиля.
    select u.id, coalesce(u.coins, 0) into v_row_id, v_coins
      from public.users u
     where u.user_id = p_user_id
     order by coalesce(u.coins, 0) desc, u.id asc
     limit 1
       for update;

    if v_row_id is null then
        return query select false, 'NO_USER'::text, null::uuid, null::bigint,
                            null::integer, null::text;
        return;
    end if;
    if v_coins < p_bet then
        return query select false, 'NO_MONEY'::text, null::uuid, v_coins,
                            null::integer, null::text;
        return;
    end if;

    update public.users set coins = v_coins - p_bet where id = v_row_id;

    insert into public.road_rounds as r
        (user_id, bet, difficulty, client_seed, server_seed, server_seed_hash, nonce)
    values (p_user_id, p_bet, p_difficulty, coalesce(p_client_seed, ''),
            p_server_seed, p_server_seed_hash, coalesce(p_nonce, 0))
    returning r.id into v_round.id;

    return query select true, null::text, v_round.id, v_coins - p_bet, 0, 'active'::text;
end;
$$;

-- --- 5) Шаг ----------------------------------------------------------------
-- p_died = true — раунд проигран (ставка уже списана, выплаты нет).
-- p_died = false — шаг пройден, множитель обновляем.
create or replace function public.road_step(
    p_user_id   bigint,
    p_action_id text,
    p_round_id  uuid,
    p_died      boolean,
    p_mult      numeric default 1.00
)
returns table (ok boolean, code text, step integer, status text, mult numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_level integer;
    v_step  integer;
    v_status text;
    v_mult  numeric;
    v_owner bigint;
begin
    insert into public.road_actions (action_id, user_id, kind)
    values (p_action_id, p_user_id, 'step')
    on conflict (action_id) do nothing;
    get diagnostics v_level = row_count;
    if v_level = 0 then
        select r.step, r.status, r.mult into v_step, v_status, v_mult
          from public.road_rounds r
         where r.id = p_round_id and r.user_id = p_user_id;
        return query select true, 'replayed'::text, v_step, v_status, v_mult;
        return;
    end if;

    update public.road_rounds r
       set step        = case when p_died then r.step else r.step + 1 end,
           mult        = case when p_died then r.mult else coalesce(p_mult, r.mult) end,
           status      = case when p_died then 'lost' else 'active' end,
           finished_at = case when p_died then now() else null end
     where r.id = p_round_id and r.user_id = p_user_id and r.status = 'active'
    returning r.step, r.status, r.mult into v_step, v_status, v_mult;

    if v_step is null then
        -- Раунд уже закрыт (или не его): денег не трогаем, клиент получит правду.
        select r.user_id into v_owner from public.road_rounds r where r.id = p_round_id;
        return query select false,
                            (case when v_owner is null then 'NO_ROUND'
                                  else 'ROUND_CLOSED' end)::text,
                            null::integer, null::text, null::numeric;
        return;
    end if;

    return query select true, null::text, v_step, v_status, v_mult;
end;
$$;

-- --- 6) Вывод --------------------------------------------------------------
-- Считает выплату из ставки и множителя РАУНДА (клиент ничего не присылает),
-- закрывает раунд и зачисляет коины той же строкой баланса.
create or replace function public.road_cashout(
    p_user_id   bigint,
    p_action_id text,
    p_round_id  uuid,
    p_max_payout bigint default 1000000
)
returns table (ok boolean, code text, payout bigint, coins bigint, mult numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_level  integer;
    v_round  public.road_rounds;
    v_payout bigint;
    v_row_id bigint;
    v_coins  bigint;
begin
    insert into public.road_actions (action_id, user_id, kind)
    values (p_action_id, p_user_id, 'cashout')
    on conflict (action_id) do nothing;
    get diagnostics v_level = row_count;
    if v_level = 0 then
        select r.payout, r.mult into v_payout, v_round.mult
          from public.road_rounds r
         where r.id = p_round_id and r.user_id = p_user_id;
        select u.coins into v_coins from public.users u
         where u.user_id = p_user_id order by u.coins desc nulls last limit 1;
        return query select true, 'replayed'::text, coalesce(v_payout, 0),
                            coalesce(v_coins, 0), v_round.mult;
        return;
    end if;

    select r.* into v_round from public.road_rounds r
     where r.id = p_round_id and r.user_id = p_user_id
       for update;

    if v_round.id is null then
        return query select false, 'NO_ROUND'::text, null::bigint, null::bigint, null::numeric;
        return;
    end if;
    if v_round.status <> 'active' then
        return query select false, 'ROUND_CLOSED'::text, v_round.payout,
                            null::bigint, v_round.mult;
        return;
    end if;
    if v_round.step <= 0 then
        return query select false, 'NOTHING_TO_TAKE'::text, null::bigint, null::bigint, v_round.mult;
        return;
    end if;

    v_payout := least(floor(v_round.bet * v_round.mult)::bigint, coalesce(p_max_payout, 1000000));

    update public.road_rounds r
       set status = 'won', payout = v_payout, finished_at = now()
     where r.id = v_round.id;

    select u.id, coalesce(u.coins, 0) into v_row_id, v_coins
      from public.users u
     where u.user_id = p_user_id
     order by coalesce(u.coins, 0) desc, u.id asc
     limit 1
       for update;

    if v_row_id is null then
        -- Раунд закрыт, но баланс не найден: отдаём выплату как «не начислено»,
        -- чтобы игрок не думал, что деньги пришли.
        return query select false, 'NO_USER'::text, v_payout, null::bigint, v_round.mult;
        return;
    end if;

    update public.users set coins = v_coins + v_payout where id = v_row_id;

    return query select true, null::text, v_payout, v_coins + v_payout, v_round.mult;
end;
$$;

-- --- 7) Гранты -------------------------------------------------------------
-- Роли anon/authenticated в Supabase есть всегда, но миграцию могут прогнать и
-- на голом PostgreSQL — там их нет, и `grant … to anon` упадёт.
do $$
declare
    r text;
begin
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('grant execute on function public.road_start(bigint, text, bigint, text, text, text, text, bigint) to %I', r);
            execute format('grant execute on function public.road_step(bigint, text, uuid, boolean, numeric) to %I', r);
            execute format('grant execute on function public.road_cashout(bigint, text, uuid, bigint) to %I', r);
        end if;
    end loop;
end
$$;
