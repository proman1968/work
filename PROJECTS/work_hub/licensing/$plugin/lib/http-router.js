/**
 * HTTP-роутер хозяйского плагина `PLUGINS/work-support` (домены `work.odant.org` и `support.odant.org`).
 *
 * Обслуживает полный боевой контур `license-server`:
 *  - публичный лендинг (`handlers/pages/landing/index.html`) и статику `assets/*`;
 *  - каталог, оферту, расчёт стоимости (`/api/catalog`, `/api/oferta`, `/api/quote`);
 *  - личный кабинет и авторизацию (`/api/auth/*`, `/api/cabinet/*`);
 *  - лицензии и синхронизацию (`/api/license/*`), каталог сети (`/api/network/*`);
 *  - заказы, ЮKassa, счета юрлиц и пополнение `work-wallet` (`/api/orders/*`, `/api/payments/yookassa/webhook`, `/pay/sandbox/:orderId`);
 *  - партнёров и франшизу (`/api/partners/*`);
 *  - поддержку, тикеты, ботов MAX/Telegram/VK и удалённый релей (`/api/support/*`, `/api/tickets/*`, `/api/bots/*`, `/api/remote-relay/*`);
 *  - публичный ИИ-чат `/api/agent/chat` через штатную ИИ-модель WORK (вместо rule-based `agent.js`).
 *
 * Отдельная HTML-админка `/admin` удалена — управление ведётся через штатные формы и классы данных WORK.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    PAK_PRODUCT,
    BASE_LICENSE_PRODUCT,
    ADDITIONAL_PRODUCTS,
    SLA_TIERS,
    SEAT_VOLUME_DISCOUNTS,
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
import { LicenseStore } from './store.js';
import { YooKassaService } from './yookassa.js';
import { SupportBotsHub } from './bots.js';
import { RemoteSupportRelay } from './remote-relay.js';
import { renderLandingPage, renderSandboxPaymentPage } from './landing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// В проекте WORK HUB статика лендинга принадлежит отдельному плагину landing.
const LANDING_DIR = path.resolve(__dirname, '..', '..', '..', 'landing', '$plugin', 'handlers', 'pages', 'landing');
const ASSETS_DIR = path.join(LANDING_DIR, 'assets');
const AGENT_MD_FILE = path.resolve(__dirname, '..', 'ai', 'AGENT.md');

const STATIC_ASSETS = Object.freeze({
    '/favicon.ico': { file: 'odant-logo.png', type: 'image/png' },
    '/assets/odant-logo.png': { file: 'odant-logo.png', type: 'image/png' },
    '/assets/landing.css': { file: 'landing.css', type: 'text/css; charset=utf-8' },
    '/assets/landing.js': { file: 'landing.js', type: 'application/javascript; charset=utf-8' },
    '/assets/russia-regions.json': { file: 'russia-regions.json', type: 'application/json; charset=utf-8' },
    '/assets/ODANT-WORK-presentation.html': { file: 'ODANT-WORK-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-presentation.pdf': { file: 'ODANT-WORK-presentation.pdf', type: 'application/pdf' },
    '/assets/ODANT-WORK-investors-presentation.html': { file: 'ODANT-WORK-investors-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-investors-presentation.pdf': { file: 'ODANT-WORK-investors-presentation.pdf', type: 'application/pdf' },
    '/assets/ODANT-WORK-franchise-presentation.html': { file: 'ODANT-WORK-franchise-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-franchise-presentation.pdf': { file: 'ODANT-WORK-franchise-presentation.pdf', type: 'application/pdf' },
    '/assets/ODANT-WORK-clients-presentation.html': { file: 'ODANT-WORK-clients-presentation.html', type: 'text/html; charset=utf-8' },
    '/assets/ODANT-WORK-clients-presentation.pdf': { file: 'ODANT-WORK-clients-presentation.pdf', type: 'application/pdf' },
});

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

function extractBearer(req, body = {}, url = null) {
    const auth = String(req.headers.authorization || '').trim();
    if (auth.toLowerCase().startsWith('bearer '))
        return auth.slice(7).trim();
    if (body?.sessionToken)
        return String(body.sessionToken).trim();
    if (url?.searchParams?.get('token'))
        return String(url.searchParams.get('token')).trim();
    return '';
}

/**
 * Ответ на вопрос посетителя через штатную активную чат-модель WORK (замена rule-based `agent.js`).
 */
