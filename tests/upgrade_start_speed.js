// Проверка того, что апгрейд крутится РОВНО 3 секунды от нажатия.
//
// Тест гоняет настоящий `startUpgrade` из miniapp/app.js на виртуальных часах:
// профиль и сервер отвечают с заданной задержкой, а мы смотрим, когда именно
// ушёл запрос и когда стрелка начала тормозить. Если сеть снова начнёт
// прибавляться к анимации — тест упадёт.
//
// Запуск: node tests/upgrade_start_speed.js   (из корня репозитория)
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'miniapp/app.js'), 'utf8');

const START = 'async function startUpgrade(';
const END = '// Задача 70: id последнего отправленного раунда';
const startIdx = src.indexOf(START);
const endIdx = src.indexOf(END, startIdx);
if (startIdx < 0 || endIdx < 0) throw new Error('не найден startUpgrade');
const startFn = src.slice(startIdx, endIdx);

function constNumber(name) {
    const m = src.match(new RegExp('const ' + name + '\\s*=\\s*([0-9.]+)'));
    if (!m) throw new Error('нет константы ' + name);
    return Number(m[1]);
}
const DURATION = constNumber('UPGRADE_DURATION');
const LAND_MS = constNumber('UPGRADE_LAND_MS');
const MIN_LAND = constNumber('UPGRADE_ARROW_MIN_LAND');
const FETCH_TIMEOUT = constNumber('UPGRADE_FETCH_TIMEOUT');
const MAX_CHANCE = constNumber('UPGRADE_MAX_CHANCE');

let ok = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { ok++; console.log('ok   — ' + name); }
    else { fail++; console.log('FAIL — ' + name + ' ' + (extra === undefined ? '' : JSON.stringify(extra))); }
}

// Виртуальные таймеры: единственный источник времени внутри startUpgrade.
function makeClock(state) {
    return {
        Date: { now: () => state.now },
        setTimeout(fn, ms) {
            const id = state.timerId++;
            state.timers.push({ id, at: state.now + (ms || 0), fn });
            return id;
        },
        clearTimeout(id) {
            state.timers = state.timers.filter((t) => t.id !== id);
        },
    };
}

// Прогон: startUpgrade на виртуальных часах с заданными задержками.
async function run({ profileDelay, serverDelay, userDataLoaded = true }) {
    const state = {
        now: 0,
        timers: [],
        timerId: 1,
        fetchAt: null,
        fetchUrl: null,
        landAt: null,
        landRemaining: null,
        finishAt: null,
        visualAt: null,
        alerts: [],
        results: [],
        userDataLoaded,
    };
    const clock = makeClock(state);

    const profile = () => new Promise((resolve) => clock.setTimeout(() => resolve(userDataLoaded), profileDelay));
    const fetchStub = (url) => {
        state.fetchAt = state.now;
        state.fetchUrl = url;
        return new Promise((resolve) => clock.setTimeout(() => resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ won: true, chance: 50, roll: 10, log_id: 1 }),
        }), serverDelay));
    };

    const code = `
    const UPGRADE_DURATION = ${DURATION};
    const UPGRADE_LAND_MS = ${LAND_MS};
    const UPGRADE_ARROW_MIN_LAND = ${MIN_LAND};
    const UPGRADE_FETCH_TIMEOUT = ${FETCH_TIMEOUT};
    const UPGRADE_MAX_CHANCE = ${MAX_CHANCE};
    const API_URL = 'https://api.test';
    const tg = { initData: 'query_id=1', showAlert: (m) => __s.alerts.push(m) };
    const console = __console;
    const Date = __clock.Date;
    const setTimeout = __clock.setTimeout;
    const clearTimeout = __clock.clearTimeout;
    const fetch = __fetch;
    const ensureUserLoaded = __profile;
    class AbortController {
        constructor() { this.signal = { aborted: false }; }
        abort() { this.signal.aborted = true; }
    }
    let userDataLoaded = __s.userDataLoaded;
    let balance = 1000;
    let upgradeBusy = false;
    let upgradeFetchPending = false;
    let upgradeStartedAt = 0;
    let upgradeRoundActive = false;
    let upgradeBalanceLockedAt = 0;
    let upgradeAwaitingRestart = false;
    let upgradeSpinToken = 1;
    let lastUpgradeRequestId = null;
    const upgradeFrom = 'coin';
    const upgradeFromAmount = 100;
    const upgradeTarget = { kind: 'mult', value: 2 };
    const upgradeAccessGranted = () => true;
    const upgradeCanStart = () => true;
    const upgradeChance = () => 50;
    const upgradeChanceIsValid = () => true;
    const upgradeEffectiveChance = () => 50;
    const countItem = () => 0;
    const requestId = () => 'round-1';
    const beginUpgradeRoundVisual = () => { __s.visualAt = Date.now(); upgradeSpinToken += 1; return upgradeSpinToken; };
    const armUpgradeBusyWatchdog = () => {};
    const releaseUpgradeBusy = () => { upgradeBusy = false; };
    const lockUpgradeBalance = () => {};
    const lockUpgradeChance = () => {};
    const releaseUpgradeChance = () => {};
    const applyUpgradeStakePreview = () => {};
    const restoreUpgradeStakePreview = () => {};
    const setUpgradeResult = (text, kind) => { __s.results.push([Date.now(), text, kind]); };
    const renderUpgrade = () => {};
    const updateUI = () => {};
    const updateUpgradeAccess = () => {};
    const loadUserData = () => Promise.resolve(true);
    const checkPendingUpgradeResult = () => {};
    const fetchPlayedUpgrade = () => Promise.resolve(null);
    const applyUpgradeServerState = () => {};
    const stopUpgradeArrow = () => {};
    const finishUpgradeAnimation = () => { __s.finishAt = Date.now(); };
    const landUpgradeArrow = (won, chance, remaining) => {
        __s.landAt = Date.now();
        __s.landRemaining = remaining;
        __s.won = won;
    };
    const document = {
        getElementById: () => ({
            classList: { add() {}, remove() {}, contains: () => false },
            style: {}, innerText: '', disabled: false,
        }),
    };
    ${startFn}
    return { startUpgrade };
    `;

    const run = new Function('__s', '__clock', '__profile', '__fetch', '__console', code);
    const { startUpgrade } = run(state, clock, profile, fetchStub, console);

    const done = startUpgrade();
    // Гоним виртуальные часы, пока раунд не дойдёт до торможения.
    for (let guard = 0; guard < 500; guard++) {
        await new Promise((r) => setImmediate(r));
        if (state.landAt !== null) break;
        if (!state.timers.length) {
            await new Promise((r) => setImmediate(r));
            if (state.landAt === null && !state.timers.length) break;
            continue;
        }
        state.timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const next = state.timers.shift();
        state.now = Math.max(state.now, next.at);
        next.fn();
    }
    // Дождаться полного завершения промиса (после landUpgradeArrow).
    await Promise.resolve();
    await done.catch(() => {});
    return state;
}

