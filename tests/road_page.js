// Задача 125: прогон НАСТОЯЩЕЙ страницы miniapp/index.html в jsdom.
//
// Зачем: предыдущие тесты дёргали функции напрямую и не ловили главную
// жалобу — «нажимаю «Шаг» / нажимаю на поле, ничего не происходит». Здесь
// кликаем так же, как живой игрок: по карточке игры, по «Начать игру», по
// «Шаг» (в том числе во время анимации) и по полю.
//
// jsdom — необязательная зависимость: если её нет, тест честно пропускается
// (`npm i --no-save jsdom`), остальные тесты от неё не зависят.
const fs = require('fs');
const path = require('path');

let JSDOM, VirtualConsole;
try {
    ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (e) {
    console.log('jsdom не установлен — тест страницы пропущен (npm i --no-save jsdom)');
    process.exit(0);
}

const root = path.resolve(__dirname, '..');
const htmlSrc = fs.readFileSync(path.join(root, 'miniapp/index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(root, 'miniapp/app.js'), 'utf8');

let ok = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { ok++; console.log('ok   — ' + name); }
    else { fail++; console.log('FAIL — ' + name + (extra === undefined ? '' : ' ' + JSON.stringify(extra))); }
}

const DIFF = { easy: 0.95, medium: 0.85, heavy: 0.72, hardcore: 0.55 };
const wait = ms => new Promise(r => setTimeout(r, ms));

function buildScenario(available, opts) {
    const options = opts || {};
    const server = { balance: 5000, round: null, seq: 0, calls: [], available, adminOnly: true };
    const errors = [];

    const roundPayload = () => {
        const r = server.round;
        if (!r) return null;
        const mult = Math.floor((0.96 / Math.pow(DIFF[r.difficulty], r.step)) * 100) / 100;
        return {
            id: r.id, bet: r.bet, difficulty: r.difficulty, step: r.step,
            mult, cashout: Math.floor(r.bet * mult), status: r.status,
            server_seed_hash: 'a'.repeat(64), client_seed: 'x', nonce: 1,
        };
    };

    const handlers = {
        '/api/road_state': () => ({
            ok: true, is_admin: server.available, admin_only: true, available: server.available,
            max_steps: 20, min_bet: 1, max_bet: 10000, balance: server.balance,
            difficulties: Object.keys(DIFF).map(id => ({ id, title: id, steps: 20, multipliers: [1.01] })),
            round: server.round && server.round.status === 'active' ? roundPayload() : null,
            history: [],
        }),
        '/api/road_start': p => {
            server.calls.push('/api/road_start');
            if (!server.available) return { ok: false, code: 'SOON' };
            server.balance -= p.amount;
            server.round = { id: 'r' + (++server.seq), bet: p.amount, difficulty: p.difficulty, step: 1, status: 'active' };
            return {
                ok: true, balance: server.balance, round: roundPayload(),
                first_step: { safe: true, step: 1, mult: 1.04, cashout: 0, round: roundPayload(), balance: server.balance },
            };
        },
        '/api/road_step': () => {
            server.calls.push('/api/road_step');
            const r = server.round;
            if (!r || r.status !== 'active') {
                return { ok: false, code: 'ROUND_CLOSED', round: roundPayload(), balance: server.balance };
            }
            r.step += 1;
            return { safe: true, step: r.step, mult: 1.1, cashout: 11, round: roundPayload(), balance: server.balance };
        },
        '/api/road_cashout': () => {
            server.calls.push('/api/road_cashout');
            return { ok: true, payout: 11, balance: server.balance + 11, mult: 1.1, round: roundPayload() };
        },
    };

    const vc = new VirtualConsole();
    vc.on('jsdomError', e => errors.push('jsdomError: ' + e.message));
    // Задача 129: игра намеренно пишет диагностику в console.error
    // ('[road] /api/road_step ✗ 503 …') — это не сбой страницы, а то, по чему
    // заказчик присылает скриншот. Такие строки в «ошибки страницы» не считаем.
    vc.on('error', (...a) => {
        const text = a.map(x => (typeof x === 'string' ? x : (x && x.message) || '')).join(' ');
        if (text.indexOf('[road]') !== -1) { console.log('   (диагностика: ' + text + ')'); return; }
        errors.push('console.error: ' + text);
    });

    const html = htmlSrc
        .replace(/<script src="https:\/\/telegram[^"]*"><\/script>/, '')
        .replace(/<script src="app\.js[^"]*"[^>]*><\/script>/,
            '<script>' + appSrc.replace(/<\/script>/g, '<\\/script>') + '</script>');

    const dom = new JSDOM(html, {
        runScripts: 'dangerously',
        pretendToBeVisual: true,
        url: 'https://example.com/miniapp/',
        virtualConsole: vc,
        beforeParse(window) {
            window.Telegram = { WebApp: {
                initData: 'query_id=1&hash=abc',
                initDataUnsafe: { user: { id: 1, first_name: 'Тест' } },
                expand() {}, ready() {}, onEvent() {}, offEvent() {},
                showAlert(t) { window.__lastAlert = t; },
                HapticFeedback: { impactOccurred() {}, notificationOccurred() {} },
                colorScheme: 'dark', themeParams: {},
                viewportHeight: 800, viewportStableHeight: 800,
                disableVerticalSwipes() {}, setHeaderColor() {}, setBackgroundColor() {},
            } };
            window.fetch = (url, init) => {
                const p = String(url).replace(/^https?:\/\/[^/]+/, '');
                const body = init && init.body ? JSON.parse(init.body) : {};
                if (p === '/api/user' || p === '/api/profile') {
                    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({
                        id: 1, coins: server.balance, first_name: 'Тест', is_admin: server.available }) });
                }
                if (options.stateFails && p === '/api/road_state') {
                    return Promise.resolve({ ok: false, status: 503,
                        json: () => Promise.resolve({ detail: 'сервис просыпается' }) });
                }
                const h = handlers[p];
                if (h) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(h(body)) });
                return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
            };
            window.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 16);
            window.cancelAnimationFrame = id => clearTimeout(id);
        },
    });
    return { dom, server, errors };
}