async function answerViaWorkAiAgent(question = '', context = {}) {
    try {
        const agentMod = await import('../../../../../sources/modules/agent/index.js');
        const avail = await agentMod.getAiAvailability();
        if (!avail?.available || !avail.defaultModel) {
            return {
                ok: true,
                aiAvailable: false,
                reply: 'ИИ-консультант на сервере поддержки сейчас ожидает подключения модели. Оставьте обращение в разделе «Поддержка» или напишите на support@odant.org — мы обязательно ответим.',
            };
        }
        const mItem = await globalThis.WORK?.get_item?.(avail.defaultModel).catch(() => null);
        if (!mItem || typeof mItem.streamChat !== 'function') {
            return {
                ok: true,
                aiAvailable: false,
                reply: 'Консультант временно недоступен. Пожалуйста, оставьте обращение в поддержку.',
            };
        }
        const basePrompt = fs.existsSync(AGENT_MD_FILE) ? fs.readFileSync(AGENT_MD_FILE, 'utf-8') : '';
        const sysPrompt = `${basePrompt}\n\nКонтекст платформы: ПАК ODANT-WORK (${PAK_PRODUCT.price} ₽), базовая лицензия (${BASE_LICENSE_PRODUCT.price} ₽), тарифы SLA: Start / Business / Enterprise. Отвечай кратко, по-русски и по фактам.`;
        const chunks = [];
        for await (const ch of mItem.streamChat({
            system: sysPrompt,
            messages: [{ role: 'user', content: String(question || '').slice(0, 4000) }],
            maxTokens: 900,
            temperature: 0.3,
        })) {
            if (typeof ch === 'string') chunks.push(ch);
            else if (ch?.text) chunks.push(ch.text);
            else if (ch?.delta) chunks.push(ch.delta);
        }
        return {
            ok: true,
            aiAvailable: true,
            model: mItem.DATA?.label || mItem.id || avail.defaultModel,
            reply: chunks.join('').trim() || 'Уточните ваш вопрос, пожалуйста.',
        };
    }
    catch (err) {
        return {
            ok: true,
            aiAvailable: false,
            reply: `Не удалось получить ответ консультанта (${err?.message || 'ошибка'}). Напишите на support@odant.org.`,
        };
    }
}

/**
 * Создать экземпляр серверного движка `work-support`.
 */
