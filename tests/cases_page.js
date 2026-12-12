// Задача 127: прогон НАСТОЯЩЕЙ страницы miniapp/index.html в jsdom —
// кейс AG и мгновенная покупка в магазине.
//
// jsdom — необязательная зависимость: если её нет, тест честно пропускается
// (`npm i --no-save jsdom`).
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
const wait = ms => new Promise(r => setTimeout(r, ms));

// Задача 130: сервер больше НЕ присылает проценты (это внутренняя информация),
// и за открытие выпадает ровно один приз.
const CASE_TABLE = {
    id: 'ag_case', title: 'Кейс AG', subtitle: 'AG CASE', price: 1500, single: true,
    rewards: [
        { kind: 'capsule', item_id: 'galactic', amount: 1, title: 'Галактическая капсула', emoji: '🌌' },
        { kind: 'capsule', item_id: 'diamond', amount: 1, title: 'Алмазная капсула', emoji: '💎' },
        { kind: 'capsule', item_id: 'ruby', amount: 1, title: 'Рубиновая капсула', emoji: '♦️' },
        { kind: 'capsule', item_id: 'uniq_capsule', amount: 1, title: 'Уникальная капсула', emoji: '⚱️' },
        { kind: 'capsule', item_id: 'capsule', amount: 1, title: 'Обычная капсула', emoji: '💊' },
        { kind: 'coins', amount: 800, title: '800 коинов', emoji: '🪙' },
        { kind: 'coins', amount: 100, title: '100 коинов', emoji: '🪙' },
        { kind: 'coins', amount: 50, title: '50 коинов', emoji: '🪙' },
        { kind: 'coins', amount: 0, title: '0 коинов', emoji: '🪙' },
    ],
};

const SHOP = {
    items: [
        { id: 'capsule', name: 'Обычная капсула', short_name: 'Капсула', emoji: '💊', price: 100,
          stock: 3000, stock_total: 3000, daily_limit: null, shop_image: 'cap_shop_normal.png',
          inventory_image: 'inv_capsule.png', unlimited: false },
        { id: 'ruby', name: 'Рубиновая капсула', short_name: 'Рубиновая', emoji: '♦️', price: 1000,
          stock: 100, stock_total: 100, daily_limit: null, shop_image: 'cap_shop_ruby.png',
          inventory_image: 'inv_ruby.png', unlimited: false },
    ],
    sold_out: [], passive_rates: {}, stock_enabled: true,
};

