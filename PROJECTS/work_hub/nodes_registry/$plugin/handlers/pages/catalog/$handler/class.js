/**
 * Страница WORK HUB «Каталог NODES» — $handler-страница.
 */
import { mountPage } from './page.js';

export default {
    label: "Каталог NODES",
    title: "Сеть NODES — реестр серверов WORK и аттестация узлов",
    description: "Централизованный реестр серверов WORK: поиск организаций и партнёров, видимость private/by_invite/public, подписанная Хабом Ed25519-аттестация WORK-NODE-ATTEST-v1 и подключение в один клик.",
    icon: "carbon:network-4",
    order: 45,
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
.hero { padding: 34px 0 18px; }
.hero h1 { margin: 6px 0 10px; font-size: clamp(30px, 4.6vw, 48px); line-height: 1.05; }
.hero p { margin: 0; max-width: 840px; color: var(--text-2); font-size: 15px; line-height: 1.6; }
.hero code, .steps code, .code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .92em; color: var(--brand-3); }
.grad { background: linear-gradient(120deg, #c4b5fd, #a855f7 60%, #f0abfc); -webkit-background-clip: text; background-clip: text; color: transparent; }
.stats-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; }
.stat { padding: 14px 16px; border-radius: 16px; }
.stat-v { font-family: "Manrope", sans-serif; font-size: 28px; font-weight: 800; letter-spacing: -0.03em; line-height: 1.1; }
.stat-l { font-size: 11.5px; color: var(--muted); margin-top: 4px; }
.bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; }
.search { flex: 1 1 260px; display: flex; align-items: center; gap: 9px; padding: 0 13px; border-radius: 13px; border: 1px solid var(--border-strong); background: var(--field); }
.search svg { width: 17px; height: 17px; color: var(--muted); flex: 0 0 auto; }
.search input { border: 0; background: transparent; padding: 10px 0; outline: none; }
.nodes-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
.node-card { display: flex; flex-direction: column; gap: 8px; padding: 15px 16px; border-radius: 15px; border: 1px solid var(--border); background: var(--surface-2); }
.node-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.node-title { font-weight: 700; font-size: 15px; line-height: 1.3; }
.node-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--muted); word-break: break-all; }
.node-line { font-size: 12.5px; color: var(--text-2); word-break: break-word; }
.node-line b { color: var(--text); font-weight: 600; }
.node-actions { display: flex; gap: 7px; flex-wrap: wrap; margin-top: auto; }
.att-json { margin-top: 8px; }
.sec-title { margin: 6px 0 8px; font-size: 22px; }
.verify-result { margin-top: 10px; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
.verify-result.ok { color: var(--ok); }
.verify-result.err { color: var(--danger); }
.steps { margin: 8px 0 0; padding-left: 20px; color: var(--text-2); font-size: 13.5px; line-height: 1.55; display: flex; flex-direction: column; gap: 8px; }
.steps code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .92em; color: var(--brand-3); }
.site-footer { border-top: 1px solid var(--border); padding: 18px 0 28px; color: var(--muted); font-size: 12.5px; margin-top: 26px; }
.footer-inner { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
@media (max-width: 1000px) { .stats-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 620px) { .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
<header class="topbar">
        <div class="container topbar-inner">
            <a class="brand" href="./" id="brandLink">
                <img src="./assets/odant-logo.png" alt="ODANT" />
                <span>ODANT<b>·</b>WORK <span class="brand-sep">/</span> Сеть NODES</span>
            </a>
            <nav class="nav">
                <a id="navWork" href="https://work.odant.org/">Платформа</a>
                <a id="navMarket" href="https://work.odant.org/market/">Маркетплейс</a>
                <a id="navCabinet" href="https://work.odant.org/cabinet/">Личный кабинет</a>
            </nav>
            <div class="top-actions">
                <button class="icon-btn" id="btnTheme" type="button" title="Светлая / тёмная тема" aria-label="Переключить тему">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8 M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4 1.4"/></svg>
                </button>
            </div>
        </div>
    </header>

    <main class="container">
        <section class="hero">
            <span class="kicker">WORK HUB · Федерация серверов</span>
            <h1>Сеть <span class="grad">NODES</span></h1>
            <p>Централизованный реестр серверов WORK (протокол <code>WORK-NODES-REGISTRY-v1</code>): организации публикуют узлы с публичным ключом Ed25519, Хаб выдаёт подписанную аттестацию <code>WORK-NODE-ATTEST-v1</code>, а подключение партнёров проходит через двусторонние заявки с автодобавлением в <code>/NODES</code>.</p>
        </section>

        <div class="stats-grid" id="statsGrid">
            <div class="card stat"><div class="stat-v" id="statTotal">—</div><div class="stat-l">узлов в реестре</div></div>
            <div class="card stat"><div class="stat-v" id="statPublic">—</div><div class="stat-l">публичных</div></div>
            <div class="card stat"><div class="stat-v" id="statInvite">—</div><div class="stat-l">по приглашению</div></div>
            <div class="card stat"><div class="stat-v" id="statPrivate">—</div><div class="stat-l">приватных</div></div>
            <div class="card stat"><div class="stat-v" id="statPending">—</div><div class="stat-l">заявок в ожидании</div></div>
            <div class="card stat"><div class="stat-v" id="statLinks">—</div><div class="stat-l">активных связей</div></div>
        </div>

        <section class="card" style="margin-top:16px">
            <div class="bar">
                <div class="search">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14 M20 20l-4-4"/></svg>
                    <input id="q" type="search" placeholder="Поиск по названию, origin, ИНН или ID узла…" autocomplete="off" />
                </div>
                <select id="selVisibility" style="max-width:220px">
                    <option value="">Все доступные узлы</option>
                    <option value="public">Публичные</option>
                    <option value="by_invite">По приглашению</option>
                </select>
                <button class="btn btn-primary" id="btnRefresh" type="button">↻ Обновить</button>
            </div>
            <div class="nodes-grid" id="nodesGrid">
                <div class="empty">Загрузка реестра серверов…</div>
            </div>
        </section>

        <div class="grid g2" style="margin-top:16px;align-items:start">
            <section class="card">
                <span class="kicker">Проверка аттестации</span>
                <h2 class="sec-title">Проверить подпись Ed25519</h2>
                <p class="muted small">Вставьте JSON аттестации (поле <code>attestation</code> узла или документ <code>WORK-NODE-ATTEST-v1</code>) и проверьте подпись корневого ключа Хаба <code>license.odant.org</code>.</p>
                <textarea id="attInput" rows="6" placeholder='{"protocol":"WORK-NODE-ATTEST-v1", ...}'></textarea>
                <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
                    <button class="btn btn-primary" id="btnVerify" type="button">Проверить подпись</button>
                    <button class="btn btn-ghost" id="btnClearAtt" type="button">Очистить</button>
                </div>
                <div id="verifyResult" class="verify-result"></div>
            </section>

            <section class="card">
                <span class="kicker">Как подключиться</span>
                <h2 class="sec-title">Подключение сервера к сети NODES</h2>
                <ol class="steps">
                    <li><b>Зарегистрируйте узел.</b> В WORK вашего сервера откройте <code>/NODES</code> и опубликуйте узел: <code>nodeId</code>, <code>origin</code>, публичный ключ Ed25519 и видимость <code>private</code> / <code>by_invite</code> / <code>public</code>.</li>
                    <li><b>Получите аттестацию Хаба.</b> Хаб подписывает ключ узла (протокол <code>WORK-NODE-ATTEST-v1</code>) — посторонний сервер не сможет подменить ключ.</li>
                    <li><b>Отправьте заявку партнёру.</b> В каталоге найдите нужную организацию и отправьте заявку на подключение с сообщением.</li>
                    <li><b>Подтвердите с обеих сторон.</b> После подтверждения связь активируется, а узел автоматически появляется в <code>/NODES</code> вашего WORK.</li>
                </ol>
                <div class="code" style="margin-top:10px">GET /api/network/servers?query=организация · GET /api/network/stats · GET /api/network/verify?attestation=…</div>
            </section>
        </div>
    </main>

    <footer class="site-footer">
        <div class="container footer-inner">
            <span>© ODANT-WORK · Реестр NODES WORK HUB</span>
            <span>Протокол <code>WORK-NODES-REGISTRY-v1</code> · <a id="footLink" href="https://work.odant.org/">work.odant.org</a></span>
        </div>
    </footer>`,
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
