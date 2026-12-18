
export function mountPage(host) {

    const root = host.__shadowRoot__ || host;
    const ac = new AbortController();
    const realDoc = globalThis.document;
    const realWin = globalThis.window;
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
/* Единый Личный кабинет ODANT-WORK (WORK HUB): без сборки и зависимостей */
'use strict';
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const rub = (n) => Number(n || 0).toLocaleString('ru-RU') + ' ₽';
    const fmtDate = (ts) => { const n = Number(ts) || 0; if (!n) return '—'; try { return new Date(n).toLocaleString('ru-RU'); } catch { return '—'; } };

    let currentUser = null;
    let hubToken = '';
    let walletData = null;
    let authorStats = null;
    let activeTab = 'overview';

    function hubUrl(page, query = '') {
        const target = String(page || 'landing');
        const q = query ? (String(query).startsWith('?') ? query : '?' + query) : '';
        if (location.pathname.includes('/~/handlers/')) {
            const segs = location.pathname.split('/').filter(Boolean);
            const projectBase = segs[0] === 'PROJECTS' && segs.length >= 2
                ? '/' + segs.slice(0, 2).join('/')
                : location.pathname.slice(0, location.pathname.indexOf('/~/handlers/'));
            const mapNames = { landing: 'landing', cabinet: 'cabinet', market: 'showcase', nodes: 'catalog' };
            return `${projectBase}/~/handlers/pages/${mapNames[target] || 'landing'}/${q}`;
        }
        const publicMap = { landing: 'https://work.odant.org/', cabinet: '/cabinet/', market: 'https://work.odant.org/market/', nodes: 'https://work.odant.org/nodes/' };
        return `${publicMap[target] || '/'}${q}`;
    }

    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem('odant_work_theme', theme); } catch { /* ignore */ }
    }

    function readCookieSession() {
        try {
            const m = String(document.cookie || '').match(/(?:^|;\s*)odant_work_session=([^;]+)/);
            return m?.[1] ? decodeURIComponent(m[1].trim()) : '';
        }
        catch { return ''; }
    }
    function getSessionKey() {
        try {
            return localStorage.getItem('odant_work_session') || sessionStorage.getItem('odant_work_session') || readCookieSession() || '';
        }
        catch { return readCookieSession(); }
    }
    function saveSession(key, email = '') {
        try {
            localStorage.setItem('odant_work_session', key);
            sessionStorage.setItem('odant_work_session', key);
            document.cookie = `odant_work_session=${encodeURIComponent(key)}; path=/; max-age=31536000; SameSite=Lax`;
            if (email) localStorage.setItem('odant_work_email', email);
            if (key) localStorage.setItem('odant_work_hub_token', hubToken || '');
        }
        catch { /* ignore */ }
    }
    function clearSession() {
        try {
            localStorage.removeItem('odant_work_session');
            sessionStorage.removeItem('odant_work_session');
            localStorage.removeItem('odant_work_user_cache');
            document.cookie = 'odant_work_session=; path=/; max-age=0; SameSite=Lax';
        }
        catch { /* ignore */ }
    }

    async function api(path, { method, body, headers } = {}) {
        const h = { ...(headers || {}) };
        if (body) h['Content-Type'] = 'application/json';
        const sk = currentUser?.sessionKey || getSessionKey();
        if (sk && !h.Authorization) h.Authorization = 'Bearer ' + sk;
        const res = await fetch(path, {
            method: method || (body ? 'POST' : 'GET'),
            headers: Object.keys(h).length ? h : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
        let data = {};
        try { data = await res.json(); } catch { /* ignore */ }
        if (!res.ok) {
            const err = new Error(data.error || ('Ошибка ' + res.status));
            err.status = res.status;
            throw err;
        }
        return data;
    }

    function toast(message, isError = false) {
        const el = $('#cabToast');
        if (!el) return;
        el.textContent = message || '';
        el.className = 'cab-toast' + (isError ? ' error' : '') + (message ? ' show' : '');
        clearTimeout(toast._t);
        if (message) toast._t = setTimeout(() => { el.className = 'cab-toast'; }, 4200);
    }

    /* ================= Авторизация ================= */
    function showAuth(message = '') {
        $('#authScreen').hidden = false;
        $('#cabinetScreen').hidden = true;
        $('#btnLogout').style.display = 'none';
        const err = $('#authError');
        if (err) err.textContent = message;
        const savedEmail = (() => { try { return localStorage.getItem('odant_work_email') || ''; } catch { return ''; } })();
        if (savedEmail && $('#authEmail') && !$('#authEmail').value) $('#authEmail').value = savedEmail;
    }
    function showCabinet() {
        $('#authScreen').hidden = true;
        $('#cabinetScreen').hidden = false;
        $('#btnLogout').style.display = '';
    }
    function resetAuthStep() {
        $('#authStepEmail').hidden = false;
        $('#authStepCode').hidden = true;
        $('#authCode').value = '';
        $('#authError').textContent = '';
        setTimeout(() => $('#authEmail')?.focus(), 40);
    }
    async function sendCode() {
        const err = $('#authError'); err.textContent = '';
        const email = ($('#authEmail')?.value || '').trim();
        if (!email || !email.includes('@')) { err.textContent = 'Введите корректный Email.'; return; }
        const btn = $('#btnSendCode'); btn.disabled = true;
        try {
            const res = await api('/api/auth/send-code', { body: { email } });
            $('#authStepEmail').hidden = true;
            $('#authStepCode').hidden = false;
            $('#authCodeNotice').textContent = res.message || `Код отправлен на ${email}.`;
            $('#authCode').value = '';
            setTimeout(() => $('#authCode')?.focus(), 40);
        }
        catch (e) { err.textContent = e.message; }
        finally { btn.disabled = false; }
    }
    async function verifyCode() {
        const err = $('#authError'); err.textContent = '';
        const email = ($('#authEmail')?.value || '').trim();
        const code = ($('#authCode')?.value || '').trim();
        if (code.length !== 6) { err.textContent = 'Введите 6-значный код из письма.'; return; }
        const btn = $('#btnVerifyCode'); btn.disabled = true;
        try {
            const data = await api('/api/auth/verify-code', { body: { email, code } });
            currentUser = data;
            hubToken = data.hubToken || hubToken;
            saveSession(data.sessionKey, data.email);
            await enterCabinet();
        }
        catch (e) { err.textContent = e.message; }
        finally { btn.disabled = false; }
    }
    async function loginByToken() {
        const err = $('#authError'); err.textContent = '';
        const token = ($('#authToken')?.value || '').trim();
        if (!token) { err.textContent = 'Вставьте токен сессии.'; return; }
        if (token.startsWith('owk1')) {
            hubToken = token;
            try { localStorage.setItem('odant_work_hub_token', token); } catch { /* ignore */ }
            err.textContent = 'Токен owk1 сохранён для Маркетплейса и кошелька. Для входа в кабинет используйте код Email или токен сессии wks_…';
            return;
        }
        try {
            const data = await api('/api/auth/me?sessionKey=' + encodeURIComponent(token), { headers: { Authorization: 'Bearer ' + token } });
            if (!data.authenticated || !data.user)
                throw new Error('Сессия не найдена или истекла');
            currentUser = { ...data.user, sessionKey: data.user.sessionKey || token };
            hubToken = currentUser.hubToken || hubToken;
            saveSession(currentUser.sessionKey, currentUser.email);
            await enterCabinet();
        }
        catch (e) { err.textContent = e.message; }
    }
    async function logout() {
        try { await api('/api/auth/logout', { body: {} }); } catch { /* ignore */ }
        currentUser = null;
        clearSession();
        showAuth();
    }

    /* ================= Данные ================= */
    async function refreshMe() {
        const key = currentUser?.sessionKey || getSessionKey();
        if (!key) return false;
        try {
            const data = await api('/api/auth/me?sessionKey=' + encodeURIComponent(key));
            if (!data.authenticated || !data.user) return false;
            currentUser = { ...data.user, sessionKey: data.user.sessionKey || key };
            hubToken = currentUser.hubToken || hubToken;
            saveSession(currentUser.sessionKey, currentUser.email);
            return true;
        }
        catch { return false; }
    }

    async function loadWallet() {
        const token = hubToken || currentUser?.hubToken || '';
        if (!token) { walletData = null; return; }
        try {
            walletData = await fetch('/api/wallet/summary', { headers: { 'x-work-owner-token': token } }).then(async r => {
                const d = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(d.error || ('Ошибка ' + r.status));
                return d;
            });
        }
        catch (e) { walletData = { error: e.message }; }
    }
    async function loadAuthorStats() {
        const token = hubToken || currentUser?.hubToken || '';
        if (!token) { authorStats = null; return; }
        try {
            authorStats = await fetch('/api/marketplace/my-stats', { headers: { 'x-work-owner-token': token } }).then(async r => {
                const d = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(d.error || ('Ошибка ' + r.status));
                return d;
            });
        }
        catch (e) { authorStats = { error: e.message }; }
    }

    /* ================= Рендер разделов ================= */
    function orderStatusLabel(status) {
        return ({ paid: 'Оплачен', pending: 'Ожидает оплаты', pending_payment: 'Ожидает оплаты', awaiting_invoice: 'Ожидает оплаты счёта', canceled: 'Отменён', refunded: 'Возврат', draft: 'Черновик' })[status] || status || '—';
    }
    function orderTitle(o) {
        if (o.tierName) return o.tierName;
        if (o.kind === 'franchise_reservation') return 'Резервирование франшизы';
        if (o.kind === 'franchise_installment') return 'Платёж по франшизе';
        if (Array.isArray(o.items) && o.items.length) return o.items.map(i => i.title).join(' + ');
        return o.kind || 'Заказ';
    }

    function renderOverview() {
        const u = currentUser || {};
        const servers = Array.isArray(u.servers) ? u.servers : [];
        const orders = Array.isArray(u.orders) ? u.orders : [];
        const franchises = (u.franchises || u.reservations || []).filter(f => f && f.status !== 'canceled' && f.status !== 'expired');
        const licenses = servers.filter(s => s.baseActivated || s.licenseId).length;
        const panel = $('#panel-overview');
        panel.innerHTML = `
            <div class="card">
                <span class="kicker">Обзор</span>
                <h2 class="sec-title">Здравствуйте, ${esc(u.name || u.companyName || u.email || '')}</h2>
                <p class="muted small">Единый кабинет экосистемы ODANT-WORK: лицензии, заказы, Маркетплейс, кошелёк, сеть NODES и франшизы.</p>
                <div class="kpi-grid" style="margin-top:12px">
                    <div class="kpi"><b>${servers.length}</b><span>серверов в реестре</span></div>
                    <div class="kpi"><b>${licenses}</b><span>лицензированных серверов</span></div>
                    <div class="kpi"><b>${orders.length}</b><span>заказов</span></div>
                    <div class="kpi"><b>${franchises.length}</b><span>активных франшиз</span></div>
                </div>
                <div class="sec-actions" style="margin-top:14px">
                    <button type="button" class="btn btn-primary btn-sm" data-action="tab" data-tab="servers">Лицензии и серверы →</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="tab" data-tab="orders">Заказы →</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="tab" data-tab="wallet">Кошелёк →</button>
                    <a class="btn btn-ghost btn-sm" href="${hubUrl('market')}" style="text-decoration:none">Маркетплейс ↗</a>
                    <a class="btn btn-ghost btn-sm" href="${hubUrl('nodes')}" style="text-decoration:none">Сеть NODES ↗</a>
                </div>
            </div>
            <div class="card">
                <div class="sec-head"><div><span class="kicker">Токен владельца</span><h3 style="margin:6px 0 0">Доступ к Маркетплейсу и кошельку (owk1)</h3></div></div>
                <p class="muted small">Токен <code>owk1</code> привязывает ваш сервер WORK к аккаунту в Маркетплейсе и кошельке work-wallet. Его можно перевыпустить в любой момент.</p>
                <div class="inline-form" style="margin-top:10px">
                    <div class="field"><label>Текущий токен</label><div class="code mono" id="hubTokenView">${hubToken ? esc(hubToken) : 'не сгенерирован'}</div></div>
                    <button type="button" class="btn btn-primary" data-action="gen-token">${hubToken ? 'Перевыпустить owk1' : 'Сгенерировать owk1'}</button>
                    ${hubToken ? '<button type="button" class="btn btn-ghost" data-action="copy-token">Копировать</button>' : ''}
                </div>
            </div>`;
    }

    function renderServers() {
        const u = currentUser || {};
        const servers = Array.isArray(u.servers) ? u.servers : [];
        const panel = $('#panel-servers');
        panel.innerHTML = `
            <div class="card">
                <div class="sec-head">
                    <div><span class="kicker">Лицензии и серверы</span><h2 class="sec-title">Серверы и устройства WORK</h2></div>
                    <div class="inline-form">
                        <div class="field"><label for="newServerName">Название нового сервера</label><input id="newServerName" placeholder="Например: Главный офис (Москва)" /></div>
                        <button type="button" class="btn btn-primary" data-action="create-server">+ Добавить сервер</button>
                    </div>
                </div>
                <div style="margin-top:8px">
                    ${servers.length ? servers.map(s => {
                        const lid = s.licenseId || '';
                        const active = s.baseActivated;
                        const until = s.addonsExpiresAt ? fmtDate(s.addonsExpiresAt) : '';
                        return `<div class="item-row">
                            <div class="item-main">
                                <div class="item-title">${esc(s.serverName || 'Сервер WORK')} <span class="tag ${active ? 'ok' : ''}">${active ? 'базовая активна' : 'без базовой лицензии'}</span></div>
                                <div class="item-meta">Лицензия: <span class="mono">${esc(lid || '—')}</span> · мест: ${Number(s.totalSeats || 0)}${until ? ' · доп. места до ' + esc(until) : ''}</div>
                                ${s.hubToken ? `<div class="item-meta">Токен owk1: <span class="mono">${esc(s.hubToken)}</span> <button type="button" class="btn btn-ghost btn-sm" data-action="copy-text" data-text="${esc(s.hubToken)}">Копировать</button></div>` : ''}
                            </div>
                            <div class="item-actions">
                                <button type="button" class="btn btn-ghost btn-sm" data-action="regen-server-token" data-id="${esc(lid)}">Перевыпустить owk1</button>
                                <button type="button" class="btn btn-ghost btn-sm" data-action="rename-server" data-id="${esc(lid)}" data-name="${esc(s.serverName || '')}">Переименовать</button>
                                <button type="button" class="btn btn-danger btn-sm" data-action="delete-server" data-id="${esc(lid)}">Удалить</button>
                            </div>
                        </div>`;
                    }).join('') : '<div class="empty">В реестре пока нет серверов. Добавьте сервер, чтобы привязать к нему лицензию и заказы.</div>'}
                </div>
            </div>`;
    }

    function renderOrders() {
        const orders = Array.isArray(currentUser?.orders) ? currentUser.orders : [];
        const panel = $('#panel-orders');
        panel.innerHTML = `
            <div class="card">
                <div class="sec-head">
                    <div><span class="kicker">Заказы и документы</span><h2 class="sec-title">Мои заказы</h2></div>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="refresh">↻ Обновить</button>
                </div>
                <div style="margin-top:8px">
                    ${orders.length ? orders.map(o => {
                        const unpaid = !['paid', 'canceled', 'refunded'].includes(o.status);
                        const inv = o.invoiceUrl ? (String(o.invoiceUrl).startsWith('http') ? o.invoiceUrl : o.invoiceUrl) : '';
                        return `<div class="item-row">
                            <div class="item-main">
                                <div class="item-title">${esc(orderTitle(o))} <span class="tag ${o.status === 'paid' ? 'ok' : (unpaid ? 'warn' : '')}">${esc(orderStatusLabel(o.status))}</span></div>
                                <div class="item-meta">Заказ <span class="mono">${esc(o.orderId || '')}</span> · ${rub(o.amountRub ?? o.totalAmount ?? o.amount)} · ${esc(fmtDate(o.createdAt))}${o.paymentMethod === 'invoice' ? ' · счёт юрлицу' : (o.paymentMethod === 'yookassa' ? ' · ЮKassa' : '')}</div>
                            </div>
                            <div class="item-actions">
                                ${unpaid ? `<button type="button" class="btn btn-primary btn-sm" data-action="pay-order" data-order="${esc(o.orderId || '')}" data-method="yookassa">Оплатить ЮKassa</button>` : ''}
                                ${unpaid ? `<button type="button" class="btn btn-ghost btn-sm" data-action="pay-order" data-order="${esc(o.orderId || '')}" data-method="invoice">Счёт юрлицу</button>` : ''}
                                ${inv ? `<a class="btn btn-ghost btn-sm" href="${esc(inv)}" target="_blank" rel="noopener" style="text-decoration:none">Счёт</a>` : ''}
                                ${unpaid ? `<button type="button" class="btn btn-danger btn-sm" data-action="cancel-order" data-order="${esc(o.orderId || '')}">Отменить</button>` : ''}
                            </div>
                        </div>`;
                    }).join('') : '<div class="empty">Заказов пока нет. Оформите заказ в калькуляторе на сайте или купите товар в Маркетплейсе.</div>'}
                </div>
            </div>`;
    }

    function renderMarket() {
        const u = currentUser || {};
        const panel = $('#panel-market');
        const stats = authorStats;
        const mods = Array.isArray(stats?.modules) ? stats.modules : (Array.isArray(stats?.items) ? stats.items : []);
        panel.innerHTML = `
            <div class="card">
                <div class="sec-head">
                    <div><span class="kicker">Маркетплейс WORK</span><h2 class="sec-title">Покупки и публикации</h2></div>
                    <div class="sec-actions">
                        <a class="btn btn-primary btn-sm" href="${hubUrl('market')}" style="text-decoration:none">Открыть витрину ↗</a>
                    </div>
                </div>
                <p class="muted small">Витрина Маркетплейса: 7 видов цифровых товаров, 70% роялти автору, 14-дневный холд. Для покупок и публикаций используется токен владельца <code>owk1</code>.</p>
                <div class="inline-form" style="margin-top:10px">
                    <div class="field"><label>Токен владельца (owk1)</label><input id="marketHubToken" value="${esc(hubToken || '')}" placeholder="owk1…" autocomplete="off" /></div>
                    <button type="button" class="btn btn-ghost" data-action="save-hub-token">Сохранить токен</button>
                    <button type="button" class="btn btn-ghost" data-action="gen-token">Сгенерировать / перевыпустить</button>
                </div>
            </div>
            <div class="card">
                <h3 style="margin:0 0 6px;font-size:18px">Мои публикации</h3>
                ${stats?.error ? `<div class="small error">${esc(stats.error)} — проверьте токен owk1.</div>` : (mods.length ? `<div>${mods.map(m => `<div class="item-row"><div class="item-main"><div class="item-title">${esc(m.label || m.moduleId)} <span class="tag">${esc(m.kind || 'товар')}</span></div><div class="item-meta">v${esc(m.version || '1.0.0')} · ${Number(m.price || 0) === 0 ? 'бесплатно' : rub(m.price)} · продаж: ${Number(m.salesCount || 0)} · доход: ${rub(m.authorRevenue || 0)} · статус: ${esc(m.status || '—')}</div></div></div>`).join('')}</div>` : '<div class="empty">Публикаций пока нет — опубликуйте товар из формы «Маркетплейс» в WORK HUB.</div>')}
            </div>
            <div class="card">
                <h3 style="margin:0 0 6px;font-size:18px">Мои покупки</h3>
                <p class="muted small">Лицензии на купленные плагины и товары привязаны к серверам и токену owk1. Кошелёк и роялти — в разделе «Кошелёк и роялти».</p>
                <button type="button" class="btn btn-ghost btn-sm" data-action="tab" data-tab="wallet">Перейти в кошелёк →</button>
            </div>`;
    }

    function renderWallet() {
        const u = currentUser || {};
        const panel = $('#panel-wallet');
        const w = walletData;
        const accountId = String(u.userId || u.email || '');
        panel.innerHTML = `
            <div class="card">
                <div class="sec-head">
                    <div><span class="kicker">Биллинг WORK</span><h2 class="sec-title">Кошелёк и роялти</h2></div>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="refresh-wallet">↻ Обновить</button>
                </div>
                ${w?.error ? `<div class="small error" style="margin-top:8px">Кошелёк недоступен: ${esc(w.error)}. Сгенерируйте токен owk1 в разделе «Обзор».</div>` : !w ? '<div class="empty">Загрузка кошелька…</div>' : `
                    <div class="kpi-grid" style="margin-top:12px">
                        <div class="kpi"><b>${rub(w.balance)}</b><span>доступно</span></div>
                        <div class="kpi"><b>${rub(w.heldBalance)}</b><span>на 14-дневном холде</span></div>
                        <div class="kpi"><b>${(w.transactions || []).length}</b><span>операций</span></div>
                        <div class="kpi"><b>${(w.subscriptions || []).length}</b><span>подписок</span></div>
                    </div>
                    <div class="inline-form" style="margin-top:14px">
                        <div class="field"><label for="walletTopupAmount">Пополнить work-wallet, ₽</label><input id="walletTopupAmount" type="number" min="100" step="100" value="1000" /></div>
                        <button type="button" class="btn btn-primary" data-action="wallet-topup" data-method="yookassa">Пополнить ЮKassa</button>
                        <button type="button" class="btn btn-ghost" data-action="wallet-topup" data-method="invoice">Счёт юрлицу</button>
                    </div>
                    <div class="small muted" style="margin-top:6px">Аккаунт кошелька: <span class="mono">${esc(w.accountId || accountId)}</span>. Строго предоплатно, без минуса; исправления — только сторно.</div>
                    <h3 style="margin:16px 0 6px;font-size:17px">Операции</h3>
                    <div class="tx-list">${(w.transactions || []).length ? w.transactions.map(t => `<div class="tx-row"><span>${esc(fmtDate(t.createdAt))} · ${esc(t.title || t.kind || 'Операция')}</span><b class="${Number(t.amount) >= 0 ? 'tx-plus' : 'tx-minus'}">${Number(t.amount) >= 0 ? '+' : ''}${rub(t.amount)}</b></div>`).join('') : '<div class="empty">Операций пока нет.</div>'}</div>
                `}
            </div>`;
    }

    function renderNodes() {
        const u = currentUser || {};
        const servers = Array.isArray(u.servers) ? u.servers : [];
        const panel = $('#panel-nodes');
        panel.innerHTML = `
            <div class="card">
                <div class="sec-head">
                    <div><span class="kicker">Сеть NODES</span><h2 class="sec-title">Мой сервер в реестре NODES</h2></div>
                    <a class="btn btn-primary btn-sm" href="${hubUrl('nodes')}" style="text-decoration:none">Каталог серверов ↗</a>
                </div>
                <p class="muted small">Каталог сети NODES показывает организации, их видимость (private / by_invite / public), подписанную Хабом Ed25519-аттестацию и позволяет отправлять заявки на подключение.</p>
                <div style="margin-top:10px">
                    ${servers.length ? servers.map(s => `<div class="item-row"><div class="item-main"><div class="item-title">${esc(s.serverName || 'Сервер WORK')}</div><div class="item-meta">Лицензия: <span class="mono">${esc(s.licenseId || '—')}</span> · мест: ${Number(s.totalSeats || 0)} · ${s.baseActivated ? 'активен' : 'базовая не активирована'}</div></div><div class="item-actions"><span class="tag brand">${s.networkVisibility ? esc(s.networkVisibility) : 'private'}</span></div></div>`).join('') : '<div class="empty">Сначала добавьте сервер в разделе «Лицензии и серверы».</div>'}
                </div>
                <div class="code" style="margin-top:12px">Публикация узла: WORK → /NODES → «Опубликовать» (nodeId, origin, Ed25519 publicKey, видимость) → Хаб подписывает WORK-NODE-ATTEST-v1 → заявка партнёру → подтверждение.</div>
            </div>`;
    }

    function renderFranchises() {
        const list = (currentUser?.franchises || currentUser?.reservations || []).filter(f => f && f.status !== 'canceled' && f.status !== 'expired');
        const panel = $('#panel-franchises');
        panel.innerHTML = `
            <div class="card">
                <div class="sec-head">
                    <div><span class="kicker">Партнёрская программа</span><h2 class="sec-title">Региональные франшизы</h2></div>
                    <a class="btn btn-ghost btn-sm" href="${hubUrl('landing')}#franchise" style="text-decoration:none">Карта регионов ↗</a>
                </div>
                <div style="margin-top:8px">
                    ${list.length ? list.map(f => {
                        const paid = Number(f.totalPaidRub ?? 0);
                        const total = Number(f.franchiseFeeRub || 500000);
                        const sched = Array.isArray(f.paymentSchedule) ? f.paymentSchedule : [];
                        const pending = sched.find(x => x && x.status !== 'paid');
                        return `<div class="item-row">
                            <div class="item-main">
                                <div class="item-title">${esc(f.regionName || f.regionCode || 'Регион')} <span class="tag ${f.depositPaid ? 'ok' : 'warn'}">${f.depositPaid ? 'залог оплачен' : 'ожидает оплаты залога'}</span></div>
                                <div class="item-meta">Взнос: ${rub(total)} · оплачено: ${rub(paid)} · остаток: ${rub(Math.max(0, total - paid))}${f.partnerId ? ' · партнёр: ' + esc(f.partnerId) : ''}</div>
                                ${f.depositDeadlineAt && !f.depositPaid ? `<div class="item-meta">Оплатить залог 100 000 ₽ до: ${esc(fmtDate(f.depositDeadlineAt))}</div>` : ''}
                                ${sched.length ? `<div class="tx-list" style="margin-top:6px">${sched.map(m => `<div class="tx-row"><span>Месяц ${Number(m.monthNumber || m.month || 0)} · ${esc(fmtDate(m.dueAt || m.dueDate))}</span><b>${rub(m.amountRub ?? m.amount ?? 0)} · ${m.status === 'paid' ? 'оплачен' : 'ожидает'}</b></div>`).join('')}</div>` : ''}
                            </div>
                            <div class="item-actions">
                                ${!f.depositPaid ? `<button type="button" class="btn btn-primary btn-sm" data-action="pay-installment" data-res="${esc(f.reservationId || '')}" data-month="0">Оплатить залог</button>` : ''}
                                ${pending ? `<button type="button" class="btn btn-primary btn-sm" data-action="pay-installment" data-res="${esc(f.reservationId || '')}" data-month="${Number(pending.monthNumber || pending.month || 1)}">Оплатить месяц ${Number(pending.monthNumber || pending.month || 1)}</button>` : ''}
                                <button type="button" class="btn btn-danger btn-sm" data-action="cancel-franchise" data-res="${esc(f.reservationId || '')}">Отменить резерв</button>
                            </div>
                        </div>`;
                    }).join('') : '<div class="empty">Активных франшиз и резервов нет. Выберите регион на карте франшиз на сайте.</div>'}
                </div>
            </div>`;
    }

    function renderTickets() {
        const list = Array.isArray(currentUser?.tickets) ? currentUser.tickets : [];
        const panel = $('#panel-tickets');
        panel.innerHTML = `
            <div class="card">
                <div class="sec-head">
                    <div><span class="kicker">Поддержка</span><h2 class="sec-title">Мои обращения</h2></div>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="refresh-tickets">↻ Обновить</button>
                </div>
                <div style="margin-top:8px">
                    ${list.length ? list.map(t => {
                        const msgs = (t.messages || []).map(m => `<div class="small" style="margin-top:4px"><b>${esc(m.author || (m.from === 'support' ? 'Поддержка' : 'Вы'))}:</b> ${esc(m.text)}</div>`).join('');
                        return `<div class="item-row"><div class="item-main"><div class="item-title">${esc(t.ticketId || '')} <span class="tag">${esc(t.status || '—')}</span></div><div class="item-meta">${esc(t.serverName || t.licenseId || 'WORK')} · ${esc(fmtDate(t.createdAt))}</div><div style="margin-top:5px">${esc(t.text || t.subject || '')}</div>${msgs}</div></div>`;
                    }).join('') : '<div class="empty">Обращений пока нет. Создайте обращение из WORK (кнопка «?» или чат «Служба поддержки»).</div>'}
                </div>
            </div>`;
    }

    function renderRequisites() {
        const u = currentUser || {};
        const panel = $('#panel-requisites');
        panel.innerHTML = `
            <div class="card">
                <span class="kicker">Документы</span>
                <h2 class="sec-title">Реквизиты организации</h2>
                <p class="muted small">Сохранённые реквизиты автоматически подставляются в счета-договоры и закрывающие документы.</p>
                <div class="form-grid" style="margin-top:12px">
                    <div class="field wide"><label for="reqCompanyName">Наименование организации / ИП *</label><input id="reqCompanyName" value="${esc(u.companyName || '')}" placeholder="ООО «Маслоторг»" /></div>
                    <div class="field"><label for="reqInn">ИНН *</label><input id="reqInn" value="${esc(u.inn || '')}" maxlength="12" placeholder="10 или 12 цифр" /></div>
                    <div class="field"><label for="reqKpp">КПП (для ООО)</label><input id="reqKpp" value="${esc(u.kpp || '')}" maxlength="9" placeholder="9 цифр" /></div>
                    <div class="field wide"><label for="reqLegalAddress">Юридический адрес</label><input id="reqLegalAddress" value="${esc(u.legalAddress || '')}" placeholder="Индекс, город, улица, дом, офис" /></div>
                    <div class="field"><label for="reqSignerPosition">Должность руководителя (подписанта)</label><input id="reqSignerPosition" value="${esc(u.signerPosition || u.position || '')}" placeholder="Генеральный директор" /></div>
                    <div class="field"><label for="reqSignerName">ФИО руководителя (подписанта)</label><input id="reqSignerName" value="${esc(u.signerName || '')}" placeholder="Иванов Иван Иванович" /></div>
                    <div class="field"><label for="reqBankName">Наименование банка</label><input id="reqBankName" value="${esc(u.bankName || '')}" placeholder="ПАО Сбербанк" /></div>
                    <div class="field"><label for="reqBik">БИК</label><input id="reqBik" value="${esc(u.bik || '')}" maxlength="9" placeholder="9 цифр" /></div>
                    <div class="field"><label for="reqPhone">Контактный телефон</label><input id="reqPhone" value="${esc(u.phone || '')}" placeholder="+7 (___) ___-__-__" /></div>
                    <div class="field"><label for="reqBankAccount">Расчётный счёт (р/с)</label><input id="reqBankAccount" value="${esc(u.bankAccount || '')}" maxlength="20" placeholder="40702810…" /></div>
                    <div class="field"><label for="reqCorrAccount">Корреспондентский счёт (к/с)</label><input id="reqCorrAccount" value="${esc(u.corrAccount || '')}" maxlength="20" placeholder="30101810…" /></div>
                </div>
                <div class="row-between" style="margin-top:12px">
                    <div class="small" id="reqSaveStatus"></div>
                    <button type="button" class="btn btn-primary" data-action="save-requisites">Сохранить реквизиты</button>
                </div>
            </div>`;
    }

    function renderAll() {
        const u = currentUser || {};
        if (!u.email && !u.userId) return;
        $('#profileEmail').textContent = u.email || u.userId || '—';
        const comp = (u.companyName && !String(u.companyName).includes('@')) ? u.companyName : '';
        $('#profileMeta').textContent = [comp, u.inn ? 'ИНН ' + u.inn : '', u.position || ''].filter(Boolean).join(' · ') || 'Организация не заполнена';
        $('#profileBadges').innerHTML = `
            <span class="tag ${u.ofertaAccepted ? 'ok' : 'warn'}">${u.ofertaAccepted ? 'Оферта подписана' : 'Оферта не подписана'}</span>
            ${u.isAdmin ? '<span class="tag brand">Администратор</span>' : '<span class="tag">Клиент ODANT-WORK</span>'}
            ${u.role === 'SUPPORT' ? '<span class="tag brand">Поддержка</span>' : ''}`;
        $('#cntServers').textContent = (u.servers || []).length || '';
        $('#cntOrders').textContent = (u.orders || []).length || '';
        $('#cntFranchises').textContent = ((u.franchises || u.reservations || []).filter(f => f && f.status !== 'canceled' && f.status !== 'expired')).length || '';
        $('#cntTickets').textContent = (u.tickets || []).length || '';
        renderOverview();
        renderServers();
        renderOrders();
        renderMarket();
        renderWallet();
        renderNodes();
        renderFranchises();
        renderTickets();
        renderRequisites();
        switchTab(activeTab);
    }

    function switchTab(tab) {
        activeTab = tab || 'overview';
        $$('.cab-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
        $$('.panel').forEach(p => { p.hidden = p.dataset.panel !== activeTab; });
    }

    async function enterCabinet() {
        showCabinet();
        try { hubToken = hubToken || localStorage.getItem('odant_work_hub_token') || ''; } catch { /* ignore */ }
        hubToken = hubToken || currentUser?.hubToken || '';
        await Promise.all([loadWallet(), loadAuthorStats()]);
        renderAll();
    }

    async function reloadCabinet() {
        if (!(await refreshMe())) { showAuth('Сессия истекла — войдите снова.'); return; }
        await enterCabinet();
    }

    /* ================= Действия ================= */
    async function onAction(action, el) {
        try {
            if (action === 'tab') { switchTab(el.dataset.tab); return; }
            if (action === 'gen-token') {
                const res = await api('/api/cabinet/token', { body: { sessionKey: currentUser.sessionKey } });
                hubToken = res.token || res.hubToken || res.ownerToken || '';
                if (hubToken) {
                    try { localStorage.setItem('odant_work_hub_token', hubToken); } catch { /* ignore */ }
                    if (currentUser) currentUser.hubToken = hubToken;
                }
                toast(hubToken ? 'Токен owk1 сгенерирован' : 'Токен не получен');
                await Promise.all([loadWallet(), loadAuthorStats()]);
                renderAll();
                return;
            }
            if (action === 'copy-token') { await navigator.clipboard?.writeText(hubToken || ''); toast('Токен скопирован'); return; }
            if (action === 'copy-text') { await navigator.clipboard?.writeText(el.dataset.text || ''); toast('Скопировано'); return; }
            if (action === 'save-hub-token') {
                hubToken = ($('#marketHubToken')?.value || '').trim();
                try { localStorage.setItem('odant_work_hub_token', hubToken); } catch { /* ignore */ }
                await Promise.all([loadWallet(), loadAuthorStats()]);
                renderAll();
                toast('Токен owk1 сохранён');
                return;
            }
            if (action === 'create-server') {
                const name = ($('#newServerName')?.value || '').trim();
                if (!name) { toast('Введите название сервера', true); return; }
                const res = await api('/api/cabinet/servers/create', { body: { sessionKey: currentUser.sessionKey, serverName: name } });
                if (res.user) currentUser = { ...res.user, sessionKey: currentUser.sessionKey };
                toast('Сервер добавлен');
                renderAll();
                return;
            }
            if (action === 'rename-server') {
                const name = window.prompt('Новое название сервера:', el.dataset.name || '');
                if (!name || !name.trim()) return;
                const res = await api('/api/cabinet/servers/rename', { body: { sessionKey: currentUser.sessionKey, licenseId: el.dataset.id, serverName: name.trim() } });
                if (res.user) currentUser = { ...res.user, sessionKey: currentUser.sessionKey };
                renderAll();
                return;
            }
            if (action === 'delete-server') {
                if (!window.confirm('Удалить сервер из реестра? Неактивированные лицензии будут удалены.')) return;
                const res = await api('/api/cabinet/servers/delete', { body: { sessionKey: currentUser.sessionKey, licenseId: el.dataset.id } });
                if (res.user) currentUser = { ...res.user, sessionKey: currentUser.sessionKey };
                toast('Сервер удалён');
                renderAll();
                return;
            }
            if (action === 'regen-server-token') {
                const res = await api('/api/cabinet/token', { body: { sessionKey: currentUser.sessionKey, licenseId: el.dataset.id } });
                hubToken = res.token || res.hubToken || hubToken;
                if (hubToken) { try { localStorage.setItem('odant_work_hub_token', hubToken); } catch { /* ignore */ } }
                toast('Токен сервера перевыпущен');
                await reloadCabinet();
                return;
            }
            if (action === 'pay-order') {
                const res = await api('/api/cabinet/orders/pay', { body: { sessionKey: currentUser.sessionKey, orderId: el.dataset.order, paymentMethod: el.dataset.method || 'yookassa' } });
                if (res.confirmationUrl) { location.href = res.confirmationUrl; return; }
                if (res.invoiceUrl) { window.open(res.invoiceUrl, '_blank', 'noopener'); }
                toast('Заказ обновлён');
                await reloadCabinet();
                return;
            }
            if (action === 'cancel-order') {
                if (!window.confirm('Отменить неоплаченный заказ?')) return;
                await api('/api/cabinet/orders/cancel', { body: { sessionKey: currentUser.sessionKey, orderId: el.dataset.order } });
                toast('Заказ отменён');
                await reloadCabinet();
                return;
            }
            if (action === 'pay-installment') {
                const res = await api('/api/cabinet/franchises/pay-installment', { body: { sessionKey: currentUser.sessionKey, reservationId: el.dataset.res, monthNumber: Number(el.dataset.month || 1), paymentMethod: 'yookassa' } });
                if (res.confirmationUrl) { location.href = res.confirmationUrl; return; }
                toast('Платёж по франшизе создан');
                await reloadCabinet();
                return;
            }
            if (action === 'cancel-franchise') {
                if (!window.confirm('Отменить неоплаченный резерв франшизы?')) return;
                await api('/api/cabinet/franchises/cancel', { body: { sessionKey: currentUser.sessionKey, reservationId: el.dataset.res } });
                toast('Резерв отменён');
                await reloadCabinet();
                return;
            }
            if (action === 'wallet-topup') {
                const amount = Math.round(Number($('#walletTopupAmount')?.value || 0));
                if (!Number.isFinite(amount) || amount < 100) { toast('Минимальная сумма пополнения — 100 ₽', true); return; }
                const accountId = String(currentUser.userId || currentUser.email || '');
                const res = await api('/api/orders/wallet-topup', { body: { accountId, amount, paymentMethod: el.dataset.method || 'yookassa', email: currentUser.email || '' } });
                const payUrl = res.payment?.confirmationUrl || res.order?.confirmationUrl || res.order?.invoiceUrl || '';
                if (payUrl && String(payUrl).startsWith('http')) { location.href = payUrl; return; }
                if (payUrl) { window.open(payUrl, '_blank', 'noopener'); }
                toast('Заявка на пополнение создана');
                await reloadCabinet();
                return;
            }
            if (action === 'refresh-wallet') { await loadWallet(); renderAll(); return; }
            if (action === 'refresh-tickets') { await reloadCabinet(); return; }
            if (action === 'refresh') { await reloadCabinet(); return; }
            if (action === 'save-requisites') {
                const st = $('#reqSaveStatus');
                const companyName = ($('#reqCompanyName')?.value || '').trim();
                const inn = ($('#reqInn')?.value || '').trim();
                if (!companyName || !inn) { if (st) { st.className = 'small error'; st.textContent = 'Укажите Наименование организации и ИНН.'; } return; }
                if (st) { st.className = 'small muted'; st.textContent = 'Сохранение…'; }
                const res = await api('/api/cabinet/profile', { body: {
                    sessionKey: currentUser.sessionKey, companyName, inn,
                    kpp: $('#reqKpp')?.value.trim() || '', legalAddress: $('#reqLegalAddress')?.value.trim() || '',
                    signerPosition: $('#reqSignerPosition')?.value.trim() || '', signerName: $('#reqSignerName')?.value.trim() || '',
                    bankName: $('#reqBankName')?.value.trim() || '', bik: $('#reqBik')?.value.trim() || '',
                    phone: $('#reqPhone')?.value.trim() || '', bankAccount: $('#reqBankAccount')?.value.trim() || '',
                    corrAccount: $('#reqCorrAccount')?.value.trim() || '',
                } });
                if (res.user) currentUser = { ...res.user, sessionKey: currentUser.sessionKey };
                renderAll();
                const st2 = $('#reqSaveStatus');
                if (st2) { st2.className = 'small ok'; st2.textContent = '✓ Реквизиты сохранены'; }
                toast('Реквизиты сохранены');
                return;
            }
        }
        catch (err) {
            if (err?.status === 401) { showAuth('Требуется повторный вход.'); return; }
            toast(String(err?.message || err), true);
        }
    }

    function bind() {
        $('#btnTheme')?.addEventListener('click', () => applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light'));
        $('#btnSendCode')?.addEventListener('click', sendCode);
        $('#btnVerifyCode')?.addEventListener('click', verifyCode);
        $('#btnResendCode')?.addEventListener('click', sendCode);
        $('#btnResetAuth')?.addEventListener('click', resetAuthStep);
        $('#btnTokenLogin')?.addEventListener('click', loginByToken);
        $('#btnLogout')?.addEventListener('click', logout);
        $('#authEmail')?.addEventListener('keydown', e => { if (e.key === 'Enter') sendCode(); });
        $('#authCode')?.addEventListener('keydown', e => { if (e.key === 'Enter') verifyCode(); });

        document.addEventListener('click', e => {
            const tabBtn = e.target.closest('.cab-tab');
            if (tabBtn) { switchTab(tabBtn.dataset.tab); return; }
            const actEl = e.target.closest('[data-action]');
            if (actEl) { e.preventDefault(); onAction(actEl.dataset.action, actEl); }
        });

        const set = (id, href) => { const el = document.getElementById(id); if (el) el.setAttribute('href', href); };
        set('brandLink', hubUrl('cabinet'));
        set('navWork', hubUrl('landing'));
        set('navMarket', hubUrl('market'));
        set('navNodes', hubUrl('nodes'));
        set('footLink', hubUrl('landing'));
        set('ofertaLink', hubUrl('landing'));
    }

    async function init() {
        applyTheme(document.documentElement.getAttribute('data-theme') || 'dark');
        bind();
        activeTab = new URLSearchParams(location.search).get('tab') || (location.hash ? location.hash.slice(1) : 'overview');
        if (!['overview', 'servers', 'orders', 'market', 'wallet', 'nodes', 'franchises', 'tickets', 'requisites'].includes(activeTab)) activeTab = 'overview';
        const key = getSessionKey();
        try { hubToken = localStorage.getItem('odant_work_hub_token') || ''; } catch { /* ignore */ }
        if (!key) { showAuth(); return; }
        currentUser = { sessionKey: key };
        if (await refreshMe())
            await enterCabinet();
        else
            showAuth();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
return () => ac.abort();
}
