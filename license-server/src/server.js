/**
 * HTTP-сервер приложения work.odant.org:
 *  - GET  /                                — Витрина ODANT-WORK (платформа, ИИ-агенты, тарифы, заказ, франшиза, поддержка);
 *  - GET  /favicon.ico, /assets/*          — Логотип ODANT, стили и скрипт витрины, контуры субъектов РФ;
 *  - GET  /api/catalog                     — Спецификация комплекса (AMD Ryzen™ AI Max+ PRO 495, 192 ГБ, 4 ТБ) и тарифы Start/Business/Enterprise;
 *  - POST /api/quote                       — Расчёт стоимости заказа;
 *  - POST /api/license/issue               — Выпуск базовой лицензии ПАК (5 вечных мест + 1 год поддержки);
 *  - POST /api/license/sync                — Онлайн-синхронизация лицензии с ПАК клиента (привязка HWID + node-key.json);
 *  - POST /api/license/send-login-code     — Отправка кода входа на Email для подключённого клиента без собственного SMTP;
 *  - GET  /api/license/:id                 — Статус и сертификат лицензии;
 *  - POST /api/orders/checkout             — Создание заказа и платежа ЮKassa;
 *  - POST /api/payments/yookassa/webhook   — Webhook уведомлений ЮKassa (payment.succeeded / payment.canceled);
 *  - GET  /pay/sandbox/:orderId            — Встроенная страница оплаты песочницы ЮKassa;
 *  - POST /api/bots/max/webhook            — Webhook бота поддержки в мессенджере MAX;
 *  - POST /api/bots/telegram/webhook       — Webhook бота поддержки в Telegram;
 *  - POST /api/bots/vk/webhook             — Webhook бота поддержки в VK;
 *  - POST /api/tickets/:id/reply           — Ответ инженера поддержки клиенту с отправкой в MAX / Telegram / VK;
 *  - GET  /api/admin/overview              — Сводка по лицензиям, заказам и тикетам.
 */
import http from 'node:http';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
    PAK_PRODUCT,
    BASE_LICENSE_PRODUCT,
    ADDITIONAL_PRODUCTS,
    SLA_TIERS,
    SEAT_VOLUME_DISCOUNTS,
    calculateSeatVolumeDiscount,
    calculateOrderQuote,
    FRANCHISE_PROGRAM,
    REGIONS_CATALOG,
    PARTNER_TRAINING_TRACKS,
    calculateFranchiseFee,
    calculatePartnerDiscount,
    calculatePartnerEconomics,
    calculateRegionPartnerQuota,
    PUBLIC_OFERTA,
} from './catalog.js';
import { LicenseStore, resolvePersistentDataDir, isMaskedSecret } from './store.js';
import { normalizePhone, sendHubOtpSms } from './sms.js';
import { YooKassaService } from './yookassa.js';
import { SupportBotsHub } from './bots.js';
import { LicenseServerAiAgent } from './agent.js';
import { RemoteSupportRelay } from './remote-relay.js';
import { renderLandingPage, renderSandboxPaymentPage } from './landing.js';
import { renderAdminPage } from './admin.js';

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
    if (!raw)
        return {};
    return JSON.parse(raw);
}

function sendJson(res, status, data) {
    const body = JSON.stringify(data, null, 2);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end(body);
}

const ASSETS_DIR = new URL('../assets/', import.meta.url);
const STATIC_ASSETS = Object.freeze({
    '/favicon.ico': { file: 'odant-logo.png', type: 'image/png' },
    '/assets/odant-logo.png': { file: 'odant-logo.png', type: 'image/png' },
    '/assets/russia-regions.json': { file: 'russia-regions.json', type: 'application/json; charset=utf-8' },
    '/assets/landing.css': { file: 'landing.css', type: 'text/css; charset=utf-8' },
    '/assets/landing.js': { file: 'landing.js', type: 'text/javascript; charset=utf-8' },
    '/assets/admin.js': { file: 'admin.js', type: 'text/javascript; charset=utf-8' },
    '/presentation': { file: 'ODANT-WORK-clients-presentation.html', type: 'text/html; charset=utf-8' },
    '/presentation/clients': { file: 'ODANT-WORK-clients-presentation.html', type: 'text/html; charset=utf-8' },
    '/presentation/franchise': { file: 'ODANT-WORK-franchise-presentation.html', type: 'text/html; charset=utf-8' },
    '/presentation/investors': { file: 'ODANT-WORK-investors-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-clients-presentation.html': { file: 'ODANT-WORK-clients-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-clients-presentation.pdf': { file: 'ODANT-WORK-clients-presentation.pdf', type: 'application/pdf' },
    '/assets/ODANT-WORK-franchise-presentation.html': { file: 'ODANT-WORK-franchise-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-franchise-presentation.pdf': { file: 'ODANT-WORK-franchise-presentation.pdf', type: 'application/pdf' },
    '/assets/ODANT-WORK-investors-presentation.html': { file: 'ODANT-WORK-investors-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-investors-presentation.pdf': { file: 'ODANT-WORK-investors-presentation.pdf', type: 'application/pdf' },
    '/assets/ODANT-WORK-presentation.html': { file: 'ODANT-WORK-clients-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-presentation.pdf': { file: 'ODANT-WORK-clients-presentation.pdf', type: 'application/pdf' },
});
const assetCache = new Map();
let assetVersionCache = '';

/** Версия статики для сброса кэша браузера: короткий хеш стилей и скриптов витрины/админки. */
function assetVersion() {
    if (assetVersionCache && !process.env.WORK_DEV)
        return assetVersionCache;
    const hash = crypto.createHash('sha1');
    for (const file of ['landing.css', 'landing.js', 'admin.js'])
        hash.update(fs.readFileSync(new URL(file, ASSETS_DIR)));
    assetVersionCache = hash.digest('hex').slice(0, 10);
    return assetVersionCache;
}

function sendStaticAsset(res, asset) {
    let body = assetCache.get(asset.file);
    if (!body) {
        body = fs.readFileSync(new URL(asset.file, ASSETS_DIR));
        if (!process.env.WORK_DEV)
            assetCache.set(asset.file, body);
    }
    res.writeHead(200, {
        'Content-Type': asset.type,
        'Cache-Control': process.env.WORK_DEV ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(body);
}

function sendHtml(res, status, html) {
    res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
    });
    res.end(html);
}

function loadSmtpConfig(store = null) {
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
    const candidates = [
        path.resolve(process.cwd(), '#system/mail.json'),
        path.resolve(process.cwd(), '../#system/mail.json'),
        fileURLToPath(new URL('../../#system/mail.json', import.meta.url)),
    ];
    for (const p of candidates) {
        try {
            if (fs.existsSync(p)) {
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
        }
        catch { /* ignore */ }
    }
    return {
        host: 'smtp.yandex.ru',
        port: 465,
        secure: true,
        user: 'proman1968.perepelkin@yandex.ru',
        pass: 'zifeomdqijldyece',
        fromEmail: 'proman1968.perepelkin@yandex.ru',
        senderName: 'ODANT-WORK',
    };
}

/**
 * Экранирование значений, попадающих в HTML-письмо (имя сервера задаётся клиентом).
 */
function escapeHtml(value = '') {
    return String(value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    }[ch]));
}

/**
 * Отправка реального письма с 6-значным кодом подтверждения (через nodemailer — точно как в sources/host/auth-methods.js,
 * с полноценными RFC 5322 заголовками Date, Message-ID и text+html, чтобы Gmail доставлял письмо мгновенно).
 */
let _cachedTransporter = null;
async function deliverSmtpEmail({ to, subject, textBody, htmlBody, store = null }) {
    const cfg = loadSmtpConfig(store);
    const senderName = cfg.senderName || 'ODANT-WORK';
    const fromAddr = cfg.fromEmail || cfg.user;
    try {
        let nm;
        try {
            nm = await import('nodemailer');
        }
        catch {
            nm = await import(new URL('../../node_modules/nodemailer/lib/nodemailer.js', import.meta.url).href);
        }
        const nodemailer = nm.default || nm;
        if (!_cachedTransporter) {
            _cachedTransporter = nodemailer.createTransport({
                host: cfg.host,
                port: cfg.port,
                secure: cfg.secure !== undefined ? Boolean(cfg.secure) : cfg.port === 465,
                auth: {
                    user: cfg.user,
                    pass: cfg.pass,
                },
            });
        }
        const info = await _cachedTransporter.sendMail({
            from: `"${senderName}" <${fromAddr}>`,
            to,
            subject,
            text: textBody,
            html: htmlBody,
        });
        console.log('[work.odant.org] SMTP delivered to', to, 'messageId:', info?.messageId, 'response:', info?.response);
        return { ok: true, messageId: info?.messageId };
    }
    catch (nmErr) {
        if (nmErr?.code !== 'ERR_MODULE_NOT_FOUND') {
            console.error('[work.odant.org] SMTP error via nodemailer:', nmErr?.message || nmErr);
            throw nmErr;
        }
    }

    // Резервный нативный SMTPS-клиент с полными RFC 5322 заголовками (Date + Message-ID + multipart/alternative text+html)
    const domain = (fromAddr.split('@')[1] || 'yandex.ru').trim();
    const msgId = `<${crypto.randomUUID()}@${domain}>`;
    const dateHdr = new Date().toUTCString();
    const boundary = `----=_Part_${crypto.randomBytes(8).toString('hex')}`;
    const subjectB64 = Buffer.from(subject, 'utf8').toString('base64');
    const b64Text = (Buffer.from(textBody, 'utf8').toString('base64').match(/.{1,76}/g) || []).join('\r\n');
    const b64Html = (Buffer.from(htmlBody, 'utf8').toString('base64').match(/.{1,76}/g) || []).join('\r\n');
    const mimeMsg = [
        `Date: ${dateHdr}`,
        `Message-ID: ${msgId}`,
        `From: "${senderName}" <${fromAddr}>`,
        `To: <${to}>`,
        `Subject: =?UTF-8?B?${subjectB64}?=`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        b64Text,
        `--${boundary}`,
        'Content-Type: text/html; charset=utf-8',
        'Content-Transfer-Encoding: base64',
        '',
        b64Html,
        `--${boundary}--`,
        '.',
        '',
    ].join('\r\n');

    return new Promise((resolve, reject) => {
        const sock = tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, timeout: 12000 });
        let step = 0;
        let buf = '';
        const sendCmd = (line) => sock.write(line + '\r\n');
        sock.on('timeout', () => { sock.destroy(); reject(new Error('Таймаут соединения с почтовым сервером')); });
        sock.on('error', (err) => reject(err));
        sock.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            const lines = buf.split('\r\n');
            buf = lines.pop() || '';
            for (const line of lines) {
                if (!/^\d{3} /.test(line)) continue;
                const status = Number(line.slice(0, 3));
                if (status >= 400) {
                    sock.destroy();
                    reject(new Error('Ошибка SMTP: ' + line));
                    return;
                }
                if (step === 0) { step = 1; sendCmd(`EHLO ${domain}`); }
                else if (step === 1) { step = 2; sendCmd('AUTH LOGIN'); }
                else if (step === 2) { step = 3; sendCmd(Buffer.from(cfg.user, 'utf8').toString('base64')); }
                else if (step === 3) { step = 4; sendCmd(Buffer.from(cfg.pass, 'utf8').toString('base64')); }
                else if (step === 4) { step = 5; sendCmd(`MAIL FROM:<${cfg.user}>`); }
                else if (step === 5) { step = 6; sendCmd(`RCPT TO:<${to}>`); }
                else if (step === 6) { step = 7; sendCmd('DATA'); }
                else if (step === 7) { step = 8; sock.write(mimeMsg); }
                else if (step === 8) { step = 9; sendCmd('QUIT'); sock.end(); resolve({ ok: true, messageId: msgId }); }
            }
        });
    });
}

