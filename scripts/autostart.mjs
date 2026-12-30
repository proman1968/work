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
import { rootSystemDir } from '../sources/host/system-dir.js';
import {
    SERVICE_NAME, runtimeBinDir, wrapperPathOf, wrapperXmlPathOf,
    resolveNodeRuntime, resolveAutostartConfig,
} from './runtime-config.mjs';

// Реэкспорт общих резолверов — совместимость с прежними импортами из autostart.mjs.
export { runtimeBinDir, resolveNodeRuntime, resolveAutostartConfig, wrapperPathOf, wrapperXmlPathOf } from './runtime-config.mjs';

const WIN_TASK_NAME = SERVICE_NAME;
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

// ---------------------------------------------------------------------------
// Инсталляторная раскладка: bin/node.json (рантайм) и #system/autostart.json (вид).
// Чистые функции ниже тестируются на любой ОС; Windows-исполнение guarded по платформе.
// ---------------------------------------------------------------------------

/** Допустимые виды автозапуска Windows. */
export const AUTOSTART_TYPES = ['service', 'onstart', 'onlogon', 'none'];

/** Сериализация `bin/node.json`. */
export function buildNodeJson({ mode = 'private', channel = '26', version = '', path: relPath = '', sha256 = '' } = {}) {
    return {
        mode, channel: String(channel), version: String(version),
        path: String(relPath), sha256: String(sha256),
        updatedAt: new Date().toISOString(),
    };
}

/** Сериализация `#system/autostart.json`. */
export function buildAutostartJson({ type, serviceName = WIN_TASK_NAME, taskName = WIN_TASK_NAME, wrapperPath = '', wrapperVersion = '' } = {}) {
    return {
        type, serviceName, taskName,
        wrapperPath: String(wrapperPath), wrapperVersion: String(wrapperVersion),
        setAt: new Date().toISOString(),
    };
}

/**
 * Валидация выбора вида автозапуска: service требует обёртку и админа; onstart — админа;
 * onlogon/none доступны без прав. Возвращает `{ ok, reason? }`.
 */
export function planAutostartInstall({ type, hasAdmin = false, hasWrapper = false } = {}) {
    if (!AUTOSTART_TYPES.includes(type))
        return { ok: false, reason: `Неизвестный вид автозапуска: ${type}` };
    if (type === 'service') {
        if (!hasWrapper)
            return { ok: false, reason: 'Служба требует обёртку WinSW (инсталляторная раскладка).' };
        if (!hasAdmin)
            return { ok: false, reason: 'Установка службы требует прав администратора.' };
    }
    if (type === 'onstart' && !hasAdmin)
        return { ok: false, reason: 'Задача ONSTART (до входа пользователя) требует прав администратора.' };
    return { ok: true };
}

/**
 * Решение маршрутизации ручного start/stop по владельцу процесса.
 * service → SCM (WinSW); onstart/onlogon → Планировщик; none/нет конфига → watchdog.
 */
export function resolveOwnerAction({ config = null, action = 'start' } = {}) {
    const type = config?.type;
    if (type === 'service')
        return { kind: 'service', serviceName: config.serviceName || WIN_TASK_NAME, action };
    if (type === 'onstart' || type === 'onlogon')
        return { kind: 'task', taskName: config.taskName || WIN_TASK_NAME, action };
    return { kind: 'watchdog', action };
}

