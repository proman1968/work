const HISTORY_KEY = 'work:search:history';
const HIDE_AUDITS_KEY = 'work:search:hideAudits';
const PAGE_SIZE = 20;

const EXAMPLE_QUERIES = [
  'просроченные задачи',
  'договор поставки',
  'регламент согласования',
  'итоги недели',
];

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function queryTokens(rawQ) {
  return [...new Set((String(rawQ || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []))].slice(0, 12);
}

function buildSnippetParts(text, tokens) {
  const src = String(text || '');
  if (!src)
    return [];
  if (!tokens?.length)
    return [{ text: src, hit: false }];
  const stems = tokens.map(t => (t.length > 5 ? t.slice(0, Math.max(4, t.length - 2)) : t)).filter(Boolean);
  if (!stems.length)
    return [{ text: src, hit: false }];
  const re = new RegExp(`(${stems.map(escapeRegExp).join('|')}[\\p{L}\\p{N}]*)`, 'giu');
  const out = [];
  let last = 0;
  for (const m of src.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last)
      out.push({ text: src.slice(last, idx), hit: false });
    out.push({ text: m[0], hit: true });
    last = idx + m[0].length;
  }
  if (last < src.length)
    out.push({ text: src.slice(last), hit: false });
  return out.length ? out : [{ text: src, hit: false }];
}

function parseOverviewParagraphs(text, maxRef = 8) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trimEnd());
  const blocks = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed)
      continue;
    const isBullet = /^[-*•]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed);
    const cleanLine = trimmed.replace(/^[-*•]\s+/, '').replace(/^#{1,4}\s+/, '');
    const tokens = [];
    const re = /(\*\*[^*]+\*\*)|(\[(\d{1,2})\])/g;
    let last = 0;
    for (const m of cleanLine.matchAll(re)) {
      const idx = m.index ?? 0;
      if (idx > last)
        tokens.push({ kind: 'text', text: cleanLine.slice(last, idx) });
      if (m[1]) {
        tokens.push({ kind: 'bold', text: m[1].slice(2, -2) });
      }
      else if (m[2]) {
        const num = Number(m[3]);
        if (num >= 1 && num <= maxRef)
          tokens.push({ kind: 'cite', num, text: `[${num}]` });
        else
          tokens.push({ kind: 'text', text: m[2] });
      }
      last = idx + m[0].length;
    }
    if (last < cleanLine.length)
      tokens.push({ kind: 'text', text: cleanLine.slice(last) });
    blocks.push({ isBullet, tokens: tokens.length ? tokens : [{ kind: 'text', text: cleanLine }] });
  }
  return blocks;
}

