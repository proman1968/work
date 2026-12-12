/**
 * Декларативная система создания подклассов (`Создать <Тип>`) и физического создания пользователей.
 *
 * Все списки типов и целевые контейнеры берутся из `class.js` узлов и типизаторов
 * (`allowTypes`, `createContainers`, `createLabel`, `createKind`, `createRegistry`, `createInheritable`, `createBossOnly`).
 * Без зашитых в ядро имён прикладных типов и корневых путей дерева.
 */
import * as fs from 'node:fs';
import path from 'node:path';
import * as crypto from 'node:crypto';
import * as FS from '../index.js';
import { DEV_MODE } from '../../host/config.js';
import { normalizePhone, uidOfPhone } from '../../host/sms.js';

const typizerCache = new Map();
const safeAwait = (v, fb = null) => Promise.resolve(v).catch(() => fb);

export function resetCreateHelpersCache() {
    typizerCache.clear();
}

/** Прочитать метаданные типизатора (`$...`) из дерева `$folder` корня WORK. */
export async function resolveTypizerMeta(contextItem, typeName) {
    if (!typeName || typeof typeName !== 'string' || typeName[0] !== '$')
        return null;
    if (typizerCache.has(typeName))
        return typizerCache.get(typeName);
    try {
        const rootFolder = await globalThis.WORK?.$folder;
        if (!rootFolder || typeof rootFolder.find_item !== 'function')
            return null;
        const found = await rootFolder.find_item(typeName, it => it?.id?.[0] === '$');
        if (!found)
            return null;
        let data = {};
        const clsFile = path.join(found.real_dir, 'class.js');
        if (fs.existsSync(clsFile)) {
            try {
                data = (await FS.$class.importScript(fs.readFileSync(clsFile, 'utf-8'), found.path)) || {};
            }
            catch { data = {}; }
        }
        const rawLabel = String(data.label || typeName.slice(1)).trim();
        const meta = {
            type: typeName,
            label: rawLabel,
            createLabel: String(data.createLabel || rawLabel.toLowerCase()).trim(),
            icon: String(data.icon || 'icons:add').trim(),
            color: String(data.color || '').trim(),
            createKind: String(data.createKind || '').trim(),
            createRegistry: String(data.createRegistry || '').trim(),
            createInheritable: data.createInheritable !== false,
            abstract: data.abstract === true,
        };
        typizerCache.set(typeName, meta);
        return meta;
    }
    catch {
        return null;
    }
}

/** Проверка, что сессия системная (ядро WORK). */
function isInternalSession(session) {
    if (!session)
        return true;
    return !session.uid && Object.values(session).includes(globalThis.WORK);
}

/** Проверка права создания подклассов на данном узле. */
export async function canCreateOnNode(node, params = {}) {
    if (!node || !(node instanceof FS.$class))
        return false;
    const session = params?.session;
    if (DEV_MODE || isInternalSession(session))
        return true;
    await safeAwait(node.init);
    const isRoot = !node.parent;
    const bossOnly = Boolean(
        isRoot
        || node.DATA?.createBossOnly === true
        || node.DATA?.rootBossOnly === true
        || node.DATA?.usersContainer === true
        || node.DATA?.isNodesContainer === true
    );
    if (await safeAwait(node._isWorkBoss?.(params), false))
        return true;
    if (bossOnly)
        return false;
    const roles = (await safeAwait(node.roles?.(params), [])) || [];
    if (roles.includes('BOSS'))
        return true;
    if (node.DATA?.isRole === true && roles.includes('USER'))
        return true;
    return false;
}

/**
 * Собрать эффективные пары `{ type, container }` для создания подклассов на узле `node`.
 * Если у узла `aggregateChildCreateTypes: true` (например, корень WORK), собирает
 * допустимые типы из его прямых дочерних контейнеров с перенаправлением в их `path`.
 */