function xmlEscape(s) {
    return String(s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Конфиг службы WinSW (`ODANT-WORK.xml`). Служба запускает watchdog --boot, а не run.mjs напрямую.
 * PATH prepend каталог node (WinSW раскрывает `%PATH%`); WORK_NO_BROWSER=1; recovery — перезапуск
 * только при падении watchdog (внутренний цикл watchdog перезапускает сервер сам).
 */
export function buildWinSwXml({ nodeExe, watchdogPath, workRoot, nodeDir = '', updateIntervalMinutes = null, serviceName = WIN_TASK_NAME } = {}) {
    const interval = normalizeUpdateIntervalMinutes(updateIntervalMinutes);
    const esc = xmlEscape;
    const pathValue = nodeDir ? `${nodeDir};%PATH%` : '%PATH%';
    const lines = [
        '<service>',
        `  <id>${esc(serviceName)}</id>`,
        `  <name>${esc(serviceName)} Platform</name>`,
        '  <description>ODANT-WORK server supervisor (watchdog)</description>',
        `  <executable>${esc(nodeExe)}</executable>`,
        `  <arguments>"${esc(watchdogPath)}" --boot "--root=${esc(workRoot)}"</arguments>`,
        `  <workdir>${esc(workRoot)}</workdir>`,
        `  <env name="PATH" value="${esc(pathValue)}"/>`,
        '  <env name="WORK_NO_BROWSER" value="1"/>',
        ...(interval !== null ? [`  <env name="${UPDATE_INTERVAL_ENV}" value="${interval}"/>`] : []),
        '  <startmode>Automatic</startmode>',
        '  <serviceaccount>',
        '    <username>LocalSystem</username>',
        '  </serviceaccount>',
        '  <onfailure action="restart" delay="10 sec"/>',
        '  <resetfailure>1 hour</resetfailure>',
        '  <log mode="roll-by-size">',
        '    <sizeThreshold>10240</sizeThreshold>',
        '    <keepFiles>8</keepFiles>',
        '  </log>',
        '</service>',
        '',
    ];
    return lines.join('\r\n');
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

/** Признак прав администратора Windows (успешный `net session`). */
function isWindowsAdmin() {
    const res = runCmd('net', ['session']);
    return res.status === 0;
}

/** Путь к node для задачи/службы: приватный/системный абсолютный из node.json, иначе текущий node. */
function nodePathForRegistration(workRoot) {
    const rt = resolveNodeRuntime(workRoot);
    return rt.nodeDir ? rt.nodeExe : process.execPath;
}

/** Извлечь период обновления из XML службы WinSW (`<env name="WORK_UPDATE_INTERVAL_MINUTES" …/>`). */
export function extractWinSwUpdateInterval(text) {
    const m = String(text || '').match(new RegExp(`<env\\s+name="${UPDATE_INTERVAL_ENV}"\\s+value="([^"]+)"`, 'i'));
    return m ? normalizeUpdateIntervalMinutes(m[1]) : null;
}

function resolveServiceUpdateInterval(workRoot) {
    let previous = null;
    try { previous = extractWinSwUpdateInterval(fs.readFileSync(wrapperXmlPathOf(workRoot), 'utf8')); }
    catch { previous = null; }
    return resolveAutostartUpdateInterval({ previous });
}

/** Создать задачу Планировщика с заданным триггером (ONSTART/SYSTEM или ONLOGON). */
function installWindowsTask(workRoot, trigger) {
    const watchdogPath = path.resolve(import.meta.dirname, 'watchdog.mjs');
    const tr = buildWindowsTaskCommand(nodePathForRegistration(workRoot), watchdogPath, workRoot);
    const args = trigger === 'ONSTART'
        ? ['/Create', '/TN', WIN_TASK_NAME, '/TR', tr, '/SC', 'ONSTART', '/RU', 'SYSTEM', '/RL', 'HIGHEST', '/F']
        : ['/Create', '/TN', WIN_TASK_NAME, '/TR', tr, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F'];
    const res = runCmd('schtasks', args);
    if (res.status !== 0) {
        const errText = (res.stderr || res.stdout || '').trim() || `exit ${res.status}`;
        throw new Error(`Не удалось создать задачу Планировщика Windows (${trigger}): ${errText}`);
    }
    configureWindowsTaskOptions();
    return trigger === 'ONSTART'
        ? { ok: true, platform: 'win32', scope: 'system', trigger: 'ONSTART' }
        : { ok: true, platform: 'win32', scope: 'user', trigger: 'ONLOGON' };
}

/** Установить/обновить службу WinSW и запустить её. */
function installWinSwService(workRoot) {
    const wrapper = wrapperPathOf(workRoot);
    if (!fs.existsSync(wrapper))
        throw new Error(`Не найдена обёртка WinSW: ${wrapper}`);
    const rt = resolveNodeRuntime(workRoot);
    const watchdogPath = path.resolve(import.meta.dirname, 'watchdog.mjs');
    const xml = buildWinSwXml({
        nodeExe: rt.nodeExe, watchdogPath, workRoot,
        nodeDir: rt.nodeDir || '', updateIntervalMinutes: resolveServiceUpdateInterval(workRoot),
    });
    fs.writeFileSync(wrapperXmlPathOf(workRoot), xml, 'utf8');
    const install = runCmd(wrapper, ['install']);
    if (install.status !== 0) {
        // Повтор: служба уже существует. В WinSW 2.x НЕТ команды refresh —
        // чистая переустановка: stop (освобождаем бинарь) → uninstall → install.
        runCmd(wrapper, ['stop']);
        runCmd(wrapper, ['uninstall']);
        const reinstall = runCmd(wrapper, ['install']);
        if (reinstall.status !== 0)
            throw new Error(`WinSW install (повтор): ${(reinstall.stderr || reinstall.stdout || '').trim() || reinstall.status}`);
    }
    const start = runCmd(wrapper, ['start']);
    if (start.status !== 0) {
        // start может вернуть ошибку и на уже запущенной службе — сверяемся со статусом.
        const st = runCmd(wrapper, ['status']);
        if (!/started|running/i.test(st.stdout || '')) {
            const restart = runCmd(wrapper, ['restart!']);
            const st2 = runCmd(wrapper, ['status']);
            if (restart.status !== 0 && !/started|running/i.test(st2.stdout || ''))
                throw new Error(`WinSW start: ${(start.stderr || start.stdout || '').trim() || start.status}; status: ${(st2.stdout || '').trim()}`);
        }
    }
    console.log(`[autostart] Windows: служба "${WIN_TASK_NAME}" (WinSW) установлена и запущена.`);
    return { ok: true, platform: 'win32', scope: 'system', trigger: 'service' };
}

function writeAutostartConfig(workRoot, type, extra = {}) {
    const sysDir = rootSystemDir(workRoot);
    fs.mkdirSync(sysDir, { recursive: true });
    const cfg = buildAutostartJson({
        type,
        wrapperPath: type === 'service' ? wrapperPathOf(workRoot) : '',
        ...extra,
    });
    fs.writeFileSync(path.join(sysDir, 'autostart.json'), JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    return cfg;
}

/**
 * Установка автозапуска Windows. С `type` — выбранный вид (service/onstart/onlogon/none);
 * без `type` — прежнее поведение (ONSTART с fallback на ONLOGON) для совместимости с npm/npx.
 */
function installWindows(workRoot, { type, wrapperVersion } = {}) {
    if (type) {
        const plan = planAutostartInstall({
            type, hasAdmin: isWindowsAdmin(), hasWrapper: fs.existsSync(wrapperPathOf(workRoot)),
        });
        if (!plan.ok)
            throw new Error(plan.reason);
        let result;
        if (type === 'service')
            result = installWinSwService(workRoot);
        else if (type === 'onstart')
            result = installWindowsTask(workRoot, 'ONSTART');
        else if (type === 'onlogon')
            result = installWindowsTask(workRoot, 'ONLOGON');
        else { // none
            removeWindowsRegistration(workRoot);
            result = { ok: true, platform: 'win32', scope: 'none', trigger: 'none' };
        }
        writeAutostartConfig(workRoot, type, { wrapperVersion });
        return result;
    }

    // Legacy (без явного вида): ONSTART, при отсутствии прав — ONLOGON.
    try {
        const result = installWindowsTask(workRoot, 'ONSTART');
        console.log(`[autostart] Windows: задача "${WIN_TASK_NAME}" установлена на старт ОС (SYSTEM, ONSTART).`);
        writeAutostartConfig(workRoot, 'onstart');
        return result;
    }
    catch {
        const result = installWindowsTask(workRoot, 'ONLOGON');
        console.log(`[autostart] Windows: нет прав администратора для ONSTART — установлена задача "${WIN_TASK_NAME}" при входе пользователя (ONLOGON).`);
        console.log('[autostart] Для запуска до входа пользователя выполните скрипт от имени администратора.');
        writeAutostartConfig(workRoot, 'onlogon');
        return result;
    }
}

/** Снять регистрацию автозапуска Windows по записанному виду (служба/задача). */
function removeWindowsRegistration(workRoot) {
    const cfg = resolveAutostartConfig(workRoot);
    let removed = false;
    if (cfg?.type === 'service' || fs.existsSync(wrapperPathOf(workRoot))) {
        const wrapper = wrapperPathOf(workRoot);
        if (fs.existsSync(wrapper)) {
            runCmd(wrapper, ['stop']);
            const res = runCmd(wrapper, ['uninstall']);
            removed = res.status === 0;
        }
    }
    const res = runCmd('schtasks', ['/Delete', '/TN', WIN_TASK_NAME, '/F']);
    if (res.status === 0)
        removed = true;
    return removed;
}

function removeWindows(workRoot = resolveWorkRoot()) {
    const removed = removeWindowsRegistration(workRoot);
    try { fs.rmSync(path.join(rootSystemDir(workRoot), 'autostart.json'), { force: true }); }
    catch { /* ignore */ }
    console.log(removed
        ? '[autostart] Windows: автозапуск удалён.'
        : '[autostart] Windows: автозапуск не был настроен.');
    return { ok: true, removed };
}

function statusWindows(workRoot = resolveWorkRoot()) {
    const cfg = resolveAutostartConfig(workRoot);
    if (cfg?.type === 'service') {
        const res = runCmd(wrapperPathOf(workRoot), ['status']);
        console.log(`[autostart] Windows: служба "${WIN_TASK_NAME}" (WinSW), статус: ${(res.stdout || '').trim() || 'неизвестно'}.`);
        return { installed: true, platform: 'win32', type: 'service' };
    }
    const res = runCmd('schtasks', ['/Query', '/TN', WIN_TASK_NAME, '/FO', 'LIST', '/V']);
    if (res.status === 0) {
        console.log(`[autostart] Windows: задача "${WIN_TASK_NAME}" установлена${cfg?.type ? ` (${cfg.type})` : ''}.`);
        const lines = String(res.stdout || '').split(/\r?\n/).filter(l => /TaskName|Статус|Status|Schedule Type|Тип расписания|Run As User|Запуск от имени|Task To Run|Выполнить/i.test(l));
        for (const l of lines)
            console.log('  ' + l.trim());
        return { installed: true, platform: 'win32', type: cfg?.type || 'task' };
    }
    console.log(`[autostart] Windows: автозапуск не настроен (задача "${WIN_TASK_NAME}" отсутствует).`);
    return { installed: false, platform: 'win32' };
}

/**
 * Перерегистрация автозапуска после переключения рантайма (node.json): обновить executable службы
 * или задачу на актуальный node и перезапустить владельца. Вызывается автообновлением через spawn.
 */
function reregisterWindows(workRoot) {
    const cfg = resolveAutostartConfig(workRoot);
    const type = cfg?.type;
    if (type === 'service') {
        const rt = resolveNodeRuntime(workRoot);
        const xml = buildWinSwXml({
            nodeExe: rt.nodeExe,
            watchdogPath: path.resolve(import.meta.dirname, 'watchdog.mjs'),
            workRoot, nodeDir: rt.nodeDir || '',
            updateIntervalMinutes: resolveServiceUpdateInterval(workRoot),
        });
        fs.writeFileSync(wrapperXmlPathOf(workRoot), xml, 'utf8');
        const wrapper = wrapperPathOf(workRoot);
        // WinSW 2.x без refresh: переустановка службы с новым XML и старт.
        runCmd(wrapper, ['stop']);
        runCmd(wrapper, ['uninstall']);
        const reinstall = runCmd(wrapper, ['install']);
        if (reinstall.status !== 0)
            throw new Error(`WinSW install (reregister): ${(reinstall.stderr || reinstall.stdout || '').trim() || reinstall.status}`);
        runCmd(wrapper, ['start']);
        return { ok: true, type };
    }
    if (type === 'onstart' || type === 'onlogon') {
        installWindowsTask(workRoot, type === 'onstart' ? 'ONSTART' : 'ONLOGON');
        // Рестарт вне дерева задачи: one-shot задача ODANT-WORK-RR, иначе /End завершит
        // собственный процесс reregister (потомок дерева задачи) до выполнения /Run.
        const rrName = `${WIN_TASK_NAME}-RR`;
        const tr = `cmd.exe /c schtasks /End /TN ${WIN_TASK_NAME} & schtasks /Run /TN ${WIN_TASK_NAME} & schtasks /Delete /TN ${rrName} /F`;
        const args = ['/Create', '/TN', rrName, '/TR', tr, '/SC', 'ONCE', '/ST', '00:00', '/F'];
        if (type === 'onstart')
            args.push('/RU', 'SYSTEM', '/RL', 'HIGHEST');
        runCmd('schtasks', args);
        runCmd('schtasks', ['/Run', '/TN', rrName]);
        return { ok: true, type };
    }
    return { ok: true, type: type || 'none' };
}

/**
 * Ручной старт через владельца процесса: service → SCM (WinSW start); задача → schtasks /Run
 * (при отказе — fallback на detached watchdog); none/нет конфига → watchdog --start.
 */
export async function startViaOwner({ workRoot = resolveWorkRoot() } = {}) {
    const cfg = resolveAutostartConfig(workRoot);
    const owner = resolveOwnerAction({ config: cfg, action: 'start' });
    if (owner.kind === 'service') {
        const res = runCmd(wrapperPathOf(workRoot), ['start']);
        if (res.status !== 0)
            throw new Error(`Не удалось запустить службу: ${(res.stderr || res.stdout || '').trim() || res.status}`);
        console.log(`[autostart] Служба "${owner.serviceName}" запущена.`);
        return { ok: true, kind: 'service' };
    }
    if (owner.kind === 'task') {
        const res = runCmd('schtasks', ['/Run', '/TN', owner.taskName]);
        if (res.status === 0) {
            console.log(`[autostart] Задача "${owner.taskName}" запущена.`);
            return { ok: true, kind: 'task' };
        }
        console.warn('[autostart] schtasks /Run не выполнен — запуск через watchdog.');
    }
    const { startDetached } = await import('./watchdog.mjs');
    const res = await startDetached({ workRoot });
    return { ok: !res?.timeout, kind: 'watchdog', ...res };
}

/**
 * Ручная остановка через владельца: делегирует watchdog.stopWork, который останавливает
 * службу/задачу (owner-aware), ставит маркер и завершает процессы.
 */
export async function stopViaOwner({ workRoot = resolveWorkRoot() } = {}) {
    const { stopWork } = await import('./watchdog.mjs');
    const ok = await stopWork({ workRoot });
    return { ok, kind: resolveOwnerAction({ config: resolveAutostartConfig(workRoot), action: 'stop' }).kind };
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

export async function runAutostartCommand(action = 'status', { workRoot = resolveWorkRoot(), type, wrapperVersion } = {}) {
    const act = String(action || 'status').toLowerCase();
    // Ручной контроль и перерегистрация — кроссплатформенные (маршрутизация по владельцу).
    if (act === 'start') {
        if (process.platform === 'win32')
            return startViaOwner({ workRoot });
        const { startDetached } = await import('./watchdog.mjs');
        return startDetached({ workRoot });
    }
    if (act === 'stop') {
        if (process.platform === 'win32')
            return stopViaOwner({ workRoot });
        const { stopWork } = await import('./watchdog.mjs');
        const ok = await stopWork({ workRoot });
        return { ok };
    }
    if (act === 'reregister') {
        if (process.platform === 'win32')
            return reregisterWindows(workRoot);
        return { ok: true, platform: process.platform, note: 'reregister актуален для Windows-раскладки' };
    }
    if (process.platform === 'win32') {
        if (act === 'install' || act === 'on' || act === 'enable')
            return installWindows(workRoot, { type, wrapperVersion });
        if (act === 'remove' || act === 'uninstall' || act === 'off' || act === 'disable')
            return removeWindows(workRoot);
        return statusWindows(workRoot);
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
    const typeArg = args.find(a => a.startsWith('--type='))?.slice(7) || undefined;
    const wrapperVersionArg = args.find(a => a.startsWith('--wrapper-version='))?.slice(18) || undefined;
    const action = args.find(a => !a.startsWith('-')) || 'install';
    try {
        await runAutostartCommand(action, { workRoot: resolveWorkRoot(rootArg), type: typeArg, wrapperVersion: wrapperVersionArg });
    }
    catch (err) {
        console.error('[autostart]', err?.message || err);
        process.exit(1);
    }
}
