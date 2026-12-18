/**
 * Страница WORK HUB «Личный кабинет» — $handler-страница.
 */
import { mountPage } from './page.js';

export default {
    label: "Личный кабинет",
    title: "Личный кабинет — ODANT-WORK",
    description: "Единый Личный кабинет ODANT-WORK: лицензии и серверы, заказы и документы, Маркетплейс, кошелёк и роялти, сеть NODES, франшизы и реквизиты.",
    icon: "carbon:user-profile",
    order: 40,
    public: true,
    component: {
        template: /* html */`<style>:host { display: block; height: 100vh; height: 100dvh; overflow-y: auto; overflow-x: hidden; }
/* ODANT-WORK · WORK HUB — единая дизайн-система публичных страниц (тёмная по умолчанию, светлая по data-theme="light") */
:host, :host([data-theme="dark"]) {
    --bg: #060814;
    --bg-2: #0a0f22;
    --surface: rgba(16, 22, 44, 0.72);
    --surface-2: rgba(24, 31, 62, 0.78);
    --surface-solid: #10162c;
    --field: rgba(5, 8, 19, 0.72);
    --border: rgba(168, 150, 255, 0.16);
    --border-strong: rgba(168, 150, 255, 0.3);
    --text: #f1f0ff;
    --text-2: #c2bddc;
    --muted: #8c87a8;
    --brand: #7c3aed;
    --brand-2: #a855f7;
    --brand-3: #d8b4fe;
    --ok: #22c55e;
    --warn: #f5b000;
    --danger: #f43f5e;
    --glow: rgba(124, 58, 237, 0.42);
    --shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.65);
    color-scheme: dark;
}
:host([data-theme="light"]) {
    --bg: #f5f3ff;
    --bg-2: #ede9fe;
    --surface: rgba(255, 255, 255, 0.8);
    --surface-2: rgba(243, 240, 255, 0.92);
    --surface-solid: #ffffff;
    --field: #ffffff;
    --border: rgba(76, 29, 149, 0.12);
    --border-strong: rgba(76, 29, 149, 0.24);
    --text: #140a24;
    --text-2: #3b2d55;
    --muted: #6b6480;
    --brand: #7c3aed;
    --brand-2: #9333ea;
    --brand-3: #6d28d9;
    --glow: rgba(124, 58, 237, 0.25);
    --shadow: 0 24px 60px -24px rgba(76, 29, 149, 0.22);
    color-scheme: light;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
:host { scroll-behavior: smooth; }
:host {
    margin: 0;
    min-height: 100vh;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 14.5px;
    line-height: 1.55;
    color: var(--text);
    background:
        radial-gradient(70vmax 45vmax at 80% -10%, rgba(124, 58, 237, 0.24), transparent 60%),
        radial-gradient(50vmax 40vmax at 0% 110%, rgba(56, 189, 248, 0.1), transparent 65%),
        var(--bg);
    -webkit-font-smoothing: antialiased;
}
h1, h2, h3, .display { font-family: "Manrope", Inter, sans-serif; letter-spacing: -0.025em; }
a { color: var(--brand-3); text-decoration: none; }
a:hover { text-decoration: underline; }
button { font: inherit; color: inherit; }
.container { max-width: 1200px; margin: 0 auto; padding: 0 22px; }
.topbar {
    position: sticky; top: 0; z-index: 30;
    background: color-mix(in srgb, var(--bg) 78%, transparent);
    backdrop-filter: blur(16px) saturate(140%);
    border-bottom: 1px solid var(--border);
}
.topbar-inner { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 62px; flex-wrap: wrap; }
.brand { display: inline-flex; align-items: center; gap: 10px; color: var(--text); font-weight: 800; font-size: 16px; }
.brand img { width: 32px; height: 32px; }
.brand:hover { text-decoration: none; }
.nav { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; font-size: 13.5px; }
.nav a { color: var(--text-2); }
.nav a:hover, .nav a.active { color: var(--text); }
.top-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px;
    padding: 9px 15px; border-radius: 11px;
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    color: var(--text);
    font-size: 13.5px; font-weight: 600; cursor: pointer;
    transition: transform .12s ease, filter .12s ease, border-color .12s ease;
    text-decoration: none;
}
.btn:hover { filter: brightness(1.08); text-decoration: none; }
.btn:active { transform: translateY(1px); }
.btn:disabled { opacity: .55; cursor: default; }
.btn-primary { border-color: transparent; background: linear-gradient(135deg, var(--brand), var(--brand-2)); color: #fff; box-shadow: 0 10px 26px -12px var(--glow); }
.btn-ghost { background: transparent; }
.btn-sm { padding: 6px 11px; font-size: 12.5px; border-radius: 9px; }
.btn-danger { border-color: var(--danger); color: var(--danger); background: transparent; }
.icon-btn { width: 36px; height: 36px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface); cursor: pointer; display: inline-grid; place-items: center; }
.icon-btn svg { width: 17px; height: 17px; }
.card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 18px;
    padding: 18px;
    box-shadow: var(--shadow);
}
.card + .card { margin-top: 14px; }
.kicker { font-size: 11px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: var(--brand-3); }
.muted { color: var(--muted); }
.small { font-size: 12.5px; }
.field { display: flex; flex-direction: column; gap: 5px; }
.field label { font-size: 12.5px; color: var(--text-2); }
input, select, textarea {
    width: 100%; padding: 9px 11px; border-radius: 10px;
    border: 1px solid var(--border-strong);
    background: var(--field); color: var(--text); font: inherit; font-size: 13.5px;
}
input:focus, select:focus, textarea:focus { outline: 2px solid color-mix(in srgb, var(--brand) 55%, transparent); outline-offset: 1px; }
.tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid var(--border); color: var(--text-2); background: color-mix(in srgb, var(--surface-2) 70%, transparent); }
.tag.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 45%, transparent); }
.tag.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 45%, transparent); }
.tag.brand { color: var(--brand-3); border-color: color-mix(in srgb, var(--brand) 45%, transparent); background: color-mix(in srgb, var(--brand) 14%, transparent); }
.status { min-height: 18px; font-size: 12.5px; margin-top: 6px; }
.error { color: var(--danger); }
.ok { color: var(--ok); }
.grid { display: grid; gap: 14px; }
.g2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.g3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.g4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); font-weight: 700; }
.empty { padding: 22px; text-align: center; color: var(--muted); }
.modal { position: fixed; inset: 0; display: none; align-items: center; justify-content: center; padding: 18px; background: rgba(2, 4, 12, .72); z-index: 50; }
.modal.open { display: flex; }
.modal-card { width: 100%; max-width: 520px; max-height: 88vh; overflow: auto; }
.code { padding: 9px 11px; border-radius: 10px; background: var(--field); border: 1px solid var(--border); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; }
@media (max-width: 900px) { .g4 { grid-template-columns: repeat(2, minmax(0, 1fr)); } .g3 { grid-template-columns: 1fr; } }
@media (max-width: 620px) { .g2, .g4 { grid-template-columns: 1fr; } }

.brand-sep { opacity: .5; margin: 0 2px; }
.auth-wrap { display: grid; place-items: center; padding: 44px 0; }
.auth-card { width: 100%; max-width: 500px; }
.auth-title { margin: 8px 0 8px; font-size: 26px; }
.oferta-note { margin-top: 10px; color: var(--muted); }
.auth-sep { display: flex; align-items: center; gap: 10px; margin: 16px 0 12px; color: var(--muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: .06em; }
.auth-sep::before, .auth-sep::after { content: ''; flex: 1 1 auto; height: 1px; background: var(--border); }
.ok-box { padding: 9px 11px; border-radius: 10px; background: rgba(34, 197, 94, .12); border: 1px solid rgba(34, 197, 94, .3); color: var(--ok); margin-bottom: 10px; }
.row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.profile-strip { display: flex; justify-content: space-between; align-items: center; gap: 14px; flex-wrap: wrap; margin: 20px 0 14px; padding: 14px 18px; }
.profile-email { font-weight: 700; font-size: 16px; }
.profile-badges { display: flex; flex-wrap: wrap; gap: 7px; }
.cab-layout { display: grid; grid-template-columns: 250px minmax(0, 1fr); gap: 16px; align-items: start; padding-bottom: 40px; }
.cab-nav { display: flex; flex-direction: column; gap: 4px; padding: 10px; position: sticky; top: 76px; }
.cab-tab { text-align: left; padding: 9px 12px; border-radius: 10px; border: 1px solid transparent; background: transparent; color: var(--text-2); font-size: 13.5px; font-weight: 600; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cab-tab:hover { color: var(--text); background: color-mix(in srgb, var(--brand) 10%, transparent); }
.cab-tab.active { color: var(--text); background: color-mix(in srgb, var(--brand) 18%, transparent); border-color: color-mix(in srgb, var(--brand) 45%, transparent); }
.cab-sep { height: 1px; background: var(--border); margin: 6px 6px; }
.cnt { font-size: 11px; color: var(--muted); font-weight: 700; }
.cab-main { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.panel { display: flex; flex-direction: column; gap: 14px; }
.panel[hidden] { display: none; }
.sec-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.sec-title { margin: 6px 0 0; font-size: 22px; }
.sec-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.item-row { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 13px 0; border-bottom: 1px solid var(--border); }
.item-row:last-child { border-bottom: 0; }
.item-main { min-width: 0; flex: 1 1 320px; }
.item-title { font-weight: 700; font-size: 14.5px; }
.item-meta { font-size: 12.5px; color: var(--muted); margin-top: 3px; word-break: break-word; }
.item-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.kpi { padding: 14px 16px; border-radius: 14px; border: 1px solid var(--border); background: var(--surface-2); }
.kpi b { font-family: "Manrope", sans-serif; font-size: 24px; letter-spacing: -0.03em; display: block; }
.kpi span { font-size: 11.5px; color: var(--muted); }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.form-grid .wide { grid-column: 1 / -1; }
.inline-form { display: flex; gap: 8px; flex-wrap: wrap; align-items: end; }
.inline-form .field { flex: 1 1 220px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; word-break: break-all; }
.wallet-balance { font-family: "Manrope", sans-serif; font-size: 34px; font-weight: 800; letter-spacing: -0.03em; }
.tx-list { max-height: 280px; overflow: auto; }
.tx-row { display: flex; justify-content: space-between; gap: 10px; padding: 7px 0; border-bottom: 1px solid var(--border); font-size: 12.5px; }
.tx-row:last-child { border-bottom: 0; }
.tx-plus { color: var(--ok); }
.tx-minus { color: var(--danger); }
.site-footer { border-top: 1px solid var(--border); padding: 18px 0 28px; color: var(--muted); font-size: 12.5px; }
.footer-inner { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
@media (max-width: 900px) {
    .cab-layout { grid-template-columns: 1fr; }
    .cab-nav { position: static; flex-direction: row; flex-wrap: wrap; }
    .cab-sep { display: none; }
    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .form-grid { grid-template-columns: 1fr; }
}

.cab-toast {
    position: fixed; left: 50%; bottom: 22px; transform: translate(-50%, 20px);
    padding: 10px 16px; border-radius: 12px; border: 1px solid var(--border-strong);
    background: var(--surface-solid); color: var(--text); font-size: 13px; font-weight: 600;
    box-shadow: var(--shadow); opacity: 0; pointer-events: none; transition: opacity .2s ease, transform .2s ease; z-index: 80; max-width: 90vw;
}
.cab-toast.show { opacity: 1; transform: translate(-50%, 0); }
.cab-toast.error { border-color: var(--danger); color: var(--danger); }</style>
<header class="topbar">
        <div class="container topbar-inner">
            <a class="brand" href="./" id="brandLink">
                <img src="./assets/odant-logo.png" alt="ODANT" />
                <span>ODANT<b>·</b>WORK <span class="brand-sep">/</span> Личный кабинет</span>
            </a>
            <nav class="nav">
                <a id="navWork" href="#">Платформа</a>
                <a id="navMarket" href="#">Маркетплейс</a>
                <a id="navNodes" href="#">Сеть NODES</a>
            </nav>
            <div class="top-actions">
                <button class="icon-btn" id="btnTheme" type="button" title="Светлая / тёмная тема" aria-label="Переключить тему">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8 M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4"/></svg>
                </button>
                <button class="btn btn-ghost btn-sm" id="btnLogout" type="button" style="display:none">Выйти</button>
            </div>
        </div>
    </header>

    <main class="container">
        <!-- Вход по одноразовому коду Email или по токену сессии -->
        <section id="authScreen" class="auth-wrap" hidden>
            <div class="card auth-card">
                <span class="kicker">Вход в единый кабинет</span>
                <h1 class="auth-title">Личный кабинет ODANT-WORK</h1>
                <p class="muted small">На ваш Email придёт одноразовый 6-значный код. Регистрация и вход происходят в один шаг.</p>
                <div id="authStepEmail">
                    <div class="field" style="margin-top:12px">
                        <label for="authEmail">Ваш Email *</label>
                        <input type="email" id="authEmail" placeholder="name@company.ru" autocomplete="email" />
                    </div>
                    <div class="oferta-note small">Регистрируясь и входя в Личный кабинет, вы принимаете условия <a id="ofertaLink" href="#" target="_blank" rel="noopener">Публичного договора-оферты ODANT-WORK</a>.</div>
                    <button class="btn btn-primary" id="btnSendCode" type="button" style="width:100%;margin-top:10px">Получить код на Email</button>
                    <div class="auth-sep"><span>или войти по токену сессии</span></div>
                    <div class="field">
                        <label for="authToken">Токен сессии (wks_…) или токен владельца (owk1…)</label>
                        <input type="password" id="authToken" placeholder="Вставьте токен" autocomplete="off" />
                    </div>
                    <button class="btn btn-ghost" id="btnTokenLogin" type="button" style="width:100%;margin-top:8px">Войти по токену</button>
                </div>
                <div id="authStepCode" hidden>
                    <div class="small ok-box" id="authCodeNotice"></div>
                    <div class="field">
                        <label for="authCode">Одноразовый код из письма (6 цифр) *</label>
                        <input type="text" id="authCode" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code" style="font-size:22px;letter-spacing:8px;text-align:center;font-family:monospace" />
                    </div>
                    <button class="btn btn-primary" id="btnVerifyCode" type="button" style="width:100%;margin-top:10px">Подтвердить код и войти</button>
                    <div class="row-between" style="margin-top:8px">
                        <button class="btn btn-ghost btn-sm" id="btnResetAuth" type="button">← Изменить Email</button>
                        <button class="btn btn-ghost btn-sm" id="btnResendCode" type="button">Отправить код повторно</button>
                    </div>
                </div>
                <div class="status error" id="authError"></div>
            </div>
        </section>

        <!-- Кабинет -->
        <section id="cabinetScreen" hidden>
            <div class="profile-strip card">
                <div>
                    <div class="small muted">Вы вошли как</div>
                    <div class="profile-email" id="profileEmail">—</div>
                    <div class="profile-meta small muted" id="profileMeta"></div>
                </div>
                <div class="profile-badges" id="profileBadges"></div>
            </div>

            <div class="cab-layout">
                <aside class="cab-nav card" aria-label="Разделы кабинета">
                    <button type="button" class="cab-tab active" data-tab="overview">Обзор</button>
                    <button type="button" class="cab-tab" data-tab="servers">Лицензии и серверы <span class="cnt" id="cntServers"></span></button>
                    <button type="button" class="cab-tab" data-tab="orders">Заказы и документы <span class="cnt" id="cntOrders"></span></button>
                    <div class="cab-sep"></div>
                    <button type="button" class="cab-tab" data-tab="market">Маркетплейс</button>
                    <button type="button" class="cab-tab" data-tab="wallet">Кошелёк и роялти</button>
                    <button type="button" class="cab-tab" data-tab="nodes">Сеть NODES</button>
                    <div class="cab-sep"></div>
                    <button type="button" class="cab-tab" data-tab="franchises">Франшизы <span class="cnt" id="cntFranchises"></span></button>
                    <button type="button" class="cab-tab" data-tab="tickets">Обращения <span class="cnt" id="cntTickets"></span></button>
                    <button type="button" class="cab-tab" data-tab="requisites">Реквизиты</button>
                </aside>

                <div class="cab-main">
                    <div class="panel" data-panel="overview" id="panel-overview"></div>
                    <div class="panel" data-panel="servers" id="panel-servers" hidden></div>
                    <div class="panel" data-panel="orders" id="panel-orders" hidden></div>
                    <div class="panel" data-panel="market" id="panel-market" hidden></div>
                    <div class="panel" data-panel="wallet" id="panel-wallet" hidden></div>
                    <div class="panel" data-panel="nodes" id="panel-nodes" hidden></div>
                    <div class="panel" data-panel="franchises" id="panel-franchises" hidden></div>
                    <div class="panel" data-panel="tickets" id="panel-tickets" hidden></div>
                    <div class="panel" data-panel="requisites" id="panel-requisites" hidden></div>
                </div>
            </div>
        </section>
    </main>

    <footer class="site-footer">
        <div class="container footer-inner">
            <span>© ODANT-WORK · WORK HUB</span>
            <span><a id="footLink" href="#">work.odant.org</a></span>
        </div>
    </footer>

    <div class="cab-toast" id="cabToast" role="status" aria-live="polite"></div>`,
        ready() {
            try {
                const t = localStorage.getItem('odant_work_theme');
                this.setAttribute('data-theme', t || 'dark');
            }
            catch { this.setAttribute('data-theme', 'dark'); }
        },
        attached() {
            this._cleanup?.();
            this._cleanup = null;
            clearTimeout(this._mountTimer);
            this._mountTimer = setTimeout(() => {
                if (!this.isConnected)
                    return;
                this._cleanup = mountPage(this);
            }, 0);
        },
        detached() {
            clearTimeout(this._mountTimer);
            this._cleanup?.();
            this._cleanup = null;
        },
    },
};
