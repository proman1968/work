/**
 * P0-валидация опубликованных механизмов на РЕАЛЬНОМ дереве (harness self-heal-escalation):
 * прогрев предложений (draft→ready, meta.escalation), decideEscalation (accept/reject, права,
 * отозванный заместитель, урок), RSA gate на реальном проекте, событийный gate аудита.
 * LLM-раннер стабится (setEscalationRunner/setRsaRunner) — проверяется всё, что не требует модели.
 */
import '../sources/reactor.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { $server } from '../sources/server/server.js';
import { setAdminCheck } from '../sources/modules/agent/system.js';
import {
    createOrAttachEscalation, decideEscalation, setEscalationRunner, idleEscalations, resetEscalationStateForTests,
} from '../sources/modules/agent/escalations.js';
import { runNodeRsaPulse, resolveRsaConfig, rsaGate, resetRsaStateForTests, setRsaRunner } from '../sources/modules/agent/rsa.js';
import { runNodeAutonomousAudit, auditEventGate, nodeStateHash } from '../sources/modules/agent/node-rules.js';
import { closeBaseDb } from '../sources/data/db.js';
import { indexDb, closeIndexDb } from '../sources/host/index-db.js';

const ROOT_UID = 'ROOTBOSS00000001';
const PROJ_BOSS = 'PROJBOSS00000001';
const DELEG_UID = 'DELEGATE00000001';
const EMP1_UID = 'EMPLOYEE00000001';

function writeMk(p, data) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data, 'utf-8');
}

