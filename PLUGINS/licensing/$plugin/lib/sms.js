/**
 * Отправка 6-значных кодов входа/регистрации по телефону (SMS / Flash-Call) через настроенный провайдер хаба.
 * Поддерживает: SMS.ru, SMSC.ru, МТС Exolve, универсальный HTTP Webhook.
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
    return /^\+[1-9]\d{6,14}$/.test(s) ? s : '';
}

export function isSmsConfigured(cfg = {}) {
    const p = String(cfg?.provider || 'none').toLowerCase();
    if (p === 'smsru')
        return Boolean(cfg.apiKey);
    if (p === 'smsc')
        return Boolean(cfg.login && cfg.password);
    if (p === 'webhook')
        return Boolean(cfg.webhookUrl);
    if (p === 'exolve')
        return Boolean(cfg.apiKey && cfg.sender);
    return false;
}

export async function sendHubOtpSms({
    phone,
    code = '',
    mode,
    ip = '',
    config = {},
    fetchImpl = globalThis.fetch,
} = {}) {
    if (!isSmsConfigured(config))
        throw new Error('SMS-шлюз не настроен на сервере поддержки');
    const norm = normalizePhone(phone);
    if (!norm)
        throw new Error('Некорректный номер телефона');
    const digits = norm.replace(/^\+/, '');
    const provider = String(config.provider || '').toLowerCase();
    const effMode = mode === 'flashcall' ? 'flashcall' : (mode === 'sms' ? 'sms' : (config.mode === 'flashcall' ? 'flashcall' : 'sms'));
    const cleanCode = String(code || '').trim();
    const message = `Код входа ODANT-WORK: ${cleanCode}`;
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(15_000)
        : undefined;

    if (provider === 'smsru') {
        if (effMode === 'flashcall') {
            const qs = new URLSearchParams({
                phone: digits,
                api_id: config.apiKey,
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
                ...(data?.code ? { code: String(data.code).trim() } : {}),
            };
        }
        const form = new URLSearchParams({
            api_id: config.apiKey,
            to: digits,
            msg: message,
            json: '1',
            ...(config.sender ? { from: config.sender } : {}),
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

    if (provider === 'smsc') {
        const form = new URLSearchParams({
            login: config.login,
            psw: config.password,
            phones: norm,
            fmt: '3',
            charset: 'utf-8',
            ...(effMode === 'flashcall'
                ? { mes: 'code', call: '1' }
                : { mes: message, ...(config.sender ? { sender: config.sender } : {}) }),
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
            ...(effMode === 'flashcall' && data?.code ? { code: String(data.code).trim() } : {}),
        };
    }

    if (provider === 'webhook') {
        const res = await fetchImpl(config.webhookUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(config.webhookToken ? { Authorization: `Bearer ${config.webhookToken}` } : {}),
            },
            body: JSON.stringify({
                phone: norm,
                code: cleanCode,
                message,
                mode: effMode,
                ...(config.sender ? { sender: config.sender } : {}),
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
            ...(data?.code ? { code: String(data.code).trim() } : {}),
        };
    }

    if (provider === 'exolve') {
        // МТС Exolve: SendSMS, Bearer API-ключ приложения; отправитель — номер или альфа-имя.
        if (effMode === 'flashcall')
            throw new Error('МТС Exolve поддерживает только SMS-режим');
        const res = await fetchImpl('https://api.exolve.ru/messaging/v1/SendSMS', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${config.apiKey}`,
            },
            body: JSON.stringify({
                number: String(config.sender || '').trim(),
                destination: digits,
                text: message,
            }),
            signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.message_id)
            throw new Error(data?.message || data?.error || `МТС Exolve ошибка (HTTP ${res.status})`);
        return { ok: true, provider: 'exolve', mode: 'sms', messageId: String(data.message_id) };
    }

    throw new Error(`Неизвестный SMS-провайдер: ${provider}`);
}
