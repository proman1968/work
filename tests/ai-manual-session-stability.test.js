import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('ИИ в ручном режиме, автовосстановление сессии и защита от зависаний', () => {
    it('Блок 1: getAiAvailability различает отсутствие моделей, disabled и runtime-ошибку, сбрасывается после recovery', async () => {
        await import('../sources/reactor.js');
        const {
            getAiAvailability,
            recordAiRuntimeError,
            clearAiRuntimeError,
            invalidateAiAvailabilityCache,
        } = await import('../sources/modules/agent/index.js');

        const prevWork = globalThis.WORK;
        try {
            const broadcastEvents = [];
            const activeModel = {
                id: 'TestModel',
                path: '/MODELS/TestProv/TestModel',
                DATA: { label: 'TestModel', capabilities: ['chat'], aiActive: true },
                capabilities: ['chat'],
                aiActive: true,
                init: Promise.resolve(),
                streamChat: async function* () {},
            };
            const disabledModel = {
                id: 'OffModel',
                path: '/MODELS/TestProv/OffModel',
                DATA: { label: 'OffModel', disabled: true, capabilities: ['chat'], aiActive: false },
                capabilities: ['chat'],
                aiActive: false,
                init: Promise.resolve(),
                streamChat: async function* () {},
            };
            // Встроенная Local-модель с холодным движком: streamChat сам поднимет backend,
            // поэтому недоступный порт в статусе не должен блокировать запуск задачи.
            const autoLocalModel = {
                id: 'LocalModel',
                path: '/MODELS/TestProv/LocalModel',
                DATA: { label: 'LocalModel', capabilities: ['chat'], aiActive: true, protocol: 'local', baseUrl: 'http://127.0.0.1:1/v1' },
                protocol: 'local',
                baseUrl: 'http://127.0.0.1:1/v1',
                capabilities: ['chat'],
                aiActive: true,
                init: Promise.resolve(),
                streamChat: async function* () {},
            };
            const prov = {
                id: 'TestProv',
                path: '/MODELS/TestProv',
                DATA: { label: 'TestProv' },
                init: Promise.resolve(),
                items: Promise.resolve([activeModel, disabledModel, autoLocalModel]),
            };
            activeModel.parent = prov;
            disabledModel.parent = prov;
            autoLocalModel.parent = prov;
            const modelsContainer = {
                id: 'MODELS',
                path: '/MODELS',
                DATA: { modelsContainer: true },
                init: Promise.resolve(),
                items: Promise.resolve([prov]),
            };

            const itemMap = new Map([
                ['/MODELS', modelsContainer],
                ['/MODELS/TestProv/TestModel', activeModel],
                ['/MODELS/TestProv/OffModel', disabledModel],
                ['/MODELS/TestProv/LocalModel', autoLocalModel],
            ]);

            globalThis.WORK = {
                items: Promise.resolve([modelsContainer]),
                get_item: async (p) => itemMap.get(p) || null,
                constructor: {
                    broadcastAiStatusChanged: (payload) => broadcastEvents.push(payload),
                },
            };

            invalidateAiAvailabilityCache({ clearRuntimeError: true });

            // 1. Активная модель доступна
            const ok = await getAiAvailability({ model: '/MODELS/TestProv/TestModel' });
            assert.equal(ok.available, true);
            assert.equal(ok.blocking, false);
            assert.equal(ok.code, 'ok');
            assert.equal(ok.modelsPath, '/MODELS');

            // 2. Отключённая выбранная модель — красная с явной причиной и блокирует ручной режим
            const dis = await getAiAvailability({ model: '/MODELS/TestProv/OffModel' });
            assert.equal(dis.available, false);
            assert.equal(dis.blocking, true);
            assert.equal(dis.code, 'model_disabled');
            assert.match(dis.reason, /отключена/i);

            // 3. Runtime-ошибка делает модель недоступной и шлёт WS broadcast, но не блокирует запуск
            recordAiRuntimeError('/MODELS/TestProv/TestModel', new Error('401 Invalid API key'));
            assert.ok(broadcastEvents.some(e => e.reason === 'runtime_error'));
            const errSt = await getAiAvailability({ model: '/MODELS/TestProv/TestModel' });
            assert.equal(errSt.available, false);
            assert.equal(errSt.blocking, false);
            assert.equal(errSt.code, 'runtime_error');
            assert.match(errSt.reason, /401/);

            // 4. Восстановление очищает ошибку и шлёт WS broadcast
            clearAiRuntimeError('/MODELS/TestProv/TestModel');
            assert.ok(broadcastEvents.some(e => e.reason === 'recovered'));
            const rec = await getAiAvailability({ model: '/MODELS/TestProv/TestModel' });
            assert.equal(rec.available, true);
            assert.equal(rec.blocking, false);

            // 4b. Встроенная Local-модель с холодным движком не считается заблокированной
            const local = await getAiAvailability({ model: '/MODELS/TestProv/LocalModel', force: true });
            assert.equal(local.available, true);
            assert.equal(local.blocking, false);

            // 5. Нет активных моделей вообще
            prov.items = Promise.resolve([disabledModel]);
            const noAct = await getAiAvailability({});
            assert.equal(noAct.available, false);
            assert.equal(noAct.blocking, true);
            assert.equal(noAct.code, 'all_disabled');
        }
        finally {
            clearAiRuntimeError();
            globalThis.WORK = prevWork;
        }
    });

    it('Блок 1: UI чата, промпт-бара, .task и Консультанта без полноэкранной заглушки ИИ', () => {
        assert.equal(
            fs.existsSync(path.join(ROOT, '$server/$folder/lib/ai-empty-state/ai-empty-state.js')),
            false,
            'устаревший work-ai-empty-state удалён'
        );

        const chatSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js'), 'utf-8');
        assert.equal(chatSrc.includes('work-ai-empty-state'), false, 'form/chat не рендерит work-ai-empty-state');
        assert.ok(chatSrc.includes('<oda-chat id="chat" :$item ::model></oda-chat>'), 'oda-chat всегда смонтирован');
        assert.ok(chatSrc.includes('isManualNoAi'), 'form/chat поддерживает ручное сохранение задачи при недоступном ИИ');
        assert.ok(chatSrc.includes('skip_file_handler = true'), 'form/chat не запускает file_handler агента в ручном режиме');
        assert.ok(chatSrc.includes('bar.aiBlocked') && chatSrc.includes('freshBar'), 'ручной режим включается только для свежей конфигурационной недоступности ИИ');
        assert.ok(chatSrc.includes('aiStatusModel'), 'статус ИИ сверяется с выбранной моделью перед созданием задачи');
        assert.ok(chatSrc.lastIndexOf('await this.refreshAiStatus', chatSrc.indexOf('get formChat')) > chatSrc.indexOf("this.model = path", chatSrc.indexOf('async _hydrateModel')), 'статус ИИ запрашивается после выбора модели');

        const barSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/prompt-bar/prompt-bar.js'), 'utf-8');
        assert.ok(barSrc.includes('aiBlocked'), 'промпт-бар хранит признак конфигурационной блокировки ИИ');
        assert.ok(barSrc.includes(':ai-error="aiUnavailable"'), 'пилюля модели подсвечивается красным при aiUnavailable');
        assert.equal(barSrc.includes('ai-status-popover'), false, 'поповер причины недоступности ИИ удалён');
        assert.equal(barSrc.includes('ИИ недоступен'), false, 'текст «ИИ недоступен» заменён названием модели');
        assert.ok(barSrc.includes('{{modelName}}'), 'в пилюле показывается название выбранной модели');
        assert.ok(/onModelPillTap\(e\)\s*\{\s*this\.selectModel\(e\);/.test(barSrc), 'клик по пилюле всегда открывает штатный выбор модели');
        assert.ok(barSrc.includes('ai-status-changed'), 'work-prompt-bar слушает живое WS-обновление статуса ИИ');

        const panelSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/panel.js'), 'utf-8');
        assert.ok(panelSrc.includes('manual: true'), 'панель .task отправляет manual: true при недоступном ИИ');
        assert.ok(panelSrc.includes('bar.aiBlocked') && panelSrc.includes('freshBar'), 'панель .task не включает manual при временном сбое ИИ');
        assert.ok(panelSrc.includes("this.status === 'idle'") && panelSrc.includes('hasUser && !hasAssistant'), 'панель .task даёт продолжить idle-задачу без ответа агента');

        const consSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/consultant/consultant.js'), 'utf-8');
        assert.equal(consSrc.includes('work-ai-empty-state'), false, 'Консультант не подменяет ввод на work-ai-empty-state');
        assert.equal(consSrc.includes('openAiStatusPopover'), false, 'Консультант больше не открывает поповер');
        assert.ok(consSrc.includes('_unavailableMessage'), 'при недоступной модели показывается понятный тост с причиной');

        const dockSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/dock.js'), 'utf-8');
        assert.ok(dockSrc.includes('Подключить модель') && dockSrc.includes('Проверить снова'), 'модалка ИИ разбора задачи содержит действия подключения и повторной проверки');
    });

    it('Блок 2: $server.get_session помечает неизвестный ssid как wasReset, signIn снимает флаг, broadcastAiStatusChanged шлёт WS', async () => {
        await import('../sources/reactor.js');
        const { $server } = await import('../sources/server/server.js');

        const unknownSsid = $server.newSessionId();
        const s = $server.get_session(unknownSsid);
        assert.equal(s.ssid, unknownSsid);
        assert.equal(s.wasReset, true, 'неизвестный валидный ssid помечен wasReset');

        const sent = [];
        s.sockets.testSock = { ws: { readyState: 1, send: (m) => sent.push(JSON.parse(m)) } };
        $server.broadcastAiStatusChanged({ reason: 'test_ping' });
        assert.equal(sent.length, 1);
        assert.equal(sent[0].type, 'ai-status-changed');
        assert.equal(sent[0].reason, 'test_ping');

        $server.signIn(s, { id: 'u_test_reset', _ownUserEnabledSync: () => true });
        assert.equal(s.wasReset, undefined, 'signIn сбрасывает wasReset');
        delete $server.sessions[s.ssid];
    });

    it('Блок 2: контракты client.js, page.html, websocket.js, http-server.js и explorer.js', () => {
        const clientSrc = fs.readFileSync(path.join(ROOT, 'sources/client.js'), 'utf-8');
        assert.ok(clientSrc.includes("this.name = 'WORK_ServerError'"), 'WORK_ServerError задаёт name');
        assert.ok(clientSrc.includes('WORK.classifyError = function'), 'есть единая классификация ошибок');
        assert.ok(clientSrc.includes('WORK.fetch_item = function'), 'есть WORK.fetch_item с сохранением причины ошибки');
        assert.ok(clientSrc.includes('isSessionDesync') && clientSrc.includes('WORK.login(true)'), 'WORK.fetch делает тихий перелогин при рассинхроне сессии');
        assert.ok(clientSrc.includes('ws:session-restored'), 'WS connect восстанавливает сессию при рассинхроне');
        assert.ok(clientSrc.includes("case 'ai-status-changed':"), 'WS клиент ретранслирует ai-status-changed');

        const pageSrc = fs.readFileSync(path.join(ROOT, 'sources/page.html'), 'utf-8');
        assert.ok(pageSrc.includes('fetchItemWithRetry'), 'page.html делает мягкий автоповтор при временном сбое');
        assert.ok(pageSrc.includes("'Нет доступа'") && pageSrc.includes("'Элемент не найден'") && pageSrc.includes("'Повторить'"), 'page.html разделяет 3 состояния ошибок и даёт кнопку Повторить');
        assert.ok(pageSrc.indexOf('el.$handler = handler;') < pageSrc.indexOf('document.body.appendChild(el);'), '$handler задаётся до appendChild');
        assert.ok(pageSrc.includes("work:page-error") && pageSrc.includes("work:page-loaded"), 'page.html уведомляет explorer об ошибке/успехе загрузки');

        const wsSrc = fs.readFileSync(path.join(ROOT, 'sources/host/websocket.js'), 'utf-8');
        assert.ok(wsSrc.includes('authenticated: Boolean(session.uid)') && wsSrc.includes('sessionReset:'), 'WS connect передаёт статус авторизации и сброса сессии');

        const httpSrc = fs.readFileSync(path.join(ROOT, 'sources/host/http-server.js'), 'utf-8');
        assert.ok(httpSrc.includes('X-Work-Error-Code') && httpSrc.includes('X-Work-Session-State'), 'HTTP ошибки содержат коды и состояние сессии');
        assert.ok(httpSrc.includes('[WORK][slow]'), 'HTTP сервер логирует долгие запросы');

        const expSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/explorer/explorer.js'), 'utf-8');
        assert.ok(expSrc.includes('_reloadErrorIframes') && expSrc.includes('ws:session-restored'), 'explorer перезагружает застрявшие на ошибке iframe');
        assert.ok(expSrc.includes('isAccessOrSession') && expSrc.includes('isExplicitNotFound'), '_verifyBookmarksAlive не закрывает вкладки при Нет доступа');
    });

    it('Блок 3: кэш scanModulesDirSync / resolveSystemModuleEntrySync и защита от циклов', async () => {
        const {
            scanModulesDirSync,
            resolveSystemModuleEntrySync,
            clearModulesScanCache,
        } = await import('../sources/server/class/module-status.js');

        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-mod-cache-'));
        try {
            const p1 = path.join(tmp, 'PLUGINS', 'DemoMod', '$plugin');
            fs.mkdirSync(p1, { recursive: true });
            fs.writeFileSync(path.join(p1, 'class.js'), 'export default { label: "Demo" };\n');

            clearModulesScanCache();
            const first = scanModulesDirSync(path.join(tmp, 'PLUGINS'));
            const second = scanModulesDirSync(path.join(tmp, 'PLUGINS'));
            assert.equal(first.length, 1);
            assert.strictEqual(first, second, 'повторный scanModulesDirSync берётся из кэша');

            const resolved = resolveSystemModuleEntrySync(tmp, { id: 'DemoMod', path: '/PLUGINS/DemoMod' });
            assert.ok(resolved);
            assert.equal(resolved.workPath, '/PLUGINS/DemoMod');

            clearModulesScanCache();
            const third = scanModulesDirSync(path.join(tmp, 'PLUGINS'));
            assert.notStrictEqual(first, third, 'clearModulesScanCache сбрасывает кэш');
        }
        finally {
            clearModulesScanCache();
            fs.rmSync(tmp, { recursive: true, force: true });
        }

        const folderSrc = fs.readFileSync(path.join(ROOT, 'sources/server/folder.js'), 'utf-8');
        assert.ok(folderSrc.includes('seenAnc'), 'inherit_ancestor защищён от циклов');

        const apiSrc = fs.readFileSync(path.join(ROOT, 'sources/data/api.js'), 'utf-8');
        assert.ok(apiSrc.includes('MAX_REFRESH_PASSES'), 'dataStore ограничен по числу последовательных пересборок');
    });

    it('Блок 1 (поведение): session.prompt({ manual: true }) сохраняет реплику без запуска агента и без status=error', async () => {
        await import('../sources/reactor.js');
        const { prompt: taskPrompt } = await import('../sources/modules/agent/session.js');

        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-manual-task-'));
        const taskPath = path.join(tmp, 'note.task');
        fs.writeFileSync(taskPath, JSON.stringify({
            type: 'task',
            version: 2,
            status: 'idle',
            items: [],
            owner: 'u1',
        }, null, 2));

        const prevWork = globalThis.WORK;
        const sent = [];
        globalThis.WORK = { fsp: fs.promises };
        const fakeFile = {
            path: '/PROJECTS/Demo/note.task',
            short: '/PROJECTS/Demo/note.task',
            real_dir: taskPath,
            DATA: { owner: 'u1' },
            assertAccess: async () => true,
            roles: async () => ['USER', 'BOSS'],
        };
        const fakeSession = {
            uid: 'u1',
            send: (msg) => sent.push(msg),
            sockets: {
                s1: {
                    ws: { readyState: 1, send: (m) => sent.push(JSON.parse(m)) },
                    events: new Set(['/PROJECTS/Demo/note.task']),
                },
            },
        };

        try {
            const res = await taskPrompt(fakeFile, {
                prompt: 'Ручная заметка без ИИ',
                manual: true,
                session: fakeSession,
            });
            assert.deepEqual(res, { ok: true, manual: true });

            const saved = JSON.parse(fs.readFileSync(taskPath, 'utf-8'));
            assert.equal(saved.status, 'idle', 'статус задачи остался idle, без падения в error');
            assert.equal(saved.items.length, 1);
            assert.equal(saved.items[0].type, 'user');
            assert.equal(saved.items[0].content, 'Ручная заметка без ИИ');
            assert.ok(sent.some(m => m.type === 'task.state' && m.status === 'idle'), 'отправлено событие task.state');
            assert.ok(sent.some(m => m.path === '/PROJECTS/Demo/note.task'), 'отправлено уведомление об изменении файла для других вкладок');
        }
        finally {
            globalThis.WORK = prevWork;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('Блок 2 (поведение): client.js инициализирует wsEvents/aiEvents сразу, сохраняет реальную ошибку после перелогина и имеет cooldown', () => {
        const clientSrc = fs.readFileSync(path.join(ROOT, 'sources/client.js'), 'utf-8');
        assert.ok(clientSrc.includes('WORK.wsEvents ??= new EventTarget();'), 'WORK.wsEvents инициализируется при загрузке client.js');
        assert.ok(clientSrc.includes('WORK.aiEvents ??= new EventTarget();'), 'WORK.aiEvents инициализируется при загрузке client.js');
        assert.ok(clientSrc.includes('_lastSilentReloginAt'), 'есть cooldown для защиты от цикла тихого перелогина');
        assert.ok(clientSrc.includes('reject(retryErr);'), 'ошибка повторного WORK.fetch после перелогина пробрасывается как актуальная');

        const expSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/explorer/explorer.js'), 'utf-8');
        assert.ok(expSrc.includes("ev?.type === 'ws:connect' && ev?.detail?.sessionDesynced"), 'explorer не перезагружает iframe до завершения перелогина');
        assert.ok(expSrc.includes("window.removeEventListener('message', this._onWindowMessage)"), 'explorer снимает message-слушатель в detached()');
        assert.ok(expSrc.includes("WORK.wsEvents.removeEventListener('ws:session-restored', this._onWsSessionRecover)"), 'explorer снимает wsEvents-слушатель в detached()');
    });
});
