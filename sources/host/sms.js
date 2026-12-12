import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { findRootSystemFile, rootSystemPath } from './system-dir.js';

const BOOT_DIR = path.resolve('.');

function smsFileCandidates() {
    const cwd = path.resolve('.');
    const list = [findRootSystemFile(cwd, 'sms.json')];
    if (cwd !== BOOT_DIR) {
        const bootFile = findRootSystemFile(BOOT_DIR, 'sms.json');
        if (!list.includes(bootFile))
            list.push(bootFile);
    }
    return list;
}

export function getSmsConfigPath() {
    return rootSystemPath(process.cwd(), 'sms.json');
}

/**
 * Нормализация номера телефона в E.164 (`+79991234567`).
 * Поддерживает РФ 11-значные `8...` и `7...`, а также международный `+...` (7–15 цифр).
 */
export function normalizePhone(raw = '') {
    let s = String(raw || '').trim();
    if (!s)
        return '';
    s = s.replace(/[\s().-]+/g, '');
    if (s.startsWith('00'))
        s = '+' + s.slice(2);
    if (!s.startsWith('+')) {
        if (/^8\d{10}$/.test(s))
            s = '+7' + s.slice(1);
        else if (/^7\d{10}$/.test(s))
            s = '+' + s;
        else
            return '';
    }
    if (!/^\+[1-9]\d{6,14}$/.test(s))
        return '';
    return s;
}

export function isValidPhone(raw = '') {
    return Boolean(normalizePhone(raw));
}

/**
 * Детерминированный первичный uid для пользователя, впервые зарегистрированного по телефону.
 * Префикс `tel:` исключает коллизии с `SHA-256(email)`.
 */
export function uidOfPhone(phone) {
    const norm = normalizePhone(phone);
    if (!norm)
        throw new Error('Некорректный номер телефона (используйте международный формат, например +79991234567)');
    return crypto.createHash('sha256').update('tel:' + norm, 'utf8').digest('hex').slice(0, 16).toUpperCase();
}

export function maskSecret(val = '') {
    const s = String(val || '').trim();
    if (!s)
        return '';
    if (s.length <= 6)
        return '***';
    return s.slice(0, 3) + '***' + s.slice(-3);
}

export function isMaskedSecret(val = '') {
    return String(val || '').includes('***');
}

function defaultSmsConfig() {
    return {
        provider: 'none', // 'none' | 'smsru' | 'smsc' | 'webhook'
        mode: 'sms',      // 'sms' | 'flashcall'
        apiKey: '',
        login: '',
        password: '',
        sender: '',
        webhookUrl: '',
        webhookToken: '',
        supportContact: {
            label: '',
            email: '',
            phone: '',
            note: '',
        },
    };
}

export function readSmsConfig() {
    const base = defaultSmsConfig();
    for (const filePath of smsFileCandidates()) {
        try {
            if (!fs.existsSync(filePath))
                continue;
            const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
            if (!raw || typeof raw !== 'object')
                continue;
            const sc = raw.supportContact && typeof raw.supportContact === 'object' ? raw.supportContact : {};
            return {
                provider: ['none', 'smsru', 'smsc', 'webhook'].includes(String(raw.provider || '').toLowerCase())
                    ? String(raw.provider).toLowerCase()
                    : 'none',
                mode: String(raw.mode || '').toLowerCase() === 'flashcall' ? 'flashcall' : 'sms',
                apiKey: String(raw.apiKey || '').trim(),
                login: String(raw.login || '').trim(),
                password: String(raw.password || '').trim(),
                sender: String(raw.sender || '').trim(),
                webhookUrl: String(raw.webhookUrl || '').trim(),
                webhookToken: String(raw.webhookToken || '').trim(),
                supportContact: {
                    label: String(sc.label || '').trim(),
                    email: String(sc.email || '').trim(),
                    phone: String(sc.phone || '').trim(),
                    note: String(sc.note || '').trim(),
                },
            };
        }
        catch { /* ignore broken json */ }
    }
    return base;
}

