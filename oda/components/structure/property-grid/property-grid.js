/**
 * oda-property-grid — инспектор $public-свойств реактивного объекта: компактная oda-form, группы по $cat / $category.
 * Поля строятся из дескрипторов свойств ([R].props): $list → выбор, Boolean → флажок, Number → число, Date → дата,
 * icon → выбор иконки.
 *
 * Потоки данных:
 * - ЧТЕНИЕ — из данных объекта: значение свойства (`data[id]`).
 * - ЗАПИСЬ — в объект: присваивание идёт через сеттер свойства (у сущностей — `update()`, у компонентов — их сеттер).
 *
 * Только чтение (readonly):
 * - ЯВНАЯ МЕТКА: в дескрипторе свойства `$readonly: true` → всегда только чтение; `$readonly: false` → редактируемо.
 *   Метка ставится рядом с признаком дескриптора ($def/$type/$list) — иначе ядро не признает объект дескриптором.
 * - БЕЗ МЕТКИ: значение вычисляется геттером, а своего сеттера нет → записать некуда ⇒ только чтение.
 *   Правка в такое свойство иначе терялась бы молча: значение уходило в кэш реактора, а геттер возвращал своё.
 *   Свойства с собственным сеттером (в т. ч. унаследованным) редактируемы.
 */

import '/oda/components/structure/form/form.js';
import '/oda/components/structure/controls.js';
import { CONTROLS } from '/oda/components/structure/controls-map.js';
import { Reactor } from '../../../../sources/reactor.js';

const evalOpt = (val, obj) => typeof val === 'function' ? val(obj) : val;

const typeOf = (p, obj) => {
    if (p.$control)
        return undefined;
    const explicitType = evalOpt(p.$fieldType ?? p.type, obj);
    if (typeof explicitType === 'string' && explicitType)
        return explicitType;
    if (evalOpt(p.$list, obj))
        return 'select';
    if (/color/i.test(p.name))
        return 'color';
    return { Boolean: 'boolean', Number: 'number', Date: 'date' }[p.$type?.name]
        ?? (/^(icon|\w+Icon)$/.test(p.name) ? 'icon' : undefined);
};

/** только чтение: явная метка важнее умолчания */
const isReadonly = (p, obj) => {
    const explicit = evalOpt(p.$readonly, obj);
    if (explicit !== undefined)
        return !!explicit;
    return !!(p.get?.getter && !p.set?.setter);
};

/** варианты выбора: массив — как есть (без подписи — подпись из id); объект — пары {value, label} */
const itemsOf = (p, obj) => {
    const list = evalOpt(p.$list, obj);
    if (!list)
        return undefined;
    if (Array.isArray(list))
        return list.map(i => (i && typeof i === 'object' && i.label === undefined
            ? { ...i, label: String(i.value ?? i.id ?? '') }
            : i));
    if (typeof list === 'object')
        return Object.entries(list).map(([value, label]) => ({ value, label }));
};

ODA({
    is: 'oda-property-grid',
    extends: 'oda-form',
    template: /*html*/`
        <style>
            :host {
                overflow: auto;
                padding: 0;
                --form-label-width: 44%;
                border-bottom: 1px solid var(--subtle-border);
                font-size: var(--font-size-s, 12.5px);
            }
            .title {
                font-weight: 600;
                padding: var(--space-xs) var(--space-s);
            }
        </style>
    `,
    _rev: 0,
    $public: {
        /** инспектируемый объект (ODA-компонент или Reactor-сущность) */
        inspected: {
            $type: Object,
            set(n) {
                this._unwatch?.();
                this._unwatch = null;
                this._rev++;
                if (n?.addEventListener) {
                    const onChanged = () => this.refresh();
                    n.addEventListener('changed', onChanged);
                    n.addEventListener('fields-changed', onChanged);
                    this._unwatch = () => {
                        n.removeEventListener('changed', onChanged);
                        n.removeEventListener('fields-changed', onChanged);
                    };
                }
            }
        },
        dense: {
            $def: true,
            $attr: true
        }
    },
    controls: CONTROLS,
    detached() {
        this._unwatch?.();
        this._unwatch = null;
    },
    refresh() {
        this._rev++;
        for (const field of this.$$('oda-form-field')) {
            Reactor.invalidate(field, 'value');
            field.render?.();
        }
    },
    changed(field, value, data) {
        this._rev++;
        this.fire('field-changed', { field, value, data });
    },
    get label() {
        return this.inspected?.localName || this.inspected?.label || 'properties';
    },
    /** данные формы — инспектируемый объект: запись — через его сеттеры (у сущностей сеттер ведёт в `update()` — в `DATA`) */
    get data() {
        return this.inspected;
    },
    /**
     * Значение поля: у сущности источник истины — `DATA` (`update()` пишет туда мимо `Reactor.set`, поэтому
     * свойство — кэш реактора — устаревает и отдаёт `$def`, т. е. значение по умолчанию). У ODA-компонента
     * `DATA` нет — берётся само свойство.
     */
    fieldValue(field, data) {
        const own = data?.[field?.id];
        const bag = data?.DATA;
        if (bag && typeof bag === 'object' && field?.id in bag)
            return bag[field.id];
        return own;
    },
    get fields() {
        void this._rev;
        const obj = this.inspected;
        const props = Object.values(obj?.[R]?.props ?? {})
            .filter(p => p.$public && typeof p.$def?.() !== 'function' && !evalOpt(p.$hidden, obj))
            .sort((a, b) => (a.$order ?? 1000) - (b.$order ?? 1000));
        const groups = {};
        for (const p of props) {
            const cat = p.$cat || p.$category || 'main';
            const f = {
                id: p.name,
                label: evalOpt(p.$label ?? p.label, obj) || p.name,
                type: typeOf(p, obj),
                items: itemsOf(p, obj),
                readonly: isReadonly(p, obj),
                required: p.required === true,
                description: evalOpt(p.$description ?? p.description, obj),
                placeholder: evalOpt(p.$placeholder ?? p.placeholder, obj),
                pattern: p.pattern,
                min: p.min,
                max: p.max,
                step: p.step,
                icon: p.icon,
            };
            if (p.$control)
                f.control = p.$control;
            if (p.allowEmpty !== undefined)
                f.allowEmpty = p.allowEmpty;
            if (p.$suggestions !== undefined)
                f.suggestions = evalOpt(p.$suggestions, obj);
            if (p.$mode !== undefined)
                f.mode = evalOpt(p.$mode, obj);
            if (p.$hint !== undefined)
                f.hint = evalOpt(p.$hint, obj);
            (groups[cat] ??= []).push(f);
        }
        const cats = Object.entries(groups);
        if (!cats.length)
            return [];
        return cats.length === 1 ? cats[0][1] : cats.map(([id, fields]) => ({ id, label: id, fields }));
    },
    /** данные группы — тот же источник */
    dataOf(field, data) {
        return data;
    }
});
