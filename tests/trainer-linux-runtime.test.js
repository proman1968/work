/**
 * Бутстрап изолированной среды Python для локальных моделей на Linux:
 *  - `uvReleaseAssetFor` выбирает релиз uv под платформу/архитектуру (Windows — zip, Linux — tar.gz);
 *  - `extractUvFromLinuxTarGz` распаковывает tar.gz релиза uv и кладёт бинарник `uv` в uvDir/uv.
 *
 * Регрессия: раньше ветка скачивания uv была только для win32, на Linux uv не появлялся, установка
 * падала сырым `/usr/bin/python3: No module named pip`; `ensureLocalPythonRuntime` при этом молча
 * возвращал системный python как готовую среду.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { uvReleaseAssetFor, extractUvFromLinuxTarGz } from '../sources/modules/trainer/local-engine.js';
import { createTarExportStream } from '../sources/modules/trainer/tar-stream.js';

function tarGz(entries) {
    const stream = createTarExportStream(entries.map(e => ({ relPath: e.relPath, buffer: Buffer.from(e.content) })));
    return new Promise((resolve, reject) => {
        const chunks = [];
        stream.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        stream.on('error', reject);
        stream.on('end', () => resolve(zlib.gzipSync(Buffer.concat(chunks))));
    });
}

describe('Бутстрап uv на Linux (локальные модели на сервере поддержки)', () => {
    it('1. uvReleaseAssetFor: Windows — zip, Linux — tar.gz, неподдерживаемые — null', () => {
        const linuxX64 = uvReleaseAssetFor('linux', 'x64');
        assert.equal(linuxX64.kind, 'tar.gz');
        assert.equal(linuxX64.url, 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-unknown-linux-gnu.tar.gz');
        assert.equal(linuxX64.file, 'uv');

        const linuxArm = uvReleaseAssetFor('linux', 'arm64');
        assert.equal(linuxArm.kind, 'tar.gz');
        assert.match(linuxArm.url, /uv-aarch64-unknown-linux-gnu\.tar\.gz$/);

        const winX64 = uvReleaseAssetFor('win32', 'x64');
        assert.equal(winX64.kind, 'zip');
        assert.equal(winX64.url, 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip');
        assert.equal(winX64.file, 'uv.exe');

        const winArm = uvReleaseAssetFor('win32', 'arm64');
        assert.match(winArm.url, /uv-aarch64-pc-windows-msvc\.zip$/);

        assert.equal(uvReleaseAssetFor('darwin', 'arm64'), null, 'неподдерживаемая платформа — без загрузки');
    });

    it('2. extractUvFromLinuxTarGz: бинарник uv поднимается из папки дистрибутива в uvDir/uv', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-uv-linux-'));
        try {
            const uvDir = path.join(tmp, 'uv');
            const uvBody = '#!/bin/sh\necho "uv 0.0.0-test"\n';
            const gz = await tarGz([
                { relPath: 'uv-x86_64-unknown-linux-gnu/uv', content: uvBody },
                { relPath: 'uv-x86_64-unknown-linux-gnu/uvx', content: '#!/bin/sh\necho uvx\n' },
                { relPath: 'uv-x86_64-unknown-linux-gnu/README.md', content: '# uv\n' },
            ]);
            const dest = await extractUvFromLinuxTarGz(gz, uvDir);
            assert.equal(path.resolve(dest), path.resolve(path.join(uvDir, 'uv')), 'бинарник uv на верхнем уровне uvDir');
            assert.equal(fs.readFileSync(dest, 'utf-8'), uvBody, 'содержимое бинарника сохранено');
            assert.ok(fs.existsSync(path.join(uvDir, 'uv-x86_64-unknown-linux-gnu', 'uvx')), 'остальные файлы релиза распакованы');
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('3. extractUvFromLinuxTarGz: пустой архив и архив без uv отклоняются понятно', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-uv-linux-bad-'));
        try {
            await assert.rejects(() => extractUvFromLinuxTarGz(Buffer.alloc(0), path.join(tmp, 'uv')), /Пустой архив uv/);
            const gz = await tarGz([{ relPath: 'readme.txt', content: 'no binary here' }]);
            await assert.rejects(() => extractUvFromLinuxTarGz(gz, path.join(tmp, 'uv')), /не содержит бинарник uv/);
        }
        finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
