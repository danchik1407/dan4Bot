-- Задача 132: админская выдача прокруток Колеса Фортуны БЕЗ билета.
--
-- Заказчик: «добавь команду, чтобы я выдавал по одной прокрутке людям в колесе
-- фортуны». Механика игры не меняется: это те же бонусные прокрутки
-- (fwheel_bonus_spins), которые уже используются билетом и рефералом —
-- колесо само спишет их при следующем вращении (source = 'bonus' / 'gold').
--
-- Функция нужна, чтобы выдача была атомарной: два админа (или двойной тап по
-- команде) не должны затереть друг друга чтением-записью.

create or replace function public.fwheel_grant_spins(
    p_user_id bigint,
    p_normal  integer default 0,
    p_gold    integer default 0
)
returns table (
    ok           boolean,
    code         text,
    normal_spins integer,
    gold_spins   integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_normal integer := 0;
    v_gold   integer := 0;
begin
    if p_user_id is null then
        return query select false, 'NO_USER'::text, 0, 0;
        return;
    end if;

    if coalesce(p_normal, 0) <= 0 and coalesce(p_gold, 0) <= 0 then
        return query select false, 'NOTHING_TO_GRANT'::text, 0, 0;
        return;
    end if;

    insert into public.fwheel_bonus_spins (user_id, normal_spins, gold_spins)
    values (
        p_user_id,
        greatest(0, coalesce(p_normal, 0)),
        greatest(0, coalesce(p_gold, 0))
    )
    on conflict (user_id) do update
       set normal_spins = public.fwheel_bonus_spins.normal_spins + greatest(0, coalesce(p_normal, 0)),
           gold_spins   = public.fwheel_bonus_spins.gold_spins   + greatest(0, coalesce(p_gold, 0)),
           updated_at   = now()
    returning public.fwheel_bonus_spins.normal_spins,
              public.fwheel_bonus_spins.gold_spins
      into v_normal, v_gold;

    return query select true, null::text, coalesce(v_normal, 0), coalesce(v_gold, 0);
end;
$$;

-- Гранты на RPC (как у остальных функций колеса).
do $$
declare
    r text;
begin
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('grant execute on function public.fwheel_grant_spins(bigint, integer, integer) to %I', r);
        end if;
    end loop;
end
$$;

NOTIFY pgrst, 'reload schema';
