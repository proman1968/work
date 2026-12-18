/**
 * Действие «Миграция WORK HUB» внутри проекта WORK HUB (Система → Действия проекта).
 * Диалог: локальная папка данных license-server или API работающего сервера поддержки,
 * проверка dry-run, затем автоматический переезд и показ отчёта.
 */
function formatCounts(counts = {}) {
    return [
        `клиенты: ${counts.accounts || 0}`,
        `серверы: ${counts.servers || 0}`,
        `лицензии: ${counts.licenses || 0}`,
        `заказы: ${counts.orders || 0}`,
        `партнёры: ${counts.partners || 0}`,
        `обращения: ${counts.tickets || 0}`,
    ].join(', ');
}

function formatReport(report, title) {
    const wdb = report?.workDb?.summary || {};
    const migration = report?.migrated || {};
    const lines = [
        title,
        `Источник: ${report?.sourceDir || '—'}${report?.sourceMode === 'remote' ? ' [API]' : ''}`,
        `Данные: ${formatCounts(report?.counts || {})}`,
        `Перенесено: store=${migration.store ? 'да' : 'нет'}, ключ=${migration.authorityKey ? 'да' : 'нет'}, почта=${migration.mail ? 'да' : 'нет'}, ключ проверен=${report?.authorityKeyVerified ? 'да' : 'нет'}`,
        `work.db: ${Object.entries(wdb).map(([k, v]) => `${k}: +${v.created || v.planned || 0}`).join(', ') || '—'}`,
        `Маршруты: ${report?.routes?.count || 0} (primaryHost: ${report?.routes?.primaryHost || ''}), self-test: ${report?.selfTest?.ok ? 'OK' : 'требует проверки'}`,
    ];
    if (report?.selfTest && !report.selfTest.ok && report.selfTest.missing?.length)
        lines.push(`Нет обработчиков: ${report.selfTest.missing.join(', ')}`);
    if (report?.skipped?.length)
        lines.push(`Пропущено: ${report.skipped.join('; ')}`);
    if (report?.warnings?.length)
        lines.push(`Предупреждения: ${report.warnings.join('; ')}`);
    if (report?.backupDir)
        lines.push(`Резервная копия: ${report.backupDir}`);
    return lines.join('\n');
}

export default {
    icon: 'icons:build',
    label: 'Миграция WORK HUB',
    description: 'Перенести лицензионный сервер, биллинг и маркетплейс в проект WORK HUB и включить маршруты license.odant.org / work.odant.org',
    category: 'Обслуживание',
    roles: ['BOSS'],
    order: 25,
    allowUse($context) {
        return Boolean($context && $context.DATA && $context.DATA.workHub === true);
    },
    async execute() {
        const fullPath = String(this.path || '');
        const cut = fullPath.indexOf('/~/');
        const nodePath = cut > 0 ? fullPath.slice(0, cut) : String(this.$context?.path || '');
        if (!nodePath)
            throw new Error('Не удалось определить путь проекта WORK HUB');
        let dlg = null;
        try {
            dlg = ODA.createElement('work-hub-migrate-dialog', { remoteUrl: 'https://work.odant.org' });
            const res = await WORK.showDialog(dlg, {
                $item: this,
                TITLE: { label: 'Миграция WORK HUB' },
                OK: { label: 'Проверить (dry-run)', icon: 'icons:check', result: 'ok', infoInvert: true },
            });
            if (res !== 'ok')
                return;
            const payload = {
                sourceDir: String(dlg.sourceDir || '').trim(),
                remoteUrl: String(dlg.remoteUrl || '').trim(),
                adminLogin: String(dlg.adminLogin || '').trim(),
                adminPassword: String(dlg.adminPassword || ''),
                overwrite: Boolean(dlg.overwrite),
            };
            const dry = await WORK.fetch(nodePath, 'work_hub_migrate', {}, { ...payload, dryRun: true });
            const dryText = formatReport(dry, 'Проверка (dry-run) завершена. Выполнить переезд?');
            const proceed = typeof WORK?.showConfirm === 'function'
                ? await WORK.showConfirm(dryText, { TITLE: { label: 'Миграция WORK HUB — подтверждение' } })
                : true;
            if (!proceed)
                return dry;
            const report = await WORK.fetch(nodePath, 'work_hub_migrate', {}, { ...payload, dryRun: false });
            const finalText = formatReport(report, 'Миграция WORK HUB завершена.');
            if (typeof WORK?.showConfirm === 'function')
                await WORK.showConfirm(finalText, { TITLE: { label: 'Миграция WORK HUB завершена' } });
            else
                ODA.showMessage?.(finalText);
            return report;
        }
        catch (e) {
            ODA.showError?.(e?.message || e);
        }
    },
};

