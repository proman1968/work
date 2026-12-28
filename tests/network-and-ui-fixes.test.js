import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

describe('Сеть (каталог work.odant.org), $user Система, openView и стабильность иконок', () => {
    it('заглушки NODES/work.odant.org и NODES/teewtew удалены', () => {
        const root = path.resolve(import.meta.dirname, '..');
        assert.equal(fs.existsSync(path.join(root, 'NODES', 'work.odant.org')), false);
        assert.equal(fs.existsSync(path.join(root, 'NODES', 'teewtew')), false);
    });

    it('USERS info() отдаёт usersContainer: true, чтобы tree.js не рисовал галку на /USERS', async () => {
        const { $server } = await import('../sources/server/server.js');
        const prevWork = globalThis.WORK;
        const prevCwd = process.cwd();
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-users-info-'));
        const root = path.resolve(import.meta.dirname, '..');
        const copy = (rel) => {
            const dst = path.join(tmp, rel);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(path.join(root, rel), dst);
        };
        process.chdir(tmp);
        try {
            for (const rel of [
                '$server/class.js',
                '$server/$folder/class.js',
                '$server/$folder/$class/class.js',
                '$server/$folder/$class/$structure/class.js',
                '$server/$folder/$class/$structure/$user/class.js',
                'USERS/$user/class.js',
            ]) copy(rel);
            globalThis.WORK = new $server();
            const res = await globalThis.WORK.info({ deep: 1, tree: 'main' });
            const usersNode = (res.items || []).find(i => i.id === 'USERS');
            assert.equal(usersNode?.usersContainer, true);
        }
        finally {
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('oda-icon не обнуляет иконку при 0x0 bbox без fallback, explorer сбрасывает props кнопок, openView открывает текущий контекст', () => {
        const root = path.resolve(import.meta.dirname, '..');
        const iconSrc = fs.readFileSync(path.join(root, 'oda/components/icon/icon.js'), 'utf8');
        assert.match(iconSrc, /this\._index \+ 1 < this\._icons_list\.length/, 'oda-icon не сдвигает _index за пределы списка иконок');

        const expSrc = fs.readFileSync(path.join(root, '$server/$folder/lib/explorer/explorer.js'), 'utf8');
        assert.match(expSrc, /icon:\s*'icons:bug-report'[\s\S]*?errorInvert:\s*false[\s\S]*?style:\s*''/, 'кнопки левой панели сбрасывают старые поля');

        const formSrc = fs.readFileSync(path.join(root, '$server/$folder/handlers/pages/form/$handler/class.js'), 'utf8');
        assert.match(formSrc, /openView\(e\)[\s\S]*?this\.currentItem[\s\S]*?\/~\/handlers\/pages\/form/, 'openView открывает форму в текущем контексте');
        assert.ok(!/window\.open\(this\.view\.short/.test(formSrc), 'openView больше не открывает /~$server/... без контекста');

        const tokSrc = fs.readFileSync(path.join(root, '$server/$folder/lib/user-profile/user-tokens.js'), 'utf8');
        assert.ok(!tokSrc.includes('Список токенов…'), 'нет отдельной кнопки-раскрывашки списка токенов');
        assert.match(tokSrc, /loadTokens\(\)/, 'токены грузятся сразу при открытии');
    });

    it('$user -> Система: у владельца и BOSS видны суб-формы, у чужого не-BOSS — только Профиль; BOSS может менять settings другого пользователя', async () => {
        const { $server } = await import('../sources/server/server.js');
        const { execItemMethod } = await import('../sources/host/http-server.js');
        const prevWork = globalThis.WORK;
        const prevCwd = process.cwd();
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-usys-'));
        const root = path.resolve(import.meta.dirname, '..');
        const copyTree = (srcDir, dstDir) => {
            fs.mkdirSync(dstDir, { recursive: true });
            for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
                if (e.name === '#system' || e.name === '#secret')
                    continue;
                const s = path.join(srcDir, e.name);
                const d = path.join(dstDir, e.name);
                if (e.isDirectory()) copyTree(s, d);
                else fs.copyFileSync(s, d);
            }
        };
        process.chdir(tmp);
        try {
            copyTree(path.join(root, '$server'), path.join(tmp, '$server'));
            copyTree(path.join(root, 'USERS'), path.join(tmp, 'USERS'));
            fs.writeFileSync(path.join(tmp, '$server/class.js'), `export default { label: 'WORK', '#security': { BOSS: ['U_BOSS'] } }\n`, 'utf8');
            for (const [uid, label] of [['U_BOSS', 'Босс'], ['U_OTHER', 'Сотрудник']]) {
                fs.mkdirSync(path.join(tmp, 'USERS', uid, '$user'), { recursive: true });
                fs.writeFileSync(path.join(tmp, 'USERS', uid, '$user', 'class.js'), `export default { label: "${label}" }\n`, 'utf8');
            }
            // Назначаем U_OTHER исполнителем роли, чтобы он был сотрудником (не unassigned клиентом)
            fs.mkdirSync(path.join(tmp, 'PROJECTS', '$domain'), { recursive: true });
            fs.writeFileSync(path.join(tmp, 'PROJECTS', '$domain', 'class.js'), `export default { label: 'Проекты' }\n`, 'utf8');
            fs.mkdirSync(path.join(tmp, 'PROJECTS', 'P1', '$project'), { recursive: true });
            fs.writeFileSync(path.join(tmp, 'PROJECTS', 'P1', '$project', 'class.js'), `export default { label: 'Проект 1' }\n`, 'utf8');
            fs.mkdirSync(path.join(tmp, 'PROJECTS', 'P1', 'R1', '$role'), { recursive: true });
            fs.writeFileSync(path.join(tmp, 'PROJECTS', 'P1', 'R1', '$role', 'class.js'), `export default { label: 'Роль 1', '#security': { USERS: ['U_OTHER'] } }\n`, 'utf8');
            $server.sessions = Object.create(null);
            globalThis.WORK = new $server();
            await globalThis.WORK.init;

            const bossNode = await globalThis.WORK.get_item('/USERS/U_BOSS');
            const otherNode = await globalThis.WORK.get_item('/USERS/U_OTHER');

            // 1. Владелец-сотрудник на своей карточке видит profile, settings, agent, messengers
            const ownMenu = await otherNode.handlers({ path: '//form/system', role: 'BOSS', session: { uid: 'U_OTHER', $user: otherNode } });
            const ownIds = (ownMenu?.items || []).map(i => i.id);
            for (const want of ['profile', 'settings', 'agent', 'messengers']) {
                assert.ok(ownIds.includes(want), `владелец видит ${want}`);
            }

            // 2. Корневой BOSS на карточке сотрудника видит все разделы управления, кроме личных токенов
            const bossViewMenu = await otherNode.handlers({ path: '//form/system', role: 'BOSS', session: { uid: 'U_BOSS', $user: bossNode } });
            const bossViewIds = (bossViewMenu?.items || []).map(i => i.id);
            for (const want of ['profile', 'settings', 'agent', 'messengers']) {
                assert.ok(bossViewIds.includes(want), `BOSS видит ${want} сотрудника`);
            }
            assert.ok(!bossViewIds.includes('tokens'), 'чужие персональные токены скрыты даже от BOSS');

            // 3. Обычный пользователь не может менять чужие settings, а BOSS может
            const req = { method: 'POST', headers: { host: 'localhost:8001', origin: 'http://localhost:8001', 'x-work-csrf': 't' } };
            await assert.rejects(
                execItemMethod(globalThis.WORK, 'user_settings_save', {
                    session: { uid: 'U_OTHER', $user: otherNode, sockets: {}, csrf: 't' },
                    post: { uid: 'U_BOSS', chatSound: false },
                }, req),
                /Доступ запрещён/
            );
            const savedByBoss = await execItemMethod(globalThis.WORK, 'user_settings_save', {
                session: { uid: 'U_BOSS', $user: bossNode, sockets: {}, csrf: 't' },
                post: { uid: 'U_OTHER', chatSound: false, aiModel: '/MODELS/Local/Qwen3' },
            }, req);
            assert.equal(savedByBoss.chatSound, false);
            assert.equal(savedByBoss.aiModel, '/MODELS/Local/Qwen3');
        }
        finally {
            const { closeDataDb } = await import('../sources/data/db.js');
            await closeDataDb().catch(() => {});
            process.chdir(prevCwd);
            globalThis.WORK = prevWork;
            try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
        }
    });

    it('licensing: каталог /api/network/servers и публикация /api/network/publish (публичные vs приватные свои, запрет localhost)', async () => {
        const { createTestSupportHubApp } = await import('./helpers/support-hub-app.js');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'work-net-hub-'));
        const prevPubKey = process.env.WORK_LICENSE_PUBLIC_KEY;
        const hubApp = createTestSupportHubApp({
            dataDir: path.join(tmp, 'hub-data'),
            publicOrigin: 'http://127.0.0.1:0',
            autoRecover: false,
            enableNetworkRoutes: true,
            sendEmail: async () => ({ ok: true }),
        });
        const server = await hubApp.listen(0, '127.0.0.1');
        const port = server.address().port;
        const hubUrl = `http://127.0.0.1:${port}`;
        process.env.WORK_LICENSE_PUBLIC_KEY = hubApp.store.authorityKeys.publicKey;
        const store = hubApp.store;

        try {
            const uA = store.registerOrLoginUser({ email: 'alice@corp.ru', name: 'Alice', companyName: 'ООО Альфа', inn: '7701111111', ofertaAccepted: true, hubUrl });
            const uB = store.registerOrLoginUser({ email: 'bob@beta.ru', name: 'Bob', companyName: 'ООО Бета', inn: '7702222222', ofertaAccepted: true, hubUrl });

            const srvA = store.createUserServer(uA.sessionKey, { serverName: 'Альфа Главный', hubUrl }).server;
            const srvB = store.createUserServer(uB.sessionKey, { serverName: 'Бета Закрытый', hubUrl }).server;

            const fpA = 'AAAA-BBBB-CCCC-0001';
            // Привязка сервера Беты идёт с реального железа тест-машины (bindOwnerTokenAndSync
            // внутри берёт getHardwareIdentity), поэтому и предварительная привязка в кабинете
            // должна использовать то же железо, иначе продукт законно отвечает 403.
            const { getHardwareIdentity } = await import('../sources/modules/license/index.js');
            const hw = getHardwareIdentity();

            await store.syncByOwnerToken({
                token: srvA.hubToken,
                hwid: 'HWID-A',
                nodeFingerprint: fpA,
                nodePublicKey: crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
                serverId: 'SRVA00000000001',
                publicOrigin: 'https://alpha.work.example.com',
                discoverable: true,
            });
            await store.syncByOwnerToken({
                token: srvB.hubToken,
                hwid: hw.hwid,
                nodeFingerprint: hw.nodeFingerprint,
                nodePublicKey: hw.nodePublicKey,
                serverId: hw.serverId,
                publicOrigin: 'https://beta.work.example.com',
                discoverable: false,
            });

            // Попытка опубликовать localhost должна отклоняться
            assert.throws(() => store.updateServerNetwork({
                token: srvB.hubToken,
                hwid: hw.hwid,
                nodeFingerprint: hw.nodeFingerprint,
                publicOrigin: 'http://localhost:8001',
                discoverable: true,
            }), /PUBLIC_ORIGIN|localhost/);

            // Анонимный / чужой запрос видит только публичный сервер Альфа, без токенов и секретов
            const rPub = await fetch(`${hubUrl}/api/network/servers?q=770`).then(r => r.json());
            assert.equal(rPub.servers.length, 1);
            assert.equal(rPub.servers[0].serverName, 'Альфа Главный');
            assert.equal(rPub.servers[0].origin, 'https://alpha.work.example.com');
            assert.equal(rPub.servers[0].fingerprint, fpA);
            assert.equal(rPub.servers[0].hubToken, undefined);

            // Владелец Боб видит и публичную Альфу, и свой закрытый сервер Бета
            const rBob = await fetch(`${hubUrl}/api/network/servers`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${srvB.hubToken}` },
                body: JSON.stringify({ query: '' }),
            }).then(r => r.json());
            const names = rBob.servers.map(s => s.serverName);
            assert.ok(names.includes('Альфа Главный'));
            assert.ok(names.includes('Бета Закрытый'));
            assert.equal(rBob.servers.find(s => s.serverName === 'Бета Закрытый').own, true);

            // Проверка клиентского discoverNetworkServers / publishNetworkServer
            const { discoverNetworkServers, publishNetworkServer, bindOwnerTokenAndSync } = await import('../sources/modules/license/index.js');
            const sysDir = path.join(tmp, 'work-sys');
            fs.mkdirSync(sysDir, { recursive: true });
            await bindOwnerTokenAndSync({ token: srvB.hubToken, systemDir: sysDir, hubUrl });
            await publishNetworkServer({ discoverable: true, publicOrigin: 'https://beta.work.example.com', systemDir: sysDir, hubUrl });

            const foundAll = await discoverNetworkServers({ query: 'Бета', systemDir: sysDir, hubUrl });
            assert.equal(foundAll.servers.length, 1);
            assert.equal(foundAll.servers[0].discoverable, true);
        }
        finally {
            if (prevPubKey === undefined) delete process.env.WORK_LICENSE_PUBLIC_KEY;
            else process.env.WORK_LICENSE_PUBLIC_KEY = prevPubKey;
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('Q4/Q7/Q8: чекбокс вместо «Разрешить в задаче», фикс кнопок/иконок в agent/$handler и проверка venv без --verbose', () => {
        const root = path.resolve(import.meta.dirname, '..');
        const feedSrc = fs.readFileSync(path.join(root, '$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/feed.js'), 'utf-8');
        assert.ok(feedSrc.includes('always-chk'), 'в карточке разрешения должен быть чекбокс «Больше не спрашивать в этой задаче»');
        assert.ok(feedSrc.includes('Больше не спрашивать в этой задаче'));
        assert.ok(!feedSrc.includes('alwaysBtnLabel'), 'вторая кнопка «Разрешить в задаче» должна быть удалена');

        const agentTabSrc = fs.readFileSync(path.join(root, '$server/$folder/$class/$structure/handlers/pages/form/system/agent/rules/$handler/class.js'), 'utf-8');
        assert.ok(agentTabSrc.includes('icon="av:play-arrow"'), 'иконка запуска аудита должна быть av:play-arrow');
        assert.ok(agentTabSrc.includes('icon="social:notifications-active"'), 'иконка реакций должна быть social:notifications-active');
        assert.ok(!agentTabSrc.includes('icons:play-arrow'), 'несуществующей иконки icons:play-arrow быть не должно');
        assert.ok(agentTabSrc.includes(':label="auditRunning ? \'Проверяю…\' : \'Запустить аудит сейчас\'"'));

        const localEngineSrc = fs.readFileSync(path.join(root, 'sources/modules/trainer/local-engine.js'), 'utf-8');
        assert.ok(localEngineSrc.includes('isValidRuntimeVenv') && localEngineSrc.includes('pyvenv.cfg'));
        assert.ok(!localEngineSrc.includes("'--verbose'"), 'uv pip install не должен включать --verbose в ошибки UI');

        const agentIdxSrc = fs.readFileSync(path.join(root, 'sources/modules/agent/index.js'), 'utf-8');
        assert.ok(agentIdxSrc.includes('isCompactOrPythonLocal') && agentIdxSrc.includes('flash-next'));
    });
});
