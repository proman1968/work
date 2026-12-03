const TEXT_PREVIEW_EXTS = new Set([
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'json5',
    'css', 'scss', 'less', 'xml', 'yml', 'yaml', 'toml', 'ini',
    'conf', 'env', 'sh', 'bash', 'ps1', 'cmd', 'bat', 'py', 'rb',
    'go', 'rs', 'java', 'c', 'cpp', 'h', 'hpp', 'sql', 'log',
    'csv', 'tsv', 'txt', 'md', 'gitignore', 'editorconfig', 'npmrc', 'lock',
]);
const TEXT_PREVIEW_NAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'changelog']);
const MAX_TEXT_PREVIEW_CHARS = 512 * 1024;

export default {
    icon: 'fontawesome:r-folder-open',
    label: 'Файлы',
    order: 10,
    default: true,
    component: {
        imports: '~/lib//tree.js, oda//splitter, oda//button, oda//icon',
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
                        placeholder="Поиск в дереве (Enter — глобальный)…"
                        :value="searchFilter"
                        @input="onSearchInput($event)"
                        @keydown="onSearchKey($event)">
                    <oda-icon ~if="searchFilter" icon="icons:close" :icon-size="15" class="search-action" title="Сбросить фильтр" @tap="clearSearch()"></oda-icon>
                    <oda-icon icon="icons:search" :icon-size="17" class="search-action" title="Глобальный поиск (Enter)" @tap="runGlobalSearch()"></oda-icon>
                </div>
                <label ~if="isBoss" class="sys-toggle">
                    <input type="checkbox" :checked="showSystem" @change="onShowSystemChange($event)">
                    <span>Показать системные</span>
                </label>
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
                        show-tools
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
                        <oda-icon :icon="previewTarget.icon || (isPreviewFile ? 'files:document' : 'fontawesome:r-folder')" :icon-size="18"></oda-icon>
                        <div class="preview-title-wrap" flex>
                            <div class="preview-title" :title="previewTitle">{{previewTitle}}</div>
                            <div class="preview-sub" ~if="previewRelPath" :title="previewRelPath">{{previewRelPath}}</div>
                        </div>
                        <span class="preview-size" ~if="previewSizeText">{{previewSizeText}}</span>
                        <oda-button ~if="canOpenPreviewTarget" icon="icons:open-in-new" :icon-size="15" label="Открыть" title="Открыть в отдельной вкладке" @tap="openPreviewTarget()"></oda-button>
                        <oda-button ~if="isPreviewFile" icon="icons:file-download" :icon-size="15" label="Скачать" title="Скачать файл" @tap="downloadPreviewTarget()"></oda-button>
                        <oda-button ~if="isMobile" icon="icons:close" :icon-size="16" title="Закрыть предпросмотр" @tap="closeMobilePreview()"></oda-button>
                    </div>
                    <div class="preview-stage">
                        <div ~if="!previewTarget" class="preview-empty">
                            <oda-icon icon="fontawesome:r-folder-open" :icon-size="40" style="opacity: 0.35;"></oda-icon>
                            <div class="empty-title">{{storageTitle}}</div>
                            <div class="empty-hint">Выберите файл в дереве слева для предпросмотра. Двойной клик или Enter открывает элемент в отдельной вкладке.</div>
                        </div>
                        <div ~if="previewTarget && !isPreviewFile" class="preview-empty">
                            <oda-icon :icon="previewTarget.icon || 'fontawesome:r-folder'" :icon-size="40" style="opacity: 0.45;"></oda-icon>
                            <div class="empty-title">{{previewTitle}}</div>
                            <div class="empty-sub" ~if="previewSizeText">Размер: {{previewSizeText}}</div>
                            <div class="empty-hint">Это папка. Выберите файл внутри для предпросмотра или откройте двойным кликом.</div>
                        </div>
                        <div ~if="isPreviewFile && previewMode === 'loading'" class="preview-empty">
                            <oda-icon icon="spinners:8-dots-rotate" :icon-size="28"></oda-icon>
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
                            <oda-icon :icon="previewTarget.icon || 'files:document'" :icon-size="40" style="opacity: 0.45;"></oda-icon>
                            <div class="empty-title">{{previewTitle}}</div>
                            <div class="empty-sub" ~if="previewExt">Формат: .{{previewExt}}<span ~if="previewSizeText"> · {{previewSizeText}}</span></div>
                            <div class="empty-hint">Предпросмотр для этого типа файлов недоступен. Используйте кнопки «Открыть» или «Скачать» выше.</div>
                        </div>
                    </div>
                </div>
            </div>
        `,
        showSystem: false,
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
                this._syncIsBoss(n);
            },
        },
        attached() {
            if (this.$item)
                this._syncIsBoss(this.$item);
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
            return Boolean(this._isBoss && this.showSystem);
        },
        get isMobile() {
            const topW = typeof top !== 'undefined' ? top.innerWidth : (typeof window !== 'undefined' ? window.innerWidth : 1280);
            const selfW = this.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280);
            return Boolean((ODA.states?.mobileMode && topW <= 768) || selfW < 560);
        },
        get storage() {
            return this.$item?.storage_folder;
        },
        get storageTitle() {
            return this.$item?.DATA?.label || this.$item?.label || this.$item?.id || 'Файлы';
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
            if (root && full.startsWith(root + '/'))
                return full.slice(root.length + 1);
            return full;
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
            if (e.key === 'Enter') {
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
            this.$('#folderTree')?.runGlobalSearch?.();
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
                    this.previewTag = item.ext + '-preview';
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
    },
};
