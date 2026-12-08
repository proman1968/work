import { buildMergedLayerFolder } from '/~/lib/folder-browser/folder-browser.js';

const SKILL_IMPORT_MODAL_TAG = 'work-skill-import-modal';
if (typeof ODA === 'function' && !customElements.get(SKILL_IMPORT_MODAL_TAG)) {
    ODA({
        is: SKILL_IMPORT_MODAL_TAG,
        imports: 'oda//icon, oda//button',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    gap: 14px;
                    padding: 16px 20px;
                    min-width: min(640px, 90vw);
                    max-width: 760px;
                    max-height: 80vh;
                    overflow: auto;
                    box-sizing: border-box;
                    font-size: 13px;
                    color: var(--content-color, #1f2937);
                    background: var(--content-background, #ffffff);
                }
                .section {
                    @apply --vertical;
                    gap: 10px;
                    padding: 12px 14px;
                    border: 1px solid var(--subtle-border, var(--border-color));
                    border-radius: 10px;
                    background: var(--subtle-background, rgba(128, 128, 128, 0.03));
                }
                .section-title {
                    font-size: 13.5px;
                    font-weight: 700;
                }
                .host-row {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: space-between;
                    gap: 10px;
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--subtle-border, var(--border-color));
                    background: var(--content-background, #ffffff);
                    flex-wrap: wrap;
                }
                .host-info {
                    @apply --vertical;
                    gap: 2px;
                    min-width: 0;
                    flex: 1 1 260px;
                }
                .host-sub {
                    font-size: 12px;
                    color: var(--muted-color);
                }
                .code-chip {
                    display: inline-block;
                    font-family: ui-monospace, monospace;
                    font-size: 11px;
                    padding: 2px 7px;
                    border-radius: 6px;
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                .field {
                    @apply --vertical;
                    gap: 4px;
                }
                .field label {
                    font-size: 12px;
                    font-weight: 600;
                    color: var(--muted-color);
                }
                .field input, .field textarea {
                    font: inherit;
                    font-size: 13px;
                    padding: 8px 10px;
                    border-radius: 8px;
                    border: 1px solid var(--control-border-color, var(--border-color));
                    background: var(--content-background, #ffffff);
                    color: inherit;
                    box-sizing: border-box;
                }
                .field textarea {
                    min-height: 120px;
                    font-family: ui-monospace, monospace;
                    font-size: 12px;
                    resize: vertical;
                }
                .btn-row {
                    @apply --horizontal;
                    align-items: center;
                    gap: 8px;
                    justify-content: flex-end;
                    flex-wrap: wrap;
                }
                .btn {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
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
                    background: var(--accent-color, #2563eb);
                    color: #ffffff;
                    border-color: transparent;
                }
                .notice {
                    padding: 9px 12px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    background: rgba(16, 185, 129, 0.12);
                    color: #047857;
                }
                .notice[error] {
                    background: rgba(239, 68, 68, 0.12);
                    color: #b91c1c;
                }
            </style>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div class="section" ~if="hostSkills.length">
                <div class="section-title">Найдены на этом ПК в OpenCode / Claude Code ({{hostSkills.length}})</div>
                <div class="host-row" ~for="hostSkills">
                    <div class="host-info">
                        <div>
                            <span class="code-chip">@{{$for.item.id}}</span>
                            <span style="font-weight:600;margin-left:6px;">{{$for.item.sourceLabel}}</span>
                        </div>
                        <div class="host-sub">{{$for.item.description || $for.item.filePath}}</div>
                    </div>
                    <button type="button" class="btn btn-primary" :disabled="busy" @tap="importHostSkill($for.item)">
                        {{$for.item.installedInWork ? 'Перезаписать с ПК' : 'Импортировать'}}
                    </button>
                </div>
            </div>

            <div class="section">
                <div class="section-title">Добавить навык по ссылке или из текста SKILL.md</div>
                <div class="field">
                    <label>Ссылка на SKILL.md или папку навыка на GitHub</label>
                    <input type="text" :value="skillUrlInput" @input="skillUrlInput = $event.target.value" placeholder="https://github.com/.../SKILL.md">
                </div>
                <div class="field">
                    <label>Имя навыка (если нет во фронтматтере)</label>
                    <input type="text" :value="skillIdInput" @input="skillIdInput = $event.target.value" placeholder="my-skill">
                </div>
                <div class="field">
                    <label>Или вставьте текст <code>SKILL.md</code></label>
                    <textarea :value="skillContentInput" @input="skillContentInput = $event.target.value" placeholder="---\nname: my-skill\ndescription: Когда применять навык\n---\n\nИнструкция..."></textarea>
                </div>
                <div class="btn-row">
                    <button type="button" class="btn" @tap="closeModal()">Закрыть</button>
                    <button type="button" class="btn btn-primary" :disabled="busy || !canSaveCustomSkill" @tap="installCustomSkill()">Сохранить навык</button>
                </div>
            </div>
        `,
        $item: null,
        hostSkills: [],
        busy: false,
        noticeText: '',
        noticeError: false,
        skillUrlInput: '',
        skillIdInput: '',
        skillContentInput: '',
        onInstalled: null,
        get canSaveCustomSkill() {
            return Boolean(String(this.skillUrlInput || '').trim() || String(this.skillContentInput || '').trim());
        },
        attached() {
            this.loadHostSkills();
        },
        async loadHostSkills() {
            if (!this.$item?.fetch) return;
            try {
                const res = await this.$item.fetch('skills_catalog', { place: this.$item.path || '/' });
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
        async importHostSkill(hostSkill) {
            if (!this.$item?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await this.$item.fetch('skill_install', {
                    sourceType: 'host',
                    hostId: hostSkill.id,
                    scope: this.$item?.path === '/' ? 'global' : 'place',
                    targetPath: this.$item?.path || '/',
                });
                this.showNotice(`Навык @${res.id} импортирован в ${res.path}`);
                await this.loadHostSkills();
                await this.onInstalled?.();
            } catch (e) {
                this.showNotice(e?.message || String(e), true);
            } finally {
                this.busy = false;
            }
        },
        async installCustomSkill() {
            if (!this.$item?.fetch || this.busy) return;
            const hasUrl = Boolean(String(this.skillUrlInput || '').trim());
            const hasContent = Boolean(String(this.skillContentInput || '').trim());
            if (!hasUrl && !hasContent) return;
            this.busy = true;
            try {
                const res = await this.$item.fetch('skill_install', {
                    sourceType: hasUrl ? 'url' : 'content',
                    url: this.skillUrlInput.trim(),
                    id: this.skillIdInput.trim(),
                    content: this.skillContentInput.trim(),
                    scope: this.$item?.path === '/' ? 'global' : 'place',
                    targetPath: this.$item?.path || '/',
                });
                this.skillUrlInput = '';
                this.skillIdInput = '';
                this.skillContentInput = '';
                this.showNotice(`Навык @${res.id} установлен в ${res.path}`);
                await this.onInstalled?.();
            } catch (e) {
                this.showNotice(e?.message || String(e), true);
            } finally {
                this.busy = false;
            }
        },
    });
}

export default {
    label: 'Навыки и субагенты',
    description: 'Файловое дерево ai/ текущего узла: навыки (skills/<id>/SKILL.md), субагенты (agents/), AGENT.md и mcp.json',
    icon: 'carbon:skill-level-advanced',
    order: 20,
    tag: 'work-class-skills',
    component: {
        imports: '~/lib//folder-browser.js',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    @apply --flex;
                    min-height: 0;
                    min-width: 0;
                    overflow: hidden;
                }
            </style>
            <work-folder-browser
                ~if="aiRoot"
                flex
                :root-folder="aiRoot"
                :root-title="aiRootTitle"
                hide-system-toggle
                :default-hide-system="false"
                :allow-global-search="false"
                :show-tree-tools="false"
                empty-hint-text="Выберите файл в дереве слева (skills/<id>/SKILL.md, agents/, AGENT.md, mcp.json, config.js) для просмотра. Двойной клик или «Открыть» открывает файл во вкладке.">
            </work-folder-browser>
            <div ~if="!aiRoot" style="padding:20px;color:var(--muted-color);font-size:13px;">Загрузка дерева ai/…</div>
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
                    this.aiRoot = null;
                }
            },
        },
        aiRoot: null,
        get aiRootTitle() {
            const lbl = this.$item?.DATA?.label || this.$item?.label || this.$item?.id || 'ai';
            return `${lbl} / ai`;
        },
        get headerActions() {
            if (!this.$item) return [];
            return [{
                id: 'import-skill',
                icon: 'icons:add',
                label: 'Импорт навыка',
                title: 'Установить навык с ПК, по URL (GitHub) или из текста SKILL.md',
                onClick: () => this.openImportDialog(),
            }];
        },
        attached() {
            if (this.$item && !this.aiRoot)
                this.reload();
        },
        detached() {
            if (this.$item && this._onChanged)
                this.$item.unlisten?.('changed', this._onChanged);
        },
        async reload({ force = false } = {}) {
            const item = this.$item;
            if (!item || typeof item.fetch !== 'function') {
                this._layersSig = '';
                this.aiRoot = null;
                return;
            }
            const seq = (this._reloadSeq = (this._reloadSeq || 0) + 1);
            try {
                const rawLayers = await item.fetch('ai_layers').catch(() => []);
                if (seq !== this._reloadSeq || this.$item !== item)
                    return;
                const list = Array.isArray(rawLayers) ? rawLayers : [];
                const resolved = await Promise.all(list.map(async l => {
                    const folder = l?.path ? await WORK.get_item(l.path).catch(() => null) : null;
                    return folder ? { item: folder, scope: l.scope || '/', isOwn: Boolean(l.isOwn) } : null;
                }));
                if (seq !== this._reloadSeq || this.$item !== item)
                    return;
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
                if (seq === this._reloadSeq) {
                    this._layersSig = '';
                    this.aiRoot = null;
                }
            }
        },
        async openImportDialog() {
            if (!this.$item || typeof WORK?.showModal !== 'function')
                return;
            const dlg = ODA.createComponent(SKILL_IMPORT_MODAL_TAG, {
                $item: this.$item,
                onInstalled: () => this.reload({ force: true }),
            });
            try {
                await WORK.showModal(dlg, {
                    TITLE: { label: 'Импорт навыка в ai/skills/', icon: 'carbon:skill-level-advanced' },
                });
            } catch { /* closed */ }
        },
    },
};
