import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { createDemoWorkRoot } from './helpers/demo-org.js';
import { analyzeFilesTool } from '../sources/modules/agent/tools/analyze-files.js';
import { decide } from '../sources/modules/agent/permissions.js';

let tmp;
let prevCwd;
let prevWork;

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    tmp = createDemoWorkRoot(['Маслоторг']);
    process.chdir(tmp);
    globalThis.WORK = new $server();
    await WORK.init;
    fs.writeFileSync(path.join(tmp, 'PROJECTS', 'Маслоторг', 'материал.txt'), 'Материал по делу: сумма 15000 руб.', 'utf-8');
    const org = await WORK.get_item('/PROJECTS/Маслоторг');
    org.reset?.();
});

after(async () => {
    closeIndexDb();
    globalThis.WORK = prevWork;
    process.chdir(prevCwd);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('analyze_files: инструмент пакетного разбора', () => {
    it('разбирает вложения текущей задачи по локальному тексту и пишет журнал в служебную папку', async () => {
        const org = await WORK.get_item('/PROJECTS/Маслоторг');
        const taskFile = {
            path: '/PROJECTS/Маслоторг/задача.task',
            storage_folder: { dir: path.join(tmp, 'PROJECTS', 'Маслоторг', '.задача.task') },
        };
        const ctx = {
            session: { $user: WORK },
            place: org,
            role: 'BOSS',
            task: taskFile,
            items: [{ type: 'user', content: 'Изучи', attachments: [{ path: '/PROJECTS/Маслоторг/материал.txt', name: 'материал.txt' }] }],
            host: { emit() {} },
            entry: {},
            llm: { name: 'mock', vision: false, local: true },
            signal: new AbortController().signal,
        };
        const out = await analyzeFilesTool.run({ detail: 'full' }, ctx);
        assert.match(out, /Пакетный разбор файлов/);
        assert.match(out, /Материал по делу: сумма 15000 руб\./);
        assert.match(out, /file-pipeline\.json/);
        const journalRoot = path.join(tmp, '.index', 'file-pipeline');
        const found = fs.readdirSync(journalRoot).some(dir => fs.existsSync(path.join(journalRoot, dir, 'file-pipeline.json')));
        assert.equal(found, true, 'журнал лежит в скрытой служебной .index-зоне, а не в папке вложений задачи');
        assert.equal(fs.existsSync(path.join(taskFile.storage_folder.dir, 'file-pipeline')), false);
    });

    it('permission: локальная модель — сразу allow, облачная с большим пакетом — ask', async () => {
        assert.equal((await analyzeFilesTool.permission({}, { llm: { local: true } })).verdict, 'allow');
        const items = [{ type: 'user', content: 'x', attachments: Array.from({ length: 9 }, (_, i) => ({ path: '/x/' + i })) }];
        const v = await analyzeFilesTool.permission({}, { llm: { local: false }, host: { mode: 'auto' }, items });
        assert.equal(v.verdict, 'ask');
        const small = [{ type: 'user', content: 'x', attachments: [{ path: '/x/1' }] }];
        assert.equal((await analyzeFilesTool.permission({}, { llm: { local: false }, host: { mode: 'auto' }, items: small })).verdict, 'allow');
    });

    it('decide: локально — allow; облако большим пакетом — ask; tainted+облако — ask noAlways; planSafe не отменяет permission', async () => {
        const host = { mode: 'auto', allowed: new Set() };
        const localCtx = { host, llm: { local: true }, items: [{ type: 'user', attachments: Array.from({ length: 9 }, (_, i) => ({ path: '/x/' + i })) }] };
        assert.equal((await decide(analyzeFilesTool, {}, localCtx)).verdict, 'allow');
        const cloudCtx = { host, llm: { local: false }, items: localCtx.items };
        const cloudAsk = await decide(analyzeFilesTool, {}, cloudCtx);
        assert.equal(cloudAsk.verdict, 'ask');
        assert.match(cloudAsk.reason, /9 файлов/);
        const tainted = await decide(analyzeFilesTool, {}, { ...cloudCtx, tainted: ['web_fetch'] });
        assert.equal(tainted.verdict, 'ask');
        assert.equal(tainted.noAlways, true);
        const planSmall = await decide(analyzeFilesTool, {}, { host: { mode: 'plan', allowed: new Set() }, llm: { local: false }, items: [{ type: 'user', attachments: [{ path: '/x/1' }] }] });
        assert.equal(planSmall.verdict, 'allow');
    });
});