export function createWorkSupportHub({
    dataDir,
    publicOrigin = 'https://work.odant.org',
    supportOrigin = 'https://license.odant.org',
    onWalletTopupPaid = null,
    yookassa = {},
} = {}) {
    if (!dataDir)
        throw new Error('Не указана директория хранения work-support (dataDir)');
    fs.mkdirSync(dataDir, { recursive: true });

    const store = new LicenseStore({
        dataDir,
        publicOrigin,
    });
    const yk = new YooKassaService({
        store,
        shopId: yookassa.shopId || store.getPortalSettings?.()?.yookassa?.shopId || process.env.YOOKASSA_SHOP_ID || '',
        secretKey: yookassa.secretKey || store.getPortalSettings?.()?.yookassa?.secretKey || process.env.YOOKASSA_SECRET_KEY || '',
        publicOrigin,
    });
    const bots = new SupportBotsHub({ store });
    const remoteRelay = new RemoteSupportRelay();

    /** Проверить, является ли оплаченный заказ пополнением `work-wallet`, и зачислить в `work-market`. */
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

    /** Создать заказ на пополнение `work-wallet` через ЮKassa или счёт юрлица. */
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

    /** Подтвердить оплату заказа (ЮKassa webhook, песочница или ручное подтверждение счёта боссом). */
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

    /** Главный HTTP-роутер для `work.odant.org` и `support.odant.org`. */
    async function handleHttpRequest(req, res) {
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
        const url = new URL(req.url || '/', `https://${hostHeader}`);
        const pathname = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/';

        try {
            // 1. Публичный лендинг, личный кабинет и статика
            if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html' || pathname === '/landing' || pathname === '/cabinet')) {
                const html = renderLandingPage({ publicOrigin });
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
                res.end(method === 'HEAD' ? '' : html);
                return true;
            }
            if ((method === 'GET' || method === 'HEAD') && STATIC_ASSETS[pathname]) {
                const asset = STATIC_ASSETS[pathname];
                const full = path.join(ASSETS_DIR, asset.file);
                if (!fs.existsSync(full)) {
                    sendJson(res, 404, { error: 'Файл не найден' });
                    return true;
                }
                const buf = fs.readFileSync(full);
                res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': String(buf.length) });
                res.end(method === 'HEAD' ? '' : buf);
                return true;
            }

            // 2. Каталог, оферта и расчёт стоимости
            if (method === 'GET' && pathname === '/api/catalog') {
                return sendJson(res, 200, {
                    ok: true,
                    publicOrigin,
                    supportOrigin,
                    pak: PAK_PRODUCT,
                    baseLicense: BASE_LICENSE_PRODUCT,
                    additionalProducts: ADDITIONAL_PRODUCTS,
                    slaTiers: SLA_TIERS,
                    seatVolumeDiscounts: SEAT_VOLUME_DISCOUNTS,
                    franchiseProgram: FRANCHISE_PROGRAM,
                    regions: REGIONS_CATALOG,
                    trainingTracks: PARTNER_TRAINING_TRACKS,
                });
            }
            if (method === 'GET' && pathname === '/api/oferta') {
                return sendJson(res, 200, { ok: true, oferta: PUBLIC_OFERTA });
            }
            if (method === 'POST' && pathname === '/api/quote') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, { ok: true, quote: calculateOrderQuote(body) });
            }

            // 3. Авторизация и личный кабинет
            if (method === 'POST' && pathname === '/api/auth/send-code') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await store.sendVerificationCode(body));
            }
            if (method === 'POST' && pathname === '/api/auth/verify-code') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, store.verifyCode(body));
            }
            if (method === 'POST' && pathname === '/api/auth/register') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await store.registerUser(body));
            }
            if (method === 'POST' && pathname === '/api/auth/login') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, store.loginUser(body));
            }
            if (method === 'POST' && pathname === '/api/auth/logout') {
                const body = await readJsonBody(req);
                const tok = extractBearer(req, body, url);
                if (tok && typeof store.logoutUser === 'function')
                    store.logoutUser(tok);
                return sendJson(res, 200, { ok: true });
            }
            if (method === 'GET' && pathname === '/api/auth/me') {
                const tok = extractBearer(req, {}, url);
                const me = store.getCabinetProfile?.(tok) || store.verifyUserSession?.(tok);
                if (!me)
                    return sendJson(res, 401, { error: 'Требуется вход в личный кабинет' });
                return sendJson(res, 200, { ok: true, ...me });
            }
            if (method === 'POST' && pathname === '/api/cabinet/token') {
                const body = await readJsonBody(req);
                const tok = extractBearer(req, body, url);
                const user = store.verifyUserSession(tok);
                if (!user)
                    return sendJson(res, 401, { error: 'Требуется вход в личный кабинет' });
                return sendJson(res, 200, store.generateUserHubToken(user.accountId || user.id, {
                    hubUrl: supportOrigin,
                }));
            }

            // 4. Лицензии и синхронизация клиентских WORK (работает на support.odant.org и work.odant.org)
            if (method === 'POST' && pathname === '/api/license/sync') {
                const body = await readJsonBody(req);
                const result = store.syncLicense(body);
                return sendJson(res, 200, { ...result, canonicalHubUrl: supportOrigin });
            }
            if (method === 'POST' && pathname === '/api/license/sync-by-token') {
                const body = await readJsonBody(req);
                const result = store.syncByOwnerToken(body);
                return sendJson(res, 200, { ...result, canonicalHubUrl: supportOrigin });
            }
            if (method === 'POST' && pathname === '/api/license/send-login-code') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await store.sendClientLoginCode(body));
            }
            if (method === 'POST' && pathname === '/api/license/send-system-email') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await store.sendClientSystemEmail(body));
            }
            if (method === 'GET' && pathname.startsWith('/api/license/')) {
                const licId = decodeURIComponent(pathname.slice('/api/license/'.length));
                const lic = store.getLicense?.(licId) || store.state?.licenses?.[licId];
                if (!lic)
                    return sendJson(res, 404, { error: 'Лицензия не найдена' });
                return sendJson(res, 200, { ok: true, license: lic });
            }

            // 5. Заказы, ЮKassa, песочница и пополнение work-wallet
            if (method === 'POST' && pathname === '/api/orders/wallet-topup') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await createWalletTopupCheckout(body));
            }
            if (method === 'POST' && pathname === '/api/orders/checkout') {
                const body = await readJsonBody(req);
                const tok = extractBearer(req, body, url);
                const user = tok ? store.verifyUserSession?.(tok) : null;
                const created = store.createOrder({ ...body, accountId: body.accountId || user?.accountId || user?.id || '' });
                let payment = null;
                if ((created.order?.paymentMethod || 'yookassa') === 'yookassa') {
                    payment = await yk.createPaymentForOrder(created.order);
                    created.order.paymentId = payment.paymentId || payment.id || '';
                    created.order.confirmationUrl = payment.confirmationUrl || '';
                    store.save?.();
                }
                return sendJson(res, 200, { ok: true, ...created, payment });
            }
            if (method === 'GET' && pathname.startsWith('/pay/sandbox/')) {
                const orderId = decodeURIComponent(pathname.slice('/pay/sandbox/'.length));
                const order = store.state?.orders?.[orderId];
                if (!order)
                    return sendHtml(res, 404, '<h1>Заказ не найден</h1>');
                return sendHtml(res, 200, renderSandboxPaymentPage(order));
            }
            if (method === 'POST' && pathname === '/api/payments/yookassa/webhook') {
                const body = await readJsonBody(req);
                const event = String(body.event || '');
                const obj = body.object || {};
                const orderId = String(obj?.metadata?.orderId || body.orderId || '').trim();
                if (!orderId)
                    return sendJson(res, 400, { error: 'Не указан orderId' });
                if (event === 'payment.succeeded' || body.sandboxApprove === true) {
                    const done = await completeOrderPayment(orderId, { paymentId: obj.id || '' });
                    return sendJson(res, 200, done);
                }
                if (event === 'payment.canceled') {
                    if (store.state?.orders?.[orderId]) {
                        store.state.orders[orderId].status = 'canceled';
                        store.save?.();
                    }
                    return sendJson(res, 200, { ok: true, status: 'canceled' });
                }
                return sendJson(res, 200, { ok: true, ignored: true });
            }

            // 6. Каталог сети серверов (публичный поиск и публикация)
            if (method === 'GET' && pathname === '/api/network/servers') {
                const q = {
                    query: url.searchParams.get('query') || url.searchParams.get('q') || '',
                    token: extractBearer(req, {}, url),
                    licenseId: url.searchParams.get('licenseId') || '',
                    nodeFingerprint: url.searchParams.get('nodeFingerprint') || '',
                    hwid: url.searchParams.get('hwid') || '',
                };
                if (typeof store.searchNetworkServers === 'function')
                    return sendJson(res, 200, { ok: true, ...store.searchNetworkServers(q) });
                return sendJson(res, 200, { ok: true, servers: Object.values(store.state?.networkServers || store.state?.servers || {}) });
            }
            if (method === 'POST' && pathname === '/api/network/publish') {
                const body = await readJsonBody(req);
                if (typeof store.updateServerNetwork === 'function')
                    return sendJson(res, 200, store.updateServerNetwork(body));
                return sendJson(res, 501, { ok: false, error: 'Реестр сети недоступен в этом экземпляре' });
            }

            // 7. Партнёры и расчёт франшизы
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

            // 8. Боты MAX / Telegram / VK и удалённый релей
            if (method === 'POST' && pathname === '/api/bots/telegram/webhook') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await bots.handleTelegramWebhook(body));
            }
            if (method === 'POST' && pathname === '/api/bots/max/webhook') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await bots.handleMaxWebhook(body));
            }
            if (method === 'POST' && pathname === '/api/bots/vk/webhook') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await bots.handleVkWebhook(body));
            }
            if (pathname.startsWith('/api/remote-relay/')) {
                const body = method === 'POST' ? await readJsonBody(req) : {};
                return sendJson(res, 200, {
                    ok: true,
                    summary: remoteRelay.getSummary(String(body.ticketId || url.searchParams.get('ticketId') || '')),
                });
            }

            // 9. Публичный ИИ-чат через штатного ИИ-агента WORK (вместо rule-based agent.js)
            if (method === 'POST' && pathname === '/api/agent/chat') {
                const body = await readJsonBody(req);
                return sendJson(res, 200, await answerViaWorkAiAgent(body.message || body.prompt || '', body));
            }

            // 10. Поддержка и тикеты
            if (method === 'POST' && pathname === '/api/support/tickets') {
                const body = await readJsonBody(req);
                const created = store.createTicket(body);
                return sendJson(res, 200, { ok: true, ticket: created });
            }

            return sendJson(res, 404, { ok: false, error: `Маршрут work-support не найден: ${method} ${pathname}` });
        }
        catch (err) {
            const status = err?.status || 400;
            return sendJson(res, status, { ok: false, error: String(err?.message || err) });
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
