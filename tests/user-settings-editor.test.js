/**
 * R1 «единые Настройки»:
 *  - settings $user — редактор oda-editor-form (секция «ИИ Агент»: Select модели + Boolean звука),
 *    dirty по снимку, save через WORK.saveUserSettings (writeOwnSettings), очистка кэша LS при пустой модели;
 *  - единый ярлык «Настройки» и первая позиция: order — общий ключ очередности (плоско order → label,
 *    группы — только разделители), settings (5) выше Профиля, requisites (5) выше Действий (30)/Структуры (20);
 *  - единый источник модели WORK.userSettings.aiModel (prompt-bar/consultant/chat пишут сервер, LS — кэш).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { importWorkModule } from './helpers/work-import.js';

// Профиль подключает user-profile.js с ODA-регистрацией компонента — в Node достаточно заглушки.
globalThis.ODA ??= function () {};

// BroadcastChannel в Node (в отличие от браузера) держит event-loop открытым до close().
// В тестах проверяем saveUserSettings, а не шину, — отключаем её, чтобы процесс завершался штатно.
const _origBroadcastChannel = globalThis.BroadcastChannel;
globalThis.BroadcastChannel = undefined;
after(() => { globalThis.BroadcastChannel = _origBroadcastChannel; });

const settingsDef = (await importWorkModule('$server/$folder/$class/$structure/$user/handlers/pages/form/system/settings/$handler/class.js')).default;
const reqClassDef = (await importWorkModule('$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js')).default;
const reqProjectDef = (await importWorkModule('$server/$folder/$class/$structure/$project/handlers/pages/form/system/requisites/$handler/class.js')).default;
const profileDef = (await importWorkModule('$server/$folder/$class/$structure/$user/handlers/pages/form/system/profile/$handler/class.js')).default;
const model = await importWorkModule('$server/$folder/lib/user-ai-model.js');

/** Экземпляр компонента settings без ODA: методы/геттеры берём с прототипа, состояние задаём явно. */
function makeView() {
    const view = Object.create(settingsDef.component);
    view.$item = { id: 'u1', path: '/USERS/u1', DATA: { label: 'Тестов Иван' } };
    view.$form = null;
    view.$subviewHost = null;
    view.schema = null;
    view.editing = null;
    view.chatModels = [];
    view.systemDefaultModel = '';
    view.secrets = [];
    view.permissions = [];
    view.statusText = '';
    view.statusError = false;
    view._dirty = false;
    view._initialSnap = '';
    view._saving = false;
    return view;
}

function mockWork({ settings = { chatSound: true, aiModel: '' }, models = [{ path: '/MODELS/Local/Qwen3', label: 'Qwen3 (Local)', active: true }] } = {}) {
    const saved = [];
    const lsStore = {};
    globalThis.localStorage = {
        getItem: k => (k in lsStore ? lsStore[k] : null),
        setItem: (k, v) => { lsStore[k] = String(v); },
        removeItem: k => { delete lsStore[k]; },
        _store: lsStore,
    };
    globalThis.WORK = {
        uid: 'u1',
        DEV_MODE: false,
        userSettings: { chatSound: true, aiModel: '', pinnedUsers: [] },
        authEvents: { addEventListener() {}, removeEventListener() {} },
        _applyUserSettings(s) { this.userSettings = { ...this.userSettings, ...s }; return this.userSettings; },
        async saveUserSettings(patch) { saved.push(patch); this.userSettings = { ...this.userSettings, ...patch }; return this.userSettings; },
        async fetch(path, method) {
            if (method === 'user_settings_get') return { ...settings };
            if (method === 'agent_chat_models') return models;
            if (method === 'agent_default_model') return '/MODELS/Local/Qwen3';
            if (method === 'user_secrets_list') return { secrets: [] };
            if (method === 'user_permissions_list') return { grants: [] };
            if (method === 'user_settings_save') { saved.push({ server: true }); return { ...settings }; }
            return null;
        },
    };
    return { saved, lsStore };
}

