import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { closeIndexDb } from '../sources/host/index-db.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ADMIN = 'FA000000000001';
const USER1 = 'FU000000000001';
const USER2 = 'FU000000000002';

let tmp;
let prev;

function write(rel, content) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
}

function copyTree(srcRel, dstRel = srcRel) {
    const src = path.join(REPO_ROOT, srcRel);
    const dst = path.join(tmp, dstRel);
    fs.cpSync(src, dst, { recursive: true });
}

before(async () => {
    prev = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-user-pin-'));
    write('$server/class.js', `export default { label: 'WORK', '#security': { USER: '${ADMIN}' } }`);
    copyTree('$server/$folder/$class/$structure/$user');
    write('$server/$folder/class.js', 'export default {}');
    write('$server/$folder/$class/class.js', 'export default {}');
    write('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true }');
    write('USERS/$user/class.js', `export default { label: 'Пользователи', allowTypes: '$user', usersContainer: true }`);
    write(`USERS/${ADMIN}/$user/class.js`, `export default { label: 'Харитонов Юрий' }`);
    write(`USERS/${USER1}/$user/class.js`, `export default { label: 'Перепелкин Роман' }`);
    write(`USERS/${USER2}/$user/class.js`, `export default { label: 'Антонова Анна' }`);
    process.chdir(tmp);
    globalThis.WORK = new $server();
});

after(async () => {
    await new Promise(r => setTimeout(r, 250));
    closeIndexDb();
    process.chdir(prev);
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* windows */ }
});

describe('закрепление пользователей в настройках и меню $user', () => {
    it('writeOwnSettings / user_settings_get / user_settings_save сохраняют pinnedUsers без дублей и без себя', async () => {
        const session = { uid: ADMIN };
        const initSettings = await WORK.user_settings_get({ session });
        assert.deepEqual(initSettings.pinnedUsers, []);

        const saved = await WORK.user_settings_save({
            session,
            post: { pinnedUsers: [USER1, ADMIN, USER1, '  ' + USER2 + '  ', ''] },
        });
        assert.deepEqual(saved.pinnedUsers, [USER1, USER2]);

        const reloaded = await WORK.user_settings_get({ session });
        assert.deepEqual(reloaded.pinnedUsers, [USER1, USER2]);

        const cleared = await WORK.user_settings_save({ session, post: { pinnedUsers: [] } });
        assert.deepEqual(cleared.pinnedUsers, []);
    });

    it('хендлер pin: скрыт на /USERS и на себе, на других — динамические Закрепить/Открепить', async () => {
        const usersRoot = await WORK.get_item('/USERS');
        const selfUser = await WORK.get_item(`/USERS/${ADMIN}`);
        const otherUser = await WORK.get_item(`/USERS/${USER1}`);
        const session = { uid: ADMIN, $user: selfUser };

        // Сброс закреплений
        await WORK.user_settings_save({ session, post: { pinnedUsers: [] } });

        // На контейнере /USERS пункта pin нет
        const rootHandlers = await usersRoot.handlers({ path: '/methods', role: 'BOSS', session });
        const rootIds = (rootHandlers?.items || []).map(i => i.id);
        assert.equal(rootIds.includes('pin'), false, 'на /USERS нет Закрепить');

        // На себе (Моё) пункта pin нет
        const selfHandlers = await selfUser.handlers({ path: '/methods', role: 'USER', session });
        const selfIds = (selfHandlers?.items || []).map(i => i.id);
        assert.equal(selfIds.includes('pin'), false, 'на себе нет Закрепить');

        // На другом пользователе — есть Закрепить (carbon:pin, isMenu: true)
        const beforeHandlers = await otherUser.handlers({ path: '/methods', role: 'USER', session });
        const pinBefore = (beforeHandlers?.items || []).find(i => i.id === 'pin');
        assert.ok(pinBefore, 'на другом пользователе есть метод pin');
        assert.equal(pinBefore.isMenu, true);
        assert.equal(pinBefore.label, 'Закрепить');
        assert.equal(pinBefore.icon, 'carbon:pin');

        // Закрепляем USER1
        await WORK.user_settings_save({ session, post: { pinnedUsers: [USER1] } });
        const afterHandlers = await otherUser.handlers({ path: '/methods', role: 'USER', session });
        const pinAfter = (afterHandlers?.items || []).find(i => i.id === 'pin');
        assert.ok(pinAfter);
        assert.equal(pinAfter.label, 'Открепить');
        assert.equal(pinAfter.icon, 'carbon:pin-filled');
    });
});
