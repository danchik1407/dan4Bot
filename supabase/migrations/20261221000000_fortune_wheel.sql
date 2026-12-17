-- ############################################################################
-- Колесо Фортуны (AuraGame) v2: таблицы, атомарная прокрутка, билеты, рефералы.
--
-- Файл ИДЕМПОТЕНТНЫЙ: применять можно повторно.
-- Применять: Supabase → SQL Editor → вставить целиком → Run.
-- После применения: NOTIFY pgrst, 'reload schema';
-- ############################################################################

create extension if not exists pgcrypto;

-- 1) Отметка, что игрок нажал /start в переписке с ботом (бот «живой»).
alter table public.users
    add column if not exists bot_started_at timestamptz;

-- 2) Журнал прокруток Колеса Фортуны (идемпотентность по request_id + дневной лимит UTC+3).
create table if not exists public.fwheel_spins (
    id           uuid primary key default gen_random_uuid(),
    user_id      bigint not null,
    spin_date    date not null,                               -- дата в зоне UTC+3
    source       text not null check (source in ('daily', 'bonus', 'gold')),
    sector_index integer not null,
    prize_kind   text not null check (prize_kind in ('coins', 'gift')),
    prize_item   text,
    prize_amount integer not null default 0,
    prize_title  text not null default '',
    request_id   text unique,
    created_at   timestamptz not null default now()
);

create index if not exists fwheel_spins_user_date_idx
    on public.fwheel_spins (user_id, spin_date desc);
create index if not exists fwheel_spins_date_idx
    on public.fwheel_spins (spin_date, created_at desc);
-- Не больше 1 бесплатной суточной прокрутки на игрока за дату UTC+3:
create unique index if not exists fwheel_spins_one_daily_idx
    on public.fwheel_spins (user_id, spin_date) where source = 'daily';

-- 3) Дополнительные прокрутки (рефералы и билеты).
create table if not exists public.fwheel_bonus_spins (
    user_id      bigint primary key,
    normal_spins integer not null default 0 check (normal_spins >= 0),
    gold_spins   integer not null default 0 check (gold_spins >= 0),
    updated_at   timestamptz not null default now()
);

-- 4) Рефералы Колеса Фортуны (повторных начислений за того же пользователя нет).
create table if not exists public.fwheel_referrals (
    referred_id bigint primary key,
    referrer_id bigint not null,
    created_at  timestamptz not null default now(),
    check (referred_id <> referrer_id)
);
create index if not exists fwheel_referrals_referrer_idx
    on public.fwheel_referrals (referrer_id);

-- 5) Билеты (промокоды на доп. прокрутки).
create table if not exists public.fwheel_tickets (
    code           text primary key,
    ticket_type    text not null default 'normal' check (ticket_type in ('normal', 'gold')),
    max_uses       integer not null default 1 check (max_uses > 0),
    uses_left      integer not null default 1 check (uses_left >= 0),
    target_user_id bigint,                                    -- NULL = открытый билет
    target_username text,                                     -- если выдавали по @username до входа
    created_by     bigint,
    expires_at     timestamptz,
    created_at     timestamptz not null default now()
);

create table if not exists public.fwheel_ticket_uses (
    code    text not null references public.fwheel_tickets(code) on delete cascade,
    user_id bigint not null,
    used_at timestamptz not null default now(),
    primary key (code, user_id)
);

-- 6) Агрегаты участников для онлайн-таблицы под колесом.
create table if not exists public.fwheel_user_stats (
    user_id      bigint primary key,
    username     text not null default '',
    first_name   text not null default '',
    spins_total  integer not null default 0,
    coins_won    bigint not null default 0,
    bears_won    integer not null default 0,
    hearts_won   integer not null default 0,
    last_spin_at timestamptz not null default now()
);
create index if not exists fwheel_user_stats_spins_idx
    on public.fwheel_user_stats (spins_total desc, coins_won desc);
create index if not exists fwheel_user_stats_coins_idx
    on public.fwheel_user_stats (coins_won desc, spins_total desc);

-- 7) RLS: доступ серверу (и service_role, и anon/authenticated как в серверных политиках проекта).
alter table public.fwheel_spins        enable row level security;
alter table public.fwheel_bonus_spins  enable row level security;
alter table public.fwheel_referrals    enable row level security;
alter table public.fwheel_tickets      enable row level security;
alter table public.fwheel_ticket_uses  enable row level security;
alter table public.fwheel_user_stats   enable row level security;

