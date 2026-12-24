/**
 * Вкладка «Мои туннели» личного кабинета пользователя `$user` (плагин `tunnel_hub`).
 * Вызывает методы собственного узла `$user` (`my_tunnels_*`), которые на сервере
 * делегируют в `this.getPlugin('tunnel_hub')`, обеспечивая работу в браузере
 * обычного пользователя (`DEV_MODE = false`) без прямого чтения `/USERS/tunnel_hub`.
 */
export default {
    label: 'Мои туннели',
    description: 'Публичные HTTPS-поддомены ваших серверов WORK через внешний шлюз туннелей',
    icon: 'carbon:cloud-satellite-link',
    order: 25,
    async allowUse($context, params) {
        if (!$context?.id || $context?.DATA?.usersContainer)
            return false;
        const uid = $context?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
        return Boolean(uid && $context.id === uid);
    },
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .card { border: 1px solid var(--subtle-border, var(--border-color, #e2e8f0)); border-radius: 12px; background: var(--subtle-background, #f8fafc); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; text-decoration: none; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            .btn:disabled { opacity: 0.55; cursor: default; }
            .inp { padding: 6px 9px; border-radius: 7px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; background: rgba(15, 118, 110, 0.12); color: #0f766e; }
            .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; justify-content: space-between; }
            .t-box { border: 1px solid var(--border-color, #e2e8f0); border-radius: 10px; padding: 12px; background: var(--content-background, #fff); display: flex; flex-direction: column; gap: 8px; }
        </style>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div class="card">
            <div class="h"><oda-icon icon="carbon:cloud-satellite-link" :size="18"></oda-icon><span>Мои туннели ({{tunnels.length}})</span></div>
            <div ~if="tunnelBaseDomain" class="muted">Зона внешнего доступа: <b>*.{{tunnelBaseDomain}}</b></div>
            <div ~if="!tunnels.length" class="muted">Активных туннелей пока нет. Установите плагин «Публичный доступ (Туннель)» из Маркетплейса на своём сервере и нажмите «Запустить туннель».</div>

            <div class="t-box" ~for="tunnels">
                <div class="row">
                    <div>
                        <b>{{$for.item.publicUrl || $for.item.slug}}</b>
                        <div class="muted">Сервер: {{$for.item.serverId}} <span ~if="$for.item.lastSeenText">· сессия {{$for.item.lastSeenText}}</span></div>
                    </div>
                    <div style="display:flex;gap:8px;align-items:center;">
                        <span class="pill">{{$for.item.status}}</span>
                        <a ~if="$for.item.publicUrl" class="btn" primary :href="$for.item.publicUrl" target="_blank" rel="noopener">Открыть ↗</a>
                    </div>
                </div>
                <div ~if="$for.item.quarantineText" class="muted">В карантине за вашим аккаунтом до {{$for.item.quarantineText}} (продлите подписку плагина для возобновления).</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                    <input class="inp" type="text" ::value="$for.item.nextSlug" placeholder="Новый поддомен (slug)" style="width:200px;" />
                    <button type="button" class="btn" :disabled="busy" @tap="renameSlug($for.item)">Сменить поддомен</button>
                    <button type="button" class="btn" :disabled="busy" @tap="releaseSlug($for.item)">Освободить</button>
                </div>
            </div>
        </div>
        `,
        $item: { $def: null, set() {} },
        pluginSource: { $def: null, set() {} },
        loading: false,
        busy: false,
        loaded: false,
        tunnelBaseDomain: '',
        tunnels: [],
        noticeText: '',
        noticeError: false,
        get headerActions() {
            return [{ id: 'refresh', icon: 'icons:refresh', label: 'Обновить', disabled: Boolean(this.loading || this.busy), onClick: () => this.load() }];
        },
        async attached() {
            if (!this.loaded)
                await this.load();
        },
        api() {
            return this.$item || this.pluginSource;
        },
        setNotice(text, err = false) {
            this.noticeText = text;
            this.noticeError = Boolean(err);
        },
        async load() {
            const api = this.api();
            if (!api?.fetch) return;
            this.loading = true;
            try {
                const res = await api.fetch('my_tunnels_list');
                this.tunnelBaseDomain = res?.tunnelBaseDomain || '';
                const fmt = ts => ts ? new Date(Number(ts)).toLocaleString('ru-RU') : '';
                this.tunnels = (res?.tunnels || []).map(t => ({
                    ...t,
                    nextSlug: t.slug,
                    lastSeenText: fmt(t.lastSeenAt),
                    quarantineText: fmt(t.quarantineUntil),
                }));
                this.loaded = true;
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.loading = false; }
        },
        async renameSlug(item) {
            const api = this.api();
            if (!api?.fetch || this.busy) return;
            this.busy = true;
            try {
                const res = await api.fetch('my_tunnels_rename', {}, JSON.stringify({
                    serverId: item.serverId,
                    newSlug: item.nextSlug,
                }));
                this.setNotice(`Поддомен обновлён: ${res?.tunnel?.publicUrl || res?.tunnel?.slug}`);
                await this.load();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
        async releaseSlug(item) {
            const api = this.api();
            if (!api?.fetch || this.busy) return;
            this.busy = true;
            try {
                await api.fetch('my_tunnels_release', {}, JSON.stringify({ slug: item.slug }));
                this.setNotice(`Поддомен «${item.slug}» освобождён.`);
                await this.load();
            }
            catch (e) { this.setNotice(String(e?.message || e), true); }
            finally { this.busy = false; }
        },
    },
};
