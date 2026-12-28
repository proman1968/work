/**
 * Мастер «Создать → Из файла»: множественный выбор архивов `.<тип>`.
 * Проверяем multiple-атрибут поля, параллельную проверку архивов и последовательное создание
 * каждого архива с именем из его манифеста (id).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const CREATE_HANDLER = path.join(ROOT, '$server/$folder/$class/handlers/pages/form/system/actions/create/$handler/class.js');

/** Ответ сервера для мока fetch: формы читают тело как текст с попыткой разбора JSON. */
const jsonResponse = (obj, { ok = true, status = 200 } = {}) => ({
    ok,
    status,
    json: async () => obj,
    text: async () => JSON.stringify(obj),
});

function makeCtx(proto) {
    const previewDesc = Object.getOwnPropertyDescriptor(proto, 'archivePreview');
    const multiDesc = Object.getOwnPropertyDescriptor(proto, 'isMultiArchive');
    return {
        step: 'details',
        mode: 'zip',
        $item: { path: '/PLUGINS', short: '/PLUGINS', reset() {} },
        $target: { path: '/PLUGINS', short: '/PLUGINS', reset() {} },
        specs: [{ type: '$plugin', container: '' }],
        archiveItems: [],
        archiveInspecting: false,
        archiveApplySecrets: false,
        archiveSecretPassword: '',
        archiveAccept: '.$plugin',
        _dirty: false,
        name: '',
        customLabel: '',
        get cleanName() { return String(this.name || '').trim(); },
        get archivePreview() { return previewDesc.get.call(this); },
        get isMultiArchive() { return multiDesc.get.call(this); },
    };
}

