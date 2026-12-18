#!/usr/bin/env node
/**
 * Настройка автозапуска ODANT-WORK при перезагрузке ОС:
 *  - Windows: Планировщик заданий (`schtasks`, задача `ODANT-WORK` -> `scripts/watchdog.mjs --boot`,
 *             сначала при старте ОС под SYSTEM; если нет прав администратора — при входе пользователя).
 *  - Linux  : `systemd` (`odant-work.service`, системный юнит для root или пользовательская служба
 *             `systemctl --user` для обычного пользователя). ExecStart — `scripts/watchdog.mjs --boot`:
 *             супервизор живёт внутри службы, поэтому `systemctl --user start|stop|restart` управляет
 *             всем сервером, а перезапуск из UI (exit 75 / restart-request.json) работает без выхода
 *             из cgroup службы; если `systemd` недоступен — `crontab @reboot` через `watchdog.mjs --boot`.
 *
 * Использование:
 *   node scripts/autostart.mjs [install|remove|status] [--root=...]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolveWorkRoot } from './watchdog.mjs';

const WIN_TASK_NAME = 'ODANT-WORK';
const LINUX_UNIT_NAME = 'odant-work.service';
const UPDATE_INTERVAL_ENV = 'WORK_UPDATE_INTERVAL_MINUTES';
const MIN_UPDATE_INTERVAL_MINUTES = 1;
const MAX_UPDATE_INTERVAL_MINUTES = 24 * 60;

/** Нормализовать период проверки обновлений (1…1440 мин) или вернуть null для пустого/некорректного значения. */
export function normalizeUpdateIntervalMinutes(value) {
    if (value === undefined || value === null || value === '')
        return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0)
        return null;
    return Math.min(MAX_UPDATE_INTERVAL_MINUTES, Math.max(MIN_UPDATE_INTERVAL_MINUTES, Math.round(n)));
}

/**
 * Прочитать сохранённый период из текста systemd-юнита (`Environment=...`) или cron-строки.
 */
export function extractAutostartUpdateInterval(text) {
    const src = String(text || '');
    const unitMatch = src.match(new RegExp(`^\\s*Environment=["']?${UPDATE_INTERVAL_ENV}=([^\\s"']+)["']?\\s*$`, 'm'));
    if (unitMatch)
        return normalizeUpdateIntervalMinutes(unitMatch[1]);
    const cronMatch = src.match(new RegExp(`${UPDATE_INTERVAL_ENV}=(\\S+)`));
    return cronMatch ? normalizeUpdateIntervalMinutes(cronMatch[1]) : null;
}

/**
 * Период для записи в автозапуск: валидное значение из окружения, иначе сохранённое ранее.
 */
export function resolveAutostartUpdateInterval({ env = process.env, previous = null } = {}) {
    const fromEnv = normalizeUpdateIntervalMinutes(env?.[UPDATE_INTERVAL_ENV]);
    if (fromEnv !== null)
        return fromEnv;
    return normalizeUpdateIntervalMinutes(previous);
}

/** Строка crontab `@reboot` для watchdog с пробросом WORK_UPDATE_INTERVAL_MINUTES. */
export function buildCronLine({ nodePath, watchdogPath, workRoot, updateIntervalMinutes = null, marker } = {}) {
    const interval = normalizeUpdateIntervalMinutes(updateIntervalMinutes);
    const envPrefix = interval !== null ? `${UPDATE_INTERVAL_ENV}=${interval} ` : '';
    const lineMarker = marker || `# odant-work-autostart:${workRoot}`;
    return `@reboot ${envPrefix}"${nodePath}" "${watchdogPath}" --boot "--root=${workRoot}" ${lineMarker}`;
}

function runCmd(cmd, args, opts = {}) {
    return childProcess.spawnSync(cmd, args, {
        encoding: 'utf8',
        stdio: opts.stdio || ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        ...opts,
    });
}

function buildWindowsTaskCommand(nodePath, watchdogPath, workRoot) {
    return `"${nodePath}" "${watchdogPath}" --boot "--root=${workRoot}"`;
}

function configureWindowsTaskOptions() {
    const ps = [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        `$t = Get-ScheduledTask -TaskName '${WIN_TASK_NAME}' -ErrorAction SilentlyContinue; `
        + `if ($t) { $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1); Set-ScheduledTask -TaskName '${WIN_TASK_NAME}' -Settings $s | Out-Null }`,
    ];
    runCmd('powershell', ps);
}

