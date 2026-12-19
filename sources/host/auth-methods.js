import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { DEV_MODE, HOST, CHALLENGE_TTL_MS } from './config.js';
import { getMailer } from './mail.js';
import * as CORE from '../server/index.js';
import { $server } from '../server/server.js';
import { notifyUserOnline } from './websocket.js';
import { audit } from '../server/access/audit.js';
import { inspectInvite, consumeInvite } from '../server/access/invites.js';
import { assertWorkplaceAvailableForLogin, sendLoginCodeViaLicenseHub } from '../modules/license/index.js';
import { normalizeScopePath, nodeKindOf, issueNodeToken, listNodeTokens, revokeNodeToken, listUserTokens } from '../modules/mcp/tokens.js';
import {
    normalizePhone,
    uidOfPhone,
    hasLocalSmsGateway,
    sendViaSmsProvider,
    sendPhoneCodeViaMessenger,
} from './sms.js';

const REGISTER_CODE_TTL_MS = 10 * 60 * 1000;
const REGISTER_MAX_ATTEMPTS = 5;
const REGISTER_START_INTERVAL_MS = 30 * 1000;
const REGISTER_STARTS_PER_HOUR = 5;
const MAX_ICON_BYTES = 512 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UID_RE = /^[0-9A-F]{16}$/;
const sysSession = () => ({ $user: globalThis.WORK });

/** Незавершённые входы: challengeId → { value, uid, expiresAt }. Одноразовые, со сроком. */
const pendingLogins = new Map();

/** Одноразовые challenge для обращения отключённых пользователей. */
const pendingAppeals = new Map();

/** Последние обращения отключённых пользователей (rate-limit 1 раз в час). */
const appealsByUid = new Map();

/** Незавершённые привязки телефона в профиле: key → { uid, phone, code, at, attempts }. */
const pendingPhoneBinds = new Map();

/** Незавершённые регистрации (до проверки кода): registrationId → { id, uid, email, phone, contactType, code, at, attempts }. */
const pendingRegistrations = new Map();

/** Подтверждённые кодом регистрации (ожидание подписи ключа): registrationId → credentials. */
const pendingVerifiedRegistrations = new Map();

function prunePendingRegistrations(now = Date.now()) {
    for (const [id, r] of pendingRegistrations)
        if (!r?.at || now - r.at > REGISTER_CODE_TTL_MS)
            pendingRegistrations.delete(id);
    for (const [id, c] of pendingVerifiedRegistrations)
        if (!c?.at || now - c.at > REGISTER_CODE_TTL_MS)
            pendingVerifiedRegistrations.delete(id);
}

/** Отправки кода по адресу: защита от почтовой бомбардировки и перебора. */
const startsByEmail = new Map();

/**
 * uid пользователя = первые 16 hex SHA-256 от email (как на клиенте, user-profile.js).
 * Привязка uid к адресу: код подтверждения уходит владельцу адреса, поэтому
 * зарегистрировать ключ на чужой uid нельзя.
 */
export function uidOfEmail(email) {
    return crypto.createHash('sha256').update(String(email), 'utf8').digest('hex').slice(0, 16).toUpperCase();
}

export { uidOfPhone, normalizePhone };

async function findUserByPhone(serverObj, normPhone) {
    if (!normPhone)
        return null;
    try {
        const usersRoot = await (serverObj?.$users || globalThis.WORK?.$users);
        const list = await usersRoot?.items;
        for (const u of (Array.isArray(list) ? list : [])) {
            if (!u)
                continue;
            await u.init?.catch?.(() => {});
            const p = normalizePhone(u.DATA?.phone || '');
            if (p && p === normPhone && u.DATA?.phoneVerified !== false)
                return u;
        }
    }
    catch { /* ignore */ }
    return null;
}

async function resolveUidForPhone(serverObj, normPhone) {
    const existing = await findUserByPhone(serverObj, normPhone);
    if (existing?.id)
        return { uid: String(existing.id).toUpperCase(), existing };
    return { uid: uidOfPhone(normPhone), existing: null };
}

async function assertNotDisabledUser(serverObj, uid) {
    if (!uid)
        return null;
    try {
        const usersRoot = await (serverObj?.$users || globalThis.WORK?.$users);
        const node = await usersRoot?.get_item?.('//' + uid).catch(() => null);
        if (node) {
            node.reset?.();
            await node.init?.catch?.(() => {});
            if (typeof node._ownUserEnabledSync === 'function' && !node._ownUserEnabledSync())
                throw new Error('Учётная запись отключена администратором');
        }
        return node;
    }
    catch (err) {
        if (/отключена администратором/i.test(String(err?.message || '')))
            throw err;
        return null;
    }
}

function throttleStart(session, email) {
    const now = Date.now();
    if (session.registration?.at && now - session.registration.at < REGISTER_START_INTERVAL_MS)
        throw new Error('Код уже отправлен, повторите через 30 секунд');
    const key = String(email).trim().toLowerCase();
    const list = (startsByEmail.get(key) || []).filter(t => now - t < 3600_000);
    if (list.length >= REGISTER_STARTS_PER_HOUR)
        throw new Error('Слишком много запросов кода для этого адреса, попробуйте позже');
    list.push(now);
    startsByEmail.set(key, list);
}

