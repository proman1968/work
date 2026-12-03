/**
 * Этап 12.1: BASE — организация. Тип $project задаёт реквизиты в METADATA.STATIC
 * (схема одна на всех), значения — в class.js каждой организации (свои).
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

const ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'BA000000000001';
let tmp, prev;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function copy(rel) {
    write(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
}

const REQUISITES = [
    'label', 'full_name', 'inn', 'kpp', 'ogrn', 'okpo', 'okato',
    'address', 'actual_address', 'phone', 'email',
    'director_title', 'director', 'chief_accountant', 'bank_accounts',
];

before(async () => {
    prev = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-base-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: ['${ADMIN}'] } }`);
    for (const p of ['$server/$folder', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    copy('$server/$folder/$class/class.js');
    write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Админ' }`);
    write('BASE/$project/class.js', `export default { label: 'Рога', inn: '111' }`);
    write('BASE/filial/$project/class.js', `export default { label: 'Копыта', inn: '222' }`);
    copy('$server/$folder/$class/$structure/$project/class.js');
    process.chdir(tmp);
    globalThis.WORK = new $server();
});

after(async () => {
    await new Promise(r => setTimeout(r, 300));
    closeIndexDb();
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('организация', () => {
    it('тип задаёт схему реквизитов, корень и филиал её видят', async () => {
        for (const p of ['/BASE', '/BASE/filial']) {
            const cls = await WORK.get_item(p);
            assert.equal(cls.type, '$project');
            assert.deepEqual((cls.METADATA?.STATIC || []).map(f => f.id), REQUISITES);
        }
    });

    it('значения реквизитов — свои у каждой организации', async () => {
        const root = await WORK.get_item('/BASE');
        const filial = await WORK.get_item('/BASE/filial');
        assert.equal(root.DATA?.inn, '111');
        assert.equal(filial.DATA?.inn, '222');
        assert.equal(root.DATA?.label, 'Рога');
        const labelField = (root.METADATA?.STATIC || []).find(f => f.id === 'label');
        assert.equal(labelField?.required, true, 'поле label обязательное в METADATA.STATIC');
        const accField = (root.METADATA?.STATIC || []).find(f => f.id === 'bank_accounts');
        assert.equal(accField?.type, 'table', 'bank_accounts — таблица');
        assert.deepEqual(accField?.fields?.map(f => f.id), ['name', 'bank', 'bik', 'account', 'corr', 'is_default']);
    });

    it('buildBasePassportClassJs не дублирует METADATA.STATIC и создаёт таблицу bank_accounts', async () => {
        const { buildBasePassportClassJs } = await import('../sources/server/class/base-template.js');
        const code = buildBasePassportClassJs({ id: 'OrgTest', label: 'ООО Тест', preset: 'standard' });
        assert.ok(!code.includes('METADATA'), 'шаблон организации наследует METADATA.STATIC от $project');
        assert.ok(code.includes('bank_accounts') && code.includes('is_default'), 'в паспорте есть таблица счетов bank_accounts');
        assert.ok(code.includes('director_title'), 'в паспорте есть director_title');
    });
});
