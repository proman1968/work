/**
 * Q9/Q13: Маркетплейс для агента, состояние поисковых плагинов, рекурсия контейнеров без class.js,
 * сброс scopeCache и различимые ошибки web_search.
 */
import '../sources/reactor.js';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    listScopeModules,
    searchPluginState,
    resetScopeCache,
    webTools,
} from '../sources/modules/agent/tools/services.js';
import { resolveMember } from '../sources/server/access/gateway.js';
import { parseFrontmatter } from '../sources/modules/agent/util.js';
import domainClass from '../PLUGINS/$domain/class.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prevWork = globalThis.WORK;

afterEach(() => {
    resetScopeCache();
    if (prevWork === undefined)
        delete globalThis.WORK;
    else
        globalThis.WORK = prevWork;
});

function makePlace(plugins) {
    const pluginsRoot = {
        id: 'PLUGINS',
        path: '/PLUGINS',
        get_item: async () => null,
        items: Promise.resolve(plugins),
    };
    const place = {
        id: 'WORK',
        path: '/',
        DATA: { label: 'WORK' },
        get_item: async name => (name === 'PLUGINS' ? pluginsRoot : null),
    };
    globalThis.WORK = place;
    resetScopeCache();
    return { place, pluginsRoot };
}

function pluginNode(id, relPath, data, extra = {}) {
    return {
        id,
        path: '/PLUGINS/' + relPath,
        get_item: async () => null,
        import: async () => data,
        ...extra,
    };
}

describe('Q9: доступ к Маркетплейсу и сброс scopeCache', () => {
    it('marketplace_catalog доступен любому аутентифицированному (user/read), buy/update — только admin/BOSS', () => {
        assert.equal(domainClass.ACCESS.marketplace_catalog, 'user', 'каталог открыт любому аутентифицированному агенту');
        assert.equal(domainClass.ACCESS.marketplace_buy, 'admin', 'покупка только BOSS');
        assert.equal(domainClass.ACCESS.marketplace_update, 'admin', 'обновление только BOSS');
        assert.equal(domainClass.EFFECTS?.marketplace_catalog, 'read', 'каталог — безопасное чтение без подтверждения');

        const item = { ...domainClass, DATA: domainClass, path: '/PLUGINS' };
        const catalog = resolveMember(item, 'marketplace_catalog');
        assert.equal(catalog?.level, 'user');
        assert.equal(catalog?.effect, 'read', 'агент видит каталог как read-only вызов');
        const buy = resolveMember(item, 'marketplace_buy');
        assert.equal(buy?.level, 'admin');
        assert.equal(buy?.effect, undefined, 'покупка требует подтверждения (не read/probe)');
        const update = resolveMember(item, 'marketplace_update');
        assert.equal(update?.level, 'admin');
        assert.equal(update?.effect, undefined);
    });

    it('marketplace_buy/marketplace_update/mcp_install сбрасывают scopeCache агента', () => {
        const src = fs.readFileSync(path.join(ROOT, 'PLUGINS/$domain/class.js'), 'utf-8');
        const calls = src.match(/await resetAgentScopeCache\(\);/g) || [];
        assert.ok(calls.length >= 5, 'сброс кэша вызывается после install/update/mcp_install/toggle/remove: ' + calls.length);
        assert.match(src, /globalThis\.WORK\?\.real_dir \|\| process\.cwd\(\)/, 'корень для импорта ядра берётся из WORK.real_dir');
        const mcpBlock = src.slice(src.indexOf('async mcp_install('), src.indexOf('async marketplace_install'));
        assert.match(mcpBlock, /await ext\.installMcpServers[\s\S]*await resetAgentScopeCache\(\)/);
        const toggleBlock = src.slice(src.indexOf('async mcp_toggle('), src.indexOf('async mcp_remove('));
        assert.match(toggleBlock, /await ext\.setMcpServerEnabled[\s\S]*await resetAgentScopeCache\(\)/);
        const removeBlock = src.slice(src.indexOf('async mcp_remove('), src.indexOf('async mcp_inspect('));
        assert.match(removeBlock, /await ext\.removeMcpServer[\s\S]*await resetAgentScopeCache\(\)/);
        const buyBlock = src.slice(src.indexOf('async marketplace_buy('), src.indexOf('async marketplace_update('));
        assert.match(buyBlock, /await mp\.buyAndInstallModule[\s\S]*await resetAgentScopeCache\(\)/);
        const updateBlock = src.slice(src.indexOf('async marketplace_update('), src.indexOf('async wallet_summary('));
        assert.match(updateBlock, /await mp\.updateInstalledModule[\s\S]*await resetAgentScopeCache\(\)/);
    });

    it('marketplace_buy фактически сбрасывает кэш области видимости агента', async () => {
        const active = pluginNode('ActiveSearch', 'ActiveSearch', {
            label: 'Активный поиск',
            SCHEMA: { search: {} },
            capabilities: ['search'],
        });
        const { place, pluginsRoot } = makePlace([active]);
        assert.equal((await listScopeModules(place)).length, 1, 'до покупки кэш заполнен');

        const prevMp = globalThis.WORK_MARKETPLACE;
        globalThis.WORK_MARKETPLACE = async () => ({ buyAndInstallModule: async () => ({ ok: true, moduleId: 'M' }) });
        globalThis.WORK = { ...place, real_dir: ROOT };
        pluginsRoot.items = Promise.resolve([]);
        try {
            const self = {
                real_dir: '/PLUGINS',
                assertAccess() {},
                reset() {},
                constructor: { ACCESS_LEVEL: { BOSS: 'BOSS' } },
            };
            const res = await domainClass.marketplace_buy.call(self, { moduleId: 'M' });
            assert.equal(res.ok, true);
            assert.equal((await listScopeModules(place)).length, 0, 'после покупки кэш перечитан');
        }
        finally {
            globalThis.WORK_MARKETPLACE = prevMp;
        }
    });

    it('web.md реально объявляет requiresPlugins: [search] для субагента web', () => {
        const md = fs.readFileSync(path.join(ROOT, '$server/$folder/$class/$structure/ai/agents/web.md'), 'utf-8');
        const parsed = parseFrontmatter(md);
        assert.deepEqual(parsed.meta?.requiresPlugins, ['search'], 'фронтматтер web.md разобран');
    });
});

