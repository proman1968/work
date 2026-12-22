/**
 * Токены доступа внешних ИИ-клиентов (OpenCode, Claude Code…) к WORK по MCP.
 *
 * Токен выпускается на узле структуры (`$server`/`/`, `$project`, `$role`, `$user`) и даёт доступ
 * строго к поддереву этого узла. Действует от имени выпустившего пользователя (`uid`).
 *
 * Формат нового токена: `wmcp2.<base64url(scopePath)>.<секрет>` (секрет — 32 случайных байта, base64url).
 * Старый формат `wmcp.<uid>.<секрет>` из `USERS/<uid>/$user/#system/mcp-tokens.json` остаётся
 * читаемым (существующие подключения и Chrome Bridge продолжают работать).
 *
 * Хранилище токенов узла: `<meta-папка узла>/#system/mcp-tokens.json`, файл зашифрован
 * (host/secret-box.js; AAD — uid для `$user` и путь узла для остальных узлов). Внутри только
 * ХЕШ секрета (sha256) и метаданные: id, uid выпустившего, подпись, область, режим только чтения,
 * разрешение внешнего HTTPS-доступа, даты. Сам секрет не хранится нигде.
 *
 * Индекс для сводки «Ваши токены в других узлах»: `USERS/<uid>/$user/#system/mcp-token-index.json`
 * (только ссылки `{ scopePath, id }`, без секретов).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as SB from '../../host/secret-box.js';

export const UID_RE = /^[0-9A-F]{16}$/;
export const ROLE_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
export const MAX_TOKENS = 10;

/** Канонический WORK-путь области токена: '/', '/PROJECTS/<Проект>', '/USERS/<uid>'. null — путь вылезает выше корня. */
export function normalizeScopePath(raw) {
    const s = String(raw ?? '').trim().replace(/\\/g, '/');
    if (!s || s === '/')
        return '/';
    const segs = [];
    for (const part of s.split('/')) {
        if (!part || part === '.')
            continue;
        if (part === '..') {
            if (!segs.length)
                return null;
            segs.pop();
            continue;
        }
        segs.push(part);
    }
    return segs.length ? '/' + segs.join('/') : '/';
}

const flag = v => v === true || v === 'true' || v === 1 || v === '1';
const INFO = 'work-mcp-tokens';
/** lastUsed обновляем не чаще, чем раз в это время (не пишем файл на каждый запрос). */
const TOUCH_MS = 5 * 60_000;

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const locks = new Map();

/** Последовательное выполнение операций над одним файлом/ключом (без потери обновлений). */
function exclusive(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    locks.set(key, next);
    return next.finally(() => { if (locks.get(key) === next) locks.delete(key); });
}

function checkUid(uid) {
    if (!UID_RE.test(String(uid || '')))
        throw new Error('токены MCP доступны после входа в систему');
    return String(uid);
}

const USER_META = '$user';
const usersRootRel = () => String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
const userNodePath = uid => '/' + usersRootRel() + '/' + uid;
const userMetaFile = (uid, name) => path.join(process.cwd(), usersRootRel(), uid, USER_META, '#system', name);

// ── узлы и их метапапки ──────────────────────────────────────────────────────

/** Вид узла структуры по метаданным элемента; null — не узел структуры. */
export function nodeKindOf(node) {
    if (!node || Array.isArray(node))
        return null;
    const d = node.DATA || {};
    if (node === globalThis.WORK || d.isServer === true)
        return 'server';
    if (d.usersContainer || d.modulesContainer || d.modelsContainer || d.isNodesContainer || d.container === true)
        return null;
    if (d.isUser === true)
        return 'user';
    if (d.isProject === true)
        return 'project';
    if (d.isRole === true)
        return 'role';
    return null;
}

async function resolveNode(scopePath) {
    const scope = normalizeScopePath(scopePath);
    if (scope == null)
        return null;
    if (scope === '/')
        return globalThis.WORK || null;
    try {
        await globalThis.WORK?.init?.catch?.(() => {});
        const item = await globalThis.WORK?.get_item?.(scope);
        return item && !Array.isArray(item) ? item : null;
    }
    catch {
        return null;
    }
}

function nodeDir(node) {
    return node?.meta_folder?.dir || node?.meta_folder?.real_dir || '';
}

