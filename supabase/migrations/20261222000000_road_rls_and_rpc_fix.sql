-- ############################################################################
-- Хотфикс «Перейди дорогу» (Chicken Road): RLS + SECURITY DEFINER чтение раунда.
--
-- Проблема: в 20261220000000_road_rounds.sql политики на road_rounds/road_actions
-- были только `to service_role`. Если сервис aura-api работает на обычном
-- SUPABASE_KEY (anon), road_start (SECURITY DEFINER) создавал раунд, но SELECT
-- возвращал 0 строк — игра падала с 503 и застревала в ACTIVE_ROUND.
--
-- Файл ИДЕМПОТЕНТНЫЙ: можно применять повторно в Supabase → SQL Editor.
-- ############################################################################

drop policy if exists road_rounds_server_all on public.road_rounds;
create policy road_rounds_server_all on public.road_rounds
    for all using (true) with check (true);

drop policy if exists road_actions_server_all on public.road_actions;
create policy road_actions_server_all on public.road_actions
    for all using (true) with check (true);

create or replace function public.road_get_active(p_user_id bigint)
returns setof public.road_rounds
language sql
security definer
set search_path = public
as $$
    select *
      from public.road_rounds
     where user_id = p_user_id and status = 'active'
     order by created_at desc
     limit 1;
$$;

create or replace function public.road_get_round(p_round_id uuid, p_user_id bigint)
returns setof public.road_rounds
language sql
security definer
set search_path = public
as $$
    select *
      from public.road_rounds
     where id = p_round_id and user_id = p_user_id
     limit 1;
$$;

do $$
declare
    r text;
begin
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
        if exists (select 1 from pg_roles where rolname = r) then
            execute format('grant execute on function public.road_get_active(bigint) to %I', r);
            execute format('grant execute on function public.road_get_round(uuid, bigint) to %I', r);
        end if;
    end loop;
end
$$;

NOTIFY pgrst, 'reload schema';
