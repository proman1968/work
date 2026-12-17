/**
 * Поиск файлов, объектов данных и элементов структуры относительно узла ($folder.search_tree).
 */
import { FS } from '../index.js';
import { DEV_MODE } from '../../host/config.js';
import * as WORKPLACES from '../access/workplaces.js';
import { extractTaskDigest } from '../../modules/agent/task-digest.js';

const SKIP_SEARCH = new Set([
    'node_modules', 'history', 'logs', 'sources', 'oda', 'tests', 'docs',
    'torus', 'vendor', 'handlers', 'methods', 'triggers', 'ai', 'lib',
]);

const TASK_STATUS_LABELS = Object.freeze({
    idle: 'Готова',
    running: 'Выполняется',
    waiting: 'Ждёт ответа',
    paused: 'Пауза',
    done: 'Выполнена',
    error: 'Ошибка',
    limit: 'Лимит',
    needs_review: 'На проверке',
    stopped: 'Остановлена',
});

const OBJECT_TYPE_LABELS = Object.freeze({
    eml: 'Письмо',
    ics: 'Событие календаря',
    call: 'Звонок',
    data: 'Запись',
});

async function canSeeAs(owner, item, params) {
    if (owner && typeof owner.canSee === 'function') {
        try { return (await owner.canSee(item, params)) !== false; }
        catch { return false; }
    }
    const cls = owner?.$class;
    if (cls && cls !== owner && typeof cls.canSee === 'function') {
        try { return (await cls.canSee(item, params)) !== false; }
        catch { return false; }
    }
    return true;
}

async function isWorkBossAs(point, params) {
    try {
        if (typeof point?._isWorkBoss === 'function')
            return Boolean(await point._isWorkBoss(params));
        const cls = point?.$class;
        if (cls && cls !== point && typeof cls._isWorkBoss === 'function')
            return Boolean(await cls._isWorkBoss(params));
        if (globalThis.WORK && typeof globalThis.WORK._isWorkBoss === 'function')
            return Boolean(await globalThis.WORK._isWorkBoss(params));
    }
    catch { /* ignore */ }
    return false;
}

function ownerOf(point, cur) {
    if (cur instanceof FS.$class)
        return cur;
    return cur?.$class || cur || point;
}

const DATE_SEG_RE = /^\d{4}-\d{2}-\d{2}$/;

function queryTokens(rawQ) {
    return [...new Set((String(rawQ || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []))].slice(0, 16);
}

function stripRagBoilerplate(text, kind = '') {
    let s = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!s)
        return '';
    // Если случайно прилетел сырой JSON задачи — извлекаем через дайджест или текстовые поля
    if (s.startsWith('{') && s.includes('"')) {
        if (kind === 'task' || s.includes('"items"') || s.includes('"prompt"')) {
            const d = extractTaskDigest(s, { mode: 'rag', maxChars: 2000 });
            if (d?.summary)
                return d.summary;
            if (d?.text)
                s = d.text;
        }
        if (s.startsWith('{')) {
            try {
                const obj = JSON.parse(s);
                const picks = [obj.summary, obj.title, obj.name, obj.prompt, obj.content, obj.description]
                    .filter(v => typeof v === 'string' && v.trim());
                if (picks.length)
                    s = picks.join(' — ');
            }
            catch {
                s = s.replace(/[{}\[\]"]+/g, ' ').replace(/\b(?:name|title|status|source|mode|model|created|updated|items|type|content):/g, ' ');
            }
        }
    }
    s = s
        .replace(/^title:\s*[^|\n]+\|\s*text:\s*/i, '')
        .replace(/^Задача\s*(?:\([^)]*\))?:\s*[^\n]*\n?/i, '')
        .replace(/^Статус:\s*[^\n]*\n?/i, '')
        .replace(/^Класс:\s*[^\n]*\n?/i, '')
        .replace(/^Резюме:\s*\n?/i, '')
        .replace(/^(?:Запрос|Ответ|Сводка|Результаты):\s*\n?/gim, '')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/\n{2,}/g, ' · ')
        .replace(/\s+/g, ' ')
        .trim();
    return s;
}

function cleanSnippet(rawText, rawQ, tokens, kind = '', maxLen = 220) {
    const clean = stripRagBoilerplate(rawText, kind);
    if (!clean)
        return '';
    if (clean.length <= maxLen)
        return clean;
    const lower = clean.toLowerCase();
    const qLower = String(rawQ || '').trim().toLowerCase();
    let hitPos = qLower.length >= 2 ? lower.indexOf(qLower) : -1;
    if (hitPos < 0 && tokens.length) {
        for (const tok of tokens) {
            const stem = tok.length > 5 ? tok.slice(0, Math.max(4, tok.length - 2)) : tok;
            const idx = lower.indexOf(stem);
            if (idx >= 0 && (hitPos < 0 || idx < hitPos))
                hitPos = idx;
        }
    }
    if (hitPos < 0 || hitPos < Math.floor(maxLen * 0.55)) {
        const sliced = clean.slice(0, maxLen).replace(/\s+\S*$/, '').trim();
        return (sliced || clean.slice(0, maxLen)) + '…';
    }
    let start = Math.max(0, hitPos - Math.floor(maxLen * 0.35));
    if (start > 0) {
        const nextSpace = clean.indexOf(' ', start);
        if (nextSpace > 0 && nextSpace - start < 20)
            start = nextSpace + 1;
    }
    let end = Math.min(clean.length, start + maxLen);
    if (end < clean.length) {
        const prevSpace = clean.lastIndexOf(' ', end);
        if (prevSpace > start + 40)
            end = prevSpace;
    }
    return (start > 0 ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '');
}