function buildScenario() {
    const server = { balance: 5000, stock: 3000, calls: [], opens: 0 };
    const errors = [];

    const handlers = {
        '/api/case_info': () => CASE_TABLE,
        '/api/open_case': () => {
            server.calls.push('/api/open_case');
            server.opens += 1;
            server.balance -= 1500;   // приз — капсула, коинов не начисляем
            // Задача 130: один приз. Второе открытие — «пусто» (0 коинов),
            // чтобы проверить, что пустота показывается монетой с нулём.
            if (server.opens === 2) {
                return {
                    ok: true, case: 'ag_case', price: 1500,
                    rewards: [{ kind: 'coins', amount: 0, title: '0 коинов', emoji: '🪙' }],
                    coins: 0, items: [], empty: true,
                    new_balance: server.balance, inventory: [],
                };
            }
            return {
                ok: true, case: 'ag_case', price: 1500,
                rewards: [
                    { kind: 'capsule', item_id: 'ruby', amount: 1, title: 'Рубиновая капсула', emoji: '♦️' },
                ],
                coins: 0, items: ['ruby'], empty: false,
                new_balance: server.balance, inventory: ['ruby'],
            };
        },
        '/api/shop_items': () => Object.assign({ ok: true }, SHOP),
        '/api/buy_item': () => {
            server.calls.push('/api/buy_item');
            server.balance -= 100;
            server.stock -= 1;
            return { ok: true, new_balance: server.balance, stock: server.stock, stock_ready: true,
                     inventory: ['capsule'], unlimited: false };
        },
    };

    const vc = new VirtualConsole();
    vc.on('jsdomError', e => errors.push('jsdomError: ' + e.message));
    vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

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
                const raw = String(url);
                const p = raw.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
                const body = init && init.body ? JSON.parse(init.body) : {};
                if (p === '/api/user' || p === '/api/profile') {
                    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({
                        id: 1, coins: server.balance, first_name: 'Тест', is_admin: true }) });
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
    const { dom, server, errors } = buildScenario();
    const doc = dom.window.document;
    await wait(800);

    check('страница выполняется без ошибок', errors.length === 0, errors.slice(0, 3));

    // ---------------- вкладка «Кейсы» ----------------
    check('вкладка называется «Кейсы»',
        /Кейсы/.test(doc.querySelector('#tab-chests .page-header h2').textContent));
    check('в нижнем меню тоже «Кейсы»',
        /Кейсы/.test(doc.querySelector('.nav-item[data-tab="chests"]').textContent));

    dom.window.switchTab('chests');
    await wait(400);

    const container = doc.getElementById('chest-buttons');
    // Сетку (grid 1fr 1fr) проверяет cases_127.py по style.css — jsdom внешний
    // CSS не подгружает. Здесь важно, что в контейнере ровно два компактных кейса.
    check('в контейнере ровно два прежних кейса',
        container.querySelectorAll('.chest-card').length === 2,
        container.querySelectorAll('.chest-card').length);
    check('карточки кейсов компактные', container.querySelectorAll('.chest-card--compact').length === 2);

    // Задача 128: сам кейс — на внутреннем экране, в списке только вход.
    check('в списке кейсов есть плитка-вход', Boolean(doc.getElementById('case-entry')));
    check('кейс с призами спрятан, пока не нажали вход',
        doc.getElementById('case-view').hidden === true);
    check('на входе цена 1500 и наша монета',
        /1500/.test(doc.getElementById('case-entry').textContent)
        && Boolean(doc.querySelector('#case-entry img[src*="coin.png"]')),
        doc.getElementById('case-entry').innerHTML.slice(0, 200));
    check('в списке нет кнопки «Открыть за 1500 коинов»',
        !/Открыть за/.test(doc.getElementById('chests-main').textContent));

    dom.window.openCaseView();
    await wait(400);
    check('вход открывает внутреннюю вкладку кейса',
        doc.getElementById('case-view').hidden === false
        && doc.getElementById('chests-main').hidden === true);

    const prizes = doc.querySelectorAll('#case-prizes .case-prize');
    check('витрина большого кейса заполнилась с сервера', prizes.length === 9, prizes.length);
    // Задача 130: «зачем людям знать проценты» — шансов в витрине нет.
    check('в витрине НЕТ процентов',
        !/%/.test(doc.getElementById('case-prizes').textContent),
        doc.getElementById('case-prizes').textContent.slice(0, 120));
    check('внутри экрана кейса нет дубля заголовка',
        !/AG CASE/.test(doc.getElementById('case-view').textContent),
        doc.getElementById('case-view').textContent.slice(0, 80));
    check('в витрине есть и капсулы, и монеты',
        doc.querySelectorAll('#case-prizes img').length === 9);
    check('монеты в витрине — наши (coin.png), без жёлтого эмодзи',
        doc.querySelectorAll('#case-prizes img[src*="coin.png"]').length === 4
        && !/🪙/.test(doc.getElementById('case-prizes').innerHTML),
        doc.querySelectorAll('#case-prizes img[src*="coin.png"]').length);

    // ---------------- открытие кейса ----------------
    doc.getElementById('case-open-btn').click();
    await wait(300);
    check('окно результата показалось', doc.getElementById('case-modal').classList.contains('show'));
    // Задача 130: никакой тряски/вспышки — результат виден сразу.
    check('анимации открытия нет',
        !doc.getElementById('case-stage').classList.contains('is-shaking')
        && !doc.getElementById('case-stage').classList.contains('is-burst'));
    check('запрос ушёл на сервер', server.calls.filter(c => c === '/api/open_case').length === 1, server.calls);
    check('показан РОВНО один приз',
        doc.querySelectorAll('#case-result .case-win').length === 1,
        doc.getElementById('case-result').innerHTML.slice(0, 200));
    check('приз подписан', /Рубиновая капсула/.test(doc.getElementById('case-result').textContent),
        doc.getElementById('case-result').textContent);
    check('баланс обновился (5000 − 1500)', server.balance === 3500 && /3\s?500/.test(
        String(dom.window.eval('balance'))), dom.window.eval('balance'));
    check('внутри окна нет «Открыть ещё»',
        !doc.getElementById('case-again-btn')
        && !/Открыть ещё/.test(doc.getElementById('case-modal').textContent));

    doc.getElementById('case-close-btn').click();
    await wait(50);
    check('«Забрать» закрывает окно', !doc.getElementById('case-modal').classList.contains('show'));
    check('после закрытия окно результата пустое',
        !doc.getElementById('case-result').classList.contains('show'));

    // Ещё одно открытие — уже с экрана кейса (кнопка «Открыть за 1500»).
    doc.getElementById('case-open-btn').click();
    await wait(300);
    check('можно открыть кейс ещё раз с экрана кейса',
        server.calls.filter(c => c === '/api/open_case').length === 2, server.calls);
    const emptyHtml = doc.getElementById('case-result').innerHTML;
    const zeroEl = doc.querySelector('#case-result .case-win b');
    check('пустой исход показан монетой с нулём',
        doc.querySelectorAll('#case-result .case-win').length === 1
        && Boolean(doc.querySelector('#case-result img[src*="coin.png"]'))
        && zeroEl && zeroEl.textContent.trim() === '0',
        { html: doc.getElementById('case-result').innerHTML.slice(0, 200) });
    check('в пустом исходе нет слова «коинов» и эмодзи',
        !/🪙/.test(emptyHtml) && !/коинов/.test(doc.getElementById('case-result').textContent),
        doc.getElementById('case-result').textContent);
    check('за пустое открытие списали только цену (5000 − 1500 − 1500)',
        server.balance === 2000, server.balance);
    doc.getElementById('case-close-btn').click();
    await wait(50);

    dom.window.closeCaseView();
    await wait(50);
    check('«← Кейсы» возвращает к списку',
        doc.getElementById('case-view').hidden === true
        && doc.getElementById('chests-main').hidden === false);

    // ---------------- магазин: мгновенная покупка ----------------
    dom.window.switchTab('shop');
    await wait(400);
    const card = doc.querySelector('.shop-item[data-item="capsule"]');
    check('карточка магазина помечена item-id', Boolean(card));
    check('тираж обычной капсулы 3000',
        /3\s?000/.test(card.querySelector('.shop-stock').textContent), card.querySelector('.shop-stock').textContent);

    const balanceBefore = dom.window.eval('balance');
    card.querySelector('.buy-btn').click();
    await wait(60);
    check('баланс списался сразу, без ожидания ответа сервера',
        dom.window.eval('balance') === balanceBefore - 100, { before: balanceBefore, after: dom.window.eval('balance') });
    check('окна «✅ Успешно куплено!» больше нет',
        !doc.getElementById('win-popup').classList.contains('show'));
    check('остаток уменьшился на месте',
        /2\s?999/.test(card.querySelector('.shop-stock').textContent), card.querySelector('.shop-stock').textContent);

    await wait(300);
    check('сервер подтвердил покупку', server.calls.filter(c => c === '/api/buy_item').length === 1);
    check('магазин не перерисован целиком (карточка та же)',
        doc.querySelector('.shop-item[data-item="capsule"]') === card);

    // вторая покупка сразу — «нажал-купил-нажал»
    doc.querySelector('.shop-item[data-item="capsule"] .buy-btn').click();
    await wait(300);
    check('вторую покупку можно сделать сразу',
        server.calls.filter(c => c === '/api/buy_item').length === 2, server.calls);

    console.log(`\nИТОГО: ${ok} ok, ${fail} fail`);
    dom.window.close();
    process.exit(fail ? 1 : 0);
})().catch(e => {
    console.log('FAIL — исключение: ' + e.message + '\n' + e.stack);
    process.exit(1);
});
