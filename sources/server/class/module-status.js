/**
 * Единая логика модулей ($module, $provider, $mcp) и их 4-цветного статуса в дереве WORK:
 *  - gray   — не настроено (нет обязательных ключей/секретов, или у Local нет готовых моделей);
 *  - yellow — настроено, но физически отключено чекбоксом (enabled: false или системная блокировка);
 *  - green  — настроено, включено и готово к работе;
 *  - red    — настроено, включено, но последний коннект / проверка завершились ошибкой.
 */
import fs from 'node:fs';
import path from 'node:path';
import { evaluateAiNodeActivitySync } from '../../modules/trainer/index.js';
import { checkModuleLicenseSync } from '../../modules/license/index.js';

export const MODULE_TYPES = Object.freeze(new Set(['$plugin', '$provider', '$module']));
export const MODULE_META_NAMES = Object.freeze(['$plugin', '$provider', '$module']);

export function isModuleType(type) {
    return MODULE_TYPES.has(type);
}

/**
 * Кэш последнего известного результата проверки / коннекта модуля.
 * Ключ — нормализованный WORK-путь модуля (например '/PLUGINS/1C').
 */
const _connectCache = new Map();

export function reportModuleConnect(workPath, ok, error = '') {
    const key = normalizePath(workPath);
    if (!key)
        return;
    if (ok) {
        _connectCache.set(key, { ok: true, error: '', ts: Date.now() });
    }
    else {
        _connectCache.set(key, { ok: false, error: String(error || 'Нет связи'), ts: Date.now() });
    }
}

export function clearModuleConnectState(workPath) {
    const key = normalizePath(workPath);
    if (key)
        _connectCache.delete(key);
}

export function getModuleConnectState(workPath) {
    const key = normalizePath(workPath);
    return key ? (_connectCache.get(key) || null) : null;
}

function normalizePath(p) {
    const s = String(p || '').replace(/\\/g, '/').trim();
    if (!s)
        return '';
    return '/' + s.split('/').filter(Boolean).join('/');
}

/**
 * Найти метапапку модуля ($module | $provider | $mcp) внутри физической директории.
 */
export function findModuleMetaDirSync(modDir) {
    if (!modDir || !fs.existsSync(modDir))
        return null;
    for (const meta of MODULE_META_NAMES) {
        const candidate = path.join(modDir, meta);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory())
            return { meta, dir: candidate };
    }
    return null;
}

const _scanModulesCache = new Map();
const _sysModuleEntryCache = new Map();
const SCAN_MODULES_CACHE_TTL_MS = 5000;

export function clearModulesScanCache() {
    _scanModulesCache.clear();
    _sysModuleEntryCache.clear();
}

/**
 * Рекурсивно найти все модули ($module | $provider | $mcp) под директорией MODULES.
 * Возвращает [{ relPath, group, id, type, absDir, workPath }].
 */
