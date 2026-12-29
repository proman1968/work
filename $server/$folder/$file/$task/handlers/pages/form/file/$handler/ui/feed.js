/**
 * Лента задачи v2: реплики, ответы агента (рассуждение + markdown), действия (карточки вызовов),
 * подтверждения и вопросы — прямо в карточке вызова, вложенные ленты субагентов.
 * Данные — элементы body.items (см. sources/modules/agent/loop.js); стрим — shell.streams[id].
 * Группы вызовов и карточки субагентов по умолчанию свёрнуты (как в OpenCode/Claude Code):
 * работа видна строкой статуса («Выполняю: N действий», спиннер), раскрытие — только по тапу,
 * выбор пользователя переживает обновления. Сразу раскрываются только вопросы и подтверждения.
 */
import {
    toolMeta, toolTarget, approvalDetailsOf, maskSensitiveValue, STATUS_META, fmtDuration, fmtTime, fmtTokens, modelShort,
    copyText, findShell, liveText, resultMarkdown, isWorkPath, attachmentName, linkifyWork, fileUrl,
} from './util.js';
import { segmentsOf } from './segments.js';
export { segmentsOf } from './segments.js';

const ACTIVE = ['pending', 'running', 'approval', 'waiting'];
const COLLAPSE_FROM = 3;

/** Есть ли в поддереве вызова запрос к человеку (approval/waiting) — карточку раскрываем принудительно,
 *  иначе вложенное подтверждение субагента не видно, пока пользователь не раскроет панель сам. */
function subtreeHasAttention(items, depth = 0) {
    if (depth > 32)
        return false;
    for (const it of items || []) {
        for (const t of it?.tools || []) {
            if (t.status === 'approval' || t.status === 'waiting')
                return true;
            if (subtreeHasAttention(t.items, depth + 1))
                return true;
        }
    }
    return false;
}

/** Сегмент несёт вопрос/разрешение (attention) — такие сегменты всегда видны, даже вне окна виртуализации. */
function segHasAttention(seg) {
    if (seg.item) return subtreeHasAttention([seg.item]);
    // steps: entries — инструменты (tool) и think (item)
    for (const e of seg.entries || []) {
        const t = e.tool;
        if (t && (t.status === 'approval' || t.status === 'waiting')) return true;
        if (t && subtreeHasAttention(t.items)) return true;
        if (e.item && subtreeHasAttention([e.item])) return true;
    }
    return false;
}

const SEG_TAG = {
    user: 'microchat-user',
    assistant: 'microchat-assistant',
    steps: 'microchat-steps',
    summary: 'microchat-summary',
    error: 'microchat-error',
};

ODA({ is: 'microchat-feed',
    imports: 'oda//button',
    template: /*html*/`
        <style>
            :host { @apply --vertical; gap: 12px; min-width: 0; }
            .earlier { align-self: center; font-size: var(--font-size-s); color: var(--muted-color); }
        </style>
        <oda-button class="earlier" ~if="hasEarlier" @tap="showEarlier">Показать ранее ({{earlierCount}})</oda-button>
        <div ~for="visibleSegments" ~is="tag($for.item)" :data="$for.item.item" :group="$for.item" :artifacts="$for.item.artifacts" :nested></div>
    `,
    items: [],
    nested: false,
    // виртуализация: рендерим последние N сегментов, остальное — по кнопке «показать ранее».
    // Тяжёлая задача (сотни реплик с markdown/скриншотами) иначе взрывает память при открытии.
    shown: 60,
    get segments() {
        return segmentsOf(this.items, this.$pdp?.streams || {}, this.nested);
    },
    get visibleSegments() {
        const s = this.segments;
        if (s.length <= this.shown) return s;
        const tail = s.slice(-this.shown);
        // вопрос/разрешение (attention) всегда в окне, даже если старше последних N —
        // иначе кнопка «Агент ждёт вас» не смогла бы показать карточку ожидания.
        const extra = s.slice(0, s.length - this.shown).filter(segHasAttention);
        return extra.length ? [...extra, ...tail] : tail;
    },
    get hasEarlier() {
        return this.segments.length > this.shown;
    },
    get earlierCount() {
        return Math.max(0, this.segments.length - this.visibleSegments.length);
    },
    showEarlier() {
        this.shown += 60;
    },
    tag(seg) {
        return SEG_TAG[seg?.kind] || 'microchat-error';
    },
});

const HOVER = /*css*/`
    .meta {
        @apply --horizontal; @apply --muted;
        align-items: center; gap: 6px; font-size: x-small; min-height: 22px;
        opacity: 0; transition: opacity .15s ease-in-out;
    }
    :host(:hover) .meta, :host(:focus-within) .meta { opacity: 1; }
    .meta oda-button { padding: 2px; border-radius: var(--radius-s); }
`;

