export default {
    label: 'Навыки',
    icon: 'carbon:skill-level-advanced',
    order: 25,
    tag: 'work-structure-skills',
    component: {
        imports: 'oda//icon',
        template: /* html */`
            <style>
                :host {
                    display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: auto;
                    padding: 20px 24px 32px; box-sizing: border-box; gap: 16px;
                    font-family: var(--font-family, system-ui, -apple-system, sans-serif);
                    color: var(--content-color, #1f2937);
                }
                .top-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
                .title-wrap { display: flex; align-items: center; gap: 10px; }
                .title-icon {
                    width: 38px; height: 38px; border-radius: 10px;
                    display: flex; align-items: center; justify-content: center;
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 14%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                h2 { margin: 0; font-size: 18px; font-weight: 700; }
                .top-bar p { margin: 2px 0 0; font-size: 13px; opacity: 0.75; }
                .section-card {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.22));
                    border-radius: 12px; padding: 16px;
                    background: var(--header-background, rgba(128,128,128,0.03));
                    display: flex; flex-direction: column; gap: 12px;
                }
                .section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
                .section-head h3 { margin: 0; font-size: 15px; font-weight: 600; }
                .cards-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
                .srv-card {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.22));
                    border-radius: 10px; padding: 14px;
                    background: var(--content-background, #fff);
                    display: flex; flex-direction: column; gap: 8px;
                }
                .srv-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
                .srv-title { font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
                .srv-sub { font-size: 12px; opacity: 0.72; line-height: 1.4; }
                .code-chip {
                    display: inline-block; font-family: ui-monospace, monospace; font-size: 11px;
                    padding: 2px 7px; border-radius: 6px;
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 10%, transparent);
                    color: var(--accent-color, #2563eb);
                }
                .status-pill { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
                .status-on { background: rgba(16,185,129,0.14); color: #059669; }
                .status-off { background: rgba(156,163,175,0.2); color: #6b7280; }
                .cmd-box { font-family: ui-monospace, monospace; font-size: 11px; padding: 6px 8px; border-radius: 6px; background: rgba(128,128,128,0.08); word-break: break-all; }
                .btn-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
                .btn {
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, transparent); color: inherit;
                    padding: 6px 12px; border-radius: 8px; font-size: 12px; font-weight: 500;
                    cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
                }
                .btn:disabled { opacity: 0.45; cursor: default; }
                .btn-primary { background: var(--accent-color, #2563eb); color: #fff; border-color: transparent; }
                .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
                .field { display: flex; flex-direction: column; gap: 4px; }
                .field label { font-size: 12px; font-weight: 600; opacity: 0.85; }
                .field input, .field textarea {
                    font: inherit; font-size: 13px; padding: 8px 10px; border-radius: 8px;
                    border: 1px solid var(--border-color, rgba(128,128,128,0.3));
                    background: var(--content-background, transparent); color: inherit; box-sizing: border-box;
                }
                .field textarea { min-height: 110px; font-family: ui-monospace, monospace; font-size: 12px; resize: vertical; }
                .notice { padding: 10px 14px; border-radius: 10px; font-size: 13px; background: rgba(16,185,129,0.12); color: #047857; }
                .notice[error] { background: rgba(239,68,68,0.12); color: #b91c1c; }
                .skill-preview {
                    white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 11px;
                    max-height: 220px; overflow: auto; padding: 10px; border-radius: 8px;
                    background: rgba(128,128,128,0.08);
                }
            </style>

            <div class="top-bar">
                <div class="title-wrap">
                    <div class="title-icon"><oda-icon icon="carbon:skill-level-advanced" icon-size="22"></oda-icon></div>
                    <div>
                        <h2>Навыки ИИ (Skills)</h2>
                        <p>Навыки <span class="code-chip">ai/skills/</span> наследуются вниз по ветке структур; вызываются через <span class="code-chip">@имя</span></p>
                    </div>
                </div>
            </div>

            <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

            <div class="section-card" ~if="hostSkills.length">
                <div class="section-head">
                    <h3>💻 Найдены на этом ПК в OpenCode / Claude Code ({{hostSkills.length}})</h3>
                </div>
                <div class="cards-grid">
                    <div class="srv-card" ~for="hostSkills">
                        <div class="srv-head">
                            <div>
                                <div class="srv-title">
                                    <span class="code-chip">@{{$for.item.id}}</span>
                                    <span>{{$for.item.sourceLabel}}</span>
                                </div>
                                <div class="srv-sub">{{$for.item.description}}</div>
                            </div>
                            <span class="status-pill" :class="$for.item.installedInWork ? 'status-on' : 'status-off'">
                                {{$for.item.installedInWork ? '✓ В WORK' : 'Внешний'}}
                            </span>
                        </div>
                        <div class="cmd-box">{{$for.item.filePath}}</div>
                        <div class="btn-row">
                            <button class="btn btn-primary" @tap="importHostSkill($for.item)">
                                {{$for.item.installedInWork ? '⬇ Перезаписать с ПК' : '⬇ Импортировать в WORK'}}
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <div class="section-card">
                <div class="section-head">
                    <h3>➕ Добавить навык (URL / GitHub или SKILL.md)</h3>
                </div>
                <div class="form-grid">
                    <div class="field" style="grid-column: span 2;">
                        <label>Ссылка на SKILL.md или папку навыка на GitHub</label>
                        <input type="text" :value="skillUrlInput" @input="skillUrlInput = $event.target.value" placeholder="https://github.com/.../SKILL.md">
                    </div>
                    <div class="field">
                        <label>Имя навыка (если нет во фронтматтере)</label>
                        <input type="text" :value="skillIdInput" @input="skillIdInput = $event.target.value" placeholder="my-skill">
                    </div>
                </div>
                <div class="field">
                    <label>Или вставьте текст <code>SKILL.md</code>:</label>
                    <textarea :value="skillContentInput" @input="skillContentInput = $event.target.value" placeholder="---\nname: my-skill\ndescription: Когда применять навык\n---\n\nИнструкция..."></textarea>
                </div>
                <div class="btn-row">
                    <button class="btn btn-primary" :disabled="!canSaveCustomSkill" @tap="installCustomSkill">⚡ Сохранить навык</button>
                </div>
            </div>

            <div class="section-card">
                <div class="section-head">
                    <h3>🧠 Доступные навыки ({{skills.length}})</h3>
                </div>
                <div class="cards-grid">
                    <div class="srv-card" ~for="skills">
                        <div class="srv-head">
                            <div>
                                <div class="srv-title"><span class="code-chip">@{{$for.item.id}}</span></div>
                                <div class="srv-sub">{{$for.item.description}}</div>
                            </div>
                            <span class="status-pill status-on">{{$for.item.isFolder ? 'SKILL.md' : '.md'}}</span>
                        </div>
                        <div class="cmd-box">{{$for.item.path}}</div>
                        <div class="btn-row">
                            <button class="btn" @tap="togglePreviewSkill($for.item)">
                                {{expandedSkillId === $for.item.id ? '▲ Скрыть' : '👁 Инструкция'}}
                            </button>
                            <button class="btn" @tap="copySkillMention($for.item)">📋 @{{$for.item.id}}</button>
                        </div>
                        <div ~if="expandedSkillId === $for.item.id" class="skill-preview">{{$for.item.body}}</div>
                    </div>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n, o) {
                if (o && this._onChanged) o.unlisten?.('changed', this._onChanged);
                if (n) {
                    this._onChanged ??= () => this.debounce?.('skills-reload', () => this.reload(), 150) ?? this.reload();
                    n.listen?.('changed', this._onChanged);
                    this.reload();
                }
            },
        },
        skills: [],
        hostSkills: [],
        expandedSkillId: '',
        noticeText: '',
        noticeError: false,
        skillUrlInput: '',
        skillIdInput: '',
        skillContentInput: '',
        get canSaveCustomSkill() {
            return Boolean(String(this.skillUrlInput || '').trim() || String(this.skillContentInput || '').trim());
        },
        attached() {
            this.reload();
        },
        detached() {
            if (this.$item && this._onChanged) this.$item.unlisten?.('changed', this._onChanged);
        },
        showNotice(text, isError = false) {
            this.noticeText = String(text || '');
            this.noticeError = Boolean(isError);
        },
        async reload() {
            if (!this.$item || typeof this.$item.fetch !== 'function') return;
            try {
                const res = await this.$item.fetch('skills_catalog', { place: this.$item.path || '/' });
                this.skills = Array.isArray(res?.skills) ? res.skills : [];
                this.hostSkills = Array.isArray(res?.hostSkills) ? res.hostSkills : [];
            }
            catch (e) {
                this.showNotice('Ошибка загрузки навыков: ' + (e?.message || e), true);
            }
        },
        async importHostSkill(hostSkill) {
            try {
                const res = await this.$item.fetch('skill_install', {
                    sourceType: 'host',
                    hostId: hostSkill.id,
                    scope: this.$item?.path === '/' ? 'global' : 'place',
                    targetPath: this.$item?.path || '/',
                });
                this.showNotice(`Навык @${res.id} импортирован в ${res.path}!`);
                await this.reload();
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        async installCustomSkill() {
            const hasUrl = Boolean(String(this.skillUrlInput || '').trim());
            const hasContent = Boolean(String(this.skillContentInput || '').trim());
            if (!hasUrl && !hasContent) {
                this.showNotice('Укажите ссылку на SKILL.md или вставьте текст навыка', true);
                return;
            }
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
                this.showNotice(`Навык @${res.id} установлен в ${res.path}!`);
                await this.reload();
            }
            catch (e) {
                this.showNotice(e?.message || String(e), true);
            }
        },
        togglePreviewSkill(skill) {
            this.expandedSkillId = this.expandedSkillId === skill.id ? '' : skill.id;
        },
        async copySkillMention(skill) {
            const mention = '@' + skill.id + ' ';
            try {
                await navigator.clipboard.writeText(mention);
                this.showNotice(`Скопировано «${mention.trim()}»`);
            }
            catch {
                this.showNotice(`Напишите ${mention.trim()} в чате.`);
            }
        },
    },
};
