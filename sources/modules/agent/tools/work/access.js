/**
 * Права WORK: access, assign, escalate.
 * Тела — из прежнего tools/work.js (байт-в-байт); общие вызовы — ./common.js.
 */
import { absPath, mustItem, classOf, callAs, resolvePeople } from './common.js';
import { isAccessDenied } from '../../util.js';
import { createOrAttachEscalation } from '../../escalations.js';
import { FS } from '../../../../server/index.js';
import { isOpenToGuests } from '../../../../server/access/workplaces.js';

export const access = {
        name: 'access',
        readonly: true,
        description: 'Права на элемент WORK: область (зона роли / система / лента / секреты), какие роли точки его читают и меняют, кто назначен на эти роли (локально и сверху), твои роли здесь. Для аудита доступа и объяснения отказов.',
        parameters: {
            type: 'object',
            properties: { path: { type: 'string', description: 'WORK-путь элемента (по умолчанию место задачи)' } },
        },
        async run(args, ctx) {
            const item = await mustItem(args.path, ctx);
            const target = Array.isArray(item) ? item.at(-1) : item;
            const point = target instanceof FS.$class ? target : classOf(target);
            if (!point)
                throw new Error('access: нет класса-владельца');
            await callAs(point, 'assertAccess', {}, ctx).catch(e => { if (isAccessDenied(e)) throw e; });
            const { POLICY } = FS.$class;
            await point.init;
            const declared = await point.declared_roles;
            const area = point.areaOf(target);
            const rows = [];
            for (const [id, role] of Object.entries(declared)) {
                const local = point._roleIds(id, declared).filter(u => u !== 'GUESTS');
                const inherited = [];
                if (POLICY.isSystemRole(id))
                    for (let p = point.$parent; p; p = p.$parent)
                        if (p instanceof FS.$class) {
                            await p.init;
                            const pd = p._declaredRolesSync();
                            if (pd[id])
                                inherited.push(...p._roleIds(id, pd).map(u => u + ' (из ' + (p.path || '/') + ')'));
                        }
                rows.push({
                    role: id, label: role.label, system: POLICY.isSystemRole(id),
                    principals: role.principals,
                    read: POLICY.canRead(role, area, { logsContainer: !(target instanceof FS.$file) }),
                    change: POLICY.canWrite(role, area, { local: true, executable: POLICY.isExecutablePath(target.path, point.path) }),
                    assigned: local, inherited,
                });
            }
            const readRoles = async (targetPoint) => typeof targetPoint.roles === 'function'
                ? targetPoint.roles({ session: ctx?.session })
                : FS.$class.prototype.roles.call(targetPoint, { session: ctx?.session });
            const open = isOpenToGuests(point.DATA?.['#security']);
            return JSON.stringify({
                path: target.path, point: point.path || '/', area,
                openToAll: open || undefined,
                yourRoles: await readRoles(point),
                roles: rows,
                note: 'Плюс видят: WORK BOSS (всё), владельцы лент с записью пути. Системные пути /$server, /sources, /oda видны всем.',
            }, null, 1);
        },
    };