ODA({ is: 'microchat-user',
    imports: 'oda//button, oda//icon',
    template: /*html*/`
        <style>
            :host { @apply --vertical; align-items: flex-end; min-width: 0; margin-top: 8px; }
            .bubble {
                background: var(--accent-soft);
                border-radius: var(--radius-l) var(--radius-l) var(--radius-s) var(--radius-l);
                padding: 10px 14px; max-width: min(85%, 640px); min-width: 0;
                line-height: 1.45;
                user-select: text;
                position: relative;
            }
            .bubble-text {
                white-space: pre-wrap;
                word-break: break-word;
            }
            .secret-chip {
                @apply --horizontal;
                display: inline-flex; align-items: center; gap: 4px;
                padding: 1px 8px; border-radius: 999px;
                background: var(--content-background);
                border: 1px solid var(--accent-color);
                color: var(--accent-color);
                font-size: 12px; font-weight: 600;
                vertical-align: baseline;
            }
            .bubble[queued] { opacity: .6; border: 1px dashed var(--accent-color); }
            .queued { @apply --horizontal; @apply --muted; align-items: center; gap: 4px; font-size: x-small; margin-top: 4px; }
            .queued oda-button { padding: 0; border-radius: 50%; }
            .att { @apply --horizontal; flex-wrap: wrap; gap: 4px; justify-content: flex-end; margin-top: 4px; }
            .att span { @apply --chip; cursor: pointer; }
            ${HOVER}
        </style>
        <div class="bubble" ~if="text" :queued="data?.queued">
            <div class="bubble-text"><span ~for="parts"><span ~if="$for.item.secret" class="secret-chip" :title="$for.item.hint"><oda-icon icon="carbon:locked" :icon-size="12"></oda-icon>{{$for.item.label}}</span><span ~if="!$for.item.secret">{{$for.item.text}}</span></span></div>
        </div>
        <div class="queued" ~if="data?.queued">
            <oda-icon icon="carbon:time" :icon-size="12"></oda-icon><span>в очереди — агент прочтёт после текущего шага</span>
            <oda-button icon="carbon:close" :icon-size="12" title="Отменить" @tap="unqueue"></oda-button>
        </div>
        <div class="att" ~if="data?.attachments?.length">
            <span ~for="data.attachments" :title="$for.item.path" @tap="open($for.item.path)">
                <oda-icon icon="carbon:attachment" :icon-size="12"></oda-icon>{{attachmentName($for.item)}}
            </span>
        </div>
        <div class="meta" ~if="!data?.queued">
            <oda-icon ~if="data?.voice" icon="carbon:microphone" :icon-size="12" title="Сказано голосом"></oda-icon>
            <span>{{time}}</span>
            <oda-button icon="carbon:copy" :icon-size="14" title="Копировать" @tap="copy"></oda-button>
            <oda-button ~if="!nested" icon="carbon:undo" :icon-size="14" title="Вернуться к этому сообщению (изменить и отправить заново)" :disabled="busy" @tap="revert"></oda-button>
        </div>
    `,
    data: null,
    group: null,
    nested: false,
    get text() { return String(this.data?.content || ''); },
    /** Обычный текст сообщения; ссылки secret:<id>#<field> показаны чипом «… скрыт в #system». */
    get parts() {
        const raw = this.text;
        const labels = { password: 'Пароль', token: 'Токен', api_key: 'API-' + 'ключ', client_secret: 'Секрет клиента', access_token: 'Токен доступа', secret: 'Секрет', private_key: 'Ключ', cookie: 'Cookie', passphrase: 'Парольная фраза' };
        const out = [];
        const re = /secret:[a-z0-9._-]+#([a-z0-9_-]+)/gi;
        let last = 0;
        let m;
        while ((m = re.exec(raw))) {
            if (m.index > last)
                out.push({ text: raw.slice(last, m.index) });
            const f = String(m[1] || '').toLowerCase();
            const label = (labels[f] || 'Секрет') + ' скрыт в #system';
            out.push({ secret: true, label, hint: 'Значение зашифровано в #system пользователя и не показывается в чате' });
            last = m.index + m[0].length;
        }
        if (last < raw.length)
            out.push({ text: raw.slice(last) });
        return out.length ? out : [{ text: raw }];
    },
    get time() { return fmtTime(this.data?.time); },
    get busy() { return this.$pdp?.status === 'running'; },
    attachmentName,
    copy() { copyText(this.text); },
    open(path) { findShell(this)?.openWorkPath(path); },
    revert() { findShell(this)?.revert(this.data); },
    unqueue() { findShell(this)?.unqueue(this.data); },
});

ODA({ is: 'microchat-assistant',
    imports: 'oda//button, oda//icon, oda//markdown//markdown-viewer',
    template: /*html*/`
        <style>
            :host { @apply --vertical; gap: 4px; min-width: 0; }
            .reasoning { @apply --vertical; border-left: 2px solid var(--subtle-border); padding: 2px 0 2px 10px; font-size: small; }
            .reasoning .head { @apply --horizontal; @apply --muted; align-items: center; gap: 6px; cursor: pointer; user-select: none; }
            .reasoning .body { @apply --muted; white-space: pre-wrap; word-break: break-word; max-height: 240px; overflow-y: auto; user-select: text; }
            .text { min-width: 0; line-height: 1.6; user-select: text; }
            .text[error] { color: var(--error-color); }
            .text[caret]::after { content: '▍'; animation: blink 1s steps(1) infinite; opacity: .6; }
            @keyframes blink { 50% { opacity: 0; } }
            .doc { @apply --chip; cursor: pointer; align-self: flex-start; font-size: small; padding: 3px 10px; }
            .doc:hover { background: var(--accent-soft); }
            ${HOVER}
        </style>
        <div class="reasoning" ~if="reasoning">
            <div class="head" @tap="showReasoning = !showReasoning">
                <oda-icon :icon="thinkingNow ? 'spinners:3-dots-bounce' : 'carbon:idea'" :icon-size="14"></oda-icon>
                <span>{{thinkingNow ? 'Рассуждаю…' : 'Рассуждение'}}</span>
                <oda-icon :icon="reasoningOpen ? 'carbon:chevron-down' : 'carbon:chevron-right'" :icon-size="12"></oda-icon>
            </div>
            <div class="body" ~if="reasoningOpen">{{reasoning}}</div>
        </div>
        <div class="text" ~if="text" :error="data?.error" :caret="streamingText">
            <oda-markdown-viewer vertical :value="md"></oda-markdown-viewer>
        </div>
        <div class="meta" ~if="text && !streamingText">
            <oda-button icon="carbon:copy" :icon-size="14" title="Копировать" @tap="copy"></oda-button>
            <span>{{info}}</span>
            <span ~if="data?.interrupted">· прервано собеседником</span>
            <span ~if="data?.stopped && !data?.interrupted">· остановлено</span>
        </div>
    `,
    data: null,
    group: null,
    artifacts: null,
    nested: false,
    showReasoning: false,
    get stream() { return this.$pdp?.streams?.[this.data?.id]; },
    get text() { return liveText(this.data?.content, this.stream?.content); },
    get reasoning() { return liveText(this.data?.reasoning, this.stream?.reasoning); },
    /** Стрим — как есть (ссылки дорисуются по завершении), готовый ответ — с WORK-ссылками. */
    get md() { return this.streamingText ? this.text : linkifyWork(this.text, this.artifacts || new Map()); },
    get streamingText() { return !!this.stream?.content && !this.stream?.tool && !this.data?.durationMs; },
    get thinkingNow() { return !!this.stream?.reasoning && !this.stream?.content && !this.stream?.tool && !this.data?.durationMs; },
    get reasoningOpen() { return this.showReasoning || this.thinkingNow; },
    get info() {
        const u = this.data?.usage;
        const tps = Number(u?.tokPerSec ?? u?.timings?.predicted_per_second) || 0;
        const ttft = Number(u?.ttftMs) || 0;
        return [
            modelShort(this.data?.model),
            fmtDuration(this.data?.durationMs),
            tps > 0 ? `${tps.toFixed(1)} tok/s` : '',
            ttft > 0 ? `TTFT ${fmtDuration(ttft)}` : '',
            u?.total ? fmtTokens(u.prompt) + ' → ' + fmtTokens(u.completion) + ' ток.' : '',
        ].filter(Boolean).join(' · ');
    },
    copy() { copyText(this.text); },
});