function installWindows(workRoot) {
    const watchdogPath = path.resolve(import.meta.dirname, 'watchdog.mjs');
    const tr = buildWindowsTaskCommand(process.execPath, watchdogPath, workRoot);

    // 1. Попытка системной задачи при старте ОС (до входа пользователя)
    let res = runCmd('schtasks', [
        '/Create', '/TN', WIN_TASK_NAME,
        '/TR', tr,
        '/SC', 'ONSTART',
        '/RU', 'SYSTEM',
        '/RL', 'HIGHEST',
        '/F',
    ]);
    if (res.status === 0) {
        configureWindowsTaskOptions();
        console.log(`[autostart] Windows: задача "${WIN_TASK_NAME}" установлена на старт ОС (SYSTEM, ONSTART).`);
        return { ok: true, platform: 'win32', scope: 'system', trigger: 'ONSTART' };
    }

    // 2. Fallback без прав администратора — при входе текущего пользователя
    res = runCmd('schtasks', [
        '/Create', '/TN', WIN_TASK_NAME,
        '/TR', tr,
        '/SC', 'ONLOGON',
        '/RL', 'LIMITED',
        '/F',
    ]);
    if (res.status === 0) {
        configureWindowsTaskOptions();
        console.log(`[autostart] Windows: нет прав администратора для ONSTART — установлена задача "${WIN_TASK_NAME}" при входе пользователя (ONLOGON).`);
        console.log('[autostart] Для запуска до входа пользователя выполните скрипт от имени администратора.');
        return { ok: true, platform: 'win32', scope: 'user', trigger: 'ONLOGON' };
    }

    const errText = (res.stderr || res.stdout || '').trim() || `exit ${res.status}`;
    throw new Error(`Не удалось создать задачу Планировщика Windows: ${errText}`);
}

function removeWindows() {
    const res = runCmd('schtasks', ['/Delete', '/TN', WIN_TASK_NAME, '/F']);
    if (res.status === 0) {
        console.log(`[autostart] Windows: задача "${WIN_TASK_NAME}" удалена.`);
        return { ok: true, removed: true };
    }
    const msg = (res.stderr || res.stdout || '').trim();
    if (/cannot find|не удается найти/i.test(msg)) {
        console.log(`[autostart] Windows: задача "${WIN_TASK_NAME}" не была установлена.`);
        return { ok: true, removed: false };
    }
    throw new Error(`Ошибка удаления задачи "${WIN_TASK_NAME}": ${msg || res.status}`);
}

function statusWindows() {
    const res = runCmd('schtasks', ['/Query', '/TN', WIN_TASK_NAME, '/FO', 'LIST', '/V']);
    if (res.status === 0) {
        console.log(`[autostart] Windows: задача "${WIN_TASK_NAME}" установлена.`);
        const lines = String(res.stdout || '').split(/\r?\n/).filter(l => /TaskName|Статус|Status|Schedule Type|Тип расписания|Run As User|Запуск от имени|Task To Run|Выполнить/i.test(l));
        for (const l of lines)
            console.log('  ' + l.trim());
        return { installed: true, platform: 'win32' };
    }
    console.log(`[autostart] Windows: автозапуск не настроен (задача "${WIN_TASK_NAME}" отсутствует).`);
    return { installed: false, platform: 'win32' };
}

export function buildSystemdUnit({ nodePath, workRoot, user = '', watchdogScript = '', wantedBy = 'multi-user.target', updateIntervalMinutes = null } = {}) {
    const wdScript = watchdogScript || path.resolve(import.meta.dirname, 'watchdog.mjs');
    const interval = normalizeUpdateIntervalMinutes(updateIntervalMinutes);
    const lines = [
        '[Unit]',
        'Description=ODANT-WORK Platform Server',
        'After=network-online.target',
        'Wants=network-online.target',
        '',
        '[Service]',
        'Type=simple',
        `WorkingDirectory=${workRoot}`,
        `ExecStart="${nodePath}" "${wdScript}" --boot "--root=${workRoot}"`,
        'Restart=on-failure',
        'RestartSec=3',
        'Environment=WORK_NO_BROWSER=1',
        ...(interval !== null ? [`Environment=${UPDATE_INTERVAL_ENV}=${interval}`] : []),
        'KillSignal=SIGTERM',
        'TimeoutStopSec=15',
    ];
    if (user)
        lines.push(`User=${user}`);
    lines.push('', '[Install]', `WantedBy=${wantedBy}`, '');
    return lines.join('\n');
}