(async () => {
    console.log('— задачи 114/116: крутка стартует от клика и не ждёт сеть —');

    // 1. Медленный профиль (2 с) и быстрый сервер: запрос всё равно уходит сразу.
    const slowProfile = await run({ profileDelay: 2000, serverDelay: 200 });
    check('запрос ушёл в момент клика (профиль грузится 2 с)',
        slowProfile.fetchAt === 0, slowProfile.fetchAt);
    check('анимация тоже стартовала в момент клика', slowProfile.visualAt === 0, slowProfile.visualAt);
    check('запрос идёт на /api/upgrade_action',
        /\/api\/upgrade_action$/.test(String(slowProfile.fetchUrl)), slowProfile.fetchUrl);
    check('ждали ответ сервера, а не профиль', slowProfile.landAt === 200, slowProfile.landAt);
    check('бюджет раунда не растянут профилем',
        slowProfile.landAt + slowProfile.landRemaining === DURATION,
        [slowProfile.landAt, slowProfile.landRemaining]);
    check('фаза торможения — остаток бюджета', slowProfile.landRemaining === DURATION - 200,
        slowProfile.landRemaining);

    // 2. Профиль не загрузился вообще: раунд всё равно играется.
    const noProfile = await run({ profileDelay: 60000, serverDelay: 150, userDataLoaded: false });
    check('без профиля запрос всё равно уходит сразу', noProfile.fetchAt === 0, noProfile.fetchAt);
    check('без профиля результат показывается', noProfile.landAt === 150, noProfile.landAt);

    // 3. Медленный сервер: сеть не прячется, но доворот короткий и плавный.
    const slowServer = await run({ profileDelay: 300, serverDelay: 5000 });
    check('на медленном сервере доворот = минимум 1.6 с',
        slowServer.landRemaining === MIN_LAND, slowServer.landRemaining);
    check('на медленном сервере доворот не длиннее max',
        slowServer.landRemaining <= LAND_MS, slowServer.landRemaining);

    // 4. Долгий холодный старт: под колесом честно пишем «Сервер просыпается…».
    check('при долгом ответе показана подсказка про сон сервера',
        slowServer.results.some((r) => /Сервер просыпается/.test(r[1])), slowServer.results);
    check('на быстром ответе подсказка не мелькает',
        !slowProfile.results.some((r) => /Сервер просыпается/.test(r[1])), slowProfile.results);

    // 5. Прогрев сервера на старте аппки.
    check('pingServer() вызывается при открытии приложения',
        /DOMContentLoaded[\s\S]{0,400}pingServer\(\)/.test(src));

    // 6. Состав: проверки стоят до сети, но не мешают ей.
    check('нет блокирующего await ensureUserLoaded()', !/await ensureUserLoaded\(\)/.test(startFn));
    check('профиль и запрос идут параллельно',
        startFn.indexOf('const profilePromise') < startFn.indexOf('const requestPromise')
        && startFn.indexOf('const requestPromise') < startFn.indexOf('await Promise.race'));
    check('запрос уходит ДО ожидания профиля',
        startFn.indexOf('/api/upgrade_action') < startFn.indexOf('await Promise.race'));
    check('ожидание профиля ограничено 600 мс', /setTimeout\(\(\) => resolve\(null\), 600\)/.test(startFn));
    check('локальные проверки не блокируют старт до профиля',
        /if \(userDataLoaded\) \{/.test(startFn));
    check('бюджет считается от клика', /upgradeStartedAt = Date\.now\(\);/.test(startFn));
    check('анимация стартует раньше профиля',
        startFn.indexOf('beginUpgradeRoundVisual()') < startFn.indexOf('const profilePromise'));

    console.log(`\nИТОГО: ${ok} ok, ${fail} fail`);
    process.exit(fail ? 1 : 0);
})();