ODA({ is: 'microchat-steps',
    imports: 'oda//icon',
    template: /*html*/`
        <style>
            :host { @apply --vertical; gap: 4px; min-width: 0; }
            .head { @apply --horizontal; @apply --muted; align-items: center; gap: 8px; font-size: small; cursor: pointer; user-select: none; padding: 2px 0; }
            .head:hover { color: var(--content-color); }
            .icons { @apply --horizontal; gap: 2px; }
            .bad { color: var(--error-color); }
            .list { @apply --vertical; gap: 4px; }
        </style>
        <div class="head" ~if="collapsible" @tap="toggle">
            <oda-icon :icon="active ? 'spinners:3-dots-bounce' : 'carbon:task'" :icon-size="14"></oda-icon>
            <span>{{summary}}</span>
            <span class="icons"><oda-icon ~for="icons" :icon="$for.item" :icon-size="12"></oda-icon></span>
            <span class="bad" ~if="errors">· ошибок: {{errors}}</span>
            <span ~if="duration">· {{duration}}</span>
            <oda-icon :icon="open ? 'carbon:chevron-down' : 'carbon:chevron-right'" :icon-size="12"></oda-icon>
        </div>
        <div class="list" ~if="open">
            <div ~for="entries" ~is="$for.item.kind === 'tool' ? 'microchat-tool' : 'microchat-think'" :data="$for.item.kind === 'tool' ? $for.item.tool : $for.item.item" :turn="$for.item.turn"></div>
        </div>
    `,
    data: null,
    group: null,
    nested: false,
    get entries() { return this.group?.entries || []; },
    get tools() { return this.entries.filter(e => e.kind === 'tool').map(e => e.tool); },
    get attention() { return this.tools.some(t => t.status === 'approval' || t.status === 'waiting' || subtreeHasAttention(t.items)); },
    get active() {
        if (this.tools.some(t => ACTIVE.includes(t.status)))
            return true;
        const streams = this.$pdp?.streams || {};
        return this.entries.some(e => e.kind === 'think' && streams[e.item.id] && !e.item.durationMs);
    },
    get collapsible() { return this.tools.length >= COLLAPSE_FROM; },
    /** Свёрнуто по умолчанию (прогресс — строкой «Выполняю: N действий»); раскрывают тап и attention. */
    get open() {
        if (this.attention)
            return true;
        if (!this.collapsible)
            return true;
        const user = this.$pdp?.groupOpen?.[this.group?.id];
        return user ?? false;
    },
    get errors() { return this.tools.filter(t => t.status === 'error').length; },
    get duration() { return fmtDuration(this.tools.reduce((s, t) => s + (Number(t.durationMs) || 0), 0)); },
    get icons() { return [...new Set(this.tools.map(t => toolMeta(t.name, t).icon))].slice(0, 6); },
    get summary() {
        const n = this.tools.length;
        const w = n % 10 === 1 && n % 100 !== 11 ? 'действие' : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'действия' : 'действий');
        return (this.active ? 'Выполняю: ' : '') + n + ' ' + w;
    },
    toggle() { findShell(this)?.toggleGroup(this.group?.id, !this.open); },
});

ODA({ is: 'microchat-think',
    imports: 'oda//icon',
    template: /*html*/`
        <style>
            :host { @apply --horizontal; @apply --muted; align-items: flex-start; gap: 6px; font-size: small; padding: 2px 0 2px 10px; border-left: 2px solid var(--subtle-border); cursor: pointer; min-width: 0; }
            span { white-space: pre-wrap; word-break: break-word; min-width: 0; user-select: text; }
            span[clip] { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        </style>
        <oda-icon no-flex :icon="live ? 'spinners:3-dots-bounce' : 'carbon:idea'" :icon-size="14" @tap="open = !open"></oda-icon>
        <span flex :clip="!open && !live" @tap="open = !open">{{text}}</span>
    `,
    data: null,
    turn: null,
    open: false,
    get stream() { return this.$pdp?.streams?.[this.data?.id]; },
    get text() { return liveText(this.data?.reasoning, this.stream?.reasoning); },
    get live() { return !!this.stream && !this.data?.durationMs; },
});

