-- ============================================================================
-- AURA GAME: досыпаем тираж капсул (задача 110)
--
-- Заказчик: «в магазине капсулы закончились финально — добавь ещё рубиновых
-- 100 штук, алмазных 50 и галактических 12». Цена и пассивный доход не
-- меняются: просто в продаже снова есть капсулы.
--
-- Новые тиражи (по сравнению с прежними):
--   ruby      100 → 200   (+100)
--   diamond    50 → 100   (+50)
--   galactic   10 →  22   (+12)
--
-- Остаток увеличивается ровно на разницу тиражей — уже проданные капсулы
-- «не возвращаются». Условие `s.total < v.total` делает файл идемпотентным:
-- повторный запуск ничего не досыпает.
--
-- Сервер делает то же самое сам при чтении витрины (shop_catalog.ensure_stock_rows
-- → _restock_existing), поэтому применять файл не обязательно — он нужен, если
-- у сервиса нет прав на UPDATE в capsule_stock (RLS без service-ключа).
--
-- Применять: Supabase → SQL Editor → вставить целиком → Run.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.capsule_stock (
    item_id    TEXT PRIMARY KEY,
    stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    total      INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Строки, которых вообще нет, создаём сразу с полным тиражом.
INSERT INTO public.capsule_stock (item_id, stock, total) VALUES
    ('ruby',      200, 200),
    ('diamond',   100, 100),
    ('galactic',   22,  22)
ON CONFLICT (item_id) DO NOTHING;

-- Существующие строки: +разница тиражей. Условие по total — защита от повторного прогона.
UPDATE public.capsule_stock AS s
   SET stock = s.stock + (v.total - s.total),
       total = v.total,
       updated_at = now()
  FROM (VALUES ('ruby', 200), ('diamond', 100), ('galactic', 22)) AS v(item_id, total)
 WHERE s.item_id = v.item_id
   AND s.total < v.total;

-- Проверка: что в итоге лежит в базе.
SELECT item_id, stock, total FROM public.capsule_stock ORDER BY item_id;