/** Установить и запустить systemd-юнит (системный или пользовательский `--user`). */
function installSystemdUnit({ workRoot, scope }) {
    const isUser = scope === 'user';
    const unitPath = isUser
        ? path.join(os.homedir(), '.config', 'systemd', 'user', LINUX_UNIT_NAME)
        : `/etc/systemd/system/${LINUX_UNIT_NAME}`;
    if (isUser)
        fs.mkdirSync(path.dirname(unitPath), { recursive: true });
    let prevUnit = null;
    try { prevUnit = fs.readFileSync(unitPath, 'utf8'); }
    catch { prevUnit = null; }
    const updateIntervalMinutes = resolveAutostartUpdateInterval({
        previous: extractAutostartUpdateInterval(prevUnit),
    });
    const unit = buildSystemdUnit({
        nodePath: process.execPath,
        workRoot,
        wantedBy: isUser ? 'default.target' : 'multi-user.target',
        updateIntervalMinutes,
    });
    fs.writeFileSync(unitPath, unit, 'utf8');
    const ctl = (...args) => runCmd('systemctl', [...(isUser ? ['--user'] : []), ...args]);
    const reload = ctl('daemon-reload');
    const enable = ctl('enable', LINUX_UNIT_NAME);
    const restart = ctl('restart', LINUX_UNIT_NAME);
    if (reload.status !== 0 || enable.status !== 0 || restart.status !== 0) {
        const err = (restart.stderr || enable.stderr || reload.stderr || restart.stdout || enable.stdout || '').trim();
        try {
            if (prevUnit === null)
                fs.rmSync(unitPath, { force: true });
            else
                fs.writeFileSync(unitPath, prevUnit, 'utf8');
            ctl('daemon-reload');
        }
        catch { /* ignore */ }
        if (isUser)
            throw new Error(`Ошибка systemctl --user: ${err || 'нет доступа к пользовательскому systemd (проверьте DBUS_SESSION_BUS_ADDRESS)'}`);
        throw new Error(`Ошибка systemctl: ${err}`);
    }
    if (isUser) {
        runCmd('loginctl', ['enable-linger', os.userInfo().username]);
        console.log(`[autostart] Linux (systemd --user): установлена и запущена пользовательская служба ${unitPath}.`);
        console.log(`[autostart] Управление: systemctl --user {start|stop|restart|status} ${LINUX_UNIT_NAME}`);
        console.log('[autostart] Для системного юнита (до входа пользователя) запустите от root.');
        return { ok: true, platform: 'linux', mode: 'systemd-user', unitPath };
    }
    console.log(`[autostart] Linux (systemd): установлен и запущен системный юнит ${unitPath} (Restart=on-failure).`);
    return { ok: true, platform: 'linux', mode: 'systemd-system', unitPath };
}

function hasSystemd() {
    if (!fs.existsSync('/run/systemd/system'))
        return false;
    const r = runCmd('systemctl', ['--version']);
    return r.status === 0;
}

function isRootLinux() {
    return typeof process.getuid === 'function' && process.getuid() === 0;
}

function installLinuxCron(workRoot) {
    const watchdogPath = path.resolve(import.meta.dirname, 'watchdog.mjs');
    const marker = `# odant-work-autostart:${workRoot}`;
    const cur = runCmd('crontab', ['-l']);
    const curLines = (cur.status === 0 ? cur.stdout : '').split(/\r?\n/);
    const prevLine = curLines.find(l => l.includes(marker)) || '';
    const updateIntervalMinutes = resolveAutostartUpdateInterval({
        previous: extractAutostartUpdateInterval(prevLine),
    });
    const cronLine = buildCronLine({
        nodePath: process.execPath,
        watchdogPath,
        workRoot,
        marker,
        updateIntervalMinutes,
    });
    const existing = curLines.filter(l => l.trim() && !l.includes(marker));
    existing.push(cronLine);
    const put = childProcess.spawnSync('crontab', ['-'], {
        input: existing.join('\n') + '\n',
        encoding: 'utf8',
    });
    if (put.status !== 0)
        throw new Error(`Не удалось обновить crontab: ${(put.stderr || put.stdout || '').trim()}`);
    console.log(`[autostart] Linux (cron @reboot): добавлена запись автозапуска с watchdog для ${workRoot}.`);
    return { ok: true, platform: 'linux', mode: 'cron' };
}

function installLinux(workRoot) {
    if (hasSystemd()) {
        if (isRootLinux())
            return installSystemdUnit({ workRoot, scope: 'system' });
        try {
            return installSystemdUnit({ workRoot, scope: 'user' });
        }
        catch (err) {
            console.warn(`[autostart] ${err?.message || err}. Перехожу на cron @reboot.`);
        }
    }
    return installLinuxCron(workRoot);
}