export async function collectCreateSpecs(node) {
    await safeAwait(node.init);
    const specs = [];
    const seen = new Set();
    const pushSpec = (type, container = '') => {
        if (!type || typeof type !== 'string' || type[0] !== '$' || type === '$class' || type === '$folder' || type === '$file')
            return;
        if (seen.has(type))
            return;
        seen.add(type);
        specs.push({ type, container: String(container || '') });
    };

    const ownAllowed = (await safeAwait(node.allowed_child_types, [])) || [];
    const containers = (node.DATA?.createContainers && typeof node.DATA.createContainers === 'object')
        ? node.DATA.createContainers
        : {};
    for (const t of ownAllowed)
        pushSpec(t, containers[t] || '');

    if (node.DATA?.aggregateChildCreateTypes === true) {
        const kids = (await safeAwait(node.children, [])) || [];
        for (const ch of kids) {
            if (!ch || !(ch instanceof FS.$class) || ch.isMetaFolder || String(ch.id || '').startsWith('$') || String(ch.id || '').startsWith('#'))
                continue;
            await safeAwait(ch.init);
            if (ch.DATA?.createBossOnly !== true)
                continue;
            const chAllowed = (await safeAwait(ch.allowed_child_types, [])) || [];
            for (const t of chAllowed)
                pushSpec(t, ch.path || '');
        }
    }
    return specs;
}

/**
 * Развернуть хендлер `create` в `handlers({ path: '/methods' })` в конкретные команды «Создать <Тип>»:
 *  - 0 допустимых типов или нет прав → скрыть;
 *  - 1 допустимый тип → прямой пункт «Создать <Тип>»;
 *  - 2+ типов → подменю «Создать» с пунктами «Создать <Тип>» (каждый с `isAction: true`).
 */
export async function expandCreateHandlers(node, createNode, params = {}) {
    if (!node || !(node instanceof FS.$class) || !createNode)
        return null;
    if (!(await canCreateOnNode(node, params)))
        return null;
    const specs = await collectCreateSpecs(node);
    const nodePath = !node.path || node.path === '/' ? '' : node.path.replace(/\/+$/, '');
    const nodeShort = !node.short || node.short === '/' ? '' : node.short.replace(/\/+$/, '');
    const handlerPath = createNode.path || createNode.short || '';

    const entries = [];
    for (let i = 0; i < specs.length; i++) {
        const { type: t, container } = specs[i];
        const meta = await resolveTypizerMeta(node, t);
        if (!meta || meta.abstract)
            continue;
        const typeLabel = meta.label || t;
        const accLabel = meta.createLabel || typeLabel.toLowerCase();
        const label = 'Создать ' + accLabel;
        entries.push({
            ...createNode,
            id: 'create_' + t.slice(1),
            type: '$handler',
            path: `${nodePath}/~/handlers/methods/create::${t}`,
            short: `${nodeShort}/~/handlers/methods/create::${t}`,
            handlerPath,
            label,
            icon: meta.icon || 'icons:add',
            description: `Создать новый элемент типа «${typeLabel}»`,
            isAction: true,
            order: 2 + i * 0.01,
            createType: t,
            createContainer: container,
            createKind: meta.createKind || '',
            createLabel: accLabel,
            createTypeLabel: typeLabel,
            createRegistry: meta.createRegistry || '',
            createInheritable: meta.createInheritable !== false,
            enabled: true,
            usable: true,
            hasItems: false,
            items: [],
        });
    }

    if (!entries.length)
        return null;
    if (entries.length === 1)
        return { ...entries[0], order: 2 };

    return {
        id: 'create',
        type: '$folder',
        path: `${nodePath}/~/handlers/methods/create`,
        short: `${nodeShort}/~/handlers/methods/create`,
        label: 'Создать',
        icon: 'icons:add',
        order: 2,
        hasItems: true,
        items: entries,
    };
}

/** Найти ближайший контейнер-цель, куда реально ляжет создаваемый элемент `targetType`. */
export async function resolveCreateTargetNode(node, targetType) {
    const specs = await collectCreateSpecs(node);
    const hit = specs.find(s => s.type === targetType);
    const rel = String(hit?.container || node.DATA?.createContainers?.[targetType] || '').trim();
    if (!rel)
        return node;
    if (rel.startsWith('/')) {
        const dst = await globalThis.WORK?.get_item?.(rel).catch(() => null);
        return dst || node;
    }
    const base = (!node.path || node.path === '/') ? '' : node.path.replace(/\/+$/, '');
    const dst = await globalThis.WORK?.get_item?.(`${base}/${rel}`).catch(() => null);
    return dst || node;
}