function nodeFile(node) {
    const dir = nodeDir(node);
    return dir ? path.join(dir, '#system', 'mcp-tokens.json') : '';
}

function aadFor(node, kind, scopePath, uid = '') {
    if (kind === 'user')
        return String(node?.id || uid || '');
    return normalizeScopePath(scopePath) || '/';
}

// ── чтение/запись зашифрованного файла токенов ───────────────────────────────

async function readTokensFile(file, aad) {
    let parsed;
    try {
        parsed = JSON.parse(await fs.promises.readFile(file, 'utf-8'));
    }
    catch {
        return { tokens: [] };
    }
    if (!SB.isSealed(parsed))
        return { tokens: Array.isArray(parsed?.tokens) ? parsed.tokens : [] };
    const { value } = await SB.open(parsed, { info: INFO, aad });
    return { tokens: Array.isArray(value?.tokens) ? value.tokens : [] };
}

async function writeTokensFile(file, aad, data) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(await SB.seal(data, { info: INFO, aad }), null, 2), { encoding: 'utf-8', mode: 0o600 });
    await fs.promises.rename(tmp, file);
}

// ── индекс «мои токены в других узлах» ───────────────────────────────────────

const indexFileOf = uid => userMetaFile(uid, 'mcp-token-index.json');

async function readIndex(uid) {
    try {
        const parsed = JSON.parse(await fs.promises.readFile(indexFileOf(uid), 'utf-8'));
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : []);
        return list.filter(e => e && typeof e.scopePath === 'string' && typeof e.id === 'string');
    }
    catch {
        return [];
    }
}

async function writeIndex(uid, list) {
    const file = indexFileOf(uid);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(list, null, 2), 'utf-8');
    await fs.promises.rename(tmp, file);
}

function indexAdd(uid, scopePath, id) {
    if (!UID_RE.test(String(uid || '')) || !scopePath || !id)
        return Promise.resolve();
    return exclusive('idx:' + uid, async () => {
        const list = await readIndex(uid);
        if (!list.some(e => e.scopePath === scopePath && e.id === id)) {
            list.push({ scopePath, id });
            await writeIndex(uid, list);
        }
    }).catch(() => {});
}

function indexRemove(uid, scopePath, ids) {
    if (!UID_RE.test(String(uid || '')) || !scopePath)
        return Promise.resolve();
    const set = new Set(Array.isArray(ids) ? ids : [ids]);
    return exclusive('idx:' + uid, async () => {
        const list = await readIndex(uid);
        const next = list.filter(e => !(e.scopePath === scopePath && set.has(e.id)));
        if (next.length !== list.length)
            await writeIndex(uid, next);
    }).catch(() => {});
}

// ── старый API (пользовательские токены из USERS/<uid>/...) ─────────────────

const oldUserFileOf = uid => userMetaFile(uid, 'mcp-tokens.json');

async function loadOldUser(uid) {
    try {
        return await readTokensFile(oldUserFileOf(uid), uid);
    }
    catch {
        return { tokens: [] };
    }
}

async function saveOldUser(uid, data) {
    await writeTokensFile(oldUserFileOf(uid), uid, data);
}

/**
 * Выпустить пользовательский токен старого формата (wmcp.<uid>.<секрет>).
 * Используется для старых подключений и тестов; UI выпускает токены узла (issueNodeToken).
 */
export async function issueToken(uid, { role, label, days, scopePath, readonly, allowRemote } = {}) {
    uid = checkUid(uid);
    const r = role == null || role === '' ? null : String(role).toUpperCase();
    if (r && !ROLE_RE.test(r))
        throw new Error('роль: заглавные латинские буквы, цифры и _ (например USER)');
    const scope = normalizeScopePath(scopePath);
    if (scope == null)
        throw new Error('область токена: недопустимый WORK-путь');
    const name = String(label || 'MCP-клиент').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) || 'MCP-клиент';
    const ttlDays = Math.min(3650, Math.max(1, Number(days) || 90));
    const ro = flag(readonly);
    const remote = flag(allowRemote);
    return exclusive('u:' + uid, async () => {
        const data = await loadOldUser(uid);
        if (data.tokens.length >= MAX_TOKENS)
            throw new Error('не больше ' + MAX_TOKENS + ' токенов: отзовите ненужные');
        const secret = crypto.randomBytes(32).toString('base64url');
        const hash = sha(secret);
        const rec = { id: hash.slice(0, 10), hash, role: r, label: name, scopePath: scope, readonly: ro, allowRemote: remote, created: Date.now(), lastUsed: null, expires: Date.now() + ttlDays * 864e5 };
        data.tokens.push(rec);
        await saveOldUser(uid, data);
        return { token: 'wmcp.' + uid + '.' + secret, id: rec.id, role: r, label: name, scopePath: scope, readonly: ro, allowRemote: remote, expires: rec.expires };
    });
}