ODA({
    is: 'work-hub-migrate-dialog',
    imports: '/oda//icon.js',
    template: /*html*/`
        <style>
            :host {
                @apply --vertical;
                gap: 10px;
                padding: 12px 16px;
                min-width: 460px;
                max-width: 600px;
            }
            .note {
                padding: 8px 10px;
                border-radius: 8px;
                background: var(--subtle-background);
                border: 1px solid var(--border-color);
                font-size: 12.5px;
                line-height: 1.35;
            }
            .section {
                @apply --vertical;
                gap: 6px;
                padding: 8px 10px;
                border: 1px solid var(--border-color);
                border-radius: 8px;
            }
            .sec-title {
                font-size: 12px;
                font-weight: 700;
                opacity: 0.78;
                text-transform: uppercase;
            }
            label.row {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                font-size: 13px;
                cursor: pointer;
                user-select: none;
            }
            .field-label {
                font-size: 12.5px;
                opacity: 0.85;
            }
            .path-input {
                width: 100%;
                box-sizing: border-box;
                padding: 6px 8px;
                border-radius: 6px;
                border: 1px solid var(--border-color);
                background: var(--content-background);
                color: var(--content-color);
                font-family: monospace;
                font-size: 12.5px;
            }
        </style>
        <div class="note">
            Автоматически переносит данные и ключ подписи лицензионного сервера в хранилище плагина licensing,
            наполняет work.db проекта WORK HUB и включает маршруты license.odant.org / work.odant.org.
            Сначала выполняется безопасная проверка (dry-run), затем подтверждение переезда.
        </div>

        <div class="section">
            <div class="sec-title">1. Локальная папка данных license-server (приоритетно)</div>
            <div class="field-label">Оставьте пусто для автопоиска (license-server/data, ~/.odant-work-license/data, кэш npx и др.)</div>
            <input class="path-input" :value="sourceDir" @input="sourceDir = $event.target.value" placeholder="Например: /root/.odant-work-license/data">
            <label class="row">
                <input type="checkbox" :checked="overwrite" @change="overwrite = $event.target.checked">
                <span>Перезаписать store.json и ключи в целевом хранилище, если они уже есть</span>
            </label>
        </div>

        <div class="section">
            <div class="sec-title">2. Или API работающего сервера поддержки</div>
            <div class="field-label">Используется, если локальная папка не найдена. Нужны логин и пароль администратора /admin.</div>
            <input class="path-input" :value="remoteUrl" @input="remoteUrl = $event.target.value" placeholder="https://work.odant.org">
            <div class="field-label">Логин администратора /admin</div>
            <input class="path-input" :value="adminLogin" @input="adminLogin = $event.target.value" placeholder="admin">
            <div class="field-label">Пароль или ключ администратора /admin</div>
            <input class="path-input" type="password" :value="adminPassword" @input="adminPassword = $event.target.value">
        </div>
    `,
    sourceDir: '',
    remoteUrl: 'https://work.odant.org',
    adminLogin: '',
    adminPassword: '',
    overwrite: false,
});
