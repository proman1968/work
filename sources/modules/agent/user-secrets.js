// @ts-check
/**
 * Секреты пользователя, извлечённые из переписки/задач (пароли, токены, ключи).
 *
 * Хранение — личный кабинет пользователя: `USERS/<uid>/$user/#system/secrets.json`,
 * шифруется host/secret-box.js (AES-256-GCM, AAD = uid). Значения НЕ попадают
 * в .task/.logs/ответы/подсказки: в тексте остаётся ссылка `secret:<id>#<field>`,
 * которую доверенный код сервера подставляет в browser_type/http_request.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as SB from '../../host/secret-box.js';
import { userSystemDir } from './connections.js';

const BOX_INFO = 'work-user-secrets';
const UID_RE = /^[\w-]+$/;
const FIELD_LABELS = {
    password: 'Пароль',
    token: 'Токен',
    api_key: 'API-' + 'ключ',
    client_secret: 'Секрет клиента',
    access_token: 'Токен доступа',
    secret: 'Секрет',
    private_key: 'Приватный ключ',
    cookie: 'Cookie',
    passphrase: 'Парольная фраза',
};
const TRANSLIT = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Кеш расшифрованного хранилища в памяти (обновляется при записи/удалении). */
const CACHE = new Map();

function vaultPath(uid) {
    const u = String(uid || '');
    if (!u || !UID_RE.test(u))
        throw new Error('секреты доступны только авторизованному пользователю');
    return path.join(userSystemDir(u), 'secrets.json');
}

function box(uid) {
    return { info: BOX_INFO, aad: String(uid) };
}

function emptyVault() {
    return { version: 1, secrets: {} };
}

function normalizeVault(raw) {
    if (!raw || typeof raw !== 'object' || !raw.secrets || typeof raw.secrets !== 'object')
        return emptyVault();
    return { version: 1, secrets: raw.secrets };
}

async function readVaultRaw(uid) {
    if (!uid || !UID_RE.test(String(uid)))
        return emptyVault();
    let parsed;
    try {
        parsed = JSON.parse(await fsp.readFile(vaultPath(uid), 'utf-8'));
    }
    catch {
        return emptyVault();
    }
    if (!SB.isSealed(parsed))
        return normalizeVault(parsed);
    try {
        const { value } = await SB.open(parsed, box(uid));
        return normalizeVault(value);
    }
    catch {
        // Повреждённый/чужой vault не должен ронять задачу; список будет пуст, предупреждение в лог
        console.warn('[user-secrets] не удалось расшифровать хранилище пользователя', uid);
        return emptyVault();
    }
}

async function writeVault(uid, vault) {
    const file = vaultPath(uid);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    const sealed = await SB.seal(vault, box(uid));
    await fsp.writeFile(tmp, JSON.stringify(sealed, null, 2), { encoding: 'utf-8', mode: 0o600 });
    await fsp.rename(tmp, file);
}

/** Загрузить хранилище пользователя в кеш (без расшифровки значений наружу). */
export async function loadVault(uid) {
    const u = String(uid || '');
    if (!u || !UID_RE.test(u))
        return emptyVault();
    const vault = await readVaultRaw(u);
    CACHE.set(u, vault);
    return vault;
}

/** Синхронный доступ к кешу (после loadVault/записи). При отсутствии кеша — пусто. */
function cachedVault(uid) {
    return CACHE.get(String(uid || '')) || emptyVault();
}

function slugify(text) {
    let s = String(text || '').trim().toLowerCase();
    s = [...s].map(ch => TRANSLIT[ch] ?? ch).join('');
    s = s.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36);
    return s || 'secret';
}

function uniqueId(vault, base, label, domain) {
    const secrets = vault.secrets || {};
    // Если уже есть запись с тем же названием/доменом — обновляем её
    for (const rec of Object.values(secrets)) {
        if (!rec) continue;
        if ((label && rec.label && String(rec.label).toLowerCase() === String(label).toLowerCase())
            || (domain && rec.domain && String(rec.domain).toLowerCase() === String(domain).toLowerCase()))
            return rec.id;
    }
    let id = base;
    let n = 2;
    while (secrets[id] && !((label && secrets[id].label === label) || (domain && secrets[id].domain === domain)))
        id = base + '-' + (n++);
    return id;
}

/** Публичные метаданные записи (без значений полей). */
export function publicSecret(rec) {
    if (!rec) return null;
    return {
        id: rec.id,
        service: rec.service || rec.label || rec.id,
        label: rec.label || rec.service || rec.id,
        login: rec.login || '',
        domain: rec.domain || '',
        fields: Object.keys(rec.fields || {}).map(f => ({ field: f, label: FIELD_LABELS[f] || f })),
        createdAt: rec.createdAt || 0,
        updatedAt: rec.updatedAt || 0,
    };
}

