const tg = window.Telegram.WebApp;
tg.expand();

const user = tg.initDataUnsafe?.user;
if (user) {
    document.getElementById('user-name').innerText = user.first_name;
    document.getElementById('profile-name').innerText = user.first_name;
    // Аватар — локальная заглушка avatar_placeholder.svg: внешний via.placeholder.com
    // в WebView Telegram грузился через раз и оставлял битую картинку.
    if (user.photo_url) {
        document.getElementById('user-avatar').src = user.photo_url;
        document.getElementById('profile-avatar-large').src = user.photo_url;
    }
}

// ================= АДРЕС API =================
// Мини-аппку раздаёт сам сервис aura-api, поэтому главное правило простое:
// если страница открыта из /miniapp/ — API находится на ЭТОМ ЖЕ домене.
// Так адрес не зависит от имени сервиса в Render: опечатка в константе
// (aura-api-mppt / mptt) больше не превращает все запросы в «Not Found».
// Абсолютные адреса — только запасные, для случая «страницу открыли не с нашего
// сервера» (файл с диска, сторонний хостинг статики). Если и они не отвечают,
// приложение само находит живой сервис через /api/health (см. recoverApiUrl).
const API_URL_CANDIDATES = [
    "https://aura-api-mppt.onrender.com",
    "https://aura-api-mptt.onrender.com",
];
const API_URL_FALLBACK = API_URL_CANDIDATES[0];

function normalizeApiUrl(url) {
    return String(url === null || url === undefined ? "" : url)
        .replace(/\/+$/, "")
        // «/miniapp» в конце не нужен: дальше всегда приписывается /api/...
        .replace(/\/miniapp$/, "");
}

// Путь вида /miniapp/, /miniapp/index.html, «/» или /index.html значит
// «страницу отдал aura-api».
// Задача 38: Mini App теперь открывается и с КОРНЯ сервиса (Render health check
// перестал отвечать 405, а корень отдаёт index.html), поэтому корень тоже
// считаем «своим» — иначе app.js уходил бы на старый домен из fallback-списка
// и игрок получал «Not Found» уже на /api/....
function servedFromMiniApp(loc) {
    try {
        const path = String(loc.pathname || "/");
        if (path === "" || path === "/" || path === "/index.html") return true;
        return /^\/miniapp(\/|$)/.test(path);
    } catch (e) {
        return false;
    }
}

function resolveApiUrl(loc) {
    try {
        if (!loc || !/^https?:$/.test(loc.protocol) || !loc.hostname) return API_URL_FALLBACK;
        if (servedFromMiniApp(loc)) return normalizeApiUrl(loc.origin);
        return API_URL_FALLBACK;
    } catch (e) {
        return API_URL_FALLBACK;
    }
}

// Задача 38: Mini App мог открыться с корня сервиса, а картинки/скрипты лежат
// в /miniapp/. Берём это из тега <base>, который проставляет api.py.
const MINIAPP_BASE_DIR = (() => {
    try {
        const tag = document.querySelector('base');
        const href = tag ? String(tag.getAttribute('href') || '') : '';
        return href ? href.replace(/\/?$/, '/') : '/miniapp/';
    } catch (e) { return '/miniapp/'; }
})();
// Абсолютный адрес файла из папки Mini App (работает и с корня, и из /miniapp/).
function miniappAsset(file) {
    return `${MINIAPP_BASE_DIR}${String(file || '').replace(/^\/+/, '')}`;
}

// Адреса для проверки: сначала собственный origin (если он вообще http),
// затем текущий и известные кандидаты.
function apiUrlCandidates(current) {
    const list = [];
    try {
        if (typeof location !== "undefined" && /^https?:$/.test(location.protocol) && location.origin) {
            list.push(location.origin);
        }
    } catch (e) {}
    list.push(current);
    list.push.apply(list, API_URL_CANDIDATES);
    const seen = [];
    list.forEach(url => {
        const value = normalizeApiUrl(url);
        if (!seen.includes(value)) seen.push(value);
    });
    return seen;
}

// Живой ли это сервис: /api/health отвечает ok + service=aura-api.
// Обычный 404 «Not Found» от Render сюда не пройдёт — именно он и появлялся
// при неверном имени сервиса.
async function probeApiUrl(base, timeoutMs) {
    if (typeof fetch !== "function") return false;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller && timeoutMs
        ? setTimeout(() => { try { controller.abort(); } catch (e) {} }, timeoutMs)
        : null;
    try {
        const options = { method: "GET", cache: "no-store" };
        if (controller) options.signal = controller.signal;
        const response = await fetch(`${normalizeApiUrl(base)}/api/health`, options);
        if (!response.ok) return false;
        const data = await response.json().catch(() => null);
        return Boolean(data && data.service === "aura-api");
    } catch (e) {
        return false;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// API_URL меняется на ходу: адрес проверяется только при сбое загрузки профиля.
let API_URL = resolveApiUrl(typeof location !== "undefined" ? location : null);
let apiUrlVerified = false;

// Перебираем кандидатов и переключаемся на первый живой.
// Возвращает true, если адрес реально изменился (тогда запрос стоит повторить).
async function recoverApiUrl() {
    if (apiUrlVerified) return false;
    const candidates = apiUrlCandidates(API_URL);
    for (const base of candidates) {
        if (await probeApiUrl(base, 6000)) {
            apiUrlVerified = true;
            if (base === API_URL) return false;
            console.warn(`AURA: рабочий адрес API — ${base} (был ${API_URL || "текущий домен"})`);
            API_URL = base;
            return true;
        }
    }
    return false;
}
// Каталог приходит с сервера и уже отфильтрован: капсулы для админов не попадают в ответ обычным игрокам.
let SHOP_ITEMS = {};
// Задача 109: отдельный каталог для инвентаря (приходит с сервера).
// Витрина выбрасывает распроданные капсулы, а на руках они остаются —
// поэтому «карман» строится не по списку магазина, иначе купленное исчезало.
let INVENTORY_ITEMS = {};
let shopItemsLoaded = false;
// Актуальные картинки капсул (PNG с прозрачным фоном). Держим их и на клиенте:
// если сервер отдаст старый jpg-путь или вообще без картинки,
// магазин и инвентарь всё равно покажут нормальный арт, а не чёрный квадрат.
const SHOP_IMAGE_FALLBACK = {
    capsule: 'cap_shop_normal.png',
    uniq_capsule: 'cap_shop_uniq.png',
    ruby: 'cap_shop_ruby.png',
    diamond: 'cap_shop_diamond.png',
    galactic: 'cap_shop_galactic.png',
};
const INV_IMAGE_FALLBACK = {
    capsule: 'inv_capsule.png',
    uniq_capsule: 'inv_uniq_capsule.png',
    ruby: 'inv_ruby.png',
    diamond: 'inv_diamond.png',
    galactic: 'inv_galactic.png',
    wheel_bear: 'prize_bear.png',
    angel_bear: 'angel_bear.png',
    wheel_heart: 'prize_heart.png',
};

function shopImageFor(itemId, item) {
    const fromServer = item && item.shopImage ? String(item.shopImage) : '';
    // .jpg-карточки со старым чёрным фоном больше не используем.
    if (fromServer && /\.png$/i.test(fromServer)) return miniappAsset(fromServer);
    return SHOP_IMAGE_FALLBACK[itemId] ? miniappAsset(SHOP_IMAGE_FALLBACK[itemId]) : '';
}

function inventoryImageFor(itemId, item) {
    const fromServer = item && item.inventoryImage ? String(item.inventoryImage) : '';
    if (fromServer && /\.png$/i.test(fromServer)) return miniappAsset(fromServer);
    return INV_IMAGE_FALLBACK[itemId] ? miniappAsset(INV_IMAGE_FALLBACK[itemId]) : '';
}
let balance = 0, keys = 0, currentBet = 10, inventory = [], lastChestTime = 0, isProcessing = false, userDataLoaded = false;
let daysInGame = 0;
// Задача 105: пол для склонений в РП («саму себя» / «самого себя» / «себя»).
// Источник — users.gender (профиль), значение ставится кнопками ниже.
let userGender = '';   // остаётся только для чтения старых профилей
// Баланс показываем только когда он реально пришёл с сервера, иначе «…» вместо ложного 0.
let balanceKnown = false;
let profileLoadPromise = null, profileRetryTimer = null, profileRetryCount = 0, profileFailure = '';
let isAdmin = false;
// Валюта в интерфейсе — картинка монеты coin.png (эмодзи больше не используем).
const COIN_IMG_SRC = miniappAsset('coin.png');
const COIN_IMG = `<img class="coin-img" src="${COIN_IMG_SRC}" alt="монета">`;
const ADMIN_UI_IDS = [6338018270, 5184813347, 8890834384];
function isAdminId(id) { return Boolean(id) && ADMIN_UI_IDS.includes(Number(id)); }

// Ключ идемпотентности для финансовых операций. Сервер хранит ответ по этому
// ключу, поэтому двойной тап / ретрай после таймаута не спишет деньги дважды.
function requestId() {
    try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    } catch (e) {}
    return `rid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Универсальный POST к API: JSON-ответ + понятная ошибка.
// Задача 60: таймаут в 21 секунду. Раньше запрос мог «висеть» бесконечно
// (Render просыпается, сеть в метро пропала) — и вызывающий код (проверка
// реферала, пассивка, любовь) ждал ответа всю сессию, а интерфейс оставался
// в состоянии «загружаю». Теперь по таймауту выбрасывается ошибка, и её
// обрабатывает тот же catch, что и обычный сбой.
const API_POST_TIMEOUT = 21000;

async function apiPost(path, payload, options) {
    // Таймаут можно задать точечно (например, ставка в арене): длинное
    // ожидание держит кнопку заблокированной, а игрок думает, что игра висит.
    const timeoutMs = Number(options && options.timeout) > 0 ? Number(options.timeout) : API_POST_TIMEOUT;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch (e) {} }, timeoutMs) : null;
    const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ initData: tg.initData }, payload || {})),
    };
    if (controller) init.signal = controller.signal;
    // Задача 96: keepalive — запрос должен успеть уйти, даже если приложение
    // закрывают (иначе пойманные снежинки терялись). Ставится точечно, только
    // для маленьких служебных запросов.
    if (options && options.keepalive) init.keepalive = true;
    let res;
    try {
        res = await fetch(`${API_URL}${path}`, init);
    } catch (e) {
        // Задача 86: сетевая ошибка/таймаут — это НЕ «ставки закрыты».
        // Раньше сюда подставлялся fallback вызывающего кода, и игрок читал
        // «Ставки закрыты!», хотя сервер вообще не ответил.
        const error = new Error((e && e.name === 'AbortError')
            ? 'Сервер не ответил вовремя'
            : 'Ошибка соединения');
        error.status = 0;
        error.network = true;
        throw error;
    } finally {
        if (timer) clearTimeout(timer);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        // Задача 86: 5xx без своего текста — это сбой сервера, а не «ставки
        // закрыты». Раньше сюда подставлялся fallback вызывающего кода, и
        // игрок видел неправду: сетевой сбой выглядел как закрытый раунд.
        const serverText = (data && data.detail) ? String(data.detail) : '';
        const fallbackText = (options && options.fallback) || '';
        const text = serverText
            || (res.status >= 500
                ? `Сервер не принял запрос (${res.status}). Попробуйте ещё раз`
                : (fallbackText || 'Ошибка сервера'));
        const error = new Error(text);
        error.status = res.status;
        error.data = data;
        throw error;
    }
    return data;
}

// ================= ТЕХРАБОТЫ =================
// Играть могут только ADMIN_IDS. Остальные после приветственной заставки видят
// экран «Технические работы»: ни игры, ни магазин, ни сундуки им не открываются.
// Задача 67: игра открыта всем. Заглушка осталась только под «сервер не
// ответил» — «Технических работ» для игроков больше нет.
let maintenanceActive = false;       // показывать ли экран-заглушку
let serverMaintenance = false;       // совместимость: сервер больше не закрывает
let accessKnown = false;             // знаем ли мы, что профиль пришёл
let canPlay = false;                 // итоговое решение (после resolveAccess — true)
let maintenanceMessage = '';         // текст с сервера (если он его прислал)

// ================= НОВАЯ ЭКОНОМИКА (задача 25) =================
let passiveRates = { capsule: 0.1, uniq_capsule: 0.25, ruby: 0.5, diamond: 1, galactic: 5 };
// Задача 32/91: доход копится всегда (даже когда аппка и Telegram закрыты) и
// БЕЗ лимитов: потолка в 24 часа и ночной скидки больше нет — час стоит полную
// ставку. Поле оставлено для совместимости (сервер присылает disabled: true).
let passiveNight = { multiplier: 1, from: 22, to: 8, disabled: true };
let passiveTimer = null;
// Задача 42: сколько пассивки уже накопилось (с дробной частью). Приходит из
// /api/user → passive_pending и обновляется после «Забрать».
// Клиент НИЧЕГО не начисляет — только показывает серверное число.
let passivePending = { amount: 0, whole: 0, rate: 0, hours: 0, capped: false, night: false };
let subscriptionChecked = false;
let loveState = null;
// Задача 74: «Достижения» профиля — строки, посчитанные сервером
// (/api/profile_stats). Клиент ничего не складывает сам: только рисует.
let profileStats = null;
// Задача 75: список игроков для админ-вкладки (обновляется при её открытии).
let adminPlayers = [];
// Задача 87: какие игры админ закрыл рубильниками (приходит в профиле).
// Игроку карточка помечается «🛠️ выключено», и внутрь не пускаем.
let closedGames = [];
let profileStatsAt = 0;
// Задача 79: 60 секунд — это и был баг «сыграл, а в профиле пусто»: игрок
// открывал профиль сразу после игры, а в кэше лежал ответ ДО ставки. Теперь
// 10 секунд, а после любой ставки/выигрыша кэш сбрасывается принудительно
// (см. refreshProfileStatsSoon).
const PROFILE_STATS_TTL = 10 * 1000;
let referralBound = false;
const PASSIVE_INTERVAL = 15 * 60 * 1000;      // раз в 15 минут, пока аппка открыта
const PASSIVE_PENDING_REFRESH = 60 * 1000;    // «накоплено» в профиле — раз в минуту
let passivePendingTimer = null;

// Задача 67: экрана «Технические работы» для игроков больше НЕТ.
// Осталась одна заглушка — «Нет связи с сервером» (Render спит / нет интернета):
// она показывается только когда профиль вообще не пришёл, и снимается сама,
// как только сервер ответил. Доступ по-прежнему решает сервер, но он теперь
// пускает всех.
function showMaintenance(options) {
    // Задача 94: экран может ПОМЕНЯТЬСЯ. Раньше второй вызов игнорировался, и
    // если первым успевало всплыть «нет связи», то настоящие техработы с
    // сервера уже не показывались — игрок оставался с неправильным текстом.
    const maintenanceOn = Boolean(options && options.maintenance);
    if (maintenanceActive && maintenanceOn === serverMaintenance) return;
    maintenanceActive = true;
    serverMaintenance = maintenanceOn;
    maintenanceMessage = (options && options.message) || '';
    canPlay = false;
    // Останавливаем всё, что могло успеть стартовать, и прячем игровой интерфейс.
    try { stopHockeyPolling(); } catch (e) {}
    try { stopCrashPolling(); } catch (e) {}
    try { document.querySelectorAll('.game-screen').forEach(screen => screen.classList.remove('active')); } catch (e) {}
    document.body.classList.add('maintenance');
    const screen = document.getElementById('maintenance-screen');
    // Задача 71: два разных экрана. Техработы — это решение админа («скоро
    // вернёмся»), отсутствие связи — проблема на нашей стороне (Render спит).
    const offline = !maintenanceOn;
    if (screen) {
        screen.classList.add('active');
        screen.classList.toggle('offline', offline);
        // Заголовок и подпись зависят от причины: техработы с сервера или
        // «не дозвонились» (Render спит / нет связи). Игрок не должен читать
        // «идёт обновление», когда проблема на его стороне.
        const title = document.getElementById('maint-title');
        const sub = document.getElementById('maint-sub');
        const note = document.getElementById('maint-note');
        const icon = screen.querySelector('.maint-icon');
        if (maintenanceOn) {
            if (title) title.innerHTML = 'Технические<br>работы';
            if (sub) sub.innerHTML = 'Обновляем игру — скоро вернёмся.'
                + '<br>Коины, сундуки и Love останутся на месте.';
            if (note) note.textContent = 'Спасибо за терпение 💙';
            if (icon) icon.textContent = '🛠️';
        } else if (options && Number(options.status) >= 500) {
            // Сервер ОТВЕТИЛ, но с ошибкой (чаще всего лежит база). Не пишем
            // «сервер не ответил» — это неправда, и игрок идёт перезагружать
            // телефон. Говорим как есть.
            if (title) title.innerHTML = 'Сервер<br>не в порядке';
            if (sub) sub.innerHTML = `Сервер ответил ошибкой ${Number(options.status)} — `
                + 'данные не дошли.<br>Пробуем снова автоматически.';
            if (note) note.textContent = 'Твои коины никуда не денутся 💙';
            if (icon) icon.textContent = '🛠️';
        } else {
            if (title) title.innerHTML = 'Нет связи<br>с сервером';
            if (sub) sub.innerHTML = 'Сервер не ответил — возможно, он просыпается.'
                + '<br>Нажми «Проверить снова» через пару секунд.';
            if (note) note.textContent = 'Спасибо за терпение 💙';
            if (icon) icon.textContent = '📡';
        }
        // Техработы: текст просил заказчик — по-человечески и без «Нет связи».
        if (maintenanceOn && sub) {
            sub.innerHTML = 'Идёт обновление игры — скоро вернёмся.'
                + '<br>Баланс, сундуки и Love останутся на месте.';
        }
        const btn = screen.querySelector('.maint-btn');
        if (btn) {
            btn.textContent = maintenanceOn ? 'Проверить снова' : 'Проверить снова';
            btn.onclick = () => { retryAccessFromMaintenance(); };
        }
    }
    // Заставку НЕ обрываем: приветственная анимация должна доиграть (минимум 1 с),
    // а экран техработ лежит под ней и просто проявляется, когда она гаснет.
    try { hideLoader(); } catch (e) {}
}

// Что на самом деле происходит: техработы (сервер отвечает) или сервер не
// отвечает/база недоступна. Возвращает {maintenance, message, status, detail}.
// Ничего не решает — только объясняет причину, чтобы экран не врал.
async function probeMaintenanceReason() {
    try {
        const res = await fetch(`${API_URL}/api/health`, { cache: 'no-store' });
        if (!res.ok) {
            return { maintenance: false, status: res.status,
                     detail: `Сервер ответил ошибкой ${res.status}` };
        }
        const data = await res.json().catch(() => null);
        if (!data) return { maintenance: false, detail: 'Пустой ответ /api/health' };
        const maintenanceOn = data.maintenance === true || data.maintenance_active === true;
        return {
            maintenance: maintenanceOn,
            message: data.maintenance_message || '',
            // База может лежать отдельно от сервера — это тоже настоящая причина.
            dbOk: data.db !== false && data.supabase !== false,
            detail: maintenanceOn ? 'сервер сообщает о техработах' : 'сервер на связи',
        };
    } catch (e) {
        return { maintenance: false, detail: 'Сервер не отвечает' };
    }
}

// «Проверить снова»: перезапрос профиля без перезагрузки страницы — так
// незакрытая сессия Telegram не теряется, и игрок не видит заставку заново.
async function retryAccessFromMaintenance() {
    hideMaintenance();
    accessKnown = false;
    const ok = await loadUserData({ attempts: 2, retryDelay: 800 });
    if (ok && canPlay) { hideMaintenance(); try { updateUI(); } catch (e) {} return; }
    // Задача 67: отказ сервера по доступу больше не превращается в заглушку.
    // Не дозвонились: остаёмся на экране-заглушке, но с честным текстом.
    showMaintenance({ offline: true });
}

function hideMaintenance() {
    maintenanceActive = false;
    document.body.classList.remove('maintenance');
    const screen = document.getElementById('maintenance-screen');
    if (screen) screen.classList.remove('active');
}

// Решение «пускать или нет». Задача 67: «открой апку, чтобы все могли входить» —
// пускаем ВСЕГДА, когда профиль реально пришёл. Список админов и поле
// maintenance с сервера больше не влияют на вход: раньше достаточно было
// старого флага в окружении Render, чтобы обычный игрок упёрся в заглушку.
function resolveAccess(data) {
    // Задача 71: сервер говорит правду про техработы. Админ видит игру всегда
    // (у него же тумблер), обычный игрок — экран «Технические работы».
    const maintenanceOn = Boolean(data && (data.maintenance_active === true
        || data.maintenance === true));
    const adminHere = Boolean(isAdmin);
    serverMaintenance = maintenanceOn;
    maintenanceMessage = (data && data.maintenance_message) || '';
    accessKnown = true;
    if (maintenanceOn && !adminHere) {
        canPlay = false;
        showMaintenance({ maintenance: true, message: maintenanceMessage });
        return false;
    }
    canPlay = true;
    return true;
}

function coinAmount(value) { return `${formatCoins(value)} ${COIN_IMG}`; }
// Ник приходит от пользователя: экранируем, чтобы он не ломал вёрстку и не тащил HTML.
function escapeHtml(text) {
    return String(text === undefined || text === null ? '' : text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const NAME_MAX_CHARS = 16;
function shortName(name, max = NAME_MAX_CHARS) {
    const text = String(name === undefined || name === null ? '' : name).trim() || 'Игрок';
    const chars = Array.from(text);
    return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}
function nameHtml(name) { return `<span class="lb-name" title="${escapeHtml(name)}">${escapeHtml(shortName(name))}</span>`; }
// Апгрейд — только для админов (ADMIN_IDS на сервере). Флаг приходит из /api/user.
let upgradeFrom = 'coin';                                   // 'coin' | 'capsule' | 'uniq_capsule'
let upgradeFromAmount = 100;                                // коины или количество капсул
let upgradeToTab = 'coin';                                  // вкладка правой панели
const UPGRADE_DEFAULT_MULT = 1.35;                          // цель по умолчанию
let upgradeTarget = { kind: 'mult', value: UPGRADE_DEFAULT_MULT };  // mult | chance | item
let upgradeBusy = false, upgradeStartedAt = 0;
// Белая стрелка: угол в градусах (0 = вверх), rAF-цикл и «поколение» прогона,
// чтобы запоздавшие колбэки от прошлого спина не перетирали новый результат.
let upgradeArrowAngle = 0, upgradeArrowRaf = null, upgradeSpinToken = 0;
let upgradeFetchPending = false;     // ждём ответ сервера по текущей ставке
let upgradeBusyTimer = null;         // сторож «кнопка залипла»
// Задача 110: заказчик: «я заебался ждать эту анимацию… пусть будет 3 секунды,
// резко начинает крутиться и плавно тормозит, без рывков и без десяти кругов».
// Есть ОДИН бюджет на весь прокрут — UPGRADE_DURATION = 3 000 мс от нажатия:
// стрелка мгновенно выходит на свою скорость, а после ответа сервера плавно
// замедляется до нуля ровно на выпавшем секторе.
// Ответ сервера приходит когда угодно: если он быстрый, крутка идёт до конца
// бюджета и только потом тормозит; если медленный — торможение короче, чтобы
// сумма осталась ≈ 3 с.
// ВАЖНО (грабли задачи 106): остаток НЕ прибавляется сверху к уже прошедшему
// ожиданию — считается «сколько осталось от бюджета», иначе крутка растягивалась.
// Задача 119: «сделай прокрут как был — 3 секунды». Профиль фаз (разгон 300 мс,
// пик 12–15 об/с на 100 мс, easeOutQuint, 2–3 догасающих качания) оставляем, но
// весь раунд снова укладывается в 3.0 с от клика.
const UPGRADE_DURATION = 3000;        // бюджет всего прокрута от клика, мс
// Минимум торможения: даже если сервер думал дольше бюджета, колесо не
// «втыкается» за пол-секунды — тормозит плавно не меньше 1.2 с.
const UPGRADE_ARROW_MIN_LAND = 1200;
// easeOutQuint: 5 — «эталонная» кривая заказчика. Диапазон нужен, чтобы точно
// совпасть скоростью на стыке фаз, не растягивая полёт лишними оборотами.
const UPGRADE_DECEL_POWER_NOMINAL = 5;
// Нижняя граница — почти линейное торможение: нужно для позднего ответа, когда
// колесо уже на «ходе ожидания», а тормозить надо быстро. Главное здесь —
// непрерывность скорости на стыке, а не красота кривой.
const UPGRADE_DECEL_POWER_MIN = 1.05;
const UPGRADE_DECEL_POWER_MAX = 7;
// Догасающие покачивания в финале: ±4°, ~2.5 качания, ~0.45 с.
const UPGRADE_SETTLE_MS = 450;
const UPGRADE_SETTLE_DEG = 4;
const UPGRADE_SETTLE_SWINGS = 2.5;
// Сколько ждём ответ сервера до решения «сеть/сервер не ответил». Было 8 с:
// на холодном Render (сервис просыпается 20–50 с) запрос обрывался, игрок
// видел «Сервер не ответил», хотя ставка уже была принята и сыграна.
const UPGRADE_FETCH_TIMEOUT = 45000;
const UPGRADE_MIN_COINS = 50, UPGRADE_MAX_COINS = 10000, UPGRADE_MAX_CAPSULES = 50;
const UPGRADE_MAX_CHANCE = 95;
// Задача 25: x4 и x8 убраны. x1.12…x1.75 — «почти монетка», x20/x50 — риск.
const UPGRADE_MULTS = [1.12, 1.35, 1.55, 1.75, 20, 50];
// Куда именно крутится стрелка: финиш считается покадрово (см.
// landUpgradeArrow), поэтому потолок торможения = весь бюджет раунда.
const UPGRADE_LAND_MS = 3000;
// Кривая для запасного пути (старый WebView без requestAnimationFrame):
// быстрый старт и длинный плавный хвост торможения.
const UPGRADE_LAND_EASING = 'cubic-bezier(0.1, 0.7, 0.1, 1)';
const UPGRADE_FALLBACK_PRICES = {
    capsule: 100, uniq_capsule: 500, ruby: 1000, diamond: 5000,
    galactic: 10000,
};
// Полный каталог капсул: в апгрейд можно ставить ЛЮБУЮ капсулу из инвентаря,
// а не только обычную и уникальную. Порядок = порядок вкладок «Инвентарь».
const UPGRADE_ITEM_CATALOG = [
    { id: 'capsule', short: 'Обычная', emoji: '💊' },
    { id: 'uniq_capsule', short: 'Уник.', emoji: '⚱️' },
    { id: 'ruby', short: 'Рубиновая', emoji: '♦️' },
    { id: 'diamond', short: 'Алмазная', emoji: '💎' },
    { id: 'galactic', short: 'Галактич.', emoji: '🌌' },
    // Задача 120: малахитовой и изумрудной капсул в игре больше нет.
];
const upgradeStats = { total: 0, wins: 0, best: 0 };
// Шанс, с которым реально играет текущий раунд. Пока он зафиксирован, круг и
// подпись рисуют ИМЕННО его: раньше любой updateUI() пересчитывал дугу под текущую
// форму, и стрелка могла стоять «в залёте», где на самом деле был проигрыш.
let upgradePlacedChance = null;
// После раунда кнопка показывает «ИГРАТЬ ЗАНОВО»: первый клик сбрасывает круг,
// второй — делает новую ставку. Без этого игрок не понимал, что делать дальше.
let upgradeAwaitingRestart = false;
// Состояние последнего результата: '' | 'spinning' | 'win' | 'lose' | 'error'.
// Нужно только для стилей текста под кнопкой: сама кнопка после раунда снова
// активна и готова к следующей ставке.
let upgradeResultState = '';
// id результатов, которые уже показывали в этой сессии: если ack не дошёл,
// один и тот же прошлый раунд не должен всплывать снова и снова.
const upgradeShownLogIds = new Set();
let hockeyInterval = null, hasShownWinner = false, shownWinnerKey = null;
// Счётчик подряд идущих неудачных опросов состояния Краша (для тихого лога).
let crashPollFailures = 0;
// Круглая арена (задача 25): вместо квадратного поля и прыгающего мяча —
// пирог из секторов и указатель, который крутится и плавно останавливается.
// Стрелка командной арены: angle — текущий угол (0..360), rafId — кадр
// непрерывного вращения, landedRound — раунд, за который стрелка уже встала
// на победителя (чтобы не «доезжать» повторно на каждом опросе).
let arenaPointer = { angle: 0, roundId: null, landedRound: null, spinning: false, rafId: null, landToken: 0,
    rollStartedAt: 0, rollTotalMs: 0 };
let arenaPollInFlight = false;
// Задача 70: ориентир старта броска для «позднего» входа. Это НЕ время
// анимации: оно нужно только чтобы понять, сколько осталось до финиша.
// Клиентское время старта (Date.now) живёт в том же масштабе, что и серверное,
// поэтому разница «сервер — клиент» считается без сюрпризов WebView.
let arenaRollClock = { roundId: null, startedAtMs: 0, totalMs: 0 };
// Задача 31: сервер держит ДВЕ арены одновременно. Здесь только то, какую из
// них смотрит игрок (view) и последний снимок обеих арен (arenas).
// mode — синоним view, оставлен для совместимости с прежним кодом и тестами.
let arenaState = {
    view: 'normal', mode: 'normal',
    arenas: {
        normal: { players: [], sectors: [], bank: 0, winner: null, winner_team: null },
        team: { players: [], sectors: [], teams: [], bank: 0, winner: null, winner_team: null },
    },
    players: [], sectors: [], teams: [], myTeam: null, status: 'waiting', last: null,
};
let hockeyServerOffsetMs = 0, hockeyClockSynced = false;

let crashInterval = null;
let lastCrashStatus = null;
let currentCrashData = null;
let crashPollPromise = null;
let crashStateUpdatedAt = 0;

let animFrameId = null;
let isAnimatingFlight = false;
let flightStartTime = 0;
let flightAnchorPerf = 0;
let crashDisplayedMult = 1.0;
let crashFlightRoundId = null;

// ================= ЗВУКИ =================
const AudioContextClass = window.AudioContext || window.webkitAudioContext;
const audioCtx = AudioContextClass ? new AudioContextClass() : null;
function playSound(type) {
    try {
        if (!audioCtx) return;
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.connect(gain); gain.connect(audioCtx.destination);
        const now = audioCtx.currentTime;
        // Короткий шумовой всплеск: им подкрашиваем удар/взрыв, иначе слышен только тон.
        const noiseBurst = (duration, volume, cutoffStart, cutoffEnd) => {
            const length = Math.floor(audioCtx.sampleRate * duration);
            const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.25));
            const src = audioCtx.createBufferSource(); src.buffer = buffer;
            const filter = audioCtx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.setValueAtTime(cutoffStart, now);
            filter.frequency.exponentialRampToValueAtTime(cutoffEnd, now + duration);
            const noiseGain = audioCtx.createGain();
            noiseGain.gain.setValueAtTime(volume, now);
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
            src.connect(filter); filter.connect(noiseGain); noiseGain.connect(audioCtx.destination);
            src.start(now); src.stop(now + duration);
        };
        if (type === 'click') {
            osc.type = 'sine'; osc.frequency.setValueAtTime(1200, now); osc.frequency.exponentialRampToValueAtTime(800, now + 0.05);
            gain.gain.setValueAtTime(0.05, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.05);
            osc.start(now); osc.stop(now + 0.05);
        } else if (type === 'win') {
            osc.type = 'triangle'; osc.frequency.setValueAtTime(523.25, now); osc.frequency.setValueAtTime(659.25, now + 0.1); osc.frequency.setValueAtTime(783.99, now + 0.2);
            gain.gain.setValueAtTime(0.08, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.4);
            osc.start(now); osc.stop(now + 0.4);
        } else if (type === 'lose') {
            osc.type = 'sawtooth'; osc.frequency.setValueAtTime(300, now); osc.frequency.exponentialRampToValueAtTime(100, now + 0.4);
            gain.gain.setValueAtTime(0.08, now); gain.gain.exponentialRampToValueAtTime(0.01, now + 0.4);
            osc.start(now); osc.stop(now + 0.4);
        } else if (type === 'thud') {
            // Арена: глухой «взрослый» удар по борту — низкий синус без звона.
            osc.type = 'sine';
            osc.frequency.setValueAtTime(150, now);
            osc.frequency.exponentialRampToValueAtTime(48, now + 0.2);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.exponentialRampToValueAtTime(0.16, now + 0.012);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
            osc.start(now); osc.stop(now + 0.26);
            noiseBurst(0.14, 0.06, 700, 120);
        } else if (type === 'arena_lose') {
            // Арена: проигрыш — серьёзный низкий аккорд, без «мультяшного» писка.
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(196, now);
            osc.frequency.exponentialRampToValueAtTime(98, now + 0.7);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.exponentialRampToValueAtTime(0.11, now + 0.05);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
            osc.start(now); osc.stop(now + 0.9);
            const sub = audioCtx.createOscillator(); const subGain = audioCtx.createGain();
            sub.type = 'sine'; sub.frequency.setValueAtTime(98, now); sub.frequency.exponentialRampToValueAtTime(49, now + 0.7);
            subGain.gain.setValueAtTime(0.0001, now); subGain.gain.exponentialRampToValueAtTime(0.09, now + 0.08);
            subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
            sub.connect(subGain); subGain.connect(audioCtx.destination);
            sub.start(now); sub.stop(now + 0.9);
        } else if (type === 'boom') {
            noiseBurst(0.8, 0.03, 400, 80);
        } else if (type === 'explosion') {
            // Ракета: объёмный взрыв — низкий гул, широкий шум и длинный хвост.
            osc.type = 'sine';
            osc.frequency.setValueAtTime(110, now);
            osc.frequency.exponentialRampToValueAtTime(28, now + 0.9);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.exponentialRampToValueAtTime(0.2, now + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.1);
            osc.start(now); osc.stop(now + 1.15);
            noiseBurst(1.2, 0.12, 2600, 90);
            noiseBurst(0.35, 0.08, 6000, 900);
        } else if (type === 'wheel_tick') {
            // Колесо Фортуны: короткий чёткий щелчок стрелки о разделитель сектора.
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(1450, now);
            osc.frequency.exponentialRampToValueAtTime(420, now + 0.028);
            gain.gain.setValueAtTime(0.065, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
            osc.start(now); osc.stop(now + 0.035);
        } else if (type === 'wheel_start') {
            // Нарастающий гул при разгоне колеса.
            osc.type = 'sine';
            osc.frequency.setValueAtTime(110, now);
            osc.frequency.exponentialRampToValueAtTime(340, now + 0.55);
            gain.gain.setValueAtTime(0.001, now);
            gain.gain.exponentialRampToValueAtTime(0.09, now + 0.18);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
            osc.start(now); osc.stop(now + 0.62);
        } else if (type === 'wheel_banner') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(740, now);
            osc.frequency.exponentialRampToValueAtTime(1180, now + 0.08);
            gain.gain.setValueAtTime(0.06, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
            osc.start(now); osc.stop(now + 0.1);
        } else if (type === 'wheel_win') {
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(523.25, now);
            osc.frequency.setValueAtTime(659.25, now + 0.09);
            osc.frequency.setValueAtTime(783.99, now + 0.18);
            osc.frequency.setValueAtTime(1046.5, now + 0.27);
            gain.gain.setValueAtTime(0.09, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
            osc.start(now); osc.stop(now + 0.58);
        } else if (type === 'wheel_win_big') {
            // Эпический фанфарный аккорд для 150 коинов / 🐻 Мишки / ❤️ Сердца.
            const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
            notes.forEach((freq, idx) => {
                const o = audioCtx.createOscillator();
                const g = audioCtx.createGain();
                o.type = idx % 2 === 0 ? 'triangle' : 'sine';
                const t0 = now + idx * 0.075;
                o.frequency.setValueAtTime(freq, t0);
                g.gain.setValueAtTime(0.001, t0);
                g.gain.exponentialRampToValueAtTime(0.085, t0 + 0.02);
                g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
                o.connect(g); g.connect(audioCtx.destination);
                o.start(t0); o.stop(t0 + 0.58);
            });
            osc.frequency.setValueAtTime(261.63, now);
            gain.gain.setValueAtTime(0.06, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.75);
            osc.start(now); osc.stop(now + 0.78);
        }
    } catch(e) {}
}

// ================= ОБЩИЕ =================
let fwheelClaims = [];
const fwheelClaimBusy = new Set();

const FWHEEL_GIFT_CATALOG = {
    angel_bear: {
        name: 'Мишка-Ангел',
        shortName: 'Мишка-Ангел',
        emoji: '🧸',
        inventoryImage: 'angel_bear.png',
        stars: 50,
        allowUserCaption: true,
    },
    wheel_bear: {
        name: 'Мишка',
        shortName: 'Мишка',
        emoji: '🐻',
        inventoryImage: 'prize_bear.png',
        stars: 15,
        allowUserCaption: true,
    },
    wheel_heart: {
        name: 'Сердце',
        shortName: 'Сердце',
        emoji: '❤️',
        inventoryImage: 'prize_heart.png',
        stars: 15,
        allowUserCaption: false,
    },
};

function parseFwheelClaimsFromInventory(inv) {
    const out = [];
    (Array.isArray(inv) ? inv : []).forEach(entry => {
        if (typeof entry !== 'string' || !entry.startsWith('fwcoin:')) return;
        const parts = entry.slice(7).split(':');
        if (parts.length < 2) return;
        const id = parts[0].trim();
        const amount = parseInt(parts[1], 10);
        const created_at = parts.length >= 3 ? (parseInt(parts[2], 10) || 0) : 0;
        if (id && Number.isFinite(amount) && amount > 0) {
            out.push({ id, amount, created_at });
        }
    });
    out.reverse();
    return out;
}

function syncFwheelClaims(serverClaims, inv) {
    if (Array.isArray(serverClaims)) {
        fwheelClaims = serverClaims.filter(c => c && c.id && Number(c.amount) > 0);
    } else {
        fwheelClaims = parseFwheelClaimsFromInventory(inv !== undefined ? inv : inventory);
    }
}

function updateUI() {
    const shown = balanceKnown ? formatCoins(balance) : '…';
    const userBalEl = document.getElementById('user-balance');
    if (userBalEl) userBalEl.innerText = shown;
    const profCoinsEl = document.getElementById('profile-coins');
    if (profCoinsEl) {
        profCoinsEl.innerText = shown;
        profCoinsEl.style.fontSize = shown.length >= 13 ? '12.5px' : (shown.length >= 10 ? '14px' : (shown.length >= 8 ? '16px' : ''));
    }
    const keysEl = document.getElementById('profile-keys');
    if (keysEl) keysEl.innerText = formatCoins(keys);
    const daysEl = document.getElementById('profile-days');
    if (daysEl) daysEl.innerText = formatCoins(daysInGame);
    document.querySelectorAll('.game-balance-val').forEach(el => { el.innerText = shown; });
    const roadBalEl = document.getElementById('road-balance');
    if (roadBalEl && balanceKnown) roadBalEl.textContent = shown;
    // Задача 75/136: подарки (Мишка/Сердце) показываются только в «Кармане», когда реально выпали.
    renderUpgrade();
    updateUpgradeStatsUI();
    renderPocket();
}

function renderProfileGifts() {
    const bearCount = inventory.filter(x => x === 'wheel_bear').length;
    const heartCount = inventory.filter(x => x === 'wheel_heart').length;
    const bearEl = document.getElementById('profile-bear-count');
    const heartEl = document.getElementById('profile-heart-count');
    const bearTile = document.getElementById('profile-gift-bear');
    const heartTile = document.getElementById('profile-gift-heart');
    if (bearEl) bearEl.textContent = bearCount > 0 ? `×${bearCount}` : '0';
    if (heartEl) heartEl.textContent = heartCount > 0 ? `×${heartCount}` : '0';
    if (bearTile) bearTile.classList.toggle('has-items', bearCount > 0);
    if (heartTile) heartTile.classList.toggle('has-items', heartCount > 0);
}

let giftWithdrawItemId = '';
let giftWithdrawBusy = false;

function profileGiftWithdraw(itemId) {
    const id = String(itemId || '').trim();
    const meta = FWHEEL_GIFT_CATALOG[id];
    if (!meta) return;
    if (tg && tg.HapticFeedback) {
        try { tg.HapticFeedback.impactOccurred('light'); } catch (e) {}
    }
    const owned = inventory.filter(x => x === id).length;
    if (owned <= 0) {
        return tg.showAlert('У тебя нет этого подарка в Кармане.');
    }
    giftWithdrawItemId = id;
    const isHeart = id === 'wheel_heart';
    const modal = document.getElementById('gift-withdraw-modal');
    const art = document.getElementById('gift-wd-art');
    const title = document.getElementById('gift-wd-title');
    const badge = document.getElementById('gift-wd-badge');
    const stock = document.getElementById('gift-wd-stock');
    const captionWrap = document.getElementById('gift-wd-caption-wrap');
    const captionInput = document.getElementById('gift-wd-caption-input');
    const btn = document.getElementById('gift-wd-submit');
    if (art) {
        const src = miniappAsset(meta.inventoryImage);
        const cls = isHeart ? 'tg-heart-anim' : 'tg-bear-anim';
        art.innerHTML = `<img class="${cls}" src="${src}" alt="">`;
    }
    if (title) title.textContent = `Вывод: ${meta.emoji} ${meta.name}`;
    if (badge) badge.textContent = `${meta.stars || 15} ⭐ · в профиль Telegram`;
    if (stock) stock.textContent = `В наличии в Кармане: ×${formatCoins(owned)}`;
    if (captionWrap) captionWrap.hidden = !meta.allowUserCaption;
    if (captionInput) {
        const saved = (bearMarketState && bearMarketState.savedCaptions && bearMarketState.savedCaptions[id]) || '';
        captionInput.value = meta.allowUserCaption ? saved : '';
    }
    if (btn) {
        btn.disabled = false;
        btn.textContent = '📨 Создать заявку';
    }
    if (modal) {
        modal.classList.add('show');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeGiftWithdrawModal() {
    if (giftWithdrawBusy) return;
    const modal = document.getElementById('gift-withdraw-modal');
    if (modal) {
        modal.classList.remove('show');
        modal.setAttribute('aria-hidden', 'true');
    }
    giftWithdrawItemId = '';
}

async function confirmGiftWithdraw() {
    if (giftWithdrawBusy || !giftWithdrawItemId) return;
    const itemId = giftWithdrawItemId;
    const meta = FWHEEL_GIFT_CATALOG[itemId] || {};
    const captionInput = document.getElementById('gift-wd-caption-input');
    const customCaption = (meta.allowUserCaption && captionInput)
        ? String(captionInput.value || '').trim().slice(0, 120)
        : '';
    giftWithdrawBusy = true;
    const btn = document.getElementById('gift-wd-submit');
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Отправляем заявку…';
    }
    try {
        const data = await apiPost('/api/gift/withdraw_request', {
            item_id: itemId,
            custom_caption: customCaption || null,
            request_id: requestId(),
        }, { fallback: 'Не удалось создать заявку на вывод' });
        if (data && data.ok) {
            playSound('win');
            if (tg && tg.HapticFeedback) {
                try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
            }
            if (Array.isArray(data.inventory)) inventory = data.inventory;
            syncFwheelClaims(data.fwheel_claims, inventory);
            updateUI();
            giftWithdrawBusy = false;
            closeGiftWithdrawModal();
            const reqTag = data.request_id ? ` #${data.request_id}` : '';
            if (typeof fwheelShowToast === 'function') {
                fwheelShowToast(`✅ Заявка${reqTag} создана и отправлена на проверку!`, 3200);
            } else if (tg && typeof tg.showAlert === 'function') {
                tg.showAlert(`✅ Заявка${reqTag} создана! Ожидайте одобрения администратором.`);
            }
            return;
        }
    } catch (e) {
        const msg = (e && e.message) || 'Не удалось создать заявку на вывод';
        if (tg && typeof tg.showAlert === 'function') tg.showAlert(msg);
        else if (typeof fwheelShowToast === 'function') fwheelShowToast(msg, 3000);
    } finally {
        giftWithdrawBusy = false;
        if (btn) {
            btn.disabled = false;
            btn.textContent = '📨 Создать заявку';
        }
    }
}

function formatClaimTime(ts) {
    const num = Number(ts) || 0;
    if (!num) return 'Колесо Фортуны';
    try {
        const d = new Date(num * 1000);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return `Колесо Фортуны · ${hh}:${mm}`;
    } catch (e) {
        return 'Колесо Фортуны';
    }
}

let fwheelClaimAllBusy = false;

function renderPocketClaims() {
    const wrap = document.getElementById('pocket-claims-wrap');
    const list = document.getElementById('pocket-claims-list');
    const allBtn = document.getElementById('pocket-claim-all-btn');
    if (!wrap || !list) return;
    const claims = Array.isArray(fwheelClaims) ? fwheelClaims : [];
    if (!claims.length) {
        wrap.hidden = true;
        list.innerHTML = '';
        if (allBtn) allBtn.hidden = true;
        return;
    }
    wrap.hidden = false;
    const totalAmt = claims.reduce((sum, item) => sum + Math.max(0, Math.round(Number(item.amount) || 0)), 0);
    if (allBtn) {
        allBtn.hidden = false;
        allBtn.disabled = fwheelClaimAllBusy || fwheelClaimBusy.size > 0;
        allBtn.textContent = fwheelClaimAllBusy
            ? 'Забираем…'
            : `Забрать всё (+${formatCoins(totalAmt)})`;
    }
    list.innerHTML = claims.map(item => {
        const cid = escapeHtml(String(item.id || ''));
        const amt = Math.max(0, Math.round(Number(item.amount) || 0));
        const busy = fwheelClaimAllBusy || fwheelClaimBusy.has(String(item.id || ''));
        return `
            <div class="pocket-claim-row" data-claim-id="${cid}">
                <div class="pocket-claim-left">
                    <span class="pocket-claim-coin"><img src="${COIN_IMG_SRC}" alt="коин"></span>
                    <div class="pocket-claim-info">
                        <span class="pocket-claim-amount">+${formatCoins(amt)} коинов</span>
                        <span class="pocket-claim-meta">${escapeHtml(formatClaimTime(item.created_at))}</span>
                    </div>
                </div>
                <button type="button" class="pocket-claim-btn" ${busy ? 'disabled' : ''}
                        onclick="claimFwheelCoin('${cid}')">${busy ? 'Забираем…' : 'Забрать'}</button>
            </div>
        `;
    }).join('');
}

async function claimAllFwheelCoins() {
    if (fwheelClaimAllBusy || fwheelClaimBusy.size > 0) return;
    if (!Array.isArray(fwheelClaims) || !fwheelClaims.length) return;
    fwheelClaimAllBusy = true;
    renderPocketClaims();
    try {
        const data = await apiPost('/api/fwheel/claim_all', {}, {
            fallback: 'Не удалось забрать все призы',
        });
        if (data && data.ok) {
            playSound('win');
            if (tg && tg.HapticFeedback) {
                try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
            }
            const nb = Number(data.new_balance);
            if (Number.isFinite(nb)) { balance = nb; balanceKnown = true; }
            if (Array.isArray(data.inventory)) inventory = data.inventory;
            syncFwheelClaims(data.fwheel_claims || [], inventory);
            updateUI();
            if (typeof fwheelShowToast === 'function' && Number(data.amount) > 0) {
                fwheelShowToast(`✅ Забрано +${formatCoins(Number(data.amount))} коинов!`, 2600);
            }
        }
    } catch (e) {
        if (tg && typeof tg.showAlert === 'function') {
            tg.showAlert((e && e.message) || 'Не удалось забрать все призы');
        }
    } finally {
        fwheelClaimAllBusy = false;
        renderPocketClaims();
    }
}

async function claimFwheelCoin(claimId) {
    const cid = String(claimId || '').trim();
    if (!cid || fwheelClaimAllBusy || fwheelClaimBusy.has(cid)) return;
    fwheelClaimBusy.add(cid);
    renderPocketClaims();
    try {
        const data = await apiPost('/api/fwheel/claim_coin', { claim_id: cid }, {
            fallback: 'Не удалось забрать приз',
        });
        if (data && data.ok) {
            playSound('coin');
            if (tg && tg.HapticFeedback) {
                try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
            }
            const nb = Number(data.new_balance);
            if (Number.isFinite(nb)) { balance = nb; balanceKnown = true; }
            if (Array.isArray(data.inventory)) inventory = data.inventory;
            syncFwheelClaims(data.fwheel_claims, inventory);
            updateUI();
        }
    } catch (e) {
        if (tg && typeof tg.showAlert === 'function') {
            tg.showAlert((e && e.message) || 'Не удалось забрать приз');
        }
    } finally {
        fwheelClaimBusy.delete(cid);
        renderPocketClaims();
    }
}

// ================= КАРМАН (задача 72) =================
// Один экран с имуществом: баланс, ключи, Love/Unlove, незабранные призы и инвентарь —
// ровно то, что бот показывает командой `карман`. Данные только с сервера.
function renderPocket() {
    const coinsEl = document.getElementById('pocket-coins');
    if (!coinsEl) return;
    coinsEl.innerHTML = balanceKnown ? coinAmount(balance) : '…';
    const keysEl = document.getElementById('pocket-keys');
    if (keysEl) keysEl.innerText = formatCoins(keys);
    // Любовь: у пары — ❤️ Love, одиночке — 💔 Unlove.
    const row = document.getElementById('pocket-love-row');
    const icon = document.getElementById('pocket-love-icon');
    const label = document.getElementById('pocket-love-label');
    const value = document.getElementById('pocket-love');
    const inPair = Boolean(loveState && loveState.in_relationship);
    const loveAmount = inPair ? Number(loveState.love) || 0 : Number(loveState && loveState.unlove) || 0;
    if (row && label && value) {
        const show = Boolean(loveState) && (inPair || loveAmount > 0);
        row.hidden = !show;
        if (show) {
            if (icon) icon.textContent = inPair ? '❤️' : '💔';
            label.textContent = inPair ? 'Love' : 'Unlove';
            value.innerText = formatCoins(loveAmount);
        }
    }
    const snowEl = document.getElementById('pocket-snowflakes');
    if (snowEl) {
        const count = Math.max(0, Number(snowflakes) || 0);
        snowEl.innerText = formatCoins(count);
    }
    renderPocketClaims();
    const grid = document.getElementById('pocket-inventory');
    if (grid) grid.innerHTML = inventoryGridHtml();
}

// Разметка инвентаря одна для профиля и кармана — чтобы не разъезжались.
function inventoryGridHtml() {
    const counts = {};
    inventory.forEach(itemId => { counts[itemId] = (counts[itemId] || 0) + 1; });
    const catalog = Object.assign({}, FWHEEL_GIFT_CATALOG, SHOP_ITEMS, INVENTORY_ITEMS);
    const owned = Object.entries(catalog).filter(([itemId]) => counts[itemId] > 0);
    if (!owned.length) return `<div class="inv-empty">📦 Инвентарь пуст — купи капсулы в Магазине или покрути Колесо!</div>`;
    return owned.map(([itemId, item]) => {
        const art = inventoryImageFor(itemId, item);
        const isGiftAnim = itemId === 'wheel_bear' || itemId === 'angel_bear' || itemId === 'wheel_heart';
        const imgCls = (itemId === 'wheel_bear' || itemId === 'angel_bear') ? ' class="tg-bear-anim"' : (itemId === 'wheel_heart' ? ' class="tg-heart-anim"' : '');
        const artHtml = art
            ? `<div class="inv-art${isGiftAnim ? ' is-tg-gift' : ''}"><img${imgCls} src="${art}" alt="${escapeHtml(item.name)}" loading="lazy"></div>`
            : `<div class="inv-emoji">${item.emoji || '💊'}</div>`;
        const withdrawBtn = isGiftAnim
            ? `<button type="button" class="inv-gift-withdraw-btn" onclick="profileGiftWithdraw('${escapeHtml(itemId)}')">Вывести</button>`
            : '';
        return `
            <div class="inv-item${isGiftAnim ? ' is-gift-item' : ''}" data-item="${escapeHtml(itemId)}">
                <span class="inv-qty">×${formatCoins(counts[itemId])}</span>
                ${artHtml}
                <span class="inv-name">${escapeHtml(item.shortName || item.name)}</span>
                ${withdrawBtn}
            </div>
        `;
    }).join('');
}

// ================= СИНХРОНИЗАЦИЯ ПРОФИЛЯ =================
// Баланс и «карман» бота — одна и та же запись в базе. Если запрос упал
// (холодный старт Render, 500 из-за NULL в базе, нет сети), раньше аппка молча
// показывала 0. Теперь: ретраи, понятный баннер с причиной и кнопка «Повторить».
function setSyncBanner(message) {
    const banner = document.getElementById('sync-banner');
    if (!banner) return;
    if (message) {
        const text = banner.querySelector('.sync-banner-text');
        if (text) text.innerText = message;
        banner.classList.add('active');
    } else {
        banner.classList.remove('active');
    }
}

function applyProfile(data) {
    // Задача 122: заодно уточняем доступность новой игры (карточка «SOON»).
    setTimeout(() => { if (typeof roadSyncCard === 'function') roadSyncCard(); }, 300);
    balance = Number(data.coins) || 0;
    // Задача 54: ставка уже ушла на сервер, но профиль мог прийти с балансом «до
    // списания»: показываем не больше, чем баланс до ставки минус сама ставка.
    // Раньше на экране до конца анимации висела старая сумма — это и выглядело
    // как «баланс списывается только после прокрута».
    //
    // Задача 60: обрезаем ТОЛЬКО пока блокировка Apгрейда действительно жива
    // (раунд идёт прямо сейчас). Раньше хватало флага upgradeRoundActive, а он
    // оставался взведённым после прерванного раунда — и каждый фоновый профиль
    // ставил limit = floor - stake, срезая баланс (в пределе до 0; на скрине
    // игрока так обнулилось всё при ставке 100). Просроченную блокировку снимаем.
    if (!upgradeBalanceLockLive() && (upgradeRoundActive || Number.isFinite(upgradeBalanceFloor))) {
        clearUpgradeBalanceLock();
    }
    if (upgradeBalanceLockLive()) {
        const stake = Math.max(0, Number(upgradePendingStake) || 0);
        const limit = Math.max(0, upgradeBalanceFloor - stake);
        // Пришло «до ставки» (или больше) — это устаревший ответ профиля.
        // Меньше блокировочного лимита — наоборот, свежие данные, их и берём.
        if (balance >= upgradeBalanceFloor && balance > limit) balance = limit;
    }
    keys = Number(data.keys) || 0;
    inventory = Array.isArray(data.inventory) ? data.inventory : [];
    syncFwheelClaims(data.fwheel_claims, inventory);
    lastChestTime = Number(data.last_chest) || 0;
    // Задача 43: «Дней в игре» — это дни с ПЕРВОГО ЗАХОДА В АППКУ.
    daysInGame = Math.max(0, Number(data.days_in_app != null ? data.days_in_app : data.days_in_game) || 0);
    if (data.passive_night && typeof data.passive_night === 'object') {
        passiveNight = Object.assign({}, passiveNight, data.passive_night);
    }
    if (data.passive_rates && typeof data.passive_rates === 'object') {
        passiveRates = Object.assign({}, passiveRates, data.passive_rates);
    }
    if (data.passive_pending && typeof data.passive_pending === 'object') {
        applyPassivePending(data.passive_pending);
    }
    // Шансы апгрейда: дом-эдж и админский множитель — с сервера, чтобы круг
    // не расходился с вердиктом.
    const upgradeConfig = data.economy && data.economy.upgrade;
    if (upgradeConfig) {
        if (Number.isFinite(Number(upgradeConfig.house_edge))) {
            upgradeEconomy.house_edge = Number(upgradeConfig.house_edge);
        }
        if (Number.isFinite(Number(upgradeConfig.chance_factor))) {
            upgradeEconomy.chance_factor = Number(upgradeConfig.chance_factor);
        }
        if (Number(upgradeConfig.chance_numerator) > 0) {
            upgradeEconomy.numerator = Number(upgradeConfig.chance_numerator);
        }
        if (upgradeConfig.multiplier_chances && typeof upgradeConfig.multiplier_chances === 'object') {
            Object.keys(upgradeConfig.multiplier_chances).forEach(key => {
                const value = Number(upgradeConfig.multiplier_chances[key]);
                if (Number.isFinite(value) && value > 0) UPGRADE_MULT_CHANCES[Number(key)] = value;
            });
        }
    }
    // Список ADMIN_IDS — главный источник; флаг сервера его подтверждает.
    isAdmin = isAdminId(user && user.id) || Boolean(data.is_admin);
    // Задача 105: пол из профиля (users.gender) — по нему бот склоняет «себя».
    userGender = (data && (data.gender === 'female' || data.gender === 'male'))
        ? data.gender : '';
    // Задача 88: список закрытых игр ставим ПОСЛЕ определения isAdmin.
    // Раньше это было на двадцать строк выше, и на первом профиле isAdmin ещё
    // false — админу карточки помечались «выключено», а вход закрывался.
    // Сервер и так не присылает закрытые игры админу, клиент лишь перепроверяет.
    closedGames = (isAdmin || !Array.isArray(data.games_closed))
        ? [] : data.games_closed.map(String);
    if (typeof renderClosedGames === 'function') renderClosedGames();
    // Задача 89: новогоднее оформление приходит с сервера (theme) — админ
    // включает его кнопкой в админке, видят все игроки.
    applyTheme(data && data.theme, data && data.economy ? data.economy.theme : '');
    // Задача 90: счётчик снежинок приходит в профиле и живёт в кармане.
    // Задача 96: прибавляем то, что ещё не улетело на сервер (очередь после
    // перезагрузки), иначе профиль затирал неотправленное серверным числом —
    // именно это и выглядело как «перезагрузил, снежинки обнулились».
    if (data && Number.isFinite(Number(data.snowflakes))) {
        snowflakes = Math.max(0, Number(data.snowflakes)) + snowCatchQueue;
        renderPocket();
        updateSnowBadge();
    }
    userDataLoaded = true;
    balanceKnown = true;
    profileFailure = '';
    profileRetryCount = 0;
    setSyncBanner('');
    // Задача 71: тумблер техработ в профиле админа.
    renderAdminMaintenanceCard(data);
    // Задача 79: админу сразу показываем реальное состояние КД РП.
    if (isAdmin) loadAdminLoveCooldown();
    // Задача 67: профиль пришёл → пускаем сразу, без проверок «а админ ли».
    resolveAccess(data);
    hideMaintenance();
    updateUpgradeAccess();
    updateUI();
    // Задача 74: «Достижения» подтягиваем сразу после профиля — они у игрока
    // на виду, а сервер отвечает одним запросом.
    loadProfileStats();
    try { checkChestCooldown(); } catch (e) { console.error(e); }
    // Награда прошлого сундука, которую игрок не успел забрать (вышел на анимации).
    try { collectPendingChestReward(); } catch (e) { console.error(e); }
    renderPassiveCard();
    renderLoveBadge();
}

// Что именно не так — спрашиваем у сервера, чтобы в баннере была реальная причина.
async function diagnoseProfile() {
    try {
        const res = await fetch(`${API_URL}/api/self_check`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData })
        });
        if (!res.ok) return '';
        const data = await res.json().catch(() => ({}));
        if (data && data.ok && data.row) return `сервер видит ${formatCoins(data.row.coins)} коинов`;
        return (data && data.reason) ? String(data.reason) : '';
    } catch (e) { return ''; }
}

function scheduleProfileRetry(delay = 5000) {
    if (profileRetryTimer || profileRetryCount >= 20) return;
    profileRetryTimer = setTimeout(async () => {
        profileRetryTimer = null;
        if (userDataLoaded) return;
        if (document.visibilityState === 'hidden') { scheduleProfileRetry(8000); return; }
        profileRetryCount += 1;
        const ok = await loadUserData({ attempts: 2, retryDelay: 1500 });
        // Задача 65: профиль доехал после «Нет связи с сервером» — снимаем
        // заглушку сами, игроку не нужно жать «Проверить снова».
        if (ok) {
            // Задача 94: профиль пришёл, но сервер может сообщать «техработы» —
            // тогда resolveAccess() уже показал нужный экран, не снимаем его.
            if (!maintenanceActive) hideMaintenance();
            try { updateUI(); } catch (e) {}
            try { checkChestCooldown(); } catch (e) {}
            return;
        }
        scheduleProfileRetry(8000);
    }, delay);
}

// ================= ТЕХРАБОТЫ: ТУМБЛЕР АДМИНА (задача 71) =================
// Карточка есть только у админа. Игрок просто видит экран «Технические работы»
// (см. resolveAccess), а админ здесь же может открыть игру обратно — из
// приложения, без деплоя.
let maintToggleBusy = false;
// Задача 78: вкладка, из которой открыли админку — туда и возвращает «← Назад».
let adminReturnTab = 'play';

// Задача 78 (заказчик): «вот тут должны быть кнопка админская маленькая, а не
// в нижней» — админка переехала из нижнего меню в шапку: маленький кружок ⚙️
// сразу справа от ника. У игроков кнопки нет ни в разметке на экране (hidden),
// ни в обработчиках: «техработы видит только админ» остаётся единственным
// состоянием. Пункт «⚙️ Админ» из нижнего меню удалён целиком — семь пунктов
// там не влезали на узкий экран.
function syncAdminNav() {
    const gear = document.getElementById('admin-gear');
    if (gear) gear.hidden = !isAdmin;
    // Кнопка занимает место справа — уменьшаем отступ бейджа, иначе ник и
    // шестерёнка наезжают друг на друга на узком экране (наложения запрещены).
    const badge = gear && gear.closest ? gear.closest('.profile-badge') : null;
    if (badge) badge.classList.toggle('has-gear', Boolean(isAdmin));
    // Старые сборки могли держать пункт меню в DOM (index.html и app.js
    // разъезжаются по кэшу Telegram) — прячем его, чтобы не «висел» в низах.
    const nav = document.getElementById('nav-admin');
    if (nav) nav.hidden = true;
    const bottom = document.getElementById('main-nav');
    if (bottom) bottom.classList.remove('has-admin');
    const tab = document.getElementById('tab-admin');
    if (tab && !isAdmin) tab.classList.remove('active');
}

// Открыть админку из шапки. Клик по кнопке не должен «проваливаться» никуда
// ещё, поэтому гасим всплытие; не-админу честно отказываем внятной подсказкой,
// а не молчаливым ничем.
function openAdminPanel(event) {
    if (event && event.stopPropagation) event.stopPropagation();
    if (!isAdmin) { tg.showAlert('Админ-панель доступна только админу'); return; }
    const current = document.querySelector('.tab.active');
    const currentId = current && current.id ? current.id.replace('tab-', '') : '';
    adminReturnTab = (currentId && currentId !== 'admin') ? currentId : 'play';
    switchTab('admin', null);
}

// Задача 78: из админки надо уметь вернуться — пункта в нижнем меню больше нет,
// поэтому в шапке вкладки есть «← Назад». Возвращаемся туда, откуда пришли
// (обычно в профиль или на «Играть»), а не в пустоту.
function closeAdminPanel() {
    const back = adminReturnTab || 'play';
    switchTab(back, null);
}

// ================= АДМИН-ПАНЕЛЬ 2.0 (задача 87) =================
// Заказчик: «сделать панель администрации более расширенной». Здесь:
//   • топ-10 по балансу полными числами (раньше формат резал цифру в «1 234 5…»);
//   • поиск игрока по @username/ID и его полная карточка (баланс, дни, игры,
//     рефералы списком);
//   • чёрная кнопка «Статистика бота» — раскрывается плашкой с цифрами;
//   • «Настройки игр» — включить/выключить каждую игру отдельно.
// Все данные — с сервера (/api/admin/*), клиент ничего не досчитывает.

async function renderAdminPlayers() {
    const box = document.getElementById('admin-players');
    if (!box) return;
    if (adminPlayers.length) {
        box.innerHTML = adminPlayersHtml();
        return;
    }
    box.innerHTML = '<div class="ach-empty">Загрузка…</div>';
    try {
        const data = await apiPost('/api/admin/top', { initData: tg.initData });
        const players = (data && Array.isArray(data.players)) ? data.players : [];
        adminPlayers = players.map(player => ({
            place: Number(player.place) || 0,
            name: player.username || `id${player.user_id || ''}`,
            user_id: player.user_id,
            coins: _safeCoins(player.coins),
        }));
    } catch (e) {
        adminPlayers = [];
        const note = document.getElementById('admin-top-note');
        if (note) note.textContent = '';
        box.innerHTML = `<div class="ach-empty">${escapeHtml(e && e.message ? e.message : 'Список игроков недоступен')}</div>`;
        return;
    }
    const note = document.getElementById('admin-top-note');
    if (note) note.textContent = adminPlayers.length ? `${adminPlayers.length} игроков` : '';
    box.innerHTML = adminPlayers.length ? adminPlayersHtml()
        : '<div class="ach-empty">Пока нет ни одного игрока</div>';
}

// Полное число с разрядами: formatCoins не режет и не округляет в «…».
function adminFullCoins(value) {
    return `${formatCoins(value)} коинов`;
}

function adminPlayersHtml() {
    return adminPlayers.map((player, index) => `
        <div class="admin-top-row">
            <span class="admin-top-place">${player.place || index + 1}</span>
            <span class="admin-top-body">
                <span class="admin-top-name">${escapeHtml(player.name)}</span>
                <span class="admin-top-coins">${escapeHtml(adminFullCoins(player.coins))}</span>
            </span>
        </div>
    `).join('');
}

// ---------- Поиск игрока ----------
let adminSearchBusy = false;
let adminSearchResults = [];
let adminOpenPlayerId = null;

async function searchAdminPlayer() {
    if (adminSearchBusy) return;
    const input = document.getElementById('admin-search-input');
    const box = document.getElementById('admin-search-results');
    const card = document.getElementById('admin-player-card');
    const query = String((input && input.value) || '').trim();
    if (!query) {
        if (box) { box.hidden = true; box.innerHTML = ''; }
        if (card) { card.hidden = true; card.innerHTML = ''; }
        tg.showAlert('Введи @username или ID игрока');
        return;
    }
    adminSearchBusy = true;
    const btn = document.getElementById('admin-search-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Ищем…'; }
    if (card) { card.hidden = true; card.innerHTML = ''; }
    adminOpenPlayerId = null;
    try {
        const data = await apiPost('/api/admin/player', { initData: tg.initData, query });
        adminSearchResults = (data && Array.isArray(data.found)) ? data.found : [];
        if (box) {
            box.hidden = false;
            if (!adminSearchResults.length) {
                box.innerHTML = '<div class="ach-empty">Такого игрока нет ни в аппке, ни в боте</div>';
            } else {
                box.innerHTML = adminSearchResults.map(player => `
                    <div class="admin-search-hit" data-user-id="${escapeHtml(String(player.user_id))}"
                         onclick="openAdminPlayerCard(${Number(player.user_id)})">
                        <span>
                            <span class="hit-name">@${escapeHtml(player.username || '')}</span>
                            <span class="hit-open">${player.is_admin ? ' · админ' : ''} · открыть профиль</span>
                        </span>
                        <span class="hit-coins">${escapeHtml(adminFullCoins(_safeCoins(player.coins)))}</span>
                    </div>
                `).join('');
            }
        }
        // Один результат — сразу открываем карточку, чтобы не жать дважды.
        if (adminSearchResults.length === 1) {
            openAdminPlayerCard(Number(adminSearchResults[0].user_id));
        }
    } catch (e) {
        if (box) {
            box.hidden = false;
            box.innerHTML = `<div class="ach-empty">${escapeHtml(e && e.message ? e.message : 'Поиск не сработал')}</div>`;
        }
    } finally {
        adminSearchBusy = false;
        if (btn) { btn.disabled = false; btn.textContent = 'Найти'; }
    }
}

function adminDateText(raw) {
    if (!raw) return '—';
    const stamp = Date.parse(raw);
    if (!Number.isFinite(stamp)) return '—';
    const date = new Date(stamp);
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${day}.${month}.${date.getFullYear()}`;
}

function adminRefStatusText(status) {
    const value = String(status || 'paid').toLowerCase();
    if (value === 'paid') return 'награда выдана';
    if (value === 'pending') return 'ждёт подтверждения';
    return value;
}

function adminPlayerCardHtml(player) {
    const rows = [
        ['💰 Баланс', adminFullCoins(_safeCoins(player.coins))],
        ['🔑 Ключи', formatCoins(_safeCoins(player.keys))],
        ['📅 Дней в игре', `${Number(player.days_in_game) || 0} дн.`],
        ['🆔 ID', String(player.user_id || '—')],
        ['🎮 Игр сыграно', formatCoins(_safeCoins(player.games_played))],
        ['🏆 Побед', formatCoins(_safeCoins(player.games_won))],
        ['💸 Потрачено', adminFullCoins(_safeCoins(player.coins_spent))],
        ['📈 Заработано', adminFullCoins(_safeCoins(player.coins_earned))],
        ['🚀 Лучший занос', adminFullCoins(_safeCoins(player.best_win))],
        ['👥 Приглашено', `${formatCoins(_safeCoins(player.referrals_count))} чел.`],
        ['🎁 За рефералов', adminFullCoins(_safeCoins(player.referrals_reward))],
        ['📥 Первый заход', adminDateText(player.first_seen)],
    ];
    const refs = Array.isArray(player.referrals) ? player.referrals : [];
    const refsHtml = refs.length ? `
        <div class="admin-refs">
            <div class="admin-refs-title">👥 Рефералы (${refs.length})</div>
            ${refs.map(ref => `
                <div class="admin-ref-row">
                    <span>@${escapeHtml(ref.username || ('id' + ref.user_id))}</span>
                    <span class="ref-meta">${ref.in_app ? 'в аппке' : 'только бот'} · ${escapeHtml(adminRefStatusText(ref.status))}${Number(ref.reward) > 0 ? ' · +' + formatCoins(_safeCoins(ref.reward)) : ''}</span>
                </div>
            `).join('')}
        </div>` : '<div class="admin-refs"><div class="admin-refs-title">👥 Рефералов пока нет</div></div>';
    const badge = player.banned
        ? '<span class="admin-player-badge is-banned">забанен</span>'
        : (player.is_admin ? '<span class="admin-player-badge">админ</span>' : '');
    return `
        <div class="admin-player-head">
            <span class="admin-player-name">@${escapeHtml(player.username || ('id' + player.user_id))}</span>
            ${badge}
        </div>
        <div class="admin-player-rows">
            ${rows.map(([label, value]) => `
                <div class="admin-player-row">
                    <span class="admin-player-label">${escapeHtml(label)}</span>
                    <span class="admin-player-value">${escapeHtml(value)}</span>
                </div>`).join('')}
        </div>
        ${refsHtml}
    `;
}

async function openAdminPlayerCard(userId) {
    const id = Number(userId);
    if (!Number.isFinite(id) || id <= 0) return;
    const card = document.getElementById('admin-player-card');
    if (!card) return;
    adminOpenPlayerId = id;
    card.hidden = false;
    card.innerHTML = '<div class="ach-empty">Открываем профиль…</div>';
    try {
        const data = await apiPost('/api/admin/player_card', { initData: tg.initData, user_id: id });
        if (adminOpenPlayerId !== id) return;      // уже открыли другого
        const player = data && data.player;
        if (!player) { card.innerHTML = '<div class="ach-empty">Профиль не найден</div>'; return; }
        card.innerHTML = adminPlayerCardHtml(player);
    } catch (e) {
        card.innerHTML = `<div class="ach-empty">${escapeHtml(e && e.message ? e.message : 'Профиль не открылся')}</div>`;
    }
}

// ---------- Статистика бота ----------
let adminBotStats = null;
let adminBotStatsBusy = false;

function adminStatValue(value) {
    if (value === null || value === undefined) return '—';
    return formatCoins(value);
}

function adminBotStatsHtml(stats) {
    const rows = [
        ['👥 Игроков всего', adminStatValue(stats.users)],
        ['🆕 За 24 часа', adminStatValue(stats.new_24h)],
        ['🗓 За 7 дней', adminStatValue(stats.new_7d)],
        ['💰 Коинов в системе', adminStatValue(stats.coins_in_system)],
        ['📊 Средний баланс', adminStatValue(stats.avg_balance)],
        ['🥇 Топ-баланс', adminStatValue(stats.top_balance)],
        ['🔑 Ключей в системе', adminStatValue(stats.keys_in_system)],
        ['👥 Рефералов', adminStatValue(stats.referrals)],
        ['✅ Рефералов с наградой', adminStatValue(stats.referrals_paid)],
        ['🎁 Выплачено рефералам', adminStatValue(stats.referrals_reward)],
        ['💗 Пар', adminStatValue(stats.pairs)],
        ['💔 Одиноких', adminStatValue(stats.solo_love)],
        ['⭐ Покупок за Stars', adminStatValue(stats.stars_payments)],
        ['⭐ Звёзд всего', adminStatValue(stats.stars_total)],
        ['🛠️ Апгрейдов', adminStatValue(stats.upgrade_spins)],
        ['💵 Поставлено в апгрейде', adminStatValue(stats.upgrade_bets)],
        ['💸 Выплачено в апгрейде', adminStatValue(stats.upgrade_paid)],
        ['🚀 Раундов Ракеты', adminStatValue(stats.crash_rounds)],
        ['🏒 Снимков арены', stats.arena_rounds_saved ? 'да' : 'нет'],
    ];
    return rows.map(([label, value]) => `
        <div class="admin-player-row">
            <span class="admin-player-label">${escapeHtml(label)}</span>
            <span class="admin-player-value">${escapeHtml(value)}</span>
        </div>
    `).join('');
}

async function loadAdminBotStats(force) {
    const body = document.getElementById('admin-botstats-body');
    if (!body) return;
    if (adminBotStats && !force) { body.innerHTML = adminBotStatsHtml(adminBotStats); return; }
    body.innerHTML = '<div class="ach-empty">Считаем…</div>';
    try {
        const data = await apiPost('/api/admin/bot_stats', { initData: tg.initData });
        adminBotStats = (data && data.stats) ? data.stats : null;
        body.innerHTML = adminBotStats
            ? adminBotStatsHtml(adminBotStats)
            : '<div class="ach-empty">Статистика недоступна</div>';
    } catch (e) {
        body.innerHTML = `<div class="ach-empty">${escapeHtml(e && e.message ? e.message : 'Статистика недоступна')}</div>`;
    }
}

function toggleAdminBotStats() {
    const panel = document.getElementById('admin-botstats-panel');
    const btn = document.getElementById('admin-botstats-btn');
    if (!panel) return;
    const open = panel.hidden;
    panel.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) loadAdminBotStats(true);
}

// ---------- Настройки игр (рубильники) ----------
let adminGames = [];
let adminGamesBusy = false;

async function loadAdminGames(force) {
    const list = document.getElementById('admin-games-list');
    if (!list) return;
    if (adminGames.length && !force) { renderAdminGames(); return; }
    list.innerHTML = '<div class="ach-empty">Загрузка…</div>';
    try {
        const data = await apiPost('/api/admin/games', { initData: tg.initData });
        adminGames = (data && Array.isArray(data.games)) ? data.games : [];
    } catch (e) {
        adminGames = [];
        list.innerHTML = `<div class="ach-empty">${escapeHtml(e && e.message ? e.message : 'Настройки игр недоступны')}</div>`;
        return;
    }
    renderAdminGames();
}

function renderAdminGames() {
    const list = document.getElementById('admin-games-list');
    if (!list) return;
    if (!adminGames.length) {
        list.innerHTML = '<div class="ach-empty">Список игр пуст</div>';
        return;
    }
    list.innerHTML = adminGames.map(game => {
        const off = Boolean(game.disabled);
        return `
            <div class="admin-game-row">
                <span>
                    <span class="admin-game-title">${escapeHtml(game.title || game.mode)}</span>
                    <span class="admin-game-state${off ? ' is-off' : ''}">${off ? 'выключена для игроков' : 'включена'}</span>
                </span>
                <button class="admin-game-btn${off ? ' is-off' : ''}" type="button"
                        data-mode="${escapeHtml(game.mode)}" data-disabled="${off ? '1' : '0'}"
                        onclick="toggleAdminGame(this)">${off ? 'Включить' : 'Выключить'}</button>
            </div>
        `;
    }).join('');
}

async function toggleAdminGame(button) {
    if (!button || adminGamesBusy) return;
    const mode = button.getAttribute('data-mode') || '';
    const nowOff = button.getAttribute('data-disabled') === '1';
    const wantDisabled = !nowOff;
    const game = adminGames.find(item => item.mode === mode);
    const title = (game && game.title) || mode;
    adminGamesBusy = true;
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Сохраняем…';
    try {
        const data = await apiPost('/api/admin/set_game',
            { initData: tg.initData, mode, disabled: wantDisabled });
        const disabled = Boolean(data && data.disabled);
        adminGames = adminGames.map(item => item.mode === mode
            ? Object.assign({}, item, { disabled }) : item);
        renderAdminGames();
        tg.showAlert(disabled
            ? `🛠️ ${title}: выключено для всех игроков.`
            : `✅ ${title}: снова включено для всех.`);
    } catch (e) {
        tg.showAlert(e && e.message ? e.message : 'Не удалось переключить игру');
        button.disabled = false;
        button.textContent = label;
    } finally {
        adminGamesBusy = false;
    }
}

function toggleAdminGames() {
    const panel = document.getElementById('admin-games-panel');
    const btn = document.getElementById('admin-games-btn');
    if (!panel) return;
    const open = panel.hidden;
    panel.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) loadAdminGames(true);
}


// ============ ПОЛ (задача 106) ============
// Кнопки «Она / Он / Не указывать» из профиля убраны: их не просили для всех.
// Пол бот определяет сам — по имени/нику, а если не понял, пишет «он(а)».
// Значение users.gender по-прежнему читается и учитывается, если оно уже есть
// (старые записи не ломаем), но выставить его из апки больше нечем.
// ============ РЕФЕРАЛЫ В АДМИНКЕ (задача 106) ============
// Заказчик: «сделай в админке статистику по рефералам — топ 10 юзеров: ник,
// сколько пригласил, сколько с них заработал». Все числа приходят с сервера,
// клиент только рисует строки.
let adminRefsLoaded = false;

function toggleAdminReferrals() {
    const panel = document.getElementById('admin-refs-panel');
    const btn = document.getElementById('admin-refs-btn');
    if (!panel) return;
    const open = panel.hidden;
    panel.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) loadAdminReferrals(true);
}

async function loadAdminReferrals(force) {
    if (!isAdmin) return;
    if (adminRefsLoaded && !force) return;
    const list = document.getElementById('admin-refs-list');
    const hint = document.getElementById('admin-refs-hint');
    if (list) list.innerHTML = '<div class="ach-empty">Считаем…</div>';
    try {
        const data = await apiPost('/api/admin/referrals_top', { initData: tg.initData });
        renderAdminReferrals(data);
    } catch (e) {
        if (list) list.innerHTML = `<div class="ach-empty">${escapeHtml(e.message || 'Не удалось получить статистику')}</div>`;
        if (hint) hint.textContent = 'Сервер не ответил — потяни ещё раз.';
    }
}

function renderAdminReferrals(data) {
    const list = document.getElementById('admin-refs-list');
    const hint = document.getElementById('admin-refs-hint');
    if (!list) return;
    adminRefsLoaded = true;
    const rows = (data && Array.isArray(data.rows)) ? data.rows : [];
    if (hint) {
        const total = Number(data && data.referrals_total) || 0;
        hint.textContent = total
            ? `Всего приглашений: ${total} · приглашали: ${Number(data.referrers_total) || 0} чел.`
            : 'Пока никто никого не приглашал.';
    }
    if (!rows.length) {
        list.innerHTML = '<div class="ach-empty">Список пуст</div>';
        return;
    }
    list.innerHTML = rows.map(row => `
        <div class="admin-refs-top-row">
            <span class="admin-refs-place">${Number(row.place) || ''}</span>
            <span class="admin-refs-name">${escapeHtml(row.username || ('id' + row.user_id))}</span>
            <span class="admin-refs-nums">
                <span class="admin-refs-inv">👥 ${Number(row.invited) || 0}</span>
                <span class="admin-refs-earned">${coinAmount(Number(row.earned) || 0)}</span>
            </span>
        </div>
    `).join('');
}

// ============ КД РП: КНОПКА АДМИНА (задача 79) ============
// Заказчик: «сделай кнопку в админ панели в апке чтобы я мог переключать есть
// кд на рп команды все (5 часов) или нету (0 сек)». Состояние живёт на сервере
// (game_settings), поэтому после нажатия его видят и бот, и аппка.
let loveCooldownEnabled = true;
let loveCooldownBusy = false;

function renderLoveCooldownCard(data) {
    const card = document.getElementById('admin-lovecd-card');
    if (!card) return;
    if (!isAdmin) { card.hidden = true; return; }
    card.hidden = false;
    if (data && typeof data.love_cooldown_enabled === 'boolean') {
        loveCooldownEnabled = data.love_cooldown_enabled;
    }
    // Задача 106: кнопку вернули — «Где кнопка???». Тумблер снова рабочий:
    // включён — одно РП-действие в 5 часов на все команды, выключен — без
    // ожидания. Значение одно на бота и апку, кэш сбрасывается сразу.
    const state = document.getElementById('admin-lovecd-state');
    const hint = document.getElementById('admin-lovecd-hint');
    const btn = document.getElementById('admin-lovecd-btn');
    if (state) {
        state.textContent = loveCooldownEnabled ? 'включён · 5 ч' : 'выключен · 0 сек';
        state.classList.toggle('is-on', !loveCooldownEnabled);
    }
    if (hint) {
        hint.textContent = loveCooldownEnabled
            ? 'Одно РП-действие в 5 часов на все команды сразу — в паре и у '
              + 'одиночки, у каждого игрока своё время. Нажми, чтобы отключить.'
            : 'КД выключен: РП-команды работают без ожидания. Нажми, чтобы включить.';
    }
    if (btn) {
        btn.hidden = false;
        btn.disabled = false;
        btn.textContent = loveCooldownEnabled ? 'Выключить КД' : 'Включить КД';
    }
}

async function loadAdminLoveCooldown() {
    if (!isAdmin) return;
    try {
        const data = await apiPost('/api/admin/game_settings', { initData: tg.initData });
        renderLoveCooldownCard(data);
        renderFwheelCooldownCard(data);
    } catch (e) {
        // Не смогли прочитать — карточку не прячем, просто показываем последнее.
        renderLoveCooldownCard(null);
        renderFwheelCooldownCard(null);
    }
}

async function toggleLoveCooldown() {
    if (!isAdmin) { tg.showAlert('КД РП переключает только админ'); return; }
    if (loveCooldownBusy) return;
    loveCooldownBusy = true;
    const btn = document.getElementById('admin-lovecd-btn');
    const want = !loveCooldownEnabled;
    if (btn) { btn.disabled = true; btn.textContent = 'Сохраняем…'; }
    try {
        const data = await apiPost('/api/admin/set_love_cooldown',
            { initData: tg.initData, enabled: want });
        loveCooldownEnabled = Boolean(data && data.love_cooldown_enabled);
        renderLoveCooldownCard(data);
        tg.showAlert(loveCooldownEnabled
            ? '✅ КД включён: одно РП-действие в 5 часов на все команды.'
            : '✅ КД выключен: РП-команды работают без ожидания.');
    } catch (e) {
        tg.showAlert(e.message || 'Не удалось переключить КД');
        renderLoveCooldownCard(null);
    } finally {
        loveCooldownBusy = false;
        if (btn) btn.disabled = false;
    }
}

// ============ КД КОЛЕСА ФОРТУНЫ: КНОПКА АДМИНА (задача 135) ============
let fwheelCooldownEnabled = true;
let fwheelCooldownBusy = false;

function renderFwheelCooldownCard(data) {
    const bearsAdminTab = document.getElementById('shop-subtab-admin-bears');
    if (bearsAdminTab) bearsAdminTab.hidden = !isAdmin;
    const bearsAdminCard = document.getElementById('admin-bears-card');
    if (bearsAdminCard) bearsAdminCard.hidden = !isAdmin;
    const card = document.getElementById('admin-fwheelcd-card');
    if (!card) return;
    if (!isAdmin) { card.hidden = true; return; }
    card.hidden = false;
    if (data && typeof data.fwheel_cooldown_enabled === 'boolean') {
        fwheelCooldownEnabled = data.fwheel_cooldown_enabled;
    }
    const state = document.getElementById('admin-fwheelcd-state');
    const hint = document.getElementById('admin-fwheelcd-hint');
    const btn = document.getElementById('admin-fwheelcd-btn');
    if (state) {
        state.textContent = fwheelCooldownEnabled ? 'включён · 1 раз/день' : 'выключен · без КД';
        state.classList.toggle('is-on', !fwheelCooldownEnabled);
    }
    if (hint) {
        hint.textContent = fwheelCooldownEnabled
            ? '1 бесплатная прокрутка в сутки (сброс в 00:00 МСК). Нажми, чтобы выключить КД и разрешить крутить без лимита.'
            : 'КД выключен: халявную рулетку можно крутить без ограничения. Нажми, чтобы вернуть КД 1 раз/день.';
    }
    if (btn) {
        btn.hidden = false;
        btn.disabled = false;
        btn.textContent = fwheelCooldownEnabled ? 'Выключить КД' : 'Включить КД';
    }
}

async function toggleFwheelCooldown() {
    if (!isAdmin) { tg.showAlert('КД Колеса переключает только админ'); return; }
    if (fwheelCooldownBusy) return;
    fwheelCooldownBusy = true;
    const btn = document.getElementById('admin-fwheelcd-btn');
    const want = !fwheelCooldownEnabled;
    if (btn) { btn.disabled = true; btn.textContent = 'Сохраняем…'; }
    try {
        const data = await apiPost('/api/admin/set_fwheel_cooldown',
            { initData: tg.initData, enabled: want });
        fwheelCooldownEnabled = Boolean(data && data.fwheel_cooldown_enabled);
        renderFwheelCooldownCard(data);
        if (typeof fwheelLoadState === 'function') fwheelLoadState(true);
        tg.showAlert(fwheelCooldownEnabled
            ? '✅ КД на Колесо Фортуны включён: 1 бесплатная прокрутка в сутки.'
            : '✅ КД на Колесо Фортуны выключен: можно крутить без лимита!');
    } catch (e) {
        tg.showAlert((e && e.message) || 'Не удалось переключить КД колеса');
        renderFwheelCooldownCard(null);
    } finally {
        fwheelCooldownBusy = false;
        if (btn) btn.disabled = false;
    }
}


function renderAdminMaintenanceCard(data) {
    const card = document.getElementById('admin-maint-card');
    syncAdminNav();
    // Задача 79/135: рядом с техработами — кнопки КД РП и КД Колеса (только у админа).
    renderLoveCooldownCard(null);
    renderFwheelCooldownCard(null);
    if (!card) return;
    if (!isAdmin) { card.hidden = true; return; }
    card.hidden = false;
    const on = Boolean(data && (data.maintenance_active === true || serverMaintenance));
    const state = document.getElementById('admin-maint-state');
    const hint = document.getElementById('admin-maint-hint');
    const btn = document.getElementById('admin-maint-btn');
    if (state) {
        state.textContent = on ? 'включены' : 'выключены';
        state.classList.toggle('is-on', on);
    }
    if (hint) {
        hint.textContent = on
            ? 'Играют только админы. Игроки видят «Технические работы: скоро вернёмся».'
            : 'Выключены — играют все. Включи, чтобы закрыть игру всем, кроме админов.';
    }
    if (btn) {
        btn.textContent = on ? 'Выключить техработы' : 'Включить техработы';
        btn.classList.toggle('is-on', on);
    }
}

async function toggleMaintenance() {
    if (maintToggleBusy) return;
    maintToggleBusy = true;
    const card = document.getElementById('admin-maint-card');
    const btn = document.getElementById('admin-maint-btn');
    const enabled = Boolean(card && card.querySelector('#admin-maint-state')
        && document.getElementById('admin-maint-state').textContent !== 'включены');
    if (btn) { btn.disabled = true; btn.textContent = 'Сохраняем…'; }
    try {
        const data = await apiPost('/api/admin/set_maintenance',
            { initData: tg.initData, enabled });
        serverMaintenance = Boolean(data && data.maintenance);
        canPlay = true;
        if (!serverMaintenance) hideMaintenance();
        renderAdminMaintenanceCard({ maintenance_active: serverMaintenance });
        tg.showAlert(serverMaintenance
            ? '🛠️ Техработы включены. Игроки увидят экран «Технические работы».'
            : '✅ Техработы выключены — игра снова открыта всем.');
    } catch (e) {
        tg.showAlert(e.message || 'Не удалось переключить техработы');
        renderAdminMaintenanceCard({ maintenance_active: serverMaintenance });
    } finally {
        maintToggleBusy = false;
        if (btn) btn.disabled = false;
    }
}

async function loadUserData(options) {
    const attempts = (options && options.attempts) || 3;
    const retryDelay = (options && options.retryDelay) || 900;
    if (profileLoadPromise) return profileLoadPromise;

    profileLoadPromise = (async () => {
        let lastError = 'Не удалось загрузить профиль';
        let banned = false;

        // Одна серия запросов к текущему API_URL.
        const tryLoadProfile = async () => {
            for (let attempt = 1; attempt <= attempts; attempt++) {
                try {
                    const response = await fetch(`${API_URL}/api/user`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ initData: tg.initData })
                    });
                    const data = await response.json().catch(() => ({}));
                    if (response.status === 403) {
                        // Задача 67: сервер больше никого не закрывает по
                        // доступу, поэтому 403 означает БАН. Но если старая
                        // сборка всё же прислала «maintenance», не пугаем
                        // игрока баном — показываем «нет связи» и пробуем снова.
                        const text = String((data && data.detail) || '').toLowerCase();
                        const bannedText = text.includes('забан') || text.includes('запрет');
                        if (data && (data.maintenance === true || data.can_play === false)
                                && !bannedText) {
                            return 'maintenance';
                        }
                        banned = true;
                        tg.showAlert(data.detail || "Вы забанены");
                        try { tg.close(); } catch (e) {}
                        return 'banned';
                    }
                    if (response.ok && data && data.coins !== undefined) {
                        applyProfile(data);
                        apiUrlVerified = true;      // адрес API точно рабочий
                        return 'ok';
                    }
                    lastError = data.detail
                        ? `${data.detail} (код ${response.status})`
                        : `Сервер ответил ошибкой ${response.status}`;
                } catch (e) {
                    lastError = 'Нет связи с сервером';
                }
                if (attempt < attempts) await new Promise(r => setTimeout(r, retryDelay * attempt));
            }
            return 'failed';
        };

        let result = await tryLoadProfile();
        if (result === 'banned') return false;
        // Задача 67: «maintenance» от старой сборки — это не тупик, а повод
        // попробовать ещё раз (сервер мог не ответить). Возвращаем false.
        if (result === 'maintenance') return false;
        if (result === 'ok') return true;

        // Не получилось — возможно, в коде устаревший домен сервиса (Render на
        // несуществующем имени отвечает 404 «Not Found»). Ищем живой /api/health
        // и повторяем загрузку уже по правильному адресу.
        if (await recoverApiUrl()) {
            result = await tryLoadProfile();
            if (result === 'banned') return false;
            if (result === 'maintenance') return false;
            if (result === 'ok') return true;
        }

        profileFailure = lastError;
        balanceKnown = userDataLoaded;
        updateUI();
        const reason = await diagnoseProfile();
        // Задача 94: если сервер прямо сказал «техработы», не пишем игроку
        // «Баланс не загрузился» — показываем экран техработ с честным текстом.
        const why = await probeMaintenanceReason();
        if (why && why.maintenance) {
            canPlay = false;
            showMaintenance({ maintenance: true, message: why.message });
            scheduleProfileRetry(8000);
            return false;
        }
        const hint = reason && reason !== '' ? ` — ${reason}` : '';
        setSyncBanner(`Баланс не загрузился: ${lastError}${hint}`);
        scheduleProfileRetry();
        return false;
    })();

    try {
        return await profileLoadPromise;
    } finally {
        profileLoadPromise = null;
    }
}

// Ручная синхронизация: кнопка «Повторить» в баннере и тап по балансу.
async function refreshProfile() {
    if (profileRetryTimer) { clearTimeout(profileRetryTimer); profileRetryTimer = null; }
    profileRetryCount = 0;
    setSyncBanner('Обновляем баланс…');
    // Ручное «Повторить» — удобный момент перепроверить сам адрес сервиса.
    if (!apiUrlVerified) await recoverApiUrl();
    const ok = await loadUserData({ attempts: 2, retryDelay: 700 });
    if (!ok) setSyncBanner(profileFailure || 'Баланс не загрузился');
    return ok;
}

function showWin(text) { const popup = document.getElementById('win-popup'); if (!popup) return; popup.querySelector('.win-text').innerHTML = text; popup.classList.add('show'); setTimeout(() => popup.classList.remove('show'), 1500); }

function checkChestCooldown() {
    const now = Math.floor(Date.now() / 1000); const diff = now - lastChestTime; const btn = document.getElementById('normal-chest-btn');
    if (diff < 18000) { btn.disabled = true; btn.innerText = `КД: ${Math.floor((18000 - diff) / 3600)}ч ${Math.floor(((18000 - diff) % 3600) / 60)}м`; setTimeout(checkChestCooldown, 60000); }
    else { btn.disabled = false; btn.innerText = 'Открыть'; }
}

// ================= НАВИГАЦИЯ =================
const NAV_TAB_ORDER = ['play', 'top', 'chests', 'shop', 'pocket', 'profile'];
let currentNavTab = 'play';

function switchTab(tabId, element) {
    const popup = document.getElementById('win-popup'); if (popup) popup.classList.remove('show');
    const prevIdx = NAV_TAB_ORDER.indexOf(currentNavTab);
    const nextIdx = NAV_TAB_ORDER.indexOf(tabId);
    const slideDir = (prevIdx >= 0 && nextIdx >= 0 && prevIdx !== nextIdx)
        ? (nextIdx > prevIdx ? 'slide-from-right' : 'slide-from-left')
        : '';
    currentNavTab = tabId;

    document.querySelectorAll('.tab').forEach(tab => {
        tab.classList.remove('active', 'slide-from-right', 'slide-from-left');
    });
    const nextTab = document.getElementById('tab-' + tabId);
    if (nextTab) {
        if (slideDir) {
            void nextTab.offsetWidth;
            nextTab.classList.add(slideDir);
        }
        nextTab.classList.add('active');
    }
    // Задача 100: на вкладке «Топ» фиксированные украшения (ёлка, подарки,
    // снежный вал) ложились ПОВЕРХ таблицы и закрывали цифры призов —
    // «обрезается кол-во коинов». На этой вкладке их прячем (CSS html.ny
    // body.ny-top), на остальных всё остаётся как было.
    if (document.body) document.body.classList.toggle('ny-top', tabId === 'top');
    document.querySelectorAll('.nav-item').forEach(nav => nav.classList.remove('active', 'is-bouncing'));
    // Задача 78: у админки пункта в меню больше нет, а программные переходы
    // (открытие админки, «← Назад») приходят без element — ищем пункт по data-tab,
    // чтобы подсветка не оставалась на прошлой вкладке.
    if (!element) element = document.querySelector(`.nav-item[data-tab="${tabId}"]`);
    if (element) {
        element.classList.add('active');
        void element.offsetWidth;
        element.classList.add('is-bouncing');
        setTimeout(() => element.classList.remove('is-bouncing'), 380);
    }
    if (tg && tg.HapticFeedback && typeof tg.HapticFeedback.selectionChanged === 'function') {
        try { tg.HapticFeedback.selectionChanged(); } catch (e) {}
    }
    // Задача 75: вкладка админа. Игрок до неё не дойдёт: пункт меню скрыт, а
    // прямой вызов из консоли возвращает на «Играть».
    if (tabId === 'admin') {
        if (!isAdmin) { switchTab('play'); return; }
        // Задача 78: нижнего меню с «Админ» больше нет — активного пункта у
        // вкладки нет, подсвечивать нечего (element === null).
        renderAdminMaintenanceCard({ maintenance_active: serverMaintenance });
        // Задача 79: состояние КД РП читаем с сервера (его же читает бот).
        loadAdminLoveCooldown();
        // Задача 106: топ рефералов обновляем при каждом входе в панель.
        adminRefsLoaded = false;
        const refsPanel = document.getElementById('admin-refs-panel');
        if (refsPanel) refsPanel.hidden = true;
        const refsBtn = document.getElementById('admin-refs-btn');
        if (refsBtn) refsBtn.setAttribute('aria-expanded', 'false');
        loadAdminReferrals(true);
        // Задача 89: какое оформление включено сейчас (кнопка в этой панели).
        loadAdminTheme();
        adminPlayers = [];
        adminBotStats = null;
        adminGames = [];
        renderAdminPlayers();
        // Задача 87: плашки статистики бота и настроек игр открываются кнопками —
        // при новом входе в панель прячем их, чтобы не тянуть лишние запросы.
        const botPanel = document.getElementById('admin-botstats-panel');
        if (botPanel) botPanel.hidden = true;
        const botBtn = document.getElementById('admin-botstats-btn');
        if (botBtn) botBtn.setAttribute('aria-expanded', 'false');
        const gamesPanel = document.getElementById('admin-games-panel');
        if (gamesPanel) gamesPanel.hidden = true;
        const gamesBtn = document.getElementById('admin-games-btn');
        if (gamesBtn) gamesBtn.setAttribute('aria-expanded', 'false');
        const searchBox = document.getElementById('admin-search-results');
        if (searchBox) { searchBox.hidden = true; searchBox.innerHTML = ''; }
        const playerCard = document.getElementById('admin-player-card');
        if (playerCard) { playerCard.hidden = true; playerCard.innerHTML = ''; }
        // Задача 90: в админке снежинки не ловятся — убираем уже летящие сразу,
        // не дожидаясь следующего тика таймера.
        if (typeof clearCatchFlakes === 'function') clearCatchFlakes();
        return;
    }
    if (tabId === 'top') {
        if (typeof syncLeaderboardSoonState === 'function' && syncLeaderboardSoonState()) {
            // Завершившийся лидерборд скрыт, показываем «Новый лидерборд совсем скоро».
        } else {
            loadNewYearBoard();
            startBoardAutoRefresh();
            loadGlobalTop();
        }
    }
    if (tabId === 'chests') {
        // Задача 128: при входе на вкладку всегда показываем СПИСОК кейсов,
        // а не последний открытый экран.
        if (typeof closeCaseView === 'function') closeCaseView();
    } else if (typeof closeCaseView === 'function') {
        // Ушли на другую вкладку — внутренний экран кейса сбрасываем.
        closeCaseView();
    }
    if (tabId === 'shop') {
        // Задача 43: витрина рисуется мгновенно (кэш), обновление — фоном.
        // Раньше каждый вход на вкладку показывал «Загрузка магазина…».
        const admTab = document.getElementById('shop-subtab-admin-bears');
        if (admTab) admTab.hidden = !isAdmin;
        renderShop();
        loadShopItems();
        loadBearMarket();
    }
    if (tabId === 'pocket') {
        // Задача 72: карман рисуем из уже полученных данных и обновляем фоном.
        renderPocket();
        loadLoveState();
        if (!userDataLoaded) refreshProfile();
    }
    if (tabId === 'profile') {
        // Карточки профиля рисуем ДО сети, чтобы вкладка не «думала»:
        // пассивка уже известна, рефералы подтянутся фоном.
        renderPassiveCard();
        renderReferralStats();
        loadReferralStats(); loadLoveState();
        loadProfileStats(true);
        // «Сколько накопил» должно быть актуальным на момент открытия профиля:
        // пересчитываем карточку и подтягиваем серверное число (без начисления).
        renderPassiveCard();
        refreshPassivePending();
    }
}

// ================= ЗАКРЫТЫЕ ИГРЫ (задача 87) =================
// Админ может выключить одну игру (или несколько) на время фикса бага.
// Закрытая игра помечается на карточке и не открывается; ставка всё равно
// проверится на сервере (там же рубильник), это только для понятности.
const GAME_MODE_TITLES = {
    fwheel: 'Колесо Фортуны', mines: 'Мины', crash: 'Ракета', arena_normal: 'Арена',
    arena_team: 'Арена', upgrade: 'Апгрейд', chests: 'Кейсы',
    shop: 'Магазин', love: 'Love', road: 'Перейди дорогу',
};

function gameModesFor(game) {
    if (game === 'hockey') return ['arena_normal', 'arena_team'];
    return [String(game || '')];
}

function gameClosed(game) {
    const modes = gameModesFor(game);
    return modes.some(mode => closedGames.indexOf(mode) >= 0);
}

function closedGameTitle(game) {
    const modes = gameModesFor(game);
    const mode = modes.find(item => closedGames.indexOf(item) >= 0) || modes[0];
    return GAME_MODE_TITLES[mode] || 'Игра';
}

function closedGameMessage(game) {
    return `🛠️ ${closedGameTitle(game)}: временно выключено. Скоро вернём — загляни позже.`;
}

// Помечаем карточки игр: закрытая — приглушённая и с плашкой «выключено».
function renderClosedGames() {
    ['mines', 'crash', 'hockey'].forEach(game => {
        const card = document.querySelector(`.game-row[onclick="openGame('${game}')"]`);
        if (!card) return;
        const off = gameClosed(game);
        card.classList.toggle('game-closed', off);
        let badge = card.querySelector('.game-closed-badge');
        if (off && !badge) {
            badge = document.createElement('span');
            badge.className = 'game-closed-badge';
            badge.textContent = '🛠️ выключено';
            card.appendChild(badge);
        } else if (!off && badge) {
            badge.remove();
        }
    });
    const upgradeCard = document.getElementById('game-card-upgrade');
    if (upgradeCard) {
        const off = gameClosed('upgrade');
        upgradeCard.classList.toggle('game-closed', off);
        let badge = upgradeCard.querySelector('.game-closed-badge');
        if (off && !badge) {
            badge = document.createElement('span');
            badge.className = 'game-closed-badge';
            badge.textContent = '🛠️ выключено';
            upgradeCard.appendChild(badge);
        } else if (!off && badge) {
            badge.remove();
        }
    }
}

function openGame(game) {
    // Техработы: игры не открываются, даже если экран кто-то «дожал» вручную.
    // Задача 67: игры открываются всем, canPlay здесь всегда true.
    // Задача 87: выключенная админом игра тоже не открывается.
    if (gameClosed(game)) return tg.showAlert(closedGameMessage(game));
    document.querySelectorAll('.winner-modal, .chest-win-modal').forEach(m => m.classList.remove('active'));
    document.getElementById('main-header').style.display = 'none';
    // Баннер подписки в игре не нужен: место занимает поле игры.
    const subBanner = document.getElementById('sub-banner');
    if (subBanner) subBanner.style.display = 'none';
    document.getElementById('main-nav').style.display = 'none';
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    // Экран может отсутствовать, если index.html и app.js разъехались по кэшу —
    // тогда не роняем всё приложение, а тихо игнорируем клик.
    const screen = document.getElementById('screen-' + game);
    if (!screen) { console.warn('Нет экрана для игры:', game); return; }
    screen.classList.add('active');
    if (game === 'hockey') {
        // Сразу показываем нужное поле: до первого ответа сервера режим берём
        // из последнего известного состояния, а не мигаем кругом.
        updateArenaView(arenaState.mode);
        startHockeyPolling();
    }
    if (game === 'crash') { lastCrashStatus = null; startCrashPolling(); }
    // Задача 60: вошли в Апгрейд — проверяем, что блокировка баланса от прошлого
    // раунда не осталась. Иначе первый же фоновый /api/user обрежет баланс.
    if (game === 'upgrade' && !upgradeBalanceLockLive()) clearUpgradeBalanceLock();
}

function closeGame() {
    stopHockeyPolling(); stopCrashPolling();
    if (document.body) document.body.classList.remove('road-open');
    // Задача 60: вышли из экрана — незавершённый раунд больше не «идёт».
    // Сторож и так снимет upgradeBusy, но блокировка баланса не должна ждать:
    // иначе баланс на главной оставался обрезанным.
    if (!upgradeFetchPending) clearUpgradeBalanceLock();
    document.querySelectorAll('.winner-modal, .chest-win-modal').forEach(m => m.classList.remove('active'));
    document.querySelectorAll('.game-screen').forEach(s => s.classList.remove('active'));
    document.getElementById('main-header').style.display = 'flex';
    const subBanner = document.getElementById('sub-banner');
    if (subBanner) subBanner.style.display = '';
    document.getElementById('main-nav').style.display = '';
    switchTab('play', document.querySelectorAll('.nav-item')[0]);
}

function getMaxBetForGame(game) {
    const hardCap = game === 'hockey' ? 10000 : (isAdmin ? 100000 : 10000);
    if (balanceKnown) {
        const avail = Math.max(0, Math.floor(Number(balance) || 0));
        return Math.min(avail, hardCap);
    }
    return hardCap;
}

function addBet(game, amount) {
    const input = document.getElementById(game + '-bet');
    if (!input) return;
    // Задача 58: пустое поле — это 0, а НЕ минимум. Раньше «+10» на пустом поле
    // молча превращало ставку в 100 (минимум арены): игрок вводил 10, нажимал
    // плюс и видел, что «оно ставит 100». Теперь кнопка честно прибавляет к тому,
    // что видно, а минимум проверяется только при отправке и подсвечивается.
    const value = parseInt(input.value);
    let current = Number.isFinite(value) ? value : 0;
    current += amount;
    const max = getMaxBetForGame(game);
    if (current > max) current = max;
    if (current < 0) current = 0;
    input.value = current;
    markArenaBetTooLow(game, current);
}
function setMaxBet(game) {
    const input = document.getElementById(game + '-bet');
    if (!input) return;
    const max = getMaxBetForGame(game);
    input.value = max;
    markArenaBetTooLow(game, max);
    try { playSound('click'); } catch (e) {}
}
function getBet(game) {
    const input = document.getElementById(game + '-bet');
    if (!input) return 0;
    const value = parseInt(input.value);
    let val = Number.isFinite(value) ? value : 0;
    const max = game === 'hockey' ? 10000 : 100000;
    if (val > max) val = max;
    if (val < 0) val = 0;
    return val;
}

// Задача 58: подсветка «ставка меньше минимума» — без молчаливой подстановки.
function markArenaBetTooLow(game, value) {
    const input = document.getElementById(game + '-bet');
    if (!input) return;
    const floor = game === 'hockey' ? ARENA_MIN_BET_CLIENT : 1;
    const tooLow = Number(value) > 0 && Number(value) < floor;
    input.classList.toggle('bet-too-low', tooLow);
    const hint = document.getElementById(game + '-bet-hint');
    if (hint) {
        hint.textContent = tooLow ? `Минимум ${floor}` : '';
        hint.classList.toggle('active', tooLow);
    }
}

// ================= ЛИДЕРБОРД =================
// Вкладка «Топ» — это только список: место | имя | баланс (💎).
// Никаких таймеров сезона, призовых мест и кнопок «?».
const CHANNEL_URL = 'https://t.me/Auragameplay_Channel';

// Кнопка подписки в шапке. Внутри Telegram — нативное открытие ссылки,
// снаружи (браузер/тест) — обычный переход по href.
//
// Задача 35: бонус выдаётся НЕ по тапу на плашку, а кнопкой в личке бота.
// Тап по плашке открывает канал и просит сервер прислать в ЛС сообщение с
// кнопкой «Проверить подписку». Бот проверяет подписку и начисляет 200 коинов,
// после чего плашка задания исчезает из аппки навсегда.
function openChannel(event) {
    try {
        if (tg && typeof tg.openTelegramLink === 'function') {
            if (event) event.preventDefault();
            tg.openTelegramLink(CHANNEL_URL);
        }
    } catch (e) { console.error('openTelegramLink недоступен', e); }
    requestChannelTask();
    return true;
}

// Плашка задания исчезает безвозвратно: бонус получен либо бот прислал задание.
function hideChannelTask() {
    const banner = document.getElementById('sub-banner');
    if (banner) { banner.hidden = true; banner.style.display = 'none'; }
    stopChannelTaskWatch();
}

// Задание уходит в личку бота вместе с кнопкой «Проверить подписку».
async function requestChannelTask() {
    if (!tg.initData) {
        if (tg && tg.showAlert) tg.showAlert('Откройте приложение через Telegram — иначе бот не сможет написать вам в личку.');
        return null;
    }
    const reward = document.getElementById('sub-banner-reward');
    try {
        const data = await apiPost('/api/channel_task', {}, { fallback: 'Не удалось отправить задание в бота' });
        if (data && data.claimed) { hideChannelTask(); return data; }
        if (reward) {
            reward.textContent = data && data.dm_sent
                ? '✅ Задание в личке бота — нажми «Проверить»'
                : `🎁 Награда за подписку: ${(data && data.bonus) || 200} коинов`;
        }
        if (data && data.dm_sent) {
            tg.showAlert('📩 Задание отправлено в личку бота.\n\nПодпишись на канал и нажми там кнопку «Проверить подписку» — бонус придёт сразу, а задание исчезнет из приложения.');
            startChannelTaskWatch();
        } else if (tg && tg.showAlert) {
            tg.showAlert((data && data.detail) || 'Бот не смог написать в личку. Открой бота и нажми «Старт».');
        }
        return data;
    } catch (e) {
        if (tg && tg.showAlert) tg.showAlert(e.message || 'Не удалось отправить задание в бота');
        return null;
    }
}

// Пока аппка открыта — раз в 10 секунд спрашиваем статус: игрок мог уже нажать
// «Проверить» в боте, и плашка задания должна пропасть сама.
let channelTaskTimer = null;
function stopChannelTaskWatch() {
    if (channelTaskTimer) { clearInterval(channelTaskTimer); channelTaskTimer = null; }
}
function startChannelTaskWatch() {
    stopChannelTaskWatch();
    let ticks = 0;
    channelTaskTimer = setInterval(() => {
        ticks += 1;
        if (ticks > 30) return stopChannelTaskWatch();   // 5 минут — хватит
        refreshChannelTask();
    }, 10000);
}

async function refreshChannelTask() {
    if (!tg.initData) return null;
    try {
        const data = await apiPost('/api/channel_status', {}, { fallback: 'Статус задания недоступен' });
        if (data && data.claimed) hideChannelTask();
        return data;
    } catch (e) { return null; }
}

// Тихая проверка при входе: если бонус уже получен — задание не показываем.
async function checkSubscription() {
    return refreshChannelTask();
}

/* ==================== ЗАДАЧА 93: НОВОГОДНИЙ ЛИДЕРБОРД ====================
   Заказчик: «лидерборд — таблица по заработку, как у остальных, но только на
   этот раз» + скрин макета. Правила дословно ушли в модалку «?» (index.html),
   здесь — данные и отрисовка.
   ВАЖНО: считает сервер (/api/newyear_board), клиент ничего не начисляет; если
   таблица недоступна — показываем «Не удалось загрузить», а топ по балансу
   (classic) продолжает работать.
============================================================================ */
const BOARD_API = `${API_URL}`;
let boardTimerTick = null;
let boardData = null;
let boardBusy = false;
let boardSignature = '';       // «отпечаток» строк: чтобы не перерисовывать зря

function boardDeadlineParts(seconds) {
    const left = Math.max(0, Math.floor(Number(seconds) || 0));
    return {
        d: Math.floor(left / 86400),
        h: Math.floor((left % 86400) / 3600),
        m: Math.floor((left % 3600) / 60),
        s: left % 60,
    };
}

function boardDeadlineLeftText(seconds) {
    const p = boardDeadlineParts(seconds);
    return `${p.d}д ${String(p.h).padStart(2, '0')}ч ${String(p.m).padStart(2, '0')}м ${String(p.s).padStart(2, '0')}с`;
}

// Таймер как на референсе: дни белым-золотым, часы/секунды — ледяным голубым.
// Разметка та же строка, поэтому textContent остаётся «24д 07ч 32м 14с».
function boardDeadlineLeftHtml(seconds) {
    const p = boardDeadlineParts(seconds);
    const pad = (n) => String(n).padStart(2, '0');
    return `<span class="ny-t-d">${p.d}д</span> `
        + `<span class="ny-t-h">${pad(p.h)}ч</span> `
        + `<span class="ny-t-m">${pad(p.m)}м</span> `
        + `<span class="ny-t-s">${pad(p.s)}с</span>`;
}

// Задача 101: заказчик попросил называть валюту словами — не «KOI», а
// «коины». Склоняем по-русски: 1 коин, 2 коина, 5 коинов (и 11 коинов тоже).
// Сама монета/иконка не менялась — только текст.
function coinWord(value) {
    const n = Math.abs(Math.floor(Number(value) || 0)) % 100;
    const last = n % 10;
    if (n >= 11 && n <= 14) return 'коинов';
    if (last === 1) return 'коин';
    if (last >= 2 && last <= 4) return 'коина';
    return 'коинов';
}

// «100 000 коинов» одним куском — чтобы не собирать строку в каждом месте.
function coinLabel(value) {
    const n = _safeCoinNumber(value);
    return `${formatCoins(n)} ${coinWord(n)}`;
}

// Задача 102: заказчик — «приз слишком растянутый, сожми и замени слово
// «коинов» самой монетой». Поэтому приз — число + картинка монеты, без слова.
function boardPrizeText(prize) {
    return prize > 0 ? formatCoins(prize) : 'Без приза';
}

// Маленький круглый аватар игрока слева от ника.
// Задача 103: у части игроков Telegram не отдаёт ссылку на фото, и в списке
// были буквы вперемешку с фотографиями. Теперь сервер на таких отдаёт свою
// ссылку /api/avatar/{id} (фото достаёт бот), а если и там пусто — кружок с
// буквой остаётся запасным вариантом (onerror).
function boardAvatarSrc(url) {
    const value = String(url === undefined || url === null ? '' : url).trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    if (value.charAt(0) === '/') {
        const base = String(API_URL || '').replace(/\/+$/, '');
        return base + value;
    }
    return value;
}

function boardAvatarLetter(player) {
    const name = String((player && player.username) || 'Игрок').trim();
    return (name.charAt(0) || '?').toUpperCase();
}

function boardAvatarHtml(player) {
    const url = boardAvatarSrc(player && player.avatar);
    const letter = escapeHtml(boardAvatarLetter(player));
    if (!url) {
        return `<span class="ny-board-ava is-empty" aria-hidden="true">${letter}</span>`;
    }
    return `<img class="ny-board-ava" src="${escapeHtml(url)}" alt="" ` +
           `loading="lazy" referrerpolicy="no-referrer" data-letter="${letter}" ` +
           `onerror="boardAvatarFailed(this)">`;
}

// Фото не загрузилось (нет аватарки/нет сети) — аккуратно меняем на букву,
// чтобы в строке не оставался битый значок.
function boardAvatarFailed(img) {
    if (!img || !img.parentNode) return;
    const letter = (img.dataset && img.dataset.letter) || '?';
    const span = document.createElement('span');
    span.className = 'ny-board-ava is-empty';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = letter;
    img.parentNode.replaceChild(span, img);
}

function boardRowHtml(p) {
    const place = _safeCoinNumber(p.place);
    const mine = Boolean(p && p.is_me);
    const earnedCoins = _safeCoinNumber(p.earned);
    const earned = `${formatCoins(earnedCoins)} ${coinWord(earnedCoins)}`;
    const prize = _safeCoinNumber(p.prize);
    const prizeWanted = prize > 0 && !(p && p.pinned);
    // Призовые места (1..20) подсвечены золотом: «первое место жёлтым, так же
    // остальные 20 мест которые призовые» — просьба заказчика.
    const cls = 'ny-board-row'
        + (place > 0 && place <= 3 ? ` top-${place}` : '')
        + (prizeWanted ? ' prize' : '')
        + (mine ? ' is-me' : '');
    const placeHtml = place > 0
        ? `${place === 1 ? '<span class="ny-board-crown">👑</span>' : ''}${place}`
        : '<span class="ny-board-you">Ты</span>';
    // Призовые места (1..20) показывают приз с монетой, места ниже — прочерк «—».
    const prizeHtml = prizeWanted
        ? `<span class="ny-board-gift">🎁</span>${boardPrizeText(prize)}` +
          `<img class="coin-img" src="coin.png" alt="коин">`
        : '—';
    return `
        <div class="${cls}">
            <span class="ny-board-place">${placeHtml}</span>
            <span class="ny-board-player">
                <span class="ny-board-name-row">
                    ${boardAvatarHtml(p)}
                    <span class="ny-board-name">${escapeHtml(shortName(p.username || 'Игрок'))}</span>
                </span>
                <span class="ny-board-earned">заработано: <b>${earned}</b></span>
            </span>
            <span class="ny-board-prize${prizeWanted ? '' : ' no-prize'}">${prizeHtml}</span>
        </div>`;
}

// Тот же безопасный парсер числа, что и для баланса (строки/snake_case из SQL).
function _safeCoinNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
}

function renderNewYearBoard(data) {
    const box = document.getElementById('ny-board');
    const list = document.getElementById('ny-board-list');
    const timer = document.getElementById('ny-board-timer');
    const sub = document.getElementById('ny-board-sub');
    const classic = document.getElementById('classic-top');
    if (!box || !list) return;
    const ny = (typeof currentTheme === 'function') ? currentTheme() === THEME_NEWYEAR : false;
    box.hidden = !ny;
    if (classic) classic.hidden = ny;
    if (!ny) return;
    if (!data || !data.ok) {
        list.innerHTML = '<p class="lb-empty">Не удалось загрузить лидерборд</p>';
        return;
    }
    boardData = data;
    // Подписи «до финиша · …» больше нет (просьба заказчика), но таймер тикает.
    if (sub) sub.hidden = true;
    startBoardTimer(Number(data.seconds_left) || 0);
    renderBoardPaid(data);
    const rows = (Array.isArray(data.players) ? data.players : []).slice();
    // Свою строку показываем только для обычных игроков (админы в лидерборде не участвуют).
    const me = (data.me && !data.me.hidden) ? data.me : null;
    const mineVisible = me ? rows.some(p => Number(p.user_id) === Number(me.user_id)) : false;
    if (me && !mineVisible) rows.push(Object.assign({}, me, { place: 0, pinned: true }));
    const dbBroken = data.db && data.db.ok === false;
    if (!rows.length) {
        // Не «будь первым», а честная причина: пустая таблица из-за базы.
        list.innerHTML = dbBroken
            ? '<p class="lb-empty">Лидерборд временно недоступен — результаты не сохраняются</p>'
            : '<p class="lb-empty">Пока никто не заработал — будь первым</p>';
        return;
    }
    list.innerHTML = rows.map(boardRowHtml).join('');
}

// Задача 102: после финиша призы начисляет сам сервис. Экран честно говорит,
// на каком он этапе: «начисляем» → «призы начислены, смотри личку».
function renderBoardPaid(data) {
    const box = document.getElementById('ny-board-paid');
    if (!box) return;
    const payouts = (data && data.payouts) || {};
    const paidCount = _safeCoinNumber(payouts.paid_count);
    if (!data || !data.finished) { box.hidden = true; return; }
    box.hidden = false;
    if (paidCount > 0) {
        const total = _safeCoinNumber(payouts.paid_total);
        box.innerHTML = `<b>🏆 Призы начислены</b> · мест: ${paidCount}`
            + (total > 0 ? ` · ${coinLabel(total)}` : '')
            + '<span class="ny-board-paid-hint">Итоги пришли в личные сообщения от бота</span>';
    } else {
        box.innerHTML = '<b>⏳ Финиш прошёл</b> — начисляем призы, это займёт минуту';
    }
}

// Таймер лидерборда: тикает КАЖДУЮ секунду с первого показа и не ждёт
// перерисовки списка. Заказчик: «таймер пусть начинает тикать уже».
// Считаем от данных сервера (seconds_left), а не от Date на телефоне: у игрока
// часы могут врать, а финиш должен быть одним для всех.
function startBoardTimer(secondsLeft) {
    if (boardTimerTick) { clearInterval(boardTimerTick); boardTimerTick = null; }
    let left = Math.max(0, Math.floor(Number(secondsLeft) || 0));
    const paint = () => {
        const el = document.getElementById('ny-board-timer');
        if (!el) return false;
        el.innerHTML = boardDeadlineLeftHtml(left);
        return true;
    };
    paint();
    boardTimerTick = setInterval(() => {
        left = Math.max(0, left - 1);
        if (!paint()) { clearInterval(boardTimerTick); boardTimerTick = null; return; }
        if (left <= 0) {
            clearInterval(boardTimerTick); boardTimerTick = null;
            // Финиш: перечитываем таблицу (сервер уже отдаёт finished).
            loadNewYearBoard();
        }
    }, 1000);
}

// Завершившийся лидерборд скрыт до запуска нового сезона.
const LEADERBOARD_SOON = true;

function syncLeaderboardSoonState() {
    const soon = document.getElementById('leaderboard-soon');
    const box = document.getElementById('ny-board');
    const classic = document.getElementById('classic-top');
    if (LEADERBOARD_SOON) {
        if (soon) soon.hidden = false;
        if (box) box.hidden = true;
        if (classic) classic.hidden = true;
        return true;
    }
    if (soon) soon.hidden = true;
    return false;
}

async function loadNewYearBoard() {
    if (syncLeaderboardSoonState()) return;
    const box = document.getElementById('ny-board');
    if (!box) return;
    const ny = (typeof currentTheme === 'function') ? currentTheme() === THEME_NEWYEAR : false;
    box.hidden = !ny;
    const classic = document.getElementById('classic-top');
    if (classic) classic.hidden = ny;
    if (!ny || boardBusy) return;
    boardBusy = true;
    try {
        const init = (tg && tg.initData) ? `&init=${encodeURIComponent(tg.initData)}` : '';
        const res = await fetch(`${BOARD_API}/api/newyear_board?limit=500${init}`);
        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload) throw new Error((payload && payload.detail) || 'Лидерборд недоступен');
        const signature = JSON.stringify([
            (payload.players || []).map(p => [p.place, p.user_id, p.earned]),
            payload.me ? [payload.me.place, payload.me.earned, payload.me.hidden ? 1 : 0] : null,
        ]);
        if (boardData && signature === boardSignature) {
            // Ничего не изменилось — только обновляем оставшееся время
            // (иначе список мигал бы каждые 15 секунд).
            startBoardTimer(Number(payload.seconds_left) || 0);
            return;
        }
        boardSignature = signature;
        renderNewYearBoard(payload);
    } catch (e) {
        renderNewYearBoard({ ok: false });
        // Таблица недоступна — не оставляем экран мёртвым: пробуем снова.
        setTimeout(() => { if (currentTheme() === THEME_NEWYEAR) loadNewYearBoard(); }, 15000);
    } finally {
        boardBusy = false;
    }
}

// «Обновляется в реальном времени»: пока открыта вкладка «Топ» и включён
// новогодний режим — перечитываем таблицу раз в 15 секунд (без мигания:
// список перерисовывается только когда данные реально изменились).
let boardRefreshTick = null;
const BOARD_REFRESH_MS = 15000;

function startBoardAutoRefresh() {
    if (boardRefreshTick) clearInterval(boardRefreshTick);
    if (LEADERBOARD_SOON) return;
    boardRefreshTick = setInterval(() => {
        if (currentTheme() !== THEME_NEWYEAR) return;
        const tab = document.getElementById('tab-top');
        if (!tab || !tab.classList.contains('active')) return;
        loadNewYearBoard();
    }, BOARD_REFRESH_MS);
}

function toggleBoardHelp() {
    const panel = document.getElementById('ny-board-help-panel');
    const btn = document.getElementById('ny-board-help');
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (btn) btn.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
}

async function loadGlobalTop() {
    const list = document.getElementById('global-top-list');
    if (!list) return;
    list.innerHTML = '<p class="lb-empty">Загрузка…</p>';
    try {
        const res = await fetch(`${API_URL}/api/global_top`);
        const payload = await res.json().catch(() => null);
        if (!res.ok) throw new Error((payload && payload.detail) || 'Топ недоступен');
        // Сервер отдаёт массив; ответ-ошибка ({detail}) не должен попадать в forEach.
        const users = Array.isArray(payload) ? payload : (Array.isArray(payload && payload.top) ? payload.top : []);
        if (users.length === 0) {
            list.innerHTML = '<p class="lb-empty">Топ пока пуст</p>';
            return;
        }
        list.innerHTML = users.map((u, i) => {
            const place = i + 1;
            const cls = place <= 3 ? `lb-item top-${place}` : 'lb-item';
            return `
                <div class="${cls}">
                    <span class="lb-place">${place}</span>
                    ${nameHtml(u.username)}
                    <span class="lb-balance">${formatCoins(_safeCoins(u.coins))} ${COIN_IMG}</span>
                </div>
            `;
        }).join('');
    } catch (e) {
        list.innerHTML = '<p class="lb-empty">Не удалось загрузить топ</p>';
    }
}

// Баланс из API может прийти числом, строкой или отсутствовать — показываем число.
function _safeCoins(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : 0;
}


// ================= ПАССИВНЫЙ ДОХОД =================
// Ставки живут на сервере (PASSIVE_INCOME_RATES в api.py) и приходят в профиле.
// Клиент НИЧЕГО не начисляет: он только показывает «в час» и просит сервер
// начислить накопленное (/api/passive_income).
function passiveRateFor(items) {
    const counts = {};
    (items || inventory).forEach(itemId => { counts[itemId] = (counts[itemId] || 0) + 1; });
    return Object.keys(counts).reduce((sum, itemId) => {
        const rate = Number(passiveRates[itemId] || 0);
        return sum + rate * counts[itemId];
    }, 0);
}

// Серверное «сколько накопил» → состояние карточки.
function applyPassivePending(payload) {
    if (!payload || typeof payload !== 'object') return;
    passivePending = {
        amount: Number(payload.amount || 0),
        whole: Number(payload.whole || 0),
        rate: Number(payload.rate || 0),
        hours: Number(payload.hours || 0),
        capped: Boolean(payload.capped),
        night: Boolean(payload.night),
    };
    renderPassiveCard();
}

// Формат почасовой ставки: целые без хвоста («1», «5»), дробные до сотых («0,1», «0,25», «0,5»).
function formatPassiveRate(rate) {
    const v = Math.max(0, Number(rate) || 0);
    if (v <= 0) return '0';
    if (Math.abs(v - Math.round(v)) < 1e-6) return formatCoins(Math.round(v));
    const rounded = Math.round(v * 100) / 100;
    return String(rounded).replace('.', ',');
}

// Формат накопленного: до 10 коинов показываем с дробной частью (до сотых), дальше —
// целыми: игроку важна сумма, а не «130.123».
function formatPassiveAmount(amount) {
    const value = Math.max(0, Number(amount) || 0);
    if (value <= 0) return '0';
    if (value < 10) {
        const rounded = Math.round(value * 100) / 100;
        return String(rounded).replace('.', ',');
    }
    return String(Math.floor(value));
}

// Задача 43: «i» на карточке пассивки — на месте «Накоплено» показываем
// объяснение (как капает, ночная ставка, почему только целые коины).
function togglePassiveInfo(force) {
    const info = document.getElementById('passive-info');
    const body = document.getElementById('passive-body');
    const btn = document.getElementById('passive-info-btn');
    if (!info) return;
    const show = force === undefined ? info.hidden : Boolean(force);
    info.hidden = !show;
    if (body) body.style.display = show ? 'none' : '';
    if (btn) {
        btn.classList.toggle('active', show);
        btn.setAttribute('aria-expanded', show ? 'true' : 'false');
    }
}

// То же для рефералов: «i» открывает «за кого какая награда».
function toggleReferralInfo(force) {
    const info = document.getElementById('ref-info');
    const btn = document.getElementById('ref-info-btn');
    if (!info) return;
    const show = force === undefined ? info.hidden : Boolean(force);
    info.hidden = !show;
    if (btn) {
        btn.classList.toggle('active', show);
        btn.setAttribute('aria-expanded', show ? 'true' : 'false');
    }
}

function renderPassivePending() {
    const el = document.getElementById('passive-pending');
    if (!el) return;
    const amount = Number(passivePending.amount || 0);
    el.innerHTML = `${formatPassiveAmount(amount)} ${COIN_IMG}`;
    el.classList.toggle('zero', amount < 1);
    el.title = 'Столько уже накапало — жми «Забрать». Копится 24/7, даже когда приложение закрыто';
}

function renderPassiveCard() {
    const rateEl = document.getElementById('passive-rate');
    const hintEl = document.getElementById('passive-hint');
    const button = document.getElementById('passive-btn');
    if (!rateEl) return;
    // Задача 56: ставку присылает сервер (и она учитывает ровно тот инвентарь,
    // по которому начисляет). Локальный расчёт оставляем запасным: раньше
    // карточка считала по своему списку и могла показать «0.0 / час», хотя
    // сервер капал коины.
    const localRate = passiveRateFor();
    const rate = Number(passivePending.rate) > 0 ? Number(passivePending.rate) : localRate;
    const rateLabel = formatPassiveRate(rate);
    // Монета — наша картинка AG (coin.png), эмодзи больше не используем.
    rateEl.innerHTML = `${rateLabel} ${COIN_IMG} / час`;
    renderPassivePending();
    if (hintEl) {
        // Задача 91: доход идёт 24/7 без лимитов и ночных скидок.
        hintEl.textContent = rate > 0
            ? `Твой инвентарь приносит ${rateLabel} коинов каждый час. Доход копится 24/7, `
              + 'даже когда приложение и Telegram закрыты — и за любой офлайн, без потолка.'
            : 'Купи капсулы — они приносят коины каждый час, даже когда аппка закрыта.';
        // «Что мешает забрать» — прямо в подсказке, чтобы кнопка не выглядела сломанной.
        const whole = Number(passivePending.whole || 0);
        if (rate > 0 && whole < 1) {
            const need = Math.max(0, 1 - Number(passivePending.amount || 0));
            hintEl.textContent = `Копится: ${formatPassiveAmount(passivePending.amount)} коинов. `
                + `До первой выплаты ${formatPassiveAmount(need)} — целый коин забирается целиком.`;
        }
    }
    if (button) {
        // Забирать можно только когда накопился хотя бы 1 целый коин:
        // сервер отдаёт целые, а дробную часть держит до следующего раза.
        button.disabled = rate <= 0 || Number(passivePending.whole || 0) < 1;
        button.textContent = Number(passivePending.whole || 0) >= 1
            ? `Забрать ${Math.floor(Number(passivePending.whole) || 0)}`
            : 'Забрать';
    }
}

async function claimPassiveIncome(options) {
    const silent = Boolean(options && options.silent);
    if (!tg.initData) return null;
    const button = document.getElementById('passive-btn');
    if (button && !silent) { button.disabled = true; button.textContent = 'Начисляем…'; }
    try {
        const data = await apiPost('/api/passive_income', {}, { fallback: 'Пассивный доход недоступен' });
        if (data.accrued > 0) {
            playSound('coin');
            if (!silent) {
                tg.showAlert(`💤 Пассивный доход: +${formatCoins(data.accrued)} коинов за всё прошедшее время`);
            }
            balance = Number(data.new_balance) || balance;
            balanceKnown = true;
            applyPassivePending({
                amount: Number(data.pending || 0),
                whole: Math.floor(Number(data.pending || 0)),
                rate: Number(data.rate || 0),
                hours: Number(data.hours || 0),
                night: Boolean(data.night),
                capped: Boolean(data.capped),
            });
            updateUI();
        } else if (!silent) {
            const pending = Number(data.pending || data.entitled || 0);
            // Задача 56: объясняем ПРИЧИНУ понятным языком. Раньше игрок видел
            // «Накопление идёт» / «Нет капсул — копи коины» и не понимал, почему
            // кнопка ничего не выдала.
            let hint;
            if (Number(data.rate || 0) <= 0) {
                hint = 'Купи капсулы в магазине — они приносят коины каждый час, '
                    + 'даже когда приложение закрыто.';
            } else {
                const need = Math.max(0, 1 - pending);
                hint = `💤 Копится: ${formatPassiveAmount(pending)} коинов. `
                    + `До выплаты ещё ${formatPassiveAmount(need)} — забираются только целые коины, `
                    + 'дробная часть не сгорает.';
            }
            tg.showAlert(hint);
        }
        if (data && data.pending !== undefined) {
            applyPassivePending({
                amount: Number(data.pending || 0),
                whole: Math.floor(Number(data.pending || 0)),
                rate: Number(data.rate || 0),
                hours: Number(data.hours || 0),
                night: Boolean(data.night),
            });
        }
        return data;
    } catch (e) {
        if (!silent) tg.showAlert(e.message || 'Не удалось начислить пассивный доход');
        return null;
    } finally {
        if (button) { button.textContent = 'Забрать'; renderPassiveCard(); }
    }
}

// Задача 42: запросить у сервера, сколько уже накоплено (ничего не начисляет).
async function refreshPassivePending() {
    if (!tg.initData || !canPlay) return null;
    try {
        const data = await apiPost('/api/passive_preview', {}, { silent: true });
        if (data && data.ok) applyPassivePending(data);
        return data;
    } catch (e) {
        return null;
    }
}

function startPassiveIncomeTimer() {
    if (passiveTimer) return;
    // Задача 45: раз в PASSIVE_INTERVAL только ПЕРЕСЧИТЫВАЕМ «сколько накоплено».
    // Раньше здесь вызывался claimPassiveIncome — коины падали на баланс сами,
    // без нажатия «Забрать».
    passiveTimer = setInterval(() => {
        if (document.visibilityState === 'visible' && canPlay) refreshPassivePending();
    }, PASSIVE_INTERVAL);
    // Пока профиль открыт, обновляем «накоплено» раз в минуту: игрок видит,
    // как сумма растёт, не перезаходя в приложение.
    if (!passivePendingTimer) {
        passivePendingTimer = setInterval(() => {
            const profile = document.getElementById('tab-profile');
            if (document.visibilityState === 'visible' && profile && profile.classList.contains('active')) {
                refreshPassivePending();
            }
        }, PASSIVE_PENDING_REFRESH);
    }
}

// ================= РЕФЕРАЛЫ =================
// Код приглашения — ref_<id>; ссылка вида
// https://t.me/<бот>?startapp=ref_<id>. Награда начисляется пригласившему,
// когда приглашённый заходит в Mini App (сервер проверяет его NFT/premium).
function referralCodeFor(userId) { return `ref_${Number(userId) || 0}`; }

// Задача 60: код приглашения ищем по-разному, потому что ссылка бывает двух
// видов: `?startapp=ref_<id>` (start_param) и `?start=ref_<id>` (startapp-параметр
// приходит как start_param, а обычный start — как start_param тоже, но старые
// ссылки несли `start=ref_...`). Раньше любая строка, где встречалось «ref»,
// уходила на сервер как код — и привязка молча не срабатывала.
function referralCodeFromParams() {
    const fromStart = (tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';
    const candidates = [fromStart];
    try {
        const query = new URLSearchParams((window.location && window.location.search) || '');
        candidates.push(query.get('startapp') || '', query.get('start') || '', query.get('ref') || '');
    } catch (e) {}
    // Иногда Telegram присылает строку целиком: «startapp=ref_123».
    for (const raw of candidates) {
        let text = String(raw || '').trim();
        if (!text) continue;
        if (text.includes('startapp=')) text = text.split('startapp=')[1];
        else if (text.includes('start=')) text = text.split('start=')[1];
        text = text.split('&')[0].toLowerCase();
        if (text.startsWith('ref_')) text = text.slice(4);
        // id в Telegram — числа; 1–2 знака тоже принимаем (это стенд/тест),
        // а настоящую проверку всё равно делает сервер (/api/referral_bind).
        if (/^\d{1,12}$/.test(text)) return `ref_${text}`;
    }
    return '';
}

// Привязка живёт ровно один раз за запуск, но если сервер ответил ошибкой
// (сеть/таблица), попытку нужно повторить при следующем входе — раньше флаг
// ставился ДО запроса, и одна неудача «съедала» приглашение навсегда.
async function bindReferralFromStartParam() {
    if (referralBound) return;
    const code = referralCodeFromParams();
    if (!code) return;
    try {
        const data = await apiPost('/api/referral_bind', { ref_code: code }, { silent: true });
        // «Уже учтено», «нельзя себя» и «пригласивший не найден» — окончательные
        // ответы, повторять их незачем. Ошибкой считаем только отсутствие ответа.
        if (data && (data.ok || data.already || data.detail)) referralBound = true;
        if (data && data.detail) console.info('Реферал:', data.detail);
    } catch (e) { console.warn('Не удалось привязать реферала', e); }
}

async function checkReferralStatus() {
    if (!tg.initData) return null;
    try {
        const data = await apiPost('/api/referral_check', {}, { silent: true });
        if (data && data.paid && data.reward) {
            console.info('Реферальная награда начислена:', data.reward);
        }
        // Награда могла прийти пригласившему прямо сейчас — обновляем карточку,
        // иначе «Заработано» показывало старую цифру до перезахода.
        if (data && data.referred) loadReferralStats();
        return data;
    } catch (e) { console.warn('referral_check', e); return null; }
}

// Задача 43: последние цифры рефералов показываем мгновенно из памяти/localStorage,
// затем обновляем фоном — карточка больше не «ждёт» сервер.
const REF_CACHE_KEY = 'aura_ref_cache_v1';
let referralStats = (() => {
    try { return JSON.parse(localStorage.getItem(REF_CACHE_KEY) || 'null') || null; }
    catch (e) { return null; }
})();

// Задача 43: текст «i» собираем из чисел сервера (reward_rules), а не из
// захардкоженного диапазона. Если правил нет — остаётся статичный текст из HTML.
// Правила рефералов — ДОСЛОВНО формулировка заказчика (задача 44).
// Слова «капсулы» здесь быть не должно: речь о НФТ и подарках в профиле.
function renderReferralRules(rules) {
    const box = document.getElementById('ref-info');
    if (!box) return;
    const base = Number((rules && rules.base) || 500);
    const nft2 = Number((rules && rules.nft2) || 800);
    const premium = Number((rules && rules.premium) || 2000);
    box.innerHTML = '<b>За каждого реферала</b><br>'
        + `Обычного даётся = <b>${formatCoins(base)}</b> коинов<br>`
        + `Обычный с минимум 2 нфт и подарками в профиле = <b>${formatCoins(nft2)}</b> коинов<br>`
        + `За премиум с рейтингом и минимум 1 нфт = <b>${formatCoins(premium)}</b> коинов`;
}

function renderReferralStats() {
    // Правила видны всегда: цифры приходят из API, но если ответа нет —
    // показываем базовые 500 / 800 / 2000, чтобы «подробнее» не было пустым.
    if (document.getElementById('ref-info')) {
        renderReferralRules((referralStats && referralStats.reward_rules) || null);
    }
    if (!referralStats) return;
    const countEl = document.getElementById('ref-count');
    const earnedEl = document.getElementById('ref-earned');
    const linkEl = document.getElementById('ref-link');
    const detailEl = document.getElementById('ref-detail');
    if (countEl) countEl.textContent = String(referralStats.count || 0);
    if (earnedEl) earnedEl.textContent = String(formatCoins(referralStats.earned || 0));
    if (linkEl && !linkEl.value && referralStats.link) linkEl.value = referralStats.link;
    if (detailEl && !detailEl.textContent && Number(referralStats.fwheel_count) > 0) {
        detailEl.textContent = `🎡 Из них по ссылке Колеса Фортуны: ${Number(referralStats.fwheel_count)}`;
    }
}

async function loadReferralStats() {
    if (!tg.initData) return;
    try {
        const data = await apiPost('/api/referrals', {});
        const countEl = document.getElementById('ref-count');
        const earnedEl = document.getElementById('ref-earned');
        const linkEl = document.getElementById('ref-link');
        const detailEl = document.getElementById('ref-detail');
        // В шапке карточки «Заработано» — только число: монета уже нарисована
        // рядом в разметке (задача 43: раньше монета дублировалась).
        if (countEl) countEl.textContent = String(data.count || 0);
        if (earnedEl) earnedEl.textContent = String(formatCoins(data.earned || 0));
        // Имя бота берём у СЕРВЕРА. Раньше здесь был initDataUnsafe.bot_username,
        // то есть имя того бота, из которого открыли страницу: у проекта есть
        // старый бот, и игроки получали ссылку-приглашение на него.
        const linkBot = (data.link && /t\.me\/([^/?]+)/i.exec(data.link) || [])[1] || '';
        const botName = data.bot_username
            || (linkBot && linkBot !== '{bot}' ? linkBot : '')
            || 'AuragameBot';
        const link = data.link
            ? data.link.replace('{bot}', botName)
            : `https://t.me/${botName}?startapp=${referralCodeFor(user && user.id)}`;
        if (linkEl) linkEl.value = link;
        const fwCount = Number(data.fwheel_count) || 0;
        if (detailEl) {
            if (data.available === false) {
                detailEl.textContent = data.detail || '';
            } else if (fwCount > 0) {
                detailEl.textContent = `🎡 Из них по ссылке Колеса Фортуны: ${fwCount}`;
            } else {
                detailEl.textContent = '';
            }
        }
        referralStats = {count: Number(data.count) || 0,
                         fwheel_count: fwCount,
                         earned: Number(data.earned_paid != null ? data.earned_paid : data.earned) || 0,
                         link: link};
        renderReferralRules(data.reward_rules);
        try { localStorage.setItem(REF_CACHE_KEY, JSON.stringify(referralStats)); } catch (e) {}
    } catch (e) { console.warn('referrals', e); }
}

function copyReferralLink() {
    const linkEl = document.getElementById('ref-link');
    const link = linkEl ? linkEl.value : '';
    if (!link) {
        tg.showAlert('Ссылка появится через пару секунд — открой профиль ещё раз.');
        return;
    }
    const copy = (text) => {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
        } catch (e) {}
        return Promise.reject(e);
    };
    // Задача 44: кнопка «Позвать друга» должна ещё и поделиться ссылкой —
    // так приглашение в один тап, а не «скопируй и вставь сам».
    const done = () => {
        try {
            if (tg && typeof tg.shareUrl === 'function') { tg.shareUrl(link); return; }
        } catch (e) {}
        tg.showAlert('Ссылка скопирована — отправь её другу 🎁');
    };
    copy(link).then(done).catch(() => tg.showAlert(`Скопируй ссылку вручную: ${link}`));
}

// ================= ОТНОШЕНИЯ =================
async function loadLoveState() {
    if (!tg.initData) return;
    try {
        loveState = await apiPost('/api/love_state', {});
        renderLoveBadge();
        renderPocket();
        if (loveState && todayStageRewards(loveState)) {
            // Задача 81: заказчик просил настоящее поздравление, а не «стало
            // теплее»: уровень, название, награда на балансе и следующий уровень.
            // Сумму следующего уровня сервер не присылает — только «нужно Love».
            // Задача 83: сервер присылает только те награды, которые получил
            // ИМЕННО этот игрок; если их нет — окно не показываем (пустое).
            if (Array.isArray(loveState.stage_rewards) && loveState.stage_rewards.length) {
                showStageCelebration(loveState.stage_rewards);
                await loadUserData().catch(() => {});
            }
        }
    } catch (e) { console.warn('love_state', e); }
}

// ================= ДОСТИЖЕНИЯ ПРОФИЛЯ (задача 74) =================
// «Профиль — это профиль»: тут факты про игрока (сколько потратил, лучший
// занос, лучший апгрейд), а имущество остаётся в «Кармане».
// Задача 79: после игры/выигрыша подтягиваем статистику и историю заново.
// force=true обязателен: иначе можно показать минутный кэш и снова услышать
// «оно не учитывает, что я играю».
function refreshProfileStatsSoon(delay) {
    clearTimeout(refreshProfileStatsSoon._t);
    refreshProfileStatsSoon._t = setTimeout(() => {
        // Открытый профиль перерисуется сам, закрытый — обновится к открытию.
        loadProfileStats(true);
    }, delay || 600);
}

async function loadProfileStats(force) {
    if (!tg.initData) return;
    if (!force && profileStats && (Date.now() - profileStatsAt) < PROFILE_STATS_TTL) {
        renderAchievements();
        return;
    }
    try {
        const data = await apiPost('/api/profile_stats', {});
        if (data && data.ok) {
            profileStats = data;
            profileStatsAt = Date.now();
        }
    } catch (e) {
        // Профиль не должен ломаться из-за статистики: показываем что есть.
        console.warn('profile_stats', e);
    }
    renderAchievements();
}

// Только осмысленные строки: пустое значение — «—», а не «0 коинов».
function achievementRows() {
    const rows = (profileStats && Array.isArray(profileStats.rows)) ? profileStats.rows : [];
    return rows.map(row => {
        const valueText = row.value_text != null ? String(row.value_text) : '';
        const text = row.text ? String(row.text) : '';
        // Ни числа, ни текста — момент ещё не случился.
        const empty = (!valueText || valueText === '—') && !text;
        return { row, valueText: empty ? '—' : (text || valueText), empty };
    });
}

let profileStatsSubtab = 'stats';

function switchProfileStatsTab(tab) {
    profileStatsSubtab = tab === 'badges' ? 'badges' : 'stats';
    const isBadges = profileStatsSubtab === 'badges';
    const tabStats = document.getElementById('ach-tab-stats');
    const tabBadges = document.getElementById('ach-tab-badges');
    const panelStats = document.getElementById('ach-panel-stats');
    const panelBadges = document.getElementById('ach-panel-badges');
    if (tabStats) {
        tabStats.classList.toggle('active', !isBadges);
        tabStats.setAttribute('aria-selected', !isBadges ? 'true' : 'false');
    }
    if (tabBadges) {
        tabBadges.classList.toggle('active', isBadges);
        tabBadges.setAttribute('aria-selected', isBadges ? 'true' : 'false');
    }
    if (panelStats) panelStats.hidden = isBadges;
    if (panelBadges) panelBadges.hidden = !isBadges;
    if (tg && tg.HapticFeedback && typeof tg.HapticFeedback.selectionChanged === 'function') {
        try { tg.HapticFeedback.selectionChanged(); } catch (e) {}
    }
}

function renderAchievements() {
    const list = document.getElementById('achievements-list');
    if (!list) return;
    const warn = document.getElementById('ach-db-warn');
    if (warn) {
        const dbReady = !(profileStats && profileStats.db && profileStats.db.ready === false);
        warn.hidden = dbReady;
        if (!dbReady) {
            warn.textContent = isAdmin
                ? '⚠️ Статистика не пишется: примени миграцию 20261207000000_admin_panel_and_stats_fix.sql (SQL Editor → Run).'
                : '⚠️ Статистика пока копится не полностью — администратор уже в курсе.';
        }
    }

    const daysEl = document.getElementById('ach-days');
    const days = profileStats ? Math.max(0, Number(profileStats.days) || 0) : daysInGame;
    if (daysEl) daysEl.innerText = `${days} дн.`;

    // Верхняя полоска KPI статистики (Игр / Побед / Винрейт)
    const sum = (profileStats && profileStats.summary) || {};
    const kGames = document.getElementById('stats-kpi-games');
    const kWins = document.getElementById('stats-kpi-wins');
    const kRate = document.getElementById('stats-kpi-winrate');
    if (kGames) kGames.textContent = Number(sum.games_played) > 0 ? formatCoins(sum.games_played) : '0';
    if (kWins) kWins.textContent = Number(sum.games_won) > 0 ? formatCoins(sum.games_won) : '0';
    if (kRate) kRate.textContent = Number(sum.games_played) > 0 ? `${Math.max(0, Math.min(100, Number(sum.win_rate) || 0))}%` : '—';

    const rows = achievementRows();
    if (!rows.length) {
        list.innerHTML = '<div class="ach-empty">Считаем…</div>';
    } else {
        list.innerHTML = rows.map(({ row, valueText, empty }) => `
            <div class="ach-row${empty ? ' is-empty' : ''}">
                <span class="ach-icon">${row.icon || '•'}</span>
                <span class="ach-body">
                    <span class="ach-label">${escapeHtml(row.label || '')}</span>
                    ${row.hint ? `<span class="ach-hint">${escapeHtml(row.hint)}</span>` : ''}
                </span>
                <span class="ach-value">${escapeHtml(valueText)}</span>
            </div>
        `).join('');
    }

    // Достижения с прогресс-барами и статусом получения
    const badgesList = document.getElementById('achievements-badges-list');
    const pill = document.getElementById('ach-unlocked-pill');
    const achItems = (profileStats && Array.isArray(profileStats.achievements)) ? profileStats.achievements : [];
    const unlockedCount = Number(profileStats && profileStats.achievements_unlocked)
        || achItems.filter(a => a && a.unlocked).length;
    const totalCount = Number(profileStats && profileStats.achievements_total) || achItems.length || 10;
    if (pill) pill.textContent = `${unlockedCount}/${totalCount}`;

    if (badgesList) {
        if (!achItems.length) {
            badgesList.innerHTML = '<div class="ach-empty">Загружаем достижения…</div>';
        } else {
            // Сначала полученные достижения, затем ближайшие к выполнению по проценту.
            const sorted = achItems.slice().sort((a, b) => {
                if (Boolean(a.unlocked) !== Boolean(b.unlocked)) return a.unlocked ? -1 : 1;
                return (Number(b.pct) || 0) - (Number(a.pct) || 0);
            });
            badgesList.innerHTML = sorted.map(a => {
                const pct = Math.max(0, Math.min(100, Number(a.pct) || 0));
                const done = Boolean(a.unlocked);
                return `
                    <div class="ach-badge-card${done ? ' is-unlocked' : ''}">
                        <div class="ach-badge-top">
                            <span class="ach-badge-icon">${a.icon || '🏆'}</span>
                            <div class="ach-badge-meta">
                                <div class="ach-badge-title">${escapeHtml(a.title || '')}</div>
                                <div class="ach-badge-desc">${escapeHtml(a.desc || '')}</div>
                            </div>
                            <span class="ach-badge-status">${done ? '✓' : `${pct}%`}</span>
                        </div>
                        <div class="ach-progress-track">
                            <div class="ach-progress-fill" style="width:${pct}%"></div>
                        </div>
                        <div class="ach-progress-foot">
                            <span>${done ? 'Выполнено' : 'Прогресс'}</span>
                            <span class="ach-progress-nums">${escapeHtml(a.progress_text || '')}</span>
                        </div>
                    </div>
                `;
            }).join('');
        }
    }

    const hint = document.getElementById('ach-hint');
    if (hint) {
        hint.innerText = (profileStats && profileStats.ready === false)
            ? 'Статистика начнёт копиться с первой игры — цифры обновляются автоматически.'
            : 'Все игры, кейсы, покупки и достижения обновляются в реальном времени.';
    }
}

// Задача 81: поздравление о новом уровне отношений в аппке.
// Сервер уже начислил коины ОБОИМ партнёрам, здесь только текст.
function stageCelebrationText(items) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) {
        return '💗 ПОЗДРАВЛЯЕМ!\n\nВы перешли на новый уровень — награда уже на балансе.';
    }
    // Задача 104: формат один с ботом — блоки через пустую строку, «уровень
    // одиночества» и 💔 у одиночек, название следующего уровня НЕ показываем
    // (механика секретная), только его номер и сколько нужно.
    return list.map(item => {
        const solo = Boolean(item.solo);
        const heart = solo ? '💔' : '❤️';
        const kind = solo ? 'одиночества' : 'отношений';
        const lines = ['🎉 ПОЗДРАВЛЯЕМ!', '',
            `Вы перешли на ${item.level} уровень ${kind}`, ''];
        if (item.title) lines.push(`${heart} «${item.title}»`, '');
        if (Number(item.reward) > 0) {
            lines.push(`🎁 Награда: +${item.reward_text} коинов — уже на балансе`, '');
        }
        if (item.balance != null) {
            lines.push(`💰 Теперь на балансе: ${formatCoins(Number(item.balance))} коинов`, '');
        }
        if (item.next_level) {
            lines.push(`➡️ Следующий уровень — ${item.next_level}` +
                (Number(item.next_need) > 0
                    ? `, нужно ${formatCoins(Number(item.next_need))} ${heart}` : ''));
        } else {
            lines.push(`💞 Это финальный уровень — счёт растёт дальше ${heart}`);
        }
        return lines.join('\n').replace(/\n+$/, '');
    }).join('\n\n');
}

function showStageCelebration(items) {
    const text = stageCelebrationText(items);
    try { tg.HapticFeedback && tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
    try { playSound('win'); } catch (e) {}
    tg.showAlert(text);
}

function todayStageRewards(state) {
    if (!state || !state.stage_up) return false;
    if (state._shownRewards) return false;
    state._shownRewards = true;
    return true;
}

// «Свободен» / «Свободна»: Telegram не отдаёт пол, поэтому смотрим на имя.
// Не угадали — показываем нейтральное «Свободен(на)», это лучше пустого места.
function freeLoveLabel() {
    const name = String((user && (user.first_name || user.username)) || '').trim();
    if (!name) return 'Свободен(на)';
    return /[ая]$/i.test(name) ? 'Свободна' : 'Свободен';
}

// Задача 82: «В отношениях с <имя>» — ровно человеческое имя, без @ника и без
// «id123». Сервер уже присылает first_name (partner_name); если его нет —
// подстраховываемся: username без «@», и только в крайнем случае «партнёр».
function partnerDisplayName() {
    const raw = String((loveState && loveState.partner_name) || '').trim();
    if (raw) return raw.replace(/^@/, '').replace(/^id\d+$/i, 'партнёр');
    const nick = String((loveState && loveState.partner_username) || '').trim();
    if (nick) return nick.replace(/^@/, '');
    return 'партнёр';
}

function renderLoveBadge() {
    const badge = document.getElementById('profile-love-badge');
    const freeBadge = document.getElementById('profile-love-free');
    const stage = document.getElementById('profile-love-stage');
    const partnerEl = document.getElementById('profile-love-partner');
    const freeText = document.getElementById('profile-love-free-text');
    const freeStageEl = document.getElementById('profile-love-free-stage');
    if (!badge && !freeBadge) return;
    const inRelationship = Boolean(loveState && loveState.in_relationship);
    if (badge) badge.hidden = !inRelationship;
    if (freeBadge) freeBadge.hidden = inRelationship;
    if (!inRelationship) {
        if (freeText) freeText.textContent = freeLoveLabel();
        // Задача 63: в плашке оставляем ТОЛЬКО уровень — деньги (Unlove) из неё
        // убраны по просьбе заказчика: сумма в плашке дублировала баланс и
        // путала («ур. 1 · 10 Unlove» рядом с коинами). Счёт игрока виден в
        // карточке отношений и в «любовь инфа».
        // Задача 82: статус — отдельной строкой ПО ЦЕНТРУ под надписью.
        if (freeStageEl) {
            const title = String((loveState && loveState.solo_title) || '').trim();
            const level = Number(loveState && loveState.solo_level) || 1;
            freeStageEl.textContent = title ? title : `Уровень ${level}`;
        }
        return;
    }
    // Задача 82: имя партнёра прямо в надписи «В отношениях с …».
    if (partnerEl) partnerEl.textContent = partnerDisplayName();
    // Задача 60: в плашке остаётся ТОЛЬКО название ранга. Раньше там же
    // висели партнёр (`id1615872008` — сырой id из базы), «0 Love», «до ур. 2: 50»
    // и дни: игрок видел четыре разных числа и не понимал, что из этого важно.
    // Уровень и прогресс остаются в карточке отношений, в плашке — только ранг.
    if (stage) {
        // Название статуса пары: сервер отдаёт stage_title («Близость»).
        const title = (loveState && (loveState.stage_title
            || (loveState.stage && loveState.stage.title))) || '';
        stage.textContent = String(title || '');
    }
}

// ================= ПОПОЛНЕНИЕ / TELEGRAM STARS =================
// Кнопка «+» у баланса и карточка «Telegram Stars» открывают один и тот же
// экран с пакетами. Список цен приходит с сервера (/api/stars_packages), счёт
// создаёт /api/stars_invoice, а начисление делает бот по successful_payment —
// клиент деньги не рисует.
let topUpPackages = null;
let topUpBusy = false;
// Покупка коинов за Telegram Stars пока выключена: в профиле карточка размыта
// с надписью «Скоро…», а кнопка «+» у баланса честно говорит то же самое.
// Когда включим — достаточно поставить true и вернуть кнопке обработчик.
// Задача 70: донатная система включена — прайс и бонусы приходят с сервера.
let STARS_SOON = false;
const STARS_SOON_TEXT = 'Скоро… Пополнение за Telegram Stars ещё готовится.';

function topUpModal() { return document.getElementById('topup-modal'); }

function closeTopUp() {
    const modal = topUpModal();
    if (modal) modal.classList.remove('active');
}

function renderTopUpList(message) {
    const list = document.getElementById('topup-list');
    if (!list) return;
    const packages = Array.isArray(topUpPackages) ? topUpPackages : [];
    if (!packages.length) {
        list.innerHTML = `<div class="topup-loading">${message || 'Пакеты недоступны'}</div>`;
        return;
    }
    // Задача 70: пакет с бонусом подсвечивается радужным и показывает
    // «+N бонусом» — игрок видит, что за крупный донат дают больше коинов.
    list.innerHTML = packages.map(pkg => {
        const bonus = Number(pkg.bonus) || 0;
        const total = Number(pkg.total) || (Number(pkg.coins) || 0) + bonus;
        const bonusHtml = bonus > 0
            ? `<span class="topup-bonus">+${formatCoins(bonus)} бонус</span>` : '';
        return `
        <button class="topup-item${bonus > 0 ? ' is-bonus' : ''}" data-package="${escapeHtml(pkg.id)}">
            <span class="topup-item-coins">
                <img src="coin.png" alt="монета"> ${formatCoins(total)}
            </span>
            ${bonusHtml}
            <span class="topup-item-price">⭐ ${Number(pkg.stars) || 0}</span>
        </button>`;
    }).join('');
    list.querySelectorAll('.topup-item').forEach(btn => {
        btn.addEventListener('click', () => buyCoinPackage(btn.dataset.package, btn));
    });
}

function applyStarsSoonState() {
    const card = document.getElementById('stars-card');
    if (!card) return;
    card.classList.toggle('is-soon', STARS_SOON);
    // Задача 73: плашки «Скоро…» больше нет — она висела поверх профиля.
    // Если старая разметка всё же приедет из кэша, гасим её принудительно.
    document.querySelectorAll('.soon-overlay').forEach(el => {
        el.hidden = true;
        el.style.display = 'none';
    });
    const button = document.getElementById('stars-btn');
    if (button) {
        button.textContent = STARS_SOON ? 'Скоро…' : 'Открыть магазин Stars';
        button.onclick = STARS_SOON ? showStarsSoon : openTopUp;
    }
    // Кнопка «+» у баланса: пока «скоро» — не открывает пустую модалку.
    const plus = document.querySelector('.plus-btn');
    if (plus) {
        plus.title = STARS_SOON ? 'Скоро…' : 'Пополнить баланс';
        plus.classList.toggle('soon', STARS_SOON);
    }
}

function showStarsSoon() {
    if (tg && tg.showAlert) tg.showAlert(STARS_SOON_TEXT);
}

async function openTopUp() {
    if (STARS_SOON) { showStarsSoon(); return; }
    const modal = topUpModal();
    if (!modal) {
        // index.html и app.js разъехались по кэшу — не молчим, а говорим причину.
        if (tg && tg.showAlert) tg.showAlert('Обновите приложение: экран пополнения ещё не загрузился.');
        return;
    }
    modal.classList.add('active');
    const list = document.getElementById('topup-list');
    if (list) list.innerHTML = '<div class="topup-loading">Загрузка…</div>';
    // Задача 85: если игрок только что платил и коинов ещё нет — сами
    // проверяем платёж на сервере, не заставляя его искать кнопку.
    if (pendingStars > 0) setTimeout(() => { syncStarsPayment(0); }, 500);
    try {
        const res = await fetch(`${API_URL}/api/stars_packages`);
        const data = await res.json().catch(() => ({}));
        topUpPackages = Array.isArray(data.packages) ? data.packages : [];
        if (data.enabled === false && topUpPackages.length) {
            renderTopUpList('Пополнение временно выключено');
            return;
        }
        renderTopUpList('Пакеты недоступны');
    } catch (e) {
        renderTopUpList('Не удалось загрузить пакеты. Проверьте соединение.');
    }
}

async function buyCoinPackage(packageId, button) {
    if (!packageId || topUpBusy) return;
    topUpBusy = true;
    const label = button ? button.innerHTML : '';
    if (button) { button.disabled = true; button.innerHTML = '<span class="topup-item-coins">Создаём счёт…</span>'; }
    try {
        const data = await apiPost('/api/stars_invoice', { package_id: packageId });
        if (!data || data.enabled === false || !data.url) {
            const list = (data && data.packages ? data.packages : topUpPackages) || [];
            const text = list.map(p => `⭐ ${p.stars} → ${formatCoins(p.coins)} коинов`).join('\n');
            tg.showAlert(`${(data && data.detail) || 'Пополнение пока недоступно'}\n\n${text}`);
            return;
        }
        closeTopUp();
        if (tg.openInvoice) {
            tg.openInvoice(data.url, (status) => {
                if (status === 'paid') {
                    // Задача 85: «оплатил и ничего» — сразу проверяем платёж на
                    // сервере (он сверяется с Telegram и доначисляет), а не
                    // просим игрока ждать сообщение в боте.
                    tg.showAlert('⭐ Оплата прошла! Начисляем коины…');
                    syncStarsPayment(0).then(() => loadUserData().catch(() => {}));
                }
            });
        } else if (tg.openTelegramLink) {
            tg.openTelegramLink(data.url);
        } else {
            window.open(data.url, '_blank');
        }
    } catch (e) {
        tg.showAlert(e.message || 'Не удалось создать счёт');
    } finally {
        topUpBusy = false;
        if (button) { button.disabled = false; button.innerHTML = label; }
    }
}

// ================= ДОГОН ДОНАТА (задача 85) =================
// Сервер сверяет операции Telegram Stars с базой и доначисляет всё, что не
// зачислено. Клиент только просит проверить — деньги считает сервер.
// pendingStars: сколько раз уже пробовали (5 попыток × 3 с — минута ожидания).
let pendingStars = 0;

async function syncStarsPayment(attempt) {
    const current = Number(attempt) || 0;
    try {
        const data = await apiPost('/api/stars_catchup', {});
        if (data && data.added > 0) {
            tg.showAlert(`✅ Коины пришли: +${formatCoins(data.added)}\n💰 Баланс: ${formatCoins(data.balance)}`);
            pendingStars = 0;
            loadUserData().catch(() => {});
            return true;
        }
        if (data && data.balance !== undefined) {
            pendingStars = 0;
            return false;
        }
    } catch (e) {
        console.warn('stars_catchup', e);
    }
    if (current < 5) {
        pendingStars = current + 1;
        setTimeout(() => syncStarsPayment(current + 1), 3000);
    }
    return false;
}

// Кнопка «Где коины?» на экране пополнения: ручная проверка в один тап.
async function checkStarPayment() {
    const done = await syncStarsPayment(0);
    if (!done) {
        tg.showAlert('Платёж пока не виден. Если звёзды списались — коины придут сами в течение минуты.');
    }
}

// Совместимость: старые места звали openStarsShop().
function openStarsShop() { return openTopUp(); }

// ================= СУНДУКИ =================
// Сервер только РАЗЫГРЫВАЕТ награду (/api/open_chest), а начисляет её
// /api/claim_chest после кнопки «Забрать». До этого баланс не меняется —
// раньше коины приходили ещё до анимации рулетки, это был баг.
let pendingChestClaimId = null, chestFlashTimer = null;
// Капсула, которую показывает открытый сундук (сервер начислит её по «Забрать»).
let chestPendingItem = null;
// true — награда этого сундука начислена сразу при открытии (старая схема,
// когда chest_claims недоступна): кнопка «Забрать» только закрывает окно.
let chestRewardCredited = false;

// Капсула из сундука (задача 22): шансы те же, что на сервере — иначе рулетка
// врала бы о вероятностях. Золотой сундук 10 %, обычный 0.1 %.
const CHEST_CAPSULE_ITEM = 'capsule';
const CHEST_CAPSULE_IMG = 'inv_capsule.png';
const CHEST_CAPSULE_CHANCE_NORMAL = 0.001;
const CHEST_CAPSULE_CHANCE_GOLD = 0.10;

function chestCapsuleChance(isGold) {
    return isGold ? CHEST_CAPSULE_CHANCE_GOLD : CHEST_CAPSULE_CHANCE_NORMAL;
}

// Ячейка рулетки: ключ / монеты / капсула.
function chestRouletteItemHtml(kind, amount) {
    if (kind === 'key') return '🔑<span>Ключ</span>';
    if (kind === 'capsule') {
        return `<img class="cap-img" src="${CHEST_CAPSULE_IMG}" alt="капсула" loading="lazy">` +
               '<span>Капсула</span>';
    }
    return `${COIN_IMG}<span>${formatCoins(amount)}</span>`;
}

// Подпись капсулы для окна награды: картинка маленькая, поэтому и в тексте.
function chestCapsuleText(amount) {
    const count = Math.max(1, Number(amount) || 1);
    return `<img class="cap-img" src="${CHEST_CAPSULE_IMG}" alt="капсула"> Обычная капсула × ${count}`;
}

// Белая вспышка ровно на секунду, затем крутим рулетку.
function playChestFlash(durationMs = 1000) {
    const flash = document.getElementById('chest-flash');
    if (!flash) return Promise.resolve();
    // Перезапуск анимации, если вспышку вызвали повторно.
    flash.classList.remove('active');
    void flash.offsetWidth;
    flash.classList.add('active');
    try { tg.HapticFeedback && tg.HapticFeedback.impactOccurred('medium'); } catch (e) {}
    if (chestFlashTimer) clearTimeout(chestFlashTimer);
    return new Promise(resolve => {
        chestFlashTimer = setTimeout(() => {
            flash.classList.remove('active');
            chestFlashTimer = null;
            resolve();
        }, durationMs);
    });
}

// Задача 70: награда сундука не должна теряться, если игрок вышел из аппки на
// анимации. Сервер держит её в chest_claims незабранной; при заходе забираем
// автоматически и говорим игроку, что пришло.
let chestPendingCheckedAt = 0;
async function collectPendingChestReward(force) {
    if (!tg.initData) return false;
    // Не чаще раза в минуту, кроме явного вызова после открытия сундука.
    if (!force && Date.now() - chestPendingCheckedAt < 60000) return false;
    chestPendingCheckedAt = Date.now();
    try {
        const data = await apiPost('/api/chest_pending_claim', {}, { fallback: '' });
        if (!data || !data.claimed) return false;
        const chestBalance = Number(data.new_balance);
        if (Number.isFinite(chestBalance)) { balance = chestBalance; balanceKnown = true; }
        if (Number.isFinite(Number(data.new_keys))) keys = Number(data.new_keys);
        if (Array.isArray(data.items) && data.items.length) {
            inventory = inventory.concat(data.items);
        }
        updateUI();
        const parts = [];
        if (Number(data.reward_keys) > 0) parts.push('🔑 Золотой ключ');
        if (Number(data.reward_coins) > 0) parts.push(coinAmount(Number(data.reward_coins)));
        if (Array.isArray(data.items) && data.items.length) parts.push(chestCapsuleText(data.items.length));
        if (parts.length) {
            tg.showAlert(`🎁 Награда за кейс зачислена: ${parts.join(' и ')}`);
            playSound('win');
        }
        return true;
    } catch (e) {
        return false;
    }
}

function hideChestRoulette() {
    const roulette = document.getElementById('roulette-container');
    if (roulette) {
        roulette.style.display = 'none';
        roulette.classList.remove('spinning', 'hit');
    }
    const track = document.getElementById('roulette-track');
    if (track) { track.style.transform = 'translateX(0)'; track.innerHTML = ''; }
    const caption = document.getElementById('roulette-caption');
    if (caption) caption.textContent = 'Открываем кейс…';
    const buttons = document.getElementById('chest-buttons');
    if (buttons) buttons.style.display = 'flex';
    const modal = document.getElementById('chest-win-modal');
    if (modal) modal.classList.remove('active');
    pendingChestClaimId = null;
    chestRewardCredited = false;
    chestPendingItem = null;
    checkChestCooldown();
}

// ================= РУЛЕТКА СУНДУКА (как в кейсах CS) =================
// Полоса предметов едет справа налево и плавно тормозит; на каждой пройденной
// ячейке — щелчок, в конце выигрышная ячейка встаёт ровно под золотую метку и
// подсвечивается. Ширина ячейки берётся из вёрстки (.roulette-item), поэтому
// остановка всегда точная — раньше считалось «на глаз» и могло не совпасть.
const ROULETTE_ITEM_COUNT = 90;
const ROULETTE_SPIN_MS = 6200;
const ROULETTE_MIN_TICK_MS = 45;
const ROULETTE_ITEM_FALLBACK = 84;

function chestRouletteFiller(isGold) {
    // Соседние ячейки показывают реальный набор наград, чтобы рулетка не врала:
    // капсула — 10 % в золотом сундуке и 0.1 % в обычном (как на сервере).
    if (Math.random() < chestCapsuleChance(isGold)) return { kind: 'capsule', amount: 1 };
    if (Math.random() < (isGold ? 0.08 : 0.18)) return { kind: 'key', amount: 0 };
    const min = isGold ? 60 : 10, max = isGold ? 180 : 30;
    return { kind: 'coin', amount: Math.floor(Math.random() * (max - min + 1)) + min };
}

function buildChestRouletteTrack({ isGold, winner }) {
    const track = document.getElementById('roulette-track');
    if (!track) return null;
    const winItem = winner && winner.kind ? winner : { kind: 'coin', amount: 0 };
    // Выигрышная ячейка КАЖДЫЙ раз на новом месте (20..79 из 90 ячеек) — как в
    // казино. Раньше индекс был почти фиксированным, и полоса останавливалась
    // «в одном и том же месте». Края не берём, чтобы полосе было куда ехать.
    const winIndex = Math.floor(Math.random() * 60) + 20;
    const cells = [];
    for (let i = 0; i < ROULETTE_ITEM_COUNT; i++) {
        const item = i === winIndex ? winItem : chestRouletteFiller(isGold);
        const cls = item.kind === 'key' ? ' is-key' : (item.kind === 'capsule' ? ' is-capsule' : '');
        cells.push(
            `<div class="roulette-item${cls}"${i === winIndex ? ' data-win="1"' : ''}>` +
            `${chestRouletteItemHtml(item.kind, item.amount)}</div>`
        );
    }
    track.innerHTML = cells.join('');
    track.style.transition = 'none';
    track.style.transform = 'translateX(0)';
    return { track, winIndex };
}

// Крутит рулетку и резолвится, когда ячейка встала на место и подсвечена.
// Задача 70: «Skip». Награда уже известна (сервер её выдал до анимации),
// поэтому пропуск ничего не ломает: обрываем прокрут и сразу показываем награду.
let chestSkipRequested = false;
let chestRouletteActive = false;

function skipChestAnimation() {
    if (!chestRouletteActive) return;
    chestSkipRequested = true;
    const container = document.getElementById('roulette-container');
    if (container) { container.classList.remove('spinning'); container.classList.add('hit'); }
}

function runChestRoulette({ isGold, winner }) {
    return new Promise(resolve => {
        chestSkipRequested = false;
        chestRouletteActive = true;
        const container = document.getElementById('roulette-container');
        const built = buildChestRouletteTrack({ isGold, winner });
        if (!container || !built) return resolve(false);
        const { track, winIndex } = built;

        container.classList.remove('hit');
        container.classList.add('spinning');
        // Задача 92: фигурка Деда Мороза едет один проход за прокрут — сбрасываем
        // анимацию, иначе повторная прокрутка её не перезапустит.
        const santa = document.getElementById('ny-santa-img') ||
            container.querySelector('.ny-santa-img');
        if (santa) { santa.style.animation = 'none'; void santa.offsetWidth; santa.style.animation = ''; }
        // Золотой сундук — Дед Мороз крупнее и с золотым свечением (только вид).
        if (container && container.classList) container.classList.toggle('is-gold', Boolean(isGold));
        container.style.display = 'block';
        const caption = document.getElementById('roulette-caption');
        if (caption) caption.textContent = 'Открываем кейс…';
        void container.offsetWidth;             // фиксируем вёрстку до измерений

        const firstCell = track.firstElementChild;
        const itemWidth = (firstCell && firstCell.getBoundingClientRect().width) || ROULETTE_ITEM_FALLBACK;
        const windowEl = track.parentElement;
        const windowWidth = (windowEl && windowEl.getBoundingClientRect().width) || 340;
        // Центр выигрышной ячейки должен совпасть с центром окна.
        const target = Math.max(0, winIndex * itemWidth - (windowWidth / 2 - itemWidth / 2));

        let lastCell = -1, lastTickAt = 0;
        const startedAt = performance.now();
        const frame = now => {
            const progress = Math.min((now - startedAt) / ROULETTE_SPIN_MS, 1);
            const eased = 1 - Math.pow(1 - progress, 4);   // резкий разгон → долгое торможение
            const offset = target * eased;
            track.style.transform = `translateX(-${offset}px)`;

            const cell = Math.round((offset + windowWidth / 2) / itemWidth);
            if (cell !== lastCell) {
                lastCell = cell;
                if (now - lastTickAt > ROULETTE_MIN_TICK_MS) {
                    lastTickAt = now;
                    playSound('click');
                }
            }

            if (progress < 1 && !chestSkipRequested) { requestAnimationFrame(frame); return; }

            chestRouletteActive = false;
            track.style.transform = `translateX(-${target}px)`;
            container.classList.remove('spinning');
            container.classList.add('hit');
            const winner = track.querySelector('[data-win="1"]');
            if (winner) winner.classList.add('win', 'hit');
            if (caption) caption.textContent = 'Ваша награда!';
            try { tg.HapticFeedback && tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
            playSound('win');
            resolve(true);
        };
        requestAnimationFrame(frame);
    });
}

// Сундуки открыты всем, как только сервер снял техработы (can_play: true).
// Задача 67: сундуки открыты всем, как и вся игра. Сообщение оставили на случай,
// если сервер когда-нибудь ответит «нельзя» по другой причине (например, бан).
const CHEST_MAINTENANCE_ALERT = 'Кейсы сейчас недоступны. Попробуйте позже.';

function chestAccessGranted() {
    // Задача 71: во время техработ играть нельзя (кроме админа). Сервер всё
    // равно ответит 403, но лучше не отправлять запрос вовсе.
    return canPlay || isAdmin;
}

async function openChest(type) {
    if (isProcessing) return;
    if (!chestAccessGranted()) return tg.showAlert(CHEST_MAINTENANCE_ALERT);
    const isGold = type === 'gold';
    if (isGold && keys <= 0) return tg.showAlert("У вас нет ключей!");
    isProcessing = true;

    // 1) Вспышка и запрос к серверу идут одновременно: награда уже известна,
    //    но баланс ещё НЕ тронут.
    const flashPromise = playChestFlash(1000);
    let data = null;
    try {
        const response = await fetch(`${API_URL}/api/open_chest`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData, chest_type: isGold ? 'gold' : 'normal',
                                   request_id: requestId() })
        });
        data = await response.json().catch(() => ({}));
        if (!response.ok) {
            isProcessing = false;
            const flashEl = document.getElementById('chest-flash');
            if (flashEl) flashEl.classList.remove('active');
            // 403 — техработы; 503 — не применена миграция chest_claims. Пишем
            // понятную причину, чтобы админ сразу видел, что чинить.
            if (response.status === 403) return tg.showAlert(CHEST_MAINTENANCE_ALERT);
            return tg.showAlert(data.detail || "Кейс перезаряжается!");
        }
    } catch (e) {
        isProcessing = false;
        document.getElementById('chest-flash').classList.remove('active');
        return tg.showAlert("Ошибка соединения");
    }

    // Ключ за попытку списан сразу, коины из награды — только после «Забрать».
    keys = Number(data.new_keys) || 0;
    if (data.last_chest) lastChestTime = Number(data.last_chest);
    const rewardCoins = Number(data.reward_coins) || 0;
    const rewardKeys = Number(data.reward_keys) || 0;
    const isKey = rewardKeys > 0;
    // Капсула (если выпала) — отдельная награда вдобавок к коинам/ключу.
    // Начисление всё равно только по «Забрать», здесь мы её лишь показываем.
    const rewardItem = String(data.reward_item || '');
    const rewardItemAmount = Number(data.reward_item_amount) || 0;
    const hasCapsule = rewardItem === CHEST_CAPSULE_ITEM && rewardItemAmount > 0;
    chestPendingItem = hasCapsule ? { itemId: rewardItem, amount: rewardItemAmount } : null;
    // Баланс меняется ТОЛЬКО по кнопке «Забрать». Сервер всегда присылает
    // claim_id: число (строка в chest_claims) или строку «mem-…» (награда ждёт
    // в памяти процесса, если таблицы нет). Никакого «начислили сразу».
    chestRewardCredited = data.credited === true;
    if (chestRewardCredited) {
        // Задача 60: НЕ «|| 0». Если сервер не прислал new_balance, старая
        // запись обнуляла баланс прямо на глазах у игрока (0 в шапке).
        const credited = Number(data.new_balance);
        if (Number.isFinite(credited)) { balance = credited; balanceKnown = true; }
    }
    // claim_id не приводим к Number: строковый id «mem-…» отправится как есть.
    pendingChestClaimId = data.claim_id != null ? data.claim_id : null;
    updateUI();
    isProcessing = false;

    document.getElementById('chest-buttons').style.display = 'none';
    const winModal = document.getElementById('chest-win-modal');
    if (winModal) winModal.classList.remove('active');

    // Вспышка длится ровно 1 секунду — и только после неё появляется рулетка.
    // В подсвеченной ячейке — главная награда: капсула, если она выпала.
    const winner = hasCapsule ? { kind: 'capsule', amount: rewardItemAmount }
        : (isKey ? { kind: 'key', amount: 0 } : { kind: 'coin', amount: rewardCoins });
    await flashPromise;
    // Задача 70: если игрок ушёл из аппки во время прокрута (вкладка скрыта),
    // не держим награду до кнопки — сервер зачислит её сам при следующем заходе
    // через /api/chest_pending_claim. Здесь просто не запускаем долгую анимацию.
    if (document.visibilityState === 'hidden') {
        pendingChestClaimId = data.claim_id != null ? data.claim_id : null;
        return;
    }
    await runChestRoulette({ isGold, winner });
    // Небольшая пауза: игрок должен увидеть, что ячейка встала под меткой и
    // подсветилась, а уже потом поверх открывается окно награды.
    await new Promise(r => setTimeout(r, 700));

    const iconEl = document.getElementById('chest-win-icon');
    const textEl = document.getElementById('chest-win-text');
    if (iconEl) {
        iconEl.innerHTML = hasCapsule
            ? `<img class="cap-img" src="${CHEST_CAPSULE_IMG}" alt="капсула">`
            : (isKey ? '🔑' : COIN_IMG);
    }
    if (textEl) {
        // Показываем ВСЁ, что лежит в сундуке: и капсулу, и коины/ключ.
        const parts = [];
        if (isKey) parts.push('🔑 Золотой ключ');
        if (rewardCoins > 0) parts.push(coinAmount(rewardCoins));
        if (hasCapsule) parts.push(chestCapsuleText(rewardItemAmount));
        textEl.innerHTML = parts.length
            ? `Вы получили ${parts.join(' и ')}`
            : `Вы получили ${coinAmount(rewardCoins)}`;
    }
    if (winModal) winModal.classList.add('active');
}

async function claimChestReward() {
    // Начисление награды — здесь, а не при открытии сундука.
    if (isProcessing) return;
    if (!chestAccessGranted()) return tg.showAlert(CHEST_MAINTENANCE_ALERT);
    const claimId = pendingChestClaimId;
    if (claimId == null) {
        // Сервер не выдал claim_id — забирать нечего, но и не врём про баланс.
        hideChestRoulette();
        return;
    }

    const btn = document.getElementById('chest-claim-btn');
    isProcessing = true;
    if (btn) { btn.disabled = true; btn.innerText = 'Забираем…'; }
    try {
        const res = await fetch(`${API_URL}/api/claim_chest`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData, claim_id: claimId })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            // Окно не закрываем: игрок нажмёт «Забрать» ещё раз.
            tg.showAlert(data.detail || "Не удалось забрать награду");
            return;
        }
        // Задача 60: без «|| 0» — иначе отсутствие поля в ответе = 0 коинов.
        const chestBalance = Number(data.new_balance);
        if (Number.isFinite(chestBalance)) { balance = chestBalance; balanceKnown = true; }
        const chestKeys = Number(data.new_keys);
        if (Number.isFinite(chestKeys)) keys = chestKeys;
        // Капсула приходит в инвентаре ответа — обновляем сразу, чтобы её было
        // видно в профиле без перезагрузки.
        if (Array.isArray(data.inventory)) inventory = data.inventory;
        else if (data.reward_item && Number(data.reward_item_amount) > 0 && chestPendingItem) {
            for (let i = 0; i < chestPendingItem.amount; i++) inventory.push(chestPendingItem.itemId);
        }
        updateUI();
        playSound('win');
    } catch (e) {
        console.error("Ошибка начисления сундука", e);
        tg.showAlert("Ошибка соединения");
        return;
    } finally {
        isProcessing = false;
        if (btn) { btn.disabled = false; btn.innerText = 'Забрать'; }
    }
    hideChestRoulette();
}

// ================= КЕЙС AG (задача 127) =================
// Платный кейс из задания: 1500 коинов за открытие. Призы и шансы приходят с
// сервера (/api/case_info), поэтому витрина не может разойтись с игрой.
// Каждый приз разыгрывается ОТДЕЛЬНЫМ броском — за открытие может выпасть и
// капсула, и коины сразу (сервер возвращает список).
const CASE_INFO_TTL_MS = 5 * 60 * 1000;
let caseInfo = null, caseInfoAt = 0, caseOpening = false;

function caseWait(ms) { return new Promise(resolve => setTimeout(resolve, Math.max(0, ms))); }

function caseItemIcon(itemId) {
    const file = INV_IMAGE_FALLBACK[itemId];
    return file ? miniappAsset(file) : '';
}

// Задача 128: монета в кейсе — НАША (coin.png), а не жёлтый эмодзи 🪙.
// Заказчик: «почему монета жёлтая, а не нашего производства — пофикси».
function caseCoinImg(cls) {
    return `<img class="coin-img ${cls || 'case-coin'}" src="${COIN_IMG_SRC}" alt="коин">`;
}

function caseFormatCoins(amount) {
    return formatCoins(amount);
}

function casePrizeName(reward) {
    // Монета рисуется картинкой (coin.png), эмодзи тут не нужен.
    if (reward.kind === 'coins') return caseFormatCoins(reward.amount);
    return String(reward.title || '').replace(/\s*капсула$/i, '');
}

function renderCasePrizes(table) {
    const box = document.getElementById('case-prizes');
    if (!box || !table || !Array.isArray(table.rewards)) return;
    // Проценты не показываем — это внутренняя информация. В карточке только
    // картинка и название, у монеты — сумма.
    box.innerHTML = table.rewards.map(reward => {
        const isCapsule = reward.kind === 'capsule';
        const amount = Number(reward.amount) || 0;
        const isJackpot = !isCapsule && amount >= 50000;
        const pic = isCapsule
            ? `<img class="case-prize-img" src="${caseItemIcon(reward.item_id)}" alt="">`
            : caseCoinImg('case-prize-img case-coin');
        const name = isCapsule ? casePrizeName(reward) : caseFormatCoins(amount);
        const cls = `case-prize${isCapsule ? '' : ' case-prize--coin'}${isJackpot ? ' case-prize--jackpot' : ''}`;
        return `<div class="${cls}">${pic}<span class="case-prize-name">${name}</span></div>`;
    }).join('');
}

// Один приз — один блок. Пусто показываем монетой с нулём.
function caseOnePrizeHtml(data) {
    const rewards = (data && Array.isArray(data.rewards)) ? data.rewards : [];
    if (!rewards.length) {
        return `<div class="case-win case-win--single">${caseCoinImg('case-win-coin')}`
            + `<b>0</b><span class="case-win-sub">пусто</span></div>`;
    }
    const reward = rewards[0];
    if (reward.kind === 'capsule') {
        const title = String(reward.title || casePrizeName(reward));
        return `<div class="case-win case-win--single">`
            + `<img src="${caseItemIcon(reward.item_id)}" alt=""><b>${title}</b>`
            + `<span class="case-win-sub">в кармане</span></div>`;
    }
    const amount = Number(reward.amount) || 0;
    return `<div class="case-win case-win--single">${caseCoinImg('case-win-coin')}`
        + `<b>${caseFormatCoins(amount)}</b>`
        + `<span class="case-win-sub">${amount > 0 ? 'на баланс' : 'пусто'}</span></div>`;
}

function caseSpawnShards() {
    const box = document.getElementById('case-shards');
    if (!box) return;
    const icons = ['💊', 'coin', '💎', '♦️', '⚱️', '🌌'];
    box.innerHTML = '';
    for (let i = 0; i < 16; i++) {
        const el = document.createElement('span');
        const icon = icons[i % icons.length];
        if (icon === 'coin') {
            const img = document.createElement('img');
            img.src = COIN_IMG_SRC;
            img.alt = '';
            img.className = 'coin-img case-shard-coin';
            el.appendChild(img);
        } else {
            el.textContent = icon;
        }
        const angle = (Math.PI * 2 * i) / 16 + (Math.random() - 0.5) * 0.35;
        const dist = 75 + Math.random() * 65;
        el.style.setProperty('--x', `${Math.round(Math.cos(angle) * dist)}px`);
        el.style.setProperty('--y', `${Math.round(Math.sin(angle) * dist + 28)}px`);
        el.style.setProperty('--r', `${Math.round((Math.random() * 2 - 1) * 320)}deg`);
        el.style.setProperty('--d', `${(Math.random() * 0.14).toFixed(2)}s`);
        box.appendChild(el);
    }
}

// ================= ВНУТРЕННЯЯ ВКЛАДКА КЕЙСА (задача 128) =================
// В списке кейсов остаётся только вход («AG CASE · 1500»), а сам кейс с призами
// живёт на отдельном экране внутри вкладки — как просил заказчик.
function openCaseView() {
    const main = document.getElementById('chests-main');
    const view = document.getElementById('case-view');
    if (main) main.hidden = true;
    if (view) view.hidden = false;
    const tab = document.getElementById('tab-chests');
    if (tab && tab.scrollTo) tab.scrollTo({ top: 0, behavior: 'auto' });
    loadCaseInfo();
}

function closeCaseView() {
    const main = document.getElementById('chests-main');
    const view = document.getElementById('case-view');
    if (view) view.hidden = true;
    if (main) main.hidden = false;
}

async function loadCaseInfo(force) {
    if (!force && caseInfo && Date.now() - caseInfoAt < CASE_INFO_TTL_MS) {
        renderCasePrizes(caseInfo);
        return caseInfo;
    }
    try {
        const res = await fetch(`${API_URL}/api/case_info?initData=${encodeURIComponent(tg.initData || '')}`);
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && Array.isArray(data.rewards)) {
            caseInfo = data;
            caseInfoAt = Date.now();
            renderCasePrizes(data);
        }
    } catch (e) {
        console.warn('Кейс: витрина не загрузилась', e);
    }
    return caseInfo;
}

let caseAutoCloseTimer = 0;
let casePendingReward = null;

function caseApplyPendingReward() {
    if (!casePendingReward) return;
    const pending = casePendingReward;
    casePendingReward = null;
    if (Number.isFinite(pending.newBalance)) {
        balance = pending.newBalance;
        balanceKnown = true;
    }
    if (Array.isArray(pending.inventory)) {
        inventory = pending.inventory;
    }
    updateUI();
}

function closeCaseModal() {
    if (caseAutoCloseTimer) {
        clearTimeout(caseAutoCloseTimer);
        caseAutoCloseTimer = 0;
    }
    caseApplyPendingReward();
    const modal = document.getElementById('case-modal');
    const card = document.getElementById('case-modal-card');
    const stage = document.getElementById('case-stage');
    const result = document.getElementById('case-result');
    const shards = document.getElementById('case-shards');
    if (modal) { modal.classList.remove('show'); modal.setAttribute('aria-hidden', 'true'); }
    if (card) card.classList.remove('is-revealed');
    if (stage) stage.classList.remove('is-shaking', 'is-burst');
    if (shards) shards.innerHTML = '';
    if (result) { result.classList.remove('show'); result.innerHTML = ''; }
    caseOpening = false;
    caseSetOpenBusy(false);
}

// Блокируем кнопку «Открыть» на время запроса: двойной тап не должен улетать
// в сервер дважды (там ещё и лимит 0.25 с — игрок получил бы 429).
function caseSetOpenBusy(busy) {
    const btn = document.getElementById('case-open-btn');
    if (!btn) return;
    btn.disabled = Boolean(busy);
    btn.classList.toggle('is-waiting', Boolean(busy));
}

async function openAgCase() {
    if (caseOpening) return;
    const price = Number(caseInfo && caseInfo.price) || 1500;
    if (balanceKnown && balance < price) {
        return tg.showAlert(`Кейс стоит ${formatCoins(price)} коинов, у вас ${formatCoins(balance)}. Не хватает ${formatCoins(price - balance)}`);
    }
    if (caseAutoCloseTimer) {
        clearTimeout(caseAutoCloseTimer);
        caseAutoCloseTimer = 0;
    }
    caseApplyPendingReward();

    const modal = document.getElementById('case-modal');
    const card = document.getElementById('case-modal-card');
    const stage = document.getElementById('case-stage');
    const result = document.getElementById('case-result');
    const shards = document.getElementById('case-shards');
    caseOpening = true;
    caseSetOpenBusy(true);
    if (card) card.classList.remove('is-revealed');
    if (shards) shards.innerHTML = '';
    if (result) { result.classList.remove('show'); result.innerHTML = ''; }
    if (stage) {
        stage.classList.remove('is-burst', 'is-shaking');
        void stage.offsetWidth;
        stage.classList.add('is-shaking');
    }
    if (modal) { modal.classList.add('show'); modal.setAttribute('aria-hidden', 'false'); }
    playSound('click');

    const started = Date.now();
    let data = null, errorText = '';
    try {
        const res = await fetch(`${API_URL}/api/open_case`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData, request_id: requestId() })
        });
        data = await res.json().catch(() => ({}));
        if (!res.ok) errorText = data.detail || 'Не удалось открыть кейс';
    } catch (e) {
        console.error('Кейс: ошибка запроса', e);
        errorText = 'Ошибка соединения';
    }

    // Фаза 1: заряд и тряска кейса (~880 мс) → Фаза 2: вспышка/лучи/волна + разлёт осколков (~520 мс).
    await caseWait(880 - (Date.now() - started));
    if (stage) { stage.classList.remove('is-shaking'); stage.classList.add('is-burst'); }

    if (errorText) {
        if (stage) stage.classList.remove('is-burst');
        if (card) card.classList.add('is-revealed');
        if (result) {
            result.innerHTML = `<div class="case-result-title">Не вышло</div>`
                + `<div class="case-error">${errorText}</div>`;
            result.classList.add('show');
        }
        caseOpening = false;
        caseSetOpenBusy(false);
        caseAutoCloseTimer = setTimeout(() => { closeCaseModal(); }, 2200);
        return;
    }

    caseSpawnShards();
    await caseWait(520);

    // Фаза 3: плавно схлопываем пустую сцену и показываем выпавший приз;
    // через 2 секунды автоматически обновляем баланс/инвентарь и закрываем окно.
    const newBalance = Number(data && data.new_balance);
    casePendingReward = {
        newBalance: Number.isFinite(newBalance) ? newBalance : NaN,
        inventory: (data && Array.isArray(data.inventory)) ? data.inventory : null
    };
    playSound('win');

    if (card) card.classList.add('is-revealed');
    if (result) {
        result.innerHTML = `<div class="case-result-title">Выпало</div>`
            + caseOnePrizeHtml(data)
            + `<div class="case-auto-bar" aria-hidden="true"><i></i></div>`;
        result.classList.add('show');
    }
    caseOpening = false;
    caseAutoCloseTimer = setTimeout(() => {
        closeCaseModal();
    }, 2000);
}


// ================= МАГАЗИН =================
// Если сервер хоть раз ответил «тираж списать не удалось» (RLS / нет миграции),
// не показываем «Осталось: X из Y» до перезапуска приложения: число в базе в
// этот момент уже не соответствует проданному, и показывать его — врать.
let shopStockUnreliable = false;
// Распроданные предметы (приходят с сервера): витрина должна сказать
// «Всё распродано», а не «Магазин пуст» — иначе это выглядит как поломка.
let shopSoldOut = [];

// Задача 43: кэш витрины. Раньше магазин при каждом входе на вкладку заново
// показывал «Загрузка магазина…» и ждал сеть (на бесплатном Render — до
// нескольких секунд). Теперь последний ответ рисуется СРАЗУ, а сеть обновляет
// его в фоне: карточки «раскрываются» мгновенно.
const SHOP_CACHE_KEY = 'aura_shop_cache_v1';
const SHOP_CACHE_TTL_MS = 5 * 60 * 1000;

function readShopCache() {
    try {
        const raw = localStorage.getItem(SHOP_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || !parsed.items) return null;
        return parsed;
    } catch (e) { return null; }
}

function writeShopCache(payload) {
    try {
        localStorage.setItem(SHOP_CACHE_KEY, JSON.stringify({
            at: Date.now(), items: payload.items,
            inventory_items: payload.inventory_items || [],
            sold_out: payload.sold_out || [], passive_rates: payload.passive_rates || null,
        }));
    } catch (e) { /* приватный режим — просто не кэшируем */ }
}

// Применяет ответ сервера (и кэш) к локальным данным магазина.
function applyShopPayload(data) {
    shopSoldOut = Array.isArray(data.sold_out) ? data.sold_out : [];
    if (data.passive_rates && typeof data.passive_rates === 'object') {
        passiveRates = Object.assign({}, passiveRates, data.passive_rates);
    }
    INVENTORY_ITEMS = {};
    (data.inventory_items || []).forEach(item => {
        INVENTORY_ITEMS[item.id] = {
            name: item.name,
            shortName: item.short_name,
            emoji: item.emoji,
            shopImage: item.shop_image,
            inventoryImage: item.inventory_image,
        };
    });
    SHOP_ITEMS = {};
    (data.items || []).forEach(item => {
        SHOP_ITEMS[item.id] = {
            name: item.name,
            shortName: item.short_name,
            emoji: item.emoji,
            price: Number(item.price),
            shopImage: item.shop_image,
            inventoryImage: item.inventory_image,
            dailyLimit: item.daily_limit,
            unlimited: Boolean(item.unlimited),
            stock: item.unlimited || item.stock == null ? null : Number(item.stock),
            stockReady: !item.unlimited && item.stock_ready !== false && !shopStockUnreliable,
            stockTotal: item.unlimited ? null
                : ((item.stock_total != null ? item.stock_total : item.total_limit) == null
                    ? null
                    : Number(item.stock_total != null ? item.stock_total : item.total_limit))
        };
    });
    shopItemsLoaded = (data.items || []).length > 0;
}

async function loadShopItems() {
    // Мгновенная отрисовка из кэша: вкладка не «думает» ни секунды.
    if (!shopItemsLoaded) {
        const cached = readShopCache();
        if (cached) {
            applyShopPayload(cached);
            renderShop();
            updateUI();
        }
    }
    try {
        const response = await fetch(`${API_URL}/api/shop_items`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail || "Не удалось загрузить магазин");
        applyShopPayload(data);
        writeShopCache(data);
        shopItemsLoaded = true;
    } catch (e) {
        console.error("Ошибка загрузки магазина", e);
        shopItemsLoaded = false;
    }
    renderShop();
    updateUI();
}

// Сколько коинов в час приносит капсула — мелкая подпись под ценой.
// Ставки живут на сервере (PASSIVE_INCOME_RATES в api.py) и приходят в профиле.
function passiveIncomeLabel(itemId) {
    const rate = Number(passiveRates[itemId] || 0);
    if (!(rate > 0)) return '';
    const value = formatPassiveRate(rate);
    return `<small class="shop-income">приносит ${value} ${COIN_IMG}/час</small>`;
}

let shopBuyQty = 1;
let shopLastBuyTapAt = 0;
let shopBuyQueue = [];
let shopBuyDraining = false;

function setShopBuyQty(qty) {
    const n = [1, 5, 10].includes(Number(qty)) ? Number(qty) : 1;
    shopBuyQty = n;
    document.querySelectorAll('#shop-qty-bar .shop-qty-btn').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.qty) === n);
    });
    document.querySelectorAll('.shop-item[data-item]').forEach(card => {
        const id = card.dataset.item;
        const item = SHOP_ITEMS[id];
        const btn = card.querySelector('.buy-btn');
        if (btn && item) {
            btn.textContent = n > 1 ? `Купить ×${n}` : 'Купить';
        }
    });
}

function renderShop() {
    const grid = document.getElementById('shop-grid');
    if (!grid) return;
    const ids = Object.keys(SHOP_ITEMS);
    if (ids.length === 0) {
        const emptyText = !shopItemsLoaded ? "Магазин недоступен"
            : (shopSoldOut.length > 0 ? "Всё распродано" : "Магазин пуст");
        grid.innerHTML = `<div class="inv-empty">${emptyText}</div>`;
        return;
    }
    const btnLabel = shopBuyQty > 1 ? `Купить ×${shopBuyQty}` : 'Купить';
    grid.innerHTML = ids.map(itemId => {
        const item = SHOP_ITEMS[itemId];
        const hasStock = item.stock != null && item.stockTotal != null && item.stockReady !== false;
        if (hasStock && item.stock <= 0) return '';
        const stockText = item.unlimited ? '' : (hasStock
            ? `<small class="shop-stock${item.stock <= Math.max(1, Math.round(item.stockTotal * 0.1)) ? ' low' : ''}">Осталось: ${formatCoins(item.stock)} из ${formatCoins(item.stockTotal)}</small>`
            : (item.stockTotal != null ? `<small class="shop-stock muted">Остаток уточняется</small>` : ''));
        const image = shopImageFor(itemId, item);
        const art = image
            ? `<div class="shop-art"><img src="${image}" alt="${escapeHtml(item.name)}" loading="lazy"></div>`
            : `<div class="item-icon">${item.emoji || '💊'}</div>`;
        return `
            <article class="shop-item" data-item="${itemId}">
                ${art}
                <h3>${item.name}</h3>
                <p>${coinAmount(item.price)}</p>
                ${passiveIncomeLabel(itemId)}
                ${stockText}
                <button class="buy-btn" onclick="buyItem('${itemId}')">${btnLabel}</button>
            </article>
        `;
    }).join('');
}

let shopRefreshTimer = null;
function scheduleShopRefresh(delay) {
    if (shopRefreshTimer) clearTimeout(shopRefreshTimer);
    shopRefreshTimer = setTimeout(() => {
        shopRefreshTimer = null;
        if (!shopBuyDraining && !shopBuyQueue.length && typeof loadShopItems === 'function') {
            loadShopItems();
        }
    }, delay || 1500);
}

// Обновляем одну карточку на месте: остаток, «распродано» и короткий «✓».
function patchShopCard(itemId) {
    const card = document.querySelector(`.shop-item[data-item="${itemId}"]`);
    const item = SHOP_ITEMS[itemId];
    if (!card || !item) return;
    const hasStock = item.stock != null && item.stockTotal != null && item.stockReady !== false;
    if (hasStock && item.stock <= 0) { card.remove(); return; }
    const stockEl = card.querySelector('.shop-stock');
    if (stockEl && hasStock) {
        stockEl.textContent = `Осталось: ${formatCoins(item.stock)} из ${formatCoins(item.stockTotal)}`;
        stockEl.classList.toggle('low', item.stock <= Math.max(1, Math.round(item.stockTotal * 0.1)));
    }
    card.classList.remove('just-bought');
    void card.offsetWidth;              // перезапуск CSS-анимации «✓»
    card.classList.add('just-bought');
}

async function buyItem(itemId) {
    // Защита от случайного двойного тапа в пределах 140 мс, но без блокировки на 3–5 секунд!
    const now = Date.now();
    if (isProcessing && (now - shopLastBuyTapAt) < 140) return;
    shopLastBuyTapAt = now;
    const item = SHOP_ITEMS[itemId];
    if (!item) return tg.showAlert("Неизвестный товар");
    const qty = Math.max(1, Number(shopBuyQty) || 1);
    const unitPrice = Number(item.price) || 0;
    const buyPrice = unitPrice * qty;
    if (balance < buyPrice) return tg.showAlert("Недостаточно коинов!");
    const stockBefore = (item.stock != null) ? item.stock : null;
    if (stockBefore != null && item.stockReady !== false && stockBefore < qty) {
        return tg.showAlert(`Осталось только ${stockBefore} шт.`);
    }
    const balanceBefore = balance;
    // Оптимистично: баланс, инвентарь и остаток меняются мгновенно в момент клика.
    balance = balanceBefore - buyPrice;
    balanceKnown = true;
    for (let i = 0; i < qty; i += 1) inventory.push(itemId);
    if (stockBefore != null && stockBefore >= qty && item.stockReady !== false) {
        item.stock = stockBefore - qty;
    }
    updateUI();
    patchShopCard(itemId);
    playSound('click');

    // Ставим покупку в фоновую очередь: игрок может сразу жать «Купить» дальше без ожидания сети!
    shopBuyQueue.push({ itemId, qty, buyPrice, balanceBefore, stockBefore, reqId: requestId() });
    if (shopBuyDraining) return;
    shopBuyDraining = true;
    isProcessing = true;
    try {
        while (shopBuyQueue.length) {
            const job = shopBuyQueue.shift();
            const curItem = SHOP_ITEMS[job.itemId];
            try {
                const res = await fetch(`${API_URL}/api/buy_item`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        initData: tg.initData,
                        item_id: job.itemId,
                        quantity: job.qty,
                        request_id: job.reqId,
                    })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    // Откатываем сбойную покупку и очищаем оставшиеся из очереди, чтобы не плодить ошибки.
                    shopBuyQueue = [];
                    const balanceBefore = job.balanceBefore;
                    balance = balanceBefore;
                    if (curItem && job.stockBefore != null) curItem.stock = job.stockBefore;
                    for (let i = 0; i < job.qty; i += 1) {
                        const idx = inventory.lastIndexOf(job.itemId);
                        if (idx !== -1) inventory.splice(idx, 1);
                    }
                    updateUI();
                    patchShopCard(job.itemId);
                    tg.showAlert(data.detail || "Не удалось купить предмет");
                    if (res.status === 400 || res.status === 403) loadShopItems();
                    break;
                }
                // Синхронизируемся с сервером только когда вся очередь завершена (чтобы не дёргать баланс назад).
                if (!shopBuyQueue.length) {
                    const shopBalance = Number(data.new_balance);
                    if (Number.isFinite(shopBalance)) { balance = shopBalance; balanceKnown = true; }
                    if (Array.isArray(data.inventory)) inventory = data.inventory;
                }
                if (curItem) {
                    if (!data.unlimited) {
                        if (data.stock_ready === false) shopStockUnreliable = true;
                        else if (data.stock_ready === true) shopStockUnreliable = false;
                    }
                    if (!shopBuyQueue.length && data.stock != null) curItem.stock = Number(data.stock);
                    curItem.stockReady = data.stock_ready !== false && !shopStockUnreliable;
                }
                updateUI();
                patchShopCard(job.itemId);
                scheduleShopRefresh(1500);
            } catch (e) {
                console.error("Ошибка покупки", e);
                shopBuyQueue = [];
                balance = job.balanceBefore;
                if (curItem && job.stockBefore != null) curItem.stock = job.stockBefore;
                updateUI();
                patchShopCard(job.itemId);
                tg.showAlert("Ошибка соединения");
                break;
            }
        }
    } finally {
        shopBuyDraining = false;
        isProcessing = false;
    }
}

// ================= АПГРЕЙД (TONGRADER style) =================
function upgradePrice(itemId) {
    const item = SHOP_ITEMS[itemId];
    const price = Number(item && item.price);
    return Number.isFinite(price) && price > 0 ? price : (UPGRADE_FALLBACK_PRICES[itemId] || 500);
}

const UPGRADE_ITEM_NAMES = {
    capsule: 'Обычная капсула', uniq_capsule: 'Уникальная капсула', ruby: 'Рубиновая капсула',
    diamond: 'Алмазная капсула', galactic: 'Галактическая капсула',
};

function upgradeItemName(itemId) {
    const item = SHOP_ITEMS[itemId];
    if (item && item.name) return item.name;
    if (UPGRADE_ITEM_NAMES[itemId]) return UPGRADE_ITEM_NAMES[itemId];
    return 'Коины';
}

function upgradeItemEmoji(itemId) {
    const item = SHOP_ITEMS[itemId];
    if (item && item.emoji) return item.emoji;
    const found = UPGRADE_ITEM_CATALOG.find(entry => entry.id === itemId);
    if (found) return found.emoji;
    return itemId === 'coin' ? '💰' : '💊';
}

function formatCoins(value) {
    const number = Math.max(0, Math.round(Number(value) || 0));
    return number.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function countItem(itemId) { return inventory.filter(item => item === itemId).length; }

function upgradeSourceValue() {
    const amount = Math.max(0, Number(upgradeFromAmount) || 0);
    return upgradeFrom === 'coin' ? Math.round(amount) : upgradePrice(upgradeFrom) * Math.round(amount);
}

function upgradeTargetValue(fromValue) {
    const base = fromValue === undefined ? upgradeSourceValue() : fromValue;
    if (upgradeTarget.kind === 'item') return upgradePrice(upgradeTarget.value);
    if (upgradeTarget.kind === 'chance') {
        const chance = Number(upgradeTarget.value) / 100;
        return chance > 0 ? base / chance : 0;
    }
    return base * Number(upgradeTarget.value);
}

// ================= ШАНС: ФИКСИРОВАННАЯ ТАБЛИЦА =================
// Шанс = 90 / X — ОДНА формула и для кнопок, и для «своего» множителя.
// Честный шанс был бы 100 / X; 90 / X — те же 10% в пользу игры, но игрок
// может проверить любое число на калькуляторе: x1.75 → 51.43%, x3.7 → 24.32%.
// Знаменатель приходит с сервера (economy.upgrade.chance_numerator).
const UPGRADE_MULT_CHANCES = { 1.12: 80.36, 1.35: 66.67, 1.55: 58.06, 1.75: 51.43, 20: 4.5, 50: 1.8 };
const UPGRADE_MULT_MIN = 1.12;
const UPGRADE_MULT_MAX = 50;
// Дом-эдж и админский множитель приходят с сервера (/api/user → economy.upgrade).
let upgradeEconomy = { house_edge: 1, chance_factor: 1, numerator: 90 };

function upgradeMultChance(mult) {
    const value = Number(mult);
    if (!Number.isFinite(value) || value <= 0) return 0;
    const numerator = Number(upgradeEconomy.numerator) > 0 ? Number(upgradeEconomy.numerator) : 90;
    // 90 / X, с тем же зажимом, что на сервере (0.5…95%).
    return Math.round(Math.max(0.5, Math.min(95, numerator / value)) * 100) / 100;
}

// Сырой шанс: для множителя — 90/X, для «цели по проценту» и капсул —
// отношение стоимостей (там нет сетки множителей).
function upgradeRawChance(fromValue, toValue) {
    if (upgradeTarget.kind === 'mult' && upgradeTarget.value !== undefined) {
        const fixed = upgradeMultChance(upgradeTarget.value);
        if (fixed > 0) return fixed;
    }
    if (!(fromValue > 0) || !(toValue > 0)) return 0;
    return (fromValue / toValue) * 100;
}

function upgradeChanceFor(fromValue, toValue) {
    return Math.min(UPGRADE_MAX_CHANCE, upgradeRawChance(fromValue, toValue));
}

function upgradeChance() { return upgradeRawChance(upgradeSourceValue(), upgradeTargetValue()); }

// ================= ДОМ-ЭДЖ =================
// Числа приходят с сервера и применяются ко ВСЕМ (больше нет «с баланса 1000
// играем хуже»): круг обязан показывать ровно тот шанс, по которому решает
// сервер, иначе игрок видит не то, что произошло.
function upgradeHouseEdgeFactor() {
    const edge = Number(upgradeEconomy.house_edge);
    return Number.isFinite(edge) && edge > 0 ? edge : 1;
}

function upgradeChanceFactor() {
    const factor = Number(upgradeEconomy.chance_factor);
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

// Шанс, по которому реально играем (и который рисуем на круге).
function upgradeDisplayChance(raw) {
    const base = raw === undefined ? upgradeChance() : Number(raw);
    if (!Number.isFinite(base)) return 0;
    const value = base * upgradeHouseEdgeFactor() * upgradeChanceFactor();
    return Math.max(0, Math.min(100, Math.round(value * 100) / 100));
}

function upgradeChanceIsValid(chance) {
    return chance >= 0.5 && chance <= UPGRADE_MAX_CHANCE;
}

function upgradeRewardText(fromValue) {
    const base = fromValue === undefined ? upgradeSourceValue() : fromValue;
    if (upgradeTarget.kind === 'item') {
        return `${upgradeItemEmoji(upgradeTarget.value)} ${coinAmount(upgradePrice(upgradeTarget.value))}`;
    }
    return `${coinAmount(upgradeTargetValue(base))}`;
}

function upgradeOwned(itemId) { return itemId === 'coin' ? balance : countItem(itemId); }

function upgradeAmountLimits() {
    if (upgradeFrom === 'coin') return { min: UPGRADE_MIN_COINS, max: UPGRADE_MAX_COINS, step: 50 };
    const owned = Math.max(1, countItem(upgradeFrom));
    return { min: 1, max: Math.min(UPGRADE_MAX_CAPSULES, owned), step: 1 };
}

// Максимальная ставка, при которой выбранная цель ещё проходит проверку шанса.
// Для множителя ограничения нет: там шанс задаёт сам X (90/X), а не сумма.
function upgradeMaxBetForTarget() {
    if (upgradeTarget.kind !== 'item') return Infinity;
    const price = upgradePrice(upgradeTarget.value);
    return Math.max(0, Math.floor(price * UPGRADE_MAX_CHANCE / 100));
}

function upgradeCanStart() {
    const value = upgradeSourceValue();
    if (value <= 0) return false;
    if (upgradeFrom === 'coin') {
        if (upgradeFromAmount < UPGRADE_MIN_COINS || upgradeFromAmount > UPGRADE_MAX_COINS) return false;
        if (balance < upgradeFromAmount) return false;
    } else if (countItem(upgradeFrom) < upgradeFromAmount) {
        return false;
    }
    // Задача 54: шанс и «ХОЧУ» не могут быть «невалидными» — кнопка всегда живая.
    // Раньше при выбранном множителе, для которого UPGRADE_MULT_CHANCES не
    // содержит ключа (например свой X), кнопка молча гасла и выглядела как
    // «нажал — ничего не произошло, ставка не списалась».
    return true;
}

// Если капсул выбранного типа не осталось (например, после апгрейда) — уходим на коины.
function ensureUpgradeSourceValid() {
    // Пока идёт раунд, форма заморожена: ставка уже списана (и показана
    // списанной), поэтому нельзя «уводить» источник на коины или уменьшать
    // количество — подпись «Выигрыш» и круг разошлись бы с тем, что реально
    // ушло на сервер. После раунда renderUpgrade всё поправит сам.
    if (upgradeBusy) return;
    // Задача 110: капсулы больше не ставка — источник всегда коины. Даже если
    // в памяти остался старый выбор (страница жила с прошлой версии), форма
    // сама вернётся на коины.
    if (upgradeFrom !== 'coin') {
        upgradeFrom = 'coin';
        upgradeFromAmount = Math.min(UPGRADE_MAX_COINS,
            Math.max(Math.round(Number(upgradeFromAmount) || UPGRADE_MIN_COINS), UPGRADE_MIN_COINS));
    }
    if (upgradeFrom === 'coin') {
        upgradeFromAmount = Math.min(UPGRADE_MAX_COINS, Math.max(upgradeFromAmount, UPGRADE_MIN_COINS));
        return;
    }
    const owned = countItem(upgradeFrom);
    if (owned <= 0) {
        upgradeFrom = 'coin';
        upgradeFromAmount = Math.min(UPGRADE_MAX_COINS, Math.max(upgradeFromAmount, UPGRADE_MIN_COINS));
        document.querySelectorAll('.up-from-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.from === 'coin'));
        return;
    }
    upgradeFromAmount = Math.min(owned, UPGRADE_MAX_CAPSULES, Math.max(1, upgradeFromAmount));
}

function lockUpgradeChance(value) {
    const number = Number(value);
    upgradePlacedChance = Number.isFinite(number) && number > 0 ? number : null;
    // Фиксируем границу круга СРАЗУ, тем же числом, по которому сервер считал
    // вердикт: иначе зелёная зона какое-то время показывала бы локальный расчёт,
    // а стрелка останавливалась бы по серверному — расхождение на границе.
    if (upgradePlacedChance !== null) setUpgradeRingPercent(upgradePlacedChance);
}

function releaseUpgradeChance() {
    upgradePlacedChance = null;
}

function upgradeRingChance() {
    // Пока раунд не сыгран — показываем боевой шанс (с дом-эджем), чтобы круг
    // не «сжимался» в момент остановки стрелки.
    return upgradePlacedChance === null ? upgradeDisplayChance() : upgradePlacedChance;
}

// ОДНА формула угла на весь круг: и заливка (--p), и белая риска границы,
// и стрелка считают угол только отсюда. 0% — верх круга, дальше по часовой.
const UPGRADE_DEG_PER_PERCENT = 3.6;

function upgradeAngleForPercent(percent) {
    const value = Number(percent);
    const safe = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
    return safe * UPGRADE_DEG_PER_PERCENT;
}

// Ставит --p круга (границу зелёной зоны) по проценту.
// Дополнительно заливаем круг ИЗ JS тем же углом и явным `from 0deg`:
// так зона не зависит от того, какая версия style.css прилетела в кэш.
// Раньше в CSS стояло `from -90deg`, и круг был повёрнут на 90°: при шансе
// 50% зелёным оказывался ВЕРХ, а стрелка считала угол от верха — отсюда
// «на красном зашло / на зелёном не может».
function upgradeRingGradientCss(percent) {
    const circle = document.getElementById('up-circle');
    const win = !!circle && circle.classList.contains('win');
    const lose = !!circle && circle.classList.contains('lose');
    const deg = upgradeAngleForPercent(percent).toFixed(2) + 'deg';
    const green = lose ? 'rgba(34, 197, 94, 0.45)' : '#22c55e';
    const red = win ? 'rgba(239, 68, 68, 0.3)' : '#ef4444';
    return `conic-gradient(from 0deg, ${green} 0 ${deg}, ${red} ${deg} 360deg)`;
}

function setUpgradeRingGradient(percent) {
    const ring = document.getElementById('up-circle-ring');
    if (!ring) return;
    ring.style.background = upgradeRingGradientCss(percent);
}

function setUpgradeRingPercent(percent) {
    const circle = document.getElementById('up-circle');
    if (!circle) return;
    circle.style.setProperty('--p', upgradeAngleForPercent(percent).toFixed(2) + 'deg');
    setUpgradeRingGradient(percent);
}

// Выигрыш = бросок НЕ БОЛЬШЕ шанса (шанс 50%: бросок 22 — победа, 50 — тоже победа,
// 50.01 — проигрыш). Ровно то же правило на сервере: roll <= chance — победа.
// Функция одна на клиент, чтобы стрелка, дуга и текст не могли разойтись:
// зелёная зона на круге — это [0, шанс], и стрелка стоит на upgradeAngleForPercent(roll).
function upgradeRollWon(roll, chance) {
    // null/undefined/'' — это «броска нет», а не 0: Number(null) === 0 иначе
    // превращал отсутствие данных в «победу с шансом 0%».
    const isBlank = v => v === null || v === undefined || v === '';
    if (isBlank(roll) || isBlank(chance)) return null;
    const rollNumber = Number(roll);
    const chanceNumber = Number(chance);
    if (!Number.isFinite(rollNumber) || !Number.isFinite(chanceNumber)) return null;
    return rollNumber <= chanceNumber;
}

// Попал ли бросок в зелёную зону — для логов и проверки честности.
function upgradeRollInsideSector(roll, chance) {
    const won = upgradeRollWon(roll, chance);
    if (won === null) return null;
    const angle = upgradeAngleForPercent(roll);
    const sector = upgradeAngleForPercent(chance);
    // Зелёная зона — [0, шанс], граница включена: ровно так же, как считает
    // сервер (roll <= chance — победа) и как залит conic-gradient.
    return angle <= sector + 1e-9;
}

// Каким шансом реально играли. Сервер присылает и визуальный chance, и real_chance
// (для админов они совпадают): вердикт считается по real_chance, поэтому клиент
// обязан сверяться именно с ним, иначе «попал в сектор, а написали проигрыш».
function upgradeEffectiveChance(data, fallback) {
    const real = Number(data && data.real_chance);
    if (Number.isFinite(real) && real > 0) return real;
    const visual = Number(data && data.chance);
    if (Number.isFinite(visual) && visual > 0) return visual;
    const local = Number(fallback);
    return Number.isFinite(local) ? local : 0;
}

// Итог раунда крупной цифрой ПОД кругом. Элемент обычный (в потоке),
// поэтому он не может наехать на круг и на «ШАНС УСПЕХА».
function setUpgradeNet(html, state) {
    const el = document.getElementById('up-net');
    if (!el) return;
    // Пустое состояние — просто пустая строка: высота зарезервирована в CSS,
    // поэтому вёрстка не прыгает между раундами.
    el.className = 'up-net' + (state ? ' ' + state : '');
    el.innerHTML = html || '';
}

function clearUpgradeNet() {
    setUpgradeNet('', '');
}

function setUpgradeNetFromResult(won, data) {
    if (!data) { clearUpgradeNet(); return; }
    const emoji = (id) => upgradeItemEmoji(id);
    if (won) {
        const win = data.win_item === 'coin'
            ? `+${coinAmount(data.win_amount)}`
            : `+${Number(data.win_amount) || 1} ${emoji(data.win_item)}`;
        setUpgradeNet(win, 'win');
    } else {
        const lost = (data.item_from || upgradeFrom) === 'coin'
            ? `−${coinAmount(data.amount_from)}`
            : `−${Number(data.amount_from) || 0} ${emoji(data.item_from || upgradeFrom)}`;
        setUpgradeNet(lost, 'lose');
    }
}

function setUpgradeResult(text, state) {
    upgradeResultState = state || '';
    const el = document.getElementById('upgrade-result');
    if (!el) return;
    // innerHTML: в тексте результата встречается картинка монеты (coinAmount).
    // С innerText игрок видел сырой HTML вместо награды.
    el.innerHTML = text;
    // 'error' — техническая ошибка (не проигрыш): красный текст, но кнопка
    // остаётся «АПГРЕЙД», чтобы игрок не думал, что ставка сгорела.
    el.className = 'up-result' + (state ? ' ' + (state === 'error' ? 'lose' : state) : '');
}

// Возвращает круг и кнопку в исходное состояние: можно сразу ставить снова.
function resetUpgradeRound() {
    upgradeAwaitingRestart = false;
    upgradeSpinToken++;          // отменяем любые недоигранные анимации стрелки
    upgradeFetchPending = false;
    if (upgradeBusyTimer) { clearTimeout(upgradeBusyTimer); upgradeBusyTimer = null; }
    upgradeBusy = false;         // после сброса кнопка обязана быть живой
    stopUpgradeArrow();
    resetUpgradeArrow();
    releaseUpgradeChance();
    const circle = document.getElementById('up-circle');
    if (circle) {
        circle.classList.remove('spinning', 'win', 'lose');
        // Дуга снова показывает шанс текущей формы (с дом-эджем), а не прошлого раунда.
        setUpgradeRingPercent(upgradeDisplayChance());
    }
    const btn = document.getElementById('upgrade-btn');
    if (btn) {
        btn.disabled = false;
        btn.classList.remove('win', 'lose');
        btn.innerText = 'АПГРЕЙД';       // синий цвет — базовый стиль кнопки
    }
    setUpgradeResult('Выбери предмет и цель', '');
    clearUpgradeNet();
    renderUpgrade();
}

// Снимаем «крутится» и возвращаем кнопке рабочее состояние.
// Нужно на всех путях, где раунд мог прерваться (перезаход, ошибка, таймаут):
// иначе upgradeBusy остаётся true и кнопка не реагирует до перезагрузки аппки.
function releaseUpgradeBusy() {
    upgradeBusy = false;
    // Задача 60: раунда больше нет — снимаем и «потолок» баланса, иначе он
    // переживёт раунд и будет резать баланс на каждом обновлении профиля.
    if (!upgradeFetchPending) clearUpgradeBalanceLock();
    if (upgradeBusyTimer) { clearTimeout(upgradeBusyTimer); upgradeBusyTimer = null; }
    const circle = document.getElementById('up-circle');
    if (circle) circle.classList.remove('spinning');
    const btn = document.getElementById('upgrade-btn');
    if (btn) {
        btn.disabled = false;
        btn.classList.remove('win', 'lose');
        if (btn.innerText === 'КРУТИМ...') btn.innerText = 'АПГРЕЙД';
    }
}

// Сторож: если по какой-то причине ответ/анимация потерялись, через 15 секунд
// кнопка всё равно оживает. Лучше показать «АПГРЕЙД», чем мёртвую кнопку.
function armUpgradeBusyWatchdog() {
    if (upgradeBusyTimer) clearTimeout(upgradeBusyTimer);
    upgradeBusyTimer = setTimeout(() => {
        upgradeBusyTimer = null;
        if (!upgradeBusy) return;
        console.warn('Апгрейд: раунд не завершился за 15 с — разблокируем кнопку');
        releaseUpgradeBusy();
        renderUpgrade();
    }, 15000);
}

// Единая точка входа для кнопки: либо сброс после раунда, либо новая ставка.
function onUpgradeButtonClick() {
    if (upgradeBusy) {
        // Страховка от «залипшей» кнопки: если спин давно не идёт и запрос не ждём —
        // считаем раунд потерянным и оживляем кнопку, а не игнорируем клик молча.
        if (upgradeArrowRaf === null && !upgradeFetchPending) releaseUpgradeBusy();
        else return;
    }
    if (upgradeAwaitingRestart) return resetUpgradeRound();
    return startUpgrade();
}

function clearUpgradeResult() {
    // Любое изменение формы = новый раунд: снимаем фиксацию прошлого шанса.
    releaseUpgradeChance();
    const circle = document.getElementById('up-circle');
    if (circle) circle.classList.remove('win', 'lose');
    if (!upgradeBusy) {
        stopUpgradeArrow();
        resetUpgradeArrow();
    }
    upgradeAwaitingRestart = false;
    const btn = document.getElementById('upgrade-btn');
    if (btn) { btn.disabled = false; btn.classList.remove('win', 'lose'); btn.innerText = 'АПГРЕЙД'; }
    setUpgradeResult('Выбери предмет и цель', '');
    clearUpgradeNet();
}

// Вкладки «Инвентарь»: коины + каждая капсула, которая вообще бывает в игре.
// Показываем счётчик, пустые капсулы приглушаем, но не прячем — так игрок
// видит, что рубиновую/алмазную тоже можно поставить.
// ================= СВОЙ МНОЖИТЕЛЬ (ползунок) =================
// Шкала логарифмическая: иначе на линейном отрезке 1.12…50 весь «интересный»
// диапазон (1.12–2) съедался бы первыми тремя процентами ползунка.
function upgradeMultFromSlider(raw) {
    const min = Math.log(UPGRADE_MULT_MIN);
    const max = Math.log(UPGRADE_MULT_MAX);
    const ratio = Math.max(0, Math.min(1000, Number(raw) || 0)) / 1000;
    const value = Math.exp(min + (max - min) * ratio);
    return Math.max(UPGRADE_MULT_MIN, Math.min(UPGRADE_MULT_MAX, Math.round(value * 100) / 100));
}

function upgradeSliderFromMult(mult) {
    const min = Math.log(UPGRADE_MULT_MIN);
    const max = Math.log(UPGRADE_MULT_MAX);
    const value = Math.max(UPGRADE_MULT_MIN, Math.min(UPGRADE_MULT_MAX, Number(mult) || UPGRADE_MULT_MIN));
    return Math.round((Math.log(value) - min) / (max - min) * 1000);
}

// Задача 52: ползунок больше не переписывает цель «на каждый пиксель» — иначе
// подсветка прыгала на любое значение.
// Задача 56: сетку целей убрали, поэтому ползунок — это И ЕСТЬ выбор X.
// Двигаешь — применяется сразу (через паузу), отпускаешь — применяется точно.
// Раньше после удаления сетки кнопка АПГРЕЙД играла бы старую цель: игрок
// видел x2.5 на экране, а ставка уходила на x1.35.
function syncUpgradeCustomMult() {
    const slider = document.getElementById('up-custom-range');
    const label = document.getElementById('up-custom-value');
    const chanceEl = document.getElementById('up-custom-chance');
    const isMult = upgradeTarget.kind === 'mult';
    const mult = isMult ? Number(upgradeTarget.value) : upgradeMultFromSlider(slider ? slider.value : 0);
    if (slider && isMult) slider.value = String(upgradeSliderFromMult(mult));
    if (label) label.textContent = `x${Number(mult).toFixed(2)}`;
    if (chanceEl) chanceEl.textContent = `${upgradeDisplayChance(upgradeMultChance(mult)).toFixed(2)}%`;
}

// Ползунок двигают — обновляем цифры сразу (без полной перерисовки, чтобы
// палец не «дёргался»). Полная перерисовка — по окончании движения.
let upgradeCustomApplyTimer = null;

function onCustomMultInput(raw) {
    if (upgradeBusy) return;
    const mult = upgradeMultFromSlider(raw);
    const valueLabel = document.getElementById('up-custom-value');
    if (valueLabel) valueLabel.textContent = `x${mult.toFixed(2)}`;
    const chanceEl = document.getElementById('up-custom-chance');
    if (chanceEl) chanceEl.textContent = `${upgradeDisplayChance(upgradeMultChance(mult)).toFixed(2)}%`;
    // Задача 56: применяем X с небольшой задержкой, чтобы цифры на экране и
    // реальная цель совпадали. Палец ведёт ползунок — цель не дёргаем.
    if (upgradeCustomApplyTimer) clearTimeout(upgradeCustomApplyTimer);
    upgradeCustomApplyTimer = setTimeout(() => {
        upgradeCustomApplyTimer = null;
        applyCustomMult();
    }, 220);
}

// Применить свой X: ползунок (после паузы/отпускания) или пресет.
function applyCustomMult(raw) {
    if (upgradeBusy) return;
    const slider = document.getElementById('up-custom-range');
    const mult = upgradeMultFromSlider(raw === undefined && slider ? slider.value : raw);
    const same = upgradeTarget.kind === 'mult'
        && Math.abs(Number(upgradeTarget.value) - mult) < 0.005;
    upgradeToTab = 'coin';
    upgradeTarget = { kind: 'mult', value: mult };
    if (same) return;                     // ничего не изменилось — не мигаем
    clearUpgradeResult();
    playSound('click');
    renderUpgrade();
}

// Отпустили ползунок — применяем сразу, без ожидания таймера.
function onCustomMultCommit() {
    if (upgradeBusy) return;
    if (upgradeCustomApplyTimer) { clearTimeout(upgradeCustomApplyTimer); upgradeCustomApplyTimer = null; }
    playSound('click');
    applyCustomMult();
}

function renderUpgradeFromTabs() {
    const box = document.getElementById('up-from-tabs');
    // Задача 110: капсулы больше НЕЛЬЗЯ ставить в апгрейд. Заказчик: «пусть
    // люди копят капсулы, а не сливают их в казино — скоро их можно будет
    // открывать». Ставка только коинами, а цель по-прежнему любая (коины →
    // капсула работает как раньше).
    //
    // Вкладки инвентаря убраны совсем, вместо них — короткое объяснение,
    // чтобы игрок не искал «куда пропали капсулы».
    if (box) {
        box.innerHTML = '';
        box.hidden = true;
        box.style.display = 'none';
    }
    const title = document.getElementById('up-from-title');
    if (title) {
        title.hidden = false;
        title.style.display = '';
        title.innerText = '🎒 Капсулы не ставятся — копи их, скоро их можно будет открывать';
    }
}

function renderUpgrade() {
    // innerHTML: в текстах встречается картинка монеты.
    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.innerHTML = value; };

    ensureUpgradeSourceValid();

    // --- левая панель ---
    const fromValue = upgradeSourceValue();
    if (document.getElementById('up-from-icon')) {
        const icon = document.getElementById('up-from-icon');
        icon.innerHTML = upgradeFrom === 'coin' ? COIN_IMG : upgradeItemEmoji(upgradeFrom);
    }
    setText('up-from-name', upgradeFrom === 'coin' ? 'Коины' : upgradeItemName(upgradeFrom));
    setText('up-from-value', upgradeFrom === 'coin'
        ? coinAmount(upgradeFromAmount)
        : `${upgradeFromAmount} шт. · ${coinAmount(fromValue)}`);
    setText('up-from-tag', upgradeFrom === 'coin' ? 'ставка' : 'кол-во');

    renderUpgradeFromTabs();

    // --- поле ввода и ползунок ---
    const limits = upgradeAmountLimits();
    const amountInput = document.getElementById('upgrade-amount');
    if (amountInput) {
        amountInput.min = limits.min; amountInput.max = limits.max; amountInput.step = limits.step;
        if (String(amountInput.value) !== String(upgradeFromAmount)) amountInput.value = upgradeFromAmount;
    }
    const slider = document.getElementById('upgrade-slider');
    if (slider) {
        slider.min = limits.min; slider.max = limits.max; slider.step = limits.step;
        if (String(slider.value) !== String(upgradeFromAmount)) slider.value = upgradeFromAmount;
    }
    upgradeToTab = upgradeFrom === 'coin' ? 'coin' : 'capsule';
    setText('up-amount-label', upgradeFrom === 'coin' ? 'Сколько ставим?' : 'Сколько капсул?');
    setText('up-amount-min', upgradeFrom === 'coin' ? formatCoins(limits.min) : String(limits.min));
    setText('up-amount-max', upgradeFrom === 'coin' ? formatCoins(limits.max) : String(limits.max));

    // --- круг и шанс ---
    // Если раунд уже сыгран, показываем шанс, с которым он играл (upgradePlacedChance),
    // а не пересчитанный из формы — иначе дуга врёт о результате.
    const liveChance = upgradeChance();
    const chance = upgradeRingChance();
    const circle = document.getElementById('up-circle');
    if (circle) {
        setUpgradeRingPercent(chance);
        circle.classList.toggle('invalid', upgradePlacedChance === null && !upgradeChanceIsValid(liveChance));
    }
    if (!upgradeBusy) setText('up-chance', chance.toFixed(2) + '%');
    // Задача 64: когда шанс вне допустимого диапазона, под кольцом появляется
    // строка-объяснение (раньше текст ошибки прилетал поверх кольца и
    // накладывался на цифру). Надпись живёт в обычном блоке в потоке.
    if (!upgradeBusy && upgradePlacedChance === null && !upgradeChanceIsValid(liveChance)) {
        // Строка короткая: блок под кольцом рассчитан на одну-две строки, длинный
        // текст распирал экран и наезжал на кнопку «Закрыть» у подсказки.
        const why = liveChance > UPGRADE_MAX_CHANCE
            ? `Шанс ${liveChance.toFixed(2)}% — выбери цель подороже`
            : `Шанс ${liveChance.toFixed(2)}% — выбери цель подешевле`;
        if (!upgradeResultState || upgradeResultState === 'error') setUpgradeResult(why, 'error');
    }
    const outcome = document.getElementById('up-outcome');
    if (outcome) {
        outcome.innerHTML = `Выигрыш: <b>${upgradeRewardText()}</b>`;
    }

    // --- отладочная подпись формулы (контейнер скрыт в разметке) ---
    const hint = document.getElementById('up-to-hint');
    if (hint) {
        if (upgradeToTab === 'coin') {
            // Формула одна и та же для кнопок и для своего X — показываем её
            // прямо в подписи, чтобы не было вопросов «почему 45.71%».
            hint.textContent = `Шанс = ${Number(upgradeEconomy.numerator) || 90} / X · `
                + UPGRADE_MULTS.map(mult => {
                    const value = upgradeDisplayChance(upgradeMultChance(mult));
                    return `x${mult} → ${value.toFixed(2)}%`;
                }).join(' · ');
        } else {
            hint.textContent = 'Шанс = стоимость вашего предмета / стоимость цели';
        }
    }
    renderUpgradeTargets();
    renderUpgradeItemChips();
    // Задача 51: ползунок синхронизируем ПОСЛЕ нормализации цели. Раньше
    // syncUpgradeCustomMult() вызывался выше, когда upgradeTarget ещё мог быть
    // item, и в «Своём множителе» навсегда оставалось «выбери X» (баг со скрина).
    syncUpgradeCustomMult();

    // Задача 52: кнопка «ПРИМЕНИТЬ» в карточке своего множителя неактивна,
    // когда капсулы (цель — предмет, множитель тут не применим).
    const applyBtn = document.querySelector('.up-custom-apply');
    if (applyBtn) applyBtn.disabled = upgradeFrom !== 'coin';

    // --- кнопка ---
    // После результата кнопка снова синяя и активная: следующий раунд
    // запускается тем же кликом, без выхода из игры. Блокируем её только
    // пока крутится или пока ставка невозможна (нет денег/капсул).
    const btn = document.getElementById('upgrade-btn');
    if (btn) {
        btn.classList.remove('win', 'lose');
        if (upgradeBusy) {
            btn.disabled = true;
            btn.innerText = 'КРУТИМ...';
        } else {
            // Результат прошлого раунда остаётся текстом ниже, а кнопка уже
            // зовёт играть снова — без перезахода в игру.
            const hasResult = upgradeAwaitingRestart
                && (upgradeResultState === 'win' || upgradeResultState === 'lose');
            // «Играть заново» доступна всегда: клик только сбрасывает круг,
            // даже если денег на новую ставку уже нет — иначе кнопка «залипает».
            btn.disabled = hasResult ? false : !upgradeCanStart();
            btn.innerText = hasResult ? 'ИГРАТЬ ЗАНОВО' : 'АПГРЕЙД';
        }
    }
    updateUpgradeStatsUI();
}

function renderUpgradeTargets() {
    const grid = document.getElementById('up-to-grid');

    // Сначала приводим цель к источнику — ДО того, как решаем, что рисовать.
    // Раньше при ставке капсулой здесь оставался множитель, и проверка ниже
    // «цель — предмет?» давала false: сетка целей пряталась, а цель молча
    // переписывалась на «обычную капсулу» уже после отрисовки — отсюда 100.00%
    // на круге и «выбери цель подороже» без единой цели на экране.
    if (upgradeFrom === 'coin') {
        upgradeCapsuleCoinTarget = false;
        // Задача 115: цель-капсула при ставке коинами — теперь нормальный режим
        // (чипы под множителями). Сбрасываем её только если такой капсулы в
        // каталоге больше нет — иначе выбор игрока жил бы вечно.
        if (upgradeTarget.kind === 'item'
            && !UPGRADE_ITEM_CATALOG.some(item => item.id === upgradeTarget.value)) {
            upgradeTarget = { kind: 'mult', value: UPGRADE_DEFAULT_MULT };
        }
    } else {
        const sourceValue = upgradeSourceValue();
        // Цель-предмет годится, только если она СТРОГО дороже ставки: иначе
        // шанс 100% и сервер отвечает «выбери цель подороже» (скрин заказчика).
        if (upgradeTarget.kind === 'item'
            && upgradePrice(upgradeTarget.value) > sourceValue) {
            upgradeCapsuleCoinTarget = false;
        } else if (upgradeTarget.kind === 'mult' && upgradeCapsuleCoinTarget) {
            // Капсула → коины: множитель уже выбран игроком, не трогаем.
        } else {
            // Задача 65: цель по умолчанию — ближайшая ДОРОЖЕ ставки. Нет такой
            // (галактическая капсула) — уходим в коины, а не в заведомые 100%.
            const dearer = upgradePickDearerTarget();
            if (dearer) {
                upgradeTarget = { kind: 'item', value: dearer };
                upgradeCapsuleCoinTarget = false;
            } else {
                upgradeTarget = { kind: 'mult', value: UPGRADE_DEFAULT_MULT };
                upgradeCapsuleCoinTarget = true;
            }
        }
    }

    // Задача 65: при ставке КОИНАМИ цель — множитель (ползунок и чипы), сетка
    // скрыта (задача 56). При ставке КАПСУЛОЙ цель выбирается карточками
    // предметов: без этого шанс всегда был 100%, а «выбери цель подороже»
    // предлагало то, чего на экране нет.
    upgradeItemGridVisible = upgradeFrom !== 'coin';
    renderUpgradeItemTargets();
    renderUpgradePresets();
    // Дальше по функции — старая отрисовка в скрытую сетку: она нужна только
    // коинам (множители/своя цель), при капсулах выходим сразу.
    if (upgradeItemGridVisible) return;
    if (!grid) return;
    // Ползунок всегда стоит на выбранном множителе: плитка «СВОЙ X» и плашка
    // под сеткой показывают одно и то же число (задача 52).
    const customSlider = document.getElementById('up-custom-range');
    if (customSlider && upgradeTarget.kind === 'mult') {
        customSlider.value = String(upgradeSliderFromMult(Number(upgradeTarget.value)));
    }
    const fromValue = upgradeSourceValue();
    const tiles = [];

    // Задача 45: цель зависит от ИСТОЧНИКА. Ставим коины — цель выбирается
    // множителем (x1.12 … x50). Ставим капсулу — цель выбирается предметом
    // (капсула → капсула и т.д.), иначе «капсулы нельзя получать».
    const targetMode = upgradeFrom === 'coin' ? 'coin' : 'item';

    if (targetMode === 'coin') {
        UPGRADE_MULTS.forEach(mult => {
            const toValue = fromValue * mult;
            // Шанс берём из таблицы «множитель → шанс», а не 1/множитель:
            // x1.75 теперь ровно 50%, а не 45.71%.
            const shownChance = upgradeDisplayChance(upgradeMultChance(mult));
            const chance = shownChance;
            const active = upgradeTarget.kind === 'mult' && Number(upgradeTarget.value) === mult;
            tiles.push({
                key: `mult:${mult}`,
                active,
                disabled: !upgradeChanceIsValid(chance),
                html: `<div class="up-to-tile-icon">${COIN_IMG}</div>
                       <div class="up-to-tile-name">x${mult}</div>
                       <div class="up-to-tile-value">${coinAmount(toValue)}</div>
                       <div class="up-to-tile-chance">${shownChance.toFixed(2)}%</div>`
            });
        });
        // --- своя цель: тот же вид плитки, что у x1.12…x50 ---
        // Показываем актуальный X ползунка, его выигрыш и шанс. Нажатие
        // применяет X как цель (applyCustomMult), а не «прыгает» само.
        {
            const customMult = Math.max(UPGRADE_MULT_MIN,
                Math.min(UPGRADE_MULT_MAX, upgradeMultFromSlider(
                    Number((document.getElementById('up-custom-range') || {}).value) || 0)));
            const customChance = upgradeDisplayChance(upgradeMultChance(customMult));
            const customTo = fromValue * customMult;
            const customActive = upgradeTarget.kind === 'mult'
                && Math.abs(Number(upgradeTarget.value) - customMult) < 0.005;
            tiles.push({
                key: 'custom',
                active: customActive,
                disabled: !upgradeChanceIsValid(customChance),
                html: `<div class="up-to-tile-icon">✏️</div>
                       <div class="up-to-tile-name">x${customMult.toFixed(2)}</div>
                       <div class="up-to-tile-value">${coinAmount(customTo)}</div>
                       <div class="up-to-tile-chance">${customChance.toFixed(2)}%</div>`
            });
        }
        if (upgradeTarget.kind === 'chance') {
            const toValue = upgradeTargetValue(fromValue);
            const ratio = fromValue > 0 && toValue > 0 ? (fromValue / toValue) * 100 : 0;
            const shownChance = upgradeDisplayChance(ratio);
            const chance = shownChance;
            tiles.push({
                key: `chance:${upgradeTarget.value}`,
                active: true,
                html: `<div class="up-to-tile-icon">🎯</div>
                       <div class="up-to-tile-name">${Number(upgradeTarget.value).toFixed(0)}%</div>
                       <div class="up-to-tile-value">${coinAmount(toValue)}</div>
                       <div class="up-to-tile-chance">${shownChance.toFixed(2)}%</div>`
            });
        }
    } else {
        UPGRADE_ITEM_CATALOG.forEach(item => {
            const itemId = item.id;
            const toValue = upgradePrice(itemId);
            const shownChance = upgradeDisplayChance(fromValue > 0 && toValue > 0
                ? (fromValue / toValue) * 100 : 0);
            const chance = shownChance;
            const active = upgradeTarget.kind === 'item' && upgradeTarget.value === itemId;
            const disabled = !upgradeChanceIsValid(chance);
            tiles.push({
                key: `item:${itemId}`,
                active,
                disabled,
                html: `<div class="up-to-tile-icon">${upgradeItemEmoji(itemId)}</div>
                       <div class="up-to-tile-name">${item.short}</div>
                       <div class="up-to-tile-value">${coinAmount(toValue)}</div>
                       <div class="up-to-tile-chance">${disabled ? '—' : shownChance.toFixed(2) + '%'}</div>`
            });
        });
    }

    grid.innerHTML = tiles.map(tile => `
        <button class="up-to-tile${tile.active ? ' active' : ''}${tile.disabled ? ' disabled' : ''}"
                data-target="${tile.key}" ${tile.disabled ? 'disabled' : ''}>${tile.html}</button>
    `).join('');

    grid.querySelectorAll('.up-to-tile').forEach(button => {
        if (button.disabled) return;
        button.addEventListener('click', () => {
            const raw = button.dataset.target || '';
            const [kind, value] = raw.split(':');
            // Задача 52: кастомный X живёт прямо в сетке цели. Раньше он был
            // ползунком, который сам менял цель, и выбранная плитка «прыгала».
            if (kind === 'custom') { applyCustomMult(); return; }
            if (kind === 'item') selectUpgradeTarget('item', value);
            else selectUpgradeTarget(kind, Number(value));
        });
    });
}

// ================= ЦЕЛЬ ПРИ СТАВКЕ КАПСУЛОЙ (задача 65) =================
// На скрине заказчика: слева капсула, справа на круге «100.00%», под кольцом
// «выбери цель подороже» — и выбрать её НЕЛЬЗЯ. Причина: при источнике-капсуле
// цель жёстко ставилась в {kind:'item', value:'capsule'}, то есть «обычная
// капсула → обычная капсула»: шанс всегда 100%, а сетка целей была спрятана
// (её убрали в задаче 56 вместе с множителями). Теперь сетка целей-предметов
// показывается при капсуле: цель можно выбрать, и «подороже» действительно есть.
let upgradeItemGridVisible = false;
// Задача 65: апгрейд капсулы в КОИНЫ. Нужен, когда ставить нечего дороже:
// например галактическая капсула (10 000) — самая дорогая в игре, «цель
// подороже» для неё не существует, и предметный апгрейд всегда упирался бы в
// 100%. Тогда цель — коины, шанс считается как обычно 90 / X.
let upgradeCapsuleCoinTarget = false;

function renderUpgradeItemTargets() {
    const grid = document.getElementById('up-to-grid');
    if (!grid) return;
    if (!upgradeItemGridVisible) {
        grid.hidden = true; grid.style.display = 'none';
        return;
    }
    grid.hidden = false; grid.style.display = '';
    const fromValue = upgradeSourceValue();
    // Плитки: предметы + «Коины» (апгрейд капсулы в коины по множителю).
    const coinActive = upgradeCapsuleCoinTarget && upgradeTarget.kind === 'mult';
    const coinTile = `<button type="button" class="up-to-tile${coinActive ? ' active' : ''}"`
        + ` data-item="__coin">`
        + `<div class="up-to-tile-icon"><img class="coin-img" src="coin.png" alt="монета"></div>`
        + `<div class="up-to-tile-name">Коины</div>`
        + `<div class="up-to-tile-value">x${Number(upgradeTarget.kind === 'mult' ? upgradeTarget.value : UPGRADE_DEFAULT_MULT).toFixed(2)}</div>`
        + `<div class="up-to-tile-chance">${upgradeDisplayChance(upgradeMultChance(upgradeTarget.kind === 'mult' ? upgradeTarget.value : UPGRADE_DEFAULT_MULT)).toFixed(2)}%</div>`
        + `</button>`;
    grid.innerHTML = coinTile + UPGRADE_ITEM_CATALOG.map(item => {
        const toValue = upgradePrice(item.id);
        const shownChance = upgradeDisplayChance(fromValue > 0 && toValue > 0
            ? (fromValue / toValue) * 100 : 0);
        const active = upgradeTarget.kind === 'item' && upgradeTarget.value === item.id;
        // Цель дешевле ставки = шанс выше 95%: сервер такой апгрейд отклонит,
        // поэтому плитка неактивна и честно говорит «дешевле», а не «дешевле
        // или равно».
        const tooCheap = shownChance > UPGRADE_MAX_CHANCE;
        const disabled = !upgradeChanceIsValid(shownChance) && !tooCheap;
        return `<button type="button" class="up-to-tile${active ? ' active' : ''}`
            + `${tooCheap ? ' hard-disabled' : ''}${disabled ? ' disabled' : ''}"`
            + ` data-item="${item.id}" ${tooCheap ? 'disabled' : ''}>`
            + `<div class="up-to-tile-icon">${upgradeItemEmoji(item.id)}</div>`
            + `<div class="up-to-tile-name">${item.short}</div>`
            + `<div class="up-to-tile-value">${coinAmount(toValue)}</div>`
            + `<div class="up-to-tile-chance">${tooCheap ? 'дешевле' : shownChance.toFixed(2) + '%'}</div>`
            + `</button>`;
    }).join('');
    grid.querySelectorAll('.up-to-tile').forEach(button => {
        button.addEventListener('click', () => {
            if (button.disabled) return;
            if (button.dataset.item === '__coin') {
                // Капсула → коины: цель снова множитель, шанс 90 / X.
                upgradeCapsuleCoinTarget = true;
                upgradeTarget = { kind: 'mult', value: UPGRADE_DEFAULT_MULT };
                clearUpgradeResult();
                playSound('click');
                renderUpgrade();
                return;
            }
            upgradeCapsuleCoinTarget = false;
            selectUpgradeTarget('item', button.dataset.item);
        });
    });
}

// Подобрать ближайшую ДОРОЖЕ цель, чтобы шанс стал допустимым. Нужно для кнопки
// «выбрать цель подороже» и для автоматического перевода формы в рабочее
// состояние: игрок видит 100% только пока сам не выбрал цель, а не как тупик.
function upgradePickDearerTarget() {
    const fromValue = upgradeSourceValue();
    const options = UPGRADE_ITEM_CATALOG
        .map(item => ({ id: item.id, price: upgradePrice(item.id) }))
        .filter(item => item.price > fromValue)          // строго дороже ставки
        .sort((a, b) => a.price - b.price);
    return options.length ? options[0].id : null;
}

// Быстрые пресеты множителя (задача 56). Раньше это были шесть плиток с ценой
// и шансом — они занимали пол-экрана и дублировали ползунок. Теперь компактные
// чипы: тап выбирает ровно тот же X, что и ползунок.
function renderUpgradePresets() {
    const box = document.getElementById('up-presets');
    if (!box) return;
    if (upgradeFrom !== 'coin') {
        box.innerHTML = '';
        box.hidden = true;
        return;
    }
    box.hidden = false;
    box.innerHTML = UPGRADE_MULTS.map(mult => {
        const active = upgradeTarget.kind === 'mult'
            && Math.abs(Number(upgradeTarget.value) - mult) < 0.005;
        const chance = upgradeDisplayChance(upgradeMultChance(mult));
        return `<button type="button" class="up-preset${active ? ' active' : ''}" `
            + `data-mult="${mult}" onclick="selectUpgradePreset(${mult})" `
            + `title="x${mult} · ${chance.toFixed(2)}%">`
            + `x${mult}<span>${chance.toFixed(0)}%</span></button>`;
    }).join('');
}

// ================= ЦЕЛИ-КАПСУЛЫ (задача 115) =================
// Заказчик: «а где снизу кнопки, на какую капсулу я хочу сыграть?» — раньше при
// ставке коинами цель всегда была множителем: капсулы в цели выбирались только
// при ставке капсулой, а её отменили в задаче 110. Теперь под множителями лежат
// чипы: «Коины» (тот же X) и каждая капсула каталога.
//
// Шанс на капсулу считается как на сервере: ставка / цена цели. Если ставка
// больше, чем нужно (шанс > 95%), сервер такую игру отклонит — поэтому при
// выборе капсулы ставка автоматически уменьшается до допустимой.
function upgradeItemChance(itemId, fromValue) {
    const price = upgradePrice(itemId);
    const base = fromValue === undefined ? upgradeSourceValue() : fromValue;
    return price > 0 ? (base / price) * 100 : 0;
}

function renderUpgradeItemChips() {
    const box = document.getElementById('up-item-chips');
    const title = document.getElementById('up-items-title');
    if (!box) return;
    // При ставке капсулой (старый режим задачи 65) цели рисует сетка плиток.
    if (upgradeFrom !== 'coin') {
        box.innerHTML = '';
        box.hidden = true;
        if (title) title.hidden = true;
        return;
    }
    const fromValue = upgradeSourceValue();
    const coinActive = upgradeTarget.kind !== 'item';
    const mult = upgradeTarget.kind === 'mult'
        ? Number(upgradeTarget.value)
        : upgradeMultFromSlider(Number((document.getElementById('up-custom-range') || {}).value) || 0);
    const coinChance = upgradeDisplayChance(upgradeMultChance(mult));
    const chips = [`<button type="button" class="up-item-chip${coinActive ? ' active' : ''}"`
        + ` onclick="selectUpgradeCoinTarget()">`
        + `<b>💰 Коины</b><span>x${mult.toFixed(2)} · ${coinChance.toFixed(0)}%</span></button>`];
    UPGRADE_ITEM_CATALOG.forEach(item => {
        const chance = upgradeDisplayChance(upgradeItemChance(item.id, fromValue));
        const active = upgradeTarget.kind === 'item' && upgradeTarget.value === item.id;
        const tooCheap = chance > UPGRADE_MAX_CHANCE;     // ставка слишком велика
        const tooDear = chance < 0.5;                     // ставка слишком мала
        const label = tooCheap ? 'много' : (tooDear ? '—' : `${chance.toFixed(0)}%`);
        chips.push(`<button type="button" class="up-item-chip${active ? ' active' : ''}`
            + `${tooCheap || tooDear ? ' dim' : ''}" onclick="selectUpgradeItemTarget('${item.id}')">`
            + `<b>${upgradeItemEmoji(item.id)} ${item.short}</b>`
            + `<span>${coinAmount(upgradePrice(item.id))} · ${label}</span></button>`);
    });
    box.hidden = false;
    box.innerHTML = chips.join('');
    if (title) title.hidden = false;
}

// Вернуться к цели-коинам (тот же выбор X, что на ползунке).
function selectUpgradeCoinTarget() {
    if (upgradeBusy) return;
    applyCustomMult();
}

// Выбрать целью капсулу. Ставку подрезаем до «шанс ≤ 95%», иначе сервер
// ответит «шанс слишком высокий» — это единственный случай, когда мы трогаем
// сумму за игрока, и он сразу видит новую ставку в поле.
function selectUpgradeItemTarget(itemId) {
    if (upgradeBusy) return;
    if (!UPGRADE_ITEM_CATALOG.some(item => item.id === itemId)) return;
    const price = upgradePrice(itemId);
    const limits = upgradeAmountLimits();
    const maxBet = Math.floor(price * UPGRADE_MAX_CHANCE / 100);
    upgradeToTab = 'capsule';
    upgradeTarget = { kind: 'item', value: itemId };
    if (upgradeSourceValue() > maxBet) {
        upgradeFromAmount = Math.min(limits.max, Math.max(limits.min, maxBet));
    }
    clearUpgradeResult();
    playSound('click');
    renderUpgrade();
}

function selectUpgradePreset(mult) {
    if (upgradeBusy) return;
    const value = Math.max(UPGRADE_MULT_MIN, Math.min(UPGRADE_MULT_MAX, Number(mult) || UPGRADE_MULT_MIN));
    upgradeToTab = 'coin';
    upgradeTarget = { kind: 'mult', value };
    const slider = document.getElementById('up-custom-range');
    if (slider) slider.value = String(upgradeSliderFromMult(value));
    clearUpgradeResult();
    playSound('click');
    renderUpgrade();
}

function selectUpgradeFrom(type, element) {
    if (upgradeBusy) return;
    const known = type === 'coin' || UPGRADE_ITEM_CATALOG.some(item => item.id === type);
    if (!known) return;
    if (type !== 'coin' && countItem(type) === 0) {
        tg.showAlert(`У тебя нет капсул «${upgradeItemName(type)}»`);
        return;
    }
    upgradeFrom = type;
    upgradeFromAmount = type === 'coin'
        ? Math.min(UPGRADE_MAX_COINS, Math.max(UPGRADE_MIN_COINS, upgradeFromAmount))
        : Math.min(countItem(type), UPGRADE_MAX_CAPSULES, Math.max(1, upgradeFromAmount));
    document.querySelectorAll('.up-from-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.from === type));
    if (element) element.classList.add('active');
    clearUpgradeResult();
    playSound('click');
    renderUpgrade();
}

function selectUpgradeToTab(tab, element) {
    if (upgradeBusy) return;
    upgradeToTab = tab === 'capsule' ? 'capsule' : 'coin';
    document.querySelectorAll('.up-to-tab').forEach(btn => btn.classList.remove('active'));
    if (element) element.classList.add('active');
    if (upgradeToTab === 'coin' && upgradeTarget.kind === 'item') upgradeTarget = { kind: 'mult', value: UPGRADE_DEFAULT_MULT };
    if (upgradeToTab === 'capsule' && upgradeTarget.kind !== 'item') upgradeTarget = { kind: 'item', value: 'capsule' };
    clearUpgradeResult();
    playSound('click');
    renderUpgrade();
}

function selectUpgradeTarget(kind, value) {
    if (upgradeBusy) return;
    upgradeToTab = kind === 'item' ? 'capsule' : 'coin';
    document.querySelectorAll('.up-to-tab').forEach(btn => btn.classList.toggle('active', btn.id === 'up-to-tab-' + upgradeToTab));
    upgradeTarget = { kind, value };
    clearUpgradeResult();
    playSound('click');
    renderUpgrade();
}

function setUpgradeAmount(value) {
    if (upgradeBusy) return;
    const limits = upgradeAmountLimits();
    const coinAvail = (upgradeFrom === 'coin' && balanceKnown)
        ? Math.max(0, Math.floor(Number(balance) || 0))
        : null;
    const coinCap = coinAvail !== null ? Math.min(UPGRADE_MAX_COINS, limits.max, coinAvail) : Math.min(UPGRADE_MAX_COINS, limits.max);
    // MAX ставит максимум доступного баланса (не выше потолка лимита игры).
    let next = value === 'max'
        ? (upgradeFrom === 'coin' ? coinCap : limits.max)
        : Number(value);
    if (!Number.isFinite(next)) return;
    if (upgradeFrom === 'coin' && coinAvail !== null && next > coinCap) {
        next = coinCap;
    }
    if (upgradeFrom === 'coin' && coinAvail !== null && coinAvail < limits.min) {
        next = coinAvail;
    } else {
        next = Math.min(limits.max, Math.max(limits.min, Math.round(next)));
    }
    // Задача 115: если целью выбрана капсула, ставка не может быть больше её
    // цены с шансом 95% — иначе сервер отклонит раунд «шанс слишком высокий».
    next = Math.min(next, upgradeMaxBetForTarget());
    upgradeFromAmount = next;
    clearUpgradeResult();
    renderUpgrade();
}

function syncUpgradeAmountFromInput() {
    const input = document.getElementById('upgrade-amount');
    if (!input) return;
    const limits = upgradeAmountLimits();
    let value = Math.round(Number(input.value));
    if (!Number.isFinite(value)) value = limits.min;
    value = Math.min(limits.max, Math.max(limits.min, value));
    value = Math.min(value, upgradeMaxBetForTarget());
    upgradeFromAmount = value;
    clearUpgradeResult();
    renderUpgrade();
}

// Профиль может ещё грузиться — тогда isAdmin ещё false, и админ зря увидел бы «Скоро...».
async function ensureUserLoaded() {
    if (userDataLoaded) return true;
    try { await loadUserData(); } catch (e) { console.error('Не удалось загрузить профиль', e); }
    return userDataLoaded;
}

// Доступ к Апгрейду (задача 62/65): открыт всем, кто может играть. Раньше
// решал список ADMIN_UI_IDS — обычный игрок видел серую карточку «Скоро...».
function upgradeAccessGranted() {
    // Задача 67: апгрейд тоже открыт всем — доступ решает только сервер,
    // который теперь никого не блокирует.
    return true;
}

// Текст отказа: не «Скоро...» (оно выглядело как «апгрейд закрыт навсегда»),
// а причина от сервера — техработы или бан.
function accessBlockedText() {
    return maintenanceMessage || 'Игра сейчас на техработах — загляни чуть позже';
}

function updateUpgradeAccess() {
    const allowed = upgradeAccessGranted();
    const card = document.getElementById('game-card-upgrade');
    if (card) {
        card.classList.toggle('locked', !allowed);
        card.setAttribute('aria-disabled', allowed ? 'false' : 'true');
    }
    const lock = document.getElementById('upgrade-lock-icon');
    if (lock) lock.style.display = allowed ? 'none' : 'inline';
    const sub = document.getElementById('upgrade-card-sub');
    if (sub) sub.innerText = allowed ? 'Улучшай капсулы' : 'Техработы';
}

function updateUpgradeStatsUI() {
    // innerHTML: в текстах встречается картинка монеты.
    const setText = (id, value) => { const el = document.getElementById(id); if (el) el.innerHTML = value; };
    setText('upg-stat-total', upgradeStats.total);
    setText('upg-stat-wins', upgradeStats.wins);
    setText('upg-stat-best', upgradeStats.best > 0 ? formatCoins(upgradeStats.best) : '—');
}

// Задача 54: сверка баланса по журналу апгрейдов. Профиль (/api/user) мог
// прийти до того, как сервер записал последний раунд; логи же пишутся вместе с
// балансом, поэтому именно по ним видно, что ставка уже списана/выплачена.
async function syncUpgradeBalanceFromLog() {
    if (!tg.initData) return false;
    let data = null;
    try {
        const res = await fetch(`${API_URL}/api/upgrade_pending`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData, limit: 10 })
        });
        if (!res.ok) return false;
        data = await res.json().catch(() => ({}));
    } catch (e) {
        return false;
    }
    if (!data || data.available === false) {
        // Таблицы логов нет — но баланс сервер всё равно прислал.
        const coins = Number(data && data.coins);
        if (Number.isFinite(coins)) { balance = coins; balanceKnown = true; updateUI(); return true; }
        return false;
    }
    const rounds = Array.isArray(data.rounds) ? data.rounds : [];
    const coins = Number(data.coins);
    const fresh = rounds.length > 0 && rounds[0];
    const seenFresh = fresh && upgradeShownLogIds.has(Number(fresh.id));

    if (upgradeBusy) {
        // Раунд ещё идёт: серверное число — это либо «до ставки», либо уже
        // новый баланс. Ничего не меняем, финальный ответ всё поправит.
        return false;
    }
    // Задача 60: блокировка снята (раунд закончился/просрочен) — серверное число
    // единственная правда, даже если оно больше текущего (выигрыш). Раньше здесь
    // стояло «coins <= balance», поэтому после обнуления баланс не возвращался.
    const logLockLive = upgradeBalanceLockLive();
    if (!logLockLive && (upgradeRoundActive || Number.isFinite(upgradeBalanceFloor))) {
        clearUpgradeBalanceLock();
    }
    const serverBalance = Number.isFinite(coins);
    if (serverBalance && (!logLockLive || coins <= balance)) {
        balance = coins;
        balanceKnown = true;
        updateUI();
    } else if (!serverBalance) {
        // Задача 60: сервер вообще не отдал баланс (users недоступен) — вместо
        // того чтобы молчать, спрашиваем профиль. Раньше число из журнала
        // подставлялось как есть, а с новым контрактом coins=null молчание
        // оставило бы игрока со старым значением на экране.
        loadUserData().catch(() => {});
    }
    // Раунд сыгран, но игрок его не видел именно СЕЙЧАС (закрыл аппку на
    // прокруте) — показываем результат. Старые раунды не всплывают: их
    // показом занимается checkPendingUpgradeResult().
    const recentMs = 10 * 60 * 1000;
    const age = fresh && fresh.created_at ? Date.now() - Date.parse(fresh.created_at) : 0;
    const justFinished = fresh && !seenFresh && fresh.won !== undefined
        && Number.isFinite(age) && age >= 0 && age < recentMs;
    if (justFinished) {
        // coins из /api/upgrade_pending — живой баланс из users (задача 60).
        showMissedUpgradeResult(fresh, coins);
    }
    return false;
}

async function openUpgrade() {
    // Задача 87: апгрейд могли выключить рубильником на время фикса.
    if (gameClosed('upgrade')) { renderClosedGames(); return tg.showAlert(closedGameMessage('upgrade')); }
    // Задача 67: апгрейд открыт всем без исключений — админ-проверок больше нет.
    if (!upgradeAccessGranted()) {
        return tg.showAlert(accessBlockedText());
    }
    const loaded = await ensureUserLoaded();
    if (!loaded) return tg.showAlert('Не удалось загрузить профиль. Проверьте соединение.');
    if (!upgradeAccessGranted()) {
        updateUpgradeAccess();
        return tg.showAlert(accessBlockedText());
    }
    // Если раунд «пропал» (ни анимации, ни ожидания ответа), не блокируем вход:
    // раньше кнопка навсегда оставалась в «КРУТИМ...» и перезаход не помогал.
    if (upgradeBusy && upgradeArrowRaf === null && !upgradeFetchPending) releaseUpgradeBusy();
    // Задача 60: вход в игру — точка, где «залипший» раунд видно лучше всего.
    // Если сервер сейчас ничего не считает, блокировка баланса не нужна: без
    // этого она жила до перезагрузки страницы и резала баланс в ноль.
    if (!upgradeBalanceLockLive()) clearUpgradeBalanceLock();
    // Не сбрасываем незавершённый раунд: раньше вход в игру во время прокрутки
    // «съедал» результат (ставка списана, приз не показан).
    if (!upgradeBusy) {
        upgradeSpinToken++;      // отменяем возможную недоигранную анимацию
        resetUpgradeArrow();
        clearUpgradeResult();
    }
    openGame('upgrade');
    renderUpgrade();
    await checkPendingUpgradeResult();   // показать то, что игрок не увидел в прошлый раз
    // Задача 54: даже если лог недоступен, баланс сверяем с сервером при входе —
    // иначе после выхода в меню игрок видел сумму «до ставки».
    await loadUserData().catch(() => {});
    await syncUpgradeBalanceFromLog().catch(() => {});
}

// ================= БЕЛАЯ СТРЕЛКА =================
// Задача 117: «крутится стрелка, а круг стоит на месте». Так и делаем: круг —
// это разметка зон шанса (зелёное/красное), она неподвижна; вращается только
// стрелка-указатель внутри него.
//
// В задаче 116 было наоборот (крутилось кольцо, стрелка стояла) — заказчику не
// понравилось: у круга нет метки, и вращение читалось как «крутится сам круг,
// почти бесконечно».
function setUpgradeArrowAngle(deg, options) {
    upgradeArrowAngle = deg;
    const arrow = document.getElementById('up-arrow');
    if (!arrow) return;
    // По умолчанию угол ставится мгновенно (фаза спина, сброс). Плавный финиш
    // включает transition сам и вызывает этот хелпер с keepTransition.
    if (!(options && options.keepTransition)) arrow.style.transition = 'none';
    arrow.style.transform = `rotate(${deg}deg)`;
    // Круг обязан стоять: гасим любой transform, который мог остаться на нём
    // от прошлой версии (тогда крутилось именно кольцо).
    const wheel = document.getElementById('up-circle-ring');
    if (wheel) {
        wheel.style.transition = 'none';
        wheel.style.transform = 'rotate(0deg)';
    }
}

function stopUpgradeArrow() {
    if (upgradeArrowRaf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(upgradeArrowRaf);
    upgradeArrowRaf = null;
}

function resetUpgradeArrow() {
    stopUpgradeArrow();
    setUpgradeArrowAngle(0);
}

// Сколько длится текущая крутка. Нужно на стыке фаз: торможение начинается
// ровно с той скорости, с которой колесо крутится в этот момент.
let upgradeSpinElapsedMs = 0;

// ================= ФАЗА РАЗГОНА И ПИКА (задача 116) =================
// Заказчик расписал профиль по фазам:
//   разгон   0 → пик за ~300 мс, легко (easeIn);
//   пик      12–15 об/с, держится ~100 мс;
//   торможение сразу после пика, плавно и долго (easeOutQuint);
//   финал    2–3 догасающих покачивания ±4° и стоп;
//   всего    3.5–4.5 с.
//
// Скорость считаем в градусах в секунду, угол — интегралом (аналитически), чтобы
// на стыке фаз скорость совпадала ровно и не было рывка.
const UPGRADE_SPIN_UP_MS = 300;         // разгон до пика
const UPGRADE_SPIN_PEAK_MS = 100;       // сколько держим пик
const UPGRADE_PEAK_TURNS = 12.5;        // об/с на пике (в диапазоне 12–15)
const UPGRADE_PEAK_SPEED = 360 * UPGRADE_PEAK_TURNS;   // 4500 °/с
// Задача 118: «как только захожу в апку, первый прокрут очень долгий».
// Причина — холодный первый запрос: пока сервер просыпается, колесо продолжало
// вертеться почти на пиковой скорости, и ожидание выглядело бесконечным.
// Теперь после пика скорость затухает экспоненциально и быстро упирается в
// спокойный «ход ожидания» ~1.2 об/с: даже 20 секунд холодного старта выглядят
// как ленивое вращение, а не как блендер.
const UPGRADE_WAIT_TAU = 700;              // мс: постоянная затухания после пика
const UPGRADE_WAIT_FLOOR_SPEED = 420;      // °/с ≈ 1.2 об/с — «спокойно ждём»

// Скорость колеса в фазе разгона / пика / ожидания ответа.
function upgradeSpinSpeedAt(elapsedMs) {
    const t = Math.max(0, Number(elapsedMs) || 0);
    if (t <= UPGRADE_SPIN_UP_MS) {
        // easeIn: скорость растёт линейно — угол, значит, квадратично.
        return UPGRADE_PEAK_SPEED * (t / UPGRADE_SPIN_UP_MS);
    }
    const afterHold = t - UPGRADE_SPIN_UP_MS - UPGRADE_SPIN_PEAK_MS;
    if (afterHold <= 0) return UPGRADE_PEAK_SPEED;
    // Экспоненциальное затухание до «хода ожидания»: сервер может думать
    // сколько угодно, а колесо уже спокойно.
    return Math.max(UPGRADE_WAIT_FLOOR_SPEED,
        UPGRADE_PEAK_SPEED * Math.exp(-afterHold / UPGRADE_WAIT_TAU));
}

// Путь колеса за фазу разгона/пика/ожидания — интеграл скорости по времени.
function upgradeSpinDistance(elapsedMs) {
    const t = Math.max(0, Number(elapsedMs) || 0);
    const peak = UPGRADE_PEAK_SPEED;
    const up = UPGRADE_SPIN_UP_MS;
    const hold = UPGRADE_SPIN_PEAK_MS;
    // 1) разгон: v = peak * t/up  →  путь = peak * t² / (2*up)
    const rise = Math.min(t, up);
    let distance = peak * rise * rise / (2 * up) / 1000;
    if (t <= up) return distance;
    // 2) пик
    const atPeak = Math.min(t - up, hold);
    distance += peak * atPeak / 1000;
    if (t <= up + hold) return distance;
    // 3) ожидание сервера: экспоненциальное затухание до «хода ожидания»
    const wait = t - up - hold;
    const floor = UPGRADE_WAIT_FLOOR_SPEED;
    const tau = UPGRADE_WAIT_TAU;
    // Момент, когда затухание упирается в минимум.
    const floorAt = peak > floor ? tau * Math.log(peak / floor) : 0;
    const decaying = Math.min(wait, floorAt);
    distance += peak * tau * (1 - Math.exp(-decaying / tau)) / 1000;
    // 4) дальше — ровный спокойный ход
    if (wait > floorAt) distance += floor * (wait - floorAt) / 1000;
    return distance;
}

// Фаза 1: колесо разгоняется, выходит на пик и ждёт ответ сервера.
function startUpgradeArrowSpin(token) {
    stopUpgradeArrow();
    const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const startedAt = nowMs();
    const baseAngle = upgradeArrowAngle;
    // Бюджет отсчитывается от КЛИКА, а не от запуска этой функции (обычно 0).
    const elapsedAtStart = Math.max(0, Date.now() - (Number(upgradeStartedAt) || Date.now()));
    // Сразу фиксируем стык: если ответ придёт раньше первого кадра, торможение
    // всё равно начнётся с правильной скорости (а не с прошлого раунда).
    upgradeSpinElapsedMs = elapsedAtStart;
    const step = () => {
        if (token !== upgradeSpinToken) return;
        const elapsed = elapsedAtStart + Math.max(0, nowMs() - startedAt);
        upgradeSpinElapsedMs = elapsed;
        setUpgradeArrowAngle(baseAngle + upgradeSpinDistance(elapsed));
        upgradeArrowRaf = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(step)
            : setTimeout(() => step(), 16);
    };
    upgradeArrowRaf = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(step)
        : setTimeout(() => step(), 16);
}

// Куда встанет стрелка. Если сервер прислал бросок (roll), стрелка показывает
// ИМЕННО его: угол = upgradeAngleForPercent(roll) — та же формула, что красит
// зелёную зону круга и белую риску границы.
//
// Единственное исключение — сама граница. Стрелка толще, чем 0.1 п.п., поэтому
// при броске «впритык» она визуально наезжала на линию, и победа выглядела как
// «стрелка в красной зоне». Теперь у границы держится видимый зазор:
//   победа  → стрелка гарантированно ВНУТРИ зелёного (arc − зазор);
//   проигрыш → стрелка гарантированно ВНУТРИ красного (arc + зазор).
// Дальше зазора от границы стрелка стоит ровно на броске, без искажений.
const UPGRADE_BOUNDARY_NUDGE_PCT = 0.1;      // логический минимум сдвига, п.п.
const UPGRADE_ARROW_CLEARANCE_PCT = 0.6;     // видимый зазор до линии, п.п.

function upgradeArrowClearanceDeg(arc) {
    const nudge = upgradeAngleForPercent(UPGRADE_BOUNDARY_NUDGE_PCT);
    const wanted = upgradeAngleForPercent(UPGRADE_ARROW_CLEARANCE_PCT);
    // У очень маленького шанса зелёная зона уже зазора — берём половину дуги,
    // чтобы стрелка всё равно осталась внутри зелёного.
    const limit = Math.max(0.6, arc * 0.5);
    return Math.max(nudge, Math.min(wanted, limit));
}

// Зазор для ПРОИГРЫША считается от длины красной зоны (360° − дуга):
// при шансе 99.99% красная зона — это 0.036°, и зазор в 2.16° вынес бы стрелку
// за 360° (в ноль, то есть обратно в зелёный). Поэтому зазор пропорциональный.
function upgradeArrowRedClearanceDeg(arc) {
    const room = Math.max(0, 360 - arc);
    const nudge = upgradeAngleForPercent(UPGRADE_BOUNDARY_NUDGE_PCT);
    const wanted = upgradeAngleForPercent(UPGRADE_ARROW_CLEARANCE_PCT);
    return Math.max(Math.min(nudge, room * 0.5), Math.min(wanted, room * 0.6));
}

function upgradeArrowTargetFor(won, chance, rollValue) {
    const chanceNumber = Math.max(0, Math.min(100, Number(chance) || 0));
    const arc = Math.max(0.5, Math.min(360, upgradeAngleForPercent(chanceNumber)));
    const clearance = upgradeArrowClearanceDeg(arc);
    const redClearance = upgradeArrowRedClearanceDeg(arc);
    const rollNumber = Number(rollValue);
    if (Number.isFinite(rollNumber)) {
        // Угол по броску — той же формулой, что и заливка круга.
        let desired = Math.max(0, Math.min(359.99, upgradeAngleForPercent(rollNumber)));
        // Жёсткая гарантия: стрелка ВСЕГДА в зоне, которую назвал вердикт.
        // Односторонний зажим (а не «сдвиг только у самой границы») закрывает и
        // случай противоречивых чисел от сервера: победа с броском в красной зоне
        // всё равно будет показана внутри зелёного.
        if (won) {
            if (desired > arc - clearance) desired = Math.max(0, Math.min(arc - clearance, 359.99));
        } else {
            // 100% — это всегда победа (roll <= 100), защищаемся от кривого ответа.
            const minimum = Math.min(359.99, arc + redClearance);
            if (desired < minimum) desired = minimum;
        }
        return desired;
    }
    // Броска нет (старый ответ сервера) — случайная позиция в нужной зоне.
    if (won) {
        const margin = Math.min(arc * 0.18, Math.max(arc * 0.1, 2));
        return margin + Math.random() * Math.max(arc - margin * 2, arc * 0.25);
    }
    const free = Math.max(360 - arc, 4);
    return arc + free * 0.18 + Math.random() * free * 0.64;
}

// Фаза 2 — долгое торможение easeOutQuint и догасающие покачивания (задача 116).
//
// Заказчик: «сразу после пика плавно и долго замедляется, как коньки по льду,
// без остановки рывком; в финале 2–3 догасающих покачивания ±4° и стоп».
//
//     угол(u) = старт + span * (1 - (1 - u)^power),   u = t / total
//
// Такая кривая монотонно тормозит (скорость = power·span/total·(1-u)^(power-1))
// и приходит в ноль ровно на выпавшем секторе. `power` считаем из скорости на
// стыке фаз: торможение начинается с той скорости, с которой колесо крутилось,
// — перехода «крутится → тормозит» не видно. Обычно power ≈ 5 (quint).
//
// Оборотов — ровно столько, чтобы попасть в сектор при этой скорости.
// В самом конце — 2–3 затухающих качания ±UPGRADE_SETTLE_DEG: колесо чуть
// перекатывается через риску и замирает.
function landUpgradeArrow(won, chance, duration, token, onDone, rollValue) {
    stopUpgradeArrow();
    const arrow = document.getElementById('up-arrow');
    const desired = ((upgradeArrowTargetFor(won, chance, rollValue) % 360) + 360) % 360;
    const current = ((upgradeArrowAngle % 360) + 360) % 360;
    const delta = ((desired - current) % 360 + 360) % 360;
    const budget = Math.max(UPGRADE_ARROW_MIN_LAND,
                            Math.min(UPGRADE_LAND_MS, Number(duration) || UPGRADE_LAND_MS));
    // Покачивания входят в бюджет раунда, а не добавляются сверху.
    const settleMs = Math.min(UPGRADE_SETTLE_MS, Math.max(120, budget * 0.2));
    const total = Math.max(UPGRADE_ARROW_MIN_LAND, budget - settleMs);
    const startAngle = upgradeArrowAngle;
    const seconds = total / 1000;
    // Скорость на стыке фаз — та, с которой колесо крутится прямо сейчас.
    const entrySpeed = upgradeSpinSpeedAt(upgradeSpinElapsedMs);
    // Естественный путь для easeOutQuint: средняя скорость = v/power.
    const natural = entrySpeed * seconds / UPGRADE_DECEL_POWER_NOMINAL;
    // Оборотов ровно столько, чтобы попасть на сектор: лишние обороты только
    // растягивают полёт, недостающие — заставляют колесо «переть» на финише.
    const turns = Math.max(0, Math.round((natural - delta) / 360));
    const span = delta + turns * 360;
    // power подбираем так, чтобы стартовая скорость кривой совпала с entrySpeed.
    const power = Math.max(UPGRADE_DECEL_POWER_MIN,
        Math.min(UPGRADE_DECEL_POWER_MAX,
            entrySpeed * seconds / Math.max(span, 1e-6)));
    const target = startAngle + span;
    let finished = false;
    let rafId = null;
    let fallbackTimer = null;      // объявлен до finish: иначе TDZ при раннем выходе

    const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    const finish = () => {
        if (finished) return;
        finished = true;
        if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        rafId = null;
        upgradeArrowRaf = null;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (token !== upgradeSpinToken) return;
        // Конечный угол кратен нужному (target ≡ desired mod 360) — фиксируем
        // нормализованное значение, чтобы число градусов не росло от раунда к раунду.
        setUpgradeArrowAngle(((target % 360) + 360) % 360);
        if (typeof onDone === 'function') onDone();
    };

    if (!arrow) {
        upgradeArrowAngle = target;
        finish();
        return;
    }

    // Старый WebView без requestAnimationFrame — запасной путь на CSS.
    // Крутится по-прежнему стрелка, круг стоит.
    if (typeof requestAnimationFrame !== 'function') {
        setUpgradeArrowAngle(startAngle);
        void arrow.offsetWidth;         // reflow: иначе браузер склеит transform
        arrow.style.transition = `transform ${total + settleMs}ms ${UPGRADE_LAND_EASING}`;
        upgradeArrowAngle = target;
        arrow.style.transform = `rotate(${target}deg)`;
        fallbackTimer = setTimeout(finish, total + settleMs + 150);
        return;
    }

    const startedAt = nowMs();
    const tick = () => {
        if (finished) return;
        if (token !== upgradeSpinToken) { finish(); return; }
        const elapsed = nowMs() - startedAt;
        if (elapsed < total) {
            // Торможение: easeOutQuint от скорости на стыке до нуля.
            const u = elapsed / total;
            const eased = 1 - Math.pow(1 - u, power);
            setUpgradeArrowAngle(startAngle + span * eased);
        } else {
            // Покачивания: 2–3 догасающих качания вокруг сектора, максимум ±4°.
            // Берём (1 - cos)/2, а не sin: у такой кривой скорость в нуле тоже
            // нулевая, поэтому колесо не «прыгает» на стыке с торможением —
            // оно именно докатывается и замирает.
            const tau = Math.min(1, (elapsed - total) / Math.max(1, settleMs));
            const wobble = UPGRADE_SETTLE_DEG * Math.exp(-3.5 * tau)
                * (1 - Math.cos(2 * Math.PI * UPGRADE_SETTLE_SWINGS * tau)) / 2;
            setUpgradeArrowAngle(target + wobble);
            if (tau >= 1) { finish(); return; }
        }
        rafId = requestAnimationFrame(tick);
        upgradeArrowRaf = rafId;
    };
    rafId = requestAnimationFrame(tick);
    upgradeArrowRaf = rafId;
}

// ================= СПИСАНИЕ СТАВКИ СРАЗУ =================
// Задача 29: деньги должны уходить в момент ставки, а не после анимации.
// Сервер списывает ставку ДО броска (upgrade_action), но клиент показывал
// старый баланс все 3.4 секунды прокрутки — со стороны это выглядело так,
// будто ставка не списалась. Показываем списание сразу, а итоговый баланс
// всё равно приходит с сервера в applyUpgradeServerState.
let upgradeStakePreview = null;

// Задача 54: «потолок» баланса на время раунда. Фоновый refresh профиля
// (/api/user) приходит с балансом «до ставки» — без этого ограничения игрок на
// миг видит старую сумму и решает, что списание не произошло.
let upgradeBalanceFloor = null;
let upgradeRoundActive = false;
// Задача 54: ставка, которая уже ушла на сервер. Если профиль пришёл с
// балансом «до списания» (или пришёл позже ответа), эту сумму вычитаем сами,
// иначе игрок видит старый баланс и думает, что ставка не списалась.
let upgradePendingStake = 0;
// Задача 60: когда блокировка поставлена. Ограничение живёт только на время
// реального раунда — иначе «залипший» раунд резал баланс при каждом обновлении
// профиля (вплоть до 0 при ставке «всё в банк»).
let upgradeBalanceLockedAt = 0;
const UPGRADE_BALANCE_LOCK_TTL = 60000;

function lockUpgradeBalance(baseBalance) {
    if (Number.isFinite(Number(baseBalance))) upgradeBalanceFloor = Number(baseBalance);
    upgradeBalanceLockedAt = Date.now();
}

// Блокировка баланса имеет смысл ТОЛЬКО пока раунд действительно идёт с
// сервером. Раньше флаги снимались лишь в applyUpgradeServerState и
// restoreUpgradeStakePreview: если ответ терялся, сторож (15 с) оживлял кнопку,
// а upgradeRoundActive/upgradeBalanceFloor оставались взведёнными навсегда.
// Дальше каждое обновление профиля считало limit = floor - stake и обрезало
// баланс — на скрине игрока оставался 0 при ставке 100. Теперь просроченная
// блокировка снимается сама.
function upgradeBalanceLockLive() {
    if (!Number.isFinite(upgradeBalanceFloor)) return false;
    // Раунд уже не идёт (ответ пришёл, сторож снял busy, игрок вышел) —
    // ограничивать нечего.
    if (!(upgradeBusy || upgradeFetchPending)) return false;
    if (Date.now() - upgradeBalanceLockedAt > UPGRADE_BALANCE_LOCK_TTL) return false;
    return true;
}

function clearUpgradeBalanceLock() {
    upgradeRoundActive = false;
    upgradeBalanceFloor = null;
    upgradePendingStake = 0;
    upgradeBalanceLockedAt = 0;
}

function applyUpgradeStakePreview() {
    const amount = Math.max(0, Math.round(Number(upgradeFromAmount) || 0));
    if (!amount || upgradeStakePreview) return null;
    // Задача 60: upgradePendingStake ставим только когда превью реально
    // применилось. Раньше он выставлялся до проверок, и при неудаче в памяти
    // оставалась «ставка», которой на балансе уже нет.
    const preview = { source: upgradeFrom, amount, inventory: null };
    if (upgradeFrom === 'coin') {
        // Без известного баланса «минусовать» нечего — ждём сервер.
        if (!balanceKnown || balance < amount) return null;
        preview.balanceBefore = balance;
        balance -= amount;
    } else {
        let left = amount;
        const next = [];
        inventory.forEach(item => {
            if (item === upgradeFrom && left > 0) { left -= 1; return; }
            next.push(item);
        });
        if (left > 0) return null;             // столько капсул нет — сервер откажет
        preview.inventoryBefore = inventory;
        inventory = next;
    }
    upgradePendingStake = amount;      // сумма, которую сервер списал (или спишет)
    upgradeStakePreview = preview;
    updateUI();
    return preview;
}

function restoreUpgradeStakePreview() {
    const preview = upgradeStakePreview;
    upgradeStakePreview = null;
    // Раунд не состоялся — баланс снова обычный (задача 60: снимаем всю
    // блокировку разом, чтобы она не пережила раунд).
    clearUpgradeBalanceLock();
    if (!preview) return;
    if (preview.source === 'coin' && Number.isFinite(preview.balanceBefore)) {
        balance = preview.balanceBefore;
        balanceKnown = true;
    } else if (preview.inventoryBefore) {
        inventory = preview.inventoryBefore;
    }
    updateUI();
}

// Задача 112: визуальный старт раунда ОТДЕЛЬНО от сети.
//
// Заказчик: «прокрут 6–7 секунд, исправь». Причина была не в длительности
// анимации, а в том, что перед ней ждали сеть: `ensureUserLoaded()` (а он
// внутри делает до трёх попыток загрузки профиля с паузами 0.9 с и 1.8 с).
// Пока профиль грузился, на экране не происходило ничего, и к нашим 3 с
// добавлялись секунды ожидания. Теперь стрелка раскручивается сразу по клику,
// а бюджет анимации считается от момента нажатия.
function beginUpgradeRoundVisual() {
    const token = ++upgradeSpinToken;   // всё, что прилетит от прошлых прогонов, игнорируем
    const circle = document.getElementById('up-circle');
    if (circle) { circle.classList.remove('win', 'lose'); circle.classList.add('spinning'); }
    clearUpgradeNet();
    const btn = document.getElementById('upgrade-btn');
    if (btn) {
        btn.disabled = true;
        btn.classList.remove('win', 'lose');
        btn.innerText = 'КРУТИМ...';
    }
    setUpgradeResult('Крутим...', 'spinning');
    startUpgradeArrowSpin(token);
    playSound('click');
    return token;
}

async function startUpgrade() {
    if (upgradeBusy) return;
    if (!upgradeAccessGranted()) { updateUpgradeAccess(); return tg.showAlert(accessBlockedText()); }

    // Блокировка ставится до любых await: иначе двойной клик во время загрузки
    // профиля отправил бы две ставки.
    upgradeBusy = true;
    upgradeAwaitingRestart = false;
    upgradeFetchPending = true;
    // Бюджет анимации стартует СЕЙЧАС, а не после загрузки профиля.
    upgradeStartedAt = Date.now();
    const token = beginUpgradeRoundVisual();
    armUpgradeBusyWatchdog();

    // Задача 114: профиль грузим ПАРАЛЛЕЛЬНО с запросом, а не до него.
    //
    // Раньше апгрейд сначала ждал `ensureUserLoaded()`, а тот внутри делает до
    // трёх попыток загрузки профиля с паузами 0.9 с и 1.8 с. Пока профиль
    // «думал», запрос на сервер вообще не уходил — эти секунды плюсовались к
    // 3-секундной анимации, и получалось «опять долго». Теперь запрос уходит
    // сразу после клика, а профиль догружается для интерфейса.
    const profilePromise = ensureUserLoaded().catch(() => false);

    // Локальные проверки — только по уже известным данным. Если профиль ещё не
    // пришёл, ничего не блокируем: ставку и баланс всё равно проверяет сервер.
    if (userDataLoaded) {
        // Задача 65: та же проверка, что и у карточки — апгрейд открыт всем.
        if (!upgradeAccessGranted()) {
            upgradeFetchPending = false;
            releaseUpgradeBusy();
            return tg.showAlert('Апгрейд сейчас недоступен — обновите приложение');
        }
        if (!upgradeCanStart()) {
            upgradeFetchPending = false;
            releaseUpgradeBusy();
            // Задача 54: шанс вне диапазона больше не блокирует кнопку —
            // показываем подсказку, но игру не отменяем молча.
            if (!upgradeChanceIsValid(upgradeChance())) {
                tg.showAlert(upgradeChance() > UPGRADE_MAX_CHANCE
                    ? 'Шанс выше 95% — цель слишком дешёвая, выбери подороже'
                    : 'Шанс ниже 0.5% — цель слишком дорогая, выбери подешевле');
            }
            if (upgradeFrom === 'coin' && balance < upgradeFromAmount) return tg.showAlert('Недостаточно коинов!');
            if (upgradeFrom !== 'coin' && countItem(upgradeFrom) < upgradeFromAmount) return tg.showAlert('Недостаточно капсул!');
            return tg.showAlert('Такой апгрейд сейчас невозможен');
        }
    }

    // id раунда запоминаем ДО отправки: если ответ потеряется, по нему можно
    // догнать уже сыгранный раунд (задача 70) и не потерять ставку.
    const roundId = requestId();
    lastUpgradeRequestId = roundId;
    const payload = {
        initData: tg.initData,
        item_from: upgradeFrom,
        amount_from: Math.round(upgradeFromAmount),
        item_to: upgradeTarget.kind === 'item' ? upgradeTarget.value : 'coin',
        // Ключ идемпотентности: повторная отправка не спишет ставку второй раз.
        request_id: roundId
    };
    if (upgradeTarget.kind === 'mult') payload.target_multiplier = Number(upgradeTarget.value);
    if (upgradeTarget.kind === 'chance') payload.target_chance = Number(upgradeTarget.value);

    const chance = upgradeChance();
    // Пока стрелка крутится, дуга может показывать текущую форму — это не важно.
    // Фиксируем её, как только придёт ответ сервера (см. ниже): именно серверный
    // шанс объясняет результат, и до сброса формы он не должен меняться.
    releaseUpgradeChance();
    const circle = document.getElementById('up-circle');
    if (circle && !circle.classList.contains('spinning')) circle.classList.add('spinning');
    const btn = document.getElementById('upgrade-btn');

    let data = null;
    let errorText = '';
    let unauthorized = false;
    let timedOut = false;
    const controller = (typeof AbortController === 'function') ? new AbortController() : null;
    // Задача 70: 45 с вместо 8 с. Холодный Render просыпается дольше, и раньше
    // запрос обрывался на середине: игрок читал «Сервер не ответил», а ставка
    // к этому моменту уже была списана и разыграна.
    const abortTimer = controller ? setTimeout(() => { timedOut = true; controller.abort(); }, UPGRADE_FETCH_TIMEOUT) : null;

    // Задача 114: запрос уходит СРАЗУ — не ждём ни профиль, ни что-либо ещё.
    // Отсюда и берутся честные 3 секунды: анимация идёт параллельно с сетью.
    const requestPromise = (async () => {
        try {
            const options = {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            };
            if (controller) options.signal = controller.signal;
            const res = await fetch(`${API_URL}/api/upgrade_action`, options);
            const body = await res.json().catch(() => ({}));
            return { res, body };
        } catch (e) {
            return { res: null, error: e };
        }
    })();

    // Пока сервер считает — показываем списание ставки по уже известному профилю.
    // База фиксируется ДО списания: столько уже точно не должно вернуться.
    //
    // Профиль ждём не дольше 600 мс и НЕ блокируем им ответ сервера: он нужен
    // только для красивого «ставка списалась сразу», а итоговый баланс всё
    // равно приходит с сервера. Если ответ успел раньше профиля — превью уже
    // не показываем, иначе оно перебило бы серверные цифры.
    let roundSettled = false;
    (async () => {
        const profileReady = await Promise.race([
            profilePromise,
            new Promise(resolve => setTimeout(() => resolve(null), 600)),
        ]);
        if (!profileReady || roundSettled) return;
        lockUpgradeBalance(balance);
        upgradeRoundActive = true;
        upgradeBalanceLockedAt = Date.now();
        applyUpgradeStakePreview();
    })().catch(() => {});

    const answer = await requestPromise;
    roundSettled = true;
    if (abortTimer) clearTimeout(abortTimer);
    upgradeFetchPending = false;
    if (answer.error) {
        console.error('Ошибка апгрейда', answer.error);
        errorText = timedOut ? 'Сервер не ответил. Проверьте соединение' : 'Ошибка соединения';
    } else if (!answer.res.ok) {
        errorText = (answer.body && answer.body.detail) || 'Не удалось запустить апгрейд';
        unauthorized = answer.res.status === 403;
    } else {
        data = answer.body;
    }

    // Задача 112: диагностика. Раньше «долгую крутку» списывали на анимацию, а
    // на самом деле время уходило на сеть. Теперь в консоли Telegram видно,
    // сколько реально думал сервер; при медленном ответе — предупреждение.
    const waitMs = Date.now() - upgradeStartedAt;
    if (waitMs > UPGRADE_DURATION) {
        console.warn(`Апгрейд: сервер ответил за ${waitMs} мс — дольше бюджета `
            + `${UPGRADE_DURATION} мс, стрелка догоняет ответ и тормозит плавно`);
    } else {
        console.info(`Апгрейд: ответ сервера за ${waitMs} мс`);
    }

    if (token !== upgradeSpinToken) {
        // Раунд отменён (например, открыли экран заново). Результат всё равно
        // пришёл с сервера: баланс и инвентарь надо применять, иначе игрок увидит
        // «ставку списали, приза нет» — и обязательно снимаем блокировку, иначе
        // кнопка навсегда оставалась в «КРУТИМ...» (то самое «залипание»).
        releaseUpgradeBusy();
        if (data) {
            applyUpgradeServerState(data);
            try { updateUI(); } catch (e) {}
            await loadUserData().catch(() => {});
            checkPendingUpgradeResult();
        }
        return;
    }

    // Задача 110: «крутка ВСЕГДА 3 секунды». Торможение = ровно остаток бюджета
    // UPGRADE_DURATION минус уже прошедшее ожидание. Никаких «+фикс. торможение»
    // сверху: на быстром сервере суммарно выходит 3.0 с, на медленном —
    // ожидание + короткий плавный доворот (минимум UPGRADE_ARROW_MIN_LAND).
    const elapsed = Date.now() - upgradeStartedAt;
    const remaining = Math.min(UPGRADE_LAND_MS,
        Math.max(UPGRADE_ARROW_MIN_LAND, UPGRADE_DURATION - elapsed));

    if (errorText || !data) {
        stopUpgradeArrow();
        // Задача 70: прежде чем говорить «сервер не ответил», проверяем, не
        // сыгран ли раунд на самом деле. Раньше ставка уже была списана и
        // разыграна, а игрок видел ошибку — деньги «сгорали».
        const played = await fetchPlayedUpgrade(lastUpgradeRequestId);
        if (played) {
            console.info('Апгрейд: ответ потерялся, раунд забран повторно', played);
            applyUpgradeServerState(played);
            if (btn) { btn.disabled = false; btn.classList.remove('win', 'lose'); }
            finishUpgradeAnimation(played, upgradeEffectiveChance(played, chance) || chance);
            try { updateUI(); } catch (e) {}
            return;
        }
        // Ставка не сыграла — возвращаем показанный баланс/капсулы на место.
        restoreUpgradeStakePreview();
        if (circle) circle.classList.remove('spinning', 'win', 'lose');
        releaseUpgradeBusy();
        setUpgradeResult(errorText || 'Не удалось запустить апгрейд', 'error');
        if (btn) { btn.disabled = false; btn.innerText = 'АПГРЕЙД'; }
        // 403 теперь значит только «техработы/бан» — права админа не трогаем,
        // иначе после одного такого ответа апгрейд запирался до перезагрузки.
        if (unauthorized) updateUpgradeAccess();
        tg.showAlert(errorText || 'Не удалось запустить апгрейд');
        renderUpgrade();
        // Ставка могла уйти на сервер, даже если ответ потерялся — сверяем баланс
        // и подтягиваем результат из лога, чтобы приз не потерялся молча.
        if (!unauthorized) {
            try { await loadUserData(); } catch (e) {}
            checkPendingUpgradeResult();
        }
        return;
    }

    // Сервер присылает won (он же success). Основной флаг — won, success оставляем запасным.
    const won = data.won === undefined ? Boolean(data.success) : Boolean(data.won);
    // Шанс, с которым реально играли, — это data.chance с сервера. Клиентский
    // расчёт может разойтись с ним (округления, множитель), и тогда стрелка
    // останавливалась внутри сектора, хотя сервер бросил проигрыш.
    const roundChance = upgradeEffectiveChance(data, chance) || chance;
    lockUpgradeChance(roundChance);
    landUpgradeArrow(won, roundChance, remaining, token, () => {
        if (circle) circle.classList.remove('spinning');
        if (token !== upgradeSpinToken) return;
        finishUpgradeAnimation(data, roundChance);
    }, data.roll);
}

// Задача 70: id последнего отправленного раунда. Нужен, если ответ потерялся:
// «Сервер не ответил» больше не значит «ставка сгорела».
let lastUpgradeRequestId = null;

// Догнать уже сыгранный раунд по request_id. Сервер не списывает ставку
// повторно — он возвращает результат, который уже записан в журнале.
async function fetchPlayedUpgrade(requestId) {
    if (!requestId) return null;
    try {
        const res = await fetch(`${API_URL}/api/upgrade_action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData, replay_of: requestId })
        });
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        return data && typeof data === 'object' ? data : null;
    } catch (e) {
        return null;
    }
}

// Единая точка применения ответа сервера: баланс и инвентарь берём только отсюда,
// чтобы любая ветка (успех, отмена раунда, восстановление из лога) давала одно и то же.
function applyUpgradeServerState(data) {
    if (!data) return false;
    // Серверное состояние — единственная правда: раунд закрыт, ограничение снято.
    clearUpgradeBalanceLock();
    upgradeStakePreview = null;      // пришло серверное состояние — превью не нужно
    const nextBalance = Number(data.new_balance);
    if (Number.isFinite(nextBalance)) {
        balance = nextBalance;
        balanceKnown = true;
    }
    const nextInventory = Array.isArray(data.new_inventory) ? data.new_inventory
        : (Array.isArray(data.inventory) ? data.inventory : null);
    if (nextInventory) inventory = nextInventory;
    return true;
}

async function ackUpgradeLog(logId) {
    if (!tg.initData) return;
    const body = JSON.stringify({
        initData: tg.initData,
        log_id: Number.isFinite(Number(logId)) ? Number(logId) : null
    });
    // Две попытки: если отметка не дойдёт, тот же раунд снова всплывёт как
    // «пропущенный», и игрок примет его за результат новой ставки.
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await fetch(`${API_URL}/api/upgrade_ack`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body
            });
            if (res.ok) return;
        } catch (e) { /* попробуем ещё раз */ }
        if (attempt === 0) await new Promise(r => setTimeout(r, 1200));
    }
}

// Статистика апгрейдов живёт на сервере: иначе счётчики сбрасывались при каждом открытии.
async function loadUpgradeHistory() {
    if (!tg.initData) return null;
    try {
        const res = await fetch(`${API_URL}/api/upgrade_history`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData })
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (data && data.stats) {
            upgradeStats.total = Number(data.stats.total) || 0;
            upgradeStats.wins = Number(data.stats.wins) || 0;
            upgradeStats.best = Number(data.stats.best) || 0;
            updateUpgradeStatsUI();
        }
        return data;
    } catch (e) {
        return null;
    }
}

// Показываем результат, который сервер уже выплатил, но игрок его не видел
// (закрыл приложение, таймаут запроса, перезапуск анимации).
function showMissedUpgradeResult(row, liveCoins) {
    if (!row || upgradeBusy) return false;
    const rowId = Number(row.id);
    if (Number.isFinite(rowId)) {
        if (upgradeShownLogIds.has(rowId)) return false;
        upgradeShownLogIds.add(rowId);
    }
    const won = Boolean(row.won);
    const chance = Number(row.chance) || 0;
    lockUpgradeChance(chance);
    // Задача 60: баланс берём из живого профиля (сервер отдаёт его в coins),
    // а coins_after из журнала — только запасной вариант. Иначе «прошлый раунд»
    // с недописанным журналом показывал 0 вместо настоящего баланса.
    applyUpgradeServerState({
        new_balance: Number.isFinite(liveCoins) ? liveCoins : row.coins_after,
    });

    const circle = document.getElementById('up-circle');
    if (circle) {
        circle.classList.remove('spinning', 'win', 'lose');
        circle.classList.add(won ? 'win' : 'lose');
        setUpgradeRingPercent(chance);
    }
    setUpgradeArrowAngle(((upgradeArrowTargetFor(won, chance, row.roll) % 360) + 360) % 360);
    const chanceEl = document.getElementById('up-chance');
    if (chanceEl) chanceEl.innerText = chance.toFixed(2) + '%';
    const btn = document.getElementById('upgrade-btn');
    if (btn) {
        btn.disabled = false;
        btn.classList.remove('win', 'lose');
        btn.innerText = 'ИГРАТЬ ЗАНОВО';
    }
    upgradeAwaitingRestart = true;
    releaseUpgradeBusy();
    setUpgradeNetFromResult(won, row);
    // Обязательная пометка: это НЕ результат текущей ставки, а прошлый раунд,
    // который игрок не увидел. Без неё легко решить, что приз «не засчитали».
    const prefix = '🕓 Прошлый раунд: ';
    if (won) {
        const text = row.win_item === 'coin'
            ? `${prefix}✅ выплата ${coinAmount(row.win_amount)}`
            : `${prefix}✅ ${upgradeItemEmoji(row.win_item)} ${upgradeItemName(row.win_item)} x${row.win_amount}`;
        setUpgradeResult(text, 'win');
    } else {
        setUpgradeResult(row.item_from === 'coin'
            ? `${prefix}❌ Не повезло — ставка сгорела`
            : `${prefix}❌ Не повезло — капсулы сгорели`, 'lose');
    }
    updateUI();
    ackUpgradeLog(row.id);
    return true;
}

async function checkPendingUpgradeResult() {
    if (upgradeBusy) return false;
    const data = await loadUpgradeHistory();
    if (!data || !data.available || !data.last_unseen) return false;
    // coins — живой баланс профиля из /api/upgrade_history (задача 60).
    return showMissedUpgradeResult(data.last_unseen, Number(data.coins));
}

// Результат уже посчитан сервером: здесь только показываем его игроку.
function finishUpgradeAnimation(data, chance) {
    if (!data) return;
    releaseUpgradeBusy();
    const circle = document.getElementById('up-circle');
    const btn = document.getElementById('upgrade-btn');
    // Сервер присылает won (он же success). Основной флаг — won, success оставляем запасным.
    const won = data.won === undefined ? Boolean(data.success) : Boolean(data.won);

    applyUpgradeServerState(data);

    upgradeStats.total += 1;
    if (won) upgradeStats.wins += 1;
    const rewardCoins = data.win_item === 'coin' ? Number(data.win_amount) || 0 : 0;
    const rewardItems = data.win_item && data.win_item !== 'coin' ? Number(data.win_amount) || 0 : 0;
    const rewardValue = rewardCoins || (rewardItems ? upgradePrice(data.win_item) * rewardItems : 0);
    if (won && rewardValue > upgradeStats.best) upgradeStats.best = rewardValue;

    if (circle) {
        circle.classList.remove('spinning', 'win', 'lose');
        circle.classList.add(won ? 'win' : 'lose');
        setUpgradeRingPercent(chance);
    }
    // Финальная сверка: стрелка обязана стоять в зоне вердикта. Если анимацию
    // прервали (быстрый повторный клик, уход с экрана) — доводим её сами тем же
    // расчётом, что и при прокрутке.
    if (data.roll != null && document.getElementById('up-arrow')) {
        setUpgradeArrowAngle(((upgradeArrowTargetFor(won, chance, data.roll) % 360) + 360) % 360);
    }
    const chanceEl = document.getElementById('up-chance');
    if (chanceEl) chanceEl.innerText = (Number(chance) || 0).toFixed(2) + '%';

    if (btn) {
        // Кнопка сразу готова к следующему раунду: синяя, с обычной надписью.
        // Раньше она оставалась заблокированной «ПОБЕДА/ПРОИГРЫШ» навсегда —
        // новую ставку можно было сделать только перезайдя в игру.
        btn.disabled = false;
        btn.classList.remove('win', 'lose');
        btn.innerText = 'ИГРАТЬ ЗАНОВО';
    }
    upgradeAwaitingRestart = true;

    setUpgradeNetFromResult(won, data);

    // Диагностика честности: вердикт сервера обязан совпадать с броском.
    // Сравниваем с тем шансом, по которому сервер считал вердикт (real_chance),
    // и заодно проверяем, что стрелка действительно в секторе успеха.
    const rollNumber = Number(data.roll);
    const chanceNumber = Number(chance);
    const expectedWon = upgradeRollWon(rollNumber, chanceNumber);
    if (expectedWon !== null && won !== expectedWon) {
        console.error('Апгрейд: бросок и вердикт расходятся', {
            roll: rollNumber, chance: chanceNumber, visualChance: data.chance, won,
        });
    }
    const insideSector = upgradeRollInsideSector(rollNumber, chanceNumber);
    if (insideSector !== null && insideSector !== won) {
        console.error('Апгрейд: стрелка и вердикт расходятся', {
            roll: rollNumber, chance: chanceNumber,
            angle: upgradeAngleForPercent(rollNumber),
            sectorDeg: upgradeAngleForPercent(chanceNumber), won,
        });
    }

    if (won) {
        // Ровно один аккуратный текст под кнопкой: «✅ Успех! Выплата X».
        const text = data.win_item === 'coin'
            ? `✅ Успех! Выплата ${coinAmount(data.win_amount)}`
            : `✅ Успех! Получено: ${upgradeItemEmoji(data.win_item)} ${upgradeItemName(data.win_item)} x${data.win_amount}`;
        setUpgradeResult(text, 'win');
        // Огромную всплывающую цифру здесь больше не показываем: она накрывала
        // круг и шанс. Итог виден строкой «✅ Успех! Выплата X» под кнопкой.
        playSound('win');
        try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
    } else {
        // Красный текст под кругом — ровно «❌ Не повезло».
        // Что именно сгорело (коины/капсулы и сколько), видно в блоке под кругом
        // (.up-net), поэтому дублировать это здесь больше не нужно.
        setUpgradeResult('❌ Не повезло', 'lose');
        playSound('lose');
        try { tg.HapticFeedback.notificationOccurred('error'); } catch (e) {}
    }

    updateUI();
    // Помечаем результат просмотренным, чтобы он не выскочил снова при входе.
    ackUpgradeLog(data.log_id);
}

// ================= МИНЫ =================
// Позиции мин, кэф и выплату считает сервер (/api/mines_*), клиент только рисует ответ.
// Так надбавка к риску первого клика и защита от двойного «Забрать» живут на сервере.
let minesActive = false, minesCoef = 1.0, minesSafeOpened = 0, selectedMines = 1, minesBet = 0;
const MINES_CELLS = 16;
const board = document.getElementById('mines-board');
if (board) {
    for (let i = 0; i < MINES_CELLS; i++) { const cell = document.createElement('div'); cell.className = 'cell'; cell.dataset.index = i; cell.onclick = () => clickMineCell(cell); board.appendChild(cell); }
}

function selectMines(count, element) {
    if (minesActive) return;
    selectedMines = count;
    document.querySelectorAll('.mine-btn').forEach(btn => btn.classList.remove('active'));
    if (element) element.classList.add('active');
}

function minesButton() { return document.getElementById('mines-btn'); }
function setMinesButton(html, background, disabled) {
    const btn = minesButton();
    if (!btn) return;
    btn.innerHTML = html;
    if (background) btn.style.background = background;
    btn.disabled = Boolean(disabled);
}
function updateMinesInfo(coef, cashout) {
    const coefEl = document.getElementById('mines-current-coef');
    const cashEl = document.getElementById('mines-cashout-amount');
    if (coefEl) coefEl.innerText = `x${Number(coef || 1).toFixed(2)}`;
    if (cashEl) cashEl.innerHTML = coinAmount(cashout || 0);
}
// Алмаз в безопасной клетке рисуем SVG, а не эмодзи 💎: на части устройств
// эмодзи приезжает с синим квадратом-подложкой, и открытая клетка выглядела
// как «сломанная иконка». Векторный кристалл одинаковый везде.
const MINES_GEM_SVG = `<svg class="cell-gem" viewBox="0 0 32 32" aria-hidden="true">
    <polygon points="8,6 24,6 30,13 16,29 2,13" fill="#bfefff" stroke="rgba(255,255,255,0.9)" stroke-width="1.2" stroke-linejoin="round"/>
    <polygon points="8,6 24,6 21,13 11,13" fill="#eaffff" opacity="0.95"/>
    <polygon points="2,13 11,13 16,29" fill="#7fd8ff"/>
    <polygon points="21,13 30,13 16,29" fill="#4bb6f5"/>
    <polygon points="11,13 21,13 16,29" fill="#9fe6ff"/>
</svg>`;

function resetMinesCells() {
    document.querySelectorAll('.cell').forEach(c => {
        c.className = 'cell'; c.innerHTML = ''; c.style.pointerEvents = 'auto';
    });
}
function lockMinesCells() {
    document.querySelectorAll('.cell').forEach(c => { c.style.pointerEvents = 'none'; });
}
function revealMines(positions, hitIndex) {
    (positions || []).forEach(index => {
        const cell = board && board.children[index];
        if (!cell) return;
        cell.classList.add('flipped', 'bad');
        cell.innerHTML = index === hitIndex ? '💥' : '💣';
    });
}
function resetMinesRound() {
    minesActive = false;
    minesCoef = 1.0; minesSafeOpened = 0; minesBet = 0;
    lockMinesCells();
    setMinesButton('Сделать ставку', '#007aff', false);
    updateMinesInfo(1, 0);
}

async function minesAction() {
    if (isProcessing) return;
    if (!userDataLoaded) {
        await loadUserData();
        if (!userDataLoaded) return tg.showAlert("Не удалось загрузить баланс. Проверьте соединение и попробуйте снова.");
    }
    if (minesActive) return cashoutMines();
    return startMines();
}

async function startMines() {
    if (isProcessing) return;
    const bet = getBet('mines');
    if (bet < 10) return tg.showAlert("Минимальная ставка 10 коинов");
    if (balance < bet) return tg.showAlert("Недостаточно средств!");
    if (!isAdminId(user && user.id) && bet > 10000) return tg.showAlert("Максимальная ставка 10 000 коинов");

    isProcessing = true;
    // Задача 106: ставка в минах принимается мгновенно — баланс и сетка
    // переключаются сразу, а ответ сервера только подтверждает раунд. Раньше
    // кнопка писала «Загрузка...», и до ответа ничего не происходило.
    const balanceBefore = balance;
    balance = Math.max(0, balance - bet);
    balanceKnown = true;
    updateUI();
    minesActive = true; minesCoef = 1.0; minesSafeOpened = 0; minesBet = bet;
    currentBet = bet;
    resetMinesCells();
    lockMinesCells();                 // откроем, когда сервер подтвердит раунд
    updateMinesInfo(1, bet);
    setMinesButton('Ставка принята…', '#555', true);
    playSound('click');
    try {
        const res = await fetch(`${API_URL}/api/mines_start`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData, amount: bet, mines: selectedMines,
                                   request_id: requestId() })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            // Раунд не начался — откатываем ставку и сетку.
            balance = balanceBefore; updateUI();
            resetMinesCells();
            resetMinesRound();
            tg.showAlert(data.detail || "Не удалось начать игру");
            return;
        }
        balance = Number(data.new_balance); balanceKnown = true; updateUI();
        minesCoef = 1.0; minesSafeOpened = 0; minesBet = bet;
        // Сервер подтвердил раунд — клетки снова доступны.
        document.querySelectorAll('.cell').forEach(c => { c.style.pointerEvents = 'auto'; });
        setMinesButton(`Забрать (${coinAmount(bet)})`, '#34c759', false);
        // Задача 79: профиль и история должны увидеть катку сразу, а не через кэш.
        refreshProfileStatsSoon();
    } catch (e) {
        balance = balanceBefore; updateUI();
        resetMinesCells();
        resetMinesRound();
        tg.showAlert("Ошибка соединения. Ставка не принята, попробуйте ещё раз.");
    } finally {
        isProcessing = false;
        if (!minesActive) setMinesButton('Сделать ставку', '#007aff', false);
    }
}

async function cashoutMines() {
    if (isProcessing) return;
    isProcessing = true;
    // Блокируем кнопку сразу: повторный клик физически невозможен, пока идёт запрос.
    setMinesButton('Забираем...', '#555', true);
    let paid = false;
    try {
        const res = await fetch(`${API_URL}/api/mines_cashout`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            tg.showAlert(data.detail || "Не удалось забрать выигрыш");
        } else {
            balance = Number(data.new_balance); balanceKnown = true; updateUI();
            paid = true;
            showWin(`+ ${coinAmount(data.win_amount)}`);
            playSound('win');
            // Задача 79: выигрыш в истории — сразу, без ожидания конца кэша.
            refreshProfileStatsSoon();
        }
    } catch (e) {
        tg.showAlert("Ошибка соединения. Попробуйте забрать ещё раз.");
    } finally {
        isProcessing = false;
        if (paid) {
            minesActive = false;
            // Сразу возвращаем кнопку в «Сделать ставку» — никакого второго начисления.
            resetMinesRound();
        } else {
            // Не удалось — возвращаем зеленую кнопку, чтобы игрок мог попробовать снова.
            setMinesButton(`Забрать (${coinAmount(Math.floor(minesBet * minesCoef))})`, '#34c759', false);
        }
    }
}

async function clickMineCell(cell) {
    if (!minesActive || isProcessing) return;
    const index = parseInt(cell.dataset.index);
    if (Number.isNaN(index) || cell.classList.contains('flipped')) return;

    isProcessing = true;
    // Задача 50: клетка НЕ «висит» на анимации. Раньше ответ ждали до 0.4 с
    // анимации переворота, а при медленном сервере — ещё дольше, и игра
    // казалась тормозной. Теперь запрос уходит сразу, ответ рисуется, как
    // только пришёл, а спиннер появляется лишь если сервер молчит >180 мс.
    cell.classList.add('flipped');
    playSound('click');
    const slowTimer = setTimeout(() => cell.classList.add('loading'), 180);
    try {
        const res = await fetch(`${API_URL}/api/mines_open`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: tg.initData, cell: index })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            cell.classList.remove('flipped', 'loading');
            tg.showAlert(data.detail || "Не удалось открыть клетку");
            return;
        }
        cell.classList.remove('loading');
        if (data.hit) {
            cell.classList.add('bad');
            revealMines(data.positions, index);
            playSound('boom');
            minesActive = false;
            lockMinesCells();
            setMinesButton('Сделать ставку', '#007aff', false);
            updateMinesInfo(1, 0);
            return;
        }
        cell.classList.add('good');
        cell.innerHTML = MINES_GEM_SVG;
        minesSafeOpened = Number(data.opened_count) || 0;
        minesCoef = Number(data.coef) || 1;
        const cashout = Number(data.cashout) || 0;
        updateMinesInfo(minesCoef, cashout);
        setMinesButton(`Забрать (${coinAmount(cashout)})`, '#34c759', false);
    } catch (e) {
        cell.classList.remove('flipped', 'loading');
        tg.showAlert("Ошибка соединения. Клетка не открыта.");
    } finally {
        clearTimeout(slowTimer);
        isProcessing = false;
    }
}

// ================= АРЕНА (ХОККЕЙ) =================
// Минимальная ставка арены: то же число, что ARENA_MIN_BET в api.py.
const ARENA_MIN_BET_CLIENT = 100;

async function placeHockeyBet(team) {
    if (isProcessing) return;
    const input = document.getElementById('hockey-bet');
    // Задача 56: минимум арены — 100. Задача 58: НЕ подставляем его молча.
    // Раньше `Math.max(100, 10)` превращало введённые 10 в 100 и выглядело как
    // «ставлю 10, оно ставит 100». Теперь показываем, что не так, и не отправляем.
    const entered = parseInt(input && input.value);
    const bet = Number.isFinite(entered) ? entered : 0;
    if (bet < ARENA_MIN_BET_CLIENT) {
        markArenaBetTooLow('hockey', bet);
        return tg.showAlert(`Минимальная ставка ${ARENA_MIN_BET_CLIENT} коинов. `
            + `Вы ввели ${bet > 0 ? bet : 'пустое поле'} — уменьшить минимум нельзя.`);
    }
    markArenaBetTooLow('hockey', bet);
    if (balance < bet) return tg.showAlert("Недостаточно коинов!");
    if (!isAdminId(user && user.id) && bet > 10000) return tg.showAlert("Максимальная ставка 10 000 коинов");

    isProcessing = true;
    // Задача 106: «Поставить ставку» откликается МГНОВЕННО. Заказчик: «при
    // нажатии поставить ставку есть небольшие лаги, ставка идёт около 1 сек».
    // Раньше кнопка ждала ответ сервера (до 3 попыток по 8 с), и всё это время
    // экран выглядел мёртвым. Теперь списываем ставку и помечаем кнопку сразу,
    // а ответ сервера только уточняет баланс. Не приняли — откатываем.
    const balanceBefore = balance;
    balance = Math.max(0, balance - bet);
    balanceKnown = true;
    updateUI();
    playSound('click');
    const betButton = document.getElementById(team ? `team-${team}-btn` : 'hockey-btn');
    const betButtonLabel = betButton ? betButton.textContent : '';
    if (betButton) { betButton.disabled = true; betButton.textContent = 'Ставка идёт…'; }
    try {
        // team передаём только в командном режиме: сервер сам проверит, что
        // игрок не ставит за обе команды в одном раунде.
        // Арена ставки: командная (если нажата красная/синяя кнопка) или та,
        // что открыта. Котлы независимы, поэтому в одном раунде можно
        // поставить и в обычную, и в командную арену.
        //
        // Задача 86: request_id один на попытку ставки. По таймауту повторяем
        // ТОТ ЖЕ запрос — сервер вернёт сохранённый ответ и деньги не спишет
        // второй раз. Раньше каждый повтор получал новый id, и после
        // «Сервер не ответил вовремя» игрок ставил снова — списывалось дважды.
        const payload = { amount: bet, request_id: requestId(), arena: team ? 'team' : arenaState.view };
        if (team) payload.team = team;
        let data = null, lastError = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                data = await apiPost('/api/place_bet', payload, { timeout: 8000 });
                break;
            } catch (e) {
                lastError = e;
                const retriable = e && (e.status === 0 || e.status >= 500);
                if (!retriable || attempt === 3) break;
                await new Promise(resolve => setTimeout(resolve, 350 * attempt));
            }
        }
        if (!data) throw (lastError || new Error("Ошибка соединения"));
        balance = Number(data.new_balance);
        if (Number.isFinite(balance)) { balanceKnown = true; updateUI(); }
        if (team) { arenaState.myTeam = team; updateArenaModeUI(arenaState.view, team); }
        pollHockeyState();
    } catch (e) {
        // Ставку не приняли — возвращаем показанный баланс, чтобы на экране не
        // осталось «списанных» коинов.
        balance = balanceBefore;
        updateUI();
        // Настоящая причина вместо «Ставки закрыты!» на любой сбой.
        tg.showAlert(e && e.message ? e.message : "Ошибка соединения");
        // Ставка могла дойти до сервера, а ответ — нет. Перечитываем профиль,
        // чтобы на экране был настоящий баланс, а не догадка.
        if (typeof loadUserData === 'function') loadUserData({ attempts: 1 }).catch(() => {});
    } finally {
        if (betButton) { betButton.disabled = false; betButton.textContent = betButtonLabel; }
    }
    isProcessing = false;
}

const HOCKEY_ROLL_DURATION = 9.0;
// Шаг симуляции мяча на сервере (api.py): 0.05 с на точку траектории.
const HOCKEY_SIMULATION_STEP = 0.05;

// Доля круга (проценты) → градусы. 0° — верх круга, по часовой стрелке.
function arenaAngleForShare(percent) {
    return Math.max(0, Math.min(360, (Number(percent) || 0) * 3.6));
}

function arenaShapes(state) {
    const sectors = (state && Array.isArray(state.sectors) && state.sectors.length)
        ? state.sectors
        : ((state && Array.isArray(state.players)) ? state.players : []);
    return sectors.filter(item => Number(item.bet) > 0);
}

// ================= ОБЩЕЕ ДЛЯ ОБОИХ АРЕН =================
// Задача 29: главный баг «иконки дёргаются, анимаций нет» — арена
// перерисовывалась ЦЕЛИКОМ каждые 200 мс (опрос состояния). Каждый новый
// элемент заново запускал CSS-анимацию появления, поэтому вместо анимации
// был рывок. Теперь у обеих арен есть «подпись» состояния: если игроки и
// ставки не изменились, DOM не трогаем вообще.
function arenaSignature(list, extra) {
    return list.map(item => [
        item.id, item.bet, item.color, item.team || '', item.avatar || '',
        (item.name || '').length,
    ].join(':')).join('|') + '||' + (extra || '');
}

// ================= КОМАНДНАЯ АРЕНА: КРУГ =================
const arenaCircleCache = { signature: null };

// Рисует круг: conic-gradient из секторов (размер = доля ставки) + аватарки
// внутри каждого сектора. Чем больше ставка — тем больше сектор и аватарка.
function renderArenaCircle(state) {
    const pie = document.getElementById('arena-pie');
    const chips = document.getElementById('arena-players');
    if (!pie || !chips) return;

    const sectors = arenaShapes(state);
    if (!sectors.length) {
        pie.style.background = 'radial-gradient(circle at 50% 50%, #1c1c1c 0 62%, #0f0f0f 63%)';
        if (arenaCircleCache.signature !== 'empty') {
            arenaCircleCache.signature = 'empty';
            chips.innerHTML = '<span class="arena-empty">Ждём ставок…</span>';
        }
        return;
    }

    const finalX = state && state.status === 'finished' && state.roll_data
        ? Number(state.roll_data.final_x) : null;
    const winnerId = state && state.winner_team
        ? state.winner_team
        : (state && state.winner ? String(state.winner.id) : null);
    const signature = arenaSignature(sectors, `${winnerId || ''}:${state && state.status}`);
    if (signature === arenaCircleCache.signature) return;   // ничего не изменилось
    arenaCircleCache.signature = signature;

    const totalBet = sectors.reduce((sum, sector) => sum + Math.max(0, Number(sector.bet) || 0), 0) || 1;
    let cursor = 0;
    const stops = [];
    const geometry = [];
    sectors.forEach(sector => {
        const share = Math.max(0, Number(sector.bet) || 0) / totalBet * 100;
        const start = cursor;
        const end = Math.min(100, cursor + share);
        const color = sector.color || (sector.id === 'red' ? '#ff3b30' : sector.id === 'blue' ? '#007aff' : '#5856d6');
        stops.push(`${color} ${arenaAngleForShare(start).toFixed(2)}deg ${arenaAngleForShare(end).toFixed(2)}deg`);
        geometry.push({ sector, start, end, share, color });
        cursor = end;
    });
    pie.style.background = `conic-gradient(from 0deg, ${stops.join(', ')})`;
    pie.classList.toggle('settled', finalX !== null || Boolean(winnerId));

    chips.innerHTML = geometry.map(item => {
        const mid = (item.start + item.end) / 2;               // процент круга
        const angle = arenaAngleForShare(mid) * Math.PI / 180; // радианы от верха
        // Чип ставим на 33% радиуса: внутри своего сектора, но не в центре.
        const radius = 0.33;
        const left = 50 + Math.sin(angle) * radius * 100;
        const top = 50 - Math.cos(angle) * radius * 100;
        const size = Math.max(26, Math.min(46, 20 + item.share * 0.62));
        const name = item.sector.name || item.sector.username || 'Игрок';
        const isWinner = Boolean(winnerId) && (String(item.sector.id) === String(winnerId)
            || (item.sector.is_team && String(item.sector.id) === String(state.winner_team)));
        const avatar = !item.sector.is_team && item.sector.avatar && String(item.sector.avatar).startsWith('http')
            ? `<img src="${escapeHtml(item.sector.avatar)}" alt="">`
            : `<span class="arena-chip-letter">${escapeHtml(String(name).slice(0, 1).toUpperCase())}</span>`;
        const label = item.sector.is_team
            ? `${escapeHtml(name)} · ${item.share.toFixed(0)}%`
            : `${escapeHtml(shortName(name, 10))}`;
        return `<div class="arena-chip${isWinner ? ' win' : ''}" style="left:${left.toFixed(2)}%; top:${top.toFixed(2)}%; --chip-size:${size.toFixed(0)}px; --chip-color:${escapeHtml(item.color)};">
                    <span class="arena-chip-avatar">${avatar}</span>
                    <span class="arena-chip-label">${label}</span>
                </div>`;
    }).join('');
}

// ================= КОМАНДНАЯ АРЕНА: СТРЕЛКА =================
// Крутится как стрелка Апгрейда (ровное вращение 900°/с), а на финише
// ЗАМЕДЛЯЕТСЯ ПОСТЕПЕННО: скорость падает по экспоненте, поэтому в первую
// секунду стрелка летит почти с прежней скоростью, дальше всё медленнее и к
// концу почти замирает. Раньше финиш был одной CSS-кривой cubic-bezier — на
// пяти секундах она сбрасывала почти всё замедление в первые полсекунды, и
// выглядело так, будто стрелка резко тормозит, а потом ползёт.
// Задача 37: затухание считаем на каждом кадре (requestAnimationFrame).
const ARENA_POINTER_SPEED = 900;          // °/с — как стартовая скорость апгрейда
const ARENA_POINTER_LAND_MS = 5000;       // длительность финишного доезда
// Задача 42: прокрут как в апгрейде — РАЗГОН (скорость растёт постепенно),
// потом ТОРМОЖЕНИЕ, причём на последней секунде стрелка уже еле ползёт.
// Задача 44: весь бросок сокращён до 5–6 секунд — 2 с разгон + 3.5 с торможение
// = 5.5 с. Раньше было 8 с, и игроки жаловались, что «слишком долго крутится».
const ARENA_SPIN_UP_MS = 2000;
const ARENA_SPIN_DOWN_MS = 3500;
const ARENA_TEAM_ROLL_MS = ARENA_SPIN_UP_MS + ARENA_SPIN_DOWN_MS;
// Доля пути за разгон при скорости, растущей как 1 − e^(−3u): площадь под
// такой кривой на отрезке u∈[0,1].
const ARENA_SPIN_UP_AREA = 1 - (1 - Math.exp(-3)) / 3;

function arenaNowMs() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

// Путь, который стрелка проходит за 3 секунды разгона (≈1844°, т.е. ~5 оборотов).
function arenaSpinUpDistance() {
    // Оборотов должно быть столько же, сколько раньше: короткий бросок не
    // должен выглядеть «ленивым» — скорость подстраивается под новую длину.
    return ARENA_POINTER_SPEED * (ARENA_SPIN_UP_MS / 1000) * ARENA_SPIN_UP_AREA;
}

// Нормированный пройденный путь за разгон: 0 → 1, скорость в конце ~0.95 полной.
function arenaSpinUpProgress(u) {
    if (!(u > 0)) return 0;
    if (u >= 1) return 1;
    return (u - (1 - Math.exp(-3 * u)) / 3) / ARENA_SPIN_UP_AREA;
}
// Резерв, если в WebView нет requestAnimationFrame: тот же доезд через CSS.
const ARENA_POINTER_LAND_EASING = 'cubic-bezier(0.1, 0.7, 0.1, 1)';
// Победителя показываем только ПОСЛЕ того, как стрелка встала / мяч замер.
const ARENA_WINNER_DELAY_MS = 1200;        // обычная арена: мяч уже замер
// Задача 43: после остановки стрелки даём ПАУЗУ 1.6 с — игрок должен увидеть,
// на каком цвете она встала, и только потом выезжает плашка результата.
// Раньше плашка появлялась почти сразу, и «торможения» никто не замечал.
const ARENA_WINNER_AFTER_LAND_MS = 1100;

function arenaPointerNode() { return document.getElementById('arena-pointer'); }

// Угол ставится мгновенно (фаза вращения и сброс); плавный финиш включает
// transition сам и зовёт этот хелпер с keepTransition.
function arenaPointerSetAngle(deg, keepTransition) {
    arenaPointer.angle = deg;
    const pointer = arenaPointerNode();
    if (!pointer) return;
    if (!keepTransition) pointer.style.transition = 'none';
    pointer.style.transform = `rotate(${deg.toFixed(2)}deg)`;
}

function arenaPointerStopSpin() {
    arenaPointer.spinning = false;
    if (arenaPointer.rafId) cancelAnimationFrame(arenaPointer.rafId);
    arenaPointer.rafId = null;
    const pointer = arenaPointerNode();
    if (pointer) pointer.classList.remove('spinning');
}

function arenaResetPointer() {
    arenaPointerStopSpin();
    arenaPointer.landToken = (arenaPointer.landToken || 0) + 1;   // отменяем незавершённый финиш
    arenaPointer.angle = 0;
    arenaPointer.landedRound = null;
    const pointer = arenaPointerNode();
    if (pointer) {
        pointer.style.transition = 'none';
        pointer.style.transform = 'rotate(0deg)';
        pointer.classList.remove('landing');
    }
}

// Сколько градусов набежит при скорости v(t) = v0·e^(−k·t) за seconds секунд.
function arenaDecayCoverage(v0, k, seconds) {
    if (!(k > 0)) return v0 * seconds;
    return (v0 / k) * (1 - Math.exp(-k * seconds));
}

// Подбираем коэффициент затухания k так, чтобы за totalMs набежало ровно
// distance градусов: стрелка стартует со скорости вращения и плавно гаснет.
function arenaDecayFactor(distance, totalMs, v0) {
    const seconds = Math.max(0.1, Number(totalMs) / 1000);
    let lo = 0.01, hi = 40;
    for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (arenaDecayCoverage(v0, mid, seconds) > distance) lo = mid;
        else hi = mid;
    }
    return (lo + hi) / 2;
}

// Финиш: минимум четыре полных оборота + доводка до сектора победителя,
// с постепенным замедлением «с каждой секундой медленнее».
// Токен защищает от гонки: новый раунд сбрасывает стрелку, а старый финиш
// не должен ничего «дорисовать».
function arenaLandPointer(finalX, durationMs) {
    const pointer = arenaPointerNode();
    arenaPointerStopSpin();
    if (!pointer) return;
    const token = (arenaPointer.landToken || 0) + 1;
    arenaPointer.landToken = token;

    const desired = ((arenaAngleForShare(Math.max(0, Math.min(100, Number(finalX) || 0))) % 360) + 360) % 360;
    const current = ((arenaPointer.angle % 360) + 360) % 360;
    const delta = ((desired - current) % 360 + 360) % 360;
    const total = Math.max(2200, Number(durationMs) || ARENA_POINTER_LAND_MS);
    const turns = Math.max(4, Math.ceil(total / 1000));
    const distance = turns * 360 + delta;
    const startAngle = arenaPointer.angle;

    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        if (token !== arenaPointer.landToken) return;
        arenaPointerSetAngle(startAngle + distance);        // фиксируем угол
    };

    if (typeof requestAnimationFrame !== 'function') {
        // Резервный путь: один CSS-переход (старые WebView без rAF).
        arenaPointerSetAngle(startAngle);
        void pointer.offsetWidth;
        pointer.classList.add('landing');
        pointer.style.transition = `transform ${total}ms ${ARENA_POINTER_LAND_EASING}`;
        arenaPointer.angle = startAngle + distance;
        pointer.style.transform = `rotate(${(startAngle + distance).toFixed(2)}deg)`;
        setTimeout(finish, total + 300);
        return;
    }

    pointer.classList.add('landing');
    pointer.style.transition = 'none';          // угол двигаем вручную, кадр за кадром
    const v0 = ARENA_POINTER_SPEED;             // старт — со скорости вращения
    const k = arenaDecayFactor(distance, total, v0);
    const norm = 1 - Math.exp(-k * (total / 1000));
    const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const startedAt = nowMs();

    const step = () => {
        if (finished || token !== arenaPointer.landToken) return;
        const elapsed = Math.max(0, nowMs() - startedAt);
        const progress = Math.min(1, elapsed / total);
        // Задача 42: к концу торможения стрелка должна ПОЛЗТИ, а не «доезжать
        // рывком». Чистая экспонента к последней секунде оставляет заметный
        // хвост, поэтому складываем две кривые: экспоненту (быстрый сброс
        // скорости в начале) и кубическое сглаживание (мягкий, почти нулевой
        // финал). Так на 7-й секунде из 8-ми стрелка делает лишь несколько
        // градусов и останавливается ровно на секторе победителя.
        const expo = norm > 0 ? (1 - Math.exp(-k * (progress * total / 1000))) / norm : progress;
        const easeOut = 1 - Math.pow(1 - progress, 3);
        const factor = Math.min(1, expo * 0.55 + easeOut * 0.45);
        arenaPointerSetAngle(startAngle + distance * factor);
        if (progress >= 1) return finish();
        requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    // Страховка: если кадры не приходят (окно свернули), фиксируем финал.
    setTimeout(finish, total + 500);
}

function updateArenaModeUI(mode, myTeam) {
    const isTeam = mode === 'team';
    const normalBtn = document.getElementById('arena-mode-normal');
    const teamBtn = document.getElementById('arena-mode-team');
    if (normalBtn) normalBtn.classList.toggle('active', !isTeam);
    if (teamBtn) teamBtn.classList.toggle('active', isTeam);
    const teamRow = document.getElementById('arena-team-buttons');
    const singleBtn = document.getElementById('hockey-btn');
    // В обычной арене красных/синих нет вообще: строка скрыта и скрыта
    // физически (display), чтобы её нельзя было «достать» стилями браузера.
    if (teamRow) {
        teamRow.hidden = !isTeam;
        teamRow.style.display = isTeam ? 'flex' : 'none';
        teamRow.setAttribute('aria-hidden', isTeam ? 'false' : 'true');
    }
    if (singleBtn) singleBtn.style.display = isTeam ? 'none' : '';
    const redBtn = document.getElementById('team-red-btn');
    const blueBtn = document.getElementById('team-blue-btn');
    const team = myTeam || arenaState.myTeam;
    // Нельзя ставить за обе команды: «чужая» кнопка блокируется до конца раунда.
    if (redBtn) redBtn.disabled = team === 'blue';
    if (blueBtn) blueBtn.disabled = team === 'red';
    if (redBtn) redBtn.classList.toggle('picked', team === 'red');
    if (blueBtn) blueBtn.classList.toggle('picked', team === 'blue');
}

// ================= ДВЕ АРЕНЫ ОДНОВРЕМЕННО (задача 31) =================
// Арены живут на сервере параллельно, поэтому переключение — чисто локальное:
// ни запроса, ни ожидания конца раунда, ни запрета при живой ставке.
function arenaPool(view) {
    const pools = arenaState.arenas || {};
    return pools[view === 'team' ? 'team' : 'normal']
        || { players: [], sectors: [], teams: [], bank: 0, winner: null, winner_team: null };
}

// Снимок обеих арен из ответа /api/hockey_state. Плоские поля оставлены как
// запасной путь: если сервер старой сборки, клиент всё равно не падает.
function arenaPoolsFromState(state) {
    // Задача 42: у каждой арены СВОЙ раунд (статус, таймер, round_id), поэтому
    // клиент больше не берёт статус «сверху» — он у каждого котла собственный.
    const arenasFromServer = (state.arenas && typeof state.arenas === 'object') ? state.arenas : {};
    const normalServer = arenasFromServer.normal || {};
    const teamServer = arenasFromServer.team || {};
    const normal = {
        id: 'normal',
        players: Array.isArray(state.normal_players) ? state.normal_players
            : (Array.isArray(state.players) ? state.players : []),
        sectors: Array.isArray(state.sectors) ? state.sectors : [],
        bank: Number(state.normal_bank != null ? state.normal_bank : state.bank) || 0,
        winner: state.winner || null,
        winner_team: null,
        status: normalServer.status || state.normal_status || state.status || 'waiting',
        // Задача 47: закрыт ли раунд по деньгам ('pending' → деньги ещё идут).
        payout_status: normalServer.payout_status || 'none',
        payout_error: normalServer.payout_error || '',
        timer: Number(normalServer.timer != null ? normalServer.timer : state.normal_timer) || 0,
        round_id: String(normalServer.round_id || state.normal_round_id || state.round_id || ''),
        roll_duration: Number(normalServer.roll_duration) || Number(state.roll_duration) || 9,
    };
    const team = {
        id: 'team',
        players: Array.isArray(state.team_players) ? state.team_players : [],
        sectors: Array.isArray(state.team_sectors) ? state.team_sectors
            : (Array.isArray(state.teams) ? state.teams : []),
        teams: Array.isArray(state.teams) ? state.teams : [],
        bank: Number(state.team_bank) || 0,
        // Задача 47: победитель командной арены — объект КОМАНДЫ. Старый
        // ответ присылал только id в winner_team, поэтому плашку было нечем
        // заполнить; поддерживаем оба вида.
        winner: teamServer.winner
            || (state.arena_winners && state.arena_winners.team)
            || (teamServer.winner_team || state.winner_team
                ? { id: teamServer.winner_team || state.winner_team,
                    team: teamServer.winner_team || state.winner_team, is_team: true }
                : null),
        winner_team: teamServer.winner_team || state.winner_team
            || (teamServer.winner && (teamServer.winner.team || teamServer.winner.id)) || null,
        status: teamServer.status || state.team_status || 'waiting',
        payout_status: teamServer.payout_status || 'none',
        payout_error: teamServer.payout_error || '',
        // Задача 47: имя победителя — ТОЛЬКО своё. Раньше здесь стоял
        // normalServer.winner_name, и в командную арену попадал победитель
        // одиночной — та самая «плашка не из того режима».
        winner_name: teamServer.winner_name || '',
        timer: Number(teamServer.timer != null ? teamServer.timer : state.team_timer) || 0,
        round_id: String(teamServer.round_id || state.team_round_id || ''),
        roll_duration: Number(teamServer.roll_duration) || Number(state.team_roll_duration) || 8,
        teams_summary: teamServer.teams || state.teams || [],
    };
    const fromServer = state.arenas && typeof state.arenas === 'object' ? state.arenas : {};
    const normalMerged = Object.assign({}, normal, fromServer.normal || {});
    const teamMerged = Object.assign({}, team, fromServer.team || {});
    // Задача 47: поля победителя НЕ перетираем сырым блоком сервера. Старый
    // ответ присылал winner: null в командной арене, и Object.assign затирал
    // нормализованное значение — плашка «Победитель: команда …» не появлялась.
    normalMerged.winner = (fromServer.normal && fromServer.normal.winner) || normal.winner || null;
    teamMerged.winner = (fromServer.team && fromServer.team.winner) || team.winner || null;
    teamMerged.winner_team = (fromServer.team && fromServer.team.winner_team) || team.winner_team || null;
    return { normal: normalMerged, team: teamMerged };
}

function arenaSelfIn(view) {
    const me = String((user && user.id) || '');
    if (!me) return null;
    const players = arenaPool(view).players || [];
    return players.find(p => String(p.id) === me && !p.is_bot) || null;
}

// Пересобирает «активную» арену (ту, что смотрит игрок) из снимка обеих и
// перерисовывает поле/круг и список участников. Вызывается и из опроса, и при
// локальном переключении — поэтому переключение не ждёт сети.
function syncArenaView() {
    const view = arenaState.view === 'team' ? 'team' : 'normal';
    arenaState.view = view;
    arenaState.mode = view;
    arenaState.players = arenaPool(view).players || [];
    arenaState.sectors = arenaPool(view).sectors || [];
    arenaState.teams = arenaPool('team').teams || [];
    const mine = arenaSelfIn('team');
    arenaState.myTeam = mine ? (mine.team || null) : null;
    updateArenaModeUI(view, arenaState.myTeam);
    updateArenaView(view);
    renderArenaActive();
    renderArenaParticipants();
    const bankEl = document.getElementById('hockey-bank');
    if (bankEl) bankEl.innerHTML = `Банк: ${coinAmount(arenaPool(view).bank)}`;
}

// Список участников активной арены. Раньше он перерисовывался на каждом
// опросе (аватарки дёргались), теперь — только при изменении состава/ставок.
// Функция общая для опроса и локального переключения арены.
// Командная арена: две плитки по бокам — слева синие, справа красные.
// Раньше все участники шли одной лентой вниз, и понять, кто за кого, можно было
// только по эмодзи в нике. Теперь состав команд разложен по плиткам, как
// мини-таблица: своя команда подсвечена, победившая — золотом.
function renderTeamBoards() {
    const wrap = document.getElementById('arena-team-boards');
    const flat = document.getElementById('hockey-participants');
    if (!wrap) return;
    const pool = arenaPool('team');
    const players = Array.isArray(pool.players) ? pool.players : [];
    const banks = { red: 0, blue: 0 };
    players.forEach(p => {
        if (p.team === 'red' || p.team === 'blue') banks[p.team] += Math.max(0, Number(p.bet) || 0);
    });
    const winnerTeam = pool.winner_team || (pool.winner && pool.winner.id) || null;
    // Задача 56: банк делится на ВСЕ ставки победившей команды — вместе с
    // ботами (та же формула, что в api.py). Раньше знаменатель считался только
    // по живым игрокам, и ставка 1 коин при боте на 868 забирала весь банк.
    // Доля = банк * моя_ставка / ставки_команды — «ставка + процент».
    const teamTotal = (winnerTeam && banks[winnerTeam]) || 0;
    ['blue', 'red'].forEach(team => {
        const listEl = document.getElementById(`team-board-${team}-list`);
        const sumEl = document.getElementById(`team-board-${team}-sum`);
        const board = document.getElementById(`team-board-${team}`);
        if (!listEl) return;
        const members = players
            .filter(p => p.team === team)
            .sort((a, b) => (Number(b.bet) || 0) - (Number(a.bet) || 0));
        const total = banks[team] || 0;
        // Задача 44: в командной арене детализируем плитку — сколько игроков,
        // какой общий банк и сколько получит каждый при победе команды.
        const totalBank = (Number(pool.bank) || 0) || (banks.red + banks.blue);
        const signature = `${team}:${winnerTeam || ''}:${totalBank}:${teamTotal}:`
            + members.map(p => `${p.id}:${p.bet}:${p.is_bot ? 1 : 0}`).join(',');
        // coinAmount() отдаёт готовый HTML (внутри картинка монеты), поэтому
        // только innerHTML — иначе на плитке видно "<img class=coin-img ...>".
        if (sumEl) {
            // Задача 56: вместо «ставок N» (игроки читали как «N игроков»)
            // показываем шанс команды забрать банк — это то, что видно на круге.
            const teamChance = (banks[team] && totalBank) ? Math.round(banks[team] / totalBank * 100) : 0;
            sumEl.innerHTML = `${coinAmount(total)}<span class="team-board-meta">`
                + (totalBank ? `шанс ${teamChance}%` : 'ждём ставок') + `</span>`;
        }
        if (board) board.classList.toggle('win', Boolean(winnerTeam) && winnerTeam === team);
        if (listEl.dataset.signature === signature) return;
        listEl.dataset.signature = signature;
        listEl.innerHTML = '';
        if (!members.length) {
            const empty = document.createElement('div');
            empty.className = 'arena-team-empty';
            empty.textContent = 'Ждём ставок…';
            listEl.appendChild(empty);
            return;
        }
        members.forEach(p => {
            const row = document.createElement('div');
            row.className = 'arena-team-row' + (String(p.id) === String(user && user.id) ? ' mine' : '');
            // Задача 56: ник больше не обрезается до 10 символов «в никуда» —
            // он занимает всю ширину строки, а лишнее прячет CSS-троеточие.
            const name = escapeHtml(String(p.name || '?'));
            const bet = Math.max(0, Number(p.bet) || 0);
            const percent = total ? (bet / total * 100).toFixed(0) : '0';
            const payout = (team === winnerTeam && teamTotal > 0)
                ? Math.round(totalBank * bet / teamTotal) : 0;
            // Задача 48: подписи «бот» больше нет — просто прочерк.
            const payoutHtml = p.is_bot
                ? `<span class="row-payout muted" title="Боты тоже делят банк — но их выплата не выводится">—</span>`
                : `<span class="row-payout${payout > bet ? '' : ' muted'}" `
                  + `title="Выплата, если команда победит (ставка + доля банка)">`
                  + `${payout > 0 ? coinAmount(payout) : '—'}</span>`;
            // Задача 56: две строки вместо одной. Раньше ставка, процент и
            // выплата стояли в той же строке, что ник, и на узкой плитке
            // цифра налезала на имя («ставка прямо на нике» со скрина).
            row.innerHTML = `<span class="row-name" title="${escapeHtml(String(p.name || ''))}">${name}</span>`
                + `<span class="row-meta">`
                + `<span class="row-bet" title="Ставка · доля в команде">${coinAmount(bet)} · ${percent}%</span>`
                + payoutHtml
                + `</span>`;
            listEl.appendChild(row);
        });
    });
    wrap.hidden = false;
    wrap.style.display = 'flex';
    if (flat) { flat.hidden = true; flat.style.display = 'none'; }
}

function renderFlatParticipants() {
    const wrap = document.getElementById('arena-team-boards');
    const flat = document.getElementById('hockey-participants');
    if (wrap) { wrap.hidden = true; wrap.style.display = 'none'; }
    if (flat) { flat.hidden = false; flat.style.display = 'flex'; }
}

function renderArenaParticipants() {
    // В командной арене — две плитки по командам, в обычной — прежняя лента.
    if (arenaState.view === 'team') {
        renderTeamBoards();
        return;
    }
    renderFlatParticipants();
    const list = document.getElementById('hockey-participants');
    if (!list) return;
    const players = arenaState.players || [];
    const poolBank = Number(arenaPool(arenaState.view).bank) || 0;
    const listSignature = arenaSignature(players, `${arenaState.view}:${poolBank}`);
    if (list.dataset.signature === listSignature) return;
    list.dataset.signature = listSignature;
    list.innerHTML = '';
    players.forEach((p, i) => {
        const div = document.createElement('div'); div.className = 'part-item';
        const width = Number(p.percent) || (poolBank ? (Number(p.bet) || 0) / poolBank * 100 : 0);
        let iconHtml = '';
        if (!p.is_bot && p.avatar && p.avatar.startsWith('http')) { iconHtml = `<img src="${p.avatar}" style="width:20px; height:20px; border-radius:50%; margin-right:5px; vertical-align:middle;">`; }
        else { const letter = p.name ? p.name[0].toUpperCase() : '?'; iconHtml = `<span style="display:inline-flex; justify-content:center; align-items:center; width:20px; height:20px; border-radius:50%; background:${p.color}; color:white; font-size:10px; font-weight:bold; margin-right:5px;">${letter}</span>`; }
        const teamMark = p.team === 'red' ? '🔴 ' : p.team === 'blue' ? '🔵 ' : '';
        div.innerHTML = `<div class="name"><span>#${i+1}</span>${iconHtml}<span title="${escapeHtml(p.name)}">${teamMark}${escapeHtml(shortName(p.name))}</span></div><div class="stats">${width.toFixed(1)}% | ${coinAmount(p.bet)}</div>`;
        list.appendChild(div);
    });
}

function renderArenaActive() {
    const state = arenaState.last;
    if (!state) return;
    // Задача 42: котлы независимы — рисуем по статусу ТОЙ арены, что открыта.
    const pool = arenaPool(arenaState.view);
    const own = Object.assign({}, state, { status: pool.status || 'waiting' },
        arenaStateForView(state, arenaState.view));
    if (arenaState.view === 'team') {
        if (arenaShapes(pool).length || own.status === 'waiting') {
            renderArenaCircle(own);
        }
    } else {
        renderNormalArena(own);
    }
}

// Состояние одного котла в форме, которую ждут рендереры арен.
function arenaStateForView(state, view) {
    const pool = arenaPool(view);
    return Object.assign({}, state, {
        players: pool.players || [],
        sectors: pool.sectors || [],
        teams: view === 'team' ? (pool.teams || []) : [],
        bank: Number(pool.bank) || 0,
        winner: pool.winner || null,
        winner_team: view === 'team' ? (pool.winner_team || (pool.winner && pool.winner.id) || null) : null,
        // Статус/раунд/таймер — ТОЛЬКО своей арены: прежде сюда попадал
        // status одиночной, и командный круг «замирал» на чужом финише.
        status: pool.status || 'waiting',
        timer: Number(pool.timer) || 0,
        round_id: String(pool.round_id || ''),
        roll_data: pool.roll_data || state.roll_data || null,
        roll_duration: Number(pool.roll_duration) || 8,
    });
}

// Задача 47: плашка победителя заполняется ТОЛЬКО данными своей арены.
// info берётся из arenaWinnerInfo(view), поэтому подставить победителя другого
// режима физически нечем. Возвращает false, если показывать нечего.
function applyArenaWinnerModal(view, info) {
    if (!info) return false;
    const modal = document.getElementById('winner-modal');
    if (!modal) return false;
    // Ник — текстом (не HTML), сумма — innerHTML, потому что внутри картинка монеты.
    // В командной арене ника нет: пишем только название команды.
    const teamLabel = info.team ? (info.team === 'red' ? '🔴 ' : '🔵 ') : '';
    const teamName = String(info.name || '').toUpperCase();
    const poolNow = arenaPool(view) || {};
    // Задача 47: сервер ещё не подтвердил выплату — так и пишем, а не «0».
    const payoutPending = poolNow.payout_status === 'pending';
    const payoutFailed = poolNow.payout_status === 'failed';

    const titleEl = document.getElementById('winner-modal-title');
    const teamEl = document.getElementById('winner-modal-team');
    if (titleEl) {
        // Задача 47: в командной арене заголовок дословно «Победитель: команда
        // Красные» — раньше была отдельная строка «Победила команда» и плашка
        // ниже, из-за чего в чате/логе выглядело, будто победителя нет.
        titleEl.textContent = info.team
            ? `Победитель: команда ${teamName}`
            : 'Победитель';
    }
    if (teamEl) {
        // Задача 45: ника игрока в командной плашке НЕТ — только цвет команды.
        if (info.team) {
            teamEl.className = `winner-team-badge ${info.team === 'red' ? 'red' : 'blue'}`;
            teamEl.innerText = `${teamLabel}${teamName}`;
            teamEl.style.display = 'inline-block';
        } else {
            teamEl.className = 'winner-team-badge';
            teamEl.style.display = 'none';
            teamEl.innerText = '';
        }
    }
    const nameEl = document.getElementById('winner-modal-name');
    if (nameEl) {
        if (info.team) {
            nameEl.innerText = 'Банк поделён по ставкам';
            nameEl.style.fontSize = '15px';
            nameEl.title = 'Выигрыш делится пропорционально ставкам победившей команды';
        } else {
            nameEl.innerText = shortName(info.name, 18);
            nameEl.style.fontSize = '';
            nameEl.title = String(info.name || '');
        }
    }
    const amountEl = document.getElementById('winner-modal-amount');
    if (amountEl) {
        // Задача 45: в командной арене показываем ЧЕСТНУЮ выплату — ставка +
        // доля банка (ровно столько придёт на баланс).
        const mineBet = Number(info.bet) || 0;
        amountEl.classList.toggle('muted', info.amount <= 0);
        if (info.amount > 0) {
            amountEl.innerHTML = info.team
                ? `${coinAmount(info.amount)} <small>(ставка ${coinAmount(mineBet)} + ${coinAmount(Math.max(0, info.amount - mineBet))})</small>`
                : `+${coinAmount(info.amount)}`;
        } else if (payoutPending) {
            amountEl.innerHTML = 'Выигрыш зачисляется…';
        } else if (payoutFailed) {
            amountEl.innerHTML = 'Выплата повторяется — баланс не потерян';
        } else {
            amountEl.innerHTML = `Банк: ${coinAmount(info.bank)}`;
        }
        amountEl.style.display = '';
    }
    return true;
}

// Кто и сколько выиграл в конкретном котле — для модалки.
// Обычная арена: победитель-игрок забирает весь банк котла (или банк уходит
// боту — тогда выплаты нет). Командная: банк делят игроки победившей команды,
// поэтому «выигрыш» считаем пропорционально своей ставке.
function arenaWinnerInfo(poolView, state) {
    const pool = arenaPool(poolView);
    if (!pool.winner) return null;
    if (poolView === 'team') {
        // Задача 43: в командной арене выигрывает КОМАНДА, а не человек.
        // Раньше плашка писала ник самого крупного игрока победившей команды —
        // выглядело так, будто банк достался ему одному.
        const teamId = pool.winner_team || pool.winner.id;
        const players = (pool.players || []).filter(p => p.team === teamId);
        // Боты не делят банк: считаем долю только по живым игрокам команды.
        const humans = players.filter(p => !p.is_bot);
        const total = humans.reduce((sum, p) => sum + (Number(p.bet) || 0), 0) || 1;
        const mine = players.find(p => String(p.id) === String(user && user.id));
        // Ставка игрока и его доля банка (та же формула, что на сервере).
        const mineBet = mine ? Number(mine.bet) || 0 : 0;
        const share = mine ? Math.round((Number(pool.bank) || 0) * mineBet / total) : 0;
        return {
            key: `team:${teamId}`, team: teamId, arena: 'team',
            name: ARENA_TEAM_NAMES[teamId] || (teamId === 'blue' ? 'Синие' : 'Красные'),
            amount: share, bet: mineBet, bank: Number(pool.bank) || 0,
            members: players.filter(p => !p.is_bot).length,
        };
    }
    const winner = pool.winner;
    const mineWin = String(winner.id) === String(user && user.id);
    const isBot = Boolean(winner.is_bot) || !/^\d+$/.test(String(winner.id));
    return {
        key: `normal:${winner.id}`, team: null, arena: 'normal',
        name: winner.name || 'Игрок',
        amount: mineWin && !isBot ? (Number(pool.bank) || 0) : 0,
        bank: Number(pool.bank) || 0,
    };
}

const ARENA_TEAM_NAMES = { red: 'Красные', blue: 'Синие' };

function setArenaMode(mode) {
    const view = mode === 'team' ? 'team' : 'normal';
    if (arenaState.view === view) {
        updateArenaModeUI(view, arenaState.myTeam);
        return Promise.resolve({ mode: view, view });
    }
    arenaState.view = view;
    arenaState.mode = view;
    // Задача 33: анимации у арен ТАКИЕ ЖЕ, как всегда. Переключение не сбрасывает
    // раунд и не перезапускает движение: мяч и стрелка продолжают раунд с того
    // момента, где он идёт по серверному времени. Раньше при каждом переходе
    // мяч начинал путь заново, а стрелка второй раз «доезжала» до победителя.
    syncArenaView();
    // Догоняем статус раунда сразу, не дожидаясь следующего опроса (200 мс).
    // instant=true: раунд уже разыгран, поэтому стрелку ставим сразу на
    // победителя, а мяч — в финальную точку. Так переход не выглядит как
    // «ещё один финиш», а анимации остаются такими же, как всегда.
    const state = arenaState.last;
    if (state) replayArenaAnimation(state, true);
    return Promise.resolve({ mode: view, view });
}

// Запускает анимацию выбранной арены по последнему известному состоянию.
function replayArenaAnimation(state, instant) {
    // Задача 42: статус и round_id берём у открытой арены — её броски идут
    // независимо от соседнего котла.
    const pool = arenaPool(arenaState.view);
    const round = {
        status: pool.status || 'waiting',
        round_id: String(pool.round_id || ''),
    };
    if (round.round_id) state = Object.assign({}, state, round);
    if (!state || !state.round_id) return;
    if (state.status === 'rolling') {
        if (arenaState.view === 'team') {
            if (arenaPointer.roundId !== state.round_id) {
                arenaPointer.roundId = state.round_id;
                arenaResetPointer();
            }
            if (!arenaPointer.spinning && !arenaPointer.rafId) {
                const rollData = (arenaPool('team').roll_data) || state.roll_data || {};
                arenaBeginTeamRoll(rollData.final_x);
            }
        } else if (arenaBall.roundId !== String(state.round_id) || !arenaBall.active) {
            startArenaBall(arenaStateForView(state, 'normal'));
        }
    } else if (state.status === 'finished') {
        const finalX = state.roll_data ? Number(state.roll_data.final_x) || 0 : 0;
        if (arenaState.view === 'team') {
            if (instant && arenaPointer.landedRound !== state.round_id) {
                // Переключились уже после финиша: стрелка сразу на победителе,
                // без второго «доезда» на 3 секунды.
                arenaPointer.landedRound = state.round_id;
                arenaPointerJumpTo(finalX);
            } else if (arenaPointer.landedRound !== state.round_id) {
                arenaPointer.landedRound = state.round_id;
                arenaLandPointer(finalX, ARENA_POINTER_LAND_MS);
            } else if (instant) {
                arenaPointerJumpTo(finalX);
            }
        } else {
            // Мяч замирает в финальной точке — ровно как после обычного финиша.
            freezeArenaBall(arenaStateForView(state, 'normal'));
        }
    }
}

// Стрелка сразу на нужном угле: тот же визуальный результат, что после
// arenaLandPointer, но без повторной прокрутки (для возврата на арену).
// Задача 42: ОДНА анимация на весь бросок командной арены — 3 секунды
// раскрута (скорость растёт постепенно) и 5 секунд торможения, причём на
// последней секунде стрелка делает меньше градуса в кадр и визуально «встаёт».
// Стартуем в НАЧАЛЕ броска: финальная точка приходит с сервера сразу вместе с
// началом раунда (roll_data.final_x), поэтому не нужно ничего досчитывать после.
function arenaBeginTeamRoll(finalX, lateMs) {
    const pointer = arenaPointerNode();
    arenaPointerStopSpin();
    if (!pointer) return;
    const token = (arenaPointer.landToken || 0) + 1;
    arenaPointer.landToken = token;

    const desired = ((arenaAngleForShare(Math.max(0, Math.min(100, Number(finalX) || 0))) % 360) + 360) % 360;
    const current = ((arenaPointer.angle % 360) + 360) % 360;
    const delta = ((desired - current) % 360 + 360) % 360;
    const startAngle = arenaPointer.angle;

    // Торможение укладывается в целые обороты + доводку до победителя.
    // Разгон НЕ кратен 360°, поэтому его остаток обязательно компенсируем:
    // иначе стрелка встанет на 40–50° мимо сектора победителя.
    const spinUp = arenaSpinUpDistance();
    const downTurns = Math.max(3, Math.round(spinUp / 360));
    const spinUpRest = ((spinUp % 360) + 360) % 360;
    const need = ((delta - spinUpRest) % 360 + 360) % 360;
    const spinDown = downTurns * 360 + need;
    const total = ARENA_SPIN_UP_MS + ARENA_SPIN_DOWN_MS;

    const nowMs = arenaNowMs;
    const startedAt = nowMs();
    // Задача 70: если зашли в середине броска, отсчёт начинается «задним
    // числом» — стрелка сразу продолжает с той точки, где она была бы сейчас,
    // и не пролетает весь путь за секунду.
    const skipMs = Math.max(0, Math.min(total - 600, Number(lateMs) || 0));
    const animStart = startedAt - skipMs;
    // Запоминаем старт и длительность: по ним экран финиша понимает, сколько
    // осталось до реальной остановки стрелки, и не показывает победителя раньше.
    arenaPointer.rollStartedAt = animStart;
    arenaPointer.rollTotalMs = total;
    pointer.classList.remove('landing');
    pointer.classList.add('spinning');
    pointer.style.transition = 'none';
    arenaPointer.spinning = true;

    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        if (token !== arenaPointer.landToken) return;
        arenaPointerSetAngle(startAngle + spinUp + spinDown);
        arenaPointerStopSpin();
        pointer.classList.add('landing');
        arenaPointer.landedRound = arenaPointer.roundId;
    };

    if (typeof requestAnimationFrame !== 'function') {
        // Резерв для старых WebView: один CSS-переход на всё время броска.
        pointer.style.transition = `transform ${total}ms ${ARENA_POINTER_LAND_EASING}`;
        pointer.style.transform = `rotate(${(startAngle + spinUp + spinDown).toFixed(2)}deg)`;
        arenaPointer.angle = startAngle + spinUp + spinDown;
        arenaPointer.spinning = false;
        setTimeout(finish, total + 250);
        return;
    }

    const step = () => {
        if (finished || token !== arenaPointer.landToken) return;
        const elapsed = Math.max(0, nowMs() - animStart);
        let angle;
        if (elapsed <= ARENA_SPIN_UP_MS) {
            // Разгон.
            angle = startAngle + spinUp * arenaSpinUpProgress(elapsed / ARENA_SPIN_UP_MS);
        } else {
            // Торможение: кубический ease-out — быстро в начале, почти ноль в конце.
            const u = Math.min(1, (elapsed - ARENA_SPIN_UP_MS) / ARENA_SPIN_DOWN_MS);
            const ease = 1 - Math.pow(1 - u, 3);
            angle = startAngle + spinUp + spinDown * ease;
            if (elapsed >= total) { finish(); return; }
        }
        arenaPointerSetAngle(angle);
        arenaPointer.rafId = requestAnimationFrame(step);
    };
    arenaPointer.rafId = requestAnimationFrame(step);
}

function arenaPointerJumpTo(finalX) {
    arenaPointerStopSpin();
    arenaPointer.landToken = (arenaPointer.landToken || 0) + 1;
    const pointer = arenaPointerNode();
    if (!pointer) return;
    const desired = ((arenaAngleForShare(Math.max(0, Math.min(100, Number(finalX) || 0))) % 360) + 360) % 360;
    arenaPointer.angle = desired;
    pointer.classList.add('landing');
    pointer.style.transition = 'none';
    pointer.style.transform = `rotate(${desired.toFixed(2)}deg)`;
}

// ================= ОБЫЧНАЯ АРЕНА: ПОЛЕ С МЯЧИКОМ =================
// Задача 29: арена возвращена к виду «до командной» — вертикальные сектора по
// ставке игрока, круглые аватарки внутри (размер зависит от ширины сектора) и
// мяч, который летит по траектории СЕРВЕРА (/api/hockey_roll/{id}) с плавным
// наездом камеры на концовке. Клиент ничего не решает: он только рисует.
const arenaBall = {
    roundId: null, path: null, loading: false, rafId: null,
    startedAt: 0, active: false, lastThudAt: 0, zoom: 1,
};
const arenaFieldCache = { signature: null };

// Куда смотрит камера: точка мяча остаётся на месте (transform-origin в ней),
// поэтому увеличенное поле не «уезжает» и не выходит за края арены.
const ARENA_CAMERA_ZOOM_START = 4.5;   // с этой секунды начинаем приближать
const ARENA_CAMERA_MAX_ZOOM = 1.55;    // предел наезда

function normalArenaPlayers(state) {
    const players = Array.isArray(state && state.players) ? state.players : [];
    return players.filter(player => Number(player.bet) > 0);
}

function updateArenaView(mode) {
    const isTeam = mode === 'team';
    const field = document.getElementById('hockey-field');
    const circle = document.getElementById('hockey-arena');
    if (field) field.hidden = isTeam;
    if (circle) circle.hidden = !isTeam;
    if (isTeam) {
        // Мяч останавливаем (его не видно), но roundId НЕ сбрасываем: вернёмся —
        // продолжим с той же точки траектории по серверному времени.
        stopArenaBall();
        const fieldEl = document.getElementById('hockey-field');
        if (fieldEl) fieldEl.classList.remove('rolling', 'settled');
        if (circle) circle.classList.remove('rolling', 'settled');
    } else {
        // Стрелку только останавливаем, угол и «раунд разыгран» сохраняем,
        // иначе при возврате на командную арену она крутилась бы заново.
        arenaPointerStopSpin();
        if (circle) circle.classList.remove('rolling', 'settled');
    }
}

function applyHockeyCamera(x, y, elapsedSeconds) {
    const camera = document.getElementById('hockey-camera');
    if (!camera) return;
    // Задача 70: на телефоне наезд камеры убран — scale() поверх картинки с
    // кучей теней стоил дороже всего, из-за него арена и «подлагивала».
    if (isCompactArenaViewport()) { resetArenaCamera(); return; }
    const span = Math.max(0.001, HOCKEY_ROLL_DURATION - ARENA_CAMERA_ZOOM_START);
    const progress = Math.max(0, Math.min(1, (Number(elapsedSeconds) - ARENA_CAMERA_ZOOM_START) / span));
    const eased = progress * progress * (3 - 2 * progress);   // smoothstep
    const scale = 1 + (ARENA_CAMERA_MAX_ZOOM - 1) * eased;
    arenaBall.zoom = scale;
    camera.style.transformOrigin = `${Math.max(0, Math.min(100, Number(x) || 0))}% ${Math.max(0, Math.min(100, Number(y) || 0))}%`;
    camera.style.transform = `scale(${scale.toFixed(4)})`;
}

// Телефонный режим арены: узкий экран (или экономия движения в системе).
function isCompactArenaViewport() {
    try {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
        return window.innerWidth <= 719;
    } catch (e) {
        return true;
    }
}

function resetArenaCamera() {
    const camera = document.getElementById('hockey-camera');
    if (!camera) return;
    arenaBall.zoom = 1;
    camera.style.transform = 'scale(1)';
    camera.style.transformOrigin = '50% 50%';
}

function placeArenaBall(x, y) {
    const ball = document.getElementById('hockey-ball');
    if (!ball) return;
    ball.hidden = false;
    ball.style.left = `${Math.max(0, Math.min(100, Number(x) || 0)).toFixed(2)}%`;
    ball.style.top = `${Math.max(0, Math.min(100, Number(y) || 0)).toFixed(2)}%`;
}

// Полосы: аватарка по центру сектора, без подписей — как было до командной
// арены. Перерисовываем только когда действительно изменились игроки/ставки,
// иначе анимации стартовали заново и «дёргались».
function renderNormalArena(state) {
    const scene = document.getElementById('hockey-scene');
    if (!scene) return;
    const players = normalArenaPlayers(state);
    const finished = Boolean(state && state.status === 'finished');
    const winnerId = state && state.winner ? String(state.winner.id) : null;
    const signature = arenaSignature(players, `${finished}:${winnerId || ''}`);
    if (signature === arenaFieldCache.signature) return;
    arenaFieldCache.signature = signature;

    // Убираем прежние сектора, оставляя угловую подсветку и мяч.
    scene.querySelectorAll('.hockey-sector').forEach(el => el.remove());
    const emptyEl = scene.querySelector('.arena-empty');
    if (!players.length) {
        if (!emptyEl) {
            const empty = document.createElement('div');
            empty.className = 'arena-empty';
            empty.textContent = 'Ждём ставок…';
            scene.appendChild(empty);
        }
        return;
    }
    if (emptyEl) emptyEl.remove();

    const arena = document.getElementById('hockey-field');
    const arenaWidth = (arena && arena.clientWidth) || 350;
    const total = players.reduce((sum, player) => sum + Math.max(0, Number(player.bet) || 0), 0) || 1;
    let usedWidth = 0;
    players.forEach((player, index) => {
        // Последний сектор добирает остаток: сумма ширин всегда ровно 100%.
        let width = index === players.length - 1
            ? 100 - usedWidth
            : Math.max(0, Number(player.bet) || 0) / total * 100;
        if (index === players.length - 1) width = Math.max(0.5, width);
        else usedWidth += width;

        const sector = document.createElement('div');
        sector.className = 'hockey-sector';
        sector.style.width = `${width.toFixed(4)}%`;
        sector.style.background = player.color || '#5856d6';
        sector.dataset.playerId = String(player.id);
        if (finished && winnerId && String(player.id) === winnerId) sector.classList.add('win');

        const wrap = document.createElement('div');
        wrap.className = 'player-shape-wrapper';
        const shape = document.createElement('div');
        shape.className = 'player-shape';
        const size = Math.max(25, Math.min(60, (width / 100) * arenaWidth * 0.7));
        shape.style.width = `${size.toFixed(0)}px`;
        shape.style.height = `${size.toFixed(0)}px`;
        const name = String(player.name || '?');
        if (player.avatar && String(player.avatar).startsWith('http')) {
            shape.innerHTML = `<img src="${escapeHtml(player.avatar)}" alt="">`;
            shape.style.background = 'transparent';
        } else {
            shape.style.backgroundColor = player.color || '#5856d6';
            shape.innerHTML = `<span class="player-shape-letter" style="font-size:${(size * 0.5).toFixed(0)}px">`
                + `${escapeHtml(name.slice(0, 1).toUpperCase())}</span>`;
        }
        wrap.appendChild(shape);
        sector.appendChild(wrap);
        scene.appendChild(sector);
    });
    const ball = document.getElementById('hockey-ball');
    if (ball) scene.appendChild(ball);   // мяч всегда поверх секторов
}

function stopArenaBall() {
    if (arenaBall.rafId) cancelAnimationFrame(arenaBall.rafId);
    arenaBall.rafId = null;
    arenaBall.active = false;
}

function hideArenaBall() {
    stopArenaBall();
    const ball = document.getElementById('hockey-ball');
    if (ball) { ball.hidden = true; ball.style.left = '50%'; ball.style.top = '50%'; }
    const field = document.getElementById('hockey-field');
    if (field) field.classList.remove('rolling', 'settled');
    resetArenaCamera();
    arenaBall.roundId = null;
    arenaBall.path = null;
    arenaBall.loading = false;
}

// Траектория раунда: один запрос на раунд, ответ кэшируем.
const arenaPathCache = { roundId: null, path: null, pending: null };

async function loadArenaRollPath(roundId) {
    if (arenaPathCache.roundId === roundId && arenaPathCache.path) return arenaPathCache.path;
    if (arenaPathCache.roundId === roundId && arenaPathCache.pending) return arenaPathCache.pending;
    arenaPathCache.roundId = roundId;
    arenaPathCache.path = null;
    const pending = (async () => {
        const res = await fetch(`${API_URL}/api/hockey_roll/${encodeURIComponent(roundId)}?initData=${encodeURIComponent(tg.initData || '')}`);
        if (!res.ok) throw new Error('Не удалось получить траекторию мяча');
        const data = await res.json();
        if (!data || !Array.isArray(data.path) || data.path.length < 2) throw new Error('Нет траектории');
        const path = data.path.map(point => [Number(point[0]), Number(point[1])]);
        if (arenaPathCache.roundId === roundId) arenaPathCache.path = path;
        return path;
    })();
    arenaPathCache.pending = pending.catch(error => {
        if (arenaPathCache.roundId === roundId) arenaPathCache.pending = null;
        throw error;
    });
    return arenaPathCache.pending;
}

// Сколько секунд прошло с начала броска по СЕРВЕРНЫМ часам: мяч окажется ровно
// там, где он сейчас, даже если экран открыли на середине раунда.
function arenaElapsedSeconds() {
    return arenaElapsedSecondsFor(arenaBall.startedAt);
}

function arenaElapsedSecondsFor(startedAtSeconds) {
    const startedAt = Number(startedAtSeconds) || 0;
    if (!startedAt) return 0;
    const serverNowMs = performance.now() + hockeyServerOffsetMs;
    return Math.max(0, (serverNowMs - startedAt * 1000) / 1000);
}

// Глухой удар, когда мяч меняет направление (отскок от борта).
function playArenaBounceSound(points, frame) {
    if (!points || frame < 2 || !points[frame] || !points[frame - 1] || !points[frame - 2]) return;
    const dx1 = points[frame][0] - points[frame - 1][0];
    const dx2 = points[frame - 1][0] - points[frame - 2][0];
    const dy1 = points[frame][1] - points[frame - 1][1];
    const dy2 = points[frame - 1][1] - points[frame - 2][1];
    const bounced = (Math.abs(dx1) > 0.4 && Math.abs(dx2) > 0.4 && Math.sign(dx1) !== Math.sign(dx2))
        || (Math.abs(dy1) > 0.4 && Math.abs(dy2) > 0.4 && Math.sign(dy1) !== Math.sign(dy2));
    if (!bounced) return;
    const now = Date.now();
    if (now - arenaBall.lastThudAt < 140) return;   // не строчим звуком на каждом кадре
    arenaBall.lastThudAt = now;
    playSound('thud');
}

function startArenaBall(state) {
    const roundId = state && state.round_id ? String(state.round_id) : null;
    if (!roundId) return;
    stopArenaBall();
    const field = document.getElementById('hockey-field');
    if (field) { field.classList.add('rolling'); field.classList.remove('settled'); }
    resetArenaCamera();
    arenaBall.roundId = roundId;
    arenaBall.path = null;
    arenaBall.loading = true;
    arenaBall.active = true;
    arenaBall.startedAt = Number(state && state.rolling_started_at) || (Date.now() / 1000);
    placeArenaBall(50, 50);
    // Задача 70: если мы зашли в середине броска (или телефон проснулся, или
    // сеть подвисла), траектория приезжает уже после финиша раунда. Раньше в
    // этот момент мяч просто «телепортировался» на победителя. Теперь такая
    // ситуация видна сразу: как только известна финальная точка — ставим мяч
    // туда, без промежуточного кадра.
    const finishNow = () => {
        if (!arenaBall.active || arenaBall.roundId !== roundId) return;
        arenaBall.active = false;
        arenaBall.rafId = null;
        const roll = (state && state.roll_data) || null;
        if (roll && Number.isFinite(Number(roll.final_x))) {
            freezeArenaBall(Object.assign({}, state, { round_id: roundId, roll_data: roll }));
        }
    };
    if (arenaElapsedSecondsFor(arenaBall.startedAt) >= HOCKEY_ROLL_DURATION) { finishNow(); return; }
    loadArenaRollPath(roundId).then(path => {
        if (!arenaBall.active || arenaBall.roundId !== roundId) return;
        arenaBall.path = path;
        arenaBall.loading = false;
        // Пока грузилась траектория, раунд успел закончиться — не начинаем
        // анимацию «с начала», иначе мяч прыгает на последнем кадре.
        if (arenaElapsedSeconds() >= HOCKEY_ROLL_DURATION) { finishNow(); return; }
        animateArenaBall();
    }).catch(() => { arenaBall.loading = false; });
}

function animateArenaBall() {
    const roundId = arenaBall.roundId;
    const step = () => {
        if (!arenaBall.active || arenaBall.roundId !== roundId) return;
        const elapsed = arenaElapsedSeconds();
        const points = arenaBall.path;
        if (points && points.length > 1) {
            // Шаг симуляции 0.05 с — ровно как отдаёт сервер, поэтому мяч
            // движется с той же скоростью, с какой считалась траектория.
            const framePosition = Math.max(0, Math.min(points.length - 1, elapsed / HOCKEY_SIMULATION_STEP));
            const frame = Math.floor(framePosition);
            const next = Math.min(points.length - 1, frame + 1);
            const fraction = framePosition - frame;
            const bx = points[frame][0] + (points[next][0] - points[frame][0]) * fraction;
            const by = points[frame][1] + (points[next][1] - points[frame][1]) * fraction;
            placeArenaBall(bx, by);
            applyHockeyCamera(bx, by, elapsed);
            playArenaBounceSound(points, frame);
        }
        if (elapsed < HOCKEY_ROLL_DURATION) {
            arenaBall.rafId = requestAnimationFrame(step);
        } else {
            arenaBall.active = false;
            arenaBall.rafId = null;
        }
    };
    arenaBall.rafId = requestAnimationFrame(step);
}

// Финальная точка мяча (по серверу): мяч замирает на выигрышном секторе,
// камера остаётся на нём, победная полоса подсвечивается.
function freezeArenaBall(state) {
    stopArenaBall();
    const field = document.getElementById('hockey-field');
    if (field) { field.classList.remove('rolling'); field.classList.add('settled'); }
    const roll = state && state.roll_data;
    if (!roll) return;
    const x = Number(roll.final_x);
    const y = Number(roll.final_y);
    if (!Number.isFinite(x)) return;
    const fy = Number.isFinite(y) ? y : 50;
    placeArenaBall(x, fy);
    applyHockeyCamera(x, fy, HOCKEY_ROLL_DURATION);
}

async function pollHockeyState() {
    if (!document.getElementById('screen-hockey').classList.contains('active')) return;
    // Задача 70: свёрнутая аппка не должна тянуть ответы сервера — на телефоне
    // это и батарея, и «лаги» при возврате (пока догоняешь 20 запросов).
    if (document.visibilityState === 'hidden') return;
    // Опрос не должен наслаиваться: если Render отвечает медленно, следующий
    // тик ждёт, а не плодит параллельные запросы (они и тормозили арену).
    if (arenaPollInFlight) return;
    arenaPollInFlight = true;
    try {
        const requestStartedAt = performance.now();
        // Задача 57: состояние арены закрыто админами, поэтому передаём initData —
        // на сервере техработы отдают его только тем, кому можно играть.
        const res = await fetch(`${API_URL}/api/hockey_state?initData=${encodeURIComponent(tg.initData || '')}`);
        const requestFinishedAt = performance.now();
        // 5xx/429 от Render — не повод падать: держим последнее известное
        // состояние. Раньше разбор ответа с ошибкой бросал TypeError каждые
        // 200 мс, и экран Арены замирал.
        if (!res.ok) return;
        const state = await res.json().catch(() => null);
        if (!state || !state.status) return;
        if (Number.isFinite(Number(state.server_time))) {
            const estimatedOffset = Number(state.server_time) * 1000 - (requestStartedAt + requestFinishedAt) / 2;
            hockeyServerOffsetMs = hockeyClockSynced ? hockeyServerOffsetMs * 0.8 + estimatedOffset * 0.2 : estimatedOffset;
            hockeyClockSynced = true;
        }
        const statusEl = document.getElementById('hockey-status');
        const bankEl = document.getElementById('hockey-bank');
        const arena = document.getElementById('hockey-arena');

        // Обе арены приходят одним ответом; какую рисуем — решает игрок.
        // Задача 42: у каждой арены СВОЙ раунд, поэтому статус/таймер/round_id
        // берём из пула выбранной арены, а не из «верхних» полей ответа.
        arenaState.last = state;
        arenaState.arenas = arenaPoolsFromState(state);
        syncArenaView();
        const isTeamMode = arenaState.view === 'team';
        const activePool = arenaPool(arenaState.view);
        const round = {
            status: activePool.status || 'waiting',
            timer: Number(activePool.timer) || 0,
            round_id: String(activePool.round_id || ''),
        };
        arenaState.status = round.status;

        if (round.status === 'waiting') {
            statusEl.innerText = `Ставки: ${round.timer} сек`; statusEl.style.color = '#ffcc00';
            document.getElementById('hockey-controls').style.display = 'flex';
            // Задача 47: ключ «кому уже показали» — свой на каждую арену.
            // Общий ключ не давал показать победителя командной после того,
            // как плашку одиночной уже увидели (и наоборот).
            hasShownWinner = false;
            shownWinnerKey = null;
            hideArenaBall();
            // Новый раунд — стрелка в исходное положение. Проверяем по
            // round_id, чтобы не сбрасывать её на каждом опросе.
            if (arenaPointer.roundId !== round.round_id) {
                arenaPointer.roundId = round.round_id;
                arenaResetPointer();
            }
            document.getElementById('winner-modal').classList.remove('active');
            document.getElementById('hockey-btn').disabled = false;
        } else if (round.status === 'rolling') {
            statusEl.innerText = 'Идёт бросок...'; statusEl.style.color = '#007aff';
            document.getElementById('hockey-controls').style.display = 'none';
            if (isTeamMode) {
                // Командная арена: 2 с разгон + 3.5 с торможение (как апгрейд).
                // Запускаем ОДИН раз на раунд, в начале броска; финальную точку
                // сервер отдаёт сразу, поэтому анимация нигде не «догоняет».
                if (arenaPointer.roundId !== round.round_id) {
                    arenaPointer.roundId = round.round_id;
                    arenaResetPointer();
                    arenaPointer.roundId = round.round_id;
                    arenaRollClock = { roundId: round.round_id, startedAtMs: 0, totalMs: 0 };
                }
                const teamRoll = activePool.roll_data || state.roll_data || {};
                const rollStartedAtMs = Number(activePool.rolling_started_at
                    || state.rolling_started_at || 0) * 1000;
                // Задача 70: «шарик сразу становится на победителя». Причина —
                // поздний вход: игрок открыл арену/вернулся в аппку в середине
                // броска, анимация считала elapsed от своего старта и через
                // секунду прыгала в конец. Время броска берём у сервера.
                if (rollStartedAtMs > 0) {
                    const serverNowMs = arenaNowMs() + hockeyServerOffsetMs;
                    const rollLeft = Math.max(0, (rollStartedAtMs + ARENA_TEAM_ROLL_MS) - serverNowMs);
                    const lateMs = Math.max(0, serverNowMs - rollStartedAtMs);
                    arenaRollClock = { roundId: round.round_id, startedAtMs: rollStartedAtMs, totalMs: ARENA_TEAM_ROLL_MS };
                    if (rollLeft <= 1200) {
                        // Осталось меньше секунды: нормальный финиш не покажешь,
                        // поэтому сразу ставим стрелку на победителя и помечаем
                        // раунд завершённым — без рывка и без «прыжка».
                        arenaPointerJumpTo(teamRoll.final_x);
                        arenaPointer.landedRound = round.round_id;
                        arenaPointer.rollStartedAt = arenaNowMs() - lateMs;
                        arenaPointer.rollTotalMs = ARENA_TEAM_ROLL_MS;
                    } else if (arenaPointer.landedRound !== round.round_id
                            && !arenaPointer.spinning && !arenaPointer.rafId) {
                        arenaBeginTeamRoll(teamRoll.final_x, lateMs);
                    }
                } else if (arenaPointer.landedRound !== round.round_id
                        && !arenaPointer.spinning && !arenaPointer.rafId) {
                    arenaBeginTeamRoll(teamRoll.final_x, 0);
                }
            } else if (arenaBall.roundId !== String(round.round_id) || !arenaBall.active) {
                // Обычная арена: один раз на раунд берём траекторию и запускаем мяч.
                // !active — вернулись с другой арены: продолжаем с текущей точки.
                startArenaBall(arenaStateForView(state, 'normal'));
            }
        } else if (round.status === 'finished') {
            statusEl.innerText = 'Раунд окончен!'; statusEl.style.color = '#ff3b30';
            // Задача 34: победителя показываем не сразу, а когда анимация
            // доехала до конца. Раньше модалка всплывала через 1 с — стрелка
            // ещё крутилась, и финиш выглядел резким обрывом.
            let winnerDelayMs = ARENA_WINNER_DELAY_MS;
            if (isTeamMode) {
                // Задача 42: анимация началась в начале броска и длится 8 секунд
                // (3 разгон + 5 торможение). Победителя показываем не раньше
                // фиксации стрелки — досчитываем остаток, если сервер успел
                // закрыть раунд, а мы подключились позже.
                const rollData = activePool.roll_data || state.roll_data || {};
                const finalX = Number(rollData.final_x) || 0;
                if (arenaPointer.landedRound !== round.round_id) {
                    // Задача 70: раунд уже закрыт, а мы видели только начало —
                    // не крутим полные 5.5 с «в пустоту», досчитываем от
                    // серверного времени старта броска.
                    const rollStartedMs = Number(activePool.rolling_started_at
                        || state.rolling_started_at || 0) * 1000;
                    const serverNowMs = arenaNowMs() + hockeyServerOffsetMs;
                    const lateMs = rollStartedMs > 0
                        ? Math.max(0, serverNowMs - rollStartedMs) : 0;
                    if (!arenaPointer.spinning && !arenaPointer.rafId) {
                        arenaPointer.roundId = round.round_id;
                        if (rollStartedMs > 0 && lateMs >= ARENA_TEAM_ROLL_MS - 1000) {
                            arenaPointerJumpTo(finalX);
                            arenaPointer.landedRound = round.round_id;
                            arenaPointer.rollStartedAt = arenaNowMs();
                            arenaPointer.rollTotalMs = 0;
                        } else {
                            arenaBeginTeamRoll(finalX, lateMs);
                        }
                    }
                    // Сообщим победителя, когда стрелка реально встанет: берём
                    // остаток анимации от её старта, а не фиксированные 5 секунд
                    // (иначе модалка опаздывала на весь разгон).
                    arenaPointer.pendingWinnerRound = round.round_id;
                    const rollLeft = (arenaPointer.rollStartedAt && arenaPointer.rollTotalMs)
                        ? Math.max(0, Number(arenaPointer.rollTotalMs)
                            - (arenaNowMs() - Number(arenaPointer.rollStartedAt)))
                        : 0;
                    winnerDelayMs = rollLeft + ARENA_WINNER_AFTER_LAND_MS;
                } else {
                    winnerDelayMs = ARENA_WINNER_DELAY_MS;
                }
            } else {
                freezeArenaBall(arenaStateForView(state, 'normal'));
            }
            // Задача 47: режимы независимы — победитель показывается ТОЛЬКО
            // для той арены, которую смотрит игрок. Раньше при пустой своей
            // арене подставлялся победитель другой, и в командной арене
            // всплывал ник игрока из одиночной (и наоборот).
            const primary = arenaState.view === 'team' ? 'team' : 'normal';
            const winnerKey = `${primary}:${round.round_id}:${arenaPool(primary).winner_team || ''}`;
            if (arenaPool(primary).winner && shownWinnerKey !== winnerKey) {
                shownWinnerKey = winnerKey;
                hasShownWinner = true;
                const info = arenaWinnerInfo(primary, state);
                setTimeout(() => {
                    const modal = document.getElementById('winner-modal');
                    if (!applyArenaWinnerModal(primary, info)) return;
                    modal.classList.add('active');

                    // The database is the only balance source; never optimistically add the pot here.
                    loadUserData();
                    if (info.amount > 0) { playSound('win'); } else { playSound('arena_lose'); }
                }, winnerDelayMs);
            }
        }
        // Банк и поле переключились выше, в syncArenaView() — рисуем ровно ту
        // арену, которая открыта, из её собственного котла.
        if (arena) {
            arena.classList.toggle('team-mode', isTeamMode);
            // Анимации командной арены: «бегущее» кольцо во время броска и
            // золотая пульсация круга после него.
            arena.classList.toggle('rolling', isTeamMode && round.status === 'rolling');
            arena.classList.toggle('settled', isTeamMode && round.status === 'finished');
        }
    } catch (e) { console.error(e); }
    finally { arenaPollInFlight = false; }
}

function startHockeyPolling() {
    if (hockeyInterval) clearInterval(hockeyInterval);
    pollHockeyState();
    // Задача 70: было 200 мс — телефон грелся и арена «подлагивала». Анимация
    // всё равно рисуется на клиенте каждый кадр, а с сервера нужны только
    // статус, таймер и победитель, поэтому 500 мс достаточно.
    hockeyInterval = setInterval(pollHockeyState, 500);
}
function stopHockeyPolling() {
    if (hockeyInterval) clearInterval(hockeyInterval);
    hockeyInterval = null;
    // Стрелку и мяч останавливаем вместе с опросом: иначе они продолжали бы
    // двигаться на уже скрытом экране и жгли батарею.
    arenaPointer.spinning = false;
    if (arenaPointer.rafId) cancelAnimationFrame(arenaPointer.rafId);
    arenaPointer.rafId = null;
    stopArenaBall();
}
function closeWinnerModal() { document.getElementById('winner-modal').classList.remove('active'); }

// ================= РАКЕТА =================
async function startCrashPolling() {
    if (crashInterval) clearInterval(crashInterval);
    await pollCrashState();
    crashInterval = setInterval(pollCrashState, 400);
}
function stopCrashPolling() {
    if (crashInterval) clearInterval(crashInterval);
    crashInterval = null;
    if (animFrameId) cancelAnimationFrame(animFrameId);
    isAnimatingFlight = false;
}

async function crashAction() {
    if (isProcessing) return;
    isProcessing = true;
    try {
        if (!userDataLoaded) {
            await loadUserData();
            if (!userDataLoaded) { isProcessing = false; return tg.showAlert("Не удалось загрузить баланс. Проверьте соединение и попробуйте снова."); }
        }
        // Задача 106: не ждём опрос состояния, если оно уже свежее (до 5 с).
        // Раньше здесь стоял безусловный `await pollCrashState()` — кнопка
        // «Поставить ставку» откликалась только после сетевого круга, отсюда
        // секундная задержка. Опрос нужен, лишь когда данных нет или они старые.
        if (!currentCrashData || Date.now() - crashStateUpdatedAt > 5000) {
            await pollCrashState();
        }
        const s = currentCrashData;
        if (!s || Date.now() - crashStateUpdatedAt > 5000) {
            isProcessing = false;
            return tg.showAlert("Загружаем состояние игры. Попробуйте ещё раз через секунду.");
        }

        if (s.my_status === 'none' || (s.my_status === 'bet' && s.status === 'waiting')) {
            const bet = getBet('crash');
            // Задача 58: пустое поле больше не молчит нулём — объясняем игроку.
            if (bet < 1) { isProcessing = false; return tg.showAlert("Минимальная ставка 1 коин"); }
            if (balance < bet) { isProcessing = false; return tg.showAlert("Недостаточно коинов!"); }
            if (!isAdminId(user && user.id) && bet > 10000) { isProcessing = false; return tg.showAlert("Максимальная ставка 10 000 коинов"); }

            // Мгновенный отклик: коины списываются на экране и кнопка гаснет
            // ДО ответа сервера. Не приняли — баланс вернём как было.
            const balanceBefore = balance;
            const btn = document.getElementById('crash-btn');
            balance = Math.max(0, balance - bet); balanceKnown = true; updateUI();
            playSound('click');
            if (btn) { btn.disabled = true; btn.innerText = 'Ставка идёт…'; }
            const res = await fetch(`${API_URL}/api/crash_bet`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ initData: tg.initData, amount: bet })
            });
            if (!res.ok) {
                const e = await res.json().catch(() => ({}));
                balance = balanceBefore; updateUI();
                if (btn) btn.disabled = false;
                if (res.status >= 500) { await loadUserData(); await pollCrashState(); }
                isProcessing = false;
                return tg.showAlert(e.detail || "Ошибка");
            }
            const data = await res.json();
            balance = data.new_balance; balanceKnown = true; updateUI();
            refreshProfileStatsSoon();
            await pollCrashState();
        } else if (s.my_status === 'bet' && s.status === 'flying') {
            // Забрать — тоже без задержки: кнопку гасим и звук играем сразу.
            const crashBtn = document.getElementById('crash-btn');
            if (crashBtn) { crashBtn.disabled = true; crashBtn.innerText = 'Забираем…'; }
            playSound('click');
            const res = await fetch(`${API_URL}/api/crash_cashout`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ initData: tg.initData })
            });
            const data = await res.json().catch(()=>({}));
            if (!res.ok) {
                if (res.status >= 500) { await loadUserData(); await pollCrashState(); }
                isProcessing = false;
                return tg.showAlert(data.detail || "Не успели забрать 😢");
            }
            balance = data.new_balance; balanceKnown = true; updateUI();
            showWin(`+${coinAmount(data.win_amount)}`);
            playSound('win');
            refreshProfileStatsSoon();
            await pollCrashState();
        }
    } catch(e) {
        console.error("Ошибка действия в Краше", e);
        await loadUserData();
        await pollCrashState();
        tg.showAlert("Не удалось подтвердить действие. Баланс и состояние игры обновлены.");
    }
    isProcessing = false;
}

function crashMultForElapsed(elapsed) {
    const e = Math.max(0, Number.isFinite(elapsed) ? elapsed : 0);
    if (e <= 2.0) {
        const t = e / 2.0;
        return 1.0 + (t * t) * 0.2;
    }
    return 1.2 + (e - 2.0) * 0.15 + Math.pow(e - 2.0, 1.2) * 0.05;
}

function crashSyncFlightAnchor(state, receivedAtPerf) {
    if (!state || state.status !== 'flying') return;
    let serverElapsed = Number(state.elapsed);
    if (!Number.isFinite(serverElapsed) || serverElapsed < 0) {
        const srvNow = Number(state.server_time);
        const srvStart = Number(state.status_start);
        if (Number.isFinite(srvNow) && Number.isFinite(srvStart)) {
            serverElapsed = Math.max(0, srvNow - srvStart);
        } else if (Number.isFinite(srvStart)) {
            serverElapsed = Math.max(0, (Date.now() / 1000) - srvStart);
        } else {
            serverElapsed = 0;
        }
    }
    const impliedAnchor = receivedAtPerf - serverElapsed * 1000;
    const isNewRound = (state.round_id != null && state.round_id !== crashFlightRoundId);
    if (!flightAnchorPerf || isNewRound) {
        crashFlightRoundId = state.round_id != null ? state.round_id : crashFlightRoundId;
        flightAnchorPerf = impliedAnchor;
        const srvMult = Number(state.multiplier);
        const base = Math.max(1.0, crashMultForElapsed(serverElapsed), Number.isFinite(srvMult) ? srvMult : 1.0);
        crashDisplayedMult = isNewRound ? base : Math.max(crashDisplayedMult, base);
    } else {
        // Плавная подстройка часов без скачков: компенсируем дрейф сети мягко.
        const diffMs = impliedAnchor - flightAnchorPerf;
        if (Math.abs(diffMs) > 2500) {
            flightAnchorPerf = impliedAnchor;
        } else {
            flightAnchorPerf += diffMs * 0.22;
        }
    }
}

// ИДЕАЛЬНО ПЛАВНАЯ 60 FPS АНИМАЦИЯ БЕЗ РЫВКОВ МЕЖДУ ПОЛЛАМИ
function animateFlight() {
    if (!currentCrashData || currentCrashData.status !== 'flying') {
        isAnimatingFlight = false;
        return;
    }

    const el = (id) => document.getElementById(id);
    const multEl = el('crash-multiplier');
    const rocketEl = el('crash-rocket');
    const field = el('crash-field');

    const nowPerf = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (!flightAnchorPerf) {
        crashSyncFlightAnchor(currentCrashData, nowPerf);
    }

    const elapsed = Math.max(0, (nowPerf - flightAnchorPerf) / 1000);
    const targetMult = crashMultForElapsed(elapsed);
    // Множитель никогда не «замирает» в ожидании следующего ответа сервера и не прыгает назад.
    if (Number.isFinite(targetMult) && targetMult >= crashDisplayedMult) {
        crashDisplayedMult += (targetMult - crashDisplayedMult) * 0.38;
        if (targetMult - crashDisplayedMult < 0.002) crashDisplayedMult = targetMult;
    }
    const smoothMult = Math.max(1.0, Number.isFinite(crashDisplayedMult) ? crashDisplayedMult : 1.0);

    if (multEl) {
        multEl.innerText = `x${smoothMult.toFixed(2)}`;
        multEl.style.color = smoothMult > 2 ? '#ffcc00' : '#fff';
    }

    const livePill = el('crash-live-pill');
    if (livePill) {
        livePill.innerText = `x${smoothMult.toFixed(2)}`;
    }

    const btn = el('crash-btn');
    if (btn && currentCrashData.my_status === 'bet') {
        btn.innerText = `Забрать (x${smoothMult.toFixed(2)})`;
        if (smoothMult > 2) btn.classList.add('pulse'); else btn.classList.remove('pulse');
    }

    if (field && rocketEl) {
        const w = field.offsetWidth, h = field.offsetHeight;
        const t = Math.min((smoothMult - 1) / 14, 1);
        const x = 32 + Math.pow(t, 1.15) * Math.max(40, w - 134);
        const y = 34 + Math.pow(t, 1.2) * Math.max(40, h - 150);
        const angle = 44 - t * 12;
        rocketEl.style.transition = 'none';
        rocketEl.style.left = x + 'px';
        rocketEl.style.bottom = y + 'px';
        rocketEl.style.transform = `rotate(${angle.toFixed(1)}deg)`;
    }

    if (isAnimatingFlight) {
        animFrameId = requestAnimationFrame(animateFlight);
    }
}

async function pollCrashState() {
    if (crashPollPromise) return crashPollPromise;
    crashPollPromise = pollCrashStateOnce();
    try { return await crashPollPromise; }
    finally { crashPollPromise = null; }
}

async function pollCrashStateOnce() {
    if (!document.getElementById('screen-crash').classList.contains('active')) return;
    try {
        const url = `${API_URL}/api/crash_state?initData=${encodeURIComponent(tg.initData || '')}`;
        const reqStartedPerf = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const res = await fetch(url);
        const state = await res.json().catch(() => ({}));
        const receivedPerf = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        // Компенсируем половину RTT, чтобы локальный полёт шёл вровень с сервером.
        const halfRttMs = Math.min(400, Math.max(0, (receivedPerf - reqStartedPerf) / 2));
        // Тихий выход: кратковременные 5xx/429 от Render — это не ошибка игрока,
        // а console.error каждые 400 мс забивал консоль и мешал искать настоящие баги.
        if (!res.ok || !state.status) {
            crashPollFailures = (crashPollFailures || 0) + 1;
            if (crashPollFailures === 1 || crashPollFailures % 25 === 0) {
                console.warn('Краш: состояние недоступно', state.detail || res.status, 'подряд:', crashPollFailures);
            }
            return;
        }
        crashPollFailures = 0;
        currentCrashData = state;
        crashStateUpdatedAt = Date.now();

        const statusEl = document.getElementById('crash-status');
        const multEl = document.getElementById('crash-multiplier');
        const rocketEl = document.getElementById('crash-rocket');
        const btn = document.getElementById('crash-btn');
        const betContainer = document.getElementById('crash-bet-container');
        const historyEl = document.getElementById('crash-history-bar');

        if (state.status === 'waiting') {
            if (isAnimatingFlight) { cancelAnimationFrame(animFrameId); isAnimatingFlight = false; }
            flightAnchorPerf = 0;
            crashDisplayedMult = 1.0;
            crashFlightRoundId = state.round_id || null;

            statusEl.innerText = `Ставки: ${state.timer} сек`; statusEl.style.color = '#ffcc00';
            multEl.innerText = 'x1.00'; multEl.style.color = '#fff';
            betContainer.style.display = 'block';
            rocketEl.style.left = '34px'; rocketEl.style.bottom = '38px'; rocketEl.style.transform = 'rotate(44deg)'; rocketEl.style.opacity = '1';
            document.getElementById('crash-flame').style.display = 'block'; document.getElementById('crash-explosion').style.display = 'none';

            if (state.my_status === 'none') { btn.disabled = false; btn.innerText = 'Поставить ставку'; btn.style.background = '#007aff'; }
            else if (state.my_status === 'bet') { btn.disabled = false; btn.innerHTML = `Добавить (+${coinAmount(getBet('crash'))})`; btn.style.background = '#007aff'; }

        } else if (state.status === 'ready') {
            if (isAnimatingFlight) { cancelAnimationFrame(animFrameId); isAnimatingFlight = false; }
            flightAnchorPerf = 0;
            crashDisplayedMult = 1.0;
            crashFlightRoundId = state.round_id || null;

            statusEl.innerText = `Готовность: ${state.timer} сек`; statusEl.style.color = '#ff9500';
            multEl.innerText = 'x1.00'; multEl.style.color = '#fff';
            betContainer.style.display = 'none';
            rocketEl.style.left = '34px'; rocketEl.style.bottom = '38px'; rocketEl.style.transform = 'rotate(44deg)';
            btn.disabled = true; btn.innerText = `Готовность ${state.timer}...`; btn.style.background = '#555';

        } else if (state.status === 'flying') {
            statusEl.innerText = 'Идёт полет...'; statusEl.style.color = '#34c759';
            betContainer.style.display = 'none';
            crashSyncFlightAnchor(state, receivedPerf - halfRttMs);

            if (!isAnimatingFlight) {
                isAnimatingFlight = true;
                flightStartTime = state.status_start;
                animateFlight();
            }

            if (state.my_status === 'bet') {
                btn.disabled = false; btn.style.background = '#34c759';
            } else if (state.my_status === 'cashed_out') {
                btn.disabled = true; btn.innerText = `Забрано ✅ (x${state.my_cashout_mult.toFixed(2)})`; btn.style.background = '#555'; btn.classList.remove('pulse');
            } else {
                btn.disabled = true; btn.innerText = 'Ожидание раунда...'; btn.style.background = '#555';
            }

        } else if (state.status === 'crashed') {
            if (isAnimatingFlight) { cancelAnimationFrame(animFrameId); isAnimatingFlight = false; }
            flightAnchorPerf = 0;

            statusEl.innerText = 'КРАШ!'; statusEl.style.color = '#ff3b30';
            multEl.innerText = `x${(state.crash_point || 0).toFixed(2)}`; multEl.style.color = '#ff3b30';
            betContainer.style.display = 'none';
            rocketEl.style.opacity = '0'; document.getElementById('crash-flame').style.display = 'none';
            const exp = document.getElementById('crash-explosion');
            exp.style.display = 'block'; exp.style.left = rocketEl.style.left; exp.style.bottom = rocketEl.style.bottom;

            btn.classList.remove('pulse');
            btn.disabled = false; btn.innerText = 'Поставить ставку'; btn.style.background = '#007aff';

            if (lastCrashStatus !== 'crashed') {
                playSound('explosion');
                setTimeout(() => { exp.style.display = 'none'; }, 600);
                setTimeout(async () => { await loadUserData(); }, 1000);
            }
        }

        if (historyEl) {
            historyEl.innerHTML = '';
            const firstDiv = document.createElement('div');
            firstDiv.className = 'crash-hist-item';
            firstDiv.style.background = '#34c759';
            firstDiv.style.color = '#000';
            firstDiv.style.fontWeight = '900';
            if (state.status === 'waiting') firstDiv.innerText = 'Ожидание';
            else if (state.status === 'ready') firstDiv.innerText = 'Готовность';
            else if (state.status === 'flying') {
                firstDiv.id = 'crash-live-pill';
                firstDiv.innerText = `x${Math.max(1.0, crashDisplayedMult || Number(state.multiplier) || 1).toFixed(2)}`;
            }
            else if (state.status === 'crashed') { firstDiv.innerText = `x${state.crash_point.toFixed(2)}`; firstDiv.style.background = '#ff3b30'; firstDiv.style.color = '#fff'; }
            historyEl.appendChild(firstDiv);

            (state.history || []).forEach(h => {
                const div = document.createElement('div');
                div.className = 'crash-hist-item';
                const cp = typeof h.crash_point === 'number' ? h.crash_point : 0;
                div.innerText = `x${Number(cp).toFixed(2)}`;
                if (cp < 2) div.style.color = '#ff3b30'; else if (cp < 5) div.style.color = '#ffcc00'; else div.style.color = '#34c759';
                historyEl.appendChild(div);
            });
        }

        const pl = document.getElementById('crash-participants');
        if (pl) {
            pl.innerHTML = '';
            const myUid = user && user.id ? String(user.id) : '';
            (state.players || []).forEach(p => {
                const d = document.createElement('div'); d.className = 'crash-part-item';
                const isMe = myUid && String(p.id) === myUid;
                const lost = state.status === 'crashed' && p.cashout_mult === 0;
                const cashed = p.cashout_mult > 0;
                let right;
                if (lost) right = `<span style="color:#ff3b30;font-weight:800">💀 -${coinAmount(p.bet)}</span>`;
                else if (cashed) { const win = Math.floor(p.bet * p.cashout_mult); right = `<span style="color:#34c759;font-weight:800">x${Number(p.cashout_mult).toFixed(2)} → +${coinAmount(win)}</span>`; }
                else right = `<span>${coinAmount(p.bet)}</span>`;
                d.innerHTML = `<span style="${isMe ? 'color:#007aff;font-weight:800' : ''}" title="${escapeHtml(p.name)}">${escapeHtml(shortName(p.name))}${isMe ? ' (вы)' : ''}</span>${right}`;
                if (lost) d.style.background = 'rgba(255,59,48,0.15)'; else if (cashed) d.style.background = 'rgba(52,199,89,0.10)';
                if (isMe) d.style.border = '1px solid #007aff';
                pl.appendChild(d);
            });
        }
        lastCrashStatus = state.status;
    } catch(e) { console.error(e); }
}

// ================= ЗАСТАВКА =================
// Экран загрузки живёт минимум 1 секунду и максимум 2: даже если данные пришли
// мгновенно, анимация успевает проиграться, а если сеть висит — экран сам уходит.
const LOADER_MIN_MS = 1000, LOADER_MAX_MS = 2000;
let loaderStartedAt = Date.now(), loaderHidden = false, loaderMaxTimer = null;

function removeLoaderNode(loader) {
    if (loader && loader.parentNode) loader.parentNode.removeChild(loader);
}

function hideLoader(force) {
    if (loaderHidden) return;
    const elapsed = Date.now() - loaderStartedAt;
    if (!force && elapsed < LOADER_MIN_MS) {
        setTimeout(() => hideLoader(true), LOADER_MIN_MS - elapsed);
        return;
    }
    loaderHidden = true;
    if (loaderMaxTimer) { clearTimeout(loaderMaxTimer); loaderMaxTimer = null; }
    const loader = document.getElementById('app-loader');
    if (!loader) return;
    loader.classList.add('hidden');
    setTimeout(() => removeLoaderNode(loader), 600);
}

// ================= ПРОГРЕВ СЕРВЕРА =================
// Render на бесплатном тарифе усыпляет сервис через 15 минут без входящих
// запросов. Тогда игрок вместо игры видит экран Render «SERVICE WAKING UP» —
// это его страница, наше приложение в этот момент ещё не загружено.
// Пока аппка открыта, раз в 4 минуты дёргаем дешёвый /api/ping: так сервис не
// успевает уснуть между экранами, и следующий переход не ждёт минуту.
const API_PING_INTERVAL = 240000;   // 4 минуты (< 15 минут сна у Render)
let apiPingTimer = null;

function pingServer() {
    // Никаких await и обработки ошибок: это фоновая «поддержка тепла».
    try {
        fetch(`${API_URL}/api/ping`, { cache: 'no-store' }).catch(() => {});
    } catch (e) {}
}

function startApiHeartbeat() {
    if (apiPingTimer) return;
    apiPingTimer = setInterval(() => {
        if (document.visibilityState === 'visible') pingServer();
    }, API_PING_INTERVAL);
    // Вернулись в аппку после паузы — сразу будим сервер, не ждём таймера.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') pingServer();
    });
}

function startLoaderClock() {
    loaderStartedAt = Date.now();
    if (loaderMaxTimer) clearTimeout(loaderMaxTimer);
    loaderMaxTimer = setTimeout(() => hideLoader(true), LOADER_MAX_MS);
}

// ================= СТАРТ =================
document.addEventListener('DOMContentLoaded', async () => {
    startLoaderClock();
    // Задача 118: первый запрос сессии — самый дорогой (холодный Render,
    // первое соединение с базой). Будим сервис сразу, а не в момент первого
    // апгрейда: к нажатию кнопки он уже проснулся.
    pingServer();
    // Задача 96: неотправленные снежинки переживают перезагрузку — браузер
    // может закрыть вкладку раньше, чем уйдёт пачка. Поднимаем её до профиля.
    try { restoreSnowPending(); } catch (e) {}
    // Карточку Апгрейда запираем/отпираем сразу по списку ADMIN_IDS, не дожидаясь
    // профиля: иначе админ видел серую карточку до ответа сервера.
    updateUpgradeAccess();
    // Покупка коинов за звёзды пока выключена — размываем карточку и кнопку «+».
    applyStarsSoonState();
    // Тап по балансу — ручная синхронизация (полезно, если Render «просыпается»).
    ['user-balance', 'profile-coins'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', () => refreshProfile());
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !userDataLoaded) refreshProfile();
    });
    if (!tg.initData) {
        setSyncBanner('Откройте приложение через Telegram — без initData сервер не покажет баланс.');
    }
    // Задача 67: игра открыта всем, поэтому витрину тянем сразу — раньше она
    // ждала «подтверждения доступа» и при закрытом флаге не грузилась вообще.
    try { await loadUserData(); } catch(e) {}
    try { await loadShopItems(); } catch(e) {}
    hideLoader();
    // Держим сервер тёплым, пока игрок в приложении (см. API_PING_INTERVAL).
    startApiHeartbeat();
    // ---- Техработы ----
    // Решение принимаем ПОСЛЕ заставки: профиль уже пришёл, поэтому экран не мигает.
    // Задача 65: экран техработ — только если сервер прямо сказал «закрыто».
    // Если профиль не загрузился (Render спит / нет сети), показываем честное
    // «Нет связи с сервером» с кнопкой «Проверить снова» и включаем интерфейс:
    // данные всё равно придут с сервера, а игрок не упирается в тупик. Раньше
    // любая сетевая ошибка выглядела как «идёт обновление, скоро откроем».
    // Задача 67: заглушка «Технические работы» больше не показывается никогда —
    // остался только честный экран «нет связи», если сервер не ответил.
    if (!accessKnown) {
        // Задача 94 (ревью: «вместо техработ какая-то фигня»). Причин две:
        //   1) админ включил техработы — тогда сервер ОТВЕТИЛ и сам сказал
        //      «maintenance» (это видно по /api/health);
        //   2) сервер не отвечает вовсе (Render спит / нет сети).
        // Раньше в обоих случаях показывали «Нет связи с сервером» — игрок при
        // включённых техработах читал неправду. Теперь причину спрашиваем у
        // сервера и пишем ту, что есть на самом деле.
        const probe = await probeMaintenanceReason();
        showMaintenance(probe && probe.maintenance
            ? { maintenance: true, message: probe.message }
            : { offline: true, status: probe && probe.status });
        // Автоповтор: как только сервер проснётся (или техработы выключат),
        // экран уберём сами.
        scheduleProfileRetry(4000);
    }
    // Апгрейд: синхронизация поля ввода, ползунка и быстрых кнопок.
    const upgradeAmountInput = document.getElementById('upgrade-amount');
    if (upgradeAmountInput) {
        upgradeAmountInput.addEventListener('change', syncUpgradeAmountFromInput);
        upgradeAmountInput.addEventListener('blur', syncUpgradeAmountFromInput);
    }
    const upgradeSlider = document.getElementById('upgrade-slider');
    if (upgradeSlider) {
        upgradeSlider.addEventListener('input', () => {
            if (upgradeBusy) return;
            upgradeFromAmount = Number(upgradeSlider.value) || upgradeAmountLimits().min;
            clearUpgradeResult();
            renderUpgrade();
        });
    }
    renderUpgrade();
    document.querySelectorAll('.winner-modal, .chest-win-modal').forEach(m => m.classList.remove('active'));

    // ---- Задача 25: новая экономика ----
    // Реферальная привязка и награда пригласившему (проверяется при входе).
    bindReferralFromStartParam().then(checkReferralStatus).catch(() => {});
    // Подписка на канал: тихая проверка. Бонус уже получен — задание скрыто;
    // иначе плашка ждёт тапа (задание придёт в личку бота).
    checkSubscription();
    // Пассивный доход НЕ забираем автоматически (задача 45): коины копятся на
    // сервере, а на баланс попадают только по кнопке «Забрать». При входе лишь
    // спрашиваем «сколько накоплено», само начисление делает тап по кнопке.
    refreshPassivePending();
    startPassiveIncomeTimer();
    // Отношения — для плашки в профиле.
    loadLoveState();
    // Колесо Фортуны: состояние баннера, мини-колесо и deep-link `fwheel_<id>`.
    if (typeof fwheelBoot === 'function') fwheelBoot();
});

/* ==================== ЗАДАЧА 89: ОФОРМЛЕНИЕ И «ЖИВЫЕ» КНОПКИ ====================
   Заказчик: «приукрась админ-панель, чтобы не была сухой — яркой, красочной,
   переливающиеся кнопки, анимация на нажатие (ёлочка, взрыв), звуки» + «сделай
   новогодний дизайн для игроков, переключать кнопкой в админке».
   Что здесь:
     • applyTheme() — ставит/снимает класс .ny на <html> (весь декор в CSS);
     • снег — 18 снежинок, только в новогоднем режиме;
     • искры/ёлочка/взрыв на нажатие ЛЮБОЙ кнопки (чистый DOM, без библиотек);
     • звук — синтез через WebAudio (файлов не грузим, ничего не весит).
   Эффекты не трогают логику: ни один обработчик не обёрнут и не заменён,
   слушатели висят на фазе всплытия и ничего не отменяют.
============================================================================ */
const THEME_NEWYEAR = 'newyear';
const THEME_CLASSIC = 'classic';
let uiTheme = THEME_CLASSIC;
let uiThemeBusy = false;
let uiSoundOn = false;          // по умолчанию тихо: звук только если админ включил
let uiFxBound = false;
let soundPrefLoaded = false;
let snowflakes = 0;          // задача 90: пойманные снежинки (только декор)
let snowTimer = 0;

function currentTheme() { return uiTheme; }

// Тема: сервер — источник правды. Пустое/неизвестное значение = обычная тема.
function applyTheme(theme, fallbackTheme) {
    let value = String(theme || fallbackTheme || '').toLowerCase();
    let next = (value === THEME_NEWYEAR || value === 'new_year' || value === 'ny')
        ? THEME_NEWYEAR : THEME_CLASSIC;
    uiTheme = next;
    const root = document.documentElement;
    if (root) {
        root.classList.toggle('ny', next === THEME_NEWYEAR);
        // Цвет статус-бара Telegram под фон темы (если API доступно).
        try {
            if (tg && tg.setHeaderColor) {
                tg.setHeaderColor(next === THEME_NEWYEAR ? '#071120' : '#0f0f0f');
            }
        } catch (e) { /* старый клиент Telegram — не страшно */ }
    }
    if (next === THEME_NEWYEAR) { startSnow(); startSnowScene(); }
    else { stopSnow(); stopSnowScene(); }
    // Задача 90: новогодний вайб и на заставке входа.
    const loaderText = document.querySelector('.app-loader-text');
    if (loaderText) {
        loaderText.textContent = next === THEME_NEWYEAR
            ? 'Наряжаем ёлку…' : 'Загружаем игру…';
    }
    renderAdminThemeCard(null);
    renderAdminBoardCard();
    syncSoundUi();
    // Задача 93: лидерборд живёт только в новогоднем режиме — при переключении
    // темы сразу показываем/прячем его, не дожидаясь нового входа на вкладку.
    try {
        if (typeof syncLeaderboardSoonState === 'function' && syncLeaderboardSoonState()) {
            // Завершившийся лидерборд скрыт до запуска нового.
        } else if (typeof loadNewYearBoard === 'function') {
            const box = document.getElementById('ny-board');
            const classic = document.getElementById('classic-top');
            const nyNow = next === THEME_NEWYEAR;
            if (box) box.hidden = !nyNow;
            if (classic) classic.hidden = nyNow;
            if (nyNow) { loadNewYearBoard(); startBoardAutoRefresh(); }
        }
    } catch (e) { /* декор не должен ломать вход */ }
}

function startSnow() {
    const host = document.getElementById('ny-snow');
    if (!host || snowTimer) return;
    const flakes = ['❄', '❅', '❆', '•'];
    const build = () => {
        if (currentTheme() !== THEME_NEWYEAR) return;
        const alive = host.childElementCount;
        if (alive >= 18) return;
        const flake = document.createElement('span');
        flake.className = 'ny-flake';
        flake.textContent = flakes[Math.floor(Math.random() * flakes.length)];
        flake.style.left = (Math.random() * 100).toFixed(2) + '%';
        flake.style.fontSize = (8 + Math.random() * 8).toFixed(0) + 'px';
        flake.style.animationDuration = (7 + Math.random() * 9).toFixed(1) + 's';
        flake.style.animationDelay = (-Math.random() * 8).toFixed(1) + 's';
        flake.style.opacity = (0.35 + Math.random() * 0.5).toFixed(2);
        host.appendChild(flake);
        // Снежинка живёт один цикл — потом убираем, иначе копятся десятками.
        setTimeout(() => { if (flake.parentNode) flake.parentNode.removeChild(flake); },
            9000 + Math.random() * 9000);
    };
    for (let i = 0; i < 12; i++) build();
    snowTimer = setInterval(build, 1200);
}

function stopSnow() {
    if (snowTimer) { clearInterval(snowTimer); snowTimer = 0; }
    const host = document.getElementById('ny-snow');
    if (host) host.innerHTML = '';
}

// ---------- Эффекты нажатия ----------
function fxLayer() { return document.getElementById('fx-layer'); }

function spawnFx(el, text, cls, dx, dy, rot) {
    const layer = fxLayer();
    if (!layer || !el) return;
    const node = document.createElement('span');
    node.className = cls;
    node.textContent = text;
    node.style.left = el.left + 'px';
    node.style.top = el.top + 'px';
    if (dx !== undefined) node.style.setProperty('--dx', dx + 'px');
    if (dy !== undefined) node.style.setProperty('--dy', dy + 'px');
    if (rot !== undefined) node.style.setProperty('--rot', rot + 'deg');
    layer.appendChild(node);
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 1100);
}

// Вспышка + искры вокруг точки нажатия. В новогоднем режиме — ещё и ёлочка.
function burstAt(rect, options) {
    const opts = options || {};
    const center = { left: rect.left + rect.width / 2, top: rect.top + rect.height / 2 };
    const newYear = currentTheme() === THEME_NEWYEAR;
    const palette = newYear
        ? ['✨', '❄', '⭐', '🌟', '🎊', '🍬']
        : ['✨', '⭐', '💫', '🙌', '🎉'];
    const count = opts.strong ? 10 : 6;
    for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.6;
        const dist = (opts.strong ? 46 : 30) + Math.random() * 26;
        spawnFx(center,
            palette[i % palette.length],
            'fx-spark',
            Math.cos(angle) * dist,
            Math.sin(angle) * dist - 10,
            (Math.random() * 180 - 90).toFixed(0));
    }
    spawnFx(center, '', 'fx-ring');
    if (newYear) {
        spawnFx({ left: center.left, top: center.top }, '🎄', 'fx-tree');
    }
    if (opts.strong) {
        // «Взрыв» для главных действий: ещё один круг и снежная волна.
        setTimeout(() => spawnFx(center, '', 'fx-ring'), 110);
        playUiSound('burst');
    }
    playUiSound(opts.strong ? 'burst' : 'tap');
}

// Где эффект усиливаем: админские и «денежные» кнопки.
function isStrongButton(el) {
    if (!el || !el.closest) return false;
    if (el.closest('#tab-admin')) return true;
    return Boolean(el.closest('.topup-item, .action-btn, .plus-btn, .ref-invite-btn'));
}

function bindUiFx() {
    if (uiFxBound) return;
    uiFxBound = true;
    document.addEventListener('pointerdown', (event) => {
        const el = event.target && event.target.closest
            ? event.target.closest('button, .game-row, .nav-item, .ref-invite-btn, .topup-item') : null;
        if (!el || el.disabled) return;
        // Свою вспышку показать успеваем до того, как элемент перерисуют.
        let rect;
        try { rect = el.getBoundingClientRect(); } catch (e) { return; }
        if (!rect || (!rect.width && !rect.height)) return;
        burstAt(rect, { strong: isStrongButton(el) });
    }, { passive: true });
}

// ---------- Звук (WebAudio, без файлов) ----------
let uiAudio = null;
function uiAudioContext() {
    if (uiAudio) return uiAudio;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try { uiAudio = new Ctor(); } catch (e) { uiAudio = null; }
    return uiAudio;
}

function playUiTone(freq, start, duration, type, gainValue) {
    const ctx = uiAudioContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
    gain.gain.exponentialRampToValueAtTime(gainValue || 0.06, ctx.currentTime + start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + duration);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(ctx.currentTime + start);
    osc.stop(ctx.currentTime + start + duration + 0.02);
}

function playUiSound(kind) {
    if (!uiSoundOn) return;
    const ctx = uiAudioContext();
    if (!ctx) return;
    try {
        if (ctx.state === 'suspended') ctx.resume();
        if (kind === 'burst') {
            // Короткая «новогодняя» арпеджио-вспышка: до-ми-соль-до.
            [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playUiTone(f, i * 0.055, 0.18, 'triangle', 0.07));
            playUiTone(1567.98, 0.24, 0.3, 'sine', 0.04);
        } else if (kind === 'snow') {
            // Лёгкий «хруст»: две очень короткие высокие ноты.
            playUiTone(1760, 0, 0.07, 'sine', 0.03);
            playUiTone(2349, 0.05, 0.1, 'sine', 0.025);
        } else if (kind === 'theme') {
            // Переключение оформления: две ноты вверх или вниз.
            const up = currentTheme() === THEME_NEWYEAR;
            [up ? 587.33 : 440, up ? 880 : 329.63].forEach((f, i) =>
                playUiTone(f, i * 0.09, 0.22, 'sine', 0.06));
        } else {
            playUiTone(880, 0, 0.09, 'triangle', 0.045);
        }
    } catch (e) { /* звук не должен ломать нажатие */ }
}

function syncSoundUi() {
    const card = document.getElementById('admin-theme-sound');
    if (card) card.textContent = uiSoundOn ? '🔊 Звук эффектов: вкл' : '🔇 Звук эффектов: выкл';
}

function toggleUiSound() {
    uiSoundOn = !uiSoundOn;
    try { localStorage.setItem('aura_ui_sound', uiSoundOn ? '1' : '0'); } catch (e) {}
    syncSoundUi();
    if (uiSoundOn) playUiSound('theme');
}

// ---------- Задача 93: проверка лидерборда из админ-панели ----------
// Заказчик: «саму работу лидерборда надо будет сейчас проверить». Кнопка
// спрашивает сервер (/api/admin/board_check): есть ли таблица, проходит ли
// НАСТОЯЩАЯ пробная запись, сколько игроков уже в таблице и сколько осталось
// до финиша. Причина сбоя выводится текстом — серверные логи не нужны.
function renderAdminBoardCard() {
    const card = document.getElementById('admin-board-card');
    if (!card) return;
    card.hidden = !isAdmin;
}

function adminBoardRowsHtml(data) {
    const h = data.health || {};
    const rows = [
        ['Таблица', h.ok ? 'есть' : 'НЕТ'],
        ['Запись в таблицу', h.write_ok === true ? 'проходит' : (h.write === false ? 'ЗАПРЕЩЕНА' : 'не проверялась')],
        ['Режим записи', data.write_mode === 'table' ? 'таблица (функции нет)' : 'атомарная функция'],
        ['Записей ок / сбоев', `${formatCoins(_safeCoins(data.writes_ok))} / ${formatCoins(_safeCoins(data.writes_fail))}`],
        ['Игроков в таблице', formatCoins(_safeCoins(data.players))],
        ['Призы выданы', (data.payouts && _safeCoins(data.payouts.paid_count))
            ? `${formatCoins(_safeCoins(data.payouts.paid_count))} мест · ${coinLabel(_safeCoins(data.payouts.paid_total))}`
            : 'ещё нет (сервис выдаст сам после финиша)'],
        ['До финиша', boardDeadlineLeftText(data.seconds_left)],
        ['Финиш', data.finished ? 'уже прошёл' : '19 декабря, 21:00 МСК'],
    ];
    if (Array.isArray(data.top) && data.top.length) {
        data.top.forEach((p, i) => {
            rows.push([`#${i + 1} ${p.username || ('id' + p.user_id)}`,
                coinLabel(_safeCoins(p.earned))]);
        });
    }
    if (data.last_error) rows.push(['Последняя ошибка', String(data.last_error)]);
    if (h.hint) rows.push(['Подсказка', String(h.hint)]);
    return rows.map(([label, value]) => `
        <div class="admin-player-row">
            <span class="admin-player-label">${escapeHtml(label)}</span>
            <span class="admin-player-value">${escapeHtml(value)}</span>
        </div>`).join('');
}

async function checkAdminBoard() {
    if (!isAdmin) { tg.showAlert('Проверка доступна только админу'); return; }
    const btn = document.getElementById('admin-board-btn');
    const state = document.getElementById('admin-board-state');
    const hint = document.getElementById('admin-board-hint');
    const rows = document.getElementById('admin-board-rows');
    if (btn) { btn.disabled = true; btn.textContent = 'Проверяем…'; }
    try {
        const data = await apiPost('/api/admin/board_check', { initData: tg.initData });
        if (state) {
            state.textContent = data.ok ? '✅ работает' : '⚠️ сбой';
            state.classList.toggle('is-on', !!data.ok);
        }
        if (hint) hint.textContent = data.message || 'Проверка выполнена';
        if (rows) {
            rows.hidden = false;
            rows.innerHTML = adminBoardRowsHtml(data || {});
        }
    } catch (e) {
        if (state) state.textContent = '⚠️ сбой';
        if (hint) hint.textContent = e && e.message ? e.message : 'Проверка не удалась';
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Проверить лидерборд'; }
    }
}

// Задача 99: «лидерборд ничего не засчитывает» — проверка настоящим числом.
// Кнопка просит сервер начислить +1 самому админу тем же путём, что и победа
// (board_add), и сразу откатить. В ответе «было → стало» и причина сбоя,
// поэтому видно разницу между «не работает база» и «победы не доходят».
async function probeAdminBoard() {
    if (!isAdmin) { tg.showAlert('Проверка доступна только админу'); return; }
    const btn = document.getElementById('admin-board-probe-btn');
    const state = document.getElementById('admin-board-state');
    const hint = document.getElementById('admin-board-hint');
    const rows = document.getElementById('admin-board-rows');
    if (btn) { btn.disabled = true; btn.textContent = 'Начисляем…'; }
    try {
        const data = await apiPost('/api/admin/board_probe', { initData: tg.initData });
        if (state) {
            state.textContent = data.ok ? '✅ засчитывается' : '⚠️ не засчитывается';
            state.classList.toggle('is-on', !!data.ok);
        }
        if (hint) hint.textContent = data.message || 'Проверка выполнена';
        if (rows) {
            rows.hidden = false;
            const list = [
                ['Режим записи', data.write_mode === 'table' ? 'таблица (функции нет)' : 'атомарная функция'],
                ['Было', coinLabel(_safeCoins(data.before))],
                ['Стало после +1', coinLabel(_safeCoins(data.after))],
                ['Проба откачена', data.restored ? 'да' : 'НЕТ — проверьте таблицу'],
            ];
            if (data.last_error) list.push(['Ошибка', String(data.last_error)]);
            if (data.hint) list.push(['Что делать', String(data.hint)]);
            rows.innerHTML = list.map(([label, value]) => `
                <div class="admin-player-row">
                    <span class="admin-player-label">${escapeHtml(label)}</span>
                    <span class="admin-player-value">${escapeHtml(value)}</span>
                </div>`).join('');
        }
        // Таблица могла измениться — перерисовываем экран топа.
        loadNewYearBoard();
    } catch (e) {
        if (state) state.textContent = '⚠️ не засчитывается';
        if (hint) hint.textContent = e && e.message ? e.message : 'Проверка не удалась';
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Засчитать мне +1 (проверка)'; }
    }
}

// ---------- Карточка «Оформление аппки» в админ-панели ----------
function renderAdminThemeCard(data) {
    const card = document.getElementById('admin-theme-card');
    if (!card) return;
    if (!isAdmin) { card.hidden = true; return; }
    card.hidden = false;
    // Заказчик просил «звуки в кнопках»: админу они включены по умолчанию
    // (при первом входе), но выключаются одним тапом и запоминаются. Игрокам
    // клики озвучиваем только если они сами включат — не навязываем.
    if (!soundPrefLoaded) {
        soundPrefLoaded = true;
        try {
            if (localStorage.getItem('aura_ui_sound') === null) {
                uiSoundOn = true;
                localStorage.setItem('aura_ui_sound', '1');
            }
        } catch (e) { /* приватный режим — играем без запоминания */ }
    }
    if (data && data.theme) {
        const value = String(data.theme).toLowerCase();
        uiTheme = value === THEME_NEWYEAR ? THEME_NEWYEAR : THEME_CLASSIC;
        const root = document.documentElement;
        if (root) root.classList.toggle('ny', uiTheme === THEME_NEWYEAR);
        if (uiTheme === THEME_NEWYEAR) startSnow(); else stopSnow();
    }
    const on = uiTheme === THEME_NEWYEAR;
    const state = document.getElementById('admin-theme-state');
    const hint = document.getElementById('admin-theme-hint');
    const btn = document.getElementById('admin-theme-btn');
    if (state) {
        state.textContent = on ? '🎄 новогоднее' : 'обычное';
        state.classList.toggle('is-on', on);
    }
    if (hint) {
        hint.textContent = on
            ? 'Сейчас у всех игроков новогодний вид: гирлянда, ёлка, снег и подарки. Нажми, чтобы вернуть обычное оформление.'
            : 'Новогодний дизайн — гирлянды, ёлка, снег и подарки — включается сразу у всех игроков. Нажми ещё раз, чтобы вернуть обычный вид.';
    }
    if (btn) {
        btn.textContent = on ? 'Вернуть обычный дизайн' : 'Включить новогодний дизайн';
        btn.disabled = uiThemeBusy;
    }
    syncSoundUi();
}

async function loadAdminTheme() {
    if (!isAdmin) return;
    try {
        const data = await apiPost('/api/admin/game_settings', { initData: tg.initData });
        renderAdminThemeCard(data);
    } catch (e) {
        renderAdminThemeCard(null);      // сервер молчит — показываем последнее известное
    }
}

async function toggleAdminTheme() {
    if (!isAdmin) { tg.showAlert('Оформление переключает только админ'); return; }
    if (uiThemeBusy) return;
    uiThemeBusy = true;
    const want = uiTheme === THEME_NEWYEAR ? THEME_CLASSIC : THEME_NEWYEAR;
    const btn = document.getElementById('admin-theme-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Сохраняем…'; }
    try {
        const data = await apiPost('/api/admin/set_theme',
            { initData: tg.initData, theme: want });
        uiTheme = (data && data.theme) ? String(data.theme) : want;
        const root = document.documentElement;
        if (root) root.classList.toggle('ny', uiTheme === THEME_NEWYEAR);
        if (uiTheme === THEME_NEWYEAR) startSnow(); else stopSnow();
        playUiSound('theme');
        renderAdminThemeCard({ theme: uiTheme });
        tg.showAlert(uiTheme === THEME_NEWYEAR
            ? '🎄 Новогодний дизайн включён для всех игроков.'
            : '✅ Обычный дизайн вернулся у всех игроков.');
    } catch (e) {
        tg.showAlert(e && e.message ? e.message : 'Не удалось переключить оформление');
        renderAdminThemeCard(null);
    } finally {
        uiThemeBusy = false;
        renderAdminThemeCard(null);
    }
}

// Читаем сохранённую настройку звука и включаем эффекты (один раз).
function initUiPolish() {
    try { uiSoundOn = localStorage.getItem('aura_ui_sound') === '1'; } catch (e) { uiSoundOn = false; }
    bindUiFx();
    syncSoundUi();
    applyTheme(document.documentElement.classList.contains('ny') ? THEME_NEWYEAR : THEME_CLASSIC, '');
}



/* ====================================================================
   ЗАДАЧА 90: ЛОВЛЯ СНЕЖИНОК (только декор) + «петарда» при клике
   Заказчик: «снежинки медленно падают сверху, нажимаешь — разлетается как
   петарда, если долетела до низа — растаяла. В кармане раздел Снежинки: 0❄️.
   Передавать/покупать/обменивать нельзя — просто коллекция».
   Ничего не блокирует: слой с pointer-events:none, ловится только сама
   снежинка (у неё pointer-events:auto). Админ-панель не трогаем — она
   остаётся без падающих снежинок (просьба заказчика).
==================================================================== */
const SNOW_CATCH_MAX = 5;              // больше за одно нажатие база не примет
// Задача 92: заказчик просил «одна-две снежинки раз в 30 секунд, а не 50 за
// десять секунд». Раньше спавн шёл каждые ~2.3 с плюс двойной шанс — на экране
// было до 9 штук одновременно. Теперь волна раз в 30 секунд: 1–2 снежинки,
// и на экране одновременно не больше двух.
const SNOW_WAVE_MS = 30000;
const SNOW_MAX_ON_SCREEN = 2;
const SNOW_FALL_MIN_MS = 12000;        // медленно: 12–18 секунд до низа
const SNOW_FALL_MAX_MS = 18000;
let snowSceneTimer = 0;
// Задача 96: очередь НЕ режем по 5. Раньше `Math.min(SNOW_CATCH_MAX, ...)`
// молча выбрасывала пойманное сверх пяти за пачку, а сама пачка терялась, если
// закрыть приложение — игрок видел «было 12, после перезагрузки 0».
const SNOW_QUEUE_MAX = 500;            // предохранитель от бесконечной очереди
const SNOW_PENDING_KEY = 'aura_snow_pending';
let snowCatchQueue = 0;                // сколько поймано, но ещё не отправлено
let snowflakeSaveWarned = false;       // база не принимает снежинки (нет миграции)
let snowFlushTimer = 0;
let snowFlushBusy = false;
let snowStorageBound = false;
let snowSceneBound = false;

function snowLayer() {
    let layer = document.getElementById('ny-catch-layer');
    if (layer) return layer;
    layer = document.createElement('div');
    layer.id = 'ny-catch-layer';
    layer.className = 'ny-catch-layer';
    layer.setAttribute('aria-hidden', 'false');
    document.body.appendChild(layer);
    return layer;
}

// Админка — единственное место, где снежинки не ловим (просьба заказчика).
function snowCatchingAllowed() {
    if (currentTheme() !== THEME_NEWYEAR) return false;
    const active = document.querySelector('.tab.active');
    if (active && active.id === 'tab-admin') return false;
    if (document.body.classList.contains('maintenance')) return false;
    if (document.body.classList.contains('road-open')) return false;
    return true;
}

function spawnCatchFlake() {
    if (!snowCatchingAllowed()) return;
    const layer = snowLayer();
    if (!layer || layer.childElementCount >= SNOW_MAX_ON_SCREEN) return;
    const flake = document.createElement('button');
    flake.type = 'button';
    flake.className = 'ny-catch-flake';
    flake.textContent = ['❄', '❅', '❆'][Math.floor(Math.random() * 3)];
    const size = 18 + Math.round(Math.random() * 10);
    const fallMs = SNOW_FALL_MIN_MS + Math.random() * (SNOW_FALL_MAX_MS - SNOW_FALL_MIN_MS);
    flake.style.left = (4 + Math.random() * 88).toFixed(2) + '%';
    flake.style.fontSize = size + 'px';
    flake.style.animationDuration = (fallMs / 1000).toFixed(1) + 's';
    flake.style.setProperty('--sway', (Math.random() * 30 - 15).toFixed(0) + 'px');
    flake.setAttribute('aria-label', 'Снежинка');
    // Долетела до низа — «растаяла» и просто исчезает, ничего не начисляя.
    const melt = setTimeout(() => { if (flake.parentNode) flake.parentNode.removeChild(flake); }, fallMs);
    flake.addEventListener('animationend', () => {
        clearTimeout(melt);
        if (flake.parentNode) flake.parentNode.removeChild(flake);
    });
    flake.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        clearTimeout(melt);
        const box = flake.getBoundingClientRect();
        if (flake.parentNode) flake.parentNode.removeChild(flake);
        snowflakeFirework(box.left + box.width / 2, box.top + box.height / 2);
        playUiSound('snow');
        catchSnowflake(1);
    });
    layer.appendChild(flake);
}

// «Петарда»: снежинка разлетается на мелкие частицы по всему экрану.
function snowflakeFirework(x, y) {
    const layer = fxLayer();
    if (!layer) return;
    const parts = ['❄', '❅', '•', '❆', '✦'];
    const count = 16;
    for (let i = 0; i < count; i++) {
        const node = document.createElement('span');
        node.className = 'fx-spark fx-frost';
        node.textContent = parts[i % parts.length];
        node.style.left = x + 'px';
        node.style.top = y + 'px';
        const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
        const distance = 70 + Math.random() * 120;
        node.style.setProperty('--dx', (Math.cos(angle) * distance).toFixed(0) + 'px');
        node.style.setProperty('--dy', (Math.sin(angle) * distance).toFixed(0) + 'px');
        node.style.setProperty('--rot', (Math.random() * 360 - 180).toFixed(0) + 'deg');
        node.style.fontSize = (10 + Math.random() * 10).toFixed(0) + 'px';
        layer.appendChild(node);
        setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 900);
    }
    const ring = document.createElement('span');
    ring.className = 'fx-ring fx-frost-ring';
    ring.style.left = x + 'px';
    ring.style.top = y + 'px';
    layer.appendChild(ring);
    setTimeout(() => { if (ring.parentNode) ring.parentNode.removeChild(ring); }, 700);
}

// Сколько снежинок ждёт отправки на сервер (переживает перезагрузку).
function snowPendingLoad() {
    try {
        const v = Math.max(0, Number(localStorage.getItem(SNOW_PENDING_KEY)) || 0);
        return Number.isFinite(v) ? v : 0;
    } catch (e) { return 0; }
}

function snowPendingSave(value) {
    try { localStorage.setItem(SNOW_PENDING_KEY, String(Math.max(0, value | 0))); } catch (e) {}
}

// Показываем в кармане «что на сервере + что ещё не улетело». Так счётчик не
// прыгает вниз, пока пачка в пути (задача 96: «перезагружаю — обнуляется»).
function renderSnowCount() {
    renderPocket();
    updateSnowBadge();
}

function catchSnowflake(amount) {
    const add = Math.max(1, Math.min(SNOW_CATCH_MAX, Number(amount) || 1));
    snowflakes += add;
    renderSnowCount();
    snowCatchQueue = Math.min(SNOW_QUEUE_MAX, snowCatchQueue + add);
    snowPendingSave(snowCatchQueue);
    if (snowFlushTimer) return;
    snowFlushTimer = setTimeout(flushSnowflakes, 900);
}

// Отправка пачки. ВАЖНО (задача 96): очередь снимаем ДО запроса и НЕ обнуляем
// счётчик на экране; при сбое возвращаем пачку обратно, чтобы после перезагрузки
// не оказалось нуля. На keepalive — чтобы успеть при закрытии приложения.
async function flushSnowflakes(useKeepalive = false) {
    snowFlushTimer = 0;
    if (snowFlushBusy) return;
    const amount = snowCatchQueue;
    if (!amount) { snowPendingSave(0); return; }
    snowFlushBusy = true;
    snowCatchQueue = 0;
    snowPendingSave(0);
    let left = amount;              // сколько ещё не подтвердил сервер
    let stored = null;              // последнее подтверждённое число из базы
    try {
        // Задача 96: сервер принимает максимум 5 за запрос (антифлуд). Раньше
        // вся пачка уходила одним запросом, сервер молча срезал её до 5 —
        // и остаток пропадал. Шлём частями, пока сервер не подтвердит всё.
        while (left > 0) {
            const chunk = Math.min(SNOW_CATCH_MAX, left);
            const data = await apiPost('/api/snowflakes/catch',
                { initData: tg.initData, amount: chunk },
                useKeepalive ? { keepalive: true, timeout: 4000 } : undefined);
            if (!data || data.saved === false) {
                // База не приняла (нет миграции) — копим локально, не теряем.
                snowflakeSaveWarned = true;
                break;
            }
            left -= chunk;
            const got = Number.isFinite(Number(data.stored))
                ? Number(data.stored) : Number(data.snowflakes);
            if (Number.isFinite(got)) stored = Math.max(0, got);
            if (useKeepalive) break;    // при закрытии успеваем только один запрос
        }
    } catch (e) {
        // Сервер недоступен: остаток возвращаем в очередь (переживёт перезагрузку).
    } finally {
        if (left > 0) {
            snowCatchQueue = Math.min(SNOW_QUEUE_MAX, snowCatchQueue + left);
            snowPendingSave(snowCatchQueue);
        }
        // На экране: подтверждённое базой + то, что ещё в пути. Если не
        // подтвердилось НИЧЕГО, счётчик не трогаем — он уже содержит пойманное
        // (иначе пойманное считалось бы дважды: было 10 + 2 = 12, и ещё +2).
        if (stored !== null) snowflakes = stored + snowCatchQueue;
        renderSnowCount();
        snowFlushBusy = false;
    }
}

// Закрытие/сворачивание приложения: досылаем неотправленное сразу.
// Без этого пойманные снежинки жили только в памяти вкладки и после
// перезагрузки исчезали — ровно то, на что жаловался заказчик.
function bindSnowStorageFlush() {
    if (snowStorageBound) return;
    snowStorageBound = true;
    const flushNow = () => {
        if (snowCatchQueue > 0) {
            if (snowFlushTimer) { clearTimeout(snowFlushTimer); snowFlushTimer = 0; }
            flushSnowflakes(true);
        }
    };
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushNow();
    });
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
}

// На старте: если прошлая сессия не успела отправить пачку — досылаем её и
// показываем «сервер + неотправленное», чтобы число не мигало вниз.
function restoreSnowPending() {
    const pending = snowPendingLoad();
    if (!pending) return 0;
    snowCatchQueue = Math.min(SNOW_QUEUE_MAX, pending);
    snowflakes += snowCatchQueue;
    renderSnowCount();
    setTimeout(() => flushSnowflakes(), 1200);
    return snowCatchQueue;
}

// Задача 102: заказчик — «нахуя туда снежинки, они уже есть в профиле, убрать».
// Бейдж со счётчиком из шапки убран (счётчик живёт в кармане, раздел
// «Снежинки»). Ловля и сохранение остались как были — просто без плашки.
function updateSnowBadge() {
    const badge = document.getElementById('snow-badge');
    if (badge) badge.hidden = true;
}

function clearCatchFlakes() {
    const layer = document.getElementById('ny-catch-layer');
    if (layer) layer.innerHTML = '';
}

function stopSnowScene() {
    if (snowSceneTimer) { clearInterval(snowSceneTimer); snowSceneTimer = 0; }
    const layer = document.getElementById('ny-catch-layer');
    if (layer) layer.innerHTML = '';
    const badge = document.getElementById('snow-badge');
    if (badge) badge.hidden = true;
}

function startSnowScene() {
    if (snowSceneTimer) return;
    if (!snowCatchingAllowed()) return;
    // Волна: 1–2 снежинки, потом пауза 30 секунд. Первая — почти сразу, чтобы
    // игрок понял, что их можно ловить.
    const spawnWave = () => {
        if (!snowCatchingAllowed()) { clearCatchFlakes(); return; }
        spawnCatchFlake();
        if (Math.random() < 0.5) {
            // Вторая — чуть позже и рядом, «следом за первой».
            setTimeout(() => { if (snowCatchingAllowed()) spawnCatchFlake(); },
                1200 + Math.random() * 1800);
        }
    };
    setTimeout(spawnWave, 2500);
    snowSceneTimer = setInterval(spawnWave, SNOW_WAVE_MS);
    if (!snowSceneBound) {
        snowSceneBound = true;
        // Переключили вкладку (например, в админку) — убираем снежинки с экрана.
        document.addEventListener('click', () => setTimeout(() => {
            if (!snowCatchingAllowed()) clearCatchFlakes();
        }, 60), { passive: true });
    }
    updateSnowBadge();
}

// Задача 96: подписка на закрытие/сворачивание — сразу, не дожидаясь темы.
// Иначе, если приложение закрыли до инициализации, неотправленная пачка
// оставалась только в памяти вкладки.
bindSnowStorageFlush();

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initUiPolish);
} else {
    initUiPolish();
}

/* ============================================================================
   Задача 122. «Перейди дорогу» (Chicken Road).
   ----------------------------------------------------------------------------
   Правила игры целиком на сервере: клиент присылает только «старт / шаг /
   забрать» и рисует ответ. Множитель, исход и баланс приходят с сервера, так
   что подкрутить их из консоли нельзя.

   Что здесь живёт:
     * поле (полосы, люки, монеты, множители) и камера;
     * фоновый трафик на requestAnimationFrame;
     * анимации героя (прыжок, удар, «лужица», победный подскок);
     * авто-режим (шаги + раунды), звук и вибро;
     * аккуратная уборка: при выходе останавливаются rAF, таймеры и авто.
   ========================================================================== */
// Версия клиента игры. Показывается в правилах: по скриншоту сразу видно,
// какая сборка запущена (WebView любит держать старый app.js в кэше).
const ROAD_BUILD = '134';

// Задача 131: версия ассетов игры. Telegram WebView держит картинки в кэше
// неделями, поэтому путь у них тоже с версией — поменяли спрайт, подняли
// число, и старый файл не «прилипает».
const ROAD_ASSET_V = '131';

// Задача 129: доля высоты поля, на которой стоит линия люков. Одна константа
// для CSS (--hatch-y) и для JS (машины/эффекты), чтобы они не разъезжались.
const ROAD_HATCH_FRACTION = 0.62;

const ROAD_IMG = (() => {
    const v = '?v=' + ROAD_ASSET_V;
    return {
        hero: 'road/hero.webp' + v,
        cars: ['road/gray.webp', 'road/black.webp', 'road/blue.webp', 'road/red.webp']
            .map(file => file + v),
    };
})();

const road = {
    mounted: false,        // поле построено
    available: true,       // игра открыта всем игрокам (задача 140)
    adminOnly: false,
    isAdmin: false,
    config: [],            // [{id, title, steps, multipliers}]
    maxSteps: 20,
    minBet: 1,
    maxBet: 10000,
    bet: 10,
    difficulty: 'easy',
    balance: 0,
    round: null,           // активный раунд с сервера
    busy: false,
    busyAt: 0,             // когда выставили busy (страховка от «залипания»)
    stageTapBound: false,  // тап по дороге = шаг
    stageObserver: null,   // ResizeObserver поля (задача 129)
    queuedStep: false,     // игрок нажал «Шаг» во время анимации
    stepInFlight: false,   // запрос шага уже в пути (задача 127)
    stepTapAt: 0,          // когда был прошлый тап (анти-двойной клик)
    syncing: false,        // идёт перечитывание состояния раунда
    heroLane: 0,           // 0 = тротуар, 1..N = полоса
    heroX: 0,
    heroY: 0,            // текущий Y героя в px (только для расчётов, спрайт ставит CSS)
    laneW: 96,
    sideW: 104,
    traffic: [],
    raf: 0,
    lastTs: 0,
    timers: [],
    // runId — номер запуска авто. «Остановить авто» его увеличивает, и старый
    // цикл после этого не имеет права трогать состояние (задача 131).
    auto: { on: false, steps: 3, rounds: 10, played: 0, done: 0, running: false, runId: 0 },
    sound: true,
    audio: null,
    images: {},
    fairPayload: null,
    loadPromise: null,
    stateLoaded: false,
    renderedStamp: '',
    buttonTimer: 0,       // сторож кнопок (задача 131)
    lastError: '',        // последняя ошибка старта — для админского индикатора
    assets: { total: 0, done: 0, failed: [] },   // статус загрузки картинок
    assetsPromise: null,  // промис предзагрузки картинок (задача 131)
    entered: false,        // поле готово к игре (доступ подтверждён сервером)
};

// ------------------------------------------------------------------ утилиты --
// Задача 124: busy — единственная причина, по которой кнопки «не нажимаются».
// Если запрос/анимация упали между busy=true и busy=false (WebAudio, исключение
// в анимации), игра запиралась навсегда: кнопка disabled, тапы игнорируются.
// Поэтому busy теперь с отметкой времени и сам «отпускает» через 8 секунд.
// Задача 129: заказчик проверяет на телефоне, где консоли не видно. Поэтому
// каждый запрос игры пишем в console с кодом и телом ответа: по скриншоту
// DevTools сразу видно, что именно вернул сервер (403/404/429/503).
async function roadRequest(path, body) {
    const started = Date.now();
    try {
        const data = await apiPost(path, body);
        // eslint-disable-next-line no-console
        console.log('[road] ' + path + ' ✓ ' + (Date.now() - started) + 'мс', data);
        return data;
    } catch (e) {
        // eslint-disable-next-line no-console
        console.error('[road] ' + path + ' ✗ ' + (Date.now() - started) + 'мс',
            (e && e.status) || 'сеть', (e && e.message) || e, body);
        throw e;
    }
}

function roadSetBusy(value) {
    road.busy = Boolean(value);
    road.busyAt = road.busy ? Date.now() : 0;
}

function roadIsBusy() {
    if (road.busy && road.busyAt && Date.now() - road.busyAt > 8000) {
        road.busy = false;
        road.busyAt = 0;
    }
    return road.busy;
}

// Задача 131: последняя ошибка игры. Пишем её не только в тост (он живёт
// 2 секунды), но и в состояние — админ видит её в отладочном индикаторе,
// а заказчик может сфотографировать экран.
// Задача 131: отладочная строка. Показывается только админу; остальным игрокам
// она не нужна и в разметке остаётся скрытой.
function roadDebugEnabled() {
    try {
        return /(?:^|[?&])road_debug=1(?:&|$)/.test(String(window.location && window.location.search || ''));
    } catch (e) { return false; }
}

function roadRenderDebug() {
    const el = document.getElementById('road-debug');
    if (!el) return;
    const show = roadDebugEnabled();
    el.hidden = !show;
    if (!show) return;
    const a = road.assets || { total: 0, done: 0, failed: [] };
    const access = road.stateLoaded
        ? (road.available ? 'доступ ✓' : 'доступ ✗')
        : 'состояние …';
    const round = road.round && road.round.status === 'active'
        ? 'шаг ' + roadNumber(road.round.step)
        : 'раунда нет';
    const failed = (a.failed && a.failed.length) ? ' ✗' + a.failed.length : '';
    el.textContent = 'ROAD ' + ROAD_BUILD
        + ' · картинки ' + a.done + '/' + a.total + failed
        + ' · ' + access + ' · ' + round
        + ' · busy: ' + (road.busy ? 'да' : 'нет')
        + (road.lastError ? ' · ' + road.lastError : '');
}

function roadLastError(text) {
    const line = String(text || '').trim();
    if (!line) return;
    road.lastError = line;
    roadRenderDebug();
}

function roadScreenActive() {
    const screen = document.getElementById('screen-road');
    return Boolean(screen && screen.classList.contains('active'));
}

// Заставка «проверяем доступ»: экран открыт, но играбельного поля не видно,
// пока сервер не подтвердил, что игра этому игроку доступна.
function roadShowGate(text, retry) {
    const gate = document.getElementById('road-gate');
    const note = document.getElementById('road-gate-text');
    if (note) note.textContent = text;
    if (gate) gate.hidden = false;
    // Задача 128: заставка умеет показывать ошибку и кнопку «Попробовать снова».
    const spinner = document.getElementById('road-gate-spinner');
    if (spinner) spinner.hidden = Boolean(retry);
    const retryBtn = document.getElementById('road-gate-retry');
    if (retryBtn) retryBtn.hidden = !retry;
    road.entered = false;
}

// «Попробовать снова» на заставке: перечитываем состояние и входим в игру.
function roadRetryGate() {
    roadShowGate('Проверяем доступ…', false);
    roadLoadState(true).then(data => {
        if (!roadScreenActive()) return;
        if (road.available) roadEnterReady();
        else if (!data) roadShowGate('Сервер не отвечает. Проверьте связь и попробуйте ещё раз.', true);
        else roadDenyAccess();
    });
}

function roadHideGate() {
    const gate = document.getElementById('road-gate');
    if (gate) gate.hidden = true;
}

function roadSleep(ms) {
    return new Promise(resolve => {
        const id = setTimeout(resolve, ms);
        road.timers.push(id);
    });
}

function roadClearTimers() {
    (road.timers || []).forEach(id => clearTimeout(id));
    road.timers = [];
}

function roadNumber(value) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : 0;
}

function roadActionId() {
    // Идемпотентность: повтор одного и того же действия не спишет деньги дважды.
    const rnd = Math.random().toString(36).slice(2, 10);
    return 'rd' + Date.now().toString(36) + rnd;
}

function roadFmtMult(mult) {
    const value = Number(mult) || 1;
    return '×' + value.toFixed(2).replace('.', ',');
}

function roadHaptic(style) {
    try {
        if (tg && tg.HapticFeedback) tg.HapticFeedback.impactOccurred(style || 'light');
    } catch (e) { /* нет HapticFeedback — не беда */ }
}

// ---------------------------------------------------------------- звуки ----
function roadAudioCtx() {
    if (road.audio) return road.audio;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
        road.audio = new AC();
    } catch (e) {
        road.audio = null;
    }
    return road.audio;
}

function roadSound(kind) {
    if (!road.sound) return;
    // WebView может не дать WebAudio (например, до первого касания). Раньше
    // исключение отсюда рвало анимацию шага и кнопки оставались выключенными.
    try {
        roadPlaySound(kind);
    } catch (e) { /* без звука, но игра работает */ }
}

function roadPlaySound(kind) {
    const ctx = roadAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const play = (freq, dur, type, gain, slideTo) => {
        const osc = ctx.createOscillator();
        const vol = ctx.createGain();
        osc.type = type || 'sine';
        osc.frequency.setValueAtTime(freq, now);
        if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
        vol.gain.setValueAtTime(gain || 0.05, now);
        vol.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        osc.connect(vol).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + dur + 0.02);
    };
    if (kind === 'step') play(520, 0.12, 'triangle', 0.05, 760);
    else if (kind === 'crash') play(170, 0.34, 'sawtooth', 0.09, 42);
    else if (kind === 'cashout') {
        play(700, 0.1, 'sine', 0.06, 940);
        setTimeout(() => play(1050, 0.16, 'sine', 0.06, 1320), 90);
    }
}

// ------------------------------------------------------- вход и выход ------
function openRoad() {
    if (gameClosed('road')) return tg.showAlert(closedGameMessage('road'));
    if (road.stateLoaded && !road.available) {
        return tg.showAlert(roadSoonText());
    }
    if (document.body) document.body.classList.add('road-open');
    openGame('road');
    roadEnter();
}

function roadSoonText() {
    return '🐶 «Перейди дорогу» скоро откроется для всех. Заглядывай позже!';
}

function closeRoad() {
    roadExit();
    closeGame();
}

function roadExit() {
    if (document.body) document.body.classList.remove('road-open');
    road.queuedStep = false;
    road.auto.running = false;
    road.auto.on = false;
    roadSetAutoSwitch(false);
    if (road.raf) cancelAnimationFrame(road.raf);
    road.raf = 0;
    road.lastTs = 0;
    roadClearTimers();
    roadClearTraffic();
    roadSetBusy(false);
    road.entered = false;
    roadStopButtonWatch();
    road.closeModals();
}

function roadEnter() {
    roadBindStageTap();
    if (road.stateLoaded && road.available) {
        roadEnterReady();
        // Если у игрока уже идёт или запускается раунд — не перезатираем его фоновым запросом.
        if (!road.round || road.round.status !== 'active') {
            roadLoadState(false, { preserveActiveRound: true }).then(() => {
                if (roadScreenActive() && !road.available) roadDenyAccess();
            });
        }
        return;
    }
    roadShowGate(road.stateLoaded ? roadSoonText() : 'Проверяем доступ…', false);
    roadLoadState().then(data => {
        if (!roadScreenActive()) return;
        if (road.available) {
            roadEnterReady();
        } else if (!data) {
            roadShowGate('Не удалось загрузить игру: сервер не ответил.', true);
        } else {
            roadDenyAccess();
        }
    });
}

// Доступ подтверждён: строим поле, сразу запускаем машины, включаем панели.
function roadEnterReady() {
    roadHideGate();
    const first = !road.entered;
    road.entered = true;
    roadBuildField();
    if (first) {
        if (road.round && road.round.status === 'active') {
            roadResumeRound();
        } else {
            roadShowBetPanel();
            roadRenderField();
        }
    }
    roadStartButtonWatch();
    roadWatchStage();
    roadHeroRestore();
    roadLayout();
    roadStartTraffic();
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { if (roadScreenActive()) roadLayout(); });
    }
    roadPreload().then(() => {
        if (!roadScreenActive()) return;
        roadLayout();
        if (!road.raf) roadStartTraffic();
    });
}

// Сервер сказал, что игра этому игроку закрыта: уводим его из экрана целиком.
function roadDenyAccess() {
    roadExit();
    closeGame();
    tg.showAlert(roadSoonText());
}

// Тап по дороге = шаг. Игрок целится в люк, а не ищет мелкую кнопку внизу.
function roadBindStageTap() {
    const stage = document.getElementById('road-stage');
    if (!stage || road.stageTapBound || !stage.addEventListener) return;
    road.stageTapBound = true;
    stage.addEventListener('click', roadStageTap);
}

function roadStageTap(event) {
    if (road.auto.running) return;
    if (!road.round || road.round.status !== 'active') return;
    const target = event && event.target;
    if (target && target.closest && target.closest('button, .road-tools, .road-badge, .road-modal')) {
        return;   // свои кнопки не перехватываем
    }
    if (event && event.cancelable) event.preventDefault();
    roadStep();
}

// -------------------------------------------------------- конфиг с сервера --
function roadBumpSeq() {
    road.stateSeq = (road.stateSeq || 0) + 1;
    return road.stateSeq;
}

function roadLoadState(force) {
    const opts = arguments[1] || null;
    if (road.loadPromise && !force) return road.loadPromise;
    const reqSeq = roadBumpSeq();
    const preserveActive = Boolean(opts && opts.preserveActiveRound);
    road.loadPromise = roadRequest('/api/road_state', {})
        .then(data => { roadApplyState(data, reqSeq, preserveActive); return data; })
        .catch(e => {
            roadLastError(e && e.message ? e.message : 'Не удалось загрузить игру');
            roadToast(e && e.message ? e.message : 'Не удалось загрузить игру');
            return null;
        })
        .then(data => { road.loadPromise = null; return data; });
    return road.loadPromise;
}

function roadApplyState(data, reqSeq, preserveActive) {
    if (!data || data.ok === false) return;
    road.stateLoaded = true;
    road.available = data.available !== false;
    road.adminOnly = Boolean(data.admin_only);
    road.isAdmin = Boolean(data.is_admin);
    roadApplyCardState();
    road.maxSteps = roadNumber(data.max_steps) || 20;
    road.minBet = roadNumber(data.min_bet) || 1;
    road.maxBet = roadNumber(data.max_bet) || 10000;
    if (Array.isArray(data.difficulties) && data.difficulties.length) {
        road.config = data.difficulties;
        if (!road.config.some(item => item.id === road.difficulty)) {
            road.difficulty = road.config[0].id;
        }
    }
    // Если пока шёл фоновый /api/road_state игрок уже начал раунд или шагнул,
    // старый ответ НИКОГДА не должен сбрасывать активный раунд в null!
    const isStale = (typeof reqSeq === 'number') && reqSeq !== road.stateSeq;
    const hasLocalActive = Boolean(road.round && road.round.status === 'active');
    const protectRound = isStale || road.busy || road.stepInFlight || road.auto.running
        || (preserveActive && hasLocalActive && !data.round);

    const hasServerBal = data && data.balance !== undefined && data.balance !== null;
    if (!protectRound) {
        if (hasServerBal) { road.balance = roadNumber(data.balance); road.balanceLoaded = true; }
        road.round = data.round || null;
    } else if (!hasLocalActive && !road.busy && !road.stepInFlight && data.round && data.round.status === 'active') {
        if (hasServerBal) { road.balance = roadNumber(data.balance); road.balanceLoaded = true; }
        road.round = data.round;
    }
    roadBuildDifficulty();
    if (hasServerBal || road.balanceLoaded) roadRenderBalance();
    roadRenderDebug();
    roadRulesTable(data);
    roadRenderBuild();
    if (!road.entered || !roadScreenActive()) return;   // экран закрыт/за заставкой
    if (protectRound) return;
    if (road.round && road.round.status === 'active') {
        roadResumeRound();
    } else {
        roadShowBetPanel();
        roadRenderField();
    }
}

// Админ ли текущий игрок (по профилю). Нужен, чтобы карточка игры не зависела
// от единственного запроса /api/road_state.
function roadIsAdminKnown() {
    try {
        if (typeof isAdmin === 'boolean') return isAdmin;
        if (typeof isAdmin !== 'undefined') return Boolean(isAdmin);
    } catch (e) { /* ещё не инициализировано */ }
    return false;
}

function roadApplyCardState() {
    // Задача 140: «Перейди дорогу» видна и доступна всем игрокам (available=true по умолчанию).
    // Прячем только если сервер явно закрыл доступ (available === false).
    const card = document.getElementById('game-card-road');
    const showForAdmin = !road.stateLoaded && roadIsAdminKnown();
    if (card) card.hidden = !(road.available || showForAdmin);
    const badge = document.getElementById('road-soon-badge');
    if (badge) badge.hidden = true;
    const thumb = document.querySelector('#game-card-road .game-thumb');
    if (thumb) thumb.classList.remove('game-card-soon');
    const sub = document.getElementById('road-card-sub');
    if (sub) sub.textContent = 'Дойди и забери куш';
}

function roadRenderBalance() {
    const formatted = formatCoins(road.balance);
    const el = document.getElementById('road-balance');
    if (el) el.textContent = formatted;
    if (!road.balanceLoaded || !roadScreenActive()) return;
    document.querySelectorAll('.game-balance-val').forEach(node => { node.textContent = formatted; });
    const topBal = document.getElementById('user-balance');
    if (topBal) topBal.textContent = formatted;
}

// ------------------------------------------------------------- поле --------
function roadBuildField() {
    const world = document.getElementById('road-world');
    if (!world) return;
    // Задача 131: длина таблицы приходит с сервера. Если она изменилась между
    // входами (или поле собрали до ответа /api/road_state), поле пересобираем —
    // иначе на экране остаются «лишние» полосы с чужими множителями.
    // Полос ровно столько, сколько шагов в таблице выбранной сложности
    // (Хардкор — 10, Лёгкая — 12): лишние полосы с «пустыми» множителями
    // заказчик и видел на скриншоте.
    const wanted = roadStepsFor();
    const built = world.querySelectorAll('.road-lane').length;
    if (road.mounted && built === wanted) return;
    if (built && built !== wanted) {
        world.querySelectorAll('.road-lane').forEach(el => el.remove());
        road.mounted = false;
    }
    if (road.mounted) return;
    road.maxSteps = Math.max(road.maxSteps, wanted);
    road.renderedStamp = '';   // поле собрали заново — полосы пустые
    const traffic = document.getElementById('road-traffic');
    const hero = document.getElementById('road-hero');
    for (let i = 1; i <= wanted; i += 1) {
        const lane = document.createElement('div');
        lane.className = 'road-lane';
        lane.dataset.lane = String(i);
        lane.innerHTML = `
            <div class="rd-coin"><img src="coin.png" alt=""></div>
            <div class="rd-sum">0</div>
            <div class="rd-hatch"></div>
            <div class="rd-mult">×1,00</div>
            <div class="rd-barrier"></div>`;
        world.insertBefore(lane, traffic);
    }
    if (hero && traffic) world.appendChild(hero);   // герой поверх трафика
    road.mounted = true;
}

// Задача 131: загрузка картинок не может «подвесить» игру.
// Раньше здесь стоял Promise.all, а hero.webp при ошибке оставался битой
// картинкой. Теперь: allSettled (одна неудача не блокирует остальные), прогресс
// виден в админском индикаторе, а герой при ошибке заменяется заглушкой —
// игра стартует в любом случае.
function roadHeroFallback(reason) {
    const img = document.getElementById('road-hero-img');
    const body = document.getElementById('road-hero-body');
    if (body) body.classList.add('is-missing');
    if (img) {
        // Пустой src не оставляет «битую картинку» на экране.
        img.removeAttribute('src');
        img.hidden = true;
    }
    roadLastError('картинка героя не загрузилась' + (reason ? ' (' + reason + ')' : ''));
}

function roadHeroRestore() {
    const img = document.getElementById('road-hero-img');
    const body = document.getElementById('road-hero-body');
    if (body) body.classList.remove('is-missing');
    if (img) {
        img.hidden = false;
        if (!img.getAttribute('src')) img.setAttribute('src', ROAD_IMG.hero);
    }
}

function roadPreload() {
    if (road.assetsPromise) return road.assetsPromise;
    const urls = [ROAD_IMG.hero].concat(ROAD_IMG.cars);
    road.assets = { total: urls.length, done: 0, failed: [] };
    roadRenderDebug();
    const jobs = urls.map(url => new Promise(resolve => {
        if (road.images[url]) {
            road.assets.done += 1;
            return resolve({ url, ok: true });
        }
        const img = new Image();
        let settled = false;
        let timer = 0;
        const finish = ok => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (ok) road.images[url] = img;
            else road.assets.failed.push(url);
            road.assets.done += 1;
            roadRenderDebug();
            resolve({ url, ok });
        };
        img.onload = () => finish(true);
        img.onerror = () => finish(false);
        // Страховка от «зависшей» загрузки: WebView иногда не присылает ни
        // onload, ни onerror. Через 6 секунд считаем картинку не пришедшей.
        timer = setTimeout(() => finish(false), 6000);
        img.src = url;
    }));
    road.assetsPromise = Promise.allSettled(jobs).then(results => {
        const failedHero = results.some(r => r && r.value && r.value.url === ROAD_IMG.hero && r.value.ok === false);
        if (failedHero) roadHeroFallback('404/ошибка');
        return results;
    });
    return road.assetsPromise;
}

function roadLayout() {
    const stage = document.getElementById('road-stage');
    const world = document.getElementById('road-world');
    const traffic = document.getElementById('road-traffic');
    if (!stage || !world) return;
    const W = stage.clientWidth || 380;
    const H = stage.clientHeight || 420;
    road.stageW = W;
    road.stageH = H;
    road.laneW = Math.max(72, Math.round(W * 0.26));
    road.sideW = Math.max(76, Math.round(W * 0.28));
    const carW = Math.round(road.laneW * 0.66);
    const carH = Math.round(Math.min(road.laneW * 1.38, carW * 1.9));
    const heroSize = Math.max(54, Math.min(88, Math.round(W * 0.18)));
    const totalW = road.sideW + Math.max(1, roadStepsFor()) * road.laneW;
    stage.style.setProperty('--lane', road.laneW + 'px');
    stage.style.setProperty('--side', road.sideW + 'px');
    stage.style.setProperty('--car-w', carW + 'px');
    stage.style.setProperty('--car-h', carH + 'px');
    stage.style.setProperty('--hero-size', heroSize + 'px');
    stage.style.setProperty('--hatch-y', (ROAD_HATCH_FRACTION * 100) + '%');
    // Задача 140: на iOS WebKit (Telegram iPhone) abspos flex-контейнер без явной
    // ширины схлопывался до 78 px, из-за чего #road-traffic обрезал все машины.
    world.style.width = totalW + 'px';
    if (traffic) {
        traffic.style.width = totalW + 'px';
        traffic.style.height = H + 'px';
    }
    road.heroY = Math.round(H * ROAD_HATCH_FRACTION);
    roadPlaceHero(road.heroLane, false);
    roadCamera(road.heroLane, false);
    if (road.traffic && road.traffic.length) {
        road.traffic.forEach(car => {
            car.x = roadLaneX(car.lane) - carW / 2;
        });
    }
    roadRenderField();
}

// Высота линии люков в пикселях (для машин и эффектов; сам герой — в CSS).
function roadHatchY() {
    const H = road.stageH || 420;
    return Math.round(H * ROAD_HATCH_FRACTION);
}

function roadLaneX(lane) {
    // Центр полосы в координатах мира. lane 0 — тротуар.
    if (lane <= 0) return road.sideW / 2;
    return road.sideW + (lane - 0.5) * road.laneW;
}

function roadPlaceHero(lane, animate) {
    const hero = document.getElementById('road-hero');
    if (!hero) return;
    road.heroLane = Math.max(0, lane);
    const x = roadLaneX(road.heroLane);
    road.heroX = x;
    hero.style.transition = animate ? 'transform 0.22s cubic-bezier(0.22, 0.9, 0.3, 1)' : 'none';
    hero.style.transform = `translate3d(${x}px, 0, 0)`;
}

function roadCamera(lane, animate) {
    const world = document.getElementById('road-world');
    if (!world) return;
    const shift = lane <= 0 ? 0 : road.sideW + (lane - 1) * road.laneW;
    world.style.transition = animate ? 'transform 0.26s cubic-bezier(0.22, 0.9, 0.24, 1)' : 'none';
    world.style.transform = `translate3d(${-shift}px, 0, 0)`;
}

function roadDifficultyConfig(id) {
    return road.config.find(item => item.id === id) || road.config[0] || null;
}

// Задача 131: у сложностей разная длина таблицы (Хардкор — 10 полос,
// Лёгкая — 12). Клиент берёт лимит из конфига сервера, а не из общего числа.
function roadStepsFor(id) {
    const cfg = roadDifficultyConfig(id || road.difficulty);
    const steps = roadNumber(cfg && cfg.steps);
    return steps > 0 ? steps : road.maxSteps;
}

function roadMultiplierAt(lane) {
    const cfg = roadDifficultyConfig(road.difficulty);
    if (!cfg || !Array.isArray(cfg.multipliers)) return 1;
    const value = cfg.multipliers[Math.max(0, Math.min(lane - 1, cfg.multipliers.length - 1))];
    return Number(value) || 1;
}

const ROAD_DANGER_FALLBACK = {
    easy: [],
    medium: [10, 11, 12],
    heavy: [5, 6, 7, 8, 9, 10],
    hardcore: [5, 6, 7, 8, 9, 10],
};

function roadIsDangerLane(lane) {
    const cfg = roadDifficultyConfig(road.difficulty);
    const list = (cfg && Array.isArray(cfg.danger_steps))
        ? cfg.danger_steps
        : (ROAD_DANGER_FALLBACK[road.difficulty] || []);
    return list.includes(Number(lane));
}

function roadRenderField(force) {
    const bet = roadNumber(road.bet) || 0;
    const step = road.round && road.round.status === 'active' ? roadNumber(road.round.step) : 0;
    const dead = road.round && road.round.status === 'lost' ? roadNumber(road.round.step) : 0;
    // Задача 123: на каждом шаге перерисовываем полосы, но если ничего не
    // изменилось (частые вызовы из resize/камеры) — не трогаем DOM вообще.
    const stamp = [bet, step, dead, road.difficulty].join('|');
    if (!force && stamp === road.renderedStamp) return;
    road.renderedStamp = stamp;
    const lanes = document.querySelectorAll('#road-world .road-lane');
    lanes.forEach(laneEl => {
        const index = roadNumber(laneEl.dataset.lane);
        const multEl = laneEl.querySelector('.rd-mult');
        const sumEl = laneEl.querySelector('.rd-sum');
        const mult = roadMultiplierAt(index);
        if (multEl) multEl.textContent = roadFmtMult(mult);
        if (sumEl) sumEl.textContent = formatCoins(Math.floor(bet * mult));
        laneEl.classList.toggle('is-done', index <= step);
        laneEl.classList.toggle('is-current', index === step && !dead);
        laneEl.classList.toggle('is-dead', index === dead && dead > 0);
        laneEl.classList.toggle('is-danger', roadIsDangerLane(index));
        // Задача 129: подсвечиваем РОВНО следующую полосу — по её монете и по
        // ней самой тап делает шаг.
        laneEl.classList.toggle('is-next',
            !dead && road.round && road.round.status === 'active'
            && index === step + 1 && step < roadStepsFor());
    });
}

function roadBuildDifficulty() {
    const box = document.getElementById('road-diff');
    if (!box) return;
    box.innerHTML = '';
    (road.config || []).forEach(cfg => {
        const btn = document.createElement('button');
        btn.textContent = cfg.title;
        btn.dataset.diff = cfg.id;
        btn.classList.toggle('active', cfg.id === road.difficulty);
        btn.addEventListener('click', () => roadPickDifficulty(cfg.id));
        box.appendChild(btn);
    });
    const slider = document.getElementById('road-auto-steps');
    if (slider) {
        slider.max = String(Math.min(road.maxSteps, 20));
        if (roadNumber(slider.value) > roadNumber(slider.max)) slider.value = slider.max;
        road.auto.steps = Math.min(road.auto.steps, roadNumber(slider.value));
    }
}

function roadPickDifficulty(id) {
    if (roadIsBusy() || (road.round && road.round.status === 'active')) return;
    road.difficulty = id;
    // У сложностей разная длина таблицы — поле подстраивается под неё.
    roadBuildField();
    roadRenderField(true);
    document.querySelectorAll('#road-diff button').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.diff === id);
    });
    // Таблица приходит с сервера: просто перерисовываем суммы и множители.
    const cfg = roadDifficultyConfig(id);
    if (cfg && Array.isArray(cfg.multipliers)) roadRenderField();
    try { localStorage.setItem('road_difficulty', id); } catch (e) {}
}

// --------------------------------------------------------- трафик ----------
let roadVisBound = false;

function roadStartTraffic() {
    if (road.raf) cancelAnimationFrame(road.raf);
    road.lastTs = 0;
    road.spawnAcc = 0;
    if (!roadVisBound && typeof document !== 'undefined' && document.addEventListener) {
        roadVisBound = true;
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && roadScreenActive() && !road.raf) {
                roadStartTraffic();
            }
        });
    }
    // Сразу выпускаем 2 машины на видимые полосы, чтобы дорога «ожила» мгновенно.
    if (road.traffic.length === 0) {
        const firstVis = Math.max(1, road.heroLane + 1);
        const maxL = Math.max(1, roadStepsFor());
        roadSpawnCar(Math.min(maxL, firstVis), undefined, -30);
        if (firstVis + 1 <= maxL) {
            roadSpawnCar(firstVis + 1, undefined, -170);
        }
    }
    const step = ts => {
        if (!roadScreenActive()) {
            road.raf = 0;
            return;
        }
        road.raf = requestAnimationFrame(step);
        if (!road.lastTs) road.lastTs = ts;
        const dt = Math.min(50, Math.max(0, ts - road.lastTs));
        road.lastTs = ts;
        roadTrafficTick(dt);
    };
    road.raf = requestAnimationFrame(step);
}

function roadClearTraffic() {
    road.traffic.forEach(car => { if (car.el && car.el.parentNode) car.el.parentNode.removeChild(car.el); });
    road.traffic = [];
}

function roadClearPassedCars(maxPassedLane) {
    const limit = Math.max(0, Number(maxPassedLane) || 0);
    if (limit <= 0) return;
    for (let i = road.traffic.length - 1; i >= 0; i -= 1) {
        const car = road.traffic[i];
        if (!car.crash && car.lane <= limit) {
            if (car.el && car.el.parentNode) car.el.parentNode.removeChild(car.el);
            road.traffic.splice(i, 1);
        }
    }
}

const ROAD_CAR_COLORS = ['#ef4444', '#3b82f6', '#94a3b8', '#f59e0b'];
function roadCarFallbackSvg(color) {
    return `<svg class="road-car-svg" viewBox="0 0 60 110" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`
        + `<rect x="8" y="6" width="44" height="98" rx="14" fill="${color}" stroke="#0f172a" stroke-width="3"/>`
        + `<rect x="14" y="24" width="32" height="22" rx="6" fill="#0f172a" opacity="0.82"/>`
        + `<rect x="16" y="54" width="28" height="28" rx="6" fill="#ffffff" opacity="0.16"/>`
        + `<rect x="14" y="84" width="32" height="10" rx="4" fill="#0f172a" opacity="0.72"/>`
        + `<rect x="12" y="96" width="11" height="5" rx="2" fill="#fef08a"/>`
        + `<rect x="37" y="96" width="11" height="5" rx="2" fill="#fef08a"/>`
        + `</svg>`;
}

function roadSpawnCar(lane, customSpeed, startY, isCrash) {
    const box = document.getElementById('road-traffic');
    if (!box) return null;
    if (!isCrash && lane <= road.heroLane) return null;
    const laneW = road.laneW || 96;
    const idx = Math.floor(Math.random() * ROAD_IMG.cars.length);
    const el = document.createElement('div');
    el.className = 'road-car';
    const img = document.createElement('img');
    img.src = ROAD_IMG.cars[idx];
    img.alt = '';
    img.draggable = false;
    img.onerror = () => {
        if (el.parentNode) el.innerHTML = roadCarFallbackSvg(ROAD_CAR_COLORS[idx % ROAD_CAR_COLORS.length]);
    };
    el.appendChild(img);
    box.appendChild(el);
    const carW = laneW * 0.66;
    const x = roadLaneX(lane) - carW / 2;
    const danger = roadIsDangerLane(lane);
    const speed = customSpeed || (danger ? (470 + Math.random() * 240) : (210 + Math.random() * 190));
    const y = (startY !== undefined) ? startY : (-145 - Math.random() * 60);
    const car = { el, lane, x, y, speed, crash: Boolean(isCrash) };
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    road.traffic.push(car);
    return car;
}

function roadTrafficTick(dt) {
    // Без чтения stage.clientHeight на каждом кадре (убирает лаги/reflow на телефонах).
    const H = (road.stageH || 460) + 50;
    const passedLane = road.heroLane || 0;
    for (let i = road.traffic.length - 1; i >= 0; i -= 1) {
        const car = road.traffic[i];
        // На пройденных игроком полосах машины НЕ ездят (там уже стоит барьер).
        if (!car.crash && car.lane <= passedLane) {
            if (car.el && car.el.parentNode) car.el.parentNode.removeChild(car.el);
            road.traffic.splice(i, 1);
            continue;
        }
        car.y += car.speed * dt / 1000;
        if (car.y > H) {
            if (car.el && car.el.parentNode) car.el.parentNode.removeChild(car.el);
            road.traffic.splice(i, 1);
        } else {
            car.el.style.transform = `translate3d(${car.x}px, ${car.y}px, 0)`;
        }
    }
    // Спавним машины ТОЛЬКО на видимых впереди полосах (на телефоне видно 3–4 полосы),
    // строго правее текущего шага героя (firstVis = heroLane + 1).
    road.spawnAcc = (road.spawnAcc || 0) + dt;
    const maxL = Math.max(1, roadStepsFor());
    const firstVis = Math.max(1, passedLane + 1);
    const lastVis = Math.min(maxL, firstVis + 3);
    let aheadCount = 0;
    let hasDangerAhead = false;
    for (let l = firstVis; l <= lastVis; l += 1) {
        if (roadIsDangerLane(l)) hasDangerAhead = true;
    }
    for (let i = 0; i < road.traffic.length; i += 1) {
        const l = road.traffic[i].lane;
        if (l >= firstVis && l <= lastVis) aheadCount += 1;
    }
    const maxAhead = hasDangerAhead ? 4 : 3;
    const spawnGap = hasDangerAhead ? 260 : 380;
    if (aheadCount < maxAhead && road.traffic.length < 7 && road.spawnAcc >= spawnGap) {
        road.spawnAcc = 0;
        const candidates = [];
        const dangerCandidates = [];
        for (let l = firstVis; l <= lastVis; l += 1) {
            const busyTop = road.traffic.some(c => c.lane === l && c.y < 140);
            if (!busyTop) {
                candidates.push(l);
                if (roadIsDangerLane(l)) dangerCandidates.push(l);
            }
        }
        const pool = (dangerCandidates.length && Math.random() < 0.65) ? dangerCandidates : candidates;
        if (pool.length) {
            const pick = pool[Math.floor(Math.random() * pool.length)];
            roadSpawnCar(pick, undefined, undefined, false);
        }
    }
}

function roadPassLane(lane) {
    // Быстрый пролёт машины на целевой полосе без искусственной заморозки шага.
    const car = roadSpawnCar(lane, 540, -140);
    return car ? roadSleep(60) : Promise.resolve();
}

// ------------------------------------------------------------ панели -------
function roadShowBetPanel() {
    const bet = document.getElementById('road-panel-bet');
    const roundPanel = document.getElementById('road-panel-round');
    const autoPanel = document.getElementById('road-panel-auto');
    if (bet) bet.hidden = false;
    if (roundPanel) roundPanel.hidden = true;
    if (autoPanel) autoPanel.hidden = true;
    roadSetAutoSwitch(road.auto.on);   // панель АВТО всегда в актуальном виде
    roadSetStartLabel();
    roadUpdateButtons();
}

function roadShowRoundPanel() {
    const bet = document.getElementById('road-panel-bet');
    const roundPanel = document.getElementById('road-panel-round');
    const autoPanel = document.getElementById('road-panel-auto');
    if (bet) bet.hidden = true;
    if (roundPanel) roundPanel.hidden = false;
    if (autoPanel) autoPanel.hidden = true;
    roadUpdateButtons();
}

function roadShowActivePanel() {
    // В авто-режиме нижняя панель — это «Остановить авто» и «раунд N из M»,
    // поэтому кнопки «Забрать/Шаг» ей не подменяют.
    if (road.auto.running) { roadShowAutoPanel(); return; }
    // Задача 129: панель раунда без раунда — это мёртвые «Шаг»/«Забрать 0»
    // (ровно то, что заказчик видел на скриншоте). Живого раунда нет —
    // показываем ставку, а не пустые кнопки.
    if (!road.round || road.round.status !== 'active') {
        roadShowBetPanel();
        return;
    }
    roadShowRoundPanel();
}

function roadShowAutoPanel() {
    const bet = document.getElementById('road-panel-bet');
    const roundPanel = document.getElementById('road-panel-round');
    const autoPanel = document.getElementById('road-panel-auto');
    if (bet) bet.hidden = true;
    if (roundPanel) roundPanel.hidden = true;
    if (autoPanel) autoPanel.hidden = false;
}

function roadSetStartLabel() {
    const btn = document.getElementById('road-start');
    if (!btn) return;
    btn.textContent = road.auto.on ? 'Начать авто' : 'Начать игру';
}

function roadUpdateButtons() {
    const stepBtn = document.getElementById('road-step');
    const cashBtn = document.getElementById('road-cashout');
    const busy = roadIsBusy();
    const active = road.round && road.round.status === 'active';
    const step = active ? roadNumber(road.round.step) : 0;
    if (stepBtn) {
        // На время запроса/анимации кнопку НЕ выключаем: иначе тап просто
        // пропадает (disabled не получает кликов) и игрок думает, что «не
        // шагает». Нажатие во время анимации встаёт в очередь.
        stepBtn.disabled = !road.available || !active || step >= roadStepsFor();
        stepBtn.classList.toggle('is-waiting', busy && active);
        stepBtn.textContent = busy && active ? '…' : '→ Шаг';
    }
    if (cashBtn) {
        cashBtn.disabled = !road.available || !active || busy || step <= 0;
        const amount = active && step > 0 ? roadNumber(road.round.cashout) : 0;
        cashBtn.textContent = 'Забрать ' + formatCoins(amount);
    }
    const startBtn = document.getElementById('road-start');
    if (startBtn) startBtn.disabled = busy || !road.available;
    roadRenderDebug();
}

// Задача 131: страховка от «серая кнопка навсегда». Любая ветка кода, которая
// забыла снять busy или выключила кнопку и не вернула её, лечится этим сторожем:
// раз в секунду, пока экран игры открыт, состояние кнопок пересобирается из
// фактического state. Стоит один вызов в секунду — на телефоне незаметно.
function roadStartButtonWatch() {
    if (road.buttonTimer) return;
    road.buttonTimer = setInterval(() => {
        if (!roadScreenActive()) { roadStopButtonWatch(); return; }
        if (document.visibilityState === 'hidden') return;
        try { roadUpdateButtons(); } catch (e) { /* вёрстка ещё не готова */ }
    }, 1000);
}

function roadStopButtonWatch() {
    if (!road.buttonTimer) return;
    clearInterval(road.buttonTimer);
    road.buttonTimer = 0;
}

function roadBadge(text, lose) {
    const el = document.getElementById('road-badge');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('lose', Boolean(lose));
    el.classList.add('show');
    const id = setTimeout(() => el.classList.remove('show'), 2000);
    road.timers.push(id);
}

// Ошибку игрок должен увидеть: короткий тост в 2 секунды он пропускает и
// думает, что «кнопка не работает». Для отказов — отдельное сообщение на 4 с.
function roadAlert(text) {
    const el = document.getElementById('road-badge');
    if (!el) {
        if (tg && tg.showAlert) tg.showAlert(text);
        return;
    }
    el.classList.remove('show');
    el.classList.add('lose');
    el.textContent = text;
    el.classList.add('show');
    const id = setTimeout(() => el.classList.remove('show'), 4000);
    road.timers.push(id);
}

function roadBlockedByAccess(e) {
    // 403 = игра закрыта этому игроку (гейт ROAD_ADMIN_ONLY / рубильник).
    if (e && e.status === 403) {
        roadAlert(e && e.message ? e.message : roadSoonText());
        return true;
    }
    return false;
}

function roadToast(text) {
    const el = document.getElementById('road-badge');
    if (el) {
        el.classList.remove('lose');
        el.textContent = text;
        el.classList.add('show');
        const id = setTimeout(() => el.classList.remove('show'), 2200);
        road.timers.push(id);
    } else if (tg && tg.showAlert) {
        tg.showAlert(text);
    }
}

// ------------------------------------------------------------ ставка -------
function roadBetChanged() {
    const input = document.getElementById('road-bet');
    if (!input) return;
    road.bet = Math.max(0, roadNumber(input.value));
    try { localStorage.setItem('road_bet', String(road.bet)); } catch (e) {}
    roadRenderField();
}

function roadSetBet(value) {
    const input = document.getElementById('road-bet');
    const clamped = Math.max(0, Math.min(road.maxBet, Math.round(value)));
    road.bet = clamped;
    if (input) input.value = String(clamped);
    try { localStorage.setItem('road_bet', String(clamped)); } catch (e) {}
    roadRenderField();
}

function roadAvailableBalance() {
    const rb = Number(road.balance);
    if (Number.isFinite(rb) && rb > 0) return Math.floor(rb);
    if (balanceKnown) return Math.max(0, Math.floor(Number(balance) || 0));
    return Math.max(0, Math.floor(rb || 0));
}
function roadBetHalf() { roadSetBet(Math.floor(road.bet / 2)); }
function roadBetDouble() {
    const limit = Math.min(road.maxBet, roadAvailableBalance());
    roadSetBet(Math.min(road.bet * 2, limit));
}
function roadBetMax() {
    const limit = Math.min(road.maxBet, roadAvailableBalance());
    roadSetBet(limit);
}

function roadReadBet() {
    const input = document.getElementById('road-bet');
    const value = Math.round(roadNumber(input ? input.value : road.bet));
    return value;
}

// ------------------------------------------------------------- старт -------
async function roadStartButton() {
    if (roadIsBusy()) return;
    if (!road.available) { roadAlert(roadSoonText()); return; }
    try {
        if (road.auto.on) return await roadRunAuto();
        return await roadStartRound(false);
    } catch (e) {
        // Любая неожиданная ошибка не должна оставлять кнопки выключенными.
        roadSetBusy(false);
        roadUpdateButtons();
        roadAlert(e && e.message ? e.message : 'Не получилось начать раунд');
        return false;
    }
}

async function roadStartRound(silent) {
    const bet = roadReadBet();
    if (bet < road.minBet) {
        if (!silent) tg.showAlert(`Минимальная ставка ${road.minBet}`);
        return false;
    }
    if (bet > road.maxBet) {
        if (!silent) tg.showAlert(`Максимальная ставка ${formatCoins(road.maxBet)}`);
        return false;
    }
    if (bet > road.balance) {
        if (!silent) tg.showAlert('Недостаточно коинов');
        return false;
    }
    roadBumpSeq();
    roadSetBusy(true);
    roadUpdateButtons();
    let data;
    try {
        data = await roadRequest('/api/road_start', {
            amount: bet,
            difficulty: road.difficulty,
            action_id: roadActionId(),
        });
    } catch (e) {
        roadSetBusy(false);
        roadUpdateButtons();
        if (roadBlockedByAccess(e)) {
            roadExit();
            closeGame();
            return false;
        }
        if (!silent) roadAlert(e && e.message ? e.message : 'Не удалось начать раунд');
        return false;
    }
    if (data && data.code === 'ACTIVE_ROUND') {
        road.balance = roadNumber(data.balance);
        roadRenderBalance();
        roadSetBusy(false);
        if (data.round && data.round.id) {
            road.round = data.round;
            roadResumeRound();
        } else {
            road.round = null;
            roadShowBetPanel();
            roadAlert((data && data.detail) || 'Не удалось восстановить прошлый раунд');
        }
        return false;
    }
    road.balance = roadNumber(data.balance);
    road.round = data.round || null;
    roadRenderBalance();
    if (!road.round || !road.round.id) {
        // eslint-disable-next-line no-console
        console.warn('[road] старт без раунда в ответе', data);
        roadSetBusy(false);
        roadShowBetPanel();
        roadRenderField();
        roadLastError('Старт без раунда: сервер не прочитал раунд (RLS / service key / миграция)');
        roadAlert('Раунд не открылся на сервере — обновляю…');
        setTimeout(() => { roadSyncRound(); }, 60);
        return false;
    }
    try {
        roadHeroReset();
        if (road.auto.running) roadShowAutoPanel();
        else roadShowRoundPanel();
        roadRenderField();
        roadCamera(0, false);
        roadPlaceHero(0, false);
        const first = data.first_step;
        if (first) {
            await roadAnimateStep(first, 0, true);
        } else {
            roadPlaceHero(0, false);
            roadRenderField();
        }
        roadShowActivePanel();
    } catch (e) {
        // Визуал упал — раунд всё равно уже начат на сервере, не теряем его.
        if (!silent) roadAlert('Шаг не отрисовался — нажмите «Шаг» ещё раз');
    } finally {
        roadSetBusy(false);
        roadUpdateButtons();
        roadFlushQueuedStep();
    }
    return true;
}

function roadHeroReset() {
    const hero = document.getElementById('road-hero');
    if (hero) hero.classList.remove('is-hit', 'is-squashed', 'is-win', 'is-jump');
    road.heroLane = 0;
    roadPlaceHero(0, false);
    roadCamera(0, false);
}

function roadResumeRound() {
    // Игрок вернулся посреди раунда: показываем ровно то, что в базе.
    const step = roadNumber(road.round && road.round.step);
    roadShowRoundPanel();
    roadPlaceHero(step, false);
    roadCamera(step, false);
    roadRenderField();
    roadUpdateButtons();
}

// -------------------------------------------------------------- шаг --------
function roadFlushQueuedStep() {
    if (!road.queuedStep) return;
    if (roadIsBusy() || road.stepInFlight) {
        setTimeout(roadFlushQueuedStep, 150);
        return;
    }
    road.queuedStep = false;
    if (road.auto.running) return;
    if (!road.round || road.round.status !== 'active') return;
    if (roadNumber(road.round.step) >= roadStepsFor()) return;
    roadStep();
}

async function roadSyncRound() {
    if (road.syncing) return false;
    road.syncing = true;
    roadToast('Обновляю раунд…');
    try {
        await roadLoadState();
    } catch (e) { /* состояние уже показало тост */ }
    road.syncing = false;
    if (road.round && road.round.status === 'active') {
        roadResumeRound();
        roadFlushQueuedStep();
        return true;
    }
    roadShowBetPanel();
    return false;
}

async function roadStep() {
    if (!road.available) { roadAlert(roadSoonText()); return false; }
    if (!road.round || road.round.status !== 'active') {
        road.queuedStep = false;
        roadSyncRound();
        return false;
    }
    if (roadNumber(road.round.step) >= roadStepsFor()) {
        // Финальная полоса уже пройдена — сразу завершаем и зачисляем выигрыш.
        return await roadCashout(false);
    }
    if (roadIsBusy()) {
        const now = Date.now();
        // Быстрая очередь следующего шага (110 мс анти-дабл-тап) — никаких «проглоченных» нажатий.
        if (now - (road.stepTapAt || 0) > 110) road.queuedStep = true;
        road.stepTapAt = now;
        roadUpdateButtons();
        return false;
    }
    road.stepTapAt = Date.now();
    try {
        return await roadDoStep(false);
    } catch (e) {
        roadSetBusy(false);
        roadUpdateButtons();
        roadAlert(e && e.message ? e.message : 'Шаг не прошёл — попробуйте ещё раз');
        return false;
    }
}

async function roadDoStep(silent, retried) {
    roadBumpSeq();
    road.stepInFlight = true;
    roadSetBusy(true);
    roadUpdateButtons();
    roadHaptic('light');
    const watchdog = setTimeout(() => {
        if (!road.busy) return;
        road.stepInFlight = false;
        roadSetBusy(false);
        roadUpdateButtons();
        roadToast('Сервер не ответил — нажмите «Шаг» ещё раз');
    }, 9000);
    let data;
    try {
        data = await roadRequest('/api/road_step', {
            round_id: road.round.id,
            action_id: roadActionId(),
        });
    } catch (e) {
        clearTimeout(watchdog);
        road.stepInFlight = false;
        roadSetBusy(false);
        roadUpdateButtons();
        if (e && e.status === 429 && !retried) {
            await roadSleep(100);
            return roadDoStep(silent, true);
        }
        if (roadBlockedByAccess(e)) {
            roadExit();
            closeGame();
            return false;
        }
        if (e && e.status === 429) {
            if (!silent) roadAlert('Секунду, сервер не успевает — нажмите ещё раз');
            return false;
        }
        if (!silent) roadAlert(e && e.message ? e.message : 'Сеть подвела — попробуйте ещё раз');
        return false;
    }
    if (data && data.code === 'ROUND_CLOSED') {
        clearTimeout(watchdog);
        road.stepInFlight = false;
        road.round = data.round;
        if (data.balance !== null && data.balance !== undefined) {
            road.balance = roadNumber(data.balance);
            roadRenderBalance();
        }
        roadShowBetPanel();
        roadRenderField();
        roadSetBusy(false);
        roadUpdateButtons();
        return false;
    }
    const from = roadNumber(road.round.step);
    road.round = data.round || road.round;
    if (data.balance !== null && data.balance !== undefined) {
        road.balance = roadNumber(data.balance);
        roadRenderBalance();
    }
    // При проигрыше (safe === false / status === 'lost') SQL сохраняет прошлый
    // step, а номер полосы ДТП приходит в data.step — это НЕ ошибка, нужно
    // проиграть прыжок на полосу и аварию!
    const died = data.safe === false || (data.round && data.round.status === 'lost');
    const finishedWin = Boolean(data.completed || (data.round && data.round.status === 'won'));
    if (!data.round || (!died && !finishedWin && roadNumber(road.round && road.round.step) <= from)) {
        // eslint-disable-next-line no-console
        console.warn('[road] шаг без сдвига', data);
        clearTimeout(watchdog);
        road.stepInFlight = false;
        roadSetBusy(false);
        roadUpdateButtons();
        roadAlert('Шаг не засчитался на сервере — обновляю раунд…');
        roadSyncRound();
        return false;
    }
    try {
        await roadAnimateStep(data, from, false);
    } catch (e) {
        roadRenderField();
        if (!silent) roadAlert('Шаг прошёл, но анимация сбилась');
    } finally {
        clearTimeout(watchdog);
        road.stepInFlight = false;
        roadSetBusy(false);
        roadUpdateButtons();
        roadFlushQueuedStep();
    }
    return Boolean(data && data.safe && !finishedWin);
}

async function roadAnimateStep(data, fromLane, isFirst) {
    const safe = Boolean(data.safe);
    const lane = roadNumber(data.step);
    const finishedWin = Boolean(safe && (data.completed || (data.round && data.round.status === 'won')));
    // Прыжок героя на полосу — мгновенно, без задержки.
    roadPlaceHero(lane, true);
    const hero = document.getElementById('road-hero');
    if (hero) {
        hero.classList.add('is-jump');
        const id = setTimeout(() => hero.classList.remove('is-jump'), 220);
        road.timers.push(id);
    }
    roadSound('step');
    if (safe) {
        roadClearPassedCars(lane);
        roadCamera(lane, true);
        roadRenderField();
        if (finishedWin) {
            // Игрок дошёл до конца дороги и выжил: деньги уже начислены сервером —
            // празднуем, закрываем раунд и возвращаем героя к старту!
            const payout = roadNumber(data.payout || data.cashout);
            const winSeq = roadBumpSeq();
            if (hero) {
                hero.classList.add('is-win');
                const id = setTimeout(() => hero.classList.remove('is-win'), 750);
                road.timers.push(id);
            }
            roadSound('cashout');
            roadHaptic('medium');
            roadBadge(`${roadFmtMult(data.mult)}  +${formatCoins(payout)} AG`);
            road.fairPayload = data.round && data.round.fair ? data.round.fair : null;
            road.round = null;
            road.queuedStep = false;
            if (road.auto.running) roadShowAutoPanel(); else roadShowBetPanel();
            roadRenderField();
            await roadSleep(550);
            if (!road.round && road.stateSeq === winSeq) {
                roadHeroReset();
                roadRenderField();
            }
            return true;
        }
        // Минимальная пауза 75 мс — следующий клик «Шаг»/«Вперёд» срабатывает сразу!
        await roadSleep(75);
        // Страховка: если дошли до последней полосы, но сервер не автозакрыл — забираем сразу.
        if (lane >= roadStepsFor() && road.round && road.round.status === 'active') {
            roadSetBusy(false);
            await roadCashout(true);
            return true;
        }
    } else {
        // ДТП: быстрая машина врезается ровно на полосе героя.
        roadSpawnCar(lane, 980, roadHatchY() - 220, true);
        await roadSleep(160);
        if (hero) hero.classList.add('is-hit');
        roadHaptic('heavy');
        roadSound('crash');
        await roadSleep(400);
        if (hero) {
            hero.classList.remove('is-hit');
            hero.classList.add('is-squashed');
        }
        road.round = data.round || road.round;
        road.fairPayload = road.round && road.round.fair ? road.round.fair : null;
        road.queuedStep = false;
        roadRenderField();
        roadShowDeadState();
        await roadSleep(520);
        // В авто-режиме НЕ переключаемся обратно на панель ставок — остаёмся на панели «Авто»!
        if (road.auto.running) roadShowAutoPanel();
        else roadShowBetPanel();
        roadRenderField();
        roadHeroReset();
        road.round = null;
        if (road.auto.running) return false;
    }
    return safe;
}

function roadShowDeadState() {
    // Панель ставки возвращается сама: игрок не должен искать кнопку.
    // В авто её не показываем — там своя панель с остановкой.
    if (road.auto.running) { roadShowAutoPanel(); return; }
    const bet = document.getElementById('road-panel-bet');
    const roundPanel = document.getElementById('road-panel-round');
    if (bet) bet.hidden = false;
    if (roundPanel) roundPanel.hidden = true;
    const startBtn = document.getElementById('road-start');
    if (startBtn) startBtn.disabled = false;
}

// ----------------------------------------------------------- вывод ---------
async function roadCashout(silent) {
    if (roadIsBusy() || !road.round || road.round.status !== 'active') return false;
    if (roadNumber(road.round.step) <= 0) return false;
    const cashoutSeq = roadBumpSeq();
    road.queuedStep = false;
    roadSetBusy(true);
    roadUpdateButtons();
    let data;
    try {
        data = await roadRequest('/api/road_cashout', {
            round_id: road.round.id,
            action_id: roadActionId(),
        });
    } catch (e) {
        roadSetBusy(false);
        roadUpdateButtons();
        if (roadBlockedByAccess(e)) {
            roadExit();
            closeGame();
            return false;
        }
        if (!silent) roadAlert(e && e.message ? e.message : 'Сеть подвела — попробуйте ещё раз');
        return false;
    }
    road.balance = roadNumber(data.balance);
    roadRenderBalance();
    const payout = roadNumber(data.payout);
    const hero = document.getElementById('road-hero');
    try {
        if (hero) {
            hero.classList.add('is-win');
            const id = setTimeout(() => hero.classList.remove('is-win'), 750);
            road.timers.push(id);
        }
        roadSound('cashout');
        roadHaptic('medium');
        // Формат из ТЗ: «×1,05  +105 AG» — игрок видит и множитель, и сумму.
        roadBadge(`${roadFmtMult(data.mult)}  +${formatCoins(payout)} AG`);
    } catch (e) { /* без эффектов, но деньги уже начислены */ }
    road.fairPayload = data.round && data.round.fair ? data.round.fair : null;
    road.round = null;
    roadRenderField();
    if (road.auto.running) roadShowAutoPanel(); else roadShowBetPanel();
    roadSetBusy(false);
    roadUpdateButtons();
    await roadSleep(520);
    // Если игрок уже успел нажать «Начать игру» — НЕ возвращаем героя на тротуар!
    if (!road.round && road.stateSeq === cashoutSeq) {
        roadHeroReset();
        roadRenderField();
    }
    return true;
}

// ------------------------------------------------------------ авто --------
function roadSetAutoSwitch(on) {
    const btn = document.getElementById('road-auto-switch');
    if (btn) btn.classList.toggle('on', Boolean(on));
    // Задача 129: панель настроек есть только при включённом АВТО.
    const box = document.getElementById('road-auto-box');
    if (box) {
        box.hidden = !on;
        box.classList.remove('is-off');
    }
}

function roadToggleAuto() {
    if (road.auto.running) return roadStopAuto();
    road.auto.on = !road.auto.on;
    roadSetAutoSwitch(road.auto.on);
    roadSetStartLabel();
}

function roadAutoStepsChanged(value) {
    road.auto.steps = Math.max(1, roadNumber(value));
    const label = document.getElementById('road-auto-steps-val');
    if (label) label.textContent = String(road.auto.steps);
    try { localStorage.setItem('road_auto_steps', String(road.auto.steps)); } catch (e) { /* приватный режим */ }
    roadAutoCaption();
}

function roadAutoRounds(count, el) {
    road.auto.rounds = roadNumber(count) || 10;
    document.querySelectorAll('#road-auto-rounds button').forEach(btn => {
        btn.classList.toggle('active', btn === el);
    });
    try { localStorage.setItem('road_auto_rounds', String(road.auto.rounds)); } catch (e) { /* приватный режим */ }
    roadAutoCaption();
}

async function roadRunAuto() {
    if (road.auto.running || roadIsBusy()) return;
    if (!road.available) { roadAlert(roadSoonText()); return; }
    const myRun = ++road.auto.runId;
    road.auto.running = true;
    road.auto.played = 0;
    road.auto.done = 0;
    roadAutoCaption();
    roadShowAutoPanel();
    let empty = 0;
    while (road.auto.running && road.auto.runId === myRun && road.auto.done < road.auto.rounds) {
        road.auto.played += 1;
        roadAutoCaption();
        let started = false;
        try {
            started = await roadStartRound(true);
        } catch (e) {
            started = false;
        }
        if (!road.auto.running || road.auto.runId !== myRun) break;   // авто остановили во время запроса
        if (!started) {
            // Если раунд всё-таки есть (ACTIVE_ROUND) — продолжаем его.
            if (road.round && road.round.status === 'active') {
                started = true;
            } else {
                empty += 1;
                if (empty >= 2) break;      // две неудачи подряд = сеть/баланс
                await roadSleep(400);
                continue;
            }
        }
        let alive = road.round && road.round.status === 'active';
        while (alive && road.auto.running && road.auto.runId === myRun
               && roadNumber(road.round && road.round.step) < road.auto.steps) {
            await roadSleep(160);
            if (!road.auto.running || road.auto.runId !== myRun) break;
            try {
                alive = await roadDoStep(true);
            } catch (e) {
                alive = false;
            }
            if (!road.round || road.round.status !== 'active') alive = false;
        }
        // Если авто остановили посреди раунда (и игрок ещё жив) — НЕ забираем и НЕ закрываем раунд!
        if (!road.auto.running || road.auto.runId !== myRun) break;
        if (alive && road.round && road.round.status === 'active'
            && roadNumber(road.round.step) > 0) {
            await roadSleep(160);
            if (!road.auto.running || road.auto.runId !== myRun) break;
            try { await roadCashout(true); } catch (e) { /* покажем тост внутри */ }
        }
        if (!road.auto.running || road.auto.runId !== myRun) break;
        road.auto.done += 1;
        roadAutoCaption();
        // Нехватка баланса — останавливаем авто.
        if (road.balance < roadReadBet()) break;
        await roadSleep(320);
        if (!road.auto.running || road.auto.runId !== myRun) break;
        if (road.round && road.round.status !== 'active') road.round = null;
        if (!road.round) {
            roadHeroReset();
            roadRenderField();
        }
    }
    if (road.auto.runId === myRun) roadStopAuto();
}

function roadAutoCaption() {
    const el = document.getElementById('road-auto-caption');
    if (!el) return;
    const done = road.auto.done || 0;
    const current = Math.min(done + (road.auto.running ? 1 : 0), road.auto.rounds);
    el.textContent = `раунд ${current} из ${road.auto.rounds}`;
}

function roadStopAuto() {
    // Новый номер запуска: все «хвосты» прежнего цикла после этого молчат.
    road.auto.runId += 1;
    road.auto.running = false;
    road.auto.played = 0;
    road.auto.done = 0;
    road.auto.on = false;
    roadSetAutoSwitch(false);
    roadSetStartLabel();
    // Остановка авто НЕ завершает раунд, если игрок ещё жив и стоит на дороге:
    // просто отдаём ему ручное управление («Шаг» / «Забрать»).
    if (road.round && road.round.status === 'active') {
        roadShowRoundPanel();
    } else {
        roadShowBetPanel();
    }
    roadRenderField();
}

// ----------------------------------------------------------- модалки -------
function roadRenderBuild() {
    const el = document.getElementById('road-build');
    if (el) el.textContent = `Клиент игры: сборка ${ROAD_BUILD}`;
}

function roadRulesTable(state) {
    // Задача 123: заказчик попросил убрать «лишнюю инфу про шансы» — таблицу
    // вероятностей и RTP из правил убрали. Остались только лимиты ставки.
    const box = document.getElementById('road-rules-limits');
    if (!box) return;
    box.innerHTML = `<p>Ставка: ${formatCoins(road.minBet)}–${formatCoins(road.maxBet)} коинов.</p>`;
}

function roadOpenRules() {
    const modal = document.getElementById('road-modal-rules');
    if (modal) modal.classList.add('active');
}

function roadOpenFair() {
    const modal = document.getElementById('road-modal-fair');
    const body = document.getElementById('road-fair-body');
    const round = road.round;
    if (body) {
        const fair = road.fairPayload || (round && round.fair) || null;
        if (fair && fair.server_seed) {
            const rows = (fair.rolls || []).slice(0, 8).map(item =>
                `<tr><td>шаг ${item.step}</td><td>${item.roll} ${item.safe ? '✅' : '💥'}</td></tr>`).join('');
            body.innerHTML = `
                <p>Сид раскрыт — раунд закончен. Можно проверить:</p>
                <code>server_seed: ${escapeHtml(fair.server_seed)}</code>
                <code>hash: ${escapeHtml(fair.server_seed_hash || '')}</code>
                <code>client_seed: ${escapeHtml(String(fair.client_seed || ''))} · nonce: ${fair.nonce}</code>
                <table class="road-table">${rows}</table>`;
        } else if (round && round.server_seed_hash) {
            body.innerHTML = `
                <p>Раунд идёт — сид ещё закрыт, виден только его хеш:</p>
                <code>hash: ${escapeHtml(round.server_seed_hash)}</code>
                <code>client_seed: ${escapeHtml(String(round.client_seed || ''))} · nonce: ${round.nonce}</code>
                <p>После «Забрать» или ДТП тут появится сам сид и все броски раунда.</p>`;
        } else {
            body.innerHTML = '<p>Сделайте раунд — здесь появятся сид, хеш и все броски для проверки.</p>';
        }
    }
    if (modal) modal.classList.add('active');
}

function roadCloseModal(event, id) {
    if (event && event.target && event.target.id !== id) return;
    const modal = document.getElementById(id);
    if (modal) modal.classList.remove('active');
}

road.closeModals = function () {
    document.querySelectorAll('.road-modal').forEach(modal => modal.classList.remove('active'));
};

function roadToggleSound() {
    road.sound = !road.sound;
    try { localStorage.setItem('road_sound', road.sound ? '1' : '0'); } catch (e) {}
    const btn = document.getElementById('road-sound');
    if (btn) btn.textContent = road.sound ? '🔊' : '🔇';
    if (road.sound) roadSound('step');
}

// Карточку в списке игр раскрашиваем сразу после профиля: игрок должен видеть
// «SOON» ещё до того, как нажмёт, а не после.
let roadCardSynced = false;
async function roadSyncCard() {
    // Админ обязан видеть карточку сразу, не дожидаясь ответа сервера.
    roadApplyCardState();
    if (roadCardSynced && road.stateLoaded) return;
    if (road.round && road.round.status === 'active') return;
    roadCardSynced = true;
    const reqSeq = road.stateSeq || 0;
    try {
        const data = await roadRequest('/api/road_state', {});
        roadApplyState(data, reqSeq, true);
    } catch (e) {
        roadCardSynced = false;   // попробуем при следующем профиле
        roadApplyCardState();
    }
}

// --------------------------------------------------------- инициализация ---
(function initRoadPrefs() {
    try {
        if (localStorage.getItem('road_sound') === '0') road.sound = false;
        const savedBet = roadNumber(localStorage.getItem('road_bet'));
        if (savedBet > 0) road.bet = savedBet;
        const savedDiff = localStorage.getItem('road_difficulty');
        if (savedDiff) road.difficulty = savedDiff;
        // Задача 129: «Шаги» и «Раунды» запоминаются — иначе игрок каждый раз
        // видел 3/10 и думал, что настройки «не применяются».
        const savedSteps = roadNumber(localStorage.getItem('road_auto_steps'));
        if (savedSteps >= 1) road.auto.steps = Math.min(10, savedSteps);
        const savedRounds = roadNumber(localStorage.getItem('road_auto_rounds'));
        if (savedRounds >= 1) road.auto.rounds = savedRounds;
    } catch (e) { /* приватный режим — играем с умолчаниями */ }
    const btn = document.getElementById('road-sound');
    if (btn) btn.textContent = road.sound ? '🔊' : '🔇';
    const input = document.getElementById('road-bet');
    if (input) input.value = String(road.bet);
    const steps = document.getElementById('road-auto-steps');
    if (steps) steps.value = String(road.auto.steps);
    const stepsVal = document.getElementById('road-auto-steps-val');
    if (stepsVal) stepsVal.textContent = String(road.auto.steps);
    document.querySelectorAll('#road-auto-rounds button').forEach(b => {
        b.classList.toggle('active', roadNumber(b.dataset && b.dataset.rounds) === road.auto.rounds);
    });
    roadAutoCaption();
})();

// ==================== КОЛЕСО ФОРТУНЫ (v2) ====================
const FWHEEL_DEFAULT_SECTORS = [
    { index: 0,  kind: 'gift',  item_id: 'wheel_bear',  amount: 1,   label: 'Мишка',  short: 'Мишка',  emoji: '🐻', tier: 'legendary', color: '#f59e0b' },
    { index: 1,  kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#1e3a5f' },
    { index: 2,  kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#162c49' },
    { index: 3,  kind: 'coins', item_id: null,          amount: 150, label: '150',    short: '150',    emoji: '🪙', tier: 'rare',      color: '#2563eb' },
    { index: 4,  kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#1e3a5f' },
    { index: 5,  kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#162c49' },
    { index: 6,  kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#1e3a5f' },
    { index: 7,  kind: 'gift',  item_id: 'wheel_heart', amount: 1,   label: 'Сердце', short: 'Сердце', emoji: '❤️', tier: 'legendary', color: '#e11d48' },
    { index: 8,  kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#162c49' },
    { index: 9,  kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#1e3a5f' },
    { index: 10, kind: 'coins', item_id: null,          amount: 150, label: '150',    short: '150',    emoji: '🪙', tier: 'rare',      color: '#0284c7' },
    { index: 11, kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#162c49' },
    { index: 12, kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#1e3a5f' },
    { index: 13, kind: 'coins', item_id: null,          amount: 150, label: '150',    short: '150',    emoji: '🪙', tier: 'rare',      color: '#3b82f6' },
    { index: 14, kind: 'coins', item_id: null,          amount: 15,  label: '15',     short: '15',     emoji: '🪙', tier: 'common',    color: '#162c49' },
];

const fwheel = {
    open: false,
    spinning: false,
    loaded: false,
    sectors: FWHEEL_DEFAULT_SECTORS.slice(),
    botStarted: true,
    botStartUrl: '',
    refLink: '',
    dailyAvailable: true,
    cooldownEnabled: true,
    normalSpins: 0,
    goldSpins: 0,
    totalSpinsAvailable: 1,
    nextSpinMode: 'daily',
    canSpin: true,
    disabled: false,
    nextResetTs: 0,
    todaySpins: 0,
    angleDeg: 0,
    spinRaf: 0,
    timerId: 0,
    pollId: 0,
    toastTimer: 0,
    winModalTimer: 0,
    // Мини-колесо на баннере
    miniTimer: 0,
    miniAngle: 0,
    miniRunning: false,
    // Онлайн-лидерборд
    sort: 'spins',
    lbItems: [],
    lbOffset: 0,
    lbHasMore: false,
    lbLoading: false,
};

function fwheelShowToast(text, durationMs) {
    const el = document.getElementById('fwheel-toast');
    if (!el) return;
    el.textContent = String(text || '');
    el.classList.add('show');
    if (fwheel.toastTimer) clearTimeout(fwheel.toastTimer);
    fwheel.toastTimer = setTimeout(() => {
        el.classList.remove('show');
    }, durationMs || 3400);
}

function fwheelDeepLinkParams() {
    let openNow = false;
    let refCode = '';
    try {
        const sp = String((tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '').trim();
        const q = new URLSearchParams((window.location && window.location.search) || '');
        if (q.get('fwheel') === '1') openNow = true;
        const qRef = String(q.get('fwheel_ref') || '').trim();
        if (qRef && /^\d+$/.test(qRef)) {
            openNow = true;
            refCode = `fwheel_${qRef}`;
        }
        const candidates = [sp, q.get('startapp') || '', q.get('start') || ''];
        for (const raw of candidates) {
            let t = String(raw || '').trim();
            if (!t) continue;
            if (t.includes('startapp=')) t = t.split('startapp=')[1];
            else if (t.includes('start=')) t = t.split('start=')[1];
            t = t.split('&')[0].trim();
            if (t.toLowerCase() === 'fwheel_open') openNow = true;
            if (/^fwheel_\d+$/i.test(t)) {
                openNow = true;
                refCode = t;
            }
        }
    } catch (e) {}
    return { openNow, refCode };
}

function fwheelFormatCountdown(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const hh = String(Math.floor(s / 3600)).padStart(2, '0');
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
}

function fwheelStartMiniLoop() {
    if (fwheel.miniRunning) return;
    fwheel.miniRunning = true;
    const step = () => {
        if (!fwheel.miniRunning) return;
        const banner = document.getElementById('fwheel-banner');
        const rotor = document.getElementById('fwheel-mini-rotor');
        const flash = document.getElementById('fwheel-mini-flash');
        const isCooldown = Boolean(banner && banner.classList.contains('is-cooldown'));
        if (!rotor || isCooldown || fwheel.open) {
            fwheel.miniTimer = setTimeout(step, 1200);
            return;
        }
        // Крутится 2 секунды, плавно тормозит и подсвечивает выпавший сектор.
        const extra = 360 * 2 + (Math.floor(Math.random() * 8) * 45) + 22.5;
        fwheel.miniAngle += extra;
        rotor.style.transition = 'transform 2s cubic-bezier(0.16, 0.88, 0.24, 1)';
        rotor.style.transform = `rotate(${fwheel.miniAngle}deg)`;
        fwheel.miniTimer = setTimeout(() => {
            if (flash) flash.classList.add('show');
            fwheel.miniTimer = setTimeout(() => {
                if (flash) flash.classList.remove('show');
                fwheel.miniTimer = setTimeout(step, 650);
            }, 900);
        }, 2050);
    };
    fwheel.miniTimer = setTimeout(step, 500);
}

function fwheelRenderBanner() {
    const banner = document.getElementById('fwheel-banner');
    const pill = document.getElementById('fwheel-banner-pill');
    const sub = document.getElementById('fwheel-banner-sub');
    if (!banner) return;

    const cooldown = fwheel.loaded && fwheel.botStarted && fwheel.totalSpinsAvailable <= 0;
    const needStart = fwheel.loaded && !fwheel.botStarted;

    banner.classList.toggle('is-cooldown', cooldown);
    banner.classList.toggle('is-need-start', needStart);

    if (needStart) {
        if (pill) pill.textContent = 'Нажать /start в боте';
        if (sub) sub.textContent = 'Активируй бота, чтобы крутить колесо';
    } else if (cooldown) {
        // По ТЗ: в главном меню таймера нет — только «Завтра в 00:00».
        if (pill) pill.textContent = 'Завтра в 00:00';
        if (sub) sub.textContent = 'Ты уже крутил сегодня · пригласи друга для доп. прокрутки';
    } else {
        const count = Math.max(1, Number(fwheel.totalSpinsAvailable) || 1);
        if (fwheel.goldSpins > 0) {
            if (pill) pill.textContent = count > 1 ? `🌟 Золотой спин (${count})` : '🌟 Золотой спин';
        } else {
            if (pill) pill.textContent = count > 1 ? `Крутить (${count})` : 'Крутить бесплатно';
        }
        if (sub) sub.textContent = '🐻 Мишка · ❤️ Сердце · до 150 коинов';
    }
}

function fwheelRenderSvg() {
    const svg = document.getElementById('fwheel-svg');
    if (!svg) return;
    const sectors = (Array.isArray(fwheel.sectors) && fwheel.sectors.length) ? fwheel.sectors : FWHEEL_DEFAULT_SECTORS;
    const n = sectors.length;
    const cx = 180, cy = 180, r = 166;
    const stepDeg = 360 / n;
    const toRad = d => (d - 90) * Math.PI / 180;

    let slicesHtml = '';
    for (let i = 0; i < n; i++) {
        const s = sectors[i];
        const a0 = i * stepDeg - stepDeg / 2;
        const a1 = a0 + stepDeg;
        const x0 = cx + r * Math.cos(toRad(a0));
        const y0 = cy + r * Math.sin(toRad(a0));
        const x1 = cx + r * Math.cos(toRad(a1));
        const y1 = cy + r * Math.sin(toRad(a1));
        const largeArc = stepDeg > 180 ? 1 : 0;
        const d = `M${cx},${cy} L${x0.toFixed(2)},${y0.toFixed(2)} A${r},${r} 0 ${largeArc},1 ${x1.toFixed(2)},${y1.toFixed(2)} Z`;

        const midAngle = i * stepDeg;
        const iconR = r * 0.77;
        const textR = r * 0.54;
        const ix = cx + iconR * Math.cos(toRad(midAngle));
        const iy = cy + iconR * Math.sin(toRad(midAngle));
        const tx = cx + textR * Math.cos(toRad(midAngle));
        const ty = cy + textR * Math.sin(toRad(midAngle));
        const strokeCol = s.tier === 'legendary' ? '#fde047' : 'rgba(148, 197, 255, 0.35)';
        const label = s.kind === 'gift' ? (s.short || s.label) : String(s.amount || s.label);
        let iconEl = '';
        if (s.kind === 'gift' && (s.item_id === 'wheel_bear' || s.item_id === 'wheel_heart')) {
            const imgHref = s.item_id === 'wheel_bear' ? miniappAsset('prize_bear.png') : miniappAsset('prize_heart.png');
            const sz = 28;
            iconEl = `<image href="${imgHref}" x="${(ix - sz / 2).toFixed(1)}" y="${(iy - sz / 2).toFixed(1)}" `
                + `width="${sz}" height="${sz}" preserveAspectRatio="xMidYMid meet" filter="url(#fwIconShadow)" `
                + `transform="rotate(${midAngle.toFixed(2)} ${ix.toFixed(1)} ${iy.toFixed(1)})"/>`;
        } else {
            const sz = s.amount >= 150 ? 25 : 22;
            iconEl = `<image href="${COIN_IMG_SRC}" x="${(ix - sz / 2).toFixed(1)}" y="${(iy - sz / 2).toFixed(1)}" `
                + `width="${sz}" height="${sz}" preserveAspectRatio="xMidYMid meet" filter="url(#fwIconShadow)" `
                + `transform="rotate(${midAngle.toFixed(2)} ${ix.toFixed(1)} ${iy.toFixed(1)})"/>`;
        }

        slicesHtml += `<g class="fw-sector-slice" data-sector="${i}">`
            + `<path d="${d}" fill="${s.color || '#1e3a5f'}" stroke="${strokeCol}" stroke-width="1.35"/>`
            + iconEl
            + `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" font-size="${s.kind === 'gift' ? 10 : 12}" font-weight="900" fill="#ffffff" `
            + `text-anchor="middle" dominant-baseline="central" transform="rotate(${midAngle.toFixed(2)} ${tx.toFixed(1)} ${ty.toFixed(1)})">${label}</text>`
            + `</g>`;
    }

    // Декоративные LED-лампочки по ободу колеса (переливаются во время вращения).
    let bulbsHtml = '';
    for (let i = 0; i < n; i++) {
        const ang = i * stepDeg - stepDeg / 2;
        const bx = cx + (r + 7) * Math.cos(toRad(ang));
        const by = cy + (r + 7) * Math.sin(toRad(ang));
        const col = i % 2 === 0 ? '#fde047' : '#7dd3fc';
        const cls = i % 2 === 0 ? 'fw-bulb-a' : 'fw-bulb-b';
        bulbsHtml += `<circle class="${cls}" cx="${bx.toFixed(1)}" cy="${by.toFixed(1)}" r="3.6" fill="${col}"/>`;
    }

    svg.innerHTML = `<defs>`
        + `<radialGradient id="fwHubGrad" cx="50%" cy="40%" r="60%">`
        + `<stop offset="0%" stop-color="#1e3a8a"/><stop offset="100%" stop-color="#071022"/>`
        + `</radialGradient>`
        + `<filter id="fwIconShadow" x="-25%" y="-25%" width="150%" height="150%">`
        + `<feDropShadow dx="0" dy="1.5" stdDeviation="1.4" flood-color="#000000" flood-opacity="0.6"/>`
        + `</filter></defs>`
        + `<circle cx="${cx}" cy="${cy}" r="176" fill="#091326" stroke="#38bdf8" stroke-width="2"/>`
        + `<g id="fwheel-rotor" class="fwheel-rotor" style="transform:rotate(${fwheel.angleDeg}deg)">`
        + slicesHtml
        + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(186,230,253,0.5)" stroke-width="2.5"/>`
        + `</g>`
        + bulbsHtml
        + `<circle cx="${cx}" cy="${cy}" r="34" fill="url(#fwHubGrad)" stroke="#60a5fa" stroke-width="3"/>`
        + `<circle cx="${cx}" cy="${cy}" r="28" fill="none" stroke="rgba(251,191,36,0.55)" stroke-width="1.2"/>`
        + `<text x="${cx}" y="${cy + 1}" font-size="16" font-weight="900" fill="#e0f2fe" text-anchor="middle" dominant-baseline="central">AG</text>`;
}

function fwheelRenderControls() {
    const gate = document.getElementById('fwheel-gate');
    const btn = document.getElementById('fwheel-spin-btn');
    const label = document.getElementById('fwheel-spin-label');
    const bonusNote = document.getElementById('fwheel-bonus-note');

    if (gate) gate.hidden = Boolean(fwheel.botStarted);

    if (btn && label) {
        const avail = Math.max(0, Number(fwheel.totalSpinsAvailable) || 0);
        const starsMode = Boolean(
            fwheel.botStarted && !fwheel.disabled && !fwheel.spinning
            && fwheel.cooldownEnabled !== false && avail <= 0
            && fwheel.starsSpinAvailable !== false
        );
        btn.classList.toggle('is-gold', fwheel.goldSpins > 0 && fwheel.botStarted && avail > 0);
        btn.classList.toggle('is-stars', starsMode);
        if (fwheel.spinning) {
            btn.disabled = true;
            label.textContent = 'Крутится…';
        } else if (fwheel.starsBusy) {
            btn.disabled = true;
            label.textContent = 'Открываем оплату…';
        } else if (!fwheel.botStarted) {
            btn.disabled = true;
            label.textContent = 'Нажми /start в боте';
        } else if (fwheel.disabled) {
            btn.disabled = true;
            label.textContent = 'Временно закрыто';
        } else if (avail <= 0 && fwheel.cooldownEnabled !== false) {
            if (fwheel.starsSpinAvailable !== false) {
                btn.disabled = false;
                label.textContent = '⭐ За 2 звезды';
            } else {
                btn.disabled = true;
                label.textContent = 'Завтра в 00:00';
            }
        } else {
            btn.disabled = false;
            if (fwheel.goldSpins > 0) {
                label.textContent = avail > 1 ? `🌟 Крутить · Золотой (${avail})` : '🌟 Крутить · Золотой';
            } else {
                label.textContent = avail > 1 ? `Крутить (${avail})` : 'Крутить';
            }
        }
    }

    if (bonusNote) {
        const parts = [];
        if (fwheel.goldSpins > 0) parts.push(`🌟 Золотых билетов: ${fwheel.goldSpins}`);
        if (fwheel.normalSpins > 0) parts.push(`🎟️ Доп. прокруток: ${fwheel.normalSpins}`);
        if (parts.length) {
            bonusNote.textContent = parts.join(' · ');
            bonusNote.hidden = false;
        } else {
            bonusNote.hidden = true;
        }
    }

    fwheelUpdateTimerTick();
    fwheelRenderBanner();
}

function fwheelDefaultNextResetTs() {
    // 00:00 по UTC+3 (МСК) следующего дня, если сервер ещё не ответил.
    const nowSec = Math.floor(Date.now() / 1000);
    const mskSec = nowSec + 3 * 3600;
    const nextMskDay = (Math.floor(mskSec / 86400) + 1) * 86400;
    return nextMskDay - 3 * 3600;
}

function fwheelUpdateTimerTick() {
    const timerEl = document.getElementById('fwheel-timer');
    if (!timerEl) return;
    if (fwheel.cooldownEnabled === false) {
        timerEl.textContent = 'КД выключен · крути без лимита';
        return;
    }
    const targetTs = fwheel.nextResetTs || fwheelDefaultNextResetTs();
    const left = Math.max(0, Math.floor(targetTs - Date.now() / 1000));
    timerEl.textContent = `До нового колеса: ${fwheelFormatCountdown(left)}`;
    if (left === 0 && fwheel.open && !fwheel.spinning && !fwheel.dailyAvailable) {
        fwheelLoadState(true);
    }
}

function fwheelStartTimer() {
    if (fwheel.timerId) clearInterval(fwheel.timerId);
    fwheelUpdateTimerTick();
    fwheel.timerId = setInterval(fwheelUpdateTimerTick, 1000);
}

function fwheelStopTimer() {
    if (fwheel.timerId) {
        clearInterval(fwheel.timerId);
        fwheel.timerId = 0;
    }
}

function fwheelStartPolling() {
    if (fwheel.pollId) clearInterval(fwheel.pollId);
    fwheel.pollId = setInterval(() => {
        if (!fwheel.open || fwheel.spinning) return;
        fwheelLoadLeaderboard(true);
    }, 15000);
}

function fwheelStopPolling() {
    if (fwheel.pollId) {
        clearInterval(fwheel.pollId);
        fwheel.pollId = 0;
    }
}

async function fwheelLoadState(silent) {
    if (!tg || !tg.initData) return null;
    try {
        const data = await apiPost('/api/fwheel/state', {}, { silent: true });
        if (data && data.ok) {
            fwheel.loaded = true;
            if (Array.isArray(data.sectors) && data.sectors.length) fwheel.sectors = data.sectors;
            fwheel.botStarted = Boolean(data.bot_started);
            fwheel.botStartUrl = String(data.bot_start_url || '');
            fwheel.refLink = String(data.ref_link || '');
            fwheel.cooldownEnabled = data.cooldown_enabled !== false;
            fwheel.dailyAvailable = Boolean(data.daily_available);
            fwheel.normalSpins = Number(data.normal_spins) || 0;
            fwheel.goldSpins = Number(data.gold_spins) || 0;
            fwheel.totalSpinsAvailable = Number(data.total_spins_available) || 0;
            fwheel.nextSpinMode = data.next_spin_mode || null;
            fwheel.canSpin = Boolean(data.can_spin);
            fwheel.disabled = Boolean(data.disabled);
            fwheel.todaySpins = Number(data.today_spins) || 0;
            fwheel.starsSpinAvailable = data.stars_spin_available !== false;
            if (Number(data.next_reset_ts) > 0) {
                fwheel.nextResetTs = Number(data.next_reset_ts);
            } else if (Number(data.seconds_until_reset) >= 0) {
                fwheel.nextResetTs = Math.floor(Date.now() / 1000) + Number(data.seconds_until_reset);
            }
            fwheelRenderBanner();
            if (fwheel.open) {
                fwheelRenderSvg();
                fwheelRenderControls();
            }
        }
        return data;
    } catch (e) {
        if (!silent) console.warn('fwheelLoadState failed', e);
        return null;
    }
}

function fwheelOpenBotStart() {
    const url = fwheel.botStartUrl || 'https://t.me/AuragameBot?start=fwheel_open';
    try {
        if (tg && typeof tg.openTelegramLink === 'function') tg.openTelegramLink(url);
        else window.open(url, '_blank');
    } catch (e) {
        window.open(url, '_blank');
    }
}

function fwheelBannerClick() {
    if (gameClosed('fwheel')) return tg.showAlert(closedGameMessage('fwheel'));
    playSound('wheel_banner');
    if (tg && tg.HapticFeedback) {
        try { tg.HapticFeedback.impactOccurred('medium'); } catch (e) {}
    }
    // Если бот ещё не активирован (/start не нажат) — сразу ведём на /start.
    if (fwheel.loaded && !fwheel.botStarted) {
        fwheelOpenBotStart();
        return;
    }
    const banner = document.getElementById('fwheel-banner');
    if (banner) banner.classList.add('is-launching');
    setTimeout(() => {
        if (banner) banner.classList.remove('is-launching');
        openFWheel();
    }, 180);
}

function openFWheel(options) {
    if (gameClosed('fwheel')) return tg.showAlert(closedGameMessage('fwheel'));
    fwheel.open = true;
    openGame('fwheel');
    fwheelRenderSvg();
    fwheelRenderControls();
    fwheelStartTimer();
    fwheelStartPolling();
    fwheelLoadState(true);
    fwheelLoadLeaderboard(true);
    if (options && options.toast) {
        setTimeout(() => fwheelShowToast(options.toast, 4200), 320);
    }
}

function closeFWheel() {
    if (fwheel.spinning) return;
    fwheel.open = false;
    fwheelStopTimer();
    fwheelStopPolling();
    closeGame();
    fwheelRenderBanner();
}

function fwheelTriggerPointerTick(sectorIdx, hard) {
    const ptr = document.getElementById('fwheel-pointer');
    if (ptr) {
        const cls = hard ? 'is-tick-hard' : 'is-tick';
        ptr.classList.remove('is-tick', 'is-tick-hard');
        void ptr.offsetWidth;
        ptr.classList.add(cls);
        setTimeout(() => ptr.classList.remove(cls), hard ? 110 : 62);
    }
    const svg = document.getElementById('fwheel-svg');
    if (svg) {
        const slice = svg.querySelector(`.fw-sector-slice[data-sector="${sectorIdx}"]`);
        if (slice) {
            slice.classList.add('is-flash');
            setTimeout(() => slice.classList.remove('is-flash'), hard ? 160 : 105);
        }
    }
    playSound('wheel_tick');
    if (tg && tg.HapticFeedback) {
        try { tg.HapticFeedback.impactOccurred(hard ? 'medium' : 'light'); } catch (e) {}
    }
}

function fwheelSpawnConfetti(epic) {
    const box = document.getElementById('fwheel-confetti');
    if (!box) return;
    box.innerHTML = '';
    const colors = ['#38bdf8', '#fbbf24', '#f43f5e', '#34d399', '#a78bfa', '#ffffff'];
    const total = epic ? 52 : 28;
    for (let i = 0; i < total; i++) {
        const el = document.createElement('i');
        el.style.left = `${Math.random() * 100}%`;
        el.style.background = colors[i % colors.length];
        el.style.setProperty('--dur', `${1.6 + Math.random() * 1.4}s`);
        el.style.setProperty('--delay', `${Math.random() * 0.35}s`);
        el.style.setProperty('--drift', `${(Math.random() * 2 - 1) * 90}px`);
        box.appendChild(el);
    }
}

function fwheelShowWinModal(data) {
    const modal = document.getElementById('fwheel-win-modal');
    const badge = document.getElementById('fwheel-win-badge');
    const icon = document.getElementById('fwheel-win-icon');
    const title = document.getElementById('fwheel-win-title');
    const sub = document.getElementById('fwheel-win-sub');
    if (!modal) return;

    const isGift = data.prize_kind === 'gift';
    const isBig = isGift || Number(data.prize_amount) >= 150;

    if (badge) badge.textContent = data.source === 'gold' ? '🌟 ЗОЛОТАЯ ПРОКРУТКА' : (isBig ? '🔥 КРУПНЫЙ ПРИЗ' : '🎉 ВЫИГРЫШ');
    if (icon) {
        if (isGift && data.prize_item === 'wheel_bear') {
            icon.innerHTML = `<img class="tg-bear-anim" src="${miniappAsset('prize_bear.png')}" alt="Мишка">`;
        } else if (isGift && data.prize_item === 'wheel_heart') {
            icon.innerHTML = `<img class="tg-heart-anim" src="${miniappAsset('prize_heart.png')}" alt="Сердце">`;
        } else if (isGift) {
            icon.innerHTML = escapeHtml((data.sector && data.sector.emoji) || '🎁');
        } else {
            icon.innerHTML = `<img src="${COIN_IMG_SRC}" alt="коин">`;
        }
    }
    if (title) {
        title.textContent = isGift
            ? String(data.prize_title || 'Подарок')
            : `+${formatCoins(Number(data.prize_amount) || 0)} коинов`;
    }
    if (sub) {
        sub.textContent = isGift
            ? 'Подарок сразу появился в Кармане!'
            : 'Приз появился в Кармане — забери там!';
    }

    fwheelSpawnConfetti(isBig);
    playSound(isBig ? 'wheel_win_big' : 'wheel_win');
    if (tg && tg.HapticFeedback) {
        try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
    }
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    // Показываем результат пару секунд, затем окно исчезает само (без кнопки «Забрать»).
    if (fwheel.winModalTimer) clearTimeout(fwheel.winModalTimer);
    fwheel.winModalTimer = setTimeout(() => {
        fwheel.winModalTimer = 0;
        fwheelCloseWinModal();
    }, 2300);
}

function fwheelCloseWinModal(event) {
    if (event && event.target && event.target.id !== 'fwheel-win-modal') return;
    if (fwheel.winModalTimer) {
        clearTimeout(fwheel.winModalTimer);
        fwheel.winModalTimer = 0;
    }
    const modal = document.getElementById('fwheel-win-modal');
    const confetti = document.getElementById('fwheel-confetti');
    if (modal) {
        modal.classList.remove('show');
        modal.setAttribute('aria-hidden', 'true');
    }
    if (confetti) confetti.innerHTML = '';
}

function fwheelOpenStarsModal() {
    if (fwheel.spinning || fwheel.starsBusy) return;
    if (!fwheel.botStarted) {
        fwheelOpenBotStart();
        return;
    }
    if (fwheel.disabled) {
        fwheelShowToast('Колесо временно закрыто');
        return;
    }
    fwheel.starsReqId = requestId();
    const modal = document.getElementById('fwheel-stars-modal');
    const cBtn = document.getElementById('fwheel-stars-confirm-btn');
    const xBtn = document.getElementById('fwheel-stars-cancel-btn');
    if (cBtn) {
        cBtn.disabled = false;
        cBtn.textContent = '⭐ Крутить за 2 звезды';
    }
    if (xBtn) xBtn.disabled = false;
    if (modal) {
        modal.classList.add('show');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function fwheelCloseStarsModal(event) {
    if (event && event.target && event.target.id !== 'fwheel-stars-modal') return;
    if (fwheel.starsBusy) return;
    const modal = document.getElementById('fwheel-stars-modal');
    if (modal) {
        modal.classList.remove('show');
        modal.setAttribute('aria-hidden', 'true');
    }
}

async function fwheelExecuteStarSpin(orderId) {
    if (!orderId) {
        fwheel.starsBusy = false;
        fwheelRenderControls();
        return;
    }
    fwheelCloseWinModal();
    fwheel.spinning = true;
    fwheel.starsBusy = false;
    const modal = document.getElementById('fwheel-stars-modal');
    if (modal) {
        modal.classList.remove('show');
        modal.setAttribute('aria-hidden', 'true');
    }
    fwheelRenderControls();
    playSound('wheel_start');

    let data = null;
    try {
        data = await apiPost('/api/fwheel/spin_stars', {
            order_id: orderId,
            request_id: `fw2s-${orderId}`,
        }, { timeout: 20000 });
    } catch (e) {
        fwheel.spinning = false;
        fwheelRenderControls();
        fwheelShowToast((e && e.message) || 'Не удалось запустить прокрутку — попробуй ещё раз (звёзды сохранены)');
        return;
    }
    if (!data || !data.ok) {
        fwheel.spinning = false;
        fwheelRenderControls();
        fwheelShowToast((data && data.detail) || 'Оплата не подтверждена — прокрутка не запущена');
        return;
    }
    fwheelAnimateResult(data);
}

async function fwheelConfirmStarSpin() {
    if (fwheel.spinning || fwheel.starsBusy) return;
    fwheel.starsBusy = true;
    const cBtn = document.getElementById('fwheel-stars-confirm-btn');
    const xBtn = document.getElementById('fwheel-stars-cancel-btn');
    if (cBtn) {
        cBtn.disabled = true;
        cBtn.textContent = 'Создаём оплату…';
    }
    if (xBtn) xBtn.disabled = true;
    fwheelRenderControls();

    const release = () => {
        fwheel.starsBusy = false;
        if (cBtn) {
            cBtn.disabled = false;
            cBtn.textContent = '⭐ Крутить за 2 звезды';
        }
        if (xBtn) xBtn.disabled = false;
        fwheelRenderControls();
    };

    let inv = null;
    try {
        inv = await apiPost('/api/fwheel/stars_invoice', {
            request_id: fwheel.starsReqId || requestId(),
        }, { timeout: 15000 });
    } catch (e) {
        release();
        fwheelShowToast((e && e.message) || 'Не удалось создать счёт на 2 ⭐');
        return;
    }

    if (!inv || !inv.ok || !inv.order_id) {
        release();
        fwheelShowToast((inv && inv.detail) || 'Не удалось создать счёт на 2 ⭐');
        return;
    }

    // Если прошлый оплаченный заказ ещё не был прокручен (сбой сети) — крутим сразу без повторного списания!
    if (inv.already_paid) {
        fwheel.starsReqId = '';
        await fwheelExecuteStarSpin(inv.order_id);
        return;
    }

    if (!inv.url) {
        release();
        fwheelShowToast('Ссылка на оплату не получена — прокрутка не запущена');
        return;
    }

    if (tg && typeof tg.openInvoice === 'function') {
        try {
            tg.openInvoice(inv.url, (status) => {
                if (status === 'paid') {
                    fwheel.starsReqId = '';
                    fwheelExecuteStarSpin(inv.order_id);
                } else {
                    release();
                    fwheelCloseStarsModal();
                    if (status === 'failed') {
                        fwheelShowToast('Оплата не прошла — прокрутка не запущена');
                    }
                }
            });
        } catch (e) {
            release();
            fwheelShowToast('Не удалось открыть окно оплаты Telegram Stars');
        }
    } else {
        release();
        fwheelShowToast('Оплата звёздами доступна только внутри Telegram');
    }
}

function fwheelAnimateResult(data) {
    const n = fwheel.sectors.length || 15;
    const stepDeg = 360 / n;
    const targetIndex = Math.max(0, Math.min(n - 1, Number(data.sector_index) || 0));

    // Выравниваем центр выбранного сектора строго под верхнюю стрелку (0°).
    const desiredMod = (360 - (targetIndex * stepDeg)) % 360;
    const currentMod = ((fwheel.angleDeg % 360) + 360) % 360;
    let delta = (desiredMod - currentMod + 360) % 360;
    if (delta < 36) delta += 360;
    // Длинное зрелищное вращение (8.6 сек, 10–12 оборотов): разгон с лёгким замахом →
    // длинный интригующий доворот по секторам → мягкая фиксация на выигрыше.
    const fullTurns = 10 + Math.floor(Math.random() * 3);
    const jitter = (Math.random() - 0.5) * (stepDeg * 0.36);
    const startAngle = fwheel.angleDeg;
    const totalDelta = fullTurns * 360 + delta + jitter;
    const targetAngle = startAngle + totalDelta;
    const duration = 8600;
    const t0 = performance.now();

    const stage = document.getElementById('fwheel-stage');
    const rotor = document.getElementById('fwheel-rotor');
    const svg = document.getElementById('fwheel-svg');
    if (stage) stage.classList.add('is-spinning');
    if (svg) svg.querySelectorAll('.fw-sector-slice.is-winner').forEach(el => el.classList.remove('is-winner'));

    let lastSectorUnderPtr = -1;

    const finishSpin = () => {
        fwheel.angleDeg = targetAngle;
        if (rotor) rotor.style.transform = `rotate(${fwheel.angleDeg}deg)`;
        if (stage) stage.classList.remove('is-spinning');
        if (svg) {
            const winSlice = svg.querySelector(`.fw-sector-slice[data-sector="${targetIndex}"]`);
            if (winSlice) winSlice.classList.add('is-winner');
        }
        fwheel.spinning = false;
        fwheel.cooldownEnabled = data.cooldown_enabled !== false;
        fwheel.dailyAvailable = Boolean(data.daily_available);
        fwheel.normalSpins = Number(data.normal_spins) || 0;
        fwheel.goldSpins = Number(data.gold_spins) || 0;
        fwheel.totalSpinsAvailable = Number(data.total_spins_available) || 0;
        if (typeof data.stars_spin_available === 'boolean') {
            fwheel.starsSpinAvailable = data.stars_spin_available;
        }
        if (Number(data.next_reset_ts) > 0) fwheel.nextResetTs = Number(data.next_reset_ts);

        const nb = Number(data.new_balance);
        if (Number.isFinite(nb)) { balance = nb; balanceKnown = true; }
        if (Array.isArray(data.inventory)) inventory = data.inventory;
        syncFwheelClaims(data.fwheel_claims, inventory);
        updateUI();
        fwheelRenderControls();
        fwheelLoadLeaderboard(true);
        // Небольшая пауза 420мс, чтобы игрок успел увидеть остановившийся выигрышный сектор.
        setTimeout(() => fwheelShowWinModal(data), 420);
    };

    const tick = (now) => {
        const elapsed = now - t0;
        const p = Math.min(1, elapsed / duration);
        let cur;
        if (p < 0.045) {
            // Фаза 1: короткий физический «замах» назад (−7°) перед стартом.
            const w = p / 0.045;
            cur = startAngle - 7.5 * Math.sin(w * Math.PI);
        } else if (p < 0.965) {
            // Фаза 2: мощный бросок и долгое напряжённое замедление (degree 4.7).
            const u = (p - 0.045) / (0.965 - 0.045);
            const eased = 1 - Math.pow(1 - u, 4.7);
            cur = startAngle + (totalDelta + 2.4) * eased;
        } else {
            // Фаза 3: лёгкая упругая доводка стрелки в финальную позицию (+2.4° → 0°).
            const s = (p - 0.965) / 0.035;
            const settle = 2.4 * (1 - s) * Math.cos(s * Math.PI * 0.5);
            cur = targetAngle + settle;
        }
        fwheel.angleDeg = cur;
        if (rotor) rotor.style.transform = `rotate(${cur}deg)`;

        if (p >= 0.045) {
            const norm = (((360 - (cur % 360)) % 360) + 360) % 360;
            const under = Math.floor(((norm + stepDeg / 2) % 360) / stepDeg) % n;
            if (under !== lastSectorUnderPtr) {
                lastSectorUnderPtr = under;
                // В финальной четверти (медленный докат) стрелка глубже отгибается от каждого штифта.
                fwheelTriggerPointerTick(under, p > 0.72);
            }
        }

        if (p < 1) {
            fwheel.spinRaf = requestAnimationFrame(tick);
        } else {
            fwheel.spinRaf = 0;
            finishSpin();
        }
    };
    fwheel.spinRaf = requestAnimationFrame(tick);
}

async function fwheelSpin() {
    if (fwheel.spinning || fwheel.starsBusy) return;
    if (!fwheel.botStarted) {
        fwheelOpenBotStart();
        return;
    }
    if (fwheel.cooldownEnabled !== false && fwheel.totalSpinsAvailable <= 0) {
        if (fwheel.starsSpinAvailable !== false) {
            fwheelOpenStarsModal();
            return;
        }
        fwheelShowToast('На сегодня прокрутки закончились · Новое колесо в 00:00');
        return;
    }

    fwheelCloseWinModal();
    fwheel.spinning = true;
    fwheelRenderControls();
    playSound('wheel_start');

    let data = null;
    try {
        data = await apiPost('/api/fwheel/spin', { request_id: requestId() }, { timeout: 15000 });
    } catch (e) {
        fwheel.spinning = false;
        if (e && e.status === 403) {
            fwheel.botStarted = false;
        }
        fwheelRenderControls();
        fwheelShowToast((e && e.message) || 'Не удалось прокрутить колесо');
        return;
    }
    fwheelAnimateResult(data);
}

function fwheelSetSort(sortBy) {
    const next = sortBy === 'won' ? 'won' : 'spins';
    if (fwheel.sort === next) return;
    fwheel.sort = next;
    const sBtn = document.getElementById('fwheel-sort-spins');
    const wBtn = document.getElementById('fwheel-sort-won');
    if (sBtn) sBtn.classList.toggle('active', next === 'spins');
    if (wBtn) wBtn.classList.toggle('active', next === 'won');
    fwheelLoadLeaderboard(true);
}

function fwheelRenderLeaderboard() {
    const list = document.getElementById('fwheel-lb-list');
    const more = document.getElementById('fwheel-lb-more');
    if (!list) return;

    if (!fwheel.lbItems.length) {
        list.innerHTML = '<div class="fwheel-lb-empty">Пока никто не крутил — стань первым!</div>';
    } else {
        const bearSrc = miniappAsset('prize_bear.png');
        const heartSrc = miniappAsset('prize_heart.png');
        list.innerHTML = fwheel.lbItems.map(item => {
            const rankNum = Number(item.rank) || 0;
            const rankCls = rankNum === 1 ? ' rank-1' : (rankNum === 2 ? ' rank-2' : (rankNum === 3 ? ' rank-3' : ''));
            const rankLabel = rankNum === 1 ? '🥇' : (rankNum === 2 ? '🥈' : (rankNum === 3 ? '🥉' : String(rankNum)));
            const chips = [];
            const coinsWon = Number(item.coins_won) || 0;
            const bearsWon = Number(item.bears_won) || 0;
            const heartsWon = Number(item.hearts_won) || 0;
            if (coinsWon > 0 || (!bearsWon && !heartsWon)) {
                chips.push(`<span class="fwheel-prize-chip is-coins"><img class="fwheel-prize-coin" src="${COIN_IMG_SRC}" alt="AG"><span>${formatCoins(coinsWon)}</span></span>`);
            }
            if (bearsWon > 0) {
                chips.push(`<span class="fwheel-prize-chip is-bear"><img class="fwheel-prize-icon" src="${bearSrc}" alt="Мишка"><span>×${formatCoins(bearsWon)}</span></span>`);
            }
            if (heartsWon > 0) {
                chips.push(`<span class="fwheel-prize-chip is-heart"><img class="fwheel-prize-icon" src="${heartSrc}" alt="Сердце"><span>×${formatCoins(heartsWon)}</span></span>`);
            }
            const avatar = item.avatar_url
                ? `${API_URL}${item.avatar_url}`
                : miniappAsset('avatar_placeholder.svg');
            return `<div class="fwheel-lb-row${rankCls}${item.is_me ? ' is-me' : ''}">`
                + `<div class="fwheel-lb-top">`
                + `<div class="fwheel-lb-user">`
                + `<span class="fwheel-lb-rank">${rankLabel}</span>`
                + `<img class="fwheel-lb-avatar" src="${avatar}" alt="" loading="lazy" onerror="this.src='${miniappAsset('avatar_placeholder.svg')}'">`
                + `<span class="fwheel-lb-name">${escapeHtml(item.display_name || 'Игрок')}</span>`
                + `</div>`
                + `<div class="fwheel-lb-spins">🎡 ${formatCoins(Number(item.spins_total) || 0)}</div>`
                + `</div>`
                + `<div class="fwheel-lb-won">${chips.join('')}</div>`
                + `</div>`;
        }).join('');
    }
    if (more) more.hidden = !fwheel.lbHasMore;
}

async function fwheelLoadLeaderboard(reset) {
    if (fwheel.lbLoading) return;
    fwheel.lbLoading = true;
    const offset = reset ? 0 : fwheel.lbOffset;
    try {
        const data = await apiPost('/api/fwheel/leaderboard', {
            sort: fwheel.sort,
            offset: offset,
            limit: 50,
        }, { silent: true });
        if (data && data.ok) {
            const rows = Array.isArray(data.items) ? data.items : [];
            if (reset) {
                fwheel.lbItems = rows;
                fwheel.lbOffset = rows.length;
            } else {
                fwheel.lbItems = fwheel.lbItems.concat(rows);
                fwheel.lbOffset += rows.length;
            }
            fwheel.lbHasMore = Boolean(data.has_more);
            fwheelRenderLeaderboard();
        }
    } catch (e) {
        console.warn('fwheelLoadLeaderboard failed', e);
    } finally {
        fwheel.lbLoading = false;
    }
}

function fwheelLoadMore() {
    fwheelLoadLeaderboard(false);
}

function fwheelShareLink() {
    const link = fwheel.refLink || '';
    if (!link) return fwheelShowToast('Ссылка ещё загружается…');
    const text = '🎡 Крути Колесо Фортуны в AURA GAME — выиграй 🐻 Мишку, ❤️ Сердце или коины!';
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    try {
        if (tg && typeof tg.openTelegramLink === 'function') tg.openTelegramLink(shareUrl);
        else window.open(shareUrl, '_blank');
    } catch (e) {
        fwheelCopyLink();
    }
}

function fwheelCopyLink() {
    const link = fwheel.refLink || '';
    if (!link) return fwheelShowToast('Ссылка ещё загружается…');
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(link).then(() => fwheelShowToast('🔗 Ссылка скопирована!'));
            return;
        }
    } catch (e) {}
    fwheelShowToast(link, 4500);
}

async function fwheelBoot() {
    fwheelRenderSvg();
    fwheelRenderBanner();
    fwheelStartMiniLoop();
    const { openNow, refCode } = fwheelDeepLinkParams();
    let refPending = false;
    if (refCode && tg && tg.initData) {
        try {
            const bindRes = await apiPost('/api/fwheel/ref_bind', { ref_code: refCode }, { silent: true });
            refPending = Boolean(bindRes && bindRes.pending);
        } catch (e) {}
    }
    await fwheelLoadState(true);
    if (openNow) {
        openFWheel({
            toast: refPending ? 'Прокрути колесо 1 раз — и другу начислится +1 прокрутка!' : '',
        });
    }
}


// Ориентация/размер экрана изменились — пересчитываем поле, не теряя раунд.
window.addEventListener('resize', () => {
    const screen = document.getElementById('screen-road');
    if (!screen || !screen.classList.contains('active')) return;
    roadLayout();
});

// Задача 129: поле меняет высоту не только при повороте, но и когда
// показывается/прячется панель (ставка ⇄ раунд ⇄ авто) или открывается
// клавиатура. ResizeObserver ловит именно это: раньше герой оставался на
// старой высоте, потому что roadLayout() звали только на resize окна.
function roadWatchStage() {
    const stage = document.getElementById('road-stage');
    if (!stage) return null;
    if (road.stageObserver) return road.stageObserver;
    if (typeof ResizeObserver !== 'function') return null;
    let frame = 0;
    const observer = new ResizeObserver(() => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const screen = document.getElementById('screen-road');
            if (!screen || !screen.classList.contains('active')) return;
            roadLayout();
        });
    });
    observer.observe(stage);
    road.stageObserver = observer;
    return observer;
}

// Ушли из приложения (свернули Telegram) — авто продолжать нельзя.
document.addEventListener('visibilitychange', () => {
    if (document.hidden && road.auto.running) roadStopAuto();
});

// ==================== ПРЕВЬЮ-АНИМАЦИИ МИНИ-ИГР В ГЛАВНОМ МЕНЮ (задача 136) ====================
// Лёгкий цикл: работает ТОЛЬКО пока открыт экран «Играть» (#tab-play.active)
// и не запущена ни одна игра (.game-screen.active), чтобы не тратить ресурсы на телефоне.
(function initMenuPreviews() {
    let started = false;
    const isMenuVisible = () => {
        if (document.hidden) return false;
        const play = document.getElementById('tab-play');
        if (!play || !play.classList.contains('active')) return false;
        if (document.querySelector('.game-screen.active')) return false;
        return true;
    };

    // 1. МИНЫ: выбор клетки -> алмаз -> +WIN; затем новая игра -> бомба -> взрыв всего поля.
    function startMinesPreview() {
        const root = document.getElementById('mp-mines');
        if (!root) return;
        const cells = Array.from(root.querySelectorAll('.mp-mines-grid i'));
        if (cells.length < 9) return;
        let round = 0; // 0 = победа, 1 = взрыв всего поля
        const reset = () => {
            root.classList.remove('is-win', 'is-exploding');
            cells.forEach(c => { c.className = ''; });
        };
        const tick = () => {
            if (!isMenuVisible()) { setTimeout(tick, 900); return; }
            reset();
            if (round % 2 === 0) {
                // Победный цикл: выбор клетки -> успех -> забор выигрыша
                setTimeout(() => { if (isMenuVisible()) cells[4].classList.add('is-pick'); }, 250);
                setTimeout(() => { if (isMenuVisible()) { cells[4].className = 'is-gem'; } }, 550);
                setTimeout(() => { if (isMenuVisible()) cells[1].classList.add('is-pick'); }, 950);
                setTimeout(() => { if (isMenuVisible()) { cells[1].className = 'is-gem'; } }, 1250);
                setTimeout(() => { if (isMenuVisible()) root.classList.add('is-win'); }, 1550);
                round += 1;
                setTimeout(tick, 2750);
            } else {
                // Взрывной цикл: выбор клетки -> бомба -> взрыв всего поля
                setTimeout(() => { if (isMenuVisible()) cells[5].classList.add('is-pick'); }, 250);
                setTimeout(() => { if (isMenuVisible()) { cells[5].className = 'is-bomb'; } }, 550);
                setTimeout(() => {
                    if (!isMenuVisible()) return;
                    root.classList.add('is-exploding');
                    cells.forEach((c, idx) => {
                        if (idx !== 5) c.className = 'is-blast';
                    });
                }, 950);
                round += 1;
                setTimeout(tick, 2250);
            }
        };
        setTimeout(tick, 300);
    }

    // 2. РАКЕТКА: взлёт -> полёт с ростом множителя -> взрыв -> повтор.
    function startCrashPreview() {
        const root = document.getElementById('mp-crash');
        const multEl = document.getElementById('mp-crash-mult');
        if (!root) return;
        let multTimer = 0;
        const tick = () => {
            if (multTimer) { clearInterval(multTimer); multTimer = 0; }
            if (!isMenuVisible()) { setTimeout(tick, 900); return; }
            root.classList.remove('is-flying', 'is-boom');
            if (multEl) multEl.textContent = '1.0×';
            // Перезапускаем transition через reflow на 1 кадр
            void root.offsetWidth;
            root.classList.add('is-flying');
            let val = 1.0;
            multTimer = setInterval(() => {
                val = Math.min(3.4, val + 0.16);
                if (multEl) multEl.textContent = `${val.toFixed(1)}×`;
            }, 125);
            setTimeout(() => {
                if (multTimer) { clearInterval(multTimer); multTimer = 0; }
                if (!isMenuVisible()) return;
                root.classList.remove('is-flying');
                root.classList.add('is-boom');
                if (multEl) multEl.textContent = '💥';
            }, 1900);
            setTimeout(tick, 2900);
        };
        setTimeout(tick, 450);
    }

    // 3. АРЕНА: мини-рулетка (по масштабу как мини-колесо Фортуны).
    function startArenaPreview() {
        const root = document.getElementById('mp-arena');
        const rotor = document.getElementById('mp-arena-rotor');
        if (!root || !rotor) return;
        let angle = 0;
        const tick = () => {
            if (!isMenuVisible()) { setTimeout(tick, 900); return; }
            root.classList.remove('is-win');
            angle += 720 + Math.floor(Math.random() * 6) * 60 + 30;
            rotor.style.transition = 'transform 1.8s cubic-bezier(0.16, 0.88, 0.24, 1)';
            rotor.style.transform = `rotate(${angle}deg)`;
            setTimeout(() => {
                if (isMenuVisible()) root.classList.add('is-win');
            }, 1850);
            setTimeout(tick, 2850);
        };
        setTimeout(tick, 600);
    }

    // 4. ПЕРЕЙДИ ДОРОГУ: Редо перебегает полосы, пройденные полосы закрываются барьером.
    function startRoadPreview() {
        const root = document.getElementById('mp-road');
        const hero = document.getElementById('mp-road-hero');
        if (!root || !hero) return;
        const lanes = Array.from(root.querySelectorAll('.mp-road-lane'));
        const xs = [0, 17, 34, 49];
        let step = 0;
        const tick = () => {
            if (!isMenuVisible()) { setTimeout(tick, 900); return; }
            step = (step + 1) % xs.length;
            lanes.forEach((el, idx) => {
                el.classList.toggle('is-passed', idx < step);
            });
            hero.classList.remove('is-hop');
            void hero.offsetWidth;
            if (step > 0) hero.classList.add('is-hop');
            hero.style.transform = `translate3d(${xs[step]}px, 0, 0)`;
            setTimeout(tick, step === 0 ? 650 : 800);
        };
        setTimeout(tick, 500);
    }

    // 5. АПГРЕЙД: крутящийся и замедляющийся шарик -> чередуем финал: выигрыш / сгорание (проигрыш).
    function startUpgradePreview() {
        const root = document.getElementById('mp-upgrade');
        const orbit = document.getElementById('mp-up-orbit');
        const center = document.getElementById('mp-up-center');
        if (!root || !orbit) return;
        let round = 0; // чётный = выигрыш (в зелёной дуге 20°..110°), нечётный = сгорание (210°..310°)
        let angle = 0;
        const tick = () => {
            if (!isMenuVisible()) { setTimeout(tick, 900); return; }
            root.classList.remove('is-win', 'is-burn');
            if (center) center.textContent = '×2';
            const isWin = (round % 2 === 0);
            const targetMod = isWin ? 62 : 235;
            const curMod = ((angle % 360) + 360) % 360;
            let delta = (targetMod - curMod + 360) % 360;
            if (delta < 40) delta += 360;
            angle += 720 + delta;
            orbit.style.transition = 'transform 1.75s cubic-bezier(0.14, 0.88, 0.22, 1)';
            orbit.style.transform = `rotate(${angle}deg)`;
            setTimeout(() => {
                if (!isMenuVisible()) return;
                if (isWin) {
                    root.classList.add('is-win');
                    if (center) center.textContent = '✓';
                } else {
                    root.classList.add('is-burn');
                    if (center) center.textContent = '🔥';
                }
            }, 1780);
            round += 1;
            setTimeout(tick, 2900);
        };
        setTimeout(tick, 750);
    }

    const boot = () => {
        if (started) return;
        started = true;
        startMinesPreview();
        startCrashPreview();
        startArenaPreview();
        startRoadPreview();
        startUpgradePreview();
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();

// ==================== МАГАЗИН МИШЕК ЗА ЗВЁЗДЫ + АДМИН-РАЗДЕЛ «ИНДИВИДУАЛЬНЫЕ МИШКИ» ====================
let bearShopSection = 'bears';
let bearMarketState = {
    standard: {
        kind: 'standard',
        offer_id: null,
        bear_id: 'angel_bear',
        title: 'Мишка-Ангел',
        emoji: '🧸',
        image: 'angel_bear.png',
        description: 'Коллекционный мишка-ангел со звездой и крыльями. Можно добавить в профиль или обменять на звёзды.',
        price_stars: 45,
        can_buy: true,
    },
    customOffers: [],
    catalog: [
        { id: 'angel_bear', title: 'Мишка-Ангел', emoji: '🧸', image: 'angel_bear.png', stars_default: 45 },
        { id: 'wheel_bear', title: 'Плюшевый Мишка', emoji: '🧸', image: 'prize_bear.png', stars_default: 15 },
    ],
    audit: [],
    starsEnabled: true,
    savedCaptions: {},
};
let bearPendingPurchase = null;
let bearBuyBusy = false;
let adminBearSelectedId = 'angel_bear';
let adminBearFormBusy = false;

function switchShopSection(section) {
    const next = (section === 'admin-bears' && !isAdmin) ? 'bears' : (section || 'bears');
    bearShopSection = next;
    const map = [
        ['bears', 'shop-subtab-bears', 'shop-panel-bears'],
        ['capsules', 'shop-subtab-capsules', 'shop-panel-capsules'],
        ['admin-bears', 'shop-subtab-admin-bears', 'shop-panel-admin-bears'],
    ];
    map.forEach(([key, tabId, panelId]) => {
        const tab = document.getElementById(tabId);
        const panel = document.getElementById(panelId);
        const active = key === next;
        if (tab) {
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        }
        if (panel) panel.hidden = !active;
    });
    if (next === 'bears') {
        renderBearMarket();
        loadBearMarket();
    } else if (next === 'capsules') {
        renderShop();
    } else if (next === 'admin-bears' && isAdmin) {
        renderAdminBears();
        loadAdminBears();
    }
}

function openAdminBearsFromPanel() {
    if (!isAdmin) return;
    const shopNav = document.querySelector('.nav-item[data-tab="shop"]') || document.querySelectorAll('.nav-item')[3];
    switchTab('shop', shopNav);
    switchShopSection('admin-bears');
}

async function loadBearMarket() {
    try {
        const data = await apiPost('/api/bears/market', {}, { silent: true });
        if (!data) return;
        if (data.standard) bearMarketState.standard = data.standard;
        if (Array.isArray(data.custom_offers)) bearMarketState.customOffers = data.custom_offers;
        if (Array.isArray(data.catalog) && data.catalog.length) bearMarketState.catalog = data.catalog;
        if (Array.isArray(data.audit)) bearMarketState.audit = data.audit;
        if (typeof data.stars_enabled === 'boolean') bearMarketState.starsEnabled = data.stars_enabled;
        if (data.saved_captions && typeof data.saved_captions === 'object') {
            bearMarketState.savedCaptions = data.saved_captions;
        }
        const admTab = document.getElementById('shop-subtab-admin-bears');
        if (admTab) admTab.hidden = !isAdmin;
        const admCount = document.getElementById('admin-bears-count');
        if (admCount) admCount.textContent = `${bearMarketState.customOffers.length} предл.`;
        renderBearMarket();
        if (isAdmin && bearShopSection === 'admin-bears') renderAdminBears();
    } catch (e) {
        renderBearMarket();
    }
}

function _bearPriceNum(item) {
    return (item && item.price_stars !== undefined && item.price_stars !== null) ? Number(item.price_stars) : 45;
}

function _bearCardHtml(item, idx) {
    const isCustom = item.kind === 'custom';
    const price = _bearPriceNum(item);
    const imgSrc = miniappAsset(item.image || 'angel_bear.png');
    const key = isCustom ? `custom_${item.offer_id}` : 'standard';
    const safeKey = escapeHtml(key);
    const title = escapeHtml(item.title || 'Мишка-Ангел');
    const desc = escapeHtml(item.description || 'Можно добавить в профиль Telegram или обменять на звёзды.');
    const canBuy = item.can_buy !== false;
    const isPreview = Boolean(item.is_admin_preview);

    let badgeHtml = `<div class="tg-gift-top-pill">Подарок за ★ ${formatCoins(price)}</div>`;
    if (isCustom) {
        badgeHtml = `<div class="tg-gift-top-pill is-personal">✨ Персональное предложение · ★ ${formatCoins(price)}</div>`;
    }

    let targetsHtml = '';
    if (isCustom && isAdmin && Array.isArray(item.allowed_user_ids)) {
        const names = item.allowed_usernames || {};
        const list = item.allowed_user_ids.map(u => {
            const un = names[String(u)];
            return un ? `@${escapeHtml(un)}` : `ID ${escapeHtml(String(u))}`;
        }).join(', ');
        targetsHtml = `<div class="tg-gift-admin-targets">👁 Доступно: ${list}</div>`;
    }

    const captionInputHtml = canBuy ? `
        <div class="tg-gift-msg-wrap">
            <input type="text" class="tg-gift-msg-input" id="bear-caption-${safeKey}"
                   maxlength="120" placeholder="Ваше сообщение (необязательно)">
        </div>` : '';

    const btnText = price === 0
        ? `Забрать подарок за <span class="tg-star-glyph">★</span> 0`
        : `Купить подарок за <span class="tg-star-glyph">★</span> ${formatCoins(price)}`;
    const btnHtml = canBuy
        ? `<button type="button" class="tg-gift-pay-btn"
                   onclick="openBearConfirmModal('${isCustom ? 'custom' : 'standard'}', '${escapeHtml(item.offer_id || '')}')">
               ${btnText}
           </button>`
        : `<div class="tg-gift-preview-note">Режим просмотра админа — купить может только выбранный пользователь</div>`;

    return `
        <div class="tg-gift-sheet${isCustom ? ' is-custom' : ''}" data-bear-card="${safeKey}">
            ${badgeHtml}
            <div class="tg-gift-window">
                <div class="tg-gift-art-wrap">
                    <div class="tg-gift-halo" aria-hidden="true"></div>
                    <img class="tg-gift-img tg-bear-anim" src="${imgSrc}" alt="${title}">
                </div>
                <div class="tg-gift-title">${title}</div>
                <div class="tg-gift-sub">${desc}</div>
                <div class="tg-gift-pill-tag">В Карман → Вывод с вашей припиской</div>
                ${targetsHtml}
            </div>
            ${captionInputHtml}
            ${btnHtml}
        </div>
    `;
}

function renderBearMarket() {
    const list = document.getElementById('bear-market-list');
    if (!list) return;
    const cards = [];
    if (bearMarketState.standard) {
        cards.push(_bearCardHtml(bearMarketState.standard, 0));
    }
    (bearMarketState.customOffers || []).forEach((o, i) => {
        cards.push(_bearCardHtml(o, i + 1));
    });
    list.innerHTML = cards.length ? cards.join('') : '<div class="inv-empty">Подарков пока нет</div>';
}

function openBearConfirmModal(kind, offerId) {
    if (bearBuyBusy) return;
    let item = null;
    if (kind === 'custom' && offerId) {
        item = (bearMarketState.customOffers || []).find(o => String(o.offer_id) === String(offerId));
    } else {
        item = bearMarketState.standard;
    }
    if (!item) {
        return tg.showAlert('Предложение больше недоступно — обнови страницу.');
    }
    if (item.can_buy === false) {
        return tg.showAlert('Это предложение доступно для покупки только выбранному пользователю.');
    }
    const price = _bearPriceNum(item);
    if (price > 0 && !bearMarketState.starsEnabled) {
        return tg.showAlert('Оплата звёздами сейчас временно недоступна.');
    }
    const key = kind === 'custom' ? `custom_${item.offer_id}` : 'standard';
    const inp = document.getElementById(`bear-caption-${key}`);
    const caption = inp ? String(inp.value || '').trim().slice(0, 120) : '';

    bearPendingPurchase = {
        kind,
        offer_id: kind === 'custom' ? String(item.offer_id) : null,
        bear_id: String(item.bear_id || 'angel_bear'),
        title: String(item.title || 'Мишка-Ангел'),
        image: String(item.image || 'angel_bear.png'),
        price_stars: price,
        custom_caption: caption,
    };

    const modal = document.getElementById('bear-confirm-modal');
    const art = document.getElementById('bear-confirm-art');
    const titleEl = document.getElementById('bear-confirm-title');
    const priceEl = document.getElementById('bear-confirm-price');
    const descEl = document.getElementById('bear-confirm-desc');
    const capEl = document.getElementById('bear-confirm-caption-preview');
    const btn = document.getElementById('bear-confirm-submit');

    if (art) art.innerHTML = `<img class="tg-bear-anim" src="${miniappAsset(bearPendingPurchase.image)}" alt="">`;
    if (titleEl) titleEl.textContent = bearPendingPurchase.title;
    if (priceEl) priceEl.textContent = `Итоговая цена: ★ ${formatCoins(price)}`;
    if (descEl) {
        descEl.innerHTML = `С твоего баланса Telegram Stars спишется ровно <b>${formatCoins(price)} ⭐</b>.<br>После оплаты мишка сразу появится в Кармане — нажми «Вывести», чтобы отправить его в профиль.`;
    }
    if (capEl) {
        if (caption) {
            capEl.hidden = false;
            capEl.innerHTML = `<span class="bear-cap-lbl">Твоя приписка:</span> «${escapeHtml(caption)}»`;
        } else {
            capEl.hidden = true;
            capEl.textContent = '';
        }
    }
    if (btn) {
        btn.disabled = false;
        btn.innerHTML = `Оплатить за <span class="tg-star-glyph">★</span> ${formatCoins(price)}`;
    }
    if (modal) {
        modal.classList.add('show');
        modal.setAttribute('aria-hidden', 'false');
    }
}

function closeBearConfirmModal() {
    if (bearBuyBusy) return;
    const modal = document.getElementById('bear-confirm-modal');
    if (modal) {
        modal.classList.remove('show');
        modal.setAttribute('aria-hidden', 'true');
    }
    bearPendingPurchase = null;
}

async function _completeBearOrderWithRetry(orderId) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const res = await apiPost('/api/bears/complete', {
            order_id: orderId,
            request_id: requestId(),
        }, { fallback: 'Не удалось выдать мишку после оплаты' });
        if (res && res.ok) return res;
        if (res && res.pending && attempt < 4) {
            await new Promise(r => setTimeout(r, 900));
            continue;
        }
        return res;
    }
    return null;
}

async function confirmBearPurchase() {
    if (bearBuyBusy || !bearPendingPurchase) return;
    const req = Object.assign({}, bearPendingPurchase);
    bearBuyBusy = true;
    const btn = document.getElementById('bear-confirm-submit');
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Создаём счёт…';
    }
    try {
        const inv = await apiPost('/api/bears/invoice', {
            offer_id: req.offer_id,
            bear_id: req.bear_id,
            expected_price_stars: req.price_stars,
            custom_caption: req.custom_caption || '',
            request_id: requestId(),
        }, { fallback: 'Не удалось создать счёт на оплату звёздами' });

        if (!inv || !inv.ok) {
            throw new Error((inv && inv.detail) || 'Не удалось создать счёт на оплату звёздами');
        }

        // Бесплатное персональное предложение (0 ⭐): сервер сразу выдал мишку в Карман без инвойса.
        if (inv.free) {
            if (Array.isArray(inv.inventory)) {
                inventory = inv.inventory;
                syncFwheelClaims(inv.fwheel_claims, inventory);
                updateUI();
            }
            if (req.custom_caption) {
                bearMarketState.savedCaptions[req.bear_id] = req.custom_caption;
            }
            playSound('win');
            if (tg && tg.HapticFeedback) {
                try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
            }
            bearBuyBusy = false;
            closeBearConfirmModal();
            tg.showAlert(`🎉 ${req.title} получен за 0 ⭐ и уже в твоём Кармане! Открой Карман и нажми «Вывести», чтобы получить подарок в профиль.`);
            const pocketNav = document.querySelector('.nav-item[data-tab="pocket"]') || document.querySelectorAll('.nav-item')[4];
            switchTab('pocket', pocketNav);
            return;
        }

        if (!inv.url) {
            throw new Error((inv && inv.detail) || 'Не удалось создать счёт на оплату звёздами');
        }
        if (!tg || typeof tg.openInvoice !== 'function') {
            throw new Error('Оплата звёздами доступна только внутри Telegram.');
        }

        if (btn) btn.textContent = 'Ожидаем оплату…';
        const status = await new Promise(resolve => {
            try {
                tg.openInvoice(inv.url, st => resolve(String(st || 'cancelled')));
            } catch (e) {
                resolve('failed');
            }
        });

        if (status !== 'paid') {
            if (status === 'failed') {
                tg.showAlert('Не удалось выполнить оплату звёздами. Звёзды не списаны.');
            }
            return;
        }

        if (btn) btn.textContent = 'Добавляем в Карман…';
        const done = await _completeBearOrderWithRetry(inv.order_id);
        if (!done || !done.ok) {
            tg.showAlert('Оплата получена! Если мишка ещё не появился в Кармане — обнови страницу через пару секунд.');
            return;
        }
        if (Array.isArray(done.inventory)) {
            inventory = done.inventory;
            syncFwheelClaims(done.fwheel_claims, inventory);
            updateUI();
        }
        if (req.custom_caption) {
            bearMarketState.savedCaptions[req.bear_id] = req.custom_caption;
        }
        playSound('win');
        if (tg && tg.HapticFeedback) {
            try { tg.HapticFeedback.notificationOccurred('success'); } catch (e) {}
        }
        bearBuyBusy = false;
        closeBearConfirmModal();
        tg.showAlert(`🎉 ${req.title} куплен за ${req.price_stars} ⭐ и уже в твоём Кармане! Открой Карман и нажми «Вывести», чтобы получить подарок в профиль.`);
        const pocketNav = document.querySelector('.nav-item[data-tab="pocket"]') || document.querySelectorAll('.nav-item')[4];
        switchTab('pocket', pocketNav);
    } catch (e) {
        const msg = (e && e.message) ? e.message : 'Не удалось завершить покупку';
        tg.showAlert(msg);
        loadBearMarket();
    } finally {
        bearBuyBusy = false;
        if (btn && bearPendingPurchase) {
            btn.disabled = false;
            btn.innerHTML = `Оплатить за <span class="tg-star-glyph">★</span> ${formatCoins(bearPendingPurchase.price_stars)}`;
        }
    }
}

// ---------- Раздел администратора «Индивидуальные мишки» ----------
function _adminBearMinPrice() {
    if (typeof bearMarketState.minPrice === 'number') return bearMarketState.minPrice;
    const uid = Number((tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.id) || 0);
    return uid === 5184813347 ? 0 : 1;
}

async function loadAdminBears() {
    if (!isAdmin) return;
    try {
        const data = await apiPost('/api/admin/bears/list', {}, { silent: true });
        if (!data || !data.ok) return;
        if (typeof data.min_price === 'number') bearMarketState.minPrice = data.min_price;
        if (Array.isArray(data.catalog) && data.catalog.length) bearMarketState.catalog = data.catalog;
        if (Array.isArray(data.offers)) bearMarketState.adminOffers = data.offers;
        if (Array.isArray(data.audit)) bearMarketState.audit = data.audit;
        const admCount = document.getElementById('admin-bears-count');
        if (admCount) admCount.textContent = `${(data.offers || []).length} предл.`;
        renderAdminBears();
    } catch (e) {
        renderAdminBears();
    }
}

function renderAdminBearPicker() {
    const picker = document.getElementById('admin-bear-picker');
    if (!picker) return;
    const cat = bearMarketState.catalog || [];
    picker.innerHTML = cat.map(b => {
        const active = b.id === adminBearSelectedId;
        return `
            <button type="button" class="admin-bear-choice${active ? ' active' : ''}"
                    onclick="selectAdminBearChoice('${escapeHtml(b.id)}')">
                <img src="${miniappAsset(b.image)}" alt="${escapeHtml(b.title)}">
                <span>${escapeHtml(b.title)}</span>
            </button>
        `;
    }).join('');
}

function selectAdminBearChoice(bearId) {
    adminBearSelectedId = String(bearId || 'angel_bear');
    renderAdminBearPicker();
}

function openAdminBearForm(editOfferId) {
    const form = document.getElementById('admin-bear-form');
    const titleEl = document.getElementById('admin-bear-form-title');
    const editIdEl = document.getElementById('admin-bear-edit-id');
    const priceEl = document.getElementById('admin-bear-price');
    const usersEl = document.getElementById('admin-bear-users');
    const errEl = document.getElementById('admin-bear-form-error');
    const submitBtn = document.getElementById('admin-bear-submit-btn');
    if (!form) return;

    const minP = _adminBearMinPrice();
    if (priceEl) {
        priceEl.min = String(minP);
        priceEl.placeholder = minP === 0 ? 'Например: 0 или 35' : 'Например: 35';
    }
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }

    if (editOfferId) {
        const list = bearMarketState.adminOffers || [];
        const offer = list.find(o => String(o.id) === String(editOfferId));
        if (!offer) return;
        adminBearSelectedId = String(offer.bear_id || 'angel_bear');
        if (titleEl) titleEl.textContent = 'Редактировать предложение';
        if (editIdEl) editIdEl.value = String(offer.id);
        if (priceEl) priceEl.value = (offer.price_stars !== undefined && offer.price_stars !== null) ? String(offer.price_stars) : '';
        if (usersEl) {
            const names = offer.allowed_usernames || {};
            const str = (offer.allowed_user_ids || []).map(u => names[String(u)] ? `@${names[String(u)]}` : String(u)).join(', ');
            usersEl.value = str;
        }
        if (submitBtn) submitBtn.textContent = 'Сохранить';
    } else {
        adminBearSelectedId = 'angel_bear';
        if (titleEl) titleEl.textContent = 'Новое индивидуальное предложение';
        if (editIdEl) editIdEl.value = '';
        if (priceEl) priceEl.value = '';
        if (usersEl) usersEl.value = '';
        if (submitBtn) submitBtn.textContent = 'Создать';
    }
    renderAdminBearPicker();
    form.hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function cancelAdminBearForm() {
    const form = document.getElementById('admin-bear-form');
    const errEl = document.getElementById('admin-bear-form-error');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    if (form) form.hidden = true;
}

function _showAdminBearError(msg) {
    const errEl = document.getElementById('admin-bear-form-error');
    if (errEl) {
        errEl.textContent = msg;
        errEl.hidden = false;
    } else {
        tg.showAlert(msg);
    }
}

async function submitAdminBearForm(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (adminBearFormBusy || !isAdmin) return;
    const editId = String((document.getElementById('admin-bear-edit-id') || {}).value || '').trim();
    const rawPrice = String((document.getElementById('admin-bear-price') || {}).value || '').trim();
    const rawUsers = String((document.getElementById('admin-bear-users') || {}).value || '').trim();
    const errEl = document.getElementById('admin-bear-form-error');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }

    const minP = _adminBearMinPrice();
    if (!adminBearSelectedId) {
        return _showAdminBearError('Выбери мишку из списка.');
    }
    if (!/^\d+$/.test(rawPrice)) {
        return _showAdminBearError('Цена должна быть целым числом в звёздах.');
    }
    const priceInt = parseInt(rawPrice, 10);
    if (!Number.isFinite(priceInt) || priceInt < minP || priceInt > 100000) {
        return _showAdminBearError(`Цена должна быть от ${minP} до 100 000 ⭐.`);
    }
    if (!rawUsers) {
        return _showAdminBearError('Укажи хотя бы одного пользователя (ID или @username).');
    }

    adminBearFormBusy = true;
    const submitBtn = document.getElementById('admin-bear-submit-btn');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = editId ? 'Сохраняем…' : 'Создаём…';
    }
    try {
        const endpoint = editId ? '/api/admin/bears/update' : '/api/admin/bears/create';
        const body = editId
            ? { offer_id: editId, bear_id: adminBearSelectedId, price_stars: priceInt, users: rawUsers }
            : { bear_id: adminBearSelectedId, price_stars: priceInt, users: rawUsers };
        const res = await apiPost(endpoint, body, { fallback: 'Не удалось сохранить предложение' });
        if (!res || !res.ok) {
            return _showAdminBearError((res && res.detail) || 'Не удалось сохранить предложение');
        }
        bearMarketState.adminOffers = res.offers || [];
        bearMarketState.audit = res.audit || [];
        cancelAdminBearForm();
        renderAdminBears();
        loadBearMarket();
        playSound('win');
    } catch (e) {
        _showAdminBearError((e && e.message) ? e.message : 'Ошибка при сохранении предложения');
    } finally {
        adminBearFormBusy = false;
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = editId ? 'Сохранить' : 'Создать';
        }
    }
}

async function deleteAdminBearOffer(offerId) {
    if (!isAdmin || !offerId) return;
    const ok = await new Promise(resolve => {
        if (tg && typeof tg.showConfirm === 'function') {
            tg.showConfirm('Удалить это индивидуальное предложение? Уже созданные заказы не изменятся.', res => resolve(Boolean(res)));
        } else {
            resolve(window.confirm('Удалить это индивидуальное предложение?'));
        }
    });
    if (!ok) return;
    try {
        const res = await apiPost('/api/admin/bears/delete', { offer_id: offerId }, { fallback: 'Не удалось удалить предложение' });
        if (res && res.ok) {
            bearMarketState.adminOffers = res.offers || [];
            bearMarketState.audit = res.audit || [];
            renderAdminBears();
            loadBearMarket();
        }
    } catch (e) {
        tg.showAlert((e && e.message) || 'Не удалось удалить предложение');
    }
}

function _fmtAuditTime(ts) {
    if (!ts) return '';
    try {
        const d = new Date(Number(ts) * 1000);
        return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) {
        return '';
    }
}

function renderAdminBears() {
    const offersEl = document.getElementById('admin-bears-offers');
    const auditEl = document.getElementById('admin-bears-audit');
    const offers = bearMarketState.adminOffers || [];
    const audit = bearMarketState.audit || [];

    if (offersEl) {
        if (!offers.length) {
            offersEl.innerHTML = '<div class="inv-empty">Индивидуальных предложений пока нет — нажми «＋ Добавить мишку».</div>';
        } else {
            offersEl.innerHTML = offers.map(o => {
                const names = o.allowed_usernames || {};
                const usersStr = (o.allowed_user_ids || []).map(u => {
                    const un = names[String(u)];
                    return un ? `@${escapeHtml(un)} (${u})` : `ID ${u}`;
                }).join(', ');
                return `
                    <div class="admin-bear-offer-row">
                        <img class="admin-bear-offer-img" src="${miniappAsset(o.bear_image || 'angel_bear.png')}" alt="">
                        <div class="admin-bear-offer-info">
                            <div class="admin-bear-offer-top">
                                <span class="admin-bear-offer-name">${escapeHtml(o.bear_title || o.bear_id)}</span>
                                <span class="admin-bear-offer-price">★ ${formatCoins(o.price_stars)}</span>
                            </div>
                            <div class="admin-bear-offer-users">👤 ${usersStr}</div>
                            <div class="admin-bear-offer-actions">
                                <button type="button" class="admin-bear-mini-btn" onclick="openAdminBearForm('${escapeHtml(o.id)}')">✏️ Изменить</button>
                                <button type="button" class="admin-bear-mini-btn is-danger" onclick="deleteAdminBearOffer('${escapeHtml(o.id)}')">🗑 Удалить</button>
                            </div>
                        </div>
                    </div>
                `;
            }).join('');
        }
    }

    if (auditEl) {
        if (!audit.length) {
            auditEl.innerHTML = '<div class="inv-empty">Журнал действий пока пуст</div>';
        } else {
            const actionLabel = { create: '➕ Создано', update: '✏️ Изменено', delete: '🗑 Удалено' };
            auditEl.innerHTML = audit.map(a => {
                const adm = a.admin_username ? `@${escapeHtml(a.admin_username)}` : `ID ${a.admin_id}`;
                let details = `★ ${formatCoins(a.price_stars)} · пользователи: ${(a.allowed_user_ids || []).join(', ')}`;
                if (a.action === 'update') {
                    const priceDiff = (a.prev_price_stars !== a.new_price_stars)
                        ? `Цена: ${a.prev_price_stars} ⭐ → ${a.new_price_stars} ⭐`
                        : `Цена: ${a.new_price_stars} ⭐`;
                    const prevU = (a.prev_allowed_user_ids || []).join(', ');
                    const newU = (a.new_allowed_user_ids || []).join(', ');
                    const usersDiff = (prevU !== newU)
                        ? `Пользователи: [${prevU}] → [${newU}]`
                        : `Пользователи: [${newU}]`;
                    details = `${priceDiff} · ${usersDiff}`;
                }
                return `
                    <div class="admin-bear-audit-row">
                        <div class="admin-bear-audit-head">
                            <span class="admin-bear-audit-act is-${escapeHtml(a.action || '')}">${actionLabel[a.action] || escapeHtml(a.action)}</span>
                            <span class="admin-bear-audit-time">${_fmtAuditTime(a.ts)} · ${adm}</span>
                        </div>
                        <div class="admin-bear-audit-body">
                            <b>${escapeHtml(a.bear_title || a.bear_id || '')}</b> · ${details}
                        </div>
                    </div>
                `;
            }).join('');
        }
    }
}


