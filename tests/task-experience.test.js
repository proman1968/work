/**
 * Доступ к точечным папкам (.<id>.task/), дайджест .task, RAG-индексация опыта
 * прошлых задач и авто-подсказка похожих задач при старте новой.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { workTools } from '../sources/modules/agent/tools/work.js';
import { extractTaskDigest, taskOwnerUidFromPath, isTaskStorageSegment } from '../sources/modules/agent/task-digest.js';
import { findSimilarPastTasksBlock } from '../sources/modules/agent/past-tasks.js';
import { createEnv } from '../sources/modules/agent/index.js';
import { isExcluded, kindOf, readDocument } from '../sources/modules/rag/extract.js';
import { scopeDocs, invalidateLayers, isTaskOwnerAllowed } from '../sources/modules/rag/scope.js';
import { search as ragSearch } from '../sources/modules/rag/search.js';
import * as store from '../sources/modules/rag/store.js';
import { chunkText } from '../sources/modules/rag/chunker.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const U1 = 'A100000000000001';
const U2 = 'A200000000000002';

let tmp, prevCwd;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

const tool = name => workTools.find(t => t.name === name);

describe('task-experience: дайджест, точечные папки и опыт прошлых задач', () => {
    before(async () => {
        prevCwd = process.cwd();
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-task-exp-'));
        write('$server/class.js', `export default { label: 'WORK-TEST' }`);
        write('$server/$folder/class.js', `export default {}`);
        write('$server/$folder/$class/class.js', `export default {}`);
        write('$server/$folder/$class/ai/AGENT.md', 'SYSTEM-BASE');
        write('$server/$folder/$class/ai/config.js', `export default { model: '/MODULES/Модели/mock' }`);
        write('$server/$folder/$class/ai/agents/explore.md', '---\nname: explore\ndescription: искать\ntools: readonly\n---\nИщи.');
        write('$server/$folder/$file/class.js', `export default {}`);
        write('$server/$folder/$file/$task/class.js', fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/class.js'), 'utf-8'));

        write(`USERS/${U1}/$user/class.js`, `export default { label: 'Иван' }`);
        write(`USERS/${U2}/$user/class.js`, `export default { label: 'Пётр' }`);
        write('ORG/$class/class.js', `export default {
            label: 'Отдел',
            ROLES: { MANAGER: { label: 'Менеджер' } },
            '#security': { MANAGER: ['${U1}', '${U2}'] }
        }`);

        // 1) Успешная задача в прикладной роли MANAGER
        const taskOk = {
            type: 'task',
            version: 2,
            title: 'Сверка дебиторки за Q3',
            status: 'idle',
            role: 'MANAGER',
            owner: U1,
            created: Date.UTC(2026, 10, 5, 10, 0),
            results: [{ title: 'Итоговая сверка', snapshot: `/ORG/$class/MANAGER/task/2026-11-05/.1793871355001.${U1}.task/xlsx/sverka-q3.xlsx` }],
            items: [
                { id: 'u1', type: 'user', content: 'Сделай сверку дебиторской задолженности по контрагенту Альфа за 3 квартал' },
                {
                    id: 'a1',
                    type: 'assistant',
                    content: 'Сверка дебиторки по контрагенту Альфа выполнена, расхождение 12 400 руб. зафиксировано в таблице.',
                    thinkingBlocks: [{ thinking: 'СЕКРЕТНОЕ-РАЗМЫШЛЕНИЕ-НЕ-ИНДЕКСИРОВАТЬ' }],
                    tools: [{ id: 't1', name: 'read', args: { path: '/ORG/secret-dump.json' }, status: 'ok', result: 'СЫРОЙ_ШУМ_ИНСТРУМЕНТА_998877' }],
                },
            ],
        };
        write(`ORG/$class/MANAGER/task/2026-11-05/1793871355001.${U1}.task`, JSON.stringify(taskOk, null, 2));
        write(`ORG/$class/MANAGER/task/2026-11-05/.1793871355001.${U1}.task/md/notes.md`, '# Заметки по сверке\nКлючевой контрагент Альфа, акт №42.');
        write(`ORG/$class/MANAGER/task/2026-11-05/.1793871355001.${U1}.task/history/2026-11-05/1793871355001.${U1}.md`, '# Старая версия из history\nСТАРЫЙ_СНИМОК_HISTORY');

        // 2) Личная задача U1 в общей папке task/ (AREA.FILES — без прикладной роли)
        const taskOwn = {
            type: 'task',
            version: 2,
            title: 'Личный черновик U1 по бюджету',
            status: 'idle',
            owner: U1,
            created: Date.UTC(2026, 10, 6, 9, 0),
            items: [
                { id: 'u1', type: 'user', content: 'Подготовь план личного бюджета по командировкам' },
                { id: 'a1', type: 'assistant', content: 'План личного бюджета сформирован: лимит 50 000 руб.' },
            ],
        };
        write(`ORG/$class/task/2026-11-06/1793871356001.${U1}.task`, JSON.stringify(taskOwn, null, 2));

        // 3) Упавшая задача с содержательной ошибкой
        const taskErr = {
            type: 'task',
            version: 2,
            title: 'Выгрузка в 1С за Q3',
            status: 'error',
            role: 'MANAGER',
            owner: U1,
            created: Date.UTC(2026, 10, 7, 11, 0),
            items: [
                { id: 'u1', type: 'user', content: 'Выгрузи сверку дебиторки по контрагенту Альфа в 1С' },
                { id: 'e1', type: 'error', content: 'Таймаут подключения к сервису 1С: порт 8443 недоступен' },
            ],
        };
        write(`ORG/$class/MANAGER/task/2026-11-07/1793871357001.${U1}.task`, JSON.stringify(taskErr, null, 2));

        // 4) Пустой черновик (без ответа ассистента) — не должен попадать в RAG
        const taskEmpty = {
            type: 'task',
            version: 2,
            title: 'Запускаю агента…',
            status: 'idle',
            role: 'MANAGER',
            owner: U1,
            items: [{ id: 'u1', type: 'user', content: 'Привет' }],
        };
        write(`ORG/$class/MANAGER/task/2026-11-08/1793871358001.${U1}.task`, JSON.stringify(taskEmpty, null, 2));

        // Системная .git-папка для проверки, что она остаётся скрытой
        write('ORG/.git/HEAD', 'ref: refs/heads/main\n');

        process.chdir(tmp);
        globalThis.WORK = new $server();
        await store.open();
    });

    after(async () => {
        process.chdir(prevCwd);
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    it('extractTaskDigest: чистый дайджест без tool_calls/thinking, поддержка summary и пустых черновиков', () => {
        assert.equal(isTaskStorageSegment('.1793871355001.' + U1 + '.task'), true);
        assert.equal(isTaskStorageSegment('.git'), false);
        assert.equal(taskOwnerUidFromPath(`/ORG/MANAGER/task/2026-11-05/.1793871355001.${U1}.task/md/notes.md`), U1);

        const raw = fs.readFileSync(path.join(tmp, `ORG/$class/MANAGER/task/2026-11-05/1793871355001.${U1}.task`), 'utf-8');
        const rag = extractTaskDigest(raw, { path: `/ORG/$class/MANAGER/task/2026-11-05/1793871355001.${U1}.task`, mode: 'rag' });
        assert.equal(rag.isEmpty, false);
        assert.match(rag.text, /Сверка дебиторки по контрагенту Альфа выполнена/);
        assert.match(rag.text, /sverka-q3\.xlsx/);
        assert.doesNotMatch(rag.text, /СЫРОЙ_ШУМ_ИНСТРУМЕНТА_998877/);
        assert.doesNotMatch(rag.text, /СЕКРЕТНОЕ-РАЗМЫШЛЕНИЕ-НЕ-ИНДЕКСИРОВАТЬ/);

        const readView = extractTaskDigest(raw, { path: `/ORG/$class/MANAGER/task/2026-11-05/1793871355001.${U1}.task`, mode: 'read' });
        assert.match(readView.text, /# Задача: Сверка дебиторки за Q3/);
        assert.match(readView.text, /## Результаты \(publish\)/);
        assert.match(readView.text, /\[Инструменты: read\(/);

        const emptyRaw = fs.readFileSync(path.join(tmp, `ORG/$class/MANAGER/task/2026-11-08/1793871358001.${U1}.task`), 'utf-8');
        const emptyDigest = extractTaskDigest(emptyRaw, { mode: 'rag' });
        assert.equal(emptyDigest.isEmpty, true);

        const withSummary = extractTaskDigest({ title: 'T', summary: 'Готовое резюме опыта', items: [] }, { mode: 'rag' });
        assert.equal(withSummary.isEmpty, false);
        assert.match(withSummary.text, /Готовое резюме опыта/);
    });

    it('ls, find и read: вложения в .<id>.task видны прицельно и в поиске, history и .git отсечены, read читает дайджест и raw', async () => {
        const org = await WORK.get_item('/ORG');
        const ctx = {
            place: org,
            session: { uid: U1, $user: await WORK.get_item('/USERS/' + U1) },
            role: 'MANAGER',
        };
        const taskPath = `/ORG/$class/MANAGER/task/2026-11-05/1793871355001.${U1}.task`;
        const dotFolderPath = `/ORG/$class/MANAGER/task/2026-11-05/.1793871355001.${U1}.task`;
        const dayPath = '/ORG/$class/MANAGER/task/2026-11-05';

        // 1) ls по папке дня с depth: 2 не разворачивает вложения каждого .task и скрывает .<id>.task
        const dayLs = await tool('ls').run({ path: dayPath, depth: 2 }, ctx);
        assert.match(dayLs, new RegExp(`1793871355001\\.${U1}\\.task`));
        assert.doesNotMatch(dayLs, /notes\.md/);

        // 2) ls по самому файлу .task показывает рабочие файлы из storage_folder без history/
        const taskLs = await tool('ls').run({ path: taskPath, depth: 2 }, ctx);
        assert.match(taskLs, /notes\.md/);
        assert.doesNotMatch(taskLs, /СТАРЫЙ_СНИМОК_HISTORY/);
        assert.doesNotMatch(taskLs, /\bhistory\//);

        // 3) ls напрямую на точечную папку работает, а на .git — нет
        const dotLs = await tool('ls').run({ path: dotFolderPath, depth: 2 }, ctx);
        assert.match(dotLs, /notes\.md/);
        const gitLs = await tool('ls').run({ path: '/ORG/.git' }, ctx);
        assert.match(gitLs, /системная служебная папка/);

        // 4) find по имени и тексту на папке дня проникает в .<id>.task/, но пропускает history/
        const foundName = await tool('find').run({ path: dayPath, name: '*.md' }, ctx);
        assert.match(foundName, /notes\.md/);
        assert.doesNotMatch(foundName, /history/);

        const foundText = await tool('find').run({ path: dayPath, text: 'акт №42' }, ctx);
        assert.match(foundText, /notes\.md/);
        const notFoundHistory = await tool('find').run({ path: dayPath, text: 'СТАРЫЙ_СНИМОК_HISTORY' }, ctx);
        assert.equal(notFoundHistory, 'ничего не найдено');

        // 5) find по самому файлу .task ищет в его storage_folder
        const foundOnTask = await tool('find').run({ path: taskPath, text: 'акт №42' }, ctx);
        assert.match(foundOnTask, /notes\.md/);

        // 6) read .task: по умолчанию дайджест, raw: true — исходный JSON
        const digestRead = await tool('read').run({ path: taskPath }, ctx);
        assert.match(digestRead, /# Задача: Сверка дебиторки за Q3/);
        assert.doesNotMatch(digestRead, /СЫРОЙ_ШУМ_ИНСТРУМЕНТА_998877/);

        const rawRead = await tool('read').run({ path: taskPath, raw: true }, ctx);
        assert.match(rawRead, /"version": 2/);
        assert.match(rawRead, /СЫРОЙ_ШУМ_ИНСТРУМЕНТА_998877/);
    });

    it('RAG extract, scope и search: индексация .task и .<id>.task/, права роли и владельца, fastOnly FTS5', async () => {
        const pOk = `/ORG/$class/MANAGER/task/2026-11-05/1793871355001.${U1}.task`;
        const pNote = `/ORG/$class/MANAGER/task/2026-11-05/.1793871355001.${U1}.task/md/notes.md`;
        const pHist = `/ORG/$class/MANAGER/task/2026-11-05/.1793871355001.${U1}.task/history/2026-11-05/1793871355001.${U1}.md`;
        const pOwn = `/ORG/$class/task/2026-11-06/1793871356001.${U1}.task`;
        const pErr = `/ORG/$class/MANAGER/task/2026-11-07/1793871357001.${U1}.task`;
        const pEmpty = `/ORG/$class/MANAGER/task/2026-11-08/1793871358001.${U1}.task`;

        assert.equal(kindOf(pOk), 'task');
        assert.equal(isExcluded(pNote), false);
        assert.equal(isExcluded(pHist), true);
        assert.equal(isExcluded('/ORG/.git/HEAD'), true);

        assert.equal(await readDocument(pEmpty, 'task'), null);

        // Индексируем в SQLite-хранилище без запуска ONNX-воркера (пустой vec -> чистый FTS5)
        for (const p of [pOk, pNote, pOwn, pErr]) {
            const doc = await readDocument(p, kindOf(p));
            assert.ok(doc && doc.text, 'должен извлечься ' + p);
            const hash = 'h_' + Buffer.from(p).toString('hex').slice(0, 24);
            const chunks = chunkText(doc.text);
            store.putContent(hash, chunks, chunks.map(() => null));
            store.upsertDoc({
                path: p, kind: kindOf(p), hash, mtime: 1000, size: 100,
                class_dir: '/ORG', title: doc.title, meta: doc.meta || null,
            });
        }
        invalidateLayers();

        const org = await WORK.get_item('/ORG');
        const declared = await org.declared_roles;

        // В прикладной роли MANAGER коллега U2 видит общий опыт роли MANAGER (pOk, pNote, pErr)
        const docsU2Manager = await scopeDocs(org, declared.MANAGER, U2);
        assert.ok(docsU2Manager.some(d => d.path === pOk));
        assert.ok(docsU2Manager.some(d => d.path === pNote));
        // Личная задача pOwn лежит в AREA.FILES (task/... без роли) — U2 её НЕ видит, а U1 видит!
        assert.equal(docsU2Manager.some(d => d.path === pOwn), false);

        const docsU1Manager = await scopeDocs(org, declared.MANAGER, U1);
        assert.ok(docsU1Manager.some(d => d.path === pOwn));

        // Проверка прямого предиката владения (и для .task, и для вложения внутри .<id>.task/ в AREA.FILES)
        const pOwnAtt = `/ORG/$class/task/2026-11-06/.1793871356001.${U1}.task/md/draft.md`;
        assert.equal(isTaskOwnerAllowed({ id: 'BOSS' }, { kind: 'files' }, { kind: 'task', path: pOwn }, U2), true);
        assert.equal(isTaskOwnerAllowed({ id: 'MANAGER' }, { kind: 'files' }, { kind: 'task', path: pOwn }, U2), false);
        assert.equal(isTaskOwnerAllowed({ id: 'MANAGER' }, { kind: 'files' }, { kind: 'file', path: pOwnAtt }, U2), false);
        assert.equal(isTaskOwnerAllowed({ id: 'MANAGER' }, { kind: 'files' }, { kind: 'file', path: pOwnAtt }, U1), true);

        // Поиск с fastOnly: true (FTS5 BM25 без запуска ONNX) и excludePaths
        const res = await ragSearch(org, {
            prompt: 'сверка дебиторки контрагент Альфа',
            kinds: 'task',
            rings: 0,
            includeCabinet: false,
            fastOnly: true,
            excludePaths: [pErr],
            session: { uid: U2, $user: await WORK.get_item('/USERS/' + U2) },
            role: 'MANAGER',
        });
        assert.equal(res.results.length, 1);
        assert.equal(res.results[0].path, pOk);
        assert.equal(res.results[0].status, 'idle');
    });

    it('past-tasks и createEnv: блок опыта идёт в volatile (stable-кэш не ломается), кэшируется на прогон и пропускает субагентов', async () => {
        const org = await WORK.get_item('/ORG');
        let calls = 0;
        const fakeSearch = async () => {
            calls++;
            return {
                results: [
                    { path: `/ORG/$class/MANAGER/task/2026-11-07/1793871357001.${U1}.task`, title: 'Выгрузка в 1С', status: 'error', time: Date.UTC(2026, 10, 7), text: 'Таймаут порта 8443' },
                    { path: `/ORG/$class/MANAGER/task/2026-11-05/1793871355001.${U1}.task`, title: 'Сверка дебиторки за Q3', status: 'idle', time: Date.UTC(2026, 10, 5), text: 'Расхождение 12 400 руб. зафиксировано.' },
                    { path: `/ORG/$class/MANAGER/task/2026-11-09/CURRENT.${U1}.task`, title: 'Текущая', status: 'running', time: Date.UTC(2026, 10, 9), text: 'Не должна попасть' },
                ],
            };
        };

        const block = await findSimilarPastTasksBlock({
            place: org,
            session: { uid: U1 },
            role: 'MANAGER',
            query: 'Нужно сделать сверку дебиторки с контрагентом',
            currentTaskPath: `/ORG/$class/MANAGER/task/2026-11-09/CURRENT.${U1}.task`,
            searchFn: fakeSearch,
        });
        assert.equal(calls, 1);
        assert.match(block, /Похожие прошлые задачи/);
        assert.doesNotMatch(block, /CURRENT\./);
        // Завершённая задача должна идти раньше задачи со статусом error
        assert.ok(block.indexOf('Сверка дебиторки за Q3') < block.indexOf('Выгрузка в 1С'));
        assert.match(block, /\[статус: error\]/);

        // Интеграция в createEnv.makeSystemParts с реальным store + fake globalThis.WORK_RAG
        const prevRag = globalThis.WORK_RAG;
        let ragCalls = 0;
        globalThis.WORK_RAG = {
            search: async (pt, params) => {
                ragCalls++;
                return ragSearch(pt, params);
            },
        };
        try {
            const env = await createEnv({
                place: org,
                session: { uid: U2, $user: await WORK.get_item('/USERS/' + U2) },
                role: 'MANAGER',
            });
            const items = [{ id: 'u1', type: 'user', content: 'Сделай сверку дебиторки по контрагенту Альфа за Q4' }];
            const p1 = await env.makeSystemParts(null, items, { taskPath: `/ORG/$class/MANAGER/task/2026-11-09/NEW.${U2}.task` });
            const p2 = await env.makeSystemParts(null, [...items, { id: 'a1', type: 'assistant', content: 'Смотрю…' }], { taskPath: `/ORG/$class/MANAGER/task/2026-11-09/NEW.${U2}.task` });
            const sub = await env.makeSystemParts(env.agents.get('explore'), items, { taskPath: `/ORG/$class/MANAGER/task/2026-11-09/NEW.${U2}.task` });

            // Кэш system-промпта: в stable подсказок прошлых задач нет, только в volatile; и поиск сделан ровно 1 раз за сессию
            assert.doesNotMatch(p1.stable, /Похожие прошлые задачи/);
            assert.match(p1.volatile, /Сверка дебиторки за Q3/);
            assert.equal(ragCalls, 1);
            assert.match(p2.volatile, /Сверка дебиторки за Q3/);
            assert.doesNotMatch(sub.volatile, /Похожие прошлые задачи/);
        }
        finally {
            if (prevRag === undefined)
                delete globalThis.WORK_RAG;
            else
                globalThis.WORK_RAG = prevRag;
        }
    });
});