(async () => {
    console.log('— админ: карточка, старт, шаг, тап по полю —');
    {
        const { dom, server, errors } = buildScenario(true);
        const doc = dom.window.document;
        const R = () => dom.window.eval('road');
        await wait(900);

        check('страница выполняется без ошибок', errors.length === 0, errors.slice(0, 3));
        check('функции игры доступны из разметки (onclick)',
            typeof dom.window.roadStep === 'function' && typeof dom.window.openRoad === 'function');
        check('карточка игры видна админу', doc.getElementById('game-card-road').hidden === false);

        doc.getElementById('game-card-road').click();
        await wait(200);
        check('карточка открывает экран', doc.getElementById('screen-road').classList.contains('active'));
        check('поле построено, заставка снята',
            R().entered === true && doc.getElementById('road-gate').hidden === true);

        doc.getElementById('road-start').click();
        await wait(700);
        check('раунд начался', R().round && R().round.status === 'active');
        check('ставка списана', server.balance === 4990, server.balance);
        check('панель «Забрать/Шаг» показана', doc.getElementById('road-panel-round').hidden === false);
        check('кнопка «Шаг» нажимаема', doc.getElementById('road-step').disabled === false);

        const before = R().round.step;
        doc.getElementById('road-step').click();
        await wait(1600);
        check('шаг от кнопки сработал', R().round && R().round.step === before + 1,
            { before, after: R().round && R().round.step });

        // Задача 129: двойной тап (120 мс) — это ОДНО нажатие, второй шаг не
        // заказывается. Осознанный тап с паузой (>450 мс) — не теряется.
        const beforeBurst = R().round.step;
        doc.getElementById('road-step').click();
        await wait(120);
        doc.getElementById('road-step').click();
        await wait(3000);
        check('двойной тап не делает два шага',
            R().round && R().round.step === beforeBurst + 1,
            { before: beforeBurst, after: R().round && R().round.step });
        check('кнопка после серии шагов активна', doc.getElementById('road-step').disabled === false);

        const beforeQueued = R().round.step;
        doc.getElementById('road-step').click();   // шаг пошёл
        await wait(700);                            // игрок «не увидел» реакцию
        doc.getElementById('road-step').click();   // и нажал ещё раз
        await wait(3200);
        check('нажатие с паузой во время анимации не теряется',
            R().round && R().round.step === beforeQueued + 2,
            { before: beforeQueued, after: R().round && R().round.step });

        const beforeTap = R().round.step;
        doc.getElementById('road-stage').click();
        await wait(1800);
        check('тап по полю делает шаг', R().round && R().round.step === beforeTap + 1,
            { before: beforeTap, after: R().round && R().round.step });

        check('в правилах видна версия клиента', (() => {
            dom.window.roadOpenRules();
            // Задача 131: сборка теперь двузначная-трёхзначная — проверяем формат,
            // а не конкретное число (иначе каждый релиз ломает стенд).
            return /сборка \d{3}/.test(doc.getElementById('road-build').textContent);
        })(), doc.getElementById('road-build').textContent);
        dom.window.close();
    }

    console.log('\n— не-админ: игры нет вообще —');
    {
        const { dom, server, errors } = buildScenario(false);
        const doc = dom.window.document;
        await wait(400);
        check('страница выполняется без ошибок', errors.length === 0, errors.slice(0, 3));
        check('карточки игры нет в списке', doc.getElementById('game-card-road').hidden === true);
        check('бейджа «SOON» нет', doc.getElementById('road-soon-badge').hidden === true);
        dom.window.openRoad();
        await wait(200);
        check('экран игры не открывается', !doc.getElementById('screen-road').classList.contains('active'));
        check('игроку сказали, что игра закрыта', /скоро откроется/.test(String(dom.window.__lastAlert)));
        check('старт раунда на сервер не уходил',
            server.calls.filter(u => u === '/api/road_start').length === 0, server.calls);
        dom.window.close();
    }

    console.log('\n— сервер состояния не отвечает: админ всё равно видит игру —');
    {
        // Задача 128: раньше карточка появлялась ТОЛЬКО после успешного
        // /api/road_state. Если запрос падал, игры в списке не было вообще —
        // заказчик читал это как «игру убрали».
        const { dom, errors } = buildScenario(true, { stateFails: true });
        const doc = dom.window.document;
        await wait(900);
        check('страница выполняется без ошибок', errors.length === 0, errors.slice(0, 3));
        check('карточка игры видна админу без ответа /api/road_state',
            doc.getElementById('game-card-road').hidden === false);
        doc.getElementById('game-card-road').click();
        await wait(300);
        check('экран игры открылся', doc.getElementById('screen-road').classList.contains('active'));
        check('вместо вечной загрузки — причина', doc.getElementById('road-gate').hidden === false
            && /не удалось|не отвечает/i.test(doc.getElementById('road-gate-text').textContent),
            doc.getElementById('road-gate-text').textContent);
        check('есть кнопка «Попробовать снова»', doc.getElementById('road-gate-retry').hidden === false);
        dom.window.close();
    }

    console.log(`\nИТОГО: ${ok} ok, ${fail} fail`);
    process.exit(fail ? 1 : 0);
})().catch(e => {
    console.log('FAIL — исключение: ' + e.message + '\n' + e.stack);
    process.exit(1);
});
