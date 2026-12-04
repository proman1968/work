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

const REGISTER_CODE_TTL_MS = 10 * 60 * 1000;
const REGISTER_MAX_ATTEMPTS = 5;
const REGISTER_START_INTERVAL_MS = 30 * 1000;
const REGISTER_STARTS_PER_HOUR = 5;
const MAX_ICON_BYTES = 512 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UID_RE = /^[0-9A-F]{16}$/;

/** Незавершённые входы: challengeId → { value, uid, expiresAt }. Одноразовые, со сроком. */
const pendingLogins = new Map();

/** Незавершённые регистрации (до проверки кода): registrationId → { id, uid, email, code, at, attempts }. */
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
        const currentBosses = Array.isArray(WORK?.DATA?.['#security']?.BOSS) ? WORK.DATA['#security'].BOSS : [];
        const isFirstUser = !users?.length || !currentBosses.some(id => existingUserIds.has(id));
        return isFirstUser || (Boolean(uid) && currentBosses.includes(uid));
    }
    catch {
        return false;
    }
}

export const authMethods = {
    async user_register_start(params = {}) {
        let { uid, email, inviteToken, registrationId: postRegId } = params.post || {};
        if (!email || typeof email !== 'string')
            throw new Error("Не указан email");
        const expected = uidOfEmail(email);
        if (uid != null && String(uid).toUpperCase() !== expected)
            throw new Error("Неверный uid");
        uid = expected;
        let session = params.session;
        throttleStart(session, email);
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
        const reg = { id: regId, uid, email, code, at: now, attempts: 0 };
        session.registration = reg;
        pendingRegistrations.set(regId, reg);
        delete session.credentials;
        if (DEV_MODE) {
            console.log('[DEV] Registration code for', email, ':', code);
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
                if (inv?.valid && inv.channel === 'email' && inv.recipient && inv.recipient.toLowerCase() === email.trim().toLowerCase()) {
                    return {
                        autoCode: code,
                        message: `Приглашение на ${inv.placeLabel} подтверждено по адресу ${email}.`,
                    };
                }
            }
            if (DEV_MODE) {
                return "На Вашу почту отправлено письмо с одноразовым кодом, введите его для продолжения регистрации.";
            }
            // Подключённый (лицензированный) клиент без собственного SMTP отправляет код через сервер поддержки
            let relayError = '';
            try {
                const relayed = await sendLoginCodeViaLicenseHub({ email, code });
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
            to: email,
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
        const { uid, email } = reg;
        let label = ((surname || '') + ' ' + (name || '') + ' ' + (patronymic || '')).trim() || email;
        const credentials = {
            uid,
            service: "WORK (Extensible Fractal File System)",
            origin: HOST,
            KEY: Buffer.from(uid),
            email,
            name: label || email,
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
        const { uid, email } = verified;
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

        const credentials = {
            uid, icon: '', surname, name, patronymic, email,
            label: ((surname || '') + ' ' + (name || '') + ' ' + (patronymic || '')).trim() || email,
        };

        const $users = await this.$users;
        const users = await $users.items;
        await WORK.init;
        const existingUserIds = new Set((users || []).map(u => u?.id).filter(Boolean));
        const currentBosses = Array.isArray(WORK?.DATA?.['#security']?.BOSS) ? WORK.DATA['#security'].BOSS : [];
        const isFirstUser = users.length === 0 || !currentBosses.some(id => existingUserIds.has(id));
        let $user_item = await $users._get_next_item(uid, CORE.$user);
        credentials.keys = $user_item.keys || {};
        credentials.keys[time] = publicKey;
        if ($user_item.DATA?.settings && typeof $user_item.DATA.settings === 'object')
            credentials.settings = $user_item.DATA.settings;

        if (iconBytes)
            credentials.icon = '/USERS//' + uid + '/$user/icon.png';

        let post = CORE.$class.toScript(credentials);

        let res = await $user_item.save({ filename: 'class.js', post, session: { $user: WORK }, ignore_save_logs: true });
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
            const rootBosses = Array.isArray(WORK?.DATA?.['#security']?.BOSS) ? WORK.DATA['#security'].BOSS : [];
            const isAdmin = rootBosses.includes(uid);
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

    /**
     * Токены доступа внешних ИИ-клиентов по MCP (modules/mcp). Только вошедший пользователь — не сессия самого MCP.
     * mcp_token_create({ role?, label? }) → { token, id, role, label }: токен показывается один раз.
     */
    async mcp_token_create(params = {}) {
        const uid = mcpUser(params);
        const { role, label, days } = params.post || {};
        const { issueToken } = await import('../modules/mcp/tokens.js');
        const rec = await issueToken(uid, { role, label, days });
        audit('mcp_token', { action: 'create', id: rec.id, role: rec.role, params });
        return { ...rec, endpoint: '/mcp' };
    },

    async mcp_token_list(params = {}) {
        const { listTokens } = await import('../modules/mcp/tokens.js');
        return listTokens(mcpUser(params));
    },

    /** mcp_token_revoke({ id }) | ({ all: true }) → сколько токенов отозвано. */
    async mcp_token_revoke(params = {}) {
        const uid = mcpUser(params);
        const { id, all } = params.post || {};
        const { revokeToken } = await import('../modules/mcp/tokens.js');
        const count = await revokeToken(uid, all ? 'all' : String(id || ''));
        audit('mcp_token', { action: 'revoke', id: all ? 'all' : String(id || ''), count, params });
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
    data['#security'].BOSS ??= [];
    data['#security'].BOSS.add(uid);
    await WORK.save({ post: WORK.constructor.toScript(data), session: { $user: WORK }, sockets: params.sockets });
    WORK.reset();
    return true;
}