export const assign = {
        name: 'assign',
        risk: 'write',
        outbound: true, // смена прав доступа после чтения внешнего содержимого — только с подтверждением (taint.js)
        target: args => absPath(String(args?.path || '') + '/class.js', null),
        description: 'Назначить/снять BOSS (руководителя корня/проекта/роли) и USERS (исполнителей роли) и делегированные LINKS на узле роли. Требует прав вышестоящего BOSS; собственный BOSS роли может менять только USERS своей роли.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь узла структуры (проекта, роли или корня)' },
                role: { type: 'string', description: 'BOSS или USERS (или объявленная роль класса)' },
                links: { type: 'array', items: { type: 'object' }, description: '[{ id, access: "none"|"read"|"write"|"create"|"delete", scope? }] (для роли)' },
                add: { type: 'array', items: { type: 'string' }, description: 'Кого назначить (uid, ФИО, USERS, GUESTS)' },
                remove: { type: 'array', items: { type: 'string' }, description: 'Кого снять' },
            },
            required: ['path'],
        },
        async run(args, ctx) {
            const cls = await mustItem(args.path, ctx);
            if (!(cls instanceof FS.$class))
                throw new Error('assign: ' + absPath(args.path, ctx) + ' — не класс');
            await cls.init;
            const ids = async list => {
                const out = [];
                for (const x of list || []) {
                    const s = String(x).trim();
                    if (s.toUpperCase() === 'USERS' || s.toUpperCase() === 'GUESTS')
                        out.push(s.toUpperCase());
                    else if (/^[0-9A-F]{15}$/i.test(s))
                        out.push(s.toUpperCase());
                    else
                        out.push(...(await resolvePeople([s])).map(p => p.id));
                }
                return out;
            };
            const isRoleNode = cls.DATA?.isRole === true;
            if (isRoleNode) {
                const { saveNodeSecurity } = await import('../../node-rules.js');
                const WORKPLACES = await import('../../../../server/access/workplaces.js');
                const canParent = await cls.isParentRoleManager?.({ session: ctx?.session }).catch(() => false);
                const canOwnBoss = await cls.isOwnRoleBoss?.({ session: ctx?.session }).catch(() => false);
                if (!canParent && !canOwnBoss)
                    throw new Error('Доступ запрещён: управлять назначением и правами роли может только BOSS проекта или вышестоящий пользователь роли');
                const add = await ids(args.add), remove = new Set(await ids(args.remove));
                const roleKey = String(args.role || '').trim().toUpperCase();
                const isBossTarget = roleKey === 'BOSS';
                if (!canParent && (isBossTarget || (Array.isArray(args.links) && args.links.length)))
                    throw new Error('Доступ запрещён: менять BOSS и LINKS роли может только вышестоящий BOSS');
                const secNow = WORKPLACES.normalizeSecurity(cls.DATA?.['#security']);
                const patch = {};
                if (isBossTarget) {
                    if (!add.length && !remove.size)
                        throw new Error('assign: нужен add или remove');
                    const bossAdd = add[0] || null;
                    if (bossAdd && WORKPLACES.isNodeSubject(bossAdd))
                        throw new Error('Для BOSS роли назначается только конкретный пользователь');
                    const curBoss = secNow.boss[0] || null;
                    if (remove.size && (!curBoss || remove.has(curBoss)) && !bossAdd)
                        throw new Error('assign: укажите нового BOSS в add');
                    if (bossAdd)
                        patch.BOSS = bossAdd;
                    else if (remove.size)
                        patch.BOSS = null;
                }
                else {
                    if (!add.length && !remove.size)
                        throw new Error('assign: нужен add или remove');
                    const users = new Set(secNow.users.filter(u => !remove.has(u)));
                    for (const u of add)
                        users.add(u);
                    patch.USERS = [...users];
                }
                if (Array.isArray(args.links)) {
                    const curLinks = [...secNow.links];
                    for (const l of args.links) {
                        const cleanLink = WORKPLACES.normalizeLink(l);
                        if (!cleanLink)
                            continue;
                        const idx = curLinks.findIndex(x => x?.id === cleanLink.id);
                        if (idx >= 0)
                            curLinks[idx] = cleanLink;
                        else
                            curLinks.push(cleanLink);
                    }
                    patch.LINKS = curLinks;
                }
                const res = await saveNodeSecurity(cls, {
                    session: ctx?.session,
                    post: { security: patch },
                });
                cls.meta_folder?.reset?.();
                cls.reset();
                const secAfter = res?.security || patch;
                return 'роль ' + cls.path + ': BOSS=' + (secAfter.BOSS || 'наследуется')
                    + ', USERS=' + ((secAfter.USERS || []).join(', ') || 'никого')
                    + (Array.isArray(secAfter.LINKS) ? ', ссылок=' + secAfter.LINKS.length : '');
            }

            const isStructNode = typeof cls._isStructNodeSync === 'function' && cls._isStructNodeSync();
            if (isStructNode && (!args.role || String(args.role).trim().toUpperCase() === 'BOSS')) {
                const canManage = typeof cls.canManageUser === 'function'
                    ? await cls.canManageUser({ session: ctx?.session }).catch(() => false)
                    : false;
                if (!canManage)
                    throw new Error('Доступ запрещён');
                const add = await ids(args.add);
                const remove = new Set(await ids(args.remove));
                if (!add.length && !remove.size)
                    throw new Error('assign: нужен add или remove');
                const isRootServer = String(cls.path || '/').replace(/\/+$/, '') === '' && cls.DATA?.isServer === true;
                if (remove.size && !add.length && isRootServer)
                    throw new Error('Для корня сервера нельзя снять BOSS без замены — передайте нового в add');
                const nextUid = add[0] || null;
                const { saveNodeSecurity } = await import('../../node-rules.js');
                await saveNodeSecurity(cls, {
                    session: ctx?.session,
                    post: { security: { BOSS: nextUid } },
                });
                return 'BOSS в ' + cls.path + ': ' + (nextUid || 'наследуется от родителя');
            }
            const declared = await cls.declared_roles;
            const roleKey = String(args.role || 'BOSS').trim().toUpperCase();
            const role = declared[roleKey];
            if (!role)
                throw new Error('роль «' + roleKey + '» не объявлена в точке; есть: ' + Object.keys(declared).join(', '));
            const add = await ids(args.add), remove = new Set(await ids(args.remove));
            if (!add.length && !remove.size)
                throw new Error('assign: нужен add или remove');
            if (add.some(u => /^[0-9A-F]{15}$/.test(u)) && !role.principals?.includes('node'))
                throw new Error('роль ' + role.id + ' нельзя выдать узлу сети');
            const own = await cls.meta_file;
            const text = own ? await own.load({ encoding: 'utf-8', session: ctx?.session }) : '';
            const data = text ? (await FS.$class.importScript(String(text))) || {} : {};
            const copy = { ...data };
            const sec = { ...(copy['#security'] || {}) };
            const list = new Set([...(sec[role.id] || [])].filter(u => !remove.has(u)));
            for (const u of add)
                list.add(u);
            sec[role.id] = [...list];
            copy['#security'] = sec;
            await callAs(cls.meta_folder, 'save_file', {
                filename: 'class.js',
                post: 'export default ' + FS.$class.toScript(copy),
                message: 'роль ' + role.id + ': ' + [add.length ? '+' + add.join(',') : '', remove.size ? '−' + [...remove].join(',') : ''].filter(Boolean).join(' '),
            }, ctx, 'BOSS');
            cls.reset();
            return 'роль ' + role.id + ' в ' + cls.path + ': ' + (sec[role.id].join(', ') || 'никого');
        },
    };

