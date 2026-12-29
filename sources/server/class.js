/**
 * $class — серверный класс узла структуры WORK (организация, подразделение, модуль,
 * справочник, операция, счёт, пользователь, модель ИИ, сервис, узел сети).
 *
 * Декомпозирован на тематические подмодули в `./class/`:
 *  - `scaffold.js`  — разбор объявлений дочерних типов и цепочек типов в ветках `$folder`, скаффолдинг модулей и баз;
 *  - `script.js`    — сериализация, сравнение (diff) и разделение слоёв self/inherit для class.js;
 *  - `feed.js`      — лента событий и сообщения (logs, chatSource, save_message, append_log_includes);
 *  - `security.js`  — роли, доступ (canSee/canWrite/assertAccess), рабочие места (places/link_tree) и секреты;
 *  - `search.js`    — поиск по дереву, файлам и учётным объектам (search_tree/smart_search/ai_overview; методы на $folder).
 */
import * as fs from 'node:fs';
import path from 'node:path';
import { FS } from './index.js';
import {
    nextClassVersion,
    inspectTopLevelVersion,
    patchTopLevelVersion,
    insertTopLevelProperty,
    readClassVersionFromDiskSync,
    bumpClassVersionFile,
} from './class/version.js';
import { $folder, resetMergeCaches } from './folder.js';
import { assertClassId } from './assert-class-id.js';
import { safeNodeName, findCaseInsensitiveSibling } from './safe-node-name.js';
import * as POLICY from './access/policy.js';
import * as LINKS from './access/links.js';
import * as WORKPLACES from './access/workplaces.js';
import { DATA_METHODS, classHasObjects, classObjectCount, markClassesDirty } from '../data/api.js';
import { validateMetadataExpressions } from '../data/expr.js';
import {
    TRAINER_METHODS,
    localStreamChat,
    localEngine,
    ensureHalogenBackendRunning,
    halogenFallback,
    evaluateAiNodeActivitySync,
    scaffoldProviderOnDiskSync,
    findProviderPreset,
} from '../modules/trainer/index.js';
import { LICENSE_METHODS } from '../modules/license/index.js';
import { SUPPORT_METHODS } from '../modules/support/index.js';
import { NODE_FEDERATION_METHODS } from '../modules/nodes/outbox.js';
import { NOTIFY_METHODS, resolveBotForPoint, sanitizeBotForUi } from '../modules/notify/index.js';
import { INVITE_METHODS } from './access/invites.js';
import {
    projectPluginDataClassesSync,
    importProjectedSeeds,
    syncPluginProjectionForItem,
    syncInstalledPluginProjection,
    isPluginContainerNode,
} from './class/plugin-project.js';
import { DATA_TYPES } from '../data/classes.js';
import {
    looksLikeFileId,
    readOwnChildTypesSync,
    readDeclaredChildTypesSync,
    readOwnAncestorSync,
    findTypePathOnDisk,
    isTypeAbstractInBranch,
    extractStubClassJsSync,
    scaffoldModuleTreeSync,
    parseModuleList,
    inferStructureIcon,
    ensureIconField,
    ensureModelField,
    parseCreateDevice,
    findChildWithModel,
    roleMetaNameSync,
    readMetaClassPropsSync,
    inspectTopLevelClassScript,
    stripTopLevelPluginDisable,
    setTopLevelPluginDisabled,
} from './class/scaffold.js';
import {
    buildBasePassportClassJs,
    buildProjectPassportClassJs,
    scaffoldBaseOrganizationSync,
    scaffoldProjectSync,
    seedBaseTemplateDemoData,
} from './class/base-template.js';
import { classScriptStatics } from './class/script.js';
import { activePluginsFor, getActivePlugin, pluginLayersVersion, isRootLibraryPlugin } from './class/plugin-layers.js';
import { classFeedMethods } from './class/feed.js';
import { classSecurityMethods, parseStaticSecretSpec, resolveStaticSecretSpec } from './class/security.js';
import { structureItemRank } from './class/structure-order.js';
import { classSearchMethods } from './class/search.js';
import { classArchiveMethods } from './class/archive.js';
import { workspaceStackOfClassItem } from './class/workspace.js';
import {
    isModuleType,
    resolveSystemModuleEntrySync,
    evaluateModuleStatusSync,
    clearModuleConnectState,
    clearModulesScanCache,
    scanModulesDirSync,
} from './class/module-status.js';
import * as LOGS from './logs.js';
import { getCachedPluginUpdateInfo, slugifyModuleId } from '../modules/marketplace/index.js';
import { runtimeScheduler } from '../modules/agent/runtime-scheduler.js';

export { looksLikeFileId };

async function collectTypeOwners(cls, includeSelf = false) {
    const chain = [];
    const seen = new Set();
    const walkAnc = async (node) => {
        if (!node)
            return;
        const key = node.real_dir || node.path || '';
        if (key && seen.has(key))
            return;
        if (key)
            seen.add(key);
        const metaDir = node.meta_folder?.real_dir || (node.real_dir && node.type ? path.join(node.real_dir, node.type) : '');
        const rawAnc = readOwnAncestorSync(metaDir);
        if (rawAnc && globalThis.WORK) {
            const target = await globalThis.WORK.get_item(rawAnc).catch(() => null);
            if (target && target !== node)
                await walkAnc(target);
        }
        chain.push(node);
    };
    const parents = [];
    for (let cur = cls?.$parent; cur; cur = cur.$parent)
        parents.unshift(cur);
    if (globalThis.WORK && parents[0] !== globalThis.WORK)
        parents.unshift(globalThis.WORK);
    for (const p of parents)
        await walkAnc(p);
    if (cls && cls !== globalThis.WORK) {
        if (includeSelf) {
            await walkAnc(cls);
        }
        else {
            const metaDir = cls.meta_folder?.real_dir || (cls.real_dir && cls.type ? path.join(cls.real_dir, cls.type) : '');
            const rawAnc = readOwnAncestorSync(metaDir);
            if (rawAnc && globalThis.WORK) {
                const target = await globalThis.WORK.get_item(rawAnc).catch(() => null);
                if (target && target !== cls)
                    await walkAnc(target);
            }
        }
    }
    // Активные для точки плагины объявляют типы в своей ветке `$folder/$class` (канон 5.1):
    // ставим их после `$server` и до проектов/ролей/данных — проект остаётся сильнее своих плагинов.
    try {
        const active = await activePluginsFor(cls);
        if (active.length) {
            const pluginNodes = [];
            const seen = new Set();
            const addPlugin = async (node) => {
                if (!node || seen.has(node))
                    return;
                seen.add(node);
                const rawAnc = readOwnAncestorSync(node?.meta_folder?.real_dir);
                if (rawAnc && globalThis.WORK) {
                    let target = await globalThis.WORK.get_item(rawAnc).catch(() => null);
                    if (Array.isArray(target))
                        target = target.at(-1);
                    if (target && target !== node && isModuleType(target?.type))
                        await addPlugin(target);
                }
                pluginNodes.push(node);
            };
            for (const entry of active)
                await addPlugin(entry.plugin);
            if (pluginNodes.length) {
                // Слои плагинов — после корня WORK (`$server`) и до проектов/ролей/данных:
                // проект остаётся сильнее своих плагинов.
                const rootIdx = chain.indexOf(globalThis.WORK);
                const at = rootIdx >= 0 ? rootIdx + 1 : 0;
                chain.splice(at, 0, ...pluginNodes);
            }
        }
    }
    catch { /* без плагинных типов */ }
    return chain;
}

function ownerClassBranchDir(owner) {
    if (!owner)
        return '';
    const type = owner.meta_folder?.id || owner.type;
    if (!owner.real_dir || !type)
        return '';
    return path.join(owner.real_dir, type, '$folder', '$class');
}

const ACCESS_DENIED = 'Доступ запрещён';

export class $class extends $folder {
    static sourceUrl = import.meta.url;
    static safeNodeName = safeNodeName;

    /** Встроенная роль (прикладные роли — узлы дерева `$role`, см. declared_roles). */
    static ROLES = { BOSS: 'BOSS' };

    static POLICY = POLICY;

    /** Уровни доступа к методам. */
    static ACCESS_LEVEL = { READ: 'read', WRITE: 'write', BOSS: 'BOSS' };

    /** Проверить, что путь childPath находится внутри parentPath. */
    static isPathInside(childPath, parentPath) {
        if (!childPath || !parentPath) return false;
        if (childPath === parentPath) return true;
        return childPath.startsWith(parentPath + '/');
    }

    /** uid пользователя из params.session (сессия host). */
    static resolveUid(params = {}) {
        const session = params?.session;
        if (!session)
            return null;
        if (session.principal?.id)
            return session.principal.id;
        return typeof session.uid === 'string' && session.uid ? session.uid : null;
    }