ODA({ is: 'microchat-tool',
    imports: 'oda//button, oda//icon, oda//markdown//markdown-viewer',
    template: /*html*/`
        <style>
            :host { @apply --vertical; @apply --card; min-width: 0; overflow: hidden; font-size: small; }
            .row { @apply --horizontal; align-items: center; gap: 8px; padding: 6px 10px; cursor: pointer; user-select: none; min-width: 0; }
            .row:hover { background: var(--code-background); }
            .row:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring-color); outline-offset: -2px; border-radius: var(--radius-m); }
            .label { font-weight: 600; white-space: nowrap; }
            .target { @apply --muted; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; font-family: var(--font-mono); font-size: 12px; }
            .target[link] { text-decoration: underline dotted; cursor: pointer; }
            .aux { @apply --muted; white-space: nowrap; font-size: x-small; }
            .plus { color: var(--success-color); }
            .minus { color: var(--error-color); }
            oda-icon[bad] { fill: var(--error-color); }
            oda-icon[good] { fill: var(--success-color); }
            oda-icon[hold] { fill: var(--accent-color); }
            .details { @apply --vertical; gap: 8px; padding: 0 10px 10px; min-width: 0; }
            .caption { @apply --muted; font-size: x-small; text-transform: uppercase; letter-spacing: .04em; }
            pre {
                margin: 0; padding: 8px 10px; border-radius: var(--radius-s); background: var(--code-background);
                font-family: var(--font-mono); font-size: 12px; line-height: 1.45; overflow: auto; max-height: 360px;
                white-space: pre-wrap; word-break: break-word; user-select: text;
            }
            .diff { padding: 0; }
            .diff div { padding: 0 10px; white-space: pre-wrap; }
            .diff div[add] { background: var(--success-soft); }
            .diff div[del] { background: var(--error-soft); }
            .diff div[hunk] { @apply --muted; }
            .ask { @apply --vertical; gap: 8px; padding: 10px; border-top: 1px solid var(--subtle-border); background: var(--accent-soft); }
            .ask .q { font-weight: 600; line-height: 1.4; white-space: pre-wrap; }
            .ask .why { @apply --muted; font-size: x-small; }
            .ask .purpose { font-weight: 500; line-height: 1.4; white-space: pre-wrap; user-select: text; }
            .ask .summary { @apply --vertical; gap: 3px; font-size: 12px; line-height: 1.4; user-select: text; }
            .ask .summary-line { overflow-wrap: anywhere; }
            .ask .risk-line { font-size: 12px; line-height: 1.35; }
            .ask .risk-line .risk-high { color: var(--error-color); font-weight: 600; }
            .ask .caption-inline { @apply --muted; font-size: x-small; }
            .ask .raw-details { font-size: x-small; }
            .ask .raw-details summary { @apply --muted; cursor: pointer; user-select: none; }
            .ask .raw-details pre { margin-top: 6px; max-height: 220px; }
            .btns { @apply --horizontal; flex-wrap: wrap; gap: 8px; }
            .btns oda-button { border-radius: var(--radius-s); padding: 4px 12px; box-sizing: border-box; }
            .btns .help-btn { padding: 4px 9px; font-weight: 700; min-width: 28px; }
            .always-chk {
                @apply --horizontal; align-items: center; gap: 6px;
                font-size: x-small; @apply --muted; cursor: pointer; user-select: none;
            }
            .always-chk input { width: auto; margin: 0; padding: 0; accent-color: var(--accent-color); cursor: pointer; }
            .auto-tag { padding: 1px 6px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-color); font-weight: 600; }
            .explain-box {
                padding: 8px 10px;
                border-radius: var(--radius-s);
                background: var(--content-background);
                border: 1px solid var(--subtle-border);
                font-size: 12px;
                line-height: 1.45;
                user-select: text;
            }
            .explain-err { color: var(--error-color); font-size: 12px; }
            .preview {
                padding: 8px 10px;
                border-radius: var(--radius-s);
                background: var(--subtle-background);
                border: 1px dashed var(--subtle-border);
                font-size: 12px;
                line-height: 1.45;
                display: flex;
                flex-direction: column;
                gap: 3px;
            }
            .preview-title { font-weight: 600; }
            .ghost { border: 1px solid var(--subtle-border); background: var(--content-background); }
            .danger { color: var(--error-color); fill: var(--error-color); }
            .btns oda-button[disabled] { opacity: .42; filter: grayscale(.35); cursor: default; pointer-events: none; }
            .ask-hint { @apply --horizontal; @apply --muted; align-items: center; gap: 8px; font-size: x-small; flex-wrap: wrap; }
            .select-all-btn { padding: 2px 8px; font-size: x-small; }
            .opt { cursor: pointer; transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease; }
            .opt:hover { background: var(--accent-soft); border-color: var(--accent-color); }
            .opt[selected] { background: var(--accent-soft); border-color: var(--accent-color); outline: 1.5px solid var(--accent-color); color: var(--accent-color); font-weight: 500; }
            .opt[selected]:hover { background: color-mix(in oklch, var(--accent-color) 16%, var(--content-background)); }
            .field { @apply --vertical; gap: 6px; }
            .frame { @apply --vertical; gap: 6px; }
            .frame iframe { width: 100%; height: 60vh; min-height: 360px; border: 1px solid var(--subtle-border); border-radius: var(--radius-s); background: var(--content-background); }
            .ask .lnk { color: var(--accent-color); text-decoration: underline; cursor: pointer; }
            .ask .handoff-compact { @apply --horizontal-center; gap: 6px; font-size: small; @apply --muted; }
            .ask .url { font-family: var(--font-mono); font-size: 12px; word-break: break-all; user-select: all; }
            .ask code { font-family: var(--font-mono); background: var(--code-background); padding: 0 4px; border-radius: 4px; user-select: all; }
            .field label { font-size: x-small; @apply --muted; }
            input, textarea, select {
                font: inherit; padding: 6px 8px; border-radius: var(--radius-s); border: 1px solid var(--subtle-border);
                background: var(--content-background); color: var(--content-color); outline: none; min-width: 0;
            }
            input:focus, textarea:focus, select:focus { border-color: var(--accent-color); }
            textarea { resize: vertical; min-height: 2.4em; }
            .answer { @apply --muted; padding: 0 10px 8px 34px; white-space: pre-wrap; }
            .shots { display: flex; gap: 8px; flex-wrap: wrap; }
            .shots img { max-width: 100%; max-height: 220px; border: 1px solid var(--subtle-border); border-radius: var(--radius-s); cursor: zoom-in; background: #111; }
            .sub { padding: 8px 10px 10px 14px; border-top: 1px solid var(--subtle-border); }
        </style>
        <div class="row" tabindex="0" role="button" :aria-expanded="open ? 'true' : 'false'" @tap="toggle()" @keydown="rowKey">
            <oda-icon no-flex :icon="meta.icon" :icon-size="16"></oda-icon>
            <span class="label" no-flex>{{meta.label}}</span>
            <span class="target" flex :title="linkPath ? 'Открыть ' + linkPath : target" :link="!!linkPath" @tap.stop="openArtifact">{{target}}</span>
            <oda-button ~if="browserUrl" no-flex class="ghost" icon="carbon:application-web" :icon-size="14" title="Открыть во встроенном браузере" @tap.stop="openInBrowser"></oda-button>
            <span class="aux" no-flex ~if="data?.diff"><span class="plus">+{{data.diff.added}}</span> <span class="minus">−{{data.diff.removed}}</span></span>
            <span class="aux auto-tag" no-flex ~if="data?.autoAllowed" :title="data?.scopeLabel || 'Разрешено ранее в этой задаче'">авторазрешено</span>
            <span class="aux" no-flex ~if="statusLabel">{{statusLabel}}</span>
            <span class="aux" no-flex ~if="duration">{{duration}}</span>
            <oda-icon no-flex :icon="statusIcon" :icon-size="16" :bad="['error', 'denied'].includes(data?.status)" :good="data?.status === 'ok'" :hold="attention"></oda-icon>
        </div>

        <div class="answer" ~if="answerText">↳ {{answerText}}</div>

        <div class="ask" ~if="isMove">
            <div class="q">Перенести задачу в «{{moveInfo.targetLabel}}» и продолжить?</div>
            <div class="why" ~if="moveInfo.reason">{{moveInfo.targetPath}} — {{moveInfo.reason}}</div>
            <div class="btns">
                <oda-button hide-icon accent-invert label="Перенести и продолжить" :disabled="replyBusy" @tap="approve(true)"></oda-button>
                <oda-button hide-icon class="ghost danger" label="Отмена" :disabled="replyBusy" @tap="approve(false)"></oda-button>
            </div>
        </div>

        <div class="ask" ~if="isApproval">
            <div class="q">Разрешить действие «{{approvalInfo.action}}»{{approvalInfo.target ? ': ' + approvalInfo.target : ''}}?</div>
            <div class="purpose" ~if="approvalInfo.purpose"><span class="caption-inline">Зачем:</span> {{approvalInfo.purpose}}</div>
            <div class="summary" ~if="approvalInfo.summary.length">
                <div class="summary-line" ~for="approvalInfo.summary"><span class="caption-inline">{{$for.item.label}}:</span> {{$for.item.value}}</div>
            </div>
            <div class="risk-line" ~if="approvalInfo.risk"><span class="caption-inline">Риск:</span> <span ~class="{ 'risk-high': approvalInfo.riskHigh }">{{approvalInfo.risk}}</span></div>
            <div class="why" ~if="approvalInfo.techReason"><span class="caption-inline">Технически:</span> {{approvalInfo.techReason}}</div>
            <div class="preview" ~if="approvalInfo.preview">
                <div class="preview-title">{{approvalInfo.preview.title}}</div>
                <div class="summary-line" ~for="approvalInfo.preview.lines"><span class="caption-inline">{{$for.item.label}}:</span> {{$for.item.value}}</div>
                <div class="why" ~if="approvalInfo.preview.warning">{{approvalInfo.preview.warning}}</div>
            </div>
            <label class="always-chk" ~if="!data?.noAlways">
                <input type="checkbox" :checked="rememberInTask" :disabled="replyBusy" @change="rememberInTask = $event.target.checked">
                <span>Больше не спрашивать в этой задаче{{alwaysScopeText ? ' (' + alwaysScopeText + ')' : ''}}</span>
            </label>
            <label class="always-chk" ~if="data?.persistScope">
                <input type="checkbox" :checked="rememberForever" :disabled="replyBusy" @change="rememberForever = $event.target.checked">
                <span>Разрешить всегда для меня{{data.persistScope.label ? ' (' + data.persistScope.label + ')' : ''}} — сохранится в личных разрешениях</span>
            </label>
            <div class="btns">
                <oda-button hide-icon accent-invert label="Разрешить" :disabled="replyBusy" @tap="approve(true, rememberInTask, rememberForever)"></oda-button>
                <oda-button hide-icon class="ghost danger" label="Отклонить" :disabled="replyBusy" @tap="approve(false, false)"></oda-button>
                <oda-button hide-icon class="ghost help-btn" label="?" :disabled="explainLoading" title="Кратко объяснить действие и последствия с помощью ИИ" @tap="toggleExplain()"></oda-button>
            </div>
            <details class="raw-details" ~if="!data?.hideArgs">
                <summary>Параметры вызова (JSON)</summary>
                <pre>{{argsFull}}</pre>
            </details>
            <div class="explain-box" ~if="explainLoading">Анализирую действие…</div>
            <div class="explain-err" ~if="explainError && !explainLoading">{{explainError}}</div>
            <div class="explain-box" ~if="explainOpen && !explainLoading && explainText">
                <oda-markdown-viewer vertical :value="explainText"></oda-markdown-viewer>
            </div>
        </div>

        <div class="ask" ~if="isConnect">
            <div class="q">Подключить {{data.connect.label || data.connect.provider}}?</div>
            <div class="why">{{data.connect.reason}}</div>
            <div class="why" ~if="data.connect.signup">Регистрация: <span class="lnk" @tap="signupOpen = !signupOpen">{{hostOf(data.connect.signup)}}</span> · <span class="lnk" @tap="openUrl(data.connect.signup)">новая вкладка</span></div>
            <div class="frame" ~if="signupOpen && data.connect.signup">
                <iframe :src="data.connect.signup" sandbox="allow-scripts allow-forms allow-same-origin" loading="lazy"></iframe>
                <div class="why">Не загрузилось (сайт запрещает фреймы)? Откройте в новой вкладке.</div>
            </div>
            <div class="why" ~if="data.connect.docs">Документация API: <span class="lnk" @tap="openUrl(data.connect.docs)">{{hostOf(data.connect.docs)}}</span></div>
            <div class="why" ~if="data.connect.scopes?.length">Доступ: {{data.connect.scopes.join(', ')}}</div>
            <div class="why">Вход выполняете вы сами — агент не видит паролей и токенов.</div>
            <div class="field" ~if="data.connect.provider === 'token'">
                <microchat-field :field="{ id: 'base_url', label: 'Базовый URL API', type: 'text' }" :value="cred.base_url ?? data.connect.base_url" @value="setCred($event.detail.value.id, $event.detail.value.value)"></microchat-field>
                <microchat-field :field="{ id: 'token', label: 'Токен (API key)', type: 'password' }" :value="cred.token" @value="setCred($event.detail.value.id, $event.detail.value.value)"></microchat-field>
            </div>
            <div class="field" ~if="needClient">
                <div class="why">OAuth-клиент для {{data.connect.label}} в системе не настроен. Создайте его в <span class="lnk" @tap="openConsole">консоли провайдера</span>, адрес возврата: <code>{{redirectUri}}</code></div>
                <microchat-field :field="{ id: 'client_id', label: 'Client ID', type: 'text' }" :value="cred.client_id" @value="setCred($event.detail.value.id, $event.detail.value.value)"></microchat-field>
                <microchat-field :field="{ id: 'client_secret', label: 'Client secret', type: 'password' }" :value="cred.client_secret" @value="setCred($event.detail.value.id, $event.detail.value.value)"></microchat-field>
            </div>
            <div class="why" ~if="connectMsg">{{connectMsg}}</div>
            <div class="btns">
                <oda-button hide-icon accent-invert :disabled="!canConnect" :label="data.connect.provider === 'token' ? 'Сохранить' : 'Войти в ' + (data.connect.label || '')" @tap="connect()"></oda-button>
                <oda-button hide-icon class="ghost danger" label="Не подключать" @tap="approve(false)"></oda-button>
            </div>
        </div>

        <div class="ask" ~if="isHandoff">
            <div class="q">{{handoffTitle}}</div>
            <div class="why" ~if="data?.args?.reason">{{data.args.reason}}</div>
            <div class="btns" ~if="isComputerHandoff">
                <oda-button hide-icon accent-invert label="Взять управление в Мониторе" @tap="takeMonitorControl()"></oda-button>
                <oda-button hide-icon class="ghost" label="Открыть в отдельном окне" @tap="openComputer()"></oda-button>
            </div>
            <div class="handoff-compact" ~if="isBrowserHandoff && browserTabActive">
                <oda-icon icon="carbon:application-web" :icon-size="14"></oda-icon>
                <span>Жду вас во вкладке «Браузер» справа →</span>
            </div>
            <div class="btns" ~if="isBrowserHandoff && !browserTabActive">
                <oda-button hide-icon accent-invert label="Перейти в браузер" @tap="openInBrowser()"></oda-button>
                <oda-button hide-icon :accent-invert="false" label="Готово, продолжить" :disabled="replyBusy" @tap="finishHandoff()"></oda-button>
            </div>
            <textarea ~if="isComputerHandoff" placeholder="Комментарий агенту (необязательно, например: «вход выполнен» или «капча пройдена»)…" ::value="comment" @keydown="onHandoffKey"></textarea>
            <div class="btns" ~if="isComputerHandoff">
                <oda-button hide-icon :accent-invert="false" label="Готово, продолжить" :disabled="replyBusy" @tap="finishHandoff()"></oda-button>
            </div>
        </div>

        <div class="ask" ~if="isQuestion">
            <div class="q">{{data?.args?.question}}</div>
            <div class="ask-hint" ~if="multiple && options.length">
                <span>Можно выбрать несколько вариантов</span>
                <oda-button class="ghost select-all-btn" :icon="allPicked ? 'carbon:checkbox-checked-filled' : 'carbon:checkbox'" :icon-size="14" :label="allPicked ? 'Снять все' : 'Выбрать все'" @tap="toggleAll()"></oda-button>
            </div>
            <div class="btns" ~if="options.length">
                <oda-button class="opt ghost" ~for="options" :icon="multiple ? (isPicked($for.item) ? 'carbon:checkbox-checked-filled' : 'carbon:checkbox') : ''" :hide-icon="!multiple" :icon-size="16" :label="$for.item" :selected="isPicked($for.item)" @tap="pick($for.item)"></oda-button>
            </div>
            <microchat-field ~for="fields" :field="$for.item" :value="values[$for.item.id]" @value="setValue($event.detail.value.id, $event.detail.value.value)"></microchat-field>
            <!-- §7: одно поле ввода — свободный ответ в промпт-панели; в карточке только варианты и форма -->
            <div class="btns" ~if="fields.length || (multiple && options.length)">
                <oda-button hide-icon accent-invert :label="answerBtnLabel" :disabled="!canAnswer" @tap="answer()"></oda-button>
            </div>
            <div class="ask-hint" ~if="!options.length && !fields.length"><span>Свой ответ напишите в панели ввода ниже</span></div>
        </div>

        <div class="details" ~if="open">
            <div ~if="data?.name === 'task' && data?.args?.prompt">
                <div class="caption">Поручение</div>
                <pre>{{data.args.prompt}}</pre>
            </div>
            <div ~if="showArgs">
                <div class="caption">Аргументы</div>
                <pre>{{argsFull}}</pre>
            </div>
            <div ~if="diffLines.length">
                <div class="caption">Изменения</div>
                <pre class="diff"><div ~for="diffLines" :add="$for.item.cls === 'add'" :del="$for.item.cls === 'del'" :hunk="$for.item.cls === 'hunk'">{{$for.item.text}}</div></pre>
            </div>
            <div ~if="result">
                <div class="caption">{{data?.status === 'error' ? 'Ошибка' : 'Результат'}}</div>
                <oda-markdown-viewer vertical :value="resultMd"></oda-markdown-viewer>
            </div>
            <div ~if="shots.length">
                <div class="caption">Экран · {{shotsLabel}}</div>
                <div class="shots"><img ~for="shots" :src="$for.item.url" :title="$for.item.label" @tap="openComputer" loading="lazy"></div>
                <div class="btns"><oda-button hide-icon class="ghost" label="Открыть экран" @tap="openComputer"></oda-button></div>
            </div>
        </div>
        <div class="sub" ~if="data?.items?.length && open">
            <microchat-feed :items="data.items" nested></microchat-feed>
        </div>
    `,
    data: null,
    turn: null,
    userOpen: false,
    comment: '',
    picked: [],
    values: {},
    /** Запрос к человеку в поддереве (вложенный субагент) — раскрываем принудительно, как questions/подтверждения. */
    get subtreeAttention() { return subtreeHasAttention(this.data?.items); },
    get open() { return (this.attention || this.subtreeAttention) ? true : this.userOpen; },
    toggle() { this.userOpen = !this.open; },
    get meta() { return toolMeta(this.data?.name, this.data); },
    get target() { return toolTarget(this.data); },
    get approvalInfo() {
        const info = approvalDetailsOf(this.data);
        return {
            ...info,
            riskHigh: ['Изменение системного файла или настройки', 'Внешний вызов — данные уйдут внешнему сервису', 'Необратимое действие'].includes(info.risk),
        };
    },
    get artifactPath() {
        const p = this.data?.path;
        return ['write', 'edit', 'generate_image', 'read', 'save_skill'].includes(this.data?.name) && p && this.data?.status === 'ok' ? p : '';
    },
    /** Кликабельный путь карточки: результат (файл → доки) или операнд-путь WORK (форма в новой вкладке). */
    get linkPath() {
        if (this.artifactPath)
            return this.artifactPath;
        const p = String(this.data?.path || this.data?.args?.path || this.data?.args?.parent || '');
        return isWorkPath(p) && !['error', 'denied'].includes(this.data?.status) ? p : '';
    },
    get statusIcon() { return (STATUS_META[this.data?.status] || STATUS_META.pending).icon; },
    get statusLabel() {
        const s = this.data?.status;
        return s === 'ok' ? '' : (STATUS_META[s]?.label || '');
    },
    get duration() { return fmtDuration(this.data?.durationMs); },
    get isApproval() { return this.data?.status === 'approval'; },
    get isMove() { return this.data?.status === 'waiting' && (!!this.data?.moveRequest || this.data?.name === 'move_task'); },
    get moveInfo() {
        const mr = this.data?.moveRequest || {};
        const targetPath = String(mr.targetPath || this.data?.args?.target_path || '/');
        const targetLabel = String(mr.targetLabel || (targetPath === '/' ? 'WORK' : targetPath.split('/').pop()) || 'WORK');
        const reason = String(mr.reason || this.data?.args?.reason || '');
        return { targetPath, targetLabel, reason };
    },
    get isQuestion() { return this.data?.status === 'waiting' && this.data?.name === 'ask_user'; },
    get isHandoff() { return this.data?.status === 'waiting' && (this.data?.name === 'computer_handoff' || this.data?.name === 'browser_handoff'); },
    get isComputerHandoff() { return this.data?.name === 'computer_handoff'; },
    get isBrowserHandoff() { return this.data?.name === 'browser_handoff'; },
    /** Вкладка «Браузер» уже открыта и активна — форма ответа живёт в баннере над браузером. */
    get browserTabActive() {
        if (!this.isBrowserHandoff)
            return false;
        const sh = findShell(this);
        return Boolean(sh?.dockOpen && sh?.dockTab === 'browser');
    },
    get handoffTitle() {
        return this.isComputerHandoff
            ? 'Компьютер (песочница) ждёт вашего управления'
            : 'Браузер ждёт вашего действия';
    },
    get isConnect() { return this.data?.status === 'waiting' && this.data?.name === 'connect_service' && !!this.data?.connect; },
    get browserUrl() {
        const u = this.data?.browserUrl || (String(this.data?.name || '').startsWith('browser_') ? this.data?.args?.url : '');
        return (typeof u === 'string' && /^https?:\/\//i.test(u)) ? u : '';
    },
    signupOpen: false,
    hostOf(u) {
        try { return new URL(u).host; }
        catch { return String(u || ''); }
    },
    openInBrowser() {
        const sh = findShell(this);
        if (typeof sh?.openBrowserTab === 'function') {
            // У handoff не откатываем браузер на стартовый URL: показываем текущую страницу пользователя.
            sh.openBrowserTab(this.isHandoff ? '' : this.browserUrl);
            return;
        }
        if (this.browserUrl)
            window.open(this.browserUrl, '_blank');
    },
    openUrl(u) { window.open(u, '_blank'); },
    get needClient() { return !!this.data?.connect?.need_client && this.data.connect.provider !== 'token'; },
    get canConnect() {
        const p = this.data?.connect?.provider;
        if (p === 'token') return Boolean(String(this.cred?.token || '').trim());
        if (this.needClient) return Boolean(String(this.cred?.client_id || '').trim() && String(this.cred?.client_secret || '').trim());
        return true;
    },
    get redirectUri() { return location.origin + '/oauth/callback'; },
    cred: {},
    connectMsg: '',
    openConsole() { window.open(this.data?.connect?.console, '_blank'); },
    setCred(id, v) { this.cred = { ...this.cred, [id]: v }; },
    /** Данные — прямо в connect_start задачи (мимо ленты и модели); OAuth — окно входа провайдера. */
    async connect() {
        const shell = findShell(this);
        const win = this.data.connect.provider === 'token' ? null : window.open('about:blank', 'work-oauth', 'width=520,height=700');
        const res = await shell?.$item?.fetch('connect_start', {}, JSON.stringify({ call: this.data.id, origin: location.origin, ...this.cred }));
        if (res?.auth_url) {
            if (win)
                win.location = res.auth_url;
            else
                window.open(res.auth_url, '_blank');
            this.connectMsg = 'Завершите вход в открывшемся окне — агент продолжит сам.';
            return;
        }
        win?.close();
        this.connectMsg = res?.ok ? 'Подключено.' : (res?.error || 'Не удалось подключить');
    },
    get attention() { return this.isApproval || this.isQuestion || this.isHandoff; },
    get options() { return Array.isArray(this.data?.args?.options) ? this.data.args.options.map(String) : []; },
    get multiple() { return !!this.data?.args?.multiple; },
    get allPicked() { return this.options.length > 0 && this.options.every(o => this.picked.includes(o)); },
    get answerBtnLabel() { return (this.multiple && this.picked.length) ? 'Ответить (' + this.picked.length + ')' : 'Ответить'; },
    get fields() { return Array.isArray(this.data?.args?.fields) ? this.data.args.fields : []; },
    get canAnswer() {
        if (this.fields.length) {
            const hasReq = this.fields.some(f => f.required);
            if (hasReq)
                return this.fields.every(f => !f.required || (this.values[f.id] != null && this.values[f.id] !== ''));
            if (this.options.length)
                return !!(this.picked.length || Object.values(this.values).some(v => v != null && v !== ''));
            return true;
        }
        return !!this.picked.length;
    },
    get answerText() {
        if (this.data?.name !== 'ask_user' || this.isQuestion)
            return '';
        const parts = [];
        if (this.data?.answer)
            parts.push(this.data.answer);
        if (this.data?.values && Object.keys(this.data.values).length)
            parts.push(Object.entries(this.data.values).map(([k, v]) => k + ': ' + v).join('; '));
        return parts.join(' · ');
    },
    get showArgs() {
        const a = this.data?.args;
        return a && Object.keys(a).length && !['todo_write', 'ask_user', 'task'].includes(this.data?.name);
    },
    get argsFull() {
        if (this.data?.hideArgs)
            return '(параметры скрыты политикой безопасности)';
        return JSON.stringify(maskSensitiveValue(this.data?.args || {}), null, 2);
    },
    get diffLines() {
        const t = this.data?.diff?.text;
        if (!t)
            return [];
        return String(t).split('\n').map(line => ({
            text: line,
            cls: line.startsWith('@@') ? 'hunk' : line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : '',
        }));
    },
    get result() {
        if (this.data?.name === 'task' && this.data?.items?.length && this.data?.status === 'ok')
            return '**Отчёт субагента**\n\n' + String(this.data.result || '');
        return resultMarkdown(this.data);
    },
    get resultMd() { return linkifyWork(this.result); },
    /** Скриншоты вызова (computer_screenshot/action/handoff) — миниатюры в карточке. */
    get shots() { return Array.isArray(this.data?.images) ? this.data.images.filter(s => s?.url || s?.path).map(s => ({ ...s, url: s.url || fileUrl(s.path) })) : []; },
    get shotsLabel() { return this.shots.map(s => s.label).filter(Boolean).join('; ') || this.shots.length; },
    get shotName() { return String(this.data?.args?.name || 'main'); },
    openComputer() { window.open('/~computer/' + encodeURIComponent(this.shotName), 'work-computer'); },
    attached() {
        if (this.attention || this.subtreeAttention)
            this.async(() => this.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }), 50);
    },
    /** Строка вызова доступна с клавиатуры: Enter / Пробел раскрывают, как тап. */
    rowKey(e) {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' '))
            return;
        e.preventDefault();
        this.toggle();
    },
    openArtifact() {
        if (this.linkPath)
            findShell(this)?.openWorkPath(this.linkPath);
        else
            this.toggle();
    },
    inputType(t) {
        return t === 'number' ? 'number' : t === 'date' ? 'date' : 'text';
    },
    isPicked(o) { return this.picked.includes(o); },
    toggleAll() {
        if (!this.options.length)
            return;
        this.picked = this.allPicked ? [] : [...this.options];
    },
    pick(o) {
        if (!this.multiple) {
            this.picked = [o];
            if (!this.fields.length)
                this.answer();
            return;
        }
        this.picked = this.picked.includes(o) ? this.picked.filter(x => x !== o) : [...this.picked, o];
    },
    setValue(id, v) {
        this.values = { ...this.values, [id]: v };
    },
    /** Ответ карточки: только выбранные варианты и поля; свободный текст — в промпт-панели (§7). */
    answer() {
        const shell = findShell(this);
        if (!shell)
            return;
        const text = this.picked.join(', ');
        if (this.fields.length)
            return shell.reply(this.data.id, { values: this.values, content: text || undefined });
        shell.reply(this.data.id, { content: text });
    },
    explainOpen: false,
    explainLoading: false,
    explainError: '',
    explainLocal: '',
    rememberInTask: false,
    rememberForever: false,
    replyBusy: false,
    get explainText() {
        return this.explainLocal || this.data?.explanation || '';
    },
    get alwaysScopeText() {
        return String(this.data?.approvalLabel || '').trim();
    },
    async toggleExplain() {
        if (this.explainLoading)
            return;
        if (this.explainText) {
            this.explainOpen = !this.explainOpen;
            return;
        }
        const shell = findShell(this);
        if (typeof shell?.explainCall !== 'function') {
            this.explainError = 'Пояснение недоступно вне окна задачи';
            return;
        }
        this.explainLoading = true;
        this.explainError = '';
        this.explainOpen = true;
        try {
            const res = await shell.explainCall(this.data.id);
            if (res?.ok && res.text)
                this.explainLocal = String(res.text);
            else
                this.explainError = res?.error || 'Не удалось получить пояснение от модели';
        }
        catch (e) {
            this.explainError = String(e?.message || e || 'Ошибка запроса');
        }
        finally {
            this.explainLoading = false;
        }
    },
    async takeMonitorControl() {
        await findShell(this)?.openMonitor?.(true);
    },
    onHandoffKey(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this.finishHandoff();
        }
    },
    async finishHandoff() {
        if (this.replyBusy)
            return;
        this.replyBusy = true;
        try {
            const shell = findShell(this);
            if (!shell)
                return;
            if (this.isComputerHandoff)
                await shell.setComputerControl?.('agent');
            const text = String(this.comment || '').trim() || 'Готово, управление возвращено — продолжай.';
            const callId = shell.data?.waiting?.call || this.data?.id;
            if (this.isBrowserHandoff)
                shell.browserHandoff = null;
            await shell.reply(callId, { content: text });
        }
        finally {
            this.replyBusy = false;
        }
    },
    async approve(accept, always, persist = false) {
        if (this.replyBusy)
            return;
        this.replyBusy = true;
        try {
            await findShell(this)?.reply(this.data.id, { accept, always: !!always, persist: !!persist, content: String(this.comment || '').trim() || undefined });
        }
        finally {
            this.replyBusy = false;
        }
    },
});