function sameCode(a, b) {
    const x = Buffer.from(String(a ?? ''));
    const y = Buffer.from(String(b ?? ''));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** uid вошедшего пользователя; сессия MCP (эфемерная) токены выпускать не может. */
function mcpUser(params = {}) {
    const s = params.session;
    if (!s?.uid || s.ephemeral || s.principal?.kind !== 'user')
        throw new Error('Доступ запрещён');
    return s.uid;
}

/** WORK-путь личного кабинета пользователя (по данным корня, без жёсткого имени ветки). */
function userNodePath(uid) {
    const usersRel = String(globalThis.WORK?.DATA?.users || 'USERS').replace(/^\/+/, '');
    return '/' + usersRel + '/' + uid;
}

/** Параметры запроса токенов: post (JSON) или query. */
function mcpTokenParams(params = {}) {
    const post = params?.post && typeof params.post === 'object' && !Array.isArray(params.post)
        ? params.post
        : (() => {
            if (typeof params?.post === 'string' && params.post.trim()) {
                try { return JSON.parse(params.post); } catch { /* ignore */ }
            }
            return {};
        })();
    return {
        nodePath: post.nodePath ?? params.nodePath ?? post.scopePath ?? params.scopePath ?? '',
        label: post.label ?? params.label,
        days: post.days ?? params.days,
        readonly: post.readonly ?? params.readonly,
        allowRemote: post.allowRemote ?? params.allowRemote,
        id: post.id ?? params.id,
        all: post.all ?? params.all,
        mine: post.mine ?? params.mine,
    };
}

/** Найти узел для токенов MCP и проверить, что это узел структуры. */
async function resolveTokenNode(rawNode, uid) {
    const scope = normalizeScopePath(rawNode || userNodePath(uid));
    if (scope == null)
        throw new Error('область токена: недопустимый WORK-путь');
    await globalThis.WORK?.init?.catch?.(() => {});
    const node = scope === '/' ? globalThis.WORK : await globalThis.WORK?.get_item?.(scope).catch(() => null);
    if (!node || Array.isArray(node))
        throw new Error('область токена не найдена: ' + scope);
    const kind = nodeKindOf(node);
    if (!kind)
        throw new Error('токены MCP можно выпускать только на узле структуры (сервер, проект, роль, пользователь)');
    return { scope, node, kind };
}

/** Может ли пользователь управлять токенами узла: постоянный USER узла (без заместителей) или вышестоящий BOSS. */
async function isTokenNodeManager(node, params, uid, kind) {
    if (!node || !uid)
        return false;
    if (kind === 'user') {
        if (String(node.id || '') === uid)
            return true;
    }
    else {
        const eff = await node.effectiveOwner?.().catch(() => null);
        if (eff?.uid && eff.uid === uid)
            return true;
    }
    try {
        const { assertRealBoss } = await import('../server/class/archive.js');
        await assertRealBoss(node, params);
        return true;
    }
    catch {
        return false;
    }
}

async function requireTokenNodeManager(node, params, uid, kind) {
    if (await isTokenNodeManager(node, params, uid, kind))
        return true;
    throw new Error('Доступ запрещён: управлять токенами узла может только владелец узла (USER) или вышестоящий руководитель');
}

/** Подставить человекочитаемое имя выпустившего токен пользователя. */
async function withIssuerLabels(list) {
    const cache = new Map();
    const labelOf = async (uid) => {
        if (!uid)
            return '';
        if (cache.has(uid))
            return cache.get(uid);
        let name = uid;
        try {
            const u = await globalThis.WORK?.get_item?.(userNodePath(uid));
            name = u?.DATA?.label || u?.label || uid;
        }
        catch { /* оставляем uid */ }
        cache.set(uid, name);
        return name;
    };
    const out = [];
    for (const t of (Array.isArray(list) ? list : []))
        out.push(t?.uid ? { ...t, issuerLabel: await labelOf(t.uid) } : t);
    return out;
}

/**
 * Проверить, является ли регистрируемый пользователь первым администратором (BOSS) на сервере
 * (в /USERS ещё нет ни одного зарегистрированного BOSS) или уже действующим BOSS сервера.
 */
async function isFirstOrBossUser(uid) {
    try {
        const $users = await this.$users;
        const users = await $users.items;
        await WORK.init;
        const existingUserIds = new Set((users || []).map(u => u?.id).filter(Boolean));
        const rootOwner = (await import('../server/access/workplaces.js')).normalizeStructureUser(WORK?.DATA?.['#security'], { isRole: false });
        const currentBosses = rootOwner ? [rootOwner] : [];
        const isFirstUser = !users?.length || !currentBosses.some(id => existingUserIds.has(id));
        return isFirstUser || (Boolean(uid) && currentBosses.includes(uid));
    }
    catch {
        return false;
    }
}

export const authMethods = {
    async user_register_start(params = {}) {
        let { uid, email, phone, contactType, inviteToken, registrationId: postRegId } = params.post || {};
        const wantPhone = contactType === 'phone' || (Boolean(phone) && !email);
        let expected = '';
        let cleanEmail = '';
        let normPhone = '';

        if (wantPhone) {
            normPhone = normalizePhone(phone || '');
            if (!normPhone)
                throw new Error("Некорректный номер телефона (укажите номер в формате +79991234567)");
            const resolved = await resolveUidForPhone(this, normPhone);
            expected = resolved.uid;
            if (uid != null && String(uid).toUpperCase() !== expected && String(uid).toUpperCase() !== uidOfPhone(normPhone))
                throw new Error("Неверный uid");
        }
        else {
            if (!email || typeof email !== 'string')
                throw new Error("Не указан email или телефон");
            cleanEmail = String(email).trim();
            expected = uidOfEmail(cleanEmail);
            if (uid != null && String(uid).toUpperCase() !== expected)
                throw new Error("Неверный uid");
        }
        uid = expected;
        await assertNotDisabledUser(this, uid);

        let session = params.session;
        throttleStart(session, wantPhone ? ('tel:' + normPhone) : cleanEmail);
        const now = Date.now();
        prunePendingRegistrations(now);
        const rawRegId = postRegId ?? params.registrationId;
        let regId;
        if (rawRegId != null && rawRegId !== '') {
            regId = String(rawRegId).trim();
            if (regId.length > 64 || pendingRegistrations.has(regId) || pendingVerifiedRegistrations.has(regId))
                throw new Error("Неверный registrationId");
        }
        else {
            regId = crypto.randomUUID();
        }
        if (pendingRegistrations.size >= 10_000)
            throw new Error("Слишком много незавершённых регистраций, повторите позже");
        let code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
        const reg = {
            id: regId,
            uid,
            email: cleanEmail,
            phone: normPhone,
            contactType: wantPhone ? 'phone' : 'email',
            code,
            at: now,
            attempts: 0,
        };
        session.registration = reg;
        pendingRegistrations.set(regId, reg);
        delete session.credentials;
        if (DEV_MODE) {
            console.log('[DEV] Registration code for', wantPhone ? normPhone : cleanEmail, ':', code);
        }

        if (wantPhone) {
            const firstOrBoss = await isFirstOrBossUser.call(this, uid);
            if (firstOrBoss && !DEV_MODE) {
                return {
                    uid,
                    autoCode: code,
                    message: 'Регистрация первого администратора (BOSS) выполняется напрямую без SMS-шлюза.',
                };
            }
            if (inviteToken) {
                const inv = inspectInvite(inviteToken);
                if (inv?.valid && inv.channel === 'phone' && normalizePhone(inv.recipient || '') === normPhone) {
                    return {
                        uid,
                        autoCode: code,
                        message: `Приглашение на ${inv.placeLabel} подтверждено по номеру ${normPhone}.`,
                    };
                }
            }
            if (DEV_MODE) {
                return { uid, message: 'На ваш телефон отправлен одноразовый код подтверждения.' };
            }
            const msgSent = await sendPhoneCodeViaMessenger({ uid, code });
            if (msgSent?.ok) {
                return { uid, message: 'Одноразовый код отправлен в ваш привязанный мессенджер.' };
            }
            if (hasLocalSmsGateway()) {
                const res = await sendViaSmsProvider({
                    phone: normPhone,
                    code,
                    ip: params.request?.socket?.remoteAddress || '',
                });
                if (res?.overrideCode)
                    reg.code = String(res.overrideCode);
                return {
                    uid,
                    mode: res?.mode || 'sms',
                    message: res?.mode === 'flashcall'
                        ? 'Вам поступает звонок-сброс — введите последние цифры входящего номера.'
                        : 'На ваш телефон отправлено SMS с одноразовым кодом.',
                };
            }
            let relayError = '';
            try {
                const relayed = await sendLoginCodeViaLicenseHub({ phone: normPhone, code, channel: 'sms' });
                if (relayed?.ok) {
                    if (relayed.code)
                        reg.code = String(relayed.code);
                    return {
                        uid,
                        message: relayed.message || 'На ваш телефон отправлено SMS с одноразовым кодом.',
                    };
                }
            }
            catch (relayErr) {
                relayError = relayErr?.message || String(relayErr);
                console.warn('[auth] SMS-код не отправлен через сервер поддержки:', relayError);
            }
            throw new Error(
                'SMS-шлюз не настроен. Администратор (BOSS) может настроить провайдера в корне WORK → «Система → SMS / Контакты»'
                + (relayError ? `, либо подключить лицензию к серверу поддержки (${relayError})` : '')
            );
        }

        const activeMailer = getMailer();
        if (!activeMailer) {
            const firstOrBoss = await isFirstOrBossUser.call(this, uid);
            if (firstOrBoss && !DEV_MODE) {
                return {
                    autoCode: code,
                    message: 'Регистрация первого администратора (BOSS) выполняется напрямую без почтового сервера.',
                };
            }
            if (inviteToken) {
                const inv = inspectInvite(inviteToken);
                if (inv?.valid && inv.channel === 'email' && inv.recipient && inv.recipient.toLowerCase() === cleanEmail.toLowerCase()) {
                    return {
                        autoCode: code,
                        message: `Приглашение на ${inv.placeLabel} подтверждено по адресу ${cleanEmail}.`,
                    };
                }
            }
            if (DEV_MODE) {
                return "На Вашу почту отправлено письмо с одноразовым кодом, введите его для продолжения регистрации.";
            }
            // Подключённый (лицензированный) клиент без собственного SMTP отправляет код через сервер поддержки
            let relayError = '';
            try {
                const relayed = await sendLoginCodeViaLicenseHub({ email: cleanEmail, code });
                if (relayed?.ok)
                    return "На Вашу почту отправлено письмо с одноразовым кодом, введите его для продолжения регистрации.";
            }
            catch (relayErr) {
                relayError = relayErr?.message || String(relayErr);
                console.warn('[auth] Код входа не отправлен через сервер поддержки:', relayError);
            }
            throw new Error(
                'Почтовый сервер не настроен. Администратор (BOSS) может настроить почтовый ящик в корне WORK → представление «Почта» (⚙️ Почтовые ящики) или в файле #system/mail.json'
                + (relayError ? `, либо подключить лицензию к серверу поддержки (${relayError})` : '')
            );
        }
        const fromUser = activeMailer.fromUser || activeMailer.transport?.options?.auth?.user || 'noreply@localhost';
        const mailOptions = {
            from: `"ODANT-WORK" <${fromUser}>`,
            to: cleanEmail,
            subject: 'Код подтверждения ODANT-WORK',
            text: `Ваш одноразовый код: ${code}\n\nДействует 10 минут.`,
            html: `
                <h2>Код подтверждения</h2>
                <p>Ваш код для входа/регистрации:</p>
                <h1 style="font-size: 48px; letter-spacing: 10px; font-weight: bold; text-align: center;">
                ${code}
                </h1>
                <p>Код действителен <strong>10 минут</strong>. Ни с кем не делитесь.</p>
                <p>Если это не вы — просто проигнорируйте письмо.</p>
                <p>С уважением,<br>WORK</p>
            `,
        };
        await activeMailer.transport.sendMail(mailOptions);
        return "На Вашу почту отправлено письмо с одноразовым кодом, введите его для продолжения регистрации.";
    },

    async user_register_process(params = {}) {
        let { name, surname, patronymic, registrationId: postRegId } = params.post || {};
        let { code, session, registrationId: queryRegId } = params;
        const regId = String(queryRegId || postRegId || '').trim();
        prunePendingRegistrations();
        const reg = regId
            ? (pendingRegistrations.get(regId) || (session.registration?.id === regId ? session.registration : null))
            : session.registration;
        if (!reg || Date.now() - reg.at > REGISTER_CODE_TTL_MS) {
            if (reg?.id)
                pendingRegistrations.delete(reg.id);
            if (!reg || session.registration === reg)
                delete session.registration;
            throw new Error("Срок действия проверочного кода истёк");
        }
        if (++reg.attempts > REGISTER_MAX_ATTEMPTS) {
            if (reg.id)
                pendingRegistrations.delete(reg.id);
            if (session.registration === reg)
                delete session.registration;
            throw new Error("Превышено число попыток ввода кода, запросите новый");
        }
        if (!sameCode(reg.code, code)) {
            audit('register_code_fail', { email: reg.email, attempts: reg.attempts, params });
            throw new Error("Введен неверный проверочный код");
        }
        if (reg.id)
            pendingRegistrations.delete(reg.id);
        if (session.registration === reg)
            delete session.registration;
        const { uid, email = '', phone = '' } = reg;
        let label = ((surname || '') + ' ' + (name || '') + ' ' + (patronymic || '')).trim() || email || phone;
        const credentials = {
            uid,
            service: "WORK (Extensible Fractal File System)",
            origin: HOST,
            KEY: Buffer.from(uid),
            email,
            ...(phone ? { phone, phoneVerified: true } : {}),
            name: label || email || phone,
            challenge: crypto.randomUUID(),
            verified: true,
        };
        session.credentials = credentials;
        if (reg.id)
            pendingVerifiedRegistrations.set(reg.id, { ...credentials, at: Date.now() });
        return session.credentials;
    },

    async user_register_finish(params = {}) {
        let { credentials: { uid: postUid, icon, surname, name, patronymic, publicKey, time } = {}, signature, inviteToken, registrationId: postRegId } = params.post || {};
        let session = params.session;
        const regId = String(postRegId || params.registrationId || '').trim();
        prunePendingRegistrations();
        // uid и email — только из проверенной кодом регистрации (в сессии или по registrationId)
        const pendingVerified = regId ? pendingVerifiedRegistrations.get(regId) : null;
        const verified = (pendingVerified?.verified ? pendingVerified : null)
            || (session.credentials?.verified ? session.credentials : null);
        if (!verified || !UID_RE.test(verified.uid))
            throw new Error("registration failed: адрес не подтверждён");
        const { uid, email = '', phone = '' } = verified;
        if (postUid != null && String(postUid).toUpperCase() !== uid)
            throw new Error("registration failed: uid не совпадает с подтверждённым адресом");
        if (!publicKey || !signature || time == null)
            throw new Error("registration failed: нет ключа или подписи");

        let PK;
        let isValid;
        try {
            PK = await crypto.subtle.importKey("spki", Buffer.from(publicKey, "base64"), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, true, ["verify"]);
            isValid = await crypto.subtle.verify(
                { name: "RSASSA-PKCS1-v1_5" },
                PK,
                Buffer.from(signature, "base64"),
                new TextEncoder().encode(verified.challenge)
            );
        }
        catch {
            isValid = false;
        }
        if (!isValid) {
            // Одноразовый challenge: после неверной подписи требуется заново подтвердить код
            if (regId)
                pendingVerifiedRegistrations.delete(regId);
            delete session.credentials;
            throw new Error("registration failed");
        }
        if (regId)
            pendingVerifiedRegistrations.delete(regId);

        let iconBytes = null;
        let base64Image = typeof icon === 'string' ? icon.split(';base64,').pop() : null;
        if (base64Image) {
            iconBytes = Buffer.from(base64Image, 'base64');
            if (iconBytes.length > MAX_ICON_BYTES)
                throw new Error("registration failed: иконка больше 512 КБ");
            if (iconBytes.length < PNG_MAGIC.length || !iconBytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC))
                throw new Error("registration failed: иконка должна быть в формате PNG");
        }

        const cleanStr = v => String(v || '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 100);
        surname = cleanStr(surname);
        name = cleanStr(name);
        patronymic = cleanStr(patronymic);

        const $users = await this.$users;
        const users = await $users.items;
        await WORK.init;
        const existingUserIds = new Set((users || []).map(u => u?.id).filter(Boolean));
        const rootOwner = (await import('../server/access/workplaces.js')).normalizeStructureUser(WORK?.DATA?.['#security'], { isRole: false });
        const currentBosses = rootOwner ? [rootOwner] : [];
        const isFirstUser = users.length === 0 || !currentBosses.some(id => existingUserIds.has(id));
        let $user_item = await $users._get_next_item(uid, CORE.$user);
        await $user_item.init?.catch?.(() => {});
        if (typeof $user_item._ownUserEnabledSync === 'function' && !$user_item._ownUserEnabledSync())
            throw new Error('Учётная запись отключена администратором');
        const prevData = $user_item.DATA || {};
        const finalEmail = email || prevData.email || '';
        const finalPhone = phone || prevData.phone || '';
        const finalSurname = surname || prevData.surname || '';
        const finalName = name || prevData.name || '';
        const finalPatronymic = patronymic || prevData.patronymic || '';
        const credentials = {
            uid,
            icon: prevData.icon || '',
            surname: finalSurname,
            name: finalName,
            patronymic: finalPatronymic,
            email: finalEmail,
            ...(finalPhone ? { phone: finalPhone, phoneVerified: Boolean(phone || prevData.phoneVerified !== false) } : {}),
            label: ((finalSurname || '') + ' ' + (finalName || '') + ' ' + (finalPatronymic || '')).trim() || prevData.label || finalEmail || finalPhone,
        };
        credentials.keys = $user_item.keys || {};
        credentials.keys[time] = publicKey;
        if (prevData.settings && typeof prevData.settings === 'object')
            credentials.settings = prevData.settings;
        if (prevData.enabled !== undefined)
            credentials.enabled = prevData.enabled;

        if (iconBytes)
            credentials.icon = '/USERS//' + uid + '/$user/icon.png';

        let post = CORE.$class.toScript(credentials);

        let res = await $user_item.save({ filename: 'class.js', post, session: sysSession(), ignore_save_logs: true });
        let u = await this.$users;
        (await u.children)?.forEach?.(ch => ch.children = undefined);
        u.children = undefined;
        u.users = undefined;

        if (iconBytes) {
            fs.writeFileSync('./USERS/' + uid + '/$user/icon.png', iconBytes);
        }

        session.credentials = { ...session.credentials, ...credentials };
        delete session.credentials.verified;
        $server.signIn(session, $user_item);
        audit('register', { params, keys: Object.keys(credentials.keys).length });
        notifyUserOnline(session, $user_item);

        if (isFirstUser) {
            await ensureBootstrapBoss(uid, params);
        }
        const invTok = String(inviteToken || params.inviteToken || '').trim();
        if (invTok) {
            try {
                const invRes = await consumeInvite({ token: invTok, uid, sockets: params.sockets });
                if (invRes?.consumed)
                    audit('invite_consume_register', { uid, pointPath: invRes.pointPath, trail: invRes.trail, params });
            }
            catch (err) {
                console.warn('[WORK] invite consume on register:', err?.message || err);
            }
        }

        $server.broadcastAuthChangedToSession(session, { uid, reason: 'register' });

        await $users.reset();

        return res;
    },

    async user_login_start(params = {}) {
        const { uid, challengeId } = params;
        if (!uid || !UID_RE.test(String(uid).toUpperCase()))
            throw new Error("uid required");
        if (!challengeId || String(challengeId).length > 64)
            throw new Error("challengeId required");
        let users = await WORK.$users;
        let accountNode = await users.get_item('//' + uid);
        if (!accountNode)
            throw new Error("User not registered");
        accountNode.reset();
        await accountNode.init;
        if (typeof accountNode._ownUserEnabledSync === 'function' && !accountNode._ownUserEnabledSync())
            throw new Error('Учётная запись отключена администратором');
        // До проверки подписи — только ожидание входа; личность сессии не меняется.
        // Ожидание хранится по challengeId (случайный UUID клиента), а не в сессии: параллельные запросы
        // страницы после перезапуска могут получить разные cookie — вход от этого не рвётся.
        const now = Date.now();
        for (const [id, c] of pendingLogins)
            if (now > c.expiresAt)
                pendingLogins.delete(id);
        const key = String(challengeId);
        if (pendingLogins.size >= 10_000)
            throw new Error("Слишком много незавершённых входов, повторите позже");
        const perUid = [...pendingLogins.values()].filter(c => c.uid === accountNode.id).length;
        if (perUid >= 16)
            throw new Error("Слишком много незавершённых входов");
        const challenge = crypto.randomUUID();
        pendingLogins.set(key, { value: challenge, uid: accountNode.id, expiresAt: now + CHALLENGE_TTL_MS });
        return challenge;
    },

    async user_login_finish(params = {}) {
        const { uid: rawUid, session, time, challengeId } = params;
        const uid = String(rawUid || '').trim().toUpperCase();
        if (!UID_RE.test(uid))
            throw new Error("uid required");
        const challengeKey = challengeId != null ? String(challengeId) : '';
        if (session.uid === uid) {
            const accountNode = await (await WORK.$users).get_item('//' + uid).catch(() => null);
            if (!accountNode || (typeof accountNode._ownUserEnabledSync === 'function' && !accountNode._ownUserEnabledSync())) {
                WORK.constructor.clearAllSessionsForUid?.(uid);
                throw new Error('Учётная запись отключена администратором');
            }
            if (challengeKey) {
                const entry = pendingLogins.get(challengeKey);
                if (entry?.uid === uid)
                    pendingLogins.delete(challengeKey);
            }
            notifyUserOnline(session, accountNode);
        }
        else {
            let signature = params.post?.signature;
            if (!signature) throw new Error("login session break. Need signature.");
            const challengeEntry = pendingLogins.get(challengeKey);
            if (!challengeEntry) throw new Error("login session break. Challenge expired or missing.");
            pendingLogins.delete(challengeKey);
            const challengeValue = challengeEntry.value ?? challengeEntry;
            if (!challengeEntry.expiresAt || Date.now() > challengeEntry.expiresAt)
                throw new Error("login session break. Challenge expired.");
            if (challengeEntry.uid !== uid)
                throw new Error("login session break. Challenge issued for another user.");
            const accountNode = await (await WORK.$users).get_item('//' + uid);
            if (!accountNode)
                throw new Error("User not registered");
            await accountNode.init;
            let publicKey = accountNode.DATA?.keys?.[time];
            if (!publicKey) throw new Error("login session break. Need publicKey.");
            let PK = await crypto.subtle.importKey("spki", Buffer.from(publicKey, "base64"), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, true, ["verify"]);
            const isValid = await crypto.subtle.verify(
                { name: "RSASSA-PKCS1-v1_5" },
                PK,
                Buffer.from(signature, "base64"),
                new TextEncoder().encode(challengeValue)
            );
            if (!isValid) {
                audit('login_fail', { uid, params });
                throw new Error("login failed");
            }
            const rootOwner = (await import('../server/access/workplaces.js')).normalizeStructureUser(WORK?.DATA?.['#security'], { isRole: false });
            const isAdmin = rootOwner === uid;
            assertWorkplaceAvailableForLogin(uid, {
                sessions: $server.sessions,
                currentSsid: session.ssid,
                isAdmin,
            });
            session.credentials = accountNode.DATA;
            $server.signIn(session, accountNode);
            audit('login', { params });
            notifyUserOnline(session, accountNode);
            $server.broadcastAuthChangedToSession(session, { uid, reason: 'login' });
        }
        const invTok = String(params.post?.inviteToken || params.inviteToken || '').trim();
        if (invTok && uid) {
            try {
                const invRes = await consumeInvite({ token: invTok, uid, sockets: params.sockets });
                if (invRes?.consumed)
                    audit('invite_consume_login', { uid, pointPath: invRes.pointPath, trail: invRes.trail, params });
            }
            catch (err) {
                console.warn('[WORK] invite consume on login:', err?.message || err);
            }
        }
        return "Вход выполнен";
    },

    async user_bind_phone_start(params = {}) {
        const uid = mcpUser(params);
        const post = (params.post && typeof params.post === 'object') ? params.post : params;
        const normPhone = normalizePhone(post.phone || params.phone || '');
        if (!normPhone)
            throw new Error('Некорректный номер телефона (укажите номер в формате +79991234567)');
        const other = await findUserByPhone(this, normPhone);
        if (other && String(other.id).toUpperCase() !== String(uid).toUpperCase())
            throw new Error('Этот номер телефона уже привязан к другому профилю');
        await assertNotDisabledUser(this, uid);
        const now = Date.now();
        for (const [k, v] of pendingPhoneBinds) {
            if (!v?.at || now - v.at > REGISTER_CODE_TTL_MS)
                pendingPhoneBinds.delete(k);
        }
        const prev = pendingPhoneBinds.get(uid);
        if (prev?.at && now - prev.at < REGISTER_START_INTERVAL_MS)
            throw new Error('Код уже отправлен, повторите через 30 секунд');
        const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
        const entry = { uid, phone: normPhone, code, at: now, attempts: 0 };
        pendingPhoneBinds.set(uid, entry);
        if (DEV_MODE) {
            console.log('[DEV] Phone bind code for', normPhone, ':', code);
            return { ok: true, phone: normPhone, message: 'Код подтверждения отправлен на указанный номер.' };
        }
        const msgSent = await sendPhoneCodeViaMessenger({ uid, code });
        if (msgSent?.ok)
            return { ok: true, phone: normPhone, message: 'Код подтверждения отправлен в ваш привязанный мессенджер.' };
        if (hasLocalSmsGateway()) {
            const res = await sendViaSmsProvider({
                phone: normPhone,
                code,
                ip: params.request?.socket?.remoteAddress || '',
            });
            if (res?.overrideCode)
                entry.code = String(res.overrideCode);
            return {
                ok: true,
                phone: normPhone,
                mode: res?.mode || 'sms',
                message: res?.mode === 'flashcall'
                    ? 'Вам поступает звонок-сброс — введите последние цифры входящего номера.'
                    : 'На ваш телефон отправлено SMS с одноразовым кодом.',
            };
        }
        const relayed = await sendLoginCodeViaLicenseHub({ phone: normPhone, code, channel: 'sms' });
        if (relayed?.ok) {
            if (relayed.code)
                entry.code = String(relayed.code);
            return { ok: true, phone: normPhone, message: relayed.message || 'На ваш телефон отправлено SMS с одноразовым кодом.' };
        }
        throw new Error('SMS-шлюз не настроен');
    },

    async user_bind_phone_finish(params = {}) {
        const uid = mcpUser(params);
        const post = (params.post && typeof params.post === 'object') ? params.post : params;
        const code = String(post.code ?? params.code ?? '').trim();
        const entry = pendingPhoneBinds.get(uid);
        if (!entry || Date.now() - entry.at > REGISTER_CODE_TTL_MS) {
            pendingPhoneBinds.delete(uid);
            throw new Error('Срок действия проверочного кода истёк');
        }
        if (++entry.attempts > REGISTER_MAX_ATTEMPTS) {
            pendingPhoneBinds.delete(uid);
            throw new Error('Превышено число попыток ввода кода, запросите новый');
        }
        if (!sameCode(entry.code, code))
            throw new Error('Введен неверный проверочный код');
        pendingPhoneBinds.delete(uid);
        const other = await findUserByPhone(this, entry.phone);
        if (other && String(other.id).toUpperCase() !== String(uid).toUpperCase())
            throw new Error('Этот номер телефона уже привязан к другому профилю');
        const usersRoot = await this.$users;
        const userNode = await usersRoot.get_item('//' + uid);
        if (!userNode)
            throw new Error('Профиль пользователя не найден');
        await userNode.init?.catch?.(() => {});
        const d = userNode.DATA || {};
        const nextCreds = {
            uid: userNode.id,
            icon: d.icon || '',
            surname: d.surname || '',
            name: d.name || '',
            patronymic: d.patronymic || '',
            email: d.email || '',
            phone: entry.phone,
            phoneVerified: true,
            label: d.label || ((d.surname || '') + ' ' + (d.name || '') + ' ' + (d.patronymic || '')).trim() || d.email || entry.phone,
            keys: userNode.keys || d.keys || {},
            ...(d.settings ? { settings: d.settings } : {}),
            ...(d.enabled !== undefined ? { enabled: d.enabled } : {}),
        };
        const postScript = CORE.$class.toScript(nextCreds);
        await userNode.save({ filename: 'class.js', post: postScript, session: sysSession(), ignore_save_logs: true });
        userNode.reset?.();
        await usersRoot.reset?.();
        return { ok: true, phone: entry.phone };
    },

    async user_login_appeal_challenge(params = {}) {
        const uid = String(params.uid || params.post?.uid || '').trim().toUpperCase();
        const challengeId = String(params.challengeId || params.post?.challengeId || '').trim();
        if (!UID_RE.test(uid))
            throw new Error('uid required');
        if (!challengeId || challengeId.length > 64)
            throw new Error('challengeId required');
        const usersRoot = await WORK.$users;
        const accountNode = await usersRoot.get_item('//' + uid).catch(() => null);
        if (!accountNode)
            throw new Error('User not registered');
        accountNode.reset?.();
        await accountNode.init?.catch?.(() => {});
        if (typeof accountNode._ownUserEnabledSync !== 'function' || accountNode._ownUserEnabledSync())
            throw new Error('Учётная запись не отключена');
        const now = Date.now();
        for (const [id, c] of pendingAppeals)
            if (now > c.expiresAt)
                pendingAppeals.delete(id);
        const challenge = crypto.randomUUID();
        pendingAppeals.set(challengeId, { value: challenge, uid, expiresAt: now + CHALLENGE_TTL_MS });
        return challenge;
    },

    async user_appeal_disabled(params = {}) {
        const post = (params.post && typeof params.post === 'object') ? params.post : params;
        const uid = String(post.uid || params.uid || '').trim().toUpperCase();
        const challengeId = String(post.challengeId || params.challengeId || '').trim();
        const time = post.time ?? params.time;
        const signature = post.signature;
        const rawMsg = String(post.message || '').replace(/[\r\0]+/g, ' ').trim().slice(0, 1000);
        if (!UID_RE.test(uid))
            throw new Error('uid required');
        if (!rawMsg)
            throw new Error('Введите текст обращения');
        if (!signature || !challengeId)
            throw new Error('Требуется криптографическая подпись ключа');
        const entry = pendingAppeals.get(challengeId);
        pendingAppeals.delete(challengeId);
        if (!entry || Date.now() > entry.expiresAt || entry.uid !== uid)
            throw new Error('Срок проверки подписи истёк, повторите отправку');
        const usersRoot = await WORK.$users;
        const accountNode = await usersRoot.get_item('//' + uid).catch(() => null);
        if (!accountNode)
            throw new Error('User not registered');
        await accountNode.init?.catch?.(() => {});
        if (typeof accountNode._ownUserEnabledSync !== 'function' || accountNode._ownUserEnabledSync())
            throw new Error('Учётная запись не отключена');
        const publicKey = accountNode.DATA?.keys?.[time];
        if (!publicKey)
            throw new Error('Ключ устройства не найден в профиле');
        const PK = await crypto.subtle.importKey('spki', Buffer.from(publicKey, 'base64'), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['verify']);
        const isValid = await crypto.subtle.verify(
            { name: 'RSASSA-PKCS1-v1_5' },
            PK,
            Buffer.from(signature, 'base64'),
            new TextEncoder().encode(entry.value)
        );
        if (!isValid)
            throw new Error('Подпись ключа недействительна');

        const now = Date.now();
        const prevAppeal = appealsByUid.get(uid) || 0;
        if (now - prevAppeal < 3600_000)
            throw new Error('Обращение уже отправлено. Повторная отправка возможна через час.');

        await WORK.init;
        const rootOwner = (await import('../server/access/workplaces.js')).normalizeStructureUser(WORK?.DATA?.['#security'], { isRole: false });
        const bosses = (rootOwner && rootOwner !== uid) ? [rootOwner] : [];
        if (!bosses.length)
            throw new Error('Администратор системы не назначен');

        const { sendMessage } = await import('../server/chat-threads.js');
        const who = accountNode.DATA?.label || accountNode.DATA?.email || accountNode.DATA?.phone || uid;
        const text = `[Обращение отключённого пользователя — ${who}]:\n${rawMsg}`;
        let sentCount = 0;
        for (const bossUid of bosses) {
            const bossNode = await usersRoot.get_item('//' + bossUid).catch(() => null);
            if (!bossNode)
                continue;
            await sendMessage(bossNode, {
                session: sysSession(),
                uid,
                kind: 'dm',
                peerId: bossUid,
                message: text,
                meta: { appealDisabled: true },
            });
            sentCount++;
        }
        if (!sentCount)
            throw new Error('Не удалось доставить сообщение администратору');
        appealsByUid.set(uid, now);
        return { ok: true, message: 'Обращение отправлено администратору.' };
    },

    /**
     * Токены входящего доступа по MCP (modules/mcp) выпускаются на узле структуры
     * (`$server`/`/`, `$project`, `$role`, `$user`) и действуют от имени выпустившего пользователя
     * строго в поддереве этого узла. Только вошедший пользователь — не сессия самого MCP.
     * Управлять токенами узла (выпуск, просмотр всех, отзыв любого) могут постоянный USER узла
     * и вышестоящий BOSS (заместители — нет).
     *
     * mcp_token_create({ nodePath, label?, days?, readonly?, allowRemote? }) → { token, id, uid, label, scopePath, nodeKind, readonly, allowRemote, expires, endpoint }.
     * nodePath — WORK-путь узла (по умолчанию личный кабинет /USERS/<uid>).
     */
    async mcp_token_create(params = {}) {
        const uid = mcpUser(params);
        const p = mcpTokenParams(params);
        const { scope, node, kind } = await resolveTokenNode(p.nodePath, uid);
        await requireTokenNodeManager(node, params, uid, kind);
        const rec = await issueNodeToken(scope, uid, {
            label: p.label, days: p.days, readonly: p.readonly, allowRemote: p.allowRemote,
        });
        audit('mcp_token', { action: 'create', id: rec.id, uid, scopePath: rec.scopePath, nodeKind: kind, readonly: rec.readonly, allowRemote: rec.allowRemote, params });
        return { ...rec, endpoint: '/mcp' };
    },

    /**
     * Список токенов узла: { nodePath, nodeKind, canManage, tokens, mine }.
     * Без nodePath — все токены, выпущенные текущим пользователем.
     */
    async mcp_token_list(params = {}) {
        const uid = mcpUser(params);
        const p = mcpTokenParams(params);
        if (!p.nodePath) {
            return withIssuerLabels(await listUserTokens(uid));
        }
        const { scope, node, kind } = await resolveTokenNode(p.nodePath, uid);
        const canManage = await isTokenNodeManager(node, params, uid, kind);
        const needMine = kind === 'user' || p.mine === true || p.mine === '1' || p.mine === 'true';
        const tokens = canManage ? await withIssuerLabels(await listNodeTokens(scope)) : [];
        const mine = needMine ? await withIssuerLabels(await listUserTokens(uid)) : [];
        return { nodePath: scope, nodeKind: kind, canManage, tokens, mine };
    },

    /** mcp_token_revoke({ nodePath, id }) | ({ nodePath, all: true }); с nodePath узла — отзыв токена узла. */
    async mcp_token_revoke(params = {}) {
        const uid = mcpUser(params);
        const p = mcpTokenParams(params);
        const id = p.all ? 'all' : String(p.id || '');
        if (!p.nodePath) {
            const { revokeToken } = await import('../modules/mcp/tokens.js');
            const count = await revokeToken(uid, p.all ? 'all' : id);
            audit('mcp_token', { action: 'revoke', id, count, params });
            return { revoked: count };
        }
        const { scope, node, kind } = await resolveTokenNode(p.nodePath, uid);
        const manager = await isTokenNodeManager(node, params, uid, kind);
        if (id === 'all')
            await requireTokenNodeManager(node, params, uid, kind);
        const count = await revokeNodeToken(scope, id, { actorUid: uid, manager });
        audit('mcp_token', { action: 'revoke', id, nodePath: scope, nodeKind: kind, count, params });
        return { revoked: count };
    },

    async user_exit(params = {}) {
        const { session } = params;
        const uid = session?.uid;
        if (!uid) {
            // Анонимная сессия: не затираем незавершённую регистрацию (registration / credentials),
            // чтобы фоновый user_exit при переподключении WebSocket или в другой вкладке не срывал ввод кода.
            if (session)
                delete session.challenge;
            const { time } = params.post || {};
            if (time && session)
                delete session[time];
            return "Выход выполнен";
        }
        const affected = Object.values($server.sessions).filter(s => s.uid === uid);
        this.constructor.clearAllSessionsForUid(uid);
        const exitNode = await (await WORK.$users).get_item('//' + uid).catch(() => null);
        if (exitNode)
            notifyUserOnline(null, exitNode);
        for (const [id, c] of pendingLogins)
            if (c?.uid === uid)
                pendingLogins.delete(id);
        const { time } = params.post || {};
        if (time)
            delete session[time];
        for (const s of affected)
            $server.broadcastAuthChangedToSession(s, { uid: '', reason: 'logout' });
        return "Выход выполнен";
    },
};

/**
 * Первый зарегистрированный пользователь становится BOSS всего WORK.
 * @param {string} uid
 * @param {{}} params
 */
async function ensureBootstrapBoss(uid, params = {}) {
    await WORK.init;
    const data = await WORK.DATA;
    data['#security'] ??= {};
    delete data['#security'].BOSS;
    data['#security'].USER = uid;
    await WORK.save({ post: WORK.constructor.toScript(data), session: sysSession(), sockets: params.sockets });
    WORK.reset();
    return true;
}
