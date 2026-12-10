/**
 * Вкладка «Система → Действия» (`form/system/actions`):
 * динамически собирает системные методы узла с флагом `isAction: true`
 * (без хардкода списка действий) и скрывается сама, если действий нет.
 */
function collectActionHandlers(items, out = []) {
    for (const it of Array.isArray(items) ? items : []) {
        if (!it)
            continue;
        if (it.type === '$handler') {
            if (it.enabled !== false && it.usable !== false && it.allowUse !== false && (it.isAction || it.DATA?.isAction))
                out.push(it);
        }
        else if (Array.isArray(it.items)) {
            collectActionHandlers(it.items, out);
        }
    }
    return out;
}

export default {
    label: 'Действия',
    description: 'Системные действия и операции обслуживания над текущим узлом',
    icon: 'icons:build',
    order: 25,
    roles: ['BOSS', 'USER'],
    async allowUse($context, params) {
        if (!$context || typeof $context.handlers !== 'function')
            return false;
        const res = await $context.handlers({
            session: params?.session,
            role: params?.role,
            path: '/methods',
        }).catch(() => null);
        return collectActionHandlers(res?.items).length > 0;
    },
    component: {
        imports: 'oda//icon, oda//button',
        template: /* html */`
            <style>
                :host {
                    @apply --vertical;
                    @apply --flex;
                    padding: 14px 18px;
                    gap: 12px;
                    overflow-y: auto;
                    background: var(--content-background);
                    color: var(--content-color);
                    font-size: 13px;
                    box-sizing: border-box;
                }
                .list {
                    @apply --vertical;
                    gap: 8px;
                }
                .action-card {
                    @apply --horizontal;
                    align-items: center;
                    gap: 12px;
                    padding: 12px 14px;
                    border-radius: 10px;
                    border: 1px solid var(--subtle-border);
                    background: var(--content-background);
                    cursor: pointer;
                    transition: border-color 0.14s ease, background 0.14s ease;
                }
                .action-card:hover {
                    border-color: var(--accent-color, #2563eb);
                    background: color-mix(in srgb, var(--accent-color, #2563eb) 5%, var(--content-background));
                }
                .action-icon {
                    width: 36px;
                    height: 36px;
                    border-radius: 8px;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    background: var(--subtle-background);
                    color: var(--accent-color, #2563eb);
                    flex: none;
                }
                .action-body {
                    @apply --vertical;
                    @apply --flex;
                    min-width: 0;
                    gap: 2px;
                }
                .action-title {
                    font-size: 13.5px;
                    font-weight: 600;
                }
                .action-desc {
                    font-size: 12px;
                    color: var(--muted-color);
                }
                .run-btn {
                    padding: 6px 12px;
                    border-radius: 7px;
                    border: 1px solid var(--subtle-border);
                    background: var(--subtle-background);
                    color: var(--content-color);
                    font-size: 12.5px;
                    font-weight: 500;
                    cursor: pointer;
                    flex: none;
                }
                .action-card:hover .run-btn {
                    border-color: var(--accent-color, #2563eb);
                    color: var(--accent-color, #2563eb);
                }
                .notice.err {
                    padding: 8px 12px;
                    border-radius: 8px;
                    font-size: 12.5px;
                    background: rgba(239, 68, 68, 0.12);
                    color: light-dark(#b91c1c, #f87171);
                }
                .empty {
                    padding: 20px;
                    text-align: center;
                    color: var(--muted-color);
                    font-size: 12.5px;
                }
            </style>

            <div class="notice err" ~if="error">{{error}}</div>
            <div class="empty" ~if="loading">Загрузка доступных действий…</div>
            <div class="empty" ~if="!loading && !actions.length">Нет доступных действий для этого узла.</div>
            <div class="list" ~if="!loading && actions.length">
                <div class="action-card" ~for="actions" @tap="runAction($for.item)">
                    <span class="action-icon">
                        <oda-icon :icon="$for.item.icon || 'icons:build'" icon-size="20"></oda-icon>
                    </span>
                    <div class="action-body">
                        <div class="action-title">{{$for.item.label || $for.item.id}}</div>
                        <div class="action-desc" ~if="$for.item.description">{{$for.item.description}}</div>
                    </div>
                    <button type="button" class="run-btn" @tap.stop="runAction($for.item)">Выполнить</button>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n, o) {
                if (o && this._onChanged)
                    o.unlisten?.('changed', this._onChanged);
                if (n) {
                    this._onChanged ??= () => this.debounce?.('actions-reload', () => this.reload(), 200) ?? this.reload();
                    n.listen?.('changed', this._onChanged);
                    this.reload();
                }
            },
        },
        loading: false,
        error: '',
        actions: [],
        async attached() {
            if (this.$item)
                await this.reload();
        },
        detached() {
            if (this.$item && this._onChanged)
                this.$item.unlisten?.('changed', this._onChanged);
        },
        async reload() {
            if (!this.$item)
                return;
            this.loading = true;
            this.error = '';
            try {
                const res = await this.$item.fetch('handlers', { path: '/methods' }).catch(() => null);
                const list = collectActionHandlers(res?.items);
                list.sort((a, b) => {
                    const oa = a.DATA?.order ?? (typeof a.order === 'number' ? a.order : 99);
                    const ob = b.DATA?.order ?? (typeof b.order === 'number' ? b.order : 99);
                    if (oa !== ob)
                        return oa - ob;
                    return String(a.DATA?.label || a.label || a.id || '').localeCompare(
                        String(b.DATA?.label || b.label || b.id || ''),
                        'ru'
                    );
                });
                this.actions = list.map(it => ({
                    id: it.id,
                    label: it.DATA?.label || it.label || it.id,
                    description: it.DATA?.description || it.description || '',
                    icon: it.DATA?.icon || it.icon || 'icons:build',
                    handler: it,
                }));
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.loading = false;
            }
        },
        async runAction(entry) {
            const h = entry?.handler;
            if (!h || typeof h.execute !== 'function')
                return;
            this.error = '';
            try {
                h.$context = this.$item;
                await h.execute();
            }
            catch (err) {
                if (!(err instanceof WORK?.CancelError))
                    this.error = String(err?.message || err);
            }
        },
    },
};
