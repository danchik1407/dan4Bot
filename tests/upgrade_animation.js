// Проверка анимации колеса апгрейда на РЕАЛЬНОМ коде miniapp/app.js (задача 116).
//
// Профиль от заказчика:
//   разгон   0 → пик за ~300 мс (easeIn);
//   пик      12–15 об/с, ~100 мс;
//   торможение сразу после пика, плавно и долго — easeOutExpo/quint, без рывка;
//   финал    2–3 догасающих покачивания ±4° и стоп;
//   всего    3.5–4.5 с.
//
// Функции вырезаются из файла и гоняются в песочнице с поддельными
// requestAnimationFrame/DOM: тест падает, если сломать длительность, фазы,
// плавность или точность попадания на сектор.
//
// Запуск: node tests/upgrade_animation.js   (из корня репозитория)
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'miniapp/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'miniapp/index.html'), 'utf8');

let ok = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { ok++; console.log('ok   — ' + name); }
    else { fail++; console.log('FAIL — ' + name + ' ' + (extra === undefined ? '' : JSON.stringify(extra))); }
}
function constNumber(name) {
    const m = src.match(new RegExp('const ' + name + '\\s*=\\s*([0-9.]+)'));
    if (!m) throw new Error('нет константы ' + name);
    return Number(m[1]);
}
function fnText(signature, endSignature) {
    const start = src.indexOf(signature);
    if (start < 0) throw new Error('нет функции ' + signature);
    const end = src.indexOf(endSignature, start);
    if (end < 0) throw new Error('нет конца ' + signature);
    return src.slice(start, end);
}

const DURATION = constNumber('UPGRADE_DURATION');
const LAND_MS = constNumber('UPGRADE_LAND_MS');
const MIN_LAND = constNumber('UPGRADE_ARROW_MIN_LAND');
const RAMP = constNumber('UPGRADE_SPIN_UP_MS');
const HOLD = constNumber('UPGRADE_SPIN_PEAK_MS');
const TURNS_PER_SEC = constNumber('UPGRADE_PEAK_TURNS');
const PEAK = 360 * TURNS_PER_SEC;
const POWER = constNumber('UPGRADE_DECEL_POWER_NOMINAL');
const WAIT_TAU = constNumber('UPGRADE_WAIT_TAU');
const WAIT_FLOOR = constNumber('UPGRADE_WAIT_FLOOR_SPEED');
const SETTLE_MS = constNumber('UPGRADE_SETTLE_MS');
const SETTLE_DEG = constNumber('UPGRADE_SETTLE_DEG');
const SETTLE_SWINGS = constNumber('UPGRADE_SETTLE_SWINGS');
const DEG = constNumber('UPGRADE_DEG_PER_PERCENT');
const NUDGE = constNumber('UPGRADE_BOUNDARY_NUDGE_PCT');
const CLEAR = constNumber('UPGRADE_ARROW_CLEARANCE_PCT');