/** Собрать классы указанного `targetType` рекурсивно внутри корня поиска (не заходя внутрь `excludePrefix`). */
async function collectTypedClasses(rootNode, targetType, { excludePrefix = '', maxDepth = 5, out = [], seen = new Set() } = {}) {
    if (!rootNode || maxDepth < 0)
        return out;
    const rp = String(rootNode.path || '');
    if (seen.has(rp))
        return out;
    seen.add(rp);
    if (excludePrefix && (rp === excludePrefix || rp.startsWith(excludePrefix + '/')))
        return out;
    await safeAwait(rootNode.init);
    if (rootNode.type === targetType && rp && rp !== '/') {
        out.push({
            id: rootNode.id,
            path: rp,
            label: String(rootNode.DATA?.label || rootNode.label || rootNode.id),
            icon: String(rootNode.DATA?.icon || ''),
            category: String(rootNode.DATA?.category || ''),
            description: String(rootNode.DATA?.description || ''),
        });
    }
    if (maxDepth === 0)
        return out;
    const kids = (await safeAwait(rootNode.children, [])) || [];
    for (const ch of kids) {
        if (!ch || !(ch instanceof FS.$class) || ch.isMetaFolder || String(ch.id || '').startsWith('$') || String(ch.id || '').startsWith('#'))
            continue;
        await collectTypedClasses(ch, targetType, { excludePrefix, maxDepth: maxDepth - 1, out, seen });
    }
    return out;
}

/** Найти корневой контейнер для `targetType` через декларацию `createContainers` корня WORK. */
async function findRootContainerForType(targetType) {
    const srv = globalThis.WORK;
    if (!srv)
        return null;
    await safeAwait(srv.init);
    const containers = srv.DATA?.createContainers;
    if (containers && typeof containers === 'object' && containers[targetType]) {
        const dst = await safeAwait(srv.get_item(String(containers[targetType])));
        if (dst)
            return dst;
    }
    const kids = (await safeAwait(srv.children, [])) || [];
    for (const k of kids) {
        if (!k || !(k instanceof FS.$class))
            continue;
        await safeAwait(k.init);
        const allowed = (await safeAwait(k.allowed_child_types, [])) || [];
        if (allowed.includes(targetType))
            return k;
    }
    return null;
}

/** Найти контейнер модулей/плагинов на данном узле (по `modulesContainer: true` или `createContainers`). */
async function findModulesContainerOf(owner) {
    if (!owner)
        return null;
    await safeAwait(owner.init);
    const kids = (await safeAwait(owner.children, [])) || [];
    for (const k of kids) {
        if (!k || !(k instanceof FS.$class))
            continue;
        await safeAwait(k.init);
        if (k.DATA?.modulesContainer === true)
            return k;
    }
    const containers = owner.DATA?.createContainers;
    if (containers && typeof containers === 'object') {
        for (const rel of Object.values(containers)) {
            if (!rel || String(rel).startsWith('/'))
                continue;
            const sub = kids.find(k => k?.id === rel);
            if (sub)
                return sub;
        }
    }
    return null;
}

/**
 * Кандидаты для режима «Наследованием (`ancestor`)» с вышестоящего уровня.
 * На корневом уровне для типов с `createRegistry` (например, корневые плагины) возвращает `registry` и пустой список `candidates`.
 */
