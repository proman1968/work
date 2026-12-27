/**
 * Экран «Мои публикации» плагина «Продавец»: плагины автора, версии, статусы и отчёты модерации.
 */
export default {
    label: 'Мои публикации',
    description: 'Плагины автора в Маркетплейсе WORK: версии, статусы модерации и отчёты',
    icon: 'carbon:currency',
    order: 10,
    roles: ['BOSS'],
    async allowUse($context) {
        return $context?.DATA?.sellerPlugin === true;
    },
    component: {
        imports: 'oda//icon, oda//button',
        template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: auto;
                background: var(--content-background);
                color: var(--content-color);
                padding: 16px 20px 28px;
                gap: 14px;
                box-sizing: border-box;
            }
            .bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
            .title { font-size: 15px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
            .muted { font-size: 12.5px; opacity: .72; line-height: 1.45; }
            .notice { padding: 10px 13px; border-radius: 9px; font-size: 12.5px; background: var(--success-soft); color: var(--success-color); }
            .notice[error] { background: var(--error-soft); color: var(--error-color); }
            .notice[info] { background: var(--info-soft); color: var(--info-color); }
            .card {
                border: 1px solid var(--border-color);
                border-radius: 12px;
                background: var(--header-background);
                padding: 14px 16px;
                display: flex; flex-direction: column; gap: 8px;
            }
            .card-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
            .card-title { font-size: 14px; font-weight: 700; }
            .badge { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: color-mix(in oklch, var(--muted-color) 12%, transparent); }
            .badge[active] { background: var(--success-soft); color: var(--success-color); }
            .badge[pending] { background: var(--warning-soft); color: var(--warning-color); }
            .badge[rejected] { background: var(--error-soft); color: var(--error-color); }
            .btn {
                display: inline-flex; align-items: center; gap: 5px; padding: 6px 12px; border-radius: 8px;
                border: 1px solid var(--border-color); background: var(--content-background);
                color: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer;
            }
            .btn:disabled { opacity: .55; cursor: default; }
            .ver-row { border-top: 1px solid var(--border-color); padding-top: 6px; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
            .ver-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
            .report { font-size: 11.5px; opacity: .78; white-space: pre-wrap; }
        </style>

        <div class="bar">
            <div class="title">
                <oda-icon icon="carbon:sell" :size="18"></oda-icon>
                <span>Мои публикации</span>
            </div>
            <button class="btn" :disabled="loading" @tap="load()">
                <oda-icon icon="icons:refresh" :size="16"></oda-icon>
                <span>Обновить</span>
            </button>
            <span class="muted" ~if="accountId">Аккаунт: {{accountId}}</span>
        </div>
        <div ~if="errorText" class="notice" error>{{errorText}}</div>
        <div ~if="offlineText" class="notice" info>{{offlineText}}</div>
        <div ~if="loading" class="muted">Загрузка публикаций…</div>
        <div ~if="!loading && !errorText && !items.length" class="muted">
            Публикаций пока нет. Откройте нужный плагин → «Система → Действия» → «Публиковать».
        </div>
        <div class="card" ~for="items">
            <div class="card-head">
                <oda-icon :icon="$for.item.icon || 'odant:module'" :size="22" :fill="$for.item.color || '#7c3aed'"></oda-icon>
                <div>
                    <div class="card-title">{{$for.item.label}}</div>
                    <div class="muted">{{$for.item.moduleId}} · текущая v{{$for.item.version}} · {{$for.item.price}} ₽</div>
                </div>
                <span class="badge" :active="$for.item.status === 'active'" :pending="$for.item.status === 'pending'" :rejected="$for.item.status === 'rejected'">{{statusLabel($for.item.status)}}</span>
            </div>
            <div class="muted" ~if="$for.item.summary">{{$for.item.summary}}</div>
            <div class="ver-row" ~for="$for.item.versions || []">
                <div class="ver-head">
                    <b>v{{$for.item.version}}</b>
                    <span class="badge" :active="$for.item.status === 'active'" :pending="$for.item.status === 'pending'" :rejected="$for.item.status === 'rejected'">{{statusLabel($for.item.status)}}</span>
                    <span class="muted">{{$for.item.createdAt ? new Date($for.item.createdAt).toLocaleString('ru-RU') : ''}}</span>
                </div>
                <div class="report" ~if="$for.item.moderationNote">Примечание: {{$for.item.moderationNote}}</div>
                <div class="report" ~if="reportText($for.item)">{{reportText($for.item)}}</div>
            </div>
        </div>
        `,
        $item: { $def: null, set(n) { if (n && !this.loaded) this.load(n); } },
        loading: false,
        loaded: false,
        accountId: '',
        items: [],
        errorText: '',
        offlineText: '',
        statusLabel(status) {
            if (status === 'active') return 'Опубликовано';
            if (status === 'rejected') return 'Отклонено';
            if (status === 'pending') return 'На модерации';
            if (status === 'hidden') return 'Скрыто';
            return status || '—';
        },
        reportText(v) {
            const report = v?.report;
            if (!report || typeof report !== 'object') return '';
            const parts = [];
            if (report.decision) parts.push(`Вердикт: ${report.decision}`);
            if (Array.isArray(report.reasons) && report.reasons.length) parts.push(report.reasons.join('; '));
            if (report.checks?.serverCode) parts.push('Есть серверный код — проверен AST-анализом');
            if (report.auto) parts.push('Авто-одобрено');
            return parts.join(' · ');
        },
        async attached() {
            if (this.$item && !this.loaded)
                await this.load(this.$item);
        },
        async load(item) {
            const target = item || this.$item;
            if (!target?.fetch)
                return;
            this.loading = true;
            this.errorText = '';
            this.offlineText = '';
            try {
                const res = await target.fetch('seller_publications');
                this.accountId = res?.accountId || '';
                this.items = Array.isArray(res?.authored) ? res.authored : [];
                if (res?.offline)
                    this.offlineText = `Маркетплейс недоступен: ${res.error || 'нет связи с хабом'}`;
                this.loaded = true;
            }
            catch (err) {
                this.errorText = String(err?.message || err);
            }
            finally {
                this.loading = false;
            }
        },
    },
};
