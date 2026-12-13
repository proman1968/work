/**
 * Регрессионные проверки:
 * 1. Честный 4-цветный статус модулей (module-status.js): пустые STATIC-поля и непроверенный test_connection -> gray.
 * 2. Deep-links ?view=... в workHref / parseWorkHref / pathOfWorkHref / linkifyWork (util.js).
 * 3. oda-editor-form: light по умолчанию и secret -> Password.
 * 4. ask_user в feed.js и preview.js: hover, disabled, множественный выбор, "Выбрать все", превью.
 */
import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    evaluateModuleStatusSync,
    reportModuleConnect,
    clearModuleConnectState,
} from '../sources/server/class/module-status.js';
import {
    workHref,
    parseWorkHref,
    pathOfWorkHref,
    linkifyWork,
} from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/util.js';
import { LayoutTreeModel } from '../oda/components/layouts/layout-designer/layout-designer.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('честный статус модулей (module-status.js)', () => {
    it('модуль с незаполненными STATIC-полями (даже без required) имеет статус gray', () => {
        const modPath = '/MODULES/Коннекторы/TestGis';
        clearModuleConnectState(modPath);
        const item = {
            path: modPath,
            short: modPath,
            type: '$module',
            DATA: {
                baseUrl: 'https://api.dom.gosuslugi.ru/ExtService.svc',
                token: '',
                signingServiceUrl: '',
                METADATA: {
                    STATIC: [
                        { id: 'baseUrl', label: 'URL ExtService', type: 'Url' },
                        { id: 'token', label: 'Токен ЕСИА', type: 'Password' },
                        { id: 'signingServiceUrl', label: 'Сервис подписи по ГОСТ', type: 'Url' },
                    ],
                },
            },
        };
        const st = evaluateModuleStatusSync(item, { localEnabled: true });
        assert.equal(st.status, 'gray');
        assert.match(st.reason, /Требуется настройка/);
    });

    it('модуль с test_connection становится green только после успешной проверки, до этого gray', () => {
        const modPath = '/MODULES/Коннекторы/TestConn';
        clearModuleConnectState(modPath);
        const item = {
            path: modPath,
            short: modPath,
            type: '$module',
            test_connection: async () => ({ ok: true }),
            DATA: {
                baseUrl: 'https://example.com',
                METADATA: {
                    STATIC: [{ id: 'baseUrl', label: 'URL', type: 'Url' }],
                },
            },
        };
        assert.equal(evaluateModuleStatusSync(item, { localEnabled: true }).status, 'gray');
        reportModuleConnect(modPath, true);
        assert.equal(evaluateModuleStatusSync(item, { localEnabled: true }).status, 'green');
        reportModuleConnect(modPath, false, '401');
        assert.equal(evaluateModuleStatusSync(item, { localEnabled: true }).status, 'red');
        clearModuleConnectState(modPath);
    });

    it('автономный модуль без настроек и test_connection остаётся green', () => {
        const modPath = '/MODULES/Данные/TestAuto';
        clearModuleConnectState(modPath);
        const item = {
            path: modPath,
            short: modPath,
            type: '$module',
            DATA: {
                baseUrl: 'https://www.cbr.ru',
                METADATA: {
                    STATIC: [{ id: 'baseUrl', label: 'URL', type: 'String' }],
                },
            },
        };
        assert.equal(evaluateModuleStatusSync(item, { localEnabled: true }).status, 'green');
    });
});

describe('deep-links ?view= в WORK-ссылках (util.js)', () => {
    it('workHref, parseWorkHref и pathOfWorkHref корректно работают с ?view=system/requisites', () => {
        const href = workHref('/MODULES/Коннекторы/ГИС ЖКХ', 'system/requisites');
        assert.match(href, /\/~\/handlers\/pages\/form\/\?view=system%2Frequisites$/);
        const parsed = parseWorkHref(href);
        assert.deepEqual(parsed, {
            path: '/MODULES/Коннекторы/ГИС ЖКХ',
            view: 'system/requisites',
            nav: { view: 'system/requisites' },
        });
        assert.equal(pathOfWorkHref(href), '/MODULES/Коннекторы/ГИС ЖКХ');
    });

    it('linkifyWork сохраняет ?view=system/requisites в markdown-ссылках и голых путях', () => {
        const md = linkifyWork('Перейдите в [Свойства модуля](/MODULES/Коннекторы/ГИС_ЖКХ?view=system/requisites)');
        assert.equal(md, 'Перейдите в [Свойства модуля](/MODULES/%D0%9A%D0%BE%D0%BD%D0%BD%D0%B5%D0%BA%D1%82%D0%BE%D1%80%D1%8B/%D0%93%D0%98%D0%A1_%D0%96%D0%9A%D0%A5/~/handlers/pages/form/?view=system%2Frequisites)');
    });
});

