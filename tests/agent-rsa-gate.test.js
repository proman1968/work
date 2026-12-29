/**
 * RSA и событийный gate обзоров (канон: рекурсивная самоадаптация; нет значимых событий — обзор не нужен).
 * Покрывает: auditEventGate (пропуск/полный обзор/fail-open), маркеры состояния в agent_audit_state,
 * RSA-периметр (корень/проект постоянно, роли/пользователи событийно), дешёвый gate RSA, backoff,
 * бюджет и рубильник узла, прогрев предложений (normalizeWarming/warmingMaturity).
 */
import '../sources/reactor.js';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
    runNodeAutonomousAudit, auditEventGate, nodeStateHash, collectNodeEventMarkers, resolveAuditConfig,
} from '../sources/modules/agent/node-rules.js';
import {
    resolveRsaConfig, rsaGate, runNodeRsaPulse, readRsaChecklist, resetRsaStateForTests, setRsaRunner,
} from '../sources/modules/agent/rsa.js';
import { normalizeWarming, warmingMaturity } from '../sources/modules/agent/escalations.js';
import { decide, isProtectedPath } from '../sources/modules/agent/permissions.js';
import { indexDb, closeIndexDb } from '../sources/host/index-db.js';

describe('RSA и событийный gate обзоров', () => {
    let tmp, prevCwd, prevWork;

    before(async () => {
        prevCwd = process.cwd();
        prevWork = globalThis.WORK;
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'rsa-gate-'));
        process.chdir(tmp);
        // Минимальный WORK для резолва босса в RSA-контуре (пользователь существует)
        globalThis.WORK = {
            id: 'WORK',
            path: '/',
            bosses: [{ id: 'BOSS000000000001' }],
            items: [],
            $users: { get_item: async () => ({ id: 'BOSS000000000001' }) },
        };
    });

    after(async () => {
        try { setRsaRunner(null); } catch { /* ignore */ }
        try { closeIndexDb(); } catch { /* ignore */ }
        globalThis.WORK = prevWork;
        process.chdir(prevCwd);
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    beforeEach(async () => {
        const d = await indexDb();
        if (d) {
            d.prepare('DELETE FROM agent_audit_state').run();
            d.prepare('DELETE FROM agent_rsa_state').run();
        }
    });

    function fakeNode({ path: p = '/TESTS/node', proactivity = {}, isProject = false, isRole = false, saved = [] } = {}) {
        return {
            id: 'node',
            path: p,
            label: 'Узел',
            DATA: { label: 'Узел', isProject, isRole, proactivity },
            bosses: [{ id: 'BOSS000000000001' }],
            async save_file(params) {
                saved.push(params);
                const full = this.path + '/' + params.filename;
                return { path: full, logFullPath: full };
            },
        };
    }

    describe('событийный gate аудита', () => {
        it('нет событий и состояние не изменилось, полный обзор недавно — пропуск', async () => {
            const node = fakeNode();
            const hash = await nodeStateHash(node);
            const now = Date.now();
            const prev = { last_run: now - 3600_000, last_full_run: now - 86400_000, state_hash: hash };
            const gate = await auditEventGate(node, prev, { fullReviewDays: 7 }, now);
            assert.equal(gate.skip, true);
            assert.equal(gate.reason, 'no_significant_events');
        });

        it('полный обзор давно (>= fullReviewDays) — принудительный прогон', async () => {
            const node = fakeNode();
            const hash = await nodeStateHash(node);
            const now = Date.now();
            const prev = { last_run: now - 8 * 86400_000, last_full_run: now - 8 * 86400_000, state_hash: hash };
            const gate = await auditEventGate(node, prev, { fullReviewDays: 7 }, now);
            assert.equal(gate.skip, false);
            assert.equal(gate.reason, 'full_review_due');
        });

        it('состояние изменилось (хэш другой) — прогон', async () => {
            const node = fakeNode();
            const now = Date.now();
            const prev = { last_run: now - 3600_000, last_full_run: now - 86400_000, state_hash: 'staryy-hash' };
            const gate = await auditEventGate(node, prev, { fullReviewDays: 7 }, now);
            assert.equal(gate.skip, false);
            assert.equal(gate.reason, 'state_changed');
        });

        it('первый обзор (нет состояния) — прогон', async () => {
            const node = fakeNode();
            const gate = await auditEventGate(node, null, { fullReviewDays: 7 }, Date.now());
            assert.equal(gate.skip, false);
            assert.equal(gate.reason, 'full_review_due');
        });

        it('маркеры событий: тихий узел даёт count 0', async () => {
            const node = fakeNode();
            const markers = await collectNodeEventMarkers(node, Date.now() - 3600_000);
            assert.equal(markers.count, 0);
        });

        it('runNodeAutonomousAudit после прогона сохраняет state_hash и last_full_run', async () => {
            const node = fakeNode({ proactivity: { audit: { enabled: true } } });
            const res = await runNodeAutonomousAudit(node, {
                force: true,
                session: { uid: 'BOSS000000000001' },
                runner: async () => ({ status: 'done', content: '[OK]', items: [] }),
            });
            assert.equal(res.ok, true);
            const d = await indexDb();
            const row = d.prepare('SELECT * FROM agent_audit_state WHERE node_path = ?').get(node.path);
            assert.ok(row, 'состояние аудита записано');
            assert.ok(row.state_hash, 'хэш состояния сохранён');
            assert.ok(Number(row.last_full_run) > 0, 'отметка полного обзора сохранена');
        });

        it('повторный прогон без событий после cooldown пропускается gate (не тратит LLM)', async () => {
            const node = fakeNode({ proactivity: { audit: { enabled: true, intervalHours: 1, windowStart: '00:00', windowEnd: '23:59' } } });
            const now = Date.now();
            const hash = await nodeStateHash(node);
            const d = await indexDb();
            // cooldown пройден (last_run 2ч назад > intervalHours 1ч), полный обзор недавно, хэш тот же
            d.prepare('INSERT INTO agent_audit_state(node_path, last_run, last_status, last_task, last_summary, state_hash, last_full_run, last_events, last_digest_day) VALUES(?,?,?,?,?,?,?,?,?)')
                .run(node.path, now - 2 * 3600_000, 'ok', '', '', hash, now - 86400_000, 0, '');
            let llmCalls = 0;
            const res = await runNodeAutonomousAudit(node, {
                now,
                session: { uid: 'BOSS000000000001' },
                runner: async () => { llmCalls++; return { status: 'done', content: '[OK]', items: [] }; },
            });
            assert.equal(res.skipped, true);
            assert.equal(res.reason, 'no_significant_events');
            assert.equal(llmCalls, 0, 'LLM не вызывался на тихом узле');
        });

        it('force обходит gate', async () => {
            const node = fakeNode({ proactivity: { audit: { enabled: true } } });
            const now = Date.now();
            const hash = await nodeStateHash(node);
            const d = await indexDb();
            d.prepare('INSERT INTO agent_audit_state(node_path, last_run, last_status, last_task, last_summary, state_hash, last_full_run, last_events, last_digest_day) VALUES(?,?,?,?,?,?,?,?,?)')
                .run(node.path, now - 2 * 3600_000, 'ok', '', '', hash, now - 86400_000, 0, '');
            const res = await runNodeAutonomousAudit(node, {
                now, force: true,
                session: { uid: 'BOSS000000000001' },
                runner: async () => ({ status: 'done', content: '[OK]', items: [] }),
            });
            assert.equal(res.ok, true);
        });

        it('конфиг: eventGate по умолчанию включён, fullReviewDays=7', async () => {
            const node = fakeNode();
            const cfg = await resolveAuditConfig(node);
            assert.equal(cfg.eventGate, true);
            assert.equal(cfg.fullReviewDays, 7);
        });
    });

    describe('RSA-периметр и конфигурация', () => {
        it('корень и проект eligible, роль и пользователь — нет', async () => {
            const root = fakeNode({ path: '/' });
            const proj = fakeNode({ path: '/PROJECTS/P', isProject: true });
            const role = fakeNode({ path: '/PROJECTS/P/R', isRole: true });
            const user = fakeNode({ path: '/USERS/u' });
            assert.equal((await resolveRsaConfig(root)).eligible, true);
            assert.equal((await resolveRsaConfig(proj)).eligible, true);
            assert.equal((await resolveRsaConfig(role)).eligible, false);
            assert.equal((await resolveRsaConfig(user)).eligible, false);
        });

        it('рубильник узла: proactivity.rsa.enabled=false выключает RSA', async () => {
            const proj = fakeNode({ path: '/PROJECTS/P', isProject: true, proactivity: { rsa: { enabled: false } } });
            const cfg = await resolveRsaConfig(proj);
            assert.equal(cfg.enabled, false);
            const res = await runNodeRsaPulse(proj, { runner: async () => ({ status: 'done', content: '[OK]' }) });
            assert.equal(res.skipped, true);
            assert.equal(res.reason, 'disabled');
        });

        it('не eligible узел (роль) — RSA выключён', async () => {
            const role = fakeNode({ path: '/PROJECTS/P/R', isRole: true });
            const cfg = await resolveRsaConfig(role);
            assert.equal(cfg.enabled, false);
        });
    });

    describe('RSA gate и backoff', () => {
        const wideWindow = { rsa: { activeStart: '00:00', activeEnd: '23:59', pulseMinutes: 30 } };

        it('тихий узел с неизменным состоянием и без пунктов чеклиста — тихий выход + backoff', async () => {
            const proj = fakeNode({ path: '/PROJECTS/P', isProject: true, proactivity: wideWindow });
            const now = Date.now();
            const hash = await nodeStateHash(proj);
            const d = await indexDb();
            d.prepare('INSERT INTO agent_rsa_state(node_path, last_pulse, last_run, backoff_level, empty_streak, day_key, tokens_used, state_hash, last_status) VALUES(?,?,?,?,?,?,?,?,?)')
                .run(proj.path, now - 3600_000, now - 3600_000, 0, 1, '', 0, hash, 'ok');
            let llmCalls = 0;
            const res = await runNodeRsaPulse(proj, {
                now,
                runner: async () => { llmCalls++; return { status: 'done', content: '[OK]', items: [] }; },
            });
            assert.equal(res.skipped, true);
            assert.equal(res.reason, 'quiet');
            assert.equal(llmCalls, 0, 'LLM не вызывался на тихом узле');
            assert.ok(res.backoffLevel >= 1, 'backoff вырос после пустого пульса');
        });

        it('непокрытые пункты чеклиста — работа есть (прогон)', async () => {
            const proj = fakeNode({ path: '/PROJECTS/P', isProject: true, proactivity: wideWindow });
            // чеклист с непокрытым пунктом
            proj.get_item = async (p) => {
                if (String(p).includes('rsa-checklist.md'))
                    return { load: async () => '# Мандат\n- [ ] проверить цели\n- [x] сделано\n' };
                return null;
            };
            const now = Date.now();
            const hash = await nodeStateHash(proj);
            const d = await indexDb();
            d.prepare('INSERT INTO agent_rsa_state(node_path, last_pulse, last_run, backoff_level, empty_streak, day_key, tokens_used, state_hash, last_status) VALUES(?,?,?,?,?,?,?,?,?)')
                .run(proj.path, now - 3600_000, now - 3600_000, 0, 3, '', 0, hash, 'ok');
            const gate = await rsaGate(proj, { last_pulse: now - 3600_000, state_hash: hash }, now);
            assert.equal(gate.work, true);
            assert.equal(gate.reason, 'checklist_items');
        });

        it('дневной бюджет исчерпан — тихое ожидание до завтра', async () => {
            const proj = fakeNode({ path: '/PROJECTS/P', isProject: true, proactivity: { rsa: { activeStart: '00:00', activeEnd: '23:59', dayTokens: 100 } } });
            const now = Date.now();
            const dayKey = new Date(now).toISOString().slice(0, 10);
            const d = await indexDb();
            d.prepare('INSERT INTO agent_usage(time, day, uid, place, task, model, prompt, completion, cached, cost) VALUES(?,?,?,?,?,?,?,?,?,?)')
                .run(now, dayKey, 'BOSS000000000001', proj.path, '', 'm', 100, 50, 0, 0);
            const res = await runNodeRsaPulse(proj, { now, runner: async () => ({ status: 'done', content: '[OK]' }) });
            assert.equal(res.skipped, true);
            assert.equal(res.reason, 'budget_exceeded');
        });

        it('первый пульс проекта запускает агента в контуре самоадаптации и сохраняет .task', async () => {
            const saved = [];
            const proj = fakeNode({ path: '/PROJECTS/P', isProject: true, proactivity: wideWindow, saved });
            let captured = null;
            const res = await runNodeRsaPulse(proj, {
                force: true,
                runner: async (o) => { captured = o; return { status: 'done', content: '[OK]', items: [], model: '/MODELS/m' }; },
            });
            assert.equal(res.ok, true);
            assert.equal(captured.auditSafeOnly, true, 'безопасный контур');
            assert.deepEqual(captured.rsaSelfAdapt, { nodePath: proj.path }, 'контур самоадаптации (память/чеклист)');
            assert.equal(captured.session.scheduled, true, 'немешательство: фоновый приоритет');
            assert.equal(saved.length, 1);
            const body = JSON.parse(saved[0].post);
            assert.equal(body.source, 'rsa');
        });

        it('чеклист читается из ближнего слоя ~/ai/rsa-checklist.md', async () => {
            const proj = fakeNode({ path: '/PROJECTS/P', isProject: true });
            proj.get_item = async (p) => {
                if (String(p).includes('rsa-checklist.md'))
                    return [{ load: async () => '- [ ] пункт\n' }];
                return null;
            };
            const cl = await readRsaChecklist(proj);
            assert.equal(cl.unchecked, 1);
        });
    });

    describe('прогрев предложений', () => {
        it('idea без доказательств — черновик', () => {
            const w = normalizeWarming({});
            assert.equal(warmingMaturity('idea', w), 'draft');
        });

        it('idea с полным чеклистом доказательств — готово', () => {
            const w = normalizeWarming({
                evidence: [{ fact: 'ошибок 12 за день', source: '/PROJECTS/P logs' }],
                estimate: { benefit: 'меньше сбоев', risk: 'низкий', cost: '2ч' },
                verification: 'ошибок < 3 через сутки',
                rollback: 'откатить правку конфига',
            });
            assert.equal(warmingMaturity('idea', w), 'ready');
        });

        it('idea без плана отката — черновик', () => {
            const w = normalizeWarming({
                evidence: [{ fact: 'факт', source: 'путь' }],
                estimate: { benefit: 'б', risk: 'р', cost: 'с' },
                verification: 'критерий',
            });
            assert.equal(warmingMaturity('idea', w), 'draft');
        });

        it('defect/access/anomaly всегда готовы (прогрев только для idea)', () => {
            const w = normalizeWarming({});
            assert.equal(warmingMaturity('defect', w), 'ready');
            assert.equal(warmingMaturity('access', w), 'ready');
            assert.equal(warmingMaturity('anomaly', w), 'ready');
        });

        it('нормализация: факт без источника не считается доказательством готовности', () => {
            const w = normalizeWarming({
                evidence: [{ fact: 'факт без источника' }],
                estimate: { benefit: 'б', risk: 'р', cost: 'с' },
                verification: 'к', rollback: 'о',
            });
            assert.equal(warmingMaturity('idea', w), 'draft');
        });
    });

    describe('контур принятого предложения (approved) не обходит EFFECTS', () => {
        const guardCtx = (extra = {}) => ({
            host: { mode: 'auto', allowed: new Set() },
            session: { uid: 'BOSS000000000001', principal: { kind: 'user', id: 'BOSS000000000001' } },
            place: { path: '/PROJECTS/P' },
            escalationGuard: { targetPath: '/PROJECTS/P', kind: 'idea', approved: true },
            ...extra,
        });
        const writeTool = { name: 'write', risk: 'write', target: a => a.path };

        it('рядовая обратимая запись в целевом узле — allow без подтверждения', async () => {
            const v = await decide(writeTool, { path: '/PROJECTS/P/Notes/note.md' }, guardCtx());
            assert.equal(v.verdict, 'allow');
            assert.equal(v.approvedPlan, true);
        });

        it('защищённый путь (class.js) — подтверждение обязательно', async () => {
            const v = await decide(writeTool, { path: '/PROJECTS/P/class.js' }, guardCtx());
            assert.notEqual(v.verdict, 'allow', 'защищённый путь не открывается контуром approved');
        });

        it('опасное/необратимое (danger) — подтверждение обязательно', async () => {
            const dangerTool = { name: 'delete', risk: 'danger', target: a => a.path };
            const v = await decide(dangerTool, { path: '/PROJECTS/P/Notes/note.md' }, guardCtx());
            assert.notEqual(v.verdict, 'allow', 'danger не обходит подтверждение');
        });

        it('запись вне целевого узла — не открывается контуром approved', async () => {
            const v = await decide(writeTool, { path: '/PROJECTS/Other/note.md' }, guardCtx());
            assert.notEqual(v.approvedPlan, true);
        });
    });

    describe('контур RSA-самоадаптации ограничен защищёнными путями', () => {
        const rsaCtx = (nodePath) => ({
            host: { mode: 'auto', allowed: new Set() },
            session: { uid: 'BOSS000000000001', principal: { kind: 'user', id: 'BOSS000000000001' } },
            place: { path: nodePath },
            auditSafeOnly: true,
            rsaSelfAdapt: { nodePath },
        });
        const writeTool = { name: 'write', risk: 'write', target: a => a.path };

        it('свой мандат-чеклист узла — allow', async () => {
            const v = await decide(writeTool, { path: '/PROJECTS/P/ai/rsa-checklist.md' }, rsaCtx('/PROJECTS/P'));
            assert.equal(v.verdict, 'allow');
            assert.equal(v.rsaSelfAdapt, true);
        });

        it('защищённый путь (#system) даже в конусе корня — не allow', async () => {
            const v = await decide(writeTool, { path: '/#system/ai/rsa-checklist.md' }, rsaCtx('/'));
            assert.notEqual(v.verdict, 'allow', 'ядро/#system не открывается самоадаптацией');
        });

        it('чеклист корня под /$server — allow (исключение канона §4.3, иначе RSA корня вырождается)', async () => {
            const v = await decide(writeTool, { path: '/$server/ai/rsa-checklist.md' }, rsaCtx('/'));
            assert.equal(v.verdict, 'allow');
            assert.equal(v.rsaSelfAdapt, true);
        });

        it('код корня (/$server/class.js) и #system под /$server — не allow', async () => {
            const code = await decide(writeTool, { path: '/$server/class.js' }, rsaCtx('/'));
            assert.notEqual(code.verdict, 'allow', 'код ядра не открывается самоадаптацией');
            const sys = await decide(writeTool, { path: '/$server/#system/ai/rsa-checklist.md' }, rsaCtx('/'));
            assert.notEqual(sys.verdict, 'allow', '#system не открывается самоадаптацией');
        });

        it('isProtectedPath: class.js и #system защищены, note.md — нет', () => {
            assert.equal(isProtectedPath('/PROJECTS/P/class.js'), true);
            assert.equal(isProtectedPath('/#system/x.md'), true);
            assert.equal(isProtectedPath('/PROJECTS/P/Notes/note.md'), false);
        });
    });

    describe('событийный gate не самовозбуждается собственными .task', () => {
        it('служебные задачи rsa/autonomous-audit не считаются событиями, пользовательская — считается', async () => {
            const dir = await fsp.mkdtemp(path.join(tmp, 'tasks-'));
            const taskDir = path.join(dir, 'task');
            await fsp.mkdir(taskDir, { recursive: true });
            const now = Date.now();
            await fsp.writeFile(path.join(taskDir, '1.rsa.task'), JSON.stringify({ source: 'rsa', title: 'RSA' }));
            await fsp.writeFile(path.join(taskDir, '2.audit.task'), JSON.stringify({ source: 'autonomous-audit', title: 'Audit' }));
            await fsp.writeFile(path.join(taskDir, '3.user.task'), JSON.stringify({ title: 'Пользовательская' }));
            await fsp.utimes(path.join(taskDir, '1.rsa.task'), new Date(now), new Date(now));
            await fsp.utimes(path.join(taskDir, '2.audit.task'), new Date(now), new Date(now));
            await fsp.utimes(path.join(taskDir, '3.user.task'), new Date(now), new Date(now));
            const node = {
                id: 'n', path: '/PROJECTS/P', DATA: { isProject: true },
                meta_folder: { real_dir: dir, get_item: (p) => p === '/task' ? { real_dir: taskDir } : null },
            };
            const markers = await collectNodeEventMarkers(node, now - 3600_000);
            assert.equal(markers.sources.tasks, 1, 'учтена только пользовательская задача, служебные исключены');
            // хэш состояния не зависит от служебных задач (каталог task исключён)
            const h1 = await nodeStateHash(node);
            await fsp.writeFile(path.join(taskDir, '4.rsa.task'), JSON.stringify({ source: 'rsa' }));
            const h2 = await nodeStateHash(node);
            assert.equal(h1, h2, 'запись служебной задачи не меняет хэш состояния');
            await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        });
    });
});
