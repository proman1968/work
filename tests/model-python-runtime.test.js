/**
 * Шаг после установки модели из Маркетплейса: `ensureModelPythonRuntime` определяет модальность
 * установленной карточки модели (`class.js`) и просит среду Python подходящего набора пакетов.
 *
 * Проверяется: разбор class.js в разном JS-оформлении (одинарные кавычки и комментарии — нестрогий
 * разбор; двойные кавычки — JSON-fallback; штатный `FS.$class.importScript` имеет приоритет), передача
 * папки весов `#weights`, модальность по умолчанию (`llm`), ошибки (нет папки/метапапки/сбоя установки).
 * Реальная установка пакетов подменяется хуком `_setAutoProvisionForTest` (без выхода в PyPI).
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureModelPythonRuntime, _setAutoProvisionForTest } from '../sources/modules/trainer/local-engine.js';

const roots = [];

function makeModelDir(classText, { metaDir = '$ai', writeClass = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-model-runtime-'));
    roots.push(dir);
    const targetDir = path.join(dir, 'TestModel');
    fs.mkdirSync(path.join(targetDir, metaDir), { recursive: true });
    if (writeClass)
        fs.writeFileSync(path.join(targetDir, metaDir, 'class.js'), classText, 'utf-8');
    return targetDir;
}

function recorder(result = { ok: true, packages: ['torch'] }) {
    const calls = [];
    _setAutoProvisionForTest(async (modality, opts) => {
        calls.push({ modality, ...opts });
        return typeof result === 'function' ? result(modality, opts) : result;
    });
    return calls;
}

after(() => {
    _setAutoProvisionForTest(null);
    for (const dir of roots)
        fs.rmSync(dir, { recursive: true, force: true });
});

describe('ensureModelPythonRuntime: модальность модели и среда Python', () => {
    it('1. class.js с одинарными кавычками и комментариями: модальность tts, папка весов #weights', async () => {
        const targetDir = makeModelDir([
            'export default {',
            '    // карточка модели (не JSON: комментарий и одинарные кавычки)',
            "    label: 'Silero TTS',",
            "    capabilities: ['tts', 'voice'],",
            "    modality: 'audio',",
            '};',
            '',
        ].join('\n'));
        const calls = recorder();
        const res = await ensureModelPythonRuntime({ targetDir, moduleId: 'silero-tts', rootDir: path.dirname(targetDir) });
        assert.equal(res.ok, true);
        assert.equal(calls.length, 1, 'подготовка среды Python вызвана один раз');
        assert.equal(calls[0].modality, 'tts', 'модальность tts распознана, несмотря на сломанный JSON');
        assert.equal(calls[0].weightsDir, path.join(targetDir, '$ai', '#weights'), 'папка весов передана в подготовку');
    });

    it('2. JSON-совместимый class.js: capabilities → stt, только modality → embed, без данных → llm', async () => {
        const sttDir = makeModelDir('export default {\n    "modality": "audio",\n    "capabilities": ["stt", "diarization"]\n};\n');
        let calls = recorder();
        let res = await ensureModelPythonRuntime({ targetDir: sttDir, moduleId: 'whisper-like' });
        assert.equal(res.ok, true);
        assert.equal(calls[0].modality, 'stt');

        const embedDir = makeModelDir('export default { "modality": "embed" };\n');
        calls = recorder();
        res = await ensureModelPythonRuntime({ targetDir: embedDir, moduleId: 'bge' });
        assert.equal(res.ok, true);
        assert.equal(calls[0].modality, 'embed', 'modality "embed" без capabilities');

        const plainDir = makeModelDir("export default { label: 'Simple' };\n");
        calls = recorder();
        res = await ensureModelPythonRuntime({ targetDir: plainDir, moduleId: 'simple-llm' });
        assert.equal(res.ok, true);
        assert.equal(calls[0].modality, 'llm', 'без подсказок — базовая модальность llm');

        // Идентификатор товара с rerank в имени тоже определяет модальность.
        calls = recorder();
        res = await ensureModelPythonRuntime({ targetDir: plainDir, moduleId: 'my-reranker' });
        assert.equal(res.ok, true);
        assert.equal(calls[0].modality, 'rerank');
    });

    it('3. Штатный разбор FS.$class.importScript имеет приоритет над нестрогим разбором текста', async () => {
        const targetDir = makeModelDir("export default { label: 'X', modality: 'audio' };\n");
        const prevFS = globalThis.FS;
        globalThis.FS = {
            $class: {
                importScript: async (src, file) => {
                    assert.match(String(file), /class\.js$/);
                    return { capabilities: ['rerank'] };
                },
            },
        };
        try {
            const calls = recorder();
            const res = await ensureModelPythonRuntime({ targetDir, moduleId: 'stub-model' });
            assert.equal(res.ok, true);
            assert.equal(calls[0].modality, 'rerank', 'использован результат importScript, а не regex/JSON');
        }
        finally {
            if (prevFS === undefined)
                delete globalThis.FS;
            else
                globalThis.FS = prevFS;
        }
    });

    it('4. Ошибки: нет папки, нет метапапки, сбой подготовки Python', async () => {
        const noDir = await ensureModelPythonRuntime({ targetDir: '' });
        assert.equal(noDir.ok, false);
        assert.match(String(noDir.error), /не указана папка/i);

        const noMetaDir = makeModelDir('', { writeClass: false });
        fs.rmSync(path.join(noMetaDir, '$ai'), { recursive: true, force: true });
        const noMeta = await ensureModelPythonRuntime({ targetDir: noMetaDir });
        assert.equal(noMeta.ok, false);
        assert.match(String(noMeta.error), /метапапки/i);

        const targetDir = makeModelDir("export default { capabilities: ['tts'] };\n");
        recorder({ ok: false, error: 'нет доступа к сети (fetch failed)' });
        const failed = await ensureModelPythonRuntime({ targetDir, moduleId: 'silero' });
        assert.equal(failed.ok, false, 'сбой подготовки среды не маскируется под успех');
        assert.match(String(failed.error), /сеть|fetch failed/);
    });
});