export async function getCreateInheritCandidates(node, params = {}) {
    await node.assertAccess(params, FS.$class.ACCESS_LEVEL.READ);
    const targetType = String(params.type || params.post?.type || '').trim();
    if (!targetType || targetType[0] !== '$')
        return { candidates: [], registry: '' };

    const meta = await resolveTypizerMeta(node, targetType);
    if (!meta)
        return { candidates: [], registry: '' };

    const targetNode = await resolveCreateTargetNode(node, targetType);
    await safeAwait(targetNode.init);
    const targetPath = String(targetNode.path || '/');
    const rootContainer = await findRootContainerForType(targetType);
    const isAtRootContainer = Boolean(rootContainer && targetPath === rootContainer.path);

    // На корневом контейнере (например /PLUGINS или /NODES) вышестоящего слоя нет — используем внешний реестр (если объявлен)
    if (isAtRootContainer && meta.createRegistry) {
        return { candidates: [], registry: meta.createRegistry, targetPath };
    }
    if (!meta.createInheritable) {
        return { candidates: [], registry: meta.createRegistry || '', targetPath };
    }

    // Уже существующие прямые дети/установленные предки в целевом контейнере (для бейджа «установлен»)
    const existingIds = new Set();
    const existingAncestors = new Set();
    const existingKids = (await safeAwait(targetNode.children, [])) || [];
    for (const k of existingKids) {
        if (!k || !(k instanceof FS.$class))
            continue;
        existingIds.add(k.id);
        await safeAwait(k.init);
        const anc = String(k.DATA?.ancestor || '').trim();
        if (anc)
            existingAncestors.add(anc);
    }

    const candidates = [];
    const seenPaths = new Set();
    let remoteError = '';
    let allInstalled = false;
    const addCandidate = (c) => {
        if (!c || !c.path || seenPaths.has(c.path))
            return;
        if (c.path === targetPath || c.path.startsWith(targetPath + '/'))
            return;
        seenPaths.add(c.path);
        candidates.push({
            ...c,
            installed: existingAncestors.has(c.path) || existingIds.has(c.id),
        });
    };

    const kind = meta.createKind;
    if (kind === 'plugin') {
        // Сначала плагины родительских проектов (если мы в подпроекте), затем корневой реестр плагинов
        for (let anc = node.$parent; anc && anc !== globalThis.WORK; anc = anc.$parent) {
            await safeAwait(anc.init);
            if (anc.DATA?.isProject === true || anc.DATA?.db === true) {
                const modBox = await findModulesContainerOf(anc);
                if (modBox) {
                    const list = await collectTypedClasses(modBox, targetType, { excludePrefix: targetPath, maxDepth: 2 });
                    list.forEach(addCandidate);
                }
            }
        }
        if (rootContainer) {
            const list = await collectTypedClasses(rootContainer, targetType, { excludePrefix: targetPath, maxDepth: 2 });
            list.forEach(addCandidate);
        }
    }
    else if (kind === 'data') {
        // Классы данных: из установленных плагинов текущего и родительских проектов + корневого реестра плагинов
        for (let cur = node; cur && cur !== globalThis.WORK; cur = cur.$parent) {
            await safeAwait(cur.init);
            if (cur.DATA?.isProject === true || cur.DATA?.db === true) {
                const modBox = await findModulesContainerOf(cur);
                if (modBox) {
                    const list = await collectTypedClasses(modBox, targetType, { excludePrefix: targetPath, maxDepth: 5 });
                    list.forEach(addCandidate);
                }
            }
        }
        const rootModBox = await findModulesContainerOf(globalThis.WORK);
        if (rootModBox) {
            const list = await collectTypedClasses(rootModBox, targetType, { excludePrefix: targetPath, maxDepth: 5 });
            list.forEach(addCandidate);
        }
    }
    else if (kind === 'project') {
        // Существующие проекты из корневого контейнера проектов (не сам текущий проект)
        if (rootContainer) {
            const list = await collectTypedClasses(rootContainer, targetType, { excludePrefix: targetPath, maxDepth: 2 });
            list.forEach(addCandidate);
        }
    }
    else if (kind === 'role') {
        // Роли из родительских проектов (для подпроектов)
        let ownProj = null;
        for (let cur = node; cur && cur !== globalThis.WORK; cur = cur.$parent) {
            await safeAwait(cur.init);
            if (cur.DATA?.isProject === true || cur.DATA?.db === true) {
                ownProj = cur;
                break;
            }
        }
        for (let anc = ownProj?.$parent; anc && anc !== globalThis.WORK; anc = anc.$parent) {
            await safeAwait(anc.init);
            if (anc.DATA?.isProject === true || anc.DATA?.db === true) {
                const list = await collectTypedClasses(anc, targetType, { excludePrefix: ownProj?.path || targetPath, maxDepth: 3 });
                list.forEach(addCandidate);
            }
        }
    }
    else if (kind === 'ai') {
        // Модели ИИ провайдера: запрашиваем доступные модели с API провайдера (с фоллбэком на пресет) и скрываем уже добавленные
        const sanitizeModelNodeId = (rawId) => {
            const s = String(rawId || '').trim();
            const tail = s.includes('/') ? s.split('/').filter(Boolean).pop() : s;
            const clean = String(tail || s)
                .replace(/[<>:"/\\|?*]/g, '_')
                .replace(/_+/g, '_')
                .replace(/^_+|_+$/g, '');
            return clean || s.replace(/[<>:"/\\|?*]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
        };
        const { findProviderPreset } = await import('../../modules/trainer/providers.js').catch(() => ({}));
        const preset = typeof findProviderPreset === 'function'
            ? findProviderPreset(targetNode.DATA?.presetId || targetNode.id)
            : null;
        const presetByModel = new Map();
        for (const pm of (preset?.models || [])) {
            if (pm?.model)
                presetByModel.set(String(pm.model).trim().toLowerCase(), pm);
        }
        const existingModels = new Set();
        for (const k of existingKids) {
            if (!k || !(k instanceof FS.$class))
                continue;
            const m = String(k.DATA?.model || '').trim();
            if (m)
                existingModels.add(m.toLowerCase());
            if (k.id)
                existingModels.add(String(k.id).trim().toLowerCase());
        }
        const seenModels = new Set();
        const provIcon = String(targetNode.DATA?.icon || '');
        const pushModelCandidate = (remoteId, spec = null, detail = null) => {
            const modelId = String(remoteId || spec?.model || '').trim();
            if (!modelId)
                return;
            const low = modelId.toLowerCase();
            if (seenModels.has(low))
                return;
            seenModels.add(low);
            const nodeId = sanitizeModelNodeId(spec?.id || modelId);
            if (!nodeId)
                return;
            if (existingModels.has(low) || existingIds.has(nodeId) || existingModels.has(nodeId.toLowerCase()))
                return;
            const maxTokens = spec?.maxTokens || detail?.maxTokens || 0;
            const capabilities = Array.isArray(spec?.capabilities) && spec.capabilities.length
                ? spec.capabilities
                : (Array.isArray(detail?.capabilities) && detail.capabilities.length ? detail.capabilities : null);
            candidates.push({
                id: nodeId,
                path: `provider-model:${modelId}`,
                model: modelId,
                label: spec?.label || nodeId,
                icon: spec?.icon || provIcon || 'carbon:machine-learning-model',
                category: spec?.modality || '',
                description: modelId,
                providerModel: true,
                installed: false,
                ...(maxTokens > 0 ? { maxTokens } : {}),
                ...(spec?.maxOutput > 0 ? { maxOutput: spec.maxOutput } : {}),
                ...(capabilities ? { capabilities } : {}),
                ...(typeof spec?.functionCalling === 'boolean' ? { functionCalling: spec.functionCalling } : {}),
                ...(Array.isArray(spec?.efforts) && spec.efforts.length ? { efforts: spec.efforts } : {}),
                ...(spec?.modality ? { modality: spec.modality } : {}),
            });
        };
        let remoteList = [];
        let remoteDetails = {};
        if (typeof targetNode.list_remote === 'function') {
            const remote = await safeAwait(targetNode.list_remote({}), null);
            if (remote && !remote.error && Array.isArray(remote.models) && remote.models.length) {
                remoteList = remote.models;
                remoteDetails = (remote.modelDetails && typeof remote.modelDetails === 'object') ? remote.modelDetails : {};
            }
            else if (remote?.error) {
                remoteError = String(remote.error);
            }
        }
        if (remoteList.length) {
            for (const mId of remoteList) {
                const idStr = String(mId || '').trim();
                if (!idStr)
                    continue;
                const spec = presetByModel.get(idStr.toLowerCase()) || null;
                const detail = remoteDetails[idStr] || null;
                pushModelCandidate(idStr, spec, detail);
            }
        }
        else if (preset?.models?.length) {
            for (const pm of preset.models)
                pushModelCandidate(pm.model, pm, null);
        }
        if (remoteList.length && !candidates.length)
            allInstalled = true;
    }

    // Также возвращаем список корневых плагинов (если создаётся проект — для чекбоксов начальных плагинов)
    let availableModules = [];
    if (kind === 'project') {
        const rootModBox = await findModulesContainerOf(globalThis.WORK);
        if (rootModBox) {
            const modKids = (await safeAwait(rootModBox.children, [])) || [];
            for (const mk of modKids) {
                if (!mk || !(mk instanceof FS.$class) || mk.isMetaFolder || String(mk.id || '').startsWith('$'))
                    continue;
                await safeAwait(mk.init);
                availableModules.push({
                    id: mk.id,
                    label: String(mk.DATA?.label || mk.label || mk.id),
                    icon: String(mk.DATA?.icon || 'odant:module'),
                    category: String(mk.DATA?.category || ''),
                });
            }
            availableModules.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
        }
    }

    candidates.sort((a, b) => Number(a.installed) - Number(b.installed) || a.label.localeCompare(b.label, 'ru'));
    return {
        candidates,
        registry: isAtRootContainer ? (meta.createRegistry || '') : '',
        targetPath,
        ...(remoteError ? { remoteError } : {}),
        ...(allInstalled ? { allInstalled: true } : {}),
        ...(availableModules.length ? { availableModules } : {}),
    };
}

/**
 * Физическое создание пользователя (`/USERS/<UID>`) корневым руководителем.
 * UID считается строго как при штатной регистрации: по `email` (если задан), иначе по `tel:<normPhone>`.
 */
export async function createPhysicalUser(node, params = {}) {
    await globalThis.WORK.assertAccess(params, FS.$class.ACCESS_LEVEL.BOSS);
    const body = (params.post && typeof params.post === 'object') ? params.post : params;
    const rawEmail = String(body.email || '').trim().toLowerCase();
    const rawPhone = String(body.phone || '').trim();
    const normPhone = rawPhone ? normalizePhone(rawPhone) : '';

    if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail))
        throw new Error('Укажите корректный email');
    if (rawPhone && !normPhone)
        throw new Error('Некорректный номер телефона (укажите формат +79991234567)');
    if (!rawEmail && !normPhone)
        throw new Error('Укажите email или номер телефона пользователя');

    const uid = rawEmail
        ? crypto.createHash('sha256').update(rawEmail, 'utf8').digest('hex').slice(0, 16).toUpperCase()
        : uidOfPhone(normPhone);

    const usersRoot = await globalThis.WORK.$users;
    if (!usersRoot)
        throw new Error('Не найден раздел пользователей');

    const existing = await usersRoot.get_item('//' + uid).catch(() => null);
    if (existing) {
        await existing.init?.catch?.(() => {});
        const lbl = existing.DATA?.label || existing.label || uid;
        throw new Error(`Пользователь уже существует: ${lbl} (${uid})`);
    }

    const cleanStr = v => String(v || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 100);
    const surname = cleanStr(body.surname);
    const name = cleanStr(body.name);
    const patronymic = cleanStr(body.patronymic);
    const explicitLabel = cleanStr(body.label);
    const label = explicitLabel || [surname, name, patronymic].filter(Boolean).join(' ') || rawEmail || normPhone;

    const userData = {
        uid,
        label,
        ...(surname ? { surname } : {}),
        ...(name ? { name } : {}),
        ...(patronymic ? { patronymic } : {}),
        ...(rawEmail ? { email: rawEmail } : {}),
        ...(normPhone ? { phone: normPhone } : {}),
        keys: {},
    };
    const post = 'export default ' + FS.$class.toScript(userData);
    const userCtor = FS[usersRoot.type] || FS.$class;
    const userItem = await usersRoot._get_next_item(uid, userCtor);
    const metaDir = path.join(userItem.real_dir, userItem.type);
    fs.mkdirSync(metaDir, { recursive: true });
    const meta = await userItem._get_next_item(userItem.type, FS.$folder);
    await meta.save_file({
        filename: 'class.js',
        post,
        ignore_save_logs: true,
    });
    userItem.reset();
    usersRoot.reset();
    usersRoot.children = undefined;
    usersRoot.users = undefined;

    let invite = null;
    if (body.createInvite === true || body.createInvite === 'true') {
        try {
            const { INVITE_METHODS } = await import('../access/invites.js');
            const channel = rawEmail ? 'email' : 'phone';
            const recipient = rawEmail || normPhone;
            invite = await INVITE_METHODS.invite_create.fn.call(usersRoot, {
                session: params.session,
                post: {
                    channel,
                    recipient,
                    note: label,
                    send: body.sendInvite === true || body.sendInvite === 'true',
                },
            });
        }
        catch (err) {
            invite = { error: String(err?.message || err) };
        }
    }

    return {
        ok: true,
        id: uid,
        uid,
        label,
        path: userItem.path,
        email: rawEmail,
        phone: normPhone,
        invite,
    };
}