/** Представление токена для API без секретов и хешей (старые записи читаются как область '/' без флагов). */
function tokenView(t, now = Date.now()) {
    const scopePath = normalizeScopePath(t.scopePath) || '/';
    return {
        id: t.id, role: t.role || null, label: t.label, scopePath,
        readonly: t.readonly === true, allowRemote: t.allowRemote === true,
        created: t.created, lastUsed: t.lastUsed ?? null, expires: t.expires || null,
        expired: !!(t.expires && t.expires < now),
    };
}

/** Список пользовательских токенов старого формата (без секретов и хешей). */
export async function listTokens(uid) {
    uid = checkUid(uid);
    const now = Date.now();
    return (await loadOldUser(uid)).tokens.map(t => tokenView(t, now));
}

/** Отозвать старый пользовательский токен по id (или все: id = 'all'). */
export async function revokeToken(uid, id) {
    uid = checkUid(uid);
    return exclusive('u:' + uid, async () => {
        const data = await loadOldUser(uid);
        const keep = id === 'all' ? [] : data.tokens.filter(t => t.id !== String(id));
        const removed = data.tokens.length - keep.length;
        if (removed)
            await saveOldUser(uid, { tokens: keep });
        return removed;
    });
}

// ── токены узлов (новый API) ─────────────────────────────────────────────────

const b64 = s => Buffer.from(String(s), 'utf8').toString('base64url');

/** Представление токена узла с указанием, откуда его отзывать. */
function nodeTokenView(t, scope, kind, node, now = Date.now()) {
    const ownerUid = kind === 'user' ? String(node?.id || '') : '';
    return {
        id: t.id,
        uid: t.uid || ownerUid || null,
        label: t.label || 'MCP-клиент',
        scopePath: normalizeScopePath(t.scopePath) || (kind === 'user' ? '/' : scope),
        storageScope: scope,
        nodeKind: t.nodeKind || kind,
        readonly: t.readonly === true,
        allowRemote: t.allowRemote === true,
        created: t.created || null,
        lastUsed: t.lastUsed ?? null,
        expires: t.expires || null,
        expired: !!(t.expires && t.expires < now),
    };
}

async function loadNode(scopePath) {
    const scope = normalizeScopePath(scopePath);
    if (scope == null)
        return { error: 'область токена: недопустимый WORK-путь' };
    const node = await resolveNode(scope);
    if (!node)
        return { error: 'область токена не найдена: ' + scope };
    const kind = nodeKindOf(node);
    if (!kind)
        return { error: 'токены MCP можно выпускать только на узле структуры (сервер, проект, роль, пользователь)' };
    const file = nodeFile(node);
    if (!file)
        return { error: 'у узла нет закрытого слоя #system' };
    const aad = aadFor(node, kind, scope, node.id);
    return { scope, node, kind, file, aad, lockKey: 'n:' + file };
}

async function loadNodeTokens(scope) {
    const info = await loadNode(scope);
    if (info.error)
        throw new Error(info.error);
    const data = await readTokensFile(info.file, info.aad);
    return { ...info, data };
}

/**
 * Выпустить токен на узле структуры. Возвращает токен ОДИН раз.
 * @param {string} scopePath WORK-путь узла (/ | /PROJECTS/... | /USERS/<uid>)
 * @param {string} issuerUid uid выпустившего пользователя
 * @param {{ label?: string, days?: number, readonly?: boolean, allowRemote?: boolean }} [opts]
 */
