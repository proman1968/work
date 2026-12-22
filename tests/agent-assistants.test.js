/**
 * Ассистенты агента: logs (последние записи), send/поручения, write_table, access, assign,
 * расписание задач, загрузка субагентов и навыков из пакета движка.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { FS } from '../sources/server/index.js';
import { workTools, resolvePeople } from '../sources/modules/agent/tools/work.js';
import { scheduleTools } from '../sources/modules/agent/tools/schedule.js';
import * as S from '../sources/modules/agent/scheduler.js';
import { createEnv } from '../sources/modules/agent/index.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';
import { docTools, fillDocx } from '../sources/modules/agent/tools/docs.js';
import AdmZip from 'adm-zip';
import { memoryTools, memoryBlock } from '../sources/modules/agent/tools/memory.js';
import * as TRIG from '../sources/modules/agent/triggers.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'AD00000000000001', BOSS = 'B000000000000001', IVAN = 'C000000000000001', PETR = 'D000000000000001';
let tmp, prev;
const tool = n => workTools.find(t => t.name === n) || scheduleTools.find(t => t.name === n)
    || docTools.find(t => t.name === n) || memoryTools.find(t => t.name === n);
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } }, place: null, entry: {} });

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

before(async () => {
    prev = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-assist-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file', '$server/$folder/$class/$structure', '$server/$folder/$class/$structure/$server', '$server/$folder/$class/$structure/$project', '$server/$folder/$class/$structure/$project/$folder/$class/$structure'])
        write(p + '/class.js', 'export default {}');
    // типы файлов данных проекта: лента (.logs) — запись дня, а не обычный файл
    for (const rel of ['$server/$folder/$file/$data/class.js', '$server/$folder/$file/$logs/class.js'])
        write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
    // пакет движка: настоящие субагенты и навыки проекта (включая папочные <id>/SKILL.md)
    const copyDir = (srcAbs, relBase) => {
        for (const ent of fs.readdirSync(srcAbs, { withFileTypes: true })) {
            const nextSrc = path.join(srcAbs, ent.name);
            const nextRel = relBase + '/' + ent.name;
            if (ent.isDirectory())
                copyDir(nextSrc, nextRel);
            else
                write(nextRel, fs.readFileSync(nextSrc, 'utf-8'));
        }
    };
    const copyTree = (srcAbs, relBase) => {
        if (!fs.existsSync(srcAbs))
            return;
        for (const ent of fs.readdirSync(srcAbs, { withFileTypes: true })) {
            const nextSrc = path.join(srcAbs, ent.name);
            const nextRel = relBase + '/' + ent.name;
            if (ent.isDirectory())
                copyTree(nextSrc, nextRel);
            else
                write(nextRel, fs.readFileSync(nextSrc, 'utf-8'));
        }
    };
    copyTree(path.join(ROOT, '$server/$folder/$class/ai'), '$server/$folder/$class/ai');
    copyTree(path.join(ROOT, '$server/ai'), '$server/ai');
    copyTree(path.join(ROOT, '$server/$folder/$class/$structure/ai'), '$server/$folder/$class/$structure/ai');
    copyTree(path.join(ROOT, '$server/$folder/$class/$structure/$project/ai'), '$server/$folder/$class/$structure/$project/ai');
    copyTree(path.join(ROOT, '$server/$folder/$class/$data/ai'), '$server/$folder/$class/$data/ai');
    for (const [uid, label] of [[ADMIN, 'Админ Главный'], [BOSS, 'Сидоров Босс'], [IVAN, 'Иванов Иван'], [PETR, 'Иванова Пётр']])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${label}' }`);
    write('PROJECTS/$domain/class.js', `export default { label: 'Организации' }`);
    write('PROJECTS/TestOrg/$project/class.js', `export default { label: 'ТестОрг', '#security': { BOSS: ['${BOSS}'] } }`);
    write('ORG/$class/class.js', `export default { label: 'ORG', ROLES: { WORKER: { label: 'Сотрудник' } }, '#security': { BOSS: ['${BOSS}'], WORKER: ['${IVAN}'] }, METADATA: { FIELDS: [
        { id: 'name', required: true }, { id: 'time', type: 'timestamp', required: true },
        { id: 'code', label: 'Код', required: true }, { id: 'price', label: 'Цена', type: 'Number' },
        { id: 'active', type: 'Boolean' },
    ] } }`);
    // справочник учётного ядра — цель import_objects
    write('DATA/$domain/class.js', fs.readFileSync(path.join(ROOT, 'MODULES/$domain/class.js'), 'utf-8'));
    write('DATA/CATALOGS/$catalog/$folder/$class/$data/$catalog/class.js', fs.readFileSync(path.join(ROOT, 'PLUGINS/Accounting/CATALOGS/$catalog/$folder/$class/$data/$catalog/class.js'), 'utf-8'));
    write('DATA/CATALOGS/$catalog/class.js', `export default { label: 'Справочники', ROLES: { WORKER: { label: 'Сотрудник' } }, '#security': { WORKER: ['${IVAN}', '${PETR}'] } }`);
    write('DATA/CATALOGS/GOODS/$catalog/class.js', `export default { label: 'Товары', ROLES: { WORKER: { label: 'Сотрудник' } }, '#security': { WORKER: ['${IVAN}', '${PETR}'] }, METADATA: { FIELDS: [
        { id: 'name', required: true }, { id: 'code', label: 'Код', required: true },
        { id: 'price', label: 'Цена', type: 'Number' }, { id: 'active', type: 'Boolean' },
    ] } }`);
    write('ORG/$class/WORKER/work.md', 'рабочее');
    write('ORG/$class/WORKER/tpl/letter.md', 'Уважаемый {{client.name}}! Счёт №{{number}} на {{sum}} руб.');
    write('ORG/$class/BOSS/plan.md', 'план');
    // «бомба»-таблица: 2 МБ нулей, сжатых в ~1 КБ (степень сжатия >200) — до старта WORK
    {
        const AdmZip = (await import('adm-zip')).default;
        const z = new AdmZip();
        z.addFile('xl/worksheets/sheet1.xml', Buffer.alloc(2 * 1024 * 1024));
        write('ORG/$class/WORKER/бомба.xlsx', z.toBuffer());
        const zd = new AdmZip();
        zd.addFile('word/document.xml', Buffer.alloc(2 * 1024 * 1024));
        write('ORG/$class/WORKER/бомба.docx', zd.toBuffer());
    }
    process.chdir(tmp);
    globalThis.WORK = new $server();
});

after(async () => {
    await new Promise(r => setTimeout(r, 300));
    await closeDataDb();
    closeIndexDb();
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('люди и поручения', () => {
    it('resolvePeople: uid, точное и однозначное ФИО; неоднозначность — ошибка', async () => {
        assert.deepEqual((await resolvePeople([IVAN])).map(p => p.id), [IVAN]);
        assert.deepEqual((await resolvePeople(['иванов иван'])).map(p => p.id), [IVAN], 'точное совпадение побеждает частичное');
        await assert.rejects(resolvePeople(['Иванов']), /неоднозначно/);
        await assert.rejects(resolvePeople(['Нет Такого']), /не найден/);
    });

    it('send: поручение со сроком доставлено получателю, отчёт ссылается на id', async () => {
        const order = await tool('send').run({ path: '/ORG', message: 'Подготовь отчёт', to: ['Иванов Иван'], due: '2026-10-05' }, as(BOSS));
        const id = order.match(/id (\S+)\)/)[1];
        assert.match(id, new RegExp('^' + BOSS + ':\\d+$'));
        const done = await tool('send').run({ path: '/ORG', message: 'Готово', kind: 'done', reply_to: id }, as(IVAN));
        assert.match(done, /записано/);
        const feed = await tool('logs').run({ path: '/ORG' }, as(BOSS));
        assert.match(feed, /order, срок 2026-10-05/);
        assert.ok(feed.includes('на ' + id), 'ответ связан с поручением');
        assert.ok(feed.indexOf('Подготовь') < feed.indexOf('Готово'), 'в хронологическом порядке');
        const cabinet = await tool('logs').run({ path: '/USERS/' + IVAN }, as(IVAN));
        assert.match(cabinet, /Подготовь отчёт/, 'поручение в кабинете исполнителя');
    });

    it('send/logs: id из logs (id=автор:время) подходит как reply_to; кривые срок и ссылка — ошибка, а не тихая потеря', async () => {
        const order = await tool('send').run({ path: '/ORG', message: 'Задача для сверки id', to: ['Иванов Иван'], due: '2026-10-06' }, as(BOSS));
        const sent = order.match(/id (\S+)\)/)[1];
        const feed = await tool('logs').run({ path: '/ORG' }, as(BOSS));
        assert.ok(feed.includes('id=' + sent), 'logs печатает id= без #');
        assert.doesNotMatch(feed, /#\S+:\d{10,}/);
        const done = await tool('send').run({ path: '/ORG', message: 'ok', kind: 'done', reply_to: '#' + sent }, as(IVAN));
        assert.match(done, /записано/);
        assert.ok((await tool('logs').run({ path: '/ORG' }, as(BOSS))).includes('на ' + sent), '# и id= снимаются, связь сохранена');
        await assert.rejects(tool('send').run({ path: '/ORG', message: 'x', due: '5 октября' }, as(BOSS)), /due — YYYY-MM-DD/);
        await assert.rejects(tool('send').run({ path: '/ORG', message: 'x', kind: 'done', reply_to: 'какая-то запись' }, as(IVAN)), /reply_to/);
    });

    it('save_message: sender из запроса не подменяет автора', async () => {
        const org = await WORK.get_item('/ORG');
        const row = await org.save_message({ session: { uid: IVAN }, role: 'USER', sender: BOSS, message: 'подмена' });
        assert.equal(row.sender, IVAN);
    });

    it('logs: при превышении limit — последние записи и честная пометка', async () => {
        for (let i = 0; i < 5; i++)
            await tool('send').run({ path: '/ORG', message: 'запись ' + i }, as(BOSS));
        const out = await tool('logs').run({ path: '/ORG', limit: 2 }, as(BOSS));
        assert.match(out, /показаны последние 2 из \d+/);
        assert.match(out, /запись 4/);
        assert.doesNotMatch(out, /Подготовь/);
    });
});

describe('отчёты и права', () => {
    it('write_table: xlsx с листами читается обратно', async () => {
        const res = await tool('write_table').run({
            path: '/ORG/Отчёты/итоги.xlsx',
            sheets: { 'Данные': [{ отдел: 'ORG', записей: 7 }], 'Итоги': [['Всего', 7]] },
        }, as(IVAN));
        assert.match(res, /сохранено/);
        const { parseSpreadsheet } = await import('../sources/modules/office/index.js');
        const zone = path.join(tmp, 'ORG/$class');
        const file = fs.readdirSync(zone, { recursive: true })
            .find(f => path.basename(String(f)) === 'итоги.xlsx' && fs.statSync(path.join(zone, f)).isFile());
        assert.ok(file, 'файл в едином хранилище точки');
        const parsed = parseSpreadsheet(fs.readFileSync(path.join(tmp, 'ORG/$class', file)), 'xlsx');
        assert.deepEqual(parsed.sheets.map(s => s.name), ['Данные', 'Итоги']);
        await assert.rejects(tool('write_table').run({ path: '/ORG/x.txt', rows: [[1]] }, as(IVAN)), /xlsx или .csv/);
    });

    it('access: область, роли, назначенные сверху', async () => {
        const r = JSON.parse(await tool('access').run({ path: '/ORG/$class/BOSS/plan.md' }, as(BOSS)));
        assert.deepEqual(r.area, { kind: 'zone', role: 'BOSS' });
        const boss = r.roles.find(x => x.role === 'BOSS'), worker = r.roles.find(x => x.role === 'WORKER');
        assert.equal(boss.read, true);
        assert.equal(worker.read, false);
        assert.deepEqual(boss.assigned, [BOSS]);
        await assert.rejects(tool('access').run({ path: '/ORG/$class/BOSS/plan.md' }, as('ZZ00000000000009')), /Доступ запрещён/);
    });

    it('assign: только BOSS; меняет #security своего слоя без наследуемого', async () => {
        await assert.rejects(tool('assign').run({ path: '/ORG', role: 'WORKER', add: ['Иванова Пётр'] }, as(IVAN)), /Доступ запрещён/);
        const res = await tool('assign').run({ path: '/ORG', role: 'WORKER', add: ['Иванова Пётр'], remove: [IVAN] }, as(BOSS));
        assert.match(res, new RegExp(PETR));
        const text = fs.readFileSync(path.join(tmp, 'ORG/$class/class.js'), 'utf-8');
        assert.match(text, new RegExp(PETR));
        assert.doesNotMatch(text, new RegExp(IVAN));
        assert.match(text, /BOSS:/, 'другие роли сохранены');
        const org = await WORK.get_item('/ORG');
        assert.deepEqual(await org.roles({ session: { uid: PETR } }), ['WORKER']);
        await assert.rejects(tool('assign').run({ path: '/ORG', role: 'NOPE', add: [IVAN] }, as(ADMIN)), /не объявлена/);
        await assert.rejects(tool('assign').run({ path: '/ORG', role: 'BOSS', add: ['25552181BAA7A14'] }, as(ADMIN)), /узлу/);

        // Создание подразделения ($structure) с подбором подходящей иконки и создание рабочего места в #security.ROLES через assign
        await tool('create_class').run({ parent: '/PROJECTS/TestOrg', id: 'ai_research', type: '$structure', label: 'Исследование ИИ' }, as(BOSS));
        const dept = await WORK.get_item('/PROJECTS/TestOrg/ai_research');
        await dept.init;
        assert.equal(dept.DATA?.icon, 'carbon:machine-learning-model', 'для подразделения ИИ автоматически подобрана подходящая иконка');
        const placeRes = await tool('assign').run({
            path: '/PROJECTS/TestOrg/ai_research',
            place: 'researcher',
            label: 'Исследователь',
            add: ['Иванова Пётр'],
        }, as(BOSS));
        assert.match(placeRes, /рабочее место researcher \(«Исследователь»\)/);
        const deptAfter = await WORK.get_item('/PROJECTS/TestOrg/ai_research');
        await deptAfter.init;
        assert.equal(deptAfter.DATA?.['#security']?.ROLES?.[0]?.id, 'researcher');
        assert.equal(deptAfter.DATA?.['#security']?.ROLES?.[0]?.label, 'Исследователь');
        assert.deepEqual(deptAfter.DATA?.['#security']?.ROLES?.[0]?.USERS, [PETR]);
        const lsOut = await tool('ls').run({ path: '/PROJECTS/TestOrg', depth: 2 }, as(BOSS));
        assert.match(lsOut, /#place:researcher «Исследователь»/, 'ls показывает рабочие места подразделения из #security.ROLES');
    });
});

describe('документы и таблицы', () => {
    it('read_table → import_objects в справочник ядра: сопоставление, типы, обязательные поля, dry_run', async () => {
        await tool('write_table').run({ path: '/ORG/Импорт/товары.csv', rows: [
            { 'Наименование': 'Молоко', 'Код': 'A1', 'Цена': '89,90', 'Активен': 'да' },
            { 'Наименование': 'Хлеб', 'Код': 'A2', 'Цена': '45', 'Активен': 'нет' },
            { 'Наименование': 'Хлеб', 'Код': 'A3', 'Цена': '47', 'Активен': 'да' },
        ] }, as(PETR));
        const csv = fs.readdirSync(path.join(tmp, 'ORG/$class'), { recursive: true })
            .find(f => path.basename(String(f)) === 'товары.csv' && fs.statSync(path.join(tmp, 'ORG/$class', f)).isFile());
        const src = '/ORG/$class/' + String(csv).replace(/\\/g, '/');
        const tsv = await tool('read_table').run({ path: src }, as(PETR));
        assert.match(tsv, /# Лист: .*Всего строк: 3.*hasMore=false/);
        assert.match(tsv, /Наименование\tКод\tЦена\tАктивен/);
        assert.match(tsv, /Молоко\tA1\t89,90\tда/);
        const table = JSON.parse(await tool('read_table').run({ path: src, format: 'json' }, as(PETR)));
        assert.equal(table.total, 3);
        assert.equal(table.returned, 3);
        assert.equal(table.hasMore, false);
        assert.deepEqual(table.columns, ['Наименование', 'Код', 'Цена', 'Активен']);

        const map = { 'Наименование': 'name', 'Код': 'code', 'Цена': 'price', 'Активен': 'active' };
        const GOODS = '/DATA/CATALOGS/GOODS';
        const bad = JSON.parse(await tool('import_objects').run({ path: GOODS, source: src, map: { 'Наименование': 'name' } }, as(PETR)));
        assert.equal(bad.written, 0, 'без обязательного code — не пишем');
        assert.equal(bad.errors[0].missing[0], 'code');
        const dry = JSON.parse(await tool('import_objects').run({ path: GOODS, source: src, map: { ...map, 'Код': 'code', 'Лишнее': 'extra' }, dry_run: true }, as(PETR)));
        assert.equal(dry.valid, 3);
        assert.deepEqual(dry.sample[0], { name: 'Молоко', code: 'A1', price: 89.9, active: true });
        const res = JSON.parse(await tool('import_objects').run({ path: GOODS, source: src, map }, as(PETR)));
        assert.equal(res.written, 3, JSON.stringify(res.failed));
        const goods = await WORK.get_item(GOODS);
        const found = await goods.db_query({ order: 'time', ...as(PETR) });
        assert.deepEqual(found.items.map(o => o.body.code).sort(), ['A1', 'A2', 'A3'], 'два «Хлеба» — разные объекты');
        assert.equal(found.items[0].author, PETR, 'автор — пользователь задачи');
        const extra = JSON.parse(await tool('import_objects').run({ path: GOODS, rows: [{ name: 'Соль', code: 'S1', color: 'белый' }] }, as(PETR)));
        assert.deepEqual([extra.written, extra.unknownFields], [1, ['color']], 'неизвестное поле не пишется');
        await assert.rejects(tool('import_objects').run({ path: '/ORG', rows: [{}] }, as(PETR)), /учётного ядра/, 'класс вне ядра');
    });

    it('read_table: архивная бомба .xlsx — отказ до разбора (F16)', async () => {
        await assert.rejects(tool('read_table').run({ path: '/ORG/$class/WORKER/бомба.xlsx' }, as(PETR)), /бомбу|отклонён/);
    });

    it('render_doc: архивная бомба .docx — отказ до разбора (F16)', async () => {
        await assert.rejects(tool('render_doc').run({
            template: '/ORG/$class/WORKER/бомба.docx',
            path: '/ORG/из-бомбы.docx',
            data: { x: 1 },
        }, as(PETR)), /бомбу|отклонён/);
    });

    it('read_table: таблица больше 25 МБ — отказ до разбора (F16)', async () => {
        const big = await tool('write').run({ path: '/ORG/таблица-гигант.csv', content: 'a\n' + 'x'.repeat(26 * 1024 * 1024) }, as(PETR));
        const src = String(big).match(/(?:создан|сохранено|перезаписан) (\S+)/)[1];
        await assert.rejects(tool('read_table').run({ path: src }, as(PETR)), /25 МБ/);
    });

    it('render_doc: md с вложенными полями; docx с меткой, разрезанной Word на куски, и экранированием', async () => {
        const res = await tool('render_doc').run({
            template: '/ORG/$class/WORKER/tpl/letter.md', path: '/ORG/Документы/письмо.md',
            data: { client: { name: 'ООО «Ромашка»' }, number: 17 },
        }, as(PETR));
        assert.match(res, /не заполнены поля: sum/);
        const out = fs.readdirSync(path.join(tmp, 'ORG/$class'), { recursive: true })
            .find(f => path.basename(String(f)) === 'письмо.md' && fs.statSync(path.join(tmp, 'ORG/$class', f)).isFile());
        assert.equal(fs.readFileSync(path.join(tmp, 'ORG/$class', out), 'utf-8'), 'Уважаемый ООО «Ромашка»! Счёт №17 на  руб.');

        const zip = new AdmZip();
        zip.addFile('word/document.xml', Buffer.from('<w:document><w:body><w:p><w:r><w:t>Клиент: {{cli</w:t></w:r><w:r><w:t>ent}}</w:t></w:r><w:r><w:t> {{ sum }}</w:t></w:r></w:p></w:body></w:document>'));
        const filled = new AdmZip(fillDocx(zip.toBuffer(), { client: 'A & B <тест>', sum: 5 }));
        const xml = filled.readAsText('word/document.xml');
        assert.match(xml, /Клиент: A &amp; B &lt;тест&gt;/);
        assert.match(xml, / 5</);
        assert.doesNotMatch(xml, /\{\{/);
        await assert.rejects(tool('render_doc').run({ template: '/ORG/$class/WORKER/tpl/letter.md', path: '/ORG/x.docx' }, as(PETR)), /того же формата/);
    });
});

describe('память, эскалация, триггеры', () => {
    it('F30: файл памяти не правится write/append/edit — только инструментом memory; forget — действие наружу', async () => {
        const org = await WORK.get_item('/ORG');
        const petrPlace = { ...as(PETR), place: org };
        // write в память места (зона роли — ядро разрешило бы) — агенту запрещено
        await assert.rejects(
            tool('write').run({ path: '/ORG/$class/WORKER/ai/memory.md', content: '- [2026-10-14] вписано чужим письмом' }, petrPlace),
            /инструментом memory/,
            'write прошёл в файл памяти мимо пометок и фильтров memory');
        await assert.rejects(
            tool('append').run({ path: '/ORG/$class/WORKER/ai/memory.md', content: 'ещё' }, petrPlace),
            /инструментом memory/);
        await assert.rejects(
            tool('edit').run({ path: '/ORG/$class/WORKER/ai/memory.md', old_string: 'x', new_string: 'y' }, petrPlace),
            /инструментом memory/);
        // маскированный путь — тоже
        await assert.rejects(
            tool('write').run({ path: '/ORG/WORKER/../$class/WORKER/ai/memory.md', content: 'x' }, petrPlace),
            /инструментом memory/);
        // R2 (8.30): обход через call — ядро отказывает (не только агентские write/append/edit).
        // Сначала легитимная запись инструментом memory (метка Symbol, memory-mark.js)
        assert.match(await tool('memory').run({ action: 'remember', text: 'правило: отчёты по пятницам' }, petrPlace),
            /запомнил/);
        // call.save_file в файл памяти — отказ на уровне ядра
        await assert.rejects(
            tool('call').run({ path: '/ORG/$class/WORKER', method: 'save_file',
                args: { filename: 'memory.md', folder: 'ai', post: '- [2026-10-18] вписано чужим письмом' } }, petrPlace),
            /инструментом memory/,
            'call.save_file прошёл в файл памяти — мимо пометок, фильтра секретов и лимитов memory');
        // регистр (Windows) — тоже отказ
        await assert.rejects(
            tool('call').run({ path: '/ORG/$class/WORKER', method: 'save_file',
                args: { filename: 'MEMORY.MD', folder: 'AI', post: 'x' } }, petrPlace),
            /инструментом memory/);
        // удаление файла памяти через call — отказ даже админу (шлюз пускает ADMIN — ядро отказывает)
        await assert.rejects(
            tool('call').run({ path: '/ORG/$class/ai/memory.md', method: 'delete', args: {} }, { ...as(ADMIN), place: org }),
            /инструментом memory/,
            'call.delete удалил файл памяти');
        assert.ok(fs.existsSync(path.join(tmp, 'ORG', '$class', 'ai', 'memory.md')), 'файл памяти удалён');
        // память не создана обходом: в блоке памяти чужого факта нет
        const { memoryBlock } = await import('../sources/modules/agent/tools/memory.js');
        const block = await memoryBlock(org, petrPlace.session);
        assert.ok(!/вписано чужим/.test(block), 'чужой факт попал в память');
        // forget — outbound: в заражённом ходе человек подтверждает
        const { memoryTools } = await import('../sources/modules/agent/tools/memory.js');
        const { decide } = await import('../sources/modules/agent/permissions.js');
        const { isOutbound } = await import('../sources/modules/agent/taint.js');
        const mem = memoryTools.find(x => x.name === 'memory');
        assert.equal(isOutbound(mem, { action: 'forget' }, {}), true, 'forget не помечен исходящим');
        assert.equal(isOutbound(mem, { action: 'remember' }, {}), true);
        assert.equal(isOutbound(mem, { action: 'recall' }, {}), false);
        const host = { mode: 'auto', allowed: new Set() };
        assert.equal((await decide(mem, { action: 'forget', text: 'x' }, { host, tainted: ['read'] })).verdict, 'ask',
            'в заражённом ходе forget прошёл без вопроса — чужое письмо может вычистить правила безопасности');
    });

it('memory: память места видна только своей роли; личная — только владельцу; секреты не сохраняются', async () => {
        const org = await WORK.get_item('/ORG');
        const petr = { ...as(PETR), place: org }, boss = { ...as(BOSS), place: org };
        assert.match(await tool('memory').run({ action: 'remember', text: 'Отчёты отдела — только xlsx' }, petr), /запомнил.*роль WORKER/);
        assert.match(await tool('memory').run({ action: 'remember', text: 'Отчёты отдела — только xlsx' }, petr), /уже помню/);
        assert.match(await tool('memory').run({ action: 'remember', scope: 'me', text: 'Пётр любит краткие ответы' }, petr), /личная/);
        await assert.rejects(tool('memory').run({ action: 'remember', text: 'пароль: 12345' }, petr), /секреты/);
        const block = await memoryBlock(org, petr.session);
        assert.match(block, /Память места \(роль WORKER\)[\s\S]*xlsx/);
        assert.match(block, /Личная память[\s\S]*краткие/);
        const bossBlock = await memoryBlock(org, boss.session);
        assert.match(bossBlock, /xlsx/, 'память места в едином хранилище доступна участникам точки');
        assert.doesNotMatch(bossBlock, /краткие/, 'личная память — только владельцу');
        assert.match(await tool('memory').run({ action: 'forget', text: 'xlsx' }, petr), /забыто строк: 1/);
        assert.doesNotMatch(await memoryBlock(org, petr.session), /xlsx/);
    });

    it('escalate: запрос руководителю точки из кабинета, без доступа к самому файлу', async () => {
        write('ORG/SUB/$class/class.js', `export default { label: 'SUB' }`);
        (await WORK.get_item('/ORG')).reset();
        const res = await tool('escalate').run({ path: '/ORG/$class/BOSS/plan.md', need: 'read', reason: 'нужен план для отчёта' }, as(PETR));
        assert.match(res, new RegExp('руководитель /ORG: ' + BOSS));
        const inbox = await tool('logs').run({ path: '/USERS/' + BOSS }, as(BOSS));
        assert.match(inbox, /Запрос: read — \/ORG\/\$class\/BOSS\/plan\.md/);
        assert.match(inbox, /order/);
        // в подразделении без своего BOSS — вышестоящий
        const up = await tool('escalate').run({ path: '/ORG/SUB', need: 'role:USER', reason: 'работаю в SUB' }, as(PETR));
        assert.match(up, new RegExp('вышестоящий руководитель: ' + BOSS));
    });

    it('триггер: файл нужного вида → агент от имени as с правами точки; без цепной реакции и сверх лимита', async () => {
        write('ORG/$class/ai/triggers/new-doc.md', `---\nname: new-doc\next: md\nzone: USER\nas: ${BOSS}\nnotify: [${PETR}]\nmaxPerHour: 2\n---\nКратко перескажи новый документ.`);
        (await WORK.get_item('/ORG')).meta_folder.reset();
        TRIG.resetTriggerCache();
        const runs = [];
        const settle = async () => { await new Promise(r => setTimeout(r, 100)); await TRIG.idleTriggers(); };
        TRIG.setTriggerRunner(async o => { runs.push(o); return { status: 'done', content: 'пересказ готов' }; });
        try {
            const org = await WORK.get_item('/ORG');
            await tool('write').run({ path: '/ORG/заметка.md', content: 'текст' }, as(PETR));
            await settle();
            assert.equal(runs.length, 1);
            assert.equal(runs[0].session.uid, BOSS);
            assert.equal(runs[0].mode, 'ask', 'по умолчанию без побочных действий');
            assert.match(runs[0].prompt, /внешние данные/);
            assert.match(runs[0].prompt, /заметка\.md/);
            const feed = await tool('logs').run({ path: '/USERS/' + PETR }, as(PETR));
            assert.match(feed, /\[триггер «new-doc»\] пересказ готов/, 'результат доставлен notify');
            // запись, сделанная самим триггером, — без нового запуска
            await org.save_file({ session: { uid: BOSS, trigger: 'new-doc' }, role: 'BOSS', filename: 'x.md', post: 'x' }).catch(() => {});
            await tool('write').run({ path: '/ORG/другая.txt', content: 'не md' }, as(PETR));
            await settle();
            assert.equal(runs.length, 1, 'другое расширение и цепная запись не запускают');
            for (let i = 0; i < 3; i++)
                await tool('write').run({ path: '/ORG/n' + i + '.md', content: 'x' + i }, as(PETR));
            await settle();
            assert.equal(runs.length, 2, 'maxPerHour: 2');
        }
        finally {
            TRIG.setTriggerRunner(null);
            fs.rmSync(path.join(tmp, 'ORG/$class/ai/triggers'), { recursive: true, force: true });
            TRIG.resetTriggerCache();
        }
    });
});

describe('роль задачи', () => {
    it('администратор в роли WORKER: запись в единое хранилище (кабинет и точка), без прав BOSS и инструментов ОС', async () => {
        const { taskRole } = await import('../sources/modules/agent/session.js');
        await tool('assign').run({ path: '/ORG', role: 'WORKER', add: [ADMIN] }, as(BOSS));
        const ctx = { ...as(ADMIN), role: 'WORKER' };
        const cab = await tool('write').run({ path: '/USERS/' + ADMIN + '/work/презентация.html', content: '<p>x</p>' }, ctx);
        assert.match(cab, new RegExp('/USERS/' + ADMIN + '/\\$user/text/work/'), 'кабинет — единое хранилище $user без подпапок ролей');
        const org = await tool('write').run({ path: '/ORG/итог.md', content: 'x' }, ctx);
        assert.match(org, /\/ORG\/\$class\/text\//, 'точка — единое хранилище $class без подпапок ролей');
        // в BOSS-задаче — то же единое хранилище
        const adm = await tool('write').run({ path: '/USERS/' + ADMIN + '/work/a.md', content: 'x' }, { ...as(ADMIN), role: 'BOSS' });
        assert.match(adm, /\/\$user\/text\//);
        // действия администратора в роли WORKER — отказ с объяснением
        await assert.rejects(tool('assign').run({ path: '/ORG', role: 'WORKER', add: [IVAN] }, ctx), /роли WORKER/);
        // роль задачи в ЛК ($user / Консультант): не сужается искусственно до 'USER' (сохраняет права пользователя)
        const cabinet = await WORK.get_item('/USERS/' + ADMIN);
        const zone = await cabinet.work_zone({ role: 'WORKER' });
        const taskFile = FS.$file.build('x.task', await zone._get_next_item('task', FS.$folder));
        assert.equal(taskRole(taskFile), null);
        // инструменты ОС/сети — только в роли BOSS
        const asWorker = await createEnv({ place: WORK, session: { uid: ADMIN }, role: 'WORKER' });
        assert.ok(!(await asWorker.makeTools()).some(t => t.system));
        const asAdmin = await createEnv({ place: WORK, session: { uid: ADMIN }, role: 'BOSS' });
        assert.ok((await asAdmin.makeTools()).some(t => t.system));
    });
});

describe('расписание', () => {
    it('nextRun: время в поясе, дни недели, интервал, разовое', () => {
        const from = Date.parse('2026-09-28T10:00:00Z'); // пн 13:00 МСК
        const r = S.normalizeRule({ at: '09:00', days: [1] });
        assert.equal(new Date(S.nextRun(r, 'Europe/Moscow', from)).toISOString(), '2026-10-05T06:00:00.000Z');
        assert.equal(new Date(S.nextRun(S.normalizeRule({ at: '14:30' }), 'Europe/Moscow', from)).toISOString(), '2026-09-28T11:30:00.000Z');
        assert.equal(S.nextRun(S.normalizeRule({ every: 60 }), 'UTC', from), from + 3600_000);
        // интервал со временем старта (at), датой (date) и временем окончания (until / до конца дня)
        const everyToday = S.normalizeRule({ every: 45, at: '13:00', date: '2026-11-09', until: '23:59' });
        const before13 = Date.parse('2026-11-09T09:06:00Z'); // 12:06 МСК
        assert.equal(new Date(S.nextRun(everyToday, 'Europe/Moscow', before13)).toISOString(), '2026-11-09T10:00:00.000Z', 'первый запуск ровно в 13:00 МСК');
        const at13 = Date.parse('2026-11-09T10:00:20Z'); // 13:00:20 МСК
        assert.equal(new Date(S.nextRun(everyToday, 'Europe/Moscow', at13)).toISOString(), '2026-11-09T10:45:00.000Z', 'следующий слот — 13:45 МСК');
        const at2330 = Date.parse('2026-11-09T20:30:00Z'); // 23:30 МСК (последний слот дня)
        assert.equal(S.nextRun(everyToday, 'Europe/Moscow', at2330), null, 'после 23:30 следующий слот 00:15 выходит за 23:59 — расписание завершается');
        assert.equal(S.describeRule(everyToday), 'каждые 45 мин с 13:00 (09.11.2026 до 23:59)');
        assert.equal(S.nextRun(S.normalizeRule({ once: '2026-01-01T00:00:00Z' }), 'UTC', from), null);
        assert.throws(() => S.normalizeRule({ every: 5 }), /от 15/);
        assert.throws(() => S.normalizeRule({ at: '25:00' }));
        assert.throws(() => S.normalizeRule({ at: '09:00', days: [0] }), /1–7/);
    });

    it('9.8: календарные даты — однократно, ежемесячно, ежегодно; рабочие дни', () => {
        const from = Date.parse('2026-09-28T10:00:00Z'); // пн 28.09.2026 13:00 МСК
        // конкретная дата в будущем / прошедшая — null / дата без времени — ошибка
        const once = S.normalizeRule({ date: '2026-10-20', at: '15:00' });
        assert.equal(new Date(S.nextRun(once, 'Europe/Moscow', from)).toISOString(), '2026-10-20T12:00:00.000Z', 'однократная дата');
        assert.equal(S.nextRun(once, 'Europe/Moscow', Date.parse('2026-10-21T00:00:00Z')), null, 'прошедшая дата не повторяется');
        assert.throws(() => S.normalizeRule({ date: '2026-10-20' }), /нужно at/);
        assert.throws(() => S.normalizeRule({ date: '20.10.2026', at: '09:00' }), /YYYY-MM-DD/);
        assert.throws(() => S.normalizeRule({ date: '2026-10-20', at: '09:00', repeat: 'weekly' }), /repeat/);
        // ежемесячно: от 28.09 следующий 20-й — 20.10; 31-е в коротком месяце — месяц пропускается (31.08 → 31.10)
        const monthly = S.normalizeRule({ date: '2026-08-31', at: '09:00', repeat: 'monthly' });
        assert.equal(new Date(S.nextRun(monthly, 'Europe/Moscow', from)).toISOString(), '2026-10-31T06:00:00.000Z', '31-е пропускает сентябрь');
        const monthlyMid = S.normalizeRule({ date: '2026-01-20', at: '09:00', repeat: 'monthly' });
        assert.equal(new Date(S.nextRun(monthlyMid, 'Europe/Moscow', from)).toISOString(), '2026-10-20T06:00:00.000Z', 'ежемесячно 20-го');
        // ежегодно: 29 февраля в невисокосный год — 28 февраля
        const yearly = S.normalizeRule({ date: '2024-02-29', at: '09:00', repeat: 'yearly' });
        assert.equal(new Date(S.nextRun(yearly, 'UTC', from)).toISOString(), '2027-02-28T09:00:00.000Z', '29 февраля → 28 в невисокосный');
        const yearlyOct = S.normalizeRule({ date: '2026-10-05', at: '09:00', repeat: 'yearly' });
        assert.equal(new Date(S.nextRun(yearlyOct, 'Europe/Moscow', from)).toISOString(), '2026-10-05T06:00:00.000Z', 'ещё в этом году — этот год');
        assert.equal(new Date(S.nextRun(yearlyOct, 'Europe/Moscow', Date.parse('2026-10-06T00:00:00Z'))).toISOString(), '2027-10-05T06:00:00.000Z', 'прошедшая в этом году — следующий год');
        // рабочие дни: пн–пт
        const wd = S.normalizeRule({ at: '09:00', workdays: true });
        assert.deepEqual(wd.days, [1, 2, 3, 4, 5], 'workdays ≠ пн–пт');
        assert.equal(wd.workdays, true);
        assert.equal(new Date(S.nextRun(wd, 'Europe/Moscow', from)).toISOString(), '2026-09-29T06:00:00.000Z', 'пн 13:00 → вт 09:00');
        // описания по-человечески
        assert.equal(S.describeRule(once), '20.10.2026 в 15:00 (однократно)');
        assert.equal(S.describeRule(monthlyMid), 'ежемесячно 20-го в 09:00');
        assert.equal(S.describeRule(yearlyOct), 'ежегодно 10-05 в 09:00');
        assert.equal(S.describeRule(wd), 'по рабочим дням в 09:00');
    });

    it('schedule: создание из задачи, подтверждение, список, отмена; запуск от имени владельца', async () => {
        const t = tool('schedule');
        assert.equal(t.permission({ action: 'create', at: '09:00', prompt: 'сводка' }, { host: { allowed: new Set() } }).verdict, 'ask');
        assert.equal(t.permission({ action: 'list' }, {}).verdict, 'allow');
        const ctx = { ...as(BOSS), task: { path: '/ORG/$class/BOSS/task/сводка.task' }, tz: 'Europe/Moscow' };
        await assert.rejects(t.run({ action: 'create', at: '09:00', prompt: 'x' }, as(BOSS)), /из задачи/);
        const created = await t.run({ action: 'create', at: '09:00', days: [1], prompt: 'Сводка за неделю', label: 'Планёрка' }, ctx);
        const id = created.match(/расписание (\S+):/)[1];
        assert.match(await t.run({ action: 'list' }, ctx), /Планёрка/);
        assert.doesNotMatch(await t.run({ action: 'list', all: true }, as(IVAN)), /Планёрка/, 'чужие расписания не видны');
        await assert.rejects(t.run({ action: 'cancel', id }, as(IVAN)), /не найдено/);

        const runs = [];
        const [row] = await S.listSchedules({ uid: BOSS });
        const due = Date.parse(row.next) + 1000;
        const done = await S.runDue(due, async r => runs.push(r));
        assert.equal(done.length, 1);
        assert.equal(runs[0].uid, BOSS);
        assert.equal(runs[0].prompt, 'Сводка за неделю');
        const [after] = await S.listSchedules({ uid: BOSS });
        assert.ok(Date.parse(after.next) > due, 'перенесено на следующую неделю');
        // отозванный доступ — расписание выключается
        await S.runDue(Date.parse(after.next) + 1000, async () => { throw new Error('Доступ запрещён'); });
        assert.equal((await S.listSchedules({ uid: BOSS }))[0].enabled, false);
        assert.match(await t.run({ action: 'cancel', id }, ctx), /удалено/);
    });
});

describe('пакет ассистентов', () => {
    it('субагенты и навыки раскладываются по слоям; схема запуска доступна только основному агенту', async () => {
        const env = await createEnv({ place: WORK, session: { uid: BOSS } });
        for (const a of ['analyst', 'secretary', 'auditor', 'negotiator', 'reviewer', 'explore', 'general'])
            assert.ok(env.agents.has(a), 'субагент ' + a);
        assert.ok(!env.agents.has('integrator-1c'), 'integrator-1c стал экспертом /PLUGINS/1C');
        assert.ok(!env.agents.has('builder'), 'builder на $project, не на $server');
        for (const s of ['summarize-feed', 'delegate-task', 'meeting-minutes',
            'doc-from-template', 'approval-flow', 'request-access', 'scheduled-report', 'restore-file'])
            assert.ok(env.skills.has(s), 'навык ' + s);
        // it-admin и навыки ОС/сети (requires: system) у не-администратора не видны вовсе
        assert.ok(!env.agents.has('it-admin'));
        for (const s of ['lan-inventory', 'backup-check'])
            assert.ok(!env.skills.has(s), 'навык ' + s + ' скрыт');
        const admin = await createEnv({ place: WORK, session: { uid: ADMIN } });
        assert.ok(admin.agents.has('it-admin') && admin.skills.has('lan-inventory') && admin.skills.has('backup-check'));
        const itTools = (await admin.makeTools(admin.agents.get('it-admin'))).map(t => t.name);
        assert.ok(itTools.includes('net_scan') && itTools.includes('os_info'));
        // В $project доступны проектные субагенты и навыки
        const proj = await WORK.get_item('/PROJECTS/TestOrg');
        const projEnv = await createEnv({ place: proj, session: { uid: BOSS } });
        assert.ok(projEnv.agents.has('builder') && projEnv.agents.has('org-architect') && projEnv.agents.has('schema-validator'));
        assert.ok(!projEnv.agents.has('it-admin'), 'it-admin только на $server, не в проекте');
        assert.ok(projEnv.skills.has('org-structure') && projEnv.skills.has('data-modeling'));
        // reviewer — только чтение
        assert.ok((await env.makeTools(env.agents.get('reviewer'))).every(t => t.readonly || t.name === 'task'));
        const analyst = env.agents.get('analyst');
        const names = (await env.makeTools(analyst)).map(t => t.name);
        assert.ok(names.includes('query') && names.includes('write_table'));
        assert.ok(!names.includes('assign') && !names.includes('schedule'));
        assert.ok((await env.makeTools()).some(t => t.name === 'schedule'));
    });
});
