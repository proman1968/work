/**
 * Advisor-паттерн (агент предлагает новые узлы/роли/автоматизации/навыки) и реестр навыков организации.
 * Покрывает: normalizeAdvisor, advisor в escalate/задаче/промпте, карточку решения (детерминированная
 * установка advisor-навыка после «Принять» без LLM), listOrgSkillsRegistry (корень, проекты, ядро),
 * transferNodeSkill (BOSS раздела), право доступа и отказ при отсутствии навыка у источника.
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
    createOrAttachEscalation, decideEscalation, normalizeAdvisor, setEscalationRunner, idleEscalations, resetEscalationStateForTests,
} from '../sources/modules/agent/escalations.js';
import {
    listOrgSkillsRegistry, transferNodeSkill, installNodeSkillFromSource,
} from '../sources/modules/agent/node-rules.js';
import { closeBaseDb } from '../sources/data/db.js';
import { indexDb, closeIndexDb } from '../sources/host/index-db.js';
import { escalate } from '../sources/modules/agent/tools/work/access.js';

const ROOT_UID = 'ROOTBOSS00000001';
const ALPHA_BOSS = 'ALPHABOSS00000001';
const BETA_BOSS = 'BETABOSS00000001';
const EMP_UID = 'EMPLOYEE00000001';

function writeMk(p, data) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data, 'utf-8');
}

describe('Advisor-предложения и реестр навыков организации', () => {
    let tmp, root, prevCwd;

    before(async () => {
        prevCwd = process.cwd();
        const tempRoot = path.join(process.env.TEMP || os.tmpdir(), 'opencode');
        await fsp.mkdir(tempRoot, { recursive: true });
        tmp = await fsp.mkdtemp(path.join(tempRoot, 'advisor-registry-'));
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
        for (const [uid, label] of [[ROOT_UID, 'Админ'], [ALPHA_BOSS, 'Босс Альфы'], [BETA_BOSS, 'Босс Беты'], [EMP_UID, 'Сотрудник']])
            writeMk(path.join(root, `USERS/${uid}/$user/class.js`), `export default { label: '${label}', isUser: true }`);
        writeMk(path.join(root, 'PROJECTS/$domain/class.js'), `export default { label: 'Проекты' }`);
        writeMk(path.join(root, 'PROJECTS/Alpha/$project/class.js'), `export default { label: 'Альфа', isProject: true, db: true, '#security': { BOSS: '${ALPHA_BOSS}' } }`);
        writeMk(path.join(root, 'PROJECTS/Beta/$project/class.js'), `export default { label: 'Бета', isProject: true, db: true, '#security': { BOSS: '${BETA_BOSS}' } }`);

        // Навыки: собственный навык проекта Альфа, навык корня и общий навык ядра
        writeMk(path.join(root, 'PROJECTS/Alpha/$project/ai/skills/stock-check/SKILL.md'),
            '---\nname: stock-check\ndescription: Проверка остатков склада перед отгрузкой\n---\n# Проверка остатков\nСверь остаток по классу и предупреди об отрицательном.\n');
        writeMk(path.join(root, 'PROJECTS/Alpha/$project/ai/skills/invoice-check/SKILL.md'),
            '---\nname: invoice-check\ndescription: Сверка счёта с заказом\n---\n# Сверка счёта\nСравни суммы счёта и заказа.\n');
        writeMk(path.join(root, '$server/ai/skills/root-check/SKILL.md'),
            '---\nname: root-check\ndescription: Общекорневая проверка сервера\n---\n# Корневая проверка\nПроверь журнал ошибок.\n');
        writeMk(path.join(root, '$server/$folder/$class/ai/skills/engine-check/SKILL.md'),
            '---\nname: engine-check\ndescription: Навык общего слоя ядра\n---\n# Слой ядра\nОбщий рецепт для всех точек.\n');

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
        await closeBaseDb('/PROJECTS/Beta').catch(() => {});
        await closeBaseDb('').catch(() => {});
        try { await closeIndexDb(); } catch { /* ignore */ }
        process.chdir(prevCwd);
        for (let i = 0; i < 30; i++) {
            try { await fsp.rm(tmp, { recursive: true, force: true }); return; }
            catch { await new Promise(r => setTimeout(r, 80)); }
        }
    });

    const ctxOf = (uid, placePath = '/PROJECTS/Beta') => ({
        session: { uid, principal: Object.freeze({ kind: 'user', id: uid }) },
        place: { path: placePath },
        host: { mode: 'auto', allowed: new Set() },
    });
    const fullWarming = {
        evidence: [{ fact: 'В Альфе навык stock-check применяется 12 раз за месяц', source: '/PROJECTS/Alpha query' }],
        estimate: { benefit: 'меньше ошибок отгрузки', risk: 'низкий', cost: '5 минут' },
        verification: 'ошибки отгрузки < 1 за неделю',
        rollback: 'удалить навык из /PROJECTS/Beta/$project/ai/skills/stock-check',
    };

    it('normalizeAdvisor: тип, название, шаги; навык по skillId; мусор — null', () => {
        const a = normalizeAdvisor({ type: 'role', title: 'Логист', steps: ['создать роль', 'назначить BOSS'], targetPath: '/PROJECTS/Beta' });
        assert.equal(a.type, 'role');
        assert.equal(a.title, 'Логист');
        assert.deepEqual(a.steps, ['создать роль', 'назначить BOSS']);
        const s = normalizeAdvisor({ type: 'skill', skillId: 'stock-check', fromPath: '/PROJECTS/Alpha' });
        assert.equal(s.type, 'skill');
        assert.equal(s.title, 'stock-check');
        assert.equal(s.skillId, 'stock-check');
        assert.equal(normalizeAdvisor(null), null);
        assert.equal(normalizeAdvisor({}), null);
        assert.equal(normalizeAdvisor({ type: 'что-то', title: 'Идея' }).type, 'process', 'неизвестный тип → process');
    });

    it('escalate: схема инструмента содержит поле advisor (node/role/automation/skill/process)', () => {
        const props = escalate.parameters.properties;
        assert.ok(props.advisor, 'поле advisor в схеме');
        assert.deepEqual(props.advisor.properties.type.enum, ['node', 'role', 'automation', 'skill', 'process']);
        assert.ok(props.advisor.properties.skillId && props.advisor.properties.fromPath && props.advisor.properties.steps);
        assert.match(escalate.description, /Advisor/i);
    });

    it('реестр организации: корень, проекты и слой ядра; isSelf для текущего раздела', async () => {
        const alpha = await globalThis.WORK.get_item('/PROJECTS/Alpha');
        const beta = await globalThis.WORK.get_item('/PROJECTS/Beta');
        const regAlpha = await listOrgSkillsRegistry(alpha, { session: { uid: ALPHA_BOSS } });
        const ids = regAlpha.items.map(i => `${i.nodePath}|${i.kind}|${i.id}`);
        assert.ok(ids.includes('/PROJECTS/Alpha|skill|stock-check'), 'навык своего раздела');
        assert.ok(ids.includes('/|skill|root-check'), 'навык корня');
        assert.ok(ids.includes('/$server/$folder/$class|skill|engine-check'), 'навык слоя ядра');
        assert.equal(regAlpha.items.find(i => i.id === 'stock-check').isSelf, true, 'свой навык помечен isSelf');
        assert.equal(regAlpha.items.find(i => i.id === 'root-check').isSelf, false);

        const regBeta = await listOrgSkillsRegistry(beta, { session: { uid: BETA_BOSS } });
        assert.ok(regBeta.items.some(i => i.id === 'stock-check' && i.nodePath === '/PROJECTS/Alpha' && i.nodeLabel === 'Альфа'), 'Бета видит навык Альфы в реестре');
        assert.equal(regBeta.items.filter(i => i.nodePath === '/PROJECTS/Beta').length, 0, 'у Беты ещё нет своих навыков');
        assert.equal(regBeta.items.some(i => i.isSelf), false);
    });

    it('transferNodeSkill: BOSS раздела переносит навык в свой узел (согласование — его действие)', async () => {
        const beta = await globalThis.WORK.get_item('/PROJECTS/Beta');
        const res = await transferNodeSkill(beta, {
            session: { uid: BETA_BOSS, principal: { kind: 'user', id: BETA_BOSS } },
            post: { skillId: 'stock-check', fromPath: '/PROJECTS/Alpha' },
        });
        assert.equal(res.ok, true);
        assert.equal(res.installed, true);
        assert.equal(res.skillId, 'stock-check');
        const dest = path.join(root, 'PROJECTS/Beta/$project/ai/skills/stock-check/SKILL.md');
        assert.ok(fs.existsSync(dest), 'файл навыка установлен в метапапку раздела');
        const raw = fs.readFileSync(dest, 'utf-8');
        assert.match(raw, /name:\s*stock-check/, 'frontmatter сохраняет имя');
        assert.match(raw, /Сверь остаток/, 'тело навыка перенесено');

        const regBeta = await listOrgSkillsRegistry(beta, { session: { uid: BETA_BOSS } });
        assert.ok(regBeta.items.some(i => i.id === 'stock-check' && i.nodePath === '/PROJECTS/Beta' && i.isSelf), 'навык появился в реестре Беты');

        await assert.rejects(() => transferNodeSkill(beta, {
            session: { uid: EMP_UID, principal: { kind: 'user', id: EMP_UID } },
            post: { skillId: 'stock-check', fromPath: '/PROJECTS/Alpha' },
        }), /Доступ запрещён|запрещ/, 'рядовой сотрудник не может передавать навыки');
        await assert.rejects(() => transferNodeSkill(beta, {
            session: { uid: BETA_BOSS, principal: { kind: 'user', id: BETA_BOSS } },
            post: { skillId: 'no-such-skill', fromPath: '/PROJECTS/Alpha' },
        }), /не найден/, 'отсутствующий навык у источника — ошибка');
        await assert.rejects(() => installNodeSkillFromSource(beta, { skillId: 'stock-check', fromPath: '/PROJECTS/Beta' }), /уже в этом разделе/);
    });

    it('Advisor-навык из эскалации: карточка у BOSS цели, accept устанавливает навык без LLM, reject — нет', async () => {
        const before = fs.existsSync(path.join(root, 'PROJECTS/Beta/$project/ai/skills/invoice-check/SKILL.md'));
        assert.equal(before, false);
        const esc = await createOrAttachEscalation({
            path: '/PROJECTS/Beta',
            kind: 'idea',
            code: 'skill-share:invoice-check',
            reason: 'В Альфе есть проверенный навык сверки счёта — нужен и Бете',
            ...fullWarming,
            advisor: { type: 'skill', skillId: 'invoice-check', fromPath: '/PROJECTS/Alpha' },
            ctx: ctxOf(EMP_UID, '/PROJECTS/Beta'),
        });
        assert.equal(esc.maturity, 'ready');
        assert.ok(esc.inboxId, 'BOSS Беты уведомлён');

        // Тело задачи: advisor сохранён, промпт содержит Advisor-блок
        const taskItem = await globalThis.WORK.get_item(esc.taskPath);
        assert.ok(taskItem, 'задача эскалации создана: ' + esc.taskPath);
        const body = JSON.parse(await taskItem.load({ encoding: 'utf-8' }));
        assert.equal(body.escalation.advisor.type, 'skill');
        assert.equal(body.escalation.advisor.skillId, 'invoice-check');
        assert.equal(body.escalation.advisor.fromPath, '/PROJECTS/Alpha');
        assert.match(body.items[0].content, /Advisor-предложение/, 'промпт содержит advisor-блок');

        // accept: BOSS Беты принимает → навык установлен детерминированно, агент не запускается
        let runnerCalls = 0;
        setEscalationRunner(async () => { runnerCalls++; return { status: 'done', content: 'ok', items: [] }; });
        const res = await decideEscalation({
            dedupKey: esc.dedupKey,
            decision: 'accept',
            session: { uid: BETA_BOSS, principal: { kind: 'user', id: BETA_BOSS } },
        });
        assert.equal(res.status, 'approved');
        assert.equal(res.installedSkill?.skillId, 'invoice-check');
        await idleEscalations();
        assert.equal(runnerCalls, 0, 'для advisor-навыка LLM-агент не нужен');
        const dest = path.join(root, 'PROJECTS/Beta/$project/ai/skills/invoice-check/SKILL.md');
        assert.ok(fs.existsSync(dest), 'навык установлен после «Принять»');
        assert.match(fs.readFileSync(dest, 'utf-8'), /Сравни суммы счёта и заказа/);

        // reject: причина → навык не установлен
        const esc2 = await createOrAttachEscalation({
            path: '/PROJECTS/Beta',
            kind: 'idea',
            code: 'skill-share:root-check',
            reason: 'Проверка сервера нужна и Бете',
            ...fullWarming,
            advisor: { type: 'skill', skillId: 'root-check', fromPath: '/' },
            ctx: ctxOf(EMP_UID, '/PROJECTS/Beta'),
        });
        const rej = await decideEscalation({
            dedupKey: esc2.dedupKey,
            decision: 'reject',
            reason: 'Не сейчас',
            session: { uid: BETA_BOSS, principal: { kind: 'user', id: BETA_BOSS } },
        });
        assert.equal(rej.status, 'rejected');
        assert.equal(fs.existsSync(path.join(root, 'PROJECTS/Beta/$project/ai/skills/root-check/SKILL.md')), false, 'отклонённый навык не установлен');
    });

    it('Advisor-предложение иного типа (role): промпт с шагами и advisor в индексе эскалаций', async () => {
        const esc = await createOrAttachEscalation({
            path: '/PROJECTS/Beta',
            kind: 'idea',
            code: 'advisor:logistics-role',
            reason: 'Доставка стоит без ответственного',
            ...fullWarming,
            advisor: { type: 'role', title: 'Логист', targetPath: '/PROJECTS/Beta', steps: ['создать роль Логист', 'назначить BOSS'] },
            ctx: ctxOf(EMP_UID, '/PROJECTS/Beta'),
        });
        assert.equal(esc.maturity, 'ready');
        const taskItem = await globalThis.WORK.get_item(esc.taskPath);
        const body = JSON.parse(await taskItem.load({ encoding: 'utf-8' }));
        assert.equal(body.escalation.advisor.type, 'role');
        assert.equal(body.escalation.advisor.title, 'Логист');
        assert.deepEqual(body.escalation.advisor.steps, ['создать роль Логист', 'назначить BOSS']);
        assert.match(body.items[0].content, /Advisor-предложение \(новую роль\): «Логист»/);
        assert.match(body.items[0].content, /- создать роль Логист/);
        const d = await indexDb();
        const row = d.prepare('SELECT plan_json FROM agent_escalations WHERE dedup_key = ?').get(esc.dedupKey);
        assert.equal(JSON.parse(row.plan_json).advisor.title, 'Логист', 'advisor сохранён в индексе (plan_json)');
    });
});
