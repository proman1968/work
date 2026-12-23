/**
 * Встроенный прокси-браузер в правой панели задачи (`<microchat-browser>`).
 * Изоляция: <iframe sandbox="allow-scripts allow-forms allow-popups"> (opaque origin: null),
 * взаимодействие с DOM — через postMessage к инжектированному мосту, cookies — на сервере.
 */
import { findShell } from './util.js';

ODA({ is: 'microchat-browser',
    imports: 'oda//button, oda//icon',
    template: /*html*/`
        <style>
            :host { @apply --vertical; overflow: hidden; min-width: 0; min-height: 0; background: var(--content-background); }
            .bar {
                @apply --horizontal-center;
                gap: 4px;
                padding: 6px 8px;
                background: var(--subtle-background);
                border-bottom: 1px solid var(--subtle-border);
                box-sizing: border-box;
            }
            .bar oda-button { border-radius: 6px; flex-shrink: 0; }
            .url-form { @apply --horizontal-center; flex: 1; min-width: 0; gap: 4px; }
            .url-input {
                flex: 1;
                min-width: 0;
                padding: 5px 10px;
                border-radius: 8px;
                border: 1px solid var(--border-color, var(--subtle-border));
                background: var(--content-background);
                color: var(--content-color);
                font-family: var(--font-mono);
                font-size: 12px;
                outline: none;
            }
            .url-input:focus { border-color: var(--accent-color); }
            .handoff {
                @apply --vertical;
                gap: 8px;
                padding: 10px 14px;
                background: var(--warning-soft, #fef3c7);
                color: var(--warning-color, #92400e);
                border-bottom: 1px solid color-mix(in oklch, var(--warning-color, #92400e) 22%, transparent);
                font-size: 13px;
            }
            .handoff-head { @apply --horizontal-center; gap: 8px; font-weight: 600; }
            .handoff-row { @apply --horizontal-center; gap: 8px; flex-wrap: wrap; }
            .handoff-input {
                flex: 1;
                min-width: 180px;
                padding: 6px 10px;
                border-radius: 7px;
                border: 1px solid color-mix(in oklch, var(--warning-color, #92400e) 35%, transparent);
                background: var(--content-background);
                color: var(--content-color);
                font: inherit;
                font-size: 12.5px;
                outline: none;
            }
            .frame-wrap { flex: 1; min-height: 0; position: relative; background: #ffffff; }
            iframe {
                width: 100%;
                height: 100%;
                border: none;
                display: block;
                background: #ffffff;
            }
            .empty {
                @apply --vertical;
                align-items: center;
                justify-content: center;
                height: 100%;
                gap: 8px;
                padding: 24px;
                text-align: center;
                color: var(--muted-color);
                font-size: 13px;
                box-sizing: border-box;
            }
            .toast {
                position: absolute;
                bottom: 12px;
                left: 50%;
                transform: translateX(-50%);
                padding: 5px 12px;
                border-radius: 999px;
                font-size: 12px;
                background: var(--content-background);
                color: var(--content-color);
                border: 1px solid var(--subtle-border);
                box-shadow: var(--elevation-1, 0 2px 8px rgba(0,0,0,.15));
                z-index: 5;
            }
        </style>
        <div class="bar" no-flex>
            <oda-button icon="carbon:arrow-left" :icon-size="16" title="Назад" :disabled="!hasFrame" @tap="goNav('back')"></oda-button>
            <oda-button icon="carbon:arrow-right" :icon-size="16" title="Вперёд" :disabled="!hasFrame" @tap="goNav('forward')"></oda-button>
            <oda-button icon="carbon:renew" :icon-size="16" title="Обновить" :disabled="!hasFrame" @tap="goNav('reload')"></oda-button>
            <form class="url-form" @submit.prevent="navigateFromBar">
                <input class="url-input" type="text" placeholder="https://..." ::value="urlInput" @keydown.stop>
            </form>
            <oda-button icon="carbon:launch" :icon-size="16" title="Открыть сайт в новой вкладке" :disabled="!currentUrl" @tap="openExternal"></oda-button>
            <oda-button icon="carbon:clean" :icon-size="16" title="Очистить cookies сайтов" @tap="clearCookies"></oda-button>
        </div>
        <div class="handoff" no-flex ~if="handoffInfo">
            <div class="handoff-head">
                <oda-icon icon="carbon:help" :icon-size="16"></oda-icon>
                <span>Агент ждёт вас: {{handoffInfo.reason}}</span>
            </div>
            <div class="handoff-row">
                <input class="handoff-input" type="text" placeholder="Комментарий агенту (необязательно)…" ::value="handoffComment" @keydown.enter.prevent="finishHandoff">
                <oda-button hide-icon accent-invert label="Готово, продолжить" :disabled="handoffBusy" @tap="finishHandoff"></oda-button>
            </div>
        </div>
        <div class="frame-wrap" flex>
            <iframe ~if="frameSrc" id="proxyFrame" :src="frameSrc" sandbox="allow-scripts allow-forms allow-popups" @load="onFrameLoad"></iframe>
            <div class="empty" ~if="!frameSrc">
                <oda-icon icon="carbon:application-web" :icon-size="32"></oda-icon>
                <div>Введите адрес вверху или дождитесь перехода агента</div>
            </div>
            <div class="toast" ~if="notice">{{notice}}</div>
        </div>
    `,
    urlInput: '',
    handoffComment: '',
    handoffBusy: false,
    notice: '',
    _lastSyncedUrl: '',
    _frameLoadedFor: '',
    _navEpoch: 0,
    _pingTimer: null,
    _readyWaiters: null,
    _rpcWaiters: null,
    _onMsgBound: null,
    get shell() { return findShell(this); },
    get state() { return this.shell?.browserState || null; },
    get currentUrl() { return this.state?.url || ''; },
    get frameSrc() { return this.state?.proxyUrl || ''; },
    get hasFrame() { return Boolean(this.frameSrc); },
    get bridgeSecret() { return this.state?.bridgeSecret || ''; },
    get handoffInfo() {
        const sh = this.shell;
        if (!sh) return null;
        if (sh.browserHandoff) return sh.browserHandoff;
        const w = sh.data?.waiting;
        if (sh.status === 'waiting' && w?.call) {
            for (const it of sh.items || []) {
                const hit = (it.tools || []).find(t => t.id === w.call && t.name === 'browser_handoff');
                if (hit)
                    return { callId: hit.id, reason: hit.args?.reason || 'нужно ваше вмешательство в браузере' };
            }
        }
        return null;
    },
    attached() {
        this._readyWaiters ??= [];
        this._rpcWaiters ??= new Map();
        if (!this._onMsgBound) {
            this._onMsgBound = (ev) => this._handleMessage(ev);
            window.addEventListener('message', this._onMsgBound);
        }
        if (this.currentUrl && this.currentUrl !== this._lastSyncedUrl) {
            this._lastSyncedUrl = this.currentUrl;
            this.urlInput = this.currentUrl;
        }
        if (this.shell) {
            this.shell._browserView = this;
            // Серверное состояние авторитетнее клиентского кэша: при F5 во время handoff
            // возвращаем страницу, на которой остановился пользователь, а не стартовый URL.
            this.shell.ensureBrowserSession?.();
            if (this.shell._pendingBrowserCmds?.length) {
                const pending = this.shell._pendingBrowserCmds.splice(0);
                for (const c of pending)
                    this.execCmd(c);
            }
        }
        this._sendPing();
        this._pingTimer ??= setInterval(() => this._sendPing(), 15000);
    },
    detached() {
        clearInterval(this._pingTimer);
        this._pingTimer = null;
        if (this._onMsgBound) {
            window.removeEventListener('message', this._onMsgBound);
            this._onMsgBound = null;
        }
        if (this.shell && this.shell._browserView === this)
            this.shell._browserView = null;
        for (const w of this._readyWaiters || [])
            clearTimeout(w.timer);
        this._readyWaiters = [];
        for (const w of (this._rpcWaiters ? this._rpcWaiters.values() : []))
            clearTimeout(w.timer);
        this._rpcWaiters?.clear();
    },
    _flash(msg) {
        this.notice = String(msg || '');
        clearTimeout(this._noticeT);
        this._noticeT = setTimeout(() => { this.notice = ''; }, 2500);
    },
    async _sendPing() {
        try {
            await this.shell?.$item?.fetch?.('browser_ping', {}, JSON.stringify({
                url: this.currentUrl || '',
                title: this.state?.title || '',
            }));
        }
        catch { /* ignore */ }
    },
    _handleMessage(ev) {
        const d = ev?.data;
        if (!d || typeof d !== 'object')
            return;
        const frameWin = this.$('#proxyFrame')?.contentWindow;
        if (!frameWin || ev.source !== frameWin)
            return;
        const secret = this.bridgeSecret;
        if (!secret || d.secret !== secret)
            return;

        if (d.url && d.url !== this.currentUrl) {
            this._lastSyncedUrl = d.url;
            this.urlInput = d.url;
            if (this.shell) {
                const prev = this.shell.browserState || {};
                // SPA-переход уже произошёл внутри iframe: обновляем адрес/заголовок,
                // но сохраняем proxyUrl — смена src перезагрузила бы страницу.
                // Состояние без proxyUrl не сохраняем: иначе адресная строка есть, а вьюпорт пуст.
                if (prev.proxyUrl) {
                    const next = {
                        ...prev,
                        url: d.url,
                        ...(d.title ? { title: d.title } : {}),
                        proxyUrl: prev.proxyUrl,
                    };
                    if (typeof this.shell._setBrowserState === 'function')
                        this.shell._setBrowserState(next);
                    else
                        this.shell.browserState = next;
                }
            }
        }
        if (d.type === 'work:browser-nav') {
            this._sendPing();
            return;
        }
        if (d.type === 'work:browser-navigating' || d.type === 'work:browser-ready') {
            this._navEpoch = (this._navEpoch || 0) + 1;
            // Снимок, отправленный старому документу, не вернётся после перехода/перезагрузки —
            // разрешаем его как «страница переходит», чтобы хост сразу повторил снимок на новой странице.
            this._abortPendingSnapshots();
            if (d.type === 'work:browser-ready') {
                this._frameLoadedFor = this.frameSrc || '';
                if (this._readyWaiters?.length) {
                    const list = this._readyWaiters.splice(0);
                    for (const w of list) {
                        clearTimeout(w.timer);
                        w.resolve(true);
                    }
                }
                this._sendPing();
            }
            return;
        }
        if (d.type === 'work:browser-rpc-reply' && d.reqId) {
            const w = this._rpcWaiters?.get(d.reqId);
            if (w) {
                this._rpcWaiters.delete(d.reqId);
                clearTimeout(w.timer);
                w.resolve(d);
            }
        }
    },
    onFrameLoad() {
        const cur = this.currentUrl;
        if (cur && cur !== this._lastSyncedUrl) {
            this._lastSyncedUrl = cur;
            this.urlInput = cur;
        }
        this._frameLoadedFor = this.frameSrc || '';
        setTimeout(() => {
            if (this._readyWaiters?.length) {
                const list = this._readyWaiters.splice(0);
                for (const w of list) {
                    clearTimeout(w.timer);
                    w.resolve(true);
                }
            }
        }, 250);
    },
    _waitReady(timeoutMs = 8000) {
        return new Promise(resolve => {
            const entry = {
                resolve,
                timer: setTimeout(() => {
                    const idx = (this._readyWaiters || []).indexOf(entry);
                    if (idx >= 0) this._readyWaiters.splice(idx, 1);
                    resolve(false);
                }, timeoutMs),
            };
            (this._readyWaiters ??= []).push(entry);
        });
    },
    _abortPendingSnapshots() {
        if (!this._rpcWaiters?.size)
            return;
        for (const [id, w] of [...this._rpcWaiters.entries()]) {
            if (w.op !== 'snapshot')
                continue;
            this._rpcWaiters.delete(id);
            clearTimeout(w.timer);
            w.resolve({ ok: false, navigated: true, error: 'страница переходит' });
        }
    },
    _looksLikeLoading(snap) {
        const text = String(snap?.text || '').trim();
        if (!text)
            return true;
        const refs = Number(snap?.refsCount) || 0;
        return refs === 0 && text.length < 120
            && /^(?:loading|загрузк|подождите|please wait|initializing)\b/i.test(text);
    },
    /** Снимок после открытия: переживаем автосабмит/цепочку редиректов и отрисовку SPA. */
    async _snapshotStable(timeoutMs = 9000) {
        const deadline = Date.now() + Math.max(1000, timeoutMs);
        let lastOk = null;
        let lastRes = null;
        while (Date.now() < deadline) {
            const epoch = this._navEpoch || 0;
            const left = Math.max(600, deadline - Date.now());
            const res = await this._callFrame('snapshot', {}, Math.min(3500, left));
            lastRes = res;
            if (res?.ok && res.result) {
                lastOk = res;
                const snap = res.result;
                const status = Number(snap.status) || 0;
                const error = String(snap.error || '').trim();
                if (error || status >= 400)
                    return res;
                if (!this._looksLikeLoading(snap))
                    return res;
            }
            if (Date.now() >= deadline)
                break;
            const navigated = Boolean(res?.navigated || (this._navEpoch || 0) !== epoch);
            if (navigated) {
                await new Promise(r => setTimeout(r, 180));
                continue;
            }
            // Пустой DOM/заглушка SPA — ждём следующий ready или перерисовку root
            await new Promise(r => setTimeout(r, 250));
        }
        return lastOk || lastRes || await this._callFrame('snapshot', {}, 2000);
    },
    _callFrame(op, payload = {}, timeoutMs = 5000) {
        const frame = this.$('#proxyFrame');
        const win = frame?.contentWindow;
        const secret = this.bridgeSecret;
        if (!win || !secret)
            return Promise.resolve({ ok: false, error: 'страница ещё не загружена в iframe' });
        const reqId = 'ui_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this._rpcWaiters?.delete(reqId);
                resolve({ ok: false, timedOut: true, error: 'таймаут ответа страницы' });
            }, timeoutMs);
            (this._rpcWaiters ??= new Map()).set(reqId, { resolve, timer, op });
            win.postMessage({ secret, reqId, op, ...payload }, '*');
        });
    },
    async execCmd(cmd) {
        if (!cmd?.reqId || !this.shell?.$item)
            return;
        try {
            if (cmd.op === 'open' && cmd.proxyUrl) {
                const startedAt = Date.now();
                const targetUrl = cmd.args?.url || this.currentUrl;
                const alreadyLoaded = Boolean(this._frameLoadedFor && this._frameLoadedFor === cmd.proxyUrl);
                this._lastSyncedUrl = targetUrl;
                this.urlInput = targetUrl;
                if (!alreadyLoaded) {
                    this._frameLoadedFor = '';
                    this._navEpoch = (this._navEpoch || 0) + 1;
                }
                const nextState = {
                    ...(this.shell.browserState || {}),
                    url: targetUrl,
                    proxyUrl: cmd.proxyUrl,
                    token: cmd.token || this.shell.browserState?.token,
                    bridgeSecret: cmd.bridgeSecret || this.shell.browserState?.bridgeSecret,
                };
                if (typeof this.shell._setBrowserState === 'function')
                    this.shell._setBrowserState(nextState);
                else
                    this.shell.browserState = nextState;
                if (!alreadyLoaded)
                    await this._waitReady(8000);
                const budgetMs = Math.max(1500, Math.min(9000, 13000 - (Date.now() - startedAt)));
                const snapRes = await this._snapshotStable(budgetMs);
                const snap = snapRes?.result;
                const status = Number(snap?.status) || 0;
                const proxyError = String(snap?.error || '').trim();
                const failed = !snapRes?.ok || Boolean(proxyError) || status >= 500;
                const failText = snapRes?.error || proxyError || (status >= 500 ? 'сайт ответил ошибкой HTTP ' + status : 'не удалось открыть страницу');
                await this.shell.$item.fetch('browser_rpc', {}, JSON.stringify({
                    reqId: cmd.reqId,
                    ok: !failed,
                    result: failed ? undefined : snap,
                    error: failed ? failText : undefined,
                    url: snapRes?.url || targetUrl,
                    title: snapRes?.title || '',
                }));
                return;
            }
            if (cmd.op === 'nav') {
                if (cmd.args?.action === 'reload' && this.frameSrc) {
                    const frame = this.$('#proxyFrame');
                    if (frame) frame.src = this.frameSrc;
                    await this._waitReady(7000);
                    await this.shell.$item.fetch('browser_rpc', {}, JSON.stringify({ reqId: cmd.reqId, ok: true, result: { ok: true } }));
                    return;
                }
            }
            const res = await this._callFrame(cmd.op, cmd.args || {}, 6000);
            await this.shell.$item.fetch('browser_rpc', {}, JSON.stringify({
                reqId: cmd.reqId,
                ok: Boolean(res?.ok),
                result: res?.result,
                error: res?.error,
                url: res?.url || this.currentUrl,
                title: res?.title || '',
            }));
        }
        catch (err) {
            await this.shell.$item.fetch('browser_rpc', {}, JSON.stringify({
                reqId: cmd.reqId,
                ok: false,
                error: String(err?.message || err || 'ошибка браузера'),
            })).catch(() => {});
        }
    },
    async navigateFromBar() {
        let raw = String(this.urlInput || '').trim();
        if (!raw)
            return;
        if (!/^https?:\/\//i.test(raw))
            raw = 'https://' + raw;
        this.urlInput = raw;
        await this.shell?.openBrowserUrl?.(raw);
    },
    async goNav(action) {
        if (!this.hasFrame)
            return;
        if (action === 'reload') {
            const frame = this.$('#proxyFrame');
            if (frame) frame.src = this.frameSrc;
            return;
        }
        await this._callFrame('nav', { action }, 3000);
    },
    openExternal() {
        if (this.currentUrl)
            window.open(this.currentUrl, '_blank');
    },
    async clearCookies() {
        try {
            await this.shell?.$item?.fetch?.('browser_clear_cookies', {});
            this._flash('Cookies сайтов очищены');
        }
        catch (e) {
            this._flash('Не удалось очистить cookies');
        }
    },
    async finishHandoff() {
        const h = this.handoffInfo;
        const sh = this.shell;
        if (!sh || this.handoffBusy)
            return;
        this.handoffBusy = true;
        try {
            let callId = h?.callId;
            if (!callId && sh.data?.waiting?.call)
                callId = sh.data.waiting.call;
            const text = String(this.handoffComment || '').trim() || 'Готово, управление возвращено — продолжай.';
            this.handoffComment = '';
            sh.browserHandoff = null;
            if (callId)
                await sh.reply(callId, { content: text });
        }
        finally {
            this.handoffBusy = false;
        }
    },
});
