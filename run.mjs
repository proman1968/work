#!/usr/bin/env node
import * as childProcess from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import * as fs from "node:fs";

import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const currentDirectory = import.meta?.dirname || __dirname;

// Минимальная версия Node.js (package.json engines.node >= 22): понятная ошибка вместо невнятных сбоев.
const nodeMajor = Number(String(process.versions.node || '').split('.')[0]) || 0;
if (nodeMajor < 22) {
    console.error(`[WORK] Требуется Node.js >= 22 (сейчас ${process.versions.node}). Установите LTS-версию с https://nodejs.org и повторите запуск.`);
    process.exit(1);
}

function readVersion(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'))?.version ?? null;
    }
    catch (err) {
        return null;
    }
}

/**
 * Нужна ли установка зависимостей.
 * Проверяем, разрешаются ли все dependencies из package.json через import.meta.resolve
 * (учитывает как локальный node_modules, так и поднятый родительский node_modules при установке через npm/npx).
 * Расхождение собственного поля `version` между package.json и package-lock.json само по себе переустановку не запускает.
 */
function hasInstalledDep(dep) {
    let dir = currentDirectory;
    while (true) {
        if (fs.existsSync(path.join(dir, 'node_modules', dep, 'package.json')))
            return true;
        const parent = path.dirname(dir);
        if (parent === dir)
            break;
        dir = parent;
    }
    try {
        import.meta.resolve(dep);
        return true;
    }
    catch {
        return false;
    }
}

function isPackageActual() {
    try {
        const pkgFile = path.join(currentDirectory, 'package.json');
        if (!fs.existsSync(pkgFile))
            return false;
        const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
        const deps = Object.keys(pkg.dependencies || {});
        for (const dep of deps) {
            if (!hasInstalledDep(dep))
                return false;
        }
        return true;
    }
    catch {
        return false;
    }
}

if (!isPackageActual()) {
    console.log('The installation process of node.js modules is started.');
    const npmInstall = new Promise((resolve , reject) => {
        const npmProcess = childProcess.spawn('npm i --omit=dev --no-audit --no-fund', [], { cwd: currentDirectory, env: process.env, shell: true });
        npmProcess.on('close', (code) => {
            if (code !== 0) {
                console.log(`npm install process exited with code ${code}`);
                reject(code);
            } else {
                console.log('npm install completed successfully.');
                resolve(code);
            }
        });

        npmProcess.on('error', (err) => {
            console.error('Failed to start npm install process:', err);
            reject(err);
        });
    })
    await npmInstall;
}

const workRoot = path.resolve(process.cwd());
const pkgRoot = path.resolve(currentDirectory);

const cliArgs = process.argv.slice(2);
const autostartArg = cliArgs.find(a => a === '--autostart' || a.startsWith('--autostart='));
if (autostartArg) {
    const action = autostartArg.includes('=') ? (autostartArg.split('=')[1] || 'install') : 'install';
    const type = cliArgs.find(a => a.startsWith('--autostart-type='))?.slice(17) || undefined;
    const { runAutostartCommand } = await import('./scripts/autostart.mjs');
    await runAutostartCommand(action, { workRoot, type });
    process.exit(0);
}
if (cliArgs.includes('--stop')) {
    const { stopWork } = await import('./scripts/watchdog.mjs');
    const ok = await stopWork({ workRoot });
    process.exit(ok ? 0 : 1);
}
if (cliArgs.includes('--status')) {
    const { printStatus } = await import('./scripts/watchdog.mjs');
    await printStatus({ workRoot });
    process.exit(0);
}

const { findRootSystemFile, rootSystemPath } = await import('./sources/host/system-dir.js');

const setBossArg = cliArgs.find(a => a === '--set-boss' || a.startsWith('--set-boss='));
if (setBossArg) {
    const uid = setBossArg.includes('=')
        ? setBossArg.split('=')[1].trim()
        : String(cliArgs[cliArgs.indexOf(setBossArg) + 1] || '').trim();
    if (!uid || !/^[A-Za-z0-9_-]{3,64}$/.test(uid)) {
        console.error('[WORK] Укажите корректный UID пользователя: node run.mjs --set-boss=<UID>');
        process.exit(1);
    }
    const sysClassPath = rootSystemPath(workRoot, 'class.js');
    let prev = {};
    if (fs.existsSync(sysClassPath)) {
        try {
            const raw = fs.readFileSync(sysClassPath, 'utf8').trim();
            const stripped = raw.replace(/^export\s+default\s+/i, '').replace(/;\s*$/, '');
            const parsed = JSON.parse(stripped);
            if (parsed && typeof parsed === 'object')
                prev = parsed;
        }
        catch { /* ignore */ }
    }
    const nextSec = { ...(prev['#security'] && typeof prev['#security'] === 'object' ? prev['#security'] : {}) };
    delete nextSec.BOSS;
    nextSec.USER = uid;
    const next = { ...prev, '#security': nextSec };
    fs.mkdirSync(path.dirname(sysClassPath), { recursive: true });
    fs.writeFileSync(sysClassPath, `export default ${JSON.stringify(next, null, 2)};\n`, 'utf8');
    console.log(`[WORK] Владелец корня (BOSS / #security.USER) назначен: ${uid} -> ${sysClassPath}`);
    process.exit(0);
}

