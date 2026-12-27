import {
  FieldMetadataModel,
  overriddenProperties,
  validateExpressionsInMetadata,
  fieldTypesFor,
  canHaveChildren,
  toFieldId,
  validateNewField,
} from '/~/lib/field-designer/field-schema.js';
import { createFieldInspector } from '/~/lib/field-designer/field-inspector.js';

const rawBodies = new WeakMap();

function clonePlainValue(val) {
  if (val == null || typeof val !== 'object')
    return val;
  if (Array.isArray(val))
    return val.map(clonePlainValue);
  const out = {};
  for (const k of Object.keys(val)) {
    const v = val[k];
    if (typeof v !== 'function')
      out[k] = clonePlainValue(v);
  }
  return out;
}

function parseListTokens(value) {
  if (value == null)
    return [];
  const raw = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const item of raw) {
    const s = String(item ?? '').trim();
    if (s && !out.includes(s))
      out.push(s);
  }
  return out;
}

function listValuesOf(list) {
  if (list == null || list === '')
    return [];
  let raw;
  if (Array.isArray(list))
    raw = list.map(item => item && typeof item === 'object' ? (item.value ?? item.id ?? item.label ?? '') : item);
  else if (typeof list === 'string')
    raw = list.split(list.includes('|') ? '|' : (list.includes(';') ? ';' : ','));
  else if (typeof list === 'object')
    raw = Object.keys(list);
  else
    return [];
  const out = [];
  for (const item of raw) {
    const s = String(item ?? '').trim();
    if (s && !out.includes(s))
      out.push(s);
  }
  return out;
}

function normalizeFieldValue(field, value, allValues) {
  if (!field || typeof field !== 'object')
    return value;
  if (field.multiple === true) {
    const sourceList = field.optionsFrom ? parseListTokens(allValues?.[field.optionsFrom]) : field.list;
    const allowed = listValuesOf(sourceList);
    if (field.optionsFrom && !allowed.length)
      return '';
    const strict = field.optionsFrom ? true : (field.allowOther !== true && allowed.length > 0);
    const out = [];
    for (const token of parseListTokens(value)) {
      if (strict && !allowed.includes(token))
        continue;
      if (!out.includes(token))
        out.push(token);
    }
    return out.join(', ');
  }
  if (field.optionsFrom) {
    const allowed = parseListTokens(allValues?.[field.optionsFrom]);
    const s = String(value ?? '').trim();
    if (!allowed.length)
      return '';
    return s && allowed.includes(s) ? s : '';
  }
  return value;
}

