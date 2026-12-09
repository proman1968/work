/**
 * Тесты гибридного поиска smart_search и ai_overview ($class):
 *  - .task выносится в категорию task с дайджестом (без сырого JSON и с именем автора);
 *  - автоаудиты помечаются isAudit и уступают пользовательской задаче при схожем попадании;
 *  - scope: 'all' делегирует поиск на WORK;
 *  - search_tree остаётся совместимым;
 *  - ai_overview стримит текст по WS (вырезая <think>) и корректно отвечает без модели.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { invoke, MEMBERS } from '../sources/server/access/gateway.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'SA000000000001';
const USER1 = 'SU000000000001';
let tmp, prev;
const as = (uid, extra = {}) => ({ session: { uid, principal: { kind: 'user', id: uid }, ...extra } });

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

const copy = rel => write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));

before(async () => {
    prev = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-smart-search-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    for (const rel of [
        '$server/$folder/$class/$domain/class.js',
        '$server/$folder/$class/$module/class.js',
        '$server/$folder/$class/$structure/class.js',
        '$server/$folder/$class/$structure/$server/class.js',
        '$server/$folder/$class/$structure/$project/class.js',
        '$server/$folder/$class/$structure/$department/class.js',
    ])
        copy(rel);

    write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Администратор' }`);
    write(`USERS/${USER1}/$user/class.js`, `export default { label: 'Харитонов Юрий' }`);
    write('PROJECTS/$domain/class.js', `export default { label: 'Проекты', container: true }`);
    write('PROJECTS/ASTRAL/$project/class.js', `export default { label: 'Астрал', '#security': { STAFF: ['${USER1}'] } }`);
    write('PROJECTS/VOSTOK/$project/class.js', `export default { label: 'Восток', '#security': { STAFF: ['${USER1}'] } }`);

    // 1. Пользовательская задача в Астрале
    write(`PROJECTS/ASTRAL/task/2026-12-08/1796755352001.${USER1}.task`, JSON.stringify({
        name: 'Договор поставки с ООО Астрал',
        title: 'Договор поставки с ООО Астрал',
        status: 'done',
        owner: USER1,
        created: 1796755352001,
        summary: 'Согласован договор поставки оборудования на январь.',
        items: [
            { type: 'user', content: 'Проверь условия поставки оборудования' },
            { type: 'assistant', content: 'Условия договора поставки проверены, замечаний нет.' },
        ],
    }));

    // 2. Автоаудит в Востоке, где тоже встречается слово "поставки"
    write(`PROJECTS/VOSTOK/task/2026-12-08/1796755352002.${USER1}.task`, JSON.stringify({
        name: 'Автоаудит: Восток',
        title: 'Автоаудит: Восток',
        status: 'done',
        source: 'autonomous-audit',
        owner: USER1,
        created: 1796755352002,
        summary: 'Проверены остатки и сроки поставки по проекту Восток.',
        items: [
            { type: 'assistant', content: 'Ночной аудит завершён: поставки в графике.' },
        ],
    }));

    // 3. Обычный текстовый документ
    write('PROJECTS/ASTRAL/files/reglament.md', '# Регламент согласования\nПорядок проверки договоров поставки и счетов.');

    process.chdir(tmp);
    closeIndexDb();
    closeDataDb();
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    process.chdir(prev);
    closeIndexDb();
    closeDataDb();
    delete globalThis.WORK;
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

describe('smart_search и ai_overview', () => {
    it('объявлены в gateway MEMBERS с уровнем AUTH', () => {
        assert.equal(MEMBERS.smart_search, 'user');
        assert.equal(MEMBERS.ai_overview, 'user');
    });

    it('отделяет .task от файлов, убирает сырой JSON, резолвит автора и хлебную крошку', async () => {
        const res = await invoke(globalThis.WORK, 'smart_search', { q: 'поставки', ...as(ADMIN) });
        assert.equal(res.query, 'поставки');
        assert.ok(Array.isArray(res.items) && res.items.length >= 3, 'должны найтись задачи и документ, получено: ' + JSON.stringify(res.items));

        // .task не должен попадать в file
        const taskInFiles = res.items.find(i => i.category === 'file' && String(i.path).endsWith('.task'));
        assert.equal(taskInFiles, undefined, '.task не должен попадать в категорию файлов');

        const userTask = res.items.find(i => i.category === 'task' && !i.isAudit);
        assert.ok(userTask, 'пользовательская задача найдена');
        assert.equal(userTask.title, 'Договор поставки с ООО Астрал');
        assert.equal(userTask.author, 'Харитонов Юрий');
        assert.equal(userTask.statusLabel, 'Выполнена');
        assert.ok(!userTask.snippet.includes('{"name"'), 'сниппет задачи не содержит сырой JSON');
        assert.ok(userTask.breadcrumb.includes('Астрал') && !userTask.breadcrumb.includes('~'), 'хлебная крошка человекочитаема');

        const auditTask = res.items.find(i => i.category === 'task' && i.isAudit);
        assert.ok(auditTask, 'автоаудит найден');
        assert.equal(auditTask.typeLabel, 'Автоаудит');
        assert.ok(userTask.score > auditTask.score, 'обычная задача выше автоаудита при схожем попадании');

        const mdFile = res.items.find(i => i.category === 'file');
        assert.ok(mdFile, 'документ регламента найден');
        assert.equal(mdFile.ext, 'md');
    });

    it('scope: "all" из вложенного проекта ищет по всему WORK', async () => {
        const astral = await WORK.get_item('/PROJECTS/ASTRAL');
        const localRes = await invoke(astral, 'smart_search', { q: 'Восток', scope: 'local', ...as(ADMIN) });
        assert.equal(localRes.items.some(i => i.title === 'Автоаудит: Восток'), false, 'внутри Астрала нет задач Востока');

        const allRes = await invoke(astral, 'smart_search', { q: 'Восток', scope: 'all', ...as(ADMIN) });
        assert.ok(allRes.items.some(i => i.title === 'Автоаудит: Восток'), 'с scope: "all" находятся результаты из всего WORK');
    });

    it('search_tree остаётся совместимым и возвращает { files, nodes, objects }', async () => {
        const res = await invoke(globalThis.WORK, 'search_tree', { q: 'Астрал', ...as(ADMIN) });
        assert.ok(Array.isArray(res.files));
        assert.ok(Array.isArray(res.nodes));
        assert.ok(Array.isArray(res.objects));
        assert.ok(res.nodes.some(n => n.label === 'Астрал'));
    });

    it('ai_overview корректно возвращает { available: false } без модели и стримит через WS с моделью', async () => {
        const noModel = await invoke(globalThis.WORK, 'ai_overview', {
            ...as(ADMIN),
            post: JSON.stringify({
                query: 'условия поставки',
                items: [{ title: 'Договор', snippet: 'Срок январь' }],
            }),
        });
        assert.equal(noModel.available, false);

        // Подменяем agent_default_model и WORK.get_item для проверки стриминга и фильтра <think>
        const sentWs = [];
        const fakeSession = {
            ...as(ADMIN).session,
            sockets: {
                s1: { ws: { readyState: 1, send: payload => sentWs.push(JSON.parse(payload)) } },
            },
        };
        const prevDefaultModel = globalThis.WORK.agent_default_model;
        const prevGetItem = globalThis.WORK.get_item.bind(globalThis.WORK);
        globalThis.WORK.agent_default_model = async () => '/MOCK/MODEL';
        globalThis.WORK.get_item = async (p) => {
            if (p === '/MOCK/MODEL') {
                return {
                    id: 'MOCK-LLM',
                    DATA: { label: 'Mock LLM' },
                    async *streamChat() {
                        yield '<think>скрытые рассуждения</thi';
                        yield 'nk>По договору поставки ';
                        yield 'сроки согласованы [1].';
                    },
                };
            }
            return prevGetItem(p);
        };
        try {
            const ov = await invoke(globalThis.WORK, 'ai_overview', {
                session: fakeSession,
                post: JSON.stringify({
                    query: 'условия поставки',
                    streamId: 'stream_test_1',
                    items: [{ title: 'Договор', snippet: 'Срок январь', breadcrumb: 'Астрал' }],
                }),
            });
            assert.equal(ov.available, true);
            assert.equal(ov.model, 'Mock LLM');
            assert.equal(ov.text, 'По договору поставки сроки согласованы [1].');
            assert.ok(!ov.text.includes('скрытые рассуждения'), 'теги <think> вырезаны');
            assert.ok(sentWs.some(m => m.type === 'search:overview' && m.streamId === 'stream_test_1' && m.phase === 'done'));
        }
        finally {
            globalThis.WORK.agent_default_model = prevDefaultModel;
            globalThis.WORK.get_item = prevGetItem;
        }
    });
});
