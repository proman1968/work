/**
 * Мастер «Создать → Из файла»: обратная связь во время отправки.
 *
 * Проверяется: состояние `submitting` (кнопка OK заблокирована, пока идёт загрузка/создание),
 * защита от повторного нажатия, закрытие диалога после успеха (через parentElement.close, иначе dlg.close),
 * тост «Создано: <путь>», а при ошибке — текст в диалоге и диалог не закрывается.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const CREATE_HANDLER = path.join(ROOT, '$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js');

test('мастер Создать: блокировка кнопки, тост и закрытие диалога после успеха', async () => {
    const prevWork = globalThis.WORK;
    const prevOda = globalThis.ODA;
    const prevWindow = globalThis.window;
    let proto = null;
    const toasts = [];
    let captured = null;

    const work = (p) => { proto = p; return p; };
    work.get_item = async (p) => ({ path: p, short: p });
    work.waitReg = async () => {};
    work.createElement = () => captured.elMock;
    work.toast = (text, opts) => toasts.push({ text, opts });
    // Мок WORK.showDialog: клик OK запускает tap без await; закрытие диалога (close(result)) резолвит showDialog.
    work.showDialog = async (el, params) => {
        captured = { ...(captured || {}), el, params };
        let resolveOut;
        const outP = new Promise(r => { resolveOut = r; });
        el.parentElement = { close(r) { resolveOut(r); } };
        Promise.resolve(params.OK.tap({ close(r) { resolveOut(r); } })).finally(() => resolveOut(undefined));
        return await outP;
    };
    globalThis.WORK = work;
    globalThis.ODA = work;
    globalThis.window = { parent: null, top: null };

    try {
        await import(pathToFileURL(CREATE_HANDLER).href + '?wiz=' + Date.now());
        assert.ok(proto, 'диалог создания зарегистрирован');

        // Состояние submitting + геттер enable (поповер блокирует OK, когда enable === false).
        assert.equal(proto.submitting, false, 'исходно отправка не идёт');
        const enableDesc = Object.getOwnPropertyDescriptor(proto, 'enable');
        assert.ok(enableDesc?.get, 'у диалога есть геттер enable');
        assert.equal(enableDesc.get.call({ submitting: false }), true);
        assert.equal(enableDesc.get.call({ submitting: true }), false, 'во время отправки OK заблокирована');
        assert.match(proto.template, /~if="submitting"/, 'в шаблоне есть индикатор выполнения');
        assert.match(proto.template, /Загрузка архива и создание узла…/);

        const def = (await import(pathToFileURL(CREATE_HANDLER).href + '?wizdef=' + Date.now())).default;
        const ctx = {
            path: '/MODELS/Local',
            short: '/MODELS/Local',
            DATA: { label: 'Local' },
            fetch: async () => ({ canCreate: true, specs: [{ type: '$ai', label: 'Модель', container: '' }] }),
        };

        // 1. Успешное создание: OK заблокирована во время submit, диалог закрыт, тост показан.
        let enableDuringSubmit = null;
        let submitCalls = 0;
        const created = {
            createdPath: '/MODELS/Local/Silero-TTS-RU',
            createdPaths: ['/MODELS/Local/Silero-TTS-RU'],
            parentPath: '/MODELS/Local',
            result: { ok: true, path: '/MODELS/Local/Silero-TTS-RU' },
        };
        captured = {
            elMock: {
                step: 'details',
                mode: 'zip',
                submitting: false,
                submitError: '',
                async submit() {
                    submitCalls++;
                    enableDuringSubmit = enableDesc.get.call(this);
                    assert.equal(this.submitting, true, 'во время submit флаг submitting поднят');
                    return created;
                },
            },
        };
        const out = await def.execute.call({ $item: ctx }, {});
        assert.equal(submitCalls, 1, 'submit вызван один раз');
        assert.equal(enableDuringSubmit, false, 'во время загрузки/создания кнопка OK заблокирована');
        assert.equal(captured.el.submitting, false, 'после завершения флаг сброшен');
        assert.equal(captured.el.submitError, '', 'ошибок нет');
        assert.equal(toasts.length, 1, 'показан тост успеха');
        assert.equal(toasts[0].text, 'Создано: /MODELS/Local/Silero-TTS-RU');
        assert.equal(toasts[0].opts?.kind, 'success');
        assert.deepEqual(out, created.result, 'execute возвращает результат создания');

        // 2. Повторное нажатие во время отправки игнорируется (защита от двойного submit).
        let release;
        const gate = new Promise(r => { release = r; });
        submitCalls = 0;
        captured = {
            elMock: {
                step: 'details',
                mode: 'zip',
                submitting: false,
                submitError: '',
                async submit() {
                    submitCalls++;
                    await gate;
                    return { createdPaths: ['/MODELS/Local/X'], createdPath: '/MODELS/Local/X', parentPath: '/MODELS/Local' };
                },
            },
        };
        const run = def.execute.call({ $item: ctx }, {});
        for (let i = 0; i < 20 && !captured.params; i++)
            await new Promise(r => setTimeout(r, 5));
        assert.ok(captured.params?.OK?.tap, 'tap получен из execute');
        assert.equal(captured.el.submitting, true, 'первое нажатие подняло submitting');
        await captured.params.OK.tap({ close() {} });
        assert.equal(submitCalls, 1, 'второе нажатие во время отправки проигнорировано');
        release();
        await run;
        assert.equal(submitCalls, 1);
        assert.equal(captured.el.submitting, false);

        // 3. Ошибка сервера (например, «Узел уже существует»): текст в диалоге, диалог не закрыт.
        let closedOnError = false;
        captured = {
            elMock: {
                step: 'details',
                mode: 'zip',
                submitting: false,
                submitError: '',
                async submit() { throw new Error('Узел «Silero-TTS-RU» уже существует — переименуйте его или используйте «Обновить (Update)»'); },
            },
        };
        const prevShowDialog = work.showDialog;
        work.showDialog = async (el, params) => {
            captured.el = el;
            captured.params = params;
            let closeCalled = false;
            el.parentElement = { close() { closeCalled = true; closedOnError = true; } };
            await params.OK.tap({ close() { closeCalled = true; closedOnError = true; } });
            assert.equal(closeCalled, false, 'при ошибке close не вызывается');
            return undefined;
        };
        await def.execute.call({ $item: ctx }, {});
        work.showDialog = prevShowDialog;
        assert.equal(closedOnError, false, 'при ошибке диалог не закрывается');
        assert.match(captured.el.submitError, /уже существует/, 'текст ошибки показан в диалоге');
        assert.equal(captured.el.submitting, false, 'флаг submitting сброшен и после ошибки');

        // 4. Если у содержимого нет parentElement.close — закрываем через dlg.close.
        let dlgClosed = false;
        captured = {
            elMock: {
                step: 'details',
                mode: 'zip',
                submitting: false,
                submitError: '',
                async submit() { return { createdPaths: ['/MODELS/Local/Y'], createdPath: '/MODELS/Local/Y', parentPath: '/MODELS/Local' }; },
            },
        };
        work.showDialog = async (el, params) => {
            captured.el = el;
            captured.params = params;
            el.parentElement = null;
            await params.OK.tap({ close() { dlgClosed = true; } });
            return undefined;
        };
        await def.execute.call({ $item: ctx }, {});
        work.showDialog = prevShowDialog;
        assert.equal(dlgClosed, true, 'без parentElement.close диалог закрыт через dlg.close');
        assert.equal(captured.el.submitting, false);
    }
    finally {
        globalThis.WORK = prevWork;
        globalThis.ODA = prevOda;
        globalThis.window = prevWindow;
    }
});
