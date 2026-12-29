/**
 * Dry-run предпросмотр outbound-действий и пакетное подтверждение однотипных обратимых карточек.
 * Покрывает: outboundPreview (адрес/метод/получатель/текст, маскировка секретов, только outbound),
 * isBatchableApproval/approvalBatchKey/taskApprovalSummary (только risk=write, не danger/outbound/
 * noAlways/hideArgs/call/защищённые пути; однотипность по инструменту+области), batchApproveTasks
 * (валидация пакета без побочных эффектов), getUserActiveTasks → approvals (batchable-сводка).
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { outboundPreview, describeUrl } from '../sources/modules/agent/approval-preview.js';
import {
    isBatchableApproval, approvalBatchKey, taskApprovalSummary, batchApproveTasks,
} from '../sources/modules/agent/approval-batch.js';
import { getUserActiveTasks } from '../sources/modules/agent/node-rules.js';
import { closeIndexDb } from '../sources/host/index-db.js';

describe('Dry-run outbound и пакетное подтверждение однотипных', () => {
    let tmp, prevCwd, prevWork;

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'approval-batch-'));
        process.chdir(tmp);
        globalThis.WORK = { dir: tmp, real_dir: tmp, DATA: { users: 'USERS' }, get_item: async () => null, roles: async () => ['BOSS'] };
    });

    after(async () => {
        try { closeIndexDb(); } catch { /* ignore */ }
        globalThis.WORK = prevWork;
        process.chdir(prevCwd);
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    describe('outboundPreview (dry-run)', () => {
        it('http_request: адрес без значений query, метод, имена заголовков, тело с маской секретов', () => {
            const p = outboundPreview({ name: 'http_request' }, {
                url: 'https://api.example.com/v1/send?token=SECRET&mail=me',
                method: 'POST',
                headers: { Authorization: 'Bearer SECRET-TOKEN', 'Content-Type': 'application/json' },
                body: { message: 'Привет', api_key: 'SUPER-SECRET-KEY' },
                purpose: 'Отправить сводку',
            }, { verdict: 'ask', risk: 'outbound' });
            assert.ok(p, 'предпросмотр построен');
            assert.equal(p.kind, 'outbound');
            const all = p.lines.map(l => l.label + ': ' + l.value).join('\n');
            assert.match(all, /api\.example\.com\/v1\/send/, 'URL без query');
            assert.ok(!all.includes('SECRET'), 'значения query и секретов не попадают в предпросмотр');
            assert.ok(all.includes('token') && all.includes('mail'), 'имена query-параметров показаны');
            assert.ok(all.includes('POST'), 'метод');
            assert.ok(all.includes('Привет'), 'текст сообщения');
            assert.ok(all.includes('Authorization'), 'имена заголовков');
            assert.match(p.warning, /подтверждается каждый раз/);
        });

        it('mail_send и send: получатель, тема, текст; call: метод и параметры', () => {
            const mail = outboundPreview({ name: 'mail_send' }, { to: 'a@b.c', subject: 'Отчёт', body: 'Текст письма', purpose: 'отправить' }, { verdict: 'ask', risk: 'outbound' });
            assert.ok(mail.lines.some(l => l.label === 'Кому' && l.value === 'a@b.c'));
            assert.ok(mail.lines.some(l => l.label === 'Тема' && l.value === 'Отчёт'));
            assert.ok(mail.lines.some(l => l.label === 'Текст письма' && l.value.includes('Текст письма')));

            const feed = outboundPreview({ name: 'send' }, { to: ['U1'], message: 'Поручение', kind: 'order' }, { verdict: 'ask', risk: 'outbound' });
            assert.ok(feed.lines.some(l => l.label === 'Получатели' && l.value.includes('U1')));

            const call = outboundPreview({ name: 'call' }, { path: '/PROJECTS/Org/sales', method: 'send_mail', args: { to: 'x@y.z' }, purpose: 'внешний вызов' }, { verdict: 'ask', risk: 'outbound' });
            assert.ok(call.lines.some(l => l.value.includes('/PROJECTS/Org/sales') && l.value.includes('SEND_MAIL')));
            assert.ok(call.lines.some(l => l.label === 'Что уйдёт' && l.value.includes('x@y.z')));
        });

        it('http_request/mail_send (risk=danger + outbound): предпросмотр строится по признаку outbound; секреты в тексте маскируются', () => {
            const p = outboundPreview({ name: 'http_request' }, {
                url: 'https://api.example.com/v1/send?token=SECRET&mail=me',
                method: 'POST',
                headers: { Authorization: 'Bearer SECRET-TOKEN', 'Content-Type': 'application/json' },
                body: { message: 'Привет', api_key: 'SUPER-SECRET-KEY', note: 'token=RAW-SECRET-123' },
                purpose: 'Отправить сводку',
            }, { verdict: 'ask', risk: 'danger', outbound: true }, { scrub: t => t.replace(/USER-VAULT-SECRET/g, '***') });
            assert.ok(p, 'предпросмотр построен для danger+outbound');
            const all = p.lines.map(l => l.label + ': ' + l.value).join('\n');
            assert.match(all, /api\.example\.com\/v1\/send/, 'URL без query');
            assert.ok(!all.includes('SECRET'), 'значения query и секретов не попадают в предпросмотр');
            assert.ok(!all.includes('RAW-SECRET'), 'token=... в тексте замаскирован');
            assert.ok(all.includes('token') && all.includes('mail'), 'имена query-параметров показаны');
            assert.ok(all.includes('POST'), 'метод');
            assert.ok(all.includes('Привет'), 'текст сообщения');
            assert.ok(all.includes('Authorization'), 'имена заголовков');
            assert.match(p.warning, /подтверждается каждый раз/);

            const mail = outboundPreview({ name: 'mail_send' }, { to: 'a@b.c', subject: 'Отчёт', body: 'Authorization: Bearer USER-VAULT-SECRET' }, { verdict: 'ask', risk: 'danger', outbound: true }, { scrub: t => t.replace(/USER-VAULT-SECRET/g, '***') });
            assert.ok(mail, 'предпросмотр письма строится при risk=danger + outbound');
            assert.ok(!mail.lines.map(l => l.value).join(' ').includes('USER-VAULT-SECRET'), 'scrub применяется к тексту');
        });

        it('не-outbound решение и пустые аргументы — предпросмотра нет', () => {
            assert.equal(outboundPreview({ name: 'write' }, { path: '/X/a.md', content: 'x' }, { verdict: 'ask', risk: 'write' }), null);
            assert.equal(outboundPreview({ name: 'web_fetch' }, null, { verdict: 'ask', risk: 'outbound' }), null);
            assert.equal(outboundPreview(null, {}), null);
            assert.equal(describeUrl('not a url').url, 'not a url');
        });
    });

    describe('классификация пакетного подтверждения', () => {
        const writeEntry = {
            id: 'c1', name: 'write', status: 'approval', risk: 'write', noAlways: false, hideArgs: false,
            outbound: false,
            args: { path: '/PROJECTS/Org/docs/a.md', content: 'x' }, approvalScope: 'write', approvalLabel: 'все вызовы «write»',
        };

        it('batchable только рядовые обратимые записи risk=write без noAlways/hideArgs/call/outbound и не в защищённых путях', () => {
            assert.equal(isBatchableApproval(writeEntry), true);
            assert.equal(isBatchableApproval({ ...writeEntry, risk: 'danger' }), false, 'danger не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, risk: 'outbound' }), false, 'outbound не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, outbound: true }), false, 'инструмент с объявленным outbound (send/schedule/agent_message) не батчится даже при risk=write');
            assert.equal(isBatchableApproval({ ...writeEntry, outbound: undefined }), false, 'legacy-запись без признака outbound консервативно не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, outbound: true }), false, 'outbound-флаг не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, risk: 'system' }), false, 'системное изменение не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, noAlways: true }), false, 'noAlways не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, hideArgs: true }), false, 'скрытые аргументы не батчатся');
            assert.equal(isBatchableApproval({ ...writeEntry, name: 'call' }), false, 'call не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, args: { path: '/sources/core.js' } }), false, 'защищённый путь не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, args: { target: '/$server/ai/x.md' } }), false, 'защищённая цель в другом поле не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, args: { parent: '/PLUGINS/X' } }), false, 'защищённая родительская папка не батчится');
            assert.equal(isBatchableApproval({ ...writeEntry, status: 'ok' }), false, 'уже исполненное не батчится');
            assert.equal(approvalBatchKey(writeEntry), 'write|write');
            assert.notEqual(approvalBatchKey(writeEntry), approvalBatchKey({ ...writeEntry, approvalScope: 'append' }), 'разные области — не однотипны');
        });

        it('taskApprovalSummary: waiting approval даёт сводку с batchable/batchKey, вопрос — null', () => {
            const body = {
                waiting: { kind: 'approval', call: 'c1', tool: 'write', risk: 'write', purpose: 'обновить отчёт', reason: 'запись' },
                items: [{ type: 'assistant', tools: [writeEntry] }],
            };
            const s = taskApprovalSummary(body);
            assert.equal(s.call, 'c1');
            assert.equal(s.tool, 'write');
            assert.equal(s.batchable, true);
            assert.equal(s.batchKey, 'write|write');
            assert.match(s.purpose, /обновить отчёт/);
            assert.equal(taskApprovalSummary({ waiting: { kind: 'question', call: 'q1' }, items: [] }), null);
            assert.equal(taskApprovalSummary({ items: [] }), null);

            const danger = taskApprovalSummary({
                waiting: { kind: 'approval', call: 'c2', tool: 'write', risk: 'danger' },
                items: [{ type: 'assistant', tools: [{ ...writeEntry, id: 'c2', risk: 'danger' }] }],
            });
            assert.equal(danger.batchable, false, 'опасное подтверждение не входит в пакет');
            assert.equal(danger.batchKey, '');

            const outboundWrite = taskApprovalSummary({
                waiting: { kind: 'approval', call: 'c3', tool: 'send', risk: 'write' },
                items: [{ type: 'assistant', tools: [{ ...writeEntry, id: 'c3', name: 'send', outbound: true, approvalScope: 'send' }] }],
            });
            assert.equal(outboundWrite.outbound, true, 'признак outbound сохранён в сводке');
            assert.equal(outboundWrite.batchable, false, 'outbound-инструмент (send) не батчится даже при risk=write');
        });

        it('batchApproveTasks: валидация пакета (минимум 2, только пользователь, без повторов)', async () => {
            await assert.rejects(() => batchApproveTasks({ items: [], session: { uid: 'U1' } }), /не менее двух/);
            await assert.rejects(() => batchApproveTasks({
                items: [{ path: '/X/task/1.U1.task', call: 'a' }, { path: '/X/task/1.U1.task', call: 'a' }],
                session: { uid: 'U1' },
            }), /повторяющиеся/);
            await assert.rejects(() => batchApproveTasks({
                items: [{ path: '/X/task/1.U1.task', call: 'a' }, { path: '/X/task/2.U1.task', call: 'b' }],
                session: { uid: '' },
            }), /только пользователь сервера/);
            await assert.rejects(() => batchApproveTasks({
                items: [{ path: '/X/task/1.U1.task', call: 'a' }, { path: '/X/task/2.U1.task', call: 'b' }],
                session: { uid: 'U1', principal: { kind: 'node', id: 'N1' } },
            }), /только пользователь сервера/);
        });

        it('batchApproveTasks: задачи чужого владельца отклоняются до применения (права владельца задачи)', async () => {
            const prevWork = globalThis.WORK;
            const taskItem = {
                path: '/PROJECTS/Beta/task/1.U2.task',
                DATA: { owner: 'U2' },
                load: async () => JSON.stringify({ waiting: { kind: 'approval', call: 'c1' }, items: [{ type: 'assistant', tools: [{ ...writeEntry, id: 'c1' }] }] }),
            };
            globalThis.WORK = {
                ...prevWork,
                roles: async (p) => (String(p?.session?.uid || '') === 'ROOT' ? ['BOSS'] : []),
                get_item: async (p) => (String(p || '').includes('.U2.task') ? taskItem : null),
            };
            try {
                await assert.rejects(() => batchApproveTasks({
                    items: [{ path: '/PROJECTS/Beta/task/1.U2.task', call: 'c1' }, { path: '/PROJECTS/Beta/task/2.U2.task', call: 'c2' }],
                    accept: true,
                    session: { uid: 'U1', principal: { kind: 'user', id: 'U1' } },
                }), /Доступ запрещён|принадлежит/, 'чужую задачу подтвердить пакетом нельзя');
            }
            finally {
                globalThis.WORK = prevWork;
            }
        });

        it('getUserActiveTasks: задача с ожидающим approval попадает в approvals с batchable-сводкой', async () => {
            const wf = (rel, text) => {
                const full = path.join(tmp, rel);
                return fsp.mkdir(path.dirname(full), { recursive: true }).then(() => fsp.writeFile(full, text, 'utf-8'));
            };
            await wf('$server/class.js', 'export default { isSystem: true };\n');
            await wf('$server/$folder/$class/$structure/class.js', 'export default { isStructure: true };\n');
            await wf('$server/$folder/$class/$structure/$project/class.js', 'export default {};\n');
            await wf('$server/$folder/$class/$structure/$role/class.js', 'export default { isRole: true };\n');
            const dir = path.join(tmp, 'PROJECTS/Org/$project');
            await fsp.mkdir(path.join(dir, 'task/2026-12-20'), { recursive: true });
            await wf('USERS/U1/$user/class.js', 'export default { label: "U1", isUser: true };\n');
            await wf('PROJECTS/Org/$project/class.js', 'export default { label: "Org", "#security": { BOSS: ["U1"] } };\n');
            await wf('PROJECTS/$domain/class.js', 'export default { archiveType: "$project" };\n');
            const taskBody = {
                title: 'Жду подтверждения', status: 'waiting', authorUid: 'U1', updated: 1000, created: 1000,
                waiting: { kind: 'approval', call: 'c1', tool: 'write', risk: 'write', purpose: 'обновить отчёт' },
                items: [{ type: 'assistant', tools: [writeEntry] }],
            };
            await fsp.writeFile(path.join(dir, 'task/2026-12-20/201.U1.task'), JSON.stringify(taskBody), 'utf-8');
            const res = await getUserActiveTasks({ constructor: { resolveUid: p => p?.session?.uid || '' } }, { session: { uid: 'U1' } });
            assert.ok(Array.isArray(res.approvals), 'поле approvals присутствует');
            const hit = res.approvals.find(a => a.path.endsWith('201.U1.task'));
            assert.ok(hit, 'ожидающее подтверждение видно в ленте задач');
            assert.equal(hit.batchable, true);
            assert.equal(hit.batchKey, 'write|write');
            assert.equal(hit.call, 'c1');
            const taskRow = res.groups.flatMap(g => g.tasks).find(t => t.path.endsWith('201.U1.task'));
            assert.equal(taskRow.approval?.batchable, true, 'строка задачи тоже содержит сводку подтверждения');
        });
    });
});