async function sendOtpEmail({ to, code, store = null, isTest = false, client = null }) {
    const cfg = loadSmtpConfig(store);
    const senderName = cfg.senderName || 'ODANT-WORK';
    const fromAddr = cfg.fromEmail || cfg.user;
    const clientName = String(client?.serverName || client?.customerName || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 80);
    const subject = isTest
        ? `Тестовое письмо SMTP · ${senderName}`
        : (clientName ? `Код входа · ${clientName}` : `Код подтверждения ${senderName}`);
    const textBody = isTest
        ? `Почтовый сервер SMTP (${cfg.host}:${cfg.port}) успешно настроен и отправляет письма от ${senderName} <${fromAddr}>.`
        : `Ваш одноразовый код: ${code}\n\nДействует 10 минут.${clientName ? `\n\nСервер: ${clientName}` : ''}`;
    const htmlBody = isTest
        ? `<h2>Проверка SMTP прошла успешно</h2><p>Почтовый сервер <b>${cfg.host}:${cfg.port}</b> подключён и доставляет письма от <b>${senderName} &lt;${fromAddr}&gt;</b>.</p>`
        : `
        <h2>Код подтверждения</h2>
        <p>Ваш код для входа в систему WORK:</p>
        <h1 style="font-size: 48px; letter-spacing: 10px; font-weight: bold; text-align: center;">
        ${code}
        </h1>
        <p>Код действителен <strong>10 минут</strong>. Ни с кем не делитесь.</p>
        ${clientName ? `<p>Сервер: <b>${escapeHtml(clientName)}</b></p>` : ''}
        <p>Если это не вы — просто проигнорируйте письмо.</p>
        <p>С уважением,<br>${senderName}</p>
    `;
    return deliverSmtpEmail({ to, subject, textBody, htmlBody, store });
}

