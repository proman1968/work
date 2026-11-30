/**
 * Наследование схемы по дереву операций: FIELDS уровней складываются (слияние по id),
 * to_inherit:false не уходит вниз, проводка листа пользуется унаследованными полями.
 * Distributive лежат файлами (как их пишет save), чтобы не зависеть от виртуальных слоёв.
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
import { closeDataDb } from '../sources/data/db.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'HA000000000001', USER1 = 'HU000000000001';
let tmp, prev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function copy(rel) {
    const srcRel = rel.replace(/^DATA\//, 'MODULES/Register/');
    write(rel, fs.readFileSync(path.join(ROOT, srcRel), 'utf-8'));
}

const SEC = (uid) => `ROLES: { STAFF: { label: 'Сотрудник' } }, '#security': { STAFF: ['${uid}'] }`;
const cls = (label, fields, extra = '') => `export default { label: '${label}', ${SEC(USER1)},
    METADATA: { FIELDS: [${fields}] }${extra} }`;
const dist = (fields) => `export default { METADATA: { FIELDS: [${fields}] } }`;
const NF = `{ id: 'name', required: true }, { id: 'time', type: 'timestamp' }`;

before(async () => {
    prev = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-inhops-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    for (const rel of [
        '$server/$folder/$class/$data/class.js',
        '$server/$folder/$class/$data/$operation/class.js',
        '$server/$folder/$class/$data/$operation/$folder/$class/$data/$operation/class.js',
        '$server/$folder/$class/$data/$register/class.js',
        '$server/$folder/$class/$data/$register/$folder/$class/$data/$register/$account/class.js',
        '$server/$folder/$class/$data/$register/$account/class.js',
    ])
        write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
    write('$server/$folder/$file/$data/class.js', `export default { isDataFile: true, METADATA: { FIELDS: [{ id: 'name' }] } }`);
    for (const [uid, label] of [[ADMIN, 'Админ'], [USER1, 'Бухгалтер']])
        write(`USERS/${uid}/$user/class.js`, `export default { label: '${label}' }`);
    copy('DATA/REGISTER/$register/class.js');
    copy('DATA/REGISTER/$register/$folder/$class/$data/$register/$account/class.js');
    copy('DATA/REGISTER/$register/$folder/$class/$data/$register/class.js');
    copy('DATA/OPERATIONS/$operation/class.js');
    copy('DATA/OPERATIONS/$operation/$folder/$class/$data/$operation/class.js');
    write('DATA/CATALOGS/$class/class.js', `export default { label: 'Справочники' }`);
    write('DATA/CATALOGS/K/$catalog/class.js', `export default { label: 'Контрагенты', ${SEC(USER1)},
        METADATA: { FIELDS: [{ id: 'name', required: true }] } }`);
    const admin = as(ADMIN);
    process.chdir(tmp);
    globalThis.WORK = new $server();
    const reg = await WORK.get_item('/DATA/REGISTER');
    await reg.create({ id: '51', type: '$account', post: `export default { label: 'Касса', ${SEC(USER1)} }`, ...admin });
    await reg.create({ id: '68', type: '$account', post: `export default { label: 'Налоги', ${SEC(USER1)} }`, ...admin });
    const ops = await WORK.get_item('/DATA/OPERATIONS');
    await ops.create({ id: 'PAY', type: '$operation',
        post: cls('Платежи', `${NF}, { id: 'sum', type: 'Number', required: true }`), ...admin });
    write('DATA/OPERATIONS/PAY/$operation/$folder/$class/$data/$operation/class.js',
        dist(`${NF}, { id: 'sum', type: 'Number', required: true }`));
    const pay = await WORK.get_item('/DATA/OPERATIONS/PAY');
    await pay.create({ id: 'CASH', type: '$operation',
        post: cls('Наличные', `{ id: 'internal', to_inherit: false }, { id: 'kassa', required: true }`), ...admin });
    write('DATA/OPERATIONS/PAY/CASH/$operation/$folder/$class/$data/$operation/class.js',
        dist(`{ id: 'kassa', required: true }`));
    const cash = await WORK.get_item('/DATA/OPERATIONS/PAY/CASH');
    await cash.create({ id: 'TAX', type: '$operation', post: `export default { label: 'Налог', ${SEC(USER1)},
        METADATA: { POSTINGS: [{ id: 'main', amount: 'sum',
            debit: { account: '/DATA/REGISTER/68' }, credit: { account: '/DATA/REGISTER/51' } }] } }`, ...admin });
});

after(async () => {
    await new Promise(r => setTimeout(r, 300));
    await closeDataDb();
    closeIndexDb();
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('дерево операций', () => {
    it('лист видит поля всех уровней, to_inherit:false — нет', async () => {
        const tax = await WORK.get_item('/DATA/OPERATIONS/PAY/CASH/TAX');
        const ids = (tax.METADATA?.FIELDS || []).map(f => f.id);
        assert.deepEqual(ids, ['comment', 'name', 'time', 'sum', 'kassa']);
    });

    it('проводка листа пользуется унаследованными полями', async () => {
        const tax = await WORK.get_item('/DATA/OPERATIONS/PAY/CASH/TAX');
        const o = await tax.db_create({ post: { name: 'Налог', sum: 200, kassa: '1' }, ...as(USER1) });
        await tax.db_register({ id: o.id, ...as(USER1) });
        const j = await (await WORK.get_item('/DATA/REGISTER/68')).db_journal(as(USER1));
        assert.deepEqual(j.items.map(e => [e.op_id, e.debit, e.credit, e.amount]),
            [[o.id, '/DATA/REGISTER/68', '/DATA/REGISTER/51', 200]]);
    });

    it('без обязательного поля предков объект не создаётся', async () => {
        const tax = await WORK.get_item('/DATA/OPERATIONS/PAY/CASH/TAX');
        await assert.rejects(tax.db_create({ post: { name: 'Без суммы', kassa: '1' }, ...as(USER1) }), /sum/);
    });

    it('save публикует схему уровня в его distributive', async () => {
        const ops = await WORK.get_item('/DATA/OPERATIONS');
        await ops.create({ id: 'MID', type: '$operation',
            post: cls('Середина', `{ id: 'mid', to_inherit: true }`), ...as(ADMIN) });
        const mid = await WORK.get_item('/DATA/OPERATIONS/MID');
        await mid.save({ post: cls('Середина', `{ id: 'mid', to_inherit: true }`).replace(/^export default /, ''), ...as(ADMIN) });
        const distPath = path.join(tmp, 'DATA/OPERATIONS/MID/$operation/$folder/$class/$data/$operation/class.js');
        assert.ok(fs.existsSync(distPath), 'distributive записан');
        const text = fs.readFileSync(distPath, 'utf-8');
        assert.ok(text.includes(`id: 'mid'`) || text.includes(`id: "mid"`), 'схема уровня опубликована');
    });

    it('канонический порядок слоёв ~: корень метапапки — только себе, $folder — вниз, ancestor/types без вычисления пути', async () => {
        for (const rel of [
            '$server/$folder/$class/$structure/class.js',
            '$server/$folder/$class/$structure/$organization/class.js',
            '$server/$folder/$class/$structure/$organization/$folder/$class/$data/$operation/class.js',
        ]) {
            write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
        }
        write('$server/$folder/$class/$data/$operation/class.js', `export default { sysTag: 'from_server', order: '1_server' }`);
        write('ORGANIZATIONS/$domain/class.js', `export default { label: 'Организации' }`);
        write('ORGANIZATIONS/OrgX/$organization/class.js', `export default { label: 'Орг X', ${SEC(USER1)} }`);
        write('ORGANIZATIONS/OrgX/$organization/$folder/$class/$data/$operation/class.js', `export default { orgTag: 'from_org', order: '2_org', mixOrder: '2_org' }`);
        write('MIXINS/Extra/$catalog/class.js', `export default { label: 'Примесь', mixTag: 'from_mixin', mixOrder: '3_mixin', ancOrder: '3_mixin' }`);
        write('CUSTOM/SrcOp/$operation/class.js', `export default { label: 'Оригинал', ancTag: 'from_anc', ancOrder: '4_anc', selfOrder: '4_anc' }`);
        write('CUSTOM/SrcOp/$operation/$folder/$class/$data/$operation/class.js', `export default { ancBranchTag: 'from_anc_branch' }`);
        write('ORGANIZATIONS/OrgX/MyPlace/OpCopy/$operation/class.js', `export default {
            label: 'Копия',
            ancestor: '/CUSTOM/SrcOp',
            types: ['/MIXINS/Extra'],
            selfOrder: '5_self',
            ${SEC(USER1)}
        }`);
        write('ORGANIZATIONS/OrgX/MyPlace/OpCopy/Child/$operation/class.js', `export default { label: 'Ребёнок копии', ${SEC(USER1)} }`);
        WORK.reset();

        const copyItem = await WORK.get_item('/ORGANIZATIONS/OrgX/MyPlace/OpCopy');
        await copyItem.init;
        assert.equal(copyItem.DATA.sysTag, 'from_server');
        assert.equal(copyItem.DATA.orgTag, 'from_org');
        assert.equal(copyItem.DATA.mixTag, 'from_mixin');
        assert.equal(copyItem.DATA.ancTag, 'from_anc');
        assert.equal(copyItem.DATA.ancBranchTag, 'from_anc_branch');
        assert.equal(copyItem.DATA.order, '2_org', 'организация перекрывает $server');
        assert.equal(copyItem.DATA.mixOrder, '3_mixin', 'примесь types перекрывает ветку $folder организации');
        assert.equal(copyItem.DATA.ancOrder, '4_anc', 'ancestor перекрывает примесь types');
        assert.equal(copyItem.DATA.selfOrder, '5_self', 'собственный слой перекрывает ancestor');

        // Корень метапапки не передаётся дочернему узлу по дереву (только ветка $folder)
        const childItem = await WORK.get_item('/ORGANIZATIONS/OrgX/MyPlace/OpCopy/Child');
        await childItem.init;
        assert.equal(childItem.DATA.sysTag, 'from_server');
        assert.equal(childItem.DATA.orgTag, 'from_org');
        assert.equal(childItem.DATA.ancBranchTag, 'from_anc_branch', 'ветка $folder ancestor родителя наследуется');
        assert.equal(childItem.DATA.selfOrder, undefined, 'корень метапапки родителя не уходит в ребёнка');
    });
});
