/**
 * Идентичность сервера в сети WORK: пара ключей Ed25519 (закрытый — `#system/node-key.json`,
 * вне дерева WORK), публичная карточка узла `/.well-known/work-node`.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { serverId } from '../../host/server-id.js';
import { getPublicOrigin, LOCAL_ORIGIN } from '../../host/config.js';
import { findRootSystemFile, rootSystemPath } from '../../host/system-dir.js';

export const PROTOCOL = 'work-node/2';

const keysByRoot = new Map();

/** Прочитать уже существующую пару ключей узла из `#system/node-key.json` (без создания файла). */
function readRootKeys(absRoot) {
    const readPath = findRootSystemFile(absRoot, 'node-key.json');
    let data = null;
    try {
        data = JSON.parse(fs.readFileSync(readPath, 'utf-8'));
    }
    catch { /* нет ключа */ }
    if (!data?.privateKey || !data?.publicKey)
        return null;
    return {
        publicKey: data.publicKey,
        private: crypto.createPrivateKey({ key: Buffer.from(data.privateKey, 'base64'), format: 'der', type: 'pkcs8' }),
    };
}

/** Ключи сервера, если они уже созданы (без побочного создания файла ключа). */
export function existingServerKeys(rootDir = process.cwd()) {
    const absRoot = path.resolve(rootDir || process.cwd());
    const cached = keysByRoot.get(absRoot);
    if (cached)
        return cached;
    const keys = readRootKeys(absRoot);
    if (keys)
        keysByRoot.set(absRoot, keys);
    return keys;
}

/** Ключи сервера (создаются при первом обращении). Кэш — по корню `rootDir`. */
export function serverKeys(rootDir = process.cwd()) {
    const absRoot = path.resolve(rootDir || process.cwd());
    const cached = keysByRoot.get(absRoot);
    if (cached)
        return cached;
    let keys = readRootKeys(absRoot);
    if (!keys) {
        const pair = crypto.generateKeyPairSync('ed25519');
        const data = {
            publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
            privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
            created: Date.now(),
        };
        const dst = rootSystemPath(absRoot, 'node-key.json');
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        const tmp = dst + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
        fs.renameSync(tmp, dst);
        keys = {
            publicKey: data.publicKey,
            private: crypto.createPrivateKey({ key: Buffer.from(data.privateKey, 'base64'), format: 'der', type: 'pkcs8' }),
        };
    }
    keysByRoot.set(absRoot, keys);
    return keys;
}

/** Отпечаток публичного ключа: SHA-256, первые 16 байт hex группами по 4 (для сверки людьми). */
export function fingerprint(publicKeyB64) {
    const hex = crypto.createHash('sha256').update(Buffer.from(String(publicKeyB64), 'base64')).digest('hex').slice(0, 32).toUpperCase();
    return hex.match(/.{4}/g).join('-');
}

export function sign(data, rootDir = process.cwd()) {
    return crypto.sign(null, Buffer.from(data), serverKeys(rootDir).private).toString('base64');
}

export function verify(data, signatureB64, publicKeyB64) {
    try {
        const key = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
        return crypto.verify(null, Buffer.from(data), key, Buffer.from(String(signatureB64), 'base64'));
    }
    catch {
        return false;
    }
}

export function selfOrigin() {
    return (getPublicOrigin() || LOCAL_ORIGIN).replace(/\/+$/, '');
}

let rolesCache = null;

/** Каталог ролей, объявленных на сервере (базовые + прикладные из class.js известных классов). */
async function roleCatalog() {
    if (rolesCache && Date.now() - rolesCache.at < 10 * 60_000)
        return rolesCache.roles;
    const out = new Map();
    const add = (declared) => {
        for (const [id, r] of Object.entries(declared || {}))
            if (!out.has(id))
                out.set(id, { id, label: r.label, principals: r.principals });
    };
    try {
        add(await globalThis.WORK.declared_roles);
        const store = await import('../rag/store.js');
        if (await store.open()) {
            const paths = store.classesBelow('/', 2000);
            for (const p of paths) {
                try {
                    const cls = await globalThis.WORK.get_item(p);
                    if (cls?.declared_roles)
                        add(await cls.declared_roles);
                }
                catch { /* класс недоступен */ }
            }
        }
    }
    catch { /* только базовые */ }
    // роли, которые нельзя выдать узлам, в каталог сети не публикуются
    const roles = [...out.values()].filter(r => !r.principals || r.principals.includes('node'))
        .map(({ id, label }) => ({ id, label }));
    rolesCache = { at: Date.now(), roles };
    return roles;
}

/** Найти путь установленного плагина службы поддержки (`supportHub: true`), не хардкодя имена корневых веток. */
async function resolveLocalSupportPluginPath() {
    const WORK = globalThis.WORK;
    if (!WORK)
        return '';
    try {
        const roots = (await WORK.children) || [];
        for (const r of roots) {
            if (!r || r.isMetaFolder || String(r.id || '').startsWith('$') || String(r.id || '').startsWith('#'))
                continue;
            const kids = (await r.children) || [];
            for (const k of kids) {
                if (!k || k.isMetaFolder)
                    continue;
                await k.init?.catch?.(() => {});
                if (k.DATA?.supportHub === true && k.path)
                    return String(k.path);
            }
        }
    }
    catch { /* ignore */ }
    return '';
}

/** Публичная карточка узла. */
export async function wellKnown() {
    const WORK = globalThis.WORK;
    const { publicKey } = serverKeys();
    let peers = [];
    try {
        const { listNodes } = await import('./registry.js');
        peers = (await listNodes()).filter(n => n.announce && n.status === 'active')
            .map(n => ({ id: n.host_id, label: n.label, origin: n.origin, fingerprint: n.fingerprint }));
    }
    catch { /* реестр пуст */ }
    const supportPath = await resolveLocalSupportPluginPath();
    return {
        protocol: PROTOCOL,
        id: serverId,
        label: WORK?.DATA?.label || WORK?.label || 'WORK',
        origin: selfOrigin(),
        publicKey,
        fingerprint: fingerprint(publicKey),
        roles: await roleCatalog(),
        ...(supportPath ? { supportPath } : {}),
        peers,
    };
}