export function writeSmsConfig(patch = {}) {
    const cur = readSmsConfig();
    const next = {
        provider: ['none', 'smsru', 'smsc', 'webhook'].includes(String(patch.provider ?? cur.provider).toLowerCase())
            ? String(patch.provider ?? cur.provider).toLowerCase()
            : 'none',
        mode: String(patch.mode ?? cur.mode).toLowerCase() === 'flashcall' ? 'flashcall' : 'sms',
        apiKey: patch.apiKey !== undefined && !isMaskedSecret(patch.apiKey) ? String(patch.apiKey || '').trim() : cur.apiKey,
        login: patch.login !== undefined ? String(patch.login || '').trim() : cur.login,
        password: patch.password !== undefined && !isMaskedSecret(patch.password) ? String(patch.password || '').trim() : cur.password,
        sender: patch.sender !== undefined ? String(patch.sender || '').trim() : cur.sender,
        webhookUrl: patch.webhookUrl !== undefined ? String(patch.webhookUrl || '').trim() : cur.webhookUrl,
        webhookToken: patch.webhookToken !== undefined && !isMaskedSecret(patch.webhookToken) ? String(patch.webhookToken || '').trim() : cur.webhookToken,
        supportContact: {
            label: patch.supportContact?.label !== undefined ? String(patch.supportContact.label || '').trim().slice(0, 120) : cur.supportContact.label,
            email: patch.supportContact?.email !== undefined ? String(patch.supportContact.email || '').trim().slice(0, 120) : cur.supportContact.email,
            phone: patch.supportContact?.phone !== undefined ? String(patch.supportContact.phone || '').trim().slice(0, 40) : cur.supportContact.phone,
            note: patch.supportContact?.note !== undefined ? String(patch.supportContact.note || '').trim().slice(0, 300) : cur.supportContact.note,
        },
    };
    const filePath = getSmsConfigPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf-8');
    return getMaskedSmsSettings(next);
}

export function hasLocalSmsGateway(cfg = readSmsConfig()) {
    if (!cfg || cfg.provider === 'none')
        return false;
    if (cfg.provider === 'smsru')
        return Boolean(cfg.apiKey);
    if (cfg.provider === 'smsc')
        return Boolean(cfg.login && cfg.password);
    if (cfg.provider === 'webhook')
        return Boolean(cfg.webhookUrl);
    return false;
}

export function getMaskedSmsSettings(cfg = readSmsConfig()) {
    return {
        provider: cfg.provider,
        mode: cfg.mode,
        apiKey: maskSecret(cfg.apiKey),
        hasApiKey: Boolean(cfg.apiKey),
        login: cfg.login,
        password: maskSecret(cfg.password),
        hasPassword: Boolean(cfg.password),
        sender: cfg.sender,
        webhookUrl: cfg.webhookUrl,
        webhookToken: maskSecret(cfg.webhookToken),
        hasWebhookToken: Boolean(cfg.webhookToken),
        connected: hasLocalSmsGateway(cfg),
        supportContact: { ...cfg.supportContact },
    };
}

/**
 * Публичный контакт администратора (возвращается на экран блокировки ТОЛЬКО если явно заполнен).
 */
export function getPublicSupportContact(cfg = readSmsConfig()) {
    const sc = cfg?.supportContact || {};
    const out = {
        label: String(sc.label || '').trim(),
        email: String(sc.email || '').trim(),
        phone: String(sc.phone || '').trim(),
        note: String(sc.note || '').trim(),
    };
    if (!out.label && !out.email && !out.phone && !out.note)
        return null;
    return out;
}

/**
 * Отправить SMS или Flash-Call через локально настроенный провайдер.
 * При `mode: 'flashcall'` у SMS.ru/SMSC.ru оператор сам звонит и может вернуть `overrideCode`
 * (последние 4–6 цифр номера звонящего).
 */