export const escalate = {
        name: 'escalate',
        risk: 'write',
        description: 'Автоматически эскалировать проблему, нехватку прав, бизнес-аномалию или идею ближайшему ответственному вверх по иерархии (с учётом активных замещений). Создаёт (или дедуплицирует по path+code с подпиской watchers) задачу .task в целевой структуре ответственного, запускает его агента в изолированном контуре (для defect/access/anomaly) и возвращает итог подписчикам. Используй сразу при «Доступ запрещён» или обнаружении дефекта/аномалии вне своих прав. Для kind=idea (предложение) действует прогрев: босс увидит карточку Принять/Отклонить только когда созрели доказательства — передай evidence (факты с источниками), estimate (польза/риск/стоимость), verification (план проверки эффекта) и rollback (план отката); без них предложение останется черновиком и до босса не дойдёт. Advisor-предложение (advisor.type: node|role|automation|skill|process) — для создания нового узла/роли/автоматизации или передачи навыка из другого раздела (skillId+fromPath): принятый advisor-навык устанавливается автоматически.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'Проблемный или целевой WORK-путь' },
                kind: { type: 'string', enum: ['defect', 'access', 'anomaly', 'idea'], description: 'Категория: defect (сбой/настройка), access (права), anomaly (процессы/финансы/отчёты), idea (предложение)' },
                severity: { type: 'string', enum: ['critical', 'normal', 'low'], description: 'Приоритет (по умолчанию normal)' },
                code: { type: 'string', description: 'Код находки из diagnose() для точной дедупликации (необязательно)' },
                need: { type: 'string', description: 'Что нужно: fix | read | write | role:<РОЛЬ> | decision' },
                reason: { type: 'string', description: 'Суть проблемы/находки и контекст — по-человечески, без секретов' },
                evidence: {
                    type: 'array',
                    description: 'Прогрев (для idea): факты из инструментов с источниками — доказательства, а не выдумки',
                    items: {
                        type: 'object',
                        properties: {
                            fact: { type: 'string', description: 'Установленный факт' },
                            source: { type: 'string', description: 'Источник факта: WORK-путь, метод, запрос, лог' },
                        },
                        required: ['fact', 'source'],
                    },
                },
                estimate: {
                    type: 'object',
                    description: 'Прогрев (для idea): оценка польза/риск/стоимость',
                    properties: {
                        benefit: { type: 'string', description: 'Польза' },
                        risk: { type: 'string', description: 'Риск' },
                        cost: { type: 'string', description: 'Стоимость/трудозатраты' },
                    },
                },
                verification: { type: 'string', description: 'Прогрев (для idea): план проверки эффекта — критерий «до/после»' },
                rollback: { type: 'string', description: 'Прогрев (для idea): план отката при отрицательном эффекте' },
                advisor: {
                    type: 'object',
                    description: 'Advisor-предложение (для kind=idea): что именно построить/передать — новый узел, роль, автоматизация, процесс или навык из другого раздела. Босс получит карточку Принять/Отклонить; принятый advisor-навык устанавливается автоматически, остальное исполняется агентом по шагам плана.',
                    properties: {
                        type: { type: 'string', enum: ['node', 'role', 'automation', 'skill', 'process'], description: 'Что предлагается: node (узел), role (роль), automation (автоматизация), skill (навык из другого раздела), process (процесс/регламент)' },
                        title: { type: 'string', description: 'Короткое название предложения' },
                        targetPath: { type: 'string', description: 'WORK-путь, где должно появиться (по умолчанию — path)' },
                        skillId: { type: 'string', description: 'Для type=skill: идентификатор навыка у источника' },
                        fromPath: { type: 'string', description: 'Для type=skill: WORK-путь узла-источника навыка (по умолчанию /)' },
                        steps: { type: 'array', items: { type: 'string' }, description: 'Шаги плана реализации (что создать/настроить/проверить)' },
                    },
                },
            },
            required: ['path', 'reason'],
        },
        async run(args, ctx) {
            const res = await createOrAttachEscalation({
                path: args.path,
                kind: args.kind,
                severity: args.severity,
                code: args.code,
                need: args.need,
                reason: args.reason,
                evidence: args.evidence,
                estimate: args.estimate,
                verification: args.verification,
                rollback: args.rollback,
                advisor: args.advisor,
                ctx,
            });
            if (res.blocked)
                return res.reason;
            const who = `${res.whom}: ${res.recipients.join(', ')}`;
            if (res.deduplicated) {
                const stateNote = res.status === 'resolved'
                    ? `уже решена недавно${res.summary ? ' (' + res.summary.slice(0, 200) + ')' : ''}`
                    : 'уже открыта';
                const draftNote = res.maturity === 'draft'
                    ? ' Предложение пока черновик: дополни evidence/estimate/verification/rollback, чтобы оно дошло до босса.'
                    : '';
                return `эскалация ${stateNote} (${who}), вы добавлены в наблюдатели (watchers). Задача: ${res.taskPath}. Итог придёт в уведомление.${draftNote}`;
            }
            if (res.maturity === 'draft') {
                return `предложение сохранено как черновик (${who}), задача: ${res.taskPath || res.targetStructure}. Босс увидит его только после созревания: передай evidence (факты с источниками), estimate (польза/риск/стоимость), verification и rollback повторным escalate с тем же path+code.`;
            }
            const autoNote = res.autoScheduled
                ? ' Агент ответственного подключён в изолированном контуре; при закрытии итог придёт автоматически.'
                : ' Задача поставлена ответственному; при закрытии итог придёт автоматически.';
            const idPart = res.inboxId ? `, id ${res.inboxId}` : '';
            return `эскалация отправлена (${who})${idPart}, задача: ${res.taskPath || res.targetStructure}.${autoNote}`;
        },
    };
