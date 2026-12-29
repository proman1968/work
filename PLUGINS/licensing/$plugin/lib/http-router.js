/**
 * HTTP-роутер корневого плагина «Лицензирование и поддержка WORK» сервера поддержки.
 *
 * Обслуживает:
 *  - каталог, оферту, расчёт стоимости (`/api/catalog`, `/api/oferta`, `/api/quote`);
 *  - авторизацию по одноразовому коду Email, сессии и единый Личный кабинет (`/api/auth/*`, `/api/cabinet/*`);
 *  - лицензии и синхронизацию (`/api/license/*`), заказы, ЮKassa, счета и песочницу (`/api/orders/*`, `/api/payments/yookassa/webhook`, `/pay/sandbox/:id`);
 *  - партнёров и франшизу (`/api/partners/*`), поддержку, тикеты, ботов MAX/Telegram/VK и удалённый релей (`/api/support/*`, `/api/tickets/*`, `/api/bots/*`, `/api/remote-relay/*`).
 *
 * Админка и `/api/admin/*` удалены — управление ведётся штатными формами сервера поддержки.
 * `/api/network/*` обслуживает плагин nodes_registry (без дубля в licensing).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fingerprint } from '../../../../sources/modules/nodes/identity.js';
import { computeHardwareHwid } from '../../../../sources/modules/license/index.js';
import {
    PAK_PRODUCT,
    BASE_LICENSE_PRODUCT,
    ADDITIONAL_PRODUCTS,
    WORK_PACKS,
    PRICING,
    SOLO_MODE,
    HUB_SUBSCRIPTIONS,
    MODEL_API_TARIFFS,
    SLA_TIERS,
    SEAT_VOLUME_DISCOUNTS,
    calculateOrderQuote,
    calculatePackPrice,
    FRANCHISE_PROGRAM,
    REGIONS_CATALOG,
    PARTNER_TRAINING_TRACKS,
    calculateFranchiseFee,
    calculatePartnerDiscount,
    calculatePartnerEconomics,
    calculateRegionPartnerQuota,
    PUBLIC_OFERTA,
} from './catalog.js';
import { LicenseStore } from './store.js';
import { resolveSupportPublicOrigin } from './crypto.js';
import { normalizePhone, sendHubOtpSms } from './sms.js';
import { YooKassaService } from './yookassa.js';
import { SupportBotsHub } from './bots.js';
import { RemoteSupportRelay } from './remote-relay.js';
import { renderSandboxPaymentPage } from './landing.js';

function sendJson(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Work-Owner-Token',
    });
    res.end(JSON.stringify(data, null, 2));
}

function sendHtml(res, status, html) {
    res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
    });
    res.end(html);
}

function sendRedirect(res, location) {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-cache' });
    res.end();
}

/** Допустимое окно метки времени запроса подписи узла (защита от повтора), 5 минут. */
const NODE_SIGNATURE_TS_WINDOW_MS = 5 * 60_000;

/** Проверить подпись Ed25519 строки публичным ключом узла (base64 DER SPKI). */
function verifyNodeSignature(data, signatureB64, publicKeyB64) {
    try {
        const key = crypto.createPublicKey({
            key: Buffer.from(String(publicKeyB64 || ''), 'base64'),
            format: 'der',
            type: 'spki',
        });
        return crypto.verify(null, Buffer.from(String(data || '')), key, Buffer.from(String(signatureB64 || ''), 'base64'));
    }
    catch {
        return false;
    }
}

async function readJsonBody(req, maxBytes = 16 * 1024 * 1024) {
    const chunks = [];
    let size = 0;
    for await (const ch of req) {
        size += ch.length;
        if (size > maxBytes)
            throw new Error('Request body too large');
        chunks.push(ch);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    return raw ? JSON.parse(raw) : {};
}

/** Извлечь токен/ключ сессии из заголовка Authorization, cookie, query или тела запроса. */
function extractBearerToken(req, body = null, url = null) {
    const auth = String(req.headers.authorization || '').trim();
    const authHeader = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    const xAdmin = String(req.headers['x-admin-token'] || req.headers['x-admin-key'] || '').trim();
    let cookieTok = '';
    const cookieHdr = String(req.headers.cookie || '');
    if (cookieHdr) {
        const m = cookieHdr.match(/(?:^|;\s*)odant_work_session=([^;]+)/);
        if (m?.[1]) {
            try { cookieTok = decodeURIComponent(m[1].trim()); } catch { cookieTok = m[1].trim(); }
        }
    }
    return authHeader || xAdmin || (body && (body.adminToken || body.sessionKey)) || cookieTok || '';
}

/** Загрузить SMTP-настройки: store (mail.json/settings) → env → mail.json в dataDir. Без встроенных секретов. */
function loadSmtpConfig(store = null, dataDir = '') {
    if (store && typeof store.getSmtpConfig === 'function') {
        const sc = store.getSmtpConfig();
        if (sc?.host && sc?.user && sc?.pass)
            return sc;
    }
    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
        return {
            host: process.env.SMTP_HOST,
            port: Number(process.env.SMTP_PORT || 465),
            secure: Number(process.env.SMTP_PORT || 465) === 465,
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
            fromEmail: process.env.SMTP_FROM || process.env.SMTP_USER,
            senderName: process.env.SMTP_SENDER_NAME || 'ODANT-WORK',
        };
    }
    const candidates = [];
    if (dataDir)
        candidates.push(path.join(dataDir, 'mail.json'));
    candidates.push(path.resolve(process.cwd(), '#system/mail.json'));
    for (const p of candidates) {
        try {
            if (!fs.existsSync(p))
                continue;
            const j = JSON.parse(fs.readFileSync(p, 'utf8'));
            if (j?.host && j?.auth?.user && j?.auth?.pass) {
                return {
                    host: j.host,
                    port: Number(j.port || 465),
                    secure: j.secure !== undefined ? Boolean(j.secure) : Number(j.port || 465) === 465,
                    user: j.auth.user,
                    pass: j.auth.pass,
                    fromEmail: j.fromEmail || j.auth.user,
                    senderName: j.senderName || 'ODANT-WORK',
                };
            }
        }
        catch { /* ignore */ }
    }
    return null;
}

function escapeHtml(value = '') {
    return String(value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}

async function deliverSmtpEmail({ to, subject, textBody, htmlBody, store = null, dataDir = '' }) {
    const cfg = loadSmtpConfig(store, dataDir);
    if (!cfg?.host || !cfg?.user || !cfg?.pass) {
        const err = new Error('SMTP не настроен: укажите почтовый сервер в настройках плагина или mail.json');
        err.statusCode = 503;
        throw err;
    }
    const senderName = cfg.senderName || 'ODANT-WORK';
    const fromAddr = cfg.fromEmail || cfg.user;
    const nm = await import('nodemailer');
    const nodemailer = nm.default || nm;
    const transporter = nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure !== undefined ? Boolean(cfg.secure) : cfg.port === 465,
        auth: { user: cfg.user, pass: cfg.pass },
    });
    const info = await transporter.sendMail({
        from: `"${senderName}" <${fromAddr}>`,
        to,
        subject,
        text: textBody,
        html: htmlBody,
    });
    return { ok: true, messageId: info?.messageId };
}

