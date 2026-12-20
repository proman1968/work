/**
 * Страница WORK HUB «Лендинг WORK» — $handler-страница.
 */
import { mountPage } from './page.js';

export default {
    label: "Лендинг WORK",
    title: "ODANT-WORK — учёт, документооборот, процессы и приватный ИИ в одном комплексе",
    description: "ODANT-WORK — программно-аппаратный комплекс на AMD Ryzen™ AI Max+ PRO 495: встроенная система учёта, документооборот, управление процессами, ИИ-консультант и мультиагентная система, работающие полностью внутри контура предприятия.",
    icon: "carbon:web-services",
    order: 30,
    public: true,
    component: {
        template: /* html */`<style>:host { display: block; height: 100vh; height: 100dvh; overflow-y: auto; overflow-x: hidden; }
/* ODANT-WORK · work.odant.org — стили витрины */

:host, :host([data-theme="dark"]) {
    --bg: #060814;
    --bg-2: #0a0f22;
    --panel: rgba(16, 22, 44, 0.66);
    --panel-strong: rgba(16, 22, 44, 0.9);
    --panel-solid: #10162c;
    --field: rgba(5, 8, 19, 0.72);
    --line: rgba(168, 150, 255, 0.14);
    --line-strong: rgba(168, 150, 255, 0.26);
    --text: #f1f0ff;
    --text-2: #c2bddc;
    --muted: #8c87a8;
    --brand: #7c3aed;
    --brand-2: #a855f7;
    --brand-3: #d8b4fe;
    --brand-ink: #ffffff;
    --ok: #22c55e;
    --warn: #f5b000;
    --danger: #f43f5e;
    --glow: rgba(124, 58, 237, 0.42);
    --shadow: 0 30px 80px -20px rgba(0, 0, 0, 0.65);
    --grid-line: rgba(168, 150, 255, 0.05);
    --m0: rgba(244, 63, 94, 0.22);
    --m1: #241a54;
    --m2: #33227a;
    --m3: #482fa8;
    --m4: #643fdb;
    --m5: #9a6bff;
    --map-stroke: rgba(6, 8, 20, 0.9);
    --map-empty: rgba(140, 130, 180, 0.14);
    color-scheme: dark;
}

:host([data-theme="light"]) {
    --bg: #f5f3ff;
    --bg-2: #ede9fe;
    --panel: rgba(255, 255, 255, 0.76);
    --panel-strong: rgba(255, 255, 255, 0.94);
    --panel-solid: #ffffff;
    --field: #ffffff;
    --line: rgba(76, 29, 149, 0.1);
    --line-strong: rgba(76, 29, 149, 0.2);
    --text: #140a24;
    --text-2: #3b2d55;
    --muted: #6b6480;
    --brand: #7c3aed;
    --brand-2: #9333ea;
    --brand-3: #6d28d9;
    --glow: rgba(124, 58, 237, 0.25);
    --shadow: 0 24px 60px -24px rgba(76, 29, 149, 0.2);
    --grid-line: rgba(76, 29, 149, 0.04);
    --m0: rgba(244, 63, 94, 0.2);
    --m1: #ede9fe;
    --m2: #ddd6fe;
    --m3: #c4b5fd;
    --m4: #a78bfa;
    --m5: #7c3aed;
    --map-stroke: #ffffff;
    --map-empty: rgba(100, 116, 139, 0.14);
    color-scheme: light;
}

* { box-sizing: border-box; }
:host { scroll-behavior: smooth; -webkit-text-size-adjust: 100%; }
:host {
    margin: 0;
    min-height: 100vh;
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 15px;
    line-height: 1.55;
    background: var(--bg);
    color: var(--text);
    overflow-x: hidden;
    -webkit-font-smoothing: antialiased;
    transition: background-color .35s ease, color .35s ease;
}
h1, h2, h3, h4, .display { font-family: "Manrope", "Inter", sans-serif; letter-spacing: -0.025em; }
a { color: var(--brand-2); text-decoration: none; }
a:hover { text-decoration: underline; }
button { font: inherit; color: inherit; }
::selection { background: var(--brand); color: #fff; }

/* ---------- Фон ---------- */
#bgCanvas { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 0; pointer-events: none; }
.bg-grid {
    position: fixed; inset: 0; z-index: 0; pointer-events: none;
    background-image:
        linear-gradient(var(--grid-line) 1px, transparent 1px),
        linear-gradient(90deg, var(--grid-line) 1px, transparent 1px);
    background-size: 56px 56px;
    mask-image: radial-gradient(ellipse 80% 60% at 50% 30%, #000 30%, transparent 85%);
}
.bg-aurora { position: fixed; inset: 0; z-index: 0; pointer-events: none; overflow: hidden; }
.bg-aurora i {
    position: absolute; width: 62vmax; height: 62vmax; border-radius: 50%;
    filter: blur(80px); opacity: .5; will-change: transform;
    animation: auroraDrift 38s ease-in-out infinite alternate;
}
.bg-aurora i:nth-child(1) { top: -24vmax; right: -14vmax; background: radial-gradient(circle, rgba(124, 58, 237, .38), transparent 65%); }
.bg-aurora i:nth-child(2) { bottom: -30vmax; left: -18vmax; background: radial-gradient(circle, rgba(168, 85, 247, .22), transparent 65%); animation-duration: 46s; animation-delay: -12s; }
.bg-aurora i:nth-child(3) { top: 30%; left: 35%; width: 44vmax; height: 44vmax; background: radial-gradient(circle, rgba(56, 189, 248, .08), transparent 65%); animation-duration: 54s; animation-delay: -24s; }
@keyframes auroraDrift {
    0% { transform: translate3d(0, 0, 0) scale(1); }
    50% { transform: translate3d(-6vmax, 4vmax, 0) scale(1.12); }
    100% { transform: translate3d(5vmax, -3vmax, 0) scale(.94); }
}
:host([data-theme="light"]) .bg-aurora i { opacity: .55; }
.bg-vignette {
    position: fixed; inset: 0; z-index: 1; pointer-events: none;
    background: radial-gradient(ellipse at 60% 35%, transparent 35%, color-mix(in srgb, var(--bg) 82%, transparent) 100%);
}

.shell { position: relative; z-index: 2; max-width: 1320px; margin: 0 auto; padding: 0 28px 48px; }

/* ---------- Шапка ---------- */
.topbar {
    position: sticky; top: 0; z-index: 30;
    margin: 0 -28px; padding: 12px 28px;
    display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 12px;
    background: color-mix(in srgb, var(--bg) 72%, transparent);
    backdrop-filter: blur(18px) saturate(140%);
    -webkit-backdrop-filter: blur(18px) saturate(140%);
    border-bottom: 1px solid var(--line);
}
.brand { display: flex; align-items: center; gap: 12px; cursor: pointer; background: none; border: 0; padding: 0; text-align: left; }
.brand img { width: 38px; height: 38px; filter: drop-shadow(0 4px 14px var(--glow)); transition: transform .5s cubic-bezier(.2,.8,.2,1); }
.brand:hover img { transform: rotate(-12deg) scale(1.06); }
.brand-name { font-family: "Manrope", sans-serif; font-weight: 800; font-size: 18px; letter-spacing: .01em; line-height: 1.1; }
.brand-name b { color: var(--brand-2); font-weight: 800; }
.brand-sub { font-size: 11px; color: var(--muted); letter-spacing: .02em; }

.tabs {
    position: relative; justify-self: center;
    display: flex; gap: 2px; padding: 4px;
    border-radius: 999px; border: 1px solid var(--line);
    background: color-mix(in srgb, var(--panel-solid) 55%, transparent);
    overflow-x: auto; scrollbar-width: none; max-width: 100%;
}
.tabs::-webkit-scrollbar { display: none; }
.tab {
    position: relative; z-index: 1; flex: none;
    padding: 7px 11px; border: 0; border-radius: 999px; background: none; cursor: pointer;
    font-size: 13px; font-weight: 600; color: var(--muted); white-space: nowrap;
    transition: color .25s ease;
}
.tab:hover { color: var(--text); }
.tab.active { color: var(--brand-ink); }
:host([data-theme="light"]) .tab.active { color: #fff; }
.tab .lock { font-size: 10px; margin-left: 4px; opacity: .8; }
.tab-ind {
    position: absolute; z-index: 0; top: 4px; bottom: 4px; left: 0; width: 0; border-radius: 999px;
    background: linear-gradient(135deg, var(--brand), #2563eb);
    box-shadow: 0 6px 20px -4px var(--glow), inset 0 1px 0 rgba(255,255,255,.25);
    transition: left .45s cubic-bezier(.2,.9,.2,1), width .45s cubic-bezier(.2,.9,.2,1);
}
.top-actions { display: flex; align-items: center; gap: 8px; }

/* ---------- Кнопки ---------- */
.btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    padding: 11px 20px; border-radius: 12px; border: 1px solid transparent; cursor: pointer;
    font-weight: 650; font-size: 14px; line-height: 1; white-space: nowrap;
    transition: transform .18s ease, box-shadow .25s ease, background .25s ease, border-color .25s ease, opacity .2s;
}
.btn:active { transform: translateY(1px) scale(.99); }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn svg { width: 17px; height: 17px; }
.btn-primary {
    color: #fff;
    background: linear-gradient(135deg, #00a3e0 0%, #1d6ff2 100%);
    box-shadow: 0 10px 30px -10px var(--glow), inset 0 1px 0 rgba(255,255,255,.28);
}
.btn-primary:hover:not(:disabled) { box-shadow: 0 16px 40px -10px var(--glow), inset 0 1px 0 rgba(255,255,255,.35); transform: translateY(-1px); }
.btn-ghost { background: color-mix(in srgb, var(--panel-solid) 60%, transparent); border-color: var(--line-strong); color: var(--text); }
.btn-ghost:hover:not(:disabled) { border-color: var(--brand); background: color-mix(in srgb, var(--brand) 10%, transparent); }
.btn-ok { color: #fff; background: linear-gradient(135deg, #16a34a, #059669); box-shadow: 0 10px 30px -12px rgba(34,197,94,.5); }
.btn-sm { padding: 8px 13px; font-size: 12.5px; border-radius: 10px; }
.btn-lg { padding: 15px 26px; font-size: 15px; border-radius: 14px; }
.icon-btn {
    width: 38px; height: 38px; padding: 0; border-radius: 11px;
    display: inline-grid; place-items: center; cursor: pointer;
    background: color-mix(in srgb, var(--panel-solid) 60%, transparent);
    border: 1px solid var(--line-strong); color: var(--text);
    transition: border-color .2s, transform .2s;
}
.icon-btn:hover { border-color: var(--brand); }
.icon-btn svg { width: 18px; height: 18px; }

/* ---------- Сцены (вкладки) ---------- */
.stage { display: none; padding-top: 34px; }
.stage.active { display: block; animation: stageIn .55s cubic-bezier(.2,.8,.2,1); }
@keyframes stageIn { from { opacity: 0; transform: translateY(14px); filter: blur(4px); } to { opacity: 1; transform: none; filter: none; } }
.stage > * + * { margin-top: 26px; }
.reveal { opacity: 0; transform: translateY(18px); transition: opacity .7s ease, transform .7s cubic-bezier(.2,.8,.2,1); }
.reveal.in { opacity: 1; transform: none; }

/* ---------- Типографика ---------- */
.kicker {
    display: inline-flex; align-items: center; gap: 10px;
    font-size: 12px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; color: var(--brand-2);
}
.kicker::before { content: ""; width: 22px; height: 1.5px; background: currentColor; border-radius: 2px; }
.pill {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 6px 12px 6px 8px; border-radius: 999px;
    border: 1px solid color-mix(in srgb, var(--brand) 38%, transparent);
    background: color-mix(in srgb, var(--brand) 10%, transparent);
    font-size: 12.5px; font-weight: 600; color: var(--text-2);
}
.pill .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 4px color-mix(in srgb, var(--ok) 22%, transparent); animation: pulseDot 2.2s infinite; }
@keyframes pulseDot { 50% { box-shadow: 0 0 0 7px transparent; } }
.h1 { margin: 18px 0 18px; font-size: clamp(2.2rem, 3.7vw, 3.55rem); line-height: 1.06; font-weight: 800; }
.grad { background: linear-gradient(100deg, var(--brand-2) 0%, #7aa7ff 50%, var(--brand-3) 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
.h2 { margin: 10px 0 8px; font-size: clamp(1.7rem, 2.8vw, 2.45rem); line-height: 1.12; font-weight: 800; }
.h3 { margin: 0 0 6px; font-size: 18px; font-weight: 750; }
.lead { font-size: 17px; line-height: 1.65; color: var(--text-2); max-width: 640px; margin: 0; }
.muted { color: var(--muted); }
.small { font-size: 12.5px; }
.sec-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 20px; flex-wrap: wrap; }
.sec-head p { margin: 0; max-width: 620px; color: var(--text-2); }

/* ---------- Карточки ---------- */
.card {
    position: relative; isolation: isolate;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 22px;
    padding: 26px;
    backdrop-filter: blur(22px) saturate(130%);
    -webkit-backdrop-filter: blur(22px) saturate(130%);
    box-shadow: var(--shadow);
}
.spot::after {
    content: ""; position: absolute; inset: 0; border-radius: inherit; z-index: -1; pointer-events: none;
    background: radial-gradient(420px circle at var(--mx, -999px) var(--my, -999px), color-mix(in srgb, var(--brand) 13%, transparent), transparent 60%);
    opacity: 0; transition: opacity .3s;
}
.spot:hover::after { opacity: 1; }
.spot:hover { border-color: var(--line-strong); }
.card-glow { border: 1px solid transparent; background: linear-gradient(var(--panel-strong), var(--panel-strong)) padding-box, conic-gradient(from var(--ang, 0deg), transparent 0deg, var(--brand) 60deg, transparent 140deg, #6d8dff 220deg, transparent 300deg) border-box; animation: spin 8s linear infinite; }
@property --ang { syntax: "<angle>"; initial-value: 0deg; inherits: false; }
@keyframes spin { to { --ang: 360deg; } }

.grid { display: grid; gap: 18px; }
.g2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.g3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.g4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
@media (max-width: 1080px) { .g4 { grid-template-columns: repeat(2, minmax(0, 1fr)); } .g3 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 680px) { .g2, .g3, .g4 { grid-template-columns: 1fr; } }

.ico {
    width: 44px; height: 44px; border-radius: 13px; display: grid; place-items: center; margin-bottom: 16px;
    color: var(--brand-2);
    background: linear-gradient(145deg, color-mix(in srgb, var(--brand) 22%, transparent), color-mix(in srgb, var(--brand) 4%, transparent));
    border: 1px solid color-mix(in srgb, var(--brand) 30%, transparent);
}
.ico svg { width: 22px; height: 22px; }
.tag {
    display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: .02em;
    background: color-mix(in srgb, var(--brand) 14%, transparent); color: var(--brand-2);
}
.tag.ok { background: color-mix(in srgb, var(--ok) 15%, transparent); color: var(--ok); }
.tag.bad { background: color-mix(in srgb, var(--danger) 15%, transparent); color: var(--danger); }
.list { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 9px; }
.list li { position: relative; padding-left: 26px; color: var(--text-2); font-size: 14px; }
.list li::before {
    content: ""; position: absolute; left: 0; top: 3px; width: 16px; height: 16px; border-radius: 50%;
    background: color-mix(in srgb, var(--brand) 18%, transparent) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%234cc3f0' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 12l5 5L20 7'/%3E%3C/svg%3E") center / 10px no-repeat;
}

/* ---------- Герой ---------- */
.hero { display: grid; grid-template-columns: 1.12fr .88fr; gap: 40px; align-items: center; min-height: calc(100vh - 220px); }
@media (max-width: 1000px) { .hero { grid-template-columns: 1fr; min-height: 0; } }
.hero-cta { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 30px; }
.trust { display: flex; gap: 22px; flex-wrap: wrap; margin-top: 30px; color: var(--muted); font-size: 13px; }
.trust span { display: inline-flex; align-items: center; gap: 8px; }
.trust svg { width: 16px; height: 16px; color: var(--ok); }

.showcase { position: relative; aspect-ratio: 1 / 1; max-width: 520px; width: 100%; justify-self: center; }
.showcase-ring { position: absolute; inset: 8%; border-radius: 50%; border: 1px dashed color-mix(in srgb, var(--brand) 30%, transparent); animation: rot 60s linear infinite; }
.showcase-ring.r2 { inset: 20%; border-style: solid; border-color: var(--line); animation-duration: 40s; animation-direction: reverse; }
@keyframes rot { to { transform: rotate(360deg); } }
.showcase-logo {
    position: absolute; inset: 27%;
    display: grid; place-items: center;
    filter: drop-shadow(0 30px 60px var(--glow));
    animation: floaty 7s ease-in-out infinite;
}
.showcase-logo img { width: 100%; height: 100%; object-fit: contain; }
@keyframes floaty { 50% { transform: translateY(-12px) rotate(1.5deg); } }
.chipf {
    position: absolute; padding: 10px 14px; border-radius: 14px;
    background: var(--panel-strong); border: 1px solid var(--line-strong);
    backdrop-filter: blur(16px); box-shadow: var(--shadow);
    font-size: 12px; color: var(--muted); line-height: 1.25;
    animation: floaty 6s ease-in-out infinite;
}
.chipf b { display: block; font-family: "Manrope", sans-serif; font-size: 20px; color: var(--text); letter-spacing: -.02em; }
.chipf.c1 { top: 6%; left: 0; animation-delay: -1s; }
.chipf.c2 { top: 16%; right: -2%; animation-delay: -2.5s; }
.chipf.c3 { bottom: 14%; left: -4%; animation-delay: -3.5s; }
.chipf.c4 { bottom: 4%; right: 6%; animation-delay: -4.5s; }

.kpis { display: grid; grid-template-columns: repeat(4, 1fr); border: 1px solid var(--line); border-radius: 22px; overflow: hidden; background: var(--panel); backdrop-filter: blur(20px); }
.kpi { padding: 24px 26px; border-right: 1px solid var(--line); }
.kpi:last-child { border-right: 0; }
.kpi b { display: block; font-family: "Manrope", sans-serif; font-size: clamp(1.8rem, 3vw, 2.6rem); font-weight: 800; letter-spacing: -.03em; line-height: 1.05; }
.kpi b small { font-size: .5em; color: var(--brand-2); margin-left: 4px; letter-spacing: 0; }
.kpi span { color: var(--muted); font-size: 13px; }
@media (max-width: 860px) { .kpis { grid-template-columns: repeat(2, 1fr); } .kpi:nth-child(2) { border-right: 0; } .kpi:nth-child(-n+2) { border-bottom: 1px solid var(--line); } }

.bento { display: grid; grid-template-columns: repeat(6, 1fr); gap: 18px; }
.bento > .card { grid-column: span 2; }
.bento > .card.wide { grid-column: span 3; }
@media (max-width: 1000px) { .bento > .card, .bento > .card.wide { grid-column: span 3; } }
@media (max-width: 680px) { .bento > .card, .bento > .card.wide { grid-column: span 6; } }

.spec-wrap { display: grid; grid-template-columns: .9fr 1.1fr; gap: 30px; align-items: center; }
@media (max-width: 900px) { .spec-wrap { grid-template-columns: 1fr; } }
.price-big { font-family: "Manrope", sans-serif; font-size: clamp(2.4rem, 4vw, 3.4rem); font-weight: 800; letter-spacing: -.035em; line-height: 1; margin: 12px 0 6px; }
.spec { display: grid; gap: 0; margin: 0; }
.spec div { display: grid; grid-template-columns: 170px 1fr; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
.spec div:last-child { border-bottom: 0; }
.spec dt { color: var(--muted); }
.spec dd { margin: 0; font-weight: 600; }
@media (max-width: 560px) { .spec div { grid-template-columns: 1fr; gap: 2px; } }

/* ---------- ИИ-агенты ---------- */
.agents-hero { display: grid; grid-template-columns: 1fr 1fr; gap: 30px; align-items: center; }
@media (max-width: 1000px) { .agents-hero { grid-template-columns: 1fr; } }
.mock {
    border-radius: 20px; overflow: hidden; border: 1px solid var(--line-strong);
    background: var(--panel-strong); box-shadow: var(--shadow); backdrop-filter: blur(20px);
}
.mock-bar { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--line); font-size: 13px; font-weight: 600; }
.mock-bar .dots { display: flex; gap: 6px; }
.mock-bar .dots i { width: 10px; height: 10px; border-radius: 50%; background: var(--line-strong); }
.mock-bar .help {
    margin-left: auto; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
    background: linear-gradient(135deg, var(--brand), #2563eb); color: #fff; font-weight: 800; font-size: 14px;
    box-shadow: 0 0 0 0 var(--glow); animation: helpPulse 2.4s infinite;
}
@keyframes helpPulse { 0% { box-shadow: 0 0 0 0 var(--glow); } 70% { box-shadow: 0 0 0 12px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
.mock-body { padding: 18px; display: grid; gap: 12px; min-height: 330px; align-content: start; }
.bubble { max-width: 86%; padding: 11px 14px; border-radius: 16px; font-size: 13.5px; line-height: 1.5; opacity: 0; transform: translateY(8px); animation: bubbleIn .5s forwards; }
.bubble.u { justify-self: end; color: #fff; background: linear-gradient(135deg, var(--brand), #2563eb); border-bottom-right-radius: 5px; }
.bubble.a { background: color-mix(in srgb, var(--panel-solid) 80%, transparent); border: 1px solid var(--line); border-bottom-left-radius: 5px; }
.bubble .tools { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.bubble .tools span { font-size: 11px; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--line-strong); color: var(--muted); }
@keyframes bubbleIn { to { opacity: 1; transform: none; } }
.wave { display: flex; align-items: center; gap: 3px; height: 26px; }
.wave i { width: 3px; border-radius: 3px; background: var(--brand-2); animation: wave 1.1s ease-in-out infinite; }
@keyframes wave { 0%, 100% { height: 5px; } 50% { height: 24px; } }

.orbit-wrap { display: grid; grid-template-columns: 1.1fr .9fr; gap: 26px; align-items: center; }
@media (max-width: 1000px) { .orbit-wrap { grid-template-columns: 1fr; } }
.orbit { width: 100%; max-width: 600px; justify-self: center; aspect-ratio: 1; }
.orbit .link { stroke: color-mix(in srgb, var(--brand) 35%, transparent); stroke-width: 1.2; stroke-dasharray: 3 6; animation: dash 1.8s linear infinite; }
.orbit .link.on { stroke: var(--brand-2); stroke-width: 2; stroke-dasharray: none; }
@keyframes dash { to { stroke-dashoffset: -18; } }
.orbit .node { cursor: pointer; }
.orbit .node circle { fill: var(--panel-solid); stroke: var(--line-strong); stroke-width: 1.5; transition: stroke .2s, fill .2s; }
.orbit .node:hover circle, .orbit .node.on circle { stroke: var(--brand-2); fill: color-mix(in srgb, var(--brand) 22%, var(--panel-solid)); }
.orbit .node text { fill: var(--text-2); font-size: 12px; font-weight: 600; font-family: "Inter", sans-serif; }
.orbit .node .num { fill: var(--brand-2); font-size: 13px; font-weight: 800; }
.orbit .core-ring { fill: none; stroke: color-mix(in srgb, var(--brand) 40%, transparent); stroke-width: 1; }
.orbit .pulse { fill: var(--brand-2); }
.agent-detail h3 { font-size: 24px; margin: 8px 0; }

.skills { display: flex; flex-wrap: wrap; gap: 8px; }
.skills span {
    padding: 8px 14px; border-radius: 999px; font-size: 13px; font-weight: 550;
    border: 1px solid var(--line-strong); background: color-mix(in srgb, var(--panel-solid) 50%, transparent);
    transition: border-color .2s, color .2s, transform .2s;
}
.skills span:hover { border-color: var(--brand); color: var(--brand-2); transform: translateY(-2px); }

/* ---------- Тарифы ---------- */
.tiers { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; align-items: stretch; }
@media (max-width: 980px) { .tiers { grid-template-columns: 1fr; } }
.tier { display: flex; flex-direction: column; }
.tier.featured { transform: translateY(-8px); }
.tier-price { font-family: "Manrope", sans-serif; font-size: 40px; font-weight: 800; letter-spacing: -.03em; margin: 14px 0 2px; }
.tier-price small { font-family: "Inter", sans-serif; font-size: 14px; font-weight: 500; color: var(--muted); letter-spacing: 0; }
.tier .react { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--ok); }
.tier .react svg { width: 16px; height: 16px; flex: none; }
.tier .list { flex: 1; margin-bottom: 22px; }
.ladder { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; align-items: end; }
.ladder div { border-radius: 12px; padding: 12px 10px; text-align: center; border: 1px solid var(--line); background: color-mix(in srgb, var(--panel-solid) 55%, transparent); transition: all .3s; }
.ladder div b { display: block; font-family: "Manrope", sans-serif; font-size: 20px; }
.ladder div span { font-size: 11.5px; color: var(--muted); }
.ladder div.on { border-color: var(--brand); background: color-mix(in srgb, var(--brand) 16%, transparent); box-shadow: 0 10px 30px -12px var(--glow); }
.ladder div.on b { color: var(--brand-2); }
@media (max-width: 680px) { .ladder { grid-template-columns: repeat(3, 1fr); } }

/* ---------- Формы ---------- */
.split { display: grid; grid-template-columns: 1.15fr .85fr; gap: 22px; align-items: start; }
@media (max-width: 960px) { .split { grid-template-columns: 1fr; } }
.field { display: grid; gap: 6px; margin-bottom: 14px; }
.field label { font-size: 12.5px; font-weight: 600; color: var(--muted); }
.row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 560px) { .row2 { grid-template-columns: 1fr; } }
input[type="text"], input[type="email"], input[type="number"], input[type="password"], select {
    width: 100%; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line-strong);
    background: var(--field); color: var(--text); font: inherit; font-size: 14px; outline: none;
    transition: border-color .2s, box-shadow .2s;
}
input:focus, select:focus { border-color: var(--brand); box-shadow: 0 0 0 4px color-mix(in srgb, var(--brand) 18%, transparent); }
input[type="range"] { width: 100%; accent-color: var(--brand); height: 28px; }
.seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; padding: 5px; border-radius: 14px; border: 1px solid var(--line); background: var(--field); }
.seg button { padding: 10px 8px; border: 0; border-radius: 10px; background: none; cursor: pointer; font-weight: 650; font-size: 13px; color: var(--muted); transition: all .2s; }
.seg button small { display: block; font-weight: 500; font-size: 11.5px; }
.seg button.on { background: linear-gradient(135deg, var(--brand), #2563eb); color: #fff; box-shadow: 0 8px 20px -10px var(--glow); }
.summary { position: sticky; top: 92px; }
.sum-total { font-family: "Manrope", sans-serif; font-size: clamp(2rem, 3.4vw, 2.8rem); font-weight: 800; letter-spacing: -.03em; line-height: 1.05; margin: 6px 0 2px; }
.sum-lines { display: grid; gap: 10px; margin: 18px 0; padding: 16px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: 13.5px; }
.sum-lines div { display: flex; justify-content: space-between; gap: 16px; }
.sum-lines span { color: var(--muted); }
.sum-lines b { text-align: right; }
.note { font-size: 13px; color: var(--text-2); line-height: 1.55; }
.status { margin-top: 12px; font-size: 13px; color: var(--text-2); }
.status a { font-weight: 700; }
.lock-card { display: grid; place-items: center; text-align: center; padding: 50px 26px; }

/* ---------- Франшиза и карта ---------- */
.stats { display: grid; grid-template-columns: repeat(5, 1fr); gap: 14px; }
@media (max-width: 1080px) { .stats { grid-template-columns: repeat(3, 1fr); } }
@media (max-width: 640px) { .stats { grid-template-columns: repeat(2, 1fr); } }
.stat { padding: 18px 20px; border-radius: 18px; border: 1px solid var(--line); background: var(--panel); backdrop-filter: blur(18px); }
.stat b { display: block; font-family: "Manrope", sans-serif; font-size: 26px; font-weight: 800; letter-spacing: -.02em; }
.stat span { font-size: 12.5px; color: var(--muted); }

.map-layout { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 18px; align-items: start; }
@media (max-width: 1100px) { .map-layout { grid-template-columns: 1fr; } }
.map-card { padding: 16px; }
.map-tools { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip {
    padding: 7px 12px; border-radius: 999px; border: 1px solid var(--line-strong); cursor: pointer;
    background: color-mix(in srgb, var(--panel-solid) 50%, transparent); font-size: 12.5px; font-weight: 600; color: var(--text-2);
    transition: all .2s;
}
.chip:hover { border-color: var(--brand); color: var(--text); }
.chip.on { background: var(--brand); border-color: var(--brand); color: #fff; }
.map-box {
    position: relative; border-radius: 16px; overflow: hidden; touch-action: none;
    background:
        radial-gradient(ellipse at 50% 40%, color-mix(in srgb, var(--brand) 7%, transparent), transparent 70%),
        color-mix(in srgb, var(--bg-2) 70%, transparent);
    border: 1px solid var(--line);
}
#russiaMapSvg { display: block; width: 100%; height: auto; aspect-ratio: 1000 / 551; cursor: grab; user-select: none; }
#russiaMapSvg.dragging { cursor: grabbing; }
.rg { fill: var(--map-empty); stroke: var(--map-stroke); stroke-width: .7; vector-effect: non-scaling-stroke; stroke-linejoin: round; cursor: pointer; transition: fill .35s ease, opacity .35s ease; }
.rg.l0 { fill: var(--m0); }
.rg.l1 { fill: var(--m1); }
.rg.l2 { fill: var(--m2); }
.rg.l3 { fill: var(--m3); }
.rg.l4 { fill: var(--m4); }
.rg.l5 { fill: var(--m5); }
.rg.dim { opacity: .22; }
.rg-hover { fill: color-mix(in srgb, #ffffff 22%, transparent); stroke: #fff; stroke-width: 1.6; vector-effect: non-scaling-stroke; pointer-events: none; }
:host([data-theme="light"]) .rg-hover { fill: color-mix(in srgb, var(--brand) 25%, transparent); stroke: #0a1220; }
.rg-sel { fill: color-mix(in srgb, var(--warn) 40%, transparent); stroke: var(--warn); stroke-width: 2.2; vector-effect: non-scaling-stroke; pointer-events: none; filter: drop-shadow(0 0 6px color-mix(in srgb, var(--warn) 70%, transparent)); }
.map-dot { fill: var(--m5); stroke: var(--map-stroke); stroke-width: 1; vector-effect: non-scaling-stroke; cursor: pointer; }
.map-dot.l0 { fill: var(--danger); }
.map-label { fill: var(--text); font-family: "Inter", sans-serif; font-weight: 600; text-anchor: middle; pointer-events: none; paint-order: stroke; stroke: var(--bg); stroke-width: 3px; stroke-linejoin: round; transition: opacity .3s; }
.map-labels { opacity: 0; transition: opacity .35s; }
.map-labels.show { opacity: 1; }
.hq-pin { pointer-events: none; }
.hq-pin .halo { fill: var(--warn); opacity: .25; animation: halo 2.4s ease-out infinite; transform-box: fill-box; transform-origin: center; }
@keyframes halo { from { transform: scale(.6); opacity: .5; } to { transform: scale(2.4); opacity: 0; } }
.sel-pin .halo { fill: var(--warn); animation: halo 1.8s ease-out infinite; transform-box: fill-box; transform-origin: center; }
.map-zoom { position: absolute; right: 12px; top: 12px; display: grid; gap: 6px; }
.map-zoom .icon-btn { width: 34px; height: 34px; background: var(--panel-strong); backdrop-filter: blur(10px); }
.map-legend { position: absolute; left: 14px; bottom: 12px; padding: 10px 12px; border-radius: 12px; background: var(--panel-strong); border: 1px solid var(--line); backdrop-filter: blur(10px); font-size: 11.5px; color: var(--muted); }
.legend-bar { display: flex; gap: 2px; margin: 6px 0 4px; }
.legend-bar i { width: 26px; height: 8px; border-radius: 2px; }
.legend-scale { display: flex; justify-content: space-between; gap: 8px; }
.map-tip {
    position: absolute; z-index: 5; pointer-events: none; min-width: 190px;
    padding: 11px 13px; border-radius: 12px; background: var(--panel-solid); border: 1px solid var(--line-strong);
    box-shadow: var(--shadow); font-size: 12.5px; opacity: 0; transform: translateY(4px); transition: opacity .15s, transform .15s;
}
.map-tip.show { opacity: 1; transform: none; }
.map-tip b { display: block; font-size: 13.5px; margin-bottom: 4px; }
.map-tip .r { display: flex; justify-content: space-between; gap: 12px; color: var(--muted); }
.map-tip .r em { font-style: normal; color: var(--text); font-weight: 600; }
.map-hint { font-size: 12px; color: var(--muted); margin-top: 10px; display: flex; gap: 16px; flex-wrap: wrap; }

.reg-panel { position: sticky; top: 92px; }
.reg-name { font-size: 24px; margin: 8px 0 2px; line-height: 1.15; }
.vacancy { display: flex; align-items: center; gap: 18px; margin: 18px 0; padding: 16px; border-radius: 16px; background: color-mix(in srgb, var(--panel-solid) 60%, transparent); border: 1px solid var(--line); }
.ringp { width: 76px; height: 76px; flex: none; }
.ringp circle { fill: none; stroke-width: 8; }
.ringp .bg { stroke: var(--line-strong); }
.ringp .fg { stroke: var(--ok); stroke-linecap: round; transition: stroke-dashoffset .6s cubic-bezier(.2,.8,.2,1); transform: rotate(-90deg); transform-origin: center; }
.ringp text { fill: var(--text); font-family: "Manrope", sans-serif; font-weight: 800; font-size: 20px; text-anchor: middle; dominant-baseline: central; }
.kv { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 16px; }
.kv div { padding: 11px 13px; border-radius: 13px; border: 1px solid var(--line); }
.kv span { display: block; font-size: 11.5px; color: var(--muted); }
.kv b { font-size: 15px; }

.table-wrap { max-height: 520px; overflow: auto; border-radius: 16px; border: 1px solid var(--line); }
table.t { width: 100%; border-collapse: collapse; font-size: 13.5px; }
.t th, .t td { padding: 12px 14px; text-align: left; border-bottom: 1px solid var(--line); white-space: nowrap; }
.t th { position: sticky; top: 0; z-index: 1; background: var(--panel-solid); color: var(--muted); font-size: 11.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; cursor: pointer; user-select: none; }
.t th.num, .t td.num { text-align: right; }
.t th .arr { opacity: .4; margin-left: 4px; }
.t th.sorted .arr { opacity: 1; color: var(--brand-2); }
.t tbody tr { cursor: pointer; transition: background .15s; }
.t tbody tr:hover { background: color-mix(in srgb, var(--brand) 7%, transparent); }
.t tbody tr.on { background: color-mix(in srgb, var(--warn) 12%, transparent); }
.bar { display: inline-flex; align-items: center; gap: 10px; }
.bar i { display: block; width: 80px; height: 6px; border-radius: 6px; background: var(--line-strong); overflow: hidden; }
.bar i::after { content: ""; display: block; height: 100%; width: var(--p, 0%); background: linear-gradient(90deg, var(--ok), #86efac); border-radius: 6px; }
.bar.zero i::after { background: var(--danger); width: 100%; opacity: .5; }

.calc-out { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 14px; }
.calc-out div { padding: 14px; border-radius: 14px; border: 1px solid var(--line); background: color-mix(in srgb, var(--panel-solid) 50%, transparent); }
.calc-out b { display: block; font-family: "Manrope", sans-serif; font-size: 22px; }
.calc-out span { font-size: 12px; color: var(--muted); }
@media (max-width: 640px) { .calc-out { grid-template-columns: 1fr; } }

/* ---------- Поддержка ---------- */
.console { font-family: ui-monospace, "JetBrains Mono", Consolas, monospace; font-size: 12.5px; white-space: pre-wrap; background: var(--field); border: 1px solid var(--line); border-radius: 14px; padding: 14px; min-height: 180px; max-height: 300px; overflow: auto; color: var(--text-2); }
.channels { display: flex; gap: 8px; }
.contact-row { display: flex; gap: 14px; align-items: flex-start; padding: 12px 0; border-bottom: 1px solid var(--line); }
.contact-row:last-child { border-bottom: 0; }
.contact-row svg { width: 20px; height: 20px; color: var(--brand-2); flex: none; margin-top: 2px; }

/* ---------- ИИ-агент сервера (виджет) ---------- */
.ai-fab {
    position: fixed; right: max(16px, env(safe-area-inset-right, 0px)); bottom: max(16px, env(safe-area-inset-bottom, 0px)); z-index: 50;
    display: flex; align-items: center; gap: 10px; padding: 8px 18px 8px 8px; border-radius: 999px; cursor: pointer;
    border: 1px solid color-mix(in srgb, var(--brand) 50%, transparent);
    background: var(--panel-strong); backdrop-filter: blur(16px);
    box-shadow: 0 18px 50px -14px var(--glow); font-weight: 700; font-size: 14px;
    transition: transform .2s;
}
.ai-fab:hover { transform: translateY(-2px); }
.ai-fab img { width: 36px; height: 36px; }
.ai-fab .live { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 10px var(--ok); }
.ai-drawer {
    position: fixed; right: max(16px, env(safe-area-inset-right, 0px)); bottom: calc(76px + env(safe-area-inset-bottom, 0px)); z-index: 50; width: 410px; max-width: calc(100vw - 24px);
    height: 580px; max-height: calc(100dvh - 104px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
    display: flex; flex-direction: column; overflow: hidden;
    border-radius: 22px; border: 1px solid var(--line-strong); background: var(--panel-strong);
    backdrop-filter: blur(24px) saturate(140%); box-shadow: 0 40px 100px -20px rgba(0,0,0,.6);
    opacity: 0; transform: translateY(16px) scale(.98); pointer-events: none; transition: opacity .25s, transform .3s cubic-bezier(.2,.8,.2,1);
}
.ai-drawer.open { opacity: 1; transform: none; pointer-events: auto; }
.ai-head { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border-bottom: 1px solid var(--line); }
.ai-head img { width: 34px; height: 34px; }
.ai-head b { display: block; font-size: 14px; }
.ai-head span { font-size: 12px; color: var(--ok); }
.ai-head .icon-btn { margin-left: auto; width: 32px; height: 32px; }
.ai-msgs { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.msg { max-width: 88%; padding: 11px 14px; border-radius: 16px; font-size: 13.5px; line-height: 1.55; white-space: pre-wrap; word-wrap: break-word; }
.msg.bot { align-self: flex-start; background: color-mix(in srgb, var(--panel-solid) 85%, transparent); border: 1px solid var(--line); border-bottom-left-radius: 5px; }
.msg.me { align-self: flex-end; color: #fff; background: linear-gradient(135deg, var(--brand), #2563eb); border-bottom-right-radius: 5px; }
.typing { display: inline-flex; gap: 4px; }
.typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); animation: typ 1.2s infinite; }
.typing i:nth-child(2) { animation-delay: .15s; }
.typing i:nth-child(3) { animation-delay: .3s; }
@keyframes typ { 0%, 60%, 100% { opacity: .3; transform: none; } 30% { opacity: 1; transform: translateY(-3px); } }
.ai-sugg { display: flex; gap: 6px; padding: 8px 12px; overflow-x: auto; border-top: 1px solid var(--line); scrollbar-width: none; }
.ai-sugg button { flex: none; padding: 6px 11px; border-radius: 999px; border: 1px solid var(--line-strong); background: none; cursor: pointer; font-size: 12px; color: var(--text-2); }
.ai-sugg button:hover { border-color: var(--brand); color: var(--text); }
.ai-input { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--line); }
.ai-input input { border-radius: 999px; }
.ai-input .btn { border-radius: 999px; width: 44px; padding: 0; }
:host([data-stage="admin"]) .ai-fab { display: none; }

/* ---------- Админка с левой вкладкой ИИ-агента ---------- */
.admin-workspace { display: grid; grid-template-columns: 380px minmax(0, 1fr); gap: 20px; align-items: start; width: 100%; }
.admin-workspace.only-agent { grid-template-columns: minmax(0, 1fr); }
.admin-workspace.only-agent .admin-main { display: none; }
.admin-left { position: sticky; top: 88px; display: grid; gap: 14px; min-width: 0; }
.admin-workspace.only-agent .admin-left { position: static; }
.admin-nav {
    display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 8px;
    border-radius: 18px; border: 1px solid var(--line); background: var(--panel);
    backdrop-filter: blur(18px);
}
.adm-tab {
    display: flex; align-items: center; gap: 8px; padding: 10px 12px; border: 1px solid transparent;
    border-radius: 12px; background: none; cursor: pointer; font: inherit; font-size: 12.5px; font-weight: 650;
    color: var(--text-2); text-align: left; transition: all .2s; min-width: 0;
}
.adm-tab span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.adm-tab svg { width: 16px; height: 16px; flex: none; color: var(--brand-2); }
.adm-tab:hover { background: color-mix(in srgb, var(--brand) 10%, transparent); color: var(--text); }
.adm-tab.on {
    background: linear-gradient(135deg, var(--brand), #2563eb); color: #fff;
    box-shadow: 0 10px 24px -10px var(--glow);
}
.adm-tab.on svg { color: #fff; }
.adm-tab .live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 8px var(--ok); margin-left: auto; flex: none; }
.adm-agent-card { padding: 16px; display: flex; flex-direction: column; min-width: 0; overflow: hidden; border-color: color-mix(in srgb, var(--brand) 38%, var(--line)); }
.adm-ai-msgs {
    padding: 12px; border-radius: 14px; border: 1px solid var(--line);
    background: color-mix(in srgb, var(--bg-2) 60%, transparent);
    min-height: 290px; max-height: 410px; overflow-x: hidden;
}
.admin-workspace.only-agent .adm-ai-msgs { min-height: 420px; max-height: 560px; }
.admin-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; min-width: 0; width: 100%; }
.admin-main > .card { min-width: 0; overflow: hidden; }
.admin-main .g4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 1120px) {
    .admin-workspace { grid-template-columns: minmax(0, 1fr); }
    .admin-left { position: static; }
}

/* ---------- Двухколоночная навигация по разделам (эталон Скрина 1: Личный кабинет и Админ-панель) ---------- */
.sec-layout {
    display: grid;
    grid-template-columns: 230px minmax(0, 1fr);
    gap: 28px;
    align-items: start;
    margin-top: 4px;
}
@media (max-width: 920px) {
    .sec-layout { grid-template-columns: 1fr; gap: 16px; }
}
.sec-nav {
    display: flex;
    flex-direction: column;
    gap: 4px;
    position: sticky;
    top: 84px;
}
.sec-nav-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 9px 14px;
    border-radius: 8px;
    border: 1.5px solid transparent;
    background: transparent;
    color: var(--text-2);
    font-size: 14px;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background .15s ease, border-color .15s ease, color .15s ease;
}
.sec-nav-item:hover {
    background: color-mix(in srgb, var(--brand) 6%, transparent);
    color: var(--text);
}
.sec-nav-item.active {
    border-color: #3b82f6;
    background: rgba(59, 130, 246, 0.08);
    color: #1d4ed8;
    font-weight: 600;
}
:host([data-theme="dark"]) .sec-nav-item.active {
    border-color: #3b82f6;
    background: rgba(59, 130, 246, 0.16);
    color: #60a5fa;
}
.sec-nav-sep {
    height: 1px;
    background: var(--line);
    margin: 6px 4px;
}
.sec-main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
}
.sec-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    min-height: 36px;
}
.sec-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--text);
}
.sec-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
}
.sec-controls input[type="text"],
.sec-controls input[type="search"],
.sec-controls select {
    width: auto !important;
    min-width: 0;
    height: 34px;
    padding: 6px 12px;
    font-size: 13px;
    border-radius: 8px;
    border: 1px solid var(--line-strong);
    background: var(--panel-solid);
    color: var(--text);
}
.sec-controls input[type="search"],
.sec-controls input[type="text"] {
    width: 230px !important;
}
.sec-controls select {
    width: 185px !important;
}
.sec-controls .btn {
    height: 34px;
    padding: 0 13px;
    font-size: 13px;
    border-radius: 8px;
}
.sec-box {
    background: var(--panel-solid);
    border: 1px solid var(--line-strong);
    border-radius: 12px;
    padding: 16px 20px;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    max-width: 100%;
    box-sizing: border-box;
}
.req-subgrid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
}
.inv-grid {
    display: grid;
    grid-template-columns: 2fr 1fr 1fr 2fr auto;
    gap: 8px;
    align-items: end;
}
@media (max-width: 768px) {
    .req-subgrid,
    .inv-grid {
        grid-template-columns: 1fr;
    }
    .sec-box {
        padding: 12px 14px;
    }
}
.sec-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13.5px;
}
.sec-table th,
.sec-table td {
    padding: 10px 10px;
    text-align: left;
    border-bottom: 1px solid var(--line);
    vertical-align: middle;
    white-space: normal;
    word-break: break-word;
}
.sec-table th {
    color: var(--muted);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: .05em;
    text-transform: uppercase;
    padding-top: 4px;
    padding-bottom: 8px;
}
.sec-table tbody tr:last-child td {
    border-bottom: 0;
}
.sec-table tbody tr:hover {
    background: color-mix(in srgb, var(--brand) 4%, transparent);
}
.sec-item {
    padding: 14px 0;
    border-bottom: 1px solid var(--line);
}
.sec-item:first-child { padding-top: 2px; }
.sec-item:last-child { border-bottom: 0; padding-bottom: 2px; }

/* ---------- Раскрывающиеся панели (аккордеоны) клиентов и франчайзеров в /admin ---------- */
.adm-acc-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
}
.adm-acc-card {
    background: var(--panel-solid);
    border: 1px solid var(--line-strong);
    border-radius: 12px;
    overflow: hidden;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
    transition: border-color .15s ease, box-shadow .15s ease;
}
.adm-acc-card.open {
    border-color: color-mix(in srgb, #3b82f6 50%, var(--line-strong));
    box-shadow: 0 3px 10px rgba(15, 23, 42, 0.06);
}
.adm-acc-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 13px 18px;
    cursor: pointer;
    user-select: none;
    transition: background .15s ease;
    flex-wrap: wrap;
}
.adm-acc-head:hover {
    background: color-mix(in srgb, var(--brand) 4%, transparent);
}
.adm-acc-ident {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
}
.adm-acc-chev {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--brand) 8%, transparent);
    color: var(--text-2);
    font-size: 11px;
    font-weight: 700;
    transition: transform .18s ease, background .15s ease, color .15s ease;
    flex-shrink: 0;
}
.adm-acc-card.open .adm-acc-chev {
    transform: rotate(90deg);
    background: rgba(59, 130, 246, 0.14);
    color: #2563eb;
}
:host([data-theme="dark"]) .adm-acc-card.open .adm-acc-chev {
    color: #60a5fa;
}
.adm-acc-email {
    font-weight: 700;
    font-size: 14.5px;
    color: var(--text);
    word-break: break-all;
}
.adm-acc-sub {
    font-size: 12.5px;
    color: var(--muted);
    margin-top: 2px;
}
.adm-acc-badges {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
}
.adm-acc-body {
    display: none;
    border-top: 1px solid var(--line);
    padding: 14px 18px 16px;
}
.adm-acc-card.open .adm-acc-body {
    display: block;
}
.adm-profile-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding: 10px 14px;
    margin-bottom: 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: color-mix(in srgb, var(--brand) 3%, var(--panel));
    font-size: 12.5px;
}
.adm-profile-meta {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
    color: var(--text-2);
}
.adm-profile-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
}

/* ---------- Горизонтальные формы настроек в /admin (SMTP, ЮKassa, Боты, Реквизиты оферты) ---------- */
.adm-form-grid {
    display: flex;
    flex-direction: column;
    gap: 12px;
}
.adm-form-row {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr);
    align-items: center;
    gap: 16px;
}
@media (max-width: 720px) {
    .adm-form-row {
        grid-template-columns: 1fr;
        gap: 6px;
    }
}
.adm-form-label {
    font-size: 13.5px;
    color: var(--text-2);
    font-weight: 500;
}
.adm-preset-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 6px;
}
.adm-preset-btn {
    padding: 5px 12px;
    border-radius: 8px;
    border: 1px solid var(--line-strong);
    background: var(--panel);
    color: var(--text);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: border-color .15s ease, background .15s ease;
}
.adm-preset-btn:hover {
    border-color: #3b82f6;
    background: color-mix(in srgb, #3b82f6 8%, var(--panel));
}

/* ---------- Оферта и вход администратора ---------- */
.oferta-banner {
    padding: 16px 22px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    border-color: color-mix(in srgb, var(--brand) 35%, var(--line));
}
.oferta-banner.signed {
    border-color: color-mix(in srgb, var(--ok) 45%, var(--line));
    background: linear-gradient(135deg, color-mix(in srgb, var(--ok) 8%, var(--panel)), var(--panel));
}
.oferta-check-box {
    margin-top: 6px;
    padding: 12px 14px;
    border-radius: 14px;
    border: 1px solid var(--line-strong);
    background: color-mix(in srgb, var(--brand) 8%, var(--field));
}
.oferta-check-label {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    font-size: 13px;
    line-height: 1.45;
    cursor: pointer;
    color: var(--text-2);
}
.oferta-check-label input[type="checkbox"] {
    width: 18px;
    height: 18px;
    margin-top: 2px;
    accent-color: var(--brand);
    flex-shrink: 0;
}
.oferta-scroll {
    max-height: 56vh;
    overflow-y: auto;
    padding: 16px;
    border-radius: 14px;
    border: 1px solid var(--line);
    background: var(--field);
    display: grid;
    gap: 14px;
}
.oferta-sec h4 {
    margin: 0 0 6px;
    font-size: 14px;
    color: var(--brand-2);
}
.oferta-sec p {
    margin: 0;
    font-size: 13px;
    line-height: 1.6;
    color: var(--text-2);
}
.admin-auth-gate {
    position: relative;
    z-index: 10;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
}
.admin-login-card {
    width: 100%;
    max-width: 460px;
}

/* ---------- Модальное окно ---------- */
.modal {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow-y: auto;
    padding: max(12px, env(safe-area-inset-top, 0px)) max(12px, env(safe-area-inset-right, 0px)) max(12px, env(safe-area-inset-bottom, 0px)) max(12px, env(safe-area-inset-left, 0px));
    background: rgba(2, 4, 10, .6);
    backdrop-filter: blur(10px);
    opacity: 0;
    pointer-events: none;
    transition: opacity .25s;
    box-sizing: border-box;
}
.modal.open { opacity: 1; pointer-events: auto; }
.modal .card {
    width: 100%;
    max-width: 460px;
    max-height: calc(100dvh - 24px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
    overflow-y: auto;
    overscroll-behavior: contain;
    box-sizing: border-box;
    margin: auto;
    transform: translateY(10px) scale(.98);
    transition: transform .3s cubic-bezier(.2,.8,.2,1);
}
.modal.open .card { transform: none; }
.modal-head { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 14px; margin-bottom: 14px; }
.modal-head img { width: 42px; height: 42px; flex-shrink: 0; }
.modal-head > div { min-width: 0; flex: 1 1 180px; }

/* ---------- Интерактивный плеер презентации ---------- */
.pres-modal { padding: 14px; background: rgba(2, 5, 12, .82); }
.pres-modal .pres-card {
    max-width: 1320px;
    width: min(1320px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    padding: 14px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow: hidden;
}
.pres-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
}
.pres-title-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
}
.pres-title-wrap img { width: 34px; height: 34px; }
.pres-title-wrap b { display: block; font-size: 15px; line-height: 1.2; }
.pres-title-wrap span { display: block; font-size: 12px; }
.pres-sections { display: flex; gap: 6px; flex-wrap: wrap; }
.pres-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pres-stage {
    width: 100%;
    aspect-ratio: 297 / 167;
    max-height: calc(100dvh - 150px);
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid var(--line-strong);
    background: #060d18;
    position: relative;
}
.pres-stage iframe {
    width: 100%;
    height: 100%;
    border: 0;
    display: block;
}
.pres-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
}
.pres-counter {
    font-size: 13px;
    font-weight: 700;
    min-width: 92px;
    text-align: center;
}
.pres-dots {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
}
.pres-dot {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    border: 1px solid var(--line-strong);
    background: color-mix(in srgb, var(--panel-solid) 60%, transparent);
    color: var(--text-2);
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    transition: all .15s;
}
.pres-dot:hover { border-color: var(--brand); color: var(--text); }
.pres-dot.on {
    background: linear-gradient(135deg, var(--brand), #2563eb);
    border-color: var(--brand);
    color: #fff;
}

/* ---------- Подвал ---------- */
.footer { margin-top: 70px; padding-top: 34px; border-top: 1px solid var(--line); display: grid; grid-template-columns: 1.3fr 1fr 1fr; gap: 30px; font-size: 13px; color: var(--muted); }
.footer h4 { margin: 0 0 10px; color: var(--text); font-size: 14px; }
.footer p { margin: 4px 0; }
.footer .brand-name { color: var(--text); }
.footer-bottom { margin-top: 26px; display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
@media (max-width: 860px) { .footer { grid-template-columns: 1fr; } }

@media (max-width: 1400px) {
    .brand-sub { display: none; }
}
@media (max-width: 1180px) {
    .topbar { grid-template-columns: auto 1fr; }
    .tabs { grid-column: 1 / -1; grid-row: 2; justify-self: stretch; }
    .brand-sub { display: none; }
}
@media (max-width: 640px) {
    .shell { padding: 0 max(12px, env(safe-area-inset-right, 0px)) max(40px, env(safe-area-inset-bottom, 0px)) max(12px, env(safe-area-inset-left, 0px)); }
    .topbar { margin: 0 -12px; padding: max(10px, env(safe-area-inset-top, 0px)) 12px 10px; }
    .top-actions { gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .top-actions .btn-primary { padding: 7px 11px; font-size: 12px; }
    .ai-fab span.t { display: none; }
    .ai-fab { padding: 6px; }
}
@media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; }
}

/* ---------- WORK HUB: новый первый экран, виджеты экосистемы и ссылки ---------- */
.topbar .tabs .hub-link {
    text-decoration: none;
    color: var(--text-2);
    display: inline-flex;
    align-items: center;
    white-space: nowrap;
}
.topbar .tabs .hub-link:hover { color: var(--text); }
.hub-hero {
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(300px, 0.85fr);
    gap: 22px;
    align-items: stretch;
    margin: 10px 0 22px;
}
.hub-hero-main {
    position: relative;
    padding: 30px 30px 26px;
    border-radius: 24px;
    border: 1px solid var(--line-strong);
    background:
        radial-gradient(60% 80% at 100% 0%, rgba(168, 85, 247, .22), transparent 65%),
        radial-gradient(50% 60% at 0% 100%, rgba(56, 189, 248, .12), transparent 70%),
        var(--panel);
    box-shadow: var(--shadow);
    overflow: hidden;
}
.hub-hero-title {
    font-family: "Manrope", "Inter", sans-serif;
    font-size: clamp(2rem, 3.6vw, 3.1rem);
    line-height: 1.08;
    letter-spacing: -0.035em;
    margin: 10px 0 14px;
}
.hub-hero-main .lead { font-size: 15.5px; color: var(--text-2); margin: 0 0 20px; max-width: 660px; }
.hub-hero-cta { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 22px; }
.hub-hero-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    padding-top: 18px;
    border-top: 1px solid var(--line);
}
.hub-hero-stats div { display: flex; flex-direction: column; gap: 2px; }
.hub-hero-stats b { font-family: "Manrope", sans-serif; font-size: 20px; letter-spacing: -0.02em; color: var(--text); }
.hub-hero-stats span { font-size: 11.5px; color: var(--muted); line-height: 1.3; }
.hub-hero-aside { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.hub-widget {
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    border-radius: 20px;
    border: 1px solid var(--line-strong);
    background: var(--panel);
    backdrop-filter: blur(14px);
    overflow: hidden;
    min-height: 0;
}
.hub-widget-head {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 12px 16px;
    font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase;
    color: var(--text-2);
    border-bottom: 1px solid var(--line);
    background: color-mix(in srgb, var(--panel-strong) 65%, transparent);
}
.hub-widget-head a { font-size: 12px; text-transform: none; letter-spacing: 0; font-weight: 600; }
.hub-widget-body { padding: 12px 16px 14px; flex: 1 1 auto; }
.hub-widget-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.hub-widget-list li {
    display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: center;
    font-size: 13px;
}
.hub-widget-list b { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.hub-kind {
    font-size: 10px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase;
    padding: 2px 7px; border-radius: 999px;
    color: var(--brand-3);
    background: color-mix(in srgb, var(--brand) 18%, transparent);
    border: 1px solid color-mix(in srgb, var(--brand) 35%, transparent);
    white-space: nowrap;
}
.hub-price { font-size: 12px; color: var(--ok); font-weight: 700; white-space: nowrap; }
.hub-stats-mini { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.hub-stats-mini div { display: flex; flex-direction: column; gap: 2px; }
.hub-stats-mini b { font-family: "Manrope", sans-serif; font-size: 22px; letter-spacing: -0.02em; }
.hub-stats-mini span { font-size: 11px; color: var(--muted); line-height: 1.3; }
.hub-skeleton { font-size: 12.5px; color: var(--muted); padding: 6px 0; }
.hub-ecosystem {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
    margin: 0 0 24px;
}
.hub-ecosystem .card { display: flex; flex-direction: column; gap: 8px; }
.hub-ecosystem .h3 { margin: 0; font-size: 20px; }
.hub-ecosystem .btn { align-self: flex-start; margin-top: auto; }
@media (max-width: 1040px) {
    .hub-hero { grid-template-columns: 1fr; }
    .hub-hero-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .hub-ecosystem { grid-template-columns: 1fr; }
}
@media (max-width: 720px) {
    .topbar { grid-template-columns: 1fr; }
    .topbar .tabs { overflow-x: auto; }
    .hub-hero-main { padding: 22px 18px; }
}</style>
<div class="bg-aurora" aria-hidden="true"><i></i><i></i><i></i></div>
    <canvas id="bgCanvas" aria-hidden="true"></canvas>
    <div class="bg-grid" aria-hidden="true"></div>
    <div class="bg-vignette" aria-hidden="true"></div>

    <div class="shell">
        <header class="topbar">
            <button class="brand" data-stage="product" aria-label="ODANT-WORK — на главную">
                <img src="./assets/odant-logo.png" alt="ODANT">
                <span>
                    <span class="brand-name">ODANT<b>·</b>WORK</span><br>
                    <span class="brand-sub">учёт · документооборот · процессы · приватный ИИ</span>
                </span>
            </button>

            <nav class="tabs" id="tabs" aria-label="Разделы">
                <span class="tab-ind" id="tabInd"></span>
                <button class="tab active" data-stage="product">О платформе</button>
                <button class="tab" data-stage="clients">Тарифы и ПАК</button>
                <button class="tab" data-stage="franchise">Франшиза</button>
                <a class="tab hub-link" id="linkMarket" href="https://license.odant.org/">Маркетплейс</a>
                <a class="tab hub-link" id="linkNodes" href="https://license.odant.org/">Сеть NODES</a>
            </nav>

            <div class="top-actions">
                <a class="btn btn-ghost btn-sm hub-link" id="linkCabinet" href="https://license.odant.org/" style="text-decoration:none">Личный кабинет</a>
                <button class="icon-btn" id="btnTheme" title="Светлая / тёмная тема" aria-label="Переключить тему"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8 M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4"/></svg></button>
                <button class="btn btn-primary btn-sm" id="btnAuth" data-action="auth"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8 M4 21a8 8 0 0 1 16 0"/></svg><span id="btnAuthText">Войти / Регистрация</span></button>
            </div>
        </header>

        <!-- ============ О ПЛАТФОРМЕ (чистое описание без визуального шума) ============ -->
        <section class="stage active" id="stage-product">
            <div class="hub-hero">
                <div class="hub-hero-main">
                    <span class="kicker">Экосистема ODANT-WORK · WORK HUB</span>
                    <h1 class="hub-hero-title">Одна платформа. <span class="grad">Приватный ИИ</span>, Маркетплейс и сеть серверов</h1>
                    <p class="lead">ODANT-WORK — учёт, документооборот, процессы и приватный ИИ в контуре предприятия. Вокруг платформы работает единая экосистема: <b>Маркетплейс</b> из 7 видов товаров, <b>сеть серверов NODES</b> с подписанной Ed25519-аттестацией и <b>4 автономные ИИ-роли</b> операторов Хаба.</p>
                    <div class="hub-hero-cta">
                        <button type="button" class="btn btn-primary" data-stage="clients">ПАК и тарифы</button>
                        <a class="btn btn-ghost hub-link" id="heroLinkMarket" href="https://license.odant.org/" style="text-decoration:none">Маркетплейс · 7 видов</a>
                        <a class="btn btn-ghost hub-link" id="heroLinkNodes" href="https://license.odant.org/" style="text-decoration:none">Сеть NODES</a>
                        <a class="btn btn-ghost hub-link" id="heroLinkCabinet" href="https://license.odant.org/" style="text-decoration:none">Единый Личный кабинет</a>
                    </div>
                    <div class="hub-hero-stats">
                        <div><b>4</b><span>автономные ИИ-роли</span></div>
                        <div><b>7</b><span>видов товаров Маркетплейса</span></div>
                        <div><b>Ed25519</b><span>аттестация узлов NODES</span></div>
                        <div><b>70/30</b><span>роялти авторам</span></div>
                    </div>
                </div>
                <div class="hub-hero-aside">
                    <div class="hub-widget" id="hubMarketWidget">
                        <div class="hub-widget-head"><span>Маркетплейс WORK</span><a class="hub-link" id="heroLinkMarket2" href="https://license.odant.org/">Весь каталог →</a></div>
                        <div class="hub-widget-body" id="hubMarketPreview"><div class="hub-skeleton">Загрузка витрины…</div></div>
                    </div>
                    <div class="hub-widget" id="hubNodesWidget">
                        <div class="hub-widget-head"><span>Сеть NODES</span><a class="hub-link" id="heroLinkNodes2" href="https://license.odant.org/">Каталог →</a></div>
                        <div class="hub-widget-body" id="hubNodesPreview"><div class="hub-skeleton">Загрузка статистики…</div></div>
                    </div>
                </div>
            </div>

            <div class="hub-ecosystem">
                <article class="card spot reveal">
                    <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v4H4z M4 11h16v4H4z M4 17h10v3H4z"/></svg></div>
                    <span class="kicker">Витрина экосистемы</span>
                    <h3 class="h3">Маркетплейс WORK</h3>
                    <p class="note">7 видов цифровых товаров: готовые конфигурации, плагины, классы данных, локальные ИИ-модели с потоковыми весами, роли, навыки и субагенты. Зависимости, бандлы, 6 моделей монетизации, 70% роялти автору и 14-дневный холд.</p>
                    <a class="btn btn-ghost btn-sm hub-link" href="https://license.odant.org/" style="text-decoration:none">Открыть каталог →</a>
                </article>
                <article class="card spot reveal">
                    <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v6H4z M4 14h16v6H4z M8 7h.01 M8 17h.01"/></svg></div>
                    <span class="kicker">Федерация серверов</span>
                    <h3 class="h3">Сеть NODES</h3>
                    <p class="note">Централизованный реестр серверов WORK: видимость private / by_invite / public, поиск партнёров, подписанная Хабом аттестация ключей WORK-NODE-ATTEST-v1 и двусторонние заявки на подключение.</p>
                    <a class="btn btn-ghost btn-sm hub-link" href="https://license.odant.org/" style="text-decoration:none">Каталог серверов →</a>
                </article>
                <article class="card spot reveal">
                    <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M5 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M19 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M12 7.5V12 M12 12l-5.6 4.4 M12 12l5.6 4.4"/></svg></div>
                    <span class="kicker">Автономный хаб</span>
                    <h3 class="h3">Единый Личный кабинет и 4 ИИ-роли</h3>
                    <p class="note">В одном кабинете — лицензии и серверы, заказы и документы, покупки и публикации Маркетплейса, кошелёк и роялти, серверы в сети NODES и реквизиты организации. Операции Хаба ведут автономные ИИ-роли.</p>
                    <a class="btn btn-ghost btn-sm hub-link" href="https://license.odant.org/" style="text-decoration:none">Войти в кабинет →</a>
                </article>
            </div>

            <div class="sec-head" style="margin-top:4px">
                <div>
                    <span class="kicker">Платформа цифровой организации</span>
                    <h1 class="h2" style="font-size:clamp(1.9rem,3vw,2.6rem);margin:4px 0 0">ODANT-WORK — учёт, документооборот, процессы и&nbsp;<span class="grad">приватный ИИ</span></h1>
                </div>
                <div>
                    <p style="margin:0 0 12px">Все данные предприятия — справочники, проводки, документы, переписка и задачи — живут в единой модели с общими правами доступа и работают автономно в вашем контуре без передачи данных наружу.</p>
                    <div style="display:flex;gap:8px;flex-wrap:wrap">
                        <button type="button" class="btn btn-primary btn-sm" data-action="open-presentation" data-pres-kind="clients" data-slide="1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6"/></svg> Для клиентов</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-action="open-presentation" data-pres-kind="franchise" data-slide="1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6"/></svg> Для франчайзеров</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-action="open-presentation" data-pres-kind="investors" data-slide="1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6"/></svg> Для инвесторов</button>
                        <a class="btn btn-ghost btn-sm" href="./assets/ODANT-WORK-investors-presentation.pdf" download="ODANT-WORK-investors-presentation.pdf" style="text-decoration:none" title="Скачать презентацию для инвесторов в PDF">📥 Инвесторам (PDF)</a>
                    </div>
                </div>
            </div>

            <div class="bento">
                <article class="card spot reveal wide"><div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v14H4z M4 9h16 M9 9v10"/></svg></div><h3 class="h3">Встроенная система учёта</h3><p class="note">План счетов, справочники и аналитики, явная двойная запись с исправлением только через сторно. Оборотно-сальдовая ведомость, анализ, обороты и журнал проводок — в едином табличном стандарте.</p></article>
                <article class="card spot reveal wide"><div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6"/></svg></div><h3 class="h3">Документооборот и офис</h3><p class="note">Единое файловое пространство подразделений, первичные документы по шаблонам, согласования, версии и восстановление файлов. Таблицы, тексты и презентации редактируются прямо в системе.</p></article>
                <article class="card spot reveal"><div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h5v5H5z M14 15h5v5h-5z M7.5 9v3.5a2.5 2.5 0 0 0 2.5 2.5h4"/></svg></div><h3 class="h3">Управление процессами</h3><p class="note">Структура подразделений, роли BOSS и USER, рабочие места, поручения со сроками и журнал всех фактов.</p></article>
                <article class="card spot reveal"><div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg></div><h3 class="h3">ИИ-консультант</h3><p class="note">Кнопка «?» в любой форме и голосовой диалог: объяснит, найдёт, посчитает и проведёт операцию.</p></article>
                <article class="card spot reveal"><div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M5 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M19 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M12 7.5V12 M12 12l-5.6 4.4 M12 12l5.6 4.4"/></svg></div><h3 class="h3">Мультиагентная система</h3><p class="note">13 ролевых ИИ-агентов и 26+ навыков работают параллельно и строго в рамках прав.</p></article>
            </div>

            <div class="agents-hero" style="margin-top:12px">
                <div>
                    <span class="kicker">ИИ-консультант в каждой форме</span>
                    <h2 class="h2">Помощник, который <span class="grad">знает вашу организацию</span></h2>
                    <p class="lead">Консультант видит открытый документ, понимает структуру учёта и права пользователя — и не просто отвечает на вопросы, а выполняет работу.</p>
                    <ul class="list"><li>Вкладка «ИИ» в проводнике и кнопка «?» в шапке любой формы — вопрос по открытой форме задаётся автоматически</li><li>Полнодуплексный голосовой диалог: распознавание и синтез речи с взаимным перебиванием</li><li>Действует в рамках роли и прав пользователя (ADMIN · BOSS · USER)</li><li>Инструменты учётного ядра: описание класса, поиск объектов, проведение операций, отчёты</li><li>Каждая консультация сохраняется задачей в личном кабинете и в ленте пользователя</li><li>Базовые операции выполняются интегрированными локальными моделями, а при необходимости более мощных ИИ — подключение через API из любого источника</li></ul>
                </div>
                <div class="mock" id="consultantMock">
                    <div class="mock-bar">
                        <span class="dots"><i></i><i></i><i></i></span>
                        <span>Ведомость · счёт 41 «Товары»</span>
                        <span class="help" title="Спросить ИИ по этой форме">?</span>
                    </div>
                    <div class="mock-body" id="mockBody"></div>
                </div>
            </div>

            <div class="card reveal">
                <div class="orbit-wrap">
                    <svg class="orbit" id="agentsOrbit" viewBox="0 0 600 600" role="img" aria-label="Схема мультиагентной системы"></svg>
                    <div class="agent-detail">
                        <span class="kicker">Мультиагентная система</span>
                        <h3 class="h2" id="agentTitle">13 ролевых агентов под управлением основного</h3>
                        <p class="lead" id="agentDesc" style="font-size:15.5px">Основной агент принимает задачу, раскладывает её на поручения и раздаёт специалистам. Каждый агент — со своей ролью, моделью и строго ограниченным набором инструментов. Наведите на агента, чтобы узнать о нём больше.</p>
                        <div class="calc-out">
                            <div><b>13</b><span>ролевых агентов</span></div>
                            <div><b>26+</b><span>готовых навыков</span></div>
                            <div><b>2</b><span>уровня делегирования</span></div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="grid g3">
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h5v5H5z M14 15h5v5h-5z M7.5 9v3.5a2.5 2.5 0 0 0 2.5 2.5h4"/></svg></div>
            <h3 class="h3">Декомпозиция и параллельное исполнение</h3>
            <p class="note" style="margin:0">Основной агент раскладывает задачу на поручения и запускает независимые субагенты параллельно, собирая их итоговые отчёты.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4"/></svg></div>
            <h3 class="h3">Жёсткие границы прав</h3>
            <p class="note" style="margin:0">Субагент никогда не получает больше инструментов и прав, чем у вызвавшего; аудитор и ревьюер работают строго на чтение — на уровне кода.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M5 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M19 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4 M12 7.5V12 M12 12l-5.6 4.4 M12 12l5.6 4.4"/></svg></div>
            <h3 class="h3">Изолированные ветки изменений</h3>
            <p class="note" style="margin:0">Параллельные правки готовятся в изолированных ветках и сливаются в оригинал с проверкой конфликтов и единым откатом.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v6H4z M4 14h16v6H4z M8 7h.01 M8 17h.01"/></svg></div>
            <h3 class="h3">Фоновые продолжимые задачи</h3>
            <p class="note" style="margin:0">Долгая работа идёт отдельной задачей в фоне: её можно проверить, дополнить сообщением или остановить.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg></div>
            <h3 class="h3">Подтверждение человеком</h3>
            <p class="note" style="margin:0">Значимые изменения агент согласует с ответственным сотрудником в той же задаче — с полным журналом действий.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15a5 5 0 1 0 0-10a5 5 0 1 0 0 10 M8.5 13.5L7 21l5-2.5 5 2.5-1.5-7.5"/></svg></div>
            <h3 class="h3">Навыки и самообучение</h3>
            <p class="note" style="margin:0">Удачно выполненная работа сохраняется как навык подразделения и переиспользуется всеми агентами.</p>
        </article></div>

            <div class="sec-head reveal">
                <div>
                    <span class="kicker">Приватный и гибридный ИИ</span>
                    <h2 class="h2">Четыре типа базовых моделей уже установлены</h2>
                </div>
                <p>Интегрированные локальные модели предназначены для базовых ежедневных операций внутри контура. Если требуются более мощные модели ИИ, их можно подключить через API из любого источника.</p>
            </div>
            <div class="grid g4">
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg></div>
            <div class="tag">Большая языковая модель (LLM)</div>
            <h3 class="h3" style="margin-top:12px">Базовое текстовое и учётное ядро</h3>
            <p class="muted small" style="margin:0 0 10px">Базовые операции · Учёт · Документы</p>
            <p class="note" style="margin:0">Выполнение базовых операций: живой диалог, типовые хозяйственные проводки, шаблоны документов и повседневные задачи. Для глубокой аналитики и тяжёлых задач подключаются более мощные модели через API из любого источника.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3 M5 11a7 7 0 0 0 14 0 M12 18v3"/></svg></div>
            <div class="tag">Голосовая модель (распознавание и синтез речи)</div>
            <h3 class="h3" style="margin-top:12px">Полнодуплексный речевой контур</h3>
            <p class="muted small" style="margin:0 0 10px">Голосовой диалог · ASR · TTS</p>
            <p class="note" style="margin:0">Локальное распознавание устной речи, стенографирование совещаний и синтез естественного голоса с мгновенным откликом и взаимным перебиванием.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v14H4z M4 16l5-5 4 4 3-3 4 4 M15 9h.01"/></svg></div>
            <div class="tag">Модель генерации изображений</div>
            <h3 class="h3" style="margin-top:12px">Визуальный и графический синтез</h3>
            <p class="muted small" style="margin:0 0 10px">Иллюстрации · Карточки · Схемы</p>
            <p class="note" style="margin:0">Локальное создание иллюстраций, визуального оформления карточек номенклатуры, презентационных материалов и графики внутри закрытого контура.</p>
        </article>
        <article class="card spot reveal">
            <div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14 M20 20l-4-4"/></svg></div>
            <div class="tag">Модель векторных представлений (Embedding)</div>
            <h3 class="h3" style="margin-top:12px">Семантический поиск и база знаний (RAG)</h3>
            <p class="muted small" style="margin:0 0 10px">Векторный индекс · Поиск по смыслу</p>
            <p class="note" style="margin:0">Глубокая индексация всех договоров, первичных документов, регламентов, задач и истории переписки предприятия для мгновенного поиска по смыслу.</p>
        </article></div>

            <div class="card card-glow reveal">
                <div class="spec-wrap">
                    <div>
                        <span class="kicker">Аппаратное исполнение или собственная инфраструктура</span>
                        <h2 class="h2">ODANT-WORK · WORK-PAK-495-192-4T</h2>
                        <div class="price-big">5 000 000 ₽</div>
                        <p class="note">Вечная лицензия на 10 одновременных рабочих сессий и 1 год поддержки уровня Enterprise — в комплекте с сервером (или 4 000 000 ₽ за базовую лицензию без оборудования при установке через <code>npm</code>).</p>
                        <div class="hero-cta" style="margin-top:20px;display:flex;gap:10px;flex-wrap:wrap">
                            <button class="btn btn-primary" data-stage="clients">Перейти к покупке →</button>
                            <button class="btn btn-ghost" data-stage="franchise">Региональная франшиза</button>
                            <button class="btn btn-ghost" data-action="open-presentation" data-pres-kind="clients" data-slide="1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6"/></svg> Презентация для клиентов</button>
                        </div>
                    </div>
                    <dl class="spec">
                        <div><dt>Процессор</dt><dd>AMD Ryzen™ AI Max+ PRO 495 (Zen 5, 16 ядер / 32 потока, до 5.2 ГГц, кэш 80 МБ)</dd></div>
                        <div><dt>Графика</dt><dd>AMD Radeon™ 8065S Graphics (40 ядер, 3000 МГц, до 61 TFLOPS FP16)</dd></div>
                        <div><dt>ИИ-ускорение</dt><dd>До 132 TOPS (NPU 55 TOPS + 61 TFLOPS FP16 AI Compute)</dd></div>
                        <div><dt>Память</dt><dd>192 ГБ 256-bit LPDDR5x-8533 Unified RAM</dd></div>
                        <div><dt>Накопитель</dt><dd>SSD 4 ТБ NVMe PCIe® 4.0 (поддержка RAID0 / RAID1)</dd></div>
                        <div><dt>Защита</dt><dd>AMD PRO Technologies · AMD Memory Guard · AMD Secure Processor</dd></div>
                        <div><dt>Лицензия</dt><dd>По одновременным сессиям, файлы .lic.json в #system</dd></div>
                    </dl>
                </div>
            </div>
        </section>

        <!-- ============ КЛИЕНТАМ: СРАЗУ КАЛЬКУЛЯТОР СВЕРХУ ============ -->
        <section class="stage" id="stage-clients">
            <div class="split">
                <div class="card">
                    <div class="field">
                        <label>1. Базовая постоянная лицензия (10 вечных пользователей + ИИ-агенты)</label>
                        <div class="seg" id="segPakVariant">
                            <button data-variant="pak" class="on">С машинкой (ПАК)<small>5 000 000 ₽ · сервер + 10 вечных мест</small></button>
                            <button data-variant="license_only">Без машинки (лицензия)<small>4 000 000 ₽ · 10 вечных мест</small></button>
                            <button data-variant="addons_only">Только доп. юзеры<small>0 ₽ · базовая уже есть</small></button>
                        </div>
                    </div>
                    <div class="field">
                        <label>2. Дополнительные временные пользователи (сверх 10 вечных)</label>
                        <div style="display:flex;align-items:center;gap:16px">
                            <input type="range" id="inpPakExtraSeats" min="0" max="150" value="0" style="flex:1">
                            <input type="number" id="inpPakExtraSeatsNum" min="0" max="2000" value="0" style="width:110px">
                        </div>
                    </div>
                    <div class="row2">
                        <div class="field">
                            <label>Уровень поддержки доп. мест</label>
                            <div class="seg" id="segPakTier"><button data-tier="start" class="">Start<small>10 000 ₽/год</small></button><button data-tier="business" class="on">Business<small>15 000 ₽/год</small></button><button data-tier="enterprise" class="">Enterprise<small>20 000 ₽/год</small></button></div>
                        </div>
                        <div class="field">
                            <label for="inpPakYears">Срок временных мест, лет (1–5)</label>
                            <input type="number" id="inpPakYears" min="1" max="5" value="1">
                        </div>
                    </div>
                    <div class="field" style="margin-top:6px"><label>Скидка от количества дополнительных мест</label><div class="ladder" id="ladderPricing">
        <div data-min="1"><b>−0%</b><span>от 1 места</span></div>
        <div data-min="5"><b>−5%</b><span>от 5 мест</span></div>
        <div data-min="10"><b>−10%</b><span>от 10 мест</span></div>
        <div data-min="25"><b>−15%</b><span>от 25 мест</span></div>
        <div data-min="50"><b>−20%</b><span>от 50 мест</span></div>
        <div data-min="100"><b>−25%</b><span>от 100 мест</span></div></div></div>
                </div>

                <div class="card summary card-glow">
                    <span class="kicker">Ваш выбор</span>
                    <div class="sum-total" id="lblPakTotal">5 000 000 ₽</div>
                    <div class="small" id="lblPakDiscount" style="color:var(--ok);font-weight:650">Включает 10 вечных мест и 1 год поддержки Enterprise</div>
                    <div class="sum-lines" id="lblPakBreakdown"></div>
                    <div class="field" id="clientServerPickerWrap" style="display:none;margin:10px 0 4px">
                        <label for="selClientTargetServer">Целевой сервер (устройство) в вашем Личном кабинете</label>
                        <select id="selClientTargetServer"></select>
                    </div>
                    <button class="btn btn-primary btn-lg" style="width:100%" data-action="buy-client-config">Купить</button>
                    <p class="small muted" style="margin:8px 0 0;text-align:center">При нажатии «Купить» заказ привяжется к выбранному серверу в вашем Реестре серверов Личного кабинета (оплата через ЮKassa или по счёту-договору).</p>
                    <div class="status" id="pakOrderStatus"></div>
                </div>
            </div>

            <div class="sec-head" style="margin-top:16px">
                <div>
                    <span class="kicker">Тарифы поддержки и конкурентных мест</span>
                    <h2 class="h2">Условия лицензирования и SLA</h2>
                </div>
                <div>
                    <p style="margin:0 0 12px">Сразу после установки из <code>npm</code> система работает бесплатно в режиме настройки (1 сессия BOSS, ИИ-агенты отключены). Базовая постоянная лицензия открывает <b>10 вечных одновременных сессий</b> и включает агентскую ИИ-систему.</p>
                    <div style="display:flex;gap:10px;flex-wrap:wrap">
                        <button type="button" class="btn btn-ghost btn-sm" data-action="open-presentation" data-pres-kind="clients" data-slide="1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6"/></svg> Презентация для клиентов</button>
                        <a class="btn btn-ghost btn-sm" href="./assets/ODANT-WORK-clients-presentation.pdf" download="ODANT-WORK-clients-presentation.pdf" style="text-decoration:none">📥 Скачать PDF</a>
                    </div>
                </div>
            </div>
            <div class="tiers">
        <article class="card spot tier ">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                <h3 class="h3" style="margin:0;font-size:22px">Start</h3>
                <span class="tag ">Базовый SLA</span>
            </div>
            <div class="tier-price">10 000 ₽ <small>/ пользователь в год</small></div>
            <div class="react"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg> Реакция до 8 рабочих часов · Пн–Пт, 09:00–18:00 МСК</div>
            <ul class="list"><li>1 дополнительное конкурентное рабочее место на 1 год</li><li>До 12 обращений в техподдержку в год на каждое место</li><li>Время реакции инженера — до 8 рабочих часов</li><li>Поддержка через боты MAX, Telegram, VK</li><li>Доступ ко всем обновлениям ядра ODANT-WORK и встроенной системы учёта</li></ul>
            <button class="btn btn-ghost" data-action="pick-tier" data-tier="start">Докупить места Start</button>
        </article>
        <article class="card spot tier card-glow featured">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                <h3 class="h3" style="margin:0;font-size:22px">Business</h3>
                <span class="tag ok">Рекомендуемый</span>
            </div>
            <div class="tier-price">15 000 ₽ <small>/ пользователь в год</small></div>
            <div class="react"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg> Реакция до 2 часов · Ежедневно, 08:00–22:00 МСК</div>
            <ul class="list"><li>1 дополнительное конкурентное рабочее место на 1 год</li><li>До 48 обращений в техподдержку в год на каждое место</li><li>Приоритетное время реакции — до 2 часов</li><li>Консультации по настройке учётных схем, документооборота и процессов</li><li>Помощь в администрировании предустановленных локальных моделей ИИ</li></ul>
            <button class="btn btn-primary" data-action="pick-tier" data-tier="business">Докупить места Business</button>
        </article>
        <article class="card spot tier ">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                <h3 class="h3" style="margin:0;font-size:22px">Enterprise</h3>
                <span class="tag ">Максимальный 24/7</span>
            </div>
            <div class="tier-price">20 000 ₽ <small>/ пользователь в год</small></div>
            <div class="react"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg> Реакция до 15 минут (24/7) · Круглосуточно 24/7/365</div>
            <ul class="list"><li>1 дополнительное конкурентное рабочее место на 1 год</li><li>Безлимитное количество обращений в поддержку</li><li>Критическое время реакции — до 15 минут 24/7</li><li>Выделенный инженер и прямая линия сопровождения</li><li>Помощь с дообучением моделей ИИ под процессы предприятия</li></ul>
            <button class="btn btn-ghost" data-action="pick-tier" data-tier="enterprise">Докупить места Enterprise</button>
        </article></div>
        </section>

        <!-- ============ ФРАНШИЗА: СРАЗУ КАРТА СВЕРХУ, ВСЯ ПРОЧАЯ ИНФОРМАЦИЯ ВНИЗУ ============ -->
        <section class="stage" id="stage-franchise">
            <div class="map-layout">
                <div class="card map-card">
                    <div class="map-tools">
                        <div class="chips" id="districtChips">
                            <button class="chip on" data-district="">Вся Россия</button>
                            <button class="chip" data-district="ЦФО" title="Центральный федеральный округ">ЦФО</button><button class="chip" data-district="СЗФО" title="Северо-Западный федеральный округ">СЗФО</button><button class="chip" data-district="ЮФО" title="Южный федеральный округ">ЮФО</button><button class="chip" data-district="СКФО" title="Северо-Кавказский федеральный округ">СКФО</button><button class="chip" data-district="ПФО" title="Приволжский федеральный округ">ПФО</button><button class="chip" data-district="УФО" title="Уральский федеральный округ">УФО</button><button class="chip" data-district="СФО" title="Сибирский федеральный округ">СФО</button><button class="chip" data-district="ДФО" title="Дальневосточный федеральный округ">ДФО</button>
                        </div>
                    </div>
                    <div class="map-box" id="mapBox">
                        <svg id="russiaMapSvg" viewBox="0 0 1000 551" role="img" aria-label="Интерактивная карта субъектов Российской Федерации">
                            <g id="mapRegions"></g>
                            <path id="mapHover" class="rg-hover" d=""></path>
                            <path id="mapSel" class="rg-sel" d=""></path>
                            <g id="mapDots"></g>
                            <g id="mapLabels" class="map-labels"></g>
                            <g id="mapPins"></g>
                        </svg>
                        <div class="map-zoom">
                            <button class="icon-btn" data-zoom="in" title="Приблизить"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14 M5 12h14"/></svg></button>
                            <button class="icon-btn" data-zoom="out" title="Отдалить"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg></button>
                            <button class="icon-btn" data-zoom="reset" title="Вся карта"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5"/></svg></button>
                        </div>
                        <div class="map-legend">
                            Вакантных франшиз в субъекте
                            <div class="legend-bar"><i style="background:var(--m0)"></i><i style="background:var(--m1)"></i><i style="background:var(--m2)"></i><i style="background:var(--m3)"></i><i style="background:var(--m4)"></i><i style="background:var(--m5)"></i></div>
                            <div class="legend-scale"><span>0</span><span>1</span><span>2</span><span>3–4</span><span>5–7</span><span>8+</span></div>
                        </div>
                        <div class="map-tip" id="mapTip"></div>
                    </div>
                    <div class="map-hint"><span>Колесо — масштаб, перетаскивание — сдвиг, клик — выбор субъекта</span><span id="mapSource"></span></div>
                </div>

                <aside class="card reg-panel card-glow">
                    <span class="tag" id="mapRegDistrict">—</span>
                    <h3 class="reg-name" id="mapRegName">Выберите субъект на карте</h3>
                    <div class="small muted" id="mapRegMeta"></div>
                    <div class="vacancy">
                        <svg class="ringp" viewBox="0 0 80 80"><circle class="bg" cx="40" cy="40" r="32"/><circle class="fg" id="ringFg" cx="40" cy="40" r="32" stroke-dasharray="201" stroke-dashoffset="201"/><text x="40" y="40" id="ringTxt">0</text></svg>
                        <div><div class="small muted">Вакантно франшиз</div><div class="display" style="font-size:22px;font-weight:800" id="mapRegVacant">—</div><div class="small muted" id="mapRegOccupied"></div></div>
                    </div>
                    <div class="kv">
                        <div><span>Паушальный взнос</span><b id="mapRegFee">—</b></div>
                        <div><span>Невозвратный залог</span><b>100 000 ₽</b></div>
                        <div><span>Индекс экономики</span><b id="mapRegIndex">—</b></div>
                        <div><span>Остаток (в течение года)</span><b id="mapRegRest">—</b></div>
                    </div>
                    <button class="btn btn-primary" style="width:100%;margin-top:8px" id="btnReserveSelected" data-action="reserve-selected" disabled>Зарезервировать · невозвратный залог 100 000 ₽</button>
                    <p class="small muted" style="margin:8px 0 0;text-align:center">Не более 1 франшизы в одном регионе. После резервирования даётся <b>15 минут</b> на оплату <b>невозвратного залога 100 000 ₽</b> через ЮKassa — сразу после оплаты статус франчайзера активируется автоматически. При отказе или просрочке квота освобождается, залог не возвращается.</p>
                    <div class="status" id="partnerActionMsg"></div>
                </aside>
            </div>

            <div class="sec-head" style="margin-top:8px">
                <div><span class="kicker">Партнёрская программа</span><h2 class="h2">Условия региональной франшизы ODANT-WORK</h2></div>
                <div>
                    <p style="margin:0 0 12px">Число франшиз в субъекте пропорционально населению, паушальный взнос — экономике региона. Франшиза активируется сразу после оплаты невозвратного залога 100 000 ₽ через ЮKassa, остаток паушального взноса погашается в течение 1 года.</p>
                    <div style="display:flex;gap:10px;flex-wrap:wrap">
                        <button type="button" class="btn btn-ghost btn-sm" data-action="open-presentation" data-pres-kind="franchise" data-slide="1"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z M14 3v5h5 M10 13h6 M10 17h6"/></svg> Презентация для франчайзеров</button>
                        <a class="btn btn-ghost btn-sm" href="./assets/ODANT-WORK-franchise-presentation.pdf" download="ODANT-WORK-franchise-presentation.pdf" style="text-decoration:none">📥 Скачать PDF</a>
                    </div>
                </div>
            </div>

            <div class="split">
                <div class="card">
                    <span class="kicker">Экономика партнёра</span>
                    <h3 class="h3" style="font-size:22px;margin-top:8px">Скидка растёт вместе с продажами</h3>
                    <p class="note">Партнёр сам закупает оборудование, устанавливает ODANT-WORK, привязывает лицензии и даёт клиенту 1 год гарантии на железо. Скидка — от 10% до 50% пропорционально годовому объёму.</p>
                    <div class="field" style="margin-top:14px">
                        <label>Годовой объём продаж: <b id="lblPartnerSales" style="color:var(--text)">25 млн ₽</b></label>
                        <input type="range" id="rngPartnerSales" min="0" max="150" step="5" value="25">
                    </div>
                    <div class="calc-out">
                        <div><b id="outPartnerDisc">20%</b><span>скидка партнёра</span></div>
                        <div><b id="outPartnerMargin">1 000 000 ₽</b><span>доход с одного комплекса</span></div>
                        <div><b id="outPartnerLevel">Silver</b><span>статус партнёра</span></div>
                    </div>
                </div>
                <div class="card">
                    <span class="kicker">Как работает партнёр</span>
                    <ul class="list"><li>При активации франшизы партнёр автоматически получает базовую вечную лицензию на 10 рабочих мест для своего регионального сервера поддержки в сети WORK (/NODES)</li><li>Партнёр самостоятельно закупает аппаратную платформу (AMD Ryzen™ AI Max+ PRO 495 · Radeon™ 8065S · 192 ГБ RAM · SSD 4 ТБ)</li><li>Партнёр устанавливает ODANT-WORK, систему учёта, документооборота, процессов и 4 локальные модели ИИ</li><li>Партнёр самостоятельно привязывает оборудование (HWID + #system/node-key.json) и выдаёт лицензии клиентам</li><li>Партнёр предоставляет клиенту годовую гарантию (1 год) на поставленное оборудование</li></ul>
                </div>
            </div>

            <div class="sec-head"><div><span class="kicker">Доходы партнёра</span><h2 class="h2">100% дохода с дополнительных услуг</h2></div></div>
            <div class="grid g3">
        <article class="card spot">
            <span class="tag ">Скидка партнёра от 10% до 50% пропорционально годовому объёму продаж + аппаратная маржа сборки</span>
            <h3 class="h3" style="margin-top:12px">Продажа комплексов ODANT-WORK и лицензий (скидка 10% → 50%)</h3>
            
        </article>
        <article class="card spot">
            <span class="tag ok">100% доход партнёра</span>
            <h3 class="h3" style="margin-top:12px">Поставка NAS-систем для резервного копирования</h3>
            <p class="note" style="margin:0">Поставка и настройка сетевых хранилищ NAS для автоматической архивации и резервного копирования баз организаций</p>
        </article>
        <article class="card spot">
            <span class="tag ok">100% доход партнёра</span>
            <h3 class="h3" style="margin-top:12px">Оборудование для инференса и ИИ-кластеров</h3>
            <p class="note" style="margin:0">Поставка дополнительных GPU-серверов, нейроускорителей и вычислительных узлов для масштабирования инференса</p>
        </article>
        <article class="card spot">
            <span class="tag ok">100% регулярный (ARR) доход партнёра</span>
            <h3 class="h3" style="margin-top:12px">Собственный платный API партнёра к моделям ИИ</h3>
            <p class="note" style="margin:0">Подключение клиентов к собственному модельному кластеру партнёра по платной подписке (провайдер в /MODELS)</p>
        </article>
        <article class="card spot">
            <span class="tag ">Доход партнёра по договорам SLA и гарантийному обслуживанию</span>
            <h3 class="h3" style="margin-top:12px">Техническая поддержка и сервисное сопровождение</h3>
            <p class="note" style="margin:0">Первая и вторая линия техподдержки предприятий региона, администрирование серверов и регламентное ТО</p>
        </article>
        <article class="card spot">
            <span class="tag ok">100% проектный доход партнёра</span>
            <h3 class="h3" style="margin-top:12px">Дообучение ИИ-агентов (LoRA) и разработка навыков (skills)</h3>
            <p class="note" style="margin:0">Сборка датасетов предприятия, дообучение моделей под отраслевую специфику, создание навыков (skills) и процессных схем</p>
        </article></div>

            <div class="sec-head"><div><span class="kicker">Обучение и сертификация</span><h2 class="h2">Программа подготовки специалистов</h2></div></div>
            <div class="grid g4">
        <article class="card spot">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
                <span class="tag">WORK-CERT-ENG</span>
                <span class="tag">40 ч</span>
                <span class="tag ok">обязателен</span>
            </div>
            <h3 class="h3" style="margin-top:12px;font-size:16px">Сертифицированный инженер ПАК и локального ИИ ODANT-WORK</h3>
            <ul class="list"><li>Архитектура ПАК на AMD Ryzen™ AI Max+ PRO 495 и Radeon™ 8065S (192 ГБ Unified RAM, SSD 4 ТБ) и профилирование памяти</li><li>Администрирование предустановленных типов моделей: большая языковая модель (LLM), голосовая модель (ASR/TTS), генерация изображений и векторный поиск (Embedding)</li><li>Сборка корпоративных датасетов и дообучение моделей в контуре предприятия</li><li>Аппаратная привязка лицензий (HWID + #system/node-key.json) и закрытый контур безопасности</li></ul>
        </article>
        <article class="card spot">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
                <span class="tag">WORK-CERT-ACC</span>
                <span class="tag">48 ч</span>
                <span class="tag ok">обязателен</span>
            </div>
            <h3 class="h3" style="margin-top:12px;font-size:16px">Сертифицированный архитектор систем учёта, документооборота и процессов ODANT-WORK</h3>
            <ul class="list"><li>Встроенная система учёта (/MODULES/Register): справочники $catalog, виртуальные справочники $virtual, план счетов $account</li><li>Явная двойная запись, проведение операций $operation, сторно и двухэтапные субаналитики</li><li>Отчётность корпоративного стандарта: Оборотно-сальдовая ведомость, Анализ счёта, Обороты счёта, Журнал проводок</li><li>Построение сквозного документооборота, управления процессами и перенос исторических данных в изолированные БД организаций</li></ul>
        </article>
        <article class="card spot">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
                <span class="tag">WORK-CERT-DEV</span>
                <span class="tag">36 ч</span>
                
            </div>
            <h3 class="h3" style="margin-top:12px;font-size:16px">Сертифицированный разработчик модулей и ИИ-агентов ODANT-WORK</h3>
            <ul class="list"><li>Трёхосевое наследование метаданных ODANT-WORK (Types → Ancestor → Parent → Class)</li><li>Разработка представлений work-form на компонентах ODA и серверных методов шлюза</li><li>Создание прикладных навыков (skills), инструментов и триггеров для ИИ-консультанта</li><li>Федерация серверов NODES и подключение периферии через LAN / MCP</li></ul>
        </article>
        <article class="card spot">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
                <span class="tag">WORK-CERT-SLS</span>
                <span class="tag">24 ч</span>
                <span class="tag ok">обязателен</span>
            </div>
            <h3 class="h3" style="margin-top:12px;font-size:16px">Сертифицированный эксперт по продажам и сопровождению ODANT-WORK</h3>
            <ul class="list"><li>Экономическое обоснование внедрения ODANT-WORK (10 вечных лицензий + 1 год поддержки Enterprise + локальный ИИ в собственном контуре)</li><li>Лицензионная политика: расчёт конкурентных сессий со скидками от объёма и подбор тарифов SLA (Start / Business / Enterprise)</li><li>Регламент первой и второй линии поддержки через боты MAX, Telegram и VK</li></ul>
        </article></div>
        </section>

        <footer>
            <div class="footer">
                <div>
                    <div class="brand" style="cursor:default"><img src="./assets/odant-logo.png" alt="" style="width:34px;height:34px"><span class="brand-name">ODANT<b>·</b>WORK</span></div>
                    <p style="margin-top:12px">Программно-аппаратный комплекс: встроенная система учёта, документооборот, управление процессами, ИИ-консультант и мультиагентная система. Интегрированные модели — для базовых операций, более мощные ИИ подключаются через API из любого источника.</p>
                </div>
                <div>
                    <h4>Комплекс</h4>
                    <p>AMD Ryzen™ AI Max+ PRO 495 · Radeon™ 8065S</p>
                    <p>192 ГБ LPDDR5x-8533 · SSD 4 ТБ</p>
                    <p>От 5 000 000 ₽ · 10 вечных лицензий + 1 год Enterprise</p>
                </div>
                <div>
                    <h4>ООО «БИС»</h4>
                    <p>390000, г. Рязань, ул. Ленина, 47</p>
                    <p>+7 (4912) 77-70-21, +7 (4912) 77-70-22</p>
                    <p><a href="https://www.odant.ru" target="_blank" rel="noopener">www.odant.ru</a> · <a href="#" data-action="open-oferta">Публичная оферта</a></p>
                    <p>Презентации: <a href="#" data-action="open-presentation" data-pres-kind="clients" data-slide="1">Клиентам</a> (<a href="./assets/ODANT-WORK-clients-presentation.pdf" download="ODANT-WORK-clients-presentation.pdf">PDF</a>) · <a href="#" data-action="open-presentation" data-pres-kind="franchise" data-slide="1">Франчайзерам</a> (<a href="./assets/ODANT-WORK-franchise-presentation.pdf" download="ODANT-WORK-franchise-presentation.pdf">PDF</a>) · <a href="#" data-action="open-presentation" data-pres-kind="investors" data-slide="1">Инвесторам</a> (<a href="./assets/ODANT-WORK-investors-presentation.pdf" download="ODANT-WORK-investors-presentation.pdf">PDF</a>)</p>
                </div>
            </div>
            <div class="footer-bottom">
                <span>© ODANT · work.odant.org</span>
                <span>Ключ центра сертификации Ed25519: <code>…</code></span>
            </div>
        </footer>
    </div>

    <!-- Вход / Регистрация в Личный кабинет по одноразовому коду на Email -->
    <div class="modal" id="authModal" role="dialog" aria-modal="true" aria-labelledby="authTitle">
        <div class="card" style="max-width:460px">
            <div class="modal-head">
                <img src="./assets/odant-logo.png" alt="">
                <div>
                    <h3 class="h3" id="authTitle" style="margin:0">Вход / Регистрация</h3>
                    <div class="small muted" id="authSub">На ваш Email придёт одноразовый 6-значный код подтверждения</div>
                </div>
            </div>

            <div id="authIntentNotice" class="small" style="display:none;padding:10px 12px;border-radius:10px;background:rgba(0,163,224,.12);border:1px solid rgba(0,163,224,.35);margin-bottom:4px"></div>

            <!-- Карточка активной сессии (показывается, когда пользователь уже вошёл) -->
            <div id="authStepLoggedIn" style="display:none">
                <div style="padding:14px 16px;border-radius:12px;border:1px solid var(--line-strong);background:var(--field);margin-bottom:14px">
                    <div class="small muted">Активная сессия в браузере</div>
                    <div style="font-size:16px;font-weight:700;margin-top:2px" id="authLoggedEmail">—</div>
                    <div style="margin-top:6px" id="authLoggedRoleBadge"></div>
                </div>
                <div style="display:flex;flex-direction:column;gap:8px">
                    <button type="button" class="btn btn-primary" style="width:100%" data-action="go-cabinet">Перейти в Личный кабинет</button>
                    <button type="button" class="btn btn-ghost" style="width:100%;color:var(--danger)" data-action="logout">Выйти из аккаунта</button>
                </div>
            </div>

            <div id="authStepEmail">
                <div class="field">
                    <label for="authEmail">Ваш Email *</label>
                    <input type="email" id="authEmail" value="" placeholder="Введите ваш email (например, name@company.ru)" autocomplete="email" required>
                </div>

                <div class="oferta-check-box" style="margin-top:10px">
                    <label class="oferta-check-label">
                        <input type="checkbox" id="authOfertaCheck" checked>
                        <span>
                            Регистрируясь и входя в Личный кабинет, я принимаю условия <a href="#" data-action="open-oferta">Публичного договора-оферты ODANT-WORK (ODANT-WORK-OFERTA-2026.1)</a>.
                        </span>
                    </label>
                </div>

                <button class="btn btn-primary" style="width:100%;margin-top:12px" id="btnSendCode" data-action="send-code">Получить код на Email</button>
            </div>

            <div id="authStepCode" style="display:none">
                <div class="small" id="authCodeSentNotice" style="padding:10px 12px;border-radius:10px;background:rgba(16,185,129,.12);color:var(--ok);margin-bottom:10px"></div>
                <div class="field">
                    <label for="authCodeInput">Одноразовый код из письма (6 цифр) *</label>
                    <input type="text" id="authCodeInput" value="" placeholder="000000" maxlength="6" inputmode="numeric" autocomplete="one-time-code" style="font-size:20px;letter-spacing:6px;text-align:center;font-family:monospace">
                </div>
                <button class="btn btn-primary" style="width:100%;margin-top:10px" id="btnVerifyCode" data-action="verify-code"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg> Подтвердить код и войти</button>
                <div style="display:flex;justify-content:space-between;margin-top:8px">
                    <button class="btn btn-ghost btn-sm" data-action="reset-auth-step">← Изменить Email</button>
                    <button class="btn btn-ghost btn-sm" data-action="send-code">Отправить код повторно</button>
                </div>
            </div>

            <div class="status" id="authErrorMsg" style="color:var(--danger);min-height:18px;margin-top:6px"></div>
            <div style="display:flex;gap:10px;margin-top:6px;justify-content:flex-end;flex-wrap:wrap">
                <button class="btn btn-ghost btn-sm" data-action="auth-close">Закрыть</button>
            </div>
        </div>
    </div>

    <!-- Полный текст Публичного договора-оферты ODANT-WORK -->
    <div class="modal" id="ofertaModal" role="dialog" aria-modal="true" aria-labelledby="ofertaTitle">
        <div class="card" style="max-width:760px">
            <div class="modal-head">
                <img src="./assets/odant-logo.png" alt="">
                <div>
                    <span class="kicker">Редакция ODANT-WORK-OFERTA-2026.1 от 01.11.2026</span>
                    <h3 class="h3" id="ofertaTitle" style="margin:2px 0 0">Публичный договор-оферта на поставку ПАК ODANT-WORK, предоставление неисключительных лицензий, техническую поддержку (SLA) и резервирование региональной франшизы</h3>
                </div>
            </div>
            <div class="oferta-scroll">
                
                    <div class="oferta-sec">
                        <h4>1. Общие положения и предмет Договора-оферты</h4>
                        <p>Настоящий документ является официальным публичным предложением (офертой) ООО «БИС» (ИНН 6234049193, ОГРН 1076234013712, г. Рязань, ул. Ленина, 47), именуемого далее «Правообладатель», заключить договор на поставку программно-аппаратного комплекса ODANT-WORK, предоставление права использования ПО (простой неисключительной лицензии), сопровождение по уровню SLA и/или резервирование и активацию региональной партнёрской франшизы с любым юридическим лицом или индивидуальным предпринимателем («Заказчик / Партнёр»).</p>
                    </div>
                
                    <div class="oferta-sec">
                        <h4>2. Комплектация ПАК ODANT-WORK и вечная базовая лицензия</h4>
                        <p>Базовый программно-аппаратный комплекс ODANT-WORK (AMD Ryzen™ AI Max+ PRO 495, Radeon™ 8065S, 192 ГБ Unified RAM, SSD 4 ТБ) стоимостью 5 000 000 ₽ включает бессрочную (вечную) лицензию на 10 одновременных активных пользовательских сессий (привязанную к HWID оборудования и криптографическому ключу узла #system/node-key.json) и 1-й год технической поддержки максимального уровня Enterprise (24/7, время реакции до 15 минут). По истечении первого года продление поддержки и докупка мест осуществляются по желанию Заказчика; 10 базовых вечных лицензий продолжают работать бессрочно.</p>
                    </div>
                
                    <div class="oferta-sec">
                        <h4>3. Годовые пользовательские лицензии и уровни поддержки (SLA)</h4>
                        <p>Дополнительные конкурентные рабочие места предоставляются сроком от 1 до 5 лет по выбранному тарифу SLA: Start (10 000 ₽/год за место, до 12 обращений, реакция до 8 раб. ч.), Business (15 000 ₽/год, до 48 обращений, реакция до 2 ч.), Enterprise (20 000 ₽/год, безлимит обращений, реакция до 15 мин 24/7). При единовременном заказе от 5 мест применяется объёмная скидка от 5% до 25%. Выпуск и продление лицензий удостоверяются цифровым сертификатом Ed25519 (протокол WORK-LIC-v1).</p>
                    </div>
                
                    <div class="oferta-sec">
                        <h4>4. Региональная франшиза, сервер поддержки (10 вечных лицензий) и невозвратный залог</h4>
                        <p>Квота региональных партнёров-франчайзи в каждом субъекте РФ пропорциональна численности населения региона (не более 1 франшизы в одном субъекте РФ на одну компанию). Фиксированный паушальный взнос равен 500 000 ₽, умноженным на экономический индекс выбранного субъекта РФ. При оформлении заявки на резервирование франшизы Партнёр оплачивает невозвратный залог в размере 100 000 ₽ через ЮKassa (срок оплаты резерва — 15 минут). После поступления оплаты невозвратного залога за Партнёром закрепляется региональная квота, автоматически активируется статус партнёра-франчайзера (стартовая скидка 10%), автоматически выпускается базовая вечная лицензия на 10 рабочих мест для развёртывания регионального сервера поддержки Партнёра в сети WORK (/NODES), а сумма 100 000 ₽ засчитывается в счёт паушального взноса. Оставшаяся часть паушального взноса погашается по помесячному графику в течение 12 (двенадцати) месяцев с даты оплаты залога. При отказе Партнёра от франшизы или просрочке оплаты графика квота в регионе освобождается, а уплаченный залог 100 000 ₽ является невозвратным и возврату не подлежит.</p>
                    </div>
                
                    <div class="oferta-sec">
                        <h4>5. Порядок расчётов и фискализация (ЮKassa · 54-ФЗ)</h4>
                        <p>Все расчёты по настоящему Договору производятся в рублях РФ через авторизованный платёжный шлюз ЮKassa (API v3) с формированием кассового чека в соответствии с 54-ФЗ либо по безналичному счёту для юридических лиц. Исполнение обязательств по выпуску/обновлению сертификата лицензии или закреплению квоты франшизы происходит автоматически в момент подтверждения оплаты.</p>
                    </div>
                
                    <div class="oferta-sec">
                        <h4>6. Акцепт оферты простой электронной подписью (ПЭП)</h4>
                        <p>В соответствии со ст. 438 ГК РФ и ст. 6 ФЗ № 63-ФЗ «Об электронной подписи», регистрация Заказчика в личном кабинете на сайте work.odant.org с указанием реквизитов организации (наименование, ИНН, корпоративный email, ФИО представителя) и установка отметки о согласии с условиями настоящей Оферты признаются полным и безоговорочным акцептом Договора-оферты простой электронной подписью (ПЭП), равнозначным договору, подписанному собственноручно.</p>
                    </div>
                
                <div class="oferta-sec">
                    <h4>7. Реквизиты Правообладателя</h4>
                    <p><b>ООО «БИС»</b> · Адрес: 390000, г. Рязань, ул. Ленина, 47 · Тел.: +7 (4912) 77-70-21, +7 (4912) 77-70-22 · Сайт: https://www.odant.ru</p>
                </div>
            </div>
            <div style="display:flex;gap:10px;margin-top:14px;justify-content:flex-end;flex-wrap:wrap">
                <button class="btn btn-primary" data-action="accept-from-oferta"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg> Принять условия оферты</button>
                <button class="btn btn-ghost" data-action="oferta-close">Закрыть</button>
            </div>
        </div>
    </div>

    <!-- Просмотр подписанного сертификата Ed25519 -->
    <div class="modal" id="certModal" role="dialog" aria-modal="true" aria-labelledby="certTitle">
        <div class="card" style="max-width:640px">
            <div class="modal-head">
                <img src="./assets/odant-logo.png" alt="">
                <div><h3 class="h3" id="certTitle" style="margin:0">Сертификат лицензии Ed25519</h3><div class="small muted" id="certSub">WORK-LIC-v1</div></div>
            </div>
            <pre class="console" id="certJsonBox" style="max-height:360px;margin:0"></pre>
            <div style="display:flex;gap:10px;margin-top:14px">
                <button class="btn btn-primary" data-action="cert-copy">Скопировать JSON</button>
                <button class="btn btn-ghost" data-action="cert-close">Закрыть</button>
            </div>
        </div>
    </div>

    <!-- Интерактивный просмотр 3 раздельных презентаций ODANT-WORK (Клиенты · Франчайзеры · Инвесторы) -->
    <div class="modal pres-modal" id="presentationModal" role="dialog" aria-modal="true" aria-labelledby="presModalTitle">
        <div class="card pres-card">
            <div class="pres-top">
                <div class="pres-title-wrap">
                    <img src="./assets/odant-logo.png" alt="">
                    <div>
                        <b id="presModalTitle">Презентация ODANT-WORK</b>
                        <span class="small muted" id="presModalSub">Для клиентов · ООО «БИС»</span>
                    </div>
                </div>
                <div class="pres-sections" id="presSectionTabs">
                    <button type="button" class="chip on" data-action="pres-kind" data-pres-kind="clients">1. Для клиентов</button>
                    <button type="button" class="chip" data-action="pres-kind" data-pres-kind="franchise">2. Для франчайзеров</button>
                    <button type="button" class="chip" data-action="pres-kind" data-pres-kind="investors">3. Для инвесторов</button>
                </div>
                <div class="pres-actions">
                    <a class="btn btn-ghost btn-sm" id="presFullLink" href="./assets/ODANT-WORK-clients-presentation.html" target="_blank" rel="noopener" style="text-decoration:none" title="Открыть в отдельном окне"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5"/></svg> Во весь экран</a>
                    <a class="btn btn-primary btn-sm" id="presPdfLink" href="./assets/ODANT-WORK-clients-presentation.pdf" download="ODANT-WORK-clients-presentation.pdf" style="text-decoration:none">📥 Скачать PDF</a>
                    <button type="button" class="icon-btn" data-action="pres-close" aria-label="Закрыть презентацию"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12 M18 6L6 18"/></svg></button>
                </div>
            </div>

            <div class="pres-stage">
                <iframe id="presFrame" title="Слайды презентации ODANT-WORK" loading="lazy"></iframe>
            </div>

            <div class="pres-bottom">
                <div style="display:flex;align-items:center;gap:8px">
                    <button type="button" class="btn btn-ghost btn-sm" data-action="pres-prev">← Назад</button>
                    <span class="pres-counter" id="presCounter">Слайд 1 / 9</span>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="pres-next">Вперёд →</button>
                </div>
                <div class="pres-dots" id="presDots">
                    <button type="button" class="pres-dot on" data-action="pres-goto" data-slide="1" title="Слайд 1">1</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="2" title="Слайд 2">2</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="3" title="Слайд 3">3</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="4" title="Слайд 4">4</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="5" title="Слайд 5">5</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="6" title="Слайд 6">6</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="7" title="Слайд 7">7</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="8" title="Слайд 8">8</button><button type="button" class="pres-dot " data-action="pres-goto" data-slide="9" title="Слайд 9">9</button>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                    <button type="button" class="btn btn-ghost btn-sm" data-action="pres-jump-stage" data-target-stage="clients">К калькулятору клиентов →</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="pres-jump-stage" data-target-stage="franchise">К карте франшиз РФ →</button>
                </div>
            </div>
        </div>
    </div>

    <!-- ИИ-агент лицензионного центра -->
    <button class="ai-fab" data-action="ai-toggle" aria-controls="aiDrawer"><img src="./assets/odant-logo.png" alt=""><span class="t">ИИ-агент ODANT</span><span class="live"></span></button>
    <div class="ai-drawer" id="aiDrawer" aria-live="polite">
        <div class="ai-head">
            <img src="./assets/odant-logo.png" alt="">
            <div><b>ИИ-агент ODANT-WORK</b><span>● в сети</span></div>
            <button class="icon-btn" data-action="ai-toggle" aria-label="Закрыть"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12 M18 6L6 18"/></svg></button>
        </div>
        <div class="ai-msgs" id="aiMessages">
            <div class="msg bot">Здравствуйте! Я ИИ-агент лицензионного центра ODANT-WORK. Расскажу о комплексе и ИИ-агентах, посчитаю лицензии со скидкой и подберу вакантную франшизу в вашем регионе.</div>
        </div>
        <div class="ai-sugg">
            <button data-ask="Что умеют ИИ-консультант и агенты?">ИИ-агенты</button>
            <button data-ask="Рассчитай 25 мест Business">25 мест Business</button>
            <button data-ask="Сколько вакантных франшиз в Татарстане?">Франшиза в Татарстане</button>
            <button data-ask="Характеристики комплекса">Железо</button>
            <button data-ask="Контакты разработчика">Контакты</button>
        </div>
        <div class="ai-input">
            <input type="text" id="aiInput" placeholder="Спросите ИИ-агента…" autocomplete="off">
            <button class="btn btn-primary" data-action="ai-send" aria-label="Отправить"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l16-8-6 16-2-7z"/></svg></button>
        </div>
    </div>`,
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
