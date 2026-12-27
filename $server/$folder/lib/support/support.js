/**
 * Клиентский модуль службы поддержки и встроенного Remote Desktop (ODA):
 *  - <work-support-panel>: создание обращения (скриншот с разметкой / видео до 60 сек / техданные) + переписка по тикетам;
 *  - <work-support-remote-bar>: плавающая плашка активного Remote Desktop с переключателем «Только просмотр / Управление WORK»,
 *    WebRTC + резервной передачей кадров, лазерной указкой и безопасным управлением интерфейсом WORK (включая iframe форм).
 */

const MAX_VIDEO_SEC = 60;
const REMOTE_POLL_MS = 650;

export function installSupportErrorCollector() {
    if (typeof window === 'undefined') return;
    const host = globalThis.WORK || window;
    if (host.__supportErrInstalled) return;
    host.__supportErrInstalled = true;
    host.__supportErrors = host.__supportErrors || [];
    const pushErr = (kind, msg) => {
        const list = host.__supportErrors;
        list.push({ time: new Date().toISOString(), kind, message: String(msg || '').slice(0, 300) });
        if (list.length > 15) list.shift();
    };
    window.addEventListener('error', (e) => pushErr('error', e?.message || e?.error?.message || 'Script error'));
    window.addEventListener('unhandledrejection', (e) => pushErr('rejection', e?.reason?.message || e?.reason || 'Unhandled rejection'));
}
installSupportErrorCollector();

function deepElementFromPoint(x, y) {
    let doc = document;
    let cx = x;
    let cy = y;
    for (let hop = 0; hop < 8; hop++) {
        let el = doc.elementFromPoint(cx, cy);
        if (!el) return null;
        while (el && el.shadowRoot) {
            const inner = el.shadowRoot.elementFromPoint(cx, cy);
            if (!inner || inner === el) break;
            el = inner;
        }
        if (el && el.tagName === 'IFRAME') {
            try {
                const subDoc = el.contentDocument;
                if (subDoc) {
                    const r = el.getBoundingClientRect();
                    cx = cx - r.left;
                    cy = cy - r.top;
                    doc = subDoc;
                    continue;
                }
            }
            catch {
                return el;
            }
        }
        return el;
    }
    return null;
}

function isSensitiveOrProtectedTarget(el) {
    if (!el) return true;
    let cur = el;
    for (let i = 0; i < 12 && cur; i++) {
        const tag = String(cur.tagName || '').toLowerCase();
        if (tag === 'work-support-remote-bar' || tag === 'work-support-panel')
            return true;
        if (tag === 'input' && String(cur.type || '').toLowerCase() === 'password')
            return true;
        if (cur.dataset?.secret !== undefined || cur.classList?.contains('secret'))
            return true;
        cur = cur.parentElement || cur.getRootNode?.()?.host || null;
    }
    try {
        const href = String(el.ownerDocument?.location?.href || '');
        if (href.includes('#secret') || href.includes('read_secret'))
            return true;
    }
    catch { /* ignore */ }
    return false;
}

function applyRemoteControlEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    const x = Math.max(0, Math.min(window.innerWidth - 1, Math.round((Number(ev.x) || 0) * window.innerWidth)));
    const y = Math.max(0, Math.min(window.innerHeight - 1, Math.round((Number(ev.y) || 0) * window.innerHeight)));
    const target = deepElementFromPoint(x, y);
    if (!target || isSensitiveOrProtectedTarget(target))
        return;

    const win = target.ownerDocument?.defaultView || window;
    if (ev.type === 'click' || ev.type === 'dblclick') {
        target.focus?.();
        const opts = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: win };
        target.dispatchEvent(new MouseEvent('mousedown', opts));
        target.dispatchEvent(new MouseEvent('mouseup', opts));
        target.dispatchEvent(new MouseEvent('click', opts));
        if (ev.type === 'dblclick')
            target.dispatchEvent(new MouseEvent('dblclick', opts));
    }
    else if (ev.type === 'scroll') {
        let sc = target;
        while (sc && sc !== sc.ownerDocument?.documentElement) {
            if (sc.scrollHeight > sc.clientHeight) {
                sc.scrollTop += Number(ev.deltaY) || 0;
                return;
            }
            sc = sc.parentElement || sc.getRootNode?.()?.host || null;
        }
        win.scrollBy(0, Number(ev.deltaY) || 0);
    }
    else if (ev.type === 'input' && typeof ev.text === 'string') {
        const active = target.ownerDocument?.activeElement || target;
        const el = (active && !isSensitiveOrProtectedTarget(active)) ? active : target;
        if ('value' in el && !el.readOnly && !el.disabled) {
            el.value = String(el.value || '') + ev.text;
            el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        }
    }
    else if (ev.type === 'keydown' && typeof ev.key === 'string') {
        const active = target.ownerDocument?.activeElement || target;
        const el = (active && !isSensitiveOrProtectedTarget(active)) ? active : target;
        if (ev.key === 'Backspace' && 'value' in el && !el.readOnly && !el.disabled) {
            el.value = String(el.value || '').slice(0, -1);
            el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            return;
        }
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ev.key, bubbles: true, cancelable: true, composed: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { key: ev.key, bubbles: true, cancelable: true, composed: true }));
    }
}