async function sendOtpEmail({ to, code, store = null, dataDir = '', isTest = false, client = null, purpose = 'login' }) {
    const cfg = loadSmtpConfig(store, dataDir);
    const senderName = cfg?.senderName || 'ODANT-WORK';
    const fromAddr = cfg?.fromEmail || cfg?.user || 'noreply@odant.org';
    const clientName = String(client?.serverName || client?.customerName || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
    const isBinding = purpose === 'binding';
    const subject = isTest
        ? `Тестовое письмо SMTP · ${senderName}`
        : (isBinding
            ? `Код привязки сервера WORK · ${senderName}`
            : (clientName ? `Код входа · ${clientName}` : `Код подтверждения ${senderName}`));
    const textBody = isTest
        ? `Почтовый сервер SMTP (${cfg?.host}:${cfg?.port}) успешно настроен и отправляет письма от ${senderName} <${fromAddr}>.`
        : `Ваш одноразовый код${isBinding ? ' привязки сервера' : ''}: ${code}\n\nДействует 10 минут.${clientName ? `\n\nСервер: ${clientName}` : ''}`;
    const htmlBody = isTest
        ? `<h2>Проверка SMTP прошла успешно</h2><p>Почтовый сервер <b>${escapeHtml(cfg?.host || '')}:${escapeHtml(cfg?.port || '')}</b> подключён и доставляет письма от <b>${escapeHtml(senderName)} &lt;${escapeHtml(fromAddr)}&gt;</b>.</p>`
        : `<h2>${isBinding ? 'Код привязки сервера' : 'Код подтверждения'}</h2><p>${isBinding ? 'Ваш код для привязки сервера WORK к личному кабинету:' : 'Ваш код для входа в систему WORK:'}</p><h1 style="font-size:48px;letter-spacing:10px;font-weight:bold;text-align:center">${escapeHtml(code)}</h1><p>Код действителен <strong>10 минут</strong>. Ни с кем не делитесь.</p>${clientName ? `<p>Сервер: <b>${escapeHtml(clientName)}</b></p>` : ''}<p>Если это не вы — просто проигнорируйте письмо.</p><p>С уважением,<br>${escapeHtml(senderName)}</p>`;
    return deliverSmtpEmail({ to, subject, textBody, htmlBody, store, dataDir });
}

async function sendHubSystemEmail({ to, subject, text, title = '', paragraphs = [], actionUrl = '', actionLabel = '', store = null, dataDir = '', client = null }) {
    const cfg = loadSmtpConfig(store, dataDir);
    const senderName = cfg?.senderName || 'ODANT-WORK';
    const clientName = String(client?.serverName || client?.customerName || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
    const safeSubject = String(subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 180) || `Уведомление ${senderName}`;
    const safeTitle = String(title || safeSubject).trim().slice(0, 180);
    const safeParagraphs = (Array.isArray(paragraphs) ? paragraphs : []).map(p => String(p || '').trim()).filter(Boolean).slice(0, 12);
    const cleanUrl = /^https?:\/\/[^\s"'<>]+$/i.test(String(actionUrl || '').trim()) ? String(actionUrl).trim().slice(0, 1000) : '';
    const safeBtnLabel = String(actionLabel || 'Открыть в WORK').trim().slice(0, 80);
    const textBody = String(text || '').trim().slice(0, 8000)
        || [safeTitle, ...safeParagraphs, cleanUrl ? `${safeBtnLabel}: ${cleanUrl}` : ''].filter(Boolean).join('\n\n');
    const htmlBody = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e5e7eb;border-radius:10px"><h2 style="margin:0 0 12px;color:#0f172a">${escapeHtml(safeTitle)}</h2>${safeParagraphs.map(p => `<p style="margin:0 0 10px;color:#1e293b;line-height:1.5">${escapeHtml(p)}</p>`).join('')}${cleanUrl ? `<p style="margin:18px 0"><a href="${escapeHtml(cleanUrl)}" style="display:inline-block;padding:11px 18px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">${escapeHtml(safeBtnLabel)}</a></p><p style="font-size:12px;color:#64748b;word-break:break-all">Прямая ссылка: ${escapeHtml(cleanUrl)}</p>` : ''}${clientName ? `<p style="margin:14px 0 0;font-size:12px;color:#64748b">Сервер: <b>${escapeHtml(clientName)}</b></p>` : ''}<p style="margin:10px 0 0;font-size:12px;color:#64748b">С уважением,<br>${escapeHtml(senderName)}</p></div>`;
    return deliverSmtpEmail({ to, subject: safeSubject, textBody, htmlBody, store, dataDir });
}

/**
 * Создать экземпляр серверного движка `licensing` + `support` сервера поддержки.
 */
export function createWorkSupportHub({
    dataDir,
    dbPath = '',
    publicOrigin = resolveSupportPublicOrigin(),
    supportOrigin = '',
    autoRecover = undefined,
    onWalletTopupPaid = null,
    sendEmail = null,
    sendSystemEmail = null,
    skipSmsSend = false,
    yookassa = {},
    moduleLicenseProvider = null,
    serverSyncProvider = null,
} = {}) {
    const resolvedPublicOrigin = resolveSupportPublicOrigin(publicOrigin);
    const resolvedSupportOrigin = resolveSupportPublicOrigin(supportOrigin) || resolvedPublicOrigin;
    publicOrigin = resolvedPublicOrigin;
    supportOrigin = resolvedSupportOrigin;
    if (!dataDir)
        throw new Error('Не указана директория хранения work-support (dataDir)');
    fs.mkdirSync(dataDir, { recursive: true });

    const store = new LicenseStore({
        dataDir,
        dbPath,
        publicOrigin,
        autoRecover,
        moduleLicenseProvider,
        serverSyncProvider,
    });
    const initSettings = typeof store._ensureSettingsObject === 'function' ? store._ensureSettingsObject() : {};
    const ykSettings = initSettings?.yookassa || store.state?.settings?.yookassa || {};
    const yk = new YooKassaService({
        store,
        shopId: yookassa.shopId || ykSettings.shopId || process.env.YOOKASSA_SHOP_ID || '',
        secretKey: yookassa.secretKey || ykSettings.secretKey || process.env.YOOKASSA_SECRET_KEY || '',
        publicOrigin,
        onOrderPaid: async (paidResult) => {
            const ord = paidResult?.order || paidResult;
            if (paidResult?.license)
                await bots?.notifyAdmins('license_issued', { license: paidResult.license, source: 'Автоактивация ЮKassa' }).catch(() => {});
            else if (paidResult?.reservation)
                await bots?.notifyAdmins('franchise_activated', { reservation: paidResult.reservation, partner: paidResult.partner || null, source: 'Автоактивация ЮKassa' }).catch(() => {});
            await bots?.notifyAdmins('payment_received', { order: ord, source: 'ЮKassa' }).catch(() => {});
        },
    });
    const bots = new SupportBotsHub({
        store,
        yookassa: yk,
        maxBotSecret: initSettings?.bots?.maxToken || process.env.MAX_BOT_SECRET || '',
        telegramBotSecret: initSettings?.bots?.telegramToken || process.env.TELEGRAM_BOT_SECRET || '',
        publicOrigin,
    });
    const remoteRelay = new RemoteSupportRelay();

    const pendingOtpCodes = new Map();
    const clientLoginCodeLimits = new Map();
    const isSecureRequest = (req, hostHeader) => Boolean(
        req.socket?.encrypted
        || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
        || (hostHeader && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(hostHeader))
    );
    const sessionCookie = (token, req, hostHeader, maxAgeSec = 31536000) => [
        `odant_work_session=${encodeURIComponent(String(token || ''))}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${maxAgeSec}`,
        ...(isSecureRequest(req, hostHeader) ? ['Secure'] : []),
    ].join('; ');
    function consumeClientLoginCodeLimit(key, max, windowMs = 3600_000) {
        const now = Date.now();
        const list = (clientLoginCodeLimits.get(key) || []).filter(t => now - t < windowMs);
        if (list.length >= max) {
            clientLoginCodeLimits.set(key, list);
            return false;
        }
        list.push(now);
        clientLoginCodeLimits.set(key, list);
        return true;
    }

    /** Проверить, является ли оплаченный заказ пополнением `work-wallet`, и зачислить в биллинг/маркетплейс. */
    async function notifyWalletTopupIfNeeded(order) {
        if (!order || order.kind !== 'wallet_topup' || order.walletCredited)
            return null;
        if (typeof onWalletTopupPaid === 'function') {
            const res = await onWalletTopupPaid({
                accountId: order.accountId,
                amount: Number(order.totalAmount ?? order.amount ?? 0),
                orderId: order.orderId,
                topupId: order.topupId || '',
            });
            order.walletCredited = true;
            order.walletCreditedAt = new Date().toISOString();
            store.save?.();
            return res;
        }
        return null;
    }

    async function createWalletTopupCheckout({ accountId, amount, paymentMethod = 'yookassa', email = '', topupId = '' }) {
        const sum = Math.round(Number(amount));
        if (!accountId)
            throw new Error('Не указан accountId для пополнения work-wallet');
        if (!Number.isFinite(sum) || sum < 100)
            throw new Error('Минимальная сумма пополнения work-wallet — 100 ₽');
        const orderId = `WT-${Date.now().toString(36).toUpperCase()}`;
        const order = {
            orderId,
            kind: 'wallet_topup',
            topupId: String(topupId || ''),
            accountId: String(accountId),
            email: String(email || ''),
            customer: { email: String(email || 'billing@odant.org') },
            items: [{ title: `Пополнение кошелька work-wallet (${accountId})`, quantity: 1, unitPriceRub: sum }],
            amountRub: sum,
            totalAmount: sum,
            amount: sum,
            paymentMethod: paymentMethod === 'invoice' ? 'invoice' : 'yookassa',
            status: paymentMethod === 'invoice' ? 'awaiting_invoice' : 'pending_payment',
            createdAt: new Date().toISOString(),
            walletCredited: false,
        };
        store.state.orders ||= {};
        store.state.orders[orderId] = order;
        let payment = null;
        if (order.paymentMethod === 'yookassa') {
            payment = await yk.createPaymentForOrder(order);
            order.paymentId = payment.paymentId || payment.id || '';
            order.confirmationUrl = payment.confirmationUrl || '';
        }
        store.save?.();
        return { ok: true, order, payment };
    }

    async function completeOrderPayment(orderId, meta = {}) {
        const existing = store.state?.orders?.[orderId];
        if (!existing)
            throw new Error(`Заказ не найден: ${orderId}`);
        if (existing.kind === 'wallet_topup') {
            existing.status = 'paid';
            existing.paidAt = new Date().toISOString();
            store.save?.();
            const walletRes = await notifyWalletTopupIfNeeded(existing);
            return { ok: true, order: existing, wallet: walletRes };
        }
        const completed = existing.paymentMethod === 'invoice' && typeof store.confirmInvoicePayment === 'function'
            ? store.confirmInvoicePayment(orderId, meta)
            : store.completePaidOrder(orderId, meta);
        return { ok: true, ...completed };
    }

    /**
     * Сопоставить штатную сессию WORK (`ctx.session.uid`) с клиентским профилем в хранилище лицензий:
     * uid → профиль /USERS/<uid> → email/аккаунт → запись store (создаётся при первом входе).
     */
    async function resolveWorkCustomer(ctx = {}) {
        if (ctx?.session?.principal?.kind === 'node')
            return null;
        const uid = String(ctx?.session?.uid || '').trim();
        if (!uid)
            return null;
        const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
        let email = '';
        let hubAccountId = '';
        const profile = { name: '', companyName: '', inn: '', phone: '' };
        try {
            const found = await globalThis.WORK?.get_item?.(`/${usersRel}/${uid}`);
            const userItem = Array.isArray(found) ? found.at(-1) : found;
            const u = userItem?.DATA || {};
            email = String(u.email || '').trim().toLowerCase();
            hubAccountId = String(u.hubAccountId || '').trim();
            profile.name = [u.name, u.surname].filter(Boolean).join(' ').trim();
            profile.companyName = String(u.organization || u.companyName || '').trim();
            profile.inn = String(u.inn || '').trim();
            profile.phone = String(u.phone || '').trim();
        }
        catch { /* профиль не прочитан */ }
        if (!email && ctx?.session?.email)
            email = String(ctx.session.email).trim().toLowerCase();
        if (!hubAccountId && email)
            hubAccountId = 'USR-' + crypto.createHash('sha256').update(email).digest('hex').slice(0, 10).toUpperCase();
        const users = Object.values(store.state.users || {});
        let user = email ? (store.state.users?.[email] || null) : null;
        if (!user && hubAccountId)
            user = users.find(u => String(u.userId || '') === hubAccountId) || null;
        if (!user && email)
            user = users.find(u => String(u.email || '').toLowerCase() === email) || null;
        if (!user && typeof store.ensureClientAccount === 'function') {
            user = store.ensureClientAccount({
                email: email || '',
                hubAccountId,
                name: profile.name,
                companyName: profile.companyName,
                inn: profile.inn,
                phone: profile.phone,
                hubUrl: publicOrigin || '',
            });
        }
        return user || null;
    }

    /** Ключ для поиска клиента в store: sessionKey (legacy-токен), email или userId (WORK-сессия). */
    function customerLookupKey(user) {
        return String(user?.sessionKey || user?.email || user?.userId || '').trim();
    }

    /** Привести запись клиента store к формату ответа API (с серверами, заказами, офертой). */
    function formatCustomer(user) {
        if (!user)
            return null;
        return store.findUserBySessionKey(customerLookupKey(user)) || user;
    }

    /** Найти клиента по штатной сессии WORK (приоритет), иначе по токену запроса (legacy/external). */
    async function findCustomer(req, body = null, url = null, ctx = {}) {
        const workUser = await resolveWorkCustomer(ctx);
        if (workUser)
            return workUser;
        const tok = extractBearerToken(req, body, url);
        return tok ? store._findUser(tok) : null;
    }

    /** Заказы, оплата и франшизы доступны только вошедшему пользователю с подписанной офертой (сессия WORK или токен). */
    async function ensureCustomerOferta(req, body, url, ctx = {}) {
        const raw = await findCustomer(req, body, url, ctx);
        const user = formatCustomer(raw);
        if (!user) {
            const err = new Error('Требуется вход в Личный кабинет');
            err.statusCode = 401;
            err.code = 'AUTH_REQUIRED';
            throw err;
        }
        if (!user.ofertaAccepted) {
            const err = new Error('Для заказов и оплаты необходимо принять условия публичной оферты ODANT-WORK (ПЭП)');
            err.statusCode = 403;
            err.code = 'OFERTA_REQUIRED';
            throw err;
        }
        return user;
    }

    /** Проверить, что заказ принадлежит вошедшему пользователю (или он администратор). */
    function assertOrderOwner(user, order) {
        if (!order)
            throw new Error('Заказ не найден');
        if (user?.isAdmin)
            return order;
        const owner = String(order.ownerAccountId || order.accountId || '').trim();
        const email = String(order.customer?.email || order.email || '').trim().toLowerCase();
        const uid = String(user?.userId || '').trim();
        const uemail = String(user?.email || '').trim().toLowerCase();
        if ((uid && owner && owner === uid) || (uemail && email && email === uemail))
            return order;
        const err = new Error('Нет доступа к заказу другого аккаунта');
        err.statusCode = 403;
        throw err;
    }

    /** Главный HTTP-роутер плагина licensing. */
    async function handleHttpRequest(req, res, ctx = {}) {
        const method = String(req.method || 'GET').toUpperCase();
        if (method === 'OPTIONS') {
            res.writeHead(204, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Work-Owner-Token',
            });
            res.end();
            return true;
        }
        const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
        const proto = String(req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
        const reqOrigin = `${proto}://${hostHeader}`;
        const url = new URL(req.url || '/', reqOrigin);
        const rawPath = decodeURIComponent(url.pathname);
        const pathname = rawPath.replace(/\/+$/, '') || '/';

        try {
            // 0. Корень на домене API ведёт в единый интерфейс WORK (относительно текущего origin)
            if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html' || pathname === '/landing'))
                return sendRedirect(res, `${publicOrigin || reqOrigin}/`);

            // 1. Каталог, оферта и расчёт стоимости
            if (method === 'GET' && pathname === '/api/catalog') {
                const regions = typeof store.listRegionsWithQuotas === 'function' ? store.listRegionsWithQuotas() : REGIONS_CATALOG;
                const currentOrigin = store.getEffectiveHubUrl();
                return sendJson(res, 200, {
                    ok: true,
                    serverVersion: '1.0.0',
                    publicOrigin: currentOrigin,
                    supportOrigin: supportOrigin || currentOrigin,
                    pak: PAK_PRODUCT,
                    product: PAK_PRODUCT,
                    baseLicense: BASE_LICENSE_PRODUCT,
                    baseLicenseProduct: BASE_LICENSE_PRODUCT,
                    additionalProducts: ADDITIONAL_PRODUCTS,
                    pricing: PRICING,
                    soloMode: SOLO_MODE,
                    packs: WORK_PACKS.map(p => ({ ...p, priceFromRub: calculatePackPrice(p.id, { withHardware: true }).totalRub, licenseOnlyPriceRub: calculatePackPrice(p.id, { withHardware: false }).totalRub })),
                    hubSubscriptions: HUB_SUBSCRIPTIONS,
                    modelApiTariffs: MODEL_API_TARIFFS,
                    slaTiers: Object.values(SLA_TIERS),
                    tiers: Object.values(SLA_TIERS),
                    seatVolumeDiscounts: SEAT_VOLUME_DISCOUNTS,
                    volumeDiscounts: SEAT_VOLUME_DISCOUNTS,
                    franchiseProgram: FRANCHISE_PROGRAM,
                    regions,
                    trainingTracks: PARTNER_TRAINING_TRACKS,
                    oferta: PUBLIC_OFERTA,
                    authorityPublicKey: store.authorityKeys?.publicKey || '',
                });
            }
            if (method === 'GET' && pathname === '/api/oferta')
                return sendJson(res, 200, { ok: true, oferta: PUBLIC_OFERTA });
            if (method === 'POST' && pathname === '/api/quote') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, { ok: true, quote: calculateOrderQuote(body) });
            }

            // 3. Авторизация по одноразовому коду Email и сессии
            if (method === 'POST' && pathname === '/api/auth/send-code') {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
                    return sendJson(res, 400, { error: 'Укажите корректный email адрес' });
                if (!consumeClientLoginCodeLimit(`otp:${cleanEmail}`, 5))
                    return sendJson(res, 429, { error: 'Слишком много запросов кода для этого адреса. Повторите позже.' });
                const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
                pendingOtpCodes.set(cleanEmail, { code, expiresAt: Date.now() + 10 * 60_000, attempts: 0 });
                try {
                    if (typeof sendEmail === 'function')
                        await sendEmail({ to: cleanEmail, code, client: null });
                    else
                        await sendOtpEmail({ to: cleanEmail, code, store, dataDir });
                }
                catch (err) {
                    return sendJson(res, err?.statusCode || 400, { error: `Не удалось отправить письмо: ${err?.message || err}` });
                }
                return sendJson(res, 200, {
                    ok: true,
                    email: cleanEmail,
                    message: `На адрес ${cleanEmail} отправлено письмо с 6-значным кодом подтверждения.`,
                });
            }
            if (method === 'POST' && pathname === '/api/auth/verify-code') {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                const code = String(body.code || '').trim();
                const entry = pendingOtpCodes.get(cleanEmail);
                if (!entry || Date.now() > entry.expiresAt) {
                    pendingOtpCodes.delete(cleanEmail);
                    return sendJson(res, 400, { error: 'Срок действия кода истёк или код не запрашивался. Запросите новый код.' });
                }
                entry.attempts += 1;
                if (entry.attempts > 5) {
                    pendingOtpCodes.delete(cleanEmail);
                    return sendJson(res, 400, { error: 'Превышено число попыток ввода кода. Запросите новый код.' });
                }
                const a = Buffer.from(entry.code);
                const b = Buffer.from(code);
                if (a.length !== b.length || !crypto.timingSafeEqual(a, b))
                    return sendJson(res, 400, { error: 'Неверный код подтверждения. Проверьте письмо и попробуйте снова.' });
                pendingOtpCodes.delete(cleanEmail);
                const existedBefore = Boolean(store.state.users?.[cleanEmail]);
                const user = store.registerOrLoginUser({
                    email: cleanEmail,
                    ofertaAccepted: true,
                    hubUrl: body.hubUrl || reqOrigin,
                });
                if (!existedBefore)
                    await bots?.notifyAdmins('registration', user).catch(() => {});
                res.setHeader('Set-Cookie', sessionCookie(user.sessionKey, req, hostHeader));
                return sendJson(res, 200, user);
            }
            // Прямой вход по одному email без одноразового кода отключён: только /api/auth/send-code → /api/auth/verify-code
            if (method === 'POST' && (pathname === '/api/auth/login' || pathname === '/api/auth/register'))
                return sendJson(res, 410, { ok: false, error: 'Вход выполняется по одноразовому коду Email: /api/auth/send-code → /api/auth/verify-code' });
            if (method === 'POST' && pathname === '/api/auth/logout') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                store.logoutAdmin?.(tok);
                res.setHeader('Set-Cookie', sessionCookie('', req, hostHeader, 0));
                return sendJson(res, 200, { ok: true });
            }
            if (method === 'POST' && pathname === '/api/auth/accept-oferta') {
                const body = await readJsonBody(req);
                const raw = await findCustomer(req, body, url, ctx);
                const key = customerLookupKey(raw);
                if (!key || !formatCustomer(raw))
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, store.acceptUserOferta(key, body));
            }
            if (method === 'GET' && pathname === '/api/auth/me') {
                const raw = await findCustomer(req, null, url, ctx);
                const user = formatCustomer(raw);
                if (!user)
                    return sendJson(res, 401, { authenticated: false, ok: false, error: 'Требуется вход в личный кабинет' });
                return sendJson(res, 200, { authenticated: true, ok: true, user });
            }

            // 4. Единый Личный кабинет: токены, серверы, реквизиты, обращения, заказы, франшизы
            if (method === 'POST' && pathname === '/api/cabinet/token') {
                const body = await readJsonBody(req);
                const raw = await findCustomer(req, body, url, ctx);
                if (!raw)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, store.generateUserHubToken(customerLookupKey(raw), {
                    licenseId: body.licenseId || '',
                    hubUrl: body.hubUrl || store.getEffectiveHubUrl(),
                }));
            }
            if (method === 'POST' && pathname === '/api/cabinet/servers/create') {
                const body = await readJsonBody(req);
                const raw = await findCustomer(req, body, url, ctx);
                if (!raw)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, store.createUserServer(customerLookupKey(raw), {
                    serverName: body.serverName || '',
                    hwid: body.hwid || '',
                    hubUrl: body.hubUrl || store.getEffectiveHubUrl(),
                }));
            }
            if (method === 'POST' && pathname === '/api/cabinet/servers/ensure') {
                const body = await readJsonBody(req);
                const raw = await findCustomer(req, body, url, ctx);
                if (!raw)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, store.ensureUserServerByHwid(customerLookupKey(raw), {
                    hwid: body.hwid || '',
                    serverName: body.serverName || '',
                    hubUrl: body.hubUrl || store.getEffectiveHubUrl(),
                }));
            }
            if (method === 'POST' && pathname === '/api/cabinet/servers/rename') {
                const body = await readJsonBody(req);
                const raw = await findCustomer(req, body, url, ctx);
                if (!raw)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, store.renameUserServer(customerLookupKey(raw), {
                    licenseId: body.licenseId || '',
                    serverName: body.serverName || '',
                }));
            }
            if (method === 'POST' && pathname === '/api/cabinet/servers/delete') {
                const body = await readJsonBody(req);
                const raw = await findCustomer(req, body, url, ctx);
                if (!raw)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, store.deleteUserServer(customerLookupKey(raw), { licenseId: body.licenseId || '' }));
            }
            if (method === 'POST' && pathname === '/api/cabinet/profile') {
                const body = await readJsonBody(req);
                const raw = await findCustomer(req, body, url, ctx);
                if (!raw)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                const user = store.updateUserProfile(customerLookupKey(raw), body);
                return sendJson(res, 200, { ok: true, user });
            }
            if (method === 'GET' && pathname === '/api/cabinet/tickets') {
                const u = await findCustomer(req, null, url, ctx);
                if (!u)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, { ok: true, tickets: store.listTicketsForCabinet(u) });
            }
            if (method === 'POST' && pathname === '/api/cabinet/partners/support-node') {
                const body = await readJsonBody(req);
                const u = await findCustomer(req, body, url, ctx);
                if (!u)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                const partnerId = String(body.partnerId || '').trim();
                const partner = store.state.partners?.[partnerId];
                if (!partner)
                    return sendJson(res, 404, { error: 'Партнёр не найден' });
                const isOwner = (u.userId && partner.ownerAccountId === u.userId)
                    || (u.email && String(partner.email || '').toLowerCase() === String(u.email).toLowerCase());
                if (!isOwner && !u.isAdmin)
                    return sendJson(res, 403, { error: 'Нет прав на настройку узла партнёра' });
                const origin = String(body.origin || '').trim();
                let card = { origin: '' };
                if (origin) {
                    const cardRes = await fetch(new URL('/.well-known/work-node', origin).toString(), { signal: AbortSignal.timeout(8000) });
                    if (!cardRes.ok)
                        return sendJson(res, 400, { error: `Узел не ответил карточкой /.well-known/work-node (HTTP ${cardRes.status})` });
                    card = await cardRes.json();
                    card.origin = new URL(origin).origin;
                }
                return sendJson(res, 200, { ok: true, partner: store.setPartnerSupportNode(partnerId, card) });
            }
            if (method === 'POST' && pathname === '/api/cabinet/orders/draft') {
                const body = await readJsonBody(req);
                const user = await ensureCustomerOferta(req, body, url, ctx);
                let order;
                let reservation = null;
                let payment = null;
                if (body.kind === 'franchise_reservation' || body.regionCode) {
                    const reserved = store.reserveFranchiseSlot({
                        regionCode: body.regionCode,
                        ownerAccountId: user?.userId || '',
                        companyName: body.companyName || user?.companyName || user?.email || 'Партнёр ODANT-WORK',
                        inn: body.inn || user?.inn || '',
                        email: body.email || user?.email || '',
                        depositTtlMs: body.depositTtlMs,
                    });
                    order = reserved.order;
                    payment = await yk.createPaymentForOrder(order, { originOverride: reqOrigin });
                    reservation = store.getFranchiseSummary(reserved.reservation.reservationId);
                }
                else {
                    order = store.createOrder({
                        ...body,
                        licenseId: body.licenseId || user?.licenseId || '',
                        serverName: body.serverName || '',
                        createNewServer: Boolean(body.createNewServer || body.licenseId === 'NEW'),
                        ownerAccountId: user?.userId || '',
                        customer: {
                            name: body.customer?.name || user?.companyName || '',
                            inn: body.customer?.inn || user?.inn || '',
                            kpp: body.customer?.kpp || user?.kpp || '',
                            legalAddress: body.customer?.legalAddress || user?.legalAddress || '',
                            signerName: body.customer?.signerName || user?.signerName || '',
                            signerPosition: body.customer?.signerPosition || user?.signerPosition || '',
                            bankName: body.customer?.bankName || user?.bankName || '',
                            bik: body.customer?.bik || user?.bik || '',
                            bankAccount: body.customer?.bankAccount || user?.bankAccount || '',
                            corrAccount: body.customer?.corrAccount || user?.corrAccount || '',
                            email: body.customer?.email || user?.email || '',
                            phone: body.customer?.phone || user?.phone || '',
                        },
                    });
                }
                const updatedUser = store.findUserBySessionKey(customerLookupKey(user));
                await bots?.notifyAdmins('order_created', { order }).catch(() => {});
                return sendJson(res, 200, {
                    ok: true,
                    ...(payment || {}),
                    ...(order?.paymentMethod === 'invoice' ? {
                        invoiceUrl: `${reqOrigin}${order.invoiceUrl}`,
                        confirmationUrl: `${reqOrigin}${order.invoiceUrl}`,
                    } : {}),
                    order,
                    reservation,
                    user: updatedUser,
                });
            }
            if (method === 'POST' && pathname === '/api/cabinet/franchises/pay-installment') {
                const body = await readJsonBody(req);
                const user = await ensureCustomerOferta(req, body, url, ctx);
                if (!user.isAdmin && !(user.franchises || user.reservations || []).some(f => f && f.reservationId === body.reservationId))
                    return sendJson(res, 403, { error: 'Нет доступа к франшизе другого аккаунта' });
                const created = store.createFranchiseInstallmentOrder(customerLookupKey(user), {
                    reservationId: body.reservationId,
                    monthNumber: body.monthNumber ?? null,
                    earlyPayoff: Boolean(body.earlyPayoff),
                    paymentMethod: body.paymentMethod || 'yookassa',
                    companyName: body.companyName || user?.companyName || '',
                    inn: body.inn || user?.inn || '',
                });
                const order = created.order;
                await bots?.notifyAdmins('order_created', { order }).catch(() => {});
                if (order.paymentMethod === 'invoice') {
                    const updatedUser = store.findUserBySessionKey(customerLookupKey(user));
                    return sendJson(res, 200, {
                        ok: true,
                        orderId: order.orderId,
                        paymentMethod: 'invoice',
                        invoiceUrl: `${reqOrigin}${order.invoiceUrl}`,
                        confirmationUrl: `${reqOrigin}${order.invoiceUrl}`,
                        order,
                        franchise: store.getFranchiseSummary(body.reservationId),
                        user: updatedUser,
                    });
                }
                const payment = await yk.createPaymentForOrder(order, { originOverride: reqOrigin });
                const updatedUser = store.findUserBySessionKey(customerLookupKey(user));
                return sendJson(res, 200, {
                    ok: true,
                    ...payment,
                    order,
                    franchise: store.getFranchiseSummary(body.reservationId),
                    user: updatedUser,
                });
            }
            if (method === 'POST' && pathname === '/api/cabinet/franchises/cancel') {
                const body = await readJsonBody(req);
                const user = await ensureCustomerOferta(req, body, url, ctx);
                if (!user.isAdmin && !(user.franchises || user.reservations || []).some(f => f && f.reservationId === body.reservationId))
                    return sendJson(res, 403, { error: 'Нет доступа к франшизе другого аккаунта' });
                const resCancel = store.cancelFranchiseReservation(body.reservationId, { byAdmin: Boolean(user?.isAdmin) });
                return sendJson(res, 200, { ...resCancel, user: store.findUserBySessionKey(customerLookupKey(user)) });
            }
            if (method === 'POST' && pathname === '/api/cabinet/orders/pay') {
                const body = await readJsonBody(req);
                const user = await ensureCustomerOferta(req, body, url, ctx);
                assertOrderOwner(user, store.state?.orders?.[body.orderId]);
                const order = store.prepareOrderPayment(body.orderId, {
                    paymentMethod: body.paymentMethod || 'yookassa',
                    companyName: body.companyName || user?.companyName || '',
                    inn: body.inn || user?.inn || '',
                    kpp: body.kpp ?? user?.kpp ?? '',
                    legalAddress: body.legalAddress ?? user?.legalAddress ?? '',
                    signerName: body.signerName ?? user?.signerName ?? '',
                    signerPosition: body.signerPosition ?? user?.signerPosition ?? '',
                    bankName: body.bankName ?? user?.bankName ?? '',
                    bik: body.bik ?? user?.bik ?? '',
                    bankAccount: body.bankAccount ?? user?.bankAccount ?? '',
                    corrAccount: body.corrAccount ?? user?.corrAccount ?? '',
                    phone: body.phone ?? user?.phone ?? '',
                });
                const updatedUser = store.findUserBySessionKey(customerLookupKey(user));
                if (order.paymentMethod === 'invoice') {
                    return sendJson(res, 200, {
                        ok: true,
                        orderId: order.orderId,
                        paymentMethod: 'invoice',
                        invoiceNumber: order.invoiceNumber,
                        contractNumber: order.contractNumber,
                        invoiceUrl: `${reqOrigin}${order.invoiceUrl}`,
                        confirmationUrl: `${reqOrigin}${order.invoiceUrl}`,
                        order,
                        user: updatedUser,
                    });
                }
                const payment = await yk.createPaymentForOrder(order, { originOverride: reqOrigin });
                return sendJson(res, 200, { ok: true, ...payment, order, user: updatedUser });
            }
            if (method === 'POST' && pathname === '/api/cabinet/orders/cancel') {
                const body = await readJsonBody(req);
                const user = await ensureCustomerOferta(req, body, url, ctx);
                assertOrderOwner(user, store.state?.orders?.[body.orderId]);
                store.cancelOrder(body.orderId);
                return sendJson(res, 200, { ok: true, orderId: body.orderId, user: store.findUserBySessionKey(customerLookupKey(user)) });
            }

            // 5. Лицензии и синхронизация
            if (method === 'POST' && pathname === '/api/license/issue') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуются права администратора для прямого выпуска лицензии' });
                const summary = store.issueOrUpdateLicense({ ...body, issuedManually: true });
                await bots?.notifyAdmins('license_issued', { license: summary, source: 'Прямой выпуск /api/license/issue' }).catch(() => {});
                return sendJson(res, 200, summary);
            }
            if (method === 'POST' && pathname === '/api/license/sync') {
                const body = await readJsonBody(req);
                const canonical = store.getEffectiveHubUrl();
                if (body.token) {
                    return sendJson(res, 200, {
                        ...(await store.syncByOwnerToken({ ...body, canonicalHubUrl: canonical })),
                        canonicalHubUrl: canonical,
                    });
                }
                // Новизна лицензии определяется обеими ступенями поиска (licenseId, затем hwid),
                // иначе неизвестный licenseId + чужой hwid погасил бы активированную базу.
                const existingLic = store.findLicense(body.licenseId) || store.findLicense(body.hwid);
                const summary = store.issueOrUpdateLicense({
                    licenseId: body.licenseId,
                    serverName: body.serverName || '',
                    hostname: body.hostname || '',
                    os: body.os || '',
                    hwid: body.hwid,
                    nodeFingerprint: body.nodeFingerprint,
                    nodePublicKey: body.nodePublicKey || '',
                    serverId: body.serverId || '',
                    publicOrigin: body.publicOrigin || '',
                    discoverable: body.discoverable,
                    customer: body.customer,
                    // Новая лицензия через sync без токена не активируется: активация — оплатой или админом.
                    baseActivated: existingLic ? undefined : false,
                });
                return sendJson(res, 200, { ...summary, canonicalHubUrl: canonical });
            }
            if (method === 'POST' && pathname === '/api/license/sync-by-token') {
                const body = await readJsonBody(req);
                const tok = body.token || extractBearerToken(req, body, url);
                const canonical = store.getEffectiveHubUrl();
                return sendJson(res, 200, {
                    ...(await store.syncByOwnerToken({ ...body, token: tok, canonicalHubUrl: canonical })),
                    canonicalHubUrl: canonical,
                });
            }
            if (method === 'POST' && pathname === '/api/license/send-login-code') {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                const normPhone = body.phone ? normalizePhone(body.phone) : '';
                const wantPhone = Boolean(body.phone) || body.channel === 'sms' || body.channel === 'flashcall';
                if (wantPhone) {
                    if (!normPhone)
                        return sendJson(res, 400, { error: 'Укажите корректный номер телефона' });
                }
                else if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
                    return sendJson(res, 400, { error: 'Укажите корректный email адрес' });
                }
                let code = String(body.code || '').trim();
                if (code && !/^\d{4,6}$/.test(code))
                    return sendJson(res, 400, { error: 'Код подтверждения должен состоять из 4–6 цифр' });
                const authToken = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() || body.token || '';
                const client = store.authorizeConnectedClient({
                    licenseId: body.licenseId || '',
                    hwid: body.hwid || '',
                    nodeFingerprint: body.nodeFingerprint || '',
                    token: authToken,
                }, { allowUnbound: true });
                const rateKey = wantPhone ? `phone:${normPhone}` : `email:${cleanEmail}`;
                // Клиентские лимиты проверяются до адресного: исчерпанный клиент не выжигает квоту адреса.
                const clientLimitOk = client.unbound
                    ? (consumeClientLoginCodeLimit(`hwid:${client.hwid}`, 10)
                        && consumeClientLoginCodeLimit(`ip:${req.socket?.remoteAddress || 'unknown'}`, 20))
                    : consumeClientLoginCodeLimit(`license:${client.licenseId}`, 60);
                if (!clientLimitOk)
                    return sendJson(res, 429, { error: 'Слишком много запросов кода для этого адреса или клиента. Повторите позже.' });
                if (!consumeClientLoginCodeLimit(rateKey, 5))
                    return sendJson(res, 429, { error: 'Слишком много запросов кода для этого адреса или клиента. Повторите позже.' });
                const generated = !code;
                if (generated)
                    code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
                if (wantPhone) {
                    const smsCfg = store.getSmsConfig();
                    let usedMode = body.channel === 'flashcall' ? 'flashcall' : smsCfg.mode;
                    const smsRes = skipSmsSend
                        ? { ok: true, mode: usedMode }
                        : await sendHubOtpSms({
                            phone: normPhone,
                            code,
                            mode: usedMode,
                            ip: req.socket?.remoteAddress || '',
                            config: smsCfg,
                        });
                    if (smsRes?.mode) usedMode = smsRes.mode;
                    return sendJson(res, 200, {
                        ok: true,
                        phone: normPhone,
                        mode: usedMode,
                        licenseId: client.licenseId,
                        serverName: client.serverName,
                        message: usedMode === 'flashcall'
                            ? `На номер ${normPhone} поступает звонок-сброс — введите последние цифры входящего номера.`
                            : `На номер ${normPhone} отправлено SMS с кодом подтверждения.`,
                    });
                }
                if (typeof sendEmail === 'function')
                    await sendEmail({ to: cleanEmail, code, client });
                else
                    await sendOtpEmail({ to: cleanEmail, code, store, dataDir, client });
                return sendJson(res, 200, {
                    ok: true,
                    email: cleanEmail,
                    licenseId: client.licenseId,
                    serverName: client.serverName,
                    message: `На адрес ${cleanEmail} отправлено письмо с 6-значным кодом подтверждения.`,
                });
            }
            if (method === 'POST' && pathname === '/api/license/binding-code/request') {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
                    return sendJson(res, 400, { error: 'Укажите корректный email адрес' });
                const ipKey = `bind-ip:${req.socket?.remoteAddress || 'unknown'}`;
                if (!consumeClientLoginCodeLimit(ipKey, 20) || !consumeClientLoginCodeLimit(`email:${cleanEmail}`, 5))
                    return sendJson(res, 429, { error: 'Слишком много запросов кода. Повторите позже.' });
                // Анти-энумерация: одинаковый ответ для существующего и несуществующего адреса.
                const genericResponse = {
                    ok: true,
                    email: cleanEmail,
                    message: `Если аккаунт ${cleanEmail} зарегистрирован, на него отправлен 6-значный код привязки сервера.`,
                };
                let requested;
                try {
                    requested = store.requestBindingCode({ email: cleanEmail });
                }
                catch {
                    return sendJson(res, 200, genericResponse);
                }
                const emptyClient = { licenseId: '', serverName: '' };
                try {
                    if (typeof sendEmail === 'function')
                        await sendEmail({ to: cleanEmail, code: requested.code, client: emptyClient, purpose: 'binding' });
                    else
                        await sendOtpEmail({ to: cleanEmail, code: requested.code, store, dataDir, client: emptyClient, purpose: 'binding' });
                }
                catch {
                    store.dropBindingCode(cleanEmail);
                    return sendJson(res, 500, { error: 'Не удалось отправить письмо с кодом. Попробуйте позже.' });
                }
                return sendJson(res, 200, genericResponse);
            }
            if (method === 'POST' && pathname === '/api/license/binding-code/verify') {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                const code = String(body.code || '').trim();
                const hwid = String(body.hwid || '').trim();
                const failAuth = () => sendJson(res, 401, { error: 'Неверный или просроченный код привязки' });
                if (!cleanEmail || !/^\d{6}$/.test(code) || !hwid)
                    return sendJson(res, 400, { error: 'Укажите e-mail, HWID и 6-значный код из письма' });
                // Доказательство владения узлом: отпечаток обязан соответствовать присланному ключу узла.
                const nodePublicKey = String(body.nodePublicKey || '').trim();
                const nodeFingerprint = String(body.nodeFingerprint || '').trim().toUpperCase();
                if (nodePublicKey || nodeFingerprint) {
                    if (!nodePublicKey || !nodeFingerprint || fingerprint(nodePublicKey) !== nodeFingerprint)
                        return sendJson(res, 400, { error: 'Отпечаток узла не соответствует ключу узла' });
                }
                // Сначала без побочных эффектов проверяем допустимость привязки — код не сжигается на ошибках валидации.
                try {
                    store.precheckUserServerBinding(cleanEmail, hwid);
                }
                catch (err) {
                    return sendJson(res, Number(err?.statusCode) || 400, { error: String(err?.message || err) });
                }
                try {
                    store.verifyBindingCode({ email: cleanEmail, code });
                }
                catch {
                    return failAuth();
                }
                const ensured = store.ensureUserServerByHwid(cleanEmail, {
                    hwid,
                    serverName: body.serverName || '',
                    hostname: body.hostname || '',
                    os: body.os || '',
                    hubUrl: '',
                    nodeFingerprint,
                    nodePublicKey,
                });
                return sendJson(res, 200, {
                    ok: true,
                    token: ensured.server.hubToken,
                    licenseId: ensured.server.licenseId,
                    created: Boolean(ensured.created),
                });
            }
            // Одноразовые ссылки привязки (шаг 1: «Получить лицензию» → ЛК → автопривязка → возврат на сервер).
            if (method === 'POST' && pathname === '/api/license/binding-link/request') {
                const body = await readJsonBody(req);
                const hwid = String(body.hwid || '').trim();
                const nodePublicKey = String(body.nodePublicKey || '').trim();
                const nodeFingerprint = String(body.nodeFingerprint || '').trim().toUpperCase();
                const ts = Number(body.ts || 0);
                const signature = String(body.signature || '').trim();
                if (!hwid || !nodePublicKey || !nodeFingerprint)
                    return sendJson(res, 400, { error: 'Укажите HWID, публичный ключ и отпечаток узла' });
                if (fingerprint(nodePublicKey) !== nodeFingerprint)
                    return sendJson(res, 400, { error: 'Отпечаток узла не соответствует ключу узла' });
                // Доказательство, что HWID образован от предъявленного ключа узла: пересчёт по параметрам
                // оборудования (cpu, ядра, RAM, serverId). Без ключа узла подделать HWID чужого сервера нельзя.
                const hwInput = body.hardware && typeof body.hardware === 'object' ? body.hardware : {};
                const cpuModel = String(hwInput.cpuModel || '').trim();
                const cpuCores = Number(hwInput.cpuCores || 0);
                const ramGb = Number(hwInput.ramGb || 0);
                const hwServerId = String(hwInput.serverId || '').trim();
                if (!cpuModel || !(cpuCores > 0) || !(ramGb > 0))
                    return sendJson(res, 400, { error: 'Не переданы параметры оборудования для проверки HWID' });
                if (computeHardwareHwid({ cpuModel, cpuCores, ramGb, nodePublicKey, serverId: hwServerId }) !== hwid.toUpperCase())
                    return sendJson(res, 400, { error: 'HWID не соответствует ключу узла и параметрам оборудования' });
                if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > NODE_SIGNATURE_TS_WINDOW_MS)
                    return sendJson(res, 400, { error: 'Просроченная или некорректная метка времени запроса' });
                if (!verifyNodeSignature(`work-binding-link-request|${hwid}|${nodePublicKey}|${ts}`, signature, nodePublicKey))
                    return sendJson(res, 401, { error: 'Неверная подпись узла' });
                const ipKey = `bind-link-ip:${req.socket?.remoteAddress || 'unknown'}`;
                if (!consumeClientLoginCodeLimit(ipKey, 60) || !consumeClientLoginCodeLimit(`bind-link-hwid:${hwid}`, 20))
                    return sendJson(res, 429, { error: 'Слишком много запросов ссылки привязки. Повторите позже.' });
                try {
                    const link = store.createBindingLink({
                        hwid,
                        serverName: body.serverName || '',
                        hostname: body.hostname || '',
                        os: body.os || '',
                        nodeFingerprint,
                        nodePublicKey,
                        serverId: body.serverId || '',
                        publicOrigin: body.publicOrigin || '',
                    });
                    return sendJson(res, 200, link);
                }
                catch (err) {
                    return sendJson(res, Number(err?.statusCode) || 400, { error: String(err?.message || err) });
                }
            }
            if (method === 'POST' && pathname === '/api/license/binding-link/exchange') {
                const body = await readJsonBody(req);
                const code = String(body.code || '').trim();
                const nodePublicKey = String(body.nodePublicKey || '').trim();
                const ts = Number(body.ts || 0);
                const signature = String(body.signature || '').trim();
                if (!code)
                    return sendJson(res, 400, { error: 'Не указан код привязки' });
                const state = store.getBindingLinkState(code);
                if (!state.ok)
                    return sendJson(res, state.statusCode || 410, { error: state.error });
                // Пользователь ещё не вошёл в ЛК / хаб не успел привязать сервер: клиент опрашивает код повторно.
                if (state.status === 'pending')
                    return sendJson(res, 202, { ok: false, pending: true, status: 'pending' });
                if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > NODE_SIGNATURE_TS_WINDOW_MS)
                    return sendJson(res, 400, { error: 'Просроченная или некорректная метка времени запроса' });
                if (!nodePublicKey || !verifyNodeSignature(`work-binding-link-exchange|${code}|${ts}`, signature, nodePublicKey))
                    return sendJson(res, 401, { error: 'Неверная подпись узла' });
                try {
                    return sendJson(res, 200, store.exchangeBindingLink(code, { nodePublicKey }));
                }
                catch (err) {
                    return sendJson(res, Number(err?.statusCode) || 400, { error: String(err?.message || err) });
                }
            }
            if (method === 'POST' && pathname === '/api/license/send-system-email') {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
                    return sendJson(res, 400, { error: 'Укажите корректный email адрес' });
                const subject = String(body.subject || '').replace(/[\r\n]+/g, ' ').trim();
                if (!subject)
                    return sendJson(res, 400, { error: 'Укажите тему письма' });
                const authToken = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() || body.token || '';
                const client = store.authorizeConnectedClient({
                    licenseId: body.licenseId || '',
                    hwid: body.hwid || '',
                    nodeFingerprint: body.nodeFingerprint || '',
                    token: authToken,
                });
                if (!consumeClientLoginCodeLimit(`sys-email:${cleanEmail}`, 20) || !consumeClientLoginCodeLimit(`sys-license:${client.licenseId}`, 120))
                    return sendJson(res, 429, { error: 'Превышен лимит отправки системных уведомлений. Повторите позже.' });
                if (typeof sendSystemEmail === 'function') {
                    await sendSystemEmail({
                        to: cleanEmail,
                        subject,
                        text: body.text || '',
                        title: body.title || subject,
                        paragraphs: Array.isArray(body.paragraphs) ? body.paragraphs : [],
                        actionUrl: body.actionUrl || '',
                        actionLabel: body.actionLabel || '',
                        client,
                    });
                }
                else {
                    await sendHubSystemEmail({
                        to: cleanEmail,
                        subject,
                        text: body.text || '',
                        title: body.title || subject,
                        paragraphs: Array.isArray(body.paragraphs) ? body.paragraphs : [],
                        actionUrl: body.actionUrl || '',
                        actionLabel: body.actionLabel || '',
                        store, dataDir, client,
                    });
                }
                return sendJson(res, 200, { ok: true, email: cleanEmail, licenseId: client.licenseId, serverName: client.serverName });
            }
            if (method === 'GET' && pathname.startsWith('/api/license/')) {
                const licId = decodeURIComponent(pathname.slice('/api/license/'.length));
                const summary = store.getLicenseSummary(licId);
                if (!summary)
                    return sendJson(res, 404, { error: 'Лицензия не найдена' });
                return sendJson(res, 200, summary);
            }

            // 6. Заказы, ЮKassa, счета, песочница и пополнение work-wallet
            if (method === 'POST' && pathname === '/api/orders/wallet-topup') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await createWalletTopupCheckout(body));
            }
            if (method === 'POST' && pathname === '/api/orders/checkout') {
                const body = await readJsonBody(req);
                const user = await ensureCustomerOferta(req, body, url, ctx);
                const order = store.createOrder({
                    ...body,
                    licenseId: body.licenseId || user?.licenseId || '',
                    ownerAccountId: user?.userId || '',
                    customer: {
                        name: body.customer?.name || user?.companyName || '',
                        inn: body.customer?.inn || user?.inn || '',
                        kpp: body.customer?.kpp || '',
                        legalAddress: body.customer?.legalAddress || '',
                        email: body.customer?.email || user?.email || '',
                        phone: body.customer?.phone || user?.phone || '',
                    },
                });
                await bots?.notifyAdmins('order_created', { order }).catch(() => {});
                if (order.paymentMethod === 'invoice') {
                    return sendJson(res, 200, {
                        orderId: order.orderId,
                        licenseId: order.licenseId,
                        paymentMethod: 'invoice',
                        status: order.status,
                        amountRub: order.amountRub,
                        invoiceNumber: order.invoiceNumber,
                        contractNumber: order.contractNumber,
                        invoiceUrl: `${reqOrigin}${order.invoiceUrl}`,
                        confirmationUrl: `${reqOrigin}${order.invoiceUrl}`,
                        order,
                    });
                }
                const payment = await yk.createPaymentForOrder(order, { originOverride: reqOrigin });
                return sendJson(res, 200, { ...payment, order });
            }
            if (method === 'GET' && pathname.startsWith('/api/orders/') && pathname.endsWith('/sync-payment')) {
                const orderId = decodeURIComponent(pathname.slice('/api/orders/'.length, -'/sync-payment'.length));
                const syncRes = await yk.syncOrderPayment(orderId);
                return sendJson(res, syncRes.reason === 'order_not_found' ? 404 : 200, syncRes);
            }
            if (method === 'GET' && pathname.startsWith('/api/orders/') && pathname.endsWith('/invoice')) {
                const orderId = decodeURIComponent(pathname.slice('/api/orders/'.length, -'/invoice'.length));
                const raw = await findCustomer(req, null, url, ctx);
                const user = formatCustomer(raw);
                if (!user)
                    return sendHtml(res, 401, '<h1>Требуется вход в Личный кабинет</h1>');
                try { assertOrderOwner(user, store.state?.orders?.[orderId]); }
                catch { return sendHtml(res, 403, '<h1>Нет доступа к счёту</h1>'); }
                const html = store.renderOrderInvoiceHtml(orderId);
                if (!html)
                    return sendHtml(res, 404, '<h1>Счёт не найден</h1>');
                return sendHtml(res, 200, html);
            }
            if (method === 'GET' && pathname.startsWith('/pay/sandbox/')) {
                const orderId = decodeURIComponent(pathname.slice('/pay/sandbox/'.length));
                const order = store.state?.orders?.[orderId] || store.getOrder?.(orderId);
                if (!order)
                    return sendHtml(res, 404, '<h1>Заказ не найден</h1>');
                return sendHtml(res, 200, renderSandboxPaymentPage(order));
            }
            if (method === 'POST' && pathname === '/api/payments/yookassa/webhook') {
                const body = await readJsonBody(req);
                const event = String(body.event || '');
                const obj = body.object || {};
                const orderId = String(obj?.metadata?.orderId || body.orderId || '').trim();
                const existing = orderId ? store.state?.orders?.[orderId] : null;
                if (existing?.kind === 'wallet_topup') {
                    if (event === 'payment.succeeded' || body.sandboxApprove === true)
                        return sendJson(res, 200, await completeOrderPayment(orderId, { paymentId: obj.id || '' }));
                    if (event === 'payment.canceled') {
                        existing.status = 'canceled';
                        store.save?.();
                        return sendJson(res, 200, { ok: true, status: 'canceled' });
                    }
                    return sendJson(res, 200, { ok: true, ignored: true });
                }
                const result = await yk.handleWebhook(body);
                return sendJson(res, 200, result);
            }

            // 7. Партнёры и франшиза
            if (method === 'GET' && pathname === '/api/partners/program') {
                return sendJson(res, 200, {
                    franchiseProgram: FRANCHISE_PROGRAM,
                    regions: store.listRegionsWithQuotas(),
                    trainingTracks: PARTNER_TRAINING_TRACKS,
                    partners: store.listPartners(),
                });
            }
            if (method === 'POST' && pathname === '/api/partners/calc') {
                const body = await readJsonBody(req);
                const econ = calculatePartnerEconomics(body);
                const quota = store.getRegionPartnerQuotaStatus(body.regionCode || 'RU-SVE', body.populationMillions);
                return sendJson(res, 200, { ...econ, regionQuota: quota });
            }
            if (method === 'POST' && pathname === '/api/partners/economics') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, {
                    ok: true,
                    fee: calculateFranchiseFee(body.regionCode || body.region),
                    discount: calculatePartnerDiscount(body.volume || 0),
                    quota: calculateRegionPartnerQuota(body.regionCode || body.region),
                    economics: calculatePartnerEconomics(body),
                });
            }
            if (method === 'POST' && pathname === '/api/partners/register') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, store.registerPartner(body));
            }
            if (method === 'POST' && pathname === '/api/partners/certify') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, store.certifyPartnerSpecialist(body));
            }
            if (method === 'POST' && pathname === '/api/partners/issue-license') {
                const body = await readJsonBody(req);
                const result = store.partnerIssueLicense(body);
                if (result?.license)
                    await bots?.notifyAdmins('license_issued', { license: result.license, source: 'Выпуск партнёром-франчайзи' }).catch(() => {});
                return sendJson(res, 200, result);
            }
            if (method === 'POST' && pathname === '/api/partners/reserve') {
                const body = await readJsonBody(req);
                const user = await ensureCustomerOferta(req, body, url, ctx);
                const reserved = store.reserveFranchiseSlot({
                    ...body,
                    ownerAccountId: user?.userId || '',
                    companyName: body.companyName || user?.companyName || user?.email || '',
                    inn: body.inn || user?.inn || '',
                    email: body.email || user?.email || '',
                });
                const payment = await yk.createPaymentForOrder(reserved.order, { originOverride: reqOrigin });
                await bots?.notifyAdmins('order_created', { order: reserved.order }).catch(() => {});
                return sendJson(res, 200, {
                    ...payment,
                    reservation: reserved.reservation,
                    order: reserved.order,
                    regionQuota: reserved.regionQuota,
                });
            }

            // 8. Поддержка, тикеты, боты и удалённый релей
            if (method === 'POST' && pathname === '/api/bots/telegram/webhook') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await bots.handleTelegramWebhook(body, reqOrigin));
            }
            if (method === 'POST' && pathname === '/api/bots/max/webhook') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await bots.handleMaxWebhook(body, reqOrigin));
            }
            if (method === 'POST' && pathname === '/api/bots/vk/webhook') {
                const body = await readJsonBody(req);
                const vkRes = await bots.handleVkWebhook(body, reqOrigin);
                if (vkRes?.isVkConfirmation) {
                    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end(vkRes.body);
                    return true;
                }
                return sendJson(res, 200, vkRes?.result ?? vkRes);
            }
            if (method === 'POST' && pathname.startsWith('/api/tickets/') && pathname.endsWith('/reply')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/tickets/'.length, -'/reply'.length));
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const staff = tok ? store.getPortalStaffIdentity(tok) : null;
                if (tok && !staff)
                    return sendJson(res, 401, { error: 'Требуется авторизация поддержки' });
                const existingT = store.state.tickets?.[ticketId];
                if (staff && existingT && !store.canStaffAccessTicket(staff, existingT))
                    return sendJson(res, 403, { error: 'Нет доступа к этому обращению' });
                const ticket = store.replyToTicket(ticketId, {
                    engineerId: staff?.userId || '',
                    engineerName: body.engineerName || staff?.name || 'Инженер поддержки ODANT',
                    text: body.text || '',
                });
                if (ticket.channel && ticket.channel !== 'work')
                    await bots.deliverEngineerReply(ticket);
                return sendJson(res, 200, ticket);
            }
            if (method === 'POST' && pathname === '/api/support/resolve-node') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, { ok: true, ...store.resolveSupportNodeForClient(body) });
            }
            if (method === 'POST' && pathname === '/api/support/tickets') {
                const body = await readJsonBody(req, 32 * 1024 * 1024);
                const created = store.createWorkSupportTicket(body);
                await bots?.notifyAdmins('ticket_created', { ticket: created.ticket }).catch(() => {});
                return sendJson(res, 200, { ok: true, ...created });
            }
            if (method === 'POST' && pathname === '/api/support/tickets/sync') {
                const body = await readJsonBody(req);
                const list = Array.isArray(body.tickets) ? body.tickets : [];
                const synced = [];
                for (const item of list.slice(0, 100)) {
                    const t = store.verifyTicketAccessKey(item?.ticketId, item?.ticketAccessKey);
                    if (!t) continue;
                    const copy = store._sanitizeTicketForClient(t);
                    copy.remote = remoteRelay.getSummary(t.ticketId);
                    synced.push(copy);
                }
                return sendJson(res, 200, { ok: true, tickets: synced });
            }
            if (method === 'POST' && pathname.startsWith('/api/support/tickets/') && pathname.endsWith('/message')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/support/tickets/'.length, -'/message'.length));
                const body = await readJsonBody(req, 32 * 1024 * 1024);
                const verified = store.verifyTicketAccessKey(ticketId, body.ticketAccessKey);
                if (!verified)
                    return sendJson(res, 403, { error: 'Недействительный ключ доступа к тикету' });
                const ticket = store.addClientTicketMessage(ticketId, body);
                ticket.remote = remoteRelay.getSummary(ticketId);
                return sendJson(res, 200, { ok: true, ticket });
            }
            if (method === 'GET' && pathname.startsWith('/api/support/media/')) {
                const rest = pathname.slice('/api/support/media/'.length).split('/');
                if (rest.length !== 2)
                    return sendJson(res, 404, { error: 'Файл не найден' });
                const ticketId = decodeURIComponent(rest[0]);
                const fileName = decodeURIComponent(rest[1]);
                const tok = extractBearerToken(req, null, url);
                const accessKey = String(url.searchParams.get('key') || req.headers['x-ticket-key'] || '');
                const staff = tok ? store.getPortalStaffIdentity(tok) : null;
                const byKey = accessKey ? store.verifyTicketAccessKey(ticketId, accessKey) : null;
                const t = store.state.tickets?.[ticketId];
                if (!byKey && (!staff || !t || !store.canStaffAccessTicket(staff, t)))
                    return sendJson(res, 403, { error: 'Доступ к медиафайлу запрещён' });
                const media = store.getTicketMediaFile(ticketId, fileName);
                if (!media)
                    return sendJson(res, 404, { error: 'Файл не найден' });
                const data = fs.readFileSync(media.fullPath);
                res.writeHead(200, {
                    'Content-Type': media.mime,
                    'Content-Length': String(data.length),
                    'Cache-Control': 'private, max-age=3600',
                    'Access-Control-Allow-Origin': '*',
                });
                res.end(data);
                return true;
            }
            if (method === 'POST' && pathname.startsWith('/api/support/remote/') && pathname.endsWith('/client')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/support/remote/'.length, -'/client'.length));
                const body = await readJsonBody(req, 4 * 1024 * 1024);
                const verified = store.verifyTicketAccessKey(ticketId, body.ticketAccessKey);
                if (!verified)
                    return sendJson(res, 403, { error: 'Недействительный ключ доступа к тикету' });
                return sendJson(res, 200, { ok: true, remote: remoteRelay.handleClient(ticketId, body) });
            }
            if (method === 'POST' && pathname.startsWith('/api/support/remote/') && pathname.endsWith('/operator')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/support/remote/'.length, -'/operator'.length));
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const staff = store.getPortalStaffIdentity(tok);
                if (!staff)
                    return sendJson(res, 401, { error: 'Требуется авторизация поддержки' });
                const t = store.state.tickets?.[ticketId];
                if (!t || !store.canStaffAccessTicket(staff, t))
                    return sendJson(res, 403, { error: 'Нет доступа к обращению' });
                return sendJson(res, 200, { ok: true, remote: remoteRelay.handleOperator(ticketId, body, staff) });
            }
            if (pathname.startsWith('/api/remote-relay/')) {
                const body = method === 'POST' ? await readJsonBody(req) : {};
                return sendJson(res, 200, {
                    ok: true,
                    summary: remoteRelay.getSummary(String(body.ticketId || url.searchParams.get('ticketId') || '')),
                });
            }

            return sendJson(res, 404, { ok: false, error: `Маршрут work-support не найден: ${method} ${pathname}` });
        }
        catch (err) {
            const status = err?.statusCode || err?.status || 400;
            return sendJson(res, status, {
                ok: false,
                error: String(err?.message || err),
                ...(err?.code ? { code: err.code } : {}),
            });
        }
    }

    return {
        store,
        yookassa: yk,
        bots,
        remoteRelay,
        createWalletTopupCheckout,
        completeOrderPayment,
        handleHttpRequest,
    };
}