describe('P0: прогрев, решение босса, RSA и gate на реальном дереве', () => {
    let tmp, root, prevCwd;

    before(async () => {
        prevCwd = process.cwd();
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'p0-validate-'));
        root = path.join(tmp, 'work');
        writeMk(path.join(root, '$server/class.js'), `export default { users: '/USERS', '#security': { BOSS: '${ROOT_UID}' } }`);
        for (const rel of [
            '$server/$folder/class.js', '$server/$folder/$class/class.js',
            '$server/$folder/$class/$structure/class.js', '$server/$folder/$class/$structure/$project/class.js',
            '$server/$folder/$class/$structure/$role/class.js', '$server/$folder/$class/$structure/$user/class.js',
            '$server/$folder/$file/class.js', '$server/$folder/$file/$task/class.js',
        ]) {
            const src = path.join(prevCwd, rel);
            writeMk(path.join(root, rel), fs.existsSync(src) ? fs.readFileSync(src, 'utf-8') : 'export default {}');
        }
        for (const [uid, label] of [[ROOT_UID, 'Админ'], [PROJ_BOSS, 'Босс Проекта'], [DELEG_UID, 'Заместитель'], [EMP1_UID, 'Сотрудник']])
            writeMk(path.join(root, `USERS/${uid}/$user/class.js`), `export default { label: '${label}', isUser: true }`);
        writeMk(path.join(root, 'PROJECTS/$domain/class.js'), `export default { label: 'Проекты' }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/$project/class.js'), `export default { label: 'Альфа', isProject: true, db: true, '#security': { BOSS: '${PROJ_BOSS}' } }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/Sales/$role/class.js'), `export default { label: 'Продажи', isRole: true }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/$project/#system/delegations.json'), JSON.stringify([{ id: 'd1', user: DELEG_UID, by: PROJ_BOSS, createdAt: 1 }], null, 2));
        process.chdir(root);
        globalThis.WORK = new $server();
        setAdminCheck(s => s?.uid === ROOT_UID);
    });

    beforeEach(async () => {
        setEscalationRunner(null);
        setRsaRunner(null);
        await idleEscalations();
        await resetEscalationStateForTests();
        await resetRsaStateForTests();
    });

    after(async () => {
        setEscalationRunner(null);
        setRsaRunner(null);
        await idleEscalations();
        setAdminCheck(null);
        await closeBaseDb('/PROJECTS/Alpha').catch(() => {});
        await closeBaseDb('').catch(() => {});
        try { await closeIndexDb(); } catch { /* ignore */ }
        process.chdir(prevCwd);
        for (let i = 0; i < 30; i++) {
            try { await fsp.rm(tmp, { recursive: true, force: true }); return; }
            catch { await new Promise(r => setTimeout(r, 80)); }
        }
    });

    const ctxOf = (uid, placePath = '/PROJECTS/Alpha') => ({
        session: { uid, principal: Object.freeze({ kind: 'user', id: uid }) },
        place: { path: placePath },
        host: { mode: 'auto', allowed: new Set() },
    });
    const fullWarming = {
        evidence: [{ fact: '14 расхождений за неделю', source: '/PROJECTS/Alpha query' }],
        estimate: { benefit: '−4ч ручной работы', risk: 'низкий', cost: '2ч' },
        verification: 'расхождений < 3 через 7 дней',
        rollback: 'restore версии класса',
    };

    describe('прогрев предложения', () => {
        it('idea без доказательств — draft, босс не уведомляется', async () => {
            const res = await createOrAttachEscalation({ path: '/PROJECTS/Alpha', kind: 'idea', reason: 'Автоматизировать сверку', ctx: ctxOf(EMP1_UID) });
            assert.equal(res.maturity, 'draft');
            assert.equal(res.inboxId, '', 'черновик не доходит до босса');
        });

        it('idea с полным чеклистом — ready, meta.escalation в ленте', async () => {
            const res = await createOrAttachEscalation({ path: '/PROJECTS/Alpha', kind: 'idea', code: 'ready-full', reason: 'Автоматизировать сверку', ...fullWarming, ctx: ctxOf(EMP1_UID) });
            assert.equal(res.maturity, 'ready');
            assert.ok(res.inboxId, 'босс уведомлён');
            assert.ok(res.taskPath);
            const d = await indexDb();
            const row = d.prepare('SELECT * FROM agent_escalations WHERE dedup_key = ?').get(res.dedupKey);
            assert.equal(row.maturity, 'ready');
            assert.ok(JSON.parse(row.evidence_json).length >= 1);
        });

        it('повторный escalate сливает доказательства и дозревает draft→ready с уведомлением', async () => {
            const draft = await createOrAttachEscalation({ path: '/PROJECTS/Alpha', kind: 'idea', code: 'sync', reason: 'Сверка', ctx: ctxOf(EMP1_UID) });
            assert.equal(draft.maturity, 'draft');
            const ready = await createOrAttachEscalation({ path: '/PROJECTS/Alpha', kind: 'idea', code: 'sync', reason: 'Сверка', ...fullWarming, ctx: ctxOf(EMP1_UID) });
            assert.equal(ready.deduplicated, true);
            assert.equal(ready.maturity, 'ready');
        });
    });

    describe('decideEscalation: права и исходы', () => {
        const mkReady = (code) => createOrAttachEscalation({ path: '/PROJECTS/Alpha', kind: 'idea', code, reason: 'Сверка ' + code, ...fullWarming, ctx: ctxOf(EMP1_UID) });

        it('accept боссом — approved, расписание самопроверки, запуск от принявшего', async () => {
            const esc = await mkReady('accept-1');
            let job = null;
            setEscalationRunner(async (o) => { job = o; return { status: 'done', content: 'исполнено', items: [] }; });
            const res = await decideEscalation({ dedupKey: esc.dedupKey, decision: 'accept', session: { uid: PROJ_BOSS, principal: { kind: 'user', id: PROJ_BOSS } } });
            assert.equal(res.status, 'approved');
            await idleEscalations();
            assert.ok(job, 'агент запущен');
            assert.equal(job.session.uid, PROJ_BOSS, 'исполнение от имени принявшего босса');
            assert.equal(job.escalationGuard.approved, true);
            const d = await indexDb();
            const sched = d.prepare("SELECT * FROM agent_schedules WHERE label LIKE 'Проверка эффекта%'").all();
            assert.ok(sched.length >= 1, 'отложенная самопроверка эффекта поставлена');
        });

        it('reject с причиной — rejected и урок в личную память инициатора', async () => {
            const esc = await mkReady('reject-1');
            const res = await decideEscalation({ dedupKey: esc.dedupKey, decision: 'reject', reason: 'Нет бюджета в этом квартале', session: { uid: PROJ_BOSS, principal: { kind: 'user', id: PROJ_BOSS } } });
            assert.equal(res.status, 'rejected');
            const memFile = path.join(root, 'USERS', EMP1_UID, '$user/ai/memory.md');
            const mem = fs.existsSync(memFile) ? fs.readFileSync(memFile, 'utf-8') : '';
            assert.match(mem, /отклонено боссом/i, 'урок записан инициатору');
            assert.match(mem, /Нет бюджета/, 'причина в уроке');
        });

        it('reject без причины — ошибка', async () => {
            const esc = await mkReady('reject-noreason');
            await assert.rejects(() => decideEscalation({ dedupKey: esc.dedupKey, decision: 'reject', session: { uid: PROJ_BOSS, principal: { kind: 'user', id: PROJ_BOSS } } }), /причины/);
        });

        it('не-босс (сотрудник) — отказ в решении', async () => {
            const esc = await mkReady('nonboss');
            await assert.rejects(() => decideEscalation({ dedupKey: esc.dedupKey, decision: 'accept', session: { uid: EMP1_UID, principal: { kind: 'user', id: EMP1_UID } } }), /ответственным/);
        });

        it('отозванный заместитель не сохраняет право решения', async () => {
            const esc = await mkReady('revoked');
            // отзываем замещение DELEG_UID
            writeMk(path.join(root, 'PROJECTS/Alpha/$project/#system/delegations.json'), JSON.stringify([{ id: 'd1', user: DELEG_UID, by: PROJ_BOSS, createdAt: 1, revokedAt: Date.now(), revokedBy: PROJ_BOSS }], null, 2));
            const node = await globalThis.WORK.get_item('/PROJECTS/Alpha');
            await node.init;
            node.reset?.();
            await assert.rejects(() => decideEscalation({ dedupKey: esc.dedupKey, decision: 'accept', session: { uid: DELEG_UID, principal: { kind: 'user', id: DELEG_UID } } }), /ответственным/);
            // восстанавливаем замещение для следующих тестов
            writeMk(path.join(root, 'PROJECTS/Alpha/$project/#system/delegations.json'), JSON.stringify([{ id: 'd1', user: DELEG_UID, by: PROJ_BOSS, createdAt: 1 }], null, 2));
            node.reset?.();
        });

        it('черновик (не созрел) — решение недоступно', async () => {
            const draft = await createOrAttachEscalation({ path: '/PROJECTS/Alpha', kind: 'idea', code: 'draftdec', reason: 'Идея', ctx: ctxOf(EMP1_UID) });
            await assert.rejects(() => decideEscalation({ dedupKey: draft.dedupKey, decision: 'accept', session: { uid: PROJ_BOSS, principal: { kind: 'user', id: PROJ_BOSS } } }), /не созрело/);
        });
    });

    describe('RSA на реальном проекте', () => {
        it('проект eligible, роль — нет', async () => {
            const proj = await globalThis.WORK.get_item('/PROJECTS/Alpha');
            await proj.init;
            const role = await globalThis.WORK.get_item('/PROJECTS/Alpha/Sales');
            await role.init;
            assert.equal((await resolveRsaConfig(proj)).eligible, true);
            assert.equal((await resolveRsaConfig(role)).eligible, false);
        });

        it('первый пульс проекта запускает агента в контуре самоадаптации и сохраняет .task', async () => {
            const proj = await globalThis.WORK.get_item('/PROJECTS/Alpha');
            await proj.init;
            let captured = null;
            const res = await runNodeRsaPulse(proj, {
                force: true,
                runner: async (o) => { captured = o; return { status: 'done', content: '[OK]', items: [] }; },
            });
            assert.equal(res.ok, true);
            assert.equal(captured.auditSafeOnly, true);
            assert.deepEqual(captured.rsaSelfAdapt, { nodePath: '/PROJECTS/Alpha' });
            assert.equal(captured.session.scheduled, true);
            assert.equal(res.taskPath && res.taskPath.includes('.task'), true);
        });

        it('тихий проект с неизменным состоянием — тихий выход и backoff', async () => {
            const proj = await globalThis.WORK.get_item('/PROJECTS/Alpha');
            await proj.init;
            const now = Date.now();
            const hash = await nodeStateHash(proj);
            const d = await indexDb();
            d.prepare('INSERT INTO agent_rsa_state(node_path, last_pulse, last_run, backoff_level, empty_streak, day_key, tokens_used, state_hash, last_status) VALUES(?,?,?,?,?,?,?,?,?)')
                .run('/PROJECTS/Alpha', now - 3600_000, now - 3600_000, 0, 1, '', 0, hash, 'ok');
            let calls = 0;
            const res = await runNodeRsaPulse(proj, { now, runner: async () => { calls++; return { status: 'done', content: '[OK]' }; } });
            assert.equal(res.skipped, true);
            assert.equal(res.reason, 'quiet');
            assert.equal(calls, 0);
            assert.ok(res.backoffLevel >= 1);
        });
    });

    describe('событийный gate аудита на реальном узле', () => {
        it('без событий и с неизменным состоянием — пропуск, force обходит', async () => {
            const proj = await globalThis.WORK.get_item('/PROJECTS/Alpha');
            await proj.init;
            const now = Date.now();
            const hash = await nodeStateHash(proj);
            const prev = { last_run: now - 3600_000, last_full_run: now - 86400_000, state_hash: hash };
            const gate = await auditEventGate(proj, prev, { fullReviewDays: 7 }, now);
            assert.equal(gate.skip, true);
            assert.equal(gate.reason, 'no_significant_events');
            const forced = await auditEventGate(proj, prev, { fullReviewDays: 7 }, now);
            assert.equal(forced.skip, true); // force обходит на уровне runNodeAutonomousAudit, не gate
            let calls = 0;
            const res = await runNodeAutonomousAudit(proj, { now, force: true, session: { uid: PROJ_BOSS }, runner: async () => { calls++; return { status: 'done', content: '[OK]', items: [] }; } });
            assert.equal(res.ok, true);
            assert.equal(calls, 1);
        });
    });
});