const code = [
    'const UPGRADE_DEG_PER_PERCENT = ' + DEG + ';',
    'const UPGRADE_BOUNDARY_NUDGE_PCT = ' + NUDGE + ';',
    'const UPGRADE_ARROW_CLEARANCE_PCT = ' + CLEAR + ';',
    'const UPGRADE_DURATION = ' + DURATION + ';',
    'const UPGRADE_LAND_MS = ' + LAND_MS + ';',
    'const UPGRADE_ARROW_MIN_LAND = ' + MIN_LAND + ';',
    'const UPGRADE_SPIN_UP_MS = ' + RAMP + ';',
    'const UPGRADE_SPIN_PEAK_MS = ' + HOLD + ';',
    'const UPGRADE_PEAK_SPEED = ' + PEAK + ';',
    'const UPGRADE_PEAK_TURNS = ' + TURNS_PER_SEC + ';',
    'const UPGRADE_WAIT_TAU = ' + WAIT_TAU + ';',
    'const UPGRADE_WAIT_FLOOR_SPEED = ' + WAIT_FLOOR + ';',
    'const UPGRADE_DECEL_POWER_NOMINAL = ' + POWER + ';',
    'const UPGRADE_DECEL_POWER_MIN = 3.5;',
    'const UPGRADE_DECEL_POWER_MAX = 7;',
    'const UPGRADE_SETTLE_MS = ' + SETTLE_MS + ';',
    'const UPGRADE_SETTLE_DEG = ' + SETTLE_DEG + ';',
    'const UPGRADE_SETTLE_SWINGS = ' + SETTLE_SWINGS + ';',
    'const UPGRADE_LAND_EASING = "linear";',
    'let upgradeArrowAngle = 0, upgradeArrowRaf = null, upgradeSpinToken = 1, upgradeSpinElapsedMs = 0;',
    'const frames = [];',
    'let NOW = 0;',
    'const performance = { now: () => NOW };',
    'let rafId = 1;',
    'function requestAnimationFrame(cb) { frames.push(cb); return rafId++; }',
    'function cancelAnimationFrame() {}',
    'function stopUpgradeArrow() { upgradeArrowRaf = null; }',
    'const angles = [];',
    'function setUpgradeArrowAngle(deg) { upgradeArrowAngle = deg; angles.push(deg); }',
    'const document = { getElementById: () => ({ style: {}, classList: { add() {}, remove() {} } }) };',
    fnText('function upgradeAngleForPercent(', '// Ставит --p круга'),
    fnText('function upgradeArrowClearanceDeg(', '// Зазор для ПРОИГРЫША'),
    fnText('function upgradeArrowRedClearanceDeg(', 'function upgradeArrowTargetFor('),
    fnText('function upgradeArrowTargetFor(', '// Фаза 2'),
    fnText('function upgradeSpinSpeedAt(', '// Путь колеса за фазу'),
    fnText('function upgradeSpinDistance(', '// Фаза 1: колесо разгоняется'),
    fnText('function landUpgradeArrow(', '// ================= СПИСАНИЕ СТАВКИ'),
].join('\n');

const sandbox = new Function(code + `
    return {landUpgradeArrow, upgradeArrowTargetFor, upgradeSpinSpeedAt, upgradeSpinDistance,
            getAngle: () => upgradeArrowAngle,
            setSpinElapsed: (ms) => { upgradeSpinElapsedMs = ms; },
            frames, angles, setNow: (t) => { NOW = t; }, now: () => NOW,
            resetQueue: () => { frames.length = 0; angles.length = 0; }};
`)();

const norm = (v) => ((v % 360) + 360) % 360;
const speedAt = (t) => sandbox.upgradeSpinSpeedAt(t);

console.log('— профиль по фазам —');
check('общий бюджет ровно 3 с', DURATION === 3000 && LAND_MS === 3000, [DURATION, LAND_MS]);
check('разгон ≈ 300 мс', RAMP === 300, RAMP);
check('пик держится ≈ 100 мс', HOLD === 100, HOLD);
check('пик 12–15 об/с', TURNS_PER_SEC >= 12 && TURNS_PER_SEC <= 15, TURNS_PER_SEC);
check('пик в градусах считается из оборотов',
    /const UPGRADE_PEAK_SPEED = 360 \* UPGRADE_PEAK_TURNS;/.test(src), PEAK);
check('торможение — easeOutQuint (power 5)', POWER === 5, POWER);
check('финал: ±4° и 2–3 качания', SETTLE_DEG <= 4 && SETTLE_SWINGS >= 2 && SETTLE_SWINGS <= 3,
    [SETTLE_DEG, SETTLE_SWINGS]);

console.log('\n— разгон —');
check('в момент клика колесо стоит', speedAt(0) === 0, speedAt(0));
check('к концу разгона — ровно пик', Math.abs(speedAt(RAMP) - PEAK) < 1e-6, speedAt(RAMP));
check('разгон монотонный (easeIn, без рывков)',
    [0, 50, 100, 150, 200, 250, 300].every((t, i, arr) =>
        i === 0 || speedAt(t) > speedAt(arr[i - 1])));
