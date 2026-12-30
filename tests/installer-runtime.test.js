import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    AUTOSTART_TYPES,
    runtimeBinDir,
    resolveNodeRuntime,
    resolveAutostartConfig,
    buildNodeJson,
    buildAutostartJson,
    planAutostartInstall,
    resolveOwnerAction,
    buildWinSwXml,
    extractWinSwUpdateInterval,
} from '../scripts/autostart.mjs';

/** Создать раскладку install_root/{bin,data} и вернуть workRoot=data. */
function makeLayout(nodeJson) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-inst-'));
    const root = path.join(tmp, 'ODANT-WORK');
    const bin = path.join(root, 'bin');
    const data = path.join(root, 'data');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(data, '#system'), { recursive: true });
    if (nodeJson !== undefined)
        fs.writeFileSync(path.join(bin, 'node.json'), JSON.stringify(nodeJson), 'utf8');
    return { tmp, root, bin, data };
}

describe('инсталлятор: рантайм node.json и виды автозапуска', () => {
    it('resolveNodeRuntime: private — nodeExe/nodeDir и PATH prepend', () => {
        const { tmp, bin, data } = makeLayout({ mode: 'private', channel: '26', version: '26.15.1', path: 'node/26.15.1' });
        try {
            const rt = resolveNodeRuntime(data, { PATH: '/usr/bin' });
            assert.equal(rt.mode, 'private');
            assert.equal(rt.version, '26.15.1');
            assert.equal(rt.nodeDir, path.join(bin, 'node', '26.15.1'));
            assert.equal(rt.nodeExe, path.join(rt.nodeDir, process.platform === 'win32' ? 'node.exe' : 'node'));
            assert.ok(rt.env.PATH.startsWith(rt.nodeDir + path.delimiter), 'каталог nodeprepend к PATH');
        }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });

    it('resolveNodeRuntime: system короткий путь — node из PATH, без инжекта', () => {
        const { tmp, data } = makeLayout({ mode: 'system', version: '26.1.0', path: 'node' });
        try {
            const rt = resolveNodeRuntime(data, { PATH: '/usr/bin' });
            assert.equal(rt.mode, 'system');
            assert.equal(rt.nodeExe, 'node');
            assert.equal(rt.nodeDir, null);
            assert.deepEqual(rt.env, {});
        }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });

    it('resolveNodeRuntime: system абсолютный путь — nodeExe и PATH каталога', () => {
        const abs = path.resolve('/opt/node/bin/node');
        const { tmp, data } = makeLayout({ mode: 'system', version: '26.1.0', path: abs });
        try {
            const rt = resolveNodeRuntime(data, { PATH: '/usr/bin' });
            assert.equal(rt.nodeExe, abs);
            assert.equal(rt.nodeDir, path.dirname(abs));
            assert.ok(rt.env.PATH.startsWith(path.dirname(abs) + path.delimiter));
        }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });

    it('resolveNodeRuntime: нет node.json (npm/npx) — прежнее поведение', () => {
        const { tmp, data } = makeLayout(undefined);
        try {
            const rt = resolveNodeRuntime(data, { PATH: '/usr/bin' });
            assert.equal(rt.mode, 'system');
            assert.equal(rt.nodeExe, 'node');
            assert.equal(rt.nodeDir, null);
            assert.deepEqual(rt.env, {});
        }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });

    it('runtimeBinDir: <workRoot>/../bin', () => {
        assert.equal(runtimeBinDir(path.resolve('/x/ODANT-WORK/data')), path.resolve('/x/ODANT-WORK/bin'));
    });

    it('buildNodeJson / buildAutostartJson: схема и timestamp', () => {
        const nj = buildNodeJson({ mode: 'private', channel: '26', version: '26.15.1', path: 'node/26.15.1', sha256: 'abc' });
        assert.equal(nj.mode, 'private');
        assert.equal(nj.channel, '26');
        assert.equal(nj.path, 'node/26.15.1');
        assert.equal(nj.sha256, 'abc');
        assert.ok(!Number.isNaN(Date.parse(nj.updatedAt)));

        const aj = buildAutostartJson({ type: 'service', wrapperPath: 'C:\\ODANT-WORK\\bin\\ODANT-WORK.exe', wrapperVersion: '2.15.0' });
        assert.equal(aj.type, 'service');
        assert.equal(aj.serviceName, 'ODANT-WORK');
        assert.equal(aj.taskName, 'ODANT-WORK');
        assert.equal(aj.wrapperVersion, '2.15.0');
        assert.ok(!Number.isNaN(Date.parse(aj.setAt)));
    });

    it('resolveAutostartConfig: чтение #system/autostart.json и null при отсутствии', () => {
        const { tmp, data } = makeLayout(undefined);
        try {
            assert.equal(resolveAutostartConfig(data), null);
            fs.writeFileSync(path.join(data, '#system', 'autostart.json'), JSON.stringify({ type: 'onlogon' }), 'utf8');
            assert.equal(resolveAutostartConfig(data).type, 'onlogon');
        }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });

    it('planAutostartInstall: ограничения прав и обёртки', () => {
        assert.deepEqual(AUTOSTART_TYPES, ['service', 'onstart', 'onlogon', 'run', 'none']);
        assert.equal(planAutostartInstall({ type: 'run', hasAdmin: false }).ok, true, 'HKCU Run доступен без администратора');
        assert.equal(planAutostartInstall({ type: 'service', hasAdmin: true, hasWrapper: true }).ok, true);
        assert.equal(planAutostartInstall({ type: 'service', hasAdmin: true, hasWrapper: false }).ok, false);
        assert.equal(planAutostartInstall({ type: 'service', hasAdmin: false, hasWrapper: true }).ok, false);
        assert.equal(planAutostartInstall({ type: 'onstart', hasAdmin: true }).ok, true);
        assert.equal(planAutostartInstall({ type: 'onstart', hasAdmin: false }).ok, false);
        assert.equal(planAutostartInstall({ type: 'onlogon', hasAdmin: false }).ok, true);
        assert.equal(planAutostartInstall({ type: 'none', hasAdmin: false }).ok, true);
        assert.equal(planAutostartInstall({ type: 'bogus' }).ok, false);
    });

    it('resolveOwnerAction: маршрутизация по владельцу для всех видов', () => {
        assert.equal(resolveOwnerAction({ config: { type: 'service' }, action: 'start' }).kind, 'service');
        assert.equal(resolveOwnerAction({ config: { type: 'onstart' }, action: 'stop' }).kind, 'task');
        assert.equal(resolveOwnerAction({ config: { type: 'onlogon' }, action: 'start' }).kind, 'task');
        assert.equal(resolveOwnerAction({ config: { type: 'none' }, action: 'start' }).kind, 'watchdog');
        assert.equal(resolveOwnerAction({ config: null, action: 'start' }).kind, 'watchdog');
        assert.equal(resolveOwnerAction({ config: { type: 'service' }, action: 'stop' }).action, 'stop');
    });

    it('buildWinSwXml: служба запускает watchdog --boot, env и recovery', () => {
        const xml = buildWinSwXml({
            nodeExe: 'C:\\ODANT-WORK\\bin\\node\\26.15.1\\node.exe',
            watchdogPath: 'C:\\ODANT-WORK\\data\\scripts\\watchdog.mjs',
            workRoot: 'C:\\ODANT-WORK\\data',
            nodeDir: 'C:\\ODANT-WORK\\bin\\node\\26.15.1',
            updateIntervalMinutes: 15,
        });
        assert.match(xml, /<executable>C:\\ODANT-WORK\\bin\\node\\26\.15\.1\\node\.exe<\/executable>/);
        assert.match(xml, /watchdog\.mjs" --boot "--root=C:\\ODANT-WORK\\data"/);
        assert.doesNotMatch(xml, /run\.mjs/, 'служба запускает watchdog, а не run.mjs напрямую');
        assert.match(xml, /<env name="PATH" value="C:\\ODANT-WORK\\bin\\node\\26\.15\.1;%PATH%"\/>/);
        assert.match(xml, /<env name="WORK_NO_BROWSER" value="1"\/>/);
        assert.match(xml, /<env name="WORK_UPDATE_INTERVAL_MINUTES" value="15"\/>/);
        assert.match(xml, /<startmode>Automatic<\/startmode>/);
        assert.match(xml, /<username>LocalSystem<\/username>/);
        assert.match(xml, /<onfailure action="restart"/);
        assert.equal(extractWinSwUpdateInterval(xml), 15);
    });

    it('buildWinSwXml: без периода — нет env WORK_UPDATE_INTERVAL_MINUTES', () => {
        const xml = buildWinSwXml({ nodeExe: 'node', watchdogPath: 'w.mjs', workRoot: '/w' });
        assert.equal(xml.includes('WORK_UPDATE_INTERVAL_MINUTES'), false);
        assert.equal(extractWinSwUpdateInterval(xml), null);
    });
});

describe('автообновление приватного Node-рантайма', () => {
    it('selectNodeRelease: максимальный патч pinned-мажора с win-x64-zip', async () => {
        const { selectNodeRelease, nodeZipName, parseShasums256, verifyNodeZip } = await import('../sources/host/auto-updater.js');
        const index = [
            { version: 'v26.15.1', files: ['win-x64-zip', 'osx-x64-tar'] },
            { version: 'v26.16.0', files: ['win-x64-zip'] },
            { version: 'v26.9.0', files: ['win-x64-zip'] },
            { version: 'v24.24.0', files: ['win-x64-zip'] },
            { version: 'v27.0.0', files: ['win-x64-zip'] },
            { version: 'v26.20.0', files: ['osx-x64-tar'] }, // без win-x64-zip — не берём
        ];
        const rel = selectNodeRelease(index, '26');
        assert.equal(rel.version, 'v26.16.0');
        assert.equal(rel.zip, 'node-v26.16.0-win-x64.zip');
        assert.equal(nodeZipName('v26.16.0'), 'node-v26.16.0-win-x64.zip');
        assert.equal(selectNodeRelease(index, '99'), null);

        const sums = parseShasums256('abc  node-v26.16.0-win-x64.zip\n'); // невалидный hex — игнор
        assert.deepEqual(sums, {});
        const sha = 'a'.repeat(64);
        const sums2 = parseShasums256(`${sha}  node-v26.16.0-win-x64.zip\n`);
        assert.equal(sums2['node-v26.16.0-win-x64.zip'], sha);
        assert.equal(verifyNodeZip(Buffer.from('x'), sha), false);
    });

    it('checkAndApplyNodeRuntimeUpdate: патч применяется, node.json переключается, reregister вызван', async () => {
        const crypto = await import('node:crypto');
        const { checkAndApplyNodeRuntimeUpdate } = await import('../sources/host/auto-updater.js');
        const { tmp, bin, data } = makeLayout({ mode: 'private', channel: '26', version: '26.15.1', path: 'node/26.15.1' });
        try {
            const zipData = Buffer.from('fake-zip-content');
            const sha = crypto.createHash('sha256').update(zipData).digest('hex');
            const fetchImpl = async (url) => {
                if (url.endsWith('/index.json'))
                    return { ok: true, json: async () => [{ version: 'v26.16.0', files: ['win-x64-zip'] }, { version: 'v26.15.1', files: ['win-x64-zip'] }] };
                if (url.endsWith('.zip'))
                    return { ok: true, arrayBuffer: async () => zipData };
                if (url.endsWith('SHASUMS256.txt'))
                    return { ok: true, text: async () => `${sha}  node-v26.16.0-win-x64.zip\n` };
                return { ok: false, status: 404 };
            };
            const extractZipImpl = async (buf, targetDir) => {
                fs.mkdirSync(targetDir, { recursive: true });
                fs.writeFileSync(path.join(targetDir, 'node.exe'), 'x');
            };
            const spawnCalls = [];
            const spawnImpl = (exe, args) => { spawnCalls.push(args); return { unref() {} }; };

            const res = await checkAndApplyNodeRuntimeUpdate({ workRoot: data, fetchImpl, extractZipImpl, spawnImpl });
            assert.equal(res.updated, true);
            assert.equal(res.version, '26.16.0');
            assert.equal(res.previousVersion, '26.15.1');
            assert.equal(res.sha256, sha);

            const cfg = JSON.parse(fs.readFileSync(path.join(bin, 'node.json'), 'utf8'));
            assert.equal(cfg.version, '26.16.0');
            assert.equal(cfg.path, 'node/26.16.0');
            assert.ok(fs.existsSync(path.join(bin, 'node', '26.16.0', 'node.exe')));
            assert.ok(spawnCalls.some(a => a.includes('reregister')), 'вызван autostart.mjs reregister');
        }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });

    it('checkAndApplyNodeRuntimeUpdate: system/нет файла — пропуск; актуальная версия — no-op', async () => {
        const { checkAndApplyNodeRuntimeUpdate } = await import('../sources/host/auto-updater.js');
        const sys = makeLayout({ mode: 'system', version: '26.15.1', path: 'node' });
        try {
            const res = await checkAndApplyNodeRuntimeUpdate({ workRoot: sys.data, fetchImpl: async () => { throw new Error('не должен звать сеть'); } });
            assert.equal(res.skipped, true);
        }
        finally { fs.rmSync(sys.tmp, { recursive: true, force: true }); }

        const none = makeLayout(undefined);
        try {
            const res = await checkAndApplyNodeRuntimeUpdate({ workRoot: none.data });
            assert.equal(res.skipped, true);
        }
        finally { fs.rmSync(none.tmp, { recursive: true, force: true }); }

        const cur = makeLayout({ mode: 'private', channel: '26', version: '26.16.0', path: 'node/26.16.0' });
        try {
            const fetchImpl = async (url) => url.endsWith('/index.json')
                ? { ok: true, json: async () => [{ version: 'v26.16.0', files: ['win-x64-zip'] }] }
                : { ok: false, status: 404 };
            const res = await checkAndApplyNodeRuntimeUpdate({ workRoot: cur.data, fetchImpl });
            assert.equal(res.updated, false);
            assert.equal(res.latestVersion, 'v26.16.0');
        }
        finally { fs.rmSync(cur.tmp, { recursive: true, force: true }); }
    });

    it('BOM-терпимость: node.json/autostart.json с UTF-8 BOM читаются (PowerShell 5.1)', async () => {
        const { readJsonTolerant } = await import('../scripts/runtime-config.mjs');
        const { tmp, bin, data } = makeLayout(undefined);
        try {
            const nj = { mode: 'private', channel: '26', version: '26.15.1', path: 'node/26.15.1' };
            fs.writeFileSync(path.join(bin, 'node.json'), '\uFEFF' + JSON.stringify(nj), 'utf8');
            const rt = resolveNodeRuntime(data, { PATH: '/usr/bin' });
            assert.equal(rt.mode, 'private', 'BOM не должен ломать резолв рантайма');
            assert.equal(rt.version, '26.15.1');

            fs.writeFileSync(path.join(data, '#system', 'autostart.json'), '\uFEFF' + JSON.stringify({ type: 'service' }), 'utf8');
            assert.equal(resolveAutostartConfig(data).type, 'service');
            assert.equal(readJsonTolerant(path.join(bin, 'node.json')).mode, 'private');
            assert.equal(readJsonTolerant(path.join(bin, 'absent.json')), null);
        }
        finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    });
});

describe('корневые .bat: резолв приватного node и маршрутизация', () => {
    it('start/stop/autostart.bat зовут autostart.mjs и резолвят bin/node/current', () => {
        const root = path.resolve(import.meta.dirname, '..');
        const start = fs.readFileSync(path.join(root, 'start.bat'), 'utf8');
        const stop = fs.readFileSync(path.join(root, 'stop.bat'), 'utf8');
        const autostart = fs.readFileSync(path.join(root, 'autostart.bat'), 'utf8');
        for (const src of [start, stop, autostart]) {
            assert.match(src, /bin\\node\\current\\node\.exe/, 'резолв приватного node через junction current');
            assert.match(src, /autostart\.mjs/, 'маршрутизация через scripts/autostart.mjs');
        }
        assert.match(start, /"%NODE_EXE%" "%AS_SCRIPT%" start/, 'start.bat зовут autostart.mjs start');
        assert.match(stop, /"%NODE_EXE%" "%AS_SCRIPT%" stop/, 'stop.bat зовут autostart.mjs stop');
    });

    it('scripts/runtime-config.mjs отслеживается автообновлением как файл движка', async () => {
        const { isCoreEnginePath } = await import('../sources/host/auto-updater.js');
        assert.equal(isCoreEnginePath('scripts/runtime-config.mjs'), true, 'общий резолвер должен синхронизироваться автообновлением');
    });
});

describe('bootstrap.ps1: статические ловушки PowerShell 5.1', () => {
    const buf = fs.readFileSync(path.resolve(import.meta.dirname, '../installer/windows/inno_setup/bootstrap.ps1'));

    it('UTF-8 BOM на месте (кириллица парсится PS 5.1)', () => {
        assert.ok(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF, 'bootstrap.ps1 должен начинаться с UTF-8 BOM');
    });

    it('протокол прогресса несёт phase; распаковка Node через ZipFile, не Expand-Archive', () => {
        const text = buf.toString('utf8');
        const code = text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
        assert.match(text, /phase=\$phase/, 'progress.ini должен нести фазу шага');
        assert.match(text, /Set-Phase/, 'фазы выставляются на границах обработки');
        assert.doesNotMatch(code, /Expand-Archive/, 'Expand-Archive PS 5.1 медленный — использовать .NET ZipFile');
        assert.match(code, /ZipFile\]::ExtractToDirectory/, 'распаковка Node-zip через .NET ZipFile');
    });

    it('страница готовности перечисляет параметры установки в обоих режимах', () => {
        const iss = fs.readFileSync(path.resolve(import.meta.dirname, '../installer/windows/inno_setup/work.iss'), 'utf8');
        assert.match(iss, /function UpdateReadyMemo/, 'сводка параметров на «Всё готово к установке»');
        assert.match(iss, /Режим установки:/, 'сводка включает режим установки');
        assert.match(iss, /Источник Node\.js/, 'сводка включает источник Node');
        assert.match(iss, /Автозапуск:/, 'сводка включает вид автозапуска');
        assert.doesNotMatch(iss, /install_root/, 'в UI — фактический путь установки, не абстрактный install_root');
        assert.match(iss, /Result := RemoveBackslashUnlessRoot\(WizardForm\.DirEdit\.Text\)/, 'путь из DirEdit: {app} в InitializeWizard ещё не инициализирован');
    });

    it('повтор: stop-гейт по коду, tee autostart и первого старта в activity.log', () => {
        const text = buf.toString('utf8');
        assert.match(text, /stop не освободил порт/, 'повторный stop при занятом порте');
        assert.match(text, /не удалось остановить предыдущий экземпляр/, 'гейт до перезаписи заблокированных файлов');
        assert.match(text, /autostart @asArgs 2>&1/, 'вывод autostart.mjs в живом логе');
        assert.match(text, /watchdog --start "--root=\$data" 2>&1/, 'вывод первого старта в живом логе');
        assert.match(text, /первый старт сервера не подтверждён/, 'код первого старта проверяется');
    });

    it('лог/прогресс: sharing-конфликт с читателем Inno гасится ретраем записи', () => {
        const text = buf.toString('utf8');
        assert.match(text, /catch \[System\.IO\.IOException\]/, 'ретрай записи при IOException');
        assert.match(text, /Invoke-IOWithRetry \{ \[IO\.File\]::AppendAllText/, 'AppendAllText под ретраем');
        assert.match(text, /Invoke-IOWithRetry \{\s*\[IO\.File\]::WriteAllText/, 'запись progress.ini под ретраем');
        const iss = fs.readFileSync(path.resolve(import.meta.dirname, '../installer/windows/inno_setup/work.iss'), 'utf8');
        assert.match(iss, /LoadStringFromFile\(ProgressPath/, 'проверенное чтение прогресса');
    });

    it('WinSW 2.x без refresh: repeat через stop/uninstall/install; bootstrap снимает прежнюю регистрацию', () => {
        const as = fs.readFileSync(path.resolve(import.meta.dirname, '../scripts/autostart.mjs'), 'utf8');
        assert.doesNotMatch(as, /\['refresh'\]/, 'WinSW 2.x не знает команду refresh');
        assert.match(as, /runCmd\(wrapper, \['uninstall'\]\)/, 'повтор службы через uninstall');
        const text = buf.toString('utf8');
        assert.match(text, /pre-uninstall/, 'bootstrap снимает прежнюю регистрацию до install');
        assert.match(text, /sc\.exe query ODANT-WORK/, 'детект службы по факту регистрации в SCM');
        assert.match(text, /\$prevWrapper uninstall/, 'служба снимается обёрткой');
        assert.match(text, /sc\.exe delete ODANT-WORK/, 'fallback снятия службы через SCM');
        assert.match(text, /schtasks\.exe \/Delete \/TN ODANT-WORK \/F/, 'задача снимается Планировщиком');
    });

    it('повтор с тем же видом автозапуска и существующей регистрацией: переустановка пропускается', () => {
        const text = buf.toString('utf8');
        assert.match(text, /skipAutostart/, 'условие пропуска переустановки autostart');
        assert.match(text, /переустановка пропускается/, 'лог о пропуске');
        assert.match(text, /prevNodeMode/, 'смена источника Node отменяет пропуск для службы');
        assert.match(text, /metaDir/, 'конфиг ищется в метапапке $…/#system');
    });

    it('в строках нет $var: без фигурных скобок (InvalidVariableReferenceWithDrive)', () => {
        // PS трактует "$what:" как drive-qualified переменную и роняет ВЕСЬ скрипт на этапе парсинга.
        const strings = buf.toString('utf8').match(/"(?:[^"`]|`.)*"/g) || [];
        const bad = [];
        for (const s of strings) {
            const m = s.match(/\$(?!(?:env|script|global|local|private|using):)[A-Za-z_]\w*:/g);
            if (m) bad.push(...m);
        }
        assert.deepEqual(bad, [], 'перед двоеточием нужна ${...}-форма: ' + bad.join(', '));
    });
});