export default {
  label: 'Свойства',
  description: 'Название, статические свойства, секретные параметры и раскладка формы узла',
  icon: 'editor:mode-edit',
  order: 10,
  allowSave: true,
  hasSettings: true,
  async allowUse() {
    return true;
  },
  component: {
    imports: 'oda//icon, oda//button, /oda/components/layouts/editor-form/editor-form.js, /oda/components/structure/property-grid/property-grid.js, /oda/tools/styles/theme-settings.js',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: hidden;
                background: var(--content-background);
                color: var(--content-color);
            }
            .req-scroll {
                @apply --vertical;
                @apply --flex;
                overflow: auto;
                min-height: 0;
            }
            oda-editor-form {
                @apply --flex;
                width: 100%;
                min-height: 0;
            }
            .designer {
                @apply --vertical;
                @apply --flex;
                min-height: 0;
                overflow: hidden;
            }
            .designer-toolbar {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                padding: 6px 10px;
                border-bottom: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                min-height: 34px;
                flex-shrink: 0;
            }
            .designer-title {
                font-weight: 600;
                font-size: 13px;
            }
            .designer-status {
                @apply --muted;
                font-size: 12px;
                margin-left: auto;
            }
            .designer-layout {
                @apply --horizontal;
                @apply --flex;
                min-height: 0;
                overflow: hidden;
                align-items: stretch;
            }
            .tree-pane {
                @apply --vertical;
                width: 310px;
                min-width: 220px;
                max-width: 42%;
                min-height: 0;
                border-right: 1px solid var(--subtle-border);
                background: var(--content-background);
            }
            .props-pane {
                @apply --vertical;
                @apply --flex;
                min-width: 0;
                min-height: 0;
                overflow: auto;
                background: var(--content-background);
            }
            .tree-scroll {
                @apply --vertical;
                @apply --flex;
                overflow: auto;
                min-height: 0;
                padding: 4px 0 12px;
            }
            .tree-row {
                @apply --horizontal;
                align-items: center;
                gap: 4px;
                min-height: 28px;
                padding: 2px 8px;
                box-sizing: border-box;
                cursor: pointer;
                border-radius: 4px;
                margin: 0 4px;
                user-select: none;
                min-width: 0;
            }
            .tree-row:hover {
                background: var(--subtle-background);
            }
            .tree-row.selected {
                background: var(--selected-background, var(--accent-soft));
                outline: 1px solid color-mix(in oklch, var(--accent-color) 35%, transparent);
            }
            .tree-row.branch .row-label {
                font-weight: 700;
                letter-spacing: .02em;
            }
            .tree-row.group {
                min-height: 22px;
                cursor: default;
                color: var(--muted-color);
                font-size: 11.5px;
                text-transform: uppercase;
                letter-spacing: .04em;
            }
            .tree-row.muted .row-label {
                color: var(--muted-color);
            }
            .row-label {
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                min-width: 0;
                font-size: 13px;
            }
            .row-id {
                @apply --muted;
                font-family: var(--font-mono, monospace);
                font-size: 11px;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                max-width: 45%;
                flex-shrink: 1;
            }
            .row-badge {
                font-size: 10.5px;
                padding: 1px 5px;
                border-radius: 999px;
                background: var(--accent-soft);
                color: var(--accent-color);
                white-space: nowrap;
                flex-shrink: 0;
            }
            .row-badge.disabled {
                background: var(--subtle-background);
                color: var(--muted-color);
            }
            .row-badge.removed {
                background: var(--error-soft);
                color: var(--error-color);
            }
            .tree-spacer {
                @apply --flex;
                min-width: 4px;
            }
            .row-add {
                @apply --no-flex;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 22px;
                height: 22px;
                padding: 0;
                border: 1px solid transparent;
                border-radius: 4px;
                background: transparent;
                color: var(--accent-color);
                cursor: pointer;
                font-size: 16px;
                line-height: 1;
                flex-shrink: 0;
            }
            .row-add:hover {
                background: var(--accent-soft);
                border-color: color-mix(in oklch, var(--accent-color) 30%, transparent);
            }
            .props-header {
                @apply --vertical;
                gap: 6px;
                padding: 8px 10px;
                border-bottom: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                flex-shrink: 0;
            }
            .props-title-row {
                @apply --horizontal;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
                min-width: 0;
            }
            .props-title {
                font-weight: 600;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .props-id {
                font-family: var(--font-mono, monospace);
                font-size: 11.5px;
                color: var(--muted-color);
            }
            .props-actions {
                @apply --horizontal;
                flex-wrap: wrap;
                gap: 6px;
                align-items: center;
            }
            .props-btn {
                font: inherit;
                font-size: 12px;
                padding: 3px 8px;
                border-radius: 4px;
                border: 1px solid var(--border-color);
                background: var(--content-background);
                color: var(--content-color);
                cursor: pointer;
            }
            .props-btn:hover {
                border-color: var(--accent-color);
                background: var(--accent-soft);
                color: var(--accent-color);
            }
            .props-btn.danger:hover {
                border-color: var(--error-color);
                background: var(--error-soft);
                color: var(--error-color);
            }
            .override-list {
                @apply --horizontal;
                flex-wrap: wrap;
                align-items: center;
                gap: 4px;
            }
            .override-title {
                font-size: 11.5px;
                color: var(--muted-color);
            }
            .override-chip {
                @apply --horizontal;
                align-items: center;
                gap: 2px;
                font-size: 11.5px;
                padding: 1px 4px 1px 7px;
                border-radius: 999px;
                background: var(--content-background);
                border: 1px solid var(--subtle-border);
            }
            .override-chip button {
                border: none;
                background: transparent;
                color: var(--error-color);
                cursor: pointer;
                font-size: 13px;
                line-height: 1;
                padding: 0 2px;
            }
            oda-property-grid {
                @apply --flex;
                min-height: 0;
            }
            .empty-hint {
                padding: 16px;
                color: var(--muted-color);
                font-size: 13px;
            }
            .back-to-tree {
                display: none;
                font: inherit;
                font-size: 12.5px;
                padding: 6px 10px;
                border: none;
                border-bottom: 1px solid var(--subtle-border);
                background: var(--subtle-background);
                color: var(--accent-color);
                cursor: pointer;
                text-align: left;
            }
            .modal-backdrop {
                position: fixed;
                inset: 0;
                z-index: 1000;
                background: color-mix(in oklch, var(--content-color) 32%, transparent);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 16px;
            }
            .modal {
                @apply --vertical;
                width: min(420px, 100%);
                background: var(--content-background);
                color: var(--content-color);
                border: 1px solid var(--border-color);
                border-radius: var(--radius-m, 12px);
                box-shadow: var(--elevation-3, 0 12px 32px rgba(0,0,0,.24));
                padding: 14px;
                gap: 10px;
                box-sizing: border-box;
            }
            .modal-title {
                font-weight: 700;
                font-size: 14px;
            }
            .modal-field {
                @apply --vertical;
                gap: 4px;
                font-size: 12.5px;
            }
            .modal-field input[type="text"],
            .modal-field select {
                font: inherit;
                padding: 5px 8px;
                border: 1px solid var(--control-border-color, var(--border-color));
                border-radius: 4px;
                background: var(--content-background);
                color: var(--content-color);
                box-sizing: border-box;
                width: 100%;
            }
            .modal-id-preview {
                font-family: var(--font-mono, monospace);
                font-size: 12px;
                color: var(--muted-color);
                overflow-wrap: anywhere;
            }
            .modal-check {
                @apply --horizontal;
                align-items: center;
                gap: 6px;
                font-size: 12.5px;
            }
            .modal-error {
                color: var(--error-color);
                font-size: 12px;
                min-height: 1em;
                white-space: pre-wrap;
            }
            .modal-actions {
                @apply --horizontal;
                justify-content: flex-end;
                gap: 8px;
                margin-top: 4px;
            }
            .modal-actions button {
                font: inherit;
                font-size: 12.5px;
                padding: 5px 12px;
                border-radius: 5px;
                border: 1px solid var(--border-color);
                background: var(--content-background);
                color: var(--content-color);
                cursor: pointer;
            }
            .modal-actions button.primary {
                background: var(--accent-color);
                border-color: var(--accent-color);
                color: var(--accent-back);
            }
            @media (max-width: 768px) {
                .designer-layout {
                    flex-direction: column;
                }
                .tree-pane {
                    width: 100%;
                    max-width: none;
                    min-width: 0;
                    flex: 1;
                    border-right: none;
                }
                .props-pane {
                    flex: 1;
                }
                .designer-layout.show-props .tree-pane {
                    display: none;
                }
                .designer-layout:not(.show-props) .props-pane {
                    display: none;
                }
                .back-to-tree {
                    display: block;
                }
            }
        </style>
        <oda-theme-settings style="margin:12px 12px 0;flex-shrink:0"></oda-theme-settings>
        <div class="req-scroll vertical flex" ~if="!fieldsMode && schema && editing">
            <oda-editor-form class="flex" hide-title defer-layout-save ::design-mode="designMode" :layout-key="layoutKey"
                :readonly="!canEdit" :metadata="schema" :data="editing" :context="formContext"
                @input="onFormInput" @change="onFormInput" @cell-changed="onFormInput"
                @field-action="onFieldAction" @layout-changed="onLayoutChanged"></oda-editor-form>
        </div>
        <div ~if="!fieldsMode && !schema" style="padding:20px;color:var(--muted-color);">Для этого узла статические поля не объявлены.</div>

        <div class="designer vertical flex" ~if="fieldsMode">
            <div class="designer-toolbar horizontal">
                <span class="designer-title">Поля</span>
                <span class="designer-status">{{metaStatus}}</span>
                <button type="button" class="props-btn" ~if="metaConflict" @tap="reloadMetaConflict()">Перечитать с сервера</button>
            </div>
            <div class="designer-layout horizontal flex" ~class="{ 'show-props': mobileProps }">
                <div class="tree-pane vertical">
                    <div class="tree-scroll vertical">
                        <div ~for="treeRows" class="tree-row"
                            ~class="{ selected: $for.item.selected, muted: $for.item.muted, branch: $for.item.rowType === 'branch', group: $for.item.rowType === 'group' }"
                            ~style="'padding-left: ' + (8 + $for.item.depth * 16) + 'px'"
                            :title="$for.item.title || ''"
                            @tap="onTreeRowTap($for.item)">
                            <oda-icon ~if="$for.item.expandable" :icon="$for.item.expanded ? 'icons:expand-more' : 'icons:chevron-right'"
                                :icon-size="15" @tap.stop="toggleRowExpand($for.item)"></oda-icon>
                            <oda-icon ~if="$for.item.icon && !$for.item.expandable" :icon="$for.item.icon" :icon-size="15"></oda-icon>
                            <span class="row-label">{{$for.item.label}}</span>
                            <span class="row-id" ~if="$for.item.idText && $for.item.idText !== $for.item.label">{{$for.item.idText}}</span>
                            <span class="row-badge" ~if="$for.item.badge"
                                ~class="{ disabled: $for.item.badgeKind === 'disabled', removed: $for.item.badgeKind === 'removed' }">{{$for.item.badge}}</span>
                            <span class="tree-spacer flex"></span>
                            <button type="button" class="row-add" ~if="$for.item.canAdd" title="Добавить поле"
                                @tap.stop="openAddDialog($for.item)">+</button>
                            <button type="button" class="row-add" ~if="$for.item.rowType === 'branch' && $for.item.kind === 'FIELDS'"
                                :title="showHiddenFields ? 'Скрыть отключённые и удалённые' : 'Показать скрытые и удалённые'"
                                @tap.stop="toggleHiddenFields()">{{showHiddenFields ? '−' : '…'}}</button>
                        </div>
                    </div>
                </div>
                <div class="props-pane vertical flex">
                    <button type="button" class="back-to-tree" @tap="mobileProps = false">← К дереву</button>
                    <div ~if="selectedNode" class="props-header vertical">
                        <div class="props-title-row horizontal">
                            <span class="props-title">{{selectedNode.label}}</span>
                            <span class="props-id">{{selectedNode.id}}</span>
                            <span class="tree-spacer flex"></span>
                            <div class="props-actions horizontal">
                                <button type="button" class="props-btn" ~if="selectedNode.inherited && !selectedNode.removed && overrideItems.length"
                                    title="Сбросить все переопределения поля" @tap="resetAllProps()">Сбросить переопределения</button>
                                <button type="button" class="props-btn" ~if="!selectedNode.removed && !selectedNode.disabled"
                                    @tap="disableSelected()">Отключить</button>
                                <button type="button" class="props-btn" ~if="selectedNode.disabled"
                                    @tap="enableSelected()">Включить</button>
                                <button type="button" class="props-btn danger" ~if="selectedNode.inherited && !selectedNode.removed"
                                    @tap="removeSelected()">Удалить</button>
                                <button type="button" class="props-btn" ~if="selectedNode.removed"
                                    @tap="restoreSelected()">Вернуть</button>
                                <button type="button" class="props-btn danger" ~if="!selectedNode.inherited && !selectedNode.removed"
                                    @tap="removeSelected()">Удалить поле</button>
                            </div>
                        </div>
                        <div class="override-list horizontal" ~if="overrideItems.length && selectedNode.inherited">
                            <span class="override-title">Переопределено:</span>
                            <span class="override-chip" ~for="overrideItems">
                                {{$for.item.label}}
                                <button type="button" title="Сбросить к унаследованному" @tap.stop="resetProp($for.item.key)">↺</button>
                            </span>
                        </div>
                    </div>
                    <oda-property-grid ~if="inspector" :inspected="inspector" @field-changed="onInspectorChanged"></oda-property-grid>
                    <div class="empty-hint" ~if="!inspector">Выберите поле в дереве или добавьте новое кнопкой «+».</div>
                </div>
            </div>

            <div class="modal-backdrop" ~if="addDialog" @tap="closeAddDialog()">
                <div class="modal vertical" @tap.stop>
                    <div class="modal-title">Новое поле {{addDialog.kind === 'STATIC' ? '(STATIC)' : ''}}</div>
                    <label class="modal-field">Имя поля
                        <input type="text" :value="addDialog.name" placeholder="Например, Домашний адрес" autofocus
                            @input="setAddName($this.value)" @keydown="onAddKeyDown($event)">
                    </label>
                    <div class="modal-id-preview">id: {{addDialog.id || '—'}}</div>
                    <label class="modal-field" ~if="!addDialog.tabular">Тип
                        <select :value="addDialog.type" @change="setAddType($this.value)">
                            <option ~for="dialogFieldTypes" :value="$for.item" :selected="$for.item === addDialog.type">{{$for.item}}</option>
                        </select>
                    </label>
                    <label class="modal-check">
                        <input type="checkbox" :checked="addDialog.tabular" @change="setAddTabular($this.checked)">
                        <span>Табличное (таблица с подполями)</span>
                    </label>
                    <div class="modal-error">{{addDialog.error}}</div>
                    <div class="modal-actions">
                        <button type="button" @tap="closeAddDialog()">Отмена</button>
                        <button type="button" class="primary" @tap="confirmAddDialog()">Добавить</button>
                    </div>
                </div>
            </div>
        </div>
    `,
    $handler: null,
    $form: null,
    canEdit: true,
    get allowSave() {
      return Boolean(this.canEdit && (this.schema || (this.fieldsMode && this.metaModel)));
    },
    get canSave() {
      return Boolean(this.canEdit);
    },
    get hasSettings() {
      return Boolean(this.canEdit && (this.schema || this.fieldsMode));
    },
    designMode: false,
    fieldsMode: false,
    schema: null,
    editing: null,
    formContext: null,
    hasConnectionTest: false,
    testing: false,
    _dirty: false,
    _layoutDirty: false,
    _layoutKind: 'LAYOUT',
    _initialSnap: '',
    _initialClassSnap: '',
    reqStatus: '',
    metaModel: null,
    metaStatus: '',
    metaTick: 0,
    metaLoaded: false,
    metaConflict: false,
    dataConflict: false,
    selectedUid: '',
    inspector: null,
    expandedNodes: { STATIC: true, FIELDS: true },
    showHiddenFields: false,
    mobileProps: false,
    addDialog: null,
    _saving: false,
    _metaSelectionAfterLoad: '',
    $item: {
      $def: null,
      set(n, o) {
        if (o && this._onChanged)
          o.unlisten?.('changed', this._onChanged);
        if (o && o !== n) {
          this._resetMetaModel();
          this.fieldsMode = false;
          this.metaStatus = '';
          this.metaConflict = false;
          this.dataConflict = false;
          this.expandedNodes = { STATIC: true, FIELDS: true };
          this.showHiddenFields = false;
          this.mobileProps = false;
        }
        if (n) {
          this._onChanged ??= () => this._handleExternalChanged();
          n.listen?.('changed', this._onChanged);
          this._syncRequisites(n);
        }
      }
    },
    get tabTitle() {
      return this.$handler?.DATA?.label || this.$handler?.label || 'Свойства';
    },
    get layoutKey() {
      const p = this.$item?.short || this.$item?.path || this.$item?.id || '';
      return p ? `class-static:${p}` : '';
    },
    get fieldTypes() {
      return fieldTypesFor(this.addDialog?.kind || 'FIELDS');
    },
    get dialogFieldTypes() {
      return this.fieldTypes;
    },
    _isNonSavedField(f) {
      return Boolean(f?.readonly === true || String(f?.type || '').trim().toLowerCase() === 'button');
    },
    _snapValueOf(f, obj) {
      const raw = obj?.[f?.id];
      if (f?.multiple === true)
        return parseListTokens(raw).join(', ');
      const type = String(f?.type || '').trim().toLowerCase();
      if (type === 'table' || type === 'array')
        return Array.isArray(raw) ? raw : (raw == null || raw === '' ? [] : raw);
      return raw ?? '';
    },
    _snapOf(obj) {
      const fields = this.schema?.FIELDS || [];
      const out = {};
      for (const f of fields) {
        if (f?.id && !this._isNonSavedField(f))
          out[f.id] = this._snapValueOf(f, obj);
      }
      return JSON.stringify(out);
    },
    _isSecretField(f) {
      return Boolean(f?.secret || f?.isSecret === true);
    },
    _nonSecretSnapOf(obj) {
      const fields = this.schema?.FIELDS || [];
      const out = {};
      for (const f of fields) {
        if (f?.id && !this._isSecretField(f) && !this._isNonSavedField(f))
          out[f.id] = this._snapValueOf(f, obj);
      }
      return JSON.stringify(out);
    },
    get metaDirty() {
      void this.metaTick;
      return Boolean(this.metaModel?.isDirty());
    },
    _formDataDirty() {
      if (!this.editing || !this.schema)
        return false;
      if (this._layoutDirty && this.canEdit)
        return true;
      return this._dirty && this._snapOf(this.editing) !== this._initialSnap;
    },
    get isChanged() {
      return this.isDirty();
    },
    isDirty() {
      void this.metaTick;
      if (this.metaModel?.isDirty())
        return true;
      if (!this.editing || !this.schema)
        return false;
      if (this._layoutDirty && this.canEdit)
        return true;
      if (!this._dirty)
        return false;
      return this._snapOf(this.editing) !== this._initialSnap;
    },
    showSettings() {
      if (this.canEdit)
        this.toggleDesignMode();
    },
    get headerStatus() {
      return this.reqStatus || '';
    },
    get headerActions() {
      if (!this.canEdit) return [];
      const actions = [];
      if (this.fieldsMode) {
        actions.push({
          id: 'fields',
          icon: 'icons:view-list',
          label: 'Готово',
          title: 'Редактор полей и статических свойств класса',
          active: true,
          onClick: () => this.toggleFieldsMode(),
        });
        return actions;
      }
      if (this.schema) {
        actions.push({
          id: 'design',
          icon: 'icons:settings',
          label: this.designMode ? 'Готово' : 'Дизайн',
          title: 'Дизайн расположения и кастомизация полей формы',
          active: Boolean(this.designMode),
          onClick: () => this.toggleDesignMode(),
        });
      }
      if (!this.designMode) {
        actions.push({
          id: 'fields',
          icon: 'icons:view-list',
          label: 'Поля',
          title: 'Дерево полей и статических свойств с редактором свойств',
          active: false,
          onClick: () => this.toggleFieldsMode(),
        });
      }
      return actions;
    },
    toggleDesignMode() {
      if (!this.canEdit)
        return;
      if (this.fieldsMode)
        return;
      this.designMode = !this.designMode;
      this.$subviewHost?.refreshHeader?.();
    },
    async toggleFieldsMode() {
      if (!this.canEdit)
        return;
      if (this.fieldsMode) {
        if (this.metaModel?.isDirty()) {
          const leave = await this._confirmLeaveMeta();
          if (!leave)
            return;
          if (leave === 'discard')
            this._resetMetaModel();
        }
        this.fieldsMode = false;
        this.addDialog = null;
        this.mobileProps = false;
        this.metaConflict = false;
        this.$subviewHost?.refreshHeader?.();
        this._notifyForm();
        return;
      }
      if (this.designMode)
        this.designMode = false;
      if (this._layoutDirty) {
        const leave = await this._confirmLeaveLayout();
        if (!leave)
          return;
        if (leave === 'discard') {
          this._layoutDirty = false;
          const edForm = this.$?.('oda-editor-form');
          edForm?.commitLayout?.();
          this.schema = this.schema ? { ...this.schema } : this.schema;
          this._notifyForm();
        }
      }
      await this._ensureFieldDesignerLoaded();
      if (!this.metaModel || !this.metaModel.isDirty()) {
        await this._loadMetaState({ preserveSelection: Boolean(this.selectedUid) });
      }
      else if (this.metaConflict) {
        const choice = await this._askMetaConflict();
        if (choice === 'reload') {
          await this._loadMetaState({ preserveSelection: true });
          this.metaStatus = 'Схема перечитана с сервера';
          this._notifyForm();
          return;
        }
        if (choice !== 'mine')
          return;
        this.metaConflict = false;
      }
      this.fieldsMode = true;
      this.metaStatus = '';
      this.$subviewHost?.refreshHeader?.();
      this._notifyForm();
    },
    async _ensureFieldDesignerLoaded() {
      if (typeof globalThis.ODA === 'undefined' || typeof globalThis.customElements === 'undefined')
        return;
      if (this._fieldDesignerLoading)
        return this._fieldDesignerLoading;
      this._fieldDesignerLoading = (async () => {
        try {
          if (!customElements.get('work-expression-input'))
            await import('/~/lib/field-designer/field-designer.js');
          await ODA.waitReg?.('work-expression-input');
        }
        catch { /* редактор выражения не критичен для открытия дерева полей */ }
      })();
      return this._fieldDesignerLoading;
    },
    _resetMetaModel() {
      this.metaModel = null;
      this.metaLoaded = false;
      this.metaConflict = false;
      this.selectedUid = '';
      this.inspector = null;
      this.addDialog = null;
      this.metaTick++;
    },
    async _confirmLeaveLayout() {
      const msg = 'Есть несохранённые изменения раскладки формы.';
      try {
        if (typeof WORK?.showDialog === 'function') {
          const el = ODA.createElement('p', {
            textContent: msg,
            style: 'margin: var(--space-l); max-width: min(440px, 90vw); white-space: pre-wrap; line-height: 1.45;',
          });
          const res = await WORK.showDialog(el, {
            TITLE: { label: 'Несохранённые изменения', icon: 'icons:warning' },
            allowClose: true,
            OK: null,
            BUTTONS: [
              { label: 'Сохранить', icon: 'icons:save', success: true },
              { label: 'Не сохранять', icon: 'icons:delete', error: true },
            ],
          });
          if (res === 1) {
            try {
              await this.save();
            }
            catch {
              return false;
            }
            return 'saved';
          }
          return res === 2 ? 'discard' : false;
        }
      }
      catch (err) {
        if (globalThis.WORK?.CancelError && err instanceof globalThis.WORK.CancelError)
          return false;
      }
      return typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? (window.confirm(msg + ' Выйти без сохранения?') ? 'discard' : false)
        : 'discard';
    },
    async _confirmLeaveMeta() {
      const msg = 'В полях есть несохранённые изменения.';
      try {
        if (typeof WORK?.showDialog === 'function') {
          const el = ODA.createElement('p', {
            textContent: msg,
            style: 'margin: var(--space-l); max-width: min(440px, 90vw); white-space: pre-wrap; line-height: 1.45;',
          });
          const res = await WORK.showDialog(el, {
            TITLE: { label: 'Несохранённые изменения', icon: 'icons:warning' },
            allowClose: true,
            OK: null,
            BUTTONS: [
              { label: 'Сохранить', icon: 'icons:save', success: true },
              { label: 'Не сохранять', icon: 'icons:delete', error: true },
            ],
          });
          if (res === 1) {
            try {
              await this.save();
            }
            catch {
              return false;
            }
            return this.metaModel?.isDirty() ? false : 'saved';
          }
          return res === 2 ? 'discard' : false;
        }
      }
      catch (err) {
        if (globalThis.WORK?.CancelError && err instanceof globalThis.WORK.CancelError)
          return false;
        // fallback ниже
      }
      return typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? (window.confirm(msg + ' Выйти без сохранения?') ? 'discard' : false)
        : 'discard';
    },
    async reloadMetaConflict() {
      await this._loadMetaState({ preserveSelection: true });
      this.metaStatus = 'Схема перечитана с сервера';
      this._notifyForm();
      this.$subviewHost?.refreshHeader?.();
    },
    async _askDataConflict() {
      return this._askMetaConflict('Свойства узла изменены на сервере, а в форме есть несохранённые правки.');
    },
    async _askMetaConflict(msg = 'Схема класса изменена на сервере, а в полях есть несохранённые правки.') {
      try {
        if (typeof WORK?.showDialog === 'function') {
          const el = ODA.createElement('p', {
            textContent: msg,
            style: 'margin: var(--space-l); max-width: min(460px, 90vw); white-space: pre-wrap; line-height: 1.45;',
          });
          const res = await WORK.showDialog(el, {
            TITLE: { label: 'Конфликт изменений', icon: 'icons:warning' },
            allowClose: true,
            OK: null,
            BUTTONS: [
              { label: 'Сохранить моё', icon: 'icons:save', success: true },
              { label: 'Перечитать с сервера', icon: 'icons:refresh' },
            ],
          });
          if (res === 1)
            return 'mine';
          if (res === 2)
            return 'reload';
          return '';
        }
      }
      catch (err) {
        if (globalThis.WORK?.CancelError && err instanceof globalThis.WORK.CancelError)
          return '';
      }
      return typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? (window.confirm(msg + ' Сохранить своё поверх серверного?') ? 'mine' : 'reload')
        : 'mine';
    },
    async _resolveCanEdit(item) {
      let canEdit = true;
      if (!globalThis.WORK?.DEV_MODE && item?.roles) {
        const roles = await Promise.resolve(item.roles).catch(() => null);
        if (Array.isArray(roles))
          canEdit = roles.includes('BOSS') || roles.includes('USER');
      }
      return canEdit;
    },
    async _loadMetaState({ preserveSelection = false } = {}) {
      const item = this.$item;
      if (!item || typeof item.fetch !== 'function')
        return;
      try {
        const body = await Promise.resolve(item.body).catch(() => null);
        if (body && typeof body === 'object')
          rawBodies.set(this, body);
        const res = await item.fetch('metadata_state');
        this.metaModel = new FieldMetadataModel(res || {});
        this.metaLoaded = true;
        this.metaConflict = false;
        this.metaTick++;
        if (!preserveSelection)
          this.selectedUid = '';
        else if (this.selectedUid && !this.metaModel.findNode(this.selectedUid))
          this.selectedUid = '';
        this._syncInspector();
        this._notifyForm();
        this.$subviewHost?.refreshHeader?.();
      }
      catch (e) {
        this.metaLoaded = false;
        this.metaStatus = String(e?.message || e || 'Ошибка загрузки метаданных');
        this._notice(this.metaStatus, { error: true });
      }
    },
    _syncInspector() {
      if (this.selectedUid && this.metaModel?.findNode(this.selectedUid)) {
        this.inspector = createFieldInspector(this.metaModel, this.selectedUid);
      }
      else {
        this.inspector = null;
        if (this.selectedUid)
          this.selectedUid = '';
      }
    },
    _rebuildMetaUi({ keepSelection = true } = {}) {
      this.metaTick++;
      if (!keepSelection)
        this.selectedUid = '';
      this._syncInspector();
      this._notifyForm();
      this.$subviewHost?.refreshHeader?.();
    },
    _metaChanged({ rebuildInspector = false } = {}) {
      this.metaStatus = '';
      this.metaTick++;
      if (rebuildInspector)
        this._syncInspector();
      else {
        // инспектор мог потерять узел (например, после переименования)
        if (this.selectedUid && !this.metaModel?.findNode(this.selectedUid))
          this._syncInspector();
      }
      this._notifyForm();
      this.$subviewHost?.refreshHeader?.();
    },
    onLayoutChanged(e) {
      // Событие layout-changed всплывает и от вложенных компонентов (смена их свойства layout) —
      // реагируем только на событие самой формы с признаком dirty (ODA упаковывает detail в detail.value).
      const detail = e?.detail?.value;
      if (!detail || typeof detail !== 'object' || !Object.prototype.hasOwnProperty.call(detail, 'dirty'))
        return;
      this._layoutDirty = Boolean(detail.dirty);
      this.reqStatus = '';
      this._notifyForm();
    },
    _notifyForm() {
      this.$form?.syncFromView?.(this);
      this.$subviewHost?.refreshHeader?.();
    },
    /** Сообщение пользователю — всплывающим тостом, чтобы редактор полей не сдвигался. */
    _notice(text, { error = false, kind = '' } = {}) {
      const msg = String(text ?? '').trim();
      if (!msg)
        return;
      const toastKind = error ? 'error' : (kind === 'info' ? 'info' : 'success');
      const notify = error
        ? (globalThis.WORK?.notifyError || globalThis.ODA?.notifyError)
        : (globalThis.WORK?.notify || globalThis.ODA?.notify);
      const fallback = globalThis.WORK?.toast || globalThis.ODA?.toast;
      try {
        if (typeof notify === 'function')
          notify(msg, { kind: toastKind });
        else
          fallback?.(msg, { kind: toastKind });
      }
      catch { /* уведомление не должно ломать форму */ }
    },
    async attached() {
      if (this.$item) {
        this._onChanged ??= () => this._handleExternalChanged();
        this.$item.unlisten?.('changed', this._onChanged);
        this.$item.listen?.('changed', this._onChanged);
        if (this._syncedFor !== this.$item)
          await this._syncRequisites(this.$item);
      }
    },
    detached() {
      if (this._externalRefreshTimer) {
        clearTimeout(this._externalRefreshTimer);
        this._externalRefreshTimer = null;
      }
      if (this.$item && this._onChanged)
        this.$item.unlisten?.('changed', this._onChanged);
    },
    _handleExternalChanged() {
      if (this._saving || this.testing || !this.$item)
        return;
      if (this._externalRefreshTimer)
        clearTimeout(this._externalRefreshTimer);
      this._externalRefreshTimer = setTimeout(async () => {
        this._externalRefreshTimer = null;
        if (this._saving || this.testing || !this.$item)
          return;
        const metaDirty = Boolean(this.metaModel?.isDirty());
        const formDirty = this._formDataDirty();
        if (formDirty)
          this.dataConflict = true;
        if (metaDirty) {
          this.metaConflict = true;
          this.metaStatus = 'Схема изменена на сервере — при сохранении выберите: сохранить моё или перечитать.';
          this._notice(this.metaStatus, { kind: 'info' });
          this._notifyForm();
          return;
        }
        if (formDirty) {
          this._notice('Свойства обновлены на сервере. При сохранении выберите: сохранить моё или перечитать.', { kind: 'info' });
          if (this.metaModel)
            await this._loadMetaState({ preserveSelection: true });
          this._notifyForm();
          return;
        }
        await this._syncRequisites(this.$item, { preserveUi: true });
        if (this.metaModel)
          await this._loadMetaState({ preserveSelection: Boolean(this.selectedUid) });
      }, 80);
    },
    async _syncRequisites(item, { preserveUi = false } = {}) {
      this._syncedFor = item;
      const seq = (this._syncSeq = (this._syncSeq || 0) + 1);
      if (!preserveUi) {
        this.reqStatus = '';
        this.schema = null;
        this.editing = null;
        this.hasConnectionTest = false;
        this._dirty = false;
        this._layoutDirty = false;
        this._pendingInitialSnap = false;
        this._initialSnap = '';
        this._initialClassSnap = '';
        this._notifyForm();
      }
      try {
        const canEdit = await this._resolveCanEdit(item);
        if (seq !== this._syncSeq) return;
        this.canEdit = canEdit;
        if (!canEdit) {
          this.designMode = false;
          this.fieldsMode = false;
        }
        const md = await item.metadata;
        if (seq !== this._syncSeq) return;
        const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
        const rawList = Array.isArray(raw) ? raw : Array.isArray(raw?.fields) ? raw.fields : [];
        const list = rawList.filter(f => f && f.enabled !== false);
        if (!list.length) {
          this.schema = null;
          this.editing = null;
          this._pendingInitialSnap = false;
          this._initialSnap = '{}';
          this._initialClassSnap = '{}';
          this._notifyForm();
          return;
        }
        const body = await item.body;
        if (seq !== this._syncSeq) return;
        if (preserveUi && this.isDirty()) return;
        const rawBody = body && typeof body === 'object' ? body : {};
        rawBodies.set(this, rawBody);
        const ed = {};
        for (const f of list) {
          if (f?.id && f.id in rawBody && typeof rawBody[f.id] !== 'function')
            ed[f.id] = clonePlainValue(rawBody[f.id]);
        }
        // Чтение терпимо к массивам: многозначные поля хранятся строкой через запятую; зависимые — только из источника
        for (const f of list) {
          if (!f?.id || !(f.id in ed))
            continue;
          if (f.multiple === true)
            ed[f.id] = parseListTokens(ed[f.id]).join(', ');
        }
        for (const f of list) {
          if (!f?.id || !f.optionsFrom)
            continue;
          const allowed = parseListTokens(ed[f.optionsFrom]);
          if (f.multiple === true) {
            const tokens = parseListTokens(ed[f.id]);
            ed[f.id] = tokens.filter(t => allowed.includes(t)).join(', ');
          }
          else {
            const cur = String(ed[f.id] ?? '').trim();
            ed[f.id] = !allowed.length || (cur && !allowed.includes(cur)) ? '' : cur;
          }
        }
        if (list.some(f => f?.id === 'label') && !String(ed.label || '').trim()) {
          ed.label = item.DATA?.label || item.label || item.id || '';
        }
        if (list.some(f => f?.id === 'version')) {
          const rawV = rawBody.version ?? item.DATA?.ownData?.version ?? item.DATA?.version;
          const numV = typeof rawV === 'number' && Number.isFinite(rawV) && rawV >= 0
            ? Math.trunc(rawV)
            : (/^\d+$/.test(String(rawV ?? '').trim()) ? Number(rawV) : 0);
          ed.version = numV;
        }
        if (list.some(f => this._isSecretField(f)) && typeof item.fetch === 'function') {
          const secRes = await item.fetch('static_secrets_get').catch(() => null);
          if (seq !== this._syncSeq) return;
          if (preserveUi && this.isDirty()) return;
          if (secRes?.values && typeof secRes.values === 'object') {
            for (const [k, v] of Object.entries(secRes.values))
              ed[k] = v;
          }
          this.hasConnectionTest = Boolean(secRes?.hasTest || typeof item.test_connection === 'function');
        }
        else {
          this.hasConnectionTest = typeof item.test_connection === 'function';
        }
        const uiFields = list.map(f => {
          if (f?.isSecret === true && (!f.type || String(f.type).toLowerCase() === 'string'))
            return { ...f, type: 'password' };
          return f;
        });
        if (this.hasConnectionTest && !uiFields.some(f => String(f?.type || '').toLowerCase() === 'button' && f?.method === 'test_connection') && item.DATA?.hideAutoConnectionTest !== true) {
          uiFields.push({
            id: 'test_conn_btn',
            label: 'Проверить подключение',
            type: 'Button',
            icon: 'carbon:plug',
            method: 'test_connection',
            span: 4,
          });
        }
        let parentObj = item.$parent || null;
        if (!parentObj && item.parent)
          parentObj = await Promise.resolve(item.parent).catch(() => null);
        let infoObj = null;
        const infoMethod = item.DATA?.requisitesInfoMethod;
        if (infoMethod && typeof item.fetch === 'function')
          infoObj = await item.fetch(infoMethod).catch(() => null);
        if (seq !== this._syncSeq) return;
        this.formContext = { $item: item, $parent: parentObj, $info: infoObj, $static: rawBody };
        this._layoutKind = md?.STATIC?.length ? 'STATIC_LAYOUT' : 'LAYOUT';
        this.schema = {
          path: item.path || '',
          title: item.label || item.id || '',
          FIELDS: uiFields,
          LAYOUT: (md?.STATIC?.length ? md?.STATIC_LAYOUT : md?.LAYOUT) || md?.STATIC_LAYOUT || md?.LAYOUT || null,
        };
        this.editing = ed;
        this._dirty = false;
        this._layoutDirty = false;
        this._initialSnap = this._snapOf(ed);
        this._initialClassSnap = this._nonSecretSnapOf(ed);
        this._pendingInitialSnap = true;
        this._notifyForm();
      } catch (e) {
        if (!preserveUi) {
          this.reqStatus = String(e?.message || e || 'Ошибка загрузки свойств');
          this.schema = null;
          this.editing = null;
          this._pendingInitialSnap = false;
        }
      }
    },
    onRender() {
      if (!this._pendingInitialSnap)
        return;
      const edForm = this.$?.('oda-editor-form');
      if (!edForm)
        return;
      this._pendingInitialSnap = false;
      if (this._dirty || this._layoutDirty)
        return;
      // Первичная отрисовка редактора могла применить значения по умолчанию/выражения —
      // они входят в исходный снимок и не активируют Save.
      try { void edForm.computedValues; } catch { /* ignore */ }
      if (!this.editing || !this.schema)
        return;
      this._initialSnap = this._snapOf(this.editing);
      this._initialClassSnap = this._nonSecretSnapOf(this.editing);
      if (typeof this.async === 'function')
        this.async(() => this._notifyForm(), 0);
    },
    onFormInput() {
      this.reqStatus = '';
      // Грязным считаем только реальное отличие от исходного снимка:
      // начальное заполнение и служебные события не активируют Save.
      this._dirty = Boolean(this.editing && this.schema && this._snapOf(this.editing) !== this._initialSnap);
      this._notifyForm();
    },
    async onFieldAction(e) {
      const payload = e?.detail?.value || e?.detail || {};
      const field = payload.field;
      if (!field || !this.$item)
        return;
      if (field.dialogImports && field.dialogComponent) {
        try {
          const modUrl = field.dialogImports.startsWith('~/') ? '/' + field.dialogImports : field.dialogImports;
          await import(modUrl);
          await ODA.waitReg?.(field.dialogComponent);
          const el = ODA.createElement(field.dialogComponent, {
            $item: this.$item,
            $formView: this,
            field,
          });
          await WORK.showDialog(el, {
            allowClose: true,
            TITLE: { label: field.dialogTitle || field.label || 'Действие', icon: field.icon || 'icons:settings' },
            OK: null,
            CANCEL: { label: 'Закрыть', icon: 'icons:close' },
          });
        }
        catch (err) {
          if (!(err instanceof WORK.CancelError)) {
            this._notice(String(err?.message || err), { error: true });
            this._notifyForm();
          }
        }
        return;
      }
      if (!field.method)
        return;
      if (field.method === 'test_connection') {
        await this.testConnection();
        return;
      }
      if (this.testing || field._busy)
        return;
      field._busy = true;
      this.testing = true;
      this.reqStatus = 'Выполняется…';
      this._notifyForm();
      try {
        const res = await this.$item.fetch(field.method, { place: this.$item.path });
        if (res?.error || res?.ok === false) {
          this._notice(String(res?.error || res?.message || 'Ошибка выполнения действия'), { error: true });
          this.reqStatus = 'Ошибка';
        }
        else {
          const keys = res?.updated && typeof res.updated === 'object' ? Object.keys(res.updated) : [];
          this._notice(res?.message || res?.note || (keys.length ? `Обновлено: ${keys.join(', ')}.` : `Действие «${field.label}» выполнено.`));
          this.reqStatus = 'Выполнено';
        }
      }
      catch (err) {
        this._notice(String(err?.message || err), { error: true });
        this.reqStatus = 'Ошибка';
      }
      finally {
        field._busy = false;
        this.testing = false;
        this.$item?.reset?.();
        await this.$item?.info?.({ deep: 0, reset: true }).catch(() => null);
        this.$item?.fire?.('changed');
        await this._syncRequisites(this.$item, { preserveUi: true }).catch(() => {});
        this._notifyForm();
      }
    },
    async testConnection({ afterSave = false } = {}) {
      if (!this.$item?.fetch || this.testing) return;
      this.testing = true;
      this._notifyForm();
      try {
        const res = await this.$item.fetch('test_connection', { place: this.$item.path });
        if (res?.ok) {
          const cnt = Array.isArray(res.tools) ? res.tools.length : null;
          this._notice(res.message || (cnt != null
            ? `${afterSave ? 'Сохранено. ' : ''}Подключение успешно (инструментов MCP: ${cnt}).`
            : `${afterSave ? 'Сохранено. ' : ''}Подключение успешно.`));
          this.reqStatus = 'Подключено';
        }
        else {
          this._notice((afterSave ? 'Параметры сохранены, но проверка подключения не прошла: ' : 'Проверка подключения: ')
            + (res?.error || 'ошибка соединения'), { error: true });
          this.reqStatus = 'Ошибка подключения';
        }
      }
      catch (e) {
        this._notice((afterSave ? 'Параметры сохранены, но проверка подключения не прошла: ' : '') + String(e?.message || e), { error: true });
        this.reqStatus = 'Ошибка подключения';
      }
      finally {
        this.testing = false;
        this.$item?.reset?.();
        await this.$item?.info?.({ deep: 0, reset: true }).catch(() => null);
        this.$item?.fire?.('changed');
        this._notifyForm();
      }
    },

    /* ---------- дерево полей / редактор метаданных ---------- */

    get selectedNode() {
      void this.metaTick;
      if (!this.metaModel || !this.selectedUid)
        return null;
      return this.metaModel.findNode(this.selectedUid);
    },
    get overrideItems() {
      void this.metaTick;
      if (!this.metaModel || !this.selectedUid)
        return [];
      return overriddenProperties(this.metaModel, this.selectedUid);
    },
    get treeRows() {
      void this.metaTick;
      const model = this.metaModel;
      if (!model)
        return [];
      const tree = model.getTree({ showHidden: this.showHiddenFields });
      const rows = [];
      const expanded = this.expandedNodes || {};
      const isExpanded = key => expanded[key] !== false && (key === 'STATIC' || key === 'FIELDS' ? expanded[key] !== false : expanded[key] === true);
      const pushNode = (node, depth) => {
        const hasChildren = Array.isArray(node.children) && node.children.length > 0;
        const rowKey = node.uid;
        const expandedNode = expanded[rowKey] === true;
        const badge = node.removed ? 'удалено' : node.disabled ? 'отключено' : node.overridden ? 'переопределено' : '';
        rows.push({
          key: rowKey,
          rowType: 'field',
          kind: node.kind,
          node,
          depth,
          label: node.label,
          idText: node.id,
          icon: hasChildren ? '' : (node.kind === 'STATIC' ? 'icons:list' : 'icons:label'),
          badge,
          badgeKind: node.removed ? 'removed' : node.disabled ? 'disabled' : '',
          muted: Boolean(node.disabled || node.removed),
          selected: node.uid === this.selectedUid,
          expandable: hasChildren,
          expanded: expandedNode,
          canAdd: node.kind === 'FIELDS' && !node.removed && canHaveChildren(node.descriptor, node),
          title: `${node.label} (${node.id})`,
        });
        if (hasChildren && expandedNode) {
          for (const child of node.children)
            pushNode(child, depth + 1);
        }
      };
      const pushBranch = (kind, label, icon) => {
        const branchKey = kind;
        const branchExpanded = expanded[branchKey] !== false;
        rows.push({
          key: branchKey,
          rowType: 'branch',
          kind,
          depth: 0,
          label,
          icon,
          idText: '',
          badge: '',
          muted: false,
          selected: false,
          expandable: true,
          expanded: branchExpanded,
          canAdd: true,
          title: label,
        });
        if (!branchExpanded)
          return;
        if (kind === 'STATIC') {
          for (const node of tree.STATIC || [])
            pushNode(node, 1);
          return;
        }
        const inherited = (tree.FIELDS || []).filter(n => n.inherited);
        const own = (tree.FIELDS || []).filter(n => !n.inherited);
        const group = (key, title, list) => {
          const groupExpanded = expanded[key] !== false;
          rows.push({
            key,
            rowType: 'group',
            kind,
            depth: 1,
            label: `${title} (${list.length})`,
            icon: '',
            idText: '',
            badge: '',
            muted: false,
            selected: false,
            expandable: true,
            expanded: groupExpanded,
            canAdd: false,
            title,
          });
          if (!groupExpanded)
            return;
          for (const node of list)
            pushNode(node, 2);
        };
        group('group:inherited', 'Унаследованные', inherited);
        group('group:own', 'Собственные', own);
      };
      pushBranch('STATIC', 'STATIC', 'icons:list');
      pushBranch('FIELDS', 'FIELDS', 'icons:view-list');
      return rows;
    },
    onTreeRowTap(row) {
      if (!row)
        return;
      if (row.rowType === 'branch') {
        this.toggleRowExpand(row);
        return;
      }
      if (row.rowType === 'group') {
        this.toggleRowExpand(row);
        return;
      }
      if (row.node) {
        this.selectedUid = row.node.uid;
        this.mobileProps = true;
        this._syncInspector();
        this.metaTick++;
      }
    },
    toggleRowExpand(row) {
      if (!row || !row.expandable)
        return;
      const key = row.key;
      const current = row.expanded;
      this.expandedNodes = { ...(this.expandedNodes || {}), [key]: !current };
      this.metaTick++;
    },
    toggleHiddenFields() {
      this.showHiddenFields = !this.showHiddenFields;
      this.metaTick++;
    },
    openAddDialog(row) {
      if (!row || !this.metaModel)
        return;
      const kind = row.kind || (row.node?.kind) || 'FIELDS';
      const parentUid = row.rowType === 'field' ? row.node?.uid || '' : '';
      if (row.rowType === 'field' && kind !== 'FIELDS')
        return;
      if (row.rowType === 'field' && !canHaveChildren(row.node?.descriptor, row.node))
        return;
      this.addDialog = {
        kind,
        parentUid,
        name: '',
        type: 'String',
        tabular: false,
        id: '',
        error: '',
      };
      this.metaTick++;
    },
    closeAddDialog() {
      this.addDialog = null;
      this.metaTick++;
    },
    _refreshAddDialogId() {
      const dlg = this.addDialog;
      if (!dlg)
        return;
      dlg.id = toFieldId(dlg.name);
      const check = validateNewField({
        name: dlg.name,
        id: dlg.id,
        existing: this.metaModel?.existingFields() || [],
      });
      dlg.error = dlg.name.trim() && !check.ok ? check.error : '';
      this.metaTick++;
    },
    setAddName(value) {
      if (!this.addDialog)
        return;
      this.addDialog = { ...this.addDialog, name: String(value ?? '') };
      this._refreshAddDialogId();
      this.metaTick++;
    },
    setAddType(value) {
      if (!this.addDialog)
        return;
      this.addDialog = { ...this.addDialog, type: String(value || 'String') };
      this.metaTick++;
    },
    setAddTabular(value) {
      if (!this.addDialog)
        return;
      this.addDialog = { ...this.addDialog, tabular: Boolean(value) };
      this.metaTick++;
    },
    onAddKeyDown(e) {
      if (e?.key === 'Enter') {
        e.preventDefault();
        this.confirmAddDialog();
      }
      else if (e?.key === 'Escape') {
        e.preventDefault();
        this.closeAddDialog();
      }
    },
    confirmAddDialog() {
      const dlg = this.addDialog;
      if (!dlg || !this.metaModel)
        return;
      const id = toFieldId(dlg.name);
      const check = validateNewField({
        name: dlg.name,
        id,
        existing: this.metaModel.existingFields(),
      });
      if (!check.ok) {
        this.addDialog = { ...dlg, id, error: check.error };
        this.metaTick++;
        return;
      }
      const res = this.metaModel.addField({
        kind: dlg.kind,
        parentUid: dlg.parentUid,
        name: dlg.name,
        type: dlg.type,
        tabular: dlg.tabular,
        id,
      });
      if (!res.ok) {
        this.addDialog = { ...dlg, id, error: res.error };
        this.metaTick++;
        return;
      }
      const node = this.metaModel.findNode(res.uid);
      // раскрыть ветки/родителей до нового узла
      const expanded = { ...(this.expandedNodes || {}) };
      if (dlg.kind === 'STATIC')
        expanded.STATIC = true;
      else {
        expanded.FIELDS = true;
        expanded[node?.inherited ? 'group:inherited' : 'group:own'] = true;
      }
      if (node) {
        for (const n of this.metaModel.allNodes(true)) {
          if (n.uid === node.uid)
            break;
          if (node.path.slice(0, n.path.length).join('/') === n.path.join('/') && n.uid !== node.uid)
            expanded[n.uid] = true;
        }
      }
      this.expandedNodes = expanded;
      this.addDialog = null;
      this.selectedUid = res.uid;
      this.mobileProps = true;
      if (node?.disabled || node?.removed)
        this.showHiddenFields = true;
      this._metaChanged({ rebuildInspector: true });
    },
    resetProp(key) {
      if (!this.metaModel || !this.selectedUid)
        return;
      if (this.metaModel.resetProperty(this.selectedUid, key))
        this._metaChanged({ rebuildInspector: true });
    },
    resetAllProps() {
      if (!this.metaModel || !this.selectedUid)
        return;
      if (this.metaModel.resetAllOverrides(this.selectedUid)) {
        this.showHiddenFields = true;
        this._metaChanged({ rebuildInspector: true });
      }
    },
    disableSelected() {
      if (!this.metaModel || !this.selectedUid)
        return;
      if (this.metaModel.disableField(this.selectedUid)) {
        this.showHiddenFields = true;
        this._metaChanged({ rebuildInspector: true });
      }
    },
    enableSelected() {
      if (!this.metaModel || !this.selectedUid)
        return;
      if (this.metaModel.enableField(this.selectedUid))
        this._metaChanged({ rebuildInspector: true });
    },
    async removeSelected() {
      if (!this.metaModel || !this.selectedUid)
        return;
      const node = this.selectedNode;
      if (!node)
        return;
      if (node.inherited) {
        if (this.metaModel.removeInheritedField(this.selectedUid)) {
          this.showHiddenFields = true;
          this._metaChanged({ rebuildInspector: true });
        }
        return;
      }
      const msg = `Удалить поле «${node.label || node.id}»?`;
      let ok = false;
      try {
        if (typeof WORK?.showConfirm === 'function')
          ok = await WORK.showConfirm(msg);
        else if (typeof window !== 'undefined' && typeof window.confirm === 'function')
          ok = window.confirm(msg);
        else
          ok = true;
      }
      catch {
        ok = false;
      }
      if (!ok)
        return;
      if (this.metaModel.removeOwnField(this.selectedUid)) {
        this.selectedUid = '';
        this.inspector = null;
        this._metaChanged({ rebuildInspector: true });
      }
    },
    restoreSelected() {
      if (!this.metaModel || !this.selectedUid)
        return;
      if (this.metaModel.restoreInheritedField(this.selectedUid))
        this._metaChanged({ rebuildInspector: true });
    },
    onInspectorChanged() {
      const model = this.metaModel;
      if (!model)
        return;
      if (model.lastRenameUid) {
        this.selectedUid = model.lastRenameUid;
        model.lastRenameUid = '';
        this._metaChanged({ rebuildInspector: true });
        return;
      }
      this._metaChanged({ rebuildInspector: false });
    },

    async save() {
      if (!this.$item?.save) return;
      const metaDirty = Boolean(this.metaModel?.isDirty());
      const fields = this.schema?.FIELDS || [];
      if (!this.editing && !metaDirty) return;
      if (metaDirty && this.metaConflict) {
        const choice = await this._askMetaConflict();
        if (choice === 'reload') {
          await this._loadMetaState({ preserveSelection: true });
          this.metaStatus = 'Схема перечитана с сервера';
          this._notifyForm();
          return;
        }
        if (choice !== 'mine')
          return;
        this.metaConflict = false;
      }
      if (this.dataConflict && this._formDataDirty()) {
        const choice = await this._askDataConflict();
        if (choice === 'reload') {
          await this._syncRequisites(this.$item);
          if (this.metaModel)
            await this._loadMetaState({ preserveSelection: true });
          this.dataConflict = false;
          this.reqStatus = 'Свойства перечитаны с сервера';
          this._notifyForm();
          return;
        }
        if (choice !== 'mine')
          return;
        this.dataConflict = false;
      }
      if (metaDirty) {
        const meta = this.metaModel.saveMetadata();
        const exprErrors = validateExpressionsInMetadata(meta);
        if (exprErrors.length) {
          this.metaStatus = 'Ошибка выражений: ' + exprErrors[0];
          this._notice(this.metaStatus, { error: true });
          this._notifyForm();
          throw new Error(this.metaStatus);
        }
      }
      if (this.editing) {
        // Нормализация перед проверкой обязательных и сохранением: строка через запятую, только допустимые значения
        for (const f of fields) {
          if (!f?.id || this._isNonSavedField(f))
            continue;
          const prev = this.editing[f.id];
          const next = normalizeFieldValue(f, prev, this.editing);
          if (next !== prev)
            this.editing[f.id] = next;
        }
        const edForm = this.$?.('oda-editor-form');
        const missing = fields.filter(f => f?.required && !this._isNonSavedField(f) && !edForm?.isFieldHiddenByWhen?.(f) && !String(this.editing[f.id] ?? '').trim());
        if (missing.length) {
          this.reqStatus = `Заполните обязательное поле: ${missing.map(f => f.label || f.id).join(', ')}`;
          this._notice(this.reqStatus, { error: true });
          this._notifyForm();
          throw new Error(this.reqStatus);
        }
      }
      this.reqStatus = 'Сохранение…';
      this._saving = true;
      this._notifyForm();
      try {
        const hasSecrets = fields.some(f => this._isSecretField(f));
        const classChanged = this._nonSecretSnapOf(this.editing) !== this._initialClassSnap;
        const layoutChanged = Boolean(this._layoutDirty);
        const edForm = this.$?.('oda-editor-form');
        const nextLayout = layoutChanged ? edForm?.exportLayout?.() : null;
        let payload;
        if (hasSecrets && !classChanged && !layoutChanged && !metaDirty) {
          payload = {};
          for (const f of fields) {
            if (this._isSecretField(f) && f.id)
              payload[f.id] = this.editing[f.id] ?? '';
          }
        }
        else {
          const rawBody = rawBodies.get(this) || {};
          payload = Object.defineProperties({}, Object.getOwnPropertyDescriptors(rawBody));
          if (this.editing) {
            for (const f of fields) {
              if (!f?.id || this._isNonSavedField(f)) continue;
              const val = clonePlainValue(this.editing[f.id]);
              const existed = f.id in rawBody;
              const isEmpty = val === undefined || val === '' || (Array.isArray(val) && val.length === 0);
              if (this._isSecretField(f) || existed || !isEmpty)
                payload[f.id] = val;
            }
          }
          if (layoutChanged || metaDirty) {
            const baseMeta = rawBody.METADATA && typeof rawBody.METADATA === 'object' ? clonePlainValue(rawBody.METADATA) : {};
            const nextMeta = { ...baseMeta };
            if (layoutChanged && nextLayout != null)
              nextMeta[this._layoutKind || 'LAYOUT'] = nextLayout;
            if (metaDirty) {
              const eff = this.metaModel.saveMetadata();
              nextMeta.FIELDS = eff.FIELDS;
              nextMeta.STATIC = eff.STATIC;
            }
            payload.METADATA = nextMeta;
          }
        }
        await this.$item.save(payload);
        if (layoutChanged) {
          edForm?.commitLayout?.();
          this._layoutDirty = false;
          if (this.schema && nextLayout != null)
            this.schema = { ...this.schema, LAYOUT: nextLayout };
        }
        if (this.editing && this.$item.DATA && typeof this.editing.label === 'string' && this.editing.label.trim())
          this.$item.DATA.label = this.editing.label.trim();
        if (this.editing && this.$item.DATA && 'color' in this.editing)
          this.$item.DATA.color = typeof this.editing.color === 'string' ? this.editing.color.trim() : '';
        this.$item.increaseVersion?.();
        const freshBody = await Promise.resolve(this.$item.body).catch(() => null);
        if (freshBody && typeof freshBody === 'object') {
          rawBodies.set(this, freshBody);
          if (this.editing && 'version' in freshBody)
            this.editing = { ...this.editing, version: freshBody.version };
        }
        if (metaDirty) {
          this.metaModel?.markSaved();
          this.metaConflict = false;
        }
        this.dataConflict = false;
        this.$item.fire?.('changed');
        if (hasSecrets && typeof this.$item.fetch === 'function') {
          const secRes = await this.$item.fetch('static_secrets_get').catch(() => null);
          if (secRes?.values && typeof secRes.values === 'object' && this.editing)
            this.editing = { ...this.editing, ...secRes.values };
        }
        if (this.editing) {
          this._initialSnap = this._snapOf(this.editing);
          this._initialClassSnap = this._nonSecretSnapOf(this.editing);
          this._dirty = false;
          this._pendingInitialSnap = false;
        }
        this.reqStatus = 'Сохранено';
        this._notice('Свойства сохранены.');
        if (metaDirty || this.fieldsMode)
          await this._loadMetaState({ preserveSelection: true });
        this.$item.fire?.('changed');
        this._notifyForm();
        if (this.hasConnectionTest)
          await this.testConnection({ afterSave: true });
      } catch (e) {
        this.reqStatus = String(e?.message || e);
        this._notice(this.reqStatus, { error: true });
        this._notifyForm();
        throw e;
      } finally {
        this._saving = false;
      }
    }
  }
};