test('create → из файла: множественный выбор архивов и пакетное создание узлов', async () => {
    const prevWork = globalThis.WORK;
    const prevFetch = globalThis.fetch;
    const prevWindow = globalThis.window;
    let proto = null;
    const work = (p) => { proto = p; return p; };
    work.get_item = async (p) => ({ path: p, short: p });
    globalThis.WORK = work;
    globalThis.window = { parent: null, top: null };

    try {
        await import(pathToFileURL(CREATE_HANDLER).href + '?multi=' + Date.now());
        assert.ok(proto, 'диалог создания зарегистрирован');
        assert.match(proto.template, /<input type="file"[^>]*\bmultiple\b[^>]*>/, 'поле выбора файлов поддерживает multiple');
        assert.match(proto.template, /archiveItems\.length/, 'список выбранных архивов выводится в форме');

        const calls = [];
        globalThis.fetch = async (url, init = {}) => {
            const s = String(url);
            calls.push({ url: s, init });
            const file = init.body?.get?.('file');
            if (s.includes('inspect_archive')) {
                const id = String(file?.name || '').split('-')[0];
                return jsonResponse({ type: '$plugin', id, label: id, filesCount: 2, compatibleForCreate: true, hasSecrets: false, hasData: false });
            }
            if (s.includes('create_from_archive')) {
                const name = new URL('http://x' + s).searchParams.get('name');
                return jsonResponse({ ok: true, id: name, path: `/PLUGINS/${name}`, type: '$plugin', filesCount: 2 });
            }
            throw new Error(`Неожиданный запрос: ${s}`);
        };

        const files = [
            new File(['a'], 'licensing-v1.0.0-nosecrets.$plugin'),
            new File(['b'], 'support-v1.0.0-nosecrets.$plugin'),
        ];
        const ctx = makeCtx(proto);
        await proto._onArchivePicked.call(ctx, { target: { files } });
        assert.equal(ctx.archiveItems.length, 2, 'оба архива проверены');
        assert.equal(ctx.archiveItems[0].preview.id, 'licensing');
        assert.equal(ctx.archiveItems[1].preview.id, 'support');
        assert.equal(ctx.archivePreview, null, 'при множественном выборе единичного превью нет');
        assert.equal(ctx.isMultiArchive, true);

        const out = await proto.submit.call(ctx);
        const creates = calls.filter(c => c.url.includes('create_from_archive'));
        assert.equal(creates.length, 2, 'создано по запросу на каждый архив');
        assert.match(creates[0].url, /name=licensing\b/);
        assert.match(creates[1].url, /name=support\b/);
        assert.deepEqual(out.createdPaths, ['/PLUGINS/licensing', '/PLUGINS/support']);
        assert.equal(out.createdPath, '');
        assert.equal(out.result.length, 2);

        // Одиночный выбор сохраняет прежнее поведение: превью, подстановка имени и редактирование.
        const singleCtx = makeCtx(proto);
        await proto._onArchivePicked.call(singleCtx, { target: { files: [files[0]] } });
        assert.equal(singleCtx.archivePreview?.id, 'licensing');
        assert.equal(singleCtx.isMultiArchive, false);
        assert.equal(singleCtx.name, 'licensing');

        // Дубли имён архивов отсекаются до первого create_from_archive.
        let createCount = 0;
        const dupCtx = makeCtx(proto);
        globalThis.fetch = async (url) => {
            const s = String(url);
            if (s.includes('inspect_archive')) {
                    return jsonResponse({ type: '$plugin', id: 'same', label: 'same', filesCount: 1, compatibleForCreate: true, hasSecrets: false, hasData: false });
            }
            if (s.includes('create_from_archive'))
                createCount++;
            throw new Error('create не должен вызываться при ошибке валидации');
        };
        await proto._onArchivePicked.call(dupCtx, { target: { files: [files[0], files[1]] } });
        await assert.rejects(() => proto.submit.call(dupCtx), /одинаковое имя узла/);
        assert.equal(createCount, 0, 'ни один архив не создан при дубле имени');

        // Частичная ошибка: первый создан, второй нет — кэши сброшены, в ошибке перечислено созданное.
        const resets = [];
        const partialCtx = makeCtx(proto);
        partialCtx.$target = { path: '/PLUGINS', short: '/PLUGINS', reset() { resets.push('target'); } };
        partialCtx.$item = { path: '/PLUGINS', short: '/PLUGINS', reset() { resets.push('item'); } };
        let created = 0;
        globalThis.fetch = async (url, init = {}) => {
            const s = String(url);
            const file = init.body?.get?.('file');
            if (s.includes('inspect_archive')) {
                const id = String(file?.name || '').split('-')[0];
                return jsonResponse({ type: '$plugin', id, label: id, filesCount: 1, compatibleForCreate: true, hasSecrets: false, hasData: false });
            }
            if (s.includes('create_from_archive')) {
                created++;
                if (created === 2)
                    return jsonResponse({ error: 'Узел уже существует' });
                return jsonResponse({ ok: true, id: 'licensing', path: '/PLUGINS/licensing', type: '$plugin', filesCount: 1 });
            }
            throw new Error(`Неожиданный запрос: ${s}`);
        };
        await proto._onArchivePicked.call(partialCtx, { target: { files: [files[0], files[1]] } });
        await assert.rejects(() => proto.submit.call(partialCtx), /Узел уже существует.*Уже создано: \/PLUGINS\/licensing/);
        assert.ok(resets.includes('target'), 'кэш целевого контейнера сброшен при частичной ошибке');
        assert.ok(resets.includes('item'), 'кэш исходного узла сброшен при частичной ошибке');

        // Архивы разных типов раскладываются по своим контейнерам из specs.
        const containerUrls = [];
        const mixedCtx = makeCtx(proto);
        mixedCtx.specs = [
            { type: '$plugin', container: '/PLUGINS' },
            { type: '$project', container: '/PROJECTS' },
        ];
        globalThis.fetch = async (url, init = {}) => {
            const s = String(url);
            const file = init.body?.get?.('file');
            if (s.includes('inspect_archive')) {
                const id = String(file?.name || '').split('-')[0];
                const type = id === 'licensing' ? '$plugin' : '$project';
                return jsonResponse({ type, id, label: id, filesCount: 1, compatibleForCreate: true, hasSecrets: false, hasData: false });
            }
            if (s.includes('create_from_archive')) {
                containerUrls.push(s);
                const parsed = new URL('http://x' + s);
                const name = parsed.searchParams.get('name');
                return jsonResponse({ ok: true, id: name, path: `${parsed.pathname}/${name}`, type: '$x', filesCount: 1 });
            }
            throw new Error(`Неожиданный запрос: ${s}`);
        };
        const mixedFiles = [
            new File(['a'], 'licensing-v1.$plugin'),
            new File(['b'], 'Demo-1.$project'),
        ];
        await proto._onArchivePicked.call(mixedCtx, { target: { files: mixedFiles } });
        const mixedOut = await proto.submit.call(mixedCtx);
        assert.equal(containerUrls.length, 2);
        assert.match(containerUrls[0], /^\/PLUGINS\?create_from_archive/);
        assert.match(containerUrls[1], /^\/PROJECTS\?create_from_archive/);
        assert.deepEqual(mixedOut.createdPaths, ['/PLUGINS/licensing', '/PROJECTS/Demo']);

        // Ошибка сервера приходит текстом (text/plain, sendErrorResponse): форма показывает её текст, а не код 400.
        const errCtx = makeCtx(proto);
        globalThis.fetch = async (url) => {
            const s = String(url);
            if (s.includes('inspect_archive'))
                return { ok: false, status: 400, text: async () => 'Error: Доступ запрещён: операция доступна только боссу (USER структуры, без замещения)' };
            throw new Error(`Неожиданный запрос: ${s}`);
        };
        await proto._onArchivePicked.call(errCtx, { target: { files: [files[0]] } });
        assert.equal(errCtx.archiveItems.length, 1);
        assert.equal(errCtx.archiveItems[0].preview, null);
        assert.match(errCtx.archiveItems[0].error, /только боссу/, 'текст ошибки сервера доходит до формы');
    }
    finally {
        globalThis.WORK = prevWork;
        globalThis.fetch = prevFetch;
        globalThis.window = prevWindow;
    }
});
