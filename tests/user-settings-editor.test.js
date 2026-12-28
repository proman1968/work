/**
 * R1 «единые Настройки»:
 *  - settings $user — редактор oda-editor-form (секция «ИИ Агент»: Select модели + Boolean звука),
 *    dirty по снимку, save через WORK.saveUserSettings (writeOwnSettings), очистка кэша LS при пустой модели;
 *  - единый ярлык «Настройки» и первая позиция: order — общий ключ очередности (плоско order → label,
 *    группы — только разделители), settings (5) выше Профиля, requisites (5) выше Действий (30)/Структуры (20);
 *  - единый источник модели WORK.userSettings.aiModel (prompt-bar/consultant/chat пишут сервер, LS — кэш).
 * R2 «Тема/акцент в настройках пользователя»:
 *  - themeMode/themeAccent в settings личного class.js (writeOwnSettings, универсальная ветка);
 *  - lib/user-theme: normalizeUserTheme/applyUserTheme (валидация, отсутствие ключей → null), initUserThemeSync;
 *  - редактор: группа «Интерфейс» в общем снимке dirty, превью себе, Save шлёт diff, detached откатывает превью.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { importWorkModule } from './helpers/work-import.js';
import '../sources/reactor.js';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';

// Профиль подключает user-profile.js с ODA-регистрацией компонента — в Node достаточно заглушки.
globalThis.ODA ??= function () {};

// styles.js (тема) при импорте трогает DOM — минимальная заглушка для Node
// (cssRules пуст: разбор глобального CSS не нужен, проверяем логику темы).
globalThis.document ??= {
    createElement: () => ({ setAttribute() {}, style: {} }),
    head: { appendChild() {} },
    documentElement: { style: { setProperty() {} }, setAttribute() {} },
    adoptedStyleSheets: [],
};
globalThis.Document ??= class Document {};
globalThis.CSSStyleSheet ??= class CSSStyleSheet { replaceSync() {} get cssRules() { return []; } };
globalThis.CSSRule ??= { KEYFRAMES_RULE: 7, MEDIA_RULE: 4 };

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
const theme = await importWorkModule('$server/$folder/lib/user-theme.js');
const styles = await importWorkModule('oda/tools/styles/styles.js');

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

describe('R2:lib/user-theme — normalizeUserTheme/applyUserTheme', () => {
    let prevWork, prevLs;
    before(() => { prevWork = globalThis.WORK; prevLs = globalThis.localStorage; });
    after(() => { globalThis.WORK = prevWork; globalThis.localStorage = prevLs; });

    it('normalizeUserTheme: только валидные ключи, отсутствие ключей → null, невалидное игнорируется', () => {
        assert.equal(theme.normalizeUserTheme(null), null);
        assert.equal(theme.normalizeUserTheme(undefined), null);
        assert.equal(theme.normalizeUserTheme('dark'), null);
        assert.equal(theme.normalizeUserTheme({}), null, 'отсутствие ключей → null (не сброс)');
        assert.deepEqual(theme.normalizeUserTheme({ themeMode: 'dark', themeAccent: 'emerald' }), { themeMode: 'dark', themeAccent: 'emerald' });
        assert.deepEqual(theme.normalizeUserTheme({ themeMode: 'system', themeAccent: 'indigo' }), { themeMode: 'system', themeAccent: 'indigo' });
        assert.deepEqual(theme.normalizeUserTheme({ themeMode: 'neon', themeAccent: 'emerald' }), { themeAccent: 'emerald' }, 'невалидный mode игнорируется');
        assert.deepEqual(theme.normalizeUserTheme({ themeMode: 'dark', themeAccent: 'neon' }), { themeMode: 'dark' }, 'невалидный акцент игнорируется');
        assert.deepEqual(theme.normalizeUserTheme({ themeMode: 'dark', themeAccent: 'constructor' }), { themeMode: 'dark' }, 'унаследованные ключи Object — не акценты');
        assert.equal(theme.normalizeUserTheme({ themeMode: 42, themeAccent: [] }), null, 'не-строки игнорируются');
    });

    it('applyUserTheme: валидное применяет и пишет кэш LS; отсутствие/невалидность — no-op', () => {
        const { lsStore } = mockWork();
        styles.setTheme({ mode: 'light', accent: 'indigo' });
        assert.equal(theme.applyUserTheme({}), null, 'отсутствие ключей — no-op');
        assert.equal(theme.applyUserTheme({ themeMode: 'neon', themeAccent: 'neon' }), null, 'невалидное — no-op');
        assert.deepEqual(styles.getTheme(), { mode: 'light', accent: 'indigo' }, 'локальная тема не сброшена');
        const res = theme.applyUserTheme({ themeMode: 'dark', themeAccent: 'emerald' });
        assert.deepEqual(res, { mode: 'dark', accent: 'emerald' });
        assert.deepEqual(styles.getTheme(), { mode: 'dark', accent: 'emerald' });
        assert.deepEqual(JSON.parse(lsStore['oda.theme']), { mode: 'dark', accent: 'emerald' }, 'сервер → кэш LS oda.theme');
        theme.applyUserTheme({ themeMode: 'system' });
        assert.equal(styles.getTheme().mode, 'system');
        assert.equal(styles.getTheme().accent, 'emerald', 'отсутствующий ключ не сбрасывает локальное значение');
    });
});

describe('R2:initUserThemeSync — singleton-подписка на user-settings', () => {
    let prevWork, prevLs;
    before(() => { prevWork = globalThis.WORK; prevLs = globalThis.localStorage; });
    after(() => { globalThis.WORK = prevWork; globalThis.localStorage = prevLs; });

    it('одна подписка на контекст; валидные ключи применяет, отсутствие — не сбрасывает', () => {
        mockWork();
        const bus = new EventTarget();
        let subs = 0;
        const origAdd = bus.addEventListener.bind(bus);
        bus.addEventListener = (t, h, o) => { subs++; origAdd(t, h, o); };
        globalThis.WORK.authEvents = bus;
        theme.initUserThemeSync();
        theme.initUserThemeSync();
        assert.equal(subs, 1, 'singleton: повторный вызов не плодит подписки');
        styles.setTheme({ mode: 'light', accent: 'indigo' });
        bus.dispatchEvent(new CustomEvent('user-settings', { detail: { themeMode: 'dark', themeAccent: 'rose' } }));
        assert.deepEqual(styles.getTheme(), { mode: 'dark', accent: 'rose' }, 'синхронизация применяет серверную тему');
        bus.dispatchEvent(new CustomEvent('user-settings', { detail: { chatSound: false } }));
        assert.deepEqual(styles.getTheme(), { mode: 'dark', accent: 'rose' }, 'отсутствие ключей не сбрасывает локальную тему');
    });
});

describe('R2:settings $user — тема в общем снимке dirty, превью, Save, откат', () => {
    let prevWork, prevLs;
    before(() => { prevWork = globalThis.WORK; prevLs = globalThis.localStorage; });
    after(() => { globalThis.WORK = prevWork; globalThis.localStorage = prevLs; });

    it('reload: серверная тема в editing.interface, применяется себе и пишет кэш LS; Save не взводится', async () => {
        const { lsStore } = mockWork({ settings: { chatSound: true, aiModel: '', themeMode: 'dark', themeAccent: 'emerald' } });
        const view = makeView();
        await view.reload();
        assert.deepEqual(view.editing.interface, { themeMode: 'dark', themeAccent: 'emerald' });
        assert.deepEqual(view.themeValue, { mode: 'dark', accent: 'emerald' });
        assert.deepEqual(styles.getTheme(), { mode: 'dark', accent: 'emerald' }, 'себе серверная тема применена');
        assert.deepEqual(JSON.parse(lsStore['oda.theme']), { mode: 'dark', accent: 'emerald' }, 'кэш LS записан');
        assert.equal(view.isDirty(), false, 'начальное заполнение не взводит Save');
        clearTimeout(view._stTimer);
    });

    it('reload: отсутствие ключей — текущая локальная тема (не сброс)', async () => {
        mockWork();
        styles.setTheme({ mode: 'light', accent: 'rose' });
        const view = makeView();
        await view.reload();
        assert.deepEqual(view.editing.interface, { themeMode: 'light', themeAccent: 'rose' });
        assert.deepEqual(styles.getTheme(), { mode: 'light', accent: 'rose' }, 'локальная тема сохранена');
        assert.equal(view.isDirty(), false);
        clearTimeout(view._stTimer);
    });

    it('выбор темы взводит dirty → Save шлёт themeMode/themeAccent; возврат к снимку гасит dirty', async () => {
        const { saved } = mockWork({ settings: { chatSound: true, aiModel: '', themeMode: 'light', themeAccent: 'indigo' } });
        const view = makeView();
        await view.reload();
        view.onThemeChanged({ detail: { mode: 'dark', accent: 'emerald' } });
        assert.deepEqual(view.editing.interface, { themeMode: 'dark', themeAccent: 'emerald' });
        assert.deepEqual(styles.getTheme(), { mode: 'dark', accent: 'emerald' }, 'живое превью себе');
        assert.equal(view.isDirty(), true, 'выбор темы взводит Save');
        // возврат к исходному значению гасит dirty
        view.onThemeChanged({ detail: { mode: 'light', accent: 'indigo' } });
        assert.equal(view.isDirty(), false, 'возврат к снимку гасит Save');
        view.onThemeChanged({ detail: { mode: 'dark', accent: 'emerald' } });
        await view.save();
        assert.deepEqual(saved.at(-1), { themeMode: 'dark', themeAccent: 'emerald' }, 'Save шлёт diff темы через saveUserSettings');
        assert.equal(view.isDirty(), false, 'после сохранения Save сброшен');
        assert.deepEqual(view.editing.interface, { themeMode: 'dark', themeAccent: 'emerald' });
        clearTimeout(view._stTimer);
    });

    it('чужой пользователь (isSelf false): превью к своему интерфейсу не применяется, Save — через user_settings_save с uid', async () => {
        mockWork({ settings: { chatSound: true, aiModel: '', themeMode: 'dark', themeAccent: 'emerald' } });
        styles.setTheme({ mode: 'light', accent: 'indigo' });
        let bossPatch = null;
        const origFetch = WORK.fetch;
        WORK.fetch = async (p, method, params, post) => {
            if (method === 'user_settings_save') { bossPatch = post; return { chatSound: true, aiModel: '', ...post }; }
            return origFetch(p, method, params, post);
        };
        const view = makeView();
        view.$item = { id: 'u2', path: '/USERS/u2', DATA: { label: 'Антонова Анна' } };
        await view.reload();
        assert.equal(view.isSelf, false);
        assert.deepEqual(view.editing.interface, { themeMode: 'dark', themeAccent: 'emerald' }, 'значения чужого показаны');
        assert.deepEqual(styles.getTheme(), { mode: 'light', accent: 'indigo' }, 'своя тема не изменена');
        view.onThemeChanged({ detail: { mode: 'system', accent: 'violet' } });
        assert.deepEqual(styles.getTheme(), { mode: 'light', accent: 'indigo' }, 'превью чужого не применяется');
        assert.equal(view.isDirty(), true);
        await view.save();
        assert.deepEqual(bossPatch, { themeMode: 'system', themeAccent: 'violet', uid: 'u2' }, 'Save чужому — user_settings_save с uid');
        assert.deepEqual(styles.getTheme(), { mode: 'light', accent: 'indigo' }, 'после Save чужому своя тема не изменена');
        clearTimeout(view._stTimer);
    });

    it('detached без Save откатывает превью к сохранённому снимку', async () => {
        const { lsStore } = mockWork({ settings: { chatSound: true, aiModel: '', themeMode: 'light', themeAccent: 'indigo' } });
        const view = makeView();
        await view.reload();
        view.onThemeChanged({ detail: { mode: 'dark', accent: 'emerald' } });
        assert.deepEqual(styles.getTheme(), { mode: 'dark', accent: 'emerald' });
        view.detached();
        assert.deepEqual(styles.getTheme(), { mode: 'light', accent: 'indigo' }, 'превью откачено к снимку');
        assert.deepEqual(JSON.parse(lsStore['oda.theme']), { mode: 'light', accent: 'indigo' }, 'кэш LS соответствует сохранённой теме');
        clearTimeout(view._stTimer);
    });

    it('_onUserSettings: внешняя синхронизация подмешивает тему только когда не dirty', async () => {
        mockWork({ settings: { chatSound: true, aiModel: '', themeMode: 'light', themeAccent: 'indigo' } });
        const view = makeView();
        view.attached();
        await view.reload();
        // не dirty — внешнее изменение темы принимается как новый снимок
        WORK.userSettings = { ...WORK.userSettings, themeMode: 'dark', themeAccent: 'violet' };
        view._onUserSettings();
        assert.deepEqual(view.editing.interface, { themeMode: 'dark', themeAccent: 'violet' });
        assert.equal(view.isDirty(), false, 'внешняя синхронизация не взводит Save');
        // dirty — внешнее изменение не затирает несохранённый выбор
        view.onThemeChanged({ detail: { mode: 'system', accent: 'rose' } });
        assert.equal(view.isDirty(), true);
        WORK.userSettings = { ...WORK.userSettings, themeMode: 'light', themeAccent: 'emerald' };
        view._onUserSettings();
        assert.deepEqual(view.editing.interface, { themeMode: 'system', themeAccent: 'rose' }, 'несохранённое не затёрто');
        view.detached();
        clearTimeout(view._stTimer);
    });
});

describe('R2:writeOwnSettings — универсальная ветка сохраняет themeMode/themeAccent', () => {
    const REPO_ROOT = path.resolve(import.meta.dirname, '..');
    const ADMIN = 'FA000000000001';
    let tmp, prevCwd, prevWork;

    function write(rel, content) {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf-8');
    }

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-user-theme-'));
        write('$server/class.js', `export default { label: 'WORK', '#security': { USER: '${ADMIN}' } }`);
        fs.cpSync(path.join(REPO_ROOT, '$server/$folder/$class/$structure/$user'), path.join(tmp, '$server/$folder/$class/$structure/$user'), { recursive: true });
        write('$server/$folder/class.js', 'export default {}');
        write('$server/$folder/$class/class.js', 'export default {}');
        write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true }');
        write('USERS/$user/class.js', `export default { label: 'Пользователи', allowTypes: '$user', usersContainer: true }`);
        write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Харитонов Юрий' }`);
        process.chdir(tmp);
        globalThis.WORK = new $server();
    });

    after(async () => {
        await new Promise(r => setTimeout(r, 250));
        closeIndexDb();
        process.chdir(prevCwd);
        globalThis.WORK = prevWork;
        try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
    });

    it('themeMode/themeAccent проходят универсальную ветку и переживают перезагрузку; null удаляет ключ', async () => {
        const session = { uid: ADMIN };
        const saved = await WORK.user_settings_save({ session, post: { themeMode: 'dark', themeAccent: 'emerald' } });
        assert.equal(saved.themeMode, 'dark');
        assert.equal(saved.themeAccent, 'emerald');
        assert.equal(saved.chatSound, true, 'прочие настройки не задеты');
        const reloaded = await WORK.user_settings_get({ session });
        assert.equal(reloaded.themeMode, 'dark');
        assert.equal(reloaded.themeAccent, 'emerald');
        const ownFile = fs.readFileSync(path.join(tmp, 'USERS', ADMIN, '$user', 'class.js'), 'utf8');
        assert.ok(ownFile.includes('themeMode'), 'themeMode записан в settings личного class.js');
        assert.ok(ownFile.includes('themeAccent'), 'themeAccent записан в settings личного class.js');
        // невалидное имя ключа универсальная ветка игнорирует, валидное — сохраняет
        const extra = await WORK.user_settings_save({ session, post: { 'bad key': 'x', themeMode: 'light' } });
        assert.equal('bad key' in extra, false);
        assert.equal(extra.themeMode, 'light');
        const cleared = await WORK.user_settings_save({ session, post: { themeMode: null, themeAccent: null } });
        assert.equal('themeMode' in cleared, false, 'null удаляет ключ');
        assert.equal('themeAccent' in cleared, false);
    });
});
