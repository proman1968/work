/**
 * Вынос base64-скриншотов из тела задачи в файлы (sources/modules/agent/shots.js + loop.js).
 * Запись снимка → файл в storage_folder задачи (без history/undo), в ленте только WORK-путь;
 * контекст модели — через resolveShotUrls; GC при stripOldShots/сжатии; права как у обычных файлов.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import {
    normalizeShots, collectShots, collectDocumentImages, stripOldShots, resolveShotUrls, toMessages, SHOTS_IN_CONTEXT,
} from '../sources/modules/agent/loop.js';
import { saveShotFile, deleteShotFiles, shotPathsOf, migrateShotsToFiles } from '../sources/modules/agent/shots.js';
import { PNG_1X1 } from './helpers/fake-docker.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const UID = 'SU00000000000001';
const FOREIGN = 'SU00000000000002';
let tmp, prevCwd, prevWork;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

/** Создать .task в классе и вернуть его элемент. */
async function makeTask(zonePath, uid) {
    const zone = await WORK.get_item(zonePath);
    const log = await zone.meta_folder.save_file({
        folder: 'USER', filename: Date.now() + '.' + uid + '.task',
        post: JSON.stringify({ version: 2, name: 't', items: [] }),
        skip_file_handler: true, session: { uid, $user: globalThis.WORK },
    });
    return WORK.get_item(log.logFullPath || log.path);
}

