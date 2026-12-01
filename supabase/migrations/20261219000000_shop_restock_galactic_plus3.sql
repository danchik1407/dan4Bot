-- ============================================================================
-- AURA GAME: +3 галактические капсулы (задача 113)
--
-- Заказчик: «добавь ещё 3 галактические капсулы». Тираж 22 → 25 (+3):
-- цена (10 000) и пассивный доход (50/ч) не меняются.
--
-- Остаток увеличивается ровно на разницу тиражей — уже проданные капсулы
-- «не возвращаются». Условие `total < 25` делает файл идемпотентным:
-- повторный запуск ничего не досыпает.
--
-- Сервер делает то же самое сам при чтении витрины
-- (shop_catalog.ensure_stock_rows → _restock_existing), поэтому применять файл
-- не обязательно — он нужен, если у сервиса нет прав на UPDATE в capsule_stock.
--
-- Применять: Supabase → SQL Editor → вставить целиком → Run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.capsule_stock (
    item_id    TEXT PRIMARY KEY,
    stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    total      INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Строки нет вовсе — создаём сразу с полным тиражом.
INSERT INTO public.capsule_stock (item_id, stock, total) VALUES
    ('galactic', 25, 25)
ON CONFLICT (item_id) DO NOTHING;

-- Строка есть: +разница тиражей (только если тираж ещё не увеличивали).
UPDATE public.capsule_stock
   SET stock = stock + (25 - total),
       total = 25,
       updated_at = now()
 WHERE item_id = 'galactic'
   AND total < 25;

-- Проверка: что в итоге лежит в базе.
SELECT item_id, stock, total FROM public.capsule_stock ORDER BY item_id;
