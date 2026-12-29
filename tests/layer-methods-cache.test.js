/**
 * Кэш `_ownLayerMethods` живёт в this[R].cache: reset()/resetSubtree() его очищают.
 * Регрессия: раньше мемо `real._ownLayerMethodsPromise ??= …` не сбрасывалось никогда —
 * новые/изменённые `~/methods/*` не были видны до пересоздания узла или рестарта.
 */
import '../sources/reactor.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { FS } from '../sources/server/index.js';

const R = Symbol.for('R');
const method = (id) => ({ id, init: Promise.resolve(), type: '$method' });

it('_ownLayerMethods: reset() сбрасывает кэш методов слоя — новый ~/methods виден', async () => {
    const real = {
        id: 'layer',
        path: '/layer',
        [R]: { cache: {} },
        _collect_own() { return [{ id: 'methods' }]; },
    };
    const mDir = { id: 'methods', children: [method('first')] };
    Object.defineProperty(real, '_collect_own', {
        configurable: true,
        value: () => [mDir],
    });
    real[R].cache._own_files = [mDir];

    const first = await FS.$folder._ownLayerMethods(real);
    assert.deepEqual(first.map(m => m.id), ['first']);

    // В слое появился новый метод; до reset() действует кэш.
    mDir.children = [method('first'), method('second')];
    const cached = await FS.$folder._ownLayerMethods(real);
    assert.deepEqual(cached.map(m => m.id), ['first'], 'до reset() отдаётся кэш слоя');

    FS.$folder.prototype.reset.call(real, undefined, { localOnly: true });
    const fresh = await FS.$folder._ownLayerMethods(real);
    assert.deepEqual(fresh.map(m => m.id), ['first', 'second'], 'после reset() новый метод виден');
});

it('_ownLayerMethods: reset() унаследованного узла очищает кэш донора (real_source)', async () => {
    const real = {
        id: 'donor',
        path: '/donor',
        [R]: { cache: {} },
    };
    const mDir = { id: 'methods', children: [method('one')] };
    real._collect_own = () => [mDir];

    const wrapper = {
        id: 'wrapper',
        path: '/wrapper',
        inherit_source: real,
        get real_source() { return this.inherit_source; },
        [R]: { cache: {} },
    };
    const initial = await FS.$folder._ownLayerMethods(real);
    assert.deepEqual(initial.map(m => m.id), ['one']);

    mDir.children = [method('one'), method('two')];
    FS.$folder.prototype.reset.call(wrapper, undefined, { localOnly: true });
    const fresh = await FS.$folder._ownLayerMethods(real);
    assert.deepEqual(fresh.map(m => m.id), ['one', 'two'], 'reset() обёртки сбрасывает и кэш донора');
});
