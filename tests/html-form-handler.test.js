/**
 * Регрессия пустой формы HTML-файла: сервер стабсит абсолютные импорты (`/~/lib/...` → undefined),
 * поэтому вызов applyTextFileState на верхнем уровне обработчика должен быть защищён гардом
 * (как в $md). Без гарда обработчик падал на сервере (applyTextFileState is not a function),
 * слой не грузился и oda-html-viewer не регистрировался → пустая форма файла.
 */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { $folder } from '../sources/server/index.js';

const read = p => fs.readFileSync(p, 'utf8');

describe('форма HTML-файла: серверная загрузка обработчика', () => {
    it('html-обработчик грузится на сервере (импорты стабятся) и отдаёт компонент oda-html-viewer', async () => {
        const src = read('$server/$folder/$file/$html/handlers/pages/form/file/$handler/class.js');
        const mod = await $folder.importScript(src, '$server/$folder/$file/$html/handlers/pages/form/file');
        assert.ok(mod, 'обработчик загрузился (не null) — гард applyTextFileState не даёт упасть');
        assert.equal(mod?.component?.fileControl, 'oda-html-viewer', 'fileControl ведёт на oda-html-viewer');
    });

    it('md-обработчик грузится на сервере (эталон гарда)', async () => {
        const src = read('$server/$folder/$file/$md/handlers/pages/form/file/$handler/class.js');
        const mod = await $folder.importScript(src, '$server/$folder/$file/$md/handlers/pages/form/file');
        assert.ok(mod, 'md-обработчик загрузился');
    });

    it('lib/text-file-viewer грузится на сервере без падения (гард applyTextFileState)', async () => {
        const src = read('$server/$folder/lib/text-file-viewer.js');
        const mod = await $folder.importScript(src, '$server/$folder/lib/text-file-viewer.js');
        assert.notEqual(mod, null, 'библиотека не упала на стабнутом импорте');
    });
});