async function resolveItemLabel(pathStr, cache) {
    if (!pathStr || pathStr === '/')
        return 'WORK';
    if (cache.has(pathStr))
        return cache.get(pathStr);
    let label = '';
    try {
        let it = await globalThis.WORK?.get_item(pathStr);
        if (Array.isArray(it))
            it = it.at(-1);
        if (it) {
            await it.init?.catch?.(() => {});
            label = String(it.DATA?.label || it.label || it.id || '');
        }
    }
    catch { /* ignore */ }
    if (!label)
        label = pathStr.split('/').filter(Boolean).pop() || pathStr;
    cache.set(pathStr, label);
    return label;
}

async function humanizePath(rawPath, category, labelCache) {
    const p = String(rawPath || '').trim();
    if (!p || p === '/')
        return { breadcrumb: 'WORK', placePath: '/' };
    const segs = p.split('/').filter(Boolean);
    const dropLeaf = category === 'task' || category === 'file' || category === 'log';
    const workSegs = dropLeaf && segs.length > 1 ? segs.slice(0, -1) : [...segs];
    while (workSegs.length && DATE_SEG_RE.test(workSegs[workSegs.length - 1]))
        workSegs.pop();

    const realSegs = [];
    const realPaths = [];
    let acc = '';
    let tailTag = '';
    for (let i = 0; i < workSegs.length; i++) {
        const s = workSegs[i];
        acc += '/' + s;
        if (s === '~' || s[0] === '$')
            continue;
        if (DATE_SEG_RE.test(s))
            continue;
        if (i === workSegs.length - 1 && (s === 'task' || s === 'logs')) {
            tailTag = s === 'task' || category === 'task' ? 'Задачи' : 'Лента';
            continue;
        }
        realSegs.push(s);
        realPaths.push(acc);
    }

    const placePath = realPaths.length ? realPaths[realPaths.length - 1] : '/';
    const labels = [];
    const startIdx = Math.max(0, realPaths.length - 3);
    for (let i = startIdx; i < realPaths.length; i++) {
        const lbl = await resolveItemLabel(realPaths[i], labelCache);
        if (lbl && labels[labels.length - 1] !== lbl)
            labels.push(lbl);
    }
    if (tailTag && labels[labels.length - 1] !== tailTag)
        labels.push(tailTag);
    else if (category === 'task' && !tailTag && labels[labels.length - 1] !== 'Задачи')
        labels.push('Задачи');

    return {
        breadcrumb: labels.join(' › ') || 'WORK',
        placePath,
    };
}

function buildUserNameLookup() {
    let loaded = null;
    return async (uid) => {
        const key = String(uid || '').trim();
        if (!key)
            return '';
        if (!loaded) {
            loaded = (async () => {
                const map = new Map();
                try {
                    const usersRoot = await globalThis.WORK?.$users;
                    const children = (await usersRoot?.children) || [];
                    for (const u of children) {
                        if (u?.id)
                            map.set(u.id, String(u.DATA?.label || u.label || u.id));
                    }
                }
                catch { /* ignore */ }
                return map;
            })();
        }
        const map = await loaded;
        return map.get(key) || key;
    };
}

function scoreItem(item, rawQ, tokens, ragOrderIdx, hasAuditQuery) {
    const qLower = rawQ.toLowerCase();
    const titleLower = String(item.title || '').toLowerCase();
    const snippetLower = String(item.snippet || '').toLowerCase();
    const pathLower = String(item.path || '').toLowerCase();
    const breadcrumbLower = String(item.breadcrumb || '').toLowerCase();

    let s = 0;
    let titleTokenHits = 0;

    if (titleLower === qLower)
        s += 72;
    else if (qLower.length >= 2 && titleLower.includes(qLower))
        s += 46;

    if (tokens.length) {
        for (const tok of tokens) {
            const stem = tok.length > 5 ? tok.slice(0, Math.max(4, tok.length - 2)) : tok;
            if (titleLower.includes(tok) || titleLower.includes(stem))
                titleTokenHits++;
        }
        if (titleTokenHits === tokens.length)
            s += 24;
        else if (titleTokenHits > 0)
            s += 12 * (titleTokenHits / tokens.length);
    }

    if (qLower.length >= 2 && (pathLower.includes(qLower) || breadcrumbLower.includes(qLower)))
        s += 18;
    if (qLower.length >= 2 && snippetLower.includes(qLower))
        s += 14;

    if (ragOrderIdx >= 0) {
        s += 26 / (1 + ragOrderIdx * 0.12);
        if (item.sim)
            s += Number(item.sim) * 32;
        if (item.rawScore && item.rawScore > 0.05)
            s += Math.min(25, Number(item.rawScore) * 20);
    }
    else {
        // Живое совпадение из search_tree (узлы структуры, db_query, свежие файлы)
        s += item.category === 'node' || item.category === 'object' ? 36 : 30;
    }

    if (item.isAudit && !hasAuditQuery)
        s *= 0.72;

    return { score: +s.toFixed(2), titleTokenHits };
}