/**
 * Если предыдущий экземпляр `run.mjs` остался висеть в фоне и держит порт 8001 / STUN 3478,
 * аккуратно завершаем его перед обновлением, миграцией дерева и стартом нового экземпляра.
 */
async function releasePortListenersWin32(port) {
    if (process.platform !== 'win32' || !port)
        return;
    const isPortBusy = () => new Promise((resolve) => {
        const sock = net.createConnection({ host: '127.0.0.1', port });
        sock.once('connect', () => { sock.destroy(); resolve(true); });
        sock.once('error', () => { sock.destroy(); resolve(false); });
    });
    if (!(await isPortBusy()))
        return;
    try {
        const out = childProcess.execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        for (const line of out.split(/\r?\n/)) {
            const m = line.trim().match(/LISTENING\s+(\d+)$/i);
            const pid = m ? Number(m[1]) : 0;
            if (pid && pid !== process.pid) {
                try { process.kill(pid); } catch { /* ignore */ }
            }
        }
        for (let i = 0; i < 15; i++) {
            await new Promise(r => setTimeout(r, 100));
            if (!(await isPortBusy()))
                break;
        }
    }
    catch { /* ignore */ }
}

async function releasePreviousInstance() {
    const pidFile = rootSystemPath(workRoot, 'run.pid');
    try {
        if (fs.existsSync(pidFile)) {
            const oldPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
            if (Number.isInteger(oldPid) && oldPid > 0 && oldPid !== process.pid) {
                try {
                    process.kill(oldPid);
                    for (let i = 0; i < 15; i++) {
                        await new Promise(r => setTimeout(r, 100));
                        try { process.kill(oldPid, 0); }
                        catch { break; }
                    }
                }
                catch { /* процесс уже завершён */ }
            }
        }
    }
    catch { /* ignore */ }

    const port = Number(process.env.WORK_PORT || 8001);
    await releasePortListenersWin32(port);

    // Если предстоит перенос старого рантайма из MODULES/Модели, освобождаем локальный инференс-порт (:8731),
    // чтобы bubo.exe отпустил дескрипторы #runtime и #weights до fs.renameSync.
    const oldModModelsDir = path.join(workRoot, 'MODULES', 'Модели');
    const hasOldHalogenRuntime = ['Local', 'Halogen'].some(name => {
        const base = path.join(oldModModelsDir, name);
        if (fs.existsSync(path.join(base, '#runtime')))
            return true;
        try {
            return fs.existsSync(base) && fs.readdirSync(base, { withFileTypes: true })
                .some(e => e.isDirectory() && e.name.startsWith('$') && fs.existsSync(path.join(base, e.name, '#runtime')));
        }
        catch {
            return false;
        }
    });
    if (hasOldHalogenRuntime) {
        const haloPort = Number(process.env.HALOGEN_API_PORT || 8731);
        await releasePortListenersWin32(haloPort);
    }

    try {
        fs.mkdirSync(path.dirname(pidFile), { recursive: true });
        fs.writeFileSync(pidFile, String(process.pid), 'utf8');
    }
    catch { /* ignore */ }
}

await releasePreviousInstance();

/**
 * Если запуск выполнен через `npx odant-work` или из `node_modules/odant-work` в рабочей папке (например, D:\WORK),
 * автоматически разворачиваем или безопасно обновляем рабочую директорию из установленного пакета.
 */
if (workRoot !== pkgRoot) {
    const pkgVersion = readVersion(path.join(pkgRoot, 'package.json'));
    const manifestVersion = readVersion(findRootSystemFile(workRoot, 'package-manifest.json'));
    const hasServerTree = fs.existsSync(path.join(workRoot, '$server', '$folder'));
    if (!hasServerTree || (pkgVersion && manifestVersion !== pkgVersion)) {
        const { applyUpdateFromDirectory } = await import('./sources/host/auto-updater.js');
        const report = applyUpdateFromDirectory({
            sourceDir: pkgRoot,
            rootDir: workRoot,
            newVersion: pkgVersion || '',
        });
        console.log(`[WORK] Рабочая директория синхронизирована с пакетом odant-work@${report.toVersion} (${workRoot})`);
    }
}

// Первый запуск: доктор окружения, регистрация автозапуска (вопрос в TTY / явный флаг) и передача
// управления watchdog. Повторно не спрашивает: признак — #system/autostart.json.
const noFirstRun = Boolean(process.env.WORK_NO_FIRST_RUN) && process.env.WORK_NO_FIRST_RUN !== '0' && process.env.WORK_NO_FIRST_RUN !== 'false';
if (!process.env.WORK_TEST && !noFirstRun && !process.env.NODE_TEST_CONTEXT) {
    try {
        const { maybeFirstRunAutostart } = await import('./scripts/autostart.mjs');
        const outcome = await maybeFirstRunAutostart({
            workRoot,
            cliArgs,
            interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
        });
        if (outcome?.handoff) {
            console.log(`[WORK] Сервер передаётся под надзор watchdog. Каталог: ${workRoot}`);
            process.exit(0);
        }
    }
    catch (e) {
        console.warn('[WORK] первый запуск:', e?.message || e);
    }
}

await import('./sources/work.js');