ODA({
    is: 'work-support-remote-bar',
    imports: 'oda//icon',
    template: /*html*/`
        <style>
            :host {
                position: fixed;
                inset: 0;
                pointer-events: none;
                z-index: 2147483000;
                font-family: system-ui, -apple-system, sans-serif;
            }
            .pill {
                position: fixed;
                top: max(10px, var(--safe-top, 0px));
                left: 50%;
                transform: translateX(-50%);
                pointer-events: auto;
                display: flex;
                align-items: center;
                justify-content: center;
                flex-wrap: wrap;
                row-gap: 6px;
                column-gap: 8px;
                max-width: calc(100vw - 16px - var(--safe-left, 0px) - var(--safe-right, 0px));
                box-sizing: border-box;
                padding: 7px 14px;
                border-radius: 20px;
                background: var(--content-color);
                color: var(--content-background);
                border: 1px solid color-mix(in oklch, var(--info-color) 45%, transparent);
                box-shadow: var(--elevation-3);
                font-size: 12.5px;
                text-align: center;
            }
            .pill-title {
                display: inline-flex;
                align-items: center;
                gap: 7px;
                min-width: 0;
            }
            .pill-actions {
                display: inline-flex;
                align-items: center;
                flex-wrap: wrap;
                justify-content: center;
                gap: 6px;
            }
            .dot {
                width: 9px;
                height: 9px;
                border-radius: 50%;
                background: var(--error-color);
                box-shadow: 0 0 8px var(--error-color);
                flex-shrink: 0;
            }
            .mode-btn {
                border: 1px solid color-mix(in oklch, var(--content-background) 22%, transparent);
                background: color-mix(in oklch, var(--content-background) 10%, transparent);
                color: var(--content-background);
                border-radius: 999px;
                padding: 4px 10px;
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
            }
            .mode-btn.control {
                background: var(--success-color);
                border-color: color-mix(in oklch, var(--success-color) 55%, var(--content-background));
            }
            .stop-btn {
                border: none;
                background: var(--error-color);
                color: var(--content-background);
                border-radius: 999px;
                padding: 4px 11px;
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
            }
            .cursor {
                position: fixed;
                pointer-events: none;
                transform: translate(-4px, -4px);
                display: flex;
                align-items: center;
                gap: 4px;
                transition: left 60ms linear, top 60ms linear;
            }
            .cursor-dot {
                width: 14px;
                height: 14px;
                border-radius: 50%;
                background: color-mix(in oklch, var(--error-color) 90%, transparent);
                border: 2px solid var(--content-background);
                box-shadow: 0 0 10px color-mix(in oklch, var(--error-color) 85%, transparent);
            }
            .cursor-tag {
                padding: 2px 7px;
                border-radius: 6px;
                background: var(--error-color);
                color: var(--content-background);
                font-size: 11px;
                font-weight: 600;
                box-shadow: 0 2px 8px var(--shadow-color);
            }
        </style>
        <div class="pill">
            <span class="pill-title">
                <span class="dot"></span>
                <span>Поддержка видит экран · <b>{{ticketId}}</b></span>
            </span>
            <span class="pill-actions">
                <button type="button" class="mode-btn" ~class="{ control: mode === 'control' }" @tap="toggleMode()">
                    {{mode === 'control' ? 'Управление WORK (вкл)' : 'Только просмотр'}}
                </button>
                <button type="button" class="stop-btn" @tap="stopSession()">Прервать</button>
            </span>
        </div>
        <div class="cursor" ~if="cursorVisible" :style="'left:' + cursorX + 'px;top:' + cursorY + 'px'">
            <div class="cursor-dot"></div>
            <div class="cursor-tag">{{engineerName || 'Поддержка'}}</div>
        </div>
    `,
    ticketId: '',
    mode: 'view',
    engineerName: 'Поддержка',
    cursorVisible: false,
    cursorX: 0,
    cursorY: 0,
    _stream: null,
    _pc: null,
    _pollTimer: null,
    _frameTimer: null,
    _lastOfferSeq: 0,
    _iceConnected: false,
    async start(ticketId, { mode = 'view', engineerName = 'Поддержка' } = {}) {
        this.ticketId = ticketId;
        this.mode = mode === 'control' ? 'control' : 'view';
        this.engineerName = engineerName || 'Поддержка';
        try {
            this._stream = await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: 12 },
                preferCurrentTab: true,
                audio: false,
            });
        }
        catch (err) {
            throw new Error('Не удалось получить доступ к экрану: ' + (err?.message || err));
        }
        const track = this._stream.getVideoTracks()[0];
        track?.addEventListener('ended', () => this.stopSession(true));

        await WORK.fetch('/', 'support_remote', {}, JSON.stringify({
            ticketId: this.ticketId,
            action: 'start',
            mode: this.mode,
        }));

        let iceServers = null;
        try {
            const ctxPath = String(this.$item?.short || this.$item?.path || '/').trim() || '/';
            const iceRes = await WORK.fetch(ctxPath, 'call_ice_servers');
            if (Array.isArray(iceRes?.iceServers) && iceRes.iceServers.length)
                iceServers = iceRes.iceServers;
        }
        catch { /* используем резервный STUN */ }

        this._setupPeer(iceServers);
        this._startPolling();
        this._startFallbackFrames();
    },
    _setupPeer(iceServers = null) {
        try {
            const pc = new RTCPeerConnection({
                iceServers: (Array.isArray(iceServers) && iceServers.length)
                    ? iceServers
                    : [{ urls: 'stun:stun.l.google.com:19302' }],
            });
            this._pc = pc;
            for (const t of this._stream.getTracks())
                pc.addTrack(t, this._stream);
            pc.oniceconnectionstatechange = () => {
                this._iceConnected = pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
            };
            pc.onicecandidate = (e) => {
                if (e.candidate && this.ticketId) {
                    WORK.fetch('/', 'support_remote', {}, JSON.stringify({
                        ticketId: this.ticketId,
                        action: 'ice',
                        candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate,
                    })).catch(() => {});
                }
            };
        }
        catch { /* fallback frames will handle it */ }
    },
    _startPolling() {
        if (this._pollTimer) clearInterval(this._pollTimer);
        this._pollTimer = setInterval(async () => {
            if (!this.ticketId) return;
            try {
                const res = await WORK.fetch('/', 'support_remote', {}, JSON.stringify({
                    ticketId: this.ticketId,
                    action: 'poll',
                }));
                const r = res?.remote;
                if (!r) return;
                if (r.state === 'ended') {
                    this.stopSession(false);
                    return;
                }
                if (r.offer && r.offer.seq !== this._lastOfferSeq && this._pc) {
                    this._lastOfferSeq = r.offer.seq;
                    try {
                        await this._pc.setRemoteDescription(new RTCSessionDescription({ type: r.offer.type, sdp: r.offer.sdp }));
                        const ans = await this._pc.createAnswer();
                        await this._pc.setLocalDescription(ans);
                        await WORK.fetch('/', 'support_remote', {}, JSON.stringify({
                            ticketId: this.ticketId,
                            action: 'answer',
                            answer: { type: ans.type, sdp: ans.sdp },
                        }));
                    }
                    catch { /* ignore */ }
                }
                if (Array.isArray(r.ice) && this._pc) {
                    for (const c of r.ice) {
                        try { await this._pc.addIceCandidate(new RTCIceCandidate(c)); } catch { /* ignore */ }
                    }
                }
                if (Array.isArray(r.controlEvents)) {
                    for (const ev of r.controlEvents) {
                        if (ev.type === 'pointer') {
                            this.cursorVisible = true;
                            this.cursorX = Math.round((Number(ev.x) || 0) * window.innerWidth);
                            this.cursorY = Math.round((Number(ev.y) || 0) * window.innerHeight);
                        }
                        else if (this.mode === 'control') {
                            applyRemoteControlEvent(ev);
                        }
                    }
                }
            }
            catch { /* ignore */ }
        }, REMOTE_POLL_MS);
    },
    _startFallbackFrames() {
        if (this._frameTimer) clearInterval(this._frameTimer);
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = this._stream;
        video.play().catch(() => {});
        const canvas = document.createElement('canvas');
        this._frameTimer = setInterval(async () => {
            if (this._iceConnected || !this._stream || !video.videoWidth) return;
            const scale = Math.min(1, 1280 / video.videoWidth);
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
            WORK.fetch('/', 'support_remote', {}, JSON.stringify({
                ticketId: this.ticketId,
                action: 'frame',
                dataUrl,
                width: canvas.width,
                height: canvas.height,
            })).catch(() => {});
        }, 1000);
    },
    async toggleMode() {
        this.mode = this.mode === 'control' ? 'view' : 'control';
        if (this.ticketId) {
            await WORK.fetch('/', 'support_remote', {}, JSON.stringify({
                ticketId: this.ticketId,
                action: 'mode',
                mode: this.mode,
            })).catch(() => {});
        }
    },
    async stopSession(notifyServer = true) {
        const tid = this.ticketId;
        this.ticketId = '';
        if (this._pollTimer) clearInterval(this._pollTimer);
        if (this._frameTimer) clearInterval(this._frameTimer);
        this._pollTimer = null;
        this._frameTimer = null;
        try { this._pc?.close(); } catch { /* ignore */ }
        this._pc = null;
        try { this._stream?.getTracks?.().forEach(t => t.stop()); } catch { /* ignore */ }
        this._stream = null;
        if (notifyServer && tid) {
            await WORK.fetch('/', 'support_remote', {}, JSON.stringify({
                ticketId: tid,
                action: 'end',
            })).catch(() => {});
        }
        this.dispatchEvent(new CustomEvent('remote-ended', { bubbles: true, composed: true }));
        this.remove();
    },
    detached() {
        if (this._pollTimer) clearInterval(this._pollTimer);
        if (this._frameTimer) clearInterval(this._frameTimer);
        try { this._pc?.close(); } catch { /* ignore */ }
        try { this._stream?.getTracks?.().forEach(t => t.stop()); } catch { /* ignore */ }
    },
});