    get $public() {
        return {
            get label() {
                return this.DATA?.label || this.id;
            },
            get icon() {
                if (this.type === '$plugin' || this.type === '$module')
                    return this.DATA?.icon || 'odant:module';
                if (this.DATA?.modulesContainer || (this.type === '$domain' && (this.id === 'PLUGINS' || this.id === 'MODULES')))
                    return this.DATA?.icon || 'odant:module';
                if (this.type === '$structure' || this.DATA?.isRole)
                    return this.DATA?.icon || 'odant:structure';
                return this.DATA?.icon;
            },
            get isCustom() {
                return !WORK.types.includes(this.type);
            },
            get disabled() {
                if (typeof this.DATA?.disabled === 'boolean')
                    return this.DATA.disabled;
                return this._ownClassDisabledSync() || this._parentClassDisabledSync();
            },
            get allowCheck() {
                if (typeof this.DATA?.allowCheck === 'boolean')
                    return this.DATA.allowCheck;
                return isModuleType(this.type);
            },
            get enabled() {
                return !this.disabled;
            },
            get localDisabled() {
                if (typeof this.DATA?.localDisabled === 'boolean')
                    return this.DATA.localDisabled;
                return this._ownClassDisabledSync();
            },
            get localEnabled() {
                return !this.localDisabled;
            },
            get parentDisabled() {
                if (typeof this.DATA?.parentDisabled === 'boolean')
                    return this.DATA.parentDisabled;
                return this._parentClassDisabledSync();
            },
            get systemBlocked() {
                if (!isModuleType(this.type))
                    return undefined;
                return this.DATA?.systemBlocked === true;
            },
            get roleIds() {
                const declared = this._declaredRolesSync();
                const out = {
                    BOSS: this._roleIds($class.ROLES.BOSS, declared).filter(id => !WORKPLACES.isPseudoUser(id)),
                };
                if (this.DATA?.isRole === true) {
                    const users = WORKPLACES.normalizeStructureUsers(this.DATA?.['#security'], { isRole: true })
                        .filter(id => !WORKPLACES.isPseudoUser(id));
                    if (users.length)
                        out.USER = users;
                }
                for (const role of Object.keys(declared)) {
                    if (role === $class.ROLES.BOSS)
                        continue;
                    const ids = this._roleIds(role, declared).filter(id => !WORKPLACES.isPseudoUser(id));
                    if (ids.length)
                        out[role] = ids;
                }
                return out;
            },
            get hasSecurity() {
                const sec = this.DATA?.['#security'];
                if (!sec || typeof sec !== 'object')
                    return false;
                if (WORKPLACES.hasRoleUser(sec))
                    return true;
                return Object.values(sec).some(v => Array.isArray(v) && v.length > 0);
            },
            get declaredRoles() {
                return this._declaredRolesSync();
            },
            get mainTreeChildren() {
                return this.DATA?.mainTreeChildren;
            },
            get color() {
                return this.DATA?.color;
            },
            get iconSize() {
                return this.DATA?.iconSize;
            },
            get treeOrder() {
                return this.DATA?.treeOrder;
            },
            get isStructure() {
                return this.DATA?.isStructure;
            },
            get isProject() {
                return this.DATA?.isProject;
            },
            get isRole() {
                return this.DATA?.isRole;
            },
            get objects() {
                return this.DATA?.objects ? true : undefined;
            },
            get objectCount() {
                return this.DATA?.objectCount;
            },
            get capabilities() {
                if (this.type !== '$ai')
                    return undefined;
                return this.DATA?.capabilities ?? this.DATA?.$public?.capabilities;
            },
            get modality() {
                if (this.type !== '$ai')
                    return undefined;
                return this.DATA?.modality ?? this.DATA?.$public?.modality;
            },
            get allowUse() {
                return this._evalClassAllowUseSync();
            },
            get moduleStatus() {
                if (!isModuleType(this.type) && this.type !== '$ai')
                    return undefined;
                if (typeof this.DATA?.moduleStatus === 'string')
                    return this.DATA.moduleStatus;
                const localEnabled = !this._ownClassDisabledSync() && !this._parentClassDisabledSync();
                return evaluateModuleStatusSync(this, {
                    rootDir: globalThis.WORK?.real_dir || process.cwd(),
                    localEnabled,
                    systemBlocked: Boolean(this.DATA?.systemBlocked),
                    allowUse: this._evalClassAllowUseSync(),
                }).status;
            },
            get moduleStatusReason() {
                if (!isModuleType(this.type) && this.type !== '$ai')
                    return undefined;
                if (typeof this.DATA?.moduleStatusReason === 'string')
                    return this.DATA.moduleStatusReason;
                const localEnabled = !this._ownClassDisabledSync() && !this._parentClassDisabledSync();
                return evaluateModuleStatusSync(this, {
                    rootDir: globalThis.WORK?.real_dir || process.cwd(),
                    localEnabled,
                    systemBlocked: Boolean(this.DATA?.systemBlocked),
                    allowUse: this._evalClassAllowUseSync(),
                }).reason;
            },
            get aiActive() {
                if (this.type !== '$ai' && this.type !== '$provider')
                    return undefined;
                if (typeof this.DATA?.aiActive === 'boolean')
                    return this.DATA.aiActive;
                return evaluateAiNodeActivitySync(this, globalThis.WORK?.real_dir || process.cwd()).active;
            },
            get aiStatusReason() {
                if (this.type !== '$ai' && this.type !== '$provider')
                    return undefined;
                if (typeof this.DATA?.aiStatusReason === 'string')
                    return this.DATA.aiStatusReason;
                return evaluateAiNodeActivitySync(this, globalThis.WORK?.real_dir || process.cwd()).reason;
            },
        };
    }

    get size() {
        return this.meta_folder.size;
    }

    get METADATA() {
        return Object.assign({ FIELDS: [], STATIC: [] }, this.DATA?.METADATA || {});
    }