export async function issueNodeToken(scopePath, issuerUid, { label, days, readonly, allowRemote } = {}) {
    issuerUid = checkUid(issuerUid);
    const info = await loadNodeTokens(scopePath);
    const { scope, node, kind, file, aad, lockKey } = info;
    const name = String(label || 'MCP-клиент').replace(/[\r\n]+/g, ' ').trim().slice(0, 60) || 'MCP-клиент';
    const ttlDays = Math.min(3650, Math.max(1, Number(days) || 90));
    const ro = flag(readonly);
    const remote = flag(allowRemote);
    return exclusive(lockKey, async () => {
        const data = await loadNodeTokens(scope);
        if (data.data.tokens.length >= MAX_TOKENS)
            throw new Error('не больше ' + MAX_TOKENS + ' токенов на узле: отзовите ненужные');
        const secret = crypto.randomBytes(32).toString('base64url');
        const hash = sha(secret);
        const rec = {
            fmt: 'wmcp2', id: hash.slice(0, 10), hash, uid: issuerUid, label: name,
            scopePath: scope, nodeKind: kind, readonly: ro, allowRemote: remote,
            created: Date.now(), lastUsed: null, expires: Date.now() + ttlDays * 864e5,
        };
        data.data.tokens.push(rec);
        await writeTokensFile(file, aad, data.data);
        if (kind !== 'user')
            await indexAdd(issuerUid, scope, rec.id);
        const view = nodeTokenView(rec, scope, kind, node, rec.created);
        return { ...view, token: 'wmcp2.' + b64(scope) + '.' + secret };
    });
}

/** Список токенов узла (без секретов и хешей). */
export async function listNodeTokens(scopePath) {
    const info = await loadNodeTokens(scopePath);
    const now = Date.now();
    return info.data.tokens.map(t => nodeTokenView(t, info.scope, info.kind, info.node, now));
}

/**
 * Отозвать токен узла по id (или все: id = 'all').
 * manager = true (владелец узла / вышестоящий BOSS) — отзывает любые токены узла;
 * иначе пользователь может отозвать только собственный токен (uid выпустившего совпадает).
 */
export async function revokeNodeToken(scopePath, id, { actorUid = '', manager = false } = {}) {
    const info = await loadNodeTokens(scopePath);
    const { scope, node, kind, file, aad, lockKey } = info;
    if (id !== 'all' && !String(id || ''))
        return 0;
    return exclusive(lockKey, async () => {
        const data = await loadNodeTokens(scope);
        const ownerUid = kind === 'user' ? String(node?.id || '') : '';
        const issuerOf = t => t.uid || ownerUid || '';
        if (!manager) {
            if (id === 'all')
                throw new Error('Доступ запрещён: отозвать все токены узла может только владелец узла');
            const target = data.data.tokens.find(t => t.id === String(id));
            if (!target)
                return 0;
            if (issuerOf(target) !== actorUid)
                throw new Error('Доступ запрещён: чужой токен может отозвать только владелец узла');
        }
        const removed = id === 'all'
            ? data.data.tokens
            : data.data.tokens.filter(t => t.id === String(id));
        const keep = id === 'all'
            ? []
            : data.data.tokens.filter(t => t.id !== String(id));
        if (!removed.length)
            return 0;
        await writeTokensFile(file, aad, { tokens: keep });
        if (kind !== 'user') {
            for (const t of removed)
                if (t.uid)
                    await indexRemove(t.uid, scope, t.id);
        }
        return removed.length;
    });
}

/** Все токены, выпущенные пользователем (в узле пользователя и в других узлах по индексу). */
export async function listUserTokens(uid) {
    uid = checkUid(uid);
    const out = [];
    const seen = new Set();
    const add = (view) => {
        const key = view.storageScope + '|' + view.id;
        if (seen.has(key))
            return;
        seen.add(key);
        out.push(view);
    };

    // 1. Токены в собственном файле пользователя (старые и выпущенные на узле $user).
    try {
        const data = await loadOldUser(uid);
        const now = Date.now();
        const node = await resolveNode(userNodePath(uid));
        const kind = nodeKindOf(node) || 'user';
        for (const t of data.tokens) {
            const issuer = t.uid || uid;
            if (issuer !== uid)
                continue;
            add(nodeTokenView(t, userNodePath(uid), kind, node, now));
        }
    }
    catch { /* ignore */ }

    // 2. Токены в других узлах по индексу ссылок.
    const entries = await readIndex(uid);
    const scopePaths = [...new Set(entries.map(e => e.scopePath))];
    for (const scope of scopePaths) {
        try {
            const info = await loadNodeTokens(scope);
            const now = Date.now();
            for (const t of info.data.tokens) {
                if ((t.uid || '') !== uid)
                    continue;
                add(nodeTokenView(t, info.scope, info.kind, info.node, now));
            }
        }
        catch { /* узел удалён или недоступен — пропускаем */ }
    }
    return out;
}

