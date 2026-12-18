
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
/* Маркетплейс WORK — витрина 7 каноничных видов товаров (без сборки и зависимостей) */
'use strict';
    const $ = (s, r = document) => r.querySelector(s);
    const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const rub = (n) => Number(n || 0).toLocaleString('ru-RU') + ' ₽';

    const KINDS = [
        { id: '', label: 'Все', icon: '✦' },
        { id: 'project', label: 'Конфигурации', icon: '▣' },
        { id: 'plugin', label: 'Плагины', icon: '◈' },
        { id: 'class', label: 'Классы данных', icon: '▤' },
        { id: 'model', label: 'ИИ-модели', icon: '✧' },
        { id: 'role', label: 'Роли', icon: '◉' },
        { id: 'skill', label: 'Навыки', icon: '❖' },
        { id: 'agent', label: 'Субагенты', icon: '⎔' },
    ];
    const KIND_LABELS = Object.fromEntries(KINDS.filter(k => k.id).map(k => [k.id, k.label.replace(/ы$/, '').replace(/и$/, 'я')]));
    const KIND_ONE = { project: 'Конфигурация', plugin: 'Плагин', class: 'Класс данных', model: 'ИИ-модель', role: 'Роль', skill: 'Навык', agent: 'Субагент' };
    const KIND_EXT = { project: '.$project', plugin: '.$plugin', class: '.$class', model: '.$ai', role: '.$role', skill: '.$skill', agent: '.$agent' };

    const state = { items: [], q: '', kind: '', category: '', freeOnly: false, current: null };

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
        const publicMap = { landing: 'https://work.odant.org/', cabinet: 'https://work.odant.org/cabinet/', market: '/', nodes: 'https://work.odant.org/nodes/' };
        return `${publicMap[target] || '/'}${q}`;
    }

    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem('odant_work_theme', theme); } catch { /* ignore */ }
    }
    $('#btnTheme')?.addEventListener('click', () => {
        applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    });

    async function api(path) {
        const res = await fetch(path);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('Ошибка ' + res.status));
        return data;
    }

    function renderKindPills() {
        const box = $('#kindPills');
        if (!box) return;
        box.innerHTML = KINDS.map(k => {
            const count = k.id ? state.items.filter(i => (i.kind || 'plugin') === k.id).length : state.items.length;
            return `<button type="button" class="kind-pill ${state.kind === k.id ? 'active' : ''}" data-kind="${k.id}"><span>${k.icon}</span>${esc(k.label)}<b>${count}</b></button>`;
        }).join('');
    }

    function renderCategories() {
        const box = $('#catList');
        if (!box) return;
        const cats = [...new Set(state.items.map(i => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'));
        if (!cats.length) { box.innerHTML = ''; return; }
        box.innerHTML = [`<button type="button" class="cat ${!state.category ? 'active' : ''}" data-cat="">Все категории</button>`]
            .concat(cats.map(c => `<button type="button" class="cat ${state.category === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`))
            .join('');
    }

    function filtered() {
        const q = state.q.trim().toLowerCase();
        return state.items.filter(it => {
            if (state.kind && (it.kind || 'plugin') !== state.kind) return false;
            if (state.category && it.category !== state.category) return false;
            if (state.freeOnly && Number(it.price || 0) > 0) return false;
            if (q) {
                const hay = [it.label, it.summary, it.category, it.authorName, it.moduleId, ...(it.tags || [])].join(' ').toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }

    function renderGrid() {
        const grid = $('#grid');
        if (!grid) return;
        const list = filtered();
        const stats = $('#statsLine');
        if (stats) {
            const byKind = {};
            for (const it of state.items) byKind[it.kind || 'plugin'] = (byKind[it.kind || 'plugin'] || 0) + 1;
            stats.textContent = `Показано ${list.length} из ${state.items.length} товаров · по видам: ` + Object.entries(byKind).map(([k, v]) => `${KIND_ONE[k] || k} — ${v}`).join(', ');
        }
        if (!list.length) {
            grid.innerHTML = `<div class="empty" style="grid-column:1/-1">${state.items.length ? 'По вашему запросу ничего не найдено.' : 'Каталог пока пуст. Официальные товары публикуются из WORK HUB (Маркетплейс → «Наполнить официальный каталог»).'}</div>`;
            return;
        }
        grid.innerHTML = list.map(it => {
            const kind = it.kind || 'plugin';
            const price = Number(it.price || 0);
            const isFree = price === 0;
            const deps = Array.isArray(it.requires) ? it.requires : [];
            const weights = Array.isArray(it.weights) ? it.weights : [];
            const pricingModel = it.pricing?.model || '';
            const pricingTag = pricingModel && pricingModel !== 'one_time' && pricingModel !== 'free' ? `<span class="tag">${esc(pricingModel)}</span>` : '';
            return `<article class="gcard">
                <div class="gcard-head">
                    <div>
                        <div class="gcard-title">${esc(it.label || it.moduleId)}</div>
                        <div class="gcard-meta">${esc(KIND_ONE[kind] || 'Товар')} · v${esc(it.version || '1.0.0')} · ${esc(it.authorName || 'ODANT')}</div>
                    </div>
                    <span class="price ${isFree ? 'free' : 'paid'}">${isFree ? 'Бесплатно' : rub(price)}</span>
                </div>
                <div class="gcard-desc">${esc(it.summary || 'Цифровой товар экосистемы ODANT-WORK.')}</div>
                <div class="gcard-tags">
                    ${it.official ? '<span class="tag brand">Официальный</span>' : ''}
                    ${it.category ? `<span class="tag">${esc(it.category)}</span>` : ''}
                    <span class="tag">${esc(KIND_EXT[kind] || 'архив')}</span>
                    ${deps.length ? `<span class="tag">Зависимостей: ${deps.length}</span>` : ''}
                    ${weights.length ? `<span class="tag">Веса: ${weights.length} файл(ов)</span>` : ''}
                    ${pricingTag}
                </div>
                <div class="gcard-foot">
                    ${isFree ? `<a class="btn btn-primary btn-sm" href="/api/marketplace/download/${encodeURIComponent(it.moduleId)}?format=zip" download>Скачать .zip</a>` : `<button class="btn btn-primary btn-sm" type="button" data-open="${esc(it.moduleId)}">Купить</button>`}
                    <button class="btn btn-ghost btn-sm" type="button" data-open="${esc(it.moduleId)}">Подробнее</button>
                </div>
            </article>`;
        }).join('');
    }

    function openModal(moduleId) {
        const it = state.items.find(x => x.moduleId === moduleId);
        if (!it) return;
        state.current = it;
        const kind = it.kind || 'plugin';
        const price = Number(it.price || 0);
        const isFree = price === 0;
        $('#modalKind').textContent = KIND_ONE[kind] || 'Товар';
        $('#modalTitle').textContent = it.label || it.moduleId;
        $('#modalMeta').textContent = `v${it.version || '1.0.0'} · ${it.authorName || 'ODANT'} · ${it.official ? 'официальный' : 'сообщество'} · установок: ${Number(it.salesCount || 0)}`;
        $('#modalDesc').textContent = it.summary || 'Цифровой товар экосистемы ODANT-WORK.';
        const weights = Array.isArray(it.weights) ? it.weights : [];
        $('#modalCode').textContent = `ID: ${it.moduleId} · формат: ${KIND_EXT[kind] || 'архив'} · версия: v${it.version || '1.0.0'}${it.archiveFilename ? ' · архив: ' + it.archiveFilename : ''}${it.bundleSha256 ? ' · SHA-256: ' + String(it.bundleSha256).slice(0, 16) + '…' : ''}` + (weights.length ? ` · веса: ${weights.length} потоковых файлов (Range + SHA-256)` : '');
        const deps = Array.isArray(it.requires) ? it.requires : [];
        $('#modalDeps').innerHTML = deps.length
            ? `<span class="small muted">Зависимости requires:</span>` + deps.map(d => `<span class="tag">${esc(typeof d === 'string' ? d : (d.id || d.moduleId || d.label || JSON.stringify(d)))}</span>`).join('')
            : '';
        const dl = $('#modalDl');
        if (isFree) {
            dl.style.display = 'inline-flex';
            dl.href = `/api/marketplace/download/${encodeURIComponent(it.moduleId)}?format=zip`;
            dl.setAttribute('download', it.archiveFilename || `${it.moduleId}.zip`);
        }
        else {
            dl.style.display = 'none';
        }
        $('#detailModal').classList.add('open');
    }

    function closeModal() { $('#detailModal').classList.remove('open'); }

    function showInstallHelp() {
        const it = state.current;
        if (!it) return;
        const price = Number(it.price || 0);
        const text = price === 0
            ? 'Откройте на своём сервере WORK раздел «Маркетплейс» (витрина Маркетплейса WORK), найдите этот товар и нажмите «Установить» — бесплатный товар ставится сразу. Или скачайте архив .zip и загрузите через «Создать из архива» в нужный проект.'
            : 'Откройте на своём сервере WORK витрину Маркетплейса, привяжите токен владельца work.odant.org (owk1) и нажмите «Купить и установить». Оплата проходит через кошелёк work-wallet (ЮKassa или счёт юрлица), 70% уходит автору с 14-дневным холдом роялти.';
        $('#modalDesc').textContent = text;
        $('#modalDeps').innerHTML = '<span class="small muted">Товар устанавливается как</span> <span class="tag brand">' + esc(KIND_EXT[it.kind || 'plugin']) + '</span> <span class="small muted">в каталог плагинов/проектов/моделей вашего WORK.</span>';
    }

    async function load() {
        const grid = $('#grid');
        try {
            const data = await api('/api/marketplace/catalog');
            state.items = Array.isArray(data?.items) ? data.items : [];
            renderKindPills();
            renderCategories();
            renderGrid();
        }
        catch (err) {
            if (grid) grid.innerHTML = `<div class="empty" style="grid-column:1/-1">Не удалось загрузить каталог: ${esc(err?.message || err)}</div>`;
        }
    }

    function bind() {
        $('#q')?.addEventListener('input', e => { state.q = e.target.value; renderGrid(); });
        $('#kindPills')?.addEventListener('click', e => {
            const btn = e.target.closest('[data-kind]');
            if (!btn) return;
            state.kind = btn.dataset.kind || '';
            renderKindPills();
            renderGrid();
        });
        $('#freeOnlyBtn')?.addEventListener('click', e => {
            state.freeOnly = !state.freeOnly;
            e.currentTarget.classList.toggle('active', state.freeOnly);
            renderGrid();
        });
        $('#catList')?.addEventListener('click', e => {
            const btn = e.target.closest('[data-cat]');
            if (!btn) return;
            state.category = btn.dataset.cat || '';
            renderCategories();
            renderGrid();
        });
        $('#grid')?.addEventListener('click', e => {
            const btn = e.target.closest('[data-open]');
            if (btn) openModal(btn.dataset.open);
        });
        $('#modalClose')?.addEventListener('click', closeModal);
        $('#modalClose2')?.addEventListener('click', closeModal);
        $('#modalInstall')?.addEventListener('click', showInstallHelp);
        $('#detailModal')?.addEventListener('click', e => { if (e.target === e.currentTarget) closeModal(); });
        document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

        const set = (id, href) => { const el = document.getElementById(id); if (el) el.setAttribute('href', href); };
        set('brandLink', hubUrl('market'));
        set('navWork', hubUrl('landing'));
        set('navNodes', hubUrl('nodes'));
        set('navCabinet', hubUrl('cabinet'));
        set('footLink', hubUrl('landing'));
    }

    bind();
    load();
return () => ac.abort();
}
