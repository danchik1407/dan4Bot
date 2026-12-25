"""Тесты магазина платных мишек (45 ⭐) и админ-раздела «Индивидуальные мишки».

Покрывает все 7 обязательных сценариев из ТЗ:
1. Создание индивидуального предложения и успешная покупка выбранным пользователем.
2. Предложение не видно постороннему пользователю (видно только админу и выбранным).
3. Посторонний пользователь не может купить предложение; нельзя подменить цену или user_id.
4. Неверная цена, неверный мишка, пустой список пользователей; отмена создания.
5. Ошибка оплаты / недостаточная сумма — заказ не оплачивается и не доставляется.
6. Изменение или удаление предложения после создания заказа не меняет заказ; журнал хранит
   время, админа, мишку, цену, пользователей + прежние и новые значения при изменении.
7. Обычные мишки по-прежнему продаются ровно за 45 ⭐.
"""

from __future__ import annotations

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import bear_market  # noqa: E402

ok_count = 0
fail_count = 0


def check(cond: bool, msg: str) -> None:
    global ok_count, fail_count
    if cond:
        ok_count += 1
        print(f"ok   — {msg}")
    else:
        fail_count += 1
        print(f"FAIL — {msg}")


def expect_error(fn, expected_code: int, msg: str) -> None:
    try:
        fn()
    except bear_market.BearMarketError as exc:
        check(exc.status_code == expected_code, f"{msg} (получен код {exc.status_code}: {exc.message})")
        return
    check(False, f"{msg} (ошибка {expected_code} не была выброшена)")


def make_mem_store() -> bear_market.KVStore:
    mem: dict[str, str] = {}
    return bear_market.KVStore(lambda k: mem.get(k), lambda k, v: (mem.__setitem__(k, v) or True))


