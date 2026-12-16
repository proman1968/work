import { Reactor } from '../../../../sources/reactor.js';
import { buildInspectorProperties } from './field-schema.js';

/**
 * Реактивный адаптер выбранного дескриптора поля для штатного `oda-property-grid`.
 * Свойства и категории строятся из FIELD_PROPERTY_REGISTRY; запись идёт в FieldMetadataModel.
 */
export class FieldDescriptorInspector extends Reactor {
    constructor(model, uid) {
        super();
        this._model = model;
        this._uid = uid;
    }

    get uid() {
        return this._uid;
    }

    get $public() {
        return buildInspectorProperties(this._model, this._uid);
    }

    get displayLabel() {
        const node = this._model.findNode(this._uid);
        return node?.label || node?.id || '';
    }
}

export function createFieldInspector(model, uid) {
    return Reactor.activate(new FieldDescriptorInspector(model, uid));
}
