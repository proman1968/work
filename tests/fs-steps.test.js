import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import '../sources/reactor.js';
import { $folder, $class, $user, $file } from '../sources/server/index.js';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';

describe('type_chain: канонический обход сверху и проверка конфликтов', () => {
    let prevWork, tmp0, prevCwd0;

    before(async () => {
        prevWork = globalThis.WORK;
        prevCwd0 = process.cwd();
        tmp0 = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-type-mock-'));
        process.chdir(tmp0);
        const typeFolder = { find_item: async () => null };
        globalThis.WORK = {
            real_dir: tmp0,
            $folder: {
                find_item: async () => null,
                children: [{ id: '$file', ...typeFolder }],
            },
        };
    });

    after(async () => {
        process.chdir(prevCwd0);
        globalThis.WORK = prevWork;
        try { await fsp.rm(tmp0, { recursive: true, force: true }); } catch { /* windows */ }
    });

    it('$folder: статический кэш пуст, инстанс отдаёт []', async () => {
        assert.ok($folder.type_chain && typeof $folder.type_chain === 'object');
        assert.equal(Object.keys($folder.type_chain).length, 0, 'кэш $folder пуст при импорте');
        const folder = new $folder({ id: 'plain' });
        assert.deepEqual(await folder.type_chain, [], 'базовая цепочка $folder — []');
    });

    it('$file: инстанс мемоизирует цепочку в статический кэш по расширению', async () => {
        const item = new $file({ id: 'X' });
        const type = item.type;
        assert.equal($file.type_chain[type], undefined, 'до обращения кэш пуст');
        const chain = item.type_chain;
        assert.ok(chain, 'геттер возвращает AsyncPromise');
        assert.equal($file.type_chain[type], chain, 'тот же объект положен в статический кэш');
        assert.equal(item.type_chain, chain, 'повторный доступ не пересоздаёт цепочку');
        assert.deepEqual(await chain, ['$file', type], 'fallback-цепочка для $file');
    });

    it('$class и $user: без объявления в дереве — прямой наследник $class', async () => {
        const clsItem = new $class({ id: 'X' });
        assert.deepEqual(await clsItem.type_chain, ['$class']);
        const userItem = new $user({ id: 'X' }, { path: '/USERS', dir: './USERS' });
        assert.deepEqual(await userItem.type_chain, ['$class', '$user']);
    });
});

describe('type_chain и правило цепочки типа 2.1 на реальном дереве', () => {
    let tmp, prev, prevWork;
    const write = (rel, text = 'export default {}') => {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text, 'utf-8');
    };

    before(async () => {
        prev = process.cwd();
        prevWork = globalThis.WORK;
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-type-chain-'));
        write('$server/class.js', `export default { '#security': { BOSS: ['ADM'] } }`);
        write('$server/$folder/class.js');
        write('$server/$folder/$class/class.js');
        write('$server/$folder/$class/$data/class.js', `export default { abstract: true, objects: true }`);
        write('$server/$folder/$class/$data/$catalog/class.js');
        write('$server/$folder/$class/$data/$catalog/$virtual/class.js');
        write('$server/$folder/$class/$structure/class.js');
        write('$server/$folder/$class/$structure/$organization/class.js', `export default { db: true }`);
        write('$server/$folder/$class/$module/class.js');
        write('USERS/ADM/$user/class.js', `export default { label: 'Админ' }`);

        // Первое объявление пользовательского типа $custom1 в предке Org1
        write('ORGANIZATIONS/$domain/class.js');
        write('ORGANIZATIONS/Org1/$organization/class.js');
        write('ORGANIZATIONS/Org1/$organization/$folder/$class/$data/$custom1/class.js');
        write('ORGANIZATIONS/Org1/Item/$custom1/class.js');

        // Объявление $custom2 в модуле-оригинале, продолженном через ancestor в Org2
        write('MODULES/$domain/class.js');
        write('MODULES/BaseMod/$module/class.js');
        write('MODULES/BaseMod/$module/$folder/$class/$structure/$custom2/class.js');
        write('ORGANIZATIONS/Org2/$organization/class.js');
        write('ORGANIZATIONS/Org2/ModCopy/$module/class.js', `export default { ancestor: '/MODULES/BaseMod' }`);
        write('ORGANIZATIONS/Org2/ModCopy/Node/$custom2/class.js');

        // Одноимённый $custom1 в другом месте дерева (Org2) — независимый прямой наследник $class
        write('ORGANIZATIONS/Org2/$organization/$folder/$class/$custom1/class.js');
        write('ORGANIZATIONS/Org2/Item/$custom1/class.js');

        process.chdir(tmp);
        globalThis.WORK = new $server();
    });

    after(async () => {
        await new Promise(r => setTimeout(r, 200));
        closeIndexDb();
        process.chdir(prev);
        globalThis.WORK = prevWork;
        try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
    });

    it('системные типы берут цепочку из $server/$folder/$class, включая $data', async () => {
        const org = await WORK.get_item('/ORGANIZATIONS/Org1');
        assert.deepEqual(await org.type_chain, ['$class', '$structure', '$organization']);
        assert.equal(await $class.isAbstractType(org, '$data'), true);
        assert.equal(await $class.isAbstractType(org, '$catalog'), false);
        assert.deepEqual(await $class.resolveTypeChain(org, '$virtual'), ['$class', '$data', '$catalog', '$virtual']);
        assert.deepEqual(await $class.resolveTypeChain(org, '$unknown'), ['$class', '$unknown']);
    });

    it('учитывает предков и ссылку ancestor, не путая разные поддеревья', async () => {
        const item1 = await WORK.get_item('/ORGANIZATIONS/Org1/Item');
        const item2 = await WORK.get_item('/ORGANIZATIONS/Org2/Item');
        const fromAnc = await WORK.get_item('/ORGANIZATIONS/Org2/ModCopy/Node');
        assert.deepEqual(await item1.type_chain, ['$class', '$data', '$custom1']);
        assert.deepEqual(await item2.type_chain, ['$class', '$custom1']);
        assert.deepEqual(await fromAnc.type_chain, ['$class', '$structure', '$custom2']);
    });

    it('запрещает создавать объявление типа на другом месте цепочки, но разрешает слой на том же месте', async () => {
        const sys = { session: { $user: globalThis.WORK } };
        const org1 = await WORK.get_item('/ORGANIZATIONS/Org1');
        const mf = org1.meta_folder;
        const fClass = await mf.get_item('$folder/$class');
        // Попытка объявить $catalog в $folder/$class/$catalog (вместо $data/$catalog) — ошибка
        await assert.rejects(
            () => fClass.ensure_folder({ id: '$catalog', ...sys }),
            /цепочка типа \$catalog.*противоречит объявлению выше/
        );
        // Слой на том же месте ($folder/$class/$data/$catalog) — разрешено
        const dataDir = await fClass.ensure_folder({ id: '$data', ...sys });
        const catLayer = await dataDir.ensure_folder({ id: '$catalog', ...sys });
        assert.ok(catLayer);
    });
});