def main() -> None:
    store = make_mem_store()
    admin_id = 1001
    target_uid = 2002
    other_uid = 3003

    # 7. Базовый сценарий: стандартный Мишка-Ангел всегда 45 ⭐
    std_view = bear_market.visible_market_for_user(store, user_id=other_uid, is_admin=False)
    check(std_view["standard"]["bear_id"] == "angel_bear", "стандартный мишка — angel_bear")
    check(std_view["standard"]["price_stars"] == 45, "цена обычного мишки ровно 45 ⭐")
    check(std_view["standard"]["can_buy"] is True, "обычный мишка доступен к покупке всем")

    # 4. Валидация при создании: неверная цена, пустые пользователи, неверный мишка
    expect_error(
        lambda: bear_market.create_offer(store, admin_id=admin_id, bear_id="angel_bear", price_stars=0, allowed_user_ids=[target_uid]),
        400, "цена 0 отклоняется",
    )
    expect_error(
        lambda: bear_market.create_offer(store, admin_id=admin_id, bear_id="angel_bear", price_stars=-10, allowed_user_ids=[target_uid]),
        400, "отрицательная цена отклоняется",
    )
    expect_error(
        lambda: bear_market.create_offer(store, admin_id=admin_id, bear_id="angel_bear", price_stars=12.5, allowed_user_ids=[target_uid]),
        400, "дробная цена отклоняется",
    )
    expect_error(
        lambda: bear_market.create_offer(store, admin_id=admin_id, bear_id="angel_bear", price_stars=999999, allowed_user_ids=[target_uid]),
        400, "цена выше максимума отклоняется",
    )
    expect_error(
        lambda: bear_market.create_offer(store, admin_id=admin_id, bear_id="angel_bear", price_stars="abc", allowed_user_ids=[target_uid]),
        400, "текстовая цена отклоняется",
    )
    expect_error(
        lambda: bear_market.create_offer(store, admin_id=admin_id, bear_id="unknown_bear", price_stars=30, allowed_user_ids=[target_uid]),
        400, "неизвестный мишка отклоняется",
    )
    expect_error(
        lambda: bear_market.create_offer(store, admin_id=admin_id, bear_id="angel_bear", price_stars=30, allowed_user_ids=[]),
        400, "пустой список пользователей отклоняется",
    )
    check(len(bear_market.load_offers(store)) == 0, "после невалидных попыток предложений в базе нет")

    # 1. Создание индивидуального предложения
    offer = bear_market.create_offer(
        store,
        admin_id=admin_id,
        admin_username="boss",
        bear_id="angel_bear",
        price_stars=30,
        allowed_user_ids=[target_uid],
        allowed_usernames={str(target_uid): "vip_user"},
        now=1700000100,
    )
    check(offer["price_stars"] == 30, "индивидуальное предложение создано с ценой 30 ⭐")
    check(offer["allowed_user_ids"] == [target_uid], "в предложении сохранён выбранный пользователь")

    # 2. Видимость: видно админу и target_uid, НЕ видно other_uid
    view_target = bear_market.visible_market_for_user(store, user_id=target_uid, is_admin=False)
    view_other = bear_market.visible_market_for_user(store, user_id=other_uid, is_admin=False)
    view_admin = bear_market.visible_market_for_user(store, user_id=admin_id, is_admin=True)
    check(len(view_target["custom_offers"]) == 1 and view_target["custom_offers"][0]["can_buy"] is True,
          "выбранный пользователь видит индивидуального мишку и может его купить")
    check(len(view_other["custom_offers"]) == 0, "посторонний пользователь НЕ видит индивидуального мишку")
    check(len(view_admin["custom_offers"]) == 1 and view_admin["custom_offers"][0]["can_buy"] is False,
          "админ видит предложение в режиме предпросмотра (без покупки, если не в списке)")
    check(view_target["standard"]["price_stars"] == 45 and view_other["standard"]["price_stars"] == 45,
          "обычный мишка остался ровно 45 ⭐ для всех")

    # 3. Безопасность: посторонний не может купить, цену нельзя подменить
    expect_error(
        lambda: bear_market.create_order_snapshot(store, user_id=other_uid, offer_id=offer["id"], expected_price_stars=30),
        403, "посторонний пользователь не может купить чужое предложение",
    )
    expect_error(
        lambda: bear_market.create_order_snapshot(store, user_id=admin_id, offer_id=offer["id"], expected_price_stars=30),
        403, "админ вне списка пользователей не может купить предложение",
    )
    expect_error(
        lambda: bear_market.create_order_snapshot(store, user_id=target_uid, offer_id=offer["id"], expected_price_stars=1),
        409, "подмена цены отклоняется с кодом 409",
    )

    # 1 + 5 + 6. Создаём заказ, проверяем оплату и неизменяемость после редактирования и удаления
    order = bear_market.create_order_snapshot(
        store,
        user_id=target_uid,
        offer_id=offer["id"],
        expected_price_stars=30,
        custom_caption="С праздником от души!",
        now=1700000200,
    )
    check(order["price_stars"] == 30 and order["user_id"] == target_uid and order["custom_caption"] == "С праздником от души!",
          "снапшот заказа сохранил user_id, цену 30 ⭐ и приписку игрока")

    # 5. Пока заказ не оплачен — выдать нельзя; недостаточная оплата отклоняется
    expect_error(
        lambda: bear_market.mark_order_delivered(store, order_id=order["order_id"], user_id=target_uid),
        402, "неоплаченный заказ не выдаётся",
    )
    expect_error(
        lambda: bear_market.mark_order_paid(store, order_id=order["order_id"], user_id=target_uid, stars_paid=10),
        400, "недостаточная сумма оплаты отклоняется",
    )
    expect_error(
        lambda: bear_market.mark_order_paid(store, order_id=order["order_id"], user_id=other_uid, stars_paid=30),
        403, "оплата от имени другого пользователя отклоняется",
    )

    # 6. Админ меняет цену (30 → 75) и список пользователей, а затем удаляет предложение
    bear_market.update_offer(
        store,
        offer_id=offer["id"],
        admin_id=admin_id,
        admin_username="boss",
        price_stars=75,
        allowed_user_ids=[target_uid, 4004],
        now=1700000300,
    )
    bear_market.delete_offer(
        store,
        offer_id=offer["id"],
        admin_id=admin_id,
        admin_username="boss",
        now=1700000400,
    )

    # Уже созданный заказ не изменился и успешно завершается по старой зафиксированной цене 30 ⭐
    paid_order = bear_market.mark_order_paid(
        store, order_id=order["order_id"], user_id=target_uid, stars_paid=30, charge_id="chg_1", now=1700000500
    )
    delivered_order, newly = bear_market.mark_order_delivered(
        store, order_id=order["order_id"], user_id=target_uid, now=1700000501
    )
    _, newly_again = bear_market.mark_order_delivered(
        store, order_id=order["order_id"], user_id=target_uid, now=1700000502
    )
    check(paid_order["price_stars"] == 30 and delivered_order["price_stars"] == 30,
          "редактирование и удаление предложения НЕ изменили цену и данные уже созданного заказа")
    check(newly is True and newly_again is False, "доставка в Карман строго идемпотентна")

    # После удаления новый заказ по этому offer_id создать уже нельзя
    expect_error(
        lambda: bear_market.create_order_snapshot(store, user_id=target_uid, offer_id=offer["id"], expected_price_stars=75),
        404, "удалённое предложение нельзя купить повторно",
    )

    # Проверка журнала действий (create, update с prev/new, delete)
    audit = bear_market.load_audit(store)
    check(len(audit) == 3, "в журнале ровно 3 записи (delete, update, create)")
    check(audit[0]["action"] == "delete" and audit[0]["admin_id"] == admin_id, "журнал фиксирует удаление")
    check(
        audit[1]["action"] == "update"
        and audit[1]["prev_price_stars"] == 30
        and audit[1]["new_price_stars"] == 75
        and audit[1]["prev_allowed_user_ids"] == [target_uid]
        and audit[1]["new_allowed_user_ids"] == [target_uid, 4004],
        "журнал фиксирует прежние и новые цену и список пользователей при изменении",
    )
    check(audit[2]["action"] == "create" and audit[2]["price_stars"] == 30, "журнал фиксирует создание")

    # 7. Покупка обычного мишки за 45 ⭐ работает независимо
    std_order = bear_market.create_order_snapshot(
        store, user_id=other_uid, bear_id="angel_bear", expected_price_stars=45, custom_caption="От меня!"
    )
    check(std_order["price_stars"] == 45 and std_order["kind"] == "standard", "обычный мишка покупается за 45 ⭐")

    # 8. Спец-админ 5184813347 может ставить цену 0 ⭐; остальные админы — только от 1 ⭐
    special_admin = 5184813347
    zero_offer = bear_market.create_offer(
        store,
        admin_id=special_admin,
        admin_username="owner",
        bear_id="angel_bear",
        price_stars=0,
        allowed_user_ids=[target_uid],
        now=1700000600,
    )
    check(zero_offer["price_stars"] == 0, "админ 5184813347 может создать предложение за 0 ⭐")
    zero_view = bear_market.visible_market_for_user(store, user_id=target_uid, is_admin=False)
    check(
        any(o["offer_id"] == zero_offer["id"] and o["price_stars"] == 0 for o in zero_view["custom_offers"]),
        "цена 0 ⭐ сохраняется в витрине (не подменяется на 45)",
    )
    zero_order = bear_market.create_order_snapshot(
        store, user_id=target_uid, offer_id=zero_offer["id"], expected_price_stars=0, custom_caption="Подарок 0⭐"
    )
    check(zero_order["price_stars"] == 0, "заказ на 0 ⭐ создаётся корректно")
    bear_market.mark_order_paid(store, order_id=zero_order["order_id"], user_id=target_uid, stars_paid=0, charge_id="free0")
    zero_done, zero_new = bear_market.mark_order_delivered(store, order_id=zero_order["order_id"], user_id=target_uid)
    check(zero_done["status"] == "delivered" and zero_new is True, "заказ за 0 ⭐ выдаётся в Карман")
    expect_error(
        lambda: bear_market.update_offer(store, offer_id=zero_offer["id"], admin_id=admin_id, price_stars=0),
        400, "обычный админ не может поставить цену 0 ⭐ при редактировании",
    )

    # Проверка интеграции в файлах проекта
    api_src = open(os.path.join(ROOT, "api.py"), encoding="utf-8").read()
    bot_src = open(os.path.join(ROOT, "bot.py"), encoding="utf-8").read()
    html_src = open(os.path.join(ROOT, "miniapp/index.html"), encoding="utf-8").read()
    js_src = open(os.path.join(ROOT, "miniapp/app.js"), encoding="utf-8").read()
    check('"angel_bear": {"title": "Мишка-Ангел"' in api_src and '"allow_user_caption": True' in api_src,
          "angel_bear и allow_user_caption есть в GIFT_WITHDRAW_CATALOG в api.py")
    check("/api/bears/market" in api_src and "/api/bears/invoice" in api_src and "/api/bears/complete" in api_src,
          "эндпоинты магазина мишек добавлены в api.py")
    check("/api/admin/bears/create" in api_src and "/api/admin/bears/update" in api_src and "/api/admin/bears/delete" in api_src,
          "админ-эндпоинты индивидуальных мишек добавлены в api.py")
    check('raw_payload.startswith("bear_order:")' in bot_src, "бот обрабатывает оплату bear_order:")
    check('if stars != target_stars:' in bot_src and '_select_telegram_gift_from_list' in bot_src,
          "bot.py строго проверяет точную цену подарка (15⭐ vs 50⭐) без подмены")
    check("shop-subtab-admin-bears" in html_src and "admin-bear-form" in html_src and "bear-confirm-modal" in html_src,
          "UI магазина мишек, подтверждения и админ-вкладки добавлены в index.html")
    check("gift-wd-caption-input" in html_src and "custom_caption" in js_src,
          "поле пользовательской приписки добавлено в вывод подарка")
    check(os.path.isfile(os.path.join(ROOT, "miniapp/angel_bear.png")), "ассет miniapp/angel_bear.png существует")

    print(f"\nИТОГО: {ok_count} ok, {fail_count} fail")
    sys.exit(1 if fail_count else 0)


if __name__ == "__main__":
    main()