function formatDateTime(ts) {
  const n = Number(ts);
  if (!n || !Number.isFinite(n))
    return '';
  try {
    return new Date(n).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  catch {
    return '';
  }
}

function shouldAutoOverview(q) {
  const s = String(q || '').trim();
  if (!s)
    return false;
  if (s.includes('?'))
    return true;
  const words = s.split(/\s+/).filter(Boolean);
  return words.length >= 2;
}

export default {
  icon: 'icons:search',
  label: 'Поиск',
  order: 4.5,
  allowExternal: false,
  component: {
    imports: 'oda//icon, oda//button, oda//tabs, ~/lib//icon',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                padding: 18px 24px 28px;
                gap: 14px;
                overflow-y: auto;
                background: var(--content-background);
                color: var(--content-color);
                box-sizing: border-box;
            }
            .shell {
                @apply --vertical;
                gap: 14px;
                width: 100%;
                max-width: 920px;
                margin: 0 auto;
            }
            .search-header {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 10px;
                font-size: 13px;
                color: var(--muted-color);
            }
            .search-where {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
            }
            .scope-switch {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                background: var(--subtle-background);
                border: 1px solid var(--subtle-border);
                border-radius: 999px;
                padding: 2px;
            }
            .scope-pill {
                border: none;
                background: transparent;
                color: var(--muted-color);
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                padding: 4px 10px;
                border-radius: 999px;
                cursor: pointer;
                transition: background .12s, color .12s;
            }
            .scope-pill[active] {
                background: var(--accent-color, #4f46e5);
                color: #fff;
            }
            .search-bar {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding: 6px 10px 6px 14px;
                border: 1px solid var(--control-border-color);
                border-radius: 12px;
                background: var(--subtle-background);
                box-shadow: 0 1px 4px var(--shadow-color, rgba(0, 0, 0, 0.05));
            }
            .search-bar:focus-within {
                border-color: var(--accent-color, #4f46e5);
                box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-color, #4f46e5) 18%, transparent);
            }
            .search-bar input {
                @apply --flex;
                border: none;
                outline: none;
                background: transparent;
                font-size: 15px;
                color: inherit;
                min-width: 0;
            }
            .clear-btn {
                border: none;
                background: transparent;
                color: var(--muted-color);
                cursor: pointer;
                padding: 4px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                border-radius: 50%;
            }
            .clear-btn:hover {
                background: var(--subtle-border);
                color: inherit;
            }
            .toolbar-row {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                flex-wrap: wrap;
                gap: 10px;
            }
            .controls-right {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }
            .filter-toggle {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                font-size: 12px;
                color: var(--muted-color);
                cursor: pointer;
                user-select: none;
                padding: 4px 10px;
                border-radius: 999px;
                border: 1px solid var(--subtle-border);
                background: var(--subtle-background);
            }
            .filter-toggle input {
                margin: 0;
                accent-color: var(--accent-color, #4f46e5);
            }
            .start-box {
                @apply --vertical;
                gap: 16px;
                padding: 10px 0;
            }
            .start-group {
                @apply --vertical;
                gap: 8px;
            }
            .start-head {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                font-size: 12px;
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: .04em;
                color: var(--muted-color);
            }
            .chips-wrap {
                @apply --horizontal;
                flex-wrap: wrap;
                gap: 8px;
            }
            .query-chip {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                padding: 6px 12px;
                border-radius: 999px;
                border: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                color: inherit;
                font: inherit;
                font-size: 13px;
                cursor: pointer;
                transition: border-color .12s, background .12s;
            }
            .query-chip:hover {
                border-color: var(--accent-color, #4f46e5);
                background: color-mix(in srgb, var(--accent-color, #4f46e5) 8%, transparent);
            }
            .chip-del {
                border: none;
                background: transparent;
                color: var(--muted-color);
                cursor: pointer;
                padding: 0 2px;
                font-size: 14px;
                line-height: 1;
            }
            .chip-del:hover {
                color: var(--error-color, #dc2626);
            }
            .ai-card {
                @apply --vertical;
                gap: 10px;
                padding: 14px 16px;
                border-radius: 12px;
                border: 1px solid color-mix(in srgb, var(--accent-color, #4f46e5) 28%, var(--subtle-border));
                background: linear-gradient(135deg,
                    color-mix(in srgb, var(--accent-color, #4f46e5) 7%, var(--content-background)) 0%,
                    color-mix(in srgb, var(--accent-color, #4f46e5) 2%, var(--subtle-background)) 100%);
            }
            .ai-prompt-banner {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 10px 14px;
                border-radius: 10px;
                border: 1px dashed color-mix(in srgb, var(--accent-color, #4f46e5) 35%, var(--subtle-border));
                background: color-mix(in srgb, var(--accent-color, #4f46e5) 5%, var(--content-background));
                font-size: 13px;
            }
            .ai-head {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
            }
            .ai-title {
                @apply --horizontal;
                align-items: center;
                gap: 7px;
                font-size: 13px;
                font-weight: 700;
                color: var(--accent-color, #4f46e5);
            }
            .ai-model {
                font-size: 11px;
                color: var(--muted-color);
                font-weight: 500;
            }
            .ai-body {
                @apply --vertical;
                gap: 6px;
                font-size: 14px;
                line-height: 1.55;
            }
            .ai-body[collapsed] {
                max-height: 165px;
                overflow: hidden;
                mask-image: linear-gradient(180deg, #000 68%, transparent 100%);
                -webkit-mask-image: linear-gradient(180deg, #000 68%, transparent 100%);
            }
            .ai-p {
                margin: 0;
            }
            .ai-p[bullet] {
                padding-left: 14px;
                position: relative;
            }
            .ai-p[bullet]::before {
                content: '•';
                position: absolute;
                left: 2px;
                color: var(--accent-color, #4f46e5);
                font-weight: 700;
            }
            .cite-chip {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                margin: 0 2px;
                padding: 0 5px;
                min-width: 18px;
                height: 18px;
                border-radius: 999px;
                border: 1px solid color-mix(in srgb, var(--accent-color, #4f46e5) 35%, transparent);
                background: color-mix(in srgb, var(--accent-color, #4f46e5) 14%, transparent);
                color: var(--accent-color, #4f46e5);
                font: inherit;
                font-size: 11px;
                font-weight: 700;
                cursor: pointer;
                vertical-align: baseline;
            }
            .cite-chip:hover {
                background: var(--accent-color, #4f46e5);
                color: #fff;
            }
            .ai-footer {
                @apply --horizontal;
                align-items: center;
                flex-wrap: wrap;
                gap: 8px;
                padding-top: 4px;
            }
            .ai-action-btn {
                @apply --horizontal;
                align-items: center;
                gap: 5px;
                padding: 4px 10px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: inherit;
                font: inherit;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
            }
            .ai-action-btn:hover {
                border-color: var(--accent-color, #4f46e5);
                color: var(--accent-color, #4f46e5);
            }
            .cards-list {
                @apply --vertical;
                gap: 10px;
            }
            div.card {
                @apply --vertical;
                gap: 6px;
                padding: 13px 16px;
                border: 1px solid var(--subtle-border);
                border-radius: 10px;
                background: var(--content-background);
                cursor: pointer;
                transition: border-color .14s, box-shadow .14s, background .14s;
            }
            div.card:hover {
                border-color: color-mix(in srgb, var(--accent-color, #4f46e5) 45%, var(--subtle-border));
                box-shadow: 0 2px 10px var(--shadow-color, rgba(0, 0, 0, 0.06));
                background: color-mix(in srgb, var(--subtle-background) 55%, var(--content-background));
            }
            div.card[highlighted] {
                border-color: var(--accent-color, #4f46e5);
                box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent-color, #4f46e5) 22%, transparent);
            }
            .card-top {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                min-width: 0;
                font-size: 12px;
                color: var(--muted-color);
            }
            .card-crumb {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                cursor: pointer;
            }
            .card-crumb:hover {
                color: var(--accent-color, #4f46e5);
                text-decoration: underline;
            }
            .type-badge {
                margin-left: auto;
                flex-shrink: 0;
                font-size: 11px;
                font-weight: 600;
                padding: 2px 8px;
                border-radius: 999px;
                background: var(--subtle-background);
                border: 1px solid var(--subtle-border);
                color: var(--muted-color);
            }
            .type-badge[kind="task"] {
                background: color-mix(in srgb, var(--accent-color, #4f46e5) 12%, transparent);
                border-color: transparent;
                color: var(--accent-color, #4f46e5);
            }
            .type-badge[audit] {
                background: color-mix(in srgb, #64748b 14%, transparent);
                border-color: transparent;
                color: var(--muted-color);
            }
            .card-title {
                font-size: 16px;
                font-weight: 600;
                line-height: 1.35;
                color: var(--link-color, var(--accent-color, #1d4ed8));
                overflow: hidden;
                text-overflow: ellipsis;
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
            }
            .card:hover .card-title {
                text-decoration: underline;
            }
            .card-snippet {
                font-size: 13px;
                line-height: 1.48;
                color: var(--content-color);
                opacity: .88;
                overflow: hidden;
                display: -webkit-box;
                -webkit-line-clamp: 3;
                -webkit-box-orient: vertical;
            }
            .card-snippet mark {
                background: color-mix(in srgb, #facc15 45%, transparent);
                color: inherit;
                padding: 0 2px;
                border-radius: 3px;
                font-weight: 600;
            }
            .card-meta {
                @apply --horizontal;
                align-items: center;
                flex-wrap: wrap;
                gap: 8px 12px;
                font-size: 12px;
                color: var(--muted-color);
                padding-top: 2px;
            }
            .meta-status {
                padding: 1px 7px;
                border-radius: 999px;
                font-size: 11px;
                font-weight: 600;
                background: var(--subtle-background);
            }
            .meta-status[status="done"] {
                background: color-mix(in srgb, #16a34a 14%, transparent);
                color: #15803d;
            }
            .meta-status[status="running"],
            .meta-status[status="waiting"] {
                background: color-mix(in srgb, var(--accent-color, #4f46e5) 14%, transparent);
                color: var(--accent-color, #4f46e5);
            }
            .meta-status[status="error"],
            .meta-status[status="limit"],
            .meta-status[status="needs_review"] {
                background: color-mix(in srgb, #dc2626 14%, transparent);
                color: #b91c1c;
            }
            .field-pill {
                font-size: 11px;
                padding: 1px 7px;
                border-radius: 6px;
                background: var(--subtle-background);
                border: 1px solid var(--subtle-border);
            }
            .more-row {
                @apply --horizontal;
                justify-content: center;
                padding-top: 6px;
            }
            .empty {
                color: var(--muted-color);
                padding: 14px 0;
                font-size: 14px;
            }
            .error-msg {
                color: var(--error-color, #c00);
                font-size: 13px;
            }
        </style>
        <div class="shell">
            <div class="search-header">
                <div class="search-where">
                    <item-icon :$item :interactive="false" :icon-size="20"></item-icon>
                    <span>Поиск: <b>{{activeScopeLabel}}</b></span>
                </div>
                <div class="scope-switch" ~if="canSwitchScope">
                    <button type="button" class="scope-pill" :active="scopeMode === 'local'" @tap="setScope('local')">Внутри «{{$item?.label || $item?.id}}»</button>
                    <button type="button" class="scope-pill" :active="scopeMode === 'all'" @tap="setScope('all')">По всему WORK</button>
                </div>
            </div>

            <div class="search-bar">
                <oda-icon icon="icons:search" icon-size="20"></oda-icon>
                <input id="qInput" type="search" placeholder="Смысловой и точный поиск: задачи, документы, данные, разделы, сообщения…" :value="query" @input="query = $event.target.value" @keydown="onKey($event)">
                <button type="button" class="clear-btn" ~if="query" title="Очистить" @tap="clearQuery">
                    <oda-icon icon="icons:close" icon-size="16"></oda-icon>
                </button>
                <oda-button icon="icons:search" @tap="runSearch">Найти</oda-button>
            </div>

            <div class="start-box" ~if="!loading && !searched">
                <div class="start-group" ~if="recentQueries.length">
                    <div class="start-head">
                        <span>Недавние запросы</span>
                        <button type="button" class="chip-del" style="font-size:12px;" @tap="clearHistory">Очистить</button>
                    </div>
                    <div class="chips-wrap">
                        <span class="query-chip" ~for="recentQueries" @tap="pickQuery($for.item)">
                            <oda-icon icon="carbon:recently-viewed" icon-size="14"></oda-icon>
                            <span>{{$for.item}}</span>
                            <button type="button" class="chip-del" title="Удалить" @tap.stop="removeHistory($for.item)">×</button>
                        </span>
                    </div>
                </div>
                <div class="start-group">
                    <div class="start-head"><span>Примеры смысловых запросов</span></div>
                    <div class="chips-wrap">
                        <button type="button" class="query-chip" ~for="exampleQueries" @tap="pickQuery($for.item)">
                            <oda-icon icon="carbon:idea" icon-size="14"></oda-icon>
                            <span>{{$for.item}}</span>
                        </button>
                    </div>
                </div>
            </div>

            <div class="toolbar-row" ~if="searched">
                <oda-tabs variant="pills" compact :allow-list="false" :items="scopeTabItems" :focused-index="scopeTabIndex" @tab-select="onScopeTabSelect($event)"></oda-tabs>
                <div class="controls-right">
                    <label class="filter-toggle" ~if="scopeTab === 'task'">
                        <input type="checkbox" :checked="hideAudits" @change="toggleHideAudits($event.target.checked)">
                        <span>Скрывать автоаудиты</span>
                    </label>
                    <div class="scope-switch">
                        <button type="button" class="scope-pill" :active="sortMode === 'relevance'" @tap="sortMode = 'relevance'">По релевантности</button>
                        <button type="button" class="scope-pill" :active="sortMode === 'date'" @tap="sortMode = 'date'">Сначала новые</button>
                    </div>
                </div>
            </div>

            <div ~if="loading" class="empty">Идёт семантический и структурный поиск…</div>
            <div ~if="error" class="error-msg">{{error}}</div>

            <div class="ai-prompt-banner" ~if="showOverviewAskBanner">
                <span>Найдено материалов: <b>{{items.length}}</b>. Сформировать краткий ответ по результатам?</span>
                <button type="button" class="ai-action-btn" @tap="requestOverview()">
                    <oda-icon icon="carbon:watson-health-ai-status" icon-size="15"></oda-icon>
                    <span>Сделать обзор от ИИ</span>
                </button>
            </div>

            <div class="ai-card" ~if="showOverviewCard">
                <div class="ai-head">
                    <div class="ai-title">
                        <oda-icon icon="carbon:watson-health-ai-status" icon-size="17"></oda-icon>
                        <span>Обзор от ИИ</span>
                        <span class="ai-model" ~if="overviewModel">· {{overviewModel}}</span>
                    </div>
                    <span class="ai-model" ~if="overviewLoading">Формирую ответ…</span>
                </div>
                <div class="ai-body" :collapsed="isOverviewLong && !overviewExpanded" ~if="overviewBlocks.length">
                    <p class="ai-p" ~for="overviewBlocks" :bullet="$for.item.isBullet">
                        <span ~for="$for.item.tokens">
                            <b ~if="$for.$for.item.kind === 'bold'">{{$for.$for.item.text}}</b>
                            <button type="button" class="cite-chip" ~if="$for.$for.item.kind === 'cite'" @tap="openCitation($for.$for.item.num)">{{$for.$for.item.text}}</button>
                            <span ~if="$for.$for.item.kind === 'text'">{{$for.$for.item.text}}</span>
                        </span>
                    </p>
                </div>
                <div class="ai-body" ~if="overviewLoading && !overviewBlocks.length">Анализирую найденные документы и задачи…</div>
                <div class="ai-footer" ~if="overviewText">
                    <button type="button" class="ai-action-btn" ~if="isOverviewLong" @tap="overviewExpanded = !overviewExpanded">
                        <span>{{overviewExpanded ? 'Свернуть' : 'Развернуть полностью'}}</span>
                    </button>
                    <button type="button" class="ai-action-btn" @tap="copyOverview">
                        <oda-icon icon="carbon:copy" icon-size="14"></oda-icon>
                        <span>{{overviewCopied ? 'Скопировано' : 'Скопировать'}}</span>
                    </button>
                    <button type="button" class="ai-action-btn" @tap="createTaskFromOverview">
                        <oda-icon icon="carbon:task-add" icon-size="14"></oda-icon>
                        <span>Создать задачу по итогам</span>
                    </button>
                </div>
            </div>

            <div ~if="!loading && searched && !filteredItems.length" class="empty">
                Ничего не найдено по запросу «{{lastQuery}}»<span ~if="scopeTab !== 'all'"> в выбранной вкладке</span>.
            </div>

            <div class="cards-list" ~if="!loading && visibleItems.length">
                <div class="card" ~for="visibleItems" :data-card-id="$for.item.id" :highlighted="$for.item.id === highlightedId" @tap="openCard($for.item)">
                    <div class="card-top">
                        <oda-icon :icon="$for.item.icon || 'files:file'" icon-size="16"></oda-icon>
                        <span class="card-crumb" @tap.stop="openPlace($for.item)" title="Открыть раздел">{{$for.item.breadcrumb}}</span>
                        <span class="type-badge" :kind="$for.item.category" :audit="$for.item.isAudit">{{$for.item.typeLabel}}</span>
                    </div>
                    <div class="card-title">{{$for.item.title}}</div>
                    <div class="card-snippet" ~if="$for.item.snippet">
                        <span ~for="$for.item.snippetParts">
                            <mark ~if="$for.$for.item.hit">{{$for.$for.item.text}}</mark>
                            <span ~if="!$for.$for.item.hit">{{$for.$for.item.text}}</span>
                        </span>
                    </div>
                    <div class="card-meta" ~if="$for.item.hasMeta">
                        <span class="meta-status" ~if="$for.item.statusLabel" :status="$for.item.status">{{$for.item.statusLabel}}</span>
                        <span ~if="$for.item.heading">Раздел: {{$for.item.heading}}</span>
                        <span ~if="$for.item.author">{{$for.item.author}}</span>
                        <span ~if="$for.item.dateStr">{{$for.item.dateStr}}</span>
                        <span class="field-pill" ~for="$for.item.fields">{{$for.$for.item.label}}: {{$for.$for.item.value}}</span>
                    </div>
                </div>
            </div>

            <div class="more-row" ~if="hasMore">
                <oda-button @tap="showMore">Показать ещё ({{remainingCount}})</oda-button>
            </div>
        </div>
    `,
    query: '',
    lastQuery: '',
    scopeTab: 'all',
    scopeMode: 'local',
    sortMode: 'relevance',
    hideAudits: false,
    visibleLimit: PAGE_SIZE,
    highlightedId: '',
    loading: false,
    searched: false,
    error: '',
    items: [],
    counts: { all: 0, task: 0, file: 0, object: 0, node: 0, log: 0 },
    recentQueries: [],
    exampleQueries: EXAMPLE_QUERIES,
    overviewLoading: false,
    overviewText: '',
    overviewModel: '',
    overviewPromptReady: false,
    overviewExpanded: false,
    overviewCopied: false,
    overviewAvailable: true,
    initialQuery: '',
    $item: {
      $def: null,
      set(n, o) {
        if (n && o && n !== o) {
          this.items = [];
          this.counts = { all: 0, task: 0, file: 0, object: 0, node: 0, log: 0 };
          this.searched = false;
          this.scopeMode = 'local';
          this._resetOverview();
          if (this.query)
            this.runSearch();
        }
      }
    },
    get canSwitchScope() {
      const p = this.$item?.path || '/';
      return Boolean(p && p !== '/');
    },
    get activeScopeLabel() {
      if (this.scopeMode === 'all' && this.canSwitchScope)
        return 'Весь WORK';
      return this.$item?.label || this.$item?.id || 'WORK';
    },
    get scopeTabItems() {
      const c = this.counts || {};
      return [{
        id: 'all',
        label: 'Все',
        count: c.all || 0,
        showZeroCount: true,
      }, {
        id: 'task',
        label: 'Задачи',
        count: c.task || 0,
        showZeroCount: true,
      }, {
        id: 'file',
        label: 'Файлы и документы',
        count: c.file || 0,
        showZeroCount: true,
      }, {
        id: 'object',
        label: 'Данные и объекты',
        count: c.object || 0,
        showZeroCount: true,
      }, {
        id: 'node',
        label: 'Разделы и места',
        count: c.node || 0,
        showZeroCount: true,
      }, {
        id: 'log',
        label: 'Сообщения',
        count: c.log || 0,
        showZeroCount: true,
      }];
    },
    get scopeTabIndex() {
      const idx = this.scopeTabItems.findIndex(t => t.id === this.scopeTab);
      return idx >= 0 ? idx : 0;
    },
    get filteredItems() {
      let list = this.items || [];
      if (this.scopeTab !== 'all')
        list = list.filter(it => it.category === this.scopeTab);
      if (this.scopeTab === 'task' && this.hideAudits)
        list = list.filter(it => !it.isAudit);
      if (this.sortMode === 'date') {
        list = [...list].sort((a, b) => ((b.time || 0) - (a.time || 0)) || ((b.score || 0) - (a.score || 0)));
      }
      return list;
    },
    get visibleItems() {
      return this.filteredItems.slice(0, this.visibleLimit);
    },
    get hasMore() {
      return this.filteredItems.length > this.visibleLimit;
    },
    get remainingCount() {
      return Math.max(0, this.filteredItems.length - this.visibleLimit);
    },
    get showOverviewCard() {
      return this.scopeTab === 'all' && this.searched && (this.overviewLoading || Boolean(this.overviewText));
    },
    get showOverviewAskBanner() {
      return this.scopeTab === 'all' && this.searched && this.items.length > 0 && this.overviewAvailable && this.overviewPromptReady && !this.overviewLoading && !this.overviewText;
    },
    get overviewBlocks() {
      return parseOverviewParagraphs(this.overviewText, Math.min(8, this.items.length || 8));
    },
    get isOverviewLong() {
      return String(this.overviewText || '').length > 420 || (this.overviewBlocks?.length || 0) > 6;
    },
    attached() {
      this._loadPrefs();
      this._onOverviewWs = e => this._handleOverviewWs(e?.detail);
      if (globalThis.WORK) {
        globalThis.WORK.chatEvents ??= new EventTarget();
        globalThis.WORK.chatEvents.addEventListener('search:overview', this._onOverviewWs);
      }
      if (!this.query && this.initialQuery)
        this.query = this.initialQuery;
      if (this.query)
        this.runSearch();
    },
    detached() {
      if (this._onOverviewWs)
        globalThis.WORK?.chatEvents?.removeEventListener?.('search:overview', this._onOverviewWs);
    },
    async applyNav(nav = {}) {
      if (typeof nav.q === 'string') {
        this.query = nav.q;
        await this.runSearch();
      }
    },
    _loadPrefs() {
      try {
        const raw = localStorage.getItem(HISTORY_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        this.recentQueries = Array.isArray(arr) ? arr.filter(Boolean).slice(0, 8) : [];
      }
      catch {
        this.recentQueries = [];
      }
      try {
        this.hideAudits = localStorage.getItem(HIDE_AUDITS_KEY) === '1';
      }
      catch {
        this.hideAudits = false;
      }
    },
    _saveHistory(q) {
      const clean = String(q || '').trim();
      if (!clean)
        return;
      const next = [clean, ...(this.recentQueries || []).filter(x => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
      this.recentQueries = next;
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    },
    removeHistory(q) {
      this.recentQueries = (this.recentQueries || []).filter(x => x !== q);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(this.recentQueries)); } catch { /* ignore */ }
    },
    clearHistory() {
      this.recentQueries = [];
      try { localStorage.removeItem(HISTORY_KEY); } catch { /* ignore */ }
    },
    toggleHideAudits(val) {
      this.hideAudits = Boolean(val);
      this.visibleLimit = PAGE_SIZE;
      try { localStorage.setItem(HIDE_AUDITS_KEY, this.hideAudits ? '1' : '0'); } catch { /* ignore */ }
    },
    onScopeTabSelect(e) {
      const id = e?.detail?.item?.id;
      if (id) {
        this.scopeTab = id;
        this.visibleLimit = PAGE_SIZE;
      }
    },
    setScope(mode) {
      if (this.scopeMode === mode)
        return;
      this.scopeMode = mode;
      if (this.query)
        this.runSearch();
    },
    pickQuery(q) {
      this.query = q;
      this.runSearch();
    },
    clearQuery() {
      this.query = '';
      this.lastQuery = '';
      this.items = [];
      this.counts = { all: 0, task: 0, file: 0, object: 0, node: 0, log: 0 };
      this.searched = false;
      this.error = '';
      this._resetOverview();
      this.$('#qInput')?.focus();
    },
    showMore() {
      this.visibleLimit += PAGE_SIZE;
    },
    onKey(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.runSearch();
      }
    },
    _resetOverview() {
      this._overviewStreamId = '';
      this.overviewLoading = false;
      this.overviewText = '';
      this.overviewModel = '';
      this.overviewPromptReady = false;
      this.overviewExpanded = false;
      this.overviewCopied = false;
      this.overviewAvailable = true;
    },
    _handleOverviewWs(detail) {
      if (!detail || !detail.streamId || detail.streamId !== this._overviewStreamId)
        return;
      if (detail.model)
        this.overviewModel = detail.model;
      if (detail.phase === 'delta') {
        if (typeof detail.text === 'string')
          this.overviewText = detail.text;
        else if (typeof detail.delta === 'string')
          this.overviewText += detail.delta;
      }
      else if (detail.phase === 'done') {
        if (typeof detail.text === 'string' && detail.text)
          this.overviewText = detail.text;
        this.overviewLoading = false;
      }
      else if (detail.phase === 'error') {
        this.overviewLoading = false;
      }
    },
    async runSearch() {
      const q = String(this.query || '').trim();
      this.lastQuery = q;
      this.error = '';
      this.visibleLimit = PAGE_SIZE;
      this.highlightedId = '';
      this._resetOverview();
      if (!q || !this.$item?.fetch) {
        this.items = [];
        this.counts = { all: 0, task: 0, file: 0, object: 0, node: 0, log: 0 };
        this.searched = false;
        return;
      }
      this._saveHistory(q);
      this.loading = true;
      const tokens = queryTokens(q);
      try {
        const res = await this.$item.fetch('smart_search', {
          q,
          scope: this.scopeMode,
        });
        const rawItems = Array.isArray(res?.items) ? res.items : [];
        this.items = rawItems.map(it => {
          const snippetParts = buildSnippetParts(it.snippet, tokens);
          const fields = Array.isArray(it.fields) ? it.fields : [];
          return {
            ...it,
            fields,
            dateStr: formatDateTime(it.time),
            snippetParts,
            hasMeta: Boolean(it.statusLabel || it.heading || it.author || it.time || fields.length),
          };
        });
        this.counts = res?.counts || {
          all: this.items.length,
          task: this.items.filter(i => i.category === 'task').length,
          file: this.items.filter(i => i.category === 'file').length,
          object: this.items.filter(i => i.category === 'object').length,
          node: this.items.filter(i => i.category === 'node').length,
          log: this.items.filter(i => i.category === 'log').length,
        };
        this.searched = true;

        if (this.items.length) {
          if (shouldAutoOverview(q))
            this.requestOverview();
          else
            this.overviewPromptReady = true;
        }
      }
      catch (e) {
        this.error = String(e?.message || e);
      }
      finally {
        this.loading = false;
      }
    },
    async requestOverview() {
      if (!this.lastQuery || !this.items.length || !this.$item?.fetch)
        return;
      const streamId = 'ov_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
      this._overviewStreamId = streamId;
      this.overviewPromptReady = false;
      this.overviewLoading = true;
      this.overviewText = '';
      this.overviewModel = '';
      this.overviewExpanded = false;
      const top = this.items.slice(0, 8).map((it, idx) => ({
        index: idx + 1,
        category: it.category,
        typeLabel: it.typeLabel,
        title: it.title,
        breadcrumb: it.breadcrumb,
        path: it.path,
        snippet: it.snippet,
        statusLabel: it.statusLabel,
        author: it.author,
      }));
      try {
        const res = await this.$item.fetch('ai_overview', {}, JSON.stringify({
          query: this.lastQuery,
          streamId,
          items: top,
        }));
        if (this._overviewStreamId !== streamId)
          return;
        if (res?.available === false) {
          this.overviewLoading = false;
          if (!this.overviewText)
            this.overviewAvailable = false;
          return;
        }
        if (res?.model)
          this.overviewModel = res.model;
        if (typeof res?.text === 'string' && res.text)
          this.overviewText = res.text;
      }
      catch {
        // Не ломаем выдачу, если ИИ-обзор недоступен
      }
      finally {
        if (this._overviewStreamId === streamId)
          this.overviewLoading = false;
      }
    },
    async copyOverview() {
      if (!this.overviewText)
        return;
      try {
        await navigator.clipboard?.writeText?.(this.overviewText);
        this.overviewCopied = true;
        setTimeout(() => { this.overviewCopied = false; }, 1800);
      }
      catch { /* ignore */ }
    },
    async createTaskFromOverview() {
      if (!this.overviewText)
        return;
      const sourcesList = this.items.slice(0, 6).map((it, i) => `[${i + 1}] ${it.title} (${it.path})`).join('\n');
      const prompt = [
        `Запрос поиска: ${this.lastQuery}`,
        '',
        'Обзор от ИИ:',
        this.overviewText,
        sourcesList ? `\nИсточники:\n${sourcesList}` : '',
      ].filter(Boolean).join('\n');
      const title = ('По итогам поиска: ' + this.lastQuery).slice(0, 80);
      const body = {
        name: title,
        title,
        prompt,
        created: Date.now(),
        items: [],
        contextPath: this.$item?.path || '/',
      };
      const safeName = title.replace(/[<>:"/\\|?*\n\r]/g, ' ').replace(/\s+/g, ' ').trim() || 'Задача';
      const taskFile = new File([JSON.stringify(body, null, 2)], safeName + '.task', { type: 'application/json' });
      const target = typeof this.$item?.save_file === 'function' ? this.$item : (WORK.USER || await WORK.get_$user?.());
      if (!target || typeof target.save_file !== 'function')
        return;
      try {
        const res = await target.save_file(taskFile, {
          encoding: 'utf-8',
          ...(WORK.preferredRole ? { role: WORK.preferredRole } : {}),
          sender: WORK.uid || '',
          prompt,
        });
        let p = res?.DATA?.logFullPath || res?.DATA?.path || res?.logFullPath || res?.path || '';
        if (p && typeof p.then === 'function')
          p = await p;
        p = typeof p === 'string' ? (p.startsWith('/') ? p : '/' + p) : '';
        if (!p)
          return;
        const created = await WORK.get_item(p);
        if (created)
          window.execute?.(created);
      }
      catch (e) {
        this.error = String(e?.message || e);
      }
    },
    openCitation(num) {
      const idx = Number(num) - 1;
      const card = this.items?.[idx];
      if (!card)
        return;
      this.highlightedId = card.id;
      const el = this.shadowRoot?.querySelector?.(`[data-card-id="${CSS.escape(card.id)}"]`);
      if (el)
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => {
        if (this.highlightedId === card.id)
          this.highlightedId = '';
      }, 2200);
    },
    async openCard(card) {
      if (!card)
        return;
      if (card.category === 'node' && card.navHint === 'staff' && card.place) {
        const item = await WORK.get_item(card.openPath || card.path);
        if (item)
          window.execute?.(item, { view: 'system', tab: 'staff', place: card.place });
        return;
      }
      if (card.category === 'object' && card.objectId) {
        const item = await WORK.get_item(card.openPath || card.path);
        if (item)
          window.execute?.(item, { view: 'objects', id: card.objectId });
        return;
      }
      if (card.category === 'log') {
        const p = card.placePath || card.openPath || card.path;
        const item = p ? await WORK.get_item(p) : null;
        if (item)
          window.execute?.(item, { view: 'chat' });
        return;
      }
      const targetPath = card.openPath || card.path;
      if (!targetPath)
        return;
      const item = await WORK.get_item(targetPath);
      if (item)
        window.execute?.(item);
    },
    async openPlace(card) {
      const p = card?.placePath;
      if (!p)
        return this.openCard(card);
      const item = await WORK.get_item(p);
      if (item)
        window.execute?.(item);
    },
  },
};
