-- ############################################################################
-- ТЗ «Система любви»: журнал выдач наград — полные данные для проверки.
--
-- Что добавляет:
--   level             — уровень (1..N); stage = level − 1 (как в коде),
--   recipient_user_id — кому именно ушла награда,
--   balance_after     — баланс СРАЗУ после начисления («Теперь на балансе»),
--   mode              — 'pair' | 'solo' (какой контур заплатил),
--   уникальный ключ (relationship_id, user_id, stage) — один уровень нельзя
--   выдать дважды даже при гонке двух запросов.
--
-- Деньги никуда не списываются: приз просто начисляется (ТЗ, п. «Деньги»).
-- Призового фонда нет и не будет — баланс приложения «бесконечный».
--
-- Файл ИДЕМПОТЕНТНЫЙ: можно применять повторно.
-- Применять: Supabase → SQL Editor → вставить целиком → Run.
-- ############################################################################

alter table public.love_rewards_log add column if not exists level             integer;
alter table public.love_rewards_log add column if not exists recipient_user_id bigint;
alter table public.love_rewards_log add column if not exists balance_after     bigint;
alter table public.love_rewards_log add column if not exists mode              text;

-- Старые строки: уровень выводим из stage, получателя — из user_id.
update public.love_rewards_log set level = stage + 1     where level is null;
update public.love_rewards_log set recipient_user_id = user_id where recipient_user_id is null;

-- Дубли от старых сбоев убираем (остаётся самая ранняя строка на уровень).
delete from public.love_rewards_log l
 using public.love_rewards_log keep
 where l.relationship_id = keep.relationship_id
   and l.user_id = keep.user_id
   and l.stage = keep.stage
   and l.id > keep.id;

create unique index if not exists love_rewards_log_unique_idx
    on public.love_rewards_log (relationship_id, user_id, stage);

create index if not exists love_rewards_log_level_idx
    on public.love_rewards_log (user_id, level);

notify pgrst, 'reload schema';

-- Проверка (должно быть 4):
--   select count(*) from information_schema.columns
--    where table_schema = 'public' and table_name = 'love_rewards_log'
--      and column_name in ('level','recipient_user_id','balance_after','mode');