async function sendHubSystemEmail({ to, subject, text, title = '', paragraphs = [], actionUrl = '', actionLabel = '', store = null, client = null }) {
    const cfg = loadSmtpConfig(store);
    const senderName = cfg.senderName || 'ODANT-WORK';
    const clientName = String(client?.serverName || client?.customerName || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 80);
    const safeSubject = String(subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 180)
        || (clientName ? `Уведомление · ${clientName}` : `Уведомление ${senderName}`);
    const safeTitle = String(title || safeSubject).trim().slice(0, 180);
    const safeParagraphs = (Array.isArray(paragraphs) ? paragraphs : [])
        .map(p => String(p || '').trim())
        .filter(Boolean)
        .slice(0, 12);
    const cleanUrl = /^https?:\/\/[^\s"'<>]+$/i.test(String(actionUrl || '').trim())
        ? String(actionUrl).trim().slice(0, 1000)
        : '';
    const safeBtnLabel = String(actionLabel || 'Открыть в WORK').trim().slice(0, 80);
    const textBody = String(text || '').trim().slice(0, 8000)
        || [safeTitle, ...safeParagraphs, cleanUrl ? `${safeBtnLabel}: ${cleanUrl}` : ''].filter(Boolean).join('\n\n');
    const htmlBody = `
        <div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e5e7eb;border-radius:10px">
            <h2 style="margin:0 0 12px;color:#0f172a">${escapeHtml(safeTitle)}</h2>
            ${safeParagraphs.map(p => `<p style="margin:0 0 10px;color:#1e293b;line-height:1.5">${escapeHtml(p)}</p>`).join('')}
            ${cleanUrl ? `
            <p style="margin:18px 0">
                <a href="${escapeHtml(cleanUrl)}" style="display:inline-block;padding:11px 18px;background:#2563eb;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">${escapeHtml(safeBtnLabel)}</a>
            </p>
            <p style="font-size:12px;color:#64748b;word-break:break-all">Прямая ссылка: ${escapeHtml(cleanUrl)}</p>
            ` : ''}
            ${clientName ? `<p style="margin:14px 0 0;font-size:12px;color:#64748b">Сервер: <b>${escapeHtml(clientName)}</b></p>` : ''}
            <p style="margin:10px 0 0;font-size:12px;color:#64748b">С уважением,<br>${escapeHtml(senderName)}</p>
        </div>
    `;
    return deliverSmtpEmail({ to, subject: safeSubject, textBody, htmlBody, store });
}

export function createLicenseServerApp(options = {}) {
    const pendingOtpCodes = new Map(); // email -> { code, expiresAt, attempts }
    const clientLoginCodeLimits = new Map(); // ключ -> [метки времени]
    const sendEmail = options.sendEmail || sendOtpEmail;
    const sendSystemEmail = options.sendSystemEmail || sendHubSystemEmail;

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

    const store = options.store || new LicenseStore({
        dataDir: options.dataDir || resolvePersistentDataDir(),
        adminLogin: options.adminLogin,
        adminPassword: options.adminPassword,
        publicOrigin: options.publicOrigin || 'https://work.odant.org',
        autoRecover: options.autoRecover,
        extraSearchRoots: options.extraSearchRoots,
    });
    const initSettings = store._ensureSettingsObject();
    let bots = null;
    const yookassa = options.yookassa || new YooKassaService({
        store,
        shopId: options.yookassaShopId ?? initSettings.yookassa.shopId,
        secretKey: options.yookassaSecretKey ?? initSettings.yookassa.secretKey,
        sendReceipt: initSettings.yookassa.sendReceipt,
        publicOrigin: options.publicOrigin || 'https://work.odant.org',
        fetchImpl: options.fetchImpl,
        onOrderPaid: async (paidResult) => {
            const ord = paidResult?.order || paidResult;
            if (paidResult?.license) {
                await bots?.notifyLicenseOrderPaid(ord, paidResult.license).catch(() => {});
                await bots?.notifyAdmins('payment_received', { order: ord, source: 'ЮKassa' }).catch(() => {});
                await bots?.notifyAdmins('license_issued', { license: paidResult.license, source: 'Автоактивация ЮKassa' }).catch(() => {});
            }
            else if (paidResult?.reservation) {
                await bots?.notifyAdmins('payment_received', { order: ord, source: 'ЮKassa' }).catch(() => {});
                await bots?.notifyAdmins('franchise_activated', {
                    reservation: paidResult.reservation,
                    partner: paidResult.partner || null,
                    source: 'Автоактивация ЮKassa',
                }).catch(() => {});
            }
        },
    });
    bots = options.bots || new SupportBotsHub({
        store,
        yookassa,
        maxBotSecret: options.maxBotSecret ?? initSettings.bots.maxToken,
        telegramBotSecret: options.telegramBotSecret ?? initSettings.bots.telegramToken,
        vkBotSecret: options.vkBotSecret,
        vkConfirmationCode: options.vkConfirmationCode,
        publicOrigin: options.publicOrigin || 'https://work.odant.org',
        fetchImpl: options.fetchImpl,
    });
    const agent = options.agent || new LicenseServerAiAgent({
        store,
        yookassa,
        fetchImpl: options.fetchImpl,
    });
    const remoteRelay = options.remoteRelay || new RemoteSupportRelay();

    function extractBearerToken(req, body = null, url = null) {
        const authHeader = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
        const xAdmin = String(req.headers['x-admin-token'] || req.headers['x-admin-key'] || '').trim();
        let cookieTok = '';
        const cookieHdr = String(req.headers.cookie || '');
        if (cookieHdr) {
            const m = cookieHdr.match(/(?:^|;\s*)odant_work_session=([^;]+)/);
            if (m?.[1]) {
                try { cookieTok = decodeURIComponent(m[1].trim()); } catch { cookieTok = m[1].trim(); }
            }
        }
        return authHeader || xAdmin || body?.adminToken || body?.sessionKey || url?.searchParams?.get('sessionKey') || cookieTok || '';
    }

    function ensureCustomerOferta(req, body = {}) {
        const tok = extractBearerToken(req, body);
        let user = store.findUserBySessionKey(tok);
        if (user && user.ofertaAccepted)
            return user;

        // Если в запросе переданы реквизиты и явное согласие с офертой (ofertaAccepted: true) — регистрируем и подписываем ПЭП
        if (body.ofertaAccepted === true) {
            const email = body.email || body.customer?.email || 'client@odant-work.ru';
            const companyName = body.companyName || body.customer?.name || 'Организация ODANT-WORK';
            const inn = body.inn || body.customer?.inn || '';
            user = store.registerOrLoginUser({
                email,
                companyName,
                inn,
                name: body.signerName || body.contactPerson || companyName,
                licenseId: body.licenseId || '',
                ofertaAccepted: true,
            });
            return user;
        }

        // Если это прямой M2M-запрос с привязанного ПАК WORK (переданы hwid и nodeFingerprint)
        if (body.hwid && body.nodeFingerprint)
            return { hwid: body.hwid, ofertaAccepted: true };

        const err = new Error('Любые действия по заказам, оплате и резервированию франшизы доступны только после регистрации и подписания публичной оферты ODANT-WORK (ПЭП)');
        err.statusCode = 403;
        err.code = 'OFERTA_REQUIRED';
        throw err;
    }

    async function handler(req, res) {
        try {
            if (req.method === 'OPTIONS') {
                res.writeHead(204, {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-Admin-Key',
                });
                res.end();
                return;
            }

            const hostHeader = req.headers.host || 'work.odant.org';
            const proto = req.headers['x-forwarded-proto'] || 'http';
            const reqOrigin = `${proto}://${hostHeader}`;
            const url = new URL(req.url || '/', reqOrigin);
            const pathname = url.pathname;

            // 1. Главная страница публичной витрины work.odant.org (без админки)
            if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
                return sendHtml(res, 200, renderLandingPage({
                    publicKey: store.authorityKeys.publicKey,
                    regions: store.listRegionsWithQuotas(),
                    assetVersion: assetVersion(),
                }));
            }

            // 1.0 Отдельная страница защищённой админ-панели (/admin)
            if (req.method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) {
                return sendHtml(res, 200, renderAdminPage({
                    publicKey: store.authorityKeys.publicKey,
                    assetVersion: assetVersion(),
                }));
            }

            // 1.1 Статика: логотип ODANT, стили, клиентские скрипты и контуры субъектов РФ
            if (req.method === 'GET' && STATIC_ASSETS[pathname]) {
                return sendStaticAsset(res, STATIC_ASSETS[pathname]);
            }

            // 2. Каталог ПАК, отдельной базовой лицензии (4 млн ₽), тарифов SLA, прочих товаров, партнёрской франшизы и оферты
            if (req.method === 'GET' && pathname === '/api/catalog') {
                let serverVersion = '1.0.13';
                try {
                    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
                    serverVersion = pkg.version || serverVersion;
                }
                catch { /* ignore */ }
                return sendJson(res, 200, {
                    serverVersion,
                    product: PAK_PRODUCT,
                    baseLicenseProduct: BASE_LICENSE_PRODUCT,
                    additionalProducts: ADDITIONAL_PRODUCTS,
                    tiers: Object.values(SLA_TIERS),
                    volumeDiscounts: SEAT_VOLUME_DISCOUNTS,
                    franchiseProgram: FRANCHISE_PROGRAM,
                    regions: store.listRegionsWithQuotas(),
                    trainingTracks: PARTNER_TRAINING_TRACKS,
                    oferta: PUBLIC_OFERTA,
                    authorityPublicKey: store.authorityKeys.publicKey,
                });
            }

            if (req.method === 'GET' && pathname === '/api/oferta') {
                return sendJson(res, 200, PUBLIC_OFERTA);
            }

            // 2.0 Отправка одноразового 6-значного кода подтверждения на Email и проверка кода
            if (req.method === 'POST' && pathname === '/api/auth/send-code') {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))
                    return sendJson(res, 400, { error: 'Укажите корректный email адрес' });
                const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
                pendingOtpCodes.set(cleanEmail, {
                    code,
                    expiresAt: Date.now() + 10 * 60_000,
                    attempts: 0,
                });
                console.log('[work.odant.org] Registration/Login code for', cleanEmail, ':', code);
                if (!options.skipEmailSend) {
                    await sendOtpEmail({ to: cleanEmail, code, store });
                }
                return sendJson(res, 200, {
                    ok: true,
                    email: cleanEmail,
                    message: `На адрес ${cleanEmail} отправлено письмо с 6-значным кодом подтверждения.`,
                });
            }

            if (req.method === 'POST' && pathname === '/api/auth/verify-code') {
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
                if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
                    return sendJson(res, 400, { error: 'Неверный код подтверждения. Проверьте письмо и попробуйте снова.' });
                }
                pendingOtpCodes.delete(cleanEmail);
                const existedBefore = Boolean(store.state.users[cleanEmail]);
                const user = store.registerOrLoginUser({
                    email: cleanEmail,
                    ofertaAccepted: true,
                    hubUrl: body.hubUrl || reqOrigin,
                });
                if (!existedBefore) {
                    await bots?.notifyAdmins('registration', user).catch(() => {});
                }
                res.setHeader('Set-Cookie', `odant_work_session=${encodeURIComponent(user.sessionKey)}; Path=/; Max-Age=31536000; SameSite=Lax`);
                return sendJson(res, 200, user);
            }

            // 2.0.0 Прямая регистрация по API (для серверных интеграций и автотестов)
            if (req.method === 'POST' && (pathname === '/api/auth/login' || pathname === '/api/auth/register')) {
                const body = await readJsonBody(req);
                const cleanEmail = String(body.email || '').trim().toLowerCase();
                const existedBefore = cleanEmail ? Boolean(store.state.users[cleanEmail]) : true;
                const user = store.registerOrLoginUser({
                    ...body,
                    hubUrl: body.hubUrl || reqOrigin,
                });
                if (!existedBefore && user) {
                    await bots?.notifyAdmins('registration', user).catch(() => {});
                }
                res.setHeader('Set-Cookie', `odant_work_session=${encodeURIComponent(user.sessionKey)}; Path=/; Max-Age=31536000; SameSite=Lax`);
                return sendJson(res, 200, user);
            }

            if (req.method === 'POST' && pathname === '/api/auth/logout') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                store.logoutAdmin(tok);
                res.setHeader('Set-Cookie', 'odant_work_session=; Path=/; Max-Age=0; SameSite=Lax');
                return sendJson(res, 200, { ok: true });
            }

            // 2.0.1 Генерация или перевыпуск токена владельца/сервера (с зашитым URL сервера поддержки и licenseId) в личном кабинете
            if (req.method === 'POST' && pathname === '/api/cabinet/token') {
                const body = await readJsonBody(req);
                const key = extractBearerToken(req, body, url) || body.email || body.accountId || '';
                const result = store.generateUserHubToken(key, {
                    licenseId: body.licenseId || '',
                    hubUrl: body.hubUrl || reqOrigin,
                });
                return sendJson(res, 200, result);
            }

            // 2.0.2 Реестр серверов (устройств) пользователя: добавление, переименование, удаление
            if (req.method === 'POST' && pathname === '/api/cabinet/servers/create') {
                const body = await readJsonBody(req);
                const key = extractBearerToken(req, body, url) || body.email || body.accountId || '';
                const result = store.createUserServer(key, {
                    serverName: body.serverName || '',
                    hwid: body.hwid || '',
                    hubUrl: body.hubUrl || reqOrigin,
                });
                return sendJson(res, 200, result);
            }

            if (req.method === 'POST' && pathname === '/api/cabinet/servers/rename') {
                const body = await readJsonBody(req);
                const key = extractBearerToken(req, body, url) || body.email || body.accountId || '';
                const result = store.renameUserServer(key, {
                    licenseId: body.licenseId || '',
                    serverName: body.serverName || '',
                });
                return sendJson(res, 200, result);
            }

            if (req.method === 'POST' && pathname === '/api/cabinet/servers/delete') {
                const body = await readJsonBody(req);
                const key = extractBearerToken(req, body, url) || body.email || body.accountId || '';
                const result = store.deleteUserServer(key, {
                    licenseId: body.licenseId || '',
                });
                return sendJson(res, 200, result);
            }

            if (req.method === 'POST' && pathname === '/api/cabinet/profile') {
                const body = await readJsonBody(req);
                const key = extractBearerToken(req, body, url) || body.email || body.accountId || '';
                const user = store.updateUserProfile(key, body);
                res.setHeader('Set-Cookie', `odant_work_session=${encodeURIComponent(user.sessionKey)}; Path=/; Max-Age=31536000; SameSite=Lax`);
                return sendJson(res, 200, { ok: true, user });
            }

            if (req.method === 'GET' && pathname === '/api/cabinet/tickets') {
                const tok = extractBearerToken(req, null, url);
                const u = store._findUser(tok);
                if (!u)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                return sendJson(res, 200, { ok: true, tickets: store.listTicketsForCabinet(u) });
            }

            if (req.method === 'POST' && pathname === '/api/cabinet/partners/support-node') {
                const body = await readJsonBody(req);
                const key = extractBearerToken(req, body, url) || body.email || body.accountId || '';
                const u = store._findUser(key);
                if (!u)
                    return sendJson(res, 401, { error: 'Требуется вход в Личный кабинет' });
                const partnerId = String(body.partnerId || '').trim();
                const partner = store.state.partners[partnerId];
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
                const updated = store.setPartnerSupportNode(partnerId, card);
                return sendJson(res, 200, { ok: true, partner: updated });
            }

            if (req.method === 'POST' && pathname === '/api/auth/accept-oferta') {
                const body = await readJsonBody(req);
                const key = extractBearerToken(req, body, url) || body.email || '';
                const user = store.acceptUserOferta(key, body);
                return sendJson(res, 200, user);
            }

            if (req.method === 'GET' && pathname === '/api/auth/me') {
                const key = extractBearerToken(req, null, url);
                const user = store.findUserBySessionKey(key);
                if (!user)
                    return sendJson(res, 401, { authenticated: false });
                return sendJson(res, 200, { authenticated: true, user });
            }

            // 2.1 Партнёрская программа: справочник регионов с квотами по населению, шкала скидок 10%-50% и курсы сертификации
            if (req.method === 'GET' && pathname === '/api/partners/program') {
                return sendJson(res, 200, {
                    franchiseProgram: FRANCHISE_PROGRAM,
                    regions: store.listRegionsWithQuotas(),
                    trainingTracks: PARTNER_TRAINING_TRACKS,
                    partners: store.listPartners(),
                });
            }

            // 2.2 Калькулятор экономики партнёра (стоимость франшизы по региону, квота по населению, скидка 10%-50% от объёма продаж)
            if (req.method === 'POST' && pathname === '/api/partners/calc') {
                const body = await readJsonBody(req);
                const econ = calculatePartnerEconomics(body);
                const quota = store.getRegionPartnerQuotaStatus(body.regionCode || 'RU-SVE', body.populationMillions);
                return sendJson(res, 200, { ...econ, regionQuota: quota });
            }

            // 2.3 Регистрация регионального партнёра-франчайзи (с проверкой квоты партнёров пропорционально населению региона)
            if (req.method === 'POST' && pathname === '/api/partners/register') {
                const body = await readJsonBody(req);
                const partner = store.registerPartner(body);
                return sendJson(res, 200, partner);
            }

            // 2.4 Прохождение аттестации и выдача сертификата специалиста партнёра
            if (req.method === 'POST' && pathname === '/api/partners/certify') {
                const body = await readJsonBody(req);
                const result = store.certifyPartnerSpecialist(body);
                return sendJson(res, 200, result);
            }

            // 2.5 Выдача и привязка лицензии ПАК самим партнёром (с 1 годом гарантии на оборудование и доп. услугами партнёра)
            if (req.method === 'POST' && pathname === '/api/partners/issue-license') {
                const body = await readJsonBody(req);
                const result = store.partnerIssueLicense(body);
                if (result?.license) {
                    await bots?.notifyAdmins('license_issued', { license: result.license, source: 'Выпуск партнёром-франчайзи' }).catch(() => {});
                }
                return sendJson(res, 200, result);
            }

            // 2.6 Резервирование региональной франшизы с оплатой невозвратного залога 100 000 ₽ через ЮKassa (только после регистрации и подписания оферты)
            if (req.method === 'POST' && pathname === '/api/partners/reserve') {
                const body = await readJsonBody(req);
                const user = ensureCustomerOferta(req, body);
                const reserved = store.reserveFranchiseSlot({
                    ...body,
                    ownerAccountId: user?.userId || body.ownerAccountId || '',
                    companyName: body.companyName || user?.companyName || user?.email || '',
                    inn: body.inn || user?.inn || '',
                    email: body.email || user?.email || '',
                });
                const payment = await yookassa.createPaymentForOrder(reserved.order, { originOverride: reqOrigin });
                await bots?.notifyAdmins('order_created', { order: reserved.order }).catch(() => {});
                return sendJson(res, 200, {
                    ...payment,
                    reservation: reserved.reservation,
                    order: reserved.order,
                    regionQuota: reserved.regionQuota,
                });
            }

            // 2.6.1 Добавление позиции («Купить» или «Зарезервировать») как неоплаченного заказа в Личный кабинет
            if (req.method === 'POST' && pathname === '/api/cabinet/orders/draft') {
                const body = await readJsonBody(req);
                const user = ensureCustomerOferta(req, body);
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
                    payment = await yookassa.createPaymentForOrder(order, { originOverride: reqOrigin });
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
                const updatedUser = store.findUserBySessionKey(user?.sessionKey);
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

            // 2.6.1b Оплата очередного ежемесячного платежа (раз в месяц) или досрочное погашение по графику франшизы
            if (req.method === 'POST' && pathname === '/api/cabinet/franchises/pay-installment') {
                const body = await readJsonBody(req);
                const user = ensureCustomerOferta(req, body);
                const created = store.createFranchiseInstallmentOrder(user?.sessionKey || user?.userId, {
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
                    const updatedUser = store.findUserBySessionKey(user?.sessionKey);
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
                const payment = await yookassa.createPaymentForOrder(order, { originOverride: reqOrigin });
                const updatedUser = store.findUserBySessionKey(user?.sessionKey);
                return sendJson(res, 200, {
                    ok: true,
                    ...payment,
                    order,
                    franchise: store.getFranchiseSummary(body.reservationId),
                    user: updatedUser,
                });
            }

            // 2.6.1c Отмена неоплаченного резерва франшизы
            if (req.method === 'POST' && pathname === '/api/cabinet/franchises/cancel') {
                const body = await readJsonBody(req);
                const user = ensureCustomerOferta(req, body);
                const resCancel = store.cancelFranchiseReservation(body.reservationId, { byAdmin: Boolean(user?.isAdmin) });
                const updatedUser = store.findUserBySessionKey(user?.sessionKey);
                return sendJson(res, 200, {
                    ...resCancel,
                    user: updatedUser,
                });
            }

            // 2.6.2 Оплата существующего заказа из Личного кабинета (через ЮKassa или по счёту-договору для юрлиц)
            if (req.method === 'POST' && pathname === '/api/cabinet/orders/pay') {
                const body = await readJsonBody(req);
                const user = ensureCustomerOferta(req, body);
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
                const updatedUser = store.findUserBySessionKey(user?.sessionKey);
                if (updatedUser?.sessionKey) {
                    res.setHeader('Set-Cookie', `odant_work_session=${encodeURIComponent(updatedUser.sessionKey)}; Path=/; Max-Age=31536000; SameSite=Lax`);
                }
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
                const payment = await yookassa.createPaymentForOrder(order, { originOverride: reqOrigin });
                return sendJson(res, 200, {
                    ok: true,
                    ...payment,
                    order,
                    user: updatedUser,
                });
            }

            // 2.6.3 Отмена (удаление) неоплаченного заказа из Личного кабинета
            if (req.method === 'POST' && pathname === '/api/cabinet/orders/cancel') {
                const body = await readJsonBody(req);
                const user = ensureCustomerOferta(req, body);
                store.cancelOrder(body.orderId);
                const updatedUser = store.findUserBySessionKey(user?.sessionKey);
                return sendJson(res, 200, {
                    ok: true,
                    orderId: body.orderId,
                    user: updatedUser,
                });
            }

            // 2.7 Собственный ИИ-агент лицензионного сервера ODANT-WORK
            if (req.method === 'POST' && pathname === '/api/agent/chat') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const isAdmin = store.verifyAdminToken(tok);
                const user = store.findUserBySessionKey(body.sessionKey || tok);
                const reply = await agent.chat({ message: body.message || body.text || '', history: body.history || [], user, isAdmin });
                return sendJson(res, 200, reply);
            }

            // 3. Калькулятор стоимости
            if (req.method === 'POST' && pathname === '/api/quote') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, calculateOrderQuote(body));
            }

            // 4. Выпуск базовой лицензии ПАК (только с правами администратора)
            if (req.method === 'POST' && pathname === '/api/license/issue') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуются права администратора для прямого выпуска лицензии' });
                const summary = store.issueOrUpdateLicense(body);
                await bots?.notifyAdmins('license_issued', { license: summary, source: 'Прямой выпуск /api/license/issue' }).catch(() => {});
                return sendJson(res, 200, summary);
            }

            // 5. Синхронизация лицензии с ПАК клиента (или по токену владельца)
            if (req.method === 'POST' && pathname === '/api/license/sync') {
                const body = await readJsonBody(req);
                if (body.token) {
                    const synced = store.syncByOwnerToken({
                        ...body,
                        canonicalHubUrl: body.canonicalHubUrl || reqOrigin,
                    });
                    return sendJson(res, 200, synced);
                }
                const summary = store.issueOrUpdateLicense({
                    licenseId: body.licenseId,
                    serverName: body.serverName || '',
                    hwid: body.hwid,
                    nodeFingerprint: body.nodeFingerprint,
                    nodePublicKey: body.nodePublicKey || '',
                    serverId: body.serverId || '',
                    publicOrigin: body.publicOrigin || '',
                    discoverable: body.discoverable,
                    customer: body.customer,
                });
                return sendJson(res, 200, summary);
            }

            // 5.1 Синхронизация и скачивание файлов лицензий (.lic.json) по токену владельца
            if (req.method === 'POST' && pathname === '/api/license/sync-by-token') {
                const body = await readJsonBody(req);
                const tok = body.token || extractBearerToken(req, body, url);
                const result = store.syncByOwnerToken({
                    ...body,
                    token: tok,
                    canonicalHubUrl: body.canonicalHubUrl || reqOrigin,
                });
                return sendJson(res, 200, result);
            }

            // 5.1.1 Каталог и публикация серверов WORK в сети (для поиска и 1-кликового подключения в /NODES)
            if (req.method === 'GET' && pathname === '/api/network/servers') {
                const tok = extractBearerToken(req, null, url) || '';
                const servers = store.searchNetworkServers({
                    query: url.searchParams.get('q') || url.searchParams.get('query') || '',
                    token: tok,
                    licenseId: url.searchParams.get('licenseId') || req.headers['x-work-license'] || '',
                    nodeFingerprint: url.searchParams.get('nodeFingerprint') || req.headers['x-work-fingerprint'] || '',
                });
                return sendJson(res, 200, { ok: true, servers });
            }

            if (req.method === 'POST' && pathname === '/api/network/servers') {
                const body = await readJsonBody(req);
                const tok = body.token || extractBearerToken(req, body, url) || '';
                const servers = store.searchNetworkServers({
                    query: body.query || body.q || '',
                    token: tok,
                    licenseId: body.licenseId || '',
                    nodeFingerprint: body.nodeFingerprint || '',
                    hwid: body.hwid || '',
                });
                return sendJson(res, 200, { ok: true, servers });
            }

            if (req.method === 'POST' && pathname === '/api/network/publish') {
                const body = await readJsonBody(req);
                const tok = body.token || extractBearerToken(req, body, url) || '';
                const result = store.updateServerNetwork({
                    ...body,
                    token: tok,
                });
                return sendJson(res, 200, result);
            }

            // 5.2 Отправка кода входа/регистрации (Email или SMS/Flash-Call) подключённого клиента
            if (req.method === 'POST' && pathname === '/api/license/send-login-code') {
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
                });

                const rateKey = wantPhone ? `phone:${normPhone}` : `email:${cleanEmail}`;
                if (!consumeClientLoginCodeLimit(rateKey, 5)
                    || !consumeClientLoginCodeLimit(`license:${client.licenseId}`, 60)) {
                    return sendJson(res, 429, { error: 'Слишком много запросов кода для этого адреса или клиента. Повторите позже.' });
                }

                const generated = !code;
                if (generated)
                    code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');

                if (wantPhone) {
                    const smsCfg = store.getSmsConfig();
                    let deliveredCode = code;
                    let usedMode = body.channel === 'flashcall' ? 'flashcall' : smsCfg.mode;
                    if (!options.skipSmsSend) {
                        const smsRes = await sendHubOtpSms({
                            phone: normPhone,
                            code,
                            mode: usedMode,
                            ip: req.socket?.remoteAddress || '',
                            config: smsCfg,
                        });
                        if (smsRes?.code)
                            deliveredCode = String(smsRes.code);
                        if (smsRes?.mode)
                            usedMode = smsRes.mode;
                    }
                    console.log('[work.odant.org] Login SMS/call code sent to', normPhone, 'for license', client.licenseId);
                    return sendJson(res, 200, {
                        ok: true,
                        phone: normPhone,
                        mode: usedMode,
                        licenseId: client.licenseId,
                        serverName: client.serverName,
                        message: usedMode === 'flashcall'
                            ? `На номер ${normPhone} поступает звонок-сброс — введите последние цифры входящего номера.`
                            : `На номер ${normPhone} отправлено SMS с кодом подтверждения.`,
                        ...((generated || deliveredCode !== code) ? { code: deliveredCode } : {}),
                    });
                }

                if (!options.skipEmailSend)
                    await sendEmail({ to: cleanEmail, code, store, client });

                console.log('[work.odant.org] Login code sent to', cleanEmail, 'for license', client.licenseId, generated ? '(generated)' : '');
                return sendJson(res, 200, {
                    ok: true,
                    email: cleanEmail,
                    licenseId: client.licenseId,
                    serverName: client.serverName,
                    message: `На адрес ${cleanEmail} отправлено письмо с 6-значным кодом подтверждения.`,
                    ...(generated ? { code } : {}),
                });
            }

            // 5.3 Отправка системного уведомления (назначение/смена статуса пользователя и т.п.) подключённого клиента
            if (req.method === 'POST' && pathname === '/api/license/send-system-email') {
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
                if (!consumeClientLoginCodeLimit(`sys-email:${cleanEmail}`, 20)
                    || !consumeClientLoginCodeLimit(`sys-license:${client.licenseId}`, 120)) {
                    return sendJson(res, 429, { error: 'Превышен лимит отправки системных уведомлений. Повторите позже.' });
                }
                if (!options.skipEmailSend) {
                    await sendSystemEmail({
                        to: cleanEmail,
                        subject,
                        text: body.text || '',
                        title: body.title || subject,
                        paragraphs: Array.isArray(body.paragraphs) ? body.paragraphs : [],
                        actionUrl: body.actionUrl || '',
                        actionLabel: body.actionLabel || '',
                        store,
                        client,
                    });
                }
                console.log('[work.odant.org] System email sent to', cleanEmail, 'for license', client.licenseId);
                return sendJson(res, 200, {
                    ok: true,
                    email: cleanEmail,
                    licenseId: client.licenseId,
                    serverName: client.serverName,
                });
            }

            // 6. Получение лицензии по ID / HWID
            if (req.method === 'GET' && pathname.startsWith('/api/license/')) {
                const id = decodeURIComponent(pathname.slice('/api/license/'.length));
                const summary = store.getLicenseSummary(id);
                if (!summary)
                    return sendJson(res, 404, { error: 'Лицензия не найдена' });
                return sendJson(res, 200, summary);
            }

            // 7. Оформление заказа: через ЮKassa ИЛИ по договору/счёту для юрлиц (только после регистрации и подписания оферты)
            if (req.method === 'POST' && pathname === '/api/orders/checkout') {
                const body = await readJsonBody(req);
                const user = ensureCustomerOferta(req, body);
                const order = store.createOrder({
                    ...body,
                    licenseId: body.licenseId || user?.licenseId || '',
                    ownerAccountId: user?.userId || body.ownerAccountId || '',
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
                const payment = await yookassa.createPaymentForOrder(order, { originOverride: reqOrigin });
                return sendJson(res, 200, {
                    ...payment,
                    order,
                });
            }

            // 7.2 Двойная сверка статуса платежа ЮKassa при возврате клиента по return_url (?order=...)
            if (req.method === 'GET' && pathname.startsWith('/api/orders/') && pathname.endsWith('/sync-payment')) {
                const orderId = decodeURIComponent(pathname.slice('/api/orders/'.length, -'/sync-payment'.length));
                const syncRes = await yookassa.syncOrderPayment(orderId);
                return sendJson(res, syncRes.reason === 'order_not_found' ? 404 : 200, syncRes);
            }

            // 7.1 Печатная форма Счёта-договора на оплату для юридических лиц
            if (req.method === 'GET' && pathname.startsWith('/api/orders/') && pathname.endsWith('/invoice')) {
                const orderId = decodeURIComponent(pathname.slice('/api/orders/'.length, -'/invoice'.length));
                const html = store.renderOrderInvoiceHtml(orderId);
                if (!html)
                    return sendHtml(res, 404, '<h1>Счёт не найден</h1>');
                return sendHtml(res, 200, html);
            }

            // 8. Песочница оплаты ЮKassa
            if (req.method === 'GET' && pathname.startsWith('/pay/sandbox/')) {
                const orderId = decodeURIComponent(pathname.slice('/pay/sandbox/'.length));
                const order = store.getOrder(orderId);
                if (!order)
                    return sendHtml(res, 404, '<h1>Заказ не найден</h1>');
                return sendHtml(res, 200, renderSandboxPaymentPage(order));
            }

            // 9. Webhook от ЮKassa
            if (req.method === 'POST' && pathname === '/api/payments/yookassa/webhook') {
                const body = await readJsonBody(req);
                const result = await yookassa.handleWebhook(body);
                return sendJson(res, 200, result);
            }

            // 10. Webhooks ботов поддержки: MAX, Telegram, VK
            if (req.method === 'POST' && pathname === '/api/bots/max/webhook') {
                const body = await readJsonBody(req);
                const result = await bots.handleMaxWebhook(body, reqOrigin);
                return sendJson(res, 200, result);
            }
            if (req.method === 'POST' && pathname === '/api/bots/telegram/webhook') {
                const body = await readJsonBody(req);
                const result = await bots.handleTelegramWebhook(body, reqOrigin);
                return sendJson(res, 200, result);
            }
            if (req.method === 'POST' && pathname === '/api/bots/vk/webhook') {
                const body = await readJsonBody(req);
                const vkRes = await bots.handleVkWebhook(body, reqOrigin);
                if (vkRes.isVkConfirmation) {
                    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end(vkRes.body);
                    return;
                }
                return sendJson(res, 200, vkRes.result);
            }

            // 11. Ответ инженера по тикету поддержки
            if (req.method === 'POST' && pathname.startsWith('/api/tickets/') && pathname.endsWith('/reply')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/tickets/'.length, -'/reply'.length));
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const staff = tok ? store.getPortalStaffIdentity(tok) : null;
                if (tok && !staff)
                    return sendJson(res, 401, { error: 'Требуется авторизация поддержки' });
                const existingT = store.state.tickets[ticketId];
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

            // 11.1 API поддержки для серверов WORK (маршрутизация /NODES, создание, синхронизация, вложения, Remote Desktop)
            if (req.method === 'POST' && pathname === '/api/support/resolve-node') {
                const body = await readJsonBody(req);
                const resolved = store.resolveSupportNodeForClient(body);
                return sendJson(res, 200, { ok: true, ...resolved });
            }

            if (req.method === 'POST' && pathname === '/api/support/tickets') {
                const body = await readJsonBody(req, 32 * 1024 * 1024);
                const created = store.createWorkSupportTicket(body);
                await bots?.notifyAdmins('ticket_created', { ticket: created.ticket }).catch(() => {});
                const aiCfg = store.getSupportAiRuntimeConfig();
                if (aiCfg.enabled && aiCfg.apiUrl && aiCfg.apiKey && created?.ticket?.ticketId) {
                    setTimeout(async () => {
                        try {
                            const endpoint = aiCfg.apiUrl.replace(/\/+$/, '').endsWith('/chat/completions')
                                ? aiCfg.apiUrl.replace(/\/+$/, '')
                                : `${aiCfg.apiUrl.replace(/\/+$/, '')}/chat/completions`;
                            const imgParts = (body.attachments || []).concat(body.keyframes || [])
                                .filter(a => String(a?.mime || '').startsWith('image/') && (a?.dataBase64 || a?.dataUrl))
                                .slice(0, 4)
                                .map(a => ({ type: 'image_url', image_url: { url: String(a.dataBase64 || a.dataUrl) } }));
                            const aiRes = await fetch(endpoint, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${aiCfg.apiKey}` },
                                body: JSON.stringify({
                                    model: aiCfg.model || 'gpt-4o-mini',
                                    temperature: 0.2,
                                    max_tokens: 900,
                                    messages: [
                                        { role: 'system', content: 'Ты ИИ-инженер поддержки ODANT-WORK. Ответь JSON: {"category":"...","severity":"low|medium|high","rootCause":"...","engineerSummary":"...","preliminaryReply":"..."}' },
                                        { role: 'user', content: [{ type: 'text', text: `${body.text || ''}\n${JSON.stringify(body.techContext || {})}` }, ...imgParts] },
                                    ],
                                }),
                                signal: AbortSignal.timeout(30_000),
                            });
                            const data = await aiRes.json().catch(() => ({}));
                            const raw = String(data?.choices?.[0]?.message?.content || '').trim();
                            if (raw) {
                                const m = raw.match(/\{[\s\S]*\}/);
                                const parsed = m ? JSON.parse(m[0]) : { preliminaryReply: raw };
                                const t = store.state.tickets[created.ticket.ticketId];
                                if (t) {
                                    t.aiSummary = {
                                        status: 'done',
                                        category: parsed.category || 'Общий вопрос',
                                        severity: parsed.severity || 'medium',
                                        rootCause: parsed.rootCause || '',
                                        engineerSummary: parsed.engineerSummary || '',
                                        updatedAt: Date.now(),
                                    };
                                    if (aiCfg.autoReply && parsed.preliminaryReply) {
                                        t.messages.push({
                                            from: 'support',
                                            role: 'ai',
                                            isAi: true,
                                            author: 'Предварительный разбор ИИ',
                                            text: String(parsed.preliminaryReply),
                                            time: Date.now(),
                                        });
                                    }
                                    store._save();
                                }
                            }
                        }
                        catch { /* ignore background AI error */ }
                    }, 10).unref?.();
                }
                return sendJson(res, 200, { ok: true, ...created });
            }

            if (req.method === 'POST' && pathname === '/api/support/tickets/sync') {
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

            if (req.method === 'POST' && pathname.startsWith('/api/support/tickets/') && pathname.endsWith('/message')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/support/tickets/'.length, -'/message'.length));
                const body = await readJsonBody(req, 32 * 1024 * 1024);
                const verified = store.verifyTicketAccessKey(ticketId, body.ticketAccessKey);
                if (!verified)
                    return sendJson(res, 403, { error: 'Недействительный ключ доступа к тикету' });
                const ticket = store.addClientTicketMessage(ticketId, body);
                ticket.remote = remoteRelay.getSummary(ticketId);
                return sendJson(res, 200, { ok: true, ticket });
            }

            if (req.method === 'GET' && pathname.startsWith('/api/support/media/')) {
                const rest = pathname.slice('/api/support/media/'.length).split('/');
                if (rest.length !== 2)
                    return sendJson(res, 404, { error: 'Файл не найден' });
                const ticketId = decodeURIComponent(rest[0]);
                const fileName = decodeURIComponent(rest[1]);
                const tok = extractBearerToken(req, null, url);
                const accessKey = String(url.searchParams.get('key') || req.headers['x-ticket-key'] || '');
                const staff = tok ? store.getPortalStaffIdentity(tok) : null;
                const byKey = accessKey ? store.verifyTicketAccessKey(ticketId, accessKey) : null;
                const t = store.state.tickets[ticketId];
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
                return;
            }

            if (req.method === 'POST' && pathname.startsWith('/api/support/remote/') && pathname.endsWith('/client')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/support/remote/'.length, -'/client'.length));
                const body = await readJsonBody(req, 4 * 1024 * 1024);
                const verified = store.verifyTicketAccessKey(ticketId, body.ticketAccessKey);
                if (!verified)
                    return sendJson(res, 403, { error: 'Недействительный ключ доступа к тикету' });
                const remote = remoteRelay.handleClient(ticketId, body);
                return sendJson(res, 200, { ok: true, remote });
            }

            if (req.method === 'POST' && pathname.startsWith('/api/support/remote/') && pathname.endsWith('/operator')) {
                const ticketId = decodeURIComponent(pathname.slice('/api/support/remote/'.length, -'/operator'.length));
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const staff = store.getPortalStaffIdentity(tok);
                if (!staff)
                    return sendJson(res, 401, { error: 'Требуется авторизация поддержки' });
                const t = store.state.tickets[ticketId];
                if (!t || !store.canStaffAccessTicket(staff, t))
                    return sendJson(res, 403, { error: 'Нет доступа к обращению' });
                const remote = remoteRelay.handleOperator(ticketId, body, staff);
                return sendJson(res, 200, { ok: true, remote });
            }

            // 12. Авторизация и защищённое API панели администратора и службы поддержки (/admin)
            if (req.method === 'POST' && pathname === '/api/admin/login') {
                const body = await readJsonBody(req);
                try {
                    const session = store.loginAdmin(body);
                    return sendJson(res, 200, session);
                }
                catch (err) {
                    return sendJson(res, 401, { authenticated: false, error: err?.message || 'Ошибка авторизации администратора' });
                }
            }

            if (req.method === 'POST' && pathname === '/api/admin/logout') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                res.setHeader('Set-Cookie', 'odant_work_session=; Path=/; Max-Age=0; SameSite=Lax');
                return sendJson(res, 200, store.logoutAdmin(tok));
            }

            if (req.method === 'GET' && pathname === '/api/admin/me') {
                const tok = extractBearerToken(req, null, url);
                const identity = store.getPortalStaffIdentity(tok);
                if (!identity?.authenticated)
                    return sendJson(res, 401, { authenticated: false });
                return sendJson(res, 200, identity);
            }

            if (req.method === 'POST' && pathname === '/api/admin/users/role') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const targetRole = body.role ? String(body.role).toUpperCase() : (body.isAdmin !== false ? 'ADMIN' : 'CLIENT');
                const updated = store.setUserRole(body.userId || body.email, targetRole);
                return sendJson(res, 200, { ok: true, user: updated });
            }

            if (req.method === 'POST' && pathname === '/api/admin/clients/assign-support') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const updated = store.assignClientSupport(body.userId || body.email, body.supportIds || []);
                return sendJson(res, 200, { ok: true, user: updated });
            }

            if (req.method === 'GET' && pathname === '/api/admin/overview') {
                const tok = extractBearerToken(req, null, url);
                const staff = store.getPortalStaffIdentity(tok);
                if (!staff?.authenticated)
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора или поддержки (/admin)' });
                const ticketsWithRemote = store.listTicketsForStaff(staff).map(t => ({
                    ...t,
                    remote: remoteRelay.getSummary(t.ticketId),
                }));
                if (staff.role === 'SUPPORT') {
                    const assignedClients = store.listClientsForStaff(staff);
                    const allowedLicIds = new Set();
                    const assignedClientLics = [];
                    for (const c of assignedClients) {
                        for (const s of c.servers || []) {
                            allowedLicIds.add(s.licenseId);
                            assignedClientLics.push(s);
                        }
                    }
                    return sendJson(res, 200, {
                        role: 'SUPPORT',
                        staff,
                        counts: { tickets: ticketsWithRemote.length, licenses: assignedClientLics.length, users: assignedClients.length },
                        licenses: assignedClientLics,
                        tickets: ticketsWithRemote,
                        users: assignedClients,
                        supportStaff: [],
                        orders: [],
                        partners: [],
                        franchises: [],
                        reservations: [],
                        regions: [],
                        settings: null,
                    });
                }
                const allFranchises = store.listAllFranchises();
                const allUsers = store.listUsers();
                const supportStaff = allUsers
                    .filter(u => u.role === 'SUPPORT' || u.role === 'ADMIN')
                    .map(u => ({ userId: u.userId, email: u.email, name: u.name || u.email, role: u.role }));
                return sendJson(res, 200, {
                    role: 'ADMIN',
                    staff,
                    dataDir: store.dataDir,
                    counts: store.getStoreCounts(),
                    licenses: store.listLicenses(),
                    tickets: ticketsWithRemote,
                    orders: Object.values(store.state.orders).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
                    partners: store.listPartners(),
                    franchises: allFranchises,
                    reservations: allFranchises,
                    regions: store.listRegionsWithQuotas(),
                    users: allUsers,
                    supportStaff,
                    settings: store.getAdminSettingsSummary(),
                });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/smtp') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                _cachedTransporter = null;
                const settings = store.updateSmtpSettings(body);
                return sendJson(res, 200, { ok: true, settings });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/smtp/test') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const admSession = store.verifyAdminToken(tok);
                if (!admSession)
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const smtpCfg = store.getSmtpConfig();
                const targetEmail = String(body.to || admSession.email || smtpCfg.fromEmail || smtpCfg.user || '').trim();
                if (!targetEmail || !targetEmail.includes('@'))
                    return sendJson(res, 400, { error: 'Укажите Email для отправки тестового письма' });
                if (!options.skipEmailSend) {
                    _cachedTransporter = null;
                    await sendOtpEmail({ to: targetEmail, code: '000000', store, isTest: true });
                }
                return sendJson(res, 200, {
                    ok: true,
                    to: targetEmail,
                    message: `Тестовое письмо отправлено на ${targetEmail}`,
                });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/sms') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const settings = store.updateSmsSettings(body);
                return sendJson(res, 200, { ok: true, settings });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/sms/test') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const targetPhone = normalizePhone(body.phone || '');
                if (!targetPhone)
                    return sendJson(res, 400, { error: 'Укажите корректный номер телефона для проверки' });
                const smsCfg = store.getSmsConfig();
                if (!options.skipSmsSend) {
                    await sendHubOtpSms({
                        phone: targetPhone,
                        code: '000000',
                        ip: req.socket?.remoteAddress || '',
                        config: smsCfg,
                    });
                }
                return sendJson(res, 200, {
                    ok: true,
                    phone: targetPhone,
                    message: `Тестовое SMS отправлено на ${targetPhone}`,
                });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/yookassa') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const settings = store.updateYooKassaSettings(body);
                const rawYk = store._ensureSettingsObject().yookassa;
                yookassa.shopId = rawYk.shopId;
                yookassa.secretKey = rawYk.secretKey;
                yookassa.sendReceipt = Boolean(rawYk.sendReceipt);
                return sendJson(res, 200, { ok: true, settings });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/bots') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });

                const rawBots = store._ensureSettingsObject().bots;
                const nextTgToken = (body.telegramToken !== undefined && !isMaskedSecret(body.telegramToken))
                    ? String(body.telegramToken || '').trim()
                    : rawBots.telegramToken;
                const nextMaxToken = (body.maxToken !== undefined && !isMaskedSecret(body.maxToken))
                    ? String(body.maxToken || '').trim()
                    : rawBots.maxToken;

                let tgUsername = body.telegramUsername !== undefined
                    ? String(body.telegramUsername || '').trim().replace(/^@+/, '')
                    : rawBots.telegramUsername;
                let maxUsername = body.maxUsername !== undefined
                    ? String(body.maxUsername || '').trim().replace(/^@+/, '')
                    : rawBots.maxUsername;

                const fetchFn = options.fetchImpl || globalThis.fetch;
                if (nextTgToken && typeof fetchFn === 'function') {
                    try {
                        const r = await fetchFn(`https://api.telegram.org/bot${encodeURIComponent(nextTgToken)}/getMe`, {
                            signal: AbortSignal.timeout(5000),
                        });
                        if (r.ok) {
                            const j = await r.json().catch(() => ({}));
                            if (j?.result?.username) {
                                tgUsername = String(j.result.username).replace(/^@+/, '');
                            }
                        }
                    }
                    catch { /* офлайн или тестовый токен */ }
                }

                if (nextMaxToken && typeof fetchFn === 'function') {
                    try {
                        const r = await fetchFn(`https://botapi.max.ru/me?access_token=${encodeURIComponent(nextMaxToken)}`, {
                            headers: { 'Authorization': nextMaxToken },
                            signal: AbortSignal.timeout(5000),
                        });
                        if (r.ok) {
                            const j = await r.json().catch(() => ({}));
                            const uname = j?.username || j?.user?.username || (j?.user_id ? `id${j.user_id}_bot` : '');
                            if (uname) {
                                maxUsername = String(uname).replace(/^@+/, '');
                            }
                        }
                    }
                    catch { /* офлайн или тестовый токен */ }
                }

                const settings = store.updateBotsSettings({
                    telegramToken: body.telegramToken,
                    telegramUsername: tgUsername,
                    maxToken: body.maxToken,
                    maxUsername,
                });
                const updatedRawBots = store._ensureSettingsObject().bots;
                bots.telegramBotSecret = updatedRawBots.telegramToken;
                bots.maxBotSecret = updatedRawBots.maxToken;
                const webhookSync = await bots.syncWebhooks(reqOrigin).catch(() => ({}));
                return sendJson(res, 200, { ok: true, settings, webhookSync });
            }

            if (req.method === 'POST' && pathname === '/api/admin/bots/bind-code') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const issued = store.createAdminBotBindCode();
                return sendJson(res, 200, {
                    ok: true,
                    code: issued.code,
                    expiresAt: issued.expiresAt,
                    command: `/admin ${issued.code}`,
                });
            }

            if (req.method === 'POST' && pathname === '/api/admin/bots/admin-chats/add') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const adminChats = store.addAdminBotChat(body);
                return sendJson(res, 200, { ok: true, adminChats, settings: store.getAdminSettingsSummary() });
            }

            if (req.method === 'POST' && pathname === '/api/admin/bots/admin-chats/remove') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const adminChats = store.removeAdminBotChat(body);
                return sendJson(res, 200, { ok: true, adminChats, settings: store.getAdminSettingsSummary() });
            }

            if (req.method === 'POST' && pathname === '/api/admin/bots/test') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const adminChats = store.getAdminBotChats();
                if (!adminChats.length)
                    return sendJson(res, 400, { error: 'Сначала привяжите хотя бы один чат MAX или Telegram командой /admin <КОД>' });
                const record = await bots.notifyAdmins('test', {});
                return sendJson(res, 200, { ok: true, deliveries: record.deliveries });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/legal') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const settings = store.updateLegalSettings(body);
                return sendJson(res, 200, { ok: true, settings });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/support-node') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const origin = String(body.origin || '').trim();
                let card = { origin: '' };
                if (origin) {
                    const cardRes = await fetch(new URL('/.well-known/work-node', origin).toString(), { signal: AbortSignal.timeout(8000) });
                    if (!cardRes.ok)
                        return sendJson(res, 400, { error: `Узел не ответил карточкой /.well-known/work-node (HTTP ${cardRes.status})` });
                    card = await cardRes.json();
                    card.origin = new URL(origin).origin;
                }
                const supportNode = store.setCentralSupportNode(card);
                return sendJson(res, 200, { ok: true, supportNode, settings: store.getAdminSettingsSummary() });
            }

            if (req.method === 'POST' && pathname === '/api/admin/settings/support-ai') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                return sendJson(res, 200, { ok: true, settings: store.updateSupportAiSettings(body) });
            }

            if (req.method === 'POST' && pathname.startsWith('/api/admin/partners/') && pathname.endsWith('/support-node')) {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const partnerId = decodeURIComponent(pathname.slice('/api/admin/partners/'.length, -'/support-node'.length));
                const origin = String(body.origin || '').trim();
                let card = { origin: '' };
                if (origin) {
                    const cardRes = await fetch(new URL('/.well-known/work-node', origin).toString(), { signal: AbortSignal.timeout(8000) });
                    if (!cardRes.ok)
                        return sendJson(res, 400, { error: `Узел не ответил карточкой /.well-known/work-node (HTTP ${cardRes.status})` });
                    card = await cardRes.json();
                    card.origin = new URL(origin).origin;
                }
                const partner = store.setPartnerSupportNode(partnerId, card);
                return sendJson(res, 200, { ok: true, partner });
            }

            if (req.method === 'GET' && pathname === '/api/admin/backup/export') {
                const tok = extractBearerToken(req, null, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const bundle = store.exportBackupBundle();
                const dayStr = new Date().toISOString().slice(0, 10);
                const body = JSON.stringify(bundle, null, 2);
                res.writeHead(200, {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Disposition': `attachment; filename="odant-work-license-backup-${dayStr}.json"`,
                    'Access-Control-Allow-Origin': '*',
                });
                res.end(body);
                return;
            }

            if (req.method === 'POST' && pathname === '/api/admin/backup/import') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const result = store.importBackupBundle(body.backup || body, { mode: body.mode || 'merge' });
                return sendJson(res, 200, result);
            }

            if (req.method === 'POST' && pathname === '/api/admin/backup/recover') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора (/admin)' });
                const result = store.recoverFromExternalLocations({ extraSearchRoots: body.extraSearchRoots || [] });
                return sendJson(res, 200, result);
            }

            if (req.method === 'POST' && pathname === '/api/admin/servers/manage') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const server = store.adminManageServer(body);
                if (body.baseActivated !== undefined || Number(body.addonSeats) > 0) {
                    await bots?.notifyAdmins('license_issued', { license: server, source: 'Ручное управление в /admin' }).catch(() => {});
                }
                return sendJson(res, 200, { ok: true, server });
            }

            if (req.method === 'POST' && pathname === '/api/admin/franchises/manage') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const result = store.adminManageFranchise(body.reservationId, body);
                if (result?.action === 'activate' || result?.action === 'update_discount') {
                    await bots?.notifyAdmins('franchise_activated', {
                        reservation: result.franchise,
                        partner: result.partner,
                        source: 'Ручное управление в /admin',
                    }).catch(() => {});
                }
                else if (body.action === 'revoke' || body.action === 'cancel') {
                    const fr = store.getFranchiseSummary(body.reservationId) || { reservationId: body.reservationId };
                    await bots?.notifyAdmins('franchise_canceled', { franchise: fr }).catch(() => {});
                }
                return sendJson(res, 200, result);
            }

            if (req.method === 'POST' && pathname === '/api/admin/franchises/confirm-installment') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const result = store.adminConfirmFranchiseInstallment(body.reservationId, body);
                if (result?.reservation) {
                    await bots?.notifyAdmins('payment_received', { order: result.order, source: 'Подтверждено администратором' }).catch(() => {});
                    await bots?.notifyAdmins('franchise_activated', {
                        reservation: result.reservation,
                        partner: result.partner || null,
                        source: 'Ручное зачисление в /admin',
                    }).catch(() => {});
                }
                return sendJson(res, 200, { ok: true, ...result });
            }

            if (req.method === 'POST' && pathname === '/api/admin/franchises/cancel') {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const frBefore = store.getFranchiseSummary(body.reservationId) || { reservationId: body.reservationId };
                const result = store.cancelFranchiseReservation(body.reservationId, { byAdmin: true });
                await bots?.notifyAdmins('franchise_canceled', { franchise: frBefore }).catch(() => {});
                return sendJson(res, 200, result);
            }

            if (req.method === 'POST' && pathname.startsWith('/api/admin/orders/') && pathname.endsWith('/cancel')) {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const orderId = decodeURIComponent(pathname.slice('/api/admin/orders/'.length, -'/cancel'.length));
                return sendJson(res, 200, store.cancelOrder(orderId));
            }

            if (req.method === 'POST' && pathname.startsWith('/api/admin/orders/') && pathname.endsWith('/confirm-invoice')) {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const orderId = decodeURIComponent(pathname.slice('/api/admin/orders/'.length, -'/confirm-invoice'.length));
                const confirmed = store.confirmInvoicePayment(orderId, body);
                await bots?.notifyAdmins('payment_received', { order: confirmed.order, source: 'Подтверждение оплаты счёта в /admin' }).catch(() => {});
                if (confirmed?.license) {
                    await bots?.notifyLicenseOrderPaid(confirmed.order, confirmed.license).catch(() => {});
                    await bots?.notifyAdmins('license_issued', { license: confirmed.license, source: 'Оплата счёта в /admin' }).catch(() => {});
                }
                else if (confirmed?.reservation) {
                    await bots?.notifyAdmins('franchise_activated', {
                        reservation: confirmed.reservation,
                        partner: confirmed.partner || null,
                        source: 'Оплата счёта в /admin',
                    }).catch(() => {});
                }
                return sendJson(res, 200, confirmed);
            }

            if (req.method === 'POST' && pathname.startsWith('/api/admin/tickets/') && pathname.endsWith('/take')) {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const staff = store.getPortalStaffIdentity(tok);
                if (!staff)
                    return sendJson(res, 401, { error: 'Требуется авторизация поддержки' });
                const ticketId = decodeURIComponent(pathname.slice('/api/admin/tickets/'.length, -'/take'.length));
                const existingT = store.state.tickets[ticketId];
                if (!existingT || !store.canStaffAccessTicket(staff, existingT))
                    return sendJson(res, 403, { error: 'Нет доступа к обращению' });
                const updated = store.takeTicketInWork(ticketId, {
                    engineerId: staff.userId || '',
                    engineerName: body.engineerName || staff.name || staff.login || 'Инженер поддержки ODANT',
                });
                updated.remote = remoteRelay.getSummary(ticketId);
                return sendJson(res, 200, updated);
            }

            if (req.method === 'POST' && pathname.startsWith('/api/admin/tickets/') && pathname.endsWith('/assign')) {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                if (!store.verifyAdminToken(tok))
                    return sendJson(res, 401, { error: 'Требуется авторизация администратора' });
                const ticketId = decodeURIComponent(pathname.slice('/api/admin/tickets/'.length, -'/assign'.length));
                const updated = store.assignTicketSupport(ticketId, body.supportUserId || '');
                updated.remote = remoteRelay.getSummary(ticketId);
                return sendJson(res, 200, updated);
            }

            if (req.method === 'POST' && pathname.startsWith('/api/admin/tickets/') && pathname.endsWith('/reply')) {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const staff = store.getPortalStaffIdentity(tok);
                if (!staff)
                    return sendJson(res, 401, { error: 'Требуется авторизация поддержки' });
                const ticketId = decodeURIComponent(pathname.slice('/api/admin/tickets/'.length, -'/reply'.length));
                const existingT = store.state.tickets[ticketId];
                if (!existingT || !store.canStaffAccessTicket(staff, existingT))
                    return sendJson(res, 403, { error: 'Нет доступа к обращению' });
                const updated = store.replyToTicket(ticketId, {
                    engineerId: staff.userId || '',
                    engineerName: body.engineerName || staff.name || staff.login || 'Инженер поддержки ODANT',
                    text: body.text || '',
                });
                if (updated.channel && updated.channel !== 'work')
                    await bots.deliverEngineerReply(updated);
                updated.remote = remoteRelay.getSummary(ticketId);
                return sendJson(res, 200, updated);
            }

            if (req.method === 'POST' && pathname.startsWith('/api/admin/tickets/') && pathname.endsWith('/close')) {
                const body = await readJsonBody(req);
                const tok = extractBearerToken(req, body, url);
                const staff = store.getPortalStaffIdentity(tok);
                if (!staff)
                    return sendJson(res, 401, { error: 'Требуется авторизация поддержки' });
                const ticketId = decodeURIComponent(pathname.slice('/api/admin/tickets/'.length, -'/close'.length));
                const existingT = store.state.tickets[ticketId];
                if (!existingT || !store.canStaffAccessTicket(staff, existingT))
                    return sendJson(res, 403, { error: 'Нет доступа к обращению' });
                return sendJson(res, 200, store.closeTicket(ticketId));
            }

            return sendJson(res, 404, { error: 'Not Found', path: pathname });
        }
        catch (err) {
            const status = Number(err?.statusCode) || 400;
            return sendJson(res, status, { error: err?.message || String(err), ...(err?.code ? { code: err.code } : {}) });
        }
    }

    return {
        store,
        yookassa,
        bots,
        agent,
        handler,
        listen(port = Number(process.env.PORT || 8020), host = '0.0.0.0') {
            const server = http.createServer(handler);
            return new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, host, () => {
                    if (!process.env.NODE_TEST_CONTEXT && (bots.telegramBotSecret || bots.maxBotSecret)) {
                        const pub = String(options.publicOrigin || process.env.PUBLIC_ORIGIN || '').trim();
                        if (/^https:\/\/[^/]+/i.test(pub) && !/localhost|127\.0\.0\.1/i.test(pub) && process.env.WORK_BOTS_POLLING !== '1') {
                            bots.syncWebhooks(pub).catch(() => {});
                        }
                        if (process.env.WORK_BOTS_POLLING === '1' || !pub || /localhost|127\.0\.0\.1/i.test(pub)) {
                            bots.startPolling();
                        }
                    }
                    server.once('close', () => bots.stopPolling?.());
                    resolve(server);
                });
            });
        },
    };
}
