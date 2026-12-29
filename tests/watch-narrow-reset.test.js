/**
 * Наблюдение за кодом (watch.js): структурные правки (rename: новый/перемещённый/удалённый файл)
 * делают глубокий сброс поддерева корня, правка содержимого существующего файла (change) —
 * только точечный reset() элемента, без обхода поддерева. Регрессия: новый handler виден после flush.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { enqueueCodeChange } from '../sources/host/watch.js';
import { metricsCounters } from '../sources/host/metrics.js';

let tmp;
let prevCwd;

function write(rel, content = '') {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

async function waitFor(pred, timeout = 2000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (pred())
            return true;
        await new Promise(r => setTimeout(r, 20));
    }
    return false;
}

describe('watch: сужение глубокого сброса', () => {
    before(async () => {
        prevCwd = process.cwd();
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-watch-narrow-'));
        write('$server/class.js', `export default { label: 'WORK' }`);
        write('$server/$folder/class.js', `export default {}`);
        write('$server/$folder/$class/class.js', `export default {}`);
        write('$server/$folder/$file/class.js', `export default {}`);
        write('sources/DEPT/class.js', `export default { label: 'DEPT' }`);
        process.chdir(tmp);
        globalThis.WORK = new $server();
        await globalThis.WORK.children;
    });

    after(async () => {
        process.chdir(prevCwd);
        try { await fsp.rm(tmp, { recursive: true, force: true }); }
        catch { /* Windows: временная папка очистится ОС */ }
    });

    it('новый handler виден после rename-сброса (глубокий resetSubtree)', async () => {
        // Прогреваем кэши: папка DEPT уже прочитана с диска (children закэширован в R.cache).
        const dept = await globalThis.WORK.get_item('/sources/DEPT');
        await dept.children;
        await dept._collect_own();

        // На диске появился новый handler (как после распаковки/правки плагина).
        write('sources/DEPT/handlers/methods/hello/$handler/class.js', `export default {}`);

        const before = metricsCounters().counters;
        enqueueCodeChange('sources/DEPT/handlers/methods/hello/$handler/class.js', 'rename');
        const flushes0 = before.watchFlushes || 0;
        const resets0 = before.resetSubtree || 0;
        assert.ok(await waitFor(() => (metricsCounters().counters.watchFlushes || 0) > flushes0), 'flush выполнен');
        assert.ok((metricsCounters().counters.resetSubtree || 0) > resets0, 'rename → глубокий resetSubtree поддерева корня');

        // Даём точечным reset() из flush отработать (они асинхронные).
        await new Promise(r => setTimeout(r, 80));
        const handler = await globalThis.WORK.get_item('/sources/DEPT/handlers/methods/hello');
        assert.ok(handler && !Array.isArray(handler), 'новый handler найден в дереве');
        assert.equal(handler.id, 'hello');
    });

    it('правка содержимого существующего НЕ-class.js файла (change) не делает resetSubtree корня', async () => {
        write('sources/DEPT/readme.md', 'readme v1');
        const before = metricsCounters().counters;
        const flushes0 = before.watchFlushes || 0;
        const resets0 = before.resetSubtree || 0;
        enqueueCodeChange('sources/DEPT/readme.md', 'change');
        assert.ok(await waitFor(() => (metricsCounters().counters.watchFlushes || 0) > flushes0), 'flush выполнен');
        await new Promise(r => setTimeout(r, 80));
        assert.equal(metricsCounters().counters.resetSubtree || 0, resets0, 'change readme → без глубокого сброса поддерева корня');
    });

    it('правка существующего class.js (change) делает глубокий сброс — потомки не держат старые методы/свойства', async () => {
        write('sources/DEPT/class.js', `export default { label: 'DEPT-EDIT' }`);
        const before = metricsCounters().counters;
        const flushes0 = before.watchFlushes || 0;
        const resets0 = before.resetSubtree || 0;
        enqueueCodeChange('sources/DEPT/class.js', 'change');
        assert.ok(await waitFor(() => (metricsCounters().counters.watchFlushes || 0) > flushes0), 'flush выполнен');
        assert.ok((metricsCounters().counters.resetSubtree || 0) > resets0, 'class.js change → глубокий resetSubtree');
    });

    it('удалённый файл (нет на диске) считается структурной правкой', async () => {
        const target = 'sources/DEPT/tmp-remove.js';
        write(target, 'export default {}');
        fs.rmSync(path.join(tmp, target));
        const before = metricsCounters().counters;
        const flushes0 = before.watchFlushes || 0;
        const resets0 = before.resetSubtree || 0;
        enqueueCodeChange(target, 'change');
        assert.ok(await waitFor(() => (metricsCounters().counters.watchFlushes || 0) > flushes0), 'flush выполнен');
        assert.ok((metricsCounters().counters.resetSubtree || 0) > resets0, 'исчезнувший файл → глубокий сброс');
    });
});