ODA({ is: 'microchat-summary',
    imports: 'oda//icon, oda//markdown//markdown-viewer',
    template: /*html*/`
        <style>
            :host { @apply --vertical; @apply --muted; font-size: small; }
            .head { @apply --horizontal; align-items: center; gap: 8px; cursor: pointer; user-select: none; }
            .head::before, .head::after { content: ''; flex: 1; border-top: 1px dashed var(--subtle-border); }
            .body { @apply --card; padding: 8px 12px; margin-top: 6px; }
        </style>
        <div class="head" @tap="open = !open">
            <oda-icon icon="carbon:shrink-screen" :icon-size="14"></oda-icon>
            <span>Контекст сжат — ранняя часть свёрнута в сводку</span>
        </div>
        <div class="body" ~if="open"><oda-markdown-viewer vertical :value="md"></oda-markdown-viewer></div>
    `,
    data: null,
    nested: false,
    open: false,
    get md() { return linkifyWork(this.data?.content); },
});

ODA({ is: 'microchat-error',
    imports: 'oda//icon, oda//button',
    template: /*html*/`
        <style>
            :host { @apply --horizontal; align-items: flex-start; gap: 8px; padding: 8px 12px; border-radius: var(--radius-m); background: var(--error-soft); font-size: small; }
            span { flex: 1; white-space: pre-wrap; word-break: break-word; user-select: text; }
        </style>
        <oda-icon icon="carbon:warning" :icon-size="16" no-flex></oda-icon>
        <span>{{data?.content || 'Ошибка'}}</span>
    `,
    data: null,
    nested: false,
});