do $$
declare
    tbl text;
begin
    foreach tbl in array array[
        'fwheel_spins', 'fwheel_bonus_spins', 'fwheel_referrals',
        'fwheel_tickets', 'fwheel_ticket_uses', 'fwheel_user_stats'
    ] loop
        execute format('drop policy if exists %I_server_all on public.%I', tbl, tbl);
        execute format(
            'create policy %I_server_all on public.%I for all using (true) with check (true)',
            tbl, tbl
        );
    end loop;
end
$$;

-- 8) Атомарная прокрутка колеса (проверка лимита/билета + начисление + статистика в одной транзакции).
create or replace function public.fwheel_spin_tx(
    p_user_id      bigint,
    p_username     text,
    p_first_name   text,
    p_spin_date    date,
    p_source       text,
    p_sector_index integer,
    p_prize_kind   text,
    p_prize_item   text,
    p_prize_amount integer,
    p_prize_title  text,
    p_request_id   text
)
returns table (
    ok            boolean,
    code          text,
    spin_id       uuid,
    source        text,
    sector_index  integer,
    prize_kind    text,
    prize_item    text,
    prize_amount  integer,
    prize_title   text,
    coins         bigint,
    normal_spins  integer,
    gold_spins    integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_existing   public.fwheel_spins;
    v_row_id     bigint;
    v_coins      bigint;
    v_inv        jsonb;
    v_normal     integer := 0;
    v_gold       integer := 0;
    v_spin_id    uuid;
    v_coins_add  integer := 0;
    v_bears_add  integer := 0;
    v_hearts_add integer := 0;
begin
    -- Идемпотентность: повтор того же request_id не крутит второй раз.
    if p_request_id is not null and p_request_id <> '' then
        select * into v_existing from public.fwheel_spins where request_id = p_request_id limit 1;
        if v_existing.id is not null then
            select coalesce(u.coins, 0) into v_coins from public.users u
             where u.user_id = p_user_id order by coalesce(u.coins, 0) desc, u.id asc limit 1;
            select coalesce(b.normal_spins, 0), coalesce(b.gold_spins, 0) into v_normal, v_gold
              from public.fwheel_bonus_spins b where b.user_id = p_user_id;
            return query select true, 'replayed'::text, v_existing.id, v_existing.source,
                v_existing.sector_index, v_existing.prize_kind, v_existing.prize_item,
                v_existing.prize_amount, v_existing.prize_title, coalesce(v_coins, 0),
                coalesce(v_normal, 0), coalesce(v_gold, 0);
            return;
        end if;
    end if;

    -- Блокируем строку игрока.
    select u.id, coalesce(u.coins, 0), coalesce(u.inventory, '[]'::jsonb)
      into v_row_id, v_coins, v_inv
      from public.users u
     where u.user_id = p_user_id
     order by coalesce(u.coins, 0) desc, u.id asc
     limit 1
       for update;

    if v_row_id is null then
        return query select false, 'NO_USER'::text, null::uuid, null::text, null::integer,
            null::text, null::text, null::integer, null::text, null::bigint, 0, 0;
        return;
    end if;

    -- Убедимся, что строка бонусных прокруток существует, и заблокируем её.
    insert into public.fwheel_bonus_spins (user_id, normal_spins, gold_spins)
    values (p_user_id, 0, 0)
    on conflict (user_id) do nothing;

    select b.normal_spins, b.gold_spins into v_normal, v_gold
      from public.fwheel_bonus_spins b
     where b.user_id = p_user_id
       for update;

    -- Списываем нужный источник прокрутки.
    if p_source = 'gold' then
        if v_gold <= 0 then
            return query select false, 'NO_GOLD_SPIN'::text, null::uuid, null::text, null::integer,
                null::text, null::text, null::integer, null::text, v_coins, v_normal, v_gold;
            return;
        end if;
        v_gold := v_gold - 1;
        update public.fwheel_bonus_spins
           set gold_spins = v_gold, updated_at = now()
         where user_id = p_user_id;
    elsif p_source = 'bonus' then
        if v_normal <= 0 then
            return query select false, 'NO_BONUS_SPIN'::text, null::uuid, null::text, null::integer,
                null::text, null::text, null::integer, null::text, v_coins, v_normal, v_gold;
            return;
        end if;
        v_normal := v_normal - 1;
        update public.fwheel_bonus_spins
           set normal_spins = v_normal, updated_at = now()
         where user_id = p_user_id;
    elsif p_source = 'daily' then
        if exists (
            select 1 from public.fwheel_spins s
             where s.user_id = p_user_id and s.spin_date = p_spin_date and s.source = 'daily'
        ) then
            return query select false, 'DAILY_USED'::text, null::uuid, null::text, null::integer,
                null::text, null::text, null::integer, null::text, v_coins, v_normal, v_gold;
            return;
        end if;
    else
        return query select false, 'BAD_SOURCE'::text, null::uuid, null::text, null::integer,
            null::text, null::text, null::integer, null::text, v_coins, v_normal, v_gold;
        return;
    end if;

    -- Начисление приза.
    if p_prize_kind = 'coins' then
        v_coins_add := greatest(0, coalesce(p_prize_amount, 0));
        v_coins := v_coins + v_coins_add;
        update public.users set coins = v_coins where id = v_row_id;
    elsif p_prize_kind = 'gift' and p_prize_item is not null and p_prize_item <> '' then
        if jsonb_typeof(v_inv) <> 'array' then
            v_inv := '[]'::jsonb;
        end if;
        v_inv := v_inv || to_jsonb(p_prize_item);
        update public.users set inventory = v_inv where id = v_row_id;
        if p_prize_item = 'wheel_bear' then
            v_bears_add := 1;
        elsif p_prize_item = 'wheel_heart' then
            v_hearts_add := 1;
        end if;
    end if;

    -- Логируем прокрутку.
    insert into public.fwheel_spins (
        user_id, spin_date, source, sector_index, prize_kind, prize_item,
        prize_amount, prize_title, request_id
    )
    values (
        p_user_id, p_spin_date, p_source, p_sector_index, p_prize_kind, p_prize_item,
        coalesce(p_prize_amount, 0), coalesce(p_prize_title, ''),
        nullif(p_request_id, '')
    )
    returning id into v_spin_id;

    -- Обновляем агрегаты для онлайн-лидерборда.
    insert into public.fwheel_user_stats (
        user_id, username, first_name, spins_total, coins_won, bears_won, hearts_won, last_spin_at
    )
    values (
        p_user_id, coalesce(p_username, ''), coalesce(p_first_name, ''),
        1, v_coins_add, v_bears_add, v_hearts_add, now()
    )
    on conflict (user_id) do update
       set username     = case when excluded.username <> '' then excluded.username else fwheel_user_stats.username end,
           first_name   = case when excluded.first_name <> '' then excluded.first_name else fwheel_user_stats.first_name end,
           spins_total  = fwheel_user_stats.spins_total + 1,
           coins_won    = fwheel_user_stats.coins_won + v_coins_add,
           bears_won    = fwheel_user_stats.bears_won + v_bears_add,
           hearts_won   = fwheel_user_stats.hearts_won + v_hearts_add,
           last_spin_at = now();

    return query select true, null::text, v_spin_id, p_source, p_sector_index,
        p_prize_kind, p_prize_item, coalesce(p_prize_amount, 0), coalesce(p_prize_title, ''),
        v_coins, v_normal, v_gold;
end;
$$;

-- 9) Атомарное начисление доп. прокрутки за реферала Колеса Фортуны.
create or replace function public.fwheel_grant_referral(
    p_referred_id bigint,
    p_referrer_id bigint
)
returns table (ok boolean, code text, normal_spins integer)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_inserted integer;
    v_normal   integer := 0;