describe('oda-editor-form и UI ask_user (проверка кода)', () => {
    it('oda-editor-form имеет light по умолчанию и переводит secret String-поля в Password', () => {
        const src = fs.readFileSync(path.join(ROOT, 'oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        assert.match(src, /background:\s*var\(--light-background\)/);
        assert.match(src, /light:\s*\{\s*\$def:\s*true,\s*\$type:\s*Boolean,\s*\$attr:\s*true/);
        assert.match(src, /if\s*\(f\?\.secret\s*&&\s*\(!raw\s*\|\|\s*norm\s*===\s*'String'\)\)\s*\r?\n\s*return\s*'Password';/);
    });

    it('feed.js и preview.js содержат hover, disabled, множественный выбор с чекбоксами и "Выбрать все"', () => {
        const feedSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/feed.js'), 'utf-8');
        assert.match(feedSrc, /\.opt:hover\b/);
        assert.match(feedSrc, /\.btns oda-button\[disabled\]/);
        assert.match(feedSrc, /Выбрать все/);
        assert.match(feedSrc, /Снять все/);
        assert.match(feedSrc, /carbon:checkbox-checked-filled/);
        assert.match(feedSrc, /answerBtnLabel/);

        const previewSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/handlers/preview/$handler/preview.js'), 'utf-8');
        assert.match(previewSrc, /Выбрать варианты…/);
        assert.match(previewSrc, /isMulti/);
    });

    it('LayoutTreeModel: каскад labelWidth/labelPosition/labelAlign/density, контейнеры, перенос и сброс', () => {
        const model = new LayoutTreeModel({
            fields: [
                { id: 'name', label: 'Название', type: 'String' },
                { id: 'url', label: 'URL', type: 'Url' },
                {
                    id: 'addr',
                    label: 'Адрес',
                    type: 'Struct',
                    children: [
                        { id: 'city', label: 'Город', type: 'String' },
                        { id: 'street', label: 'Улица', type: 'String' },
                    ],
                },
            ],
            layoutKey: '',
        });

        const grp = model.addContainer({ target: 'ROOT', kind: 'group', label: 'Реквизиты', inside: true });
        assert.ok(grp && grp.itemType === 'group');
        const spacer = model.addSpacer(grp, 4);
        assert.ok(spacer && spacer.itemType === 'spacer');

        // Каскад сверху вниз: root -> group -> field/spacer
        model.root.labelWidth = '180px';
        model.root.labelPosition = 'top';
        model.root.labelAlign = 'right';
        model.root.density = 'compact';

        const nameNode = model.root.findNode('name');
        assert.equal(grp.effectiveLabelWidth, '180px');
        assert.equal(nameNode.effectiveLabelWidth, '180px');
        assert.equal(nameNode.effectiveLabelPosition, 'top');
        assert.equal(nameNode.effectiveLabelAlign, 'right');
        assert.equal(grp.effectiveDensity, 'compact');

        // Переопределение на группе и возврат к родителю
        grp.labelWidth = '220px';
        assert.equal(spacer.effectiveLabelWidth, '220px');
        assert.equal(nameNode.effectiveLabelWidth, '180px');
        grp.labelWidth = '';
        assert.equal(spacer.effectiveLabelWidth, '180px');

        // Перенос в пустую/целевую группу разрешён в своём слое, а перенос из Struct в ROOT запрещён
        const cityNode = model.root.findNode('city');
        assert.notEqual(cityNode.layerId, grp.layerId);
        assert.equal(model.addBlock({ target: grp, items: [cityNode], align: 'left', inside: true }), null);
        assert.ok(model.addBlock({ target: grp, items: [nameNode], align: 'left', inside: true }));
        assert.equal(model.root.findNode('name').owner, grp);

        // Удаление spacer и сброс дизайна по умолчанию
        assert.ok(model.removeNode(spacer));
        assert.equal(model.root.findNode(spacer.name), null);
        model.reset();
        assert.equal(model.root.effectiveLabelWidth, '');
        assert.equal(model.root.effectiveLabelPosition, 'left');
        assert.equal(model.root.findNode(grp.name), null);
    });

    it('editor-form.js содержит подсветку allow/denied/drag-over и поповер свойств формы на oda-property-grid + oda-menu-list', () => {
        const src = fs.readFileSync(path.join(ROOT, 'oda/components/layouts/editor-form/editor-form.js'), 'utf-8');
        assert.match(src, /:host\(\[allow\]\)/);
        assert.match(src, /:host\(\[denied\]\)/);
        assert.match(src, /:host\(\[drop-to="inside"\]\)/);
        assert.match(src, /dropEffect\s*=\s*'none'/);
        assert.match(src, /Сбросить дизайн/);
        assert.match(src, /oda-property-grid/);
        assert.match(src, /oda-menu-list/);
        assert.match(src, /oda-editor-form-design-popover/);
    });
});
