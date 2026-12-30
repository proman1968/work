/**
 * Охрана heap от OOM (sources/host/heap-guard.js): порог WORK_HEAP_GUARD_PCT, снимок перед рестартом,
 * анти-цикл по cooldown (переживает перезапуск через .data/heap-guard.json), ротация снимков,
 * запрос перезапуска только под watchdog.
 */
import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    heapGuardConfig, heapPercentOf, pruneHeapSnapshots, checkHeapGuard, resetHeapGuardForTests,
} from '../sources/host/heap-guard.js';

const sample = (used, limit = 4192) => ({ mem: { heapUsed: used, rss: used + 100 }, heapLimitMb: limit });
let dir;

describe('heap-guard: охрана heap от OOM', () => {
    beforeEach(() => {
        resetHeapGuardForTests();
        if (dir && fs.existsSync(dir))
            fs.rmSync(dir, { recursive: true, force: true });
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-heap-guard-'));
    });
    after(() => {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    });

    it('heapPercentOf/heapGuardConfig: доля heap и параметры из env', () => {
        assert.equal(heapPercentOf(sample(2096, 4192)), 50);
        assert.equal(heapPercentOf({}), null);
        assert.equal(heapPercentOf({ mem: { heapUsed: 10 }, heapLimitMb: 0 }), null);
        assert.equal(heapGuardConfig({}).pct, 0, 'по умолчанию охрана выключена');
        const c = heapGuardConfig({ WORK_HEAP_GUARD_PCT: '85', WORK_WATCHDOG: '1', WORK_HEAP_GUARD_COOLDOWN_MS: '1000' });
        assert.equal(c.pct, 85);
        assert.equal(c.restart, true, 'под watchdog — перезапуск');
        assert.equal(c.cooldownMs, 10_000, 'минимум 10 с анти-цикла');
        assert.equal(heapGuardConfig({ WORK_HEAP_GUARD_PCT: '150' }).pct, 0, 'некорректный порог — выкл');
    });

    it('ниже порога — не срабатывает', () => {
        let snapCalls = 0;
        const r = checkHeapGuard(sample(3000), {
            env: { WORK_HEAP_GUARD_PCT: '85', WORK_WATCHDOG: '1' },
            dir,
            snapshot: () => { snapCalls++; return { name: 'x' }; },
            restartFn: () => { throw new Error('не должен перезапускать'); },
        });
        assert.equal(r, null);
        assert.equal(snapCalls, 0);
    });

    it('выше порога под watchdog: снимок + запрос перезапуска, cooldown переживает перезапуск процесса', () => {
        const now = 1_700_000_000_000;
        const snaps = [];
        const restarts = [];
        const opts = {
            env: { WORK_HEAP_GUARD_PCT: '85', WORK_WATCHDOG: '1' },
            dir,
            snapshot: (d, at) => { const s = { name: `heap-${at}.heapsnapshot` }; snaps.push(s); return s; },
            restartFn: (ctx) => restarts.push(ctx),
        };
        const r = checkHeapGuard(sample(3600, 4192), { ...opts, now }); // 85.9%
        assert.ok(r);
        assert.equal(r.restarted, true);
        assert.equal(r.snapshot.name, `heap-${now}.heapsnapshot`);
        assert.equal(restarts.length, 1);
        assert.equal(restarts[0].pct, 85.9);
        assert.ok(fs.existsSync(path.join(dir, 'heap-guard.json')), 'метка cooldown сохранена на диск');

        const again = checkHeapGuard(sample(3700, 4192), { ...opts, now: now + 60_000 });
        assert.equal(again, null, 'в пределах cooldown повтор не срабатывает');
        assert.equal(snaps.length, 1);

        // Имитация перезапуска процесса: память модуля сброшена, метка на диске — нет.
        resetHeapGuardForTests();
        const afterRestart = checkHeapGuard(sample(3700, 4192), { ...opts, now: now + 2 * 60_000 });
        assert.equal(afterRestart, null, 'после рестарта cooldown читается с диска (антицикл)');
        assert.equal(snaps.length, 1);

        const later = checkHeapGuard(sample(3700, 4192), { ...opts, now: now + 11 * 60_000 });
        assert.ok(later, 'после cooldown проверка снова активна');
        assert.equal(snaps.length, 2);
    });

    it('без watchdog: снимок снимается, но процесс не перезапускается', () => {
        let restarts = 0;
        const r = checkHeapGuard(sample(3700, 4192), {
            env: { WORK_HEAP_GUARD_PCT: '85' },
            dir,
            snapshot: () => ({ name: 'heap-x.heapsnapshot' }),
            restartFn: () => { restarts++; },
        });
        assert.ok(r);
        assert.equal(r.restarted, false);
        assert.equal(restarts, 0);
    });

    it('pruneHeapSnapshots: оставляет последние N снимков, прочие файлы не трогает', () => {
        for (const n of ['heap-1.heapsnapshot', 'heap-2.heapsnapshot', 'heap-3.heapsnapshot', 'keep.txt'])
            fs.writeFileSync(path.join(dir, n), 'x');
        const removed = pruneHeapSnapshots(dir, 2);
        assert.equal(removed, 1);
        assert.deepEqual(fs.readdirSync(dir).sort(), ['heap-2.heapsnapshot', 'heap-3.heapsnapshot', 'keep.txt']);
    });
});
