import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    FieldMetadataModel,
    toFieldId,
    isValidFieldId,
    validateNewField,
    mergeFieldList,
    buildInspectorProperties,
    overriddenProperties,
    validateExpressionsInMetadata,
    FIELD_PROPERTY_REGISTRY,
    canHaveChildren,
} from '../$server/$folder/lib/field-designer/field-schema.js';

const baseState = () => ({
    baseline: {
        STATIC: [
            { id: 'наценка', label: 'Наценка', type: 'Number' },
            { id: 'label', label: 'Название', type: 'String' },
        ],
        FIELDS: [
            {
                id: 'lines',
                label: 'Товары',
                type: 'Table',
                table: true,
                FIELDS: [
                    { id: 'price', label: 'Цена', type: 'Number' },
                    { id: 'qty', label: 'Количество', type: 'Number' },
                ],
            },
            { id: 'note', label: 'Примечание', type: 'String' },
        ],
    },
    own: { STATIC: [], FIELDS: [] },
    effective: { STATIC: [], FIELDS: [] },
});

describe('field-schema: id и проверки нового поля', () => {
    it('все DATA_FIELD_TYPES допустимы канонической схемой данных (fieldType)', async () => {
        const { fieldType } = await import('../sources/data/schema.js');
        const { DATA_FIELD_TYPES } = await import('../$server/$folder/lib/field-designer/field-schema.js');
        for (const t of DATA_FIELD_TYPES)
            assert.ok(fieldType(t), `тип ${t} распознан схемой данных`);
        assert.equal(fieldType('Enum'), 'enum');
    });

    it('toFieldId: русские буквы сохраняются, пробелы → _, snake_case, цифра в начале → _', () => {
        assert.equal(toFieldId('Домашний адрес'), 'домашний_адрес');
        assert.equal(toFieldId('Наценка'), 'наценка');
        assert.equal(toFieldId('Base URL'), 'base_url');
        assert.equal(toFieldId('  Цена (со скидкой)  '), 'цена_со_скидкой');
        assert.equal(toFieldId('1 поле'), '_1_поле');
        assert.equal(toFieldId('!!!'), '');
        assert.equal(isValidFieldId('домашний_адрес'), true);
        assert.equal(isValidFieldId('домашний адрес'), false);
        assert.equal(isValidFieldId('_x1'), true);
        assert.equal(isValidFieldId('1x'), false);
    });

    it('validateNewField: дубли по label и id (без учёта регистра) отклоняются', () => {
        const existing = [
            { id: 'цена', label: 'Цена' },
            { id: 'price', label: 'Цена закупки' },
        ];
        assert.equal(validateNewField({ name: 'Цена', id: toFieldId('Цена'), existing }).ok, false);
        assert.match(validateNewField({ name: 'Цена', id: toFieldId('Цена'), existing }).error, /id|имени/);
        assert.equal(validateNewField({ name: 'Цена закупки', id: 'new_id', existing }).ok, false);
        assert.equal(validateNewField({ name: 'Количество', id: 'количество', existing }).ok, true);
        assert.equal(validateNewField({ name: 'Количество', id: 'количество', existing, selfId: 'количество' }).ok, true);
        assert.equal(validateNewField({ name: '   ', id: 'x', existing }).ok, false);
    });
});