function removeLinux(workRoot) {
    let removed = false;
    if (hasSystemd()) {
        if (isRootLinux() && fs.existsSync(`/etc/systemd/system/${LINUX_UNIT_NAME}`)) {
            runCmd('systemctl', ['disable', '--now', LINUX_UNIT_NAME]);
            fs.rmSync(`/etc/systemd/system/${LINUX_UNIT_NAME}`, { force: true });
            runCmd('systemctl', ['daemon-reload']);
            removed = true;
        }
        const userUnit = path.join(os.homedir(), '.config', 'systemd', 'user', LINUX_UNIT_NAME);
        if (fs.existsSync(userUnit)) {
            runCmd('systemctl', ['--user', 'disable', '--now', LINUX_UNIT_NAME]);
            fs.rmSync(userUnit, { force: true });
            runCmd('systemctl', ['--user', 'daemon-reload']);
            removed = true;
        }
    }
    const marker = `# odant-work-autostart:${workRoot}`;
    const cur = runCmd('crontab', ['-l']);
    if (cur.status === 0 && cur.stdout.includes(marker)) {
        const filtered = cur.stdout.split(/\r?\n/).filter(l => l.trim() && !l.includes(marker));
        childProcess.spawnSync('crontab', ['-'], { input: filtered.length ? filtered.join('\n') + '\n' : '', encoding: 'utf8' });
        removed = true;
    }
    console.log(removed
        ? '[autostart] Linux: автозапуск удалён.'
        : '[autostart] Linux: автозапуск не был настроен.');
    return { ok: true, removed };
}

function statusLinux(workRoot) {
    if (hasSystemd()) {
        if (fs.existsSync(`/etc/systemd/system/${LINUX_UNIT_NAME}`)) {
            const st = runCmd('systemctl', ['is-enabled', LINUX_UNIT_NAME]);
            const act = runCmd('systemctl', ['is-active', LINUX_UNIT_NAME]);
            console.log(`[autostart] Linux (systemd system): enabled=${(st.stdout || '').trim()}, active=${(act.stdout || '').trim()}`);
            return { installed: true, mode: 'systemd-system' };
        }
        const userUnit = path.join(os.homedir(), '.config', 'systemd', 'user', LINUX_UNIT_NAME);
        if (fs.existsSync(userUnit)) {
            const st = runCmd('systemctl', ['--user', 'is-enabled', LINUX_UNIT_NAME]);
            const act = runCmd('systemctl', ['--user', 'is-active', LINUX_UNIT_NAME]);
            console.log(`[autostart] Linux (systemd --user): enabled=${(st.stdout || '').trim()}, active=${(act.stdout || '').trim()}`);
            console.log(`[autostart] Управление: systemctl --user {start|stop|restart|status} ${LINUX_UNIT_NAME}`);
            return { installed: true, mode: 'systemd-user' };
        }
    }
    const marker = `# odant-work-autostart:${workRoot}`;
    const cur = runCmd('crontab', ['-l']);
    if (cur.status === 0 && cur.stdout.includes(marker)) {
        console.log('[autostart] Linux (cron @reboot): автозапуск настроен.');
        return { installed: true, mode: 'cron' };
    }
    console.log('[autostart] Linux: автозапуск не настроен.');
    return { installed: false };
}

export async function runAutostartCommand(action = 'status', { workRoot = resolveWorkRoot() } = {}) {
    const act = String(action || 'status').toLowerCase();
    if (process.platform === 'win32') {
        if (act === 'install' || act === 'on' || act === 'enable')
            return installWindows(workRoot);
        if (act === 'remove' || act === 'uninstall' || act === 'off' || act === 'disable')
            return removeWindows();
        return statusWindows();
    }
    if (process.platform === 'linux') {
        if (act === 'install' || act === 'on' || act === 'enable')
            return installLinux(workRoot);
        if (act === 'remove' || act === 'uninstall' || act === 'off' || act === 'disable')
            return removeLinux(workRoot);
        return statusLinux(workRoot);
    }
    throw new Error(`Автозапуск поддерживается на Windows и Linux (текущая ОС: ${process.platform})`);
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
    const args = process.argv.slice(2);
    const rootArg = args.find(a => a.startsWith('--root='))?.slice(7) || '';
    const action = args.find(a => !a.startsWith('-')) || 'install';
    try {
        await runAutostartCommand(action, { workRoot: resolveWorkRoot(rootArg) });
    }
    catch (err) {
        console.error('[autostart]', err?.message || err);
        process.exit(1);
    }
}