// ── проверка предъявленного токена ──────────────────────────────────────────

async function touchToken(info, rec) {
    if (!rec.lastUsed || Date.now() - rec.lastUsed <= TOUCH_MS)
        return;
    exclusive(info.lockKey, async () => {
        try {
            const fresh = await readTokensFile(info.file, info.aad);
            const t = fresh.tokens.find(x => x.id === rec.id);
            if (t) {
                t.lastUsed = Date.now();
                await writeTokensFile(info.file, info.aad, fresh);
            }
        }
        catch { /* метка использования — необязательна */ }
    }).catch(() => {});
}

/**
 * Проверить предъявленный токен. Не раскрывает причину отказа (нет пользователя / нет токена / повреждён файл).
 * @returns {Promise<{ uid: string, role: string|null, id: string, label: string, scopePath: string, readonly: boolean, allowRemote: boolean, nodeKind: string }|null>}
 */
export async function verifyToken(raw) {
    const text = String(raw || '').trim();

    // Новый формат: wmcp2.<base64url(scopePath)>.<секрет>
    const m2 = text.match(/^wmcp2\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/);
    if (m2) {
        const [, encodedScope, secret] = m2;
        let scope = '';
        try {
            scope = normalizeScopePath(Buffer.from(encodedScope, 'base64url').toString('utf8'));
        }
        catch {
            return null;
        }
        if (!scope)
            return null;
        let info;
        try {
            info = await loadNodeTokens(scope);
        }
        catch {
            return null;
        }
        const hash = Buffer.from(sha(secret), 'hex');
        const hit = info.data.tokens.find(t => t.fmt === 'wmcp2' && /^[0-9a-f]{64}$/.test(t.hash || '') && crypto.timingSafeEqual(Buffer.from(t.hash, 'hex'), hash));
        if (!hit)
            return null;
        if (hit.expires && Date.now() > hit.expires)
            return null;
        touchToken(info, hit);
        return {
            uid: hit.uid || (info.kind === 'user' ? String(info.node?.id || '') : ''),
            role: null,
            id: hit.id,
            label: hit.label,
            scopePath: normalizeScopePath(hit.scopePath) || info.scope,
            readonly: hit.readonly === true,
            allowRemote: hit.allowRemote === true,
            nodeKind: hit.nodeKind || info.kind,
        };
    }

    // Старый формат: wmcp.<uid>.<секрет>
    const m = text.match(/^wmcp\.([0-9A-F]{16})\.([A-Za-z0-9_-]{43})$/);
    if (!m)
        return null;
    const [, uid, secret] = m;
    let data;
    try {
        data = await loadOldUser(uid);
    }
    catch {
        return null;
    }
    const hash = Buffer.from(sha(secret), 'hex');
    const hit = data.tokens.find(t => t.fmt !== 'wmcp2' && /^[0-9a-f]{64}$/.test(t.hash || '') && crypto.timingSafeEqual(Buffer.from(t.hash, 'hex'), hash));
    if (!hit)
        return null;
    if (hit.expires && Date.now() > hit.expires)
        return null;
    if (!hit.lastUsed || Date.now() - hit.lastUsed > TOUCH_MS) {
        exclusive('u:' + uid, async () => {
            const fresh = await loadOldUser(uid);
            const t = fresh.tokens.find(x => x.id === hit.id);
            if (t) {
                t.lastUsed = Date.now();
                await saveOldUser(uid, fresh);
            }
        }).catch(() => { /* метка использования — необязательна */ });
    }
    const scopePath = normalizeScopePath(hit.scopePath) || '/';
    const usersPrefix = '/' + usersRootRel() + '/';
    const nodeKind = scopePath === '/' || scopePath.startsWith(usersPrefix) ? 'user' : 'scoped';
    return {
        uid: hit.uid || uid,
        role: hit.role || null,
        id: hit.id,
        label: hit.label,
        scopePath,
        readonly: hit.readonly === true,
        allowRemote: hit.allowRemote === true,
        nodeKind,
    };
}