describe('field-schema: FieldMetadataModel', () => {
    it('эффективное дерево: унаследованные раньше собственных, вложенные поля', () => {
        const model = new FieldMetadataModel(baseState());
        const tree = model.getTree({ showHidden: false });
        assert.deepEqual(tree.FIELDS.map(n => n.id), ['lines', 'note']);
        const lines = tree.FIELDS[0];
        assert.equal(lines.inherited, true);
        assert.equal(lines.children.length, 2);
        assert.equal(lines.children[0].id, 'price');
        assert.equal(lines.children[0].inherited, true);
        assert.equal(canHaveChildren(lines.descriptor, lines), true);
        assert.equal(canHaveChildren(tree.FIELDS[1].descriptor, tree.FIELDS[1]), false);
    });

    it('переопределение свойства унаследованного вложенного поля пишет в собственный слой тем же ключом FIELDS', () => {
        const model = new FieldMetadataModel(baseState());
        const uid = 'FIELDS/lines/price';
        assert.equal(model.isPropertyReadonly(uid, 'label'), false);
        assert.equal(model.isPropertyReadonly(uid, 'id'), true);
        assert.equal(model.setProperty(uid, 'label', 'Цена с НДС'), true);
        const ownLines = model.own.FIELDS.find(f => f.id === 'lines');
        assert.ok(ownLines && Array.isArray(ownLines.FIELDS), 'ключ FIELDS сохранён как в базовом дескрипторе');
        assert.deepEqual(ownLines.FIELDS, [{ id: 'price', label: 'Цена с НДС' }]);
        const node = model.findNode(uid);
        assert.equal(node.overridden, true);
        assert.equal(node.descriptor.label, 'Цена с НДС');
        assert.deepEqual(overriddenProperties(model, uid).map(x => x.key), ['label']);
        const eff = model.effectiveMetadata();
        const effLines = eff.FIELDS.find(f => f.id === 'lines');
        assert.equal(effLines.FIELDS.find(f => f.id === 'price').label, 'Цена с НДС');
        assert.equal(effLines.FIELDS.find(f => f.id === 'qty').label, 'Количество');
    });

    it('сброс свойства и сброс всех переопределений возвращают унаследованное значение', () => {
        const model = new FieldMetadataModel(baseState());
        const uid = 'FIELDS/lines/price';
        model.setProperty(uid, 'label', 'Новое');
        model.setProperty(uid, 'required', true);
        assert.equal(overriddenProperties(model, uid).length, 2);
        model.resetProperty(uid, 'label');
        assert.equal(model.findNode(uid).descriptor.label, 'Цена');
        assert.equal(model.findNode(uid).overridden, true);
        model.resetAllOverrides(uid);
        assert.equal(model.findNode(uid).overridden, false);
        assert.deepEqual(model.own.FIELDS, []);
    });

    it('унаследованное поле: отключение enabled:false скрыто по умолчанию, удаление removed:true, возврат', () => {
        const model = new FieldMetadataModel(baseState());
        const uid = 'FIELDS/note';
        model.disableField(uid);
        assert.equal(model.getTree({ showHidden: false }).FIELDS.some(n => n.id === 'note'), false);
        const hidden = model.getTree({ showHidden: true }).FIELDS.find(n => n.id === 'note');
        assert.equal(hidden.disabled, true);
        model.enableField(uid);
        assert.equal(model.findNode(uid).disabled, false);
        model.removeInheritedField(uid);
        assert.equal(model.getTree({ showHidden: false }).FIELDS.some(n => n.id === 'note'), false);
        const ghost = model.getTree({ showHidden: true }).FIELDS.find(n => n.id === 'note');
        assert.equal(ghost.removed, true);
        assert.equal(ghost.inherited, true);
        const saved = model.saveMetadata().FIELDS.find(f => f.id === 'note');
        assert.equal(saved?.removed, true, 'в payload сохранения уходит маркер removed:true');
        model.restoreInheritedField(uid);
        assert.ok(model.findNode(uid));
        assert.equal(model.findNode(uid).removed, false);
        assert.equal(model.findNode(uid).overridden, false);
    });

    it('добавление собственного поля и вложенного табличного поля; id нового редактируется до сохранения', () => {
        const model = new FieldMetadataModel(baseState());
        const res = model.addField({ kind: 'FIELDS', name: 'Домашний адрес', type: 'String' });
        assert.equal(res.ok, true);
        assert.equal(res.uid, 'FIELDS/домашний_адрес');
        assert.equal(model.addField({ kind: 'FIELDS', name: 'Домашний адрес', type: 'String' }).ok, false);
        const added = model.findNode(res.uid);
        assert.equal(added.inherited, false);
        assert.equal(model.getTree({ showHidden: false }).FIELDS.at(-1).id, 'домашний_адрес');
        assert.deepEqual(model.own.FIELDS.at(-1), { id: 'домашний_адрес', label: 'Домашний адрес', type: 'String' });

        const tab = model.addField({ kind: 'FIELDS', parentUid: 'FIELDS/lines', name: 'Комментарий', type: 'String' });
        assert.equal(tab.ok, true);
        assert.equal(tab.uid, 'FIELDS/lines/комментарий');
        const ownLines = model.own.FIELDS.find(f => f.id === 'lines');
        assert.ok(ownLines.FIELDS.some(f => f.id === 'комментарий'));
        assert.ok(model.findNode('FIELDS/lines').children.some(n => n.id === 'комментарий'));

        const table = model.addField({ kind: 'FIELDS', name: 'Позиции', tabular: true });
        assert.equal(table.ok, true);
        assert.equal(table.descriptor.type, 'Table');
        assert.equal(table.descriptor.table, true);
        assert.deepEqual(table.descriptor.fields, []);

        // существующее собственное поле id не меняет; новое можно переименовать
        assert.equal(model.setProperty('FIELDS/домашний_адрес', 'id', 'адрес_дом'), true);
        assert.equal(model.findNode('FIELDS/адрес_дом')?.id, 'адрес_дом');
        assert.equal(model.setProperty('FIELDS/note', 'id', 'note2'), false);
    });

    it('собственное поле удаляется только из собственного слоя; унаследованное — нельзя удалить физически', () => {
        const model = new FieldMetadataModel(baseState());
        const own = model.addField({ kind: 'FIELDS', name: 'Моё поле', type: 'String' });
        assert.equal(model.removeOwnField('FIELDS/note'), false);
        assert.equal(model.removeOwnField(own.uid), true);
        assert.equal(model.findNode(own.uid), null);
        assert.equal(model.removeInheritedField(own.uid), false);
    });

    it('STATIC: дескрипторы и переопределение унаследованного статического свойства', () => {
        const model = new FieldMetadataModel(baseState());
        assert.deepEqual(model.getTree({ showHidden: false }).STATIC.map(n => n.id), ['наценка', 'label']);
        model.setProperty('STATIC/наценка', 'label', 'Торговая наценка');
        assert.equal(model.findNode('STATIC/наценка').descriptor.label, 'Торговая наценка');
        assert.equal(model.findNode('STATIC/наценка').overridden, true);
        const added = model.addField({ kind: 'STATIC', name: 'Ставка НДС', type: 'Number' });
        assert.equal(added.ok, true);
        assert.equal(added.uid, 'STATIC/ставка_ндс');
    });

    it('инспектор: категории, редакторы и readonly id; прочие ключи JSON', () => {
        const model = new FieldMetadataModel(baseState());
        model.setExtraJson('FIELDS/note', '{"customKey": 42}');
        assert.equal(model.findNode('FIELDS/note').descriptor.customKey, 42);
        const props = buildInspectorProperties(model, 'FIELDS/note');
        assert.equal(props.type.$cat, 'Основные');
        const typeList = props.type.$list({ _model: model, _uid: 'FIELDS/note' });
        assert.ok(typeList.String);
        assert.ok(!typeList.Button, 'для FIELDS не предлагаются типы редактора вроде Button');
        assert.ok(props.type.$list({ _model: model, _uid: 'STATIC/наценка' }).Button, 'для STATIC доступны типы редактора');
        assert.equal(props.expression.$control, 'work-expression-input');
        assert.equal(props.icon.$fieldType, 'icon');
        assert.equal(props.expression.$cat, 'Поведение и вычисления');
        assert.equal(props.id.$readonly(), true);
        assert.equal(props.extra.$cat, 'Прочее');
        assert.match(props.extra.get(), /customKey/);
        assert.equal(props.enabled.get(), true);
        assert.ok(FIELD_PROPERTY_REGISTRY.when);
        model.setProperty('FIELDS/note', 'enabled', false);
        assert.equal(props.enabled.get(), false);
    });

    it('подсказки выражений содержат поля, STATIC и функции', () => {
        const model = new FieldMetadataModel(baseState());
        model.addField({ kind: 'FIELDS', name: 'Цена продажи', type: 'Number' });
        const list = model.suggestionsFor('FIELDS/note');
        assert.ok(list.some(s => s.value === '@note'));
        assert.ok(list.some(s => s.value === '@цена_продажи'));
        assert.ok(list.some(s => s.value === 'STATIC/@наценка'));
        assert.ok(list.some(s => s.value === 'round('));
    });

    it('валидация выражений в метаданных', () => {
        const bad = validateExpressionsInMetadata({
            FIELDS: [{ id: 'a', expression: '@x * ' }, { id: 'b', when: '@y > 0' }],
            STATIC: [{ id: 's', expression: 'if (@a) then 1 else 2' }],
        });
        assert.equal(bad.length, 2);
        assert.match(bad[0], /FIELDS:a\.expression/);
        assert.match(bad[1], /неизвестное поле «y»/);
        assert.deepEqual(validateExpressionsInMetadata({ FIELDS: [{ id: 'a', expression: '@a * 2' }] }), []);
    });

    it('baseline с removed:true скрывается; вложенные removed-маркеры сохраняются в saveMetadata', () => {
        const model = new FieldMetadataModel({
            baseline: {
                STATIC: [],
                FIELDS: [
                    { id: 'скрытое', label: 'Скрытое', removed: true },
                    { id: 'родитель', label: 'Родитель', fields: [{ id: 'ребёнок', label: 'Ребёнок' }] },
                ],
            },
            own: { STATIC: [], FIELDS: [{ id: 'родитель', fields: [{ id: 'ребёнок', removed: true }] }] },
            effective: { STATIC: [], FIELDS: [] },
        });
        assert.deepEqual(model.getTree({ showHidden: true }).FIELDS.filter(n => n.depth === 0).map(n => n.id), ['родитель']);
        const parent = model.getTree({ showHidden: true }).FIELDS.find(n => n.id === 'родитель');
        assert.equal(parent.children.find(n => n.id === 'ребёнок')?.removed, true);
        const savedParent = model.saveMetadata().FIELDS.find(f => f.id === 'родитель');
        assert.equal(savedParent.fields.find(f => f.id === 'ребёнок').removed, true);
    });

    it('mergeFieldList повторяет слияние слоёв: removed убирает, поля дополняются', () => {
        const merged = mergeFieldList(
            [{ id: 'a', label: 'A', fields: [{ id: 'x', label: 'X' }] }, { id: 'b' }],
            [{ id: 'a', fields: [{ id: 'y', label: 'Y' }] }, { id: 'b', removed: true }, { id: 'c' }],
        );
        assert.deepEqual(merged.map(f => f.id), ['a', 'c']);
        assert.deepEqual(merged[0].fields.map(f => f.id), ['x', 'y']);
    });
});