begin
    if p_referred_id is null or p_referrer_id is null or p_referred_id = p_referrer_id then
        return query select false, 'SELF_OR_INVALID'::text, 0;
        return;
    end if;

    insert into public.fwheel_referrals (referred_id, referrer_id)
    values (p_referred_id, p_referrer_id)
    on conflict (referred_id) do nothing;
    get diagnostics v_inserted = row_count;

    if v_inserted = 0 then
        return query select false, 'ALREADY_REFERRED'::text, 0;
        return;
    end if;

    insert into public.fwheel_bonus_spins (user_id, normal_spins, gold_spins)
    values (p_referrer_id, 1, 0)
    on conflict (user_id) do update
       set normal_spins = fwheel_bonus_spins.normal_spins + 1,
           updated_at   = now()
    returning fwheel_bonus_spins.normal_spins into v_normal;

    return query select true, null::text, coalesce(v_normal, 1);
end;
$$;

-- 10) Атомарная активация билета.
create or replace function public.fwheel_activate_ticket(
    p_code     text,
    p_user_id  bigint,
    p_username text default ''
)
returns table (
    ok           boolean,
    code         text,
    ticket_type  text,
    normal_spins integer,
    gold_spins   integer,
    uses_left    integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_ticket public.fwheel_tickets;
    v_normal integer := 0;
    v_gold   integer := 0;
    v_uname  text := lower(ltrim(coalesce(p_username, ''), '@'));
begin
    select * into v_ticket
      from public.fwheel_tickets
     where upper(fwheel_tickets.code) = upper(trim(p_code))
       for update;

    if v_ticket.code is null then
        return query select false, 'NOT_FOUND'::text, null::text, 0, 0, 0;
        return;
    end if;

    if v_ticket.expires_at is not null and v_ticket.expires_at < now() then
        return query select false, 'EXPIRED'::text, v_ticket.ticket_type, 0, 0, v_ticket.uses_left;
        return;
    end if;

    if v_ticket.uses_left <= 0 then
        return query select false, 'USED_UP'::text, v_ticket.ticket_type, 0, 0, 0;
        return;
    end if;

    if v_ticket.target_user_id is not null and v_ticket.target_user_id <> p_user_id then
        return query select false, 'WRONG_USER'::text, v_ticket.ticket_type, 0, 0, v_ticket.uses_left;
        return;
    end if;

    if v_ticket.target_user_id is null
       and v_ticket.target_username is not null
       and v_ticket.target_username <> ''
       and lower(ltrim(v_ticket.target_username, '@')) <> v_uname then
        return query select false, 'WRONG_USER'::text, v_ticket.ticket_type, 0, 0, v_ticket.uses_left;
        return;
    end if;

    if exists (
        select 1 from public.fwheel_ticket_uses u
         where u.code = v_ticket.code and u.user_id = p_user_id
    ) then
        return query select false, 'ALREADY_USED'::text, v_ticket.ticket_type, 0, 0, v_ticket.uses_left;
        return;
    end if;

    insert into public.fwheel_ticket_uses (code, user_id)
    values (v_ticket.code, p_user_id);

    update public.fwheel_tickets
       set uses_left = uses_left - 1
     where fwheel_tickets.code = v_ticket.code
    returning fwheel_tickets.uses_left into v_ticket.uses_left;

    insert into public.fwheel_bonus_spins (user_id, normal_spins, gold_spins)
    values (
        p_user_id,
        case when v_ticket.ticket_type = 'gold' then 0 else 1 end,
        case when v_ticket.ticket_type = 'gold' then 1 else 0 end
    )
    on conflict (user_id) do update
       set normal_spins = fwheel_bonus_spins.normal_spins + case when v_ticket.ticket_type = 'gold' then 0 else 1 end,
           gold_spins   = fwheel_bonus_spins.gold_spins   + case when v_ticket.ticket_type = 'gold' then 1 else 0 end,
           updated_at   = now()
    returning fwheel_bonus_spins.normal_spins, fwheel_bonus_spins.gold_spins
      into v_normal, v_gold;

    return query select true, null::text, v_ticket.ticket_type,
        coalesce(v_normal, 0), coalesce(v_gold, 0), v_ticket.uses_left;
end;
$$;

-- 11) Гранты на RPC.
do $$
declare
    r text;
begin
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('grant execute on function public.fwheel_spin_tx(bigint, text, text, date, text, integer, text, text, integer, text, text) to %I', r);
            execute format('grant execute on function public.fwheel_grant_referral(bigint, bigint) to %I', r);
            execute format('grant execute on function public.fwheel_activate_ticket(text, bigint, text) to %I', r);
        end if;
    end loop;
end
$$;

NOTIFY pgrst, 'reload schema';
