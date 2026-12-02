export default {
    icon: 'fontawesome:r-folder-open',
    label: 'Файлы',
    order: 10,
    default: true,
    component: {
        imports: '~/lib//tree.js',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    overflow: hidden;
                    @apply --content;
                    min-height: 0;
                }
                .folder-bar {
                    @apply --horizontal;
                    align-items: center;
                    justify-content: flex-end;
                    gap: 10px;
                    padding: 6px 12px;
                    border-bottom: 1px solid var(--subtle-border, var(--border-color));
                    background: var(--subtle-background, var(--content-background));
                    flex-shrink: 0;
                }
                .sys-toggle {
                    @apply --horizontal;
                    align-items: center;
                    gap: 6px;
                    font-size: 12.5px;
                    color: var(--content-color);
                    cursor: pointer;
                    user-select: none;
                }
                .sys-toggle input {
                    margin: 0;
                    cursor: pointer;
                    accent-color: var(--accent-color);
                }
            </style>
            <div ~if="isBoss" class="folder-bar">
                <label class="sys-toggle">
                    <input type="checkbox" :checked="showSystem" @change="onShowSystemChange($event)">
                    <span>Показать системные</span>
                </label>
            </div>
            <item-tree flex
                :$item="storage"
                :hide-system="!effectiveShowSystem"
                :auto-run="false"
                show-size
                allow-search
                allow-focus
                show-tools
                menu-mode="both"
                items-selector="entries"
                hide-tops="1"
                hide-roots="1"
                :execute="openEntry">
            </item-tree>
        `,
        showSystem: false,
        _isBoss: false,
        $item: {
            $def: null,
            set(n) {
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
        onShowSystemChange(e) {
            this.showSystem = Boolean(e?.target?.checked);
        },
        get storage() {
            return this.$item?.storage_folder;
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
