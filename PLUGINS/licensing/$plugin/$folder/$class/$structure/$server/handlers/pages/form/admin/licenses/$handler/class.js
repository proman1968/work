/**
 * Подраздел «Лицензии и заказы» админки хаба поддержки (плагин licensing, `$server`).
 * Сводка счётчиков, реестр лицензий/серверов с поиском, ручной выпуск лицензии без заказа,
 * активация/деактивация базы, выдача доп. подписок, сброс HWID, переименование сервера,
 * перевыпуск/отзыв токена привязки, отзыв лицензии, сторно оплаченных заказов,
 * подтверждение оплаты счетов юрлиц.
 * Данные и действия — RPC плагина: support_overview, support_issue_license, support_manage_server,
 * support_rotate_token, support_revoke_license, support_revoke_token, support_reverse_order, support_confirm_invoice.
 */
export default {
    label: 'Лицензии и заказы',
    description: 'Реестр лицензий и серверов: ручной выпуск, активация базы, доп. подписки, токены, отзыв, сторно, сброс HWID, оплата счетов',
    icon: 'carbon:certificate',
    order: 10,
    allowSave: false,
    allowExternal: false,
    component: {
        imports: 'oda//icon',
        template: /* html */`
        <style>
            :host { @apply --vertical; @apply --flex; overflow-y: auto; background: var(--content-background); color: var(--content-color); padding: 14px 16px 28px; gap: 14px; box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; font-size: 13px; }
            .kpi-row { @apply --horizontal; flex-wrap: wrap; gap: 8px; flex-shrink: 0; }
            .kpi { @apply --vertical; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--subtle-border); background: var(--subtle-background); min-width: 96px; flex: 1 1 96px; box-sizing: border-box; }
            .kpi-v { font-size: 18px; font-weight: 700; }
            .kpi-l { font-size: 11px; opacity: .72; }
            .bar { @apply --horizontal; flex-wrap: wrap; gap: 8px; align-items: center; flex-shrink: 0; }
            .inp, .sel { padding: 6px 10px; border-radius: 8px; border: 1px solid var(--subtle-border); background: var(--content-background); color: inherit; font: inherit; font-size: 12.5px; box-sizing: border-box; }
            .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--subtle-border); background: var(--subtle-background); color: inherit; border-radius: 8px; padding: 6px 11px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
            .btn.primary { background: var(--accent-color); border-color: var(--accent-color); color: var(--accent-back); }
            .btn.ok { background: var(--success-color); border-color: var(--success-color); color: var(--success-background); }
            .btn.warn { background: var(--warning-color); border-color: var(--warning-color); color: var(--warning-background); }
            .btn:disabled { opacity: .55; cursor: default; }
            .h { @apply --horizontal; font-size: 14.5px; font-weight: 700; align-items: center; gap: 8px; flex-wrap: wrap; }
            .muted { font-size: 12px; opacity: .72; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: var(--success-soft); color: var(--success-color); }
            .notice[error] { background: var(--error-soft); color: var(--error-color); }
            .tag { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--subtle-background); white-space: nowrap; }
            .tag.ok { background: var(--success-soft); color: var(--success-color); }
            .tag.warn { background: var(--warning-soft); color: var(--warning-color); }
            .tag.info { background: var(--info-soft); color: var(--info-color); }
            .lic-grid { @apply --horizontal; flex-wrap: wrap; gap: 12px; align-items: stretch; }
            .lic-card { @apply --vertical; flex: 1 1 320px; max-width: 100%; min-width: 0; border: 1px solid var(--subtle-border); border-radius: 12px; padding: 12px 14px; gap: 8px; background: var(--content-background); box-sizing: border-box; }
            .lic-head { @apply --horizontal; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
            .lic-title { font-size: 14px; font-weight: 700; word-break: break-word; }
            .kv { @apply --vertical; gap: 3px; font-size: 12.5px; }
            .kv-row { @apply --horizontal; flex-wrap: wrap; gap: 2px 10px; align-items: baseline; }
            .kv-k { opacity: .68; flex: 0 0 auto; }
            .kv-v { word-break: break-word; min-width: 0; }
            code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; word-break: break-all; }
            .row { @apply --horizontal; gap: 6px; flex-wrap: wrap; align-items: center; }
            .addon-box { @apply --vertical; padding: 12px 14px; border-radius: 10px; border: 1px solid var(--subtle-border); background: var(--subtle-background); gap: 10px; flex-shrink: 0; }
            .addon-fields { @apply --horizontal; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
            .field { @apply --vertical; gap: 4px; flex: 1 1 140px; min-width: 120px; }
            .order-list { @apply --vertical; border: 1px solid var(--subtle-border); border-radius: 10px; overflow: hidden; }
            .order-row { @apply --horizontal; flex-wrap: wrap; gap: 6px 12px; align-items: center; padding: 10px 12px; border-bottom: 1px solid var(--subtle-border); }
            .order-row:last-child { border-bottom: none; }
            .order-main { @apply --vertical; gap: 2px; flex: 1 1 240px; min-width: 0; }
        </style>

        <div class="kpi-row">
            <div class="kpi"><div class="kpi-v">{{counts.accounts || 0}}</div><div class="kpi-l">Аккаунты</div></div>
            <div class="kpi"><div class="kpi-v">{{counts.servers || 0}}</div><div class="kpi-l">Серверы</div></div>
            <div class="kpi"><div class="kpi-v">{{counts.licenses || 0}}</div><div class="kpi-l">Лицензии</div></div>
            <div class="kpi"><div class="kpi-v">{{counts.orders || 0}}</div><div class="kpi-l">Заказы</div></div>
            <div class="kpi"><div class="kpi-v">{{counts.partners || 0}}</div><div class="kpi-l">Партнёры</div></div>
            <div class="kpi"><div class="kpi-v">{{counts.tickets || 0}}</div><div class="kpi-l">Обращения</div></div>
            <div class="kpi"><div class="kpi-v">{{fmtRub(overview?.giftedTotalRub || 0)}}</div><div class="kpi-l">Подарено ({{overview?.giftedCount || 0}})</div></div>
        </div>

        <div class="bar">
            <input type="search" class="inp" style="flex:1 1 220px" placeholder="Поиск по e-mail, имени сервера, клиенту, HWID…" ::value="query">
            <span class="muted" ~if="overview?.publicOrigin">Хаб: {{overview.publicOrigin}}</span>
        </div>

        <div ~if="error" class="notice" error>{{error}}</div>
        <div ~if="notice" class="notice">{{notice}}</div>

        <div ~if="issuedToken" class="addon-box">
            <div class="h"><oda-icon icon="carbon:password" :size="16"></oda-icon><span>Токен привязки · {{issuedToken.licenseId}}</span></div>
            <div class="muted">Показывается один раз. Передайте владельцу для привязки сервера («Система → Лицензия») или сохраните сами.</div>
            <code style="padding:8px 10px;border:1px solid var(--subtle-border);border-radius:8px;background:var(--content-background)">{{issuedToken.token}}</code>
            <div class="row">
                <button type="button" class="btn" @tap="copyToken()">Копировать</button>
                <button type="button" class="btn" @tap="closeToken()">Закрыть</button>
            </div>
        </div>

        <div ~if="issueForm" class="addon-box">
            <div class="h"><oda-icon icon="carbon:certificate" :size="16"></oda-icon><span>Выпуск лицензии{{issueForm.kind === 'module' ? ' плагина' : (issueForm.licenseId ? ' · ' + issueForm.licenseId : ' · новый сервер')}}</span></div>
            <div class="addon-fields">
                <label class="field"><span class="muted">Вид лицензии</span>
                    <select class="sel" ::value="issueForm.kind">
                        <option value="base">Сервер (база/addon)</option>
                        <option value="module">Плагин Маркетплейса</option>
                    </select>
                </label>
                <label class="field"><span class="muted">E-mail владельца (обязательно)</span>
                    <input type="email" class="inp" ::value="issueForm.ownerEmail" placeholder="client@example.com">
                </label>
                <label class="field" ~if="issueForm.kind !== 'module'"><span class="muted">Название сервера</span>
                    <input type="text" class="inp" ::value="issueForm.serverName" placeholder="Сервер WORK #1">
                </label>
                <label class="field" ~if="issueForm.kind !== 'module'"><span class="muted">ID лицензии (пусто = новая)</span>
                    <input type="text" class="inp" ::value="issueForm.licenseId" placeholder="WORK-PAK-…">
                </label>
                <label class="field" ~if="issueForm.kind !== 'module'"><span class="muted">HWID (опционально)</span>
                    <input type="text" class="inp" ::value="issueForm.hwid" placeholder="PAK-…">
                </label>
                <label class="field" ~if="issueForm.kind === 'module'"><span class="muted">moduleId (из каталога)</span>
                    <input type="text" class="inp" ::value="issueForm.moduleId" placeholder="mod-…">
                </label>
                <label class="field" ~if="issueForm.kind === 'module'"><span class="muted">Привязка</span>
                    <select class="sel" ::value="issueForm.unit">
                        <option value="per_project">По проектам</option>
                        <option value="per_server">По серверу (железо)</option>
                    </select>
                </label>
                <label class="field" ~if="issueForm.kind === 'module'"><span class="muted">Лимит проектов</span>
                    <input type="number" class="inp" min="1" step="1" ::value="issueForm.maxProjects" :disabled="issueForm.unit === 'per_server'">
                </label>
                <label class="field" ~if="issueForm.kind === 'module'"><span class="muted">Срок (лет, 0 = бессрочно)</span>
                    <input type="number" class="inp" min="0" max="5" step="1" ::value="issueForm.years">
                </label>
                <label class="field" ~if="issueForm.kind === 'module' && issueForm.unit === 'per_server'"><span class="muted">Отпечаток сервера (nodeFingerprint)</span>
                    <input type="text" class="inp" ::value="issueForm.nodeFingerprint" placeholder="AAAA-BBBB-…">
                </label>
                <label class="field" ~if="issueForm.kind !== 'module'"><span class="muted">Покупатель (наименование)</span>
                    <input type="text" class="inp" ::value="issueForm.customerName">
                </label>
                <label class="field" ~if="issueForm.kind !== 'module'"><span class="muted">ИНН покупателя</span>
                    <input type="text" class="inp" ::value="issueForm.customerInn">
                </label>
                <label class="field" ~if="issueForm.kind !== 'module'"><span class="muted">Базовые места</span>
                    <input type="number" class="inp" min="1" step="1" ::value="issueForm.baseSeats" :disabled="issueForm.unlimited">
                </label>
                <label class="field" ~if="issueForm.kind !== 'module'"><span class="muted">Поддержка</span>
                    <select class="sel" ::value="issueForm.tier">
                        <option value="start">Start</option>
                        <option value="business">Business</option>
                        <option value="enterprise">Enterprise</option>
                    </select>
                </label>
                <label class="field"><span class="muted">Обоснование подарка (обязательно)</span>
                    <input type="text" class="inp" ::value="issueForm.reason" placeholder="Партнёрская выдача, компенсация…">
                </label>
                <label class="field"><span class="muted">Номинал, ₽ (учёт подарка{{issueForm.kind === 'module' ? ', 0 = из прайса' : ''}})</span>
                    <input type="number" class="inp" min="0" step="1" ::value="issueForm.nominalAmountRub">
                </label>
            </div>
            <div class="row" ~if="issueForm.kind !== 'module'">
                <label class="row" style="gap:6px"><input type="checkbox" ::checked="issueForm.unlimited"> Безлимит мест</label>
                <label class="row" style="gap:6px"><input type="checkbox" ::checked="issueForm.baseActivated"> Активировать базу сразу</label>
            </div>
            <div class="muted">Ручной выпуск BOSS = подарок: фиксируется заказом-подарком (номинал, скидка 100%, причина) и проводкой «подарки → выручка по подаркам» в Биллинге. Для плагинов — запись покупки с нулевой суммой в Маркетплейсе.</div>
            <div class="row">
                <button type="button" class="btn primary" :disabled="busy" @tap="submitIssue()">Выпустить</button>
                <button type="button" class="btn" @tap="closeIssueForm()">Отмена</button>
            </div>
        </div>

        <div ~if="addonForm" class="addon-box">
            <div class="h"><oda-icon icon="carbon:add" :size="16"></oda-icon><span>Доп. подписка · {{addonForm.serverName || addonForm.licenseId}}</span></div>
            <div class="addon-fields">
                <label class="field"><span class="muted">Места (шт.)</span>
                    <input type="number" class="inp" min="1" step="1" ::value="addonForm.seats">
                </label>
                <label class="field"><span class="muted">Тариф поддержки</span>
                    <select class="sel" ::value="addonForm.tier">
                        <option value="start">Start</option>
                        <option value="business">Business</option>
                        <option value="enterprise">Enterprise</option>
                    </select>
                </label>
                <label class="field"><span class="muted">Срок (лет)</span>
                    <select class="sel" ::value="addonForm.years">
                        <option value="1">1 год</option>
                        <option value="2">2 года</option>
                        <option value="3">3 года</option>
                        <option value="4">4 года</option>
                        <option value="5">5 лет</option>
                    </select>
                </label>
            </div>
            <div class="row">
                <button type="button" class="btn primary" :disabled="busy" @tap="submitAddon()">Выдать подписку</button>
                <button type="button" class="btn" @tap="closeAddonForm()">Отмена</button>
            </div>
        </div>

        <div class="h"><oda-icon icon="carbon:bare-metal-server" :size="18"></oda-icon><span>Лицензии и серверы ({{filteredLicenses.length}})</span></div>
        <div ~if="!filteredLicenses.length" class="muted" style="padding:16px;text-align:center">
            {{licenses.length ? 'По запросу ничего не найдено.' : 'Лицензий пока нет.'}}
        </div>
        <div class="lic-grid" ~if="filteredLicenses.length">
            <div class="lic-card" ~for="filteredLicenses">
                <div class="lic-head">
                    <div class="lic-title">{{$for.item.serverName || $for.item.licenseId}}</div>
                    <span class="tag" ~class="$for.item.revoked ? 'warn' : ($for.item.baseActivated ? 'ok' : 'warn')">{{$for.item.revoked ? 'отозвана' : ($for.item.baseActivated ? 'база активна' : 'база не активна')}}</span>
                </div>
                <div class="kv">
                    <div class="kv-row"><span class="kv-k">Лицензия:</span><b class="kv-v">{{$for.item.licenseId}}</b></div>
                    <div class="kv-row"><span class="kv-k">Клиент:</span><span class="kv-v">{{$for.item.customer?.name || '—'}}</span></div>
                    <div class="kv-row"><span class="kv-k">E-mail:</span><span class="kv-v">{{$for.item.ownerEmail || $for.item.customer?.email || '—'}}</span></div>
                    <div class="kv-row"><span class="kv-k">HWID:</span><code class="kv-v">{{$for.item.hardware?.hwid || '—'}}</code></div>
                    <div class="kv-row"><span class="kv-k">Места:</span><span class="kv-v">{{$for.item.revoked ? '—' : ($for.item.unlimited ? 'безлимит' : ($for.item.baseSeats ?? 10))}}</span><span class="tag info" ~if="$for.item.issuedManually">выдано вручную</span></div>
                    <div class="kv-row"><span class="kv-k">Выдана:</span><span class="kv-v">{{fmtDate($for.item.issuedAt)}}</span></div>
                </div>
                <div class="row" ~if="$for.item.addonSubscriptions?.length">
                    <span class="tag info">{{addonsLabel($for.item)}}</span>
                </div>
                <div class="row" style="margin-top:auto;padding-top:6px;border-top:1px solid var(--subtle-border)">
                    <button type="button" class="btn" ~class="$for.item.baseActivated ? 'warn' : 'ok'" :disabled="busy || $for.item.revoked" @tap="toggleBase($for.item)">{{$for.item.baseActivated ? 'Деактивировать базу' : 'Активировать базу'}}</button>
                    <button type="button" class="btn" :disabled="busy || $for.item.revoked" @tap="openAddonForm($for.item)">Выдать доп. подписку</button>
                    <button type="button" class="btn" :disabled="busy || $for.item.revoked" @tap="resetHwid($for.item)">Сбросить HWID</button>
                    <button type="button" class="btn" :disabled="busy || $for.item.revoked" @tap="renameServer($for.item)">Переименовать</button>
                    <button type="button" class="btn" :disabled="busy || $for.item.revoked" @tap="rotateToken($for.item)">Перевыпустить токен</button>
                    <button type="button" class="btn" :disabled="busy || $for.item.revoked" @tap="revokeToken($for.item)">Отозвать токен</button>
                    <button type="button" class="btn warn" :disabled="busy || $for.item.revoked" @tap="revokeLicense($for.item)">Отозвать лицензию</button>
                </div>
            </div>
        </div>

        <div class="h"><oda-icon icon="carbon:shopping-cart" :size="18"></oda-icon><span>Заказы ({{orders.length}})</span></div>
        <div ~if="!orders.length" class="muted" style="padding:16px;text-align:center">Заказов пока нет.</div>
        <div class="order-list" ~if="orders.length">
            <div class="order-row" ~for="orders">
                <div class="order-main">
                    <div class="row">
                        <b>{{$for.item.orderId}}</b>
                        <span class="tag" ~class="$for.item.status === 'paid' ? 'ok' : ($for.item.status === 'canceled' ? '' : 'warn')">{{$for.item.kind === 'gift' ? 'Подарок' : orderStatusLabel($for.item.status)}}</span>
                        <span class="tag info" ~if="$for.item.paymentMethod === 'invoice'">счёт</span>
                        <span class="tag info" ~if="$for.item.kind === 'gift'">номинал {{fmtRub($for.item.nominalAmountRub)}}</span>
                    </div>
                    <div class="muted">{{$for.item.customer?.name || $for.item.customer?.email || $for.item.ownerEmail || '—'}} · {{$for.item.title || $for.item.licenseId || 'новый сервер'}} · {{fmtDate($for.item.createdAt)}}</div>
                    <div class="muted" ~if="$for.item.invoiceNumber">Счёт: {{$for.item.invoiceNumber}}</div>
                    <div class="muted" ~if="$for.item.kind === 'gift'">Причина: {{$for.item.reason}}{{ $for.item.ledgerPosted === false && $for.item.nominalAmountRub > 0 ? ' · проводка не выполнена' : '' }}</div>
                </div>
                <b style="white-space:nowrap">{{fmtRub($for.item.kind === 'gift' ? 0 : $for.item.amountRub)}}</b>
                <button type="button" class="btn ok" ~if="isAwaitingInvoice($for.item)" :disabled="busy" @tap="confirmInvoice($for.item)">Подтвердить оплату счёта</button>
                <button type="button" class="btn warn" ~if="$for.item.status === 'paid' && $for.item.kind !== 'gift'" :disabled="busy" @tap="reverseOrder($for.item)">Сторно</button>
            </div>
        </div>
        `,
        pluginSource: { $def: null, set(n) { /* значение кэширует Reactor.set */ } },
        overview: null,
        query: '',
        busy: false,
        error: '',
        notice: '',
        addonForm: null,
        issueForm: null,
        issuedToken: null,
        get headerActions() {
            // Действия формы — только на тайтле (канон §7). Обновление — по событиям, кнопки «Обновить» нет.
            return [{ id: 'issue', icon: 'carbon:add-alt', label: 'Выпустить лицензию', disabled: Boolean(this.busy), onClick: () => this.openIssueForm() }];
        },
        get counts() {
            return this.overview?.counts || {};
        },
        get licenses() {
            return Array.isArray(this.overview?.licenses) ? this.overview.licenses : [];
        },
        get orders() {
            const list = Array.isArray(this.overview?.orders) ? [...this.overview.orders] : [];
            return list.sort((a, b) => (b?.createdAt || 0) - (a?.createdAt || 0));
        },
        get filteredLicenses() {
            const q = String(this.query || '').trim().toLowerCase();
            if (!q) return this.licenses;
            return this.licenses.filter(l => [
                l?.serverName, l?.licenseId, l?.ownerEmail,
                l?.customer?.name, l?.customer?.email, l?.hardware?.hwid,
            ].some(v => String(v || '').toLowerCase().includes(q)));
        },
        attached() {
            this.refresh();
            this._onLicChanged = () => { this.refresh(); };
            window.addEventListener('work:license-changed', this._onLicChanged);
        },
        detached() {
            if (this._onLicChanged)
                window.removeEventListener('work:license-changed', this._onLicChanged);
        },
        fmtDate(ms) {
            if (!ms) return '—';
            try { return new Date(ms).toLocaleDateString('ru-RU'); }
            catch { return '—'; }
        },
        fmtRub(v) {
            return `${Number(v || 0).toLocaleString('ru-RU')} ₽`;
        },
        addonsLabel(lic) {
            return (lic?.addonSubscriptions || [])
                .filter(s => s.status !== 'revoked' && s.status !== 'canceled')
                .map(s => `+${s.seats} мест · ${s.tier} · до ${this.fmtDate(s.expiresAt)}`)
                .join('; ');
        },
        orderStatusLabel(st) {
            return { pending: 'Ожидает оплаты', awaiting_invoice: 'Ожидает оплаты по счёту', paid: 'Оплачен', canceled: 'Отменён', refunded: 'Сторно' }[st] || st || '—';
        },
        isAwaitingInvoice(o) {
            return o?.paymentMethod === 'invoice' && o?.status === 'awaiting_invoice';
        },
        async refresh() {
            const api = this.pluginSource || this.$item;
            if (typeof api?.fetch !== 'function') return;
            try {
                const res = await api.fetch('support_overview');
                this.overview = res || null;
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
        },
        openAddonForm(lic) {
            this.addonForm = { licenseId: lic?.licenseId || '', serverName: lic?.serverName || '', seats: 1, tier: 'business', years: 1 };
        },
        closeAddonForm() {
            this.addonForm = null;
        },
        openIssueForm() {
            this.issueForm = {
                kind: 'base', ownerEmail: '', serverName: '', licenseId: '', hwid: '',
                customerName: '', customerInn: '', baseSeats: 10, tier: 'enterprise',
                unlimited: false, baseActivated: true,
                moduleId: '', unit: 'per_project', maxProjects: 1, years: 1, nodeFingerprint: '',
                reason: '', nominalAmountRub: 0,
            };
        },
        closeIssueForm() {
            this.issueForm = null;
        },
        async submitIssue() {
            const f = this.issueForm;
            if (!f) return;
            const ownerEmail = String(f.ownerEmail || '').trim().toLowerCase();
            if (!ownerEmail || !ownerEmail.includes('@')) {
                this.error = 'Укажите корректный e-mail владельца.';
                return;
            }
            const reason = String(f.reason || '').trim();
            if (!reason) {
                this.error = 'Укажите обоснование подарка — бесплатная выдача учитывается финансово.';
                return;
            }
            const nominalAmountRub = Math.max(0, Math.round(Number(f.nominalAmountRub) || 0));
            if (f.kind !== 'module' && nominalAmountRub <= 0) {
                this.error = 'Укажите номинал подаренной лицензии в рублях.';
                return;
            }
            let payload;
            if (f.kind === 'module') {
                if (!String(f.moduleId || '').trim()) {
                    this.error = 'Укажите moduleId плагина из каталога Маркетплейса.';
                    return;
                }
                payload = {
                    kind: 'module',
                    ownerEmail,
                    moduleId: String(f.moduleId).trim(),
                    unit: f.unit === 'per_server' ? 'per_server' : 'per_project',
                    maxProjects: Math.max(1, Math.round(Number(f.maxProjects) || 1)),
                    years: Math.max(0, Math.min(5, Math.round(Number(f.years) || 0))),
                    nodeFingerprint: String(f.nodeFingerprint || '').trim() || undefined,
                    reason,
                    nominalAmountRub,
                };
            }
            else {
                payload = {
                    ownerEmail,
                    serverName: String(f.serverName || '').trim() || undefined,
                    licenseId: String(f.licenseId || '').trim() || undefined,
                    hwid: String(f.hwid || '').trim() || undefined,
                    customer: { name: String(f.customerName || '').trim(), inn: String(f.customerInn || '').trim(), email: ownerEmail },
                    baseSeats: Math.max(1, Math.round(Number(f.baseSeats) || 10)),
                    unlimited: Boolean(f.unlimited),
                    includedSupportTier: ['start', 'business', 'enterprise'].includes(f.tier) ? f.tier : 'enterprise',
                    baseActivated: Boolean(f.baseActivated),
                    reason,
                    nominalAmountRub,
                };
            }
            this.busy = true;
            this.error = '';
            this.notice = '';
            try {
                const res = await (this.pluginSource || this.$item).fetch('support_issue_license', {}, JSON.stringify(payload));
                const giftInfo = res?.giftOrderId
                    ? ` Подарок учтён: ${res.giftOrderId} на ${this.fmtRub(res.nominalAmountRub)}${res.ledgerPosted ? '' : (res.ledgerError ? ' (без проводки: ' + res.ledgerError + ')' : ' (без проводки)')}.`
                    : '';
                this.notice = (payload.kind === 'module'
                    ? `Лицензия плагина ${payload.moduleId} выпущена вручную.`
                    : `Лицензия ${res?.licenseId || payload.licenseId || '(новая)'} выпущена вручную${payload.baseActivated ? ', база активирована' : ' (база не активирована)'}.`) + giftInfo;
                this.issueForm = null;
                this.busy = false;
                await this.refresh();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.busy = false;
            }
        },
        async renameServer(lic) {
            const name = window.prompt(`Новое название сервера «${lic?.serverName || lic?.licenseId}»:`, lic?.serverName || '');
            if (name === null) return;
            const trimmed = String(name).trim();
            if (!trimmed) {
                this.error = 'Название сервера не может быть пустым.';
                return;
            }
            await this._manage({ licenseId: lic.licenseId, serverName: trimmed }, 'Сервер переименован.');
        },
        async rotateToken(lic) {
            const name = lic?.serverName || lic?.licenseId;
            if (!window.confirm(`Перевыпустить токен привязки сервера «${name}»? Старый токен перестанет работать.`)) return;
            this.busy = true;
            this.error = '';
            this.notice = '';
            try {
                const res = await (this.pluginSource || this.$item).fetch('support_rotate_token', {}, JSON.stringify({ licenseId: lic.licenseId }));
                this.issuedToken = { token: res?.token || '', licenseId: lic.licenseId };
                this.notice = 'Токен перевыпущен. Старый токен больше не работает.';
                this.busy = false;
                await this.refresh();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.busy = false;
            }
        },
        async copyToken() {
            try {
                await navigator.clipboard.writeText(this.issuedToken?.token || '');
                this.notice = 'Токен скопирован в буфер обмена.';
            }
            catch {
                this.error = 'Не удалось скопировать автоматически — выделите токен вручную.';
            }
        },
        closeToken() {
            this.issuedToken = null;
        },
        async revokeToken(lic) {
            const name = lic?.serverName || lic?.licenseId;
            if (!window.confirm(`Отозвать токен привязки сервера «${name}»? Синхронизация по старому токену прекратится; лицензия останется действующей.`)) return;
            await this._call('support_revoke_token', { licenseId: lic.licenseId }, 'Токен отозван.');
        },
        async revokeLicense(lic) {
            const name = lic?.serverName || lic?.licenseId;
            if (!window.confirm(`Отозвать лицензию «${name}»? База деактивируется, выдача файлов прекратится. Токен сохранится: при следующей синхронизации сервер получит отзыв и перейдёт в режим «Солопренер». Отзыв подписывается в сертификате.`)) return;
            await this._call('support_revoke_license', { licenseId: lic.licenseId }, 'Лицензия отозвана.');
        },
        async reverseOrder(order) {
            if (!window.confirm(`Сторно оплаченного заказа ${order?.orderId} (${this.fmtRub(order?.amountRub)})? Активация базы и подписки заказа будут отозваны. Денежный возврат выполните через кабинет ЮKassa.`)) return;
            await this._call('support_reverse_order', { orderId: order.orderId }, 'Заказ сторнирован. Не забудьте вернуть деньги через кабинет ЮKassa.');
        },
        async toggleBase(lic) {
            const activate = !lic?.baseActivated;
            const name = lic?.serverName || lic?.licenseId;
            const question = activate
                ? `Активировать базовую лицензию сервера «${name}»?`
                : `Деактивировать базовую лицензию сервера «${name}»? Доступ к базовым местам будет приостановлен.`;
            if (!window.confirm(question)) return;
            await this._manage({ licenseId: lic.licenseId, baseActivated: activate }, activate ? 'База активирована.' : 'База деактивирована.');
        },
        async submitAddon() {
            const f = this.addonForm;
            if (!f?.licenseId) return;
            const seats = Math.max(0, Math.round(Number(f.seats) || 0));
            const years = Math.min(5, Math.max(1, Math.round(Number(f.years) || 1)));
            if (seats < 1) {
                this.error = 'Укажите количество мест (от 1).';
                return;
            }
            const tier = ['start', 'business', 'enterprise'].includes(f.tier) ? f.tier : 'business';
            await this._manage(
                { licenseId: f.licenseId, addonSeats: seats, addonTier: tier, addonYears: years },
                `Доп. подписка выдана: ${seats} мест, тариф ${tier}, срок ${years} г.`,
            );
            this.addonForm = null;
        },
        async resetHwid(lic) {
            const name = lic?.serverName || lic?.licenseId;
            if (!window.confirm(`Сбросить HWID сервера «${name}»? Привязка к текущему оборудованию будет снята.`)) return;
            await this._manage({ licenseId: lic.licenseId, resetHwid: true }, 'HWID сброшен, привязка к оборудованию снята.');
        },
        async confirmInvoice(order) {
            const num = order?.invoiceNumber || order?.orderId;
            if (!window.confirm(`Подтвердить оплату счёта ${num} (${this.fmtRub(order?.amountRub)}) по заказу ${order?.orderId}? Лицензия будет выпущена или продлена автоматически.`)) return;
            this.busy = true;
            this.error = '';
            this.notice = '';
            try {
                await (this.pluginSource || this.$item).fetch('support_confirm_invoice', {}, JSON.stringify({ orderId: order.orderId }));
                this.notice = `Оплата счёта ${num} подтверждена.`;
                this.busy = false;
                await this.refresh();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.busy = false;
            }
        },
        async _manage(payload, okText) {
            await this._call('support_manage_server', payload, okText);
        },
        async _call(method, payload, okText) {
            this.busy = true;
            this.error = '';
            this.notice = '';
            try {
                await (this.pluginSource || this.$item).fetch(method, {}, JSON.stringify(payload));
                this.notice = okText;
                // Разблокируем UI до обновления списка: перерисовка реестра не должна
                // застывать в состоянии busy=true (гонка привязок disabled внутри ~for).
                this.busy = false;
                await this.refresh();
            }
            catch (err) {
                this.error = String(err?.message || err);
            }
            finally {
                this.busy = false;
            }
        },
    },
};