check('половина разгона = половина пика', Math.abs(speedAt(RAMP / 2) - PEAK / 2) < 1, speedAt(RAMP / 2));
check('пик держится весь hold', Math.abs(speedAt(RAMP + HOLD) - PEAK) < 1e-6, speedAt(RAMP + HOLD));
check('после пика скорость не «полка», а проседает',
    speedAt(RAMP + HOLD + 1000) < PEAK * 0.5 && speedAt(RAMP + HOLD + 1000) > WAIT_FLOOR,
    Math.round(speedAt(RAMP + HOLD + 1000)));
check('к 2 с после пика — спокойный ход ожидания (≤ 1.5 об/с)',
    speedAt(RAMP + HOLD + 2000) <= 360 * 1.5, Math.round(speedAt(RAMP + HOLD + 2000)));
check('даже через 20 с ожидания колесо не «блендер»',
    speedAt(20000) === WAIT_FLOOR, speedAt(20000));
check('скорость ожидания монотонно падает до пола',
    [500, 800, 1200, 1600, 2000, 3000, 5000].every((dt, i, arr) =>
        i === 0 || speedAt(RAMP + HOLD + dt) <= speedAt(RAMP + HOLD + arr[i - 1]) + 1e-9));
check('путь согласован со скоростью (интеграл численно)',
    Math.abs((() => {
        let sum = 0;
        for (let t = 0; t < 3000; t += 1) sum += speedAt(t) / 1000;
        return sum;
    })() - sandbox.upgradeSpinDistance(3000)) < 40,
    Math.round(sandbox.upgradeSpinDistance(3000)));
check('за первую секунду колесо делает 7–10 оборотов', (() => {
    const turns = sandbox.upgradeSpinDistance(1000) / 360;
    return turns > 7 && turns < 10;
})(), (sandbox.upgradeSpinDistance(1000) / 360).toFixed(2));
// 20 с холодного старта ≈ 32 оборота = 1.6 об/с в среднем: спокойно, а не блендер.
check('за 20 с ожидания — меньше 2 об/с в среднем', (() => {
    const turns = sandbox.upgradeSpinDistance(20000) / 360;
    return turns / 20 < 2;
})(), (sandbox.upgradeSpinDistance(20000) / 360 / 20).toFixed(2));

// Полный раунд: разгон/пик + торможение + покачивания.
function runSpin(won, chance, duration, roll) {
    sandbox.resetQueue();
    let done = false;
    const startAngle = sandbox.getAngle();
    // Колесо крутилось DURATION - duration мс, прежде чем пришёл ответ.
    sandbox.setSpinElapsed(Math.max(0, DURATION - duration));
    sandbox.landUpgradeArrow(won, chance, duration, 1, () => { done = true; }, roll);
    const t0 = sandbox.now();
    const samples = [];
    let guard = 0;
    while (!done && guard++ < 20000) {
        const next = sandbox.frames.shift();
        if (!next) break;
        sandbox.setNow(sandbox.now() + 16);
        next();
        samples.push({ t: sandbox.now() - t0, a: sandbox.getAngle() });
    }
    const expected = sandbox.upgradeArrowTargetFor(won, chance, roll);
    const peak = sandbox.angles.reduce((m, v) => Math.max(m, v), startAngle);
    return { done, startAngle, endAngle: sandbox.getAngle(), expected, samples,
             span: peak - startAngle, t: sandbox.now() - t0 };
}

// Скорости по кадрам. Ограничение по времени нужно, чтобы в проверку
// «торможение монотонное» не попадали догасающие покачивания: там колесо
// специально качается туда-обратно.
function speedsOf(spin, maxT) {
    const out = [];
    for (let i = 1; i < spin.samples.length; i++) {
        const cur = spin.samples[i];
        if (maxT !== undefined && cur.t > maxT) break;
        const dt = cur.t - spin.samples[i - 1].t;
        // По короткой дуге: после финиша угол нормализуется (2882° → 2°),
        // иначе последний кадр выглядел бы как скачок на −2880°.
        const raw = (cur.a - spin.samples[i - 1].a) % 360;
        const step = (raw + 540) % 360 - 180;
        if (dt > 0) out.push(step / dt * 1000);
    }
    return out;
}

