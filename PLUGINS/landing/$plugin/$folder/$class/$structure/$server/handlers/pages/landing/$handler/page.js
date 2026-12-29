import DATA from './page-data.js';

export function mountPage(host) {
    const root = host.__shadowRoot__ || host;
    const ac = new AbortController();
    const realDoc = globalThis.document;
    const realWin = globalThis.window;
    realWin.__ODANT__ = DATA;
    const assetBase = String(host.$handler?.short || '').replace(/\/+$/, '') + '/~/assets/';
    for (const el of root.querySelectorAll('[src^="./assets/"], [href^="./assets/"]')) {
        const attr = el.hasAttribute('src') ? 'src' : 'href';
        el.setAttribute(attr, assetBase + el.getAttribute(attr).slice('./assets/'.length));
    }
    const byId = (id) => root.querySelector('[id="' + String(id).replace(/["\\]/g, '\\$&') + '"]');
    const document = {
        getElementById: byId,
        querySelector: (sel) => root.querySelector(sel),
        querySelectorAll: (sel) => Array.from(root.querySelectorAll(sel)),
        addEventListener: (type, fn, opts) => {
            if (opts && typeof opts === 'object') root.addEventListener(type, fn, { ...opts, signal: ac.signal });
            else root.addEventListener(type, fn, { signal: ac.signal });
        },
        removeEventListener: (type, fn, opts) => root.removeEventListener(type, fn, opts),
        createElement: (...a) => realDoc.createElement(...a),
        createElementNS: (...a) => realDoc.createElementNS(...a),
        get documentElement() { return host; },
        body: {
            setAttribute: (k, v) => host.setAttribute(k, v),
            getAttribute: (k) => host.getAttribute(k),
            appendChild: (el) => realDoc.body.appendChild(el),
            removeChild: (el) => realDoc.body.removeChild(el),
        },
        get cookie() { return realDoc.cookie; },
        set cookie(v) { realDoc.cookie = v; },
        get hidden() { return realDoc.hidden; },
        get fonts() { return realDoc.fonts; },
        get readyState() { return realDoc.readyState; },
        get title() { return realDoc.title; },
        set title(v) { realDoc.title = v; },
    };
    const window = new Proxy(realWin, {
        get(target, prop) {
            if (prop === 'scrollTo') return (...args) => host.scrollTo(...args);
            if (prop === 'scrollY') return host.scrollTop;
            if (prop === 'addEventListener') return (type, fn, opts) => {
                const o = opts && typeof opts === 'object' ? { ...opts, signal: ac.signal } : { signal: ac.signal };
                target.addEventListener(type, fn, o);
            };
            if (prop === 'removeEventListener') return (...args) => target.removeEventListener(...args);
            const v = target[prop];
            return typeof v === 'function' ? v.bind(target) : v;
        },
        set(target, prop, value) { target[prop] = value; return true; },
    });
/* ODANT-WORK — поведение витрины (без сборки и зависимостей) */
'use strict';

    const D = window.__ODANT__ || {};
    const NS = 'http://www.w3.org/2000/svg';
    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[ch]));
    const rub = (n) => Number(n || 0).toLocaleString('ru-RU') + ' ₽';
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const icon = (name, size = 18) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${(D.icons || {})[name] || ''}"/></svg>`;

    let REGIONS = (D.regions || []).slice();
    let currentUser = null;
    let currentStage = 'product';
    let requestedInitialStage = '';
    let selectedCode = null;
    let pendingAuthAction = null;
    let pendingAiQuestion = '';
    let pendingAiTitle = '';
    let consultantMountUid = '';
    let consultantMountPromise = null;
    let consultantMountSeq = 0;

    async function api(path, body, method, extraHeaders) {
        const headers = { ...(extraHeaders || {}) };
        if (body) headers['Content-Type'] = 'application/json';
        const res = await fetch(path, {
            method: method || (body ? 'POST' : 'GET'),
            headers: Object.keys(headers).length ? headers : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
        let data = {};
        try { data = await res.json(); } catch { /* пустой ответ */ }
        if (!res.ok)
            throw new Error(data.error || ('Ошибка ' + res.status));
        return data;
    }

    function getWorkUid() {
        return String(globalThis.WORK?.uid || '').trim();
    }
    function isLoggedIn() {
        return Boolean(getWorkUid());
    }
    function isUserReadyForOrders() {
        return Boolean(isLoggedIn() && currentUser && currentUser.ofertaAccepted);
    }

    /** Сохранить параметры приходящего сервера (hwid, serverName, returnUrl, bind) на время авторизации. */
    function readPendingServerParams() {
        const out = {};
        try {
            const sp = new URLSearchParams(location.search || '');
            const hwid = String(sp.get('hwid') || '').trim();
            const serverName = String(sp.get('serverName') || '').trim();
            const returnUrl = String(sp.get('returnUrl') || '').trim();
            const bind = String(sp.get('bind') || '').trim();
            if (hwid) out.hwid = hwid;
            if (serverName) out.serverName = serverName;
            if (returnUrl) out.returnUrl = returnUrl;
            if (bind) out.bind = bind;
            if (Object.keys(out).length) {
                sessionStorage.setItem('work.pending_server_link', JSON.stringify(out));
                return out;
            }
            const saved = JSON.parse(sessionStorage.getItem('work.pending_server_link') || 'null');
            if (saved && (saved.hwid || saved.serverName || saved.returnUrl || saved.bind)) return saved;
        } catch { /* ignore */ }
        return out;
    }
    const PENDING_CABINET_VIEW_KEY = 'work.pending_cabinet_view';
    const MY_SERVERS_VIEW = 'support/my-servers';
    const safeCabinetView = (raw) => {
        const v = String(raw || '').trim().replace(/^\/+|\/+$/g, '');
        return /^[A-Za-z0-9_\-/]+$/.test(v) ? v : '';
    };
    /** Запомнить целевое представление кабинета (`view`) из перехода «Открыть личный кабинет». */
    function readPendingCabinetView() {
        try {
            const sp = new URLSearchParams(location.search || '');
            const fromQuery = safeCabinetView(sp.get('view'));
            if (fromQuery) {
                sessionStorage.setItem(PENDING_CABINET_VIEW_KEY, fromQuery);
                return fromQuery;
            }
            return safeCabinetView(sessionStorage.getItem(PENDING_CABINET_VIEW_KEY));
        } catch { /* ignore */ }
        return '';
    }
    readPendingServerParams();
    const PENDING_CABINET_VIEW = readPendingCabinetView();

    /** Адрес личного кабинета пользователя WORK в explorer с открытым представлением формы ($user). */
    function cabinetExplorerUrl(uid = getWorkUid(), view = 'support') {
        const id = String(uid || '').trim();
        if (!id) return '';
        const pending = readPendingServerParams();
        const qs = new URLSearchParams();
        if (pending.hwid) qs.set('hwid', pending.hwid);
        if (pending.serverName) qs.set('serverName', pending.serverName);
        if (pending.returnUrl) qs.set('returnUrl', pending.returnUrl);
        if (pending.bind) qs.set('bind', pending.bind);
        const q = qs.toString();
        const cleanView = safeCabinetView(view);
        const viewPath = cleanView ? '/' + cleanView : '';
        const userSegment = encodeURI(id);
        return `/~/handlers//explorer/index.html${q ? '?' + q : ''}#/USERS/${userSegment}/~/handlers/pages/form${viewPath}`;
    }

    /** Адрес единого личного кабинета пользователя WORK — форма «Поддержка» ($user). */
    function userCabinetUrl(uid = getWorkUid()) {
        return cabinetExplorerUrl(uid, 'support');
    }
    /** Пришли ли по ссылке «Открыть личный кабинет» (view/hwid/returnUrl). */
    function hasPendingCabinetLink() {
        try {
            if (PENDING_CABINET_VIEW || readPendingCabinetView())
                return true;
            const pending = readPendingServerParams();
            return Boolean(pending.hwid || pending.returnUrl || pending.serverName || pending.bind);
        } catch { /* ignore */ }
        return false;
    }
    function goMyServers() {
        const view = readPendingCabinetView() || MY_SERVERS_VIEW;
        const url = cabinetExplorerUrl(getWorkUid(), view);
        if (!url) {
            openWorkAuthDialog({ mode: 'login' });
            return;
        }
        try { sessionStorage.removeItem(PENDING_CABINET_VIEW_KEY); } catch { /* ignore */ }
        location.href = url;
    }
    function goCabinet() {
        const url = userCabinetUrl();
        if (!url) {
            openWorkAuthDialog({ mode: 'login' });
            return;
        }
        try { sessionStorage.removeItem(PENDING_CABINET_VIEW_KEY); } catch { /* ignore */ }
        location.href = url;
    }
    window.__hubPageUrl = (page = 'landing', query = '') => {
        const q = query ? (String(query).startsWith('?') ? query : '?' + query) : '';
        if (String(page) === 'landing') return `/${q}`;
        return userCabinetUrl() || `/index.html${q}`;
    };

    /* ================= Тема ================= */
    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem('odant_work_theme', theme); } catch { /* приватный режим */ }
        const btn = $('#btnTheme');
        if (btn) btn.innerHTML = icon(theme === 'light' ? 'moon' : 'sun');
        const meta = $('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', theme === 'light' ? '#f3f6fb' : '#04060b');
    }
    function toggleTheme() {
        applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    }
    window.toggleTheme = toggleTheme;
    $('#btnTheme')?.addEventListener('click', toggleTheme);

    /* ================= Вкладки ================= */
    let indicatorPlaced = false;
    function moveIndicator({ animate = true } = {}) {
        const active = $('.tab.active');
        const ind = $('#tabInd');
        if (!ind) return;
        const left = active ? active.offsetLeft : 0;
        const width = active ? active.offsetWidth : 0;
        // Первое позиционирование и пересчёт после шрифтов/ресайза — без анимации,
        // чтобы индикатор не «проезжал» по всем пунктам меню при загрузке страницы.
        if (!indicatorPlaced || !animate) {
            const prevTransition = ind.style.transition;
            ind.style.transition = 'none';
            ind.style.left = left + 'px';
            ind.style.width = width + 'px';
            void ind.offsetWidth;
            ind.style.transition = prevTransition;
            indicatorPlaced = true;
            return;
        }
        ind.style.left = left + 'px';
        ind.style.width = width + 'px';
    }
    function switchStage(id, { scroll = true } = {}) {
        if (id === 'addons') {
            goCabinet();
            return;
        }
        if (!$('#stage-' + id)) id = 'product';
        currentStage = id;
        document.body.setAttribute('data-active-stage', id);
        $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.stage === id));
        $$('.stage').forEach(s => s.classList.toggle('active', s.id === 'stage-' + id));
        moveIndicator();
        const active = $('.tab.active');
        if (active) active.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
        if (history.replaceState) {
            const url = id === 'product' ? location.pathname : location.pathname + '#' + id;
            history.replaceState(null, '', url);
        }
        if (scroll) window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
        if (window.setBackdropStage) window.setBackdropStage(id);
        observeReveals();
        if (id === 'product') playConsultantMock();
        if (id === 'franchise') requestAnimationFrame(() => MAP.ready && applyView());
    }
    window.switchStage = switchStage;

    /* ================= Появление блоков ================= */
    let revealObserver = null;
    function observeReveals() {
        if (!('IntersectionObserver' in window) || reduceMotion) {
            $$('.reveal').forEach(el => el.classList.add('in'));
            return;
        }
        if (!revealObserver) {
            revealObserver = new IntersectionObserver(entries => {
                for (const e of entries) {
                    if (!e.isIntersecting) continue;
                    e.target.classList.add('in');
                    countUp(e.target);
                    revealObserver.unobserve(e.target);
                }
            }, { threshold: 0.12 });
        }
        $$('.stage.active .reveal:not(.in)').forEach(el => revealObserver.observe(el));
    }
    function countUp(root) {
        $$('[data-count]', root).forEach(el => {
            const target = Number(el.dataset.count);
            const dec = Number(el.dataset.dec || 0);
            const suffix = el.querySelector('small')?.outerHTML || '';
            const t0 = performance.now();
            const step = (t) => {
                const k = Math.min(1, (t - t0) / 1300);
                const v = target * (1 - Math.pow(1 - k, 3));
                el.innerHTML = v.toFixed(dec) + suffix;
                if (k < 1) requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
        });
    }

    /* Подсветка карточек под курсором */
    document.addEventListener('pointermove', (e) => {
        const card = e.target.closest && e.target.closest('.spot');
        if (!card) return;
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        card.style.setProperty('--my', (e.clientY - r.top) + 'px');
    }, { passive: true });

    /* ================= Единый вход / профиль WORK ================= */
    let profileLoading = null;
    let profileLoadingUid = '';
    let workAuthMode = 'login';
    let profileMountSeq = 0;

    function onWorkAuthEvent() {
        const uid = String(globalThis.WORK?.uid || '').trim();
        updateAuthUI();
        if (uid) {
            const profileReady = loadWorkCustomerProfile(true);
            const pendingAi = pendingAiQuestion;
            const pendingAiT = pendingAiTitle;
            pendingAiQuestion = '';
            pendingAiTitle = '';
            Promise.resolve(profileReady).then(async () => {
                if (workAuthMode === 'login' && $('#workAuthModal')?.classList.contains('open'))
                    closeWorkAuthDialog();
                const nextAction = pendingAuthAction;
                pendingAuthAction = null;
                if (pendingAi) {
                    const el = await ensureConsultantMounted();
                    if (el && typeof el.askAboutContext === 'function')
                        await el.askAboutContext({ prompt: pendingAi, title: pendingAiT || pendingAi.split('\n')[0].slice(0, 90) });
                }
                else if ($('#aiDrawer')?.classList.contains('open')) {
                    await ensureConsultantMounted();
                }
                if (typeof nextAction === 'function')
                    await nextAction();
                else if (!pendingAi && hasPendingCabinetLink())
                    goMyServers();
            }).catch((err) => console.warn('[landing] after auth:', err?.message || err));
        }
        else {
            currentUser = null;
            pendingAiQuestion = '';
            pendingAiTitle = '';
            unmountConsultant();
            closeWorkAuthDialog();
        }
    }

    function loadWorkCustomerProfile(force = false) {
        const uid = getWorkUid();
        if (!uid) {
            currentUser = null;
            profileLoading = null;
            profileLoadingUid = '';
            return Promise.resolve(null);
        }
        if (!force && profileLoading && profileLoadingUid === uid)
            return profileLoading;
        profileLoadingUid = uid;
        const req = (async () => {
            try {
                const data = await api('/api/auth/me');
                if (getWorkUid() !== uid)
                    return null;
                if (data?.authenticated && data.user) {
                    currentUser = { ...data.user };
                    onAuthenticated();
                    return currentUser;
                }
                currentUser = null;
            }
            catch { currentUser = null; }
            finally {
                if (profileLoading === req)
                    profileLoading = null;
            }
            return currentUser;
        })();
        profileLoading = req;
        return req;
    }

    function updateAuthUI() {
        const loggedIn = isLoggedIn();
        const authBtn = $('#btnAuth');
        const authText = $('#btnAuthText');
        const cabinetBtn = $('#btnCabinet');
        const userBtn = $('#btnUser');
        const logoutBtn = $('#btnLogout');
        const userIcon = $('#workUserIcon');
        if (authBtn) authBtn.style.display = loggedIn ? 'none' : '';
        if (authText) authText.textContent = 'Войти / Регистрация';
        if (cabinetBtn) {
            cabinetBtn.style.display = loggedIn ? '' : 'none';
            cabinetBtn.setAttribute('href', loggedIn ? userCabinetUrl() : '/index.html');
        }
        if (userBtn) userBtn.style.display = loggedIn ? '' : 'none';
        if (logoutBtn) logoutBtn.style.display = loggedIn ? '' : 'none';
        if (userIcon) {
            const user = loggedIn ? (globalThis.WORK?.USER || null) : null;
            try { userIcon.$item = user; } catch { /* ignore */ }
            const label = user?.label || user?.DATA?.label || user?.id || '';
            if (userBtn) userBtn.title = label ? `Профиль: ${label}` : 'Профиль пользователя';
        }
        updateAiUI();
        moveIndicator();
    }

    function showAuthIntent(intentTitle = '') {
        const intentBox = $('#workAuthIntentNotice');
        if (!intentBox) return;
        if (intentTitle) {
            intentBox.style.display = '';
            intentBox.innerHTML = `Выбранная позиция: <b>${esc(intentTitle)}</b>.<br>После входа она автоматически появится как заказ в вашем Личном кабинете.`;
        }
        else {
            intentBox.style.display = 'none';
            intentBox.textContent = '';
        }
    }

    async function mountWorkProfile() {
        const host = $('#workAuthProfileHost');
        if (!host) return null;
        const seq = ++profileMountSeq;
        host.innerHTML = '';
        try { await globalThis.ODA?.waitReg?.('user-profile'); } catch { /* ignore */ }
        if (seq !== profileMountSeq || !$('#workAuthModal')?.classList.contains('open'))
            return null;
        const el = document.createElement('user-profile');
        el.style.width = '100%';
        host.appendChild(el);
        return el;
    }

    function openWorkAuthDialog({ mode = 'login', intentTitle = '' } = {}) {
        workAuthMode = mode === 'profile' && isLoggedIn() ? 'profile' : 'login';
        const modal = $('#workAuthModal');
        if (!modal) return;
        const title = $('#workAuthTitle');
        const sub = $('#workAuthSub');
        if (title) title.textContent = workAuthMode === 'profile' ? 'Профиль пользователя' : 'Вход в ODANT-WORK';
        if (sub) sub.textContent = workAuthMode === 'profile' ? 'Личные данные и ключ входа WORK' : 'Единая учётная запись WORK';
        showAuthIntent(workAuthMode === 'login' ? intentTitle : '');
        modal.classList.add('open');
        mountWorkProfile();
    }

    function closeWorkAuthDialog() {
        profileMountSeq += 1;
        $('#workAuthModal')?.classList.remove('open');
        const host = $('#workAuthProfileHost');
        if (host) host.innerHTML = '';
    }

    function openOfertaModal() {
        $('#ofertaModal')?.classList.add('open');
    }
    function closeOfertaModal() {
        $('#ofertaModal')?.classList.remove('open');
    }

    async function acceptOfertaAndContinue() {
        if (!isLoggedIn()) {
            closeOfertaModal();
            openWorkAuthDialog({ mode: 'login' });
            return;
        }
        try {
            await api('/api/auth/accept-oferta', {});
            closeOfertaModal();
            await loadWorkCustomerProfile(true);
            const nextAction = pendingAuthAction;
            pendingAuthAction = null;
            if (typeof nextAction === 'function')
                await nextAction();
        }
        catch (err) {
            alert(err.message);
        }
    }

    async function requireAuthAndOferta(actionFn, opts = {}) {
        if (!isLoggedIn()) {
            pendingAuthAction = typeof actionFn === 'function' ? actionFn : null;
            openWorkAuthDialog({ mode: 'login', intentTitle: opts.intentTitle || '' });
            return false;
        }
        if (!currentUser)
            await loadWorkCustomerProfile(true);
        if (currentUser?.ofertaAccepted) {
            if (typeof actionFn === 'function')
                await actionFn();
            return true;
        }
        pendingAuthAction = typeof actionFn === 'function' ? actionFn : null;
        openOfertaModal();
        return false;
    }

    async function performLogout() {
        try {
            if (typeof globalThis.WORK?.showConfirm === 'function')
                await globalThis.WORK.showConfirm('Выйти из учётной записи?');
            else if (!window.confirm('Выйти из учётной записи?'))
                return;
        }
        catch { return; }
        const work = globalThis.WORK;
        try { await work?.removeCurrentPushSubscription?.(); } catch { /* ignore */ }
        try { await work?.fetch?.('/', 'user_exit', {}, {}); } catch { /* ignore */ }
        try {
            const secure = globalThis.ODA?.LocalStorage?.create?.('work-secure');
            const creds = secure?.getItem?.('credentials');
            if (creds && typeof creds === 'object') {
                const next = { ...creds };
                delete next.uid;
                secure.setItem('credentials', next);
            }
            secure?.setItem?.('KEY', null);
            secure?.flush?.();
        }
        catch { /* ignore */ }
        currentUser = null;
        pendingAuthAction = null;
        pendingAiQuestion = '';
        pendingAiTitle = '';
        unmountConsultant();
        if (work) {
            work.uid = '';
            work.USER = undefined;
            work.credentials = undefined;
        }
        closeWorkAuthDialog();
        updateAuthUI();
        // Перезагрузка гарантирует чистое гостевое состояние (как в штатном user-profile)
        location.reload();
    }

    async function restoreWorkSession() {
        let hasCredentials = isLoggedIn();
        if (!hasCredentials) {
            try {
                const secure = globalThis.ODA?.LocalStorage?.create?.('work-secure');
                hasCredentials = Boolean(secure?.getItem?.('credentials')?.uid);
            }
            catch { /* приватный режим */ }
        }
        if (hasCredentials) {
            try {
                await globalThis.WORK?.login?.();
            }
            catch { /* отозванный ключ или отключённый аккаунт */ }
        }
        updateAuthUI();
        if (isLoggedIn()) {
            await loadWorkCustomerProfile();
            if ($('#aiDrawer')?.classList.contains('open'))
                await ensureConsultantMounted();
            if (hasPendingCabinetLink())
                goMyServers();
        }
    }

    let franchiseCountdownTimer = null;
    let activeCabinetTab = 'servers';
    const openServerAddonBuilders = new Map();
    const openInvoiceOrderIds = new Set();

    function cleanCompanyName(val = '') {
        const s = String(val || '').trim();
        if (!s || s.includes('@') || s === 'Организация WORK' || s === 'Клиент ODANT-WORK') return '';
        return s;
    }

    function switchCabinetTab(tab = 'servers') {
        activeCabinetTab = (tab === 'franchises' || tab === 'requisites' || tab === 'tickets') ? tab : 'servers';
        $$('[data-cab-tab]').forEach(b => b.classList.toggle('active', b.dataset.cabTab === activeCabinetTab));
        if ($('#cabSecServers')) $('#cabSecServers').style.display = activeCabinetTab === 'servers' ? '' : 'none';
        if ($('#cabSecFranchises')) $('#cabSecFranchises').style.display = activeCabinetTab === 'franchises' ? '' : 'none';
        if ($('#cabSecTickets')) $('#cabSecTickets').style.display = activeCabinetTab === 'tickets' ? '' : 'none';
        if ($('#cabSecRequisites')) $('#cabSecRequisites').style.display = activeCabinetTab === 'requisites' ? '' : 'none';
        if (activeCabinetTab === 'requisites') renderCabinetRequisites();
        if (activeCabinetTab === 'tickets') renderCabinetTickets();
    }

    function renderCabinetRequisites() {
        const u = currentUser || {};
        const comp = cleanCompanyName(u.companyName);
        const hasReq = Boolean(comp && u.inn);
        if ($('#navCabRequisites')) {
            $('#navCabRequisites').textContent = hasReq ? `Реквизиты организации (✓)` : `Реквизиты организации`;
        }
        if ($('#reqCompanyName')) $('#reqCompanyName').value = comp;
        if ($('#reqInn')) $('#reqInn').value = u.inn || '';
        if ($('#reqKpp')) $('#reqKpp').value = u.kpp || '';
        if ($('#reqLegalAddress')) $('#reqLegalAddress').value = u.legalAddress || '';
        if ($('#reqSignerPosition')) $('#reqSignerPosition').value = u.signerPosition || u.position || '';
        if ($('#reqSignerName')) $('#reqSignerName').value = u.signerName || '';
        if ($('#reqBankName')) $('#reqBankName').value = u.bankName || '';
        if ($('#reqBik')) $('#reqBik').value = u.bik || '';
        if ($('#reqPhone')) $('#reqPhone').value = u.phone || '';
        if ($('#reqBankAccount')) $('#reqBankAccount').value = u.bankAccount || '';
        if ($('#reqCorrAccount')) $('#reqCorrAccount').value = u.corrAccount || '';
    }

    async function saveCabinetRequisites() {
        if (!isLoggedIn()) return;
        const st = $('#reqSaveStatus');
        const companyName = $('#reqCompanyName')?.value.trim() || '';
        const inn = $('#reqInn')?.value.trim() || '';
        if (!companyName || !inn) {
            if (st) {
                st.style.color = 'var(--danger)';
                st.textContent = 'Укажите как минимум Наименование организации и ИНН.';
            }
            (!companyName ? $('#reqCompanyName') : $('#reqInn'))?.focus();
            return;
        }
        if (st) {
            st.style.color = 'var(--muted)';
            st.textContent = 'Сохранение реквизитов…';
        }
        try {
            const res = await api('/api/cabinet/profile', {
                companyName,
                inn,
                kpp: $('#reqKpp')?.value.trim() || '',
                legalAddress: $('#reqLegalAddress')?.value.trim() || '',
                signerPosition: $('#reqSignerPosition')?.value.trim() || '',
                signerName: $('#reqSignerName')?.value.trim() || '',
                bankName: $('#reqBankName')?.value.trim() || '',
                bik: $('#reqBik')?.value.trim() || '',
                phone: $('#reqPhone')?.value.trim() || '',
                bankAccount: $('#reqBankAccount')?.value.trim() || '',
                corrAccount: $('#reqCorrAccount')?.value.trim() || '',
            });
            if (res.user) {
                currentUser = { ...res.user };
                onAuthenticated();
            }
            if (st) {
                st.style.color = 'var(--ok)';
                st.textContent = '✓ Реквизиты организации сохранены в Личном кабинете и применены к вашим счетам.';
            }
        }
        catch (err) {
            if (st) {
                st.style.color = 'var(--danger)';
                st.textContent = err.message;
            }
        }
    }

    function onAuthenticated() {
        if (!isLoggedIn()) return;
        if ($('#tileAddons')) $('#tileAddons').style.display = isUserReadyForOrders() ? '' : 'none';
        updateAuthUI();
        syncClientServerPicker();
        renderCabinetServers();
        renderCabinetFranchises();
        renderCabinetTickets();
        renderCabinetRequisites();
    }

    function getUserServersList() {
        if (Array.isArray(currentUser?.servers) && currentUser.servers.length) {
            return currentUser.servers;
        }
        if (currentUser?.license) {
            return [{
                ...currentUser.license,
                serverName: currentUser.license.serverName || 'Сервер WORK #1',
                hubToken: currentUser.license.hubToken || currentUser.hubToken || '',
                orders: (currentUser.orders || []).filter(o => o.kind !== 'franchise_reservation' && o.kind !== 'franchise_installment'),
            }];
        }
        return [];
    }

    function syncClientServerPicker(preferredServerId = '') {
        const wrap = $('#clientServerPickerWrap');
        const sel = $('#selClientTargetServer');
        if (!wrap || !sel) return;
        const servers = getUserServersList();
        if (!currentUser || !servers.length) {
            wrap.style.display = 'none';
            return;
        }
        wrap.style.display = '';
        const variant = $('#segPakVariant button.on')?.dataset.variant || 'pak';
        const isBaseBuy = variant === 'pak' || variant === 'license_only';
        const prevVal = preferredServerId || sel.value || '';

        const options = [];
        for (const s of servers) {
            const statusHint = s.baseActivated
                ? `базовая активна · ${s.totalSeats} мест`
                : 'без базовой лицензии';
            options.push(`<option value="${esc(s.licenseId)}">${esc(s.serverName)} (${esc(s.licenseId)} · ${statusHint})</option>`);
        }
        if (isBaseBuy) {
            options.push(`<option value="NEW">+ Создать новый сервер в реестре</option>`);
        }
        sel.innerHTML = options.join('');

        if (prevVal && Array.from(sel.options).some(o => o.value === prevVal)) {
            sel.value = prevVal;
        }
        else if (isBaseBuy) {
            const unactivated = servers.find(s => !s.baseActivated);
            sel.value = unactivated ? unactivated.licenseId : 'NEW';
        }
        else {
            sel.value = servers[0]?.licenseId || '';
        }
    }

    function formatOrderSummaryHtml(o = {}) {
        const parts = [];
        if (o.includeBasePak) {
            parts.push(`<b>Комплекс ODANT-WORK с сервером</b> (10 вечных мест + ИИ)`);
        }
        else if (o.includeBaseLicenseOnly) {
            parts.push(`<b>Базовая лицензия ODANT-WORK</b> (10 вечных мест + ИИ)`);
        }
        const seats = Number(o.addonSeats || 0);
        if (seats > 0) {
            const years = Number(o.years || 1);
            const tierObj = tierById(o.tier || 'business');
            const tierName = o.tierName || tierObj?.name || 'Business';
            const disc = volumeDiscount(seats).discountPercent;
            const gross = seats * (tierObj?.pricePerUserYearRub || 0) * years;
            const net = (!o.includeBasePak && !o.includeBaseLicenseOnly && o.amountRub)
                ? Number(o.amountRub)
                : Math.round(gross * (1 - disc / 100));
            const perSeat = Math.round(net / seats);
            const discStr = disc > 0 ? `, скидка −${disc}%` : '';
            parts.push(`Дополнительные рабочие места: <b>${seats} мест</b> × <b>${years} г.</b> · тариф <b>${esc(tierName)}</b> (${rub(perSeat)}/место${discStr})`);
        }
        if (!parts.length && Array.isArray(o.items) && o.items.length) {
            for (const it of o.items) {
                const q = Number(it.quantity || 1);
                const hasQtyInTitle = /\b\d+\s*(раб\.?\s*мест|мест|шт)/i.test(String(it.title || ''));
                parts.push(`${(!hasQtyInTitle && q > 1) ? `<b>${q} мест</b> · ` : ''}${esc(it.title)}`);
            }
        }
        return parts.join(' + ') || esc(o.tierName || o.orderId);
    }

    function calcInlineAddonQuote(cfg = {}) {
        const seats = Math.max(1, Math.min(2000, Math.floor(Number(cfg.seats) || 10)));
        const years = Math.max(1, Math.min(5, Math.floor(Number(cfg.years) || 1)));
        const tier = tierById(cfg.tier || 'business');
        const disc = volumeDiscount(seats).discountPercent;
        const gross = seats * tier.pricePerUserYearRub * years;
        const saved = Math.round(gross * disc / 100);
        const net = gross - saved;
        const perSeat = Math.round(net / seats);
        return { seats, years, tier, disc, gross, saved, net, perSeat };
    }

    /** Итоги докупки мест и кнопки оплаты — единая разметка для сборщика и для пересчёта при вводе. */
    function renderAddonQuoteSummary(lid, q) {
        const id = esc(lid);
        return `<div class="small">
                    Выбрано: <b>${q.seats} раб. мест</b> × <b>${q.years} г.</b> · Тариф <b>${esc(q.tier.name)}</b> · Цена за место: <b>${rub(q.perSeat)}</b>${q.disc > 0 ? ` <span class="tag ok" style="margin-left:4px">скидка −${q.disc}% (−${rub(q.saved)})</span>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <span style="font-size:15px;font-weight:800;margin-right:4px">Итого: ${rub(q.net)}</span>
                    <button type="button" class="btn btn-primary btn-sm" style="padding:6px 12px;font-size:12.5px" data-submit-addon="${id}" data-pay-mode="yookassa">Оплатить ЮKassa</button>
                    <button type="button" class="btn btn-ghost btn-sm" style="padding:6px 12px;font-size:12.5px" data-submit-addon="${id}" data-pay-mode="invoice">Счёт юрлицу</button>
                </div>`;
    }

    function renderServerAddonBuilderHtml(lid, srvName) {
        const cfg = openServerAddonBuilders.get(lid);
        if (!cfg) return '';
        const q = calcInlineAddonQuote(cfg);
        const presets = [5, 10, 25, 50, 100];
        const tiers = D.tiers || [EMPTY_TIER];
        const yearOpts = [1, 2, 3, 5];

        return `<div style="margin-top:12px;padding:14px 16px;border-radius:10px;border:1px solid var(--brand);background:color-mix(in srgb, var(--brand) 6%, var(--panel-solid))">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
                <div style="font-weight:700;font-size:14px">Докупка дополнительных рабочих мест для «${esc(srvName)}»</div>
                <button type="button" class="btn btn-ghost btn-sm" style="padding:4px 10px;font-size:12px" data-close-addon-builder="${esc(lid)}">✕ Закрыть</button>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;align-items:end">
                <div>
                    <div class="small muted" style="margin-bottom:6px">1. Количество дополнительных мест:</div>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                        <input type="number" min="1" max="2000" value="${q.seats}" data-addon-seats-input="${esc(lid)}" style="width:90px;padding:6px 10px;font-weight:700;font-size:14px">
                        ${presets.map(p => {
                            const d = volumeDiscount(p).discountPercent;
                            const active = q.seats === p;
                            return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-ghost'} btn-sm" style="padding:5px 9px;font-size:12px" data-addon-preset="${esc(lid)}" data-seats="${p}">${p}${d ? ` (−${d}%)` : ''}</button>`;
                        }).join('')}
                    </div>
                </div>

                <div>
                    <div class="small muted" style="margin-bottom:6px">2. Уровень поддержки (SLA):</div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap">
                        ${tiers.map(t => {
                            const active = q.tier.id === t.id;
                            return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-ghost'} btn-sm" style="padding:5px 10px;font-size:12px" data-addon-tier="${esc(lid)}" data-tier="${esc(t.id)}">${esc(t.name)} · ${rub(t.pricePerUserYearRub)}/г.</button>`;
                        }).join('')}
                    </div>
                </div>

                <div>
                    <div class="small muted" style="margin-bottom:6px">3. Срок действия лицензий:</div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap">
                        ${yearOpts.map(y => {
                            const active = q.years === y;
                            const lbl = y === 1 ? '1 год' : (y < 5 ? `${y} года` : '5 лет');
                            return `<button type="button" class="btn ${active ? 'btn-primary' : 'btn-ghost'} btn-sm" style="padding:5px 10px;font-size:12px" data-addon-years="${esc(lid)}" data-years="${y}">${lbl}</button>`;
                        }).join('')}
                    </div>
                </div>
            </div>

            <div id="addonQuoteSummary-${esc(lid)}" style="margin-top:12px;padding:10px 12px;border-radius:8px;background:var(--field);border:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">${renderAddonQuoteSummary(lid, q)}</div>
        </div>`;
    }

    function renderCabinetServers() {
        const box = $('#cabinetServersRegistry');
        if (!box) return;
        const servers = getUserServersList();
        if ($('#navCabServers')) $('#navCabServers').textContent = `Серверы и устройства (${servers.length})`;

        if (!servers.length) {
            box.innerHTML = `<div style="padding:18px;color:var(--muted);text-align:center;">
                В реестре пока нет серверов WORK. Введите название нового сервера справа вверху и нажмите <b>«+ Добавить сервер»</b>.
            </div>`;
            return;
        }

        const savedCompany = cleanCompanyName(currentUser?.companyName);
        const savedInn = currentUser?.inn || '';
        const savedKpp = currentUser?.kpp || '';
        const savedAddr = currentUser?.legalAddress || '';

        box.innerHTML = servers.map((s, idx) => {
            const lid = s.licenseId;
            const name = s.serverName || `Сервер WORK #${idx + 1}`;
            const tok = s.hubToken || currentUser?.hubToken || '';
            const hwidBound = Boolean(s.hwidBound || s.hardware?.hwidBound || s.hardware?.nodeFingerprint);
            const hwidText = hwidBound
                ? `HWID: <code>${esc(s.hardware?.hwid || '')}</code>`
                : 'ожидает привязки токена в WORK → Лицензия';

            const baseBadge = s.baseActivated
                ? `<span class="tag ok">✓ Базовая: ${s.baseSeats || 10} вечн. мест + ИИ</span>`
                : `<span class="tag">Базовая не активирована (1 сессия)</span>`;

            const files = s.licenseFiles || [];
            const activeAddons = s.activeAddons || [];
            const serverOrders = (s.orders || []).filter(o => o.status !== 'canceled');
            const pendingOrders = serverOrders.filter(o => o.status !== 'paid');
            const paidOrders = serverOrders.filter(o => o.status === 'paid');
            const canDelete = !s.baseActivated && !activeAddons.length && !paidOrders.length;

            const baseActionsHtml = !s.baseActivated
                ? `<button type="button" class="btn btn-primary btn-sm" data-buy-for-server="${esc(lid)}" data-buy-variant="license_only">Купить лицензию «Бизнес» · 10 мест (${rub(D.product?.baseLicensePriceRub || 4_000_000)})</button>
                   <button type="button" class="btn btn-ghost btn-sm" data-buy-for-server="${esc(lid)}" data-buy-variant="pak">Купить пак «Бизнес» с платформой (от ${rub(D.product?.basePriceRub || 4_700_000)})</button>`
                : '';

            const addonsSummaryHtml = activeAddons.length
                ? activeAddons.map(sub => {
                    const exp = sub.expiresAt ? new Date(sub.expiresAt).toLocaleDateString('ru-RU') : '—';
                    return `<span class="tag ok" style="margin-right:6px">+${sub.seats} мест · ${esc(sub.tierName || sub.tier)} до ${esc(exp)}</span>`;
                }).join('')
                : `<span class="small muted">Доп. места не подключены</span>`;

            const filesHtml = files.length
                ? `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                    <span class="small muted">Файлы лицензий (<code>#system</code>):</span>
                    ${files.map((f, fIdx) => `<button type="button" class="btn btn-ghost btn-sm" style="padding:4px 10px;font-size:12px" data-download-lic="${esc(lid)}" data-file-idx="${fIdx}">↓ ${esc(f.fileName || 'license.lic.json')}</button>`).join('')}
                   </div>`
                : '';

            const addonBuilderHtml = renderServerAddonBuilderHtml(lid, name);

            const pendingOrdersHtml = pendingOrders.length
                ? `<div style="margin-top:10px;display:flex;flex-direction:column;gap:8px">
                    ${pendingOrders.map(o => {
                        const summaryHtml = formatOrderSummaryHtml(o);
                        const ordComp = cleanCompanyName(o.customer?.name) || savedCompany;
                        const ordInn = o.customer?.inn || savedInn;
                        const ordKpp = o.customer?.kpp || savedKpp;
                        const ordAddr = o.customer?.legalAddress || savedAddr;
                        const isInvOpen = openInvoiceOrderIds.has(o.orderId) || (o.paymentMethod === 'invoice' && (!ordComp || !ordInn));
                        const hasReadyInvoice = Boolean(o.invoiceNumber && ordComp && ordInn);

                        return `<div style="padding:12px 14px;border-radius:10px;border:1px solid var(--line-strong);background:color-mix(in srgb, var(--warn) 6%, transparent)">
                            <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center">
                                <div class="small"><b>Ожидает оплаты:</b> ${summaryHtml} · <b style="font-size:14px">${rub(o.amountRub)}</b></div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                                    <button type="button" class="btn btn-primary btn-sm" style="padding:5px 10px;font-size:12px" data-pay-order="${esc(o.orderId)}" data-pay-method="yookassa">Оплатить ЮKassa</button>
                                    <button type="button" class="btn ${isInvOpen ? 'btn-primary' : 'btn-ghost'} btn-sm" style="padding:5px 10px;font-size:12px" data-invoice-toggle="${esc(o.orderId)}">Счёт юрлицу</button>
                                    ${hasReadyInvoice ? `<a class="btn btn-ghost btn-sm" style="padding:5px 10px;font-size:12px;text-decoration:none" href="/api/orders/${encodeURIComponent(o.orderId)}/invoice" target="_blank" rel="noopener">📄 Счёт № ${esc(o.invoiceNumber)} ↗</a>` : ''}
                                    <button type="button" class="btn btn-ghost btn-sm" style="padding:5px 10px;font-size:12px;color:var(--danger)" data-cancel-order="${esc(o.orderId)}">Отменить</button>
                                </div>
                            </div>

                            <div id="invBox-${esc(o.orderId)}" style="display:${isInvOpen ? '' : 'none'};margin-top:12px;padding-top:12px;border-top:1px solid var(--line)">
                                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                                    <span class="small"><b>Реквизиты организации (Лицензиата) для выставления счёта-договора:</b> <span class="muted">(автоматически сохраняются в ЛК)</span></span>
                                    <button type="button" class="btn btn-ghost btn-sm" style="padding:3px 8px;font-size:11.5px" data-cab-tab="requisites">Полные банковские реквизиты →</button>
                                </div>
                                <div class="inv-grid">
                                    <div class="field" style="margin:0">
                                        <label style="font-size:11.5px">Организация / ИП *</label>
                                        <input type="text" id="invCompany-${esc(o.orderId)}" value="${esc(ordComp)}" placeholder="ООО «Маслоторг»" style="padding:6px 10px;font-size:13px">
                                    </div>
                                    <div class="field" style="margin:0">
                                        <label style="font-size:11.5px">ИНН *</label>
                                        <input type="text" id="invInn-${esc(o.orderId)}" value="${esc(ordInn)}" placeholder="10 или 12 цифр" maxlength="12" style="padding:6px 10px;font-size:13px">
                                    </div>
                                    <div class="field" style="margin:0">
                                        <label style="font-size:11.5px">КПП</label>
                                        <input type="text" id="invKpp-${esc(o.orderId)}" value="${esc(ordKpp)}" placeholder="9 цифр" maxlength="9" style="padding:6px 10px;font-size:13px">
                                    </div>
                                    <div class="field" style="margin:0">
                                        <label style="font-size:11.5px">Юридический адрес</label>
                                        <input type="text" id="invAddr-${esc(o.orderId)}" value="${esc(ordAddr)}" placeholder="Город, улица, дом" style="padding:6px 10px;font-size:13px">
                                    </div>
                                    <button type="button" class="btn btn-primary btn-sm" style="padding:8px 14px;font-size:12.5px;height:36px;white-space:nowrap" data-pay-order="${esc(o.orderId)}" data-pay-method="invoice">Открыть счёт-договор ↗</button>
                                </div>
                                <div id="invErr-${esc(o.orderId)}" class="small" style="color:var(--danger);margin-top:6px;display:none"></div>
                            </div>
                        </div>`;
                    }).join('')}
                   </div>`
                : '';

            return `<div class="sec-item">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <b style="font-size:15px">${esc(name)}</b>
                        <span class="small muted">· <code>${esc(lid)}</code> · ${hwidText}</span>
                        ${baseBadge}
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                        <span class="small muted" style="margin-right:4px">Сессий: <b>${s.totalSeats}</b></span>
                        <button type="button" class="btn btn-ghost btn-sm" style="padding:5px 10px;font-size:12px" data-rename-server="${esc(lid)}" data-current-name="${esc(name)}">Переименовать</button>
                        ${canDelete ? `<button type="button" class="btn btn-ghost btn-sm" style="padding:5px 10px;font-size:12px;color:var(--danger)" data-delete-server="${esc(lid)}">Удалить</button>` : ''}
                    </div>
                </div>

                <!-- Строка токена привязки этого сервера -->
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px">
                    <span class="small muted" style="min-width:115px">Токен привязки:</span>
                    <input type="text" id="srvTok-${esc(lid)}" readonly value="${esc(tok)}" style="flex:1;min-width:200px;max-width:440px;padding:6px 10px;font-family:monospace;font-size:12px;border-radius:8px">
                    <button type="button" class="btn btn-primary btn-sm" style="padding:6px 12px;font-size:12px" data-copy-server-token="${esc(lid)}">Скопировать токен</button>
                    <button type="button" class="btn btn-ghost btn-sm" style="padding:6px 10px;font-size:12px" data-regen-server-token="${esc(lid)}">Перевыпустить</button>
                    <span class="small" id="srvTokStatus-${esc(lid)}" style="color:var(--ok)"></span>
                </div>

                <!-- Строка лицензий и докупки мест -->
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <span class="small muted" style="min-width:115px">Доп. лицензии:</span>
                        ${addonsSummaryHtml}
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap">
                        ${baseActionsHtml}
                        <button type="button" class="btn ${openServerAddonBuilders.has(lid) ? 'btn-primary' : 'btn-ghost'} btn-sm" style="padding:5px 10px;font-size:12px" data-buy-for-server="${esc(lid)}" data-buy-variant="addons_only">+ Докупить рабочие места</button>
                    </div>
                </div>

                ${addonBuilderHtml}
                ${filesHtml}
                ${pendingOrdersHtml}
            </div>`;
        }).join('');
    }

    function fmtCountdown(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    }

    function startFranchiseCountdowns() {
        if (franchiseCountdownTimer) {
            clearInterval(franchiseCountdownTimer);
            franchiseCountdownTimer = null;
        }
        const nodes = $$('[data-deposit-deadline]');
        if (!nodes.length) return;
        franchiseCountdownTimer = setInterval(() => {
            const now = Date.now();
            let expiredAny = false;
            for (const el of $$('[data-deposit-deadline]')) {
                const deadline = Number(el.dataset.depositDeadline || 0);
                const remSec = Math.max(0, Math.floor((deadline - now) / 1000));
                el.textContent = fmtCountdown(remSec);
                if (remSec <= 0) expiredAny = true;
            }
            if (expiredAny) {
                clearInterval(franchiseCountdownTimer);
                franchiseCountdownTimer = null;
                refreshCabinetUser();
                refreshCatalogRegions();
            }
        }, 1000);
    }

    function renderCabinetFranchises() {
        const box = $('#cabinetFranchisesRegistry');
        if (!box) return;
        const franchises = currentUser?.franchises || currentUser?.reservations || [];
        const activeList = franchises.filter(f => f && f.status !== 'canceled' && f.status !== 'expired');
        if ($('#navCabFranchises')) $('#navCabFranchises').textContent = `Региональные франшизы (${activeList.length})`;

        if (!activeList.length) {
            box.innerHTML = `<div style="padding:18px;color:var(--muted);text-align:center;">
                У вас пока нет зарезервированных или действующих региональных франшиз. Нажмите <b>«+ Выбрать регион на карте РФ»</b> справа вверху.
            </div>`;
            startFranchiseCountdowns();
            return;
        }

        const now = Date.now();
        box.innerHTML = activeList.map(f => {
            const rid = f.reservationId;
            const depositRub = Number(f.nonRefundableDepositRub || 100_000);
            const totalFeeRub = Number(f.franchiseFeeRub || 500_000);
            const totalPaidRub = Number(f.totalPaidRub ?? (f.depositPaid ? depositRub : 0));
            const remainingRub = Number(f.remainingFranchiseFeeRub ?? Math.max(0, totalFeeRub - totalPaidRub));
            const schedule = Array.isArray(f.paymentSchedule) ? f.paymentSchedule : [];
            const paidMonths = Number(f.paidMonthsCount ?? schedule.filter(x => x.status === 'paid').length);
            const pct = totalFeeRub > 0 ? Math.min(100, Math.round((totalPaidRub / totalFeeRub) * 100)) : 0;

            const deadline = Number(f.depositDeadlineAt || ((f.createdAt || now) + 15 * 60_000));
            const remSec = Math.max(0, Math.floor((deadline - now) / 1000));

            const partnerStatusBadge = f.partnerId
                ? (f.partnerStatus === 'suspended'
                    ? `<span class="tag bad">Партнёр ${esc(f.partnerId)} приостановлен</span>`
                    : (f.partnerStatus === 'revoked'
                        ? `<span class="tag bad">Партнёр ${esc(f.partnerId)} отозван</span>`
                        : `<span class="tag ok">✓ Партнёр ${esc(f.partnerId)} активен · скидка ${Number(f.partnerDiscountPercent ?? 10)}%</span>`))
                : '';

            const statusBadge = !f.depositPaid
                ? `<span class="tag" style="background:rgba(245,158,11,.18);color:var(--warn)">Оплата невозвратного залога: <b data-deposit-deadline="${deadline}">${fmtCountdown(remSec)}</b></span>`
                : (remainingRub <= 0
                    ? `<span class="tag ok">✓ Франшиза выкуплена полностью (12/12)</span>`
                    : `<span class="tag ok">✓ Невозвратный залог оплачен · График ${paidMonths}/12 мес.</span>`);

            const depositAlertHtml = !f.depositPaid
                ? `<div style="margin-top:10px;padding:12px 14px;border-radius:10px;border:1px solid rgba(245,158,11,.45);background:rgba(245,158,11,.08);display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
                    <div class="small">
                        <b>Оплатите невозвратный залог (${rub(depositRub)}) через ЮKassa в течение <span style="font-family:monospace;font-size:13.5px" data-deposit-deadline="${deadline}">${fmtCountdown(remSec)}</span></b>, иначе резерв автоматически отменится. Сразу после оплаты статус партнёра-франчайзера активируется автоматически (залог возврату не подлежит).
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap">
                        <button class="btn btn-primary btn-sm" style="padding:6px 12px;font-size:12px" data-pay-order="${esc(f.orderId)}" data-pay-method="yookassa">Оплатить ${rub(depositRub)} (ЮKassa)</button>
                        <button class="btn btn-ghost btn-sm" style="padding:6px 10px;font-size:12px;color:var(--danger)" data-cancel-franchise="${esc(rid)}">Отменить резерв</button>
                    </div>
                   </div>`
                : '';

            const nextInst = f.nextInstallment || schedule.find(x => x.status !== 'paid');
            const scheduleControlsHtml = (f.depositPaid && remainingRub > 0)
                ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                    ${nextInst ? `<button class="btn btn-primary btn-sm" style="padding:5px 10px;font-size:12px" data-pay-installment="${esc(rid)}" data-month="${nextInst.monthNumber}">Оплатить месяц №${nextInst.monthNumber} (${rub(nextInst.amountRub)})</button>` : ''}
                    <button class="btn btn-ghost btn-sm" style="padding:5px 10px;font-size:12px" data-pay-installment="${esc(rid)}" data-early="1">Погасить досрочно (${rub(remainingRub)})</button>
                   </div>`
                : '';

            const scheduleRowsHtml = schedule.map(inst => {
                const isPaid = inst.status === 'paid';
                const dueStr = inst.dueDate ? new Date(inst.dueDate).toLocaleDateString('ru-RU') : '—';
                const paidStr = inst.paidAt ? new Date(inst.paidAt).toLocaleDateString('ru-RU') : '';
                let stHtml = '<span class="tag">По графику</span>';
                if (isPaid) {
                    stHtml = `<span class="tag ok">✓ Оплачен${paidStr ? ' ' + esc(paidStr) : ''}</span>`;
                }
                else if (inst.displayStatus === 'overdue') {
                    stHtml = '<span class="tag bad">Просрочен</span>';
                }
                else if (inst.displayStatus === 'next') {
                    stHtml = '<span class="tag" style="color:var(--brand-2)">К оплате</span>';
                }

                const actHtml = (!isPaid && f.depositPaid)
                    ? `<div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap">
                        <button class="btn btn-primary btn-sm" style="padding:4px 10px;font-size:12px" data-pay-installment="${esc(rid)}" data-month="${inst.monthNumber}" data-pay-method="yookassa">ЮKassa</button>
                        <button class="btn btn-ghost btn-sm" style="padding:4px 10px;font-size:12px" data-pay-installment="${esc(rid)}" data-month="${inst.monthNumber}" data-pay-method="invoice">Счёт</button>
                       </div>`
                    : (isPaid ? `<span class="small muted">Закрыт</span>` : `<span class="small muted">После залога</span>`);

                return `<tr>
                    <td><b>Месяц ${inst.monthNumber} / 12</b></td>
                    <td>${esc(dueStr)}</td>
                    <td><b>${rub(inst.amountRub)}</b></td>
                    <td>${stHtml}</td>
                    <td style="text-align:right">${actHtml}</td>
                </tr>`;
            }).join('');

            const supportNodeHtml = f.partnerId
                ? `<div style="margin-top:10px;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:rgba(15,23,42,.22);display:flex;flex-direction:column;gap:8px">
                    <div class="small">
                        <b>Сервер поддержки франчайзера (10 вечных лицензий):</b>
                        ${f.supportLicenseId ? `<code>${esc(f.supportLicenseId)}</code>` : 'готовится'}
                        ${f.supportNode?.origin ? `· <span class="tag ok">✓ Подключён: ${esc(f.supportNode.origin)} (${esc(f.supportNode.serverId || '')})</span>` : '· <span class="muted">Укажите URL развёрнутого WORK-узла поддержки для клиентов региона</span>'}
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                        <input type="url" id="inpPartnerNode-${esc(f.partnerId)}" value="${esc(f.supportNode?.origin || '')}" placeholder="https://support.partner.ru" style="flex:1 1 240px;padding:7px 10px;font-size:12.5px">
                        <button type="button" class="btn btn-primary btn-sm" data-save-partner-node="${esc(f.partnerId)}">Проверить и привязать узел</button>
                    </div>
                   </div>`
                : '';

            return `<div class="sec-item">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <b style="font-size:15px">${esc(f.regionName)}</b>
                        <span class="small muted">· ${esc(f.district || f.regionCode)} · <code>${esc(rid)}</code></span>
                        ${statusBadge}
                        ${partnerStatusBadge}
                    </div>
                    ${scheduleControlsHtml}
                </div>
                <div class="small muted" style="margin-top:4px">
                    Паушальный взнос: <b>${rub(totalFeeRub)}</b> · Невозвратный залог: <b>${rub(depositRub)}</b> · Оплачено: <b>${rub(totalPaidRub)}</b> (${pct}%) · Остаток: <b>${rub(remainingRub)}</b>
                </div>
                ${supportNodeHtml}
                ${depositAlertHtml}
                <table class="sec-table" style="margin-top:10px">
                    <thead><tr>
                        <th>Период</th>
                        <th>Дата платежа</th>
                        <th>Сумма</th>
                        <th>Статус</th>
                        <th style="text-align:right">Оплата</th>
                    </tr></thead>
                    <tbody>${scheduleRowsHtml}</tbody>
                </table>
            </div>`;
        }).join('');

        startFranchiseCountdowns();
    }

    function renderCabinetTickets() {
        const box = $('#cabinetTicketsRegistry');
        const nav = $('#navCabTickets');
        const tickets = Array.isArray(currentUser?.tickets) ? currentUser.tickets : [];
        if (nav) nav.textContent = `Мои обращения (${tickets.length})`;
        if (!box) return;
        if (!tickets.length) {
            box.innerHTML = `<div style="padding:18px;color:var(--muted);text-align:center;">
                Обращений в службу поддержки по вашим серверам и вашему Email пока нет. Создавайте обращения прямо из рабочего экрана WORK (кнопка «?» или чат «Служба поддержки ODANT-WORK»).
            </div>`;
            return;
        }
        const stLabels = { queued: 'Ожидает отправки', open: 'Принято', in_progress: 'В работе', answered: 'Готово', closed: 'Закрыт' };
        box.innerHTML = tickets.map(t => {
            const st = stLabels[t.status] || t.status || 'Принято';
            const stCls = t.status === 'answered' ? 'ok' : (t.status === 'in_progress' ? '' : '');
            const aiHtml = t.aiSummary?.category
                ? `<div class="small" style="margin-top:6px;padding:7px 10px;border-radius:8px;background:rgba(99,102,241,.08)"><b>ИИ-разбор:</b> ${esc(t.aiSummary.category)} ${t.aiSummary.rootCause ? '— ' + esc(t.aiSummary.rootCause) : ''}</div>`
                : '';
            const msgs = (t.messages || []).map(m => `<div class="small" style="margin-top:4px"><b>${esc(m.author || (m.from === 'support' ? 'Поддержка' : 'Вы'))}:</b> ${esc(m.text)}</div>`).join('');
            return `<div class="sec-item">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                    <div><b>${esc(t.ticketId)}</b> · <span class="small muted">${esc(t.serverName || t.licenseId || 'WORK')}</span></div>
                    <div style="display:flex;gap:6px;align-items:center">
                        <span class="tag ${stCls}">${esc(st)}</span>
                        <span class="small muted">${t.createdAt ? new Date(t.createdAt).toLocaleString('ru-RU') : ''}</span>
                    </div>
                </div>
                ${aiHtml}
                <div style="margin-top:6px">${msgs}</div>
            </div>`;
        }).join('');
    }

    async function refreshCabinetTickets() {
        if (!isLoggedIn()) return;
        try {
            const res = await api('/api/cabinet/tickets');
            if (Array.isArray(res.tickets)) {
                currentUser.tickets = res.tickets;
                renderCabinetTickets();
            }
        }
        catch (err) {
            alert(err.message);
        }
    }

    async function savePartnerSupportNode(partnerId) {
        if (!isLoggedIn() || !partnerId) return;
        const origin = $(`#inpPartnerNode-${partnerId}`)?.value?.trim() || '';
        try {
            await api('/api/cabinet/partners/support-node', {
                partnerId,
                origin,
            });
            await refreshCabinetUser();
        }
        catch (err) {
            alert(err.message);
        }
    }

    async function refreshCabinetUser() {
        if (!isLoggedIn()) return;
        await loadWorkCustomerProfile(true);
    }

    async function createCabinetServer() {
        if (!isUserReadyForOrders()) {
            requireAuthAndOferta(() => createCabinetServer());
            return;
        }
        const inp = $('#inpNewServerName');
        const serverName = inp?.value.trim() || '';
        try {
            const res = await api('/api/cabinet/servers/create', {
                serverName,
            });
            if (inp) inp.value = '';
            if (res.user) {
                currentUser = { ...res.user };
                onAuthenticated();
            }
        }
        catch (err) {
            alert(err.message);
        }
    }

    async function renameCabinetServer(licenseId, currentName = '') {
        const nextName = prompt('Введите новое название для сервера WORK:', currentName || '');
        if (!nextName || nextName.trim() === currentName) return;
        try {
            const res = await api('/api/cabinet/servers/rename', {
                licenseId,
                serverName: nextName.trim(),
            });
            if (res.user) {
                currentUser = { ...res.user };
                onAuthenticated();
            }
        }
        catch (err) {
            alert(err.message);
        }
    }

    async function deleteCabinetServer(licenseId) {
        if (!confirm('Удалить этот неактивированный сервер из вашего реестра?')) return;
        try {
            const res = await api('/api/cabinet/servers/delete', {
                licenseId,
            });
            if (res.user) {
                currentUser = { ...res.user };
                onAuthenticated();
            }
        }
        catch (err) {
            alert(err.message);
        }
    }

    function copyServerToken(licenseId) {
        const inp = $(`#srvTok-${licenseId}`);
        const val = inp?.value || '';
        if (!val) return;
        navigator.clipboard?.writeText(val);
        const st = $(`#srvTokStatus-${licenseId}`);
        if (st) {
            st.textContent = '✓ Токен сервера скопирован в буфер обмена!';
            setTimeout(() => { if (st.textContent.includes('скопирован')) st.textContent = ''; }, 4000);
        }
    }

    async function regenerateServerToken(licenseId) {
        if (!isLoggedIn()) return;
        try {
            const res = await api('/api/cabinet/token', {
                licenseId,
            });
            if (res.user) {
                currentUser = { ...res.user };
                onAuthenticated();
            }
            const st = $(`#srvTokStatus-${licenseId}`);
            if (st) st.textContent = '✓ Выпущен новый токен для этого сервера.';
        }
        catch (err) {
            alert(err.message);
        }
    }

    function downloadServerLicFile(licenseId, fileIdx) {
        const srv = getUserServersList().find(s => s.licenseId === licenseId);
        const f = srv?.licenseFiles?.[Number(fileIdx)];
        if (!f) return;
        const json = JSON.stringify(f.licenseFile || f, null, 2);
        const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = f.fileName || `${licenseId}.lic.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    async function buyForSpecificServer(licenseId, variant = 'license_only') {
        if (variant === 'addons_only') {
            if (openServerAddonBuilders.has(licenseId)) {
                openServerAddonBuilders.delete(licenseId);
            }
            else {
                openServerAddonBuilders.set(licenseId, { seats: 10, tier: 'business', years: 1 });
            }
            renderCabinetServers();
            return;
        }
        try {
            const data = await api('/api/cabinet/orders/draft', {
                licenseId,
                includeBasePak: variant === 'pak',
                includeBaseLicenseOnly: variant === 'license_only',
                tier: 'enterprise',
                addonSeats: 0,
                years: 1,
            });
            if (data.user) {
                currentUser = { ...data.user };
                onAuthenticated();
            }
        }
        catch (err) {
            alert(err.message);
        }
    }

    function updateServerAddonConfig(licenseId, patch = {}, { focusInput = false } = {}) {
        const prev = openServerAddonBuilders.get(licenseId) || { seats: 10, tier: 'business', years: 1 };
        const next = {
            seats: Math.max(1, Math.min(2000, Math.floor(Number(patch.seats ?? prev.seats) || 10))),
            tier: String(patch.tier ?? prev.tier ?? 'business'),
            years: Math.max(1, Math.min(5, Math.floor(Number(patch.years ?? prev.years) || 1))),
        };
        openServerAddonBuilders.set(licenseId, next);
        renderCabinetServers();
        if (focusInput) {
            const inp = $(`[data-addon-seats-input="${licenseId}"]`);
            if (inp) {
                inp.focus();
                try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch { /* ignore */ }
            }
        }
    }

    async function submitServerAddonOrder(licenseId, payMode = 'yookassa') {
        const cfg = openServerAddonBuilders.get(licenseId) || { seats: 10, tier: 'business', years: 1 };
        const q = calcInlineAddonQuote(cfg);
        const isDirectInvoice = payMode === 'invoice' && Boolean(cleanCompanyName(currentUser?.companyName) && currentUser?.inn);
        const popupWin = isDirectInvoice ? window.open('about:blank', '_blank') : null;
        try {
            const data = await api('/api/cabinet/orders/draft', {
                licenseId,
                includeBasePak: false,
                includeBaseLicenseOnly: false,
                tier: q.tier.id,
                addonSeats: q.seats,
                years: q.years,
                paymentMethod: payMode === 'invoice' ? 'invoice' : 'yookassa',
            });
            openServerAddonBuilders.delete(licenseId);
            if (data.user) {
                currentUser = { ...data.user };
            }
            const createdOrderId = data.order?.orderId;
            if (payMode === 'invoice' && createdOrderId) {
                openInvoiceOrderIds.add(createdOrderId);
                onAuthenticated();
                if (isDirectInvoice && (data.invoiceUrl || data.order?.invoiceUrl)) {
                    const invUrl = data.invoiceUrl || data.order.invoiceUrl;
                    if (popupWin) popupWin.location.href = invUrl;
                    else window.open(invUrl, '_blank');
                }
                else {
                    if (popupWin) popupWin.close();
                    setTimeout(() => $(`#invCompany-${createdOrderId}`)?.focus(), 40);
                }
                return;
            }
            onAuthenticated();
            if (payMode === 'yookassa' && createdOrderId) {
                await payCabinetOrder(createdOrderId, 'yookassa');
            }
        }
        catch (err) {
            if (popupWin) popupWin.close();
            alert(err.message);
        }
    }

    async function payFranchiseInstallment(reservationId, { monthNumber = null, earlyPayoff = false, paymentMethod = 'yookassa' } = {}) {
        try {
            const data = await api('/api/cabinet/franchises/pay-installment', {
                reservationId,
                monthNumber: monthNumber != null ? Number(monthNumber) : null,
                earlyPayoff: Boolean(earlyPayoff),
                paymentMethod,
            });
            if (data.user) {
                currentUser = { ...data.user };
                onAuthenticated();
            }
            const url = data.invoiceUrl || data.confirmationUrl;
            if (url) window.open(url, '_blank', 'noopener');
        }
        catch (err) {
            alert(err.message);
        }
    }

    async function cancelFranchiseByUser(reservationId) {
        if (!confirm('Отменить резерв этой региональной франшизы?')) return;
        try {
            const data = await api('/api/cabinet/franchises/cancel', {
                reservationId,
            });
            if (data.user) {
                currentUser = { ...data.user };
                onAuthenticated();
            }
            refreshCatalogRegions();
        }
        catch (err) {
            alert(err.message);
        }
    }

    /* ================= Калькуляторы раздела «Клиентам» ================= */
    function volumeDiscount(seats) {
        const s = Math.max(0, Math.floor(Number(seats) || 0));
        return (D.discounts || []).find(d => s >= d.minSeats) || { discountPercent: 0, minSeats: 1 };
    }
    function markLadder(id, seats) {
        const disc = volumeDiscount(seats);
        $$('#' + id + ' > div').forEach(el => el.classList.toggle('on', seats > 0 && Number(el.dataset.min) === disc.minSeats));
    }
    function segValue(id) { return $('#' + id + ' button.on')?.dataset.tier || 'business'; }
    function bindSeg(id, onChange) {
        $$('#' + id + ' button').forEach(b => b.addEventListener('click', () => {
            $$('#' + id + ' button').forEach(x => x.classList.toggle('on', x === b));
            onChange();
        }));
    }
    const EMPTY_TIER = { id: 'business', name: 'Business', pricePerUserYearRub: 0, licensePricePerUserYearRub: 0, supportPricePerUserYearRub: 0 };
    const tierById = (id) => (D.tiers || []).find(t => t.id === id) || (D.tiers || [])[1] || EMPTY_TIER;
    const packById = (id) => (D.packs || []).find(p => p.id === id) || (D.packs || [])[1] || { id: 'business', name: 'Бизнес', seats: 0, platform: '', hardwarePriceRub: 0 };
    const lines = (rows) => rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');

    /** Собрать конфигурацию заказа из атомов: пак + вариант поставки + годовые/вечные места + продление поддержки. */
    function readClientConfig() {
        const packId = $('#segPak button.on')?.dataset.pack || 'business';
        const variant = $('#segPakVariant button.on')?.dataset.variant || 'pak';
        const baseMode = variant === 'pak' ? 'with_hardware' : (variant === 'license_only' ? 'license_only' : 'none');
        const pack = packById(packId);
        const P = D.pricing || {};
        const extra = Math.max(0, Math.min(2000, Math.floor(Number($('#inpPakExtraSeatsNum')?.value ?? $('#inpPakExtraSeats')?.value) || 0)));
        const years = Math.min(5, Math.max(1, Number($('#inpPakYears')?.value) || 1));
        const tier = tierById(segValue('segPakTier'));
        const perpetual = Math.max(0, Math.min(500, Math.floor(Number($('#inpPerpetualSeats')?.value) || 0)));
        const supportSeats = Math.max(0, Math.min(2000, Math.floor(Number($('#inpSupportSeats')?.value) || 0)));
        const supportYears = Math.min(5, Math.max(1, Number($('#inpSupportYears')?.value) || 1));

        const hasPack = baseMode !== 'none';
        const packSeats = hasPack ? Number(pack.seats || 0) : 0;
        const packSeatsRub = packSeats * (Number(P.perpetualSeatRub) || 0);
        const hardwareRub = baseMode === 'with_hardware' ? Math.max(0, Number(pack.hardwarePriceRub || 0)) : 0;
        const installationRub = baseMode === 'with_hardware' ? (Number(P.installationRub) || 0) : 0;
        const baseTotal = baseMode === 'with_hardware'
            ? hardwareRub + installationRub + packSeatsRub
            : (baseMode === 'license_only' ? packSeatsRub : 0);

        const disc = volumeDiscount(extra + perpetual);
        const addonGross = extra * tier.pricePerUserYearRub * years;
        const addonDiscount = Math.round(addonGross * disc.discountPercent / 100);
        const addonNet = addonGross - addonDiscount;
        const perpGross = perpetual * (Number(P.perpetualSeatRub) || 0);
        const perpDiscount = Math.round(perpGross * disc.discountPercent / 100);
        const perpNet = perpGross - perpDiscount;
        const supportRub = supportSeats * (tier.supportPricePerUserYearRub || 0) * supportYears;
        const total = baseTotal + addonNet + perpNet + supportRub;

        return {
            packId, pack, variant, baseMode, hasPack, packSeats, packSeatsRub, hardwareRub, installationRub, baseTotal,
            extra, years, tier, perpetual, supportSeats, supportYears,
            disc, addonDiscount, addonNet, perpDiscount, perpNet, supportRub, total,
        };
    }

    function syncClientSeats(v) {
        const n = Math.max(0, Math.min(2000, Number(v) || 0));
        if ($('#inpPakExtraSeats')) $('#inpPakExtraSeats').value = Math.min(150, n);
        if ($('#inpPakExtraSeatsNum')) $('#inpPakExtraSeatsNum').value = n;
        recalcBaseOrder();
    }

    function recalcBaseOrder() {
        if (!$('#lblPakTotal')) return;
        const c = readClientConfig();
        if ($('#inpPakExtraSeatsNum') && Number($('#inpPakExtraSeatsNum').value) !== c.extra) {
            $('#inpPakExtraSeatsNum').value = c.extra;
        }

        $('#lblPakTotal').textContent = rub(c.total);
        if ($('#lblPakDiscount')) {
            $('#lblPakDiscount').textContent = c.disc.discountPercent > 0
                ? `Скидка за количество −${c.disc.discountPercent}% на докупаемые места (экономия ${rub(c.addonDiscount + c.perpDiscount)})`
                : (c.baseMode === 'with_hardware'
                    ? `«${c.pack.name}»: железо + инсталляция + ${c.packSeats} вечных мест + 1 год Enterprise`
                    : (c.baseMode === 'license_only'
                        ? `Лицензия «${c.pack.name}»: ${c.packSeats} вечных мест + 1 год Enterprise`
                        : 'Только доп. места и услуги — база уже есть'));
        }
        const rows = [];
        if (c.baseMode === 'with_hardware') {
            rows.push([`Платформа «${esc(c.pack.name)}» (${esc(c.pack.platform)})`, rub(c.hardwareRub)]);
            rows.push(['Инсталляция (развёртывание, модели, привязка, обучение)', rub(c.installationRub)]);
            rows.push([`Вечные места «${esc(c.pack.name)}»: ${c.packSeats}`, rub(c.packSeatsRub)]);
        }
        else if (c.baseMode === 'license_only') {
            rows.push([`Вечные места «${esc(c.pack.name)}»: ${c.packSeats}`, rub(c.packSeatsRub)]);
        }
        if (c.extra > 0) {
            rows.push([`Годовые места · ${esc(c.tier.name)} (${c.years} г., лицензия ${rub(c.tier.licensePricePerUserYearRub)} + поддержка ${rub(c.tier.supportPricePerUserYearRub)})`, `${c.extra} мест · ${rub(c.addonNet)}`]);
        }
        if (c.perpetual > 0) {
            rows.push(['Вечные места доп. (25 годовых лицензий)', `${c.perpetual} мест · ${rub(c.perpNet)}`]);
        }
        if (c.supportSeats > 0) {
            rows.push([`Продление поддержки · ${esc(c.tier.name)} (${c.supportYears} г.)`, `${c.supportSeats} мест · ${rub(c.supportRub)}`]);
        }
        $('#lblPakBreakdown').innerHTML = lines(rows);
        markLadder('ladderPricing', c.extra + c.perpetual);
    }

    async function buyClientConfig() {
        const c = readClientConfig();
        if (c.total <= 0) {
            const st0 = $('#pakOrderStatus');
            if (st0) st0.textContent = 'Выберите пак, дополнительные места или продление поддержки';
            return;
        }
        const addonSeats = c.extra;
        const years = c.years;
        const tier = c.tier.id;
        const intentTitle = c.baseMode === 'with_hardware'
            ? `Пак «${c.pack.name}» с платформой${addonSeats > 0 ? ` + ${addonSeats} годовых мест` : ''}${c.perpetual > 0 ? ` + ${c.perpetual} вечных мест` : ''}`
            : (c.baseMode === 'license_only'
                ? `Лицензия «${c.pack.name}» (${c.packSeats} вечных мест)${addonSeats > 0 ? ` + ${addonSeats} годовых мест` : ''}${c.perpetual > 0 ? ` + ${c.perpetual} вечных мест` : ''}`
                : `Дополнительные места и услуги${addonSeats > 0 ? ` (${addonSeats} годовых мест на ${years} г.)` : ''}${c.perpetual > 0 ? ` + ${c.perpetual} вечных мест` : ''}${c.supportSeats > 0 ? ` + продление поддержки ${c.supportSeats} мест` : ''}`);

        if (!isUserReadyForOrders()) {
            requireAuthAndOferta(() => buyClientConfig(), { intentTitle });
            return;
        }
        const st = $('#pakOrderStatus');
        if (st) st.textContent = 'Добавляем заказ в ваш Личный кабинет…';
        try {
            const pickedLicId = $('#selClientTargetServer')?.value || '';
            const data = await api('/api/cabinet/orders/draft', {
                licenseId: pickedLicId,
                createNewServer: pickedLicId === 'NEW',
                packId: c.packId,
                baseMode: c.baseMode,
                tier,
                addonSeats,
                years,
                perpetualSeats: c.perpetual,
                supportRenewalSeats: c.supportSeats,
                supportTier: tier,
                supportYears: c.supportYears,
            });
            if (data.user) {
                currentUser = { ...data.user };
                onAuthenticated();
            }
            if (st) st.textContent = '';
            goCabinet('orders');
        }
        catch (err) {
            if (st) st.textContent = err.message;
        }
    }

    async function payCabinetOrder(orderId, paymentMethod = 'yookassa') {
        if (!orderId) return;
        let companyName = '';
        let inn = '';
        let kpp = '';
        let legalAddress = '';
        const errBox = $(`#invErr-${orderId}`);
        if (errBox) {
            errBox.style.display = 'none';
            errBox.textContent = '';
        }

        if (paymentMethod === 'invoice') {
            openInvoiceOrderIds.add(orderId);
            const invBox = $(`#invBox-${orderId}`);
            if (invBox) invBox.style.display = '';
            companyName = cleanCompanyName($(`#invCompany-${orderId}`)?.value) || cleanCompanyName(currentUser?.companyName);
            inn = $(`#invInn-${orderId}`)?.value.trim() || currentUser?.inn || '';
            kpp = $(`#invKpp-${orderId}`)?.value.trim() || currentUser?.kpp || '';
            legalAddress = $(`#invAddr-${orderId}`)?.value.trim() || currentUser?.legalAddress || '';

            if (!companyName || !inn) {
                if (errBox) {
                    errBox.style.display = '';
                    errBox.textContent = !companyName
                        ? 'Укажите наименование организации или ИП (например, ООО «Маслоторг») для выставления счёта-договора.'
                        : 'Укажите ИНН организации (10 или 12 цифр) для выставления счёта-договора.';
                }
                (!companyName ? $(`#invCompany-${orderId}`) : $(`#invInn-${orderId}`))?.focus();
                return;
            }
        }

        // Открываем вкладку синхронно в момент клика пользователя (до await), чтобы браузер не блокировал окно
        const popupWin = window.open('about:blank', '_blank');

        try {
            const data = await api('/api/cabinet/orders/pay', {
                orderId,
                paymentMethod,
                companyName,
                inn,
                kpp,
                legalAddress,
            });
            if (data.user) {
                currentUser = { ...data.user };
                onAuthenticated();
            }
            const url = data.invoiceUrl || data.confirmationUrl || (paymentMethod === 'invoice' ? `/api/orders/${encodeURIComponent(orderId)}/invoice` : '');
            if (url) {
                if (popupWin) popupWin.location.href = url;
                else location.href = url;
            }
            else if (popupWin) {
                popupWin.close();
            }
        }
        catch (err) {
            if (popupWin) popupWin.close();
            if (errBox) {
                errBox.style.display = '';
                errBox.textContent = err.message;
            }
            else {
                alert(err.message);
            }
        }
    }

    async function cancelCabinetOrder(orderId) {
        if (!orderId) return;
        try {
            const data = await api('/api/cabinet/orders/cancel', {
                orderId,
            });
            if (data.user) {
                currentUser = { ...data.user };
                onAuthenticated();
            }
            refreshCatalogRegions();
        }
        catch (err) {
            alert(err.message);
        }
    }

    async function generateCabinetToken() {
        if (!isLoggedIn()) return;
        try {
            const res = await api('/api/cabinet/token', {});
            if (res?.token) {
                if (currentUser) currentUser.hubToken = res.token;
                if ($('#inpCabinetHubToken')) $('#inpCabinetHubToken').value = res.token;
            }
        }
        catch (err) { alert(err.message); }
    }

    function recalcPartner() {
        const m = Number($('#rngPartnerSales').value) || 0;
        const F = D.franchise;
        const ratio = Math.min(1, (m * 1e6) / F.maxDiscountAnnualSalesRub);
        const disc = Math.round((F.minDiscountPercent + ratio * (F.maxDiscountPercent - F.minDiscountPercent)) * 10) / 10;
        const level = disc >= 50 ? 'Diamond' : disc >= 40 ? 'Platinum' : disc >= 30 ? 'Gold' : disc >= 20 ? 'Silver' : 'Start';
        $('#lblPartnerSales').textContent = m + ' млн ₽';
        $('#outPartnerDisc').textContent = disc + '%';
        // Скидка партнёра применяется только к лицензиям на места (база «Бизнес» 10 мест — из каталога D.product).
        $('#outPartnerMargin').textContent = rub(Math.round((D.product?.baseLicensePriceRub || 0) * disc / 100));
        $('#outPartnerLevel').textContent = level;
    }

    /* ================= ИИ-консультант (демо) и мультиагентная схема ================= */
    let mockTimer = null;
    function playConsultantMock() {
        const body = $('#mockBody');
        if (!body) return;
        clearTimeout(mockTimer);
        body.innerHTML = '';
        const script = [
            ['u', 'Почему по счёту 41 не сходится остаток на конец октября?'],
            ['a', 'Проверил обороты счёта 41 за октябрь: две приходные операции от «Нефтехим-Поставки» сохранены, но не проведены — поэтому остаток меньше на 184 250 ₽.', ['Анализ счёта', 'Поиск объектов', 'Журнал проводок']],
            ['u', 'Проведи их и пришли сводку директору.'],
            ['a', 'Готово: операции проведены двойной записью, ведомость пересчитана. Сводку отправил директору в ленту подразделения и сохранил консультацию в вашем кабинете.', ['Проведение операции', 'Отчёт', 'Поручение']],
            ['v', ''],
        ];
        let i = 0;
        const next = () => {
            if (currentStage !== 'product' || i >= script.length) return;
            const [who, text, tools] = script[i++];
            const el = document.createElement('div');
            if (who === 'v') {
                el.className = 'bubble a';
                el.innerHTML = `<div style="display:flex;align-items:center;gap:12px">${icon('mic')}<span class="wave">${'<i></i>'.repeat(18)}</span><span class="small muted">голосовой диалог</span></div>`;
                $$('.wave i', el).forEach((b, k) => { b.style.animationDelay = (k * 0.07) + 's'; });
            }
            else {
                el.className = 'bubble ' + who;
                el.innerHTML = esc(text) + (tools ? `<div class="tools">${tools.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : '');
            }
            body.appendChild(el);
            mockTimer = setTimeout(next, who === 'u' ? 1300 : 2200);
        };
        mockTimer = setTimeout(next, 400);
    }

    const AGENT_ICONS = {
        explore: 'search', web: 'globe', general: 'bolt', analyst: 'ledger', secretary: 'chat', auditor: 'shield',
        builder: 'flow', developer: 'chip', reviewer: 'check', 'it-admin': 'server', integrator: 'disk', negotiator: 'agents', operator: 'user',
    };
    function renderOrbit() {
        const svg = $('#agentsOrbit');
        const agents = D.ai?.agents || [];
        if (!svg || !agents.length) return;
        const C = 300, R = 228;
        let links = '', nodes = '';
        agents.forEach((a, i) => {
            const ang = -Math.PI / 2 + i * 2 * Math.PI / agents.length;
            const x = C + R * Math.cos(ang), y = C + R * Math.sin(ang);
            const lx = C + 70 * Math.cos(ang), ly = C + 70 * Math.sin(ang);
            links += `<line class="link" data-i="${i}" x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
            if (!reduceMotion)
                links += `<circle class="pulse" r="3"><animateMotion dur="${(2.4 + (i % 4) * 0.5).toFixed(1)}s" begin="${(i * 0.37).toFixed(2)}s" repeatCount="indefinite" path="M${lx.toFixed(1)},${ly.toFixed(1)} L${x.toFixed(1)},${y.toFixed(1)}"/></circle>`;
            const below = y > C + 20;
            nodes += `<g class="node" data-i="${i}" tabindex="0">
                <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="27"/>
                <g transform="translate(${(x - 11).toFixed(1)},${(y - 11).toFixed(1)}) scale(.92)" stroke="var(--brand-2)" fill="none" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${(D.icons || {})[AGENT_ICONS[a.id]] || ''}"/></g>
                <text x="${x.toFixed(1)}" y="${(below ? y + 45 : y - 37).toFixed(1)}" text-anchor="middle">${esc(a.title)}</text>
            </g>`;
        });
        svg.innerHTML = `
            <circle class="core-ring" cx="${C}" cy="${C}" r="${R}" stroke-dasharray="2 8"/>
            <circle class="core-ring" cx="${C}" cy="${C}" r="92"/>
            ${links}
            <circle cx="${C}" cy="${C}" r="66" fill="var(--panel-solid)" stroke="var(--brand)" stroke-width="1.5"/>
            <image href="${assetBase}odant-logo.png" x="${C - 38}" y="${C - 46}" width="76" height="76"/>
            <text x="${C}" y="${C + 46}" text-anchor="middle" fill="var(--text)" font-size="12" font-weight="700" font-family="Manrope, sans-serif">Основной агент</text>
            ${nodes}`;
        const title = $('#agentTitle'), desc = $('#agentDesc');
        const defTitle = title.textContent, defDesc = desc.textContent;
        const set = (i) => {
            $$('.node', svg).forEach(n => n.classList.toggle('on', Number(n.dataset.i) === i));
            $$('.link', svg).forEach(l => l.classList.toggle('on', Number(l.dataset.i) === i));
            if (i < 0) { title.textContent = defTitle; desc.textContent = defDesc; return; }
            title.textContent = agents[i].title;
            desc.textContent = agents[i].description + '. Работает в рамках прав поручившего сотрудника и возвращает основному агенту итоговый отчёт.';
        };
        $$('.node', svg).forEach(n => {
            n.addEventListener('pointerenter', () => set(Number(n.dataset.i)));
            n.addEventListener('focus', () => set(Number(n.dataset.i)));
        });
        svg.addEventListener('pointerleave', () => set(-1));
    }

    /* ================= Карта субъектов РФ ================= */
    const MAP = { ready: false, W: 1000, H: 551, geo: new Map(), view: { x: 0, y: 0, w: 1000, h: 551 }, target: null, anim: 0, district: '', hover: null, drag: null, moved: false };
    const LEVELS = (v) => v <= 0 ? 0 : v === 1 ? 1 : v === 2 ? 2 : v <= 4 ? 3 : v <= 7 ? 4 : 5;
    const regionBy = (code) => REGIONS.find(r => (r.regionCode || r.code) === code);
    const codeOf = (r) => r.regionCode || r.code;
    const nameOf = (r) => r.regionName || r.name;
    const quotaOf = (r) => r.maxPartnersQuota ?? Math.max(1, Math.round(r.populationMillions));
    const vacantOf = (r) => r.vacantFranchises ?? quotaOf(r);
    const feeOf = (r) => r.franchiseFeeRub ?? Math.round(D.franchise.baseFranchiseFeeRub * r.economicIndex);
    const shortName = (n) => n
        .replace(/^Республика\s+/, '').replace(/\s+Республика$/, '')
        .replace(/\s+(область|край)$/, '').replace(/\s+автономн(ый округ|ая область)$/, ' АО')
        .replace(/\s+—.*$/, '').replace(/\s*\(.*\)$/, '');
    const visibleRegions = () => REGIONS.filter(r => !r.hidden);

    async function initMap() {
        const svg = $('#russiaMapSvg');
        if (!svg) return;
        let geo;
        try { geo = await (await fetch(assetBase + 'russia-regions.json')).json(); }
        catch { $('#mapSource').textContent = 'Не удалось загрузить контуры субъектов'; return; }
        MAP.W = geo.width; MAP.H = geo.height;
        MAP.view = { x: 0, y: 0, w: MAP.W, h: MAP.H };
        svg.setAttribute('viewBox', `0 0 ${MAP.W} ${MAP.H}`);
        svg.style.aspectRatio = `${MAP.W} / ${MAP.H}`;
        const gR = $('#mapRegions'), gD = $('#mapDots'), gL = $('#mapLabels');
        let pathsHtml = '', dotsHtml = '', labelsHtml = '';
        for (const g of geo.regions) {
            MAP.geo.set(g.code, g);
            pathsHtml += `<path class="rg" data-code="${g.code}" d="${g.d}"/>`;
            const [x0, y0, x1, y1] = g.bbox;
            if ((x1 - x0) * (y1 - y0) < 120)
                dotsHtml += `<circle class="map-dot" data-code="${g.code}" cx="${g.cx}" cy="${g.cy}" r="3.4"/>`;
            const r = regionBy(g.code);
            if (r) labelsHtml += `<text class="map-label" x="${g.cx}" y="${g.cy}">${esc(shortName(nameOf(r)))}</text>`;
        }
        gR.innerHTML = pathsHtml;
        gD.innerHTML = dotsHtml;
        gL.innerHTML = labelsHtml;
        const hq = REGIONS.find(r => r.headquarters) || regionBy('RU-RYA');
        const hqGeo = hq && MAP.geo.get(codeOf(hq));
        if (hqGeo) {
            const base = `translate(${hqGeo.cx},${hqGeo.cy})`;
            $('#mapPins').insertAdjacentHTML('beforeend', `<g class="hq-pin" id="hqPin" data-base="${base}" transform="${base}"><circle class="halo" r="7"/><image href="${assetBase}odant-logo.png" x="-7" y="-7" width="14" height="14"/></g>`);
        }
        $('#mapSource').textContent = 'Границы субъектов: © участники OpenStreetMap';
        MAP.ready = true;
        bindMap(svg);
        paintMap();
        applyView();
    }

    function paintMap() {
        if (!MAP.ready) return;
        for (const el of $$('#mapRegions .rg, #mapDots .map-dot')) {
            const r = regionBy(el.dataset.code);
            const lvl = r ? LEVELS(vacantOf(r)) : -1;
            const dim = MAP.district && r && r.district !== MAP.district;
            el.setAttribute('class', (el.tagName === 'circle' ? 'map-dot' : 'rg') + (lvl >= 0 ? ' l' + lvl : '') + (dim ? ' dim' : ''));
        }
        const total = visibleRegions().reduce((s, r) => s + vacantOf(r), 0);
        if ($('#statVacant')) $('#statVacant').textContent = total;
    }

    function clampView(v) {
        const w = Math.max(MAP.W / 16, Math.min(MAP.W, v.w));
        const h = w * MAP.H / MAP.W;
        const x = Math.max(-w * 0.3, Math.min(MAP.W - w * 0.7, v.x));
        const y = Math.max(-h * 0.3, Math.min(MAP.H - h * 0.7, v.y));
        return { x, y, w, h };
    }
    function setView(v, animate = true) {
        MAP.target = clampView(v);
        if (!animate || reduceMotion) { MAP.view = { ...MAP.target }; applyView(); return; }
        if (!MAP.anim) MAP.anim = requestAnimationFrame(stepView);
    }
    function stepView() {
        const v = MAP.view, t = MAP.target;
        const k = 0.2;
        v.x += (t.x - v.x) * k; v.y += (t.y - v.y) * k; v.w += (t.w - v.w) * k; v.h = v.w * MAP.H / MAP.W;
        applyView();
        if (Math.abs(t.w - v.w) < 0.4 && Math.abs(t.x - v.x) < 0.4 && Math.abs(t.y - v.y) < 0.4) {
            MAP.view = { ...t }; applyView(); MAP.anim = 0; return;
        }
        MAP.anim = requestAnimationFrame(stepView);
    }
    function applyView() {
        const v = MAP.view, svg = $('#russiaMapSvg');
        if (!svg) return;
        svg.setAttribute('viewBox', `${v.x.toFixed(2)} ${v.y.toFixed(2)} ${v.w.toFixed(2)} ${v.h.toFixed(2)}`);
        const z = v.w / MAP.W;
        const labels = $('#mapLabels');
        labels.classList.toggle('show', z < 0.55);
        labels.setAttribute('font-size', (v.w / 78).toFixed(2));
        labels.setAttribute('stroke-width', (v.w / 330).toFixed(2));
        $$('#mapDots circle').forEach(c => c.setAttribute('r', (3.4 * Math.max(z, 0.35)).toFixed(2)));
        for (const pin of $$('#mapPins > g'))
            pin.setAttribute('transform', pin.dataset.base + ` scale(${Math.max(z, 0.3).toFixed(3)})`);
        $('#mapBox').style.touchAction = z < 0.999 ? 'none' : 'pan-y';
    }
    function toSvgPoint(e) {
        const rect = $('#russiaMapSvg').getBoundingClientRect();
        const v = MAP.view;
        return { x: v.x + (e.clientX - rect.left) / rect.width * v.w, y: v.y + (e.clientY - rect.top) / rect.height * v.h };
    }
    function zoomAt(pt, k) {
        const v = MAP.target || MAP.view;
        const w = Math.max(MAP.W / 16, Math.min(MAP.W, v.w * k));
        const kk = w / v.w;
        setView({ x: pt.x - (pt.x - v.x) * kk, y: pt.y - (pt.y - v.y) * kk, w });
    }
    function zoomToBBox([x0, y0, x1, y1], minW = MAP.W / 7) {
        const pad = 0.18;
        let w = Math.max(x1 - x0, (y1 - y0) * MAP.W / MAP.H) * (1 + pad * 2);
        w = Math.max(minW, Math.min(MAP.W, w));
        const h = w * MAP.H / MAP.W;
        setView({ x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w });
    }
    function resetView() { setView({ x: 0, y: 0, w: MAP.W }); }

    function bindMap(svg) {
        const tip = $('#mapTip'), box = $('#mapBox');
        svg.addEventListener('wheel', (e) => {
            e.preventDefault();
            zoomAt(toSvgPoint(e), Math.exp(e.deltaY * 0.0016));
        }, { passive: false });
        svg.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            MAP.drag = { sx: e.clientX, sy: e.clientY, v: { ...MAP.view }, id: e.pointerId };
            MAP.moved = false;
        });
        svg.addEventListener('pointermove', (e) => {
            if (MAP.drag) {
                const dx = e.clientX - MAP.drag.sx, dy = e.clientY - MAP.drag.sy;
                if (!MAP.moved && Math.hypot(dx, dy) > 4) {
                    MAP.moved = true;
                    svg.classList.add('dragging');
                    try { svg.setPointerCapture(MAP.drag.id); } catch { /* указатель уже отпущен */ }
                    hideTip();
                }
                if (MAP.moved) {
                    const rect = svg.getBoundingClientRect();
                    const s = MAP.drag.v.w / rect.width;
                    if (MAP.anim) { cancelAnimationFrame(MAP.anim); MAP.anim = 0; }
                    setView({ x: MAP.drag.v.x - dx * s, y: MAP.drag.v.y - dy * s, w: MAP.drag.v.w }, false);
                    return;
                }
            }
            const el = e.target.closest && e.target.closest('[data-code]');
            const code = el?.dataset.code || null;
            if (code !== MAP.hover) {
                MAP.hover = code;
                const g = code && MAP.geo.get(code);
                $('#mapHover').setAttribute('d', g ? g.d : '');
            }
            if (!code) { hideTip(); return; }
            const r = regionBy(code);
            if (!r) { hideTip(); return; }
            const vac = vacantOf(r), q = quotaOf(r);
            tip.innerHTML = `<b>${esc(nameOf(r))}</b>
                <div class="r"><span>Округ</span><em>${esc(r.district)}</em></div>
                <div class="r"><span>Население</span><em>${String(r.populationMillions).replace('.', ',')} млн</em></div>
                <div class="r"><span>Вакантно</span><em style="color:${vac > 0 ? 'var(--ok)' : 'var(--danger)'}">${vac} из ${q}</em></div>
                <div class="r"><span>Паушальный взнос</span><em>${rub(feeOf(r))}</em></div>`;
            const br = box.getBoundingClientRect();
            let x = e.clientX - br.left + 16, y = e.clientY - br.top + 16;
            const tw = tip.offsetWidth || 200, th = tip.offsetHeight || 110;
            if (x + tw > br.width - 8) x = e.clientX - br.left - tw - 16;
            if (y + th > br.height - 8) y = e.clientY - br.top - th - 16;
            tip.style.left = x + 'px';
            tip.style.top = y + 'px';
            tip.classList.add('show');
        });
        const endDrag = () => {
            if (MAP.drag && MAP.moved) setTimeout(() => { MAP.moved = false; }, 0);
            MAP.drag = null;
            svg.classList.remove('dragging');
        };
        svg.addEventListener('pointerup', endDrag);
        svg.addEventListener('pointercancel', endDrag);
        svg.addEventListener('pointerleave', () => { if (!MAP.drag) { MAP.hover = null; $('#mapHover').setAttribute('d', ''); hideTip(); } });
        svg.addEventListener('click', (e) => {
            if (MAP.moved) return;
            const el = e.target.closest && e.target.closest('[data-code]');
            if (el) selectRegion(el.dataset.code);
        });
        svg.addEventListener('dblclick', (e) => { e.preventDefault(); zoomAt(toSvgPoint(e), 0.5); });
        $$('[data-zoom]').forEach(b => b.addEventListener('click', () => {
            const v = MAP.view;
            const c = { x: v.x + v.w / 2, y: v.y + v.h / 2 };
            if (b.dataset.zoom === 'in') zoomAt(c, 0.6);
            else if (b.dataset.zoom === 'out') zoomAt(c, 1.6);
            else { setDistrict(''); resetView(); }
        }));
        function hideTip() { tip.classList.remove('show'); }
    }

    function setDistrict(d, { zoom = true } = {}) {
        MAP.district = d;
        $$('#districtChips .chip').forEach(c => c.classList.toggle('on', c.dataset.district === d));
        paintMap();
        renderRegionsTable();
        if (!zoom || !MAP.ready) return;
        if (!d) { resetView(); return; }
        const boxes = visibleRegions().filter(r => r.district === d).map(r => MAP.geo.get(codeOf(r))?.bbox).filter(Boolean);
        if (!boxes.length) return;
        zoomToBBox([
            Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])),
            Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3])),
        ], MAP.W / 6);
    }

    function selectRegion(code, { zoom = false, scrollTable = false } = {}) {
        const r = regionBy(code);
        if (!r) return;
        selectedCode = codeOf(r);
        const g = MAP.geo.get(selectedCode);
        $('#mapSel').setAttribute('d', g ? g.d : '');
        $('#selPin')?.remove();
        if (g) {
            const base = `translate(${g.cx},${g.cy})`;
            $('#mapPins').insertAdjacentHTML('beforeend', `<g class="sel-pin" id="selPin" data-base="${base}" transform="${base}"><circle class="halo" r="7"/><circle r="3.6" fill="var(--warn)" stroke="#fff" stroke-width="1.4"/></g>`);
            applyView();
            if (zoom) zoomToBBox(g.bbox);
        }
        const vac = vacantOf(r), q = quotaOf(r), fee = feeOf(r);
        $('#mapRegDistrict').textContent = `${r.district} · ${D.districts?.[r.district] || ''} федеральный округ`;
        $('#mapRegName').textContent = nameOf(r);
        $('#mapRegMeta').textContent = `Население ${String(r.populationMillions).replace('.', ',')} млн` + (r.grpTrillionRub ? ` · ВРП ≈ ${String(r.grpTrillionRub).replace('.', ',')} трлн ₽` : '') + (r.headquarters ? ' · головной офис ODANT' : '');
        $('#mapRegVacant').textContent = `${vac} из ${q}`;
        $('#mapRegOccupied').textContent = (r.occupiedFranchisesCount ? `занято ${r.occupiedFranchisesCount}` : 'все квоты свободны');
        $('#mapRegFee').textContent = rub(fee);
        $('#mapRegIndex').textContent = '× ' + String(r.economicIndex).replace('.', ',');
        $('#mapRegRest').textContent = rub(Math.max(0, fee - D.franchise.reservationDepositRub));
        const ring = $('#ringFg');
        ring.style.strokeDashoffset = String(201 * (1 - (q ? vac / q : 0)));
        ring.style.stroke = vac > 0 ? 'var(--ok)' : 'var(--danger)';
        $('#ringTxt').textContent = vac;
        const btn = $('#btnReserveSelected');
        btn.disabled = vac <= 0;
        btn.textContent = vac > 0 ? `Зарезервировать · невозвратный залог ${rub(D.franchise.reservationDepositRub)}` : 'Все франшизы субъекта заняты';
    }

    const SORT = { key: 'populationMillions', dir: -1 };
    function renderRegionsTable() {
        const tbody = $('#regionsTableBody');
        if (!tbody) return;
        const q = ($('#inpRegionFilter')?.value || '').trim().toLowerCase();
        const rows = visibleRegions()
            .filter(r => !MAP.district || r.district === MAP.district)
            .filter(r => !q || nameOf(r).toLowerCase().includes(q) || r.district.toLowerCase().includes(q) || codeOf(r).toLowerCase().includes(q))
            .map(r => ({ r, name: nameOf(r), district: r.district, populationMillions: r.populationMillions, vacantFranchises: vacantOf(r), franchiseFeeRub: feeOf(r) }))
            .sort((a, b) => {
                const va = a[SORT.key], vb = b[SORT.key];
                return (typeof va === 'string' ? va.localeCompare(vb, 'ru') : va - vb) * SORT.dir;
            });
        $$('.t th[data-sort]').forEach(th => {
            th.classList.toggle('sorted', th.dataset.sort === SORT.key);
            th.querySelector('.arr').textContent = th.dataset.sort === SORT.key ? (SORT.dir > 0 ? '↑' : '↓') : '↕';
        });
        $('#regionsTableBody').innerHTML = rows.map(({ r, vacantFranchises: vac }) => {
            const q2 = quotaOf(r);
            const code = codeOf(r);
            return `<tr data-code="${code}" class="${code === selectedCode ? 'on' : ''}">
                <td><b>${esc(nameOf(r))}</b>${r.headquarters ? ' <span class="tag">офис ODANT</span>' : ''}</td>
                <td class="muted">${esc(r.district)}</td>
                <td class="num">${String(r.populationMillions).replace('.', ',')} млн</td>
                <td><span class="bar ${vac <= 0 ? 'zero' : ''}"><i style="--p:${q2 ? Math.round(vac / q2 * 100) : 0}%"></i><span>${vac} из ${q2}</span></span></td>
                <td class="num"><b>${rub(feeOf(r))}</b></td>
                <td><button class="btn ${vac > 0 ? 'btn-primary' : 'btn-ghost'} btn-sm" data-reserve="${code}" ${vac > 0 ? '' : 'disabled'}>${vac > 0 ? 'Зарезервировать' : 'Занято'}</button></td>
            </tr>`;
        }).join('') || '<tr><td colspan="6" class="muted">Ничего не найдено</td></tr>';
    }

    function mergeRegion(q) {
        if (!q) return;
        const i = REGIONS.findIndex(r => codeOf(r) === (q.regionCode || q.code));
        if (i >= 0) REGIONS[i] = { ...REGIONS[i], ...q };
    }
    async function reserveRegionFranchise(code) {
        code = code || selectedCode;
        if (!code) return;
        selectRegion(code);
        const reg = REGIONS.find(r => codeOf(r) === code);
        const regTitle = reg ? nameOf(reg) : code;
        if (!isUserReadyForOrders()) {
            requireAuthAndOferta(() => reserveRegionFranchise(code), {
                intentTitle: `Резервирование франшизы (${regTitle})`,
            });
            return;
        }
        const msg = $('#partnerActionMsg');
        if (msg) msg.textContent = 'Добавляем резерв франшизы в ваш Личный кабинет…';
        try {
            const data = await api('/api/cabinet/orders/draft', {
                kind: 'franchise_reservation',
                regionCode: code,
            });
            if (data.user) {
                currentUser = { ...data.user };
                onAuthenticated();
            }
            if (msg) msg.textContent = '';
            refreshCatalogRegions();
            goCabinet('franchises');
        }
        catch (err) {
            if (msg) msg.textContent = err.message;
        }
    }
    window.reserveRegionFranchise = reserveRegionFranchise;

    /* ================= Поддержка и синхронизация квот ================= */
    async function sendBot() {
        const box = $('#botReplyBox');
        try {
            const data = await api('/api/bots/' + $('#botChannel').value + '/webhook', {
                chat_id: $('#botChatId').value.trim(),
                text: $('#botText').value,
                user_name: currentUser?.companyName || 'Клиент ODANT-WORK',
            });
            box.textContent = data.reply || data.result?.reply || JSON.stringify(data, null, 2);
        }
        catch (err) { box.textContent = err.message; }
        if (isLoggedIn()) {
            try {
                const me = await api('/api/auth/me');
                if (me.authenticated && me.user) {
                    currentUser = { ...me.user };
                    updateClientSupportCard();
                }
            }
            catch { /* ignore */ }
        }
    }

    /** Карточки тарифов SLA — рендер из D.tiers (единый источник — каталог, без статических цен в вёрстке). */
    function renderTiers() {
        const box = $('#tiersGrid');
        if (!box) return;
        const tiers = D.tiers || [];
        box.innerHTML = tiers.map(t => {
            const featured = t.id === 'business';
            return `<article class="card spot tier ${featured ? 'card-glow featured' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                <h3 class="h3" style="margin:0;font-size:22px">${esc(t.name)}</h3>
                <span class="tag ${featured ? 'ok' : ''}">${esc(t.badge || '')}</span>
            </div>
            <div class="tier-price">${rub(t.supportPricePerUserYearRub)} <small>/ место в год — поддержка</small></div>
            <div class="react"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg> ${esc(t.reactionLabel || '')}${t.scheduleLabel ? ' · ' + esc(t.scheduleLabel) : ''}</div>
            <ul class="list">${(t.features || []).map(f => `<li>${esc(f)}</li>`).join('')}</ul>
            <button class="btn ${featured ? 'btn-primary' : 'btn-ghost'}" data-action="pick-tier" data-tier="${esc(t.id)}">Докупить места ${esc(t.name)}</button>
        </article>`;
        }).join('');
    }

    /** Гидратация статических текстов с ценами из D (каталог/снимок), чтобы витрина не расходилась с прайсом. */
    function renderStaticPricing() {
        const P = D.pricing || {};
        const packs = D.packs || [];
        const tiers = D.tiers || [];
        const start = packs.find(p => p.id === 'start') || packs[0];
        const ht = $('#heroTitlePricing');
        if (ht && start) ht.textContent = `ODANT-WORK · паки от ${rub(start.priceFromRub)}`;
        const hp = $('#heroPriceFrom');
        if (hp && start) hp.textContent = 'от ' + rub(start.priceFromRub);
        const instInfo = $('#segPakVariant small[data-install-info]');
        if (instInfo && P.installationRub) instInfo.textContent = `железо по прайсу + инсталляция ${rub(P.installationRub)} + места`;
        const tierLabel = $('#tierLicenseLabel');
        if (tierLabel && P.annualLicensePerSeatRub) tierLabel.textContent = `Уровень поддержки доп. мест (лицензия ${rub(P.annualLicensePerSeatRub)} + поддержка)`;
        const perpLabel = $('#perpetualSeatsLabel');
        if (perpLabel && P.perpetualSeatRub) perpLabel.textContent = `Дополнительные вечные места (${rub(P.perpetualSeatRub)}/место)`;
        const hn = $('#heroPricingNote');
        if (hn && P.annualLicensePerSeatRub) {
            const t = Object.fromEntries(tiers.map(x => [x.id, x]));
            hn.innerHTML = `Цена собирается из атомов: годовая лицензия на место — <b>${esc(rub(P.annualLicensePerSeatRub))}/год</b> (ИИ-система включена), вечное место — <b>${esc(rub(P.perpetualSeatRub))}</b> (${esc(P.perpetualMultiplierYears)} годовых лицензий, бессрочно), поддержка — Start ${esc(rub(t.start?.supportPricePerUserYearRub))} / Business ${esc(rub(t.business?.supportPricePerUserYearRub))} / Enterprise ${esc(rub(t.enterprise?.supportPricePerUserYearRub))} за место в год, инсталляция — <b>${esc(rub(P.installationRub))}</b>, железо — по рыночному прайсу на дату заказа (обновляется ежемесячно). Пак = железо + инсталляция + лот вечных мест + 1-й год поддержки Enterprise.`;
        }
        $$('#segPak button').forEach(b => {
            const pack = packs.find(x => x.id === b.dataset.pack);
            const s = b.querySelector('small[data-pack-info]');
            if (pack && s) s.textContent = `${pack.seats} вечных мест · ${pack.platform}`;
        });
        $$('#segPakTier button').forEach(b => {
            const t = tierById(b.dataset.tier);
            const s = b.querySelector('small[data-tier-info]');
            if (s && t.supportPricePerUserYearRub) s.textContent = `Поддержка ${rub(t.supportPricePerUserYearRub)} · всего ${rub(t.pricePerUserYearRub)}/год`;
        });
        const solo = $('#soloPricingNote');
        if (solo && P.annualLicensePerSeatRub) {
            solo.innerHTML = `Сразу после установки из <code>npm</code> система работает бесплатно в режиме <b>«Солопренер»</b>: 1 одновременная сессия BOSS с полной агентской ИИ-системой, без SLA-поддержки. Годовая лицензия на место — <b>${esc(rub(P.annualLicensePerSeatRub))}/год</b> (ИИ включён), вечное место — <b>${esc(rub(P.perpetualSeatRub))}</b> (${esc(P.perpetualMultiplierYears)} годовых), поддержка — отдельный атом: ${tiers.map(t => esc(rub(t.supportPricePerUserYearRub))).join(' / ')} за место в год. Годовое место «всё включено»: ${tiers.map(t => esc(rub(t.pricePerUserYearRub))).join(' / ')}.`;
        }
        const fr = $('#franchisePricingNote');
        if (fr && start) fr.textContent = `Лицензии от ${rub(start.licenseOnlyPriceRub)} (${start.seats} места) · паки от ${rub(start.priceFromRub)} · скидка партнёра только на лицензии`;
        renderTiers();
    }

    /** Отрисовать оферту из единого источника D.oferta (каталог хаба; статического дубля текста в вёрстке нет). */
    function renderOferta() {
        const o = D.oferta || {};
        const ver = $('#ofertaVersion');
        if (ver) {
            const dt = String(o.updatedAt || '').split('-').reverse().join('.');
            ver.textContent = `Редакция ${o.version || 'ODANT-WORK'}${dt ? ' от ' + dt : ''}`;
        }
        const title = $('#ofertaTitle');
        if (title && o.title) title.textContent = o.title;
        const box = $('#ofertaSections');
        if (box) {
            box.innerHTML = (o.sections || []).map(sec => `<div class="oferta-sec"><h4>${esc(sec.number)}. ${esc(sec.title)}</h4><p>${esc(sec.text)}</p></div>`).join('');
        }
    }

    /** Применить коммерческие данные /api/catalog к витрине (единый источник — каталог хаба, page-data только начальный снимок). */
    function applyCatalog(data) {
        if (!data) return;
        if (data.product) D.product = data.product;
        if (Array.isArray(data.tiers) && data.tiers.length) D.tiers = data.tiers;
        if (Array.isArray(data.discounts)) D.discounts = data.discounts;
        if (Array.isArray(data.packs) && data.packs.length) D.packs = data.packs;
        if (data.pricing) D.pricing = data.pricing;
        if (data.franchise || data.franchiseProgram) D.franchise = data.franchise || data.franchiseProgram;
        if (data.oferta) D.oferta = data.oferta;
        if (Array.isArray(data.additionalProducts)) D.additionalProducts = data.additionalProducts;
        if (Array.isArray(data.hubSubscriptions)) D.hubSubscriptions = data.hubSubscriptions;
        if (Array.isArray(data.modelApiTariffs)) D.modelApiTariffs = data.modelApiTariffs;
        if (Array.isArray(data.regions) && data.regions.length) {
            data.regions.forEach(mergeRegion);
            paintMap();
            renderRegionsTable();
            if (selectedCode) selectRegion(selectedCode);
        }
        renderOferta();
        renderStaticPricing();
        recalcBaseOrder();
        recalcPartner();
    }

    async function refreshCatalogRegions() {
        try {
            const data = await api('/api/catalog');
            applyCatalog(data);
        }
        catch { /* ignore */ }
    }

    /* ================= ИИ-консультант WORK ================= */
    function unmountConsultant() {
        consultantMountSeq += 1;
        consultantMountUid = '';
        consultantMountPromise = null;
        const hostEl = $('#aiConsultantHost');
        if (hostEl) {
            hostEl.innerHTML = '';
            hostEl.hidden = true;
        }
        const guest = $('#aiGuestPane');
        if (guest) guest.hidden = false;
    }

    function updateAiUI() {
        const loggedIn = isLoggedIn();
        const guest = $('#aiGuestPane');
        const hostEl = $('#aiConsultantHost');
        if (guest) guest.hidden = loggedIn;
        if (hostEl) hostEl.hidden = !loggedIn;
        if (!loggedIn) {
            consultantMountSeq += 1;
            consultantMountUid = '';
            consultantMountPromise = null;
            if (hostEl) hostEl.innerHTML = '';
        }
    }

    async function ensureConsultantMounted() {
        const uid = getWorkUid();
        const hostEl = $('#aiConsultantHost');
        if (!uid || !hostEl) return null;
        const existing = hostEl.querySelector('item-consultant');
        if (existing && consultantMountUid === uid) return existing;
        if (consultantMountPromise && consultantMountUid === uid) return consultantMountPromise;
        const seq = ++consultantMountSeq;
        consultantMountUid = uid;
        const req = (async () => {
            try {
                if (!globalThis.customElements?.get('item-consultant'))
                    await import('/~/lib/consultant/consultant.js');
            }
            catch (err) {
                console.warn('[landing] consultant import:', err?.message || err);
            }
            try { await globalThis.ODA?.waitReg?.('item-consultant'); } catch { /* ignore */ }
            if (seq !== consultantMountSeq || getWorkUid() !== uid) return null;
            hostEl.innerHTML = '';
            const el = document.createElement('item-consultant');
            el.id = 'landingConsultant';
            hostEl.appendChild(el);
            return el;
        })().finally(() => {
            if (consultantMountUid === uid && consultantMountPromise === req)
                consultantMountPromise = null;
        });
        consultantMountPromise = req;
        return req;
    }

    async function askConsultant(text, title = '') {
        const prompt = String(text || '').trim();
        if (!prompt) return;
        if (!isLoggedIn()) {
            pendingAiQuestion = prompt;
            pendingAiTitle = String(title || prompt.split('\n')[0].slice(0, 90));
            openWorkAuthDialog({ mode: 'login' });
            return;
        }
        const el = await ensureConsultantMounted();
        if (!el || typeof el.askAboutContext !== 'function') return;
        try {
            await el.askAboutContext({ prompt, title: String(title || prompt.split('\n')[0].slice(0, 90)) });
        }
        catch (err) {
            console.warn('[landing] consultant:', err?.message || err);
        }
    }

    function toggleAi(force) {
        const d = $('#aiDrawer');
        if (!d) return;
        const open = force ?? !d.classList.contains('open');
        d.classList.toggle('open', open);
        if (!open) return;
        if (isLoggedIn()) {
            ensureConsultantMounted().then((el) => {
                if (el) setTimeout(() => el.$?.('work-prompt-bar')?.focusInput?.(), 80);
            });
        }
        else {
            setTimeout(() => $('#aiInput')?.focus(), 60);
        }
    }

    function sendAi(text, title = '') {
        const inp = $('#aiInput');
        const prompt = String(text ?? inp?.value ?? '').trim();
        if (!prompt) return;
        if (inp) inp.value = '';
        return askConsultant(prompt, title);
    }

    function installLandingExecute() {
        window.execute = (item, nav) => {
            let uid = getWorkUid();
            const p = String(item?.path || item?.short || '');
            const m = p.match(/^\/USERS\/([^/]+)/);
            if (m) uid = m[1];
            if (!uid) return;
            if (nav && typeof nav === 'object') {
                try {
                    const key = `/USERS/${uid}/~/handlers/pages/form/chat`;
                    sessionStorage.setItem('work.form.nav:' + key, JSON.stringify(nav));
                    sessionStorage.setItem('work.form.nav:/USERS/' + uid, JSON.stringify(nav));
                }
                catch { /* ignore */ }
            }
            location.href = `/USERS/${encodeURIComponent(uid)}/~/handlers/pages/form/chat/`;
        };
    }

    /* ================= Мягкий анимированный фон: графики роста и сеть связей ================= */
    function initBackdrop() {
        const canvas = $('#bgCanvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const DPR = Math.min(window.devicePixelRatio || 1, 1.5);
        let W = 0, H = 0;

        let seed = 20261029;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

        let nodes = [];
        const makeNodes = () => {
            const count = Math.round(Math.min(56, Math.max(22, W * H / 34000)));
            nodes = Array.from({ length: count }, () => ({
                x: rnd() * W, y: rnd() * H,
                vx: (rnd() - 0.5) * 0.09, vy: (rnd() - 0.5) * 0.07,
                r: 1 + rnd() * 1.4, ph: rnd() * Math.PI * 2,
            }));
        };
        const resize = () => {
            W = window.innerWidth; H = window.innerHeight;
            canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
            ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
            makeNodes();
        };
        window.addEventListener('resize', resize);
        resize();

        // Плавные линии «графиков» с трендом вверх — как живые бизнес-показатели
        const WAVES = [
            { base: 0.66, amp: 34, len: 0.0024, speed: 0.11, phase: 0.0, width: 1.7, alpha: 0.5, trend: 0.16 },
            { base: 0.74, amp: 46, len: 0.0016, speed: 0.07, phase: 2.1, width: 1.2, alpha: 0.32, trend: 0.12 },
            { base: 0.82, amp: 24, len: 0.0031, speed: 0.15, phase: 4.2, width: 1.0, alpha: 0.24, trend: 0.08 },
        ];
        const waveY = (w, x, t) => {
            const a = x * w.len + t * w.speed + w.phase;
            return H * w.base - (x / W) * H * w.trend
                + w.amp * (Math.sin(a) * 0.55 + Math.sin(a * 2.3 - t * w.speed * 0.6) * 0.25 + Math.sin(a * 0.45 + w.phase) * 0.4);
        };

        // Оттенок фона слегка меняется от раздела к разделу
        const PALETTES = {
            product: [[0, 163, 224], [99, 132, 255]],
            agents: [[76, 195, 240], [139, 112, 255]],
            pricing: [[0, 163, 224], [34, 197, 94]],
            order: [[29, 111, 242], [0, 163, 224]],
            addons: [[34, 197, 94], [0, 163, 224]],
            franchise: [[0, 163, 224], [245, 176, 0]],
            support: [[0, 163, 224], [34, 197, 94]],
        };
        let pal = PALETTES.product.map(c => c.slice()), palT = PALETTES.product;
        window.setBackdropStage = (id) => { palT = PALETTES[id] || PALETTES.product; };
        const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

        let mx = 0, my = 0, pmx = 0, pmy = 0, visible = true, last = 0;
        window.addEventListener('pointermove', (e) => { mx = e.clientX / W - 0.5; my = e.clientY / H - 0.5; }, { passive: true });
        document.addEventListener('visibilitychange', () => { visible = !document.hidden; if (visible && !reduceMotion) requestAnimationFrame(frame); });

        function draw(time) {
            const t = time / 1000;
            const light = document.documentElement.getAttribute('data-theme') === 'light';
            const k = light ? 0.75 : 1;
            for (let i = 0; i < 2; i++)
                for (let j = 0; j < 3; j++) pal[i][j] += (palT[i][j] - pal[i][j]) * 0.03;
            pmx += (mx - pmx) * 0.04; pmy += (my - pmy) * 0.04;
            const scroll = Math.min(window.scrollY, 900);

            ctx.clearRect(0, 0, W, H);

            // 1. Линии графиков с мягкой заливкой
            ctx.save();
            ctx.translate(pmx * -18, pmy * -10 - scroll * 0.06);
            WAVES.forEach((w, wi) => {
                const col = wi === 1 ? pal[1] : pal[0];
                ctx.beginPath();
                for (let x = -20; x <= W + 20; x += 14) {
                    const y = waveY(w, x, t);
                    if (x === -20) ctx.moveTo(x, y); else ctx.lineTo(x, y);
                }
                const stroke = ctx.createLinearGradient(0, 0, W, 0);
                stroke.addColorStop(0, rgba(col, 0));
                stroke.addColorStop(0.35, rgba(col, w.alpha * k));
                stroke.addColorStop(0.8, rgba(col, w.alpha * k));
                stroke.addColorStop(1, rgba(col, 0));
                ctx.strokeStyle = stroke;
                ctx.lineWidth = w.width;
                ctx.stroke();
                ctx.lineTo(W + 20, H + 40);
                ctx.lineTo(-20, H + 40);
                ctx.closePath();
                const fill = ctx.createLinearGradient(0, H * (w.base - w.trend - 0.08), 0, H);
                fill.addColorStop(0, rgba(col, (light ? 0.05 : 0.06) * k));
                fill.addColorStop(1, rgba(col, 0));
                ctx.fillStyle = fill;
                ctx.fill();
            });

            // Точки-«показатели» на основной линии
            const main = WAVES[0];
            [0.28, 0.5, 0.71, 0.9].forEach((fx, i) => {
                const x = W * fx, y = waveY(main, x, t);
                const pulse = (t * 0.5 + i * 0.27) % 1;
                ctx.beginPath();
                ctx.arc(x, y, 3 + pulse * 14, 0, Math.PI * 2);
                ctx.strokeStyle = rgba(pal[0], (1 - pulse) * 0.35 * k);
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(x, y, 2.6, 0, Math.PI * 2);
                ctx.fillStyle = rgba(pal[0], 0.75 * k);
                ctx.fill();
            });
            ctx.restore();

            // 2. Неспешная сеть связей — партнёры, подразделения, узлы
            ctx.save();
            ctx.translate(pmx * 12, pmy * 8 - scroll * 0.03);
            const LINK = Math.min(170, Math.max(110, W / 9));
            for (const n of nodes) {
                if (!reduceMotion) { n.x += n.vx; n.y += n.vy; }
                if (n.x < -40) n.x = W + 40; else if (n.x > W + 40) n.x = -40;
                if (n.y < -40) n.y = H + 40; else if (n.y > H + 40) n.y = -40;
            }
            ctx.lineWidth = 1;
            for (let i = 0; i < nodes.length; i++) {
                const a = nodes[i];
                for (let j = i + 1; j < nodes.length; j++) {
                    const b = nodes[j];
                    const dx = a.x - b.x, dy = a.y - b.y;
                    const d = Math.sqrt(dx * dx + dy * dy);
                    if (d > LINK) continue;
                    ctx.strokeStyle = rgba(pal[0], (1 - d / LINK) * (light ? 0.12 : 0.1) * k);
                    ctx.beginPath();
                    ctx.moveTo(a.x, a.y);
                    ctx.lineTo(b.x, b.y);
                    ctx.stroke();
                }
            }
            for (const n of nodes) {
                const tw = 0.55 + 0.45 * Math.sin(t * 0.8 + n.ph);
                ctx.beginPath();
                ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
                ctx.fillStyle = rgba(pal[1], (light ? 0.3 : 0.4) * tw * k);
                ctx.fill();
            }
            ctx.restore();
        }

        function frame(time) {
            if (!visible) return;
            if (time - last > 33) { last = time; draw(time); }
            requestAnimationFrame(frame);
        }
        if (reduceMotion) {
            draw(0);
            window.addEventListener('resize', () => draw(0));
            new MutationObserver(() => draw(0)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        }
        else requestAnimationFrame(frame);
    }

    /* ================= Интерактивный плеер 3 раздельных презентаций ODANT-WORK ================= */
    const PRES_META = {
        clients: {
            title: 'Презентация ODANT-WORK для клиентов',
            sub: 'Комплекс, лицензии, ИИ-агенты и тарифы · ООО «БИС»',
            url: assetBase + 'ODANT-WORK-clients-presentation.html',
            pdf: assetBase + 'ODANT-WORK-clients-presentation.pdf',
            slides: 10,
        },
        franchise: {
            title: 'Презентация ODANT-WORK для франчайзеров',
            sub: 'Квоты регионов РФ, невозвратный залог и экономика партнёра · ООО «БИС»',
            url: assetBase + 'ODANT-WORK-franchise-presentation.html',
            pdf: assetBase + 'ODANT-WORK-franchise-presentation.pdf',
            slides: 9,
        },
        investors: {
            title: 'Презентация ODANT-WORK для инвесторов',
            sub: 'Актив ООО «БИС», рынок, тройная монетизация и рост сети',
            url: assetBase + 'ODANT-WORK-investors-presentation.html',
            pdf: assetBase + 'ODANT-WORK-investors-presentation.pdf',
            slides: 9,
        },
    };
    let currentPresKind = 'clients';
    let currentPresSlide = 1;
    let currentPresTotal = 10;

    function rebuildPresDots(total) {
        const dotsWrap = $('#presDots');
        if (!dotsWrap) return;
        const cnt = Math.max(1, Number(total) || 10);
        dotsWrap.innerHTML = Array.from({ length: cnt }, (_, idx) =>
            `<button type="button" class="pres-dot ${idx + 1 === currentPresSlide ? 'on' : ''}" data-action="pres-goto" data-slide="${idx + 1}" title="Слайд ${idx + 1}">${idx + 1}</button>`
        ).join('');
    }

    function syncPresIndicators(slideNum, totalSlides) {
        if (totalSlides) currentPresTotal = Math.max(1, Number(totalSlides) || 10);
        currentPresSlide = Math.max(1, Math.min(currentPresTotal, Number(slideNum) || 1));
        const cnt = $('#presCounter');
        if (cnt) cnt.textContent = `Слайд ${currentPresSlide} / ${currentPresTotal}`;
        $$('#presDots .pres-dot').forEach(btn => {
            btn.classList.toggle('on', Number(btn.dataset.slide) === currentPresSlide);
        });
        $$('#presSectionTabs .chip').forEach(btn => {
            btn.classList.toggle('on', btn.dataset.presKind === currentPresKind);
        });
    }

    function openPresentationModal(startSlide = 1, kind = '') {
        const modal = $('#presentationModal');
        const frame = $('#presFrame');
        if (!modal || !frame) return;
        const resolvedKind = (kind && PRES_META[kind]) ? kind : currentPresKind;
        const kindChanged = resolvedKind !== currentPresKind || !frame.getAttribute('src');
        currentPresKind = resolvedKind;
        const meta = PRES_META[resolvedKind];
        currentPresTotal = meta.slides;
        const n = Math.max(1, Math.min(currentPresTotal, Number(startSlide) || 1));
        if ($('#presModalTitle')) $('#presModalTitle').textContent = meta.title;
        if ($('#presModalSub')) $('#presModalSub').textContent = meta.sub;
        if ($('#presFullLink')) $('#presFullLink').setAttribute('href', meta.url);
        if ($('#presPdfLink')) {
            $('#presPdfLink').setAttribute('href', meta.pdf);
            $('#presPdfLink').setAttribute('download', meta.pdf.split('/').pop());
        }
        rebuildPresDots(currentPresTotal);
        syncPresIndicators(n, currentPresTotal);
        const targetSrc = `${meta.url}?embed=1&slide=${n}`;
        if (kindChanged) {
            frame.setAttribute('src', targetSrc);
        } else {
            try {
                frame.contentWindow?.postMessage({ type: 'odant-presentation-goto', slide: n }, '*');
            } catch {
                frame.setAttribute('src', targetSrc);
            }
        }
        modal.classList.add('open');
    }

    function closePresentationModal() {
        $('#presentationModal')?.classList.remove('open');
    }

    function gotoPresentationSlide(slideNum) {
        const n = Math.max(1, Math.min(currentPresTotal, Number(slideNum) || 1));
        syncPresIndicators(n);
        const frame = $('#presFrame');
        try {
            frame?.contentWindow?.postMessage({ type: 'odant-presentation-goto', slide: n }, '*');
        } catch { /* ignore */ }
    }

    function stepPresentationSlide(delta) {
        gotoPresentationSlide(currentPresSlide + (Number(delta) || 0));
    }

    window.addEventListener('message', (e) => {
        const d = e.data || {};
        if (d.type === 'odant-presentation-slide' && d.slide) {
            if (d.total && Number(d.total) !== currentPresTotal) {
                currentPresTotal = Number(d.total);
                rebuildPresDots(currentPresTotal);
            }
            syncPresIndicators(d.slide, d.total);
        } else if (d.type === 'odant-presentation-close') {
            closePresentationModal();
        }
    });

    /* ================= Привязка событий ================= */
    function bind() {
        document.addEventListener('click', (e) => {
            const el = e.target.closest('[data-stage],[data-cab-tab],[data-action],[data-reserve],[data-pay-order],[data-invoice-toggle],[data-cancel-order],[data-copy-server-token],[data-regen-server-token],[data-rename-server],[data-delete-server],[data-download-lic],[data-buy-for-server],[data-close-addon-builder],[data-addon-preset],[data-addon-tier],[data-addon-years],[data-submit-addon],[data-pay-installment],[data-cancel-franchise],[data-ask],[data-district],th[data-sort],#regionsTableBody tr');
            if (!el) return;
            if (el.matches('[data-cab-tab]')) { e.preventDefault(); switchCabinetTab(el.dataset.cabTab); return; }
            if (el.matches('[data-reserve]')) { e.stopPropagation(); reserveRegionFranchise(el.dataset.reserve); return; }
            if (el.matches('[data-pay-order]')) { e.stopPropagation(); payCabinetOrder(el.dataset.payOrder, el.dataset.payMethod || 'yookassa'); return; }
            if (el.matches('[data-invoice-toggle]')) {
                e.stopPropagation();
                const oid = el.dataset.invoiceToggle;
                const box = $(`#invBox-${oid}`);
                if (box) {
                    const nextVisible = box.style.display === 'none';
                    box.style.display = nextVisible ? '' : 'none';
                    if (nextVisible) {
                        openInvoiceOrderIds.add(oid);
                        setTimeout(() => $(`#invCompany-${oid}`)?.focus(), 30);
                    }
                    else {
                        openInvoiceOrderIds.delete(oid);
                    }
                }
                return;
            }
            if (el.matches('[data-cancel-order]')) { e.stopPropagation(); cancelCabinetOrder(el.dataset.cancelOrder); return; }
            if (el.matches('[data-copy-server-token]')) { e.stopPropagation(); copyServerToken(el.dataset.copyServerToken); return; }
            if (el.matches('[data-regen-server-token]')) { e.stopPropagation(); regenerateServerToken(el.dataset.regenServerToken); return; }
            if (el.matches('[data-rename-server]')) { e.stopPropagation(); renameCabinetServer(el.dataset.renameServer, el.dataset.currentName || ''); return; }
            if (el.matches('[data-delete-server]')) { e.stopPropagation(); deleteCabinetServer(el.dataset.deleteServer); return; }
            if (el.matches('[data-download-lic]')) { e.stopPropagation(); downloadServerLicFile(el.dataset.downloadLic, el.dataset.fileIdx || 0); return; }
            if (el.matches('[data-buy-for-server]')) { e.stopPropagation(); buyForSpecificServer(el.dataset.buyForServer, el.dataset.buyVariant || 'license_only'); return; }
            if (el.matches('[data-close-addon-builder]')) {
                e.stopPropagation();
                openServerAddonBuilders.delete(el.dataset.closeAddonBuilder);
                renderCabinetServers();
                return;
            }
            if (el.matches('[data-addon-preset]')) {
                e.stopPropagation();
                updateServerAddonConfig(el.dataset.addonPreset, { seats: Number(el.dataset.seats || 10) });
                return;
            }
            if (el.matches('[data-addon-tier]')) {
                e.stopPropagation();
                updateServerAddonConfig(el.dataset.addonTier, { tier: el.dataset.tier || 'business' });
                return;
            }
            if (el.matches('[data-addon-years]')) {
                e.stopPropagation();
                updateServerAddonConfig(el.dataset.addonYears, { years: Number(el.dataset.years || 1) });
                return;
            }
            if (el.matches('[data-submit-addon]')) {
                e.stopPropagation();
                submitServerAddonOrder(el.dataset.submitAddon, el.dataset.payMode || 'yookassa');
                return;
            }
            if (el.matches('[data-pay-installment]')) {
                e.stopPropagation();
                payFranchiseInstallment(el.dataset.payInstallment, {
                    monthNumber: el.dataset.month ? Number(el.dataset.month) : null,
                    earlyPayoff: el.dataset.early === '1',
                    paymentMethod: el.dataset.payMethod || 'yookassa',
                });
                return;
            }
            if (el.matches('[data-cancel-franchise]')) { e.stopPropagation(); cancelFranchiseByUser(el.dataset.cancelFranchise); return; }
            if (el.matches('[data-save-partner-node]')) { e.stopPropagation(); savePartnerSupportNode(el.dataset.savePartnerNode); return; }
            if (el.matches('#regionsTableBody tr')) { selectRegion(el.dataset.code, { zoom: true }); $('#mapBox').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
            if (el.matches('th[data-sort]')) {
                SORT.dir = SORT.key === el.dataset.sort ? -SORT.dir : (el.dataset.sort === 'name' || el.dataset.sort === 'district' ? 1 : -1);
                SORT.key = el.dataset.sort;
                renderRegionsTable();
                return;
            }
            if (el.matches('[data-district]')) { setDistrict(el.dataset.district); return; }
            if (el.matches('[data-ask]')) { sendAi(el.dataset.ask, el.textContent?.trim() || ''); return; }
            if (el.dataset.stage && el !== document.body) { e.preventDefault(); switchStage(el.dataset.stage); return; }
            switch (el.dataset.action) {
                case 'auth':
                    e.preventDefault();
                    pendingAuthAction = null;
                    openWorkAuthDialog({ mode: 'login' });
                    break;
                case 'profile':
                    e.preventDefault();
                    openWorkAuthDialog({ mode: isLoggedIn() ? 'profile' : 'login' });
                    break;
                case 'go-cabinet':
                    closeWorkAuthDialog();
                    goCabinet();
                    break;
                case 'refresh-cab-tickets': refreshCabinetTickets(); break;
                case 'auth-close': closeWorkAuthDialog(); break;
                case 'logout': e.preventDefault(); performLogout(); break;
                case 'open-oferta': e.preventDefault(); openOfertaModal(); break;
                case 'oferta-close': closeOfertaModal(); break;
                case 'accept-from-oferta':
                    e.preventDefault();
                    acceptOfertaAndContinue();
                    break;
                case 'addons':
                    e.preventDefault();
                    goCabinet();
                    break;
                case 'pick-tier':
                    $$('#segPakTier button').forEach(b => b.classList.toggle('on', b.dataset.tier === el.dataset.tier));
                    if ($('#segPakVariant')) {
                        $$('#segPakVariant button').forEach(b => b.classList.toggle('on', b.dataset.variant === 'addons_only'));
                    }
                    syncClientSeats(5);
                    syncClientServerPicker();
                    buyClientConfig();
                    break;
                case 'buy-client-config': buyClientConfig(); break;
                case 'create-server': createCabinetServer(); break;
                case 'save-requisites': saveCabinetRequisites(); break;
                case 'gen-hub-token': generateCabinetToken(); break;
                case 'refresh-cabinet': refreshCabinetUser(); break;
                case 'reserve-selected': reserveRegionFranchise(selectedCode); break;
                case 'cert-close': $('#certModal')?.classList.remove('open'); break;
                case 'cert-copy':
                    navigator.clipboard?.writeText($('#certJsonBox')?.textContent || '');
                    break;
                case 'open-presentation':
                    e.preventDefault();
                    openPresentationModal(Number(el.dataset.slide || 1), el.dataset.presKind || 'clients');
                    break;
                case 'pres-kind':
                    e.preventDefault();
                    openPresentationModal(1, el.dataset.presKind || 'clients');
                    break;
                case 'pres-close':
                    closePresentationModal();
                    break;
                case 'pres-goto':
                    gotoPresentationSlide(Number(el.dataset.slide || 1));
                    break;
                case 'pres-prev':
                    stepPresentationSlide(-1);
                    break;
                case 'pres-next':
                    stepPresentationSlide(1);
                    break;
                case 'pres-jump-stage':
                    closePresentationModal();
                    if (el.dataset.targetStage) switchStage(el.dataset.targetStage);
                    break;
                case 'ai-toggle': toggleAi(); break;
                case 'ai-send': sendAi(); break;
            }
        });
        $('#workAuthModal')?.addEventListener('click', (e) => { if (e.target.id === 'workAuthModal') closeWorkAuthDialog(); });
        $('#ofertaModal')?.addEventListener('click', (e) => { if (e.target.id === 'ofertaModal') closeOfertaModal(); });
        $('#certModal')?.addEventListener('click', (e) => { if (e.target.id === 'certModal') $('#certModal').classList.remove('open'); });
        $('#presentationModal')?.addEventListener('click', (e) => { if (e.target.id === 'presentationModal') closePresentationModal(); });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { closeWorkAuthDialog(); closeOfertaModal(); closePresentationModal(); $('#certModal')?.classList.remove('open'); toggleAi(false); }
            else if ($('#presentationModal')?.classList.contains('open')) {
                if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); stepPresentationSlide(1); }
                else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepPresentationSlide(-1); }
            }
        });
        globalThis.WORK?.authEvents?.addEventListener?.('auth', onWorkAuthEvent);
        document.addEventListener('input', (e) => {
            const inp = e.target.closest?.('[data-addon-seats-input]');
            if (!inp) return;
            const lid = inp.dataset.addonSeatsInput;
            const prev = openServerAddonBuilders.get(lid) || { seats: 10, tier: 'business', years: 1 };
            const seats = Math.max(1, Math.min(2000, Math.floor(Number(inp.value) || 1)));
            prev.seats = seats;
            openServerAddonBuilders.set(lid, prev);
            const q = calcInlineAddonQuote(prev);
            const sumBox = $(`#addonQuoteSummary-${lid}`);
            if (sumBox) {
                sumBox.innerHTML = renderAddonQuoteSummary(lid, q);
            }
            $$(`[data-addon-preset="${lid}"]`).forEach(btn => {
                btn.classList.toggle('btn-primary', Number(btn.dataset.seats) === q.seats);
                btn.classList.toggle('btn-ghost', Number(btn.dataset.seats) !== q.seats);
            });
        });
        $('#aiInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendAi(); });
        $('#inpPakExtraSeats')?.addEventListener('input', (e) => syncClientSeats(e.target.value));
        $('#inpPakExtraSeatsNum')?.addEventListener('input', (e) => syncClientSeats(e.target.value));
        $('#inpPakYears')?.addEventListener('input', recalcBaseOrder);
        $('#inpPerpetualSeats')?.addEventListener('input', recalcBaseOrder);
        $('#inpSupportSeats')?.addEventListener('input', recalcBaseOrder);
        $('#inpSupportYears')?.addEventListener('input', recalcBaseOrder);
        $('#rngPartnerSales')?.addEventListener('input', recalcPartner);
        $('#inpRegionFilter')?.addEventListener('input', renderRegionsTable);
        bindSeg('segPakTier', recalcBaseOrder);
        $$('#segPak button').forEach(b => b.addEventListener('click', () => {
            $$('#segPak button').forEach(x => x.classList.toggle('on', x === b));
            recalcBaseOrder();
        }));
        bindSeg('segPakVariant', () => {
            syncClientSeats($('#inpPakExtraSeatsNum')?.value || 0);
            syncClientServerPicker();
        });
        window.addEventListener('message', (e) => {
            if (e.data?.type === 'odant:order-paid') {
                refreshCabinetUser();
            }
        });
        window.addEventListener('resize', () => moveIndicator({ animate: false }));
        window.addEventListener('hashchange', () => { const id = location.hash.slice(1); if (id && id !== currentStage) switchStage(id, { scroll: false }); });
    }

    function start() {
        applyTheme(document.documentElement.getAttribute('data-theme') || 'dark');
        requestedInitialStage = D.initialStage || location.hash.slice(1);
        installLandingExecute();
        updateAuthUI();
        renderOferta();
        renderStaticPricing();
        bind();
        renderOrbit();
        recalcBaseOrder();
        recalcPartner();
        renderRegionsTable();
        initBackdrop();
        const targetStage = (requestedInitialStage === 'addons' && isUserReadyForOrders())
            ? 'addons'
            : (requestedInitialStage && requestedInitialStage !== 'addons' && requestedInitialStage !== 'admin' ? requestedInitialStage : 'product');
        switchStage(targetStage, { scroll: false });
        if (document.fonts?.ready) document.fonts.ready.then(() => moveIndicator({ animate: false }));
        initMap().then(() => selectRegion(selectedCode || 'RU-SVE'));
        restoreWorkSession().then(() => checkReturnedOrderPayment());
        refreshCatalogRegions();
    }

    async function checkReturnedOrderPayment() {
        try {
            const params = new URLSearchParams(window.location.search);
            const orderId = params.get('order');
            if (!orderId) return;
            const res = await api(`/api/orders/${encodeURIComponent(orderId)}/sync-payment`);
            if (res?.status === 'paid') {
                await refreshCabinetUser();
                if (isUserReadyForOrders())
                    goCabinet(res.kind === 'franchise_reservation' || res.kind === 'franchise_installment' ? 'franchises' : 'orders');
            }
        }
        catch { /* ignore */ }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
return () => {
    try { globalThis.WORK?.authEvents?.removeEventListener?.('auth', onWorkAuthEvent); } catch { /* ignore */ }
    ac.abort();
};
}
