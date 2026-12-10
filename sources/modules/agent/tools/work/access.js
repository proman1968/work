/**
 * Права WORK: access, assign, escalate.
 * Тела — из прежнего tools/work.js (байт-в-байт); общие вызовы — ./common.js.
 */
import { absPath, mustItem, classOf, callAs, resolvePeople } from './common.js';
import { isAccessDenied } from '../../util.js';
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
        description: 'Назначить/снять USER (ответственного на корне, проекте или роли) и делегированные LINKS на узле роли. Требует прав владельца или вышестоящего USER роли.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'WORK-путь узла структуры (проекта, роли или корня)' },
                role: { type: 'string', description: 'USER (или объявленная роль класса)' },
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
                const canManage = await cls.isParentRoleManager?.({ session: ctx?.session }).catch(() => false);
                if (!canManage)
                    throw new Error('Доступ запрещён: управлять назначением и правами роли может только BOSS проекта или вышестоящий пользователь роли');
                const own = await cls.meta_file;
                const text = own ? await own.load({ encoding: 'utf-8', session: ctx?.session }) : '';
                const data = text ? (await FS.$class.importScript(String(text))) || {} : {};
                const copy = { ...data };
                const sec = { ...(copy['#security'] || {}) };
                delete sec.ROLES;
                delete sec.BOSS;
                const add = await ids(args.add), remove = new Set(await ids(args.remove));
                if (add.length)
                    sec.USER = add[0];
                else if (remove.size && sec.USER && remove.has(sec.USER))
                    delete sec.USER;
                if (Array.isArray(args.links)) {
                    const { normalizeLink } = await import('../../../../server/access/workplaces.js');
                    const curLinks = Array.isArray(sec.LINKS) ? [...sec.LINKS] : [];
                    for (const l of args.links) {
                        const cleanLink = normalizeLink(l);
                        if (!cleanLink)
                            continue;
                        const idx = curLinks.findIndex(x => x?.id === cleanLink.id);
                        if (idx >= 0)
                            curLinks[idx] = cleanLink;
                        else
                            curLinks.push(cleanLink);
                    }
                    sec.LINKS = curLinks;
                }
                copy['#security'] = sec;
                await cls.save({
                    post: FS.$class.toScript(copy),
                    session: ctx?.session,
                });
                cls.meta_folder?.reset?.();
                cls.reset();
                return 'роль ' + cls.path + ': USER=' + (sec.USER || 'вакантна')
                    + (Array.isArray(sec.LINKS) ? ', ссылок=' + sec.LINKS.length : '');
            }

            const isStructNode = typeof cls._isStructNodeSync === 'function' && cls._isStructNodeSync();
            if (isStructNode && (!args.role || String(args.role).trim().toUpperCase() === 'BOSS' || String(args.role).trim().toUpperCase() === 'USER')) {
                const canManage = typeof cls.canManageUser === 'function'
                    ? await cls.canManageUser({ session: ctx?.session }).catch(() => false)
                    : false;
                if (!canManage)
                    throw new Error('Доступ запрещён');
                const add = await ids(args.add);
                const remove = new Set(await ids(args.remove));
                if (!add.length && !remove.size)
                    throw new Error('assign: нужен add или remove');
                if (remove.size && !add.length)
                    throw new Error('Для проекта и сервера нельзя снять USER без замены — передайте нового в add');
                const nextUid = add[0];
                const { saveNodeSecurity } = await import('../../node-rules.js');
                await saveNodeSecurity(cls, {
                    session: ctx?.session,
                    post: { security: { USER: nextUid } },
                });
                return 'USER в ' + cls.path + ': ' + nextUid;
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
        description: 'Запросить у ответственного то, на что не хватает прав (доступ к точке/файлу, назначение роли, решение): находит руководителя точки (BOSS), выше по дереву — вышестоящего, иначе администратора, и отправляет ему поручение из кабинета пользователя. Используй после «Доступ запрещён», вместо попыток обойти отказ.',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'К чему нужен доступ (WORK-путь)' },
                need: { type: 'string', description: 'Что нужно: read | write | role:<РОЛЬ> | decision' },
                reason: { type: 'string', description: 'Зачем — по-человечески, для ответственного' },
            },
            required: ['path', 'reason'],
        },
        async run(args, ctx) {
            const uid = ctx?.session?.uid;
            if (!uid || ctx.session.principal?.kind === 'node')
                throw new Error('escalate: только пользователь сервера');
            const p = absPath(args.path, ctx);
            // ближайший класс по пути (сам элемент может быть недоступен — идём по сегментам)
            const segs = p.split('/').filter(Boolean);
            let point = null;
            while (segs.length && !point) {
                const it = await WORK.get_item('/' + segs.join('/')).catch(() => null);
                const cls = Array.isArray(it) ? null : (it instanceof FS.$class ? it : it?.$class);
                if (cls && cls !== WORK)
                    point = cls;
                segs.pop();
            }
            point ??= WORK;
            await point.init;
            const pick = async list => (await list || []).map(u => u.id).filter(id => id && id !== uid);
            const addDel = (node, arr) => {
                const d = node?._activeDelegateSync?.();
                if (d?.user && d.user !== uid && !arr.includes(d.user))
                    arr.push(d.user);
            };
            let to = await pick(point.bosses), whom = 'ответственный ' + (point.path || '/');
            addDel(point, to);
            if (!to.length) {
                for (let p = point.$parent; p && p !== WORK && !to.length; p = p.$parent) {
                    if (p instanceof FS.$class) {
                        to = await pick(p.bosses);
                        addDel(p, to);
                    }
                }
                whom = 'вышестоящий ответственный';
            }
            if (!to.length) {
                to = await pick(WORK.bosses);
                addDel(WORK, to);
                whom = 'ответственный WORK';
            }
            if (!to.length)
                throw new Error('escalate: не найден ответственный за ' + (point.path || '/'));
            let cab = await (await WORK.$users).get_item('//' + uid);
            if (Array.isArray(cab))
                cab = cab[0];
            const need = String(args.need || 'read');
            const row = await callAs(cab, 'save_message', {
                kind: 'order',
                receivers: to.slice(0, 5),
                message: 'Запрос: ' + need + ' — ' + p + '\nПричина: ' + String(args.reason).slice(0, 1500)
                    + '\n(Ответ: done — выполнено, reject — отказ.)',
            }, ctx);
            return 'запрос отправлен (' + whom + ': ' + to.slice(0, 5).join(', ') + '), id ' + row.id + '. Ответ придёт в ленту кабинета.';
        },
    };
