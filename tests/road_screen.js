// Задача 122: проверка экрана «Перейди дорогу» на РЕАЛЬНОМ коде miniapp/app.js.
//
// Тест не рисует картинку (в песочнице нет браузера), зато проверяет связность:
//   * все id/классы, к которым обращается код, есть в index.html и style.css;
//   * все onclick на экране существуют как функции;
//   * поле строится на MAX_STEPS полос, классы состояний ставятся верно;
//   * камера сдвигает мир на пройденные полосы, а не «куда-то»;
//   * не-админ не может открыть игру (карточка «SOON»), админ — может;
//   * выход из игры останавливает rAF, таймеры и авто (утечек нет).
//
// Запуск: node tests/road_screen.js   (из корня репозитория)
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const appSrc = fs.readFileSync(path.join(root, 'miniapp/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'miniapp/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'miniapp/style.css'), 'utf8');

let ok = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { ok++; console.log('ok   — ' + name); }
    else { fail++; console.log('FAIL — ' + name + ' ' + (extra === undefined ? '' : JSON.stringify(extra))); }
}

// ---------------------------------------------------------------- фейк-DOM --
function makeEl(id, tag) {
    const el = {
        id: id || '',
        tagName: (tag || 'div').toUpperCase(),
        className: '',
        children: [],
        dataset: {},
        hidden: false,
        disabled: false,
        textContent: '',
        _html: '',
        parentNode: null,
        attrs: {},
        style: { setProperty(k, v) { this[k] = v; }, removeProperty() {} },
        classList: {
            _set: new Set(),
            add(c) { this._set.add(c); },
            remove(c) { this._set.delete(c); },
            contains(c) { return this._set.has(c); },
            toggle(c, force) {
                const on = force === undefined ? !this._set.has(c) : Boolean(force);
                if (on) this._set.add(c); else this._set.delete(c);
                return on;
            },
        },
        set innerHTML(v) {
            this._html = String(v);
            this.children = [];
            // Мини-разбор разметки: тесту нужны только вложенные элементы с
            // классами (`.rd-sum`, `.rd-mult`), поэтому создаём их плоско.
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
        appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
        insertBefore(child, ref) {
            child.parentNode = this;
            const at = this.children.indexOf(ref);
            if (at < 0) this.children.push(child); else this.children.splice(at, 0, child);
            return child;
        },
        removeChild(child) {
            const at = this.children.indexOf(child);
            if (at >= 0) this.children.splice(at, 1);
            child.parentNode = null;
            return child;
        },
        addEventListener() {},
        removeEventListener() {},
        setAttribute(k, v) { this.attrs[k] = v; },
        getAttribute(k) { return this.attrs[k]; },
        querySelector(sel) { const list = this.querySelectorAll(sel); return list[0] || null; },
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
// Элементы, которые в реальной странице уже есть в разметке.
['road-stage', 'road-world', 'road-traffic', 'road-hero', 'road-hero-img', 'road-badge',
 'road-balance', 'road-diff', 'road-bet', 'road-start', 'road-step', 'road-cashout',
 'road-panel-bet', 'road-panel-round', 'road-panel-auto', 'road-auto-switch',
 'road-auto-box', 'road-auto-steps', 'road-auto-steps-val', 'road-auto-caption',
 'road-auto-stop', 'road-soon-badge', 'road-card-sub', 'road-sound',
 'road-modal-rules', 'road-modal-fair', 'road-fair-body', 'road-rules-table',
 'screen-road', 'game-card-road'].forEach(id => el(id));

const worldEl = el('road-world');
worldEl.appendChild(el('road-traffic'));   // в разметке трафик лежит внутри мира
const stageEl = el('road-stage');
stageEl.clientWidth = 384;
stageEl.clientHeight = 520;
const gameCard = el('game-card-road');
gameCard.className = 'game-row game-row-road';
const cardThumb = makeEl('', 'span');
cardThumb.className = 'game-thumb game-thumb-road';
gameCard.appendChild(cardThumb);

const timers = [];
const intervals = [];
const document = {
    getElementById: id => registry.get(id) || null,
    createElement: tag => makeEl('', tag),
    querySelector(sel) {
        if (registry.has(sel)) return registry.get(sel);
        const byClass = sel.match(/^\.([\w-]+)$/);
        if (byClass) {
            for (const node of registry.values()) {
                if (node.className.split(' ').indexOf(byClass[1]) >= 0) return node;
            }
            return null;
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
            return host.querySelectorAll(scoped[2].startsWith('.') ? scoped[2] : scoped[2]);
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
};

const alerts = [];
const sandbox = {
    console,
    document,
    window: { addEventListener() {}, AudioContext: null },
    localStorage: {
        _d: {},
        getItem(k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
        setItem(k, v) { this._d[k] = String(v); },
    },
    setTimeout: (fn, ms) => { timers.push(fn); return timers.length; },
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
    tg: { showAlert: msg => alerts.push(msg), HapticFeedback: { impactOccurred() {} } },
    isAdmin: false,
    formatCoins: v => String(Math.round(Number(v) || 0)),
    escapeHtml: v => String(v == null ? '' : v),
    apiPost: async () => ({ ok: true }),
    openGame: () => {},
    closeGame: () => {},
    gameClosed: () => false,
    closedGameMessage: () => 'закрыто',
    Math,
    JSON,
    Number,
    parseInt,
    String,
    Object,
    Array,
    Promise,
    Boolean,
    Date,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

// Берём из app.js только блок задачи 122 (после маркера) — остальной файл живет
// в браузере и в песочнице ему делать нечего.
const marker = 'Задача 122. «Перейди дорогу» (Chicken Road).';
const start = appSrc.indexOf(marker);
if (start < 0) {
    console.log('FAIL — в app.js нет блока игры');
    process.exit(1);
}
const block = appSrc.slice(appSrc.lastIndexOf('/*', start), appSrc.length);
const FALLBACK = `
var ok = 0; var fails = 0;`;
// `const` из блока не попадает в globalThis песочницы — выносим наружу руками.
const blockWithExports = block + '\n;globalThis.road = road;';
try {
    vm.runInContext(blockWithExports, sandbox, { filename: 'road.js' });
} catch (e) {
    console.log('FAIL — блок игры не выполнился: ' + e.message);
    process.exit(1);
}

const road = sandbox.road;

// ------------------------------------------------------------- проверки ----
console.log('— связность разметки —');
check('экран игры есть в index.html', /id="screen-road"/.test(html));
check('карточка игры есть в списке игр', /id="game-card-road"/.test(html));
const ids = [...block.matchAll(/getElementById\('([\w-]+)'\)/g)].map(m => m[1]);
const missing = [...new Set(ids)].filter(id => !new RegExp('id="' + id + '"').test(html));
check('все id из кода есть в разметке', missing.length === 0, missing);

const handlers = [...block.matchAll(/function (road[A-Za-z]+)\s*\(/g)].map(m => m[1]);
const inlineCalls = [...html.matchAll(/on(?:click|input)="([A-Za-z]+)\(/g)].map(m => m[1]);
const missed = [...new Set(inlineCalls)].filter(
    name => name.startsWith('road') && handlers.indexOf(name) < 0);
check('все onclick-функции экрана определены', missed.length === 0, missed);
check('звук, правила и честность доступны с поля',
    /roadToggleSound/.test(html) && /roadOpenRules/.test(html) && /roadOpenFair/.test(html));
check('тумблер авто и слайдер шагов на месте',
    /road-auto-switch/.test(html) && /road-auto-steps/.test(html) && /road-auto-rounds/.test(html));
check('кнопки «Забрать» и «Шаг» на месте',
    /id="road-cashout"/.test(html) && /id="road-step"/.test(html));
check('ставка: ½, 2× и МАКС', /roadBetHalf/.test(html) && /roadBetDouble/.test(html) && /roadBetMax/.test(html));

console.log('\n— стили —');
['.road-screen', '.road-lane', '.rd-coin', '.rd-hatch', '.rd-mult', '.road-hero',
 '.road-car', '.road-panel', '.road-cta', '.road-badge', '.road-modal']
    .forEach(sel => check('в CSS есть ' + sel, css.indexOf(sel) !== -1));

console.log('\n— задача 129: герой и линия люков (только CSS) —');
// jsdom внешний CSS не применяет, поэтому проверяем сам текст правил: именно
// рассинхрон «CSS-переменная / пиксельный margin» и был причиной бага 1.
const heroRule = css.slice(css.indexOf('.road-hero {'), css.indexOf('.road-hero-img {'));
check('герой привязан к линии люков CSS-переменной',
    /\.road-hero-body\s*\{[^}]*top:\s*var\(--hatch-y\)/s.test(css));
check('у героя больше нет фиксированного margin-top (было -46px)',
    !/margin-top:\s*-46px/.test(css));
check('прыжок остался на внутреннем слое (спрайт)',
    /\.road-hero\.is-jump \.road-hero-img/.test(css));
check('горизонталь — на внешнем контейнере (translate по X в JS)',
    /translate3d\(\$\{x\}px, 0, 0\)/.test(block));
check('вертикаль героя не считается в пикселях в roadLayout',
    !/road\.heroY\s*=\s*Math\.round\(H \* 0\.62\)/.test(block));
check('доля линии люков — одна константа для CSS и JS',
    /const ROAD_HATCH_FRACTION = 0\.62;/.test(block));
check('поле слушает собственное изменение размера (ResizeObserver)',
    /function roadWatchStage/.test(block) && /new ResizeObserver/.test(block));
check('под героем есть мягкое свечение (читается на тёмном)',
    /\.road-hero-body::before/.test(css) && /radial-gradient/.test(css));
check('тротуар светлый (плитка, а не тёмно-синий)', /#b9c4da/.test(css));

console.log('\n— задача 129: декор не лезет на линию героя —');
check('декор тротуара — колонка с резервом под героя',
    /\.rd-side-gap/.test(css) && /\.road-side\s*\{[^}]*flex-direction:\s*column/s.test(css));
check('зелёный прямоугольник убран (куст — круги)', /\.rd-bush\s*\{[^}]*radial-gradient/s.test(css));
check('у декора нет привязки «bottom: 26%» к линии героя',
    !/\{ position: absolute; bottom: 26%;/.test(css));
check('в HTML есть слой-резерв под линию героя', /rd-side-gap/.test(html));
check('герой — два слоя (позиция и прыжок раздельно)', /road-hero-body/.test(html));

console.log('\n— задача 129: типографика множителей и сумм —');
check('множитель: 12 px и средняя жирность (не 800)',
    /\.rd-mult\s*\{[^}]*font-size:\s*12px[^}]*font-weight:\s*600/s.test(css)
    && !/\.rd-mult\s*\{[^}]*font-weight:\s*800/s.test(css));
check('сумма под монетой: 12 px, вес 500',
    /\.rd-sum\s*\{[^}]*font-size:\s*12px[^}]*font-weight:\s*500/s.test(css));
check('текущая полоса: тот же шрифт, но светлее и с рамкой',
    /\.road-lane\.is-current \.rd-mult\s*\{[^}]*border-color/s.test(css));

console.log('\n— задача 129: панель авто —');
check('настройки авто скрыты по умолчанию (hidden)', /id="road-auto-box" hidden/.test(html));
check('из HTML убрана подпись «выключено — не применяется»',
    !/выключено — не применяется/.test(html) && !/выключено — не применяется/.test(block));
check('скрытая панель не занимает места', /\.road-auto-box\[hidden\]\s*\{\s*display:\s*none/.test(css));
check('панель раунда не показывается без активного раунда',
    /function roadShowActivePanel\(\)[\s\S]{0,900}?!road\.round[\s\S]{0,200}?roadShowBetPanel\(\);/.test(block));

console.log('\n— ассеты —');
['hero.webp', 'gray.webp', 'black.webp', 'blue.webp', 'red.webp'].forEach(file => {
    const p = path.join(root, 'miniapp/road', file);
    check('есть файл miniapp/road/' + file, fs.existsSync(p) && fs.statSync(p).size > 500);
});
check('в коде нет ссылок на оригиналы (jpg/png-исходники)',
    !/hero_redo|car_gray|car_black|car_blue|car_red/.test(block));

console.log('\n— поле и камера —');
road.maxSteps = 12;
road.bet = 10;
road.config = [{ id: 'easy', title: 'Лёгкая', steps: 12, multipliers: [1, 1.03, 1.06] }];
road.difficulty = 'easy';
sandbox.roadBuildField();
const lanes = worldEl.querySelectorAll('.road-lane');
check('полос ровно столько, сколько шагов', lanes.length === 12, lanes.length);
check('герой и трафик внутри мира (двигаются с камерой)',
    worldEl.children.indexOf(el('road-hero')) >= 0
    && worldEl.children.indexOf(el('road-traffic')) >= 0);

road.laneW = 96;
road.sideW = 104;
check('первая полоса начинается за тротуаром',
    Math.abs(sandbox.roadLaneX(1) - (104 + 48)) < 0.001, sandbox.roadLaneX(1));
check('тротуар — левее всех', sandbox.roadLaneX(0) < sandbox.roadLaneX(1));
sandbox.roadCamera(0, false);
check('на тротуаре камера не сдвинута', worldEl.style.transform === 'translate3d(0px, 0, 0)',
    worldEl.style.transform);
sandbox.roadCamera(2, false);
const shift = -(104 + 96);
check('камера сдвигает мир на пройденные полосы',
    worldEl.style.transform === `translate3d(${shift}px, 0, 0)`, worldEl.style.transform);

console.log('\n— состояния раунда —');
road.round = { id: 'r1', bet: 10, status: 'active', step: 3, mult: 1.06, cashout: 10 };
sandbox.roadRenderField();
const done = lanes.filter(l => l.classList.contains('is-done')).length;
const current = lanes.filter(l => l.classList.contains('is-current')).length;
check('пройденные полосы помечены (3)', done === 3, done);
check('текущая полоса одна', current === 1, current);
check('монета полосы показывает ставка × множитель',
    lanes[1].querySelector('.rd-sum').textContent === '10', lanes[1].querySelector('.rd-sum').textContent);
check('плашка множителя в формате «×1,06»',
    lanes[2].querySelector('.rd-mult').textContent === '×1,06');
road.round = { id: 'r1', bet: 10, status: 'lost', step: 4, mult: 1.11 };
sandbox.roadRenderField();
check('полоса смерти помечена отдельно',
    lanes.filter(l => l.classList.contains('is-dead')).length === 1);
check('на полосе смерти нет «текущей»',
    lanes.filter(l => l.classList.contains('is-current')).length === 0);

console.log('\n— вход в игру —');
road.adminOnly = true;
road.available = false;
road.stateLoaded = true;
alerts.length = 0;
Promise.resolve(sandbox.openRoad()).then(() => {
    check('не-админ получает «скоро» и экран не открывается',
        alerts.length === 1 && /скоро/.test(alerts[0]), alerts);
    road.available = true;
    return Promise.resolve(sandbox.openRoad());
}).then(() => {
    check('админ входит без предупреждений', alerts.length === 1, alerts);
    return Promise.resolve(sandbox.roadLoadState && sandbox.roadLoadState());
}).then(() => {
    console.log('\n— конфиг с сервера —');
    sandbox.roadApplyState({
        ok: true, is_admin: true, admin_only: true, available: true,
        max_steps: 20, min_bet: 1, max_bet: 10000, balance: 500,
        difficulties: [
            { id: 'easy', title: 'Лёгкая', steps: 20, multipliers: [1, 1.03] },
            { id: 'medium', title: 'Средняя', steps: 20, multipliers: [1.08, 1.21] },
        ],
        round: null, history: [],
    });
    const diffBtns = el('road-diff').children;
    check('кнопки сложности строятся по конфигу сервера', diffBtns.length === 2, diffBtns.length);
    check('баланс из ответа попадает в шапку', el('road-balance').textContent === '500');
    check('максимальная ставка берётся с сервера', road.maxBet === 10000);
    check('«МАКС» не превышает баланс и лимит', (() => {
        road.balance = 250;
        sandbox.roadBetMax();
        return road.bet === 250;
    })(), road.bet);
    check('½ и 2× считают от текущей ставки', (() => {
        sandbox.roadBetHalf();
        const half = road.bet;
        sandbox.roadBetDouble();
        return half === 125 && road.bet === 250;
    })());

    console.log('\n— доступ и защита —');
    const openBlock = (block.match(/function openRoad\(\)[\s\S]*?\n\}/) || [''])[0];
    check('карточка открывает экран сразу, без ожидания сети',
        !/async function openRoad/.test(openBlock) && /roadEnter\(\)/.test(openBlock));
    const enterBlock = (block.match(/function roadEnter\(\)[\s\S]*?\n\}/) || [''])[0];
    check('скрытая игра не открывается через карточку',
        /!road\.available/.test(openBlock) && /roadDenyAccess\(\)/.test(enterBlock));
    check('поле строится только после подтверждения доступа',
        /roadEnterReady/.test(enterBlock) && /if \(road\.available\)/.test(enterBlock));
    check('не-админа уводит из экрана серверным отказом',
        /function roadDenyAccess\(\)[\s\S]{0,200}closeGame\(\)/.test(block));
    check('исход не приходит с клиента: шаг отправляет только id раунда',
        /\/api\/road_step[\s\S]{0,200}round_id/.test(block) && !/safe:\s*true/.test(block));
    check('каждый шаг/вывод имеет id действия (идемпотентность)',
        (block.match(/action_id:/g) || []).length >= 3);
    check('авто не продолжается после сворачивания приложения',
        /visibilitychange[\s\S]{0,120}roadStopAuto/.test(block));

    console.log('\n— уборка —');
    road.auto.running = true;
    road.raf = 42;
    road.traffic = [{ el: makeEl('', 'div'), x: 0, y: 0, speed: 100 }];
    sandbox.roadExit();
    check('выход останавливает авто', road.auto.running === false);
    check('выход отменяет requestAnimationFrame', road.raf === 0);
    check('выход чистит таймеры', road.timers.length === 0);
    check('выход убирает машины с поля', road.traffic.length === 0);

    console.log(`\nИТОГО: ${ok} ok, ${fail} fail`);
    process.exit(fail ? 1 : 0);
}).catch(e => {
    console.log('FAIL — ' + e.message);
    process.exit(1);
});