export async function sendViaSmsProvider({
    phone,
    code = '',
    message = '',
    mode,
    ip = '',
    config = null,
    fetchImpl = globalThis.fetch,
} = {}) {
    const cfg = config || readSmsConfig();
    if (!hasLocalSmsGateway(cfg))
        throw new Error('Локальный SMS-шлюз не настроен');
    const norm = normalizePhone(phone);
    if (!norm)
        throw new Error('Некорректный номер телефона');
    const digits = norm.replace(/^\+/, '');
    const effMode = mode === 'flashcall' ? 'flashcall' : (mode === 'sms' ? 'sms' : cfg.mode);
    const text = String(message || (code ? `Код подтверждения ODANT-WORK: ${code}` : '')).trim();
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(15_000)
        : undefined;

    if (cfg.provider === 'smsru') {
        if (effMode === 'flashcall' && !message) {
            const qs = new URLSearchParams({
                phone: digits,
                api_id: cfg.apiKey,
                ip: ip || '127.0.0.1',
                json: '1',
            });
            const res = await fetchImpl(`https://sms.ru/code/call?${qs.toString()}`, { signal });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data?.status !== 'OK')
                throw new Error(data?.status_text || `SMS.ru flash-call ошибка (HTTP ${res.status})`);
            return {
                ok: true,
                provider: 'smsru',
                mode: 'flashcall',
                overrideCode: data?.code ? String(data.code).trim() : '',
            };
        }
        const form = new URLSearchParams({
            api_id: cfg.apiKey,
            to: digits,
            msg: text,
            json: '1',
            ...(cfg.sender ? { from: cfg.sender } : {}),
        });
        const res = await fetchImpl('https://sms.ru/sms/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: form.toString(),
            signal,
        });
        const data = await res.json().catch(() => ({}));
        const entry = data?.sms?.[digits];
        if (!res.ok || data?.status !== 'OK' || (entry && entry.status !== 'OK'))
            throw new Error(entry?.status_text || data?.status_text || `SMS.ru ошибка (HTTP ${res.status})`);
        return { ok: true, provider: 'smsru', mode: 'sms' };
    }

    if (cfg.provider === 'smsc') {
        const form = new URLSearchParams({
            login: cfg.login,
            psw: cfg.password,
            phones: norm,
            fmt: '3',
            charset: 'utf-8',
            ...(effMode === 'flashcall' && !message
                ? { mes: 'code', call: '1' }
                : { mes: text, ...(cfg.sender ? { sender: cfg.sender } : {}) }),
        });
        const res = await fetchImpl('https://smsc.ru/sys/send.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body: form.toString(),
            signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.error)
            throw new Error(data?.error || `SMSC.ru ошибка (HTTP ${res.status})`);
        return {
            ok: true,
            provider: 'smsc',
            mode: effMode,
            ...(effMode === 'flashcall' && data?.code ? { overrideCode: String(data.code).trim() } : {}),
        };
    }

    if (cfg.provider === 'webhook') {
        const res = await fetchImpl(cfg.webhookUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(cfg.webhookToken ? { Authorization: `Bearer ${cfg.webhookToken}` } : {}),
            },
            body: JSON.stringify({
                phone: norm,
                code: String(code || ''),
                message: text,
                mode: effMode,
                ...(cfg.sender ? { sender: cfg.sender } : {}),
            }),
            signal,
        });
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(errTxt || `SMS Webhook ошибка (HTTP ${res.status})`);
        }
        const data = await res.json().catch(() => ({}));
        return {
            ok: true,
            provider: 'webhook',
            mode: effMode,
            ...(data?.code ? { overrideCode: String(data.code).trim() } : {}),
        };
    }

    throw new Error(`Неизвестный SMS-провайдер: ${cfg.provider}`);
}

/**
 * Попытаться отправить код подтверждения в уже привязанный Telegram/MAX чат пользователя.
 */
export async function sendPhoneCodeViaMessenger({ uid, code, message = '' } = {}) {
    if (!uid || !code || !globalThis.WORK)
        return { ok: false };
    try {
        const { readUserBinding, resolveBotForPoint, getAdapter } = await import('../modules/notify/index.js');
        const usersRoot = await globalThis.WORK.$users;
        const userNode = usersRoot ? await usersRoot.get_item('//' + uid).catch(() => null) : null;
        if (!userNode)
            return { ok: false };
        const binding = readUserBinding(userNode);
        const text = message || `Код подтверждения входа ODANT-WORK: ${code}\nДействует 10 минут.`;
        for (const ch of ['telegram', 'max']) {
            const chat = binding?.chats?.[ch];
            if (!chat?.chatId)
                continue;
            const bot = await resolveBotForPoint(globalThis.WORK, ch, chat.botId || '').catch(() => null);
            if (!bot?.token)
                continue;
            const adapter = getAdapter(ch);
            await adapter.sendMessage(bot.token, { chatId: chat.chatId, text, apiUrl: bot.apiUrl });
            return { ok: true, channel: ch };
        }
    }
    catch { /* fallback to SMS/hub */ }
    return { ok: false };
}
