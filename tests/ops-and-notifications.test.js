import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('скрипты запуска, watchdog, автозапуск и push-фильтрация', () => {
    it('корневые скрипты start/stop/autostart (.bat и .sh) присутствуют и отслеживаются в auto-updater', async () => {
        const root = path.resolve(import.meta.dirname, '..');
        for (const f of ['start.bat', 'stop.bat', 'autostart.bat', 'start.sh', 'stop.sh', 'autostart.sh', 'scripts/watchdog.mjs', 'scripts/autostart.mjs']) {
            assert.ok(fs.existsSync(path.join(root, f)), `файл ${f} должен существовать`);
        }
        const { isCoreEnginePath } = await import('../sources/host/auto-updater.js');
        for (const f of ['start.bat', 'stop.bat', 'autostart.bat', 'start.sh', 'stop.sh', 'autostart.sh', 'scripts/watchdog.mjs', 'scripts/autostart.mjs']) {
            assert.equal(isCoreEnginePath(f), true, `${f} должен обновляться как файл движка`);
        }
    });

    it('watchdog: backoff, resolveWorkPort из config.json и генератор systemd-юнита', async () => {
        const { backoffForAttempt, resolveWorkPort, pathsOf } = await import('../scripts/watchdog.mjs');
        const {
            buildSystemdUnit,
            buildCronLine,
            normalizeUpdateIntervalMinutes,
            extractAutostartUpdateInterval,
            resolveAutostartUpdateInterval,
        } = await import('../scripts/autostart.mjs');

        assert.equal(backoffForAttempt(0), 3000);
        assert.equal(backoffForAttempt(1), 5000);
        assert.equal(backoffForAttempt(10), 30000);

        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-wd-'));
        try {
            fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ PORT: 8123 }), 'utf8');
            assert.equal(resolveWorkPort(tmp, {}), 8123);
            const p = pathsOf(tmp);
            assert.ok(p.stoppedMarker.endsWith(path.join('#system', 'work.stopped')));
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }

        const unit = buildSystemdUnit({ nodePath: '/usr/bin/node', workRoot: '/opt/work' });
        assert.match(unit, /Restart=on-failure/);
        assert.match(unit, /ExecStart="\/usr\/bin\/node" "[^"]*watchdog\.mjs" --boot "--root=\/opt\/work"/, 'служба запускает watchdog, а не run.mjs напрямую');
        assert.match(unit, /Environment=WORK_NO_BROWSER=1/);
        assert.match(unit, /WantedBy=multi-user\.target/);

        const userUnit = buildSystemdUnit({ nodePath: '/usr/bin/node', workRoot: '/home/u/work', wantedBy: 'default.target' });
        assert.match(userUnit, /WantedBy=default\.target/, 'пользовательская служба включается в default.target');

        // Период проверки обновлений: systemd Environment= и cron-строка, переживают переустановку
        assert.equal(normalizeUpdateIntervalMinutes(''), null);
        assert.equal(normalizeUpdateIntervalMinutes(0), null);
        assert.equal(normalizeUpdateIntervalMinutes(-5), null);
        assert.equal(normalizeUpdateIntervalMinutes(0.4), 1);
        assert.equal(normalizeUpdateIntervalMinutes(99999), 1440);
        assert.equal(normalizeUpdateIntervalMinutes(15), 15);

        const envUnit = buildSystemdUnit({ nodePath: '/usr/bin/node', workRoot: '/opt/work', updateIntervalMinutes: 15 });
        assert.match(envUnit, /^Environment=WORK_UPDATE_INTERVAL_MINUTES=15$/m);
        assert.equal(extractAutostartUpdateInterval(envUnit), 15);
        assert.equal(buildSystemdUnit({ nodePath: '/usr/bin/node', workRoot: '/opt/work' }).includes('WORK_UPDATE_INTERVAL_MINUTES'), false);

        const cronLine = buildCronLine({
            nodePath: '/usr/bin/node',
            watchdogPath: '/opt/work/scripts/watchdog.mjs',
            workRoot: '/opt/work',
            updateIntervalMinutes: 5,
        });
        assert.match(cronLine, /^@reboot WORK_UPDATE_INTERVAL_MINUTES=5 "\/usr\/bin\/node" /);
        assert.equal(extractAutostartUpdateInterval(cronLine), 5);

        assert.equal(resolveAutostartUpdateInterval({ env: { WORK_UPDATE_INTERVAL_MINUTES: '7' }, previous: 15 }), 7);
        assert.equal(resolveAutostartUpdateInterval({ env: {}, previous: 15 }), 15, 'без env сохраняется прежний период');
        assert.equal(resolveAutostartUpdateInterval({ env: {}, previous: null }), null);
    });

    it('watchdog resolveEntryScript: пакет в node_modules новее поставки — запускается run.mjs пакета для синхронизации', async () => {
        const { resolveEntryScript } = await import('../scripts/watchdog.mjs');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-entry-'));
        try {
            const workRoot = path.join(tmp, 'work-data');
            const pkgRoot = path.join(tmp, 'node_modules', 'odant-work');
            const manifestFile = path.join(workRoot, '$server', '#system', 'package-manifest.json');
            fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
            fs.mkdirSync(pkgRoot, { recursive: true });
            fs.writeFileSync(path.join(workRoot, 'run.mjs'), '// local run\n', 'utf8');
            fs.writeFileSync(path.join(pkgRoot, 'run.mjs'), '// package run\n', 'utf8');
            fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ name: 'odant-work', version: '1.0.190' }), 'utf8');
            fs.writeFileSync(manifestFile, JSON.stringify({ version: '1.0.180' }), 'utf8');

            assert.equal(
                resolveEntryScript(workRoot, { pkgRoot }),
                path.join(pkgRoot, 'run.mjs'),
                'при расхождении версий запускается run.mjs пакета — он синхронизирует рабочую папку',
            );

            fs.writeFileSync(manifestFile, JSON.stringify({ version: '1.0.190' }), 'utf8');
            assert.equal(
                resolveEntryScript(workRoot, { pkgRoot }),
                path.join(workRoot, 'run.mjs'),
                'после синхронизации (версии совпали) запускается локальный run.mjs',
            );

            fs.rmSync(path.join(pkgRoot, 'package.json'), { force: true });
            assert.equal(
                resolveEntryScript(workRoot, { pkgRoot }),
                path.join(workRoot, 'run.mjs'),
                'без package.json пакета — прежний приоритет локального run.mjs',
            );
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('start.sh/stop.sh: управление пользовательской службой через systemctl --user с откатом на watchdog', () => {
        const root = path.resolve(import.meta.dirname, '..');
        const start = fs.readFileSync(path.join(root, 'start.sh'), 'utf8');
        const stop = fs.readFileSync(path.join(root, 'stop.sh'), 'utf8');
        for (const src of [start, stop]) {
            assert.match(src, /systemd\/user\/odant-work\.service/, 'пользовательский юнит ищется в XDG_CONFIG_HOME/~/.config');
            assert.match(src, /systemctl --user (start|is-active --quiet odant-work && systemctl --user stop) odant-work/);
            assert.match(src, /--(start|stop) "--root=\$WORK_DIR"/, 'есть откат на watchdog, если systemd --user недоступен');
        }
    });

    it('shouldNotifyTaskDone: не шлёт пуш на простой текстовый ответ («привет») без инструментов', async () => {
        const { shouldNotifyTaskDone, PUSH_DONE_MIN_MS } = await (async () => {
            await import('../sources/server/index.js');
            return import('../sources/modules/agent/session.js');
        })();
        const now = Date.now();
        const old = now - PUSH_DONE_MIN_MS - 5000;

        // Диалог «привет» без инструментов даже при долгом ответе (>20с) — НЕ задача для пуша
        const chatOnly = {
            runStartedAt: old,
            runStartItemCount: 0,
            body: {
                items: [
                    { id: '1', type: 'user', content: 'привет' },
                    { id: '2', type: 'assistant', content: 'Привет! Чем помочь?' },
                ],
            },
        };
        assert.equal(shouldNotifyTaskDone(chatOnly, {}, 0, now), false);

        // Быстрая задача с инструментом (<20с) — тоже не пушит (пользователь в диалоге)
        const fastWithTool = {
            runStartedAt: now - 3000,
            runStartItemCount: 0,
            body: {
                items: [
                    { id: '1', type: 'user', content: 'создай класс' },
                    { id: '2', type: 'assistant', tools: [{ name: 'create_class', status: 'ok' }], content: 'Готово' },
                ],
            },
        };
        assert.equal(shouldNotifyTaskDone(fastWithTool, {}, 0, now), false);

        // Долгая реальная задача с инструментами (>=20с) — пуш отправляется
        const realTask = {
            runStartedAt: old,
            runStartItemCount: 0,
            body: {
                items: [
                    { id: '1', type: 'user', content: 'проверь все файлы' },
                    { id: '2', type: 'assistant', tools: [{ name: 'ls', status: 'ok' }], content: 'Готово' },
                ],
            },
        };
        assert.equal(shouldNotifyTaskDone(realTask, {}, 0, now), true);

        // Вторая реплика в старой задаче, где в 1-м ходе когда-то были инструменты, но во 2-м — только текст
        const secondTurnTextOnly = {
            runStartedAt: old,
            runStartItemCount: 2,
            body: {
                items: [
                    { id: '1', type: 'user', content: 'сделай отчёт' },
                    { id: '2', type: 'assistant', tools: [{ name: 'query', status: 'ok' }], content: 'Сделано' },
                    { id: '3', type: 'user', content: 'спасибо' },
                    { id: '4', type: 'assistant', content: 'Пожалуйста!' },
                ],
            },
        };
        assert.equal(shouldNotifyTaskDone(secondTurnTextOnly, {}, 2, now), false);

        // Фоновая / плановая задача (>=20с) — пуш отправляется всегда
        assert.equal(shouldNotifyTaskDone(chatOnly, { scheduled: true }, 0, now), true);
    });

    it('tree.js: галка отключения скрыта на контейнере USERS и остаётся только у пользователей', () => {
        const treeSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/lib/tree/tree.js'), 'utf8');
        assert.match(treeSrc, /it\.DATA\?\.usersContainer\s*===\s*true/, 'контейнер USERS исключён из isToggleableUser');
    });

    it('file/$handler/class.js: читает e.ports[0] для work:is-task-visible и играет щелчок при chat.done', () => {
        const taskFormSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/class.js'), 'utf8');
        assert.match(taskFormSrc, /e\?\.ports\?\.\[0\]/, 'порт ответа SW читается из e.ports[0]');
        assert.match(taskFormSrc, /playTaskCompletionClick/, 'подключён звуковой щелчок завершения');
        assert.match(taskFormSrc, /setTaskPresence/, 'передаётся видимость задачи по WebSocket');
    });

    it('websocket: isTaskVisibleToUser отслеживает видимую задачу в сокетах пользователя', async () => {
        const { $server } = await import('../sources/server/server.js');
        const { isTaskVisibleToUser } = await import('../sources/host/websocket.js');
        const prev = $server.sessions;
        $server.sessions = {
            s1: {
                uid: 'U_PRES_1',
                sockets: {
                    w1: { ws: { readyState: 1 }, visibleTasks: new Set(['/PROJECTS/P1/task/1.task']) },
                    w2: { ws: { readyState: 3 }, visibleTasks: new Set(['/PROJECTS/P1/task/2.task']) },
                },
            },
        };
        try {
            assert.equal(isTaskVisibleToUser('U_PRES_1', '/PROJECTS/P1/task/1.task'), true);
            assert.equal(isTaskVisibleToUser('U_PRES_1', '/PROJECTS/P1/task/2.task'), false, 'закрытый сокет не считается');
            assert.equal(isTaskVisibleToUser('U_OTHER', '/PROJECTS/P1/task/1.task'), false);
        }
        finally {
            $server.sessions = prev;
        }
    });

    it('push.js: storePushSubscription дедуплицирует подписки одного устройства/браузера, сохраняя другие устройства', async () => {
        const { storePushSubscription, loadPushSubscriptions, removePushSubscription } = await import('../sources/host/push.js');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-push-'));
        const prevCwd = process.cwd();
        process.chdir(tmp);
        try {
            const uid = 'TESTUSER01';
            await storePushSubscription({
                session: { uid },
                post: { endpoint: 'https://push.test/old-desktop', deviceId: 'dev-desktop', keys: { p256dh: 'a', auth: 'b' } },
            });
            await storePushSubscription({
                session: { uid },
                post: { endpoint: 'https://push.test/phone', deviceId: 'dev-phone', keys: { p256dh: 'c', auth: 'd' } },
            });
            // Переподписка того же десктопного браузера с новым endpoint
            await storePushSubscription({
                session: { uid },
                post: {
                    endpoint: 'https://push.test/new-desktop',
                    replaceEndpoint: 'https://push.test/old-desktop',
                    deviceId: 'dev-desktop',
                    keys: { p256dh: 'e', auth: 'f' },
                },
            });
            const list = await loadPushSubscriptions(uid);
            assert.deepEqual(list.map(x => x.endpoint).sort(), ['https://push.test/new-desktop', 'https://push.test/phone']);

            await removePushSubscription({ session: { uid }, post: { endpoint: 'https://push.test/new-desktop' } });
            const after = await loadPushSubscriptions(uid);
            assert.deepEqual(after.map(x => x.endpoint), ['https://push.test/phone']);
        }
        finally {
            process.chdir(prevCwd);
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('user_settings_get / user_settings_save сохраняют настройки в профиле пользователя без прав BOSS и переживают Reset', async () => {
        const prevCwd = process.cwd();
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-uset-'));
        const root = path.resolve(import.meta.dirname, '..');
        const copyTreeFile = (rel) => {
            const src = path.join(root, rel);
            const dst = path.join(tmp, rel);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
        };
        process.chdir(tmp);
        try {
            copyTreeFile('$server/class.js');
            copyTreeFile('$server/$folder/class.js');
            copyTreeFile('$server/$folder/$class/class.js');
            copyTreeFile('$server/$folder/$class/$structure/class.js');
            copyTreeFile('$server/$folder/$class/$structure/$user/class.js');
            copyTreeFile('USERS/$user/class.js');
            fs.mkdirSync(path.join(tmp, 'USERS', 'U_TEST_1', '$user'), { recursive: true });
            fs.writeFileSync(path.join(tmp, 'USERS', 'U_TEST_1', '$user', 'class.js'), 'export default { label: "Тестов Иван", email: "t@x.ru" }\n', 'utf8');

            await import('../sources/server/index.js');
            const { $server } = await import('../sources/server/server.js');
            const { execItemMethod } = await import('../sources/host/http-server.js');
            $server.sessions = Object.create(null);
            globalThis.WORK ??= new $server();
            globalThis.WORK.reset();
            await globalThis.WORK.init;

            const uNode = await globalThis.WORK.get_item('/USERS/U_TEST_1');
            const session = { uid: 'U_TEST_1', $user: uNode, sockets: {}, csrf: 'tok' };
            const req = { method: 'POST', headers: { host: 'localhost:8001', origin: 'http://localhost:8001', 'x-work-csrf': 'tok' } };

            const initSettings = await execItemMethod(globalThis.WORK, 'user_settings_get', { session }, req);
            assert.deepEqual(initSettings, { chatSound: true, aiModel: '', pinnedUsers: [] });

            const saved = await execItemMethod(globalThis.WORK, 'user_settings_save', {
                session,
                post: { chatSound: false, aiModel: '/MODELS/Local/Qwen3' },
            }, req);
            assert.equal(saved.chatSound, false);
            assert.equal(saved.aiModel, '/MODELS/Local/Qwen3');

            const rawSaved = fs.readFileSync(path.join(tmp, 'USERS', 'U_TEST_1', '$user', 'class.js'), 'utf8');
            assert.match(rawSaved, /Тестов Иван/, 'основные поля профиля сохранились');
            assert.match(rawSaved, /chatSound:\s*false/);
            assert.match(rawSaved, /Qwen3/);

            const reloaded = await execItemMethod(globalThis.WORK, 'user_settings_get', { session }, req);
            assert.equal(reloaded.chatSound, false);
            assert.equal(reloaded.aiModel, '/MODELS/Local/Qwen3');
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK?.reset?.();
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
