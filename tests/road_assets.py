#!/usr/bin/env python3
"""Задача 124: у машин и героя не должно быть непрозрачного фона.

Жалоба заказчика: «убери машины, у которых белый фон не вырезан». Виновата
была blue.webp — единственный ассет без альфа-канала: картинка рисовалась
белым прямоугольником поверх тёмной дороги. Тест ловит это на любом новом
ассете, чтобы баг не вернулся.

Проверяем через ImageMagick (`identify`): у каждого webp в miniapp/road/
должны быть прозрачные углы и заметная доля прозрачных пикселей.

Запуск: python3 tests/road_assets.py
"""
from __future__ import annotations

import glob
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROAD_DIR = os.path.join(ROOT, "miniapp", "road")

ok = 0
fail = 0


def check(name: str, cond: bool, extra=None) -> None:
    global ok, fail
    if cond:
        ok += 1
        print("ok   — " + name)
    else:
        fail += 1
        print("FAIL — " + name + ("" if extra is None else f" {extra}"))


def identify(path: str, fmt: str) -> str:
    return subprocess.run(
        ["identify", "-format", fmt, path],
        capture_output=True, text=True, check=True,
    ).stdout.strip()


def main() -> int:
    files = sorted(glob.glob(os.path.join(ROAD_DIR, "*.webp")))
    check("в miniapp/road есть ассеты", bool(files), files)
    if not files:
        print(f"\nИТОГО: {ok} ok, {fail} fail")
        return 1
    if not shutil.which("identify"):
        print("ImageMagick не найден — проверка ассетов пропущена")
        return 0

    for path in files:
        name = os.path.basename(path)
        corner = identify(path, "%[pixel:p{0,0}]")
        alpha = identify(path, "%[fx:mean.a]")
        width, height = identify(path, "%w %h").split()
        check(f"{name}: фон вырезан (угол прозрачный)",
              "rgba(0,0,0,0)" in corner, corner)
        check(f"{name}: есть прозрачные пиксели",
              0.01 < float(alpha) < 0.85, alpha)
        check(f"{name}: размер разумный", int(width) >= 64 and int(height) >= 64,
              (width, height))

    # На дороге рисуются ровно те машины, что перечислены в ROAD_IMG.cars.
    app = open(os.path.join(ROOT, "miniapp", "app.js"), encoding="utf-8").read()
    # Задача 131: ROAD_IMG собирается функцией (добавились версии ?v=131),
    # поэтому ищем не «const ROAD_IMG = {», а блок целиком до закрывающей «})();».
    marker = "const ROAD_IMG = (() => {"
    start = app.index(marker if marker in app else "const ROAD_IMG = {")
    block = app[start:app.index("})();" if marker in app else "};", start)]
    listed = [name for name in ("gray", "black", "blue", "red") if f"road/{name}.webp" in block]
    check("все четыре машины перечислены в ROAD_IMG", len(listed) == 4, listed)
    check("герой на месте", "road/hero.webp" in block)

    print(f"\nИТОГО: {ok} ok, {fail} fail")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
