/**
 * Клиентская форма «Мои лицензии» роли «Личный кабинет» WORK HUB.
 * Данные текущего пользователя: плагин licensing → client_my_licenses (по сессии WORK).
 */
export default {
    label: 'Мои лицензии',
    description: 'Лицензии и серверы клиента WORK HUB: рабочие места, поддержка и срок действия',
    icon: 'carbon:certificate',
    order: 10,
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow: auto; background: var(--content-background); color: var(--content-color); padding: 16px 20px 28px; gap: 14px; box-sizing: border-box; }
            .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
            .card { border: 1px solid var(--border-color, #e2e8f0); border-radius: 12px; background: var(--header-background, #fff); padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
            .h { font-size: 14.5px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #fff); color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn[primary] { background: #0f766e; border-color: #0f766e; color: #fff; }
            table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
            th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border-color, #f1f5f9); }
            th { font-size: 11.5px; opacity: 0.7; font-weight: 600; }
            .muted { opacity: 0.65; font-size: 12.5px; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: rgba(16, 185, 129, 0.12); color: #047857; }
            .notice[error] { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
            .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; background: rgba(15, 118, 110, 0.12); color: #0f766e; }
        </style>

        <div class="bar">
            <div class="h"><oda-icon icon="carbon:certificate" :size="18"></oda-icon><span>Мои лицензии</span></div>
            <button type="button" class="btn" :disabled="loading" @tap="load"><oda-icon icon="icons:refresh" :size="16"></oda-icon><span>Обновить</span></button>
        </div>

        <div ~if="noticeText" class="notice" :error="noticeError">{{noticeText}}</div>

        <div ~if="profile" class="card">
            <div class="muted">Аккаунт: <b>{{profile.email}}</b> <span ~if="profile.companyName">· {{profile.companyName}}</span> <span ~if="profile.accountId">· {{profile.accountId}}</span></div>
        </div>

        <div ~if="licenses.length" class="card">
            <div class="h"><oda-icon icon="carbon:license" :size="18"></oda-icon><span>Лицензии ({{licenses.length}})</span></div>
            <table>
                <thead><tr><th>Лицензия</th><th>Сервер</th><th>Рабочие места</th><th>Поддержка</th><th>Поддержка до</th></tr></thead>
                <tbody>
                    <tr ~for="licenses">
                        <td><b>{{$for.item.licenseId}}</b><br><span class="muted">{{$for.item.sku}}</span></td>
                        <td>{{$for.item.serverName}}</td>
                        <td><span ~if="$for.item.unlimited" class="pill">Безлимит</span><span ~if="!$for.item.unlimited">{{$for.item.totalSeats}}</span></td>
                        <td>{{$for.item.supportTier || '—'}} <span ~if="$for.item.supportActive" class="pill">активна</span></td>
                        <td>{{$for.item.supportUntilText || '—'}}</td>
                    </tr>
                </tbody>
            </table>
        </div>

        <div ~if="!licenses.length && !loading" class="card">
            <div class="muted">У вашего аккаунта пока нет лицензий. Оформите лицензию или добавьте сервер в разделе «Мои серверы».</div>
        </div>
        `,
        $item: {
            $def: null,
            set(n) { if (n) this.load(n); },
        },
        loading: false,
        profile: null,
        licenses: [],
        noticeText: '',
        noticeError: false,
        async attached() {
            if (this.$item && !this.licenses.length)
                await this.load(this.$item);
        },
        async load(item) {
            const target = item || this.$item;
            if (!target?.fetch) return;
            this.loading = true;
            this.noticeText = '';
            this.noticeError = false;
            try {
                const [profile, res] = await Promise.all([
                    target.fetch('client_profile').catch(() => null),
                    target.fetch('client_my_licenses'),
                ]);
                this.profile = profile;
                this.licenses = (Array.isArray(res?.licenses) ? res.licenses : []).map(l => ({
                    ...l,
                    supportUntilText: l.supportUntil ? new Date(Number(l.supportUntil)).toLocaleDateString('ru-RU') : '',
                }));
            }
            catch (e) {
                this.noticeError = true;
                this.noticeText = String(e?.message || e);
            }
            finally {
                this.loading = false;
            }
        },
    },
};