ODA({
    is: 'work-support-panel',
    imports: 'oda//icon, oda//button',
    template: /*html*/`
        <style>
            :host {
                position: fixed;
                inset: 0;
                z-index: 2147482000;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: max(12px, var(--safe-top, 0px)) max(12px, var(--safe-right, 0px)) max(12px, var(--safe-bottom, 0px)) max(12px, var(--safe-left, 0px));
                box-sizing: border-box;
                background: color-mix(in oklch, var(--content-color) 45%, transparent);
                backdrop-filter: blur(3px);
                font-family: system-ui, -apple-system, sans-serif;
                color: var(--content-color);
            }
            :host([minimized]) {
                background: transparent;
                backdrop-filter: none;
                pointer-events: none;
                align-items: flex-end;
                justify-content: flex-end;
                padding: max(12px, var(--safe-top, 0px)) max(16px, var(--safe-right, 0px)) max(16px, var(--safe-bottom, 0px)) max(12px, var(--safe-left, 0px));
            }
            .dialog-backdrop {
                position: absolute;
                inset: 0;
                z-index: 0;
            }
            .rec-bar {
                position: relative;
                z-index: 2;
                pointer-events: auto;
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                justify-content: center;
                gap: 10px;
                max-width: 100%;
                box-sizing: border-box;
                padding: 10px 16px;
                border-radius: 20px;
                background: var(--content-color);
                color: var(--content-background);
                box-shadow: var(--elevation-3);
                font-size: 13px;
            }
            .rec-dot {
                width: 10px;
                height: 10px;
                border-radius: 50%;
                background: var(--error-color);
                animation: pulse 1s infinite;
                flex-shrink: 0;
            }
            @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
            .card {
                @apply --dialog-card;
                position: relative;
                z-index: 1;
                width: min(820px, 100%);
                max-width: 100%;
                max-height: 100%;
                border-radius: 14px;
            }
            .card.tab-list {
                height: min(640px, 100%);
            }
            .head {
                @apply --dialog-head;
                padding: 10px 14px;
                background: var(--subtle-background);
                border-bottom: 1px solid var(--subtle-border);
            }
            .head-brand {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                flex: 0 1 auto;
            }
            .head-title {
                font-weight: 700;
                font-size: 15px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .tabs {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                min-width: 0;
            }
            .tab-btn {
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: inherit;
                border-radius: 8px;
                padding: 6px 12px;
                font: inherit;
                font-size: 12.5px;
                font-weight: 600;
                cursor: pointer;
                min-height: 32px;
                box-sizing: border-box;
            }
            .tab-btn.active {
                background: var(--accent-color);
                color: var(--accent-back);
                border-color: var(--accent-color);
            }
            .close-x {
                margin-left: auto;
                border: none;
                background: transparent;
                color: var(--muted-color);
                font-size: 20px;
                line-height: 1;
                cursor: pointer;
                min-width: 34px;
                min-height: 34px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                border-radius: 8px;
                flex-shrink: 0;
            }
            .close-x:hover {
                background: var(--subtle-background);
                color: var(--content-color);
            }
            .body {
                @apply --dialog-body;
                padding: 14px 16px;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .body.list-body {
                overflow: hidden;
            }
            .footer {
                @apply --dialog-footer;
                padding: 10px 16px;
                background: var(--subtle-background);
                border-top: 1px solid var(--subtle-border);
            }
            .capture-row {
                display: flex;
                gap: 8px;
                flex-wrap: wrap;
                align-items: center;
                min-width: 0;
            }
            .btn {
                border: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                color: inherit;
                border-radius: 8px;
                padding: 7px 12px;
                min-height: 34px;
                box-sizing: border-box;
                font: inherit;
                font-size: 13px;
                font-weight: 600;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                max-width: 100%;
            }
            .btn:hover { filter: brightness(0.96); }
            .btn.primary {
                background: var(--accent-color);
                border-color: var(--accent-color);
                color: var(--accent-back);
            }
            .btn.ok {
                background: var(--success-color);
                border-color: var(--success-color);
                color: var(--content-background);
            }
            .btn.danger {
                background: var(--error-color);
                border-color: var(--error-color);
                color: var(--content-background);
            }
            textarea, input[type="text"] {
                width: 100%;
                max-width: 100%;
                box-sizing: border-box;
                padding: 9px 12px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: inherit;
                font: inherit;
                font-size: 13px;
                resize: vertical;
            }
            .preview-box {
                border: 1px solid var(--subtle-border);
                border-radius: 10px;
                padding: 10px;
                background: var(--subtle-background);
                display: flex;
                flex-direction: column;
                gap: 8px;
                min-width: 0;
            }
            .shot-canvas {
                max-width: 100%;
                max-height: min(260px, 34dvh);
                width: auto;
                height: auto;
                border-radius: 6px;
                border: 1px solid var(--subtle-border);
                cursor: crosshair;
                align-self: center;
                background: var(--content-color);
            }
            .shot-editor-overlay {
                position: fixed;
                inset: 0;
                z-index: 2147483100;
                background: #090d16;
                color: #f8fafc;
                display: flex;
                flex-direction: column;
                padding: max(8px, var(--safe-top, 0px)) max(10px, var(--safe-right, 0px)) max(8px, var(--safe-bottom, 0px)) max(10px, var(--safe-left, 0px));
                box-sizing: border-box;
                gap: 8px;
            }
            .shot-ed-bar {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px;
                padding: 6px 10px;
                background: #111827;
                border: 1px solid rgba(148, 163, 184, 0.22);
                border-radius: 10px;
                flex-shrink: 0;
            }
            .shot-ed-sep {
                width: 1px;
                height: 22px;
                background: rgba(148, 163, 184, 0.25);
                margin: 0 2px;
            }
            .ed-btn {
                border: 1px solid rgba(148, 163, 184, 0.3);
                background: rgba(255, 255, 255, 0.08);
                color: #f1f5f9;
                border-radius: 7px;
                padding: 5px 10px;
                min-height: 30px;
                font: inherit;
                font-size: 12.5px;
                font-weight: 600;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                gap: 4px;
            }
            .ed-btn:hover { background: rgba(255, 255, 255, 0.16); }
            .ed-btn.active {
                background: var(--accent-color);
                border-color: color-mix(in oklch, var(--accent-color) 55%, var(--content-background));
                color: var(--accent-back);
            }
            .ed-btn.ok {
                background: var(--success-color);
                border-color: color-mix(in oklch, var(--success-color) 55%, var(--content-background));
                color: var(--content-background);
            }
            .ed-btn.warn {
                background: var(--warning-color);
                border-color: color-mix(in oklch, var(--warning-color) 55%, var(--content-background));
                color: var(--content-background);
            }
            .ed-color {
                width: 22px;
                height: 22px;
                border-radius: 999px;
                border: 2px solid rgba(255, 255, 255, 0.35);
                cursor: pointer;
                padding: 0;
                box-sizing: border-box;
                flex-shrink: 0;
            }
            .ed-color.active {
                border-color: #fff;
                box-shadow: 0 0 0 2px var(--accent-color);
                transform: scale(1.12);
            }
            .shot-ed-stage {
                flex: 1 1 auto;
                min-height: 0;
                position: relative;
                overflow: hidden;
                border-radius: 10px;
                border: 1px solid rgba(148, 163, 184, 0.2);
                background: repeating-conic-gradient(#111827 0% 25%, #0b1120 0% 50%) 50% / 20px 20px;
                display: flex;
                align-items: center;
                justify-content: center;
                user-select: none;
                touch-action: none;
            }
            .shot-ed-canvas {
                display: block;
                max-width: none;
                max-height: none;
                box-shadow: 0 12px 40px rgba(0, 0, 0, 0.65);
                transform-origin: 0 0;
            }
            .shot-ed-hint {
                font-size: 12px;
                color: #94a3b8;
                text-align: center;
                flex-shrink: 0;
            }
            .tickets-split {
                display: flex;
                flex: 1 1 auto;
                min-height: 0;
                min-width: 0;
                gap: 12px;
            }
            .t-list {
                width: 255px;
                flex-shrink: 0;
                border: 1px solid var(--subtle-border);
                border-radius: 10px;
                overflow-y: auto;
                min-height: 0;
                display: flex;
                flex-direction: column;
            }
            .t-item {
                padding: 10px 12px;
                border-bottom: 1px solid var(--subtle-border);
                cursor: pointer;
                display: flex;
                flex-direction: column;
                gap: 4px;
                min-width: 0;
            }
            .t-item:hover { background: var(--subtle-background); }
            .t-item.active {
                background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
                border-left: 3px solid var(--accent-color);
            }
            .t-thread {
                flex: 1 1 auto;
                min-width: 0;
                min-height: 0;
                border: 1px solid var(--subtle-border);
                border-radius: 10px;
                padding: 12px;
                display: flex;
                flex-direction: column;
                gap: 10px;
            }
            .t-back {
                display: none;
            }
            .msgs {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                gap: 8px;
                overscroll-behavior: contain;
            }
            .msg {
                padding: 8px 11px;
                border-radius: 10px;
                background: var(--subtle-background);
                font-size: 13px;
                max-width: 92%;
                word-break: break-word;
            }
            .msg.support {
                align-self: flex-start;
                background: color-mix(in srgb, var(--info-color) 11%, var(--content-background));
                border: 1px solid color-mix(in srgb, var(--info-color) 25%, transparent);
            }
            .msg.client {
                align-self: flex-end;
                background: color-mix(in srgb, var(--accent-color) 10%, var(--content-background));
            }
            .reply-bar {
                display: flex;
                gap: 8px;
                align-items: center;
                flex-shrink: 0;
                min-width: 0;
            }
            .reply-bar input {
                flex: 1 1 auto;
                min-width: 0;
            }
            .tag {
                display: inline-flex;
                align-items: center;
                padding: 2px 7px;
                border-radius: 999px;
                font-size: 11px;
                font-weight: 600;
                background: var(--subtle-background);
            }
            .tag.ok { background: var(--success-soft); color: var(--success-color); }
            .tag.warn { background: var(--warning-soft); color: var(--warning-color); }
            .tag.info { background: var(--info-soft); color: var(--info-color); }
            .remote-banner {
                padding: 10px 12px;
                border-radius: 10px;
                border: 1px solid var(--info-color);
                background: color-mix(in srgb, var(--info-color) 10%, var(--content-background));
                display: flex;
                flex-direction: column;
                gap: 8px;
                font-size: 13px;
                flex-shrink: 0;
            }
            .err { color: var(--error-color); font-size: 12.5px; }
            .muted { color: var(--muted-color); font-size: 12px; }
            @media (max-width: 680px) {
                .tickets-split {
                    flex-direction: column;
                }
                .t-list {
                    width: 100%;
                    flex: 1 1 auto;
                }
                .tickets-split.mobile-thread .t-list {
                    display: none;
                }
                .tickets-split:not(.mobile-thread) .t-thread {
                    display: none;
                }
                .t-back {
                    display: inline-flex;
                }
            }
            @media (max-width: 640px) {
                :host(:not([minimized])) {
                    padding: 0;
                }
                .card {
                    width: 100%;
                    height: 100%;
                    max-width: 100%;
                    max-height: 100%;
                    border-radius: 0;
                    border: none;
                }
                .head {
                    padding: max(10px, var(--safe-top, 0px)) max(12px, var(--safe-right, 0px)) 10px max(12px, var(--safe-left, 0px));
                }
                .tabs {
                    order: 3;
                    width: 100%;
                }
                .tabs .tab-btn {
                    flex: 1 1 auto;
                    text-align: center;
                }
                .body {
                    padding: 12px max(12px, var(--safe-right, 0px)) 12px max(12px, var(--safe-left, 0px));
                }
                .footer {
                    padding: 10px max(12px, var(--safe-right, 0px)) max(10px, var(--safe-bottom, 0px)) max(12px, var(--safe-left, 0px));
                }
                .footer .btn {
                    flex: 1 1 auto;
                }
            }
        </style>

        <div ~if="!minimized" class="dialog-backdrop" @tap.stop="onBackdropTap($event)"></div>

        <div ~if="recording" class="rec-bar">
            <span class="rec-dot"></span>
            <span>Запись экрана: {{recordSecLabel}} / 01:00</span>
            <button type="button" class="btn danger" style="padding:4px 10px;font-size:12px" @tap="stopVideoCapture()">⏹ Остановить</button>
        </div>

        <div ~if="!minimized" class="card" ~class="{ 'tab-list': activeTab === 'list' && tickets.length > 0 }">
            <div class="head">
                <div class="head-brand">
                    <oda-icon icon="icons:bug-report" icon-size="20" style="flex-shrink:0"></oda-icon>
                    <span class="head-title">Сообщить о проблеме</span>
                </div>
                <div class="tabs" ~if="!composerOnly">
                    <button type="button" class="tab-btn" ~class="{ active: activeTab === 'new' }" @tap="activeTab = 'new'">Новое обращение</button>
                    <button type="button" class="tab-btn" ~class="{ active: activeTab === 'list' }" @tap="openListTab()">
                        Обращения ({{tickets.length}})<span ~if="unreadTotal > 0"> · +{{unreadTotal}}</span>
                    </button>
                </div>
                <button type="button" class="close-x" title="Закрыть" @tap="requestClose()">×</button>
            </div>

            <!-- Вкладка: Новое обращение -->
            <div class="body" ~if="activeTab === 'new'">
                <div class="capture-row">
                    <button type="button" class="btn" @tap="captureScreenshot()">📸 Скриншот экрана</button>
                    <button type="button" class="btn" @tap="startVideoCapture()">🎥 Записать видео (до 60 с)</button>
                    <label class="btn" style="cursor:pointer">
                        📎 Прикрепить файл
                        <input type="file" accept="image/*,video/*" style="display:none" @change="onFilePicked($event)">
                    </label>
                    <span class="muted">Скриншот и видео снимаются прямо с рабочего экрана WORK</span>
                </div>

                <!-- Редактор разметки скриншота -->
                <div class="preview-box" ~if="hasScreenshot">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                        <span class="muted">Скриншот (нажмите на него или кнопку для масштаба, обрезки и стрелок):</span>
                        <div style="display:flex;gap:6px;flex-wrap:wrap">
                            <button type="button" class="btn primary" style="padding:4px 10px;font-size:12px" @tap="openShotEditor()">✏️ Редактор (масштаб · обрезка · стрелки)</button>
                            <button type="button" class="btn" style="padding:4px 9px;font-size:12px" @tap="undoScreenshotStep()" ~if="shotCanUndo">↩ Отменить</button>
                            <button type="button" class="btn" style="padding:4px 9px;font-size:12px" @tap="clearScreenshotMarkup()">Сбросить пометки</button>
                            <button type="button" class="btn" style="padding:4px 9px;font-size:12px;color:var(--error-color)" @tap="removeScreenshot()">Удалить скриншот</button>
                        </div>
                    </div>
                    <canvas id="shotCanvas" class="shot-canvas"
                        @mousedown="onShotDrawStart($event)"
                        @mousemove="onShotDrawMove($event)"
                        @mouseup="onShotDrawEnd()"
                        @mouseleave="onShotDrawEnd()"
                        @dblclick="openShotEditor()"></canvas>
                </div>

                <!-- Предпросмотр видео -->
                <div class="preview-box" ~if="videoDataUrl">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                        <span class="muted">Записанное видео ({{videoName}})</span>
                        <button type="button" class="btn" style="padding:4px 9px;font-size:12px;color:var(--error-color)" @tap="removeVideo()">Удалить видео</button>
                    </div>
                    <video controls :src="videoDataUrl" style="max-width:100%;max-height:min(240px,32dvh);border-radius:6px;background:#000"></video>
                </div>

                <div>
                    <textarea rows="4" placeholder="Опишите проблему: что делали, что ожидали и что пошло не так…" ::value="problemText"></textarea>
                </div>

                <label style="display:flex;align-items:flex-start;gap:8px;font-size:12.5px;cursor:pointer;user-select:none">
                    <input type="checkbox" style="margin-top:2px;flex-shrink:0" ::checked="includeTech">
                    <span>Приложить технические данные (версия WORK, путь текущей формы и ошибки)</span>
                </label>

                <div ~if="error" class="err">{{error}}</div>
            </div>

            <div class="footer" ~if="activeTab === 'new'">
                <button type="button" class="btn" @tap="requestClose()">Отмена</button>
                <button type="button" class="btn primary" :disabled="sending" @tap="submitTicket()">
                    {{sending ? 'Отправка…' : 'Отправить в поддержку'}}
                </button>
            </div>

            <!-- Вкладка: Список обращений и переписка -->
            <div class="body list-body" ~if="activeTab === 'list'">
                <div ~if="error" class="err">{{error}}</div>
                <div ~if="!tickets.length && !loading" class="muted" style="padding:24px;text-align:center">
                    Обращений пока нет. Нажмите «Новое обращение», чтобы написать в службу поддержки.
                </div>
                <div class="tickets-split" ~class="{ 'mobile-thread': mobileTicketOpen }" ~if="tickets.length">
                    <div class="t-list">
                        <div class="t-item" ~for="tickets" ~class="{ active: selectedTicketId === $for.item.ticketId }" @tap="selectTicket($for.item.ticketId, true)">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0">
                                <b style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{$for.item.ticketId}}</b>
                                <span class="tag" ~class="$for.item.status === 'answered' ? 'ok' : ($for.item.status === 'in_progress' ? 'info' : 'warn')">
                                    {{statusLabel($for.item.status)}}
                                </span>
                            </div>
                            <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                                {{($for.item.messages?.[0]?.text) || 'Без описания'}}
                            </div>
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                                <span class="muted">{{formatTime($for.item.createdAt)}}</span>
                                <span ~if="$for.item.unreadCount > 0" class="tag ok">+{{$for.item.unreadCount}}</span>
                                <span ~if="$for.item.remote?.state === 'requested'" class="tag info">🖥 Запрос экрана</span>
                            </div>
                        </div>
                    </div>

                    <div class="t-thread" ~if="selectedTicket">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--subtle-border);padding-bottom:8px;flex-shrink:0">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">
                                <button type="button" class="btn t-back" style="padding:4px 8px;font-size:12px" @tap="mobileTicketOpen = false">← Список</button>
                                <b>{{selectedTicket.ticketId}}</b>
                                <span class="tag" ~class="selectedTicket.status === 'answered' ? 'ok' : (selectedTicket.status === 'in_progress' ? 'info' : 'warn')">{{statusLabel(selectedTicket.status)}}</span>
                                <span class="tag">{{selectedTicket.tierName || 'Поддержка'}}</span>
                                <span ~if="selectedTicket.aiSummary?.category" class="tag info">🤖 {{selectedTicket.aiSummary.category}}</span>
                                <span ~if="selectedTicket.assignedSupportName" class="muted">Инженер: {{selectedTicket.assignedSupportName}}</span>
                            </div>
                            <button ~if="selectedTicket.status !== 'closed'" type="button" class="btn" style="padding:4px 9px;font-size:12px" @tap="startRemoteDesktop(selectedTicket.ticketId, 'view')">
                                🖥 Поделиться экраном
                            </button>
                        </div>

                        <!-- Запрос оператора на удалённый экран -->
                        <div class="remote-banner" ~if="selectedTicket.remote?.state === 'requested'">
                            <div><b>{{selectedTicket.remote?.requestedBy?.engineerName || 'Инженер поддержки'}}</b> запрашивает доступ к вашему экрану WORK.</div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap">
                                <button type="button" class="btn ok" style="padding:5px 10px;font-size:12px" @tap="startRemoteDesktop(selectedTicket.ticketId, 'view')">Поделиться (Только просмотр)</button>
                                <button type="button" class="btn primary" style="padding:5px 10px;font-size:12px" @tap="startRemoteDesktop(selectedTicket.ticketId, 'control')">Поделиться с управлением</button>
                                <button type="button" class="btn" style="padding:5px 10px;font-size:12px" @tap="rejectRemoteDesktop(selectedTicket.ticketId)">Отклонить</button>
                            </div>
                        </div>

                        <div class="msgs">
                            <div class="msg" ~for="selectedTicket.messages" ~class="$for.item.from === 'support' ? 'support' : 'client'">
                                <div class="muted" style="margin-bottom:2px"><b>{{$for.item.author}}</b> · {{formatTime($for.item.time)}}</div>
                                <div style="white-space:pre-wrap">{{$for.item.text}}</div>
                                <div ~if="$for.item.attachments?.length" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
                                    <div ~for="$for.item.attachments">
                                        <img ~if="$for.$for.item.kind !== 'video'" :src="mediaUrl($for.$for.item)" style="max-width:min(220px,100%);max-height:140px;border-radius:6px;border:1px solid var(--subtle-border);cursor:pointer" @tap="loadMediaInto($event, selectedTicket.ticketId, $for.$for.item)">
                                        <video ~if="$for.$for.item.kind === 'video'" controls preload="metadata" :src="mediaUrl($for.$for.item)" style="max-width:min(260px,100%);max-height:160px;border-radius:6px;background:#000"></video>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div ~if="selectedTicket.status !== 'closed'" class="reply-bar">
                            <input type="text" placeholder="Написать сообщение инженеру…" ::value="replyText" @keydown.enter="sendReply()">
                            <button type="button" class="btn primary" style="flex-shrink:0" :disabled="sending" @tap="sendReply()">Отправить</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- Полноэкранный редактор скриншота: масштаб, панорамирование, обрезка, разноцветные стрелки -->
        <div ~if="shotEditorOpen" class="shot-editor-overlay" @keydown="onEditorKeyDown($event)">
            <div class="shot-ed-bar">
                <button type="button" class="ed-btn" ~class="{ active: shotTool === 'arrow' }" @tap="setShotTool('arrow')" title="Стрелка">↗ Стрелка</button>
                <button type="button" class="ed-btn" ~class="{ active: shotTool === 'rect' }" @tap="setShotTool('rect')" title="Рамка">▭ Рамка</button>
                <button type="button" class="ed-btn" ~class="{ active: shotTool === 'pen' }" @tap="setShotTool('pen')" title="Кисть">✎ Кисть</button>
                <button type="button" class="ed-btn" ~class="{ active: shotTool === 'crop' }" @tap="setShotTool('crop')" title="Выделить область для обрезки">✂ Обрезка</button>
                <button type="button" class="ed-btn" ~class="{ active: shotTool === 'pan' }" @tap="setShotTool('pan')" title="Перемещение области (или зажмите Пробел)">✋ Рука</button>
                <span class="shot-ed-sep"></span>
                <button ~for="shotColors" type="button" class="ed-color" ~class="{ active: shotColor === $for.item }" :style="'background:' + $for.item" @tap="shotColor = $for.item" :title="'Цвет ' + $for.item"></button>
                <span class="shot-ed-sep"></span>
                <button type="button" class="ed-btn" @tap="zoomEditor(-0.25)" title="Уменьшить">−</button>
                <span style="font-size:12px;min-width:44px;text-align:center;font-weight:700">{{shotZoomPct}}%</span>
                <button type="button" class="ed-btn" @tap="zoomEditor(0.25)" title="Увеличить">+</button>
                <button type="button" class="ed-btn" @tap="setEditorZoom(1)">100%</button>
                <button type="button" class="ed-btn" @tap="fitEditorToStage()">Вписать</button>
                <span class="shot-ed-sep"></span>
                <button type="button" class="ed-btn warn" ~if="shotCropRect" @tap="applyShotCrop()">✓ Применить обрезку</button>
                <button type="button" class="ed-btn" ~if="shotCropRect" @tap="cancelShotCrop()">Отменить рамку</button>
                <button type="button" class="ed-btn" @tap="undoScreenshotStep()" :disabled="!shotCanUndo">↩ Отменить</button>
                <button type="button" class="ed-btn" @tap="clearScreenshotMarkup()">Сбросить пометки</button>
                <button type="button" class="ed-btn" @tap="restoreOriginalScreenshot()" ~if="shotWasCropped">↺ Оригинал</button>
                <button type="button" class="ed-btn ok" style="margin-left:auto" @tap="closeShotEditor()">Готово</button>
            </div>
            <div id="shotStage" class="shot-ed-stage"
                @wheel.prevent="onEditorWheel($event)"
                @mousedown="onEditorPointerDown($event)"
                @mousemove="onEditorPointerMove($event)"
                @mouseup="onEditorPointerUp()"
                @mouseleave="onEditorPointerUp()">
                <canvas id="shotEditorCanvas" class="shot-ed-canvas" :style="shotCanvasTransformStyle"></canvas>
            </div>
            <div class="shot-ed-hint">
                Колесо мыши — масштаб · Правая/средняя кнопка или «Рука» — перемещение · Стрелки/рамки рисуются поверх изображения · Обрезка выделяет нужный фрагмент
            </div>
        </div>

        <!-- Лайтбокс просмотра вложений -->
        <div ~if="previewImageUrl" class="shot-editor-overlay" style="background:rgba(2,6,23,0.9);align-items:center;justify-content:center;padding:24px" @tap="previewImageUrl = ''">
            <img :src="previewImageUrl" style="max-width:96vw;max-height:90vh;border-radius:10px;box-shadow:0 20px 60px rgba(0,0,0,0.6)">
        </div>
    `,
    activeTab: 'new',
    previewImageUrl: '',
    problemText: '',
    includeTech: true,
    hasScreenshot: false,
    shotEditorOpen: false,
    shotTool: 'arrow',
    shotColor: '#ef4444',
    shotColors: ['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#ffffff', '#0f172a'],
    shotZoom: 1,
    shotPanX: 0,
    shotPanY: 0,
    shotCropRect: null,
    shotCanUndo: false,
    shotWasCropped: false,
    _origShotCanvas: null,
    _rawShotCanvas: null,
    _shotHistory: null,
    _shotAnnotations: null,
    _activeDraftShape: null,
    _drawing: false,
    _panning: false,
    _panStart: null,
    _lastPt: null,
    videoDataUrl: '',
    videoMime: '',
    videoName: '',
    _videoKeyframes: null,
    recording: false,
    recordSec: 0,
    _recTimer: null,
    _mediaRecorder: null,
    _recStream: null,
    minimized: {
        $def: false,
        $attr: true,
    },
    sending: false,
    loading: false,
    error: '',
    tickets: [],
    unreadTotal: 0,
    selectedTicketId: '',
    mobileTicketOpen: false,
    replyText: '',
    _mediaCache: {},
    _pollTimer: null,
    get shotZoomPct() {
        return Math.round((Number(this.shotZoom) || 1) * 100);
    },
    get shotCanvasTransformStyle() {
        const z = Number(this.shotZoom) || 1;
        const x = Number(this.shotPanX) || 0;
        const y = Number(this.shotPanY) || 0;
        const cur = this.shotTool === 'pan' ? 'grab' : 'crosshair';
        return `position:absolute;left:0;top:0;transform:translate(${x}px,${y}px) scale(${z});cursor:${cur};`;
    },
    get recordSecLabel() {
        const s = Math.max(0, Number(this.recordSec) || 0);
        return `00:${String(s).padStart(2, '0')}`;
    },
    get selectedTicket() {
        return (this.tickets || []).find(t => t.ticketId === this.selectedTicketId) || this.tickets?.[0] || null;
    },
    composerOnly: false,
    attached() {
        if (!this.composerOnly) {
            this.refreshTickets();
            this._pollTimer = setInterval(() => {
                if (this.activeTab === 'list')
                    this.refreshTickets();
            }, 8000);
        }
        const doc = this.ownerDocument || document;
        if (doc?.addEventListener && !this._onDocKeyDown) {
            this._onDocKeyDown = (e) => this.onDocumentKeyDown(e);
            doc.addEventListener('keydown', this._onDocKeyDown);
        }
    },
    detached() {
        if (this._pollTimer) clearInterval(this._pollTimer);
        if (this._recTimer) clearInterval(this._recTimer);
        const doc = this.ownerDocument || document;
        if (this._onDocKeyDown) {
            doc?.removeEventListener?.('keydown', this._onDocKeyDown);
            this._onDocKeyDown = null;
        }
        try { this._recStream?.getTracks?.().forEach(t => t.stop()); } catch { /* ignore */ }
    },
    statusLabel(st) {
        return { queued: 'Ожидает отправки', open: 'Принято', in_progress: 'В работе', answered: 'Готово', closed: 'Закрыт' }[st] || st || 'Принято';
    },
    formatTime(ms) {
        if (!ms) return '';
        try { return new Date(ms).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }); }
        catch { return ''; }
    },
    get hasReportDraft() {
        return Boolean(String(this.problemText || '').trim() || this.hasScreenshot || this.videoDataUrl);
    },
    onBackdropTap(e) {
        e?.stopPropagation?.();
        this.requestClose();
    },
    onDocumentKeyDown(e) {
        if (!e || e.key !== 'Escape' || e.defaultPrevented)
            return;
        if (this.shotEditorOpen) {
            e.preventDefault?.();
            this.closeShotEditor();
            return;
        }
        if (this.previewImageUrl) {
            e.preventDefault?.();
            this.previewImageUrl = '';
            return;
        }
        if (this.recording || this.minimized)
            return;
        e.preventDefault?.();
        this.requestClose();
    },
    async requestClose() {
        if (this._closing || this.recording)
            return;
        if (this.hasReportDraft) {
            this._closing = true;
            let ok = false;
            try {
                const confirm = globalThis.WORK?.showConfirm || globalThis.ODA?.showConfirm;
                if (typeof confirm === 'function') {
                    ok = await confirm('Закрыть без отправки? Введённые текст и вложения будут потеряны.', {
                        TITLE: { label: 'Сообщить о проблеме' },
                        OK: { label: 'Закрыть', icon: 'icons:check' },
                        CANCEL: { label: 'Остаться', icon: 'icons:close' },
                    });
                }
            }
            catch { ok = false; }
            finally { this._closing = false; }
            if (!ok)
                return;
        }
        this.closePanel();
    },
    closePanel() {
        this.dispatchEvent(new CustomEvent('support-closed', { detail: { unreadTotal: this.unreadTotal }, bubbles: true, composed: true }));
        if (!this.composerOnly)
            this.remove();
    },
    async openListTab() {
        this.activeTab = 'list';
        this.mobileTicketOpen = false;
        await this.refreshTickets();
        if (this.selectedTicket)
            await this.selectTicket(this.selectedTicket.ticketId, false);
    },
    async refreshTickets() {
        this.loading = true;
        try {
            const res = await WORK.fetch('/', 'support_list');
            this.tickets = Array.isArray(res?.tickets) ? res.tickets : [];
            this.unreadTotal = Number(res?.unreadTotal || 0);
            if (!this.selectedTicketId && this.tickets.length)
                this.selectedTicketId = this.tickets[0].ticketId;
            // Предзагрузка медиафайлов выбранного тикета через локальный WORK
            if (this.selectedTicket)
                this._preloadTicketMedia(this.selectedTicket);
        }
        catch (err) {
            this.error = String(err?.message || err);
        }
        finally {
            this.loading = false;
        }
    },
    async selectTicket(ticketId, openOnMobile = false) {
        this.selectedTicketId = ticketId;
        if (openOnMobile)
            this.mobileTicketOpen = true;
        const t = (this.tickets || []).find(x => x.ticketId === ticketId);
        if (t && t.unreadCount > 0) {
            await WORK.fetch('/', 'support_mark_read', {}, JSON.stringify({ ticketId })).catch(() => {});
            t.unreadCount = 0;
            this.tickets = [...this.tickets];
            this.unreadTotal = this.tickets.reduce((s, x) => s + Number(x.unreadCount || 0), 0);
        }
        if (t)
            this._preloadTicketMedia(t);
    },
    mediaUrl(att) {
        if (!att) return '';
        if (att.dataUrl) return att.dataUrl;
        if (!att.id) return '';
        return this._mediaCache?.[att.id] || '';
    },
    async loadMediaInto(_e, ticketId, att) {
        if (!att) return;
        let url = this.mediaUrl(att);
        if (!url && att.id && ticketId) {
            try {
                const res = await WORK.fetch('/', 'support_media', { ticketId, file: att.id });
                if (res?.dataUrl) {
                    this._mediaCache = { ...this._mediaCache, [att.id]: res.dataUrl };
                    url = res.dataUrl;
                }
            }
            catch { /* ignore */ }
        }
        if (url && att.kind !== 'video')
            this.previewImageUrl = url;
    },
    async _preloadTicketMedia(ticket) {
        const atts = [];
        for (const m of ticket?.messages || []) {
            for (const a of m?.attachments || [])
                atts.push(a);
        }
        for (const a of atts) {
            if (!a?.id || this._mediaCache[a.id]) continue;
            try {
                const res = await WORK.fetch('/', 'support_media', { ticketId: ticket.ticketId, file: a.id });
                if (res?.dataUrl) {
                    this._mediaCache = { ...this._mediaCache, [a.id]: res.dataUrl };
                }
            }
            catch { /* ignore */ }
        }
    },
    async captureScreenshot() {
        this.error = '';
        if (!navigator.mediaDevices?.getDisplayMedia) {
            this.error = 'Захват экрана не поддерживается в этом браузере — прикрепите файл кнопкой «Прикрепить файл».';
            return;
        }
        this.minimized = true;
        await new Promise(r => setTimeout(r, 220));
        let stream = null;
        try {
            stream = await navigator.mediaDevices.getDisplayMedia({
                video: { displaySurface: 'browser' },
                preferCurrentTab: true,
                audio: false,
            });
            const video = document.createElement('video');
            video.muted = true;
            video.srcObject = stream;
            await video.play();
            await new Promise(r => setTimeout(r, 120));
            const canvas = document.createElement('canvas');
            canvas.width = video.videoWidth || 1280;
            canvas.height = video.videoHeight || 720;
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            this._initScreenshotCanvas(canvas);
            this.minimized = false;
            await new Promise(r => setTimeout(r, 60));
            this._renderRawShotToUi();
            await this.openShotEditor();
        }
        catch (err) {
            this.minimized = false;
            if (err?.name !== 'AbortError' && err?.name !== 'NotAllowedError')
                this.error = 'Не удалось снять скриншот: ' + (err?.message || err);
        }
        finally {
            try { stream?.getTracks?.().forEach(t => t.stop()); } catch { /* ignore */ }
        }
    },
    _cloneCanvas(src) {
        if (!src) return null;
        const c = document.createElement('canvas');
        c.width = src.width;
        c.height = src.height;
        c.getContext('2d').drawImage(src, 0, 0);
        return c;
    },
    _initScreenshotCanvas(canvas) {
        this._origShotCanvas = this._cloneCanvas(canvas);
        this._rawShotCanvas = canvas;
        this._shotAnnotations = [];
        this._shotHistory = [];
        this._activeDraftShape = null;
        this.shotCropRect = null;
        this.shotCanUndo = false;
        this.shotWasCropped = false;
        this.hasScreenshot = true;
    },
    _pushShotHistory() {
        this._shotHistory ??= [];
        this._shotHistory.push({
            canvas: this._cloneCanvas(this._rawShotCanvas),
            annotations: JSON.parse(JSON.stringify(this._shotAnnotations || [])),
            wasCropped: Boolean(this.shotWasCropped),
        });
        if (this._shotHistory.length > 30)
            this._shotHistory.shift();
        this.shotCanUndo = this._shotHistory.length > 0;
    },
    _drawArrowOnCtx(ctx, x1, y1, x2, y2, color, lw) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        if (len < 2) return;
        const head = Math.max(lw * 3.8, Math.min(len * 0.45, lw * 5.2));
        const ang = Math.atan2(dy, dx);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2 - Math.cos(ang) * head * 0.72, y2 - Math.sin(ang) * head * 0.72);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(ang - Math.PI / 6.5), y2 - head * Math.sin(ang - Math.PI / 6.5));
        ctx.lineTo(x2 - head * Math.cos(ang + Math.PI / 6.5), y2 - head * Math.sin(ang + Math.PI / 6.5));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    },
    _drawShapeOnCtx(ctx, shape, canvasWidth) {
        if (!shape) return;
        const lw = Math.max(3, Math.round((canvasWidth || 1280) / 300));
        const color = shape.color || '#ef4444';
        if (shape.type === 'arrow') {
            this._drawArrowOnCtx(ctx, shape.x1, shape.y1, shape.x2, shape.y2, color, lw);
        }
        else if (shape.type === 'rect') {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = lw;
            ctx.strokeRect(
                Math.min(shape.x1, shape.x2),
                Math.min(shape.y1, shape.y2),
                Math.abs(shape.x2 - shape.x1),
                Math.abs(shape.y2 - shape.y1)
            );
            ctx.restore();
        }
        else if (shape.type === 'pen' && Array.isArray(shape.points) && shape.points.length > 1) {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = lw;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(shape.points[0].x, shape.points[0].y);
            for (let i = 1; i < shape.points.length; i++)
                ctx.lineTo(shape.points[i].x, shape.points[i].y);
            ctx.stroke();
            ctx.restore();
        }
    },
    _renderCompositeToCanvas(target, includeCropMask = false) {
        const src = this._rawShotCanvas;
        if (!target || !src) return;
        if (target.width !== src.width) target.width = src.width;
        if (target.height !== src.height) target.height = src.height;
        const ctx = target.getContext('2d');
        ctx.clearRect(0, 0, target.width, target.height);
        ctx.drawImage(src, 0, 0);
        for (const s of this._shotAnnotations || [])
            this._drawShapeOnCtx(ctx, s, target.width);
        if (this._activeDraftShape)
            this._drawShapeOnCtx(ctx, this._activeDraftShape, target.width);
        if (includeCropMask && this.shotCropRect) {
            const cr = this.shotCropRect;
            const x = Math.max(0, Math.min(cr.x1, cr.x2));
            const y = Math.max(0, Math.min(cr.y1, cr.y2));
            const w = Math.max(1, Math.min(target.width - x, Math.abs(cr.x2 - cr.x1)));
            const h = Math.max(1, Math.min(target.height - y, Math.abs(cr.y2 - cr.y1)));
            ctx.save();
            ctx.fillStyle = 'rgba(2, 6, 23, 0.62)';
            ctx.beginPath();
            ctx.rect(0, 0, target.width, target.height);
            ctx.rect(x, y, w, h);
            ctx.fill('evenodd');
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = Math.max(2, Math.round(target.width / 420));
            ctx.setLineDash([10, 6]);
            ctx.strokeRect(x, y, w, h);
            ctx.restore();
        }
    },
    _renderRawShotToUi() {
        const uiCanvas = this.$('#shotCanvas');
        if (uiCanvas && this._rawShotCanvas)
            this._renderCompositeToCanvas(uiCanvas, false);
        const edCanvas = this.$('#shotEditorCanvas');
        if (edCanvas && this._rawShotCanvas)
            this._renderCompositeToCanvas(edCanvas, true);
    },
    async openShotEditor() {
        if (!this._rawShotCanvas) return;
        this.shotEditorOpen = true;
        this.shotCropRect = null;
        if (!this.shotTool) this.shotTool = 'arrow';
        await new Promise(r => setTimeout(r, 40));
        this.fitEditorToStage();
        this._renderRawShotToUi();
    },
    closeShotEditor() {
        this.shotCropRect = null;
        this._activeDraftShape = null;
        this.shotEditorOpen = false;
        this.$nextTick?.(() => this._renderRawShotToUi());
        setTimeout(() => this._renderRawShotToUi(), 30);
    },
    setShotTool(tool) {
        this.shotTool = tool;
        if (tool !== 'crop') {
            this.shotCropRect = null;
            this._renderRawShotToUi();
        }
    },
    fitEditorToStage() {
        const stage = this.$('#shotStage');
        const src = this._rawShotCanvas;
        if (!stage || !src) return;
        const sr = stage.getBoundingClientRect();
        const pad = 24;
        const availW = Math.max(120, sr.width - pad);
        const availH = Math.max(120, sr.height - pad);
        const z = Math.max(0.15, Math.min(4, Math.min(availW / src.width, availH / src.height)));
        this.shotZoom = z;
        this.shotPanX = Math.round((sr.width - src.width * z) / 2);
        this.shotPanY = Math.round((sr.height - src.height * z) / 2);
    },
    setEditorZoom(nextZoom, anchorX = null, anchorY = null) {
        const stage = this.$('#shotStage');
        const oldZ = Number(this.shotZoom) || 1;
        const z = Math.max(0.15, Math.min(6, Number(nextZoom) || 1));
        if (stage) {
            const sr = stage.getBoundingClientRect();
            const ax = anchorX ?? sr.width / 2;
            const ay = anchorY ?? sr.height / 2;
            const imgX = (ax - (Number(this.shotPanX) || 0)) / oldZ;
            const imgY = (ay - (Number(this.shotPanY) || 0)) / oldZ;
            this.shotZoom = z;
            this.shotPanX = Math.round(ax - imgX * z);
            this.shotPanY = Math.round(ay - imgY * z);
        }
        else {
            this.shotZoom = z;
        }
    },
    zoomEditor(delta) {
        this.setEditorZoom((Number(this.shotZoom) || 1) + delta);
    },
    onEditorWheel(e) {
        const stage = this.$('#shotStage');
        if (!stage) return;
        const sr = stage.getBoundingClientRect();
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        this.setEditorZoom((Number(this.shotZoom) || 1) * factor, e.clientX - sr.left, e.clientY - sr.top);
    },
    _editorCoords(e) {
        const stage = this.$('#shotStage');
        const src = this._rawShotCanvas;
        if (!stage || !src) return null;
        const sr = stage.getBoundingClientRect();
        const z = Number(this.shotZoom) || 1;
        const x = (e.clientX - sr.left - (Number(this.shotPanX) || 0)) / z;
        const y = (e.clientY - sr.top - (Number(this.shotPanY) || 0)) / z;
        return {
            x: Math.max(0, Math.min(src.width, x)),
            y: Math.max(0, Math.min(src.height, y)),
        };
    },
    onEditorKeyDown(e) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
            e.preventDefault();
            this.undoScreenshotStep();
        }
        else if (e.key === 'Escape') {
            e.preventDefault?.();
            e.stopPropagation?.();
            this.closeShotEditor();
        }
    },
    onEditorPointerDown(e) {
        if (!this._rawShotCanvas) return;
        if (e.button === 1 || e.button === 2 || this.shotTool === 'pan' || e.shiftKey) {
            this._panning = true;
            this._panStart = {
                x: e.clientX - (Number(this.shotPanX) || 0),
                y: e.clientY - (Number(this.shotPanY) || 0),
            };
            return;
        }
        const pt = this._editorCoords(e);
        if (!pt) return;
        this._drawing = true;
        if (this.shotTool === 'crop') {
            this.shotCropRect = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
            this._renderRawShotToUi();
            return;
        }
        const tool = this.shotTool === 'rect' || this.shotTool === 'pen' ? this.shotTool : 'arrow';
        this._activeDraftShape = tool === 'pen'
            ? { type: 'pen', color: this.shotColor, points: [pt] }
            : { type: tool, color: this.shotColor, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
        this._renderRawShotToUi();
    },
    onEditorPointerMove(e) {
        if (this._panning && this._panStart) {
            this.shotPanX = Math.round(e.clientX - this._panStart.x);
            this.shotPanY = Math.round(e.clientY - this._panStart.y);
            return;
        }
        if (!this._drawing) return;
        const pt = this._editorCoords(e);
        if (!pt) return;
        if (this.shotTool === 'crop' && this.shotCropRect) {
            this.shotCropRect = { ...this.shotCropRect, x2: pt.x, y2: pt.y };
            this._renderRawShotToUi();
            return;
        }
        if (this._activeDraftShape) {
            if (this._activeDraftShape.type === 'pen')
                this._activeDraftShape.points.push(pt);
            else {
                this._activeDraftShape.x2 = pt.x;
                this._activeDraftShape.y2 = pt.y;
            }
            this._renderRawShotToUi();
        }
    },
    onEditorPointerUp() {
        this._panning = false;
        this._panStart = null;
        if (!this._drawing) return;
        this._drawing = false;
        if (this.shotTool === 'crop') {
            if (this.shotCropRect) {
                const w = Math.abs(this.shotCropRect.x2 - this.shotCropRect.x1);
                const h = Math.abs(this.shotCropRect.y2 - this.shotCropRect.y1);
                if (w < 12 || h < 12)
                    this.shotCropRect = null;
            }
            this._renderRawShotToUi();
            return;
        }
        if (this._activeDraftShape) {
            const s = this._activeDraftShape;
            const valid = s.type === 'pen'
                ? (s.points?.length || 0) > 1
                : Math.hypot((s.x2 || 0) - (s.x1 || 0), (s.y2 || 0) - (s.y1 || 0)) >= 6;
            if (valid) {
                this._pushShotHistory();
                this._shotAnnotations ??= [];
                this._shotAnnotations.push(s);
            }
            this._activeDraftShape = null;
            this._renderRawShotToUi();
        }
    },
    applyShotCrop() {
        const cr = this.shotCropRect;
        const src = this._rawShotCanvas;
        if (!cr || !src) return;
        const x = Math.max(0, Math.round(Math.min(cr.x1, cr.x2)));
        const y = Math.max(0, Math.round(Math.min(cr.y1, cr.y2)));
        const w = Math.max(16, Math.min(src.width - x, Math.round(Math.abs(cr.x2 - cr.x1))));
        const h = Math.max(16, Math.min(src.height - y, Math.round(Math.abs(cr.y2 - cr.y1))));
        this._pushShotHistory();
        const baked = document.createElement('canvas');
        this._renderCompositeToCanvas(baked, false);
        const cropped = document.createElement('canvas');
        cropped.width = w;
        cropped.height = h;
        cropped.getContext('2d').drawImage(baked, x, y, w, h, 0, 0, w, h);
        this._rawShotCanvas = cropped;
        this._shotAnnotations = [];
        this.shotCropRect = null;
        this.shotWasCropped = true;
        this.shotTool = 'arrow';
        this.fitEditorToStage();
        this._renderRawShotToUi();
    },
    cancelShotCrop() {
        this.shotCropRect = null;
        this._renderRawShotToUi();
    },
    undoScreenshotStep() {
        if (!this._shotHistory?.length) return;
        const prev = this._shotHistory.pop();
        if (prev?.canvas)
            this._rawShotCanvas = prev.canvas;
        this._shotAnnotations = Array.isArray(prev?.annotations) ? prev.annotations : [];
        this.shotWasCropped = Boolean(prev?.wasCropped);
        this.shotCanUndo = this._shotHistory.length > 0;
        this.shotCropRect = null;
        if (this.shotEditorOpen)
            this.fitEditorToStage();
        this._renderRawShotToUi();
    },
    restoreOriginalScreenshot() {
        if (!this._origShotCanvas) return;
        this._pushShotHistory();
        this._rawShotCanvas = this._cloneCanvas(this._origShotCanvas);
        this._shotAnnotations = [];
        this.shotCropRect = null;
        this.shotWasCropped = false;
        if (this.shotEditorOpen)
            this.fitEditorToStage();
        this._renderRawShotToUi();
    },
    clearScreenshotMarkup() {
        if (this._shotAnnotations?.length)
            this._pushShotHistory();
        this._shotAnnotations = [];
        this._activeDraftShape = null;
        this.shotCropRect = null;
        this._renderRawShotToUi();
    },
    removeScreenshot() {
        this.hasScreenshot = false;
        this.shotEditorOpen = false;
        this.shotCropRect = null;
        this.shotCanUndo = false;
        this.shotWasCropped = false;
        this._origShotCanvas = null;
        this._rawShotCanvas = null;
        this._shotAnnotations = [];
        this._shotHistory = [];
    },
    _canvasCoords(e) {
        const c = this.$('#shotCanvas');
        if (!c) return null;
        const r = c.getBoundingClientRect();
        return {
            x: ((e.clientX - r.left) / r.width) * c.width,
            y: ((e.clientY - r.top) / r.height) * c.height,
        };
    },
    onShotDrawStart(e) {
        const pt = this._canvasCoords(e);
        if (!pt) return;
        this._drawing = true;
        this._lastPt = pt;
        const tool = this.shotTool === 'rect' || this.shotTool === 'pen' ? this.shotTool : 'arrow';
        this._activeDraftShape = tool === 'pen'
            ? { type: 'pen', color: this.shotColor || '#ef4444', points: [pt] }
            : { type: tool, color: this.shotColor || '#ef4444', x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    },
    onShotDrawMove(e) {
        if (!this._drawing || !this._activeDraftShape) return;
        const pt = this._canvasCoords(e);
        if (!pt) return;
        if (this._activeDraftShape.type === 'pen')
            this._activeDraftShape.points.push(pt);
        else {
            this._activeDraftShape.x2 = pt.x;
            this._activeDraftShape.y2 = pt.y;
        }
        this._renderRawShotToUi();
    },
    onShotDrawEnd() {
        if (!this._drawing) return;
        this._drawing = false;
        this._lastPt = null;
        if (this._activeDraftShape) {
            const s = this._activeDraftShape;
            const valid = s.type === 'pen'
                ? (s.points?.length || 0) > 1
                : Math.hypot((s.x2 || 0) - (s.x1 || 0), (s.y2 || 0) - (s.y1 || 0)) >= 6;
            if (valid) {
                this._pushShotHistory();
                this._shotAnnotations ??= [];
                this._shotAnnotations.push(s);
            }
            this._activeDraftShape = null;
            this._renderRawShotToUi();
        }
    },
    async _extractVideoKeyframes(dataUrl) {
        if (!dataUrl || typeof document === 'undefined')
            return [];
        return new Promise((resolve) => {
            const out = [];
            const v = document.createElement('video');
            v.muted = true;
            v.playsInline = true;
            v.preload = 'auto';
            const timer = setTimeout(() => resolve(out), 3500);
            const done = () => {
                clearTimeout(timer);
                v.src = '';
                resolve(out);
            };
            v.onerror = done;
            v.onloadeddata = async () => {
                try {
                    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
                    const marks = dur > 3 ? [0.15 * dur, 0.5 * dur, 0.85 * dur] : [Math.min(0.2, dur * 0.2), Math.min(dur * 0.7, dur)];
                    const w = Math.min(1280, v.videoWidth || 1280);
                    const h = Math.round((v.videoHeight || 720) * (w / (v.videoWidth || 1280)));
                    const c = document.createElement('canvas');
                    c.width = Math.max(1, w);
                    c.height = Math.max(1, h);
                    const ctx = c.getContext('2d');
                    for (let i = 0; i < marks.length; i++) {
                        await new Promise(r => {
                            let resolved = false;
                            const fin = () => { if (!resolved) { resolved = true; r(); } };
                            v.onseeked = fin;
                            setTimeout(fin, 600);
                            try { v.currentTime = marks[i]; } catch { fin(); }
                        });
                        ctx.drawImage(v, 0, 0, c.width, c.height);
                        out.push({
                            name: `keyframe-${i + 1}.jpg`,
                            mime: 'image/jpeg',
                            atSec: Math.round(marks[i] * 10) / 10,
                            dataBase64: c.toDataURL('image/jpeg', 0.78),
                        });
                    }
                }
                catch { /* ignore */ }
                done();
            };
            v.src = dataUrl;
        });
    },
    async startVideoCapture() {
        this.error = '';
        if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
            this.error = 'Запись видео с экрана не поддерживается в этом браузере.';
            return;
        }
        this.minimized = true;
        try {
            const stream = await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: 15 },
                preferCurrentTab: true,
                audio: false,
            });
            this._recStream = stream;
            const chunks = [];
            const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
                ? 'video/webm;codecs=vp8'
                : 'video/webm';
            const mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 900_000 });
            this._mediaRecorder = mr;
            this.recording = true;
            this.recordSec = 0;

            mr.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
            mr.onstop = () => {
                this.recording = false;
                this.minimized = false;
                if (this._recTimer) { clearInterval(this._recTimer); this._recTimer = null; }
                try { stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
                this._recStream = null;
                if (chunks.length) {
                    const blob = new Blob(chunks, { type: 'video/webm' });
                    const reader = new FileReader();
                    reader.onload = async () => {
                        this.videoDataUrl = String(reader.result || '');
                        this.videoMime = 'video/webm';
                        this.videoName = `screen-${this.recordSec || 1}s.webm`;
                        this._videoKeyframes = await this._extractVideoKeyframes(this.videoDataUrl);
                    };
                    reader.readAsDataURL(blob);
                }
            };
            stream.getVideoTracks()[0]?.addEventListener('ended', () => this.stopVideoCapture());
            mr.start(500);
            this._recTimer = setInterval(() => {
                this.recordSec++;
                if (this.recordSec >= MAX_VIDEO_SEC)
                    this.stopVideoCapture();
            }, 1000);
        }
        catch (err) {
            this.recording = false;
            this.minimized = false;
            if (err?.name !== 'AbortError' && err?.name !== 'NotAllowedError')
                this.error = 'Не удалось начать запись: ' + (err?.message || err);
        }
    },
    stopVideoCapture() {
        try {
            if (this._mediaRecorder && this._mediaRecorder.state !== 'inactive')
                this._mediaRecorder.stop();
        }
        catch { /* ignore */ }
    },
    removeVideo() {
        this.videoDataUrl = '';
        this.videoMime = '';
        this.videoName = '';
        this._videoKeyframes = null;
    },
    onFilePicked(e) {
        const file = e?.target?.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
            const url = String(reader.result || '');
            if (file.type.startsWith('video/')) {
                this.videoDataUrl = url;
                this.videoMime = file.type;
                this.videoName = file.name;
                this._videoKeyframes = await this._extractVideoKeyframes(url);
            }
            else if (file.type.startsWith('image/')) {
                const img = new Image();
                img.onload = async () => {
                    const c = document.createElement('canvas');
                    c.width = img.naturalWidth || 1280;
                    c.height = img.naturalHeight || 720;
                    c.getContext('2d').drawImage(img, 0, 0);
                    this._initScreenshotCanvas(c);
                    await new Promise(r => setTimeout(r, 50));
                    this._renderRawShotToUi();
                    await this.openShotEditor();
                };
                img.src = url;
            }
        };
        reader.readAsDataURL(file);
        e.target.value = '';
    },
    _collectTechContext() {
        const host = globalThis.WORK || window;
        let focusedPath = '';
        try {
            const exp = document.querySelector('item-explorer') || window.top?.document?.querySelector('item-explorer');
            focusedPath = exp?.focusedPage || exp?.$item?.path || '';
        }
        catch { /* ignore */ }
        return {
            url: window.location.href,
            focusedPath,
            userAgent: navigator.userAgent,
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            recentErrors: Array.isArray(host.__supportErrors) ? [...host.__supportErrors] : [],
        };
    },
    async submitTicket() {
        this.error = '';
        const text = String(this.problemText || '').trim();
        const attachments = [];
        const shotCanvas = this.$('#shotCanvas');
        if (this.hasScreenshot && shotCanvas) {
            this._renderRawShotToUi();
            attachments.push({
                name: 'screenshot.png',
                mime: 'image/png',
                dataBase64: shotCanvas.toDataURL('image/png'),
            });
        }
        if (this.videoDataUrl) {
            if (!this._videoKeyframes)
                this._videoKeyframes = await this._extractVideoKeyframes(this.videoDataUrl);
            attachments.push({
                name: this.videoName || 'recording.webm',
                mime: this.videoMime || 'video/webm',
                dataBase64: this.videoDataUrl,
            });
        }
        const keyframes = Array.isArray(this._videoKeyframes) ? this._videoKeyframes : [];
        if (!text && !attachments.length) {
            this.error = 'Опишите проблему или приложите скриншот / видео.';
            return;
        }
        this.sending = true;
        try {
            const res = await WORK.fetch('/', 'support_create', {}, JSON.stringify({
                text,
                includeTech: Boolean(this.includeTech),
                techContext: this.includeTech ? this._collectTechContext() : null,
                attachments,
                keyframes,
            }));
            const ticket = res?.ticket || null;
            const ticketId = ticket?.ticketId || '';
            this.problemText = '';
            this.removeScreenshot();
            this.removeVideo();
            try {
                const host = globalThis.WORK;
                if (host) {
                    host.chatEvents ??= new EventTarget();
                    host.chatEvents.dispatchEvent(new CustomEvent('support:update', { detail: { ticketId } }));
                    (host.ui?._explorer?.() || globalThis.explorer)?._refreshSupportBadge?.();
                }
            } catch { /* ignore */ }
            this.dispatchEvent(new CustomEvent('support-created', { detail: { ticket }, bubbles: true, composed: true }));
            if (this.composerOnly || this.hasAttribute?.('data-report-dialog')) {
                this.closePanel();
                return;
            }
            await this.refreshTickets();
            if (ticketId)
                this.selectedTicketId = ticketId;
            this.activeTab = 'list';
        }
        catch (err) {
            this.error = String(err?.message || err);
        }
        finally {
            this.sending = false;
        }
    },
    async sendReply() {
        const text = String(this.replyText || '').trim();
        if (!text || !this.selectedTicket) return;
        this.sending = true;
        this.error = '';
        try {
            await WORK.fetch('/', 'support_reply', {}, JSON.stringify({
                ticketId: this.selectedTicket.ticketId,
                text,
            }));
            this.replyText = '';
            await this.refreshTickets();
        }
        catch (err) {
            this.error = String(err?.message || err);
        }
        finally {
            this.sending = false;
        }
    },
    async rejectRemoteDesktop(ticketId) {
        try {
            await WORK.fetch('/', 'support_remote', {}, JSON.stringify({ ticketId, action: 'reject' }));
            await this.refreshTickets();
        }
        catch (err) {
            this.error = String(err?.message || err);
        }
    },
    async startRemoteDesktop(ticketId, mode = 'view') {
        this.error = '';
        if (document.querySelector('work-support-remote-bar')) {
            this.error = 'Сессия удалённого экрана уже активна.';
            return;
        }
        const t = (this.tickets || []).find(x => x.ticketId === ticketId);
        const bar = document.createElement('work-support-remote-bar');
        document.body.appendChild(bar);
        try {
            await bar.start(ticketId, {
                mode,
                engineerName: t?.remote?.requestedBy?.engineerName || t?.assignedSupportName || 'Поддержка',
            });
            this.closePanel();
        }
        catch (err) {
            bar.remove();
            this.error = String(err?.message || err);
        }
    },
});

/** Открыть модальный диалог «Сообщить о проблеме» (единственный экземпляр). */
export async function openSupportReportDialog() {
    if (typeof document === 'undefined')
        return null;
    if (!customElements.get('work-support-panel'))
        await customElements.whenDefined('work-support-panel');
    const existing = document.querySelector('work-support-panel[data-report-dialog]');
    if (existing) {
        if (existing.minimized)
            existing.minimized = false;
        existing.focus?.();
        return existing;
    }
    const panel = document.createElement('work-support-panel');
    panel.setAttribute('data-report-dialog', '');
    panel.activeTab = 'new';
    panel.minimized = false;
    panel.addEventListener('support-created', (e) => {
        const ticketId = e?.detail?.ticket?.ticketId || '';
        (globalThis.WORK?.toast || globalThis.ODA?.toast)?.(
            ticketId ? `Обращение №${ticketId} отправлено в поддержку` : 'Обращение отправлено в поддержку',
            { kind: 'success' },
        );
    });
    (document.body || document.documentElement).appendChild(panel);
    panel.focus?.();
    return panel;
}
if (typeof globalThis.ODA === 'function')
    globalThis.ODA.openSupportReportDialog = openSupportReportDialog;