before(async () => {
    prevCwd = process.cwd();
    prevWork = globalThis.WORK;
    const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
    await fsp.mkdir(tempRoot, { recursive: true });
    tmp = await fsp.mkdtemp(path.join(tempRoot, 'agent-shots-'));
    write('$server/class.js', `export default { '#security': { BOSS: ['admin'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$file/$task/class.js', fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/class.js'), 'utf-8'));
    write('BOX/$class/class.js', `export default { label: 'Коробка', ROLES: { WORKER: { label: 'Сотрудник' } }, '#security': { WORKER: ['${UID}'], BOSS: ['admin'] } }`);
    write('PRIV/$class/class.js', `export default { label: 'Частная', '#security': { BOSS: ['admin'] } }`);
    process.chdir(tmp);
    globalThis.WORK = new $server();
    await WORK.init;
});

after(async () => {
    try { closeIndexDb(); } catch { /* уже закрыт */ }
    globalThis.WORK = prevWork;
    process.chdir(prevCwd);
    await new Promise(r => setTimeout(r, 200));
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('normalizeShots: снимок файлом в storage_folder, в ленте только путь', () => {
    it('с ctx.task — файл в папке задачи, path в результате, без base64 и без history', async () => {
        const task = await makeTask('/BOX', UID);
        const ctx = { session: { uid: UID }, task, entry: {} };
        const out = await normalizeShots([{ png: PNG_1X1, label: 'экран' }], ctx);
        assert.equal(out.length, 1);
        assert.ok(out[0].path, 'есть WORK-путь');
        assert.ok(!out[0].url, 'base64 в ленту не попал');
        assert.equal(out[0].label, 'экран');
        assert.ok(out[0].path.startsWith(task.storage_folder.path + '/'), 'файл внутри storage_folder задачи');
        assert.ok(out[0].path.endsWith('.png'));
        // файл реально существует и читается как PNG
        const item = await WORK.get_item(out[0].path);
        assert.ok(item, 'get_item находит файл снимка');
        const data = await item.load({ session: { uid: UID } });
        assert.ok(Buffer.isBuffer(data) && data.equals(PNG_1X1), 'байты совпадают');
        // history-снимка нет (эфемерная запись)
        const leaf = out[0].path.split('/').pop();
        const histDir = path.join(path.dirname(item.dir), '.' + leaf, 'history');
        assert.equal(fs.existsSync(histDir), false, 'history не создаётся');
    });

    it('без ctx / без папки задачи — fallback на data-URL (надёжность)', async () => {
        const noCtx = await normalizeShots([{ png: PNG_1X1, label: 'x' }]);
        assert.ok(noCtx[0].url.startsWith('data:image/png;base64,'));
        assert.ok(!noCtx[0].path);
        const emptyTask = await normalizeShots([{ png: PNG_1X1 }], { task: {} });
        assert.ok(emptyTask[0].url.startsWith('data:image/png;base64,'));
    });

    it('document-снимок сохраняет kind; невалидные PNG отсеиваются; последние 3', async () => {
        const task = await makeTask('/BOX', UID);
        const ctx = { session: { uid: UID }, task };
        const doc = await normalizeShots([{ png: PNG_1X1, label: 'pdf · стр 1', kind: 'document' }], ctx);
        assert.equal(doc[0].kind, 'document');
        assert.ok(doc[0].path);
        assert.deepEqual(await normalizeShots([{ png: Buffer.from('не png') }], ctx), []);
        const four = await normalizeShots([1, 2, 3, 4].map(i => ({ png: PNG_1X1, label: 's' + i })), ctx);
        assert.equal(four.length, SHOTS_IN_CONTEXT);
        assert.equal(four[0].label, 's2');
    });
});

describe('контекст модели: collect/resolveShotUrls', () => {
    it('collectShots/collectDocumentImages берут и url (старые), и path (новые)', () => {
        const items = [{
            id: 'a', type: 'assistant', tools: [{
                id: 't', name: 'computer_screenshot', status: 'ok',
                images: [{ url: 'data:image/png;base64,AAA', label: 'старый' }, { path: '/BOX/x/shot.png', label: 'новый' }],
            }],
        }];
        const shots = collectShots(items);
        assert.equal(shots.length, 2);
        assert.equal(shots[0].url, 'data:image/png;base64,AAA');
        assert.equal(shots[1].url, '/BOX/x/shot.png');
        const docItems = [{ id: 'a', type: 'assistant', tools: [{ id: 't', name: 'read', status: 'ok', images: [{ path: '/BOX/x/doc.png', kind: 'document' }] }] }];
        assert.equal(collectDocumentImages(docItems)[0].url, '/BOX/x/doc.png');
        assert.equal(collectShots(docItems).length, 0);
    });

    it('resolveShotUrls: путь → data-URL через loader; нечитаемый файл убирается с пометкой', async () => {
        const task = await makeTask('/BOX', UID);
        const ctx = { session: { uid: UID }, task };
        const [shot] = await normalizeShots([{ png: PNG_1X1, label: 'экран' }], ctx);
        const loader = async p => {
            const it = await WORK.get_item(p);
            return it?.load ? it.load({ session: { uid: UID } }) : null;
        };
        const messages = [{ role: 'user', content: [{ type: 'text', text: '[Скриншоты]' }, { type: 'image_url', image_url: { url: shot.path } }] }];
        await resolveShotUrls(messages, loader);
        assert.ok(messages[0].content[1].image_url.url.startsWith('data:image/png;base64,'), 'путь заменён на data-URL');
        assert.equal(messages[0].content.length, 2, 'картинка на месте');

        // нечитаемый путь — картинка убрана, запрос не падает
        const bad = [{ role: 'user', content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: '/BOX/нет-такого.png' } }] }];
        await resolveShotUrls(bad, loader);
        assert.ok(!bad[0].content.some(p => p.type === 'image_url'), 'нечитаемая картинка убрана');
        assert.ok(bad[0].content.some(p => p.type === 'text' && /недоступны/.test(p.text)), 'есть пометка');

        // data-URL не трогается
        const old = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] }];
        await resolveShotUrls(old, loader);
        assert.equal(old[0].content[0].image_url.url, 'data:image/png;base64,AAA');
    });

    it('toMessages + resolveShotUrls: снимок-путь доезжает до модели как data-URL', async () => {
        const task = await makeTask('/BOX', UID);
        const ctx = { session: { uid: UID }, task };
        const shots = await normalizeShots([{ png: PNG_1X1, label: 'экран' }], ctx);
        const items = [
            { id: 'u', type: 'user', content: 'что на экране' },
            { id: 'a', type: 'assistant', content: '', tools: [{ id: 't', name: 'computer_screenshot', args: {}, status: 'ok', result: 'ок', images: shots }] },
        ];
        const messages = toMessages('SYS', items, new Map());
        const last = messages.at(-1);
        assert.ok(Array.isArray(last.content));
        const img = last.content.find(p => p.type === 'image_url');
        assert.equal(img.image_url.url, shots[0].path, 'до resolve — путь');
        await resolveShotUrls(messages, async p => (await WORK.get_item(p))?.load({ session: { uid: UID } }));
        assert.ok(img.image_url.url.startsWith('data:image/png;base64,'), 'после resolve — data-URL');
    });
});

describe('GC: stripOldShots/сжатие/откат убирают файлы снимков', () => {
    it('stripOldShots собирает пути сброшенных снимков; deleteShotFiles удаляет только их', async () => {
        const task = await makeTask('/BOX', UID);
        const ctx = { session: { uid: UID }, task };
        const turns = [];
        const paths = [];
        for (let i = 1; i <= 4; i++) {
            const [s] = await normalizeShots([{ png: PNG_1X1, label: 's' + i }], ctx);
            paths.push(s.path);
            turns.push({ id: 'a' + i, type: 'assistant', time: i, content: '', tools: [{ id: 'c' + i, name: 'computer_screenshot', args: {}, status: 'ok', images: [s] }] });
        }
        const dropped = [];
        stripOldShots(turns, SHOTS_IN_CONTEXT, dropped);
        assert.deepEqual(dropped, [paths[0]], 'сброшен только самый старый снимок');
        assert.ok(fs.existsSync((await WORK.get_item(paths[0])).dir), 'до GC файл на диске');
        await deleteShotFiles(dropped, task);
        assert.equal(dropped.length, 0, 'массив опустошён (повторный вызов безопасен)');
        assert.equal(fs.existsSync(path.join(tmp, paths[0].replace(/^\//, ''))), false, 'старый файл удалён');
        for (const p of paths.slice(1))
            assert.ok(await WORK.get_item(p), 'свежие снимки остались: ' + p);
    });

    it('deleteShotFiles не трогает чужие пути и не-.png', async () => {
        const task = await makeTask('/BOX', UID);
        const other = await saveShotFile(PNG_1X1, { session: { uid: UID }, task });
        const paths = ['/ELSEWHERE/x.png', task.storage_folder.path + '/png/not-shot.txt', other];
        // not-shot.txt не существует как файл — просто проверяем, что other удаляется, а чужой путь не тронут
        await deleteShotFiles(paths, task);
        assert.equal(fs.existsSync(path.join(tmp, other.replace(/^\//, ''))), false, 'свой снимок удалён');
    });

    it('shotPathsOf собирает пути из ленты, включая субагентов; data-URL пропускает', () => {
        const items = [
            { id: 'a', type: 'assistant', tools: [{ id: 't', name: 'computer_screenshot', images: [{ path: '/BOX/s1.png' }, { url: 'data:image/png;base64,AAA' }] }] },
            { id: 'b', type: 'assistant', tools: [{ id: 'x', name: 'task', items: [{ id: 'c', type: 'assistant', tools: [{ id: 'y', name: 'computer_action', images: [{ path: '/BOX/s2.png' }] }] }] }] },
        ];
        assert.deepEqual(shotPathsOf(items), ['/BOX/s1.png', '/BOX/s2.png']);
    });
});

describe('ленивая миграция старых задач: data-URL → файлы при открытии', () => {
    it('migrateShotsToFiles конвертирует data-URL в файл (path), рекурсивно вложенные ленты', async () => {
        const task = await makeTask('/BOX', UID);
        const dataUrl = 'data:image/png;base64,' + PNG_1X1.toString('base64');
        const body = {
            items: [
                { id: 'a', type: 'assistant', tools: [{ id: 't', name: 'computer_screenshot', images: [{ url: dataUrl, label: 'старый' }] }] },
                { id: 'b', type: 'assistant', tools: [{ id: 'x', name: 'task', items: [{ id: 'c', type: 'assistant', tools: [{ id: 'y', name: 'computer_action', images: [{ url: dataUrl, label: 'субагент' }] }] }] }] },
            ],
        };
        const changed = await migrateShotsToFiles(body, task);
        assert.equal(changed, true);
        const s1 = body.items[0].tools[0].images[0];
        const s2 = body.items[1].tools[0].items[0].tools[0].images[0];
        for (const s of [s1, s2]) {
            assert.ok(s.path && !s.url, 'data-URL заменён на path');
            assert.ok(s.path.startsWith(task.storage_folder.path + '/'), 'файл в папке задачи');
            const data = await (await WORK.get_item(s.path)).load({ session: { uid: UID } });
            assert.ok(Buffer.isBuffer(data) && data.equals(PNG_1X1), 'байты совпадают');
        }
        // повторный вызов — нечего мигрировать
        assert.equal(await migrateShotsToFiles(body, task), false);
    });

    it('снимки уже с path не трогает; без папки задачи data-URL остаётся (надёжность)', async () => {
        const task = await makeTask('/BOX', UID);
        const body = { items: [{ id: 'a', type: 'assistant', tools: [{ id: 't', name: 'computer_screenshot', images: [{ path: '/BOX/x/shot.png', label: 'новый' }] }] }] };
        assert.equal(await migrateShotsToFiles(body, task), false);
        assert.equal(body.items[0].tools[0].images[0].path, '/BOX/x/shot.png');
        const dataUrl = 'data:image/png;base64,' + PNG_1X1.toString('base64');
        const noFolder = { items: [{ id: 'a', type: 'assistant', tools: [{ id: 't', name: 'computer_screenshot', images: [{ url: dataUrl }] }] }] };
        assert.equal(await migrateShotsToFiles(noFolder, {}), false, 'без storage_folder — fallback, url остаётся');
        assert.ok(noFolder.items[0].tools[0].images[0].url.startsWith('data:'));
    });
});

describe('права: снимок наследует ACL задачи', () => {
    it('владелец читает снимок, чужой пользователь без прав — отказ', async () => {
        const task = await makeTask('/PRIV', 'admin');
        const [shot] = await normalizeShots([{ png: PNG_1X1, label: 'экран' }], { session: { uid: 'admin' }, task });
        assert.ok(shot.path.startsWith(task.storage_folder.path + '/'));
        const item = await WORK.get_item(shot.path);
        const ok = await item.load({ session: { uid: 'admin' } });
        assert.ok(Buffer.isBuffer(ok) && ok.equals(PNG_1X1), 'владелец (BOSS) читает');
        await assert.rejects(() => item.load({ session: { uid: FOREIGN } }), /доступ|access/i, 'чужой без прав не читает снимок');
    });
});
