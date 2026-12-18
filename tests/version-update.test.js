import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    DEFAULT_CHECK_INTERVAL_MS,
    DEFAULT_CHECK_INTERVAL_MINUTES,
    MAX_CHECK_INTERVAL_MINUTES,
    normalizeCheckIntervalMinutes,
    resolveCheckInterval,
    resolveCheckIntervalMs,
    getEffectiveCheckInterval,
    loadAutoUpdateState,
    saveAutoUpdateState,
    getRunningVersion,
    getVersionStatus,
    checkForNpmUpdates,
    checkAndApplyNpmUpdate,
    startAutoUpdateDaemon,
    stopAutoUpdateDaemon,
} from '../sources/host/auto-updater.js';
import { MEMBERS } from '../sources/server/access/gateway.js';
import { $server } from '../sources/server/server.js';

describe('Версия WORK на ноде, 10-минутная проверка npm и обновление с перезапуском', () => {
    it('DEFAULT_CHECK_INTERVAL_MS равен 10 минутам', () => {
        assert.equal(DEFAULT_CHECK_INTERVAL_MS, 10 * 60_000);
        assert.equal(DEFAULT_CHECK_INTERVAL_MINUTES, 10);
        assert.equal(MAX_CHECK_INTERVAL_MINUTES, 1440);
    });

    it('периодичность: нормализация, WORK_UPDATE_INTERVAL_MINUTES и состояние auto-update.json', async () => {
        assert.equal(normalizeCheckIntervalMinutes(undefined), 10);
        assert.equal(normalizeCheckIntervalMinutes(0), 10);
        assert.equal(normalizeCheckIntervalMinutes(-5), 10);
        assert.equal(normalizeCheckIntervalMinutes(0.4), 1);
        assert.equal(normalizeCheckIntervalMinutes(30), 30);
        assert.equal(normalizeCheckIntervalMinutes(99999), MAX_CHECK_INTERVAL_MINUTES);

        assert.equal(resolveCheckIntervalMs({ checkIntervalMinutes: 30 }), 30 * 60_000);
        assert.equal(resolveCheckIntervalMs({ checkIntervalMinutes: 30, env: { WORK_UPDATE_INTERVAL_MINUTES: '5' } }), 5 * 60_000);
        assert.equal(resolveCheckIntervalMs({ intervalMs: 600_000, env: { WORK_UPDATE_INTERVAL_MINUTES: '5' } }), 600_000);
        assert.equal(resolveCheckIntervalMs({ checkIntervalMinutes: 0 }), DEFAULT_CHECK_INTERVAL_MS);

        // Источник действующего периода: явный intervalMs → env → состояние → дефолт
        assert.deepEqual(resolveCheckInterval({ intervalMs: 600_000, checkIntervalMinutes: 30, env: { WORK_UPDATE_INTERVAL_MINUTES: '5' } }),
            { minutes: 10, ms: 600_000, source: 'explicit' });
        assert.deepEqual(resolveCheckInterval({ checkIntervalMinutes: 30, env: { WORK_UPDATE_INTERVAL_MINUTES: '5' } }),
            { minutes: 5, ms: 5 * 60_000, source: 'env' });
        assert.deepEqual(resolveCheckInterval({ checkIntervalMinutes: 30 }),
            { minutes: 30, ms: 30 * 60_000, source: 'state' });
        assert.deepEqual(resolveCheckInterval({ checkIntervalMinutes: 10, hasStateInterval: false }),
            { minutes: 10, ms: 10 * 60_000, source: 'default' });
        assert.deepEqual(resolveCheckInterval({ checkIntervalMinutes: 0, hasStateInterval: true }),
            { minutes: 10, ms: 10 * 60_000, source: 'default' });

        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-interval-'));
        try {
            // Файла состояния нет — действует дефолт
            assert.deepEqual(getEffectiveCheckInterval(tmp, { env: {} }), { minutes: 10, ms: 600_000, source: 'default' });

            // Старое состояние с checkIntervalHours (его писал updater_configure) читается как минуты
            fs.mkdirSync(path.join(tmp, '#system'), { recursive: true });
            fs.writeFileSync(path.join(tmp, '#system', 'auto-update.json'), JSON.stringify({ checkIntervalHours: 2 }), 'utf8');
            assert.equal(loadAutoUpdateState(tmp).checkIntervalMinutes, 120);
            assert.deepEqual(getEffectiveCheckInterval(tmp, { env: {} }), { minutes: 120, ms: 120 * 60_000, source: 'state' });

            // env перекрывает состояние
            assert.deepEqual(getEffectiveCheckInterval(tmp, { env: { WORK_UPDATE_INTERVAL_MINUTES: '5' } }), { minutes: 5, ms: 300_000, source: 'env' });

            // Повреждённое значение в файле → дефолт с источником default
            fs.writeFileSync(path.join(tmp, '#system', 'auto-update.json'), JSON.stringify({ checkIntervalMinutes: 0 }), 'utf8');
            assert.deepEqual(getEffectiveCheckInterval(tmp, { env: {} }), { minutes: 10, ms: 600_000, source: 'default' });

            // Сохранение минут убирает устаревшее поле часов
            saveAutoUpdateState({ checkIntervalMinutes: 45 }, tmp);
            const saved = JSON.parse(fs.readFileSync(path.join(tmp, '#system', 'auto-update.json'), 'utf8'));
            assert.equal(saved.checkIntervalMinutes, 45);
            assert.equal(saved.checkIntervalHours, undefined);
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('updater_status показывает действующий период и источник, updater_configure валидирует значения', async () => {
        const { LICENSE_METHODS } = await import('../sources/modules/license/index.js');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-upd-cfg-'));
        const prevCwd = process.cwd();
        const prevEnv = process.env.WORK_UPDATE_INTERVAL_MINUTES;
        delete process.env.WORK_UPDATE_INTERVAL_MINUTES;
        process.chdir(tmp);
        try {
            let st = await LICENSE_METHODS.updater_status.fn({});
            assert.equal(st.checkIntervalMinutes, 10);
            assert.equal(st.checkIntervalSource, 'default');
            assert.equal(st.configuredCheckIntervalMinutes, 10);

            const saved = await LICENSE_METHODS.updater_configure.fn({ post: { checkIntervalMinutes: 45 } });
            assert.equal(saved.checkIntervalMinutes, 45);
            assert.equal(saved.checkIntervalSource, 'state');
            assert.equal(saved.configuredCheckIntervalMinutes, 45);
            assert.equal(loadAutoUpdateState(tmp).checkIntervalMinutes, 45);

            st = await LICENSE_METHODS.updater_status.fn({});
            assert.equal(st.checkIntervalMinutes, 45);
            assert.equal(st.checkIntervalSource, 'state');

            process.env.WORK_UPDATE_INTERVAL_MINUTES = '5';
            st = await LICENSE_METHODS.updater_status.fn({});
            assert.equal(st.checkIntervalMinutes, 5);
            assert.equal(st.checkIntervalSource, 'env');
            assert.equal(st.configuredCheckIntervalMinutes, 45);
            delete process.env.WORK_UPDATE_INTERVAL_MINUTES;

            await LICENSE_METHODS.updater_configure.fn({ post: { checkIntervalHours: 2 } });
            assert.equal(loadAutoUpdateState(tmp).checkIntervalMinutes, 120);

            for (const bad of [0, -1, 1441, 'abc', '', null, true]) {
                await assert.rejects(
                    () => LICENSE_METHODS.updater_configure.fn({ post: { checkIntervalMinutes: bad } }),
                    /checkIntervalMinutes/,
                );
            }
            for (const bad of [0, -2, 25, 'abc', '', null]) {
                await assert.rejects(
                    () => LICENSE_METHODS.updater_configure.fn({ post: { checkIntervalHours: bad } }),
                    /checkIntervalHours/,
                );
            }
            assert.equal(loadAutoUpdateState(tmp).checkIntervalMinutes, 120);
        }
        finally {
            process.chdir(prevCwd);
            if (prevEnv === undefined) delete process.env.WORK_UPDATE_INTERVAL_MINUTES;
            else process.env.WORK_UPDATE_INTERVAL_MINUTES = prevEnv;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('демон пересчитывает период после проверки и при изменении состояния, stopAutoUpdateDaemon его останавливает', async (t) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-daemon-period-'));
        let calls = 0;
        const fetchImpl = async () => {
            calls++;
            return new Response(JSON.stringify({
                version: '1.0.81',
                dist: { tarball: 'https://example.invalid/odant-work-1.0.81.tgz', shasum: '' },
            }), { status: 200 });
        };
        const flush = () => new Promise(resolve => setImmediate(resolve));
        try {
            fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'odant-work', version: '1.0.79' }), 'utf8');
            t.mock.timers.enable({ apis: ['setTimeout'] });
            startAutoUpdateDaemon({ rootDir: tmp, runOnStart: false, fetchImpl, stateWatchIntervalMs: 0 });

            // Дефолтные 10 минут: через 9 минут проверки ещё не было
            t.mock.timers.tick(9 * 60_000);
            await flush();
            assert.equal(calls, 0);

            // Сохранение нового периода пересоздаёт таймер: 1 минута срабатывает сразу, не дожидаясь 10
            saveAutoUpdateState({ checkIntervalMinutes: 1 }, tmp);
            t.mock.timers.tick(60_000);
            await flush();
            assert.equal(calls, 1);

            // После остановки тиков больше нет
            stopAutoUpdateDaemon();
            t.mock.timers.tick(10 * 60_000);
            await flush();
            assert.equal(calls, 1);
        }
        finally {
            stopAutoUpdateDaemon();
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('ручная правка auto-update.json пересоздаёт таймер, только если период изменился', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-daemon-watch-'));
        const realSetTimeout = globalThis.setTimeout;
        const realClearTimeout = globalThis.clearTimeout;
        const scheduled = [];
        globalThis.setTimeout = (fn, ms) => {
            const handle = { ms, cleared: false, unref() { return this; }, ref() { return this; } };
            scheduled.push(handle);
            return handle;
        };
        globalThis.clearTimeout = (handle) => {
            if (handle && typeof handle === 'object' && 'cleared' in handle)
                handle.cleared = true;
            else
                realClearTimeout(handle);
        };
        const sleep = ms => new Promise(resolve => realSetTimeout(resolve, ms));
        try {
            fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'odant-work', version: '1.0.79' }), 'utf8');
            saveAutoUpdateState({ checkIntervalMinutes: 10 }, tmp);
            startAutoUpdateDaemon({ rootDir: tmp, runOnStart: false, fetchImpl: async () => { throw new Error('not expected'); }, stateWatchIntervalMs: 10 });
            const first = scheduled.at(-1);
            assert.equal(first.ms, 10 * 60_000);

            // Изменение постороннего поля мимо saveAutoUpdateState не должно сбивать таймер
            const statePath = path.join(tmp, '#system', 'auto-update.json');
            const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
            raw.lastCheckAt = Date.now();
            fs.writeFileSync(statePath, JSON.stringify(raw, null, 2), 'utf8');
            await sleep(60);
            assert.equal(first.cleared, false);

            // Внешняя правка периода (мимо saveAutoUpdateState) подхватывается слежением за файлом
            raw.checkIntervalMinutes = 2;
            fs.writeFileSync(statePath, JSON.stringify(raw, null, 2), 'utf8');
            let rescheduled = false;
            for (let i = 0; i < 30; i++) {
                await sleep(20);
                const last = scheduled.at(-1);
                if (last.ms === 2 * 60_000) { rescheduled = true; break; }
            }
            assert.equal(rescheduled, true, 'таймер пересоздан на новый период 2 минуты');
            assert.equal(first.cleared, true);
        }
        finally {
            stopAutoUpdateDaemon();
            globalThis.setTimeout = realSetTimeout;
            globalThis.clearTimeout = realClearTimeout;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('getRunningVersion запоминает стартовую версию процесса даже после обновления файлов на диске', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-ver-'));
        try {
            fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'odant-work', version: '1.0.79' }), 'utf8');
            assert.equal(getRunningVersion(tmp), '1.0.79');

            const st0 = getVersionStatus({ rootDir: tmp });
            assert.equal(st0.runningVersion, '1.0.79');
            assert.equal(st0.diskVersion, '1.0.79');
            assert.equal(st0.updateAvailable, false);

            // Имитируем проверку npm (вышла 1.0.80)
            const checkRes = await checkForNpmUpdates({
                rootDir: tmp,
                fetchImpl: async () => new Response(JSON.stringify({
                    version: '1.0.80',
                    dist: { tarball: 'https://example.invalid/odant-work-1.0.80.tgz', shasum: '' },
                }), { status: 200 }),
            });
            assert.equal(checkRes.updateAvailable, true);
            assert.equal(checkRes.diskNeedsUpdate, true);
            assert.equal(checkRes.latestVersion, '1.0.80');

            const st1 = getVersionStatus({ rootDir: tmp });
            assert.equal(st1.runningVersion, '1.0.79');
            assert.equal(st1.latestVersion, '1.0.80');
            assert.equal(st1.updateAvailable, true);
            assert.equal(st1.needsDownload, true);

            // Если файлы на диске уже обновлены до 1.0.80, но процесс ещё не перезапущен
            fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'odant-work', version: '1.0.80' }), 'utf8');
            const st2 = getVersionStatus({ rootDir: tmp });
            assert.equal(st2.runningVersion, '1.0.79');
            assert.equal(st2.diskVersion, '1.0.80');
            assert.equal(st2.updateAvailable, true);
            assert.equal(st2.needsDownload, false);

            const applyOnDisk = await checkAndApplyNpmUpdate({
                rootDir: tmp,
                fetchImpl: async () => new Response(JSON.stringify({
                    version: '1.0.80',
                    dist: { tarball: 'https://example.invalid/should-not-download.tgz', shasum: '' },
                }), { status: 200 }),
            });
            assert.equal(applyOnDisk.updated, true);
            assert.equal(applyOnDisk.alreadyOnDisk, true);
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('startAutoUpdateDaemon по умолчанию только проверяет npm без перезаписи файлов на диске', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-daemon-'));
        let timer = null;
        try {
            fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'odant-work', version: '1.0.79' }), 'utf8');
            const seenUrls = [];
            const mockFetch = async (url) => {
                seenUrls.push(String(url));
                return new Response(JSON.stringify({
                    version: '1.0.81',
                    dist: { tarball: 'https://example.invalid/odant-work-1.0.81.tgz', shasum: '' },
                }), { status: 200 });
            };
            timer = startAutoUpdateDaemon({
                rootDir: tmp,
                intervalMs: 600_000,
                runOnStart: false,
                fetchImpl: mockFetch,
            });
            assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).version, '1.0.79');

            await checkForNpmUpdates({ rootDir: tmp, fetchImpl: mockFetch });
            assert.equal(seenUrls.length, 1);
            assert.ok(seenUrls[0].endsWith('/odant-work/latest'));
            assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).version, '1.0.79');
            assert.equal(getVersionStatus({ rootDir: tmp }).latestVersion, '1.0.81');
        }
        finally {
            if (timer) clearInterval(timer);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('форма «Система → Лицензия» содержит поле периода проверки обновлений (1–1440 мин)', () => {
        const licenseFormSrc = fs.readFileSync(
            path.resolve('$server/$folder/$class/$structure/$server/handlers/pages/form/system/license/$handler/class.js'),
            'utf8',
        );
        assert.ok(licenseFormSrc.includes("fetch('updater_status')"), 'форма читает действующий период и источник');
        assert.ok(licenseFormSrc.includes("fetch('updater_configure'"), 'форма сохраняет период через updater_configure');
        assert.match(licenseFormSrc, /type="number"[^>]*min="1"[^>]*max="1440"/);
        assert.ok(licenseFormSrc.includes('Обновления WORK'));
    });

    it('gateway.js, $server и folder.js: version_status, version_update_restart и защита от не-BOSS', async () => {
        assert.ok(MEMBERS.version_status, 'version_status зарегистрирован в gateway.js');
        assert.ok(MEMBERS.version_update_restart, 'version_update_restart зарегистрирован в gateway.js');
        assert.ok(MEMBERS.restart_server, 'restart_server зарегистрирован в gateway.js');

        const serverSrc = fs.readFileSync(path.resolve('sources/server/server.js'), 'utf8');
        assert.ok(serverSrc.includes('async version_status('));
        assert.ok(serverSrc.includes('async version_update_restart('));
        assert.ok(serverSrc.includes("path.join(rootDir, 'run.mjs')"), 'перезапуск учитывает обновлённый run.mjs в рабочей папке');

        const folderSrc = fs.readFileSync(path.resolve('sources/client/folder.js'), 'utf8');
        assert.ok(folderSrc.includes("method === 'version_status'"));
        assert.ok(folderSrc.includes("method === 'version_update_restart'"));

        const nodeSrc = fs.readFileSync(path.resolve('$server/$folder/lib/node/node.js'), 'utf8');
        assert.ok(nodeSrc.includes("this.$item.fetch('version_update_restart', {}, {})"), 'обновление вызывается POST-ом как restart_server');
        assert.ok(nodeSrc.includes('_restartWithOverlay('), 'обновление и перезапуск используют единый оверлей перезагрузки');

        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-srv-ver-'));
        try {
            fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'odant-work', version: '1.0.79' }), 'utf8');
            const fakeServer = Object.create($server.prototype);
            Object.defineProperty(fakeServer, 'dir', { value: tmp, configurable: true });
            fakeServer.roles = async (p) => (p?.session?.uid === 'BOSS_1' ? ['BOSS'] : ['USER']);

            const stBoss = await fakeServer.version_status({ session: { uid: 'BOSS_1' } });
            assert.equal(stBoss.runningVersion, '1.0.79');
            assert.equal(stBoss.canUpdate, true);

            const stUser = await fakeServer.version_status({ session: { uid: 'USER_1' } });
            assert.equal(stUser.runningVersion, '1.0.79');
            assert.equal(stUser.canUpdate, false);

            await assert.rejects(
                () => fakeServer.version_update_restart({ session: { uid: 'USER_1' } }),
                /Доступ запрещён/
            );
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
