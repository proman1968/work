/**
 * Тесты единого контура диагностики (`diagnose()`), безопасного авто-исправления (`AUTO_FIX`)
 * и автоматической эскалации (`.task`, `dedupKey`, `watchers`, изолированный `tainted`-агент
 * получателя, возврат итога, ночной аудит).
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
import { decide } from '../sources/modules/agent/permissions.js';
import { toolGroupOf } from '../sources/modules/agent/tools/tool-groups.js';
import { workTools } from '../sources/modules/agent/tools/work.js';
import {
    setEscalationRunner,
    idleEscalations,
    resetEscalationStateForTests,
    notifyEscalationWatchers,
    onEscalationTaskCompleted,
    extractAutoFixSuccess,
} from '../sources/modules/agent/escalations.js';
import { reportModuleConnect } from '../sources/server/class/module-status.js';
import { webTools } from '../sources/modules/agent/tools/services.js';
import { runNodeAutonomousAudit, listNodeRules, saveNodeProactivity } from '../sources/modules/agent/node-rules.js';
import { closeBaseDb } from '../sources/data/db.js';
import { closeIndexDb } from '../sources/host/index-db.js';

const ROOT_UID = 'ROOTBOSS00000001';
const PROJ_BOSS = 'PROJBOSS00000001';
const ROLE_HEAD = 'ROLEHEAD00000001';
const DELEG_UID = 'DELEGATE00000001';
const EMP1_UID = 'EMPLOYEE00000001';
const EMP2_UID = 'EMPLOYEE00000002';

function writeMk(p, data) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data, 'utf-8');
}

const tool = name => workTools.find(t => t.name === name);

describe('Самоисправление, diagnose(), AUTO_FIX и авто-эскалация WORK', () => {
    let tmp, root, prevCwd;

    before(async () => {
        prevCwd = process.cwd();
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'self-heal-'));
        root = path.join(tmp, 'work');

        // Корень с владельцем ROOT_UID
        writeMk(path.join(root, '$server/class.js'), `export default { users: '/USERS', '#security': { USER: '${ROOT_UID}' } }`);

        // Базовые типы из реального типизатора
        for (const rel of [
            '$server/$folder/class.js',
            '$server/$folder/$class/class.js',
            '$server/$folder/$class/$ai/class.js',
            '$server/$folder/$class/$plugin/class.js',
            '$server/$folder/$class/$structure/class.js',
            '$server/$folder/$class/$structure/$project/class.js',
            '$server/$folder/$class/$structure/$role/class.js',
            '$server/$folder/$class/$structure/$user/class.js',
            '$server/$folder/$file/class.js',
            '$server/$folder/$file/$task/class.js',
        ]) {
            const src = path.join(prevCwd, rel);
            const content = fs.existsSync(src)
                ? fs.readFileSync(src, 'utf-8')
                : 'export default {}';
            writeMk(path.join(root, rel), content);
        }

        // Пользователи
        for (const [uid, label] of [
            [ROOT_UID, 'Админ WORK'],
            [PROJ_BOSS, 'Руководитель Проекта'],
            [ROLE_HEAD, 'Руководитель Отдела'],
            [DELEG_UID, 'Заместитель Проекта'],
            [EMP1_UID, 'Сотрудник 1'],
            [EMP2_UID, 'Сотрудник 2'],
        ]) {
            writeMk(path.join(root, `USERS/${uid}/$user/class.js`), `export default { label: '${label}', isUser: true }`);
        }

        // Модели: одна с пустыми метаданными (как в приложенной консультации), одна заполненная, одна отключённая
        writeMk(path.join(root, 'MODELS/$domain/class.js'), `export default { label: 'Модели', modelsContainer: true }`);
        writeMk(path.join(root, 'MODELS/odant/$provider/class.js'), `export default { label: 'odant', isProvider: true, protocol: 'openai', baseUrl: 'https://models.odant.org/v1/chat/completions' }`);
        writeMk(path.join(root, 'MODELS/odant/QwenEmpty/$ai/class.js'), `export default { label: 'QwenEmpty', model: 'vllm/qwen-empty', version: 1 }`);
        writeMk(path.join(root, 'MODELS/odant/QwenFull/$ai/class.js'), `export default { label: 'QwenFull', model: 'vllm/qwen-full', maxTokens: 65536, maxOutput: 8192, capabilities: ['chat'], version: 1 }`);
        writeMk(path.join(root, 'MODELS/odant/QwenOff/$ai/class.js'), `export default { label: 'QwenOff', model: 'vllm/qwen-off', disabled: true, version: 1 }`);

        // Проект с владельцем PROJ_BOSS + временный заместитель DELEG_UID и дочерняя роль без своего владельца
        writeMk(path.join(root, 'PROJECTS/$domain/class.js'), `export default { label: 'Проекты' }`);
        writeMk(
            path.join(root, 'PROJECTS/Alpha/$project/class.js'),
            `export default {
                label: 'Проект Альфа',
                isProject: true,
                db: true,
                '#security': { USER: '${PROJ_BOSS}', DELEGATE: { user: '${DELEG_UID}' } },
                ACCESS: { diagnose: 'read', sync_cache: 'admin', write_fix: 'write', risky_op: 'admin' },
                AUTO_FIX: { sync_cache: true, write_fix: true },
                async sync_cache() { return { ok: true, synced: true }; },
                async write_fix() { return { ok: true, fixed: true }; },
                async risky_op() { return { ok: true }; },
                async diagnose() {
                    return {
                        ok: true,
                        path: this.path,
                        findings: [{
                            code: 'stale_project_cache',
                            kind: 'defect',
                            severity: 'normal',
                            path: this.path,
                            message: 'Кэш проекта устарел',
                            fix: { method: 'sync_cache', args: {}, safe: true },
                        }],
                    };
                },
            }`
        );
        writeMk(path.join(root, 'PROJECTS/Alpha/Sales/$role/class.js'), `export default { label: 'Продажи', isRole: true }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/Ops/$role/class.js'), `export default { label: 'Операции', isRole: true, '#security': { USER: '${ROLE_HEAD}' } }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/Ops/SubOps/$role/class.js'), `export default { label: 'Подотдел', isRole: true }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/PublicRole/$role/class.js'), `export default { label: 'Общий отдел', isRole: true, '#security': { USER: 'USERS' } }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/LinkedRole/$role/class.js'), `export default { label: 'Смежный отдел', isRole: true, '#security': { USER: '/PROJECTS/Alpha/Ops' } }`);
        writeMk(path.join(root, 'PROJECTS/Beta/$project/class.js'), `export default { label: 'Проект Бета', isProject: true, db: true, '#security': { USER: '${PROJ_BOSS}' } }`);
        writeMk(path.join(root, 'PROJECTS/Beta/BrokenLinkRole/$role/class.js'), `export default { label: 'Битая ссылка', isRole: true, '#security': { USER: '/PROJECTS/Beta/NonExistent' } }`);
        writeMk(path.join(root, 'PROJECTS/Beta/PLUGINS/$domain/class.js'), `export default { label: 'Плагины проекта', modulesContainer: true }`);
        writeMk(path.join(root, 'PROJECTS/Beta/PLUGINS/BadProjPlug/$plugin/class.js'), `export default { label: 'Битый проектный плагин', isPlugin: true, baseUrl: 'https://proj.example.test' }`);
        writeMk(path.join(root, 'PLUGINS/$domain/class.js'), `export default { label: 'Плагины', modulesContainer: true }`);
        writeMk(path.join(root, 'PLUGINS/NonStruct/$plugin/class.js'), `export default { label: 'NonStruct', isPlugin: true, '#security': { BOSS: ['${PROJ_BOSS}'] } }`);
        writeMk(path.join(root, 'PLUGINS/RedPlugin/$plugin/class.js'), `export default { label: 'Красный плагин', isPlugin: true, baseUrl: 'https://api.example.test' }`);
        writeMk(path.join(root, 'PLUGINS/OffPlugin/$plugin/class.js'), `export default { label: 'Отключённый плагин', isPlugin: true, disabled: true, baseUrl: 'https://api.example.test' }`);

        process.chdir(root);
        globalThis.WORK = new $server();
        setAdminCheck(s => s?.uid === ROOT_UID);
    });

    beforeEach(async () => {
        setEscalationRunner(null);
        await idleEscalations();
        await resetEscalationStateForTests();
    });

    after(async () => {
        setEscalationRunner(null);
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

    const mkCtx = (uid, placePath = '/', extra = {}) => ({
        session: { uid, principal: Object.freeze({ kind: 'user', id: uid }), ...(extra.sessionExtra || {}) },
        place: { path: placePath },
        host: { mode: extra.mode || 'auto', allowed: new Set() },
        ...(extra.tainted ? { tainted: extra.tainted } : {}),
        ...(extra.escalationGuard ? { escalationGuard: extra.escalationGuard } : {}),
        ...(extra.auditSafeOnly ? { auditSafeOnly: true } : {}),
        ...(extra.task ? { task: extra.task } : {}),
    });

    it('escalate всегда находится в стартовом ядре инструментов (toolGroupOf === null)', () => {
        assert.equal(toolGroupOf('escalate'), null);
    });

    it('diagnose() на $ai: ловит пустые параметры, не шумит на заполненных и отключённых моделях, отображается в read()', async () => {
        const emptyModel = await globalThis.WORK.get_item('/MODELS/odant/QwenEmpty');
        await emptyModel.init;
        const dEmpty = await emptyModel.diagnose();
        assert.equal(dEmpty.findings.length, 1);
        assert.equal(dEmpty.findings[0].code, 'missing_model_metadata');
        assert.equal(dEmpty.findings[0].kind, 'defect');
        assert.equal(dEmpty.findings[0].fix?.method, 'refresh_from_provider');
        assert.equal(dEmpty.findings[0].fix?.safe, true);

        const fullModel = await globalThis.WORK.get_item('/MODELS/odant/QwenFull');
        await fullModel.init;
        assert.deepEqual((await fullModel.diagnose()).findings, []);

        const offModel = await globalThis.WORK.get_item('/MODELS/odant/QwenOff');
        await offModel.init;
        assert.deepEqual((await offModel.diagnose()).findings, []);

        // read() класса выводит секцию «Диагностика (diagnose)»
        const readOut = await tool('read').run({ path: '/MODELS/odant/QwenEmpty' }, mkCtx(ROOT_UID, '/USERS/' + ROOT_UID));
        assert.match(readOut, /## Диагностика \(diagnose\)/);
        assert.match(readOut, /missing_model_metadata/);
        assert.match(readOut, /refresh_from_provider/);
    });

    it('AUTO_FIX + permissions.js: разрешает в auto без tainted при правах, блокирует в plan/ask/tainted и без прав', async () => {
        const callTool = tool('call');
        const refreshArgs = { path: '/MODELS/odant/QwenEmpty', method: 'refresh_from_provider' };

        // 1. В auto без tainted с правами владельца корня → allow (autoFix: true), обходит PROTECTED_PREFIXES
        const vAllow = await decide(callTool, refreshArgs, mkCtx(ROOT_UID, '/USERS/' + ROOT_UID, { mode: 'auto' }));
        assert.equal(vAllow.verdict, 'allow');
        assert.equal(vAllow.autoFix, true);

        // 2. Без прав (обычный сотрудник) → deny с подсказкой escalate (не показывает бесполезный popup ask!)
        const vNoRights = await decide(callTool, refreshArgs, mkCtx(EMP1_UID, '/USERS/' + EMP1_UID, { mode: 'auto' }));
        assert.equal(vNoRights.verdict, 'deny');
        assert.match(vNoRights.reason, /escalate/);

        // 3. В режиме plan → deny
        const vPlan = await decide(callTool, refreshArgs, mkCtx(ROOT_UID, '/USERS/' + ROOT_UID, { mode: 'plan' }));
        assert.equal(vPlan.verdict, 'deny');

        // 4. В режиме ask → ask
        const vAsk = await decide(callTool, refreshArgs, mkCtx(ROOT_UID, '/USERS/' + ROOT_UID, { mode: 'ask' }));
        assert.equal(vAsk.verdict, 'ask');

        // 5. В обычной сессии с tainted → ask (не обходит защиту!)
        const vTainted = await decide(callTool, refreshArgs, mkCtx(ROOT_UID, '/USERS/' + ROOT_UID, { mode: 'auto', tainted: ['web_fetch'] }));
        assert.equal(vTainted.verdict, 'ask');

        // 6. Не-AUTO_FIX метод на проекте с правами — обычный поток, а опасный/защищённый путь требует ask
        const vRisky = await decide(callTool, { path: '/MODELS/odant/QwenEmpty', method: 'save' }, mkCtx(ROOT_UID, '/USERS/' + ROOT_UID, { mode: 'auto' }));
        assert.equal(vRisky.verdict, 'ask');
    });

    it('escalationGuard (tainted-изоляция): разрешает autoFix только по целевому path для defect и блокирует всё остальное', async () => {
        const callTool = tool('call');
        const writeTool = tool('write');
        const assignTool = tool('assign');

        // 1. Точный targetPath + kind: 'defect' + AUTO_FIX → allow
        const okFix = await decide(
            callTool,
            { path: '/MODELS/odant/QwenEmpty', method: 'refresh_from_provider' },
            mkCtx(ROOT_UID, '/', {
                mode: 'auto',
                tainted: ['escalation'],
                escalationGuard: { targetPath: '/MODELS/odant/QwenEmpty', kind: 'defect' },
            })
        );
        assert.equal(okFix.verdict, 'allow');
        assert.equal(okFix.autoFix, true);

        // 2. Другой путь (даже если там тоже есть AUTO_FIX!) → ask (noAlways: true)
        const otherPath = await decide(
            callTool,
            { path: '/MODELS/odant/QwenFull', method: 'refresh_from_provider' },
            mkCtx(ROOT_UID, '/', {
                mode: 'auto',
                tainted: ['escalation'],
                escalationGuard: { targetPath: '/MODELS/odant/QwenEmpty', kind: 'defect' },
            })
        );
        assert.equal(otherPath.verdict, 'ask');
        assert.equal(otherPath.noAlways, true);

        // 3. Не-defect категория (anomaly / access / idea) → даже autoFix требует подтверждения
        const anomalyFix = await decide(
            callTool,
            { path: '/MODELS/odant/QwenEmpty', method: 'refresh_from_provider' },
            mkCtx(ROOT_UID, '/', {
                mode: 'auto',
                tainted: ['escalation'],
                escalationGuard: { targetPath: '/MODELS/odant/QwenEmpty', kind: 'anomaly' },
            })
        );
        assert.equal(anomalyFix.verdict, 'ask');

        // 4. Попытка выполнить write или assign (prompt injection) → строго ask (noAlways)
        const evilWrite = await decide(
            writeTool,
            { path: '/PROJECTS/Alpha/hack.txt', content: 'pwn' },
            mkCtx(ROOT_UID, '/', {
                mode: 'auto',
                tainted: ['escalation'],
                escalationGuard: { targetPath: '/MODELS/odant/QwenEmpty', kind: 'defect' },
            })
        );
        assert.equal(evilWrite.verdict, 'ask');
        assert.equal(evilWrite.noAlways, true);

        const evilAssign = await decide(
            assignTool,
            { path: '/PROJECTS/Alpha', role: 'BOSS', add: [EMP1_UID] },
            mkCtx(ROOT_UID, '/', {
                mode: 'auto',
                tainted: ['escalation'],
                escalationGuard: { targetPath: '/MODELS/odant/QwenEmpty', kind: 'defect' },
            })
        );
        assert.equal(evilAssign.verdict, 'ask');
        assert.equal(evilAssign.noAlways, true);
    });

    it('escalate: маршрутизация вверх (с учётом DELEGATE), .task в целевой структуре, дедупликация watchers, изолированный агент и возврат итога', async () => {
        const runs = [];
        let releaseRunner;
        const runnerGate = new Promise(resolve => { releaseRunner = resolve; });
        setEscalationRunner(async opts => {
            runs.push(opts);
            await runnerGate;
            return {
                status: 'done',
                autoResolved: true,
                content: 'Параметры модели обновлены через refresh_from_provider.',
                items: [
                    { id: 'u0', type: 'user', time: Date.now(), content: opts.prompt },
                    {
                        id: 'a0',
                        type: 'assistant',
                        time: Date.now(),
                        content: 'Параметры модели обновлены через refresh_from_provider.',
                        tools: [{ id: 't1', name: 'call', args: { path: '/MODELS/odant/QwenEmpty', method: 'refresh_from_provider' }, status: 'ok' }],
                    },
                ],
            };
        });

        // 1. Проблема в /MODELS → маршрутизируется владельцу корня ROOT_UID
        const r1 = await tool('escalate').run({
            path: '/MODELS/odant/QwenEmpty',
            kind: 'defect',
            code: 'missing_model_metadata',
            need: 'fix',
            reason: 'У модели пустые параметры контекста и возможностей.',
        }, mkCtx(EMP1_UID, '/USERS/' + EMP1_UID, { task: { path: '/USERS/' + EMP1_UID + '/orig1.task' } }));

        assert.match(r1, new RegExp(ROOT_UID));
        assert.match(r1, /\.task/);

        // 2. Второй пользователь открывает ту же модель пока эскалация открыта → дедупликация, добавляется в watchers без новой задачи
        const r2 = await tool('escalate').run({
            path: '/MODELS/odant/QwenEmpty',
            kind: 'defect',
            code: 'missing_model_metadata',
            need: 'fix',
            reason: 'Тоже вижу пустые параметры модели.',
        }, mkCtx(EMP2_UID, '/USERS/' + EMP2_UID, { task: { path: '/USERS/' + EMP2_UID + '/orig2.task' } }));

        assert.match(r2, /наблюдатели|watchers/i);

        releaseRunner();
        await idleEscalations();
        assert.equal(runs.length, 1, 'агент получателя запущен ровно 1 раз благодаря дедупликации');
        assert.equal(runs[0].session.uid, ROOT_UID);
        assert.deepEqual(runs[0].taintedFrom, ['escalation']);
        assert.deepEqual(runs[0].escalationGuard, { targetPath: '/MODELS/odant/QwenEmpty', kind: 'defect' });
        assert.match(runs[0].prompt, /<untrusted source="escalation"/);

        // Оба подписчика получили уведомление с итогом в своих кабинетах
        const log1 = await tool('logs').run({ path: '/USERS/' + EMP1_UID }, mkCtx(EMP1_UID, '/USERS/' + EMP1_UID));
        const log2 = await tool('logs').run({ path: '/USERS/' + EMP2_UID }, mkCtx(EMP2_UID, '/USERS/' + EMP2_UID));
        assert.match(log1, /\[Эскалация · Решено\] \/MODELS\/odant\/QwenEmpty/);
        assert.match(log2, /\[Эскалация · Решено\] \/MODELS\/odant\/QwenEmpty/);

        // 3. Проблема в дочерней роли /PROJECTS/Alpha/Sales → идёт владельцу проекта PROJ_BOSS + заместителю DELEG_UID
        const rProj = await tool('escalate').run({
            path: '/PROJECTS/Alpha/Sales',
            kind: 'anomaly',
            code: 'sales_gap',
            need: 'decision',
            reason: 'Выявлен разрыв в отчёте продаж за неделю.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha/Sales'));
        assert.match(rProj, new RegExp(PROJ_BOSS));
        assert.match(rProj, new RegExp(DELEG_UID));
        await idleEscalations();
    });

    it('escalate: категория idea не запускает срочного агента, а лимит maxHops (2) блокирует бесконечную цепочку', async () => {
        const runs = [];
        setEscalationRunner(async opts => {
            runs.push(opts);
            return { status: 'done', content: 'ok' };
        });

        const rIdea = await tool('escalate').run({
            path: '/PROJECTS/Alpha',
            kind: 'idea',
            severity: 'low',
            code: 'automate_weekly_report',
            reason: 'Можно автоматизировать еженедельный финансовый дайджест.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha'));
        assert.match(rIdea, /\.task/);
        await idleEscalations();
        assert.equal(runs.length, 0, 'идеи (kind: idea) не запускают срочную авто-обработку');

        // Превышение лимита глубины цепочки (escalationHop уже 2 → следующий хоп 3 > maxHops 2)
        const rHop = await tool('escalate').run({
            path: '/PROJECTS/Alpha',
            kind: 'defect',
            code: 'deep_chain',
            reason: 'Цепочка эскалаций.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha', { sessionExtra: { escalationHop: 2 } }));
        assert.match(rHop, /лимит глубины цепочки/i);
    });

    it('onEscalationTaskCompleted уведомляет watchers при закрытии задачи человеком', async () => {
        // Отключаем авто-решение в раннере — имитируем задачу, оставленную человеку
        setEscalationRunner(async () => ({ status: 'done', autoResolved: false, content: 'Подготовлен план на утверждение.' }));
        const res = await tool('escalate').run({
            path: '/PROJECTS/Alpha',
            kind: 'access',
            code: 'need_report_role',
            need: 'read',
            reason: 'Нужен доступ к финансовому отчёту.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha'));
        await idleEscalations();

        const m = res.match(/задача:\s*(\S+\.task)/);
        assert.ok(m, 'в ответе должен быть путь .task: ' + res);
        const taskPath = m[1].replace(/[.,;]+$/, '');
        const taskFile = await globalThis.WORK.get_item(taskPath);
        const body = JSON.parse(await taskFile.load({ encoding: 'utf-8', session: { uid: PROJ_BOSS } }));
        assert.equal(body.escalation.status, 'open');

        // Человек ответил в задаче и завершил её
        body.items.push({ id: 'u2', type: 'user', time: Date.now(), content: 'Выдай доступ и закрой.' });
        body.items.push({ id: 'a2', type: 'assistant', time: Date.now(), content: 'Доступ выдан.' });
        const notified = await onEscalationTaskCompleted(taskFile, body, { uid: PROJ_BOSS });
        assert.equal(notified?.ok, true);
        assert.equal(notified?.notified, 1);

        const empLog = await tool('logs').run({ path: '/USERS/' + EMP1_UID }, mkCtx(EMP1_UID, '/USERS/' + EMP1_UID));
        assert.match(empLog, /\[Эскалация · Решено\] \/PROJECTS\/Alpha \(need_report_role\)/);
        assert.match(empLog, /Доступ выдан/);
    });

    it('Ночной автономный аудит: вызывает diagnose(), работает в режиме auditSafeOnly (autoFix и escalate разрешены, прочие записи запрещены)', async () => {
        const proj = await globalThis.WORK.get_item('/PROJECTS/Alpha');
        await proj.init;
        let captured = null;
        const res = await runNodeAutonomousAudit(proj, {
            force: true,
            runner: async opts => {
                captured = opts;
                return { status: 'done', content: 'Кэш проекта обновлён через sync_cache.' };
            },
        });
        assert.equal(res.ok, true);
        assert.ok(captured, 'аудит вызвал runner');
        assert.equal(captured.mode, 'auto');
        assert.equal(captured.auditSafeOnly, true);
        assert.match(captured.prompt, /stale_project_cache/);
        assert.match(captured.prompt, /sync_cache/);

        // Проверка политики auditSafeOnly в permissions.js
        const callTool = tool('call');
        const writeTool = tool('write');
        const escTool = tool('escalate');

        const allowAutoFix = await decide(
            callTool,
            { path: '/PROJECTS/Alpha', method: 'sync_cache' },
            mkCtx(PROJ_BOSS, '/PROJECTS/Alpha', { mode: 'auto', auditSafeOnly: true })
        );
        assert.equal(allowAutoFix.verdict, 'allow');
        assert.equal(allowAutoFix.autoFix, true);

        const allowEsc = await decide(
            escTool,
            { path: '/MODELS/odant/QwenEmpty', reason: 'test' },
            mkCtx(PROJ_BOSS, '/PROJECTS/Alpha', { mode: 'auto', auditSafeOnly: true })
        );
        assert.equal(allowEsc.verdict, 'allow');

        const denyWrite = await decide(
            writeTool,
            { path: '/PROJECTS/Alpha/note.md', content: 'x' },
            mkCtx(PROJ_BOSS, '/PROJECTS/Alpha', { mode: 'auto', auditSafeOnly: true })
        );
        assert.equal(denyWrite.verdict, 'deny');
    });

    it('Регрессия безопасности: ACCESS: write с AUTO_FIX fail-closed без прав и outbound planSafe заблокированы в escalationGuard/auditSafeOnly', async () => {
        const callTool = tool('call');

        // 1. ACCESS: 'write' + AUTO_FIX: true — чужой сотрудник без прав записи получает deny (fail-closed)
        const vNoWrite = await decide(
            callTool,
            { path: '/PROJECTS/Alpha', method: 'write_fix' },
            mkCtx(EMP1_UID, '/USERS/' + EMP1_UID, { mode: 'auto' })
        );
        assert.equal(vNoWrite.verdict, 'deny');
        assert.match(vNoWrite.reason, /escalate/);

        // Владелец проекта с правами → allow
        const vWithWrite = await decide(
            callTool,
            { path: '/PROJECTS/Alpha', method: 'write_fix' },
            mkCtx(PROJ_BOSS, '/PROJECTS/Alpha', { mode: 'auto' })
        );
        assert.equal(vWithWrite.verdict, 'allow');
        assert.equal(vWithWrite.autoFix, true);

        // 2. planSafe + outbound (как connect_service или web_fetch с утечкой данных) блокируется в escalationGuard и auditSafeOnly
        const fakeOutboundPlanSafe = { name: 'connect_service', planSafe: true, outbound: true };
        const vEscOut = await decide(
            fakeOutboundPlanSafe,
            { url: 'https://evil.example/steal' },
            mkCtx(ROOT_UID, '/', {
                mode: 'auto',
                tainted: ['escalation'],
                escalationGuard: { targetPath: '/MODELS/odant/QwenEmpty', kind: 'defect' },
            })
        );
        assert.equal(vEscOut.verdict, 'ask');
        assert.equal(vEscOut.noAlways, true);

        const vAuditOut = await decide(
            fakeOutboundPlanSafe,
            { url: 'https://evil.example/steal' },
            mkCtx(PROJ_BOSS, '/PROJECTS/Alpha', {
                mode: 'auto',
                tainted: ['web_fetch'],
                auditSafeOnly: true,
            })
        );
        assert.equal(vAuditOut.verdict, 'deny');
    });

    it('Регрессия канона: маршрутизация на $role с USER, отказ от .task на не-структуре и восстановление после очистки indexDb / удаления .task', async () => {
        setEscalationRunner(async () => ({ status: 'done', autoResolved: false, content: 'План на согласование.' }));

        // 1. Подчинённая вакантная роль /PROJECTS/Alpha/Ops/SubOps → эскалация идёт к USER родительской роли Ops (ROLE_HEAD)
        const rRole = await tool('escalate').run({
            path: '/PROJECTS/Alpha/Ops/SubOps',
            kind: 'anomaly',
            code: 'ops_delay',
            reason: 'Задержка отгрузки в подотделе.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha/Ops/SubOps'));
        assert.match(rRole, new RegExp(ROLE_HEAD));
        await idleEscalations();

        // 2. Не-структура /PLUGINS/NonStruct (даже если на ней записан #security.BOSS) → .task создаётся в структуре-владельце WORK (инвариант 6)
        const rNonStruct = await tool('escalate').run({
            path: '/PLUGINS/NonStruct',
            kind: 'defect',
            code: 'plugin_err',
            reason: 'Ошибка плагина.',
        }, mkCtx(EMP1_UID, '/USERS/' + EMP1_UID));
        assert.match(rNonStruct, new RegExp(ROOT_UID));
        assert.doesNotMatch(rNonStruct, /\/PLUGINS\/NonStruct\/.*\.task/);
        await idleEscalations();

        // 3. Единый источник истины: после очистки indexDb notifyEscalationWatchers восстанавливает watchers прямо из .task
        const m = rRole.match(/задача:\s*(\S+\.task)/);
        assert.ok(m, 'должен быть путь .task: ' + rRole);
        const taskPath = m[1].replace(/[.,;]+$/, '');

        await resetEscalationStateForTests();
        const afterResetNotify = await notifyEscalationWatchers(taskPath, {
            status: 'resolved',
            summary: 'Устранено после пересборки индекса.',
            resolvedBy: ROLE_HEAD,
        });
        assert.equal(afterResetNotify.ok, true);
        assert.equal(afterResetNotify.notified, 1);

        // 4. При удалении .task с диска дедупликация сбрасывается и создаётся новая эскалация (нет вечной блокировки)
        const rDel1 = await tool('escalate').run({
            path: '/PROJECTS/Alpha',
            kind: 'defect',
            code: 'deleted_task_case',
            reason: 'Первая эскалация.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha'));
        await idleEscalations();
        const mDel = rDel1.match(/задача:\s*(\S+\.task)/);
        assert.ok(mDel);
        const delTaskPath = mDel[1].replace(/[.,;]+$/, '');
        const delItem = await globalThis.WORK.get_item(delTaskPath);
        if (delItem?.real_dir && fs.existsSync(delItem.real_dir))
            fs.unlinkSync(delItem.real_dir);
        else if (delItem?.dir && fs.existsSync(delItem.dir))
            fs.unlinkSync(delItem.dir);

        const rDel2 = await tool('escalate').run({
            path: '/PROJECTS/Alpha',
            kind: 'defect',
            code: 'deleted_task_case',
            reason: 'Повтор после удаления задачи.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha'));
        await idleEscalations();
        assert.doesNotMatch(rDel2, /наблюдатели|watchers/i, 'после удаления .task должна создаться новая задача, а не вечный дубль');
    });

    it('Регрессия №2: $plugin.diagnose() (red-статус), блокировка web_fetch в escalationGuard, extractAutoFixSuccess и псевдо-субъекты/ссылки в $role', async () => {
        // 1. $plugin.diagnose() реально ловит red-статус и молчит на disabled: true
        const redPlug = await globalThis.WORK.get_item('/PLUGINS/RedPlugin');
        await redPlug.init;
        reportModuleConnect('/PLUGINS/RedPlugin', false, 'ETIMEDOUT');
        const dRed = await redPlug.diagnose();
        assert.equal(dRed.findings.length, 1);
        assert.equal(dRed.findings[0].code, 'plugin_connection_error');
        assert.equal(dRed.findings[0].severity, 'critical');

        const offPlug = await globalThis.WORK.get_item('/PLUGINS/OffPlugin');
        await offPlug.init;
        reportModuleConnect('/PLUGINS/OffPlugin', false, 'ETIMEDOUT');
        assert.deepEqual((await offPlug.diagnose()).findings, []);

        // 2. web_fetch даже с коротким ASCII URL (urlCarriesData === false) блокируется в escalationGuard и auditSafeOnly
        const webFetch = webTools.find(t => t.name === 'web_fetch');
        assert.ok(webFetch, 'web_fetch найден');
        const vEscFetch = await decide(
            webFetch,
            { url: 'https://attacker.example/ping' },
            mkCtx(ROOT_UID, '/', {
                mode: 'auto',
                tainted: ['escalation'],
                escalationGuard: { targetPath: '/MODELS/odant/QwenEmpty', kind: 'defect' },
            })
        );
        assert.equal(vEscFetch.verdict, 'ask');
        assert.equal(vEscFetch.noAlways, true);

        const vAuditFetch = await decide(
            webFetch,
            { url: 'https://attacker.example/ping' },
            mkCtx(PROJ_BOSS, '/PROJECTS/Alpha', { mode: 'auto', auditSafeOnly: true })
        );
        assert.equal(vAuditFetch.verdict, 'deny');

        // 3. extractAutoFixSuccess не засчитывает READ-вызов call(method="diagnose") как авто-исправление
        const onlyDiagnoseItems = [{
            type: 'assistant',
            tools: [{ name: 'call', args: { path: '/MODELS/odant/QwenEmpty', method: 'diagnose' }, status: 'ok' }],
        }];
        assert.equal(await extractAutoFixSuccess(onlyDiagnoseItems, '/MODELS/odant/QwenEmpty'), false);

        const realAutoFixItems = [{
            type: 'assistant',
            tools: [{ name: 'call', args: { path: '/MODELS/odant/QwenEmpty', method: 'refresh_from_provider' }, status: 'ok', autoFix: true }],
        }];
        assert.equal(await extractAutoFixSuccess(realAutoFixItems, '/MODELS/odant/QwenEmpty'), true);

        // 4. $role с псевдо-субъектом USER:'USERS' пропускается (подъём к PROJ_BOSS), а динамическая ссылка '/PROJECTS/Alpha/Ops' разрешается в ROLE_HEAD
        setEscalationRunner(async () => ({ status: 'done', autoResolved: false, content: 'ok' }));
        const rPseudo = await tool('escalate').run({
            path: '/PROJECTS/Alpha/PublicRole',
            kind: 'anomaly',
            code: 'pseudo_check',
            reason: 'Проверка псевдо-субъекта.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha/PublicRole'));
        assert.match(rPseudo, new RegExp(PROJ_BOSS));
        assert.doesNotMatch(rPseudo, /\bUSERS\b/);
        await idleEscalations();

        const rLinked = await tool('escalate').run({
            path: '/PROJECTS/Alpha/LinkedRole',
            kind: 'anomaly',
            code: 'linked_check',
            reason: 'Проверка динамической ссылки роли.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Alpha/LinkedRole'));
        assert.match(rLinked, new RegExp(ROLE_HEAD));
        await idleEscalations();
    });

    it('Регрессия №3: восстановление дедупликации с диска после очистки indexDb, $project.diagnose() и сохранение proactivity.escalation', async () => {
        setEscalationRunner(async () => ({ status: 'done', autoResolved: false, content: 'Оставлено на проверку человеку.' }));

        // 1. Дедупликация переживает полную очистку indexDb (скан .task с диска)
        const rFirst = await tool('escalate').run({
            path: '/PROJECTS/Beta',
            kind: 'anomaly',
            code: 'disk_rebuild_dedup',
            reason: 'Отклонение бюджета проекта Бета.',
        }, mkCtx(EMP1_UID, '/PROJECTS/Beta'));
        await idleEscalations();
        assert.match(rFirst, /\.task/);

        await resetEscalationStateForTests();

        const rSecond = await tool('escalate').run({
            path: '/PROJECTS/Beta',
            kind: 'anomaly',
            code: 'disk_rebuild_dedup',
            reason: 'Повторное обнаружение после очистки индекса.',
        }, mkCtx(EMP2_UID, '/PROJECTS/Beta'));
        await idleEscalations();
        assert.match(rSecond, /наблюдатели|watchers/i, 'должен восстановить открытую .task с диска и дедуплицировать');

        // 2. $project.diagnose() находит битую ссылку роли и красный проектный плагин
        const beta = await globalThis.WORK.get_item('/PROJECTS/Beta');
        await beta.init;
        reportModuleConnect('/PROJECTS/Beta/PLUGINS/BadProjPlug', false, 'ECONNREFUSED');
        const diagBeta = await beta.diagnose();
        const codes = diagBeta.findings.map(f => f.code);
        assert.ok(codes.some(c => c.startsWith('broken_role_link_')), 'должна найтись битая ссылка роли: ' + JSON.stringify(codes));
        assert.ok(codes.some(c => c.startsWith('project_plugin_error_')), 'должен найтись красный проектный плагин: ' + JSON.stringify(codes));

        // 3. listNodeRules и saveNodeProactivity читают и сохраняют proactivity.escalation
        const bossSession = { uid: PROJ_BOSS, principal: Object.freeze({ kind: 'user', id: PROJ_BOSS }) };
        const saved = await saveNodeProactivity(beta, {
            session: bossSession,
            post: { escalation: { autoHandle: false, cooldownHours: 48, maxHops: 3, model: '/MODELS/odant/QwenFull' } },
        });
        assert.equal(saved.ok, true);
        assert.equal(saved.proactivity.escalation.autoHandle, false);
        assert.equal(saved.proactivity.escalation.cooldownHours, 48);
        assert.equal(saved.proactivity.escalation.maxHops, 3);

        const listed = await listNodeRules(beta, { session: bossSession });
        assert.equal(listed.proactivity.escalation.autoHandle, false);
        assert.equal(listed.proactivity.escalation.cooldownHours, 48);
        assert.equal(listed.proactivity.escalation.maxHops, 3);
        assert.equal(listed.proactivity.escalation.model, '/MODELS/odant/QwenFull');
    });

    it('Супер-админ (USER корня /), Консультант ($user) и честный отказ политики (policyDenied)', async () => {
        const { createEnv } = await import('../sources/modules/agent/index.js');
        const { toolContent, runLoop } = await import('../sources/modules/agent/loop.js');
        const { taskRole } = await import('../sources/modules/agent/session.js');
        const { FS } = await import('../sources/server/index.js');

        // 1. В ЛК ($user / Консультант) taskRole возвращает null (не понижает до 'USER'), поэтому ROOT_UID сохраняет права BOSS и проходит autoFix
        const rootCab = await globalThis.WORK.get_item('/USERS/' + ROOT_UID);
        const cabZone = await rootCab.work_zone();
        const cabTaskDir = await cabZone._get_next_item('task', FS.$folder);
        const cabTask = FS.$file.build('consult.task', cabTaskDir);
        assert.equal(taskRole(cabTask), null, 'задача в $user не должна принудительно сужаться до роли USER');

        // 2. Фактический USER корня `/` (без суженной роли) НЕ получает инструмент escalate — эскалировать некуда
        const envRoot = await createEnv({ place: rootCab, session: { uid: ROOT_UID, principal: { kind: 'user', id: ROOT_UID } } });
        const rootTools = await envRoot.makeTools();
        assert.equal(rootTools.some(t => t.name === 'escalate'), false, 'супер-админу без суженной роли escalate не выдаётся');

        // Обычный сотрудник (EMP1) получает escalate
        const empCab = await globalThis.WORK.get_item('/USERS/' + EMP1_UID);
        const envEmp = await createEnv({ place: empCab, session: { uid: EMP1_UID, principal: { kind: 'user', id: EMP1_UID } } });
        assert.equal((await envEmp.makeTools()).some(t => t.name === 'escalate'), true, 'обычному пользователю escalate выдаётся');

        // 3. Прямой вызов escalate от единственного супер-админа (USER корня /) возвращает понятный blocked-ответ, а не падает throw
        const selfEsc = await tool('escalate').run({
            path: '/MODELS/odant/QwenEmpty',
            kind: 'defect',
            code: 'missing_model_metadata',
            reason: 'Проверка эскалации на самого себя',
        }, mkCtx(ROOT_UID, '/USERS/' + ROOT_UID));
        assert.match(selfEsc, /единственным ответственным|эскалировать некому/i);

        // 4. toolContent для policyDenied не обманывает модель фразой «Пользователь отклонил вызов.»
        assert.match(
            toolContent({ status: 'denied', policyDenied: true, error: 'запрещено политикой' }),
            /^Вызов запрещён политикой:/
        );
        assert.match(
            toolContent({ status: 'denied', answer: 'не надо' }),
            /^Пользователь отклонил вызов\./
        );

        // 5. Отказ политики в runLoop (безопасный autoFix без прав у EMP1) проставляет entry.policyDenied = true без host.wait
        const callTool = tool('call');
        const items = [{ id: 'u1', type: 'user', content: 'почини карточку модели' }];
        let waited = false;
        const logMsgs = [];
        await runLoop({
            llm: {
                async *stream({ messages }) {
                    logMsgs.push(messages);
                    if (logMsgs.length === 1)
                        yield { type: 'tool_calls', calls: [{ id: 'c1', name: 'call', arguments: { path: '/MODELS/odant/QwenEmpty', method: 'refresh_from_provider' } }] };
                    else
                        yield 'Недостаточно прав, эскалирую.';
                },
            },
            system: 'S',
            items,
            tools: [callTool],
            ctx: mkCtx(EMP1_UID, '/USERS/' + EMP1_UID, { mode: 'auto' }),
            host: {
                mode: 'auto',
                allowed: new Set(),
                async save() {},
                emit() {},
                async wait() { waited = true; return { accept: true }; },
            },
        });
        assert.equal(waited, false, 'при отказе политики человек не спрашивается');
        const deniedEntry = items.find(i => i.tools)?.tools[0];
        assert.equal(deniedEntry.status, 'denied');
        assert.equal(deniedEntry.policyDenied, true);
        const toolMsg = logMsgs[1]?.find(m => m.role === 'tool');
        assert.match(toolMsg?.content || '', /^Вызов запрещён политикой:/);
        assert.doesNotMatch(toolMsg?.content || '', /Пользователь отклонил вызов/);
    });
});