console.log('\n— полный раунд (ответ через 300 мс) —');
let spin = runSpin(true, 50, DURATION - 300, 20);
check('финиш дошёл до конца', spin.done, spin.t);
// Харнесс стартует в момент ответа (300 мс после клика) — полный раунд
// считается от клика.
check('весь прокрут ≈ 3 с от клика (как просил заказчик)',
    300 + spin.t >= 2850 && 300 + spin.t <= 3150, 300 + spin.t);
check('встали точно на выпавший угол',
    Math.abs(norm(spin.endAngle) - norm(spin.expected)) < 0.01,
    [norm(spin.endAngle), norm(spin.expected)]);

const deltas = speedsOf(spin, spin.t - SETTLE_MS - 16);
const entry = speedAt(DURATION - (DURATION - 300));
check('стык фаз без рывка: скорость = та, с которой крутилось',
    Math.abs(deltas[0] - entry) / entry < 0.05, [Math.round(deltas[0]), Math.round(entry)]);
check('торможение монотонное (никаких дёрганий)',
    deltas.every((v, i) => i === 0 || v <= deltas[i - 1] + 12), deltas.slice(0, 5).map(Math.round));
check('в конце торможения колесо почти стоит (перед покачиваниями)',
    deltas[deltas.length - 1] < 120, Math.round(deltas[deltas.length - 1]));
check('покачивания начинаются мягко, без прыжка',
    (() => {
        const tailSpeeds = speedsOf(spin).slice(-Math.ceil(SETTLE_MS / 16));
        return tailSpeeds.length > 0 && Math.max(...tailSpeeds.map(Math.abs)) < 200;
    })(), true);
check('торможение долгое: первая половина куда быстрее второй', (() => {
    const half = Math.floor(deltas.length / 2);
    const a = deltas.slice(0, half).reduce((x, y) => x + y, 0) / half;
    const b = deltas.slice(half).reduce((x, y) => x + y, 0) / (deltas.length - half);
    return b < a * 0.35;
})(), deltas.length);
check('торможение — 4–9 оборотов (не «500», но и не пол-оборота)',
    spin.span / 360 >= 4 && spin.span / 360 <= 9, (spin.span / 360).toFixed(1));

// Хвост: догасающие покачивания вокруг сектора.
const tail = spin.samples.slice(-Math.ceil(SETTLE_MS / 16) - 2);
const finalAngle = spin.samples[spin.samples.length - 1].a;
// Отклонение от сектора по короткой дуге: после финиша угол нормализован.
const dev = tail.map((s) => {
    const raw = (s.a - finalAngle) % 360;
    return (raw + 540) % 360 - 180;
});
const maxDev = Math.max(...dev.map(Math.abs));
check('финал: покачивания в пределах ±4°', maxDev <= SETTLE_DEG + 0.6, maxDev.toFixed(2));
check('финал: покачивания реально есть (амплитуда > 0.5°)', maxDev > 0.5, maxDev.toFixed(2));
// Качания считаем по локальным максимумам отклонения (кривая всегда «в плюс»).
let crests = 0;
for (let i = 1; i < dev.length - 1; i++) {
    if (dev[i] > dev[i - 1] && dev[i] >= dev[i + 1] && dev[i] > 0.3) crests++;
}
check('финал: 2–3 догасающих качания', crests >= 2 && crests <= 3, crests);
check('финал: амплитуда качаний затухает',
    maxDev > Math.abs(dev[dev.length - 1]) * 5, [maxDev.toFixed(2), Math.abs(dev[dev.length - 1]).toFixed(2)]);
check('после покачиваний угол снова ровно в секторе',
    Math.abs(norm(spin.endAngle) - norm(spin.expected)) < 0.01,
    [norm(spin.endAngle), norm(spin.expected)]);

console.log('\n— проигрыш —');
spin = runSpin(false, 50, DURATION - 300, 90);
check('проигрыш встаёт на своё место',
    Math.abs(norm(spin.endAngle) - norm(spin.expected)) < 0.01,
    [norm(spin.endAngle), norm(spin.expected)]);
check('проигрыш: тоже 4–9 оборотов', spin.span / 360 >= 4 && spin.span / 360 <= 9,
    (spin.span / 360).toFixed(1));

