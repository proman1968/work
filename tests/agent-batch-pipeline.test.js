import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { runFilePipeline } from '../sources/modules/agent/file-pipeline.js';
import { closeIndexDb } from '../sources/host/index-db.js';

let tmpRoot;
let prevCwd;
let png;
let pngAlt;

before(async () => {
    prevCwd = process.cwd();
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'work-pipeline-'));
    process.chdir(tmpRoot);
    closeIndexDb();
    png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } }).png().toBuffer();
    pngAlt = await sharp({ create: { width: 9, height: 9, channels: 3, background: '#993366' } }).png().toBuffer();
});

after(async () => {
    closeIndexDb();
    process.chdir(prevCwd);
    try { await fs.rm(tmpRoot, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('file-pipeline: пакетный разбор с адаптацией и кэшем', () => {
    it('при ECONNRESET делит батч пополам, доводит все файлы и переиспользует кэш при повторе', async () => {
        const files = [1, 2, 3, 4].map(i => ({ path: `/DOC/img${i}.png`, name: `img${i}.png` }));
        const bufMap = new Map(files.map(f => [f.path, png]));
        const calls = [];
        let failedOnce = false;
        const visionLlm = {
            name: 'mock-vision', vision: true, maxOutput: 2048, contextTokens: 100000,
            async *stream(req) {
                const imgs = req.messages[1].content.filter(p => p.type === 'image_url').length;
                calls.push({ imgs, priority: req.priority });
                if (!failedOnce) {
                    failedOnce = true;
                    const e = new Error('read ECONNRESET');
                    e.code = 'ECONNRESET';
                    throw e;
                }
                for (let i = 1; i <= imgs; i++)
                    yield `<<<${i}>>>\nТекст изображения ${i} для дела`;
            },
        };
        const progress = [];
        const journalDir = path.join(tmpRoot, 'task-storage', 'file-pipeline');
        const res = await runFilePipeline({
            files,
            loadBuffer: async p => bufMap.get(p) || null,
            extractText: async (buf, ext) => buf.toString('utf-8'),
            visionLlm,
            journalDir,
            taskPath: '/USERS/u/task/1.task',
            batchSize: 4,
            onProgress: p => progress.push(p),
        });
        assert.equal(res.ok, true);
        assert.equal(res.stats.total, 4);
        assert.equal(res.stats.done, 4);
        assert.equal(res.stats.failed, 0);
        assert.equal(calls[0].imgs, 4, 'первый батч — 4 файла');
        assert.equal(calls[0].priority, 'batch');
        assert.equal(calls[1].imgs, 2, 'после ECONNRESET батч уменьшен вдвое');
        assert.ok(calls.length >= 3);
        assert.ok(progress.some(p => p.phase === 'extract' && p.batchSize < 4));
        const journal = JSON.parse(await fs.readFile(path.join(journalDir, 'file-pipeline.json'), 'utf-8'));
        assert.equal(Object.keys(journal.files).length, 4);
        assert.ok(Object.values(journal.files).every(f => f.status === 'done'));
        assert.match(res.summary, /обработано 4/);

        // Повторный прогон: все 4 берутся из контент-кэша, vision-модель не вызывается.
        let secondCalls = 0;
        const res2 = await runFilePipeline({
            files,
            loadBuffer: async p => bufMap.get(p) || null,
            extractText: async (buf, ext) => buf.toString('utf-8'),
            visionLlm: { name: 'mock-vision', vision: true, async *stream() { secondCalls++; yield 'x'; } },
            journalDir,
            batchSize: 4,
        });
        assert.equal(secondCalls, 0);
        assert.equal(res2.stats.cached, 4);
        assert.equal(res2.stats.done, 4);
        assert.match(res2.summary, /из кэша 4/);
    });

    it('текстовые файлы извлекаются локально без vision-модели и получают выжимку по goal', async () => {
        const files = [
            { path: '/DOC/a.txt', name: 'a.txt' },
            { path: '/DOC/b.txt', name: 'b.txt' },
        ];
        const bufMap = new Map([
            ['/DOC/a.txt', Buffer.from('Исковое заявление по делу 2-2/2026. Истец Харитонов.', 'utf-8')],
            ['/DOC/b.txt', Buffer.from('Квитанция об оплате ущерба 15000 рублей.', 'utf-8')],
        ]);
        const goalCalls = [];
        const goalLlm = {
            name: 'mock-goal', vision: false, contextTokens: 100000,
            async *stream(req) {
                goalCalls.push(req);
                yield 'Выжимка: дело 2-2/2026, ущерб 15000 руб. (a.txt, b.txt).';
            },
        };
        const journalDir = path.join(tmpRoot, 'task-storage-2', 'file-pipeline');
        const res = await runFilePipeline({
            files,
            loadBuffer: async p => bufMap.get(p) || null,
            extractText: async (buf) => buf.toString('utf-8'),
            visionLlm: { name: 'not-needed', vision: true, async *stream() { throw new Error('vision не должен вызываться для txt'); } },
            goalLlm,
            goal: 'выдели суть дела и сумму ущерба',
            journalDir,
            batchSize: 4,
        });
        assert.equal(res.stats.done, 2);
        assert.equal(res.stats.cached, 0);
        assert.equal(goalCalls.length, 1);
        assert.match(goalCalls[0].messages[1].content, /Цель: выдели суть дела/);
        assert.match(goalCalls[0].messages[1].content, /Харитонов/);
        assert.match(res.summary, /Выжимка: дело 2-2\/2026/);

        // Журнал — чекпоинт целевой выжимки: при том же goal и тех же sha256 файлов модель не вызывается.
        let secondGoalCalls = 0;
        const res2 = await runFilePipeline({
            files,
            loadBuffer: async p => bufMap.get(p) || null,
            extractText: async (buf) => buf.toString('utf-8'),
            visionLlm: null,
            goalLlm: { name: 'never', async *stream() { secondGoalCalls++; yield 'не должно вызываться'; } },
            goal: 'выдели суть дела и сумму ущерба',
            journalDir,
        });
        assert.equal(secondGoalCalls, 0);
        assert.equal(res2.stats.cached, 2);
        assert.match(res2.summary, /Выжимка: дело 2-2\/2026/);
    });

    it('при отсутствии vision-модели помечает изображения ошибкой, но не роняет остальные файлы', async () => {
        const files = [
            { path: '/DOC/pic.png', name: 'pic.png' },
            { path: '/DOC/readme.txt', name: 'readme.txt' },
        ];
        const bufMap = new Map([
            ['/DOC/pic.png', pngAlt],
            ['/DOC/readme.txt', Buffer.from('Текстовый файл остался обработан.', 'utf-8')],
        ]);
        const res = await runFilePipeline({
            files,
            loadBuffer: async p => bufMap.get(p) || null,
            extractText: async (buf) => buf.toString('utf-8'),
            visionLlm: null,
            journalDir: path.join(tmpRoot, 'task-storage-3', 'file-pipeline'),
        });
        assert.equal(res.stats.done, 1);
        assert.equal(res.stats.failed, 1);
        assert.match(res.summary, /нет активной vision-модели/);
        assert.match(res.summary, /Текстовый файл остался обработан/);
    });
});
