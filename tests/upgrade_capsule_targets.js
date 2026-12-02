// Проверка целей-капсул в апгрейде (задача 115).
//
// Заказчик: «а где снизу кнопки, на какую капсулу я хочу сыграть?» — раньше при
// ставке коинами целью мог быть только множитель. Тест гоняет НАСТОЯЩИЕ функции
// отрисовки и выбора цели из miniapp/app.js в песочнице с поддельным DOM и
// проверяет, что чипы рисуются, шанс считается правильно, а выбор капсулы
// действительно меняет цель раунда.
//
// Запуск: node tests/upgrade_capsule_targets.js   (из корня репозитория)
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

// Вырезка функции верхнего уровня по имени.
function fn(name) {
    const start = src.indexOf('function ' + name + '(');
    if (start < 0) throw new Error('нет функции ' + name);
    let i = src.indexOf('\n}', start);
    if (i < 0) throw new Error('нет конца функции ' + name);
    return src.slice(start, i + 2);
}

const catalogSrc = src.slice(
    src.indexOf('const UPGRADE_ITEM_CATALOG = ['),
    src.indexOf('];', src.indexOf('const UPGRADE_ITEM_CATALOG = [')) + 2);
const num = (name) => {
    const m = src.match(new RegExp('(?:const |let |[,]\\s*)' + name + '\\s*=\\s*([0-9.]+)'));
    if (!m) throw new Error('нет константы ' + name);
    return Number(m[1]);
};

const code = `
${catalogSrc}
const SHOP_ITEMS = {};
const UPGRADE_FALLBACK_PRICES = { capsule: 100, uniq_capsule: 500, ruby: 1000, diamond: 5000,
    galactic: 10000 };
const UPGRADE_MAX_CHANCE = ${num('UPGRADE_MAX_CHANCE')};
const UPGRADE_MIN_COINS = ${num('UPGRADE_MIN_COINS')};
const UPGRADE_MAX_COINS = ${num('UPGRADE_MAX_COINS')};
const UPGRADE_MAX_CAPSULES = ${num('UPGRADE_MAX_CAPSULES')};
const UPGRADE_MULT_MIN = ${num('UPGRADE_MULT_MIN')};
const UPGRADE_MULT_MAX = ${num('UPGRADE_MULT_MAX')};
const UPGRADE_DEFAULT_MULT = 1.75;
const COIN_IMG = '<img class="coin-img" src="coin.png">';
let upgradeFrom = 'coin';
let upgradeFromAmount = 100;
let upgradeTarget = { kind: 'mult', value: 1.75 };
let upgradeBusy = false;
let upgradeToTab = 'coin';
let upgradeEconomy = { house_edge: 1, chance_factor: 1, numerator: 90 };
let balance = 100000;
let inventory = [];
const applied = [];
function clearUpgradeResult() {}
function playSound() {}
function renderUpgrade() { applied.push('render'); }
function applyCustomMult() { upgradeTarget = { kind: 'mult', value: 1.75 }; applied.push('custom'); }
${fn('upgradeMultFromSlider')}
${fn('upgradeSliderFromMult')}
${fn('upgradePrice')}
${fn('upgradeItemName')}
${fn('upgradeItemEmoji')}
${fn('formatCoins')}
function coinAmount(v) { return formatCoins(v); }
${fn('countItem')}
${fn('upgradeSourceValue')}
${fn('upgradeTargetValue')}
${fn('upgradeMultChance')}
${fn('upgradeRawChance')}
${fn('upgradeChance')}
${fn('upgradeHouseEdgeFactor')}
${fn('upgradeChanceFactor')}
${fn('upgradeDisplayChance')}
${fn('upgradeChanceIsValid')}
${fn('upgradeAmountLimits')}
${fn('upgradeMaxBetForTarget')}
${fn('upgradeItemChance')}
${fn('renderUpgradeItemChips')}
${fn('selectUpgradeCoinTarget')}
${fn('selectUpgradeItemTarget')}
function setUpgradeAmount(value) {
    const limits = upgradeAmountLimits();
    let next = value === 'max' ? Math.min(UPGRADE_MAX_COINS, limits.max) : Number(value);
    next = Math.min(limits.max, Math.max(limits.min, Math.round(next)));
    next = Math.min(next, upgradeMaxBetForTarget());
    upgradeFromAmount = next;
}
return {
    renderUpgradeItemChips, selectUpgradeItemTarget, selectUpgradeCoinTarget, setUpgradeAmount,
    getState: () => ({ target: upgradeTarget, amount: upgradeFromAmount, from: upgradeFrom }),
    applied,
    setAmount: (v) => { upgradeFromAmount = v; },
    setTarget: (t) => { upgradeTarget = t; },
    cleanBox: () => { document.getElementById('up-item-chips').innerHTML = ''; },
};
`;

const chipsBox = { innerHTML: '', hidden: true };
const titleBox = { innerHTML: '', hidden: true };
const document = {
    getElementById: (id) => {
        if (id === 'up-item-chips') return chipsBox;
        if (id === 'up-items-title') return titleBox;
        if (id === 'up-custom-range') return { value: '117' };
        return null;
    },
};

