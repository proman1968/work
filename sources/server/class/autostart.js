/**
 * Методы управления автозапуском ОС (`$server`): статус (READ) и регистрация (BOSS).
 * Тонкая обёртка над `scripts/autostart.mjs` (тот же механизм, что CLI `run.mjs --autostart=…`):
 * Windows — задача Планировщика (ONLOGON/ONSTART/WinSW service) или HKCU Run без админа,
 * Linux — systemd user/system или cron, macOS — launchd LaunchAgent или cron.
 */
import { $class } from '../class.js';

export const serverAutostartMethods = {
    /**
     * Статус автозапуска ОС для текущего workRoot (BOSS: синхронные запросы к ОС — schtasks/reg/crontab).
     * Для обычного чтения статус без OS-запросов даёт READ-метод supervisor_status.
     */
    async autostart_status(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Доступ запрещён');
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');
        const { runAutostartCommand } = await import('../../../scripts/autostart.mjs');
        const result = await runAutostartCommand('status', { workRoot: process.cwd() });
        return { ok: true, platform: process.platform, result };
    },

    /**
     * Зарегистрировать/снять автозапуск ОС (BOSS, с подтверждением).
     * `type`: onlogon | onstart | service | run | systemd-user | systemd-system | launchd | cron | none.
     */
    async autostart_install(params = {}) {
        const uid = $class.resolveUid(params);
        if (!uid)
            throw new Error('Доступ запрещён');
        const roles = await this.roles(params).catch(() => []);
        if (!roles.includes('BOSS'))
            throw new Error('Доступ запрещён');
        const type = params.type ? String(params.type) : undefined;
        const { runAutostartCommand } = await import('../../../scripts/autostart.mjs');
        const result = await runAutostartCommand('install', { workRoot: process.cwd(), type });
        return { ok: true, platform: process.platform, type: type || null, result };
    },
};
