import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let tmp, prevCwd;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}
function copy(rel) {
    write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
}

before(async () => {
    prevCwd = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-call-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['u_root'] } }`);
    write('$server/$folder/class.js', 'export default {}');
    write('$server/$folder/$file/class.js', 'export default {}');
    copy('$server/$folder/$class/class.js');
    copy('$server/$folder/$class/$structure/class.js');
    copy('$server/$folder/$class/$structure/$project/class.js');
    copy('$server/$folder/$class/$structure/$role/class.js');
    copy('$server/$folder/$class/$structure/$user/class.js');
    copy('$server/$folder/$file/$call/class.js');
    copy('$server/$folder/$file/$call/triggers/on_save/$trigger/class.js');
    for (const u of ['u_root', 'u_boss', 'u_role', 'u_child', 'u_self', 'u_other'])
        write(`USERS/${u}/$user/class.js`, `export default { label: '${u}' }`);
    write('PROJ/$project/class.js', `export default { label: 'Проект', '#security': { USER: ['u_boss'] } }`);
    write('PROJ/R1/$role/class.js', `export default { label: 'Роль 1', '#security': { USER: ['u_role'] } }`);
    write('PROJ/R1/R2/$role/class.js', `export default { label: 'Роль 2', '#security': { USER: ['u_child'] } }`);
    write('PROJ/R1/R4/$role/class.js', `export default { label: 'Роль 4 (наследует USER выше)' }`);
    write('PROJ/R3/$role/class.js', `export default { label: 'Роль 3 (USER = $structure)', '#security': { USER: ['/PROJ2'] } }`);
    write('PROJ2/$project/class.js', `export default { label: 'Проект 2', '#security': { USER: ['u_other'] } }`);
    process.chdir(tmp);
    globalThis.WORK = new $server();
});

after(async () => {
    await new Promise(r => setTimeout(r, 200));
    closeIndexDb();
    process.chdir(prevCwd);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

const ids = async (item, uid, role) => (await item.call_candidates({ session: { uid }, role })).map(u => u.id).sort();

describe('звонки: получатели точки, сигналинг и потоковая запись', () => {
    it('call_candidates: все назначенные от точки и ниже + ближайший вышестоящий руководитель, без себя', async () => {
        const proj = await WORK.get_item('/PROJ');
        const role1 = await WORK.get_item('/PROJ/R1');
        const role2 = await WORK.get_item('/PROJ/R1/R2');
        assert.ok(proj && role1 && role2, 'точки проекта и ролей найдены');
        assert.deepEqual(await ids(proj, 'u_self'), ['u_boss', 'u_child', 'u_other', 'u_role', 'u_root'], 'проект: все назначенные вниз (в т. ч. через $structure) + корневой руководитель');
        assert.deepEqual(await ids(role1, 'u_role'), ['u_boss', 'u_child'], 'роль: подчинённая роль + вышестоящий USER проекта (себя нет)');
        assert.deepEqual(await ids(role2, 'u_child'), ['u_role'], 'вложенная роль: назначенные вниз (себя нет) + ближайший вышестоящий руководитель');
        const role3 = await WORK.get_item('/PROJ/R3');
        const role4 = await WORK.get_item('/PROJ/R1/R4');
        assert.ok(role3 && role4, 'роли со ссылкой на $structure и наследованием найдены');
        assert.deepEqual(await ids(role3, 'u_self'), ['u_boss', 'u_other'], '$role с USER = $structure: эффективный владелец структуры + ближайший руководитель');
        assert.deepEqual(await ids(role4, 'u_self'), ['u_role'], '$role без своего USER наследует вышестоящую роль');
    });

    it('call_signal: сигнал звонка пишется от имени инициатора, тип и JSON проверяются', async () => {
        const proj = await WORK.get_item('/PROJ');
        const session = { uid: 'u_role' };
        const res = await proj.call_signal({
            session,
            post: JSON.stringify({ type: 'offer', context: '/PROJ', user: 'u_boss', receivers: ['u_boss'], offer: { type: 'offer', sdp: 'v=0' } }),
        });
        assert.equal(res?.ok, true, 'сигнал принят');
        const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'PROJ', 'phone.call'), 'utf-8'));
        assert.equal(saved.type, 'offer');
        assert.equal(saved.user, 'u_role', 'автор сигнала подменяется на вошедшего субъекта');
        assert.deepEqual(saved.receivers, ['u_boss']);
        await assert.rejects(() => proj.call_signal({ session, post: 'not-json' }), /некорректный JSON/);
        await assert.rejects(() => proj.call_signal({ session, post: JSON.stringify({ type: 'evil', receivers: ['u_boss'] }) }), /недопустимый тип/);
        await assert.rejects(() => proj.call_signal({ post: JSON.stringify({ type: 'offer' }) }), /Требуется вход/);
    });

    it('потоковая запись: чанки дописываются, close превращает поток в файл и рассылает ссылку получателям', async () => {
        const proj = await WORK.get_item('/PROJ');
        const session = { uid: 'u_role' };
        const filename = 'call_test_abc123.webm';
        await proj.call_stream_write({ session, filename, contentType: 'video/webm', post: Buffer.from('PART1-') });
        await proj.call_stream_write({ session, filename, post: Buffer.from('PART2') });
        await assert.rejects(() => proj.call_stream_write({ session: { uid: 'u_boss' }, filename, post: Buffer.from('x') }), /Доступ запрещён/, 'чужой не может писать в открытый поток');
        const log = await proj.call_stream_close({ session, filename, receivers: ['u_boss', 'u_role', 'u_self'], contentType: 'video/webm' });
        assert.ok(log, 'close вернул запись лога');
        assert.equal(fs.readFileSync(path.join(tmp, 'PROJ', filename), 'utf8'), 'PART1-PART2', 'чанки записаны подряд без перезаписи');
        const logJson = JSON.stringify(log);
        assert.ok(logJson.includes('u_boss') && logJson.includes('u_self'), 'получатели сохранены в логе');
        assert.ok(!JSON.stringify(log).match(/"receivers":\[[^\]]*"u_role"/), 'инициатор не дублируется в receivers');
        await assert.rejects(() => proj.call_stream_write({ session, filename: 'call_x.webm', post: Buffer.from('x') }), /недопустимое имя записи/);
        await assert.rejects(() => proj.call_stream_write({ session, filename: 'evil.webm', post: Buffer.from('x') }), /недопустимое имя записи/);
        await assert.rejects(() => proj.call_stream_close({ post: JSON.stringify({}) }), /Требуется вход/);
    });
});
