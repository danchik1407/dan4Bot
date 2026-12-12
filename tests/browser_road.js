// Задача 131: прогон НАСТОЯЩЕЙ страницы в настоящем Chromium (headless).
//
// Зачем: jsdom не считает CSS, а именно в CSS жила причина «героя не видно».
// Здесь страница рисуется движком браузера 390x844 (как телефон заказчика),
// поэтому видно и геометрию героя, и z-index, и обрезание overflow.
//
// Что делает скрипт:
//   1) поднимает статический сервер на папку miniapp/ (реальные файлы и
//      реальные 404 на картинки — как на проде);
//   2) подменяет /api/* ответами «как сервер» (деньги и шаги считает mock,
//      правила берутся из road.py при --real-road, иначе из таблицы ниже);
//   3) проходит сценарий: карточка → «Начать игру» → «Шаг» → тап по монете →
//      «Забрать», плюс режим АВТО;
//   4) пишет скриншоты, консоль браузера, все запросы и падения.
//
// Запуск (в песочнице браузер берётся из @sparticuz/chromium):
//   NODE_PATH=/tmp/node_modules LD_LIBRARY_PATH=/tmp/al2023/lib \
//   node tests/browser_road.js --chromium /tmp/chromium --out /tmp/road-shots
//
// Зависимости: playwright-core (+ любой chromium). Без них тест честно
// пропускается, а не падает.
const http = require('http');
const fs = require('fs');
const path = require('path');

let pw;
try {
    ({ chromium: pw } = require('playwright-core'));
} catch (e) {
    console.log('— browser_road: пропущен (нужен playwright-core) —');
    process.exit(0);
}

const ROOT = path.resolve(__dirname, '..');
const MINIAPP = path.join(ROOT, 'miniapp');

function arg(name, def) {
    const i = process.argv.indexOf('--' + name);
    if (i === -1) return def;
    const v = process.argv[i + 1];
    return v && !v.startsWith('--') ? v : true;
}