console.log('\n— медленный сервер —');
spin = runSpin(true, 50, MIN_LAND, 10);
check('доворот не короче минимума', spin.t >= MIN_LAND - 40, spin.t);
check('доворот не растягивается сверх бюджета', spin.t <= LAND_MS + 200, spin.t);
check('доворот встаёт на угол',
    Math.abs(norm(spin.endAngle) - norm(spin.expected)) < 0.01,
    [norm(spin.endAngle), norm(spin.expected)]);
check('угол нормализован после финиша', Math.abs(spin.endAngle) < 360, spin.endAngle);
{
    const slowDeltas = speedsOf(spin);
    const slowEntry = speedAt(DURATION - MIN_LAND);
    check('на позднем ответе стык тоже без рывка (не разгоняется)',
        slowDeltas.length > 0 && slowDeltas[0] <= slowEntry * 1.05,
        [Math.round(slowDeltas[0]), Math.round(slowEntry)]);
}

console.log('\n— крутится стрелка, круг стоит (задача 117) —');
{
    const setAngle = fnText('function setUpgradeArrowAngle(', 'function stopUpgradeArrow');
    check('угол прикладывается к стрелке',
        /getElementById\('up-arrow'\)/.test(setAngle)
        && /arrow\.style\.transform = `rotate\(\$\{deg\}deg\)`/.test(setAngle),
        setAngle.slice(0, 240));
    check('круг зафиксирован (transform гасится)', /up-circle-ring/.test(setAngle)
        && /rotate\(0deg\)/.test(setAngle));
    check('круг не крутится навстречу указателю (минуса нет)',
        !/rotate\(\$\{-/.test(setAngle));
    const fallback = fnText('if (typeof requestAnimationFrame !== ', 'const startedAt = nowMs();');
    check('запасной CSS-путь тоже крутит стрелку',
        /arrow\.style\.transform = `rotate\(\$\{target\}deg\)`/.test(fallback),
        fallback.slice(0, 200));
}

console.log('\n— крутка не ждёт сеть (задачи 112 и 114) —');
const startIdx = src.indexOf('async function startUpgrade(');
const nextFnIdx = src.indexOf('\n// Задача 70: id последнего отправленного раунда', startIdx);
const startFn = src.slice(startIdx, nextFnIdx > startIdx ? nextFnIdx : startIdx + 9000);
check('бюджет считается от клика, а не от ответа', /upgradeStartedAt = Date\.now\(\);/.test(startFn));
check('визуальный старт вынесен в отдельную функцию', /function beginUpgradeRoundVisual\(\)/.test(src));
check('колесо стартует раньше любого ожидания сети',
    startFn.indexOf('beginUpgradeRoundVisual()') >= 0 &&
    startFn.indexOf('beginUpgradeRoundVisual()') < startFn.indexOf('profilePromise'),
    startFn.indexOf('beginUpgradeRoundVisual()'));
check('профиль грузится параллельно (нет await перед запросом)',
    !/await ensureUserLoaded\(\)/.test(startFn) && /const profilePromise = ensureUserLoaded\(\)/.test(startFn));
check('запрос на сервер стартует до ожидания профиля',
    startFn.indexOf('const requestPromise') >= 0 &&
    startFn.indexOf('const requestPromise') < startFn.indexOf('await Promise.race'),
    [startFn.indexOf('const requestPromise'), startFn.indexOf('await Promise.race')]);
check('профиль не задерживает результат дольше 600 мс', /setTimeout\(\(\) => resolve\(null\), 600\)/.test(startFn));
check('время ответа пишется в консоль (диагностика)', /Апгрейд: ответ сервера за/.test(src));
// Версия ассетов растёт с каждой задачей — проверяем, что она проставлена и
// совпадает у css и js (иначе клиент половину правок возьмёт из кэша).
check('ассеты версионированы одинаково', (() => {
    const js = (html.match(/app\.js\?v=([\w-]+)/) || [])[1];
    const css = (html.match(/style\.css\?v=([\w-]+)/) || [])[1];
    return Boolean(js) && js === css;
})(), [(html.match(/app\.js\?v=[\w-]+/) || [])[0], (html.match(/style\.css\?v=[\w-]+/) || [])[0]]);

console.log('\nИТОГО: ' + ok + ' ok, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
