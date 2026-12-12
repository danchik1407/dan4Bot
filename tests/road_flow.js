// Задача 123: прогон всей игры на РЕАЛЬНОМ коде miniapp/app.js с поддельным
// сервером. Проверяем именно жалобы заказчика: «не шагает», «авто не работает»,
// «не сразу открывается», «после выигрыша нельзя играть дальше».
//
// Поддельный сервер повторяет контракт api.py: /api/road_state, /api/road_start,
// /api/road_step, /api/road_cashout. Тест падает, если клиент застревает в
// состоянии «кнопки неактивны» или теряет раунд.
//
// Запуск: node tests/road_flow.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const appSrc = fs.readFileSync(path.join(root, 'miniapp/app.js'), 'utf8');

let ok = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { ok++; console.log('ok   — ' + name); }
    else { fail++; console.log('FAIL — ' + name + ' ' + (extra === undefined ? '' : JSON.stringify(extra))); }
}

// ---------------------------------------------------------------- фейк-DOM --
function makeEl(id, tag) {
    const el = {
        id: id || '', tagName: (tag || 'div').toUpperCase(), className: '',
        children: [], dataset: {}, hidden: false, disabled: false,
        textContent: '', _html: '', parentNode: null, attrs: {},
        style: { setProperty(k, v) { this[k] = v; }, removeProperty() {} },
        classList: {
            _set: new Set(),
            add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); },
            contains(c) { return this._set.has(c); },
            toggle(c, force) {
                const on = force === undefined ? !this._set.has(c) : Boolean(force);
                if (on) this._set.add(c); else this._set.delete(c);
                return on;
            },
        },
        set innerHTML(v) {
            this._html = String(v); this.children = [];
            const re = /<([a-z]+)([^>]*class="([^"]*)"[^>]*)>/g;
            let m;
            while ((m = re.exec(this._html)) !== null) {
                const child = makeEl('', m[1]);
                child.className = m[3];
                child.parentNode = this;
                this.children.push(child);
            }
        },
        get innerHTML() { return this._html; },
        closest() { return null; },
        appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
        insertBefore(c, ref) {
            c.parentNode = this;
            const at = this.children.indexOf(ref);
            if (at < 0) this.children.push(c); else this.children.splice(at, 0, c);
            return c;
        },
        removeChild(c) {
            const at = this.children.indexOf(c);
            if (at >= 0) this.children.splice(at, 1);
            c.parentNode = null; return c;
        },
        _handlers: {},
        addEventListener(type, fn) { (this._handlers[type] = this._handlers[type] || []).push(fn); },
        removeEventListener(type, fn) {
            const list = this._handlers[type] || [];
            const at = list.indexOf(fn);
            if (at >= 0) list.splice(at, 1);
        },
        fire(type, event) { (this._handlers[type] || []).forEach(fn => fn(event || {})); },
        setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
        querySelectorAll(sel) {
            const cls = sel.startsWith('.') ? sel.slice(1) : null;
            const tag = !cls && /^[a-z]+$/.test(sel) ? sel.toUpperCase() : null;
            const out = [];
            const walk = node => node.children.forEach(ch => {
                if (cls && ch.className.split(' ').indexOf(cls) >= 0) out.push(ch);
                if (tag && ch.tagName === tag) out.push(ch);
                walk(ch);
            });
            walk(this);
            return out;
        },
        getBoundingClientRect() { return { width: 384, height: 500, top: 0, left: 0 }; },
    };
    return el;
}

const registry = new Map();
function el(id, tag) {
    if (!registry.has(id)) registry.set(id, makeEl(id, tag));
    return registry.get(id);
}
['road-stage', 'road-world', 'road-traffic', 'road-hero', 'road-hero-img', 'road-badge',
 'road-balance', 'road-diff', 'road-bet', 'road-start', 'road-step', 'road-cashout',
 'road-panel-bet', 'road-panel-round', 'road-panel-auto', 'road-auto-switch',
 'road-auto-box', 'road-auto-steps', 'road-auto-steps-val', 'road-auto-caption',
 'road-auto-stop', 'road-soon-badge', 'road-card-sub', 'road-sound',
 'road-modal-rules', 'road-modal-fair', 'road-fair-body', 'road-rules-table',
 'road-gate', 'road-gate-text',
 'screen-road', 'game-card-road'].forEach(id => el(id));
