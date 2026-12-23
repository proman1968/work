import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { createLicenseServerApp } from '../license-server/src/index.js';
import { FRANCHISE_PROGRAM, PUBLIC_OFERTA } from '../license-server/src/catalog.js';
import { closeDataDb, dataDb } from '../sources/data/db.js';
import { closeIndexDb } from '../sources/host/index-db.js';
import {
    enqueueNodeDelivery,
    processNodeOutbox,
    mailboxEnqueue,
    mailboxPull,
} from '../sources/modules/nodes/outbox.js';
import {
    ingestDeskTicket,
    listDeskTickets,
    takeDeskTicket,
    replyDeskTicket,
    closeDeskTicket,
    getDeskDelta,
    deskRemoteSignal,
} from '../PLUGINS/licensing/$plugin/lib/desk.js';
import { saveDeskAiConfig } from '../PLUGINS/licensing/$plugin/lib/desk.js';
import {
    createSupportTicketFromWork,
    getSupportAnalytics,
    analyzeUserTicketsWithAi,
    exportSupportTickets,
} from '../sources/modules/support/index.js';
import { MEMBERS } from '../sources/server/access/gateway.js';
import { postSupportChatEvent, listMessages, supportThreadId } from '../sources/server/chat-threads.js';

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('Полная система поддержки: франшиза (10 вечных), Outbox/Relay (NAT), ИИ-разбор, чат и ЛК', () => {
    let tmpDir;
    let hubApp;
    let hubServer;
    let hubUrl;
    let prevHubEnv;

    before(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-sup-fed-'));
        hubApp = createLicenseServerApp({
            dataDir: path.join(tmpDir, 'hub-data'),
            publicOrigin: 'http://127.0.0.1:0',
            autoRecover: false,
        });
        hubServer = await hubApp.listen(0, '127.0.0.1');
        hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
        prevHubEnv = process.env.WORK_SUPPORT_HUB_URL;
        process.env.WORK_SUPPORT_HUB_URL = hubUrl;
    });

    after(async () => {
        if (prevHubEnv === undefined) delete process.env.WORK_SUPPORT_HUB_URL;
        else process.env.WORK_SUPPORT_HUB_URL = prevHubEnv;
        try { closeIndexDb?.(); } catch {}
        await closeDataDb().catch(() => {});
        if (hubServer)
            await new Promise(r => hubServer.close(r));
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    it('1. Каталог, оферта и активация франшизы автоматически выпускают 10 вечных лицензий на сервер поддержки и маршрутизируют клиентов', async () => {
        assert.equal(FRANCHISE_PROGRAM.includedSupportSeats, 10);
        const sec4 = PUBLIC_OFERTA.sections.find(s => s.number === '4');
        assert.ok(sec4.text.includes('10 рабочих мест') && sec4.text.includes('сервера поддержки'));

        const partnerUser = hubApp.store.registerOrLoginUser({
            email: 'partner@region.ru',
            name: 'Иван Франчайзи',
            companyName: 'ООО Регион-Сервис',
            inn: '6670001234',
            ofertaAccepted: true,
        });
        const resv = hubApp.store.reserveFranchiseSlot({
            regionCode: 'RU-SVE',
            ownerAccountId: partnerUser.userId,
            email: partnerUser.email,
            companyName: 'ООО Регион-Сервис',
            inn: '6670001234',
        });
        const done = hubApp.store.completePaidOrder(resv.order.orderId, { paymentId: 'yk_fr_test' });
        assert.ok(done.partner?.partnerId);
        assert.ok(done.partner?.supportLicenseId, 'выпущена лицензия сервера поддержки франчайзера');

        const supLic = hubApp.store.getLicenseSummary(done.partner.supportLicenseId);
        assert.equal(supLic.totalSeats, 10, 'на сервере поддержки франчайзера ровно 10 вечных мест');
        assert.equal(supLic.baseActivated, true);

        // При привязке publicOrigin к этой лицензии автоматически обновляется supportNode партнёра
        const partnerNodePub = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        hubApp.store.updateServerNetwork({
            token: supLic.hubToken,
            licenseId: supLic.licenseId,
            serverId: 'ABCDEF123456789',
            nodePublicKey: partnerNodePub,
            nodeFingerprint: 'ABCD-1234-EF56-7890',
            publicOrigin: 'https://support.region.ru',
        });

        // Клиент этого партнёра получает именно узел поддержки франчайзера
        const clientLic = hubApp.store.issueOrUpdateLicense({
            serverName: 'Клиент Урала',
            partnerId: done.partner.partnerId,
            customer: { name: 'ООО Завод', email: 'it@zavod.ru' },
        });
        const resolved = hubApp.store.resolveSupportNodeForClient({ licenseId: clientLic.licenseId });
        assert.equal(resolved.isFranchiser, true);
        assert.equal(resolved.supportNode.origin, 'https://support.region.ru');
        assert.equal(resolved.supportNode.serverId, 'ABCDEF123456789');

        // /api/cabinet/tickets сопоставляет обращения по userEmail
        hubApp.store.createWorkSupportTicket({
            licenseId: clientLic.licenseId,
            userId: 'u_zavod',
            userName: 'Сотрудник',
            userEmail: 'partner@region.ru',
            text: 'Тестовый тикет в ЛК',
        });
        const cabRes = await fetch(`${hubUrl}/api/cabinet/tickets?sessionKey=${encodeURIComponent(partnerUser.sessionKey)}`).then(r => r.json());
        assert.equal(cabRes.ok, true);
        assert.ok(cabRes.tickets.some(t => t.messages?.[0]?.text === 'Тестовый тикет в ЛК'));
    });

    it('2. Очередь отложенной доставки (Outbox) и NAT Relay Mailbox работают без белого IP получателя', async () => {
        const nodeDir = path.join(tmpDir, 'nat-node');
        fs.mkdirSync(path.join(nodeDir, '#system'), { recursive: true });

        await enqueueNodeDelivery({
            targetId: '111122223333444',
            targetOrigin: '', // получатель за NAT без белого IP!
            targetPath: '/',
            method: 'node_chat_deliver',
            body: { toUid: 'U2', text: 'Привет через NAT' },
            actor: 'U1',
            rootDir: nodeDir,
        });

        const relayCalls = [];
        const res = await processNodeOutbox({
            rootDir: nodeDir,
            resolveRelayImpl: async () => ({ host_id: '999988887777666', origin: 'https://support.odant.org' }),
            fetchNodeImpl: async (node, req) => {
                relayCalls.push({ node, req });
                return mailboxEnqueue({
                    toNode: req.post.toNode,
                    fromNode: req.post.fromNode,
                    kind: req.post.kind,
                    payload: req.post.payload,
                    signature: req.post.signature,
                    rootDir: nodeDir,
                });
            },
        });
        assert.equal(res.delivered, 1);
        assert.equal(relayCalls[0].req.method, 'node_relay_enqueue');

        // Получатель за NAT забирает конверты и подтверждает получение
        const pulled = await mailboxPull({ forNode: '111122223333444', rootDir: nodeDir });
        assert.equal(pulled.length, 1);
        assert.equal(pulled[0].kind, 'rpc_envelope');
        const pulledAck = await mailboxPull({ forNode: '111122223333444', ackIds: [pulled[0].id], rootDir: nodeDir });
        assert.equal(pulledAck.length, 0);
    });

    it('3. Модуль поддержки (desk.js): приём с кадрами, фоновый ИИ-разбор (эвристика/LLM), статусы, дельта и Remote Desktop', async () => {
        for (const m of ['node_relay_enqueue', 'node_relay_pull', 'support_analytics', 'support_ai_analyze', 'support_export']) {
            assert.ok(MEMBERS[m], `${m} зарегистрирован в gateway.js`);
        }
        const workSupportMod = (await import('../PLUGINS/licensing/$plugin/class.js')).default;
        for (const m of ['support_desk_ingest', 'support_desk_list', 'support_desk_take', 'support_desk_reply', 'support_desk_close', 'support_desk_delta', 'support_desk_remote']) {
            assert.ok(workSupportMod.ACCESS?.[m], `${m} объявлен в ACCESS плагина PLUGINS/licensing`);
            assert.equal(typeof workSupportMod[m], 'function', `${m} реализован в PLUGINS/licensing`);
            assert.equal(MEMBERS[m], undefined, `${m} не зашит в ядро gateway.js`);
        }

        const deskDir = path.join(tmpDir, 'support-desk-node');
        fs.mkdirSync(path.join(deskDir, '#system'), { recursive: true });
        const fakeDeskStorage = {
            dir: deskDir,
            constructor: { resolveUid: () => 'ENG1' },
        };

        saveDeskAiConfig(fakeDeskStorage, { enabled: true, autoReply: true });
        const ing = await ingestDeskTicket(fakeDeskStorage, {
            session: {
                principal: { kind: 'node', id: 'AAAABBBBCCCCDDD', actorId: 'U1', actorLabel: 'Олег' },
            },
        }, {
            clientNodeId: 'AAAABBBBCCCCDDD',
            userId: 'U1',
            userName: 'Олег',
            text: 'Не печатается акт сверки',
            techContext: {
                focusedPath: '/PROJECTS/Demo/Акты',
                recentErrors: [{ time: '2026-12-07', kind: 'error', message: 'TypeError: printForm undefined' }],
            },
            attachments: [{ name: 'shot.png', mime: 'image/png', dataBase64: `data:image/png;base64,${PNG_1X1_B64}` }],
            keyframes: [{ name: 'kf1.jpg', mime: 'image/png', dataBase64: `data:image/png;base64,${PNG_1X1_B64}`, atSec: 2 }],
            syncAi: true,
        });
        assert.equal(ing.ok, true);
        assert.equal(ing.ticket.status, 'open');
        assert.ok(ing.ticket.aiSummary?.category, 'сформирован ИИ-разбор');
        assert.ok(ing.ticket.messages.some(m => m.isAi), 'отправлен предварительный разбор ИИ');

        const taken = await takeDeskTicket(fakeDeskStorage, { session: { uid: 'ENG1' } }, { ticketId: ing.ticket.ticketId });
        assert.equal(taken.ticket.status, 'in_progress');

        const replied = await replyDeskTicket(fakeDeskStorage, { session: { uid: 'ENG1' } }, {
            ticketId: ing.ticket.ticketId,
            text: 'Исправили шаблон акта, обновите страницу.',
        });
        assert.equal(replied.ticket.status, 'answered');

        // Remote Desktop signaling
        await deskRemoteSignal(fakeDeskStorage, { session: { uid: 'ENG1' } }, { ticketId: ing.ticket.ticketId, action: 'request' });
        const clientStart = await deskRemoteSignal(fakeDeskStorage, { session: { principal: { kind: 'node', id: 'AAAABBBBCCCCDDD' } } }, {
            ticketId: ing.ticket.ticketId, action: 'start', mode: 'control',
        });
        assert.equal(clientStart.remote.state, 'active');
        assert.equal(clientStart.remote.mode, 'control');

        const delta = await getDeskDelta(fakeDeskStorage, { clientNodeId: 'AAAABBBBCCCCDDD', since: 0 });
        assert.equal(delta.tickets.length, 1);

        const closed = await closeDeskTicket(fakeDeskStorage, { session: { uid: 'ENG1' } }, { ticketId: ing.ticket.ticketId });
        assert.equal(closed.ticket.status, 'closed');

        const listed = await listDeskTickets(fakeDeskStorage, {});
        assert.equal(listed.stats.total, 1);
        assert.equal(listed.stats.byStatus.closed, 1);
    });

    it('4. Аналитика, экспорт и системный диалог «Служба поддержки ODANT-WORK» в чате пользователя', async () => {
        const workDir = path.join(tmpDir, 'client-work');
        fs.mkdirSync(path.join(workDir, '#system'), { recursive: true });
        const fakeClientStorage = {
            dir: workDir,
            label: 'ClientWORK',
            DATA: { label: 'ClientWORK' },
            constructor: { resolveUid: p => p?.session?.uid || null },
            async roles() { return ['USER']; },
        };

        const created = await createSupportTicketFromWork(fakeClientStorage, {
            session: { uid: 'U_CHAT' },
            post: {
                text: 'Проблема в журнале проводок',
                userName: 'Анна',
                attachments: [{ name: 'screen.png', mime: 'image/png', dataBase64: `data:image/png;base64,${PNG_1X1_B64}` }],
            },
        });
        assert.equal(created.ok, true);

        // Проверяем запись в SQLite support_tickets и в диалоге dm:$support|U_CHAT
        const db = await dataDb('', workDir);
        const row = db.prepare('SELECT * FROM support_tickets WHERE ticket_id = ?').get(created.ticket.ticketId);
        assert.ok(row);
        assert.equal(row.owner_uid, 'U_CHAT');

        const an = await getSupportAnalytics(fakeClientStorage, { session: { uid: 'U_CHAT' } });
        assert.equal(an.stats.total, 1);

        const ai = await analyzeUserTicketsWithAi(fakeClientStorage, { session: { uid: 'U_CHAT' } });
        assert.ok(ai.analysis.includes('Проанализировано обращений: 1'));

        const csv = await exportSupportTickets(fakeClientStorage, { session: { uid: 'U_CHAT' }, format: 'csv' });
        assert.ok(csv.content.includes(created.ticket.ticketId) && csv.content.includes('Принято'));

        // Проверяем доставку уведомления в системный чат dm:$support|U_CHAT
        await postSupportChatEvent('U_CHAT', {
            text: `Статус обращения ${created.ticket.ticketId}: В работе`,
            meta: { ticketId: created.ticket.ticketId, status: 'in_progress' },
        });
        const chatRes = await listMessages(
            { type: '$user', id: 'U_CHAT', constructor: { resolveUid: () => 'U_CHAT' } },
            { session: { uid: 'U_CHAT' }, threadId: supportThreadId('U_CHAT') }
        );
        assert.ok(chatRes.messages.some(m => m.content.includes('В работе')));
    });

    it('5. Каноническая поддержка: фильтр channel в logs.js, allowUse form/support, tickets и analytics, исключение из trainer/dataset.js', async () => {
        const { matchesFilter } = await import('../sources/server/logs.js');
        const { collectTaskExamples } = await import('../sources/modules/trainer/dataset.js');
        const supportContainer = (await import('../$server/$folder/$class/$structure/$user/handlers/pages/form/support/$handler/class.js')).default;
        const supportTickets = (await import('../$server/$folder/$class/$structure/$user/handlers/pages/form/support/tickets/$handler/class.js')).default;
        const supportAnalytics = (await import('../$server/$folder/$class/$structure/$user/handlers/pages/form/support/analytics/$handler/class.js')).default;

        assert.equal(matchesFilter({ content: 'Личное сообщение' }, { feedMode: 'dialog', channel: '' }), true);
        assert.equal(matchesFilter({ content: 'Тикет', channel: 'support' }, { feedMode: 'dialog', channel: '' }), false, 'обычный чат скрывает канальные задачи');
        assert.equal(matchesFilter({ content: 'Тикет', channel: 'support' }, { feedMode: 'dialog', channel: 'support' }), true, 'вид канала показывает свои задачи');
        assert.equal(matchesFilter({ content: 'Личное сообщение' }, { feedMode: 'dialog', channel: 'support' }), false, 'вид канала не показывает обычные задачи');

        for (const [name, view] of [['support', supportContainer], ['tickets', supportTickets], ['analytics', supportAnalytics]]) {
            assert.equal(await view.allowUse({ id: 'U1', DATA: {} }, { session: { uid: 'U1' } }), true, `владелец кабинета имеет доступ к ${name}`);
            assert.equal(await view.allowUse({ id: 'U2', DATA: {} }, { session: { uid: 'U1' } }), false, `на чужом $user ${name} запрещён для не-BOSS`);
            assert.equal(await view.allowUse({ id: 'U1', DATA: { usersContainer: true } }, { session: { uid: 'U1' } }), false, `на контейнере /USERS ${name} запрещён`);
        }
        const prevWork = globalThis.WORK;
        try {
            globalThis.WORK = { _isWorkBoss: async (p) => p?.session?.uid === 'BOSS' };
            assert.equal(await supportContainer.allowUse({ id: 'U1', DATA: {} }, { session: { uid: 'BOSS' } }), true, 'BOSS корня открывает контейнер «Поддержка» на чужом $user');
            assert.equal(await supportTickets.allowUse({ id: 'U1', DATA: {} }, { session: { uid: 'BOSS' } }), false, 'tickets остаётся только владельцу кабинета');
            assert.equal(await supportAnalytics.allowUse({ id: 'U1', DATA: {} }, { session: { uid: 'BOSS' } }), true, 'analytics доступна BOSS корня на чужом $user');
            assert.equal(await supportAnalytics.allowUse({ id: 'U1', DATA: {} }, { session: { uid: 'U2' } }), false, 'analytics скрыта от чужого не-BOSS');
        }
        finally {
            globalThis.WORK = prevWork;
        }

        const tmpTrainer = fs.mkdtempSync(path.join(os.tmpdir(), 'work-trainer-ch-'));
        try {
            const taskDir = path.join(tmpTrainer, 'USERS', 'U1', '$user', 'task', '2026-12-13');
            fs.mkdirSync(taskDir, { recursive: true });
            fs.writeFileSync(path.join(taskDir, '1.U1.task'), JSON.stringify({
                channel: 'support',
                messages: [{ role: 'user', content: 'Скриншот ошибки' }, { role: 'assistant', content: 'Принято' }],
            }), 'utf-8');
            fs.writeFileSync(path.join(taskDir, '2.U1.task'), JSON.stringify({
                messages: [{ role: 'user', content: 'Собери отчёт' }, { role: 'assistant', content: 'Готово' }],
            }), 'utf-8');
            const examples = collectTaskExamples(tmpTrainer);
            assert.equal(examples.length, 1, 'канальные .task поддержки не попадают в обучающую выборку');
            assert.ok(examples[0].id.endsWith('2.U1.task'));
        }
        finally {
            fs.rmSync(tmpTrainer, { recursive: true, force: true });
        }
    });
});
