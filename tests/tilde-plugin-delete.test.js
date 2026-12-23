/**
 * Регрессия «После удаления плагина "Офис" клиент больше не запускается»:
 *  - шаблонный слой активного плагина (`$plugin/$folder/...`) в `~` не должен отдавать
 *    виртуальные унаследованные копии базовых узлов (`explorer`): они перекрывали
 *    настоящий `/$server/.../$structure/handlers/pages/explorer`;
 *  - после удаления плагина (`folder.delete()`, внешнее удаление с диска) и изменения его
 *    состояния кэш `~` и слоёв обязан инвалидироваться: `explorer` продолжает открываться,
 *    а хендлеры удалённого плагина (`calendar`) исчезают без перезапуска сервера.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { invoke } from '../sources/server/access/gateway.js';
import { pickTildeSingle } from '../sources/host/http-server.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import { closeDataDb } from '../sources/data/db.js';

const ADMIN = 'SA000000000001';
let tmp, prev;
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } } });

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

const handler = (label, extra = '') => `export default { label: ${JSON.stringify(label)}, ${extra} };\n`;

function listOf(raw) {
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    return list.filter(Boolean);
}

before(async () => {
    prev = { cwd: process.cwd(), work: globalThis.WORK };
    delete process.env.WORK_DEV;
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-tilde-plugin-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: '${ADMIN}' } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        write(p + '/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true }');
    write('$server/$folder/$class/$structure/$project/class.js', 'export default { isProject: true, db: true }');
    write('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true }');
    write('$server/$folder/$class/$structure/$server/class.js', 'export default { label: "Сервер" }');
    write('$server/$folder/$class/$plugin/class.js', 'export default { label: "Плагин" }');
    write('$server/$folder/$class/$handler/class.js', 'export default { label: "Обработчик" }');
    write('$server/$folder/$class/$structure/handlers/pages/explorer/$handler/class.js',
        handler('Explorer', "component: 'x-explorer',"));
    write('$server/$folder/$class/$structure/handlers/pages/form/base-form/$handler/class.js',
        handler('Базовая форма'));

    write('PLUGINS/Office/$plugin/class.js', `export default { label: 'Office' }`);
    write('PLUGINS/Office/$plugin/$folder/$class/$structure/handlers/pages/form/calendar/$handler/class.js',
        handler('Календарь', "layout: 'sidebar',"));
    write('PLUGINS/Office/$plugin/$folder/$class/$structure/handlers/pages/form/email/$handler/class.js',
        handler('Почта', "layout: 'sidebar',"));

    process.chdir(tmp);
    globalThis.WORK = new $server();
    await globalThis.WORK.init;
});

after(async () => {
    await new Promise(r => setTimeout(r, 100));
    try { await closeDataDb(); } catch { /* ignore */ }
    try { closeIndexDb(); } catch { /* ignore */ }
    if (prev?.cwd)
        process.chdir(prev.cwd);
    globalThis.WORK = prev?.work;
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('~ и удаление активного плагина', () => {
    it('активный плагин не подменяет базовый explorer виртуальной копией, но даёт свои form-хендлеры', async () => {
        const handled = listOf(await globalThis.WORK.get_item('/~/handlers//explorer'));
        const picked = pickTildeSingle(handled);
        assert.ok(picked, 'explorer найден');
        assert.equal(picked.id, 'explorer');
        assert.ok(!String(picked.path).includes('/PLUGINS/Office/'), `explorer не должен резолвиться из плагина: ${picked.path}`);
        assert.match(String(picked.path), /\/\$server\/\$folder\/\$class\/\$structure\/handlers\/pages\/explorer$/);
        assert.ok(!handled.some(h => String(h?.path || '').includes('/PLUGINS/Office/')),
            'в ~ нет виртуальных копий explorer из шаблонного слоя плагина');

        const calendar = listOf(await globalThis.WORK.get_item('/~/handlers//calendar'));
        const calPicked = pickTildeSingle(calendar);
        assert.ok(calPicked, 'хендлер calendar активного Office найден');
        assert.equal(calPicked.id, 'calendar');
        assert.match(String(calPicked.path), /\/PLUGINS\/Office\//);

        // Wildcard-обход `~` тоже не поднимает виртуальный explorer из шаблонного слоя плагина
        const pages = listOf(await globalThis.WORK.get_item('/~/handlers/pages/*'));
        assert.ok(pages.some(p => p.id === 'explorer' && !String(p.path).includes('/PLUGINS/Office/')),
            'базовый explorer есть в wildcard-обходе ~');
        assert.ok(!pages.some(p => p.id === 'explorer' && String(p.path).includes('/PLUGINS/Office/')),
            'виртуальной копии explorer из плагина нет в wildcard-обходе ~');
    });

    it('set_enabled({ disabled: true }) убирает слой Office из ~, включение возвращает', async () => {
        const office = await globalThis.WORK.get_item('/PLUGINS/Office');
        await invoke(office, 'set_enabled', { disabled: true, ...as(ADMIN) });
        const calOff = listOf(await globalThis.WORK.get_item('/~/handlers//calendar'));
        assert.equal(calOff.length, 0, 'выключенный Office не даёт calendar в ~');
        const expOff = pickTildeSingle(listOf(await globalThis.WORK.get_item('/~/handlers//explorer')));
        assert.ok(expOff && !String(expOff.path).includes('/PLUGINS/Office/'),
            'explorer остаётся базовым после выключения Office');

        await invoke(office, 'set_enabled', { disabled: false, ...as(ADMIN) });
        const calOn = pickTildeSingle(listOf(await globalThis.WORK.get_item('/~/handlers//calendar')));
        assert.ok(calOn, 'после включения Office calendar снова доступен');
    });

    it('после folder.delete() Office explorer открывается, а хендлеры Office исчезают из ~', async () => {
        // Прогреваем реактивный кэш `~` и слоёв до удаления
        assert.ok(pickTildeSingle(listOf(await globalThis.WORK.get_item('/~/handlers//explorer'))));
        assert.ok(pickTildeSingle(listOf(await globalThis.WORK.get_item('/~/handlers//calendar'))));

        const office = await globalThis.WORK.get_item('/PLUGINS/Office');
        assert.ok(office, 'плагин Office есть до удаления');
        await office.delete(as(ADMIN));

        const afterHandled = listOf(await globalThis.WORK.get_item('/~/handlers//explorer'));
        const afterPicked = pickTildeSingle(afterHandled);
        assert.ok(afterPicked, 'explorer продолжает открываться после удаления Office');
        assert.match(String(afterPicked.path), /\/\$server\/\$folder\/\$class\/\$structure\/handlers\/pages\/explorer$/);
        assert.ok(!afterHandled.some(h => String(h?.path || '').includes('/PLUGINS/Office/')),
            'удалённый плагин не остаётся в ~');

        const calendarAfter = listOf(await globalThis.WORK.get_item('/~/handlers//calendar'));
        assert.equal(calendarAfter.length, 0, 'calendar удалённого Office больше не резолвится');
    });

    it('внешнее удаление Office с диска также сбрасывает кэш ~ (explorer жив, calendar исчезает)', async () => {
        // Возвращаем Office на диск и прогреваем слои заново
        write('PLUGINS/Office/$plugin/class.js', `export default { label: 'Office' }`);
        write('PLUGINS/Office/$plugin/$folder/$class/$structure/handlers/pages/form/calendar/$handler/class.js',
            handler('Календарь', "layout: 'sidebar',"));
        // Внешнее изменение каталога подхватывается по mtime/сигнатуре слоёв
        const calendarWarm = pickTildeSingle(listOf(await globalThis.WORK.get_item('/~/handlers//calendar')));
        assert.ok(calendarWarm, 'вернувшийся Office снова даёт calendar');
        assert.ok(pickTildeSingle(listOf(await globalThis.WORK.get_item('/~/handlers//explorer'))));

        fs.rmSync(path.join(tmp, 'PLUGINS/Office'), { recursive: true, force: true });

        const explorerAfter = pickTildeSingle(listOf(await globalThis.WORK.get_item('/~/handlers//explorer')));
        assert.ok(explorerAfter, 'explorer открывается после внешнего удаления Office');
        assert.match(String(explorerAfter.path), /\/\$server\/\$folder\/\$class\/\$structure\/handlers\/pages\/explorer$/);
        const calendarAfter = listOf(await globalThis.WORK.get_item('/~/handlers//calendar'));
        assert.equal(calendarAfter.length, 0, 'calendar исчезает из ~ после внешнего удаления Office');
    });
});
