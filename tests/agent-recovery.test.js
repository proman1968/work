/**
 * Восстановление задач после рестарта: исполнитель резолвится не только по имени файла.
 * Задача, сохранённая без пользовательской сессии (имя `….system.task`), не должна вечно
 * предупреждать «пользователь не найден: system»: берём владельца из тела, затем BOSS точки,
 * а без исполнителя переводим в штатный needs_review (не оставляем «running»).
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
import * as REFS from '../sources/server/access/refs.js';
import { recoverTasks, findPendingTasks } from '../sources/modules/agent/recovery.js';
import * as session from '../sources/modules/agent/session.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const OWNER = 'U_REC_OWNER';
const BOSS = 'U_REC_BOSS';
const OFF = 'U_REC_OFF';

function write(root, rel, text) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text, 'utf8');
}

async function waitFor(fn, timeoutMs = 6000) {
    const start = Date.now();
    for (;;) {
        if (await fn())
            return;
        if (Date.now() - start > timeoutMs)
            throw new Error('waitFor: условие не выполнено за ' + timeoutMs + ' мс');
        await new Promise(r => setTimeout(r, 40));
    }
}

describe('Восстановление .task без пользователя в имени файла (system)', () => {
    let tmp, prevCwd, prevWork, prevTest;
    const day = '2026-10-01';
    const relOwner = `PROJECTS/OrgRec/$project/task/${day}/1790800000001.system.task`;
    const relBoss = `PROJECTS/OrgBoss/$project/task/${day}/1790800000002.system.task`;
    const relOrphan = `BOXREC/$class/task/${day}/1790800000003.system.task`;
    const relWaitOrphan = `BOXREC/$class/task/${day}/1790800000005.system.task`;
    const relDisabled = `BOXREC/$class/task/${day}/1790800000006.system.task`;

    before(async () => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-recovery-'));
        write(tmp, '$server/class.js', `export default { label: 'WORK-REC' }`);
        write(tmp, '$server/$folder/class.js', `export default {}`);
        write(tmp, '$server/$folder/$file/class.js', `export default {}`);
        write(tmp, '$server/$folder/$file/$task/class.js', fs.readFileSync(path.join(ROOT, '$server/$folder/$file/$task/class.js'), 'utf8'));
        write(tmp, '$server/$folder/$class/$domain/class.js', `export default { label: 'Домен' }`);
        write(tmp, '$server/$folder/$class/$structure/class.js', `export default {}`);
        write(tmp, '$server/$folder/$class/$structure/$project/class.js', `export default { label: 'База' }`);
        write(tmp, '$server/$folder/$class/$structure/$user/class.js', `export default { isSystem: true }`);
        write(tmp, 'USERS/$user/class.js', `export default { label: 'Люди', usersContainer: true, allowTypes: '$user' }`);
        write(tmp, `USERS/${OWNER}/$user/class.js`, `export default { label: 'Владелец' }`);
        write(tmp, `USERS/${BOSS}/$user/class.js`, `export default { label: 'Руководитель' }`);
        write(tmp, `USERS/${OFF}/$user/class.js`, `export default { label: 'Отключённый', disabled: true }`);
        write(tmp, 'PROJECTS/$domain/class.js', `export default { label: 'Организации', archiveType: '$project' }`);
        // В OrgRec нет BOSS — исполнитель может найтись только по владельцу из тела задачи.
        write(tmp, 'PROJECTS/OrgRec/$project/class.js', `export default {
            label: 'Орг Владелец',
            '#security': { ROLES: [{ id: 'staff', label: 'Сотрудники', USERS: ['${OWNER}'] }] }
        }`);
        // В OrgBoss нет владельца в теле — исполнитель только BOSS точки.
        write(tmp, 'PROJECTS/OrgBoss/$project/class.js', `export default {
            label: 'Орг Руководитель', '#security': { BOSS: ['${BOSS}'] }
        }`);
        write(tmp, 'BOXREC/$class/class.js', `export default { label: 'Без руководителя' }`);

        // 1) waiting: владелец в теле (OWNER), в имени — system. Должна остаться waiting, без ошибки.
        write(tmp, relOwner, JSON.stringify({ version: 2, status: 'waiting', owner: OWNER,
            waiting: { kind: 'question', call: 'q1', item: 'a1' },
            items: [{ id: 'a1', type: 'assistant', tools: [{ id: 'q1', name: 'ask_user', status: 'waiting', args: { question: 'Какой город?' } }] }] }));
        // 2) running с неопределённым действием, владельца в теле нет → исполнитель BOSS точки → needs_review.
        write(tmp, relBoss, JSON.stringify({ version: 2, status: 'running', items: [
            { id: 'a2', type: 'assistant', content: '', tools: [{ id: 's1', name: 'send', status: 'running', args: { message: 'письмо' } }] }] }));
        // 3) running без владельца и без руководителя точки → needs_review, больше не «pending».
        write(tmp, relOrphan, JSON.stringify({ version: 2, status: 'running', items: [] }));
        // 4) waiting-сирота без владельца и без руководителя → needs_review, ожидание снято.
        write(tmp, relWaitOrphan, JSON.stringify({ version: 2, status: 'waiting',
            waiting: { kind: 'question', call: 'q9', item: 'a9' },
            items: [{ id: 'a9', type: 'assistant', tools: [{ id: 'q9', name: 'ask_user', status: 'waiting', args: { question: '?' } }] }] }));
        // 5) владелец в теле отключён (disabled), руководителя нет → исполнитель не найден → needs_review.
        write(tmp, relDisabled, JSON.stringify({ version: 2, status: 'running', owner: OFF, items: [] }));

        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        prevTest = process.env.WORK_TEST;
        process.env.WORK_TEST = '1';
        process.chdir(tmp);
        globalThis.WORK = new $server();
        await globalThis.WORK.init;
        // Владелец видит свою задачу через ссылку в ленте — как при штатном создании задачи.
        await REFS.addRow(OWNER, { time: Date.now(), includes: ['/' + relOwner] }, 'task-owner-test');
    });

    after(async () => {
        globalThis.WORK = prevWork;
        process.chdir(prevCwd);
        if (prevTest == null) delete process.env.WORK_TEST; else process.env.WORK_TEST = prevTest;
        closeIndexDb();
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* занято на Windows */ }
    });

    it('сканирование достаёт владельца из тела задачи', async () => {
        const pending = await findPendingTasks(tmp);
        const ownerJob = pending.find(t => t.path === '/' + relOwner);
        assert.ok(ownerJob, 'задача найдена');
        assert.equal(ownerJob.uid, 'system');
        assert.equal(ownerJob.owner, OWNER);
    });

    it('восстановление: владелец из тела и BOSS точки; без исполнителя — needs_review, не вечный running', async () => {
        const readBody = async rel => JSON.parse(fs.readFileSync(path.join(tmp, rel), 'utf8'));
        const warnings = [];
        const origWarn = console.warn;
        console.warn = (...a) => { warnings.push(a.map(String).join(' ')); };
        try {
            await recoverTasks({ root: tmp });
            // 2), 3), 4), 5) асинхронно переходят в needs_review
            await waitFor(async () => (await readBody(relBoss)).status === 'needs_review');
            await waitFor(async () => (await readBody(relOrphan)).status === 'needs_review');
            await waitFor(async () => (await readBody(relWaitOrphan)).status === 'needs_review');
            await waitFor(async () => (await readBody(relDisabled)).status === 'needs_review');
            // дать доработать асинхронному восстановлению waiting-задачи
            await new Promise(r => setTimeout(r, 150));
        }
        finally { console.warn = origWarn; }
        // Никакого «пользователь не найден: system» больше нет
        assert.ok(!warnings.some(w => /пользователь не найден/.test(w)), 'нет предупреждения о ненайденном пользователе: ' + JSON.stringify(warnings));
        // 1) waiting с валидным вызовом сохранена (исполнитель — владелец из тела)
        const ownerBody = await readBody(relOwner);
        assert.equal(ownerBody.status, 'waiting');
        assert.equal(ownerBody.waiting.call, 'q1');
        assert.ok(!warnings.some(w => w.includes(relOwner)), 'владелец из тела восстановлен без ошибок: ' + JSON.stringify(warnings));
        // 2) неопределённое действие помечено interrupted (BOSS смог прочитать задачу)
        const bossBody = await readBody(relBoss);
        assert.equal(bossBody.items[0].tools[0].status, 'interrupted');
        assert.ok(!warnings.some(w => w.includes(relBoss)), 'BOSS точки восстановил задачу без ошибок');
        // 4) waiting-сирота: ожидание снято, задача не зависла в waiting
        const waitBody = await readBody(relWaitOrphan);
        assert.equal(waitBody.status, 'needs_review');
        assert.equal(waitBody.waiting, undefined, 'ожидание снято у сироты');
        // 5) отключённый владелец не стал исполнителем — задача не возобновлена от его имени
        const offBody = await readBody(relDisabled);
        assert.equal(offBody.status, 'needs_review', 'отключённый владелец не возобновляет задачу');
        // повторное сканирование больше не видит эти задачи как pending
        const pending = await findPendingTasks(tmp);
        for (const rel of [relOrphan, relBoss, relWaitOrphan, relDisabled])
            assert.ok(!pending.some(t => t.path === '/' + rel), 'needs_review не pending: ' + rel);
    });

    it('markTaskNeedsReview не трогает уже завершённые задачи', async () => {
        const rel = `BOXREC/$class/task/${day}/1790800000004.system.task`;
        write(tmp, rel, JSON.stringify({ version: 2, status: 'done', items: [] }));
        const file = { dir: path.join(tmp, rel), path: '/' + rel, short: '/' + rel,
            load: ({ encoding }) => fsp.readFile(file.dir, encoding), reset() {} };
        const res = await session.markTaskNeedsReview(file, 'причина');
        assert.equal(res.status, 'skip');
        assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, rel), 'utf8')).status, 'done');
    });
});
