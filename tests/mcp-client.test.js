/** Резолв stdio MCP: относительный args[0] из ai/mcp.json → абсолютный путь файла слоя ~ без задвоения имени.
 *  Регрессия: $file.real_dir — путь к самому файлу; join(real_dir, id) давал lib/x.js/x.js (MODULE_NOT_FOUND). */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { mcpRpcConfig } = await import('../sources/modules/agent/mcp-client.js');
const pool = await import('../sources/modules/agent/mcp-pool.js');

const root = path.resolve(import.meta.dirname, '..');
const fixtureAbs = path.resolve(import.meta.dirname, 'fixtures/fake-mcp.mjs');
const cfg = { command: 'node', args: ['lib/fake-mcp.mjs'] };
const ownerOf = item => ({
    path: '/PROJECTS/Орг/Модуль',
    id: 'Модуль',
    async get_item(p) { return p === '~/lib/fake-mcp.mjs' ? item : null; },
});

after(() => pool.closeAll());

describe('mcp-client: резолв относительного args[0]', () => {
    it('файловый слой ~: real_dir — сам файл, имя не задваивается, процесс стартует', async () => {
        // $file.real_dir указывает на файл (sources/server/file.js пишет в this.real_dir)
        const owner = ownerOf({ id: 'fake-mcp.mjs', real_dir: fixtureAbs });
        const res = await mcpRpcConfig(owner, cfg, 'tools/list', {}, {});
        assert.equal(res?.error, undefined, 'резолв не довёл до процесса: ' + res?.error);
        assert.deepEqual(res.tools.map(t => t.name), ['echo']);
        pool.closeAll();
    });

    it('папочный слой ~: real_dir — папка, файл собирается join с id', async () => {
        const owner = ownerOf({ id: 'fake-mcp.mjs', real_dir: path.dirname(fixtureAbs) });
        const res = await mcpRpcConfig(owner, cfg, 'tools/list', {}, {});
        assert.equal(res?.error, undefined, String(res?.error));
        assert.deepEqual(res.tools.map(t => t.name), ['echo']);
        pool.closeAll();
    });

    it('нет слоя ~ — фоллбэк на корень WORK (baseDir)', async () => {
        const prev = globalThis.WORK;
        globalThis.WORK = { real_dir: root };
        try {
            const owner = ownerOf(null);
            const res = await mcpRpcConfig(owner, { command: 'node', args: ['tests/fixtures/fake-mcp.mjs'] }, 'tools/list', {}, {});
            assert.equal(res?.error, undefined, String(res?.error));
            assert.deepEqual(res.tools.map(t => t.name), ['echo']);
        }
        finally {
            globalThis.WORK = prev;
            pool.closeAll();
        }
    });
});

describe('плагин 1С: test_connection грузит lib/mcp-server.js из ~', () => {
    it('без задвоения пути; без секретов — штатный ответ, а не MODULE_NOT_FOUND', async () => {
        const clsFile = path.resolve(root, 'PLUGINS/1C/$plugin/class.js');
        const mcpAbs = path.resolve(root, 'PLUGINS/1C/$plugin/lib/mcp-server.js');
        const cls = (await import(pathToFileURL(clsFile).href)).default;
        const node = {
            path: '/PLUGINS/1C',
            id: '1C',
            constructor: { ACCESS_LEVEL: { BOSS: 'boss' } },
            async assertAccess() { },
            async read_static_secret() { return ''; },
            async get_item(p) { return p === '~/lib/mcp-server.js' ? { id: 'mcp-server.js', real_dir: mcpAbs } : null; },
        };
        const res = await cls.test_connection.call(node, {});
        assert.equal(res?.ok, false);
        assert.match(String(res?.error || ''), /Не указан URL/, 'ожидался штатный ответ о незаполненных реквизитах, получено: ' + res?.error);
    });
});