const app = new Function('document', code)(document);

console.log('— разметка и стили —');
check('контейнер чипов есть в index.html', /id="up-item-chips"/.test(html));
check('заголовок «на капсулу» есть в index.html', /id="up-items-title"/.test(html));
const css = fs.readFileSync(path.join(root, 'miniapp/style.css'), 'utf8');
check('стили чипов есть в style.css', /\.up-item-chip\s*\{/.test(css) && /\.up-item-chips\s*\{/.test(css));

console.log('\n— отрисовка —');
app.renderUpgradeItemChips();
check('выбор капсулы виден в режиме коинов', chipsBox.hidden === false);
const chipsHtml = chipsBox.innerHTML;
const chipCount = (chipsHtml.match(/class="up-item-chip/g) || []).length;
check('коины + все капсулы каталога (6 чипов)', chipCount === 6, chipCount);
check('малахитовой и изумрудной капсул в каталоге нет',
    !/malachite|emerald/.test(chipsHtml) && !/malachite|emerald/.test(src));
check('у каждого чипа есть подпись со шансом',
    (chipsHtml.match(/· (много|—|[0-9]+%)<\/span>/g) || []).length === 6,
    (chipsHtml.match(/· (много|—|[0-9]+%)<\/span>/g) || []).length);
check('активен чип «Коины»', /up-item-chip active" onclick="selectUpgradeCoinTarget\(\)/.test(chipsHtml));
check('обычная капсула при ставке 100 помечена «много» (шанс 100%)',
    /up-item-chip dim" onclick="selectUpgradeItemTarget\('capsule'\)"/.test(chipsHtml));

console.log('\n— выбор цели —');
app.selectUpgradeItemTarget('galactic');
let st = app.getState();
check('цель стала галактической капсулой',
    st.target.kind === 'item' && st.target.value === 'galactic', st.target);
check('ставка не подрезана: 100 коинов и так ≤ 95% от 10 000', st.amount === 100, st.amount);
app.cleanBox();
app.renderUpgradeItemChips();
check('после выбора активен именно этот чип',
    /up-item-chip active" onclick="selectUpgradeItemTarget\('galactic'\)"/.test(chipsBox.innerHTML));
check('шанс на галактическую при 100 коинах = 1%',
    /🌌 Галактич.<\/b><span>10 000 · 1%/.test(chipsBox.innerHTML));

app.setAmount(9500);
app.cleanBox();
app.renderUpgradeItemChips();
check('при 9500 коинах шанс на галактическую 95%',
    /🌌 Галактич.<\/b><span>10 000 · 95%/.test(chipsBox.innerHTML));
app.setAmount(10000);
app.cleanBox();
app.renderUpgradeItemChips();
check('ставка больше цены капсулы → «много» и чип приглушён',
    /up-item-chip active dim" onclick="selectUpgradeItemTarget\('galactic'\)"/.test(chipsBox.innerHTML)
    && /10 000 · много/.test(chipsBox.innerHTML));

console.log('\n— подрезка ставки —');
app.setAmount(10000);
app.selectUpgradeItemTarget('capsule');
st = app.getState();
check('выбор дешёвой капсулы уменьшает ставку до 95% её цены', st.amount === 95, st.amount);
check('цель — обычная капсула', st.target.kind === 'item' && st.target.value === 'capsule', st.target);
app.setUpgradeAmount('max');
st = app.getState();
check('MAX при цели-капсуле не превышает допустимого', st.amount === 95, st.amount);
app.setUpgradeAmount(10000);
st = app.getState();
check('ручной ввод большой суммы тоже подрезается', st.amount === 95, st.amount);
app.setAmount(50);
app.selectUpgradeItemTarget('uniq_capsule');
st = app.getState();
check('ставка меньше допустимой не поднимается', st.amount === 50, st.amount);

console.log('\n— возврат к коинам —');
app.selectUpgradeCoinTarget();
st = app.getState();
check('чип «Коины» возвращает цель-множитель', st.target.kind === 'mult', st.target);
check('после выбора цели экран перерисован', app.applied.includes('render'));

console.log('\n— связь с раундом —');
const startIdx = src.indexOf('async function startUpgrade(');
const nextFnIdx = src.indexOf('\n// Задача 70: id последнего отправленного раунда', startIdx);
const startFn = src.slice(startIdx, nextFnIdx > startIdx ? nextFnIdx : startIdx + 9000);
check('капсула-цель уходит на сервер как item_to',
    /item_to: upgradeTarget\.kind === 'item' \? upgradeTarget\.value : 'coin'/.test(startFn));
check('ставка по-прежнему только коинами (задача 110)',
    /апсулы больше не ставка/.test(src)
    && /if \(upgradeFrom !== 'coin'\) \{\s*upgradeFrom = 'coin';/.test(src));

console.log(`\nИТОГО: ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