describe('Q9/Q13: поисковые плагины, рекурсия контейнеров и ошибки web_search', () => {
    it('listScopeModules обходит контейнер без class.js и находит вложенный поисковый плагин', async () => {
        const nested = pluginNode('SubSearch', 'Group/SubSearch', {
            label: 'Вложенный поиск',
            SCHEMA: { search: {} },
            capabilities: ['search'],
        });
        const container = {
            id: 'Group',
            path: '/PLUGINS/Group',
            get_item: async () => null,
            items: Promise.resolve([nested]),
            import: async () => { throw new Error('ENOENT class.js'); },
        };
        const { place } = makePlace([container]);
        const state = await searchPluginState(place, true);
        assert.equal(state.installed.length, 1, 'вложенный плагин установлен в области видимости');
        assert.equal(state.active.length, 1, 'вложенный активный плагин найден');
        assert.equal(state.installed[0].path, '/PLUGINS/Group/SubSearch');
        assert.equal(state.installed[0].data.label, 'Вложенный поиск');
        const mods = await listScopeModules(place, true);
        assert.ok(mods.some(m => m.path === '/PLUGINS/Group/SubSearch'), 'обход не прервался на контейнере без class.js');
    });

    it('searchPluginState различает установленные/активные и отключённые плагины, resetScopeCache сбрасывает кэш', async () => {
        const active = pluginNode('ActiveSearch', 'ActiveSearch', {
            label: 'Активный поиск',
            SCHEMA: { search: {} },
            capabilities: ['search'],
        });
        const disabled = pluginNode('OffSearch', 'OffSearch', {
            label: 'Выключенный поиск',
            SCHEMA: { search: {} },
            capabilities: ['search'],
            disabled: true,
        });
        const { place, pluginsRoot } = makePlace([active, disabled]);
        let state = await searchPluginState(place, true);
        assert.equal(state.installed.length, 2, 'оба плагина установлены');
        assert.equal(state.active.length, 1, 'активен только включённый и настроенный');
        assert.equal(state.active[0].id, 'ActiveSearch');
        const off = state.installed.find(m => m.id === 'OffSearch');
        assert.equal(off.status, 'yellow');
        assert.equal(off.reason, 'Отключён');

        // Кэш возвращает прежний список до сброса
        const cached = await listScopeModules(place);
        assert.equal(cached.length, 2);
        pluginsRoot.items = Promise.resolve([]);
        assert.equal((await listScopeModules(place)).length, 2, 'без сброса действует кэш области');
        resetScopeCache();
        assert.equal((await listScopeModules(place)).length, 0, 'resetScopeCache очищает кэш');
    });

    it('web_search различает «не установлено» и «установлен, но отключён/не настроен»', async () => {
        const ws = webTools.find(t => t.name === 'web_search');
        assert.ok(ws, 'инструмент web_search объявлен');

        const { place: empty } = makePlace([]);
        await assert.rejects(
            () => ws.run({ query: 'Qwen' }, { place: empty, session: { uid: 'U1' } }),
            err => {
                assert.match(err.message, /поисковых плагинов не установлено/);
                assert.match(err.message, /marketplace_catalog/);
                assert.match(err.message, /browser_open/);
                return true;
            }
        );

        const disabled = pluginNode('OffSearch', 'OffSearch', {
            label: 'Выключенный поиск',
            SCHEMA: { search: {} },
            capabilities: ['search'],
            disabled: true,
        });
        const { place } = makePlace([disabled]);
        await assert.rejects(
            () => ws.run({ query: 'Qwen' }, { place, session: { uid: 'U1' } }),
            err => {
                assert.match(err.message, /поисковый плагин установлен, но отключён или не настроен/);
                assert.match(err.message, /Выключенный поиск/);
                assert.match(err.message, /Отключён/);
                assert.match(err.message, /marketplace_catalog/);
                return true;
            }
        );
    });
});