function createThinkStripper() {
    let inThink = false;
    let buf = '';
    return {
        push(chunk) {
            buf += String(chunk || '');
            let out = '';
            while (buf.length) {
                if (inThink) {
                    const closeIdx = buf.toLowerCase().indexOf('</think>');
                    if (closeIdx < 0) {
                        if (buf.length > 16)
                            buf = buf.slice(-16);
                        break;
                    }
                    buf = buf.slice(closeIdx + 8);
                    inThink = false;
                    continue;
                }
                const openIdx = buf.toLowerCase().indexOf('<think>');
                if (openIdx >= 0) {
                    out += buf.slice(0, openIdx);
                    buf = buf.slice(openIdx + 7);
                    inThink = true;
                    continue;
                }
                // Возможный незавершённый хвост вроде "<thi"
                const lt = buf.lastIndexOf('<');
                if (lt >= 0 && buf.length - lt < 8 && '<think>'.startsWith(buf.slice(lt).toLowerCase())) {
                    out += buf.slice(0, lt);
                    buf = buf.slice(lt);
                    break;
                }
                out += buf;
                buf = '';
            }
            return out;
        },
        flush() {
            if (inThink) {
                buf = '';
                return '';
            }
            const rest = buf;
            buf = '';
            return rest;
        },
    };
}