    /** Загрузить и объединить class.js класса из цепочки наследования. */
    async load(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.READ);
        let files = await this.get_item('~/class.js');
        files = (files || []).filter(f => f.id === 'class.js');
        return $server.mergeFiles(files, params.reset);
    }

    /** Импортировать class.js класса как ES-модуль (с подмешиванием закрытого слоя `#system/class.js` на сервере). */
    async import(params = {}) {
        const data = await this.load(params);
        const obj = await this.constructor.importScript(data);
        if (obj && typeof obj === 'object' && typeof this._mergeSystemClassData === 'function')
            await this._mergeSystemClassData(obj);
        return obj;
    }

    /** Вычислить `get allowUse()` / `allowUse` на классе (для `$handler` не применяется — у него свой `_usable`). */
    _evalClassAllowUseSync() {
        if (this.type === '$handler' || !this.DATA || typeof this.DATA !== 'object')
            return true;
        try {
            const desc = Object.getOwnPropertyDescriptor(this.DATA, 'allowUse');
            if (desc?.get) {
                const res = desc.get.call(this);
                if (res && typeof res.then === 'function')
                    return true;
                return res !== false;
            }
            const raw = this.DATA.allowUse;
            if (typeof raw === 'boolean')
                return raw;
            if (typeof raw === 'function') {
                const res = raw.call(this);
                if (res && typeof res.then === 'function')
                    return true;
                return res !== false;
            }
        }
        catch {
            return true;
        }
        return true;
    }

    async _evalClassAllowUse() {
        if (this.type === '$handler' || !this.DATA || typeof this.DATA !== 'object')
            return true;
        try {
            const desc = Object.getOwnPropertyDescriptor(this.DATA, 'allowUse');
            if (desc?.get)
                return (await desc.get.call(this)) !== false;
            const raw = this.DATA.allowUse;
            if (typeof raw === 'boolean')
                return raw;
            if (typeof raw === 'function')
                return (await raw.call(this)) !== false;
        }
        catch {
            return true;
        }
        return true;
    }

    async info(p = { deep: 0, reset: false }) {
        p.deep = +p.deep;
        if (p.reset)
            this.reset();
        await this.init;
        const cnt = await classObjectCount(this.path, this.type);
        if (this.DATA)
            this.DATA.objectCount = cnt > 0 ? cnt : undefined;
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const disState = await this._syncDisabledState(p);
        this._syncInstanceLabel?.();
        const classAllowUse = await this._evalClassAllowUse();
        if (isModuleType(this.type) && this.DATA) {
            const st = evaluateModuleStatusSync(this, {
                rootDir,
                localEnabled: !disState.localDisabled && !disState.parentDisabled,
                systemBlocked: disState.systemBlocked,
                allowUse: classAllowUse,
            });
            this.DATA.moduleStatus = st.status;
            this.DATA.moduleStatusReason = st.reason;
            this.DATA.licenseMissing = st.licenseMissing === true ? true : undefined;
        }
        if (this.DATA?.marketplace && typeof this.DATA.marketplace === 'object') {
            if (this.DATA.marketplace.forSale === true) {
                this.DATA.subIcon = 'carbon:currency';
                this.DATA.subIconColor = '#d97706';
            }
            else if (this.DATA.subIcon === 'carbon:currency') {
                this.DATA.subIcon = '';
                this.DATA.subIconColor = '';
            }
        }
        if ((this.type === '$provider' || this.type === '$ai') && this.DATA) {
            const act = evaluateAiNodeActivitySync(this, rootDir);
            this.DATA.aiActive = act.active;
            this.DATA.aiStatusReason = act.reason;
            if (this.type === '$ai') {
                const st = evaluateModuleStatusSync(this, {
                    rootDir,
                    localEnabled: !disState.disabled,
                    systemBlocked: disState.systemBlocked || disState.parentDisabled,
                    allowUse: classAllowUse,
                });
                this.DATA.moduleStatus = st.status;
                this.DATA.moduleStatusReason = st.reason;
            }
        }
        this.invalidate?.('disabled', 'enabled', 'localDisabled', 'localEnabled', 'parentDisabled', 'systemBlocked', 'allowUse', 'moduleStatus', 'moduleStatusReason', 'aiActive', 'aiStatusReason');
        const arg = Object.assign({}, p);
        const out = await super.info(arg);
        if (classAllowUse === false && out && typeof out === 'object') {
            out.allowUse = false;
            if (typeof this.DATA?.allowUseReason === 'string' && this.DATA.allowUseReason)
                out.allowUseReason = this.DATA.allowUseReason;
        }
        if (this.DATA?.objects && out && typeof out === 'object')
            out.objects = true;
        if (this.DATA?.supportHub === true && out && typeof out === 'object')
            out.supportHub = true;
        if (this.allowCheck && out && typeof out === 'object')
            out.allowCheck = true;
        else if (this.DATA?.allowCheck === false && out && typeof out === 'object')
            out.allowCheck = false;
        if (this.DATA?.allowDisable === false && out && typeof out === 'object')
            out.allowDisable = false;
        if (typeof this.DATA?.iconFill === 'string' && this.DATA.iconFill && out && typeof out === 'object')
            out.iconFill = this.DATA.iconFill;
        if (typeof this.DATA?.color === 'string' && this.DATA.color && out && typeof out === 'object')
            out.color = this.DATA.color;
        if (typeof this.DATA?.iconSize === 'string' && this.DATA.iconSize && out && typeof out === 'object')
            out.iconSize = this.DATA.iconSize;
        if (typeof this.DATA?.subIcon === 'string' && this.DATA.subIcon && out && typeof out === 'object')
            out.subIcon = this.DATA.subIcon;
        if (typeof this.DATA?.subIconColor === 'string' && this.DATA.subIconColor && out && typeof out === 'object')
            out.subIconColor = this.DATA.subIconColor;
        if (out && typeof out === 'object') {
            const mpMeta = this.DATA?.marketplace && typeof this.DATA.marketplace === 'object' ? this.DATA.marketplace : null;
            if (mpMeta)
                out.marketplace = mpMeta;
            const isRootPluginNode = isRootLibraryPlugin(this)
                && !this.DATA?.ownData?.ancestor;
            if (isRootPluginNode)
                out.marketplaceCheckable = true;
            const mpId = mpMeta?.moduleId || (isRootPluginNode ? slugifyModuleId(this.id) : '');
            const upd = mpId && !this.DATA?.ownData?.ancestor ? getCachedPluginUpdateInfo(mpId) : null;
            if (upd && upd.hasUpdate)
                out.pluginUpdate = upd;
            if (mpMeta && mpMeta.moduleId && mpMeta.source !== 'authored')
                out.marketplaceCheckable = true;
        }
        const ownVer = this.DATA?.ownData?.version;
        const effVer = (ownVer !== undefined && ownVer !== null && ownVer !== '')
            ? ownVer
            : ((this.DATA?.version !== undefined && this.DATA?.version !== null && this.DATA?.version !== '')
                ? this.DATA.version
                : this.DATA?.marketplace?.version);
        if (effVer !== undefined && effVer !== null && effVer !== '' && out && typeof out === 'object')
            out.version = effVer;
        if (typeof this.DATA?.category === 'string' && this.DATA.category && out && typeof out === 'object')
            out.category = this.DATA.category;
        if (out && typeof out === 'object') {
            if (typeof this.DATA?.publishTarget === 'string' && this.DATA.publishTarget)
                out.publishTarget = this.DATA.publishTarget;
            if (typeof this.DATA?.publishable === 'boolean')
                out.publishable = this.DATA.publishable;
        }
        if (this.DATA?.groupByCategory === true && out && typeof out === 'object')
            out.groupByCategory = true;
        // Карточке свойств нужен метод-источник контекста (`$info`) — без него условия `when` ломаются.
        if (typeof this.DATA?.requisitesInfoMethod === 'string' && this.DATA.requisitesInfoMethod.trim() && out && typeof out === 'object')
            out.requisitesInfoMethod = this.DATA.requisitesInfoMethod.trim();
        if (this.DATA?.modulesContainer === true && out && typeof out === 'object')
            out.modulesContainer = true;
        if (this.DATA?.licenseMissing === true && out && typeof out === 'object')
            out.licenseMissing = true;
        if (typeof this.DATA?.treeOrder === 'number' && out && typeof out === 'object')
            out.treeOrder = this.DATA.treeOrder;
        if (out && typeof out === 'object')
            out.structureRank = structureItemRank(this);
        const workspaceGroup = this.DATA?.workspaceGroup;
        if (workspaceGroup && typeof workspaceGroup === 'object' && out && typeof out === 'object')
            out.workspaceGroup = workspaceGroup;
        else if (typeof workspaceGroup === 'string' && workspaceGroup && out && typeof out === 'object')
            out.workspaceGroup = workspaceGroup;
        if (out && typeof out === 'object') {
            const workspaceStack = await workspaceStackOfClassItem(this, out).catch(() => null);
            if (workspaceStack)
                out.workspaceStack = workspaceStack;
        }
        if (this.DATA?.isRole === true && out && typeof out === 'object')
            out.roleUser = await this.effectiveRoleUser().catch(() => null);
        else if (this._isStructNodeSync?.() && !this.DATA?.isUser && !this.DATA?.usersContainer && out && typeof out === 'object')
            out.roleUser = await this.effectiveOwner().catch(() => null);
        this._applyTreeSectionInfo?.(out);
        if (this.DATA?.hiddenInTree === true && out && typeof out === 'object')
            out.hiddenInTree = true;
        if (this.DATA?.flattenInTree === true && out && typeof out === 'object')
            out.flattenInTree = true;
        if (p?.tree === 'main' && this._hasRootSectionFlag?.() !== true && typeof this.computeTreeSubtitle === 'function' && out && typeof out === 'object') {
            const sub = await Promise.resolve(this.computeTreeSubtitle(p)).catch(() => '');
            if (sub)
                out.treeSubtitle = sub;
        }
        if (out && typeof out === 'object' && await this.isTransitOnly(p).catch(() => false))
            out.transitOnly = true;
        return out;
    }

    static async resolveTypeChain(cls, type, { includeSelf = false } = {}) {
        if (!type)
            return ['$class'];
        if (type === '$class')
            return ['$class'];
        // Быстрый путь: базовые типы объявлены в ветке корня WORK — плагины не нужны.
        const rootBranch = ownerClassBranchDir(globalThis.WORK);
        if (rootBranch) {
            const base = findTypePathOnDisk(rootBranch, type);
            if (base)
                return base;
        }
        const owners = await collectTypeOwners(cls, includeSelf);
        for (const owner of owners) {
            const branchDir = ownerClassBranchDir(owner);
            const found = findTypePathOnDisk(branchDir, type);
            if (found)
                return found;
        }
        // Fallback для тестов-моков WORK.$folder.find_item без ФС
        if (globalThis.WORK?.$folder && typeof globalThis.WORK.$folder.find_item === 'function' && !fs.existsSync(ownerClassBranchDir(globalThis.WORK))) {
            const folder = await globalThis.WORK.$folder.find_item(type, item => item.id?.[0] === '$' && item.id !== '$file');
            if (folder?.path)
                return folder.path.split('/').slice(3);
        }
        return ['$class', type];
    }

    static async isAbstractType(cls, type) {
        if (!type || type === '$class')
            return true;
        const rootBranch = ownerClassBranchDir(globalThis.WORK);
        if (rootBranch) {
            const base = findTypePathOnDisk(rootBranch, type);
            if (base)
                return isTypeAbstractInBranch(rootBranch, base);
        }
        const owners = await collectTypeOwners(cls, true);
        for (const owner of owners) {
            const branchDir = ownerClassBranchDir(owner);
            const found = findTypePathOnDisk(branchDir, type);
            if (found)
                return isTypeAbstractInBranch(branchDir, found);
        }
        return false;
    }

    /** Проверить правило 2.1: папка типа в ветке `$folder/$class` не может противоречить цепочке выше. */
    static async assertTypeBranchChain(owner, segsAfterClass) {
        if (!Array.isArray(segsAfterClass) || !segsAfterClass.length)
            return;
        const owners = await collectTypeOwners(owner, false);
        for (let i = 0; i < segsAfterClass.length; i++) {
            const type = segsAfterClass[i];
            if (!type || type[0] !== '$' || type === '$folder' || type === '$file' || type === '$class')
                continue;
            const proposed = ['$class', ...segsAfterClass.slice(0, i + 1)];
            let declared = null;
            for (const up of owners) {
                if (up === owner)
                    continue;
                const found = findTypePathOnDisk(ownerClassBranchDir(up), type);
                if (found) {
                    declared = found;
                    break;
                }
            }
            if (!declared) {
                const ownFound = findTypePathOnDisk(ownerClassBranchDir(owner), type);
                if (ownFound)
                    declared = ownFound;
            }
            if (declared && declared.join('/') !== proposed.join('/')) {
                throw new Error(`цепочка типа ${type} (${proposed.join('/')}) противоречит объявлению выше (${declared.join('/')})`);
            }
        }
    }

    get type_chain() {
        const ver = pluginLayersVersion();
        const cache = this[R].cache;
        if (cache._typeChain && cache._typeChainVersion === ver)
            return cache._typeChain;
        cache._typeChainVersion = ver;
        return cache._typeChain = new AsyncPromise(async () => {
            return $class.resolveTypeChain(this, this.type);
        });
    }

    /** Найти активный для этой точки экземпляр плагина по id или WORK-пути (`getPlugin('DuckDuckGo')`). */
    async getPlugin(pluginId) {
        return getActivePlugin(this, pluginId);
    }

    get $distr_folder() {
        return new AsyncPromise(async () => {
            let folder = await this.$folder;
            for (const step of await this.type_chain) {
                folder = await folder._get_next_item(step, $folder);
                if (!folder)
                    break;
            }
            return folder;
        });
    }

    async loadMergedBaseline(excludeSpec, files) {
        files ??= await this.get_item('~/class.js');
        if (typeof excludeSpec === 'number') {
            files = (files || []).slice(0, -excludeSpec);
        }
        else if (Array.isArray(excludeSpec) && excludeSpec.length) {
            const skip = new Set(excludeSpec.filter(Boolean).map(d => path.resolve(d, 'class.js')));
            files = (files || []).filter(f => f?.real_dir && !skip.has(path.resolve(f.real_dir)));
        }
        if (!files?.length)
            return {};
        const script = await $server.mergeFiles(files);
        return this.constructor.importScript(script);
    }

    /** Id полей/статических свойств из METADATA (для валидации выражений при сохранении class.js). */
    static _collectMetadataIds(meta) {
        const fields = new Set(), statics = new Set();
        const walk = (list, set) => {
            for (const f of Array.isArray(list) ? list : []) {
                if (!f?.id)
                    continue;
                set.add(String(f.id));
                const sub = Array.isArray(f.fields) ? f.fields : Array.isArray(f.FIELDS) ? f.FIELDS : Array.isArray(f.columns) ? f.columns : null;
                if (sub)
                    walk(sub, set);
            }
        };
        walk(meta?.FIELDS, fields);
        walk(meta?.STATIC, statics);
        return { fields, statics };
    }

    /** Проверить expression/when/calc в METADATA перед записью class.js (единая серверная точка для UI и ИИ). */
    static validateMetadataExpressionsForSave(incomingMeta, baseMeta = {}, { skipNames = false } = {}) {
        if (!incomingMeta || typeof incomingMeta !== 'object')
            return;
        const base = this._collectMetadataIds(baseMeta);
        const own = this._collectMetadataIds(incomingMeta);
        const allowedNames = new Set([...base.fields, ...own.fields]);
        const staticNames = new Set([...base.statics, ...own.statics]);
        const errors = validateMetadataExpressions(incomingMeta, { allowedNames, staticNames, skipNames });
        if (errors.length) {
            throw new Error('Некорректные выражения полей: ' + errors.slice(0, 4)
                .map(e => `${e.field}.${e.key}: ${e.message}`).join('; '));
        }
    }

    /** Сохранить составной class.js: открытую часть в метапапку (`self`/`inherit`), закрытую (`#security` и `isSecret`-поля) в `#system/`. */
    async save(params = {}) {
        const { post } = params;
        await this.init;
        let allowViaRole = false;
        let isOwnRoleBoss = false;
        if (this.DATA?.isRole === true) {
            const isParentMgr = await this.isParentRoleManager(params).catch(() => false);
            isOwnRoleBoss = !isParentMgr && await this.isOwnRoleBoss(params).catch(() => false);
            if (isParentMgr || isOwnRoleBoss)
                allowViaRole = true;
        }
        if (!allowViaRole)
            await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);

        const incoming = await this.constructor.importScript('export default ' + post);
        if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming))
            throw new Error('Некорректный формат данных class.js');
        if (incoming['#security'] && typeof incoming['#security'] === 'object') {
            if (Object.prototype.hasOwnProperty.call(incoming['#security'], 'USER'))
                throw new Error('Поле #security.USER упразднено: используйте BOSS и USERS');
            if (Object.prototype.hasOwnProperty.call(incoming['#security'], 'DELEGATE'))
                throw new Error('Поле #security.DELEGATE упразднено: используйте #system/delegations.json');
        }
        // Собственный BOSS роли меняет свойства роли, но не #security (для BOSS/USERS/LINKS есть security_update)
        if (isOwnRoleBoss && '#security' in incoming)
            throw new Error('Доступ запрещён');

        const curData = (await this.import?.().catch(() => null)) || this.DATA || {};
        this.constructor.validateMetadataExpressionsForSave(incoming?.METADATA, curData?.METADATA);
        const staticById = new Map();
        for (const f of Array.isArray(curData?.METADATA?.STATIC) ? curData.METADATA.STATIC : []) {
            if (f?.id)
                staticById.set(f.id, f);
        }
        for (const f of Array.isArray(incoming?.METADATA?.STATIC) ? incoming.METADATA.STATIC : []) {
            if (f?.id)
                staticById.set(f.id, f);
        }
        const staticFields = [...staticById.values()];
        const systemPatch = {};
        if (incoming && typeof incoming === 'object' && '#security' in incoming) {
            systemPatch['#security'] = incoming['#security'];
            delete incoming['#security'];
        }
        if (incoming && typeof incoming === 'object' && staticFields.some(f => f?.secret || f?.isSecret)) {
            for (const f of staticFields) {
                if (!f?.id || !(f.id in incoming))
                    continue;
                const spec = resolveStaticSecretSpec(f);
                if (!spec)
                    continue;
                let val = incoming[f.id];
                delete incoming[f.id];
                if (typeof f.normalize === 'function') {
                    val = f.normalize(val == null ? '' : String(val));
                }
                else if (String(f.type || '').toLowerCase() !== 'password' && typeof val === 'string') {
                    val = val.trim();
                }
                else if (val == null) {
                    val = '';
                }
                if (f.required && !String(val).trim())
                    throw new Error(`Заполните обязательное поле «${f.label || f.id}»`);
                systemPatch[spec.key] = val;
            }
        }
        let secretsSaved = false;
        if (Object.keys(systemPatch).length) {
            await this._saveSystemClassPatch(systemPatch, params);
            secretsSaved = true;
            try {
                const { resetServiceRegistry } = await import('../modules/agent/tools/services.js');
                resetServiceRegistry?.();
            }
            catch { /* ignore */ }
        }

        const hasNonSecretProps = incoming && typeof incoming === 'object' && Object.keys(incoming).length > 0;
        if (!hasNonSecretProps && secretsSaved) {
            if (isModuleType(this.type))
                clearModuleConnectState(this.path);
            // Секреты живут в #system/class.js и не входят в merge-цепочку class.js.
            resetMergeCaches({ files: [] });
            this.reset(undefined, { localOnly: true });
            this.DATA = await this.import();
            if (await this._isStructure())
                LINKS.reset();
            this.reset();
            return true;
        }

        const self_folder = this.meta_folder;
        const distributed_folder = await this.$distr_folder;

        const [self_raw, inherit_raw] = this.constructor.separateInheritData(incoming);

        const dataJsFiles = await this.get_item('~/class.js');
        const ownLayerDirs = [self_folder?.dir, distributed_folder?.dir].filter(Boolean);
        const baseSelf = await this.loadMergedBaseline(ownLayerDirs, dataJsFiles);
        const baseInherit = baseSelf;
        const self_data = this.constructor.pruneMeta(self_raw, baseSelf);
        const inherit_data = this.constructor.pruneMeta(inherit_raw, baseInherit);

        const self_to_save = this.constructor.getDifference(self_data, baseSelf);
        if (self_to_save && typeof self_to_save === 'object' && '#security' in self_to_save)
            delete self_to_save['#security'];
        if (inherit_data && typeof inherit_data === 'object' && '#security' in inherit_data)
            delete inherit_data['#security'];

        // Автоматическая версия класса: инкремент собственной версии при каждом сохранении определения
        const ownClassJsPath = self_folder?.real_dir ? path.join(self_folder.real_dir, 'class.js') : '';
        const prevOwnVersion = readClassVersionFromDiskSync(ownClassJsPath);
        const nextVersion = nextClassVersion(prevOwnVersion);
        if (self_to_save && typeof self_to_save === 'object') {
            self_to_save.version = nextVersion;
            if (self_to_save.marketplace && typeof self_to_save.marketplace === 'object')
                self_to_save.marketplace = { ...self_to_save.marketplace, version: String(nextVersion) };
        }

        const fileParams = Object.assign({ ignore_save_logs: true, _skipVersionBump: true }, params, { filename: 'class.js' });
        const toDataScript = data => 'export default ' + this.constructor.toScript(data);

        const writes = [
            self_folder.save_file(Object.assign({}, fileParams, { post: toDataScript(self_to_save) })),
        ];
        const changedClassJs = [ownClassJsPath].filter(Boolean);
        const hasInherit = Array.isArray(inherit_data)
            ? inherit_data.length > 0
            : inherit_data && Object.keys(inherit_data).length > 0;
        if (hasInherit) {
            const dist_to_save = this.constructor.getDifference(inherit_data, baseInherit);
            const hasDistSave = Array.isArray(dist_to_save)
                ? dist_to_save.length > 0
                : dist_to_save && Object.keys(dist_to_save).length > 0;
            if (hasDistSave) {
                writes.push(distributed_folder.save_file(Object.assign({}, fileParams, {
                    post: toDataScript(dist_to_save),
                })));
                if (distributed_folder?.real_dir)
                    changedClassJs.push(path.join(distributed_folder.real_dir, 'class.js'));
            }
        }
        await Promise.all(writes);

        if (isModuleType(this.type))
            clearModuleConnectState(this.path);
        resetMergeCaches({ files: changedClassJs });
        this.reset(undefined, { localOnly: true });
        this.DATA = await this.import();
        if (await this._isStructure())
            LINKS.reset();
        // Рассылаем WS-уведомление уже после обновления кэшей и DATA, чтобы клиентский reload сразу получил свежие свойства
        this.reset();
        // Изменение class.js плагина/его шаблонного класса пересобирает проекцию в контейнере установки
        // (`$project` или `/USERS`); корневая библиотека `/PLUGINS` сама классы не проецирует.
        try {
            const projected = await syncPluginProjectionForItem(this, { rootDir: globalThis.WORK?.real_dir || process.cwd() });
            if (projected)
                globalThis.WORK?.reset?.();
        }
        catch (err) {
            console.warn('[plugins] проекция классов после сохранения:', String(err?.message || err));
        }

        return true;
    }

    /** Автоматически увеличить собственную версию класса в его `class.js` на +1. */
    async bumpClassVersion() {
        const metaDir = this.meta_folder?.real_dir;
        if (!metaDir)
            return null;
        const classFile = path.join(metaDir, 'class.js');
        const nextVer = await bumpClassVersionFile(classFile);
        if (nextVer != null) {
            resetMergeCaches({ files: [classFile] });
            this.reset(undefined, { localOnly: true });
            this.DATA = await this.import().catch(() => this.DATA);
            this.reset();
        }
        return nextVer;
    }

    async save_file(params = {}) {
        if (params.filename === 'data.logs') {
            if (params.session && params.session.$user !== globalThis.WORK)
                throw new Error(ACCESS_DENIED);
            return LOGS.saveDataLogRow(this, params);
        }
        await this.init;
        // Все задачи (.task) роли физически хранятся в ближайшем вверх проекте (db: true) с привязкой rolePath
        if (this.DATA?.isRole === true && String(params.filename || '').toLowerCase().endsWith('.task')) {
            await this.assertAccess(params, $class.ACCESS_LEVEL.WRITE, this.meta_folder);
            let proj = null;
            for (let cur = this.$parent; cur; cur = cur.$parent) {
                await cur.init?.catch?.(() => {});
                if (cur.DATA?.isProject === true || cur.DATA?.db === true) {
                    proj = cur;
                    break;
                }
            }
            if (proj) {
                let nextPost = params.post;
                try {
                    const obj = typeof nextPost === 'string'
                        ? JSON.parse(nextPost)
                        : (nextPost && typeof nextPost === 'object' && !Buffer.isBuffer(nextPost) ? { ...nextPost } : null);
                    if (obj && typeof obj === 'object') {
                        obj.rolePath ??= this.path;
                        obj.contextPath ??= this.path;
                        if (obj.type === 'task' && !obj.author) {
                            const authorUid = params?.session?.uid || params?.sender || this.constructor.resolveUid(params) || '';
                            if (authorUid) {
                                obj.author = authorUid;
                                obj.authorUid = authorUid;
                            }
                        }
                        nextPost = JSON.stringify(obj, null, 2);
                    }
                }
                catch { /* keep raw */ }
                const storage = await proj.work_zone(params);
                const folder = await storage.getFolderToSaveFile(params);
                return folder.save_file({
                    ...params,
                    post: nextPost,
                    sender: params?.session?.uid || params?.sender,
                    session: undefined,
                });
            }
        }
        const storage = await this.work_zone(params);
        const folder = await storage.getFolderToSaveFile(params);
        return folder.save_file(params);
    }

    async get_write_stream(params) {
        const storage = await this.work_zone(params);
        const folder = await storage.getFolderToSaveFile(params);
        return folder.get_write_stream(params);
    }

    /** Ближайший модуль ($module | $provider | $mcp), которому принадлежит этот узел. */
    _enclosingModule() {
        for (let cur = this; cur; cur = cur.$parent) {
            if (cur instanceof $class && isModuleType(cur.type))
                return cur;
        }
        return null;
    }

    /** Проверить свойства верхнего уровня в `export default { ... }` по AST (без ложных срабатываний на METADATA и вложенные объекты). */
    static _inspectTopLevelClassScript(txt) {
        return inspectTopLevelClassScript(txt);
    }

    /** Распознать признак деактивации на верхнем уровне локального class.js (`disabled: true`, `enabled: false`, `blocked: true`). */
    static parseOwnClassDisabledText(txt) {
        return $class._inspectTopLevelClassScript(txt).disabled;
    }

    /** Есть ли явный `label` у самого экземпляра (или его `ancestor`) на диске. */
    _hasOwnOrAncestorLabelSync() {
        let found = false;
        try {
            const seen = new Set();
            let curDir = this.real_dir;
            let curType = this.type;
            const rootDir = path.resolve(globalThis.WORK?.real_dir || process.cwd());
            for (let hops = 0; curDir && curType && hops < 6; hops++) {
                const metaDir = path.join(curDir, curType);
                const clsFile = path.join(metaDir, 'class.js');
                if (seen.has(clsFile))
                    break;
                seen.add(clsFile);
                const props = readMetaClassPropsSync(metaDir);
                if (props.exists) {
                    if (props.hasLabel) {
                        found = true;
                        break;
                    }
                    const anc = props.ancestor;
                    if (!anc)
                        break;
                    const ancDir = path.resolve(rootDir, ...anc.replace(/^\/+/, '').split('/').filter(Boolean));
                    if (!ancDir.startsWith(rootDir + path.sep) && ancDir !== rootDir)
                        break;
                    curDir = ancDir;
                    const metaName = fs.existsSync(ancDir)
                        ? fs.readdirSync(ancDir).find(n => n[0] === '$' && n !== '$folder' && n !== '$file')
                        : '';
                    curType = metaName || curType;
                    continue;
                }
                break;
            }
        }
        catch { /* ignore */ }
        this._ownHasLabelCache = found;
        return found;
    }

    /** Для экземпляров с `fallbackLabelToId: true` без собственного `label` подставлять имя папки `id`. */
    _syncInstanceLabel() {
        if (!this.DATA || this.DATA.fallbackLabelToId !== true)
            return;
        if (!this.id || this.id[0] === '$' || this.isType)
            return;
        if (!this._hasOwnOrAncestorLabelSync())
            this.DATA.label = this.id;
    }

    /** Собственный признак деактивации класса из его локального class.js (по умолчанию false). */
    _ownClassDisabledSync() {
        if (this.DATA?.allowDisable === false)
            return false;
        let val = Boolean(
            this.DATA?.localDisabled === true
            || this.DATA?.localEnabled === false
            || this.DATA?.blocked === true
            || (this.DATA?.localDisabled === undefined && this.DATA?.parentDisabled !== true && this.DATA?.systemBlocked !== true && (this.DATA?.disabled === true || this.DATA?.enabled === false))
        );
        try {
            if (this.real_dir && this.type) {
                const props = readMetaClassPropsSync(path.join(this.real_dir, this.type));
                val = props.exists ? props.disabled === true : false;
            }
        }
        catch { /* ignore */ }
        this._ownDisabledCache = { val };
        this._ownEnabledCache = { val: !val };
        return val;
    }

    /** Деактивирован ли какой-либо из родительских классов вверх по дереву (каскадная деактивация). */
    _parentClassDisabledSync(opts = {}) {
        for (let p = this.$parent; p && p !== globalThis.WORK; p = p.$parent) {
            // Слой, пришедший из активного плагина в другую точку (`$project`/`$role`),
            // уже отобран резолвером плагинов: `disabled` исходного плагина не должен гасить форму.
            if (opts?._ignorePluginParents && isModuleType(p.type))
                continue;
            if (p.DATA?.allowDisable === false)
                continue;
            if (typeof p._ownClassDisabledSync === 'function' && p._ownClassDisabledSync())
                return true;
        }
        return false;
    }

    /** Сбросить кэши деактивации у данного узла и всех созданных дочерних экземпляров в памяти. */
    _clearDisabledCachesDeep() {
        const walk = (node) => {
            if (!node || typeof node !== 'object')
                return;
            node._ownDisabledCache = null;
            node._ownEnabledCache = null;
            node._sysBlockedCache = null;
            node._ownUserEnabledCache = null;
            node._ownHasLabelCache = null;
            for (const ch of Object.values(node.__items__ || {}))
                walk(ch);
        };
        walk(this);
    }

    /** Собственный признак активности модуля/класса из его локального class.js (по умолчанию true). */
    _ownModuleEnabledSync() {
        const mod = this._enclosingModule() || this;
        if (mod._ownClassDisabledSync())
            return false;
        if (mod !== this && this._ownClassDisabledSync())
            return false;
        return !this._parentClassDisabledSync();
    }

    /**
     * Системная блокировка модуля снята: активность плагина определяется его `disabled`
     * в каждой точке — `disabled: true` в `/PLUGINS` («спящая библиотека») не гасит копию,
     * подключённую в проекте.
     */
    async isSystemModuleBlocked() {
        return false;
    }

    /** Заблокирован ли класс или модуль (локально, каскадно через родителя или глобально на уровне WORK). */
    async isModuleBlocked() {
        if (this._ownClassDisabledSync() || this._parentClassDisabledSync())
            return true;
        const mod = this._enclosingModule();
        if (!mod)
            return false;
        if (mod._ownClassDisabledSync() || mod._parentClassDisabledSync())
            return true;
        return mod.isSystemModuleBlocked();
    }

    async isClassDisabled() {
        return this.isModuleBlocked();
    }

    /** Синхронизировать поля disabled / enabled / localDisabled / parentDisabled / systemBlocked в this.DATA. */
    async _syncDisabledState(opts = {}) {
        const localDisabled = this._ownClassDisabledSync();
        const parentDisabled = this._parentClassDisabledSync(opts);
        const sysBlocked = isModuleType(this.type) ? await this.isSystemModuleBlocked() : false;
        const disabled = Boolean(localDisabled || parentDisabled || sysBlocked);
        const localEnabled = !localDisabled;
        const enabled = !disabled;
        if (this.DATA) {
            this.DATA.localDisabled = localDisabled;
            this.DATA.parentDisabled = parentDisabled;
            this.DATA.systemBlocked = sysBlocked;
            this.DATA.disabled = disabled;
            this.DATA.localEnabled = localEnabled;
            this.DATA.enabled = enabled;
            delete this.DATA.blocked;
        }
        return { disabled, enabled, localDisabled, localEnabled, parentDisabled, systemBlocked: sysBlocked };
    }

    /** Включение/деактивация любого класса ($class и его подтипов) через свойство `disabled: true` в class.js. */
    async set_disabled(params = {}) {
        const nextDisabled = params.disabled !== undefined
            ? (params.disabled === true || params.disabled === 'true' || params.disabled === 1 || params.disabled === '1')
            : (params.enabled !== undefined
                ? (params.enabled === false || params.enabled === 'false' || params.enabled === 0 || params.enabled === '0')
                : !this._ownClassDisabledSync());
        return this.set_enabled({ ...params, enabled: !nextDisabled, disabled: nextDisabled });
    }

    /** Быстрое включение/деактивация класса ($class, в т.ч. $module, $provider, $mcp, $data, $structure). */
    async set_enabled(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.BOSS);
        await this.init;
        if (this.DATA?.allowDisable === false)
            throw new Error('Отключение этого узла не поддерживается');

        const nextDisabled = params.disabled !== undefined
            ? (params.disabled === true || params.disabled === 'true' || params.disabled === 1 || params.disabled === '1')
            : (params.enabled === false || params.enabled === 'false' || params.enabled === 0 || params.enabled === '0');

        if (!nextDisabled && isModuleType(this.type)) {
            const rootDir = globalThis.WORK?.real_dir || process.cwd();
            const st = evaluateModuleStatusSync(this, { rootDir, localEnabled: true, systemBlocked: false });
            if (st.licenseMissing)
                throw new Error(st.reason || 'Для активации модуля требуется лицензия Маркетплейса WORK');
        }

        const ownFile = path.join(this.real_dir, this.type, 'class.js');
        let raw = '';
        if (fs.existsSync(ownFile)) {
            try { raw = fs.readFileSync(ownFile, 'utf-8'); }
            catch { raw = ''; }
        }
        let post;
        if (raw.trim()) {
            // Патчим только верхнеуровневый `disabled` в исходном тексте class.js:
            // импорты, верхнеуровневые функции, комментарии и методы сохраняются.
            let next = stripTopLevelPluginDisable(raw, { strict: true });
            if (nextDisabled)
                next = setTopLevelPluginDisabled(next, { strict: true });
            post = next;
        }
        else {
            const ownObj = {};
            if (this.DATA?.label && !this.DATA?.isUser && !(this.DATA?.fallbackLabelToId && !this._hasOwnOrAncestorLabelSync()))
                ownObj.label = this.DATA.label;
            if (nextDisabled)
                ownObj.disabled = true;
            post = 'export default ' + this.constructor.toScript(ownObj) + '\n';
        }
        await this.meta_folder.save_file({
            ...params,
            role: $class.ROLES.BOSS,
            filename: 'class.js',
            post,
            ignore_save_logs: true,
        });
        clearModuleConnectState(this.path);
        if (isModuleType(this.type))
            clearModulesScanCache();
        resetMergeCaches({ files: [ownFile] });
        this._clearDisabledCachesDeep();
        this.reset();
        await this.init;
        this._clearDisabledCachesDeep();
        LINKS.reset();
        const modPath = String(this.path || '');
        if (modPath.startsWith('/PLUGINS/')) {
            const relModPath = modPath.slice('/PLUGINS/'.length);
            try {
                const dom = await globalThis.WORK?.get_item('/PROJECTS');
                const nodes = (await dom?.children) || [];
                for (const node of nodes) {
                    if (!node?.id || node.id[0] === '$')
                        continue;
                    const peer = (await globalThis.WORK?.get_item(`${node.path}/${relModPath}`).catch(() => null))
                        || (await globalThis.WORK?.get_item(`${node.path}/PLUGINS/${relModPath}`).catch(() => null));
                    if (peer) {
                        peer._clearDisabledCachesDeep?.();
                        peer.reset();
                        await peer.init;
                    }
                }
            }
            catch { /* ignore */ }
        }
        const disState = await this._syncDisabledState();
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        let st = null;
        if (isModuleType(this.type)) {
            st = evaluateModuleStatusSync(this, {
                rootDir,
                localEnabled: !disState.localDisabled && !disState.parentDisabled,
                systemBlocked: disState.systemBlocked,
            });
            if (this.DATA) {
                this.DATA.moduleStatus = st.status;
                this.DATA.moduleStatusReason = st.reason;
            }
            // Активность копии плагина в контейнере установки (`$project` / `/USERS`) пересобирает
            // его проекцию классов; корневая библиотека `/PLUGINS` классы не проецирует.
            if (isPluginContainerNode(this.$parent)) {
                try {
                    await syncInstalledPluginProjection(this, { rootDir });
                    globalThis.WORK?.reset?.();
                }
                catch (err) {
                    console.warn('[plugins] проекция классов при смене активности:', String(err?.message || err));
                }
            }
        }
        if (this.type === '$provider' && this.DATA) {
            const act = evaluateAiNodeActivitySync(this, rootDir);
            this.DATA.aiActive = act.active;
            this.DATA.aiStatusReason = act.reason;
        }
        if (this.DATA?.isAi === true || this.DATA?.protocol !== undefined) {
            import('../modules/agent/index.js')
                .then(m => m.invalidateAiAvailabilityCache?.({ clearRuntimeError: true }))
                .catch(() => {});
            globalThis.WORK?.constructor?.broadcastAiStatusChanged?.({ path: this.path, reason: 'set_enabled' });
        }
        this.invalidate?.('disabled', 'enabled', 'localDisabled', 'localEnabled', 'parentDisabled', 'systemBlocked', 'moduleStatus', 'moduleStatusReason', 'aiActive', 'aiStatusReason', 'online');
        return {
            disabled: disState.disabled,
            enabled: disState.enabled,
            localDisabled: disState.localDisabled,
            localEnabled: disState.localEnabled,
            parentDisabled: disState.parentDisabled,
            systemBlocked: disState.systemBlocked,
            ...(st ? { moduleStatus: st.status, moduleStatusReason: st.reason } : {}),
        };
    }

    get type() {
        return this.meta_folder?.id;
    }

    get $folder() {
        return this.meta_folder ? this.constructor.inherit(WORK.$folder, this.meta_folder) : null;
    }

    /** Типы файлов данных класса: сам `$folder/$file/$data` и его подтипы. */
    get data_types() {
        return (async () => {
            const self = await this.meta_folder.get_item('$folder/$file/$data').catch(() => null);
            const list = await this.meta_folder.get_item('$folder/$file/$data/*');
            const all = [...(self ? [self] : []), ...(Array.isArray(list) ? list : [])];
            const types = all.filter(f => f && f.isType);
            await Promise.all(types.map(t => t.init));
            return types;
        })();
    }

    /** Расширение (или имя файла) — файл данных этого класса? */
    async is_data_type(extOrName) {
        const ext = FS.$file.fileExt(extOrName)
            || String(extOrName || '').replace(/^\$/, '').toLowerCase();
        if (!ext)
            return false;
        const types = await this.data_types;
        const id = '$' + ext;
        if ((types || []).some(t => t.id === id))
            return true;
        try {
            const td = await FS.$file.typeData(ext);
            return td?.point === true;
        }
        catch { return false; }
    }

    get meta_folder() {
        try {
            if (!fs.existsSync(this.real_dir)) {
                if (this.constructor.name === '$class')
                    return undefined;
                fs.mkdirSync(this.real_dir + '/' + this.constructor.name, { recursive: true });
            }
            const metaId = fs.readdirSync(this.real_dir).find(f => f[0] === '$')
                || (this instanceof FS.$handler ? this.constructor.name : undefined);
            return metaId ? FS.$folder.build(metaId, this) : undefined;
        }
        catch (e) {
            console.warn('[WORK] meta_folder:', e.message);
        }
    }

    get meta_file() {
        return new AsyncPromise(async () => {
            const folder = this.meta_folder;
            if (!folder)
                return null;
            const files = await folder.files;
            return (files || []).find(f => f.id === 'class.js') || null;
        });
    }

    get storage_folder() {
        return this.meta_folder;
    }

    get settings() {
        if (this.meta_folder) {
            const dir = this.meta_folder.dir + '/#system/settings.json';
            if (fs.existsSync(dir))
                return JSON.parse(fs.readFileSync(dir, { encoding: 'utf-8' }));
        }
        return null;
    }

    /** Допустимые типы дочерних классов внутри этого узла (из ветки `$folder` узла и его типа). */
    get allowed_child_types() {
        return Promise.resolve().then(async () => {
            const isRoot = !this.parent;
            const myType = this.type;
            const declared = [];
            const add = list => {
                for (const t of list) {
                    if (t && !declared.includes(t))
                        declared.push(t);
                }
            };
            await this.init?.catch?.(() => {});
            const rawAllow = this.DATA?.allowTypes;
            // Если в class.js узла явно задан allowTypes — сохраняем его порядок первым,
            // затем добавляем типы, объявленные папками в ветке $folder.
            if (typeof rawAllow === 'string') {
                add(rawAllow.split(/[\s,]+/).filter(Boolean));
            }
            else if (Array.isArray(rawAllow)) {
                add(rawAllow);
            }
            if (!isRoot) {
                for (let p = this; p && p instanceof $class; p = p.$parent) {
                    if (p !== this && p.type !== myType)
                        break;
                    add(readOwnChildTypesSync(p.real_dir, p.type));
                }
            }
            try {
                const distr = await this.$distr_folder;
                for (const dir of await $folder._collectSameTypeBranchDirs(distr, myType))
                    add(readDeclaredChildTypesSync(dir));
            }
            catch { /* без типизатора */ }
            try {
                for (const entry of await activePluginsFor(this)) {
                    // Проекция типов плагина — только от точки установки и ниже:
                    // библиотека /PLUGINS (уровень корня) не расширяет допустимые типы доменов и контейнеров.
                    if (entry.levelNode === globalThis.WORK && this !== globalThis.WORK)
                        continue;
                    add(readDeclaredChildTypesSync(ownerClassBranchDir(entry.plugin)));
                }
            }
            catch { /* без плагинных типов */ }
            try {
                const kids = (await Promise.resolve(this.children).catch(() => [])) || [];
                for (const kid of kids) {
                    if (!kid || kid === this)
                        continue;
                    await kid.init?.catch?.(() => {});
                    if (kid.DATA?.flattenInTree !== true)
                        continue;
                    const sub = await Promise.resolve(kid.allowed_child_types).catch(() => []);
                    add(Array.isArray(sub) ? sub : []);
                }
            }
            catch { /* без плоских контейнеров */ }
            if (myType === '$class' && !declared.length)
                return ['$class'];
            return declared;
        });
    }

    /** Описание допустимых дочерних типов и прав создания на узле (для визарда create). */
    async create_specs(params = {}) {
        const { canCreateOnNode, collectCreateSpecs, resolveTypizerMeta } = await import('./class/create-helpers.js');
        const canCreate = await canCreateOnNode(this, params);
        if (!canCreate)
            return { canCreate: false, specs: [] };
        const rawSpecs = await collectCreateSpecs(this);
        const specs = [];
        for (const s of rawSpecs) {
            const meta = await resolveTypizerMeta(this, s.type);
            if (!meta || meta.abstract)
                continue;
            specs.push({
                type: s.type,
                container: s.container || '',
                label: meta.label || s.type,
                createLabel: meta.createLabel || (meta.label || s.type).toLowerCase(),
                icon: meta.icon || 'icons:add',
                color: meta.color || '',
                createKind: meta.createKind || '',
                createRegistry: meta.createRegistry || '',
                createInheritable: meta.createInheritable !== false,
                createFromScratch: s.createFromScratch !== false && meta.createFromScratch !== false,
                requireHuman: Boolean(meta.requireHuman),
            });
        }
        return { canCreate: true, specs };
    }

    /** Кандидаты для наследования при создании подкласса (из вышестоящего уровня или реестра). */
    async create_inherit_candidates(params = {}) {
        const { getCreateInheritCandidates } = await import('./class/create-helpers.js');
        return getCreateInheritCandidates(this, params);
    }

    /** Физическое создание пользователя (/USERS/<UID>) корневым руководителем. */
    async create_user(params = {}) {
        const { createPhysicalUser } = await import('./class/create-helpers.js');
        return createPhysicalUser(this, params);
    }

    /** Создать дочерний класс (только допустимого внутри родителя типа). */
    async create(p = {}) {
        await this.assertAccess(p, $class.ACCESS_LEVEL.WRITE);
        await this.init?.catch?.(() => {});
        if (this.DATA?.createBossOnly === true && p?.session) {
            const { canCreateOnNode } = await import('./class/create-helpers.js');
            if (!(await canCreateOnNode(this, p)))
                throw new Error('Создание элементов в этом разделе доступно только руководителю WORK');
        }
        if (p.type && !p._noContainerRedirect) {
            const { resolveCreateTargetNode } = await import('./class/create-helpers.js');
            const target = await resolveCreateTargetNode(this, p.type);
            if (target && target !== this) {
                const res = await target.create({ ...p, _noContainerRedirect: true });
                this.reset();
                return res;
            }
        }
        const rawId = String(p.id ?? '').trim();
        const id = safeNodeName(rawId);
        if (!id)
            throw new Error('create: пустое имя узла после нормализации');
        if (looksLikeFileId(id))
            throw new Error('create создаёт только класс. Файл — save_file({ filename, post })');
        const allowed = await this.allowed_child_types;
        const parentType = this.type;
        let type = p.type;
        if (!type) {
            if (parentType === '$class')
                type = '$class';
            else if (allowed.length === 1)
                type = allowed[0];
            else {
                const primary = allowed.filter(t => t !== '$domain');
                if (primary.length === 1)
                    type = primary[0];
            }
        }
        if (!type)
            throw new Error(`create: укажите type для создания внутри ${this.path || '/'} (${parentType}); допустимы: ${allowed.join(', ') || 'нет'}`);
        if (!p._noContainerRedirect) {
            const { resolveCreateTargetNode } = await import('./class/create-helpers.js');
            const target = await resolveCreateTargetNode(this, type);
            if (target && target !== this) {
                const res = await target.create({ ...p, type, _noContainerRedirect: true });
                this.reset();
                return res;
            }
        }
        if (type === '$file' || type === '$folder')
            throw new Error('create создаёт только класс. Файл — save_file; папки появляются при save_file');
        if (typeof type !== 'string' || type[0] !== '$' || type.length < 2)
            throw new Error('create: type должен быть типизатором с именем ($…)');
        if (type === '$class' && parentType !== '$class')
            throw new Error('create: $class — абстрактный базовый тип и не может находиться в дереве');
        if (type !== '$class' && await $class.isAbstractType(this, type))
            throw new Error(`create: ${type} — абстрактный тип и не может создаваться как узел`);
        if (!allowed.includes(type))
            throw new Error(`create: внутри ${this.path || '/'} (${parentType}) нельзя создать тип ${type}; допустимы: ${allowed.join(', ') || 'нет'}`);
        if (type === '$class')
            assertClassId(id);
        // Имена соседних узлов уникальны без учёта регистра (важно для Windows-совместимости).
        const siblingDir = this.real_dir || this.realDir || '';
        const clash = findCaseInsensitiveSibling(siblingDir, id);
        if (clash)
            throw new Error(`create: узел с именем «${id}» уже существует («${clash}»): имена соседних узлов уникальны без учёта регистра`);

        let containerNode = null;
        for (let cur = this; cur; cur = cur.$parent || cur.parent) {
            if (cur.DATA?.isProject === true || cur.DATA?.usersContainer === true) {
                containerNode = cur;
                break;
            }
        }
        const inProject = Boolean(containerNode)
            || Boolean(this.DATA?.archiveType && type === this.DATA.archiveType);
        const modsRootAbs = path.resolve(globalThis.WORK?.real_dir || process.cwd(), 'PLUGINS');
        const explicitAncestor = typeof p.ancestor === 'string' ? p.ancestor.trim() : '';
        let srcModEntry = null;
        if (isModuleType(type) && inProject) {
            if (explicitAncestor) {
                const ancItem = await globalThis.WORK?.get_item?.(explicitAncestor).catch(() => null);
                if (ancItem?.real_dir && ancItem.type) {
                    srcModEntry = {
                        id: ancItem.id,
                        type: ancItem.type,
                        absDir: ancItem.real_dir,
                        metaDir: path.join(ancItem.real_dir, ancItem.type),
                        workPath: ancItem.path || explicitAncestor,
                    };
                }
            }
            if (!srcModEntry) {
                const pNorm = String(this.path || '');
                const modIdx = pNorm.indexOf('/PLUGINS');
                const relGroup = modIdx >= 0 ? pNorm.slice(modIdx + '/PLUGINS'.length).replace(/^\/+|\/+$/g, '') : '';
                const allSys = scanModulesDirSync(modsRootAbs);
                srcModEntry = (relGroup ? allSys.find(m => m.relPath === `${relGroup}/${id}`) : null)
                    || allSys.find(m => m.id === id)
                    || null;
            }
        }
        const srcModDir = srcModEntry?.absDir || '';
        const srcModAnc = srcModEntry?.workPath || explicitAncestor || '';
        const srcModClassFile = srcModEntry?.metaDir ? path.join(srcModEntry.metaDir, 'class.js') : '';

        let post = p.post;
        const explicitIcon = typeof p.icon === 'string' ? p.icon.trim() : '';
        const explicitCategory = typeof p.category === 'string' ? p.category.trim() : '';
        const explicitModel = typeof p.model === 'string' ? p.model.trim() : '';
        const roleType = roleMetaNameSync(globalThis.WORK?.real_dir || process.cwd());
        const defaultIcon = explicitIcon || ((type === '$structure' || (roleType && type === roleType)) ? inferStructureIcon(p.label, id) : '');
        if (post == null) {
            if (srcModClassFile && fs.existsSync(srcModClassFile)) {
                const customLabel = (p.label && p.label !== id && p.label !== rawId) ? p.label : '';
                post = extractStubClassJsSync(srcModClassFile, customLabel, true, srcModAnc);
                if (explicitIcon)
                    post = ensureIconField(post, explicitIcon);
            }
            else {
                const escJs = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                const lines = [`    label: '${escJs(p.label || id)}',`];
                if (explicitAncestor)
                    lines.push(`    ancestor: '${escJs(explicitAncestor)}',`);
                if (defaultIcon)
                    lines.push(`    icon: '${escJs(defaultIcon)}',`);
                if (explicitCategory)
                    lines.push(`    category: '${escJs(explicitCategory)}',`);
                if (explicitModel)
                    lines.push(`    model: '${escJs(explicitModel)}',`);
                if (Number.isFinite(Number(p.maxTokens)) && Number(p.maxTokens) > 0)
                    lines.push(`    maxTokens: ${Math.trunc(Number(p.maxTokens))},`);
                if (Number.isFinite(Number(p.maxOutput)) && Number(p.maxOutput) > 0)
                    lines.push(`    maxOutput: ${Math.trunc(Number(p.maxOutput))},`);
                if (typeof p.capabilities === 'string' && p.capabilities.trim())
                    lines.push(`    capabilities: '${escJs(p.capabilities.trim())}',`);
                else if (Array.isArray(p.capabilities) && p.capabilities.length)
                    lines.push(`    capabilities: ${JSON.stringify(p.capabilities.map(String))},`);
                if (typeof p.functionCalling === 'boolean')
                    lines.push(`    functionCalling: ${p.functionCalling},`);
                if (typeof p.efforts === 'string' && p.efforts.trim())
                    lines.push(`    efforts: '${escJs(p.efforts.trim())}',`);
                else if (Array.isArray(p.efforts) && p.efforts.length)
                    lines.push(`    efforts: ${JSON.stringify(p.efforts.map(String))},`);
                if (typeof p.modality === 'string' && p.modality.trim())
                    lines.push(`    modality: '${escJs(p.modality.trim())}',`);
                post = `export default {\n${lines.join('\n')}\n}`;
            }
        }
        else if (defaultIcon && !/\bicon\s*:/.test(String(post))) {
            post = ensureIconField(post, defaultIcon);
        }
        const explicitUser = typeof p.user === 'string' ? p.user.trim() : '';
        if (explicitUser && p.post == null) {
            const escJs = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const lines = [`    label: '${escJs(p.label || id)}',`];
            if (explicitAncestor)
                lines.push(`    ancestor: '${escJs(explicitAncestor)}',`);
            if (defaultIcon)
                lines.push(`    icon: '${escJs(defaultIcon)}',`);
            post = `export default {\n${lines.join('\n')}\n}`;
        }
        if (type === '$ai' && (explicitModel || rawId)) {
            const early = await parseCreateDevice(post, s => this.constructor.importScript(s));
            if (!early?.model)
                post = ensureModelField(post, explicitModel || rawId);
        }
        try {
            const script = /export\s+default/.test(String(post)) ? String(post) : ('export default ' + String(post));
            await this.constructor.importScript(script);
        }
        catch (e) {
            throw new Error('create: class.js не разбирается: ' + String(e.message || e).split('\n')[0]);
        }
        const device = await parseCreateDevice(post, s => this.constructor.importScript(s));
        const modelKey = device?.model != null && device.model !== '' ? String(device.model) : '';
        if (modelKey) {
            const dup = await findChildWithModel(this, modelKey);
            if (dup)
                throw new Error('create: model «' + modelKey + '» уже у ' + (dup.path || dup.id));
        }

        if (type === this.type && DATA_TYPES.includes(type) && await classHasObjects(this.path))
            throw new Error('create: у класса есть объекты — дочерний класс того же типа сделал бы его не листом');

        const ctor = FS[type] || FS.$class;
        const log = await this._createClass(id, type, ctor, post, p);
        const allowScaffold = p.scaffold !== false && p.scaffold !== 'false';
        if (allowScaffold && inProject) {
            const targetDir = path.join(this.real_dir, id);
            if (isModuleType(type) && srcModDir && fs.existsSync(srcModDir)) {
                scaffoldModuleTreeSync(srcModDir, targetDir, srcModAnc);
                const targetContainer = containerNode || this;
                const containerPath = String(targetContainer?.path || '').replace(/\/+$/, '');
                const pluginDir = targetDir;
                if (containerPath && fs.existsSync(pluginDir)) {
                    const projected = projectPluginDataClassesSync({
                        projectDir: targetContainer.real_dir,
                        projectPath: containerPath,
                        pluginId: id,
                        pluginDir,
                        rootDir: globalThis.WORK?.real_dir || process.cwd(),
                    });
                    await importProjectedSeeds({
                        projectPath: containerPath,
                        dataBasePath: targetContainer.DATA?.usersContainer === true ? '' : containerPath,
                        classes: projected.classes,
                        sessionUid: this.constructor.resolveUid(p) || '',
                    }).catch(() => 0);
                }
                const createdItem = await this._get_next_item(id, ctor);
                createdItem?.reset?.();
                this.reset();
            }
            else if (type === '$project') {
                // Пустой проект: создаём только метапапку $project; выбранные плагины ставим напрямую в <Проект>/<id>
                const allSys = scanModulesDirSync(modsRootAbs);
                const projectPath = (String(this.path || '').replace(/\/+$/, '') === '/' ? '' : String(this.path || '').replace(/\/+$/, '')) + '/' + id;
                for (const modSpec of parseModuleList(p.modules, [])) {
                    const entry = allSys.find(m => m.relPath === modSpec || m.id === modSpec);
                    if (!entry)
                        continue;
                    const modSrcClass = path.join(entry.metaDir, 'class.js');
                    if (!fs.existsSync(modSrcClass))
                        continue;
                    const modDst = path.join(targetDir, entry.id);
                    const modDstClass = path.join(modDst, entry.type, 'class.js');
                    if (!fs.existsSync(modDstClass)) {
                        fs.mkdirSync(path.dirname(modDstClass), { recursive: true });
                        fs.writeFileSync(modDstClass, extractStubClassJsSync(modSrcClass, '', true, entry.workPath), 'utf-8');
                    }
                    scaffoldModuleTreeSync(entry.absDir, modDst, entry.workPath);
                    const projected = projectPluginDataClassesSync({
                        projectDir: targetDir,
                        projectPath,
                        pluginId: entry.id,
                        pluginDir: modDst,
                        rootDir: globalThis.WORK?.real_dir || process.cwd(),
                    });
                    await importProjectedSeeds({
                        projectPath,
                        classes: projected.classes,
                        sessionUid: this.constructor.resolveUid(p) || '',
                    }).catch(() => 0);
                }
                const createdItem = await this._get_next_item(id, ctor);
                createdItem?.reset?.();
                this.reset();
            }
        }
        if (p.post == null && explicitUser) {
            const createdItem = await this._get_next_item(id, ctor).catch(() => null);
            if (createdItem && typeof createdItem._saveSystemClassPatch === 'function') {
                await createdItem._saveSystemClassPatch({ '#security': { BOSS: explicitUser } }, p).catch(() => {});
                createdItem.reset?.();
            }
        }
        if (p.post == null && !explicitUser) {
            const createdItem = await this._get_next_item(id, ctor).catch(() => null);
            await createdItem?.init?.catch?.(() => {});
            if (createdItem?.DATA?.isProject === true) {
                const parentOwner = await this.effectiveOwner?.().catch(() => null);
                const fallbackUid = (parentOwner?.uid && !WORKPLACES.isPseudoUser(parentOwner.uid) && !WORKPLACES.isNodeSubject(parentOwner.uid))
                    ? parentOwner.uid
                    : (this.constructor.resolveUid(p) || '');
                if (fallbackUid && typeof createdItem._saveSystemClassPatch === 'function') {
                    await createdItem._saveSystemClassPatch({ '#security': { BOSS: fallbackUid } }, p).catch(() => {});
                    createdItem.reset?.();
                }
            }
        }
        const inModels = this.path === '/MODELS' || String(this.path || '').endsWith('/MODELS');
        if (allowScaffold && inModels && type === '$provider' && p.post == null) {
            const explicitPresetId = String(p.providerPreset || '').trim();
            const preset = explicitPresetId ? findProviderPreset(explicitPresetId) : null;
            if (preset || p.baseUrl || p.protocol || p.apiKey) {
                scaffoldProviderOnDiskSync({
                    providerId: id,
                    presetId: explicitPresetId,
                    label: p.label || preset?.label || id,
                    baseUrl: p.baseUrl || preset?.baseUrl || '',
                    protocol: p.protocol || preset?.protocol || 'openai',
                    icon: explicitIcon || preset?.icon || 'carbon:api',
                    apiKey: p.apiKey || '',
                    folderId: p.folderId || '',
                    includeDefaultModels: p.includeDefaultModels !== false && p.includeDefaultModels !== 'false',
                });
                const createdItem = await this._get_next_item(id, ctor);
                if (createdItem) {
                    createdItem.reset?.();
                    createdItem.DATA = await createdItem.import?.();
                }
                this.reset();
            }
        }
        markClassesDirty();
        return log;
    }

    /** Физическое создание класса (внутренний метод). */
    async _createClass(id, type, ctor, post, p = {}) {
        const item = await this._get_next_item(id, ctor);
        const typeDir = item.real_dir + '/' + type;
        if (!fs.existsSync(typeDir))
            fs.mkdirSync(typeDir, { recursive: true });
        const strayClass = item.real_dir + '/$class';
        if (type !== '$class' && fs.existsSync(strayClass) && fs.readdirSync(strayClass).length === 0)
            fs.rmdirSync(strayClass);
        const meta = await item._get_next_item(type, FS.$folder);
        const saveParams = this.DATA?.isRole === true
            ? { ...p, session: undefined, sender: p?.session?.uid || p?.sender }
            : p;
        let openPost = post;
        let sysSecurity = null;
        if (typeof post === 'string' && post.includes('#security')) {
            try {
                const script = /export\s+default/.test(post) ? post : ('export default ' + post);
                const parsed = await this.constructor.importScript(script);
                if (parsed && typeof parsed === 'object' && '#security' in parsed) {
                    sysSecurity = parsed['#security'];
                    if (sysSecurity && typeof sysSecurity === 'object') {
                        if (Object.prototype.hasOwnProperty.call(sysSecurity, 'USER'))
                            throw new Error('Поле #security.USER упразднено: используйте BOSS и USERS');
                        if (Object.prototype.hasOwnProperty.call(sysSecurity, 'DELEGATE'))
                            throw new Error('Поле #security.DELEGATE упразднено: используйте #system/delegations.json');
                    }
                    const clean = { ...parsed };
                    delete clean['#security'];
                    openPost = 'export default ' + this.constructor.toScript(clean);
                }
            }
            catch { /* оставляем исходный post */ }
        }
        if (sysSecurity !== null) {
            const sysDir = path.join(typeDir, '#system');
            fs.mkdirSync(sysDir, { recursive: true });
            const sysFile = path.join(sysDir, 'class.js');
            let prevSys = {};
            if (fs.existsSync(sysFile)) {
                try {
                    const parsed = await this.constructor.importScript(fs.readFileSync(sysFile, 'utf-8'));
                    if (parsed && typeof parsed === 'object')
                        prevSys = parsed;
                }
                catch { /* ignore */ }
            }
            const nextSys = { ...prevSys, '#security': sysSecurity };
            fs.writeFileSync(sysFile, `export default ${JSON.stringify(nextSys, null, 2)};\n`, 'utf-8');
        }
        if (typeof openPost === 'string') {
            const verInfo = inspectTopLevelVersion(openPost);
            if (verInfo && verInfo.version?.parsed == null)
                openPost = patchTopLevelVersion(openPost, 0);
            try {
                const script = /export\s+default/.test(openPost) ? openPost : ('export default ' + openPost);
                const parsed = await this.constructor.importScript(script);
                if (parsed && typeof parsed === 'object')
                    this.constructor.validateMetadataExpressionsForSave(parsed.METADATA, {}, { skipNames: true });
            }
            catch (e) {
                if (/Некорректные выражения/.test(String(e?.message || '')))
                    throw e;
            }
        }
        // Подпись происхождения: класс создан на этом сервере — ключ узла фиксируется при рождении.
        if (typeof openPost === 'string' && openPost) {
            try {
                const script = /export\s+default/.test(openPost) ? openPost : ('export default ' + openPost);
                const parsed = await this.constructor.importScript(script);
                if (parsed && typeof parsed === 'object' && !parsed.origin) {
                    const { pathToFileURL } = await import('node:url');
                    const rootDir = globalThis.WORK?.real_dir || process.cwd();
                    const mp = await import(pathToFileURL(path.join(rootDir, 'sources/modules/marketplace/index.js')).href);
                    const origin = mp.signClassOrigin({ classId: id, type, rootDir });
                    openPost = insertTopLevelProperty(openPost, 'origin', origin);
                }
            }
            catch { /* без подписи класс остаётся своим как неподписанный */ }
        }
        const log = await meta.save_file({
            ...saveParams,
            filename: 'class.js',
            post: openPost,
            ignore_save_logs: true,
            _skipVersionBump: true,
        });
        item.reset();
        this.reset();
        return log;
    }

    /** Голосовой режим на уровне класса/подразделения/кабинета (до создания файла .task). */
    async voice_config(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.READ);
        return (await WORK_AGENT_CORE()).voice.voiceConfig(this, { uid: params.session?.principal?.id || params.session?.uid });
    }

    async voice_set_prefs(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.READ);
        let payload = {};
        if (typeof params.post === 'string') {
            try { payload = JSON.parse(params.post) || {}; } catch { payload = {}; }
        }
        else if (params.post && typeof params.post === 'object') {
            payload = params.post;
        }
        const uid = params.session?.principal?.id || params.session?.uid;
        return (await WORK_AGENT_CORE()).voice.setUserVoicePrefs({
            uid,
            ttsModel: params.ttsModel ?? payload.ttsModel,
            ttsVoice: params.ttsVoice ?? payload.ttsVoice,
            ttsInstructions: params.ttsInstructions ?? payload.ttsInstructions,
        });
    }

    async dot_look(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.READ);
        return (await WORK_AGENT_CORE()).voice.dotLook(this);
    }

    async voice_speak(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.READ);
        let payload = {};
        if (typeof params.post === 'string') {
            const raw = params.post.trim();
            if (raw.startsWith('{')) {
                try { payload = JSON.parse(raw) || {}; } catch { payload = { text: params.post }; }
            }
            else {
                payload = { text: params.post };
            }
        }
        else if (params.post && typeof params.post === 'object') {
            payload = params.post;
        }
        const text = params.text ?? payload.text;
        return (await WORK_AGENT_CORE()).voice.speak(this, { text, language: params.language ?? payload.language, instructions: params.instructions ?? payload.instructions, voice: params.voice ?? payload.voice, ttsModel: params.ttsModel ?? payload.ttsModel, uid: params.session?.principal?.id || params.session?.uid });
    }

    async voice_transcribe(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.READ);
        const audio = Buffer.isBuffer(params.post) ? params.post : null;
        return (await WORK_AGENT_CORE()).voice.transcribe(this, { audio, language: params.language, uid: params.session?.principal?.id || params.session?.uid });
    }

    async voice_interim(params = {}) {
        await this.assertAccess(params, $class.ACCESS_LEVEL.READ);
        const post = typeof params.post === 'string' ? (() => { try { return JSON.parse(params.post); } catch { return { text: params.post }; } })() : (params.post || {});
        const text = params.text ?? post.text ?? '';
        const pauseMs = Number(params.pauseMs ?? post.pauseMs ?? 0) || 0;
        return (await WORK_AGENT_CORE()).voice.checkInterim(this, { text, pauseMs, uid: params.session?.principal?.id || params.session?.uid });
    }
}