describe('R1:settings $user — редактор oda-editor-form', () => {
    let prevWork, prevLs;
    before(() => { prevWork = globalThis.WORK; prevLs = globalThis.localStorage; });
    after(() => { globalThis.WORK = prevWork; globalThis.localStorage = prevLs; });

    it('ярлык «Настройки», первая позиция (выше Профиля), allowSave', () => {
        assert.equal(settingsDef.label, 'Настройки');
        assert.ok(settingsDef.order < profileDef.order, `settings order ${settingsDef.order} < profile ${profileDef.order}`);
        assert.equal(settingsDef.allowSave, true);
    });

    it('схема: секция «ИИ Агент» = Select модели (list из agent_chat_models) + Boolean звука', async () => {
        mockWork();
        const view = makeView();
        await view.reload();
        assert.ok(view.schema, 'схема собрана после загрузки моделей');
        const grp = view.schema.FIELDS[0];
        assert.equal(grp.type, 'Struct');
        assert.equal(grp.label, 'ИИ Агент');
        const sel = grp.children.find(f => f.id === 'aiModel');
        const snd = grp.children.find(f => f.id === 'chatSound');
        assert.equal(sel.type, 'Select');
        assert.deepEqual(sel.list.map(o => o.value), ['/MODELS/Local/Qwen3']);
        assert.equal(sel.placeholder, 'По умолчанию системы (Qwen3 (Local))');
        assert.equal(snd.type, 'Boolean');
        assert.equal(view.editing.aiAgent.aiModel, '');
        assert.equal(view.editing.aiAgent.chatSound, true);
        assert.equal(view.isDirty(), false, 'начальное заполнение не взводит Save');
        clearTimeout(view._stTimer);
    });

    it('dirty по снимку → save через WORK.saveUserSettings (diff), сброс dirty после сохранения', async () => {
        const { saved } = mockWork();
        const view = makeView();
        await view.reload();
        assert.equal(view.allowSave, true);
        assert.equal(view.isChanged, false);
        view.editing.aiAgent.aiModel = '/MODELS/Local/Qwen3';
        view.onFormInput();
        assert.equal(view.isDirty(), true, 'реальное изменение модели взводит Save');
        assert.equal(view.isChanged, true);
        await view.save();
        assert.deepEqual(saved.at(-1), { aiModel: '/MODELS/Local/Qwen3' }, 'save пишет diff через saveUserSettings');
        assert.equal(view.isDirty(), false, 'после сохранения Save сброшен');
        // возврат к исходному значению гасит dirty
        view.editing.aiAgent.aiModel = '';
        view.onFormInput();
        assert.equal(view.isDirty(), true);
        view.editing.aiAgent.aiModel = '/MODELS/Local/Qwen3';
        view.onFormInput();
        assert.equal(view.isDirty(), false, 'возврат к снимку гасит Save');
        // звук — отдельный diff
        view.editing.aiAgent.chatSound = false;
        view.onFormInput();
        assert.equal(view.isDirty(), true);
        await view.save();
        assert.deepEqual(saved.at(-1), { chatSound: false });
        clearTimeout(view._stTimer);
    });

    it('пустая модель = «По умолчанию системы»: save очищает кэш LS', async () => {
        const { saved, lsStore } = mockWork({ settings: { chatSound: true, aiModel: '/MODELS/Local/Qwen3' } });
        lsStore['work.user.ai:u1:model'] = '/MODELS/Local/Qwen3';
        lsStore['work.user.ai:default:model'] = '/MODELS/Local/Qwen3';
        const view = makeView();
        await view.reload();
        view.editing.aiAgent.aiModel = '';
        view.onFormInput();
        assert.equal(view.isDirty(), true);
        await view.save();
        assert.deepEqual(saved.at(-1), { aiModel: '' });
        assert.equal(lsStore['work.user.ai:u1:model'], undefined, 'кэш LS модели очищен');
        assert.equal(lsStore['work.user.ai:default:model'], undefined, 'общий кэш LS очищен');
        clearTimeout(view._stTimer);
    });
});

describe('R1:единый ярлык «Настройки» и порядок вкладок', () => {
    it('requisites $class и $project — «Настройки», order 5 (первая во всём списке: order глобальный, выше Действий 30)', () => {
        assert.equal(reqClassDef.label, 'Настройки');
        assert.equal(reqClassDef.order, 5, 'requisites $class order 5 — первая субформа Системы (плоский order → label)');
        assert.equal(reqProjectDef.label, 'Настройки');
        assert.equal(reqProjectDef.order, 5, 'requisites $project order 5 — первая субформа Системы (плоский order → label)');
    });
});

describe('R1:единый источник модели WORK.userSettings.aiModel', () => {
    let prevWork, prevLs;
    before(() => { prevWork = globalThis.WORK; prevLs = globalThis.localStorage; });
    after(() => { globalThis.WORK = prevWork; globalThis.localStorage = prevLs; });

    it('getUserPreferredModel: сервер важнее кэша LS; пустой сервер → кэш', () => {
        const { lsStore } = mockWork();
        lsStore['work.user.ai:u1:model'] = '/MODELS/Local/FromCache';
        globalThis.WORK.userSettings.aiModel = '';
        assert.equal(model.getUserPreferredModel(), '/MODELS/Local/FromCache', 'пустой сервер → кэш LS');
        globalThis.WORK.userSettings.aiModel = '/MODELS/Local/FromServer';
        assert.equal(model.getUserPreferredModel(), '/MODELS/Local/FromServer', 'серверное значение приоритетнее кэша');
    });

    it('setUserPreferredModel: пишет сервер через saveUserSettings и кэш LS; не-чат модели игнорируются', async () => {
        const { saved, lsStore } = mockWork();
        model.setUserPreferredModel('/MODELS/Local/Qwen3-14B');
        await new Promise(r => setTimeout(r, 5));
        assert.deepEqual(saved.at(-1), { aiModel: '/MODELS/Local/Qwen3-14B' }, 'запись идёт на сервер');
        assert.equal(lsStore['work.user.ai:u1:model'], '/MODELS/Local/Qwen3-14B', 'LS обновлён как кэш');
        const n = saved.length;
        model.setUserPreferredModel('/MODELS/Local/Flux-Image');
        await new Promise(r => setTimeout(r, 5));
        assert.equal(saved.length, n, 'не-чат модель не пишется');
        // повтор того же значения не дёргает сервер
        globalThis.WORK.userSettings.aiModel = '/MODELS/Local/Qwen3-14B';
        model.setUserPreferredModel('/MODELS/Local/Qwen3-14B');
        await new Promise(r => setTimeout(r, 5));
        assert.equal(saved.length, n, 'совпадающее с сервером значение не сохраняется повторно');
    });

    it('chat-task реэкспортирует единый модуль (без локальной копии)', async () => {
        const ct = await import('../$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/chat-task.js');
        assert.equal(ct.getUserPreferredModel, model.getUserPreferredModel);
        assert.equal(ct.setUserPreferredModel, model.setUserPreferredModel);
        assert.equal(ct.normalizeModelPath, model.normalizeModelPath);
    });
});
