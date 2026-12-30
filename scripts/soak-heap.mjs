#!/usr/bin/env node
/**
 * Локальный soak-тест утечек памяти WORK (без продакшена): поднимает сервер на временном дереве
 * и гоняет циклы типовых операций (обходы детей/_methods, resetSubtree, анонимные сессии, watch-сбросы),
 * замеряя heapUsed после каждой фазы. Рост на фазе при стабильном числе живых узлов — кандидат в утечку.
 *
 * Запуск: node --expose-gc scripts/soak-heap.mjs [--cycles=200] [--sessions=2000]
 * (без --expose-gc замеры шумнее: GC не форсируется).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map(a => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? '1'] : [a, '1'];
}));
const CYCLES = Math.max(1, Number(args.cycles) || 200);
const SESSIONS = Math.max(10, Number(args.sessions) || 2000);

const repoRoot = path.resolve(import.meta.dirname, '..');
process.chdir(repoRoot);
await import('../sources/reactor.js');
const { $server } = await import('../sources/server/server.js');

const write = (root, rel, content = '') => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content, 'utf-8');
};

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-soak-'));
write(tmp, '$server/class.js', `export default { label: 'WORK' }`);
for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
    write(tmp, p + '/class.js', 'export default {}');
write(tmp, 'ORG/$class/class.js', `export default { label: 'ORG' }`);
for (let i = 0; i < 30; i++) {
    write(tmp, `ORG/G${i}/$class/class.js`, `export default { label: 'G${i}' }`);
    write(tmp, `ORG/G${i}/readme.md`, 'x');
    for (let j = 0; j < 10; j++)
        write(tmp, `ORG/G${i}/item${j}.txt`, 'x');
}

const prevCwd = process.cwd();
process.chdir(tmp);
const gc = typeof global.gc === 'function' ? () => { try { global.gc(); global.gc(); } catch { /* ignore */ } } : () => {};
const heapMb = () => { gc(); return Math.round(process.memoryUsage().heapUsed / 1048576 * 10) / 10; };
const rows = [];

function measure(name, fn) {
    const before = heapMb();
    const t0 = Date.now();
    return Promise.resolve(fn()).then((info) => {
        const after = heapMb();
        rows.push({ name, ms: Date.now() - t0, before, after, delta: Math.round((after - before) * 10) / 10, info: info || '' });
    });
}

try {
    await measure('warmup: WORK.children + обход ORG', async () => {
        globalThis.WORK = new $server();
        await globalThis.WORK.children;
        const org = await globalThis.WORK.get_item('/ORG');
        const kids = await org.children;
        for (const k of kids.slice(0, 10))
            await k.children;
    });

    await measure(`children/_methods x${CYCLES}`, async () => {
        for (let i = 0; i < CYCLES; i++) {
            const cls = await globalThis.WORK.get_item('/$server/$folder/$class');
            await cls.children;
            await cls._methods;
        }
    });

    // Два прохода: первый материализует узлы (рост — норма), второй на прогретом дереве
    // должен быть стабильным; рост на втором проходе — кандидат в утечку.
    for (const pass of [1, 2]) {
        await measure(`get_item ORG/G* x${CYCLES} (проход ${pass})`, async () => {
            for (let i = 0; i < CYCLES; i++) {
                const g = await globalThis.WORK.get_item('/ORG/G' + (i % 30));
                await g.children;
            }
        });
    }

    await measure(`resetSubtree $server x${Math.max(1, Math.floor(CYCLES / 10))}`, async () => {
        const mf = globalThis.WORK.meta_folder;
        const n = Math.max(1, Math.floor(CYCLES / 10));
        for (let i = 0; i < n; i++) {
            mf.resetSubtree();
            globalThis.WORK.reset?.();
            await globalThis.WORK.get_item('/$server/$folder/$class');
        }
    });

    // Активные пути (где historically растёт heap): сборка слоёв `~`/class.js и цикл
    // resetSubtree + повторная материализация дерева (watch-батчи, правки class.js).
    await measure(`_tilde_layers/_collect_class_js x${CYCLES}`, async () => {
        const cls = await globalThis.WORK.get_item('/$server/$folder/$class');
        for (let i = 0; i < Math.min(CYCLES, 100); i++) {
            await cls._tilde_layers();
            await cls._collect_class_js();
        }
    });

    for (const pass of [1, 2]) {
        await measure(`resetSubtree + обход ORG x${Math.max(1, Math.floor(CYCLES / 10))} (проход ${pass})`, async () => {
            const mf = globalThis.WORK.meta_folder;
            const n = Math.max(1, Math.floor(CYCLES / 10));
            for (let i = 0; i < n; i++) {
                mf.resetSubtree();
                globalThis.WORK.reset?.();
                const org = await globalThis.WORK.get_item('/ORG');
                const kids = await org.children;
                for (const k of kids.slice(0, 10))
                    await k.children;
            }
        });
    }

    await measure(`анонимные сессии x${SESSIONS}`, async () => {
        for (let i = 0; i < SESSIONS; i++)
            $server.get_session('');
        return `sessions=${Object.keys($server.sessions).length}`;
    });

    rows.push({ name: 'tree nodes (__items__)', ms: 0, before: 0, after: 0, delta: 0, info: (() => {
        let nodes = 0;
        const seen = new Set();
        const stack = [globalThis.WORK];
        while (stack.length) {
            const n = stack.pop();
            if (!n || typeof n !== 'object' || seen.has(n)) continue;
            seen.add(n); nodes++;
            for (const v of Object.values(n.__items__ || {})) if (v && typeof v === 'object') stack.push(v);
        }
        return `nodes=${nodes}`;
    })() });
}
finally {
    process.chdir(prevCwd);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log('Soak heap: cycles=%d sessions=%d gc=%s', CYCLES, SESSIONS, typeof global.gc === 'function' ? 'yes' : 'no (--expose-gc)');
console.log('| фаза | мс | heap до | heap после | Δ МБ | инфо |');
for (const r of rows)
    console.log(`| ${r.name} | ${r.ms} | ${r.before} | ${r.after} | ${r.delta > 0 ? '+' : ''}${r.delta} | ${r.info} |`);
const grown = rows.filter(r => r.name !== 'warmup: WORK.children + обход ORG' && r.delta > 0);
if (grown.length)
    console.log('Фазы с ростом heap:', grown.map(r => `${r.name} (+${r.delta} МБ)`).join('; '));
