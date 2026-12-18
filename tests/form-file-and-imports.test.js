/**
 * Регрессии: открытие файла на form/file, иконка редактора/просмотра, слияние слоёв
 * form/file (icon/label), импорты editor-form через oda// без относительных ../../ и абсолютных /oda/components.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

describe('файл открывается на form/file; editor-form грузится через oda//', () => {
    it('$file объявляет form: file, а work-form ставит n.form выше сохранённого view_name', () => {
        const fileClass = read('$server/$folder/$file/class.js');
        assert.ok(/\bform:\s*'file'/.test(fileClass), 'у $file в class.js есть form: file');
        const workForm = read('$server/$folder/handlers/pages/form/$handler/class.js');
        assert.ok(
            /const view_name = nav\?\.view \|\| this\.host\?\.default_view \|\| n\.form \|\|/.test(workForm),
            'work-form учитывает n.form до сохранённого view_name'
        );
    });

    it('icon вкладки form/file — редактор (carbon:edit) или просмотр (carbon:view)', () => {
        const src = read('$server/$folder/$file/handlers/pages/form/file/$handler/class.js');
        assert.ok(src.includes("'carbon:edit'"), 'иконка редактируемого файла — carbon:edit');
        assert.ok(src.includes("'carbon:view'"), 'иконка просмотра — carbon:view');
        assert.ok(!src.includes("'files-color:s-'"), 'старая иконка расширения больше не используется для вкладки');
    });

    it('слияние слоёв handlers не затирает поля базового слоя пустыми значениями и дефолтным label', () => {
        const src = read('sources/server/folder.js');
        const block = src.slice(src.indexOf('const deepCollapseTree'), src.indexOf('const pruneHandlers'));
        assert.ok(block.includes('if (v === undefined)'), 'deepCollapseTree пропускает undefined дочернего слоя');
        assert.ok(/k === 'label' && v === el\.id/.test(block), 'дефолтный label слоя (id) не затирает подпись базового слоя');
        assert.ok(!/Object\.assign\(old, el\)/.test(block), 'слепой Object.assign поверх базового слоя убран');
        assert.ok(!/coveredByLater/.test(src), 'слои handlers не отбрасываются до слияния (иначе $md теряет icon/label базового form/file)');
    });

    it('editor-form импортирует компоненты через oda// без относительных ../ и абсолютных /oda/components', () => {
        const src = read('oda/components/layouts/editor-form/editor-form.js');
        for (const name of ['controls', 'property-grid', 'menu-list', 'icon', 'button', 'controls-map', 'layout-designer']) {
            assert.ok(src.includes(`'/oda//${name}.js'`), `editor-form подключает ${name}.js через /oda//`);
        }
        const oldComponentImports = /from\s+['"]\.\.?\/[^'"]*(?:controls|property-grid|menu-list|icon\.js|button\.js|layout-designer|field-expression)[^'"]*['"]/g;
        const leftovers = (src.match(oldComponentImports) || []).filter(s => !s.includes("'./field-expression.js'"));
        assert.deepEqual(leftovers, [], 'не осталось относительных ../ импортов компонентов');
        assert.ok(!src.includes('/oda/components/'), 'в editor-form нет абсолютных путей /oda/components/');
    });

    it('form/objects подключает редактор через oda// без абсолютных путей', () => {
        const src = read('$server/$folder/$class/$data/handlers/pages/form/objects/$handler/class.js');
        assert.ok(src.includes("imports: 'oda//button, oda//editor-form'"), 'item-object-editor использует oda//-импорты');
        assert.ok(!src.includes('/oda/components/'), 'в form/objects нет абсолютных путей /oda/components/');
    });
});