Object.assign($class, classScriptStatics);
Object.defineProperties($class.prototype, Object.getOwnPropertyDescriptors(classFeedMethods));
Object.defineProperties($class.prototype, Object.getOwnPropertyDescriptors(classSecurityMethods));
Object.defineProperties($folder.prototype, Object.getOwnPropertyDescriptors(classSearchMethods));
Object.defineProperties($class.prototype, Object.getOwnPropertyDescriptors(classArchiveMethods));

$class.type_chain = Object.create(null);

// методы учётного ядра (db_create, db_query, db_journal, …): уровни — в шлюзе, права — внутри
for (const [name, m] of Object.entries(DATA_METHODS)) {
    Object.defineProperty($class.prototype, name, {
        value: function (params = {}) {
            return m.fn(this, params);
        },
        writable: true,
        configurable: true,
    });
}

// методы загрузки моделей Hugging Face и дообучения Unsloth (trainer_*)
for (const [name, m] of Object.entries(TRAINER_METHODS)) {
    Object.defineProperty($class.prototype, name, {
        value: function (params = {}) {
            return m.fn.call(this, params);
        },
        writable: true,
        configurable: true,
    });
}
// методы управления лицензией ПАК WORK (license_*)
for (const [name, m] of Object.entries(LICENSE_METHODS)) {
    Object.defineProperty($class.prototype, name, {
        value: function (params = {}) {
            return m.fn.call(this, params);
        },
        writable: true,
        configurable: true,
    });
}
// методы службы поддержки и Remote Desktop (support_*)
for (const [name, m] of Object.entries(SUPPORT_METHODS)) {
    Object.defineProperty($class.prototype, name, {
        value: function (params = {}, post) {
            return m.fn.call(this, params, post);
        },
        writable: true,
        configurable: true,
    });
}
// методы федеративной очереди и NAT Relay Mailbox (node_relay_*, node_chat_*, node_outbox_*)
for (const [name, m] of Object.entries(NODE_FEDERATION_METHODS)) {
    Object.defineProperty($class.prototype, name, {
        value: function (params = {}, post) {
            return m.fn.call(this, params, post);
        },
        writable: true,
        configurable: true,
    });
}
// методы мессенджеров и уведомлений точки (messenger_*)
for (const [name, m] of Object.entries(NOTIFY_METHODS)) {
    Object.defineProperty($class.prototype, name, {
        value: function (params = {}) {
            return m.fn.call(this, params);
        },
        writable: true,
        configurable: true,
    });
}
// одноразовые приглашения пользователей (invite_*)
for (const [name, m] of Object.entries(INVITE_METHODS)) {
    Object.defineProperty($class.prototype, name, {
        value: function (params = {}) {
            return m.fn.call(this, params);
        },
        writable: true,
        configurable: true,
    });
}
Object.defineProperty($class.prototype, 'messengerBot', {
    get: function () {
        return resolveBotForPoint(this).then(res => res?.bot ? sanitizeBotForUi(res.bot, {
            inherited: res.inherited,
            sourcePath: res.sourcePath,
            sourceLabel: res.sourceLabel,
            groupChatId: res.groupChatId,
            groupTitle: res.groupTitle,
        }) : null);
    },
    configurable: true,
});
Object.defineProperty($class.prototype, 'localStreamChat', {
    value: localStreamChat,
    writable: true,
    configurable: true,
});
Object.defineProperty($class.prototype, 'runtimeScheduler', {
    value: runtimeScheduler,
    writable: true,
    configurable: true,
});
Object.defineProperty($class.prototype, 'localEngine', {
    value: localEngine,
    writable: true,
    configurable: true,
});
Object.defineProperty($class.prototype, 'ensureHalogenBackendRunning', {
    value: ensureHalogenBackendRunning,
    writable: true,
    configurable: true,
});
Object.defineProperty($class.prototype, 'halogenFallback', {
    value: halogenFallback,
    writable: true,
    configurable: true,
});
