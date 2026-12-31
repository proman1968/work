import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FS } from '../sources/server/index.js';
import { $server } from '../sources/server/server.js';

/**
 * Регрессия зависания inherit_ancestor: после resetSubtree на метапапке
 * ($server) и последующего сброса кэша WORK.$folder не должен превращаться
 * в inherited-обёртку над осиротевшим $folder (цикл A ↔ B).
 */

let tmp;
let prevCwd;

const S = Symbol.for('R');
const raw = (x) => {
    try { return x?.[S]?.target || x; }
    catch { return x; }
};

function write(rel, content = '') {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

async function chain(start, max = 12) {
    const vis = [];
    const out = [];
    let cur = start;
    for (let i = 0; i < max && cur; i++) {
        const r = raw(cur);
        if (vis.includes(r)) return [...out, 'CYCLE'];
        vis.push(r);
        out.push(r);
        try { cur = await cur.inherit_ancestor; }
        catch { break; }
    }
    return out;
}

describe('inherit_ancestor: защита от циклов', () => {
    before(async () => {
        prevCwd = process.cwd();
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-inherit-cycle-'));
        write('$server/class.js', `export default { label: 'WORK' }`);
        write('$server/$folder/class.js', `export default {}`);
        write('$server/$folder/$class/class.js', `export default {}`);
        write('$server/$folder/$file/class.js', `export default {}`);
        write('$server/$folder/readme.md', 'readme');
        process.chdir(tmp);
        globalThis.WORK = new $server();
    });

    after(async () => {
        process.chdir(prevCwd);
        try { await fsp.rm(tmp, { recursive: true, force: true }); }
        catch { /* Windows: временная папка очистится ОС */ }
    });

    it('resetSubtree на $server не создаёт пару inherited-обёртки и оригинала', async () => {
        await globalThis.WORK.children;
        const folder = raw(await globalThis.WORK.get_item('/$server/$folder'));
        try { await folder.init; } catch { /* ok */ }
        const mf = raw(globalThis.WORK.meta_folder);
        assert.equal(raw(globalThis.WORK.$folder), folder);
        assert.equal(raw(mf.$folder), folder);
        assert.equal(raw(mf.__items__['$folder']), folder);

        mf.resetSubtree();
        raw(globalThis.WORK).reset();

        const after = raw(globalThis.WORK.$folder);
        assert.equal(after.inherit_source, undefined, 'WORK.$folder — реальный узел, не inherited-обёртка');
        assert.equal(raw(mf.__items__['$folder']), after);

        const items = await globalThis.WORK.get_item('/$server/$folder');
        assert.ok(items);
        assert.equal(raw(items).inherit_source, undefined);
        const links = await chain(items);
        assert.ok(!links.includes('CYCLE'), 'цепочка inherit_ancestor не зацикливается');
        const methods = await Promise.race([
            Promise.resolve(items._methods).then(m => ({ ok: true, m })),
            new Promise(r => setTimeout(() => r({ timeout: true }), 1500)),
        ]);
        assert.ok(!methods.timeout, '_methods завершается без зависания');
        assert.equal(typeof methods.m, 'object');
        const kids = await Promise.race([
            Promise.resolve(items.children).then(v => ({ ok: true, v })),
            new Promise(r => setTimeout(() => r({ timeout: true }), 1500)),
        ]);
        assert.ok(!kids.timeout, 'children завершается без зависания');
        assert.ok(Array.isArray(kids.v));
    });

    it('$folder.build игнорирует inherited-обёртку в слоте физического элемента', async () => {
        const mf = raw(globalThis.WORK.meta_folder);
        const real = raw(globalThis.WORK.$folder);
        // Искусственно воспроизводим состояние после старого resetSubtree:
        // WORK.$folder кэширован, слот удалён, MF.$folder создаёт обёртку.
        mf.reset?.(undefined, { localOnly: true });
        delete mf.__items__['$folder'];
        const wrapper = raw(mf.$folder);
        assert.notEqual(wrapper, real);
        assert.equal(raw(wrapper.inherit_source), real);
        assert.equal(raw(mf.__items__['$folder']), wrapper);

        const rebuilt = raw(FS.$folder.build('$folder', mf));
        assert.notEqual(rebuilt, wrapper);
        assert.equal(rebuilt.inherit_source, undefined);
        assert.equal(raw(mf.__items__['$folder']), rebuilt);
    });

    it('$file.load прерывает цикл inherit_ancestor', async () => {
        const a = { id: 'a.txt', path: '/a.txt', dir: './__no_such_a__.txt', assertAccess: async () => true };
        const b = { id: 'b.txt', path: '/b.txt', dir: './__no_such_b__.txt', assertAccess: async () => true };
        Object.defineProperty(a, 'inherit_ancestor', { configurable: true, get: () => Promise.resolve(b) });
        Object.defineProperty(b, 'inherit_ancestor', { configurable: true, get: () => Promise.resolve(a) });
        await assert.rejects(() => FS.$file.prototype.load.call(a, {}), /not found/);
        await assert.rejects(() => FS.$file.prototype.read_text.call(a, {}), /not found/);
        await assert.rejects(() => FS.$file.prototype.download.call(a, {}), /not found/);
    });

    it('геттер inherit_ancestor сам прерывает цикл в цепочке предков (seen-гард в ALS)', async () => {
        const wrapped = Object.getOwnPropertyDescriptor(FS.$folder.prototype, 'inherit_ancestor').get;
        const getter = wrapped.getter || wrapped; // Reactor прячет исходный геттер в .getter
        const a = { id: 'cycle-parent-a', path: '/cycle-parent-a', type: '$folder' };
        const b = { id: 'cycle-parent-b', path: '/cycle-parent-b', type: '$folder' };
        const def = { configurable: true, get() { return getter.call(this); } };
        Object.defineProperty(a, 'inherit_ancestor', def);
        Object.defineProperty(b, 'inherit_ancestor', def);
        a.parent = b;
        b.parent = a;
        const warned = [];
        const prevWarn = console.warn;
        console.warn = (...args) => { warned.push(args.map(String).join(' ')); };
        try {
            const res = await Promise.race([
                Promise.resolve(getter.call(a)).then(v => ({ ok: true, v })),
                new Promise(r => setTimeout(() => r({ timeout: true }), 1500)),
            ]);
            assert.ok(!res.timeout, 'геттер inherit_ancestor не зависает на цикле предков');
            assert.equal(res.v, null, 'цикл разорван — предок не найден');
            assert.ok(warned.some(w => w.includes('цикл inherit_ancestor') && w.includes('inherit_ancestor')), 'факт цикла залогирован');
        }
        finally {
            console.warn = prevWarn;
        }
    });

    it('resetSubtree освобождает удалённые узлы: их не держат deps/hosts живых узлов (dispose)', async () => {
        // Нормализуем состояние после предыдущих тестов (пересборка слота build()).
        const mf0 = raw(globalThis.WORK.meta_folder);
        mf0.resetSubtree();
        await globalThis.WORK.children;
        const mf = raw(globalThis.WORK.meta_folder);
        const oldFile = raw(await globalThis.WORK.get_item('/$server/$folder/$file'));
        assert.equal(raw(mf.__items__['$folder']?.__items__['$file']), oldFile, 'узел лежит в слоте __items__');
        // вычисляем геттеры старого узла (создаёт подписки в его источниках, в т.ч. WORK.$folder)
        try { await oldFile.children; } catch { /* ok */ }
        try { await oldFile._methods; } catch { /* ok */ }
        assert.ok(oldFile[S]?.sources?.has(raw(globalThis.WORK)), 'до сброса старый узел подписан на WORK');
        mf.resetSubtree();
        const holders = [['meta_folder', mf], ['WORK', raw(globalThis.WORK)]];
        for (const [nm, h] of holders) {
            const deps = h?.[S]?.deps || {};
            for (const [k, m] of Object.entries(deps))
                assert.ok(!(m instanceof Map && m.has(oldFile)), `удалённый узел остался в deps[${k}] (${nm})`);
        }
        assert.ok(!oldFile[S]?.cache || Object.keys(oldFile[S].cache).length === 0, 'кэш удалённого узла очищен');
        assert.equal(oldFile[S]?.sources, null, 'обратные ссылки удалённого узла сняты');
    });

    it('_methods прерывает цикл inherit_ancestor по seen-множеству', async () => {
        const host = raw(await globalThis.WORK.get_item('/$server/$folder/$class'));
        const a = { id: 'cycle-a', path: '/cycle-a', real_dir: '/cycle-a' };
        const b = { id: 'cycle-b', path: '/cycle-b', real_dir: '/cycle-b' };
        Object.defineProperty(a, 'inherit_ancestor', { configurable: true, get: () => Promise.resolve(b) });
        Object.defineProperty(b, 'inherit_ancestor', { configurable: true, get: () => Promise.resolve(a) });
        host._tilde_layers = async () => [a];
        const warned = [];
        const prevWarn = console.warn;
        console.warn = (...args) => { warned.push(args.map(String).join(' ')); };
        try {
            const res = await Promise.race([
                Promise.resolve(host._methods).then(m => ({ ok: true, m })),
                new Promise(r => setTimeout(() => r({ timeout: true }), 1500)),
            ]);
            assert.ok(!res.timeout, '_methods не зависает на цикле');
            assert.equal(typeof res.m, 'object');
            assert.ok(warned.some(w => w.includes('цикл inherit_ancestor') && w.includes('_methods')), 'факт цикла залогирован');
        }
        finally {
            console.warn = prevWarn;
            delete host._tilde_layers;
            delete host._methods;
        }
    });
});