export function scanModulesDirSync(modulesAbsDir, workPrefix = '/PLUGINS', maxDepth = 4) {
    if (!modulesAbsDir)
        return [];
    const cacheKey = `${path.resolve(modulesAbsDir)}|${workPrefix}|${maxDepth}`;
    const now = Date.now();
    let dirMtime = -1;
    try { dirMtime = fs.statSync(modulesAbsDir).mtimeMs; } catch { dirMtime = -1; }
    const cached = _scanModulesCache.get(cacheKey);
    if (cached && cached.mtime === dirMtime && now - cached.ts < SCAN_MODULES_CACHE_TTL_MS)
        return cached.out;
    const out = [];
    if (dirMtime < 0) {
        _scanModulesCache.set(cacheKey, { ts: now, mtime: -1, out });
        return out;
    }
    const walk = (absDir, relSegs, depth) => {
        if (depth > maxDepth)
            return;
        let entries = [];
        try {
            entries = fs.readdirSync(absDir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            if (!e.isDirectory() || e.name.startsWith('$') || e.name.startsWith('#') || e.name.startsWith('.'))
                continue;
            const childAbs = path.join(absDir, e.name);
            const nextSegs = [...relSegs, e.name];
            const metaInfo = findModuleMetaDirSync(childAbs);
            if (metaInfo) {
                const relPath = nextSegs.join('/');
                out.push({
                    relPath,
                    group: nextSegs.length > 1 ? nextSegs.slice(0, -1).join('/') : '',
                    id: e.name,
                    type: metaInfo.meta,
                    absDir: childAbs,
                    metaDir: metaInfo.dir,
                    workPath: `${workPrefix}/${relPath}`,
                });
            }
            else {
                walk(childAbs, nextSegs, depth + 1);
            }
        }
    };
    walk(modulesAbsDir, [], 0);
    _scanModulesCache.set(cacheKey, { ts: now, mtime: dirMtime, out });
    return out;
}

/**
 * По WORK-пути копии модуля внутри проекта (например '/PROJECTS/Demo/PLUGINS/1C'
 * или '/PROJECTS/Demo/MODULES/1C') найти эталонный модуль в '/PLUGINS/...'.
 */
export function resolveSystemModuleEntrySync(rootDir, mod) {
    if (!mod)
        return null;
    const modsRoot = path.join(rootDir, 'PLUGINS');
    const p = normalizePath(mod.path || mod.short || '');
    const ownMeta = mod.meta_folder?.real_dir || '';
    const cacheKey = `${path.resolve(rootDir)}|${p}|${mod.id || ''}|${ownMeta}`;
    const now = Date.now();
    const cached = _sysModuleEntryCache.get(cacheKey);
    if (cached && now - cached.ts < SCAN_MODULES_CACHE_TTL_MS)
        return cached.entry;
    const store = (entry) => {
        if (_sysModuleEntryCache.size > 512)
            _sysModuleEntryCache.clear();
        _sysModuleEntryCache.set(cacheKey, { ts: now, entry });
        return entry;
    };
    // 1. По явному ancestor в собственном class.js
    if (ownMeta) {
        const clsFile = path.join(ownMeta, 'class.js');
        if (fs.existsSync(clsFile)) {
            try {
                const txt = fs.readFileSync(clsFile, 'utf-8');
                const m = txt.match(/\bancestor\s*:\s*['"`]([^'"`]+)['"`]/);
                if (m && (m[1].startsWith('/PLUGINS/') || m[1].startsWith('/MODULES/'))) {
                    const rel = m[1].startsWith('/PLUGINS/') ? m[1].slice('/PLUGINS/'.length) : m[1].slice('/MODULES/'.length);
                    const abs = path.join(modsRoot, ...rel.split('/').filter(Boolean));
                    const metaInfo = findModuleMetaDirSync(abs);
                    if (metaInfo)
                        return store({ relPath: rel, absDir: abs, metaDir: metaInfo.dir, type: metaInfo.meta, workPath: `/PLUGINS/${rel}` });
                }
            }
            catch { /* ignore */ }
        }
    }
    // 2. По относительному пути после '/PLUGINS/' или '/MODULES/'
    const plugSeg = path.basename(modsRoot);
    const plugPrefix = '/' + plugSeg + '/';
    for (const marker of [plugPrefix, '/MODULES/']) {
        const idx = p.indexOf(marker);
        if (idx >= 0) {
            const rel = p.slice(idx + marker.length);
            const abs = path.join(modsRoot, ...rel.split('/').filter(Boolean));
            const metaInfo = findModuleMetaDirSync(abs);
            if (metaInfo)
                return store({ relPath: rel, absDir: abs, metaDir: metaInfo.dir, type: metaInfo.meta, workPath: `${plugPrefix}${rel}` });
        }
    }
    // 3. Fallback — поиск по id среди всех модулей /PLUGINS/**
    if (mod.id) {
        const all = scanModulesDirSync(modsRoot);
        const found = all.find(x => x.id === mod.id);
        if (found)
            return store(found);
    }
    return store(null);
}

const _declaredSecretsCache = new Map();

/**
 * Определить список секретов (#secret/<file>), которые требуются модулю для работы.
 * Читает:
 *  - `DATA.requiredSecrets` (если явно объявлено)
 *  - `DATA.mcp.env` / `DATA.mcp.headers` (значения вида `secret:...` и `secret?:...`)
 *  - `read_secret({ filename: '...' })` в собственном или унаследованном `class.js`.
 */
function detectRequiredSecretsSync(item, rootDir) {
    const secrets = new Set();
    const data = item?.DATA || {};
    if (Array.isArray(data.requiredSecrets)) {
        for (const s of data.requiredSecrets) {
            if (typeof s === 'string' && s.trim())
                secrets.add(s.trim());
        }
    }
    const mcp = data.mcp;
    if (mcp && typeof mcp === 'object') {
        for (const bag of [mcp.env, mcp.headers]) {
            if (!bag || typeof bag !== 'object')
                continue;
            for (const v of Object.values(bag)) {
                const m = String(v || '').match(/^secret\??:(.+)$/i);
                if (m && m[1].trim())
                    secrets.add(m[1].trim());
            }
        }
    }
    // Сканируем class.js и ai/mcp.json модуля (и его системного эталона в /MODULES) на предмет секретов
    const filesToScan = [];
    if (item?.meta_folder?.real_dir) {
        filesToScan.push(path.join(item.meta_folder.real_dir, 'class.js'));
        filesToScan.push(path.join(item.meta_folder.real_dir, 'ai', 'mcp.json'));
    }
    const sysEntry = resolveSystemModuleEntrySync(rootDir, item);
    if (sysEntry?.metaDir) {
        for (const rel of ['class.js', path.join('ai', 'mcp.json')]) {
            const f = path.join(sysEntry.metaDir, rel);
            if (!filesToScan.includes(f))
                filesToScan.push(f);
        }
    }
    // Секретные поля STATIC проверяются отдельно ниже (isStaticFieldFilledSync);
    // для них read_secret(...) в class.js — это запасной путь чтения старого файла, а не обязательный файл.
    const statics = Array.isArray(data.METADATA?.STATIC) ? data.METADATA.STATIC : [];
    const staticSecretIds = new Set(statics.filter(f => f?.isSecret === true || f?.secret).map(f => f.id).filter(Boolean));
    const fallbackSecretFiles = new Set();
    for (const f of statics) {
        if (!f?.secret)
            continue;
        const raw = String(f.secret).trim().replace(/^secret\??:/i, '');
        const fname = raw.split('#')[0]?.trim();
        if (fname)
            fallbackSecretFiles.add(fname);
    }
    for (const f of filesToScan) {
        if (!fs.existsSync(f))
            continue;
        let cached = _declaredSecretsCache.get(f);
        try {
            const st = fs.statSync(f);
            if (!cached || cached.mtimeMs !== st.mtimeMs) {
                const txt = fs.readFileSync(f, 'utf-8');
                const found = [];
                for (const m of txt.matchAll(/read_secret\s*\(\s*\{\s*filename\s*:\s*['"`]([^'"`]+)['"`]/g)) {
                    const fname = String(m[1] || '').trim();
                    if (!fname)
                        continue;
                    if (staticSecretIds.size && fallbackSecretFiles.has(fname))
                        continue;
                    found.push(fname);
                }
                for (const m of txt.matchAll(/['"`]secret\??:([^'"`]+)['"`]/g)) {
                    const spec = String(m[1] || '').trim();
                    if (!spec)
                        continue;
                    const [fname, field] = spec.split('#');
                    if (staticSecretIds.size && fname === 'class.js' && field && staticSecretIds.has(field))
                        continue;
                    found.push(spec);
                }
                cached = { mtimeMs: st.mtimeMs, found };
                _declaredSecretsCache.set(f, cached);
            }
            for (const s of cached.found)
                secrets.add(s);
        }
        catch { /* ignore */ }
    }
    return [...secrets];
}

function hasSecretFileSync(item, filename, rootDir) {
    const rawSpec = String(filename || '').trim();
    if (!rawSpec)
        return false;
    const [clean, fieldName] = rawSpec.split('#');
    if (!clean)
        return false;
    const dirs = [];
    if (item?.meta_folder?.real_dir) {
        dirs.push(path.join(item.meta_folder.real_dir, '#system'));
        dirs.push(path.join(item.meta_folder.real_dir, '#secret'));
    }
    // Наследование секрета от системного плагина в /PLUGINS (если плагин в проекте — и в корне уже настроен)
    const sysEntry = resolveSystemModuleEntrySync(rootDir, item);
    if (sysEntry?.metaDir) {
        for (const sub of ['#system', '#secret']) {
            const sysSec = path.join(sysEntry.metaDir, sub);
            if (!dirs.includes(sysSec))
                dirs.push(sysSec);
        }
    }
    for (const secDir of dirs) {
        const candidates = clean.endsWith('.json') || clean.endsWith('.js')
            ? [clean]
            : [clean, clean + '.json'];
        for (const cand of candidates) {
            const p = path.join(secDir, cand);
            if (!fs.existsSync(p))
                continue;
            try {
                const raw = fs.readFileSync(p, 'utf-8').trim();
                if (!raw || raw === '{}')
                    continue;
                if (cand.endsWith('.json') || cand.endsWith('.js')) {
                    const normalizedRaw = cand.endsWith('.js')
                        ? raw.replace(/^export\s+default\s+/i, '').replace(/;\s*$/, '').trim()
                        : raw;
                    const obj = JSON.parse(normalizedRaw);
                    if (obj && typeof obj === 'object') {
                        if (fieldName) {
                            const val = obj[fieldName];
                            if (val != null && String(val).trim() !== '')
                                return true;
                            continue;
                        }
                        const vals = Object.values(obj).filter(v => v != null && String(v).trim() !== '');
                        if (vals.length > 0)
                            return true;
                    }
                    else if (!fieldName && obj != null && String(obj).trim() !== '') {
                        return true;
                    }
                }
                else if (!fieldName) {
                    return true;
                }
            }
            catch {
                if (!fieldName)
                    return true;
            }
        }
    }
    return false;
}

function secretKeyStateSync(item, fieldName, rootDir) {
    const dirs = [];
    if (item?.meta_folder?.real_dir) {
        dirs.push(path.join(item.meta_folder.real_dir, '#system'));
        dirs.push(path.join(item.meta_folder.real_dir, '#secret'));
    }
    const sysEntry = resolveSystemModuleEntrySync(rootDir, item);
    if (sysEntry?.metaDir) {
        for (const sub of ['#system', '#secret']) {
            const sysSec = path.join(sysEntry.metaDir, sub);
            if (!dirs.includes(sysSec))
                dirs.push(sysSec);
        }
    }
    let present = false;
    let filled = false;
    for (const secDir of dirs) {
        const p = path.join(secDir, 'class.js');
        if (!fs.existsSync(p))
            continue;
        try {
            const raw = fs.readFileSync(p, 'utf-8').trim();
            if (!raw)
                continue;
            const normalizedRaw = raw.replace(/^export\s+default\s+/i, '').replace(/;\s*$/, '').trim();
            const obj = JSON.parse(normalizedRaw);
            if (!obj || typeof obj !== 'object' || !Object.prototype.hasOwnProperty.call(obj, fieldName))
                continue;
            present = true;
            if (obj[fieldName] != null && String(obj[fieldName]).trim() !== '')
                filled = true;
        }
        catch { /* ignore */ }
    }
    return { present, filled };
}

const META_UI_FIELDS = new Set(['label', 'color', 'description', 'icon', 'enabled', 'disabled']);

function normalizeStaticSecretSpec(secret, fieldId) {
    if (!secret)
        return '';
    if (secret === true)
        return `secrets.json#${fieldId}`;
    if (typeof secret === 'string') {
        const clean = secret.trim().replace(/^secret\??:/i, '').trim();
        if (!clean)
            return '';
        return clean.includes('#') ? clean : `${clean}#${fieldId}`;
    }
    return '';
}

function isStaticFieldFilledSync(item, field, rootDir) {
    if (!field?.id)
        return true;
    if (field.secret || field.isSecret === true) {
        const canonical = secretKeyStateSync(item, field.id, rootDir);
        if (canonical.present)
            return canonical.filled;
        if (field.secret) {
            const spec = normalizeStaticSecretSpec(field.secret, field.id);
            if (spec && hasSecretFileSync(item, spec, rootDir))
                return true;
        }
        const openVal = item?.DATA?.[field.id];
        if (openVal != null && String(openVal).trim() !== '' && !/^secret:/i.test(String(openVal).trim()))
            return true;
        return false;
    }
    const v = item?.DATA?.[field.id];
    return v != null && String(v).trim() !== '';
}

/**
 * Вычислить 4-цветный статус модуля ($module | $provider | $mcp | $ai):
 *   'gray'   — не настроен (или не проверен при наличии подключения/настроек);
 *   'yellow' — настроен, но выключен чекбоксом (enabled: false или системная блокировка);
 *   'green'  — настроен, включён и работает;
 *   'red'    — настроен, включён, но последний коннект / вызов завершился ошибкой.
 */
export function evaluateModuleStatusSync(item, { rootDir = process.cwd(), localEnabled = true, systemBlocked = false, allowUse = true } = {}) {
    if (!item)
        return { status: 'gray', reason: 'Узел не найден', configured: false, enabled: false };
    const type = item.type;
    const enabled = Boolean(localEnabled && !systemBlocked);
    const conn = getModuleConnectState(item.path || item.short);

    // Проверка Ed25519-лицензии для купленных/платных модулей Маркетплейса WORK
    const mp = item.DATA?.marketplace;
    if (mp && typeof mp === 'object' && (mp.source === 'purchased' || mp.licenseRequired === true) && mp.moduleId) {
        const licCheck = checkModuleLicenseSync(mp.moduleId, { rootDir });
        if (!licCheck.valid) {
            if (licCheck.expired) {
                return {
                    status: 'red',
                    reason: licCheck.reason || 'Лицензия плагина истекла: методы остановлены, данные доступны на чтение и экспорт',
                    configured: true,
                    enabled: false,
                    licenseExpired: true,
                };
            }
            const price = Math.max(100, Number(mp.price) || 100);
            return {
                status: 'gray',
                reason: `Требуется лицензия маркетплейса — купить за ${price} ₽`,
                configured: false,
                enabled: false,
                licenseMissing: true,
            };
        }
    }

    // Пользовательский геттер get allowUse() на $class: включён, но не настроен
    if (allowUse === false) {
        return {
            status: 'gray',
            reason: (typeof item.DATA?.allowUseReason === 'string' && item.DATA.allowUseReason) || 'Не настроено',
            configured: false,
            enabled,
        };
    }

    // Провайдеры ($provider) и модели ($ai)
    if (type === '$provider' || type === '$ai') {
        const act = evaluateAiNodeActivitySync(item, rootDir);
        const configured = Boolean(act.configured ?? act.configuredKey ?? act.active);
        if (!configured) {
            return {
                status: 'gray',
                reason: act.reason || 'Не настроено',
                configured: false,
                enabled,
            };
        }
        if (!enabled || act.disabledByCheckbox) {
            return {
                status: 'yellow',
                reason: systemBlocked
                    ? 'Отключён на уровне системы WORK'
                    : (act.disabledByCheckbox ? act.reason : 'Отключён вручную'),
                configured: true,
                enabled: false,
            };
        }
        if (conn && conn.ok === false) {
            return {
                status: 'red',
                reason: 'Нет связи: ' + conn.error,
                configured: true,
                enabled: true,
            };
        }
        return {
            status: 'green',
            reason: act.reason || 'Активен',
            configured: true,
            enabled: true,
        };
    }

    // Плагины ($plugin и временный $module)
    if (type === '$plugin' || type === '$module') {
        const reqSecrets = detectRequiredSecretsSync(item, rootDir);
        const missing = reqSecrets.filter(f => !hasSecretFileSync(item, f, rootDir));
        const statics = Array.isArray(item.DATA?.METADATA?.STATIC) ? item.DATA.METADATA.STATIC : [];
        const missingFields = [];
        const emptyConfigFields = [];
        for (const f of statics) {
            if (!f?.id)
                continue;
            if (f.readonly === true || String(f.type || '').trim().toLowerCase() === 'button')
                continue;
            const filled = isStaticFieldFilledSync(item, f, rootDir);
            if (f.required && f.optional !== true && !filled)
                missingFields.push(f.label || f.id);
            if (!META_UI_FIELDS.has(f.id) && f.optional !== true && !filled)
                emptyConfigFields.push(f.label || f.id);
        }
        if (missing.length > 0 || missingFields.length > 0) {
            const parts = [];
            if (missing.length)
                parts.push('секреты: ' + missing.join(', '));
            if (missingFields.length)
                parts.push('поля: ' + missingFields.join(', '));
            return {
                status: 'gray',
                reason: 'Требуется настройка (' + parts.join('; ') + ')',
                configured: false,
                enabled,
            };
        }
        if (conn && conn.ok === false) {
            if (!enabled) {
                return {
                    status: 'yellow',
                    reason: systemBlocked ? 'Отключён на уровне системы WORK' : 'Отключён вручную',
                    configured: true,
                    enabled: false,
                };
            }
            return {
                status: 'red',
                reason: 'Нет связи: ' + conn.error,
                configured: true,
                enabled: true,
            };
        }
        const hasTestConn = Boolean(
            typeof item.test_connection === 'function'
            || typeof item.DATA?.test_connection === 'function'
            || item.DATA?.SCHEMA?.test_connection
            || item.DATA?.SCHEMA?.self_test
        );
        if (!conn || conn.ok !== true) {
            if (emptyConfigFields.length > 0) {
                return {
                    status: 'gray',
                    reason: 'Требуется настройка (' + emptyConfigFields.join(', ') + ')',
                    configured: false,
                    enabled,
                };
            }
            if (hasTestConn) {
                return {
                    status: 'gray',
                    reason: 'Требуется проверка подключения',
                    configured: false,
                    enabled,
                };
            }
        }
        if (!enabled) {
            return {
                status: 'yellow',
                reason: systemBlocked ? 'Отключён на уровне системы WORK' : 'Отключён вручную',
                configured: true,
                enabled: false,
            };
        }
        return {
            status: 'green',
            reason: 'Активен',
            configured: true,
            enabled: true,
        };
    }

    return { status: 'green', reason: '', configured: true, enabled: true };
}
