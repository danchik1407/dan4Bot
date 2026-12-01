// Проверка анимации апгрейда на РЕАЛЬНОМ коде miniapp/app.js.
//
// Функции и константы вырезаются из файла и гоняются в песочнице с поддельными
// requestAnimationFrame/DOM: тест падает, если сломать длительность, плавность
// или момент старта крутки.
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
const SPEED = constNumber('UPGRADE_ARROW_START_SPEED');
const FLOOR = constNumber('UPGRADE_ARROW_FLOOR_SPEED');
const MIN_LAND = constNumber('UPGRADE_ARROW_MIN_LAND');
const DEG = constNumber('UPGRADE_DEG_PER_PERCENT');
const NUDGE = constNumber('UPGRADE_BOUNDARY_NUDGE_PCT');
const CLEAR = constNumber('UPGRADE_ARROW_CLEARANCE_PCT');

const code = [
    'const UPGRADE_DEG_PER_PERCENT = ' + DEG + ';',
    'const UPGRADE_BOUNDARY_NUDGE_PCT = ' + NUDGE + ';',
    'const UPGRADE_ARROW_CLEARANCE_PCT = ' + CLEAR + ';',
    'const UPGRADE_ARROW_START_SPEED = ' + SPEED + ';',
    'const UPGRADE_ARROW_FLOOR_SPEED = ' + FLOOR + ';',
    'const UPGRADE_DURATION = ' + DURATION + ';',
    'let upgradeSpinElapsedMs = 0;',
    'const UPGRADE_ARROW_MIN_LAND = ' + MIN_LAND + ';',
    'const UPGRADE_LAND_MS = ' + LAND_MS + ';',
    'const UPGRADE_LAND_EASING = "linear";',
    'let upgradeArrowAngle = 0, upgradeArrowRaf = null, upgradeSpinToken = 1;',
    'const frames = [];',
    'let NOW = 0;',
    'const performance = { now: () => NOW };',
    'let rafId = 1;',
    'function requestAnimationFrame(cb) { frames.push(cb); return rafId++; }',
    'function cancelAnimationFrame() {}',
    'function stopUpgradeArrow() { upgradeArrowRaf = null; }',
    'const angles = [];',
    'function setUpgradeArrowAngle(deg) { upgradeArrowAngle = deg; angles.push(deg); }',
    'const document = { getElementById: () => ({ style: {} }) };',
    fnText('function upgradeAngleForPercent(', '// Ставит --p круга'),
    fnText('function upgradeArrowClearanceDeg(', '// Зазор для ПРОИГРЫША'),
    fnText('function upgradeArrowRedClearanceDeg(', 'function upgradeArrowTargetFor('),
    fnText('function upgradeArrowTargetFor(', '// Фаза 2'),
    fnText('function upgradeSpinSpeedAt(', '// Сколько градусов стрелка прошла'),
    fnText('function upgradeSpinDistance(', '// Фаза 1: пока ждём ответ'),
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

function runSpin(won, chance, duration, roll) {
    sandbox.resetQueue();
    let done = false;
    const startAngle = sandbox.getAngle();
    // Стрелка крутилась DURATION - duration мс, прежде чем пришёл ответ.
    sandbox.setSpinElapsed(Math.max(0, DURATION - duration));
    sandbox.landUpgradeArrow(won, chance, duration, 1, () => { done = true; }, roll);
    const t0 = sandbox.now();
    const samples = [];
    let guard = 0;
    while (!done && guard++ < 10000) {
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

console.log('— параметры —');
check('бюджет анимации = 3 секунды', DURATION === 3000 && LAND_MS === 3000, [DURATION, LAND_MS]);
check('резкий старт: 1500 град/с в момент клика', SPEED === 1500, SPEED);
check('в ожидании скорость не падает до нуля', FLOOR >= 400, FLOOR);
check('скорость гаснет с первого кадра (не постоянная)',
    sandbox.upgradeSpinSpeedAt(0) === SPEED
    && sandbox.upgradeSpinSpeedAt(400) < SPEED * 0.9
    && sandbox.upgradeSpinSpeedAt(800) < sandbox.upgradeSpinSpeedAt(400));
check('затухание монотонное на всём бюджете',
    [0, 200, 400, 600, 900, 1200, 1500, 1800, 2400, 3000].every((t, i, arr) =>
        i === 0 || sandbox.upgradeSpinSpeedAt(t) <= sandbox.upgradeSpinSpeedAt(arr[i - 1]) + 1e-9));
check('путь за первый кадр ≈ скорость × 16 мс (единицы не перепутаны)',
    Math.abs(sandbox.upgradeSpinDistance(16) - SPEED * 0.016) < SPEED * 0.016 * 0.02,
    sandbox.upgradeSpinDistance(16));
check('за 1 с стрелка проходит целое число оборотов, а не 290 000°',
    sandbox.upgradeSpinDistance(1000) > 900 && sandbox.upgradeSpinDistance(1000) < 1500,
    Math.round(sandbox.upgradeSpinDistance(1000)));
check('за весь бюджет крутка ≈ 7 оборотов (а не «500»)',
    sandbox.upgradeSpinDistance(3000) / 360 > 5 && sandbox.upgradeSpinDistance(3000) / 360 < 9,
    (sandbox.upgradeSpinDistance(3000) / 360).toFixed(1));
check('путь согласован со скоростью (интеграл численно)',
    Math.abs((() => {
        let sum = 0;
        for (let t = 0; t < 3000; t += 1) sum += sandbox.upgradeSpinSpeedAt(t) / 1000;
        return sum;
    })() - sandbox.upgradeSpinDistance(3000)) < 40,
    Math.round(sandbox.upgradeSpinDistance(3000)));
check('к 1 секунде скорость уже вдвое ниже старта',
    sandbox.upgradeSpinSpeedAt(1000) <= SPEED * 0.75,
    Math.round(sandbox.upgradeSpinSpeedAt(1000)));
check('минимальное торможение ≥ 1.2 с (не «втыкается»)', MIN_LAND >= 1200, MIN_LAND);

console.log('\n— быстрый сервер (ответ через 300 мс) —');
let spin = runSpin(true, 50, DURATION - 300, 20);
check('финиш дошёл до конца', spin.done, spin.t);
check('весь прокрут ≈ 2.7 с (в пределах 3 с от клика)',
    Math.abs(spin.t - 2700) < 120, spin.t);
check('встали точно на выпавший угол',
    Math.abs(norm(spin.endAngle) - norm(spin.expected)) < 0.01,
    [norm(spin.endAngle), norm(spin.expected)]);

const deltas = [];
for (let i = 1; i < spin.samples.length; i++) {
    const dt = spin.samples[i].t - spin.samples[i - 1].t;
    if (dt > 0) deltas.push((spin.samples[i].a - spin.samples[i - 1].a) / dt * 1000);
}
const entry = sandbox.upgradeSpinSpeedAt(DURATION - (DURATION - 300));
check('стык фаз без рывка: скорость = та, с которой крутилось',
    Math.abs(deltas[0] - entry) / entry < 0.05, [Math.round(deltas[0]), Math.round(entry)]);
check('оборотов не «десять»: 2–7', spin.span / 360 >= 2 && spin.span / 360 <= 7,
    (spin.span / 360).toFixed(2));
check('торможение монотонное (никаких дёрганий)',
    deltas.every((v, i) => i === 0 || v <= deltas[i - 1] + 5), deltas.slice(0, 5).map(Math.round));
check('в конце скорость почти ноль (никакого «воткнулась»)', deltas[deltas.length - 1] < 30,
    Math.round(deltas[deltas.length - 1]));
// Задача 115: главное требование — торможение начинается СРАЗУ, равномерно и
// без «полки» постоянной скорости.
{
    const half = Math.floor(deltas.length / 2);
    const firstHalfAvg = deltas.slice(0, half).reduce((a, b) => a + b, 0) / half;
    const secondHalfAvg = deltas.slice(half).reduce((a, b) => a + b, 0) / (deltas.length - half);
    check('скорость падает всё время: вторая половина заметно медленнее',
        secondHalfAvg < firstHalfAvg * 0.6, [Math.round(firstHalfAvg), Math.round(secondHalfAvg)]);
    check('нет «полки»: первые кадры быстрее среднего',
        deltas[0] > firstHalfAvg * 1.3, [Math.round(deltas[0]), Math.round(firstHalfAvg)]);
}

console.log('\n— проигрыш —');
spin = runSpin(false, 50, DURATION - 300, 90);
check('проигрыш встаёт на своё место',
    Math.abs(norm(spin.endAngle) - norm(spin.expected)) < 0.01,
    [norm(spin.endAngle), norm(spin.expected)]);
check('проигрыш: те же 2–7 оборотов', spin.span / 360 >= 2 && spin.span / 360 <= 7,
    (spin.span / 360).toFixed(2));

console.log('\n— медленный сервер (бюджет выбран) —');
spin = runSpin(true, 50, MIN_LAND, 10);
check('доворот не короче минимума и не длиннее его',
    spin.t >= MIN_LAND - 20 && spin.t <= MIN_LAND + 140, spin.t);
check('доворот всё равно плавный: 1–2 оборота',
    spin.span / 360 >= 1 && spin.span / 360 <= 2, (spin.span / 360).toFixed(2));
check('доворот встаёт на угол',
    Math.abs(norm(spin.endAngle) - norm(spin.expected)) < 0.01,
    [norm(spin.endAngle), norm(spin.expected)]);
check('угол нормализован после финиша', Math.abs(spin.endAngle) < 360, spin.endAngle);

console.log('\n— крутка не ждёт сеть (задачи 112 и 114) —');
const startIdx = src.indexOf('async function startUpgrade(');
const nextFnIdx = src.indexOf('\n// Задача 70: id последнего отправленного раунда', startIdx);
const startFn = src.slice(startIdx, nextFnIdx > startIdx ? nextFnIdx : startIdx + 9000);
check('бюджет считается от клика, а не от ответа', /upgradeStartedAt = Date\.now\(\);/.test(startFn));
check('визуальный старт вынесен в отдельную функцию', /function beginUpgradeRoundVisual\(\)/.test(src));
check('стрелка стартует раньше любого ожидания сети',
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
check('ассеты обновлены до aura-115', /app\.js\?v=aura-115/.test(html),
    (html.match(/app\.js\?v=[\w-]+/) || [])[0]);

console.log('\nИТОГО: ' + ok + ' ok, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