ODA({ is: 'microchat-todos',
    imports: 'oda//icon',
    template: /*html*/`
        <style>
            :host { @apply --vertical; @apply --card; font-size: small; overflow: hidden; }
            .head { @apply --horizontal; align-items: center; gap: 8px; padding: 6px 10px; cursor: pointer; user-select: none; }
            .bar { flex: 1; height: 4px; border-radius: 2px; background: var(--subtle-border); overflow: hidden; }
            .bar > div { height: 100%; background: var(--accent-color); transition: width .3s; }
            .now { @apply --muted; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 2; min-width: 0; }
            .list { @apply --vertical; gap: 2px; padding: 0 10px 8px; max-height: 30vh; overflow-y: auto; }
            .item { @apply --horizontal; align-items: flex-start; gap: 6px; line-height: 1.4; }
            .item[done] span { text-decoration: line-through; @apply --muted; }
            .item[active] span { font-weight: 600; }
        </style>
        <div class="head" @tap="open = !open">
            <oda-icon icon="carbon:list-checked" :icon-size="16"></oda-icon>
            <b>План {{done}}/{{todos.length}}</b>
            <span class="now" ~if="!open && current">{{current}}</span>
            <div class="bar"><div ~style="{width: pct + '%'}"></div></div>
            <oda-icon :icon="open ? 'carbon:chevron-down' : 'carbon:chevron-right'" :icon-size="12"></oda-icon>
        </div>
        <div class="list" ~if="open">
            <div class="item" ~for="todos" :done="$for.item.status === 'completed'" :active="$for.item.status === 'in_progress'">
                <oda-icon no-flex :icon="icon($for.item.status)" :icon-size="14"></oda-icon>
                <span>{{$for.item.content}}</span>
            </div>
        </div>
    `,
    todos: [],
    open: false,
    get done() { return this.todos.filter(t => t.status === 'completed').length; },
    get pct() { return this.todos.length ? Math.round(this.done / this.todos.length * 100) : 0; },
    get current() { return this.todos.find(t => t.status === 'in_progress')?.content || ''; },
    icon(s) {
        return s === 'completed' ? 'carbon:checkbox-checked' : s === 'in_progress' ? 'carbon:in-progress' : 'carbon:checkbox';
    },
});

