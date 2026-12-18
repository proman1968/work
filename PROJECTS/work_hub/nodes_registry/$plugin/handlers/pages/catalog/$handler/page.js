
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
/* Сеть NODES — публичный каталог серверов WORK, аттестация и статистика реестра */
'use strict';
    const $ = (s, r = document) => r.querySelector(s);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const VIS_LABELS = { public: 'Публичный', by_invite: 'По приглашению', private: 'Приватный' };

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
        const publicMap = { landing: 'https://work.odant.org/', cabinet: 'https://work.odant.org/cabinet/', market: 'https://work.odant.org/market/', nodes: '/' };
        return `${publicMap[target] || '/'}${q}`;
    }

    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem('odant_work_theme', theme); } catch { /* ignore */ }
    }
    $('#btnTheme')?.addEventListener('click', () => {
        applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    });

    async function api(path, opts) {
        const res = await fetch(path, opts);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('Ошибка ' + res.status));
        return data;
    }

    function fmtDate(ts) {
        const n = Number(ts) || 0;
        if (!n) return '—';
        try { return new Date(n).toLocaleString('ru-RU'); } catch { return '—'; }
    }

    async function loadStats() {
        try {
            const s = await api('/api/network/stats');
            $('#statTotal').textContent = Number(s.total || 0);
            $('#statPublic').textContent = Number(s.public || 0);
            $('#statInvite').textContent = Number(s.byInvite || 0);
            $('#statPrivate').textContent = Number(s.private || 0);
            $('#statPending').textContent = Number(s.pendingRequests || 0);
            $('#statLinks').textContent = Number(s.links || 0);
        }
        catch (err) {
            $('#statsGrid').insertAdjacentHTML('beforeend', `<div class="small error" style="grid-column:1/-1">Статистика недоступна: ${esc(err?.message || err)}</div>`);
        }
    }

    async function loadNodes() {
        const grid = $('#nodesGrid');
        const q = $('#q')?.value.trim() || '';
        const visibility = $('#selVisibility')?.value || '';
        const params = new URLSearchParams();
        if (q) params.set('query', q);
        if (visibility) params.set('visibility', visibility);
        try {
            const data = await api('/api/network/servers' + (params.toString() ? '?' + params.toString() : ''));
            const nodes = Array.isArray(data?.nodes) ? data.nodes : (Array.isArray(data?.servers) ? data.servers : []);
            if (!nodes.length) {
                grid.innerHTML = '<div class="empty" style="grid-column:1/-1">Опубликованных серверов пока нет. Зарегистрируйте узел из WORK → /NODES.</div>';
                return;
            }
            grid.innerHTML = nodes.map(n => {
                const nodeId = n.nodeId || n.serverId || '';
                const hasAtt = Boolean(n.attestation);
                return `<article class="node-card">
                    <div class="node-head">
                        <div>
                            <div class="node-title">${esc(n.label || nodeId)}</div>
                            <div class="node-id">${esc(nodeId)}</div>
                        </div>
                        <span class="tag ${n.visibility === 'public' ? 'brand' : (n.visibility === 'by_invite' ? 'ok' : '')}">${esc(VIS_LABELS[n.visibility] || n.visibility || '—')}</span>
                    </div>
                    <div class="node-line"><b>Origin:</b> ${n.origin ? `<a href="${esc(n.origin)}" target="_blank" rel="noopener">${esc(n.origin)}</a>` : '—'}</div>
                    ${n.fingerprint ? `<div class="node-line"><b>Отпечаток ключа:</b> <span class="node-id">${esc(n.fingerprint)}</span></div>` : ''}
                    ${n.inn ? `<div class="node-line"><b>ИНН:</b> ${esc(n.inn)}</div>` : ''}
                    <div class="node-line"><b>Активность:</b> ${esc(fmtDate(n.lastSeenAt))}${hasAtt ? ' · <span class="ok">✓ аттестован Хабом</span>' : ' · без аттестации'}</div>
                    <div class="node-actions">
                        ${hasAtt ? `<button class="btn btn-ghost btn-sm" type="button" data-attest="${esc(nodeId)}">Показать аттестацию</button>` : ''}
                    </div>
                    <div class="att-json" id="att-${esc(nodeId)}"></div>
                </article>`;
            }).join('');
        }
        catch (err) {
            grid.innerHTML = `<div class="empty" style="grid-column:1/-1">Не удалось загрузить реестр NODES: ${esc(err?.message || err)}</div>`;
        }
    }

    async function showAttestation(nodeId) {
        const box = document.getElementById('att-' + nodeId);
        if (!box) return;
        if (box.dataset.loaded === '1') { box.innerHTML = ''; box.dataset.loaded = ''; return; }
        try {
            const data = await api('/api/network/attest/' + encodeURIComponent(nodeId));
            box.innerHTML = `<div class="code">${esc(JSON.stringify(data?.node?.attestation || data?.attestation || {}, null, 2))}</div>`;
            box.dataset.loaded = '1';
        }
        catch (err) {
            box.textContent = 'Ошибка: ' + (err?.message || err);
        }
    }

    async function verifyAttestation() {
        const box = $('#verifyResult');
        const raw = ($('#attInput')?.value || '').trim();
        if (!raw) { box.className = 'verify-result err'; box.textContent = 'Вставьте JSON аттестации.'; return; }
        let parsed;
        try { parsed = JSON.parse(raw); }
        catch (err) { box.className = 'verify-result err'; box.textContent = 'Некорректный JSON: ' + err.message; return; }
        try {
            const data = await api('/api/network/verify?attestation=' + encodeURIComponent(JSON.stringify(parsed)));
            if (data?.ok === false || data?.valid === false) {
                box.className = 'verify-result err';
                box.textContent = '✕ Подпись недействительна' + (data.error ? ': ' + data.error : '') + '\n' + JSON.stringify(data, null, 2);
            }
            else {
                box.className = 'verify-result ok';
                box.textContent = '✓ Аттестация действительна (Ed25519, WORK-NODE-ATTEST-v1)\n' + JSON.stringify(data, null, 2);
            }
        }
        catch (err) {
            box.className = 'verify-result err';
            box.textContent = 'Ошибка проверки: ' + (err?.message || err);
        }
    }

    function bind() {
        $('#btnTheme')?.addEventListener('click', () => applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light'));
        $('#btnRefresh')?.addEventListener('click', () => { loadStats(); loadNodes(); });
        $('#q')?.addEventListener('input', () => { clearTimeout(bind._t); bind._t = setTimeout(loadNodes, 250); });
        $('#selVisibility')?.addEventListener('change', loadNodes);
        $('#nodesGrid')?.addEventListener('click', e => {
            const btn = e.target.closest('[data-attest]');
            if (btn) showAttestation(btn.dataset.attest);
        });
        $('#btnVerify')?.addEventListener('click', verifyAttestation);
        $('#btnClearAtt')?.addEventListener('click', () => { const i = $('#attInput'); if (i) i.value = ''; const r = $('#verifyResult'); if (r) { r.className = 'verify-result'; r.textContent = ''; } });

        const set = (id, href) => { const el = document.getElementById(id); if (el) el.setAttribute('href', href); };
        set('brandLink', hubUrl('nodes'));
        set('navWork', hubUrl('landing'));
        set('navMarket', hubUrl('market'));
        set('navCabinet', hubUrl('cabinet'));
        set('footLink', hubUrl('landing'));
    }

    bind();
    loadStats();
    loadNodes();
return () => ac.abort();
}