function parsePostBody(params, post) {
    let body = post ?? params?.post ?? params?.body ?? params?.data;
    if (typeof body === 'string' && body.trim()) {
        try { body = JSON.parse(body); } catch { body = null; }
    }
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

export const classSearchMethods = {
    /**
     * Поиск файлов, объектов данных и элементов структуры относительно текущего узла
     * (только среди элементов, файлов и объектов, доступных пользователю по правам canSee / data_access / scope).
     */
    async search_tree(params = {}) {
        const rawQ = String(params.q ?? params.query ?? '').trim();
        const q = rawQ.toLowerCase();
        if (!q)
            return { query: '', files: [], nodes: [], objects: [] };

        const files = [];
        const nodes = [];
        const objects = [];
        const seenPaths = new Set();
        const seenFilePaths = new Set();
        const seenObjIds = new Set();
        const linkedClassPaths = new Set();
        const queriedClassPaths = new Set();
        const basePrefix = (this.path && this.path !== '/') ? this.path + '/' : '/';
        const isFileRoot = this instanceof FS.$file;
        const storageFolder = isFileRoot ? this.storage_folder : null;
        const storageStat = storageFolder?.stat;
        const hasStorage = Boolean(storageStat && typeof storageStat.isDirectory === 'function' && storageStat.isDirectory());

        const checkFile = async (fileItem, owner) => {
            if (!fileItem || files.length >= 60)
                return;
            const fPath = fileItem.short || fileItem.path || '';
            if (!fPath || seenFilePaths.has(fPath))
                return;
            if (fileItem.id === 'class.js' || fileItem.isHidden || fileItem.id?.[0] === '.' || fileItem.id?.[0] === '#' || fileItem.id?.[0] === '$')
                return;
            if (!(await canSeeAs(owner, fileItem, params)))
                return;
            seenFilePaths.add(fPath);
            const fName = String(fileItem.label || fileItem.DATA?.label || fileItem.name || fileItem.id || '');
            const relFilePath = fPath.startsWith(basePrefix) ? fPath.slice(basePrefix.length) : fPath;
            const nameHit = fName.toLowerCase().includes(q) || relFilePath.toLowerCase().includes(q) || String(fileItem.id || '').toLowerCase().includes(q);
            let snippet = '';
            let hitLine = 0;
            if (!nameHit) {
                try {
                    const st = fileItem.stat;
                    if (st && st.size > 0 && st.size <= 262144) {
                        const content = await fileItem.load({ encoding: 'utf-8' });
                        if (typeof content === 'string' && !content.includes('\0')) {
                            const lines = content.split(/\r?\n/);
                            for (let i = 0; i < lines.length; i++) {
                                if (lines[i].toLowerCase().includes(q)) {
                                    hitLine = i + 1;
                                    snippet = lines[i].trim().slice(0, 180);
                                    break;
                                }
                            }
                        }
                    }
                }
                catch { /* binary or unreadable */ }
            }
            if (nameHit || hitLine > 0) {
                files.push({
                    path: fPath,
                    label: fName || fPath,
                    ext: fileItem.ext || '',
                    icon: fileItem.DATA?.icon || 'files:file',
                    line: hitLine || undefined,
                    snippet: snippet || undefined,
                });
            }
        };

        const scanFolderFiles = async (folder, owner, fDepth = 0) => {
            if (!folder || fDepth > 4 || files.length >= 60)
                return;
            let entries = [];
            try {
                entries = (await folder.children) || [];
            }
            catch { return; }
            for (const entry of entries) {
                if (!entry?.id || entry.id[0] === '.' || entry.id[0] === '#' || entry.id[0] === '$' || SKIP_SEARCH.has(entry.id))
                    continue;
                if (entry instanceof FS.$class)
                    continue;
                if (entry instanceof FS.$file) {
                    await checkFile(entry, owner);
                }
                else if (entry.constructor === FS.$folder) {
                    if (await canSeeAs(owner, entry, params))
                        await scanFolderFiles(entry, owner, fDepth + 1);
                }
            }
        };

        const queryDataClass = async (clsItem) => {
            if (!clsItem || objects.length >= 60)
                return;
            const cPath = clsItem.path || '';
            if (!cPath || queriedClassPaths.has(cPath))
                return;
            if (typeof clsItem.isModuleBlocked === 'function' && await clsItem.isModuleBlocked())
                return;
            queriedClassPaths.add(cPath);
            if ((clsItem.type === '$catalog' || clsItem.type === '$operation') && typeof clsItem.db_query === 'function') {
                try {
                    const qParams = { ...params, search: rawQ, limit: 25 };
                    if ((this.type === '$structure' || this.DATA?.isRole) && clsItem.type === '$operation')
                        qParams.unit = this.path;
                    const res = await clsItem.db_query(qParams);
                    for (const it of res?.items || []) {
                        if (!it?.id || seenObjIds.has(it.id))
                            continue;
                        seenObjIds.add(it.id);
                        objects.push({
                            id: it.id,
                            cid: it.cid || cPath,
                            title: it.title || it.body?.name || it.id,
                            classLabel: res?.classes?.[it.cid]?.label || clsItem.DATA?.label || clsItem.id,
                            icon: res?.classes?.[it.cid]?.icon || clsItem.DATA?.icon || '',
                            status: it.status || '',
                            time: it.time || 0,
                            type: clsItem.type,
                        });
                    }
                }
                catch { /* нет доступа к объектам этого класса */ }
            }
        };

        const walk = async (cur, depth = 0, opts = {}) => {
            if (!cur || depth > 7 || nodes.length >= 60)
                return;
            const curPath = cur.path || '/';
            if (seenPaths.has(curPath))
                return;
            seenPaths.add(curPath);

            try {
                await cur.init;
            }
            catch { /* ignore */ }

            if ((cur.type === '$plugin' || cur.type === '$module') && typeof cur.isModuleBlocked === 'function' && await cur.isModuleBlocked())
                return;

            if (cur !== this && !opts.skipNode) {
                const label = String(cur.DATA?.label || cur.label || cur.id || '');
                const id = String(cur.id || '');
                const relCurPath = curPath.startsWith(basePrefix) ? curPath.slice(basePrefix.length) : curPath;
                if (label.toLowerCase().includes(q) || id.toLowerCase().includes(q) || relCurPath.toLowerCase().includes(q)) {
                    nodes.push({
                        path: curPath,
                        label: label || id || curPath,
                        icon: (cur.type === '$plugin' || cur.type === '$module') ? (cur.DATA?.icon || 'odant:module') : (cur.DATA?.icon || cur.icon || ''),
                        type: cur.type || '',
                    });
                }
            }

            const owner = ownerOf(this, cur);
            if (cur !== globalThis.WORK) {
                await scanFolderFiles(cur, owner, 0);
                if (cur instanceof FS.$class && cur.meta_folder)
                    await scanFolderFiles(cur.meta_folder, cur, 0);
            }

            if (cur.type === '$project' || cur.type === '$structure' || cur.DATA?.isStructure) {
                const sec = cur.DATA?.['#security'];
                if (sec) {
                    const { links } = WORKPLACES.normalizeSecurity(sec);
                    for (const l of links || []) {
                        if (l?.id && l.access !== 'none')
                            linkedClassPaths.add(l.id);
                    }
                }
            }

            if ((cur.type === '$catalog' || cur.type === '$operation') && cur.$parent?.type !== cur.type)
                await queryDataClass(cur);

            let children = [];
            try {
                children = (await cur.children) || [];
            }
            catch {
                return;
            }
            for (const ch of children) {
                if (!ch?.id || ch.id[0] === '$' || ch.id[0] === '.' || ch.id[0] === '#' || SKIP_SEARCH.has(ch.id))
                    continue;
                if (ch instanceof FS.$file) {
                    await checkFile(ch, owner);
                    continue;
                }
                try {
                    const visible = await canSeeAs(owner, ch, params)
                        || (ch instanceof FS.$class && (await ch.data_access(params)) != null)
                        || ((ch.id === 'PLUGINS' || ch.id === 'MODULES') && ch.type === '$domain');
                    if (!visible)
                        continue;
                    await walk(ch, depth + 1);
                }
                catch { /* skip */ }
            }
        };

        if (isFileRoot) {
            await checkFile(this, ownerOf(this, this));
            if (hasStorage)
                await walk(storageFolder, 1, { skipNode: true });
        }
        else {
            await walk(this, 0);
        }

        for (const lPath of linkedClassPaths) {
            if (objects.length >= 60 && nodes.length >= 60)
                break;
            try {
                let target = await globalThis.WORK?.get_item(lPath);
                if (Array.isArray(target))
                    target = target.at(-1);
                if (!target || !(target instanceof FS.$class))
                    continue;
                await target.init;
                if (typeof target.isModuleBlocked === 'function' && await target.isModuleBlocked())
                    continue;
                if ((await target.data_access(params)) == null && !(await target.canSee(target, params)))
                    continue;
                if (!seenPaths.has(target.path)) {
                    const tLabel = String(target.DATA?.label || target.label || target.id || '');
                    if (tLabel.toLowerCase().includes(q) || String(target.id || '').toLowerCase().includes(q)) {
                        seenPaths.add(target.path);
                        nodes.push({
                            path: target.path,
                            label: tLabel || target.id,
                            icon: target.DATA?.icon || target.icon || '',
                            type: target.type || '',
                        });
                    }
                }
                await queryDataClass(target);
            }
            catch { /* ignore */ }
        }

        const myRoles = typeof this.roles === 'function' ? await this.roles(params).catch(() => []) : [];
        const isAdm = DEV_MODE || (Array.isArray(myRoles) && myRoles.includes('BOSS')) || await isWorkBossAs(this, params);
        const filteredNodes = isAdm
            ? nodes
            : nodes.filter(n => n.type !== '$plugin' && n.type !== '$module' && !(n.type === '$domain' && (n.path.endsWith('/PLUGINS') || n.path.endsWith('/MODULES'))));

        return {
            query: rawQ,
            files: files.slice(0, 60),
            nodes: filteredNodes.slice(0, 60),
            objects: objects.slice(0, 60),
        };
    },

    /**
     * Гибридный умный поиск для интерфейса: объединяет RAG (вектор + FTS5 + реранкер)
     * и структурный/живой поиск (узлы, рабочие места, db_query, свежие файлы и задачи).
     * Возвращает единый нормализованный список типизированных карточек.
     */
    async smart_search(params = {}) {
        const rawQ = String(params.q ?? params.query ?? params.prompt ?? '').trim();
        const scope = params.scope === 'all' ? 'all' : 'local';
        if (scope === 'all' && globalThis.WORK && this !== globalThis.WORK) {
            return globalThis.WORK.smart_search({ ...params, scope: 'local' });
        }

        const scopePath = this.path || '/';
        const scopeLabel = String(this.DATA?.label || this.label || this.id || 'WORK');
        const isRoot = !this.path || this.path === '/' || this === globalThis.WORK;

        if (!rawQ) {
            return {
                query: '',
                scopePath,
                scopeLabel,
                isRoot,
                items: [],
                counts: { all: 0, task: 0, file: 0, object: 0, node: 0, log: 0 },
                ragPending: 0,
            };
        }

        const tokens = queryTokens(rawQ);
        const hasAuditQuery = /аудит|audit/i.test(rawQ);
        const k = Math.max(10, Math.min(50, Number(params.k) || 40));
        const isFileRoot = this instanceof FS.$file;
        const storageFolder = isFileRoot ? this.storage_folder : null;
        const storageStat = storageFolder?.stat;
        const hasStorage = Boolean(storageStat && typeof storageStat.isDirectory === 'function' && storageStat.isDirectory());
        const ragSearch = async () => {
            const opts = {
                prompt: rawQ,
                k,
                fastOnly: false,
                role: params.role,
                session: params.session,
            };
            if (!isFileRoot)
                return this.semantic_search(opts).catch(() => ({ results: [], pending: 0 }));
            const targets = [this];
            if (hasStorage && storageFolder)
                targets.push(storageFolder);
            const parts = await Promise.all(targets.map(t => (
                typeof t?.semantic_search === 'function'
                    ? t.semantic_search(opts).catch(() => ({ results: [], pending: 0 }))
                    : Promise.resolve({ results: [], pending: 0 })
            )));
            return {
                results: parts.flatMap(p => Array.isArray(p?.results) ? p.results : []),
                pending: parts.reduce((sum, p) => sum + (Number(p?.pending) || 0), 0),
            };
        };

        const [ragRes, treeRes] = await Promise.all([
            ragSearch(),
            this.search_tree({
                ...params,
                q: rawQ,
            }).catch(() => ({ files: [], nodes: [], objects: [] })),
        ]);

        const labelCache = new Map();
        const userNameOf = buildUserNameLookup();
        const merged = new Map(); // key -> card

        const addOrMerge = (key, card, ragIdx = -1) => {
            const existing = merged.get(key);
            if (!existing) {
                card._ragIdx = ragIdx;
                merged.set(key, card);
                return;
            }
            // Обогащаем существующую карточку недостающими полями
            if (ragIdx >= 0 && (existing._ragIdx < 0 || ragIdx < existing._ragIdx))
                existing._ragIdx = ragIdx;
            if (!existing.snippet && card.snippet)
                existing.snippet = card.snippet;
            if (!existing.author && card.author)
                existing.author = card.author;
            if (!existing.status && card.status) {
                existing.status = card.status;
                existing.statusLabel = card.statusLabel;
            }
            if (!existing.time && card.time)
                existing.time = card.time;
            if (!existing.sim && card.sim)
                existing.sim = card.sim;
            if (card.rawScore && (!existing.rawScore || card.rawScore > existing.rawScore))
                existing.rawScore = card.rawScore;
            if (card.fromRag)
                existing.fromRag = true;
            if (card.fields?.length && !existing.fields?.length)
                existing.fields = card.fields;
        };

        // 1. Обработка результатов RAG
        const ragResults = Array.isArray(ragRes?.results) ? ragRes.results : [];
        for (let idx = 0; idx < ragResults.length; idx++) {
            const r = ragResults[idx];
            if (!r?.path)
                continue;
            const kind = r.kind || 'file';
            const category = kind === 'class' ? 'node' : (['task', 'file', 'object', 'log'].includes(kind) ? kind : 'file');
            const cleanPath = String(r.path);
            const { breadcrumb, placePath } = await humanizePath(cleanPath, category, labelCache);

            let title = String(r.title || '').trim();
            if (category === 'node')
                title = title.replace(/^Класс\s+/i, '').trim();
            if (!title)
                title = cleanPath.split('/').filter(Boolean).pop() || cleanPath;

            const isAudit = category === 'task' && (Boolean(r.isAudit) || /^Автоаудит:/i.test(title));
            const status = r.status ? String(r.status) : '';
            const statusLabel = status ? (TASK_STATUS_LABELS[status] || status) : '';
            const uid = category === 'task' ? r.owner : (category === 'log' ? r.sender : '');
            const author = uid ? await userNameOf(uid) : '';
            const ext = category === 'file' ? ((cleanPath.split('/').pop() || '').match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase() || '') : '';

            let typeLabel = 'Документ';
            let icon = 'files:file';
            if (category === 'task') {
                typeLabel = isAudit ? 'Автоаудит' : 'Задача';
                icon = isAudit ? 'carbon:bot' : 'carbon:task';
            }
            else if (category === 'file') {
                typeLabel = ext ? ext.toUpperCase() : 'Файл';
                icon = ext === 'md' || ext === 'txt' ? 'carbon:document' : 'files:file';
            }
            else if (category === 'object') {
                typeLabel = OBJECT_TYPE_LABELS[r.objectType] || 'Объект данных';
                icon = 'carbon:catalog';
            }
            else if (category === 'node') {
                typeLabel = 'Раздел';
                icon = 'odant:class';
            }
            else if (category === 'log') {
                typeLabel = 'Сообщение';
                icon = 'carbon:chat';
            }

            let fieldsPreview;
            if (category === 'object' && r.fields && typeof r.fields === 'object') {
                fieldsPreview = Object.entries(r.fields)
                    .filter(([, v]) => v != null && String(v).trim() !== '' && typeof v !== 'object')
                    .slice(0, 3)
                    .map(([kField, vField]) => ({ label: kField, value: String(vField).slice(0, 60) }));
            }

            const snippet = cleanSnippet(r.text, rawQ, tokens, kind, 230);
            addOrMerge(`${category}:${cleanPath}`, {
                id: `${category}:${cleanPath}`,
                category,
                path: cleanPath,
                sourcePath: r.source || undefined,
                openPath: cleanPath,
                placePath,
                breadcrumb,
                title,
                snippet,
                heading: r.heading || undefined,
                typeLabel,
                icon,
                ext,
                status,
                statusLabel,
                author,
                time: Number(r.time) || 0,
                fields: fieldsPreview,
                isAudit,
                sim: r.sim ? Number(r.sim) : 0,
                rawScore: Number(r.score) || 0,
                fromRag: true,
            }, idx);
        }

        // 2. Обработка структурного / живого слоя из search_tree
        const treeFiles = Array.isArray(treeRes?.files) ? treeRes.files : [];
        for (const f of treeFiles) {
            if (!f?.path)
                continue;
            const ext = String(f.ext || '').toLowerCase();
            const isTaskFile = ext === 'task' || f.path.toLowerCase().endsWith('.task');

            if (isTaskFile) {
                const key = `task:${f.path}`;
                if (merged.has(key))
                    continue;
                // Загружаем .task и достаём дайджест без сырого JSON
                let title = '';
                let snippet = '';
                let status = '';
                let owner = '';
                let time = 0;
                let isAudit = false;
                try {
                    let taskItem = await globalThis.WORK?.get_item(f.path);
                    if (Array.isArray(taskItem))
                        taskItem = taskItem.at(-1);
                    if (taskItem && typeof taskItem.load === 'function') {
                        const raw = await taskItem.load({ encoding: 'utf-8' });
                        const digest = extractTaskDigest(raw, { path: f.path, mode: 'read', maxChars: 6000 });
                        let parsed = null;
                        try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { /* ignore */ }
                        if (digest) {
                            title = digest.title;
                            status = digest.status || '';
                            owner = digest.owner || '';
                            time = digest.created || digest.updated || 0;
                            isAudit = digest.source === 'autonomous-audit' || /^Автоаудит:/i.test(title);
                            snippet = cleanSnippet(digest.summary || parsed?.prompt || digest.text, rawQ, tokens, 'task', 230);
                        }
                        else if (parsed && typeof parsed === 'object') {
                            title = String(parsed.title || parsed.name || '').trim() || cleanSnippet(parsed.prompt || '', rawQ, tokens, 'task', 80);
                            status = String(parsed.status || '');
                            owner = String(parsed.owner || '');
                            time = Number(parsed.created) || 0;
                            isAudit = parsed.source === 'autonomous-audit' || /^Автоаудит:/i.test(title);
                            snippet = cleanSnippet(parsed.summary || parsed.prompt || '', rawQ, tokens, 'task', 230);
                        }
                    }
                }
                catch { /* ignore */ }

                if (!title)
                    title = String(f.label || 'Задача').replace(/\.task$/i, '');
                if (!snippet && f.snippet && !String(f.snippet).trim().startsWith('{'))
                    snippet = cleanSnippet(f.snippet, rawQ, tokens, 'task', 230);

                const { breadcrumb, placePath } = await humanizePath(f.path, 'task', labelCache);
                const author = owner ? await userNameOf(owner) : '';
                addOrMerge(key, {
                    id: key,
                    category: 'task',
                    path: f.path,
                    openPath: f.path,
                    placePath,
                    breadcrumb,
                    title,
                    snippet,
                    typeLabel: isAudit ? 'Автоаудит' : 'Задача',
                    icon: isAudit ? 'carbon:bot' : 'carbon:task',
                    status,
                    statusLabel: status ? (TASK_STATUS_LABELS[status] || status) : '',
                    author,
                    time,
                    isAudit,
                    sim: 0,
                    rawScore: 0,
                    fromRag: false,
                }, -1);
                continue;
            }

            const key = `file:${f.path}`;
            const { breadcrumb, placePath } = await humanizePath(f.path, 'file', labelCache);
            addOrMerge(key, {
                id: key,
                category: 'file',
                path: f.path,
                openPath: f.path,
                placePath,
                breadcrumb,
                title: String(f.label || f.path.split('/').pop() || f.path),
                snippet: f.snippet ? cleanSnippet(f.snippet, rawQ, tokens, 'file', 230) : '',
                typeLabel: ext ? ext.toUpperCase() : 'Файл',
                icon: f.icon || 'files:file',
                ext,
                time: 0,
                sim: 0,
                rawScore: 0,
                fromRag: false,
            }, -1);
        }

        const treeObjects = Array.isArray(treeRes?.objects) ? treeRes.objects : [];
        for (const o of treeObjects) {
            if (!o?.cid)
                continue;
            const objPath = o.id ? `${o.cid}#${o.id}` : o.cid;
            const { breadcrumb, placePath } = await humanizePath(o.cid, 'node', labelCache);
            addOrMerge(`object:${objPath}`, {
                id: `object:${objPath}`,
                category: 'object',
                path: objPath,
                openPath: o.cid,
                objectId: o.id,
                navHint: 'objects',
                placePath: o.cid,
                breadcrumb: o.classLabel || breadcrumb,
                title: String(o.title || o.id || 'Объект'),
                snippet: o.status ? `Статус: ${o.status}` : '',
                typeLabel: String(o.classLabel || 'Объект данных'),
                icon: o.icon || 'carbon:catalog',
                status: o.status || '',
                time: Number(o.time) || 0,
                sim: 0,
                rawScore: 0,
                fromRag: false,
            }, -1);
        }

        const treeNodes = Array.isArray(treeRes?.nodes) ? treeRes.nodes : [];
        for (const n of treeNodes) {
            if (!n?.path)
                continue;
            const isPlace = Boolean(n.place);
            const nodeKey = `node:${n.path}${isPlace ? '#place:' + n.place : ''}`;
            const { breadcrumb, placePath } = await humanizePath(n.path, 'node', labelCache);
            addOrMerge(nodeKey, {
                id: nodeKey,
                category: 'node',
                path: n.path,
                openPath: n.path,
                place: n.place || undefined,
                navHint: isPlace ? 'staff' : '',
                placePath: isPlace ? n.path : placePath,
                breadcrumb,
                title: String(n.label || n.path),
                snippet: '',
                typeLabel: isPlace ? 'Рабочее место' : 'Раздел',
                icon: n.icon || (isPlace ? 'fontawesome:s-user-tie' : 'odant:class'),
                time: 0,
                sim: 0,
                rawScore: 0,
                fromRag: false,
            }, -1);
        }

        // 3. Единое ранжирование и отсечение шумового хвоста
        const scored = [];
        for (const item of merged.values()) {
            const { score, titleTokenHits } = scoreItem(item, rawQ, tokens, item._ragIdx ?? -1, hasAuditQuery);
            item.score = score;
            item._titleHits = titleTokenHits;
            delete item._ragIdx;
            delete item.rawScore;
            scored.push(item);
        }

        scored.sort((a, b) => (b.score - a.score) || ((b.time || 0) - (a.time || 0)));

        const topScore = scored[0]?.score || 0;
        let filtered = scored;
        if (scored.length > 6 && topScore >= 40) {
            const minKeep = Math.max(16, topScore * 0.25);
            filtered = scored.filter((it, i) =>
                i < 6
                || it.score >= minKeep
                || it.sim >= 0.40
                || it._titleHits > 0
                || it.category === 'node'
                || it.category === 'object'
            );
        }
        for (const it of filtered)
            delete it._titleHits;

        const counts = { all: filtered.length, task: 0, file: 0, object: 0, node: 0, log: 0 };
        for (const it of filtered) {
            if (counts[it.category] != null)
                counts[it.category]++;
        }

        return {
            query: rawQ,
            scopePath,
            scopeLabel,
            isRoot,
            items: filtered,
            counts,
            ragPending: Number(ragRes?.pending) || 0,
        };
    },

    /**
     * Стриминговый «Обзор от ИИ» по топ-результатам поиска (использует штатную модель контекста).
     */
    async ai_overview(params = {}, post = null) {
        const body = parsePostBody(params, post);
        const query = String(body.query ?? params.query ?? params.q ?? '').trim();
        const streamId = String(body.streamId ?? params.streamId ?? '').trim();
        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (!query || !rawItems.length)
            return { available: false, text: '', model: '' };

        let modelResolver = this;
        if (typeof modelResolver.agent_default_model !== 'function') {
            const cls = this.$class;
            if (cls && typeof cls.agent_default_model === 'function')
                modelResolver = cls;
            else if (typeof globalThis.WORK?.agent_default_model === 'function')
                modelResolver = globalThis.WORK;
        }
        const modelPath = await modelResolver?.agent_default_model?.(params).catch(() => '') || '';
        if (!modelPath)
            return { available: false, text: '', model: '' };

        let mItem = await globalThis.WORK?.get_item(modelPath).catch(() => null);
        if (Array.isArray(mItem))
            mItem = mItem.at(-1);
        if (mItem)
            await mItem.init?.catch?.(() => {});
        if (!mItem || typeof mItem.streamChat !== 'function')
            return { available: false, text: '', model: '' };

        const modelLabel = String(mItem.DATA?.label || mItem.label || mItem.id || modelPath);
        const top = rawItems.slice(0, 8);
        const contextLines = top.map((it, idx) => {
            const num = idx + 1;
            const kind = String(it.typeLabel || it.category || 'Документ');
            const title = String(it.title || 'Без названия').slice(0, 140);
            const where = String(it.breadcrumb || it.path || '').slice(0, 120);
            const meta = [it.statusLabel, it.author].filter(Boolean).join(', ');
            const snip = String(it.snippet || '').slice(0, 420);
            return `[${num}] (${kind}) ${title}${where ? ' — ' + where : ''}${meta ? ' [' + meta + ']' : ''}\n${snip}`;
        }).join('\n\n');

        const system = [
            'Ты — поисковый ассистент системы WORK («Обзор от ИИ»).',
            'Ответь кратко, чётко и структурированно на русском языке на основе приведённых фрагментов поиска.',
            'Правила:',
            '1) Опирайся только на факты из фрагментов [1]…[N], ничего не выдумывай.',
            '2) Обязательно вставляй ссылки-источники [1], [2] и т.д. рядом с фактами.',
            '3) Если данных в найденном недостаточно для прямого ответа — коротко скажи, что именно нашлось.',
            '4) Пиши компактно: 2–5 предложений или короткий маркированный список.',
        ].join('\n');

        const userMsg = `Поисковый запрос: «${query}»\n\nНайденные фрагменты:\n${contextLines}`;

        const stripper = createThinkStripper();
        const { sendToSession } = await import('../../host/websocket.js');
        let visibleText = '';
        let lastSentLen = 0;

        try {
            for await (const ch of mItem.streamChat({
                system,
                messages: [{ role: 'user', content: userMsg }],
                maxTokens: 550,
                temperature: 0.2,
            })) {
                const rawChunk = typeof ch === 'string' ? ch : (ch?.text ?? ch?.delta ?? '');
                if (!rawChunk)
                    continue;
                const delta = stripper.push(rawChunk);
                if (!delta)
                    continue;
                visibleText += delta;
                if (streamId && params.session && visibleText.length - lastSentLen >= 16) {
                    lastSentLen = visibleText.length;
                    sendToSession(params.session, {
                        type: 'search:overview',
                        streamId,
                        phase: 'delta',
                        delta,
                        text: visibleText,
                        model: modelLabel,
                    });
                }
            }
            const tail = stripper.flush();
            if (tail)
                visibleText += tail;
            const finalText = visibleText.trim();
            if (streamId && params.session) {
                sendToSession(params.session, {
                    type: 'search:overview',
                    streamId,
                    phase: 'done',
                    text: finalText,
                    model: modelLabel,
                });
            }
            return { available: true, text: finalText, model: modelLabel };
        }
        catch (err) {
            const msg = String(err?.message || err);
            if (streamId && params.session) {
                sendToSession(params.session, {
                    type: 'search:overview',
                    streamId,
                    phase: 'error',
                    error: msg,
                });
            }
            return { available: false, text: '', error: msg };
        }
    },
};