ODA({ is: 'microchat-field',
    template: /*html*/`
        <style>
            :host { @apply --vertical; gap: 2px; font-size: small; }
            label { font-size: x-small; @apply --muted; }
            input, textarea, select {
                font: inherit; padding: 6px 8px; border-radius: var(--radius-s); border: 1px solid var(--subtle-border);
                background: var(--content-background); color: var(--content-color); outline: none; min-width: 0;
            }
            input:focus, textarea:focus, select:focus { border-color: var(--accent-color); }
            textarea { resize: vertical; min-height: 3em; }
            .check { @apply --horizontal; align-items: center; gap: 6px; }
        </style>
        <label ~if="type !== 'checkbox'">{{field?.label}}{{field?.required ? ' *' : ''}}</label>
        <select ~if="type === 'select'" @change="emit($event.target.value)">
            <option value=""></option>
            <option ~for="choices" :value="$for.item" :selected="value === $for.item">{{$for.item}}</option>
        </select>
        <div class="check" ~if="type === 'checkbox'">
            <input type="checkbox" :checked="!!value" @change="emit($event.target.checked)">
            <span>{{field?.label}}</span>
        </div>
        <textarea ~if="type === 'textarea'" :value="value ?? ''" @input="emit($event.target.value)"></textarea>
        <input ~if="type === 'text' || type === 'number' || type === 'date' || type === 'password'" :type="type" autocomplete="off" :value="value ?? ''" @input="emit($event.target.value)">
    `,
    field: null,
    value: undefined,
    get type() {
        const t = this.field?.type;
        return ['select', 'checkbox', 'textarea', 'number', 'date', 'password'].includes(t) ? t : 'text';
    },
    get choices() { return (this.field?.options || []).map(String); },
    attached() {
        if (this.value === undefined && this.field?.value !== undefined)
            this.emit(this.field.value);
    },
    emit(v) {
        this.fire('value', { id: this.field?.id, value: v });
    },
});