export async function listSecrets(uid) {
    const vault = await loadVault(uid);
    return Object.values(vault.secrets || {}).map(publicSecret).filter(Boolean);
}

export async function deleteSecret(uid, id) {
    const u = String(uid || '');
    const vault = await loadVault(u);
    const key = String(id || '');
    if (!vault.secrets[key])
        return { ok: false, error: 'секрет не найден' };
    delete vault.secrets[key];
    await writeVault(u, vault);
    CACHE.set(u, vault);
    return { ok: true };
}

/** Разобрать ссылку `secret:<id>#<field>`. */
export function parseSecretRef(raw) {
    const m = String(raw ?? '').match(/^secret:([a-z0-9._-]+)#([a-z0-9_-]+)$/i);
    return m ? { id: m[1].toLowerCase(), field: m[2].toLowerCase() } : null;
}

export function containsSecretRef(raw) {
    return /secret:[a-z0-9._-]+#[a-z0-9_-]+/i.test(String(raw ?? ''));
}

export function secretFieldLabel(field) {
    return FIELD_LABELS[String(field || '').toLowerCase()] || 'Секрет';
}

export function fieldLabel(field) {
    return secretFieldLabel(field);
}

/**
 * Разрешить ссылку секрета в значение (только доверенный код сервера).
 * Возвращает { value, secret } либо null. Значение нельзя логировать/показывать модели.
 */
export async function resolveSecret(uid, ref, { host = '' } = {}) {
    const parsed = typeof ref === 'string' ? parseSecretRef(ref) : ref;
    if (!parsed)
        return null;
    const vault = await loadVault(uid);
    const rec = vault.secrets?.[parsed.id];
    if (!rec || !rec.fields || rec.fields[parsed.field] == null)
        return null;
    const boundHost = String(rec.domain || '').trim().toLowerCase();
    if (boundHost && host) {
        const h = String(host || '').trim().toLowerCase().replace(/^www\./, '');
        const d = boundHost.replace(/^www\./, '');
        if (!(h === d || h.endsWith('.' + d) || d.endsWith('.' + h))) {
            return { error: 'секрет «' + (rec.label || rec.id) + '» привязан к другому сайту (' + boundHost + ')' };
        }
    }
    return { value: String(rec.fields[parsed.field]), secret: publicSecret(rec), parsed };
}

/** Привязать секрет к сайту при первом использовании (если домен ещё не задан). */
export async function bindSecretDomain(uid, id, host) {
    const u = String(uid || '');
    const h = String(host || '').trim().toLowerCase();
    if (!h) return;
    const vault = await loadVault(u);
    const rec = vault.secrets?.[String(id || '').toLowerCase()];
    if (!rec || rec.domain)
        return;
    rec.domain = h;
    rec.updatedAt = Date.now();
    await writeVault(u, vault);
    CACHE.set(u, vault);
}

const CRED_LABEL = String.raw`(?:парол[ья]?|password|passwd|pwd|токен|token|api[\s_-]?key|апи[\s_-]?ключ|секрет|secret|client[\s_-]?secret|access[\s_-]?token|auth[\s_-]?token|bearer|cookie|passphrase|приватн[а-яё]*\s+ключ|private[\s_-]?key|логин|login|e[-]?mail|почта)`;
const CRED_LINE_RE = new RegExp(String.raw`^[ \t]*(${CRED_LABEL})[ \t]*[:=][ \t]*(.+?)[ \t]*$`, 'gim');
const LOGIN_LABEL_RE = /^(?:логин|login|e[-]?mail|почта)$/i;

function trimValue(raw) {
    let v = String(raw ?? '').trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")) || (v.startsWith('`') && v.endsWith('`')))
        v = v.slice(1, -1).trim();
    return v;
}

function looksLikePlaceholder(v) {
    const s = String(v || '').trim();
    if (!s) return true;
    if (/^(?:secret:[a-z0-9._-]+#[a-z0-9_-]+|\*{3,}|•{2,}|\.{3,}|_{2,}|-{2,})$/i.test(s)) return true;
    if (/^(?:нет|none|null|пусто|не указан[ао]?|your[-_ ]?password|password|пароль)$/i.test(s)) return true;
    return false;
}

function fieldFromLabel(label) {
    const l = String(label || '').toLowerCase().trim();
    if (/^парол|^password$|^passwd$|^pwd$/.test(l)) return 'password';
    if (/^логин|^login$|^e-?mail$|^почта$/.test(l)) return null; // логин — не секрет
    if (/^токен$|^token$|^access[\s_-]?token$|^auth[\s_-]?token$|^bearer$/.test(l)) return 'token';
    if (/^api|^апи/.test(l)) return 'api_key';
    if (/client[\s_-]?secret/.test(l)) return 'client_secret';
    if (/private[\s_-]?key|приватн/.test(l)) return 'private_key';
    if (/cookie/.test(l)) return 'cookie';
    if (/passphrase/.test(l)) return 'passphrase';
    return 'secret';
}

function inferService(text, recordsSoFar, email) {
    const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const line of lines) {
        if (new RegExp('^' + CRED_LABEL + '[ \\t]*[:=]', 'i').test(line))
            continue;
        if (/^(?:привет|здравствуй|добрый|пожалуйста|нужно|надо|помоги|подключи|войти|вход)\b/i.test(line))
            continue;
        if (/^https?:\/\//i.test(line))
            continue;
        if (line.length <= 80)
            return line.replace(/[.!?:;]+$/, '').trim();
    }
    const urlMatch = String(text || '').match(/https?:\/\/([a-z0-9.-]+)/i);
    if (urlMatch)
        return urlMatch[1].replace(/^www\./, '');
    if (email && /@/.test(email))
        return email.split('@')[1];
    if (recordsSoFar && recordsSoFar.length)
        return recordsSoFar[0].label;
    return 'Сервис';
}

function inferDomain(text) {
    const m = String(text || '').match(/https?:\/\/([a-z0-9.-]+)/i);
    return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

/**
 * Извлечь секреты из текста, сохранить в #system пользователя и вернуть безопасный текст.
 * Повторный вызов идемпотентен: ссылки `secret:...#...` не трогаются.
 */
export async function prepareMessage(uid, rawText) {
    const original = String(rawText ?? '');
    const u = String(uid || '');
    if (!u || !UID_RE.test(u))
        return { text: original, name: deriveSafeTaskName(original, []), title: deriveSafeTaskName(original, []), records: [] };
    const vault = await loadVault(u);
    const workingText = original;
    let login = '';
    const matches = [];
    // 1) Явные строки «Пароль: значение», «Токен: ...» и т.п.
    const re = new RegExp(CRED_LINE_RE.source, CRED_LINE_RE.flags);
    let m;
    while ((m = re.exec(workingText))) {
        const label = m[1];
        const val = trimValue(m[2]);
        if (!val || looksLikePlaceholder(val) || containsSecretRef(val))
            continue;
        if (LOGIN_LABEL_RE.test(label)) {
            login = val;
            continue;
        }
        const field = fieldFromLabel(label);
        if (!field)
            continue;
        // слишком короткое значение без цифр/символов — скорее слово-подсказка, не секрет
        if (val.length < 4)
            continue;
        // Заменяем только само значение, сохраняя подпись строки («Пароль: …»)
        const rel = m[0].lastIndexOf(val);
        const start = m.index + (rel >= 0 ? rel : 0);
        const end = start + val.length;
        matches.push({ start, end, label, value: val, field });
    }
    // 2) Известные форматы токенов без подписи (JWT, Bearer, ghp_, sk-, AWS, приватный ключ)
    const known = [
        { re: /(Bearer\s+)([A-Za-z0-9._~+/-]{16,}=*)/g, field: 'token' },
        { re: /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g, field: 'token' },
        { re: /\b(gh[pousr]_[A-Za-z0-9_]{20,})/g, field: 'token' },
        { re: /\b(sk-[A-Za-z0-9_-]{20,})/g, field: 'api_key' },
        { re: /\b(AKIA[0-9A-Z]{16})\b/g, field: 'api_key' },
        { re: /(-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)/g, field: 'private_key' },
    ];
    for (const { re: kr, field } of known) {
        let km;
        while ((km = kr.exec(workingText))) {
            const val = km[2] ?? km[1];
            if (!val || val.length < 8 || looksLikePlaceholder(val))
                continue;
            const start = km.index + (km[0].length - val.length);
            const end = start + val.length;
            if (matches.some(x => start < x.end && end > x.start))
                continue;
            matches.push({ start, end, label: field, value: val, field });
        }
    }
    if (!matches.length) {
        const name = deriveSafeTaskName(original, []);
        return { text: original, name, title: name, records: [] };
    }
    // Сортируем по позиции и группируем всё в одну запись сервиса
    matches.sort((a, b) => a.start - b.start);
    const serviceLabel = inferService(original, [], login);
    const domain = inferDomain(original);
    let id = uniqueId(vault, slugify(serviceLabel), serviceLabel, domain);
    let rec = vault.secrets[id];
    if (!rec) {
        rec = { id, label: serviceLabel, service: serviceLabel, login: login || '', domain, fields: {}, createdAt: Date.now(), updatedAt: Date.now() };
        vault.secrets[id] = rec;
    }
    if (login) rec.login = login;
    if (domain && !rec.domain) rec.domain = domain;
    if (!rec.label || rec.label === 'Сервис') rec.label = serviceLabel;
    let out = '';
    let last = 0;
    for (const item of matches) {
        out += workingText.slice(last, item.start);
        rec.fields[item.field] = item.value;
        out += 'secret:' + rec.id + '#' + item.field;
        last = item.end;
    }
    out += workingText.slice(last);
    rec.updatedAt = Date.now();
    await writeVault(u, vault);
    CACHE.set(u, vault);
    const name = deriveSafeTaskName(out, [publicSecret(rec)]);
    return { text: out, name, title: name, records: [publicSecret(rec)] };
}

/**
 * Безопасное имя/заголовок задачи: убираем строки логинов/паролей и ссылки secret:...
 * Оставляем смысл («Гарант»), а не учётные данные.
 */
export function deriveSafeTaskName(text, records = []) {
    const raw = String(text || '');
    const lines = raw.split(/\r?\n/);
    const kept = [];
    for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        if (new RegExp('^' + CRED_LABEL + '[ \\t]*[:=]', 'i').test(t))
            continue;
        const stripped = t
            .replace(/\bsecret:[a-z0-9._-]+#[a-z0-9_-]+\b/gi, '')
            .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
        const cleaned = stripped.replace(/^[-—–,:;]+|[-—–,:;]+$/g, '').trim();
        if (cleaned)
            kept.push(cleaned);
    }
    let name = kept.join(' ').replace(/[<>:"/\\|?*\n\r]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name && records?.length)
        name = String(records[0].service || records[0].label || 'Задача');
    if (!name)
        name = 'Задача';
    return name.slice(0, 80);
}

/** Замаскировать известные секреты пользователя и явные шаблоны секретов в строке. */
export function scrubTextSync(uid, text) {
    let s = String(text ?? '');
    if (!s)
        return s;
    const vault = cachedVault(uid);
    for (const rec of Object.values(vault.secrets || {})) {
        for (const [field, value] of Object.entries(rec?.fields || {})) {
            const val = String(value || '');
            if (val.length < 4)
                continue;
            if (s.includes(val))
                s = s.split(val).join('secret:' + rec.id + '#' + field);
        }
    }
    s = s
        .replace(/\b(Bearer)\s+(?!secret:)[A-Za-z0-9._~+/-]{12,}=*/gi, '$1 ***')
        .replace(/\b(password|passwd|pwd|token|api[\s_-]?key|secret|client[\s_-]?secret|access[\s_-]?token)\b(\s*[:=]\s*)(?!(?:secret:)?[a-z0-9._-]+#|\*\*\*|•)([^\s"'`,;]+)/gi, '$1$2***');
    return s;
}

export async function scrubText(uid, text) {
    if (uid && !CACHE.has(String(uid)))
        await loadVault(uid);
    return scrubTextSync(uid, text);
}

const SKIP_SCRUB_KEYS = new Set(['id', 'item', 'call', 'nonce', 'model', 'type', 'status', 'field', 'time', 'created', 'updated', 'durationMs']);

/** Синхронно очистить тело задачи/запись от известных секретов (мутирует строки на месте). */
export function scrubObjectSync(uid, value, depth = 0) {
    if (!uid || depth > 8 || value == null)
        return value;
    if (typeof value === 'string')
        return scrubTextSync(uid, value);
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++)
            value[i] = scrubObjectSync(uid, value[i], depth + 1);
        return value;
    }
    if (typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
            if (SKIP_SCRUB_KEYS.has(k)) continue;
            value[k] = scrubObjectSync(uid, v, depth + 1);
        }
        return value;
    }
    return value;
}

/** Рекурсивно очистить строки объекта от секретов (мутирует копию). */
export async function scrubValue(uid, value, depth = 0) {
    if (!uid || depth > 6 || value == null)
        return value;
    if (!CACHE.has(String(uid)))
        await loadVault(uid);
    const walk = (v, d) => {
        if (d > 6 || v == null)
            return v;
        if (typeof v === 'string')
            return scrubTextSync(uid, v);
        if (Array.isArray(v))
            return v.map(x => walk(x, d + 1));
        if (typeof v === 'object') {
            const out = {};
            for (const [k, val] of Object.entries(v))
                out[k] = walk(val, d + 1);
            return out;
        }
        return v;
    };
    return walk(value, depth);
}

/** Публичная подсказка агенту: где лежат сохранённые секреты (без значений). */
export async function describeSecrets(uid) {
    const list = await listSecrets(uid);
    if (!list.length)
        return '';
    return list.map(s => {
        const fields = (s.fields || []).map(f => `secret:${s.id}#${f.field} (${f.label})`).join(', ');
        const where = [s.domain ? 'сайт: ' + s.domain : '', s.login ? 'логин: ' + s.login : ''].filter(Boolean).join(', ');
        return `- ${s.label}${where ? ' (' + where + ')' : ''}: ${fields}`;
    }).join('\n');
}
