const TEXT_PREVIEW_EXTS = new Set([
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'json5',
    'css', 'scss', 'less', 'xml', 'yml', 'yaml', 'toml', 'ini',
    'conf', 'env', 'sh', 'bash', 'ps1', 'cmd', 'bat', 'py', 'rb',
    'go', 'rs', 'java', 'c', 'cpp', 'h', 'hpp', 'sql', 'log',
    'csv', 'tsv', 'txt', 'md', 'gitignore', 'editorconfig', 'npmrc', 'lock',
]);
const TEXT_PREVIEW_NAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'changelog']);
const MAX_TEXT_PREVIEW_CHARS = 512 * 1024;

export const FOLDER_BROWSER_COMPONENT = {
    imports: '~/lib//tree.js, ~/lib//icon, ~/lib//node, oda//splitter, oda//button, oda//icon',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                overflow: hidden;
                @apply --content;
                min-height: 0;
                min-width: 0;
            }
            .folder-bar {
                @apply --horizontal;
                align-items: center;
                gap: 10px;
                padding: 6px 10px;
                flex-shrink: 0;
                box-sizing: border-box;
            }
            .search-wrap {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                flex: 1;
                min-width: 0;
                max-width: 560px;
                background: color-mix(in oklch, var(--content-background) 94%, transparent);
                color: var(--content-color);
                border-radius: 6px;
                padding: 2px 8px;
                border: 1px solid color-mix(in oklch, var(--content-color) 18%, transparent);
            }
            .search-wrap:focus-within {
                background: var(--content-background);
                box-shadow: 0 0 0 2px color-mix(in oklch, var(--accent-back, #fff) 35%, transparent);
            }
            .search-input {
                flex: 1;
                min-width: 0;
                border: none;
                outline: none;
                background: transparent;
                color: var(--content-color);
                font: inherit;
                font-size: 13px;
                padding: 3px 2px;
            }
            .search-action {
                cursor: pointer;
                opacity: 0.72;
                color: var(--content-color);
                flex-shrink: 0;
            }
            .search-action:hover {
                opacity: 1;
            }
            .sys-toggle {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                font-size: 12.5px;
                color: inherit;
                cursor: pointer;
                user-select: none;
                white-space: nowrap;
                flex-shrink: 0;
                margin-left: auto;
            }
            .sys-toggle input {
                margin: 0;
                cursor: pointer;
                accent-color: var(--content-background);
            }
            .bar-actions {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                margin-left: auto;
                flex-shrink: 0;
            }
            .folder-body {
                @apply --horizontal;
                flex: 1;
                min-height: 0;
                min-width: 0;
                overflow: hidden;
            }
            .tree-pane {
                @apply --vertical;
                flex: 1;
                min-width: 220px;
                min-height: 0;
                overflow: hidden;
            }
            oda-splitter {
                background: var(--subtle-border, var(--border-color));
                flex-shrink: 0;
            }
            .preview-pane {
                @apply --vertical;
                flex-shrink: 0;
                min-width: 240px;
                min-height: 0;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
            }
            .preview-head {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding: 6px 10px;
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
                background: var(--subtle-background, var(--content-background));
                flex-shrink: 0;
                min-width: 0;
            }
            .preview-title-wrap {
                @apply --vertical;
                min-width: 0;
                overflow: hidden;
            }
            .preview-title {
                font-size: 13px;
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .preview-sub {
                font-size: 11px;
                color: var(--muted-color);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .preview-size {
                font-size: 11.5px;
                color: var(--muted-color);
                white-space: nowrap;
                flex-shrink: 0;
            }
            .preview-head oda-button {
                flex-shrink: 0;
                border-radius: 6px;
                padding: 3px 8px;
                font-size: 12px;
                border: 1px solid var(--subtle-border, var(--border-color));
            }
            .preview-stage {
                @apply --vertical;
                flex: 1;
                min-height: 0;
                min-width: 0;
                overflow: hidden;
                position: relative;
            }
            .preview-comp-wrap {
                @apply --vertical;
                flex: 1;
                min-height: 0;
                min-width: 0;
                overflow: auto;
            }
            .preview-code {
                margin: 0;
                padding: 12px 14px;
                flex: 1;
                min-height: 0;
                overflow: auto;
                font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
                font-size: 12.5px;
                line-height: 1.5;
                tab-size: 4;
                white-space: pre;
                user-select: text;
                background: var(--content-background);
                color: var(--content-color);
            }
            .preview-trunc {
                padding: 6px 12px;
                font-size: 12px;
                color: var(--muted-color);
                background: var(--subtle-background);
                border-bottom: 1px solid var(--subtle-border, var(--border-color));
                flex-shrink: 0;
            }
            .preview-pdf {
                flex: 1;
                width: 100%;
                height: 100%;
                border: none;
                min-height: 0;
                background: #fff;
            }
            .preview-empty {
                @apply --vertical;
                align-items: center;
                justify-content: center;
                text-align: center;
                gap: 8px;
                flex: 1;
                padding: 24px;
                min-height: 0;
                overflow: auto;
            }
            .empty-title {
                font-size: 14px;
                font-weight: 600;
                word-break: break-word;
            }
            .empty-sub {
                font-size: 12.5px;
                color: var(--muted-color);
            }
            .empty-hint {
                font-size: 12.5px;
                color: var(--muted-color);
                max-width: 360px;
                line-height: 1.45;
            }
            @media (max-width: 560px) {
                .folder-bar {
                    flex-wrap: wrap;
                    gap: 6px;
                }
                .search-wrap {
                    max-width: none;
                }
                .folder-body {
                    flex-direction: column;
                }
                .tree-pane {
                    min-width: 0;
                    min-height: 140px;
                }
                .preview-pane {
                    width: 100% !important;
                    max-width: 100% !important;
                    min-width: 0;
                    height: 55%;
                    border-top: 1px solid var(--subtle-border, var(--border-color));
                }
            }
        </style>
        <div class="folder-bar" accent-invert>
            <div class="search-wrap">
                <input class="search-input" type="search"
                    :placeholder="searchPlaceholderText"
                    :value="searchFilter"
                    @input="onSearchInput($event)"
                    @keydown="onSearchKey($event)">
                <oda-icon ~if="searchFilter" icon="icons:close" :icon-size="15" class="search-action" title="Сбросить фильтр" @tap="clearSearch()"></oda-icon>
                <oda-icon ~if="allowGlobalSearch" icon="icons:search" :icon-size="17" class="search-action" title="Глобальный поиск (Enter)" @tap="runGlobalSearch()"></oda-icon>
            </div>
            <label ~if="!hideSystemToggle && isBoss" class="sys-toggle">
                <input type="checkbox" :checked="showSystem" @change="onShowSystemChange($event)">
                <span>Показать системные</span>
            </label>
            <div class="bar-actions" ~if="barActions?.length">
                <oda-button ~for="barActions"
                    :icon="$for.item.icon || ''"
                    :icon-size="15"
                    :label="$for.item.label || ''"
                    :title="$for.item.title || $for.item.label || ''"
                    @tap="onBarAction($for.item)"></oda-button>
            </div>
        </div>
        <div class="folder-body">
            <div class="tree-pane">
                <item-tree id="folderTree" flex
                    :$item="storage"
                    :filter="searchFilter"
                    :hide-system="!effectiveShowSystem"
                    :restore-state="false"
                    :auto-run="false"
                    show-size
                    allow-focus
                    :show-tools="showTreeTools"
                    menu-mode="both"
                    items-selector="entries"
                    hide-tops="1"
                    hide-roots="1"
                    :execute="openEntry"
                    @focused-item-changed="onTreeFocusChanged($event)">
                </item-tree>
            </div>
            <oda-splitter ~if="showPreviewPane && !isMobile" left ::width="previewWidth" :min="240" :size="4"></oda-splitter>
            <div ~if="showPreviewPane" class="preview-pane" :style="previewPaneStyle">
                <div class="preview-head" ~if="previewTarget">
                    <item-node compact :interactive="false" :$item="previewTarget" :icon-size="18" :subtitle="previewRelPath" flex style="min-width: 0;"></item-node>
                    <span class="preview-size" ~if="previewSizeText">{{previewSizeText}}</span>
                    <oda-button ~if="canOpenPreviewTarget" icon="icons:open-in-new" :icon-size="15" label="Открыть" title="Открыть в отдельной вкладке" @tap="openPreviewTarget()"></oda-button>
                    <oda-button ~if="isPreviewFile" icon="icons:file-download" :icon-size="15" label="Скачать" title="Скачать файл" @tap="downloadPreviewTarget()"></oda-button>
                    <oda-button ~if="isMobile" icon="icons:close" :icon-size="16" title="Закрыть предпросмотр" @tap="closeMobilePreview()"></oda-button>
                </div>
                <div class="preview-stage">
                    <div ~if="!previewTarget" class="preview-empty">
                        <item-icon ~if="storage" :$item="storage" :interactive="false" :icon-size="40" style="opacity: 0.45;"></item-icon>
                        <div class="empty-title">{{storageTitle}}</div>
                        <div class="empty-hint">{{effectiveEmptyHint}}</div>
                    </div>
                    <div ~if="previewTarget && !isPreviewFile" class="preview-empty">
                        <item-icon :$item="previewTarget" :interactive="false" :icon-size="40" style="opacity: 0.55;"></item-icon>
                        <div class="empty-title">{{previewTitle}}</div>
                        <div class="empty-sub" ~if="previewSizeText">Размер: {{previewSizeText}}</div>
                        <div class="empty-hint">Это папка. Выберите файл внутри для предпросмотра или откройте двойным кликом.</div>
                    </div>
                    <div ~if="isPreviewFile && previewMode === 'loading'" class="preview-empty">
                        <oda-icon icon="spinners:3-dots-bounce" :icon-size="28"></oda-icon>
                        <div class="empty-hint">Загрузка предпросмотра…</div>
                    </div>
                    <div ~if="isPreviewFile && previewMode === 'component' && previewTag" class="preview-comp-wrap">
                        <div ~is="previewTag" full-height flex :$item="previewTarget"></div>
                    </div>
                    <div ~if="isPreviewFile && previewMode === 'text' && previewTruncated" class="preview-trunc">
                        Показаны первые 512 КБ файла. Нажмите «Открыть» или «Скачать» для полного просмотра.
                    </div>
                    <pre ~if="isPreviewFile && previewMode === 'text'" class="preview-code">{{previewText}}</pre>
                    <iframe ~if="isPreviewFile && previewMode === 'pdf'" class="preview-pdf" :src="previewPdfUrl"></iframe>
                    <div ~if="isPreviewFile && previewMode === 'error'" class="preview-empty">
                        <oda-icon icon="icons:warning" :icon-size="32" style="color: var(--error-color);"></oda-icon>
                        <div class="empty-title">Не удалось загрузить предпросмотр</div>
                        <div class="empty-hint">{{previewError}}</div>
                    </div>
                    <div ~if="isPreviewFile && previewMode === 'binary'" class="preview-empty">
                        <item-icon :$item="previewTarget" :interactive="false" :icon-size="40" style="opacity: 0.55;"></item-icon>
                        <div class="empty-title">{{previewTitle}}</div>
                        <div class="empty-sub" ~if="previewExt">Формат: .{{previewExt}}<span ~if="previewSizeText"> · {{previewSizeText}}</span></div>
                        <div class="empty-hint">Предпросмотр для этого типа файлов недоступен. Используйте кнопки «Открыть» или «Скачать» выше.</div>
                    </div>
                </div>
            </div>
        </div>
    `,
    showSystem: false,
    hideSystemToggle: false,
    defaultHideSystem: true,
    allowGlobalSearch: true,
    showTreeTools: true,
    barActions: [],
    emptyHintText: '',
    rootTitle: '',
    rootFolder: {
        $def: null,
        set() {
            this.focusedItem = null;
            this._clearPreview();
            this.invalidate?.('storage');
        },
    },
    searchFilter: '',
    _isBoss: false,
    focusedItem: null,
    previewWidth: {
        $def: 480,
        $save: true,
    },
    previewMode: 'empty',
    previewTag: '',
    previewText: '',
    previewTruncated: false,
    previewPdfUrl: '',
    previewError: '',
    previewSizeText: '',
    $item: {
        $def: null,
        set(n) {
            this.focusedItem = null;
            this._clearPreview();
            this._resolvedStorage = null;
            this._syncIsBoss(n);
            this._syncStorage(n);
        },
    },
    _resolvedStorage: null,
    attached() {
        if (this.$item) {
            this._syncIsBoss(this.$item);
            this._syncStorage(this.$item);
        }
    },
    _syncStorage(it = this.$item) {
        if (this.rootFolder || !it) {
            this._resolvedStorage = null;
            return;
        }
        const raw = it.storage_folder;
        if (raw && typeof raw.then === 'function') {
            const seq = (this._storageSeq = (this._storageSeq || 0) + 1);
            raw.then(sf => {
                if (seq === this._storageSeq && this.$item === it) {
                    this._resolvedStorage = sf || null;
                    this.invalidate?.('storage');
                }
            }).catch(() => {});
        }
        else {
            this._resolvedStorage = raw || null;
        }
    },
    _syncIsBoss(it = this.$item) {
        if (!it) {
            this._isBoss = false;
            return;
        }
        if (WORK?.DEV_MODE) {
            this._isBoss = true;
            return;
        }
        const seq = (this._bossSeq = (this._bossSeq || 0) + 1);
        Promise.resolve(it.isBoss)
            .then(v => {
                if (seq === this._bossSeq)
                    this._isBoss = Boolean(v);
            })
            .catch(() => {
                if (seq === this._bossSeq)
                    this._isBoss = false;
            });
    },
    get isBoss() {
        return Boolean(this._isBoss);
    },
    get effectiveShowSystem() {
        if (!this.defaultHideSystem)
            return true;
        return Boolean(this._isBoss && this.showSystem);
    },
    get isMobile() {
        const topW = typeof top !== 'undefined' ? top.innerWidth : (typeof window !== 'undefined' ? window.innerWidth : 1280);
        const selfW = this.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280);
        return Boolean((ODA.states?.mobileMode && topW <= 768) || selfW < 560);
    },
    get storage() {
        if (this.rootFolder)
            return this.rootFolder;
        if (this._resolvedStorage)
            return this._resolvedStorage;
        const raw = this.$item?.storage_folder;
        if (raw && typeof raw.then === 'function')
            return null;
        return raw || null;
    },
    get storageTitle() {
        return this.rootTitle || this.$item?.DATA?.label || this.$item?.label || this.$item?.id || 'Файлы';
    },
    get searchPlaceholderText() {
        return this.allowGlobalSearch ? 'Поиск в дереве (Enter — глобальный)…' : 'Поиск в дереве…';
    },
    get effectiveEmptyHint() {
        return this.emptyHintText || 'Выберите файл в дереве слева для предпросмотра. Двойной клик или Enter открывает элемент в отдельной вкладке.';
    },
    get previewTarget() {
        return this.focusedItem || null;
    },
    get isPreviewFile() {
        const it = this.previewTarget;
        if (!it)
            return false;
        return (typeof CORE !== 'undefined' && CORE.$file && it instanceof CORE.$file) || it.type === '$file';
    },
    get previewTitle() {
        const it = this.previewTarget;
        return it?.label || it?.DATA?.label || it?.id || '';
    },
    get previewExt() {
        const it = this.previewTarget;
        if (!it)
            return '';
        const id = String(it.id || it.path || '');
        const idx = id.lastIndexOf('.');
        return idx > -1 ? id.slice(idx + 1).toLowerCase() : '';
    },
    get previewRelPath() {
        const it = this.previewTarget;
        if (!it)
            return '';
        const full = String(it.path || it.short || '');
        const root = String(this.storage?.path || '');
        let rel = (root && full.startsWith(root + '/')) ? full.slice(root.length + 1) : full;
        const raw = (typeof R !== 'undefined' && it?.[R]?.target) ? it[R].target : it;
        const scope = (raw && Object.prototype.hasOwnProperty.call(raw, '_layerScope')) ? String(raw._layerScope || '') : '';
        if (scope) {
            const tag = it.isInherit ? `унаследован: ${scope}` : 'локальный слой';
            rel = rel ? `${rel} (${tag})` : tag;
        }
        return rel;
    },
    get canOpenPreviewTarget() {
        const it = this.previewTarget;
        if (!it)
            return false;
        return this.isPreviewFile || it.type !== '$folder';
    },
    get showPreviewPane() {
        if (this.isMobile)
            return this.isPreviewFile;
        return true;
    },
    get previewPaneStyle() {
        if (this.isMobile)
            return '';
        const w = Math.max(240, Number(this.previewWidth) || 480);
        return `width: ${w}px; max-width: 72%;`;
    },
    onSearchInput(e) {
        this.searchFilter = e?.target?.value ?? '';
    },
    onSearchKey(e) {
        if (e.key === 'Enter' && this.allowGlobalSearch) {
            e.preventDefault();
            e.stopPropagation();
            this.runGlobalSearch();
        }
        else if (e.key === 'Escape' && this.searchFilter) {
            e.preventDefault();
            e.stopPropagation();
            this.clearSearch();
        }
    },
    clearSearch() {
        this.searchFilter = '';
    },
    runGlobalSearch() {
        if (this.allowGlobalSearch)
            this.$('#folderTree')?.runGlobalSearch?.();
    },
    onBarAction(act) {
        if (typeof act?.onClick === 'function')
            act.onClick();
    },
    onShowSystemChange(e) {
        const next = Boolean(e?.target?.checked);
        if (next) {
            const entries = this.storage?.[R]?.cache?.entries;
            if (Array.isArray(entries)) {
                for (const ent of entries) {
                    const id = String(ent?.id || '');
                    if (id.startsWith('$') || id.startsWith('#'))
                        ent.expanded = false;
                }
            }
        }
        this.showSystem = next;
        if (!next && this.focusedItem) {
            const id = String(this.focusedItem.id || '');
            const p = String(this.focusedItem.path || '');
            if (id.startsWith('$') || id.startsWith('#') || p.includes('/$') || p.includes('/#')) {
                const tree = this.$('#folderTree');
                if (tree)
                    tree.focusedItem = null;
                this.focusedItem = null;
                this._clearPreview();
            }
        }
    },
    onTreeFocusChanged(e) {
        const next = (e?.detail && 'value' in e.detail) ? e.detail.value : this.$('#folderTree')?.focusedItem;
        const item = next || null;
        this.focusedItem = item;
        this._syncPreview(item);
    },
    closeMobilePreview() {
        const tree = this.$('#folderTree');
        if (tree)
            tree.focusedItem = null;
        this.focusedItem = null;
        this._clearPreview();
    },
    openPreviewTarget() {
        if (this.previewTarget)
            this.openEntry(this.previewTarget);
    },
    downloadPreviewTarget() {
        this.previewTarget?.download?.();
    },
    _clearPreview() {
        this._previewSeq = (this._previewSeq || 0) + 1;
        this.previewMode = 'empty';
        this.previewTag = '';
        this.previewText = '';
        this.previewTruncated = false;
        this.previewPdfUrl = '';
        this.previewError = '';
        this.previewSizeText = '';
    },
    async _syncPreview(item) {
        const seq = (this._previewSeq = (this._previewSeq || 0) + 1);
        this.previewTag = '';
        this.previewText = '';
        this.previewTruncated = false;
        this.previewPdfUrl = '';
        this.previewError = '';
        this.previewSizeText = '';
        if (!item) {
            this.previewMode = 'empty';
            return;
        }
        if (item.size !== undefined) {
            Promise.resolve(item.size).then(sz => {
                if (seq === this._previewSeq && sz)
                    this.previewSizeText = String(sz);
            }).catch(() => {});
        }
        const isFile = (typeof CORE !== 'undefined' && CORE.$file && item instanceof CORE.$file) || item.type === '$file';
        if (!isFile) {
            this.previewMode = 'folder';
            return;
        }
        this.previewMode = 'loading';
        try {
            const hasPreview = typeof CORE?.$file?.loadPreview === 'function'
                ? await CORE.$file.loadPreview(item)
                : false;
            if (seq !== this._previewSeq)
                return;
            if (hasPreview && item.ext) {
                this.previewTag = typeof CORE?.$file?.previewTag === 'function'
                    ? CORE.$file.previewTag(item)
                    : item.ext + '-preview';
                this.previewMode = 'component';
                return;
            }
            const ext = this.previewExt;
            if (ext === 'pdf' && item.url) {
                this.previewPdfUrl = item.url;
                this.previewMode = 'pdf';
                return;
            }
            const nameLower = String(item.id || '').toLowerCase();
            if ((TEXT_PREVIEW_EXTS.has(ext) || TEXT_PREVIEW_NAMES.has(nameLower)) && typeof item.load === 'function') {
                const raw = await item.load();
                if (seq !== this._previewSeq)
                    return;
                let txt;
                if (raw?.DATA instanceof Blob)
                    txt = await raw.DATA.text();
                else if (raw instanceof Blob)
                    txt = await raw.text();
                else if (raw && typeof raw === 'object')
                    txt = JSON.stringify(raw, null, 2);
                else
                    txt = String(raw ?? '');
                if (seq !== this._previewSeq)
                    return;
                if (txt.length > MAX_TEXT_PREVIEW_CHARS) {
                    this.previewTruncated = true;
                    this.previewText = txt.slice(0, MAX_TEXT_PREVIEW_CHARS);
                }
                else {
                    this.previewText = txt;
                }
                this.previewMode = 'text';
                return;
            }
            this.previewMode = 'binary';
        }
        catch (err) {
            if (seq !== this._previewSeq)
                return;
            this.previewError = String(err?.message || err || 'Ошибка загрузки');
            this.previewMode = 'error';
        }
    },
    openEntry(item) {
        if (!item)
            return;
        if (item.type === '$handler') {
            item.execute?.();
            return;
        }
        if (typeof window?.execute === 'function') {
            window.execute(item);
            return;
        }
        item.execute?.();
    },
};

function wrapLayerEntry(realEntry, { parent, scope, isOwn }) {
    if (!realEntry)
        return null;
    const isInherit = !isOwn;
    const raw = realEntry?.[R]?.target || realEntry;
    try {
        if (raw.DATA && typeof raw.DATA === 'object')
            raw.DATA.isInherit = isInherit;
        Object.defineProperty(raw, '_layerScope', {
            value: typeof scope === 'string' ? scope : String(scope || ''),
            writable: true,
            configurable: true,
            enumerable: false,
        });
    }
    catch { /* ignore */ }
    return realEntry;
}

/**
 * Собрать виртуальную объединённую папку из слоёв WORK (~) по убыванию силы (от базового к локальному).
 * Папки с одинаковым id рекурсивно объединяются, файлы перекрываются более сильным слоем.
 */
export function buildMergedLayerFolder(layerEntries = [], { id = 'ai', label = 'ai', path = '', parent = null, icon = 'fontawesome:r-folder' } = {}) {
    const validLayers = (Array.isArray(layerEntries) ? layerEntries : []).filter(l => l?.item);
    const hasOwn = validLayers.some(l => l.isOwn);
    const strong = validLayers.at(-1);
    const nodePath = path || strong?.item?.path || `/${id}`;
    const node = {
        id,
        name: id,
        label: label || id,
        path: nodePath,
        short: nodePath,
        icon,
        type: '$folder',
        isInherit: !hasOwn,
        expanded: false,
        parent,
        tools: [],
        DATA: {
            id,
            label: label || id,
            path: nodePath,
            type: '$folder',
            icon,
            isInherit: !hasOwn,
        },
        _entriesCache: null,
        _entriesPromise: null,
        reset() {
            this._entriesCache = null;
            this._entriesPromise = null;
        },
        get entries() {
            if (Array.isArray(this._entriesCache))
                return this._entriesCache;
            if (!this._entriesPromise) {
                this._entriesPromise = (async () => {
                    const layerLists = await Promise.all(validLayers.map(async l => {
                        const list = await Promise.resolve(l.item?.entries).catch(() => []);
                        return { layer: l, list: Array.isArray(list) ? list : [] };
                    }));
                    const byId = new Map();
                    for (const { layer, list } of layerLists) {
                        for (const entry of list) {
                            if (!entry?.id || String(entry.id).startsWith('.') || String(entry.id).startsWith('$') || String(entry.id).startsWith('#'))
                                continue;
                            const isFile = (typeof CORE !== 'undefined' && CORE.$file && entry instanceof CORE.$file) || entry.type === '$file';
                            if (!byId.has(entry.id)) {
                                byId.set(entry.id, { isFile, layers: [] });
                            }
                            const rec = byId.get(entry.id);
                            if (isFile) {
                                rec.isFile = true;
                                rec.winner = { entry, layer };
                            }
                            else {
                                if (rec.isFile) {
                                    rec.isFile = false;
                                    rec.layers = [];
                                }
                                rec.layers.push({ item: entry, scope: layer.scope, isOwn: layer.isOwn });
                            }
                        }
                    }
                    const out = [];
                    for (const [entryId, rec] of byId.entries()) {
                        if (rec.isFile && rec.winner) {
                            out.push(wrapLayerEntry(rec.winner.entry, {
                                parent: node,
                                scope: rec.winner.layer.scope,
                                isOwn: rec.winner.layer.isOwn,
                            }));
                        }
                        else if (!rec.isFile && rec.layers.length) {
                            const topL = rec.layers.at(-1);
                            out.push(buildMergedLayerFolder(rec.layers, {
                                id: entryId,
                                label: topL?.item?.label || entryId,
                                path: `${nodePath}/${entryId}`,
                                parent: node,
                                icon: topL?.item?.icon || 'fontawesome:r-folder',
                            }));
                        }
                    }
                    out.sort((a, b) => {
                        const aFile = a.type === '$file' ? 1 : 0;
                        const bFile = b.type === '$file' ? 1 : 0;
                        if (aFile !== bFile)
                            return aFile - bFile;
                        return String(a.label || a.id).localeCompare(String(b.label || b.id), 'ru');
                    });
                    this._entriesCache = out;
                    this.DATA.hasItems = out.length > 0;
                    return out;
                })();
            }
            return this._entriesPromise;
        },
        get items() {
            return this.entries;
        },
    };
    return node;
}

if (typeof ODA === 'function' && !customElements.get('work-folder-browser')) {
    ODA(Object.defineProperties({
        is: 'work-folder-browser',
    }, Object.getOwnPropertyDescriptors(FOLDER_BROWSER_COMPONENT)));
}