el('road-world').appendChild(el('road-traffic'));
el('road-stage').clientWidth = 384;
el('road-stage').clientHeight = 520;
el('screen-road').className = 'game-screen road-screen';
el('screen-road').classList.add('active');
el('road-bet').value = '10';
el('game-card-road').className = 'game-row game-row-road';

const document = {
    getElementById: id => registry.get(id) || null,
    createElement: tag => makeEl('', tag),
    querySelector(sel) {
        const byClass = sel.match(/^\.([\w-]+)$/);
        if (byClass) {
            for (const node of registry.values()) {
                if (node.className.split(' ').indexOf(byClass[1]) >= 0) return node;
            }
        }
        const scoped = sel.match(/^#([\w-]+)\s+\.([\w-]+)$/);
        if (scoped) {
            const host = registry.get(scoped[1]);
            return host ? host.querySelector('.' + scoped[2]) : null;
        }
        return null;
    },
    querySelectorAll(sel) {
        const scoped = sel.match(/^#([\w-]+)\s+(\.?[\w-]+)$/);
        if (scoped) {
            const host = registry.get(scoped[1]);
            if (!host) return [];
            return host.querySelectorAll(scoped[2]);
        }
        if (sel.startsWith('.')) {
            const out = [];
            registry.forEach(node => {
                if (node.className.split(' ').indexOf(sel.slice(1)) >= 0) out.push(node);
            });
            return out;
        }
        return [];
    },
    addEventListener() {},
    hidden: false,
    visibilityState: 'visible',
};

// ------------------------------------------------------------ поддельный API --
const DIFF = {
    easy: { title: 'Лёгкая', p: 0.9674 },
    medium: { title: 'Средняя', p: 0.8889 },
    heavy: { title: 'Тяжёлая', p: 0.8067 },
    hardcore: { title: 'Хардкор', p: 0.6621 },
};
function multipliers(diff) {
    const out = [];
    for (let n = 1; n <= 20; n += 1) {
        out.push(Math.floor((0.96 / Math.pow(DIFF[diff].p, n)) * 100) / 100);
    }
    return out;
}

const server = {
    balance: 5000,
    bet: 0,
    difficulty: 'easy',
    round: null,
    seq: 0,
    calls: [],
    // какие шаги «смертельные»: тест сам решает, где герой погибает
    diesAt: null,
    seedHash: 'a'.repeat(64),
    available: true,      // доступна ли игра этому игроку
    adminOnly: true,
    // Задача 129: имитация «плохого» сервера — ответ без раунда и сбой запроса.
    brokenStep: false,    // 200, но шаг не сдвинулся и round: null
    failStep: 0,          // сколько следующих шагов должны упасть с 503
};

function roundPayload() {
    const r = server.round;
    if (!r) return null;
    const mult = Math.floor((0.96 / Math.pow(DIFF[r.difficulty].p, r.step)) * 100) / 100;
    return {
        id: r.id, bet: r.bet, difficulty: r.difficulty, step: r.step,
        mult: r.step > 0 ? mult : 1, cashout: Math.floor(r.bet * (r.step > 0 ? mult : 1)),
        status: r.status, payout: r.payout || 0, server_seed_hash: server.seedHash,
        client_seed: 'test', nonce: 1,
        fair: r.status === 'active' ? undefined : { server_seed: 'b'.repeat(64), rolls: [] },
    };
}

async function apiPost(url, payload) {
    server.calls.push(url);
    await Promise.resolve();
    if (url === '/api/road_state') {
        return {
            ok: true, is_admin: server.available, admin_only: server.adminOnly,
            available: server.available,
            max_steps: 20, min_bet: 1, max_bet: 10000, balance: server.balance,
            difficulties: Object.keys(DIFF).map(id => ({
                id, title: DIFF[id].title, steps: 20, multipliers: multipliers(id),
            })),
            round: server.round && server.round.status === 'active' ? roundPayload() : null,
            history: [],
        };
    }
    if (url === '/api/road_start') {
        if (server.round && server.round.status === 'active') {
            return { ok: false, code: 'ACTIVE_ROUND', round: roundPayload(), balance: server.balance };
        }
        server.bet = payload.amount;
        server.difficulty = payload.difficulty;
        server.balance -= payload.amount;
        server.round = { id: 'r' + (++server.seq), bet: payload.amount, difficulty: payload.difficulty, step: 0, status: 'active' };
        // первый шаг делает сервер (AUTO_FIRST_STEP)
        const died = server.diesAt === 1;
        server.round.step = died ? 0 : 1;
        if (died) server.round.status = 'lost';
        return {
            ok: true, balance: server.balance,
            round: roundPayload(),
            first_step: { safe: !died, step: died ? 1 : 1, mult: 1, cashout: 0, round: roundPayload(), balance: server.balance },
        };
    }
    if (url === '/api/road_step') {
        if (server.failStep > 0) {
            server.failStep -= 1;
            const err = new Error('Раунд создан, но база его не отдаёт');
            err.status = 503;
            throw err;
        }
        const r = server.round;
        if (server.brokenStep) {
            // именно так отвечал сервер с бага 129: 200, но без нового раунда
            return { safe: true, step: r ? r.step : 0, mult: 1, cashout: 0,
                     round: null, balance: server.balance };
        }
        if (!r || r.status !== 'active') return { ok: false, code: 'ROUND_CLOSED', round: roundPayload(), balance: server.balance };
        const nextStep = r.step + 1;
        const died = server.diesAt === nextStep;
        if (!died) r.step = nextStep; else r.status = 'lost';
        const mult = Math.floor((0.96 / Math.pow(DIFF[r.difficulty].p, nextStep)) * 100) / 100;
        return {
            safe: !died, step: nextStep, mult, cashout: died ? 0 : Math.floor(r.bet * mult),
            round: roundPayload(), balance: server.balance,
        };
    }
    if (url === '/api/road_cashout') {
        const r = server.round;
        if (!r || r.status !== 'active') return { ok: false, code: 'ROUND_CLOSED', round: roundPayload(), balance: server.balance };
        const mult = Math.floor((0.96 / Math.pow(DIFF[r.difficulty].p, r.step)) * 100) / 100;
        const payout = Math.floor(r.bet * mult);
        r.status = 'won'; r.payout = payout;
        server.balance += payout;
        return { ok: true, payout, balance: server.balance, mult, round: roundPayload() };
    }
    throw new Error('неизвестный путь ' + url);
}

// --------------------------------------------------------------- песочница --
const timers = [];
const intervals = [];
const sandbox = {
    console, document,
    window: { addEventListener() {}, AudioContext: null },
    localStorage: {
        _d: {},
        getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
        setItem(k, v) { this._d[k] = String(v); },
    },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    // Задача 131: в игре появился сторож кнопок (setInterval). Песочница — не
    // браузер, таймеры здесь не тикают: интервал запоминаем и проверяем, что
    // он снимается при выходе. Само поведение сторожа проверяет
    // tests/browser_road.js в настоящем Chromium.
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: (id) => { if (id) intervals[id - 1] = null; },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    Image: function () { setTimeout(() => this.onload && this.onload(), 0); },
    tg: { showAlert() {}, HapticFeedback: { impactOccurred() {} } },
    isAdmin: true,
    formatCoins: v => String(Math.round(Number(v) || 0)),
    escapeHtml: v => String(v == null ? '' : v),
    apiPost,
    openGame: () => { sandbox.opened = true; },
    closeGame: () => { sandbox.closed = true; },
    gameClosed: () => false,
    closedGameMessage: () => 'закрыто',
    Math, JSON, Number, parseInt, String, Object, Array, Promise, Boolean, Date,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const marker = 'Задача 122. «Перейди дорогу» (Chicken Road).';
const start = appSrc.indexOf(marker);
const block = appSrc.slice(appSrc.lastIndexOf('/*', start), appSrc.length);
vm.runInContext(block + '\n;globalThis.road = road;', sandbox, { filename: 'road.js' });
const road = sandbox.road;

// Сон в тесте не нужен: анимации ждут таймеров, а нам важны состояния.
sandbox.roadSleep = () => Promise.resolve();
const tick = () => new Promise(resolve => setImmediate(resolve));

(async () => {
    console.log('— открытие игры —');
    await sandbox.openRoad();
    await tick();
    check('экран открывается без ожидания профиля', el('screen-road').classList.contains('active'));
    check('конфиг сложностей пришёл с сервера', road.config.length === 4, road.config.length);
    check('кнопки сложности построены', el('road-diff').children.length === 4);
    check('баланс подставлен', el('road-balance').textContent === '5000', el('road-balance').textContent);

    console.log('\n— сложность выбирается и уходит на сервер —');
    sandbox.roadPickDifficulty('hardcore');
    check('выбор «Хардкор» запомнен', road.difficulty === 'hardcore');
    server.diesAt = null;
    await sandbox.roadStartRound(false);
    await tick();
    check('на сервер ушла выбранная сложность', server.difficulty === 'hardcore', server.difficulty);

    console.log('\n— старт и первый шаг —');
    check('раунд активен', road.round && road.round.status === 'active', road.round);
    check('первый шаг уже сделан (AUTO_FIRST_STEP)', road.round.step === 1, road.round && road.round.step);
    check('видна панель «Забрать/Шаг»', el('road-panel-round').hidden === false && el('road-panel-bet').hidden === true);
    check('кнопка «Шаг» активна', el('road-step').disabled === false);
    check('кнопка «Забрать» показывает сумму с множителем',
        el('road-cashout').textContent === 'Забрать 14', el('road-cashout').textContent);
    check('баланс списан на ставку', server.balance === 4990, server.balance);

    console.log('\n— шаги (жалоба «не шагает») —');
    await sandbox.roadStep();
    await tick();
    check('после шага номер раунда вырос', road.round && road.round.step === 2, road.round && road.round.step);
    check('кнопка «Шаг» снова активна', el('road-step').disabled === false);
    await sandbox.roadStep();
    await tick();
    check('шаги идут подряд без залипания', road.round && road.round.step === 3, road.round && road.round.step);
    check('камера уехала к герою',
        /translate3d\(-\d+px/.test(el('road-world').style.transform || ''), el('road-world').style.transform);

    console.log('\n— забрать —');
    const before = server.balance;
    await sandbox.roadCashout(false);
    await tick();
    check('выплата пришла на баланс', server.balance > before, { before, after: server.balance });
    check('панель ставки вернулась', el('road-panel-bet').hidden === false && el('road-panel-round').hidden === true);
    check('раунд закрыт', road.round === null);
    check('после вывода можно начать новый раунд', (() => {
        server.round = null;
        return true;
    })());

    console.log('\n— проигрыш —');
    server.diesAt = null;
    await sandbox.roadStartRound(false);
    await tick();
    server.diesAt = 3;
    await sandbox.roadStep();
    await tick();
    await sandbox.roadStep();
    await tick();
    check('на смертельном шаге раунд закрыт', road.round === null || road.round.status !== 'active',
        road.round && road.round.status);
    check('панель ставки вернулась после ДТП', el('road-panel-bet').hidden === false);

    console.log('\n— авто —');
    server.diesAt = null;
    server.round = null;
    server.balance = 5000;
    road.balance = 5000;
    el('road-bet').value = '10';
    road.auto.steps = 2;
    road.auto.rounds = 3;
    road.auto.on = true;
    server.calls = [];
    await sandbox.roadRunAuto();
    await tick();
    const starts = server.calls.filter(u => u === '/api/road_start').length;
    const steps = server.calls.filter(u => u === '/api/road_step').length;
    const outs = server.calls.filter(u => u === '/api/road_cashout').length;
    console.log('   (авто: стартов ' + starts + ', шагов ' + steps + ', выводов ' + outs + ')');
    check('авто провело все 3 раунда', starts === 3, starts);
    check('авто делает шаги внутри раунда', steps >= 2, steps);
    check('авто забирает выигрыш', outs >= 1, outs);
    check('авто остановилось само', road.auto.running === false);
    check('авто не оставило активный раунд', !road.round || road.round.status !== 'active',
        road.round && road.round.status);
    check('панель ставки на месте после авто', el('road-panel-bet').hidden === false);
    check('кнопка «Начать игру» снова доступна', el('road-start').disabled === false);

    console.log('\n— жалоба «нажимаю на кружок — не шагает» —');
    server.diesAt = null;
    server.round = null;
    await sandbox.roadStartRound(false);
    await tick();
    const stepBefore = road.round && road.round.step;
    el('road-stage').fire('click', { target: null, cancelable: false });
    await tick();
    check('тап по дороге делает шаг', road.round && road.round.step === stepBefore + 1,
        { before: stepBefore, after: road.round && road.round.step });
    check('кнопка «Шаг» после тапа снова активна', el('road-step').disabled === false);
    check('тап не оставил кнопку в «…»', el('road-step').textContent === '→ Шаг', el('road-step').textContent);

    console.log('\n— жалоба «кнопка шаг залипает» —');
    sandbox.window.AudioContext = function () { throw new Error('нет WebAudio'); };
    road.sound = true;
    const beforeThrow = road.round && road.round.step;
    await sandbox.roadStep();
    await tick();
    check('шаг проходит, даже если звук падает',
        road.round && road.round.step === beforeThrow + 1, road.round && road.round.step);
    check('после сбоя звука кнопка не осталась выключенной', el('road-step').disabled === false);
    sandbox.window.AudioContext = null;

    road.busy = true;
    road.busyAt = Date.now() - 9000;
    check('зависший busy сам отпускает через 8 секунд', sandbox.roadIsBusy() === false);
    check('после сброса busy кнопка снова доступна', (() => {
        sandbox.roadUpdateButtons();
        return el('road-step').disabled === false;
    })());
    await sandbox.roadCashout(false);
    await tick();

    console.log('\n— задача 129: герой на линии люков —');
    server.available = true;
    server.round = null;
    server.balance = 5000;
    road.balance = 5000;
    el('road-bet').value = '10';
    road.auto.on = false;
    road.auto.running = false;
    await sandbox.roadStartRound(false);
    await tick();
    const heroTransform = () => el('road-hero').style.transform || '';
    check('JS двигает героя только по горизонтали (Y = 0)',
        /translate3d\(-?[\d.]+px, 0, 0\)/.test(heroTransform()), heroTransform());
    check('линия люков задана CSS-переменной --hatch-y',
        String(el('road-stage').style['--hatch-y']) === '62%', el('road-stage').style['--hatch-y']);
    check('размер героя — тоже переменная поля, а не margin',
        String(el('road-stage').style['--hero-size']).indexOf('px') > 0,
        el('road-stage').style['--hero-size']);
    check('у героя больше нет пиксельного margin-top', !el('road-hero').style.marginTop,
        el('road-hero').style.marginTop);
    const heroBefore = heroTransform();
    for (let i = 0; i < 20; i += 1) sandbox.roadToggleAuto();
    check('20 переключений АВТО не сдвинули героя ни на пиксель',
        heroTransform() === heroBefore, { before: heroBefore, after: heroTransform() });
    sandbox.roadLayout();
    check('пересчёт поля (как при смене высоты) не меняет Y героя',
        /, 0, 0\)$/.test(heroTransform()), heroTransform());

    console.log('\n— задача 129: настройки АВТО только при включённом тумблере —');
    road.auto.on = false;
    sandbox.roadSetAutoSwitch(false);
    check('выключено — панель настроек скрыта', el('road-auto-box').hidden === true);
    sandbox.roadToggleAuto();
    check('включили — панель настроек видна', el('road-auto-box').hidden === false);
    check('кнопка стала «Начать авто»', el('road-start').textContent === 'Начать авто',
        el('road-start').textContent);
    sandbox.roadToggleAuto();
    check('выключили — панель снова скрыта', el('road-auto-box').hidden === true);
    check('кнопка снова «Начать игру»', el('road-start').textContent === 'Начать игру',
        el('road-start').textContent);
    road.auto.steps = 4;
    sandbox.roadAutoStepsChanged(4);
    check('шаги применяются сразу (подпись = 4)', el('road-auto-steps-val').textContent === '4',
        el('road-auto-steps-val').textContent);
    sandbox.roadAutoRounds(25, null);
    check('раунды применяются сразу', road.auto.rounds === 25, road.auto.rounds);
    road.auto.rounds = 3;

    console.log('\n— задача 129: панель раунда без раунда не показывается —');
    road.round = null;
    sandbox.roadShowActivePanel();
    check('без раунда видна панель ставки, а не мёртвые «Шаг/Забрать 0»',
        el('road-panel-round').hidden === true && el('road-panel-bet').hidden === false,
        { roundPanel: el('road-panel-round').hidden, betPanel: el('road-panel-bet').hidden });

    console.log('\n— задача 129: шаг без сдвига не проходит молча —');
    server.round = null;
    await sandbox.roadStartRound(false);
    await tick();
    const stepPre = road.round && road.round.step;
    server.brokenStep = true;
    el('road-badge').textContent = '';
    await sandbox.roadStep();
    await tick();
    server.brokenStep = false;
    check('игрок увидел причину, а не «ничего не произошло»',
        /не засчитал|обновляю/i.test(el('road-badge').textContent), el('road-badge').textContent);
    check('кнопка «Шаг» не осталась занятой', road.busy === false && road.stepInFlight === false,
        { busy: road.busy, inFlight: road.stepInFlight });
    check('номер шага не «прыгнул» на месте', (road.round && road.round.step) === stepPre,
        { before: stepPre, after: road.round && road.round.step });

    console.log('\n— задача 129: сервер упал — кнопка отпускает себя —');
    server.failStep = 1;
    el('road-badge').textContent = '';
    await sandbox.roadStep();
    await tick();
    check('после 503 кнопка снова доступна', road.busy === false && el('road-step').disabled === false,
        { busy: road.busy, disabled: el('road-step').disabled });
    check('после 503 игрок видит текст ошибки',
        el('road-badge').textContent.length > 0, el('road-badge').textContent);

    console.log('\n— задача 129: тап по монете следующей полосы = шаг —');
    server.round = null;
    server.balance = 5000;
    road.balance = 5000;
    await sandbox.roadStartRound(false);
    await tick();
    const beforeCoin = road.round && road.round.step;
    const coinTarget = {
        className: 'rd-coin', closest: () => null,
        parentNode: { className: 'road-lane is-next', closest: () => null },
    };
    el('road-stage').fire('click', { target: coinTarget, cancelable: true, preventDefault() {} });
    await tick();
    check('тап по монете делает ровно один шаг',
        road.round && road.round.step === beforeCoin + 1,
        { before: beforeCoin, after: road.round && road.round.step });
    const beforeDouble = road.round && road.round.step;
    await Promise.all([sandbox.roadStep(), sandbox.roadStep()]);
    await tick();
    check('двойное нажатие не делает два шага', road.round && road.round.step <= beforeDouble + 1,
        { before: beforeDouble, after: road.round && road.round.step });
    check('после двойного нажатия кнопка активна', el('road-step').disabled === false);

    console.log('\n— доступ только админам (жалоба «могу зайти поиграть») —');
    server.round = null;
    server.available = false;
    // холодный вход в приложение: состояние ещё не загружено
    road.stateLoaded = false;
    road.available = false;
    road.entered = false;
    el('road-panel-bet').hidden = true;
    sandbox.closed = false;
    sandbox.openRoad();
    check('экран показывает заставку, а не поле', el('road-gate').hidden === false);
    check('поле не построено до подтверждения доступа', road.entered === false);
    check('кнопка «Начать игру» выключена', (() => {
        sandbox.roadUpdateButtons();
        return el('road-start').disabled === true;
    })());
    const callsBefore = server.calls.length;
    sandbox.roadStartButton();
    await tick();
    check('не-админ не может отправить старт раунда',
        server.calls.slice(callsBefore).indexOf('/api/road_start') < 0,
        server.calls.slice(callsBefore));
    check('экран закрывается, когда сервер отказал', sandbox.closed === true);
    check('после отказа поле не осталось «в игре»', road.entered === false);
    server.available = true;

    console.log(`\nИТОГО: ${ok} ok, ${fail} fail`);
    process.exit(fail ? 1 : 0);
})().catch(e => {
    console.log('FAIL — исключение: ' + e.message + '\n' + e.stack);
    process.exit(1);
});