const OUT = String(arg('out', '/tmp/road-shots'));
const EXE = arg('chromium', process.env.CHROMIUM_PATH || '');
const ONLY = arg('only', '');   // 'hardcore' — гонять одну сложность
fs.mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------ статика ------
const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json',
    '.woff2': 'font/woff2', '.mp3': 'audio/mpeg',
};
const staticLog = [];
const server = http.createServer((req, res) => {
    const url = decodeURIComponent(String(req.url || '/').split('?')[0]);
    // В index.html жёстко прописан <base href="/miniapp/">, поэтому браузер
    // просит /miniapp/style.css даже когда страницу отдали с корня.
    const clean = url === '/' ? 'index.html' : url.replace(/^\/+/, '').replace(/^miniapp\//, '');
    const rel = clean;
    const file = path.join(MINIAPP, rel);
    if (!file.startsWith(MINIAPP)) { res.writeHead(403); res.end('no'); return; }
    fs.readFile(file, (err, buf) => {
        if (err) {
            staticLog.push('404 ' + url);
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('not found');
            return;
        }
        staticLog.push('200 ' + url + ' ' + buf.length);
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(buf);
    });
});

// -------------------------------------------------------------- mock API ---
// Таблицы множителей берём ИЗ НАСТОЯЩЕГО road.py (а не переписываем руками):
// так стенд не разойдётся с сервером. Нет python — берём копию ниже, за ней
// следит tests/road_logic.py (он сверяет road.MULT_TABLES с эталоном).
const FALLBACK_TABLES = [
    { id: 'hardcore', title: 'Хардкор', steps: 10, rtp: 0.96, max_payout: 1000000,
      multipliers: [1.45, 2.22, 3.47, 5.56, 9.13, 15.3, 26.2, 45.6, 80.8, 145] },
    { id: 'heavy', title: 'Тяжёлая', steps: 10, rtp: 0.96, max_payout: 1000000,
      multipliers: [1.19, 1.47, 1.84, 2.32, 2.97, 3.8, 4.9, 6.4, 8.4, 11.2] },
    { id: 'medium', title: 'Средняя', steps: 12, rtp: 0.96, max_payout: 1000000,
      multipliers: [1.08, 1.22, 1.38, 1.57, 1.79, 2.06, 2.38, 2.78, 3.27, 3.89, 4.67, 5.67] },
    { id: 'easy', title: 'Лёгкая', steps: 12, rtp: 0.96, max_payout: 1000000,
      multipliers: [1.00, 1.03, 1.07, 1.11, 1.15, 1.20, 1.25, 1.30, 1.36, 1.43, 1.50, 1.58] },
];

function loadTables() {
    try {
        const out = require('child_process').execFileSync('python3', ['-c',
            'import json, road; print(json.dumps(road.table_payload()))'],
            { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
        const parsed = JSON.parse(out);
        if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch (e) { /* python недоступен — работаем копией */ }
    return FALLBACK_TABLES;
}

const TABLES = loadTables();
const TABLE = {};
TABLES.forEach(t => { TABLE[t.id] = t; });
const MAX_STEPS = Math.max.apply(null, TABLES.map(t => t.steps));

function stepsOf(diff) {
    const t = TABLE[diff];
    return t ? t.steps : MAX_STEPS;
}

function multOf(diff, step) {
    const t = TABLE[diff];
    if (!t || !step) return 1;
    const i = Math.min(step, t.multipliers.length) - 1;
    return t.multipliers[Math.max(0, i)];
}

const db = {
    balance: 97000, isAdmin: true, round: null, seq: 0,
    requests: [], failedAssets: [],
    fatal: String(arg('fatal-asset', '')) === 'true',   // имитировать «нет файла героя»
    // Имитация самого частого серверного сбоя: ставка списана, а раунд не
    // прочитался (RLS / service key / миграция) — /api/road_start отдаёт
    // round: null. Именно на этом клиент раньше запирал кнопки.
    startNoRound: false,
    loseOnStep: 0,        // на этом шаге машина сбивает героя (0 = не сбивает)
    stepCalls: 0,         // сколько раз клиент дёрнул /api/road_step
    stateFail: false,     // /api/road_state отвечает 503 (сервер лежит)
};

function roundPayload() {
    const r = db.round;
    if (!r) return null;
    const mult = multOf(r.difficulty, r.step);
    return {
        id: r.id, bet: r.bet, difficulty: r.difficulty, step: r.step, mult,
        cashout: Math.floor(r.bet * mult), status: r.status,
        server_seed_hash: 'b'.repeat(64), client_seed: 'client', nonce: 1,
    };
}

function roadState() {
    return {
        ok: true, is_admin: db.isAdmin, admin_only: true, available: true,
        max_steps: MAX_STEPS, min_bet: 1, max_bet: 10000, balance: db.balance,
        difficulties: TABLES,
        round: db.round && db.round.status === 'active' ? roundPayload() : null,
        history: [],
    };
}

function apiAnswer(route, body) {
    const url = route.request().url();
    const p = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    const payload = body || {};

    if (p === '/api/health') return { service: 'aura-api', ok: true, build: 'mock' };
    if (p === '/api/user') {
        return {
            id: 1, user_id: 1, coins: db.balance, first_name: 'Тест', username: 'tester',
            is_admin: db.isAdmin, level: 7, snowflakes: 0, inventory: [], pets: [],
        };
    }
    if (p === '/api/road_state') return roadState();
    if (p === '/api/road_start') {
        const bet = Math.max(1, Math.min(10000, Number(payload.amount || payload.bet || 10)));
        const diff = String(payload.difficulty || 'easy');
        db.balance -= bet;
        if (db.startNoRound) return { ok: true, balance: db.balance, round: null };
        db.round = { id: 'r' + (++db.seq), bet, difficulty: diff, step: 1, status: 'active' };
        const safe = true;   // диагностика: шаг всегда безопасный
        return {
            ok: true, balance: db.balance, round: roundPayload(),
            first_step: { safe, step: 1, mult: multOf(diff, 1), cashout: 0, round: roundPayload(), balance: db.balance },
        };
    }
    if (p === '/api/road_step') {
        const r = db.round;
        if (!r || r.status !== 'active') return { ok: false, code: 'ROUND_CLOSED', round: roundPayload(), balance: db.balance };
        if (r.step >= stepsOf(r.difficulty)) {
            return { ok: false, code: 'MAX_STEPS', step: r.step, round: roundPayload(), balance: db.balance };
        }
        db.stepCalls += 1;
        r.step += 1;
        const mult = multOf(r.difficulty, r.step);
        if (db.loseOnStep && r.step >= db.loseOnStep) {
            r.status = 'lost';
            const lost = roundPayload();
            db.round = r;
            return { safe: false, step: r.step, mult: 0, cashout: 0, round: lost, balance: db.balance };
        }
        return { safe: true, step: r.step, mult, cashout: Math.floor(r.bet * mult), round: roundPayload(), balance: db.balance };
    }
    if (p === '/api/road_cashout') {
        const r = db.round;
        if (!r || r.status !== 'active') return { ok: false, code: 'ROUND_CLOSED', round: roundPayload(), balance: db.balance };
        const mult = multOf(r.difficulty, r.step);
        const payout = Math.floor(r.bet * mult);
        r.status = 'won';
        db.balance += payout;
        const done = roundPayload();
        db.round = null;
        return { ok: true, payout, balance: db.balance, mult, round: done };
    }
    return { ok: true, mock: true };
}

// -------------------------------------------------------------- прогон -----
const consoleLog = [];
const netLog = [];

function attach(page) {
    page.on('console', m => consoleLog.push(m.type() + ': ' + m.text()));
    page.on('pageerror', e => consoleLog.push('pageerror: ' + (e && e.message)));
    page.on('requestfailed', r => netLog.push('FAILED ' + r.url() + ' ' + ((r.failure() || {}).errorText || '')));
    page.on('response', r => {
        const u = r.url();
        if (u.indexOf('/api/') !== -1 || r.status() >= 400) netLog.push(r.status() + ' ' + u.replace(/^https?:\/\/[^/]+/, ''));
    });
}

async function shot(page, name) {
    const file = path.join(OUT, name + '.png');
    await page.screenshot({ path: file });
    return file;
}

const report = [];
function ok(name, cond, extra) {
    report.push({ name, pass: Boolean(cond), extra });
    console.log((cond ? 'ok   — ' : 'FAIL — ') + name + (extra === undefined ? '' : ' ' + JSON.stringify(extra)));
}

async function heroInfo(page) {
    return page.evaluate(() => {
        const el = document.getElementById('road-hero');
        const body = document.getElementById('road-hero-body');
        const img = document.getElementById('road-hero-img');
        const stage = document.getElementById('road-stage');
        const r = el ? el.getBoundingClientRect() : null;
        const rb = body ? body.getBoundingClientRect() : null;
        const ri = img ? img.getBoundingClientRect() : null;
        const rs = stage ? stage.getBoundingClientRect() : null;
        const cs = el ? getComputedStyle(el) : null;
        const csb = body ? getComputedStyle(body) : null;
        return {
            stage: rs && { x: Math.round(rs.x), y: Math.round(rs.y), w: Math.round(rs.width), h: Math.round(rs.height) },
            hero: r && { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
            body: rb && { x: Math.round(rb.x), y: Math.round(rb.y), w: Math.round(rb.width), h: Math.round(rb.height) },
            img: ri && { x: Math.round(ri.x), y: Math.round(ri.y), w: Math.round(ri.width), h: Math.round(ri.height) },
            heroCss: cs && { display: cs.display, opacity: cs.opacity, zIndex: cs.zIndex, overflow: cs.overflow, width: cs.width, height: cs.height },
            bodyCss: csb && { top: csb.top, height: csb.height, width: csb.width, position: csb.position },
            imgNatural: img && { w: img.naturalWidth, h: img.naturalHeight, complete: img.complete },
            hatchY: getComputedStyle(stage || document.body).getPropertyValue('--hatch-y'),
            heroSize: getComputedStyle(stage || document.body).getPropertyValue('--hero-size'),
            traffic: {
                count: (road.traffic || []).length,
                cars: Array.from(document.querySelectorAll('.road-car')).slice(0, 4).map(c => {
                    const r = c.getBoundingClientRect();
                    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
                }),
            },
            state: { available: road.available, entered: road.entered, busy: road.busy, mounted: road.mounted, step: road.round && road.round.step, difficulty: road.difficulty },
        };
    }).catch(e => ({ error: String(e && e.message) }));
}

async function buttons(page) {
    return page.evaluate(() => {
        const g = id => document.getElementById(id);
        const info = el => el ? { hidden: el.hidden, disabled: el.disabled, text: (el.textContent || '').trim().slice(0, 40) } : null;
        return {
            gate: info(g('road-gate')), gateText: g('road-gate-text') && g('road-gate-text').textContent,
            bet: info(g('road-panel-bet')), roundPanel: info(g('road-panel-round')), auto: info(g('road-panel-auto')),
            start: info(g('road-start')), step: info(g('road-step')), cashout: info(g('road-cashout')),
        };
    }).catch(e => ({ error: String(e && e.message) }));
}

(async () => {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const base = 'http://127.0.0.1:' + port + '/';
    console.log('статика: ' + base);

    const browser = await pw.launch({
        executablePath: EXE ? String(EXE) : undefined,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--single-process',
               '--no-zygote', '--hide-scrollbars', '--mute-audio'],
    });
    const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
        isMobile: true, hasTouch: true,
    });
    const page = await ctx.newPage();
    attach(page);

    await page.addInitScript(() => {
        window.Telegram = { WebApp: {
            initData: 'query_id=AA&user=%7B%22id%22%3A1%7D&hash=abc',
            initDataUnsafe: { user: { id: 1, first_name: 'Тест', username: 'tester' } },
            version: '7.0', platform: 'android', colorScheme: 'dark', themeParams: {},
            viewportHeight: 844, viewportStableHeight: 844,
            expand() {}, ready() {}, close() {}, onEvent() {}, offEvent() {},
            showAlert(t) { (window.__alerts = window.__alerts || []).push(String(t)); },
            showConfirm(t, cb) { (window.__alerts = window.__alerts || []).push(String(t)); if (cb) cb(true); },
            openLink() {}, openTelegramLink() {}, setHeaderColor() {}, setBackgroundColor() {},
            disableVerticalSwipes() {}, isExpanded: true,
            HapticFeedback: { impactOccurred() {}, notificationOccurred() {}, selectionChanged() {} },
            MainButton: { show() {}, hide() {}, setText() {}, onClick() {}, offClick() {} },
            BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
        } };
    });

    await page.route('**/api/**', async route => {
        let body = null;
        try { body = route.request().postDataJSON(); } catch (e) { body = null; }
        const p = route.request().url().replace(/^https?:\/\/[^/]+/, '').split('?')[0];
        db.requests.push({ path: p, body });
        if (db.stateFail && p === '/api/road_state') {
            await route.fulfill({ status: 503, contentType: 'application/json',
                body: JSON.stringify({ detail: 'Сервер просыпается' }) });
            return;
        }
        const answer = apiAnswer(route, body);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
    });

    // «нет файла героя»: отдаём 404 на картинку, чтобы проверить заглушку.
    if (db.fatal) {
        await page.route('**/road/hero.webp*', route => route.fulfill({ status: 404, body: 'nope' }));
    }

    // В песочнице наружу пускают только github/npm/pypi, поэтому telegram-web-app.js
    // и Google Fonts отдают ERR_CONNECTION_CLOSED. Это ограничение стенда, а не
    // баг игры: подменяем их пустыми ответами (Telegram уже застаблен выше), чтобы
    // «нет ошибок в консоли» означало именно ошибки страницы.
    for (const host of ['https://telegram.org/**', 'https://fonts.googleapis.com/**',
                        'https://fonts.gstatic.com/**']) {
        await page.route(host, route => route.fulfill({
            status: 200,
            contentType: host.indexOf('googleapis') !== -1 ? 'text/css' : 'text/javascript',
            body: '',
        }));
    }

    await page.goto(base, { waitUntil: 'load' });
    await page.waitForTimeout(2500);
    await shot(page, '00-start');

    ok('профиль загрузился (баланс в шапке)', await page.evaluate(() => {
        const el = document.querySelector('.game-balance-val');
        return Boolean(el && /\d/.test(el.textContent || ''));
    }), await page.evaluate(() => (document.querySelector('.game-balance-val') || {}).textContent));

    // открыть карточку дороги
    const card = page.locator('#game-card-road');
    await card.scrollIntoViewIfNeeded();
    await shot(page, '01-home');
    await card.click();
    await page.waitForTimeout(1800);
    await shot(page, '02-road-open');
    ok('экран дороги открылся', await page.evaluate(() => {
        const s = document.getElementById('screen-road');
        return Boolean(s && s.classList.contains('active'));
    }));

    let b = await buttons(page);
    console.log('кнопки после входа: ' + JSON.stringify(b));
    ok('заставки нет (доступ подтверждён)', b.gate && b.gate.hidden === true, b.gate);
    ok('«Начать игру» активна', b.start && b.start.disabled === false, b.start);

    const beforeHero = await heroInfo(page);
    console.log('герой сразу после входа: ' + JSON.stringify(beforeHero));
    ok('герой в пределах поля', beforeHero.hero && beforeHero.stage
        && beforeHero.img && beforeHero.img.y >= beforeHero.stage.y - 2
        && beforeHero.img.y + beforeHero.img.h <= beforeHero.stage.y + beforeHero.stage.h + 2, {
        stage: beforeHero.stage, img: beforeHero.img,
    });
    ok('герой не нулевой и не за краем', beforeHero.img && beforeHero.img.w > 30 && beforeHero.img.x >= -2, beforeHero.img);

    // старт
    await page.locator('#road-start').click();
    await page.waitForTimeout(1400);
    await shot(page, '03-field');
    b = await buttons(page);
    console.log('кнопки после старта: ' + JSON.stringify(b));
    ok('старт открыл панель раунда', b.roundPanel && b.roundPanel.hidden === false, b.roundPanel);
    ok('после старта герой на первой полосе', await page.evaluate(() => road.heroLane >= 1), await page.evaluate(() => road.heroLane));
    const afterStart = await heroInfo(page);
    ok('герой видим после старта', afterStart.img && afterStart.img.w > 30
        && afterStart.img.y >= afterStart.stage.y - 2
        && afterStart.img.y + afterStart.img.h <= afterStart.stage.y + afterStart.stage.h + 2, afterStart.img);

    // машины: должны быть в DOM и ехать (rAF тикает)
    const cars1 = await page.evaluate(() => Array.from(document.querySelectorAll('.road-car'))
        .map(c => c.getBoundingClientRect().y).join(','));
    await page.waitForTimeout(500);
    const cars2 = await page.evaluate(() => Array.from(document.querySelectorAll('.road-car'))
        .map(c => c.getBoundingClientRect().y).join(','));
    ok('машины едут по полю', Boolean(cars1) && cars1 !== cars2 && cars1 !== '', { cars1, cars2 });

    // шаг кнопкой (и проверяем, что это РОВНО один запрос к серверу)
    const stepBefore = await page.evaluate(() => (road.round || {}).step);
    const callsBefore = db.stepCalls;
    await page.locator('#road-step').click();
    await page.waitForTimeout(800);
    ok('«Шаг» = один запрос к серверу', db.stepCalls === callsBefore + 1,
        { было: callsBefore, стало: db.stepCalls });
    await page.waitForTimeout(1200);
    await shot(page, '04-step');
    const stepAfter = await page.evaluate(() => (road.round || {}).step);
    ok('«Шаг» двигает раунд', Number(stepAfter) === Number(stepBefore) + 1, { stepBefore, stepAfter });

    // тап по монете следующей полосы
    const lane = await page.evaluate(() => (road.round || {}).step + 1);
    const tapBefore = await page.evaluate(() => (road.round || {}).step);
    const coin = page.locator('#road-world .road-lane[data-lane="' + lane + '"] .rd-coin');
    if (await coin.count()) {
        await coin.first().click({ force: true });
        await page.waitForTimeout(1200);
        await shot(page, '05-tap');
        const tapAfter = await page.evaluate(() => (road.round || {}).step);
        ok('тап по монете = шаг', Number(tapAfter) === Number(tapBefore) + 1, { tapBefore, tapAfter });
    } else {
        ok('тап по монете = шаг', false, 'монеты следующей полосы нет в DOM');
    }

    // забрать
    await page.locator('#road-cashout').click();
    await page.waitForTimeout(1400);
    await shot(page, '06-cashout');
    b = await buttons(page);
    ok('«Забрать» вернул панель ставки', b.bet && b.bet.hidden === false, b.bet);

    // АВТО
    await page.locator('#road-auto-switch').click();
    await page.waitForTimeout(400);
    ok('панель настроек АВТО видна при включённом тумблере',
        await page.evaluate(() => document.getElementById('road-auto-box').hidden === false));
    await shot(page, '07-auto-on');
    await page.locator('#road-auto-switch').click();
    await page.waitForTimeout(300);
    ok('панель настроек АВТО скрыта при выключенном тумблере',
        await page.evaluate(() => document.getElementById('road-auto-box').hidden === true));

    // все сложности и множители (витрина раунда)
    const diffs = ['easy', 'medium', 'heavy', 'hardcore'];
    for (const d of diffs) {
        if (ONLY && ONLY !== d) continue;
        const shown = await page.evaluate(dd => {
            road.difficulty = dd;
            roadBuildDifficulty();
            const cfg = (road.config || []).find(c => c.id === dd);
            return cfg ? cfg.multipliers.slice(0, 5) : null;
        }, d);
        console.log('множители ' + d + ': ' + JSON.stringify(shown));
        report.push({ name: 'таблица ' + d, pass: Array.isArray(shown), extra: shown });
    }

    // --- сценарий 5: проигрыш (машина сбивает) -------------------------------
    db.loseOnStep = 0;
    // Сложность переключаем КНОПКОЙ, как игрок: тогда и подписи на плашках,
    // и подсветка кнопки совпадают с тем, что на сервере.
    await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('#road-diff button'))
            .find(b => b.dataset.diff === 'easy');
        if (btn) btn.click();
    });
    await page.waitForTimeout(300);
    await page.locator('#road-start').click();
    await page.waitForTimeout(900);
    db.loseOnStep = 2;
    await page.locator('#road-step').click();
    await page.waitForTimeout(2600);
    await shot(page, '12-lose');
    const afterLose = await buttons(page);
    ok('проигрыш возвращает панель ставки', afterLose.bet && afterLose.bet.hidden === false, afterLose.bet);
    ok('после проигрыша герой снова на тротуаре',
        await page.evaluate(() => !road.round && road.heroLane === 0),
        await page.evaluate(() => ({ round: road.round, lane: road.heroLane })));
    db.loseOnStep = 0;

    // --- сценарий 6: АВТО (включено) ------------------------------------------
    await page.locator('#road-auto-switch').click();
    await page.waitForTimeout(300);
    await page.evaluate(() => {
        const btn = document.querySelector('#road-auto-rounds button[data-rounds="5"]');
        if (btn) btn.click();
    });
    const stepCallsBeforeAuto = db.stepCalls;
    await page.locator('#road-start').click();
    await page.waitForTimeout(2000);
    const autoRunning = await page.evaluate(() => ({
        running: road.auto.running, played: road.auto.played, on: road.auto.on,
        panel: !document.getElementById('road-panel-auto').hidden,
    }));
    await shot(page, '13-auto');
    ok('АВТО запускает раунды и показывает свою панель',
        autoRunning.running && autoRunning.on && autoRunning.panel, autoRunning);
    ok('АВТО реально шагает', db.stepCalls > stepCallsBeforeAuto,
        { было: stepCallsBeforeAuto, стало: db.stepCalls });
    await page.evaluate(() => roadStopAuto());
    await page.waitForTimeout(600);
    await page.locator('#road-auto-switch').click();   // выключаем АВТО обратно
    await page.waitForTimeout(300);

    // --- сценарий 2: сервер не отдал раунд (round: null) ---------------------
    db.startNoRound = true;
    await page.locator('#road-start').click();
    await page.waitForTimeout(600);
    await shot(page, '08-start-no-round');
    const stuckSoon = await page.evaluate(() => document.getElementById('road-start').disabled);
    await page.waitForTimeout(9600);   // дольше 8-секундной страховки busy
    const stuckLater = await page.evaluate(() => document.getElementById('road-start').disabled);
    await shot(page, '09-start-no-round-after');
    ok('сбой старта не запирает «Начать игру» навсегда', stuckLater === false,
        { сразу: stuckSoon, через10с: stuckLater });
    db.startNoRound = false;

    // --- сценарий 3: картинка героя не загрузилась ---------------------------
    db.fatal = true;
    await page.unroute('**/road/hero.webp*').catch(() => {});
    await page.route('**/road/hero.webp*', route => route.fulfill({ status: 404, body: 'nope' }));
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(2200);
    await page.locator('#game-card-road').scrollIntoViewIfNeeded();
    await page.locator('#game-card-road').click();
    await page.waitForTimeout(2000);
    const noHero = await buttons(page);
    await shot(page, '10-hero-404');
    ok('без картинки героя игра всё равно открывается', noHero.start && noHero.start.disabled === false, noHero.start);
    ok('без картинки героя рисуется заглушка', await page.evaluate(() => {
        const body = document.getElementById('road-hero-body');
        const img = document.getElementById('road-hero-img');
        const r = body.getBoundingClientRect();
        return body.classList.contains('is-missing') && img.hidden
            && r.width > 30 && r.height > 30;
    }), await page.evaluate(() => {
        const body = document.getElementById('road-hero-body');
        const r = body.getBoundingClientRect();
        return { cls: body.className, w: Math.round(r.width), h: Math.round(r.height),
                 err: road.lastError, assets: road.assets };
    }));

    // --- сценарий 4: множители на плашках (Хардкор) --------------------------
    // Сложность нельзя сменить в активном раунде — это правило игры. Закрываем
    // «висящий» раунд от прошлого сценария и перечитываем состояние, как это
    // сделал бы игрок кнопкой «Забрать».
    db.round = null;
    await page.evaluate(() => roadLoadState(true));
    await page.waitForTimeout(300);
    console.log('   перед выбором Хардкора: ' + JSON.stringify(await page.evaluate(() => ({
        difficulty: road.difficulty, busy: road.busy, round: road.round && road.round.status,
        buttons: Array.from(document.querySelectorAll('#road-diff button')).map(b => b.dataset.diff),
        available: road.available,
    }))));
    await page.evaluate(() => {
        document.querySelectorAll('#road-diff button').forEach(b => {
            if (b.dataset.diff === 'hardcore') b.click();
        });
    });
    await page.waitForTimeout(400);
    console.log('   после выбора Хардкора: ' + JSON.stringify(await page.evaluate(() => ({
        difficulty: road.difficulty, lanes: document.querySelectorAll('#road-world .road-lane').length,
    }))));
    const shown = await page.evaluate(() => Array.from(
        document.querySelectorAll('#road-world .road-lane .rd-mult')).slice(0, 4)
        .map(el => (el.textContent || '').trim()));
    await shot(page, '11-hardcore-mults');
    const lanes = await page.evaluate(() => document.querySelectorAll('#road-world .road-lane').length);
    ok('у Хардкора 10 полос (по таблице сервера)', lanes === 10, lanes);
    const wanted = ['×1,45', '×2,22', '×3,47', '×5,56'];
    ok('Хардкор показывает ×1,45 / ×2,22 / ×3,47 / ×5,56',
        JSON.stringify(shown) === JSON.stringify(wanted), { shown, wanted });

    // --- сценарий 7: все 4 сложности, АВТО выкл. и вкл. ----------------------
    for (const d of ['easy', 'medium', 'heavy', 'hardcore']) {
        // Приводим экран в исходное состояние: раунд закрыт, авто выключено.
        await page.evaluate(async dd => {
            road.auto.running = false;
            road.auto.on = false;
            roadSetAutoSwitch(false);
            if (road.round && road.round.status === 'active') await roadCashout(true);
            road.difficulty = dd;
            roadBuildField();
            roadRenderField(true);
        }, d);
        await page.waitForTimeout(400);

        // 1) АВТО выключено: старт → шаг → забрать
        console.log('   перед старт-кликом ' + d + ': ' + JSON.stringify(await page.evaluate(() => ({
            busy: road.busy, autoOn: road.auto.on, autoRun: road.auto.running,
            disabled: document.getElementById('road-start').disabled,
            round: road.round && road.round.status, balance: road.balance, bet: road.bet,
        }))));
        await page.locator('#road-start').click();
        await page.waitForTimeout(1000);
        const started = await page.evaluate(() => ({
            active: Boolean(road.round && road.round.status === 'active'),
            step: road.round && road.round.step,
            limit: roadStepsFor(road.difficulty),
            lanes: document.querySelectorAll('#road-world .road-lane').length,
        }));
        ok(`${d}: авто выкл — раунд стартовал (шаг 1 из ${started.limit})`,
            started.active && Number(started.step) === 1, started);
        await page.locator('#road-step').click();
        await page.waitForTimeout(900);
        const stepped = await page.evaluate(() => (road.round || {}).step);
        ok(`${d}: авто выкл — «Шаг» работает`, Number(stepped) === 2, stepped);
        await page.locator('#road-cashout').click();
        await page.waitForTimeout(1000);
        ok(`${d}: авто выкл — «Забрать» закрыл раунд`,
            await page.evaluate(() => !road.round), await page.evaluate(() => road.round));

        // 2) АВТО включено: ставим 2 раунда по 2 шага и жмём старт
        await page.evaluate(() => {
            road.auto.on = true;
            roadSetAutoSwitch(true);
            road.auto.steps = 2;
            road.auto.rounds = 2;
            road.auto.played = 0;
        });
        await page.locator('#road-start').click();
        await page.waitForTimeout(3000);
        const autoRes = await page.evaluate(() => ({
            running: road.auto.running, played: road.auto.played,
            panel: !document.getElementById('road-panel-auto').hidden,
        }));
        ok(`${d}: авто вкл — раунды идут`, autoRes.played >= 1 && autoRes.panel, autoRes);
        await page.evaluate(() => roadStopAuto());
        await page.waitForTimeout(600);
        await page.evaluate(async () => {
            road.auto.on = false;
            roadSetAutoSwitch(false);
            if (road.round && road.round.status === 'active') await roadCashout(true);
        });
        await page.waitForTimeout(400);
    }
    await shot(page, '14-fourth-difficulty');

    // --- сценарий 8: /api/road_state упал, «Повторить» возвращает в игру ------
    db.round = null;
    db.stateFail = true;
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(2200);
    await page.route('**/road/hero.webp*', route => route.fulfill({ status: 404, body: 'nope' }));
    await page.locator('#game-card-road').scrollIntoViewIfNeeded();
    await page.locator('#game-card-road').click();
    await page.waitForTimeout(2500);
    await shot(page, '15-state-503');
    const gateInfo = await page.evaluate(() => {
        const gate = document.getElementById('road-gate');
        const retry = document.getElementById('road-gate-retry');
        return {
            gateVisible: gate && !gate.hidden,
            text: (document.getElementById('road-gate-text') || {}).textContent,
            retryVisible: retry && !retry.hidden,
        };
    });
    ok('упавший /api/road_state: на экране причина и кнопка повтора',
        gateInfo.gateVisible && gateInfo.retryVisible
        && /Не удалось загрузить|сервер/i.test(gateInfo.text || ''), gateInfo);
    db.stateFail = false;
    await page.locator('#road-gate-retry').click();
    await page.waitForTimeout(2200);
    const afterRetry = await buttons(page);
    await shot(page, '16-after-retry');
    ok('«Попробовать снова» входит в игру', afterRetry.gate && afterRetry.gate.hidden === true
        && afterRetry.start && afterRetry.start.disabled === false, afterRetry.start);

    // итоговые логи
    // 404 (нет картинки героя) и 503 (сервер не отдал состояние) стенд создаёт
    // САМ — в сценариях 3 и 8 именно эти ответы и проверяются. Всё остальное
    // в консоли считается ошибкой страницы.
    const expected = /status of (404|503)/;
    const errors = consoleLog.filter(l => (/^pageerror:/.test(l) || (/^error:/.test(l) && l.indexOf('[road]') === -1))
        && !expected.test(l));
    const badNet = staticLog.filter(l => l.indexOf('404') === 0);
    console.log('\n--- 404 статики: ' + JSON.stringify(badNet) + ' ---');
    console.log('--- сеть: ' + JSON.stringify(netLog, null, 0) + ' ---');
    console.log('--- консоль ---');
    consoleLog.forEach(l => console.log('   ' + l));
    fs.writeFileSync(path.join(OUT, 'console.log'), consoleLog.join('\n'));
    fs.writeFileSync(path.join(OUT, 'network.log'),
        staticLog.concat(netLog, db.requests.map(r => 'REQ ' + r.path + ' ' + JSON.stringify(r.body))).join('\n'));

    ok('нет ошибок страницы', errors.length === 0, errors.slice(0, 5));
    ok('нет 404 у статики', badNet.length === 0, badNet.slice(0, 5));

    await browser.close();
    server.close();

    const failed = report.filter(r => !r.pass).length;
    console.log('\nитог: ' + (report.length - failed) + ' ok, ' + failed + ' fail; скриншоты: ' + OUT);
    process.exit(failed ? 1 : 0);
})().catch(e => {
    console.error('СБОЙ ПРОГОНА: ' + (e && e.stack || e));
    try { server.close(); } catch (x) {}
    process.exit(2);
});
