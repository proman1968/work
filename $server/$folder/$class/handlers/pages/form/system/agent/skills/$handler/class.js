import { buildMergedLayerFolder } from '/~/lib/folder-browser/folder-browser.js';

const SKILL_MODAL_TAG = 'work-skill-import-modal';
if (typeof ODA === 'function' && !customElements.get(SKILL_MODAL_TAG)) {
    ODA({
        is: SKILL_MODAL_TAG,
        imports: 'oda//icon, oda//button',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    gap: 14px;
                    padding: 16px 20px;
                    min-width: min(600px, 90vw);
                    max-width: 740px;
                    max-height: 82vh;
                    overflow: auto;
                    box-sizing: border-box;
                    font-size: 13px;
                    color: var(--content-color);
                    background: var(--content-background);
                }
                .section {
                    @apply --vertical;
                    gap: 10px;
                    padding: 12px 14px;
                    border: 1px solid var(--subtle-border, var(--border-color));
                    border-radius: 10px;
                    background: var(--subtle-background);
                }
                .section-title {
                    font-size: 13.5px;
                    font-weight: 700;
                }
                .field {
                    @apply --vertical;
                    gap: 5px;
                }
                .field label {
                    font-size: 12.5px;
                    font-weight: 600;
                    color: var(--content-color);
                }
                .field input, .field textarea, .field select {
                    font: inherit;
                    font-size: 13px;
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--control-border-color, var(--border-color));
                    background: var(--content-background);
                    color: inherit;
                    box-sizing: border-box;
                    width: 100%;
                }
                .field textarea {
                    min-height: 140px;
                    line-height: 1.5;
                    resize: vertical;
                }
                .host-row {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: space-between;
                    gap: 10px;
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border, var(--border-color));
                    background: var(--content-background);
                    flex-wrap: wrap;
                }
                .host-info {
                    @apply --vertical;
                    gap: 2px;
                    min-width: 0;
                    flex: 1 1 240px;
                }
                .host-sub {
                    font-size: 12px;
                    color: var(--muted-color);
                }
                .btn-row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    justify-content: flex-end;
                    flex-wrap: wrap;
                }
                .btn {
                    border: 1px solid var(--border-color);
                    background: var(--content-background, transparent);
                    color: inherit;
                    padding: 7px 14px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .btn:disabled {
                    opacity: 0.45;
                    cursor: default;
                }
                .btn-primary {
                    background: var(--accent-color);
                    color: var(--accent-back);
                    border-color: transparent;
                }
                .link-btn {
                    border: none;
                    background: transparent;
                    color: var(--accent-color);
                    font: inherit;
                    font-size: 12.5px;
                    font-weight: 600;
                    padding: 2px 0;
                    cursor: pointer;
                    align-self: flex-start;
                }
                .notice {
                    padding: 9px 12px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    background: var(--success-soft);
                    color: var(--success-color);
                }
                .notice[error] {
                    background: var(--error-soft);
                    color: var(--error-color);
                }
            </style>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div class="section">
                <div class="field" ~if="!isEdit">
                    <label>Тип</label>
                    <select ::value="kind">
                        <option value="skill">Навык (умение или регламент)</option>
                        <option value="agent">Помощник (отдельный специалист)</option>
                    </select>
                </div>
                <div class="field">
                    <label>Название</label>
                    <input type="text" ::value="titleInput" placeholder="Например: Проверка контрагента перед оплатой">
                </div>
                <div class="field">
                    <label>Кратко: для чего нужен</label>
                    <input type="text" ::value="descInput" placeholder="Например: Проверяет ИНН, реквизиты и задолженность перед проведением">
                </div>
                <div class="field">
                    <label>Что должен делать (инструкция простыми словами)</label>
                    <textarea ::value="bodyInput" placeholder="Опишите шаги и правила простым языком: что проверить, на что обратить внимание, какой результат выдать..."></textarea>
                </div>
                <div class="btn-row">
                    <button type="button" class="btn" @tap="closeModal()">Отмена</button>
                    <button type="button" class="btn btn-primary" :disabled="busy || !canSaveDoc" @tap="saveDoc()">Сохранить</button>
                </div>
            </div>

            <div ~if="!isEdit" class="section" style="gap:8px;">
                <button type="button" class="link-btn" @tap="showAdvancedImport = !showAdvancedImport">
                    {{showAdvancedImport ? 'Скрыть импорт готового навыка ▴' : 'Загрузить готовый навык с компьютера или по ссылке ▾'}}
                </button>

                <div ~if="showAdvancedImport" style="display:flex;flex-direction:column;gap:10px;">
                    <div ~if="hostSkills.length" style="display:flex;flex-direction:column;gap:6px;">
                        <div style="font-size:12px;font-weight:600;color:var(--muted-color);">Найдены на этом компьютере ({{hostSkills.length}})</div>
                        <div class="host-row" ~for="hostSkills">
                            <div class="host-info">
                                <div>
                                    <strong>{{$for.item.id}}</strong>
                                    <span style="font-size:12px;color:var(--muted-color);margin-left:6px;">({{$for.item.sourceLabel}})</span>
                                </div>
                                <div class="host-sub">{{$for.item.description || $for.item.filePath}}</div>
                            </div>
                            <button type="button" class="btn btn-primary" :disabled="busy" @tap="importHostSkill($for.item)">
                                {{$for.item.installedInWork ? 'Обновить' : 'Добавить'}}
                            </button>
                        </div>
                    </div>

                    <div class="field">
                        <label>Ссылка на готовый навык (например, GitHub)</label>
                        <input type="text" ::value="skillUrlInput" placeholder="https://github.com/...">
                    </div>
                    <div class="btn-row">
                        <button type="button" class="btn btn-primary" :disabled="busy || !canInstallUrl" @tap="installFromUrl()">Загрузить по ссылке</button>
                    </div>
                </div>
            </div>
        `,
        $item: null,
        editDoc: null,
        hostSkills: [],
        kind: 'skill',
        docId: '',
        titleInput: '',
        descInput: '',
        bodyInput: '',
        skillUrlInput: '',
        showAdvancedImport: false,
        busy: false,
        noticeText: '',
        noticeError: false,
        onSaved: null,
        get isEdit() {
            return Boolean(this.editDoc);
        },
        get canSaveDoc() {
            return Boolean(String(this.descInput || '').trim() || String(this.bodyInput || '').trim());
        },
        get canInstallUrl() {
            return Boolean(String(this.skillUrlInput || '').trim());
        },
        attached() {
            if (this.editDoc) {
                this.kind = this.editDoc.kind || 'skill';
                this.docId = this.editDoc.id || '';
                this.titleInput = this.editDoc.title || this.editDoc.id || '';
                this.descInput = this.editDoc.description || '';
                this.bodyInput = this.editDoc.body || '';
            }
            if (!Array.isArray(this.hostSkills) || !this.hostSkills.length)
                this.loadHostSkills();
        },
        async loadHostSkills() {
            if (!this.$item?.fetch || this.isEdit) return;
            try {
                const res = await this.$item.fetch('agent_docs_list');
                this.hostSkills = Array.isArray(res?.hostSkills) ? res.hostSkills : [];
            } catch { /* ignore */ }
        },
        showNotice(text, isError = false) {
            this.noticeText = String(text || '');
            this.noticeError = Boolean(isError);
        },
        closeModal() {
            for (let p = this.parentElement || this.domHost; p; p = p.parentElement || p.domHost) {
                if (typeof p.close === 'function') {
                    p.close();
                    return;
                }
            }
        },
        async saveDoc() {
            if (!this.$item?.fetch || this.busy || !this.canSaveDoc) return;
            this.busy = true;
            this.noticeText = '';
            this.noticeError = false;
            try {
                await this.$item.fetch('agent_doc_save', {}, JSON.stringify({
                    kind: this.kind,
                    id: this.docId || undefined,
                    title: this.titleInput.trim(),
                    description: this.descInput.trim(),
                    body: this.bodyInput.trim(),
                }));
                await this.onSaved?.();
                this.closeModal();
            } catch (e) {
                this.showNotice(e?.message || String(e), true);
            } finally {
                this.busy = false;
            }
        },
        async importHostSkill(hostSkill) {
            if (!this.$item?.fetch || this.busy) return;
            this.busy = true;
            try {
                await this.$item.fetch('skill_install', {
                    sourceType: 'host',
                    hostId: hostSkill.id,
                    scope: this.$item?.path === '/' ? 'global' : 'place',
                    targetPath: this.$item?.path || '/',
                });
                this.showNotice(`Навык «${hostSkill.id}» добавлен.`);
                await this.loadHostSkills();
                await this.onSaved?.();
            } catch (e) {
                this.showNotice(e?.message || String(e), true);
            } finally {
                this.busy = false;
            }
        },
        async installFromUrl() {
            if (!this.$item?.fetch || this.busy || !this.canInstallUrl) return;
            this.busy = true;
            try {
                const res = await this.$item.fetch('skill_install', {
                    sourceType: 'url',
                    url: this.skillUrlInput.trim(),
                    scope: this.$item?.path === '/' ? 'global' : 'place',
                    targetPath: this.$item?.path || '/',
                });
                this.skillUrlInput = '';
                this.showNotice(`Навык «${res.id}» загружен.`);
                await this.onSaved?.();
            } catch (e) {
                this.showNotice(e?.message || String(e), true);
            } finally {
                this.busy = false;
            }
        },
    });
}

export default {
    label: 'Навыки и помощники',
    description: 'Готовые умения и специализированные помощники для этого раздела',
    icon: 'carbon:skill-level-advanced',
    order: 20,
    tag: 'work-class-skills',
    component: {
        imports: 'oda//icon, oda//button, ~/lib//folder-browser.js',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    @apply --flex;
                    min-height: 0;
                    min-width: 0;
                    overflow-y: auto;
                    padding: 14px 18px 24px;
                    gap: 16px;
                    box-sizing: border-box;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 13px;
                }
                .section-head {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    font-size: 12.5px;
                    font-weight: 700;
                    color: var(--muted-color);
                    text-transform: uppercase;
                    letter-spacing: 0.03em;
                }
                .list {
                    @apply --vertical;
                    gap: 8px;
                }
                .card {
                    @apply --horizontal;
                    align-items: flex-start;
                    justify-content: space-between;
                    gap: 12px;
                    padding: 12px 14px;
                    border-radius: 10px;
                    border: 1px solid var(--border-color);
                    background: var(--content-background);
                    box-shadow: var(--elevation-1);
                }
                .card.inherited {
                    opacity: 0.72;
                    background: var(--subtle-background);
                    border-style: dashed;
                    box-shadow: none;
                }
                .card.off {
                    opacity: 0.55;
                }
                .card-main {
                    @apply --vertical;
                    gap: 4px;
                    min-width: 0;
                    flex: 1 1 auto;
                }
                .card-title-row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 7px;
                    flex-wrap: wrap;
                }
                .card-title {
                    font-size: 13.5px;
                    font-weight: 700;
                    color: var(--content-color);
                }
                .pill {
                    font-size: 11px;
                    font-weight: 600;
                    padding: 2px 8px;
                    border-radius: 999px;
                    background: color-mix(in srgb, var(--accent-color) 12%, transparent);
                    color: var(--accent-color);
                }
                .pill.muted {
                    background: color-mix(in oklch, var(--muted-color) 18%, transparent);
                    color: var(--muted-color);
                }
                .pill.warn {
                    background: var(--warning-soft);
                    color: var(--warning-color);
                }
                .card-desc {
                    font-size: 12.5px;
                    color: var(--muted-color);
                    line-height: 1.4;
                }
                .card-actions {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    flex-shrink: 0;
                    flex-wrap: wrap;
                }
                .btn {
                    border: 1px solid var(--border-color);
                    background: var(--content-background, transparent);
                    color: inherit;
                    padding: 5px 10px;
                    border-radius: 7px;
                    font: inherit;
                    font-size: 12px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .btn:hover {
                    background: var(--subtle-background);
                }
                .btn.danger {
                    color: var(--error-color);
                }
                .switch {
                    @apply --horizontal;
                    align-items: center;
                    gap: 5px;
                    font-size: 12px;
                    cursor: pointer;
                    user-select: none;
                    padding: 3px 6px;
                }
                .empty {
                    padding: 16px;
                    border-radius: 10px;
                    border: 1px dashed var(--subtle-border, var(--border-color));
                    color: var(--muted-color);
                    font-size: 13px;
                    text-align: center;
                }
                .notice {
                    padding: 9px 12px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    background: var(--error-soft);
                    color: var(--error-color);
                }
                .raw-footer {
                    @apply --vertical;
                    gap: 8px;
                    margin-top: auto;
                    padding-top: 8px;
                    border-top: 1px solid var(--subtle-border, var(--border-color));
                }
                .raw-toggle {
                    border: none;
                    background: transparent;
                    color: var(--muted-color);
                    font: inherit;
                    font-size: 12px;
                    cursor: pointer;
                    align-self: flex-start;
                    padding: 2px 0;
                }
                .raw-toggle:hover {
                    color: var(--content-color);
                }
                .raw-box {
                    @apply --vertical;
                    height: 360px;
                    border: 1px solid var(--subtle-border, var(--border-color));
                    border-radius: 10px;
                    overflow: hidden;
                }
            </style>

            <div ~if="errorText" class="notice">{{errorText}}</div>

            <div ~if="loading" style="color:var(--muted-color);font-size:13px;">Загрузка навыков и помощников…</div>

            <div ~if="!loading && !items.length" class="empty">
                В этом разделе пока нет собственных навыков. Нажмите «Добавить навык» вверху, чтобы научить помощника новому сценарию.
            </div>

            <div ~if="ownItems.length" class="list">
                <div class="section-head">
                    <span>Свои для этого раздела ({{ownItems.length}})</span>
                </div>
                <div class="card" ~for="ownItems" ~class="{ off: !$for.item.enabled }">
                    <div class="card-main">
                        <div class="card-title-row">
                            <oda-icon :icon="$for.item.kind === 'agent' ? 'bootstrap:robot' : 'carbon:notebook'" icon-size="16"></oda-icon>
                            <span class="card-title">{{$for.item.title || $for.item.id}}</span>
                            <span class="pill">{{$for.item.isOverride ? 'Настроен здесь' : 'Свой'}}</span>
                            <span class="pill muted">{{$for.item.kind === 'agent' ? 'Помощник' : 'Навык'}}</span>
                        </div>
                        <div class="card-desc" ~if="$for.item.description">{{$for.item.description}}</div>
                    </div>
                    <div class="card-actions">
                        <label class="switch">
                            <input type="checkbox" :checked="$for.item.enabled" @change="toggleDoc($for.item, $event.target.checked)">
                            <span>{{$for.item.enabled ? 'Вкл' : 'Выкл'}}</span>
                        </label>
                        <button type="button" class="btn" @tap="openEditDialog($for.item)">Изменить</button>
                        <button ~if="$for.item.isOverride" type="button" class="btn" @tap="removeDoc($for.item)">Сбросить к общему</button>
                        <button ~if="!$for.item.isOverride" type="button" class="btn danger" @tap="removeDoc($for.item)">Удалить</button>
                    </div>
                </div>
            </div>

            <div ~if="inheritedItems.length" class="list">
                <div class="section-head">
                    <span>Общие (наследуются) ({{inheritedItems.length}})</span>
                </div>
                <div class="card inherited" ~for="inheritedItems" ~class="{ off: !$for.item.enabled }">
                    <div class="card-main">
                        <div class="card-title-row">
                            <oda-icon :icon="$for.item.kind === 'agent' ? 'bootstrap:robot' : 'carbon:notebook'" icon-size="16"></oda-icon>
                            <span class="card-title">{{$for.item.title || $for.item.id}}</span>
                            <span class="pill muted">{{$for.item.scopeLabel}}</span>
                            <span class="pill muted">{{$for.item.kind === 'agent' ? 'Помощник' : 'Навык'}}</span>
                            <span ~if="!$for.item.enabled" class="pill warn">Отключён здесь</span>
                        </div>
                        <div class="card-desc" ~if="$for.item.description">{{$for.item.description}}</div>
                    </div>
                    <div class="card-actions">
                        <label class="switch">
                            <input type="checkbox" :checked="$for.item.enabled" @change="toggleDoc($for.item, $event.target.checked)">
                            <span>{{$for.item.enabled ? 'Вкл' : 'Выкл'}}</span>
                        </label>
                        <button type="button" class="btn" @tap="openEditDialog($for.item)">Настроить здесь</button>
                        <button ~if="$for.item.isOverride" type="button" class="btn" @tap="removeDoc($for.item)">Сбросить к общему</button>
                    </div>
                </div>
            </div>

            <div ~if="registryItems.length" class="list">
                <div class="section-head">
                    <span>Реестр навыков организации ({{registryItems.length}})</span>
                </div>
                <div class="card inherited" ~for="registryItems">
                    <div class="card-main">
                        <div class="card-title-row">
                            <oda-icon icon="carbon:notebook" icon-size="16"></oda-icon>
                            <span class="card-title">{{$for.item.title || $for.item.id}}</span>
                            <span class="pill muted">{{$for.item.nodeLabel}}</span>
                            <span class="pill muted">{{$for.item.id}}</span>
                        </div>
                        <div class="card-desc" ~if="$for.item.description">{{$for.item.description}}</div>
                    </div>
                    <div class="card-actions">
                        <button type="button" class="btn" :disabled="registryBusy" @tap="transferFromRegistry($for.item)">Передать в этот раздел</button>
                    </div>
                </div>
            </div>

            <div class="raw-footer">
                <button type="button" class="raw-toggle" @tap="toggleRawFiles()">
                    {{showRawFiles ? 'Скрыть файлы ai/ ▴' : 'Файлы ai/ (для специалиста) ▾'}}
                </button>
                <div class="raw-box" ~if="showRawFiles">
                    <work-folder-browser
                        ~if="aiRoot"
                        flex
                        :root-folder="aiRoot"
                        :root-title="aiRootTitle"
                        hide-system-toggle
                        :default-hide-system="false"
                        :allow-global-search="false"
                        :show-tree-tools="false"
                        empty-hint-text="Выберите файл в дереве слева для просмотра.">
                    </work-folder-browser>
                    <div ~if="!aiRoot" style="padding:16px;color:var(--muted-color);font-size:12.5px;">Загрузка файлов ai/…</div>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n, o) {
                if (o && this._onChanged) o.unlisten?.('changed', this._onChanged);
                if (n) {
                    this._onChanged ??= () => this.debounce?.('ai-reload', () => this.reload(), 150) ?? this.reload();
                    n.listen?.('changed', this._onChanged);
                    this.reload();
                } else {
                    this.items = [];
                    this.aiRoot = null;
                }
            },
        },
        items: [],
        registryItems: [],
        registryBusy: false,
        hostSkills: [],
        loading: false,
        errorText: '',
        showRawFiles: false,
        aiRoot: null,
        get ownItems() {
            return (this.items || []).filter(i => i.isOwn);
        },
        get inheritedItems() {
            return (this.items || []).filter(i => !i.isOwn);
        },
        get aiRootTitle() {
            const lbl = this.$item?.DATA?.label || this.$item?.label || this.$item?.id || 'ai';
            return `${lbl} / ai`;
        },
        get headerActions() {
            if (!this.$item) return [];
            return [{
                id: 'import-skill',
                icon: 'icons:add',
                label: 'Добавить навык',
                primary: true,
                title: 'Добавить новый навык или помощника для этого раздела',
                onClick: () => this.openCreateDialog(),
            }];
        },
        attached() {
            if (this.$item)
                this.reload();
        },
        detached() {
            if (this.$item && this._onChanged)
                this.$item.unlisten?.('changed', this._onChanged);
        },
        async reload({ force = false } = {}) {
            const item = this.$item;
            if (!item || typeof item.fetch !== 'function') {
                this.items = [];
                this.aiRoot = null;
                return;
            }
            const seq = (this._reloadSeq = (this._reloadSeq || 0) + 1);
            this.loading = !this.items?.length;
            this.errorText = '';
            try {
                const res = await item.fetch('agent_docs_list');
                if (seq !== this._reloadSeq || this.$item !== item)
                    return;
                this.items = Array.isArray(res?.items) ? res.items : [];
                this.hostSkills = Array.isArray(res?.hostSkills) ? res.hostSkills : [];
                const reg = await item.fetch('agent_skills_registry').catch(() => null);
                if (seq !== this._reloadSeq || this.$item !== item)
                    return;
                this.registryItems = (Array.isArray(reg?.items) ? reg.items : [])
                    .filter(r => r && !r.isSelf && r.kind === 'skill');
            } catch (e) {
                if (seq === this._reloadSeq)
                    this.errorText = String(e?.message || e);
            } finally {
                if (seq === this._reloadSeq)
                    this.loading = false;
            }
            if (this.showRawFiles)
                await this._loadRawAiTree({ force });
        },
        async toggleRawFiles() {
            this.showRawFiles = !this.showRawFiles;
            if (this.showRawFiles)
                await this._loadRawAiTree();
        },
        async _loadRawAiTree({ force = false } = {}) {
            const item = this.$item;
            if (!item || typeof item.fetch !== 'function') {
                this._layersSig = '';
                this.aiRoot = null;
                return;
            }
            try {
                const rawLayers = await item.fetch('ai_layers').catch(() => []);
                if (this.$item !== item) return;
                const list = Array.isArray(rawLayers) ? rawLayers : [];
                const resolved = await Promise.all(list.map(async l => {
                    const folder = l?.path ? await WORK.get_item(l.path).catch(() => null) : null;
                    return folder ? { item: folder, scope: l.scope || '/', isOwn: Boolean(l.isOwn) } : null;
                }));
                if (this.$item !== item) return;
                const valid = resolved.filter(Boolean);
                if (!valid.length) {
                    this._layersSig = '';
                    this.aiRoot = null;
                    return;
                }
                const sig = valid.map(v => `${v.item.path}|${v.scope}|${v.isOwn}`).join(';');
                if (!force && this.aiRoot && this._layersSig === sig)
                    return;
                this._layersSig = sig;
                const ownAiPath = (item.meta_folder?.path || item.path || '') + '/ai';
                this.aiRoot = buildMergedLayerFolder(valid, {
                    id: 'ai',
                    label: 'ai',
                    path: ownAiPath,
                });
            } catch {
                this._layersSig = '';
                this.aiRoot = null;
            }
        },
        async toggleDoc(doc, enabled) {
            if (!this.$item?.fetch || !doc) return;
            this.errorText = '';
            try {
                await this.$item.fetch('agent_doc_toggle', {}, JSON.stringify({
                    kind: doc.kind,
                    id: doc.id,
                    enabled: Boolean(enabled),
                }));
                await this.reload({ force: true });
            } catch (e) {
                this.errorText = String(e?.message || e);
                await this.reload({ force: true });
            }
        },
        async removeDoc(doc) {
            if (!this.$item?.fetch || !doc) return;
            this.errorText = '';
            try {
                await this.$item.fetch('agent_doc_remove', {}, JSON.stringify({
                    kind: doc.kind,
                    id: doc.id,
                }));
                await this.reload({ force: true });
            } catch (e) {
                this.errorText = String(e?.message || e);
            }
        },
        /** Передать навык из реестра организации в этот раздел (действие BOSS — он и есть согласующий). */
        async transferFromRegistry(entry) {
            if (!this.$item?.fetch || !entry?.id || this.registryBusy) return;
            this.registryBusy = true;
            this.errorText = '';
            try {
                await this.$item.fetch('agent_skill_transfer', {}, JSON.stringify({
                    skillId: entry.id,
                    fromPath: entry.nodePath || '/',
                }));
                await this.reload({ force: true });
            } catch (e) {
                this.errorText = String(e?.message || e);
            } finally {
                this.registryBusy = false;
            }
        },
        async openCreateDialog() {
            if (!this.$item || typeof WORK?.showModal !== 'function')
                return;
            const dlg = ODA.createComponent(SKILL_MODAL_TAG, {
                $item: this.$item,
                hostSkills: this.hostSkills,
                onSaved: () => this.reload({ force: true }),
            });
            try {
                await WORK.showModal(dlg, {
                    TITLE: { label: 'Новый навык или помощник', icon: 'carbon:skill-level-advanced' },
                });
            } catch { /* closed */ }
        },
        async openEditDialog(doc) {
            if (!this.$item || !doc || typeof WORK?.showModal !== 'function')
                return;
            const dlg = ODA.createComponent(SKILL_MODAL_TAG, {
                $item: this.$item,
                editDoc: doc,
                onSaved: () => this.reload({ force: true }),
            });
            try {
                await WORK.showModal(dlg, {
                    TITLE: { label: doc.title || doc.id, icon: doc.kind === 'agent' ? 'bootstrap:robot' : 'carbon:notebook' },
                });
            } catch { /* closed */ }
        },
    },
};
