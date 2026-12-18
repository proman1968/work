/**
 * Действие «Миграция WORK HUB» внутри проекта WORK HUB (Система → Действия проекта).
 * Диалог не закрывается до получения результата: dry-run показывает отчёт или ошибку,
 * затем кнопка «Переехать» выполняет перенос и выводит итог.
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
        `Настройки плагина licensing: ${(report?.pluginSettings?.fields || []).length ? report.pluginSettings.fields.join(', ') : 'без изменений'}`,
        `Официальный каталог Маркетплейса: ${report?.marketplace?.seededCount !== undefined ? `опубликовано ${report.marketplace.seededCount} товаров` : 'не запускался'}`,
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
    if (report?.proxy?.nginx) {
        lines.push('');
        lines.push('Шаблон nginx (сохраните в /etc/nginx/sites-available/work-hub.conf):');
        lines.push(String(report.proxy.nginx).trim());
    }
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
        await ODA.waitReg?.('work-hub-migrate-dialog');
        const dlg = ODA.createElement('work-hub-migrate-dialog', { nodePath, remoteUrl: 'https://work.odant.org' });
        try {
            await WORK.showDialog(dlg, {
                allowClose: true,
                TITLE: { label: 'Миграция WORK HUB' },
                OK: null,
                CANCEL: null,
            });
        }
        catch (err) {
            if (!(err instanceof WORK.CancelError))
                throw err;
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
                min-width: 480px;
                max-width: 680px;
                max-height: 78vh;
                overflow: auto;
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
            .error {
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid var(--error-color, #dc2626);
                color: var(--error-color, #b91c1c);
                background: color-mix(in srgb, var(--error-color, #dc2626) 8%, transparent);
                font-size: 13px;
                white-space: pre-wrap;
                word-break: break-word;
            }
            .progress {
                font-size: 13px;
                opacity: 0.8;
            }
            .report {
                margin: 0;
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid var(--border-color);
                background: var(--subtle-background);
                font-family: monospace;
                font-size: 12px;
                line-height: 1.4;
                white-space: pre-wrap;
                word-break: break-word;
                max-height: 240px;
                overflow: auto;
            }
            .actions {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                justify-content: flex-end;
            }
            .btn {
                padding: 7px 12px;
                border-radius: 8px;
                border: 1px solid var(--border-color);
                background: var(--content-background);
                color: var(--content-color);
                font: inherit;
                font-size: 13px;
                cursor: pointer;
            }
            .btn.primary {
                border-color: var(--accent-color);
                background: var(--accent-color);
                color: #fff;
            }
            .btn[disabled] {
                opacity: 0.55;
                cursor: default;
            }
        </style>
        <div class="note">
            Автоматически переносит данные и ключ подписи лицензионного сервера в хранилище плагина licensing,
            наполняет work.db проекта WORK HUB и включает маршруты license.odant.org / work.odant.org.
            Сначала выполняется безопасная проверка (dry-run), затем подтверждение переезда.
        </div>

        <div class="section" ~if="!done">
            <div class="sec-title">1. Локальная папка данных license-server (приоритетно)</div>
            <div class="field-label">Оставьте пусто для автопоиска (license-server/data, ~/.odant-work-license/data, кэш npx и др.)</div>
            <input class="path-input" autocomplete="off" autocapitalize="off" spellcheck="false" :value="sourceDir" @input="sourceDir = $event.target.value" placeholder="Например: /root/.odant-work-license/data">
            <label class="row">
                <input type="checkbox" :checked="overwrite" @change="overwrite = $event.target.checked">
                <span>Перезаписать store.json и ключи в целевом хранилище, если они уже есть</span>
            </label>
        </div>

        <div class="section" ~if="!done">
            <div class="sec-title">2. Или API работающего сервера поддержки</div>
            <div class="field-label">Используется, если локальная папка не найдена. Нужны логин и пароль администратора /admin.</div>
            <input class="path-input" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" :value="remoteUrl" @input="remoteUrl = $event.target.value" placeholder="https://work.odant.org">
            <div class="field-label">Логин администратора /admin</div>
            <input class="path-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" :value="adminLogin" @input="adminLogin = $event.target.value" placeholder="admin">
            <div class="field-label">Пароль или ключ администратора /admin</div>
            <input class="path-input" type="password" autocomplete="new-password" :value="adminPassword" @input="adminPassword = $event.target.value">
        </div>

        <div class="error" ~if="error">{{error}}</div>
        <div class="progress" ~if="busy">{{busyText}}</div>
        <pre class="report" ~if="reportText">{{reportText}}</pre>

        <div class="actions">
            <button class="btn primary" :disabled="busy" ~if="!done" @tap="runDryRun()">{{dryReport ? 'Проверить заново (dry-run)' : 'Проверить (dry-run)'}}</button>
            <button class="btn primary" :disabled="busy || !dryReport" ~if="!done" @tap="runMigration()">Переехать</button>
            <button class="btn" :disabled="busy" @tap="closeDialog()">{{done ? 'Готово' : 'Отмена'}}</button>
        </div>
    `,
    nodePath: '',
    sourceDir: '',
    remoteUrl: 'https://work.odant.org',
    adminLogin: '',
    adminPassword: '',
    overwrite: false,
    busy: false,
    busyText: '',
    error: '',
    dryReport: null,
    reportText: '',
    done: false,

    payload() {
        return {
            sourceDir: String(this.sourceDir || '').trim(),
            remoteUrl: String(this.remoteUrl || '').trim(),
            adminLogin: String(this.adminLogin || '').trim(),
            adminPassword: String(this.adminPassword || ''),
            overwrite: Boolean(this.overwrite),
        };
    },
    closeDialog() {
        const pop = this.domParent || this.parentElement || this.parentNode;
        pop?.close?.('ok');
    },
    showError(err) {
        const message = String(err?.message || err || 'Неизвестная ошибка');
        this.error = message;
        try { WORK.notifyError?.(message); } catch { /* ignore */ }
    },
    async runDryRun() {
        if (this.busy)
            return;
        this.busy = true;
        this.busyText = 'Проверка источника данных…';
        this.error = '';
        this.reportText = '';
        this.dryReport = null;
        try {
            const report = await WORK.fetch(this.nodePath, 'work_hub_migrate', {}, { ...this.payload(), dryRun: true });
            if (report?.error)
                throw new Error(report.error);
            this.dryReport = report;
            this.reportText = formatReport(report, 'Проверка (dry-run) завершена. Проверьте данные и нажмите «Переехать».');
        }
        catch (err) {
            this.showError(err);
        }
        finally {
            this.busy = false;
            this.busyText = '';
        }
    },
    async runMigration() {
        if (this.busy || !this.dryReport)
            return;
        this.busy = true;
        this.busyText = 'Выполняется переезд WORK HUB…';
        this.error = '';
        try {
            const report = await WORK.fetch(this.nodePath, 'work_hub_migrate', {}, { ...this.payload(), dryRun: false });
            if (report?.error)
                throw new Error(report.error);
            this.done = true;
            this.reportText = formatReport(report, 'Миграция WORK HUB завершена.');
            if (report?.ok === false)
                this.error = 'Миграция завершена с предупреждениями: проверьте отчёт выше (self-test обработчиков).';
        }
        catch (err) {
            this.showError(err);
        }
        finally {
            this.busy = false;
            this.busyText = '';
        }
    },
});
