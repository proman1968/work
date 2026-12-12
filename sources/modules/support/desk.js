/**
 * Серверное ядро рабочего места Службы поддержки внутри WORK (модуль «Поддержка»).
 *
 * Принимает обращения от клиентских серверов WORK по протоколу федерации `work-node/2`
 * (или локально), запускает фоновый ИИ-разбор (текст + скриншот + ключевые кадры видео + техконтекст),
 * хранит переписку/вложения/SLA, поддерживает эскалацию от франчайзера к ODANT,
 * встроенный Remote Desktop и доставку обновлений обратно клиентам (прямой push или NAT Relay Mailbox).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nodeFetch } from '../nodes/outbound.js';
import { findNode } from '../nodes/registry.js';
import { mailboxEnqueue } from '../nodes/outbox.js';
import { serverId } from '../../host/server-id.js';
import { DEV_MODE } from '../../host/config.js';
import { rootSystemPath } from '../../host/system-dir.js';

const DESK_FILE = 'tickets.json';
const AI_CFG_FILE = 'ai-config.json';

function resolveRootDir(storage) {
    return path.resolve(storage?.dir || globalThis.WORK?.real_dir || globalThis.WORK?.dir || process.cwd());
}

function deskPaths(storage) {
    const rootDir = resolveRootDir(storage);
    const base = rootSystemPath(rootDir, 'support-desk');
    return {
        rootDir,
        base,
        ticketsFile: path.join(base, DESK_FILE),
        aiCfgFile: path.join(base, AI_CFG_FILE),
        mediaDir: path.join(base, 'media'),
    };
}

function readDeskStore(storage) {
    const { ticketsFile } = deskPaths(storage);
    try {
        if (fs.existsSync(ticketsFile)) {
            const raw = JSON.parse(fs.readFileSync(ticketsFile, 'utf8'));
            if (raw && Array.isArray(raw.tickets))
                return raw;
        }
    }
    catch { /* ignore */ }
    return { tickets: [] };
}

function writeDeskStore(storage, store) {
    const { base, ticketsFile } = deskPaths(storage);
    fs.mkdirSync(base, { recursive: true });
    const tmp = `${ticketsFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, ticketsFile);
    return store;
}

export function readDeskAiConfig(storage) {
    const { aiCfgFile } = deskPaths(storage);
    let saved = {};
    try {
        if (fs.existsSync(aiCfgFile))
            saved = JSON.parse(fs.readFileSync(aiCfgFile, 'utf8')) || {};
    }
    catch { /* ignore */ }
    return {
        enabled: saved.enabled !== false,
        autoReply: saved.autoReply !== false,
        apiUrl: String(saved.apiUrl || process.env.WORK_SUPPORT_AI_URL || '').trim(),
        apiKey: String(saved.apiKey || process.env.WORK_SUPPORT_AI_KEY || '').trim(),
        model: String(saved.model || process.env.WORK_SUPPORT_AI_MODEL || '').trim(),
        systemPrompt: String(saved.systemPrompt || '').trim(),
        centralNodeId: String(saved.centralNodeId || process.env.WORK_CENTRAL_SUPPORT_NODE_ID || '').trim().toUpperCase(),
        centralNodeOrigin: String(saved.centralNodeOrigin || process.env.WORK_CENTRAL_SUPPORT_NODE_URL || '').trim(),
    };
}

export function saveDeskAiConfig(storage, patch = {}) {
    const { base, aiCfgFile } = deskPaths(storage);
    const cur = readDeskAiConfig(storage);
    const next = {
        ...cur,
        ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
        ...(patch.autoReply !== undefined ? { autoReply: Boolean(patch.autoReply) } : {}),
        ...(patch.apiUrl !== undefined ? { apiUrl: String(patch.apiUrl || '').trim() } : {}),
        ...(patch.apiKey !== undefined && !String(patch.apiKey).startsWith('***') ? { apiKey: String(patch.apiKey || '').trim() } : {}),
        ...(patch.model !== undefined ? { model: String(patch.model || '').trim() } : {}),
        ...(patch.systemPrompt !== undefined ? { systemPrompt: String(patch.systemPrompt || '').trim() } : {}),
        ...(patch.centralNodeId !== undefined ? { centralNodeId: String(patch.centralNodeId || '').trim().toUpperCase() } : {}),
        ...(patch.centralNodeOrigin !== undefined ? { centralNodeOrigin: String(patch.centralNodeOrigin || '').trim() } : {}),
    };
    fs.mkdirSync(base, { recursive: true });
    const tmp = `${aiCfgFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, aiCfgFile);
    return {
        ...next,
        apiKey: next.apiKey ? '***' + next.apiKey.slice(-4) : '',
        hasApiKey: Boolean(next.apiKey),
    };
}

function saveDeskMedia(storage, ticketId, items = []) {
    if (!Array.isArray(items) || !items.length)
        return [];
    const { mediaDir } = deskPaths(storage);
    const safeTicket = String(ticketId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = path.join(mediaDir, safeTicket);
    fs.mkdirSync(dir, { recursive: true });
    const out = [];
    for (const item of items.slice(0, 8)) {
        const raw = String(item?.dataBase64 || item?.dataUrl || '');
        if (!raw) continue;
        let mime = String(item?.mime || 'application/octet-stream');
        let b64 = raw;
        const m = /^data:([^;,]+);base64,(.+)$/s.exec(raw);
        if (m) {
            mime = m[1] || mime;
            b64 = m[2];
        }
        const buf = Buffer.from(b64, 'base64');
        if (!buf.length || buf.length > 25 * 1024 * 1024)
            continue;
        const ext = mime.includes('png') ? 'png'
            : (mime.includes('jpeg') || mime.includes('jpg')) ? 'jpg'
            : mime.includes('webm') ? 'webm'
            : mime.includes('mp4') ? 'mp4'
            : 'bin';
        const fileId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
        fs.writeFileSync(path.join(dir, fileId), buf);
        out.push({
            id: fileId,
            name: String(item?.name || fileId).slice(0, 140),
            mime,
            kind: mime.startsWith('video/') ? 'video' : (mime.startsWith('image/') ? 'image' : 'file'),
            size: buf.length,
            ...(item?.atSec != null ? { atSec: Number(item.atSec) } : {}),
        });
    }
    return out;
}

function loadMediaAsDataUrl(storage, ticketId, fileId) {
    const { mediaDir } = deskPaths(storage);
    const safeTicket = String(ticketId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeFile = path.basename(String(fileId || '').trim());
    if (!safeTicket || !safeFile)
        return '';
    const full = path.join(mediaDir, safeTicket, safeFile);
    if (!fs.existsSync(full))
        return '';
    const ext = path.extname(safeFile).toLowerCase();
    const mime = ext === '.png' ? 'image/png'
        : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg'
        : ext === '.webm' ? 'video/webm'
        : ext === '.mp4' ? 'video/mp4'
        : 'application/octet-stream';
    return `data:${mime};base64,${fs.readFileSync(full).toString('base64')}`;
}

async function resolveStaffActor(storage, params = {}) {
    const uid = storage?.constructor?.resolveUid?.(params) || params?.session?.uid || '';
    if (!DEV_MODE && !uid)
        throw new Error('Требуется авторизация сотрудника поддержки');
    let label = uid || 'Инженер поддержки ODANT';
    try {
        const u = uid && await globalThis.WORK?.get_item?.(storage?.$users?.path ? `${storage.$users.path}/${uid}` : '').catch(() => null);
        if (u) {
            await u.init?.catch?.(() => {});
            label = u.DATA?.label || u.label || label;
        }
    }
    catch { /* ignore */ }
    return { uid: uid || 'SUPPORT', name: String(label) };
}

function parseJsonBody(params = {}, post) {
    const raw = post ?? params?.post ?? params?.body;
    if (typeof raw === 'string' && raw.trim()) {
        try { return JSON.parse(raw); } catch { return {}; }
    }
    if (raw && typeof raw === 'object' && !Buffer.isBuffer(raw))
        return raw;
    return params;
}

function parseAiJsonReply(rawText = '') {
    const text = String(rawText || '').trim();
    const match = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = match ? match[1].trim() : text;
    try {
        const obj = JSON.parse(candidate);
        if (obj && typeof obj === 'object')
            return obj;
    }
    catch {
        const brace = candidate.match(/\{[\s\S]*\}/);
        if (brace) {
            try { return JSON.parse(brace[0]); } catch { /* ignore */ }
        }
    }
    return {
        category: 'Общий вопрос',
        severity: 'medium',
        module: 'WORK',
        rootCause: '',
        engineerSummary: text.slice(0, 1000),
        preliminaryReply: text.slice(0, 1500),
        needsEngineer: true,
        resolvedByAi: false,
    };
}

/**
 * Запустить ИИ-разбор обращения (текст + скриншот + стоп-кадры видео + техконтекст).
 */
export async function analyzeTicketWithAi(storage, ticketId, { fetchImpl = globalThis.fetch } = {}) {
    const store = readDeskStore(storage);
    const t = store.tickets.find(x => x.ticketId === ticketId);
    if (!t)
        throw new Error(`Обращение ${ticketId} не найдено`);

    const cfg = readDeskAiConfig(storage);
    if (!cfg.enabled) {
        t.aiSummary = { status: 'disabled', updatedAt: Date.now() };
        writeDeskStore(storage, store);
        return t;
    }

    const firstMsg = t.messages?.[0] || {};
    const imageUrls = [];
    for (const att of [...(firstMsg.attachments || []), ...(t.keyframes || [])]) {
        if (att?.kind === 'image' || String(att?.mime || '').startsWith('image/')) {
            const u = att.id ? loadMediaAsDataUrl(storage, ticketId, att.id) : '';
            if (u) imageUrls.push({ url: u, name: att.name || 'image' });
        }
    }

    const sysPrompt = cfg.systemPrompt || [
        'Ты — старший инженер-аналитик ИИ службы поддержки платформы ODANT-WORK.',
        'Проанализируй описание проблемы пользователя, приложенные скриншоты/кадры и технический контекст (URL, форма, ошибки JS/сервера).',
        'Ответь строго в формате JSON со следующими полями:',
        '{',
        '  "category": "Интерфейс | Учёт и документы | ИИ-агенты | Права доступа | Сеть узлов WORK | Лицензии | Интеграции | Прочее",',
        '  "severity": "low | medium | high | critical",',
        '  "module": "краткое название затронутого модуля/формы",',
        '  "rootCause": "краткая техническая гипотеза причины для инженера",',
        '  "engineerSummary": "структурированная сводка и план действий для инженера (2-4 предложения)",',
        '  "preliminaryReply": "вежливый, понятный ответ пользователю на русском языке с предварительным разбором и шагами проверки",',
        '  "needsEngineer": true/false,',
        '  "resolvedByAi": true/false',
        '}',
    ].join('\n');

    const userText = [
        `Номер обращения: ${t.ticketId}`,
        `Клиент: ${t.customerName || '—'} · Автор: ${t.userName || '—'}`,
        `Тариф SLA: ${t.tierName || '—'}`,
        `Описание проблемы:\n${firstMsg.text || '(текст не указан, смотрите скриншот/видео)'}`,
        t.techContext ? `Технический контекст:\n${JSON.stringify(t.techContext, null, 2).slice(0, 3000)}` : '',
    ].filter(Boolean).join('\n\n');

    const contentParts = [
        { type: 'text', text: userText },
        ...imageUrls.slice(0, 5).map(img => ({ type: 'image_url', image_url: { url: img.url } })),
    ];

    let rawAnswer = '';
    let usedModel = '';

    // 1. Внешний OpenAI-compatible провайдер, если настроен в конфиге поддержки
    if (cfg.apiUrl && cfg.apiKey) {
        usedModel = cfg.model || 'gpt-4o-mini';
        const endpoint = cfg.apiUrl.replace(/\/+$/, '').endsWith('/chat/completions')
            ? cfg.apiUrl.replace(/\/+$/, '')
            : `${cfg.apiUrl.replace(/\/+$/, '')}/chat/completions`;
        const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${cfg.apiKey}`,
            },
            body: JSON.stringify({
                model: usedModel,
                temperature: 0.2,
                max_tokens: 1400,
                messages: [
                    { role: 'system', content: sysPrompt },
                    { role: 'user', content: imageUrls.length ? contentParts : userText },
                ],
            }),
            signal: AbortSignal.timeout(45_000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok)
            throw new Error(data?.error?.message || `AI API HTTP ${res.status}`);
        rawAnswer = String(data?.choices?.[0]?.message?.content || '').trim();
    }
    else {
        // 2. Встроенная активная чат-модель WORK
        const { findFirstAvailableChatModel, listAvailableChatModels } = await import('../agent/index.js');
        const models = await listAvailableChatModels().catch(() => []);
        const chosenPath = cfg.model
            || models.find(m => m.capabilities?.includes('vision'))?.path
            || (await findFirstAvailableChatModel().catch(() => ''));
        if (chosenPath) {
            const mItem = await globalThis.WORK?.get_item?.(chosenPath).catch(() => null);
            if (mItem && typeof mItem.streamChat === 'function') {
                usedModel = mItem.DATA?.label || mItem.id || chosenPath;
                const chunks = [];
                for await (const ch of mItem.streamChat({
                    system: sysPrompt,
                    messages: [{ role: 'user', content: imageUrls.length ? contentParts : userText }],
                    maxTokens: 1400,
                    temperature: 0.2,
                })) {
                    if (typeof ch === 'string') chunks.push(ch);
                    else if (ch?.text) chunks.push(ch.text);
                    else if (ch?.delta) chunks.push(ch.delta);
                }
                rawAnswer = chunks.join('').trim();
            }
        }
    }

    if (!rawAnswer) {
        // Фоллбэк без настроенного LLM: эвристический разбор по техконтексту
        const errs = Array.isArray(t.techContext?.recentErrors) ? t.techContext.recentErrors : [];
        const fallbackSummary = {
            status: 'fallback',
            model: 'heuristic',
            category: errs.length ? 'Ошибка клиента' : 'Обращение в поддержку',
            severity: errs.length ? 'high' : 'medium',
            module: t.techContext?.focusedPath || 'WORK',
            rootCause: errs.length ? String(errs[0]?.message || '').slice(0, 240) : 'Требуется проверка инженера по приложенным материалам',
            engineerSummary: `Обращение принято. ${imageUrls.length ? `Приложено изображений: ${imageUrls.length}. ` : ''}${errs.length ? `Обнаружено ошибок JS: ${errs.length}.` : ''}`,
            preliminaryReply: [
                'Обращение принято в работу службой поддержки ODANT-WORK.',
                t.techContext?.focusedPath ? `Зафиксирован контекст: ${t.techContext.focusedPath}.` : '',
                errs.length ? `Обнаружена ошибка в журнале браузера: «${String(errs[0]?.message || '').slice(0, 160)}» — передано инженеру.` : 'Материалы переданы дежурному специалисту.',
            ].filter(Boolean).join('\n'),
            needsEngineer: true,
            resolvedByAi: false,
            updatedAt: Date.now(),
        };
        t.aiSummary = fallbackSummary;
        if (cfg.autoReply && !t.messages.some(m => m.isAi)) {
            t.messages.push({
                id: 'msg_' + crypto.randomBytes(6).toString('hex'),
                from: 'support',
                role: 'ai',
                isAi: true,
                author: 'Предварительный разбор ИИ',
                text: fallbackSummary.preliminaryReply,
                time: Date.now(),
            });
        }
        t.updatedAt = Date.now();
        writeDeskStore(storage, store);
        await pushTicketUpdateToClient(t).catch(() => {});
        return t;
    }

    const parsed = parseAiJsonReply(rawAnswer);
    const now = Date.now();
    t.aiSummary = {
        status: 'done',
        model: usedModel || 'ai',
        category: String(parsed.category || 'Общий вопрос'),
        severity: String(parsed.severity || 'medium'),
        module: String(parsed.module || 'WORK'),
        rootCause: String(parsed.rootCause || ''),
        engineerSummary: String(parsed.engineerSummary || ''),
        preliminaryReply: String(parsed.preliminaryReply || ''),
        needsEngineer: parsed.needsEngineer !== false,
        resolvedByAi: Boolean(parsed.resolvedByAi),
        updatedAt: now,
    };

    if (cfg.autoReply && t.aiSummary.preliminaryReply && !t.messages.some(m => m.isAi)) {
        t.messages.push({
            id: 'msg_' + crypto.randomBytes(6).toString('hex'),
            from: 'support',
            role: 'ai',
            isAi: true,
            author: 'Предварительный разбор ИИ',
            text: t.aiSummary.preliminaryReply,
            time: now,
        });
    }
    t.updatedAt = now;
    writeDeskStore(storage, store);
    await pushTicketUpdateToClient(t).catch(() => {});
    return t;
}

/**
 * Доставить обновление тикета обратно на клиентский WORK (прямой push если есть origin, иначе Relay Mailbox).
 */
export async function pushTicketUpdateToClient(ticket) {
    if (!ticket?.clientNodeId)
        return { skipped: true };
    const targetId = String(ticket.clientNodeId).toUpperCase();
    if (targetId === serverId)
        return { local: true };

    const clientNode = await findNode(targetId).catch(() => null);
    const origin = clientNode?.origin || ticket.clientOrigin || '';
    const sanitized = sanitizeDeskTicket(ticket);

    if (origin && /^https?:\/\//i.test(origin)) {
        try {
            await nodeFetch(
                { host_id: targetId, origin },
                {
                    path: '/',
                    method: 'support_node_push',
                    post: { ticket: sanitized },
                    enroll: true,
                    timeoutMs: 8000,
                }
            );
            return { ok: true, mode: 'direct_push' };
        }
        catch { /* fallback to relay mailbox */ }
    }

    await mailboxEnqueue({
        toNode: targetId,
        fromNode: serverId,
        kind: 'support_ticket_update',
        payload: {
            fromNode: serverId,
            toNode: targetId,
            targetPath: '/',
            method: 'support_node_push',
            post: { ticket: sanitized },
            created: Date.now(),
        },
    }).catch(() => {});
    return { ok: true, mode: 'relay_mailbox' };
}

function sanitizeDeskTicket(t) {
    if (!t) return null;
    const copy = structuredClone(t);
    copy.remote = getDeskRemoteSummary(t.ticketId);
    return copy;
}

/**
 * Принять обращение от клиентского узла WORK (`work-node/2`) или локально.
 */
export async function ingestDeskTicket(storage, params = {}, post) {
    const body = parseJsonBody(params, post);
    const principal = params?.session?.principal;
    const clientNodeId = String(body.clientNodeId || (principal?.kind === 'node' ? principal.id : '') || serverId).toUpperCase();
    const clientOrigin = String(body.clientOrigin || '').trim();
    const text = String(body.text || '').trim();
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    const rawKeyframes = Array.isArray(body.keyframes) ? body.keyframes : [];
    if (!text && !rawAttachments.length)
        throw new Error('Опишите проблему или приложите скриншот / видео');

    const store = readDeskStore(storage);
    const now = Date.now();
    const ticketId = String(body.ticketId || '').trim() || ('TCK-' + String(store.tickets.length + 1).padStart(4, '0') + '-' + crypto.randomBytes(2).toString('hex').toUpperCase());
    const savedAtts = saveDeskMedia(storage, ticketId, rawAttachments);
    const savedKeyframes = saveDeskMedia(storage, ticketId, rawKeyframes);
    const reactionMinutes = Number(body.reactionMinutes || 240);

    const ticket = {
        ticketId,
        clientNodeId,
        clientOrigin,
        serverId: String(body.serverId || clientNodeId),
        serverName: String(body.serverName || 'WORK'),
        customerName: String(body.customerName || body.serverName || 'Клиент WORK'),
        licenseId: String(body.licenseId || ''),
        ownerAccountId: String(body.ownerAccountId || ''),
        userId: String(body.userId || principal?.actorId || ''),
        userName: String(body.userName || principal?.actorLabel || body.userId || 'Пользователь WORK'),
        userEmail: String(body.userEmail || ''),
        tier: String(body.tier || 'trial'),
        tierName: String(body.tierName || 'Поддержка WORK'),
        reactionMinutes,
        reactionLabel: String(body.reactionLabel || 'до 4 часов'),
        slaDeadlineAt: now + reactionMinutes * 60_000,
        status: 'open',
        assignedSupportId: '',
        assignedSupportName: '',
        techContext: body.techContext && typeof body.techContext === 'object' ? body.techContext : null,
        attachments: savedAtts,
        keyframes: savedKeyframes,
        aiSummary: { status: 'pending', updatedAt: now },
        createdAt: now,
        updatedAt: now,
        firstReplyAt: null,
        slaMet: null,
        escalatedTo: null,
        messages: [
            {
                id: 'msg_' + crypto.randomBytes(6).toString('hex'),
                from: 'client',
                author: String(body.userName || 'Пользователь WORK'),
                userId: String(body.userId || ''),
                text: text || 'Скриншот / запись проблемы без текстового описания',
                attachments: savedAtts,
                time: now,
            },
        ],
    };

    store.tickets.unshift(ticket);
    writeDeskStore(storage, store);

    if (body.syncAi === true) {
        await analyzeTicketWithAi(storage, ticketId).catch(err => {
            const st = readDeskStore(storage);
            const cur = st.tickets.find(x => x.ticketId === ticketId);
            if (cur) {
                cur.aiSummary = { status: 'error', error: String(err?.message || err), updatedAt: Date.now() };
                writeDeskStore(storage, st);
            }
        });
        const refreshed = readDeskStore(storage).tickets.find(x => x.ticketId === ticketId) || ticket;
        return { ok: true, ticket: sanitizeDeskTicket(refreshed) };
    }

    // Фоновый запуск ИИ-разбора (не задерживает ответ клиенту о приёме тикета)
    setTimeout(() => {
        analyzeTicketWithAi(storage, ticketId).catch(() => {});
    }, 10).unref?.();

    return { ok: true, ticket: sanitizeDeskTicket(ticket) };
}

export async function listDeskTickets(storage, params = {}) {
    const store = readDeskStore(storage);
    const statusFilter = String(params.status || '').trim();
    const catFilter = String(params.category || '').trim();
    const q = String(params.q || params.query || '').trim().toLowerCase();

    const all = store.tickets || [];
    const filtered = all.filter(t => {
        if (statusFilter && statusFilter !== 'all' && t.status !== statusFilter)
            return false;
        if (catFilter && t.aiSummary?.category !== catFilter)
            return false;
        if (q) {
            const hay = [
                t.ticketId,
                t.customerName,
                t.userName,
                t.userEmail,
                t.aiSummary?.category,
                t.aiSummary?.engineerSummary,
                ...(t.messages || []).map(m => m.text),
            ].join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    }).map(sanitizeDeskTicket);

    const byStatus = { open: 0, in_progress: 0, answered: 0, closed: 0 };
    let slaChecked = 0;
    let slaOk = 0;
    let totalReactionMs = 0;
    let reactionCount = 0;
    for (const t of all) {
        if (byStatus[t.status] !== undefined) byStatus[t.status]++;
        if (t.firstReplyAt && t.createdAt) {
            totalReactionMs += Math.max(0, t.firstReplyAt - t.createdAt);
            reactionCount++;
        }
        if (t.slaMet === true) { slaChecked++; slaOk++; }
        else if (t.slaMet === false) { slaChecked++; }
    }

    return {
        ok: true,
        tickets: filtered,
        stats: {
            total: all.length,
            byStatus,
            avgReactionMin: reactionCount ? Math.round(totalReactionMs / reactionCount / 60_000) : 0,
            slaPct: slaChecked ? Math.round((slaOk / slaChecked) * 100) : 100,
        },
        aiConfig: {
            enabled: readDeskAiConfig(storage).enabled,
            autoReply: readDeskAiConfig(storage).autoReply,
            model: readDeskAiConfig(storage).model,
        },
    };
}

export async function takeDeskTicket(storage, params = {}, post) {
    const body = parseJsonBody(params, post);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    const staff = await resolveStaffActor(storage, params);
    const store = readDeskStore(storage);
    const t = store.tickets.find(x => x.ticketId === ticketId);
    if (!t) throw new Error(`Обращение ${ticketId} не найдено`);
    const now = Date.now();
    if (!t.firstReplyAt) {
        t.firstReplyAt = now;
        t.slaMet = now <= Number(t.slaDeadlineAt || now);
    }
    if (t.status !== 'closed')
        t.status = 'in_progress';
    t.assignedSupportId = staff.uid;
    t.assignedSupportName = staff.name;
    t.takenAt = now;
    t.updatedAt = now;
    writeDeskStore(storage, store);
    await pushTicketUpdateToClient(t).catch(() => {});
    return { ok: true, ticket: sanitizeDeskTicket(t) };
}

export async function replyDeskTicket(storage, params = {}, post) {
    const body = parseJsonBody(params, post);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    const text = String(body.text || '').trim();
    const principal = params?.session?.principal;
    const isClientNode = principal?.kind === 'node' || body.from === 'client';
    if (!ticketId) throw new Error('Не указан номер обращения');
    if (!text && !(Array.isArray(body.attachments) && body.attachments.length))
        throw new Error('Введите текст сообщения');

    const store = readDeskStore(storage);
    const t = store.tickets.find(x => x.ticketId === ticketId);
    if (!t) throw new Error(`Обращение ${ticketId} не найдено`);
    const now = Date.now();
    const savedAtts = saveDeskMedia(storage, ticketId, body.attachments || []);

    if (isClientNode) {
        t.messages.push({
            id: 'msg_' + crypto.randomBytes(6).toString('hex'),
            from: 'client',
            author: String(body.author || principal?.actorLabel || t.userName || 'Пользователь WORK'),
            userId: String(body.userId || principal?.actorId || ''),
            text,
            ...(savedAtts.length ? { attachments: savedAtts } : {}),
            time: now,
        });
        if (t.status === 'answered' || t.status === 'closed')
            t.status = t.assignedSupportId ? 'in_progress' : 'open';
    }
    else {
        const staff = await resolveStaffActor(storage, params);
        if (!t.firstReplyAt) {
            t.firstReplyAt = now;
            t.slaMet = now <= Number(t.slaDeadlineAt || now);
        }
        if (!t.assignedSupportId) {
            t.assignedSupportId = staff.uid;
            t.assignedSupportName = staff.name;
        }
        t.status = body.keepInProgress ? 'in_progress' : 'answered';
        t.messages.push({
            id: 'msg_' + crypto.randomBytes(6).toString('hex'),
            from: 'support',
            role: 'engineer',
            author: staff.name,
            text,
            ...(savedAtts.length ? { attachments: savedAtts } : {}),
            time: now,
        });
    }
    t.updatedAt = now;
    writeDeskStore(storage, store);
    if (!isClientNode)
        await pushTicketUpdateToClient(t).catch(() => {});
    return { ok: true, ticket: sanitizeDeskTicket(t) };
}

export async function closeDeskTicket(storage, params = {}, post) {
    const body = parseJsonBody(params, post);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    const store = readDeskStore(storage);
    const t = store.tickets.find(x => x.ticketId === ticketId);
    if (!t) throw new Error(`Обращение ${ticketId} не найдено`);
    const now = Date.now();
    t.status = 'closed';
    t.closedAt = now;
    t.updatedAt = now;
    writeDeskStore(storage, store);
    await pushTicketUpdateToClient(t).catch(() => {});
    return { ok: true, ticket: sanitizeDeskTicket(t) };
}

export async function escalateDeskTicket(storage, params = {}, post) {
    const body = parseJsonBody(params, post);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    const store = readDeskStore(storage);
    const t = store.tickets.find(x => x.ticketId === ticketId);
    if (!t) throw new Error(`Обращение ${ticketId} не найдено`);

    const cfg = readDeskAiConfig(storage);
    const targetId = String(body.targetNodeId || cfg.centralNodeId || '').toUpperCase();
    let targetOrigin = String(body.targetOrigin || cfg.centralNodeOrigin || '').trim();
    if (targetId && !targetOrigin) {
        const n = await findNode(targetId).catch(() => null);
        if (n?.origin) targetOrigin = n.origin;
    }
    if (!targetOrigin)
        throw new Error('Не указан головной узел поддержки ODANT для эскалации');

    const res = await nodeFetch(
        { host_id: targetId || serverId, origin: targetOrigin },
        {
            path: '/',
            method: 'support_desk_ingest',
            post: {
                ticketId: t.ticketId,
                clientNodeId: t.clientNodeId,
                clientOrigin: t.clientOrigin,
                serverId: t.serverId,
                serverName: t.serverName,
                customerName: t.customerName,
                userId: t.userId,
                userName: t.userName,
                userEmail: t.userEmail,
                tier: t.tier,
                tierName: t.tierName,
                text: `[Эскалация от партнёра]\n${t.messages?.[0]?.text || ''}`,
                techContext: t.techContext,
            },
            enroll: true,
        }
    );
    t.escalatedTo = { nodeId: targetId, origin: targetOrigin, at: Date.now() };
    t.updatedAt = Date.now();
    writeDeskStore(storage, store);
    return { ok: true, escalated: true, ticket: sanitizeDeskTicket(t), remote: res };
}

export async function getDeskDelta(storage, params = {}) {
    const principal = params?.session?.principal;
    const clientNodeId = String(params.clientNodeId || (principal?.kind === 'node' ? principal.id : '') || '').toUpperCase();
    const since = Number(params.since || 0);
    const store = readDeskStore(storage);
    const matches = (store.tickets || []).filter(t => {
        if (clientNodeId && String(t.clientNodeId || '').toUpperCase() !== clientNodeId)
            return false;
        return Number(t.updatedAt || t.createdAt || 0) > since;
    });
    return { ok: true, tickets: matches.map(sanitizeDeskTicket), serverTime: Date.now() };
}

export async function getDeskMedia(storage, params = {}) {
    const ticketId = String(params.ticketId || '').trim();
    const file = String(params.file || '').trim();
    const dataUrl = loadMediaAsDataUrl(storage, ticketId, file);
    if (!dataUrl)
        throw new Error('Файл не найден');
    const mime = dataUrl.slice(5, dataUrl.indexOf(';')) || 'application/octet-stream';
    return { ok: true, mime, dataUrl };
}

// Встроенный signaling-релей Remote Desktop на WORK-узле поддержки
const _deskRemote = new Map();

function getDeskRemoteState(ticketId) {
    let s = _deskRemote.get(ticketId);
    if (!s) {
        s = {
            state: 'idle',
            mode: 'view',
            requestedBy: null,
            offer: null,
            offerSeq: 0,
            answer: null,
            operatorIce: [],
            clientIce: [],
            controlEvents: [],
            frame: null,
            updatedAt: Date.now(),
        };
        _deskRemote.set(ticketId, s);
    }
    return s;
}

function getDeskRemoteSummary(ticketId) {
    const s = _deskRemote.get(ticketId);
    if (!s) return { state: 'idle' };
    return {
        state: s.state,
        mode: s.mode,
        requestedBy: s.requestedBy,
        updatedAt: s.updatedAt,
    };
}

export async function deskRemoteSignal(storage, params = {}, post) {
    const body = parseJsonBody(params, post);
    const ticketId = String(body.ticketId || params.ticketId || '').trim();
    if (!ticketId) throw new Error('Не указан номер обращения');
    const store = readDeskStore(storage);
    const t = store.tickets.find(x => x.ticketId === ticketId);
    if (!t) throw new Error(`Обращение ${ticketId} не найдено`);

    const s = getDeskRemoteState(ticketId);
    const principal = params?.session?.principal;
    const isClient = principal?.kind === 'node' || body.side === 'client';
    const action = String(body.action || 'poll');
    s.updatedAt = Date.now();

    if (isClient) {
        if (action === 'start') {
            s.state = 'active';
            s.mode = body.mode === 'control' ? 'control' : 'view';
            s.offer = null; s.answer = null; s.operatorIce = []; s.clientIce = []; s.controlEvents = [];
        }
        else if (action === 'mode') {
            s.mode = body.mode === 'control' ? 'control' : 'view';
        }
        else if (action === 'answer' && body.answer) {
            s.answer = body.answer;
        }
        else if (action === 'ice' && body.candidate) {
            s.clientIce.push(body.candidate);
        }
        else if (action === 'frame' && body.dataUrl) {
            s.frame = { dataUrl: body.dataUrl, width: body.width || 0, height: body.height || 0, time: Date.now() };
        }
        else if (action === 'reject' || action === 'end') {
            s.state = 'ended';
        }
        const ice = s.operatorIce.splice(0, 50);
        const events = s.controlEvents.splice(0, 100).filter(ev => s.mode === 'control' || ev.type === 'pointer');
        return { ok: true, remote: { state: s.state, mode: s.mode, offer: s.offer, ice, controlEvents: events } };
    }

    const staff = await resolveStaffActor(storage, params);
    if (action === 'request') {
        s.state = 'requested';
        s.requestedBy = { engineerId: staff.uid, engineerName: staff.name, at: Date.now() };
        t.updatedAt = Date.now();
        writeDeskStore(storage, store);
        await pushTicketUpdateToClient(t).catch(() => {});
    }
    else if (action === 'offer' && body.offer) {
        s.offerSeq++;
        s.offer = { ...body.offer, seq: s.offerSeq };
    }
    else if (action === 'ice' && body.candidate) {
        s.operatorIce.push(body.candidate);
    }
    else if (action === 'control' && Array.isArray(body.events)) {
        for (const ev of body.events) {
            if (ev && (s.mode === 'control' || ev.type === 'pointer'))
                s.controlEvents.push(ev);
        }
    }
    else if (action === 'end') {
        s.state = 'ended';
    }
    const clientIce = s.clientIce.splice(0, 50);
    return {
        ok: true,
        remote: {
            state: s.state,
            mode: s.mode,
            answer: s.answer,
            clientIce,
            frame: s.frame,
        },
    };
}

export const SUPPORT_DESK_METHODS = Object.freeze({
    support_desk_ingest: {
        level: 'user',
        fn: async function (p = {}, post) { return ingestDeskTicket(this, p, post); },
    },
    support_desk_list: {
        level: 'user',
        fn: async function (p = {}) { return listDeskTickets(this, p); },
    },
    support_desk_take: {
        level: 'user',
        fn: async function (p = {}, post) { return takeDeskTicket(this, p, post); },
    },
    support_desk_reply: {
        level: 'user',
        fn: async function (p = {}, post) { return replyDeskTicket(this, p, post); },
    },
    support_desk_close: {
        level: 'user',
        fn: async function (p = {}, post) { return closeDeskTicket(this, p, post); },
    },
    support_desk_escalate: {
        level: 'user',
        fn: async function (p = {}, post) { return escalateDeskTicket(this, p, post); },
    },
    support_desk_delta: {
        level: 'user',
        fn: async function (p = {}) { return getDeskDelta(this, p); },
    },
    support_desk_media: {
        level: 'user',
        fn: async function (p = {}) { return getDeskMedia(this, p); },
    },
    support_desk_remote: {
        level: 'user',
        fn: async function (p = {}, post) { return deskRemoteSignal(this, p, post); },
    },
    support_desk_ai_analyze: {
        level: 'user',
        fn: async function (p = {}, post) {
            const b = parseJsonBody(p, post);
            const t = await analyzeTicketWithAi(this, String(b.ticketId || p.ticketId || ''));
            return { ok: true, ticket: sanitizeDeskTicket(t) };
        },
    },
    support_desk_ai_config_get: {
        level: 'admin',
        fn: async function () {
            const cfg = readDeskAiConfig(this);
            return { ok: true, config: { ...cfg, apiKey: cfg.apiKey ? '***' + cfg.apiKey.slice(-4) : '', hasApiKey: Boolean(cfg.apiKey) } };
        },
    },
    support_desk_ai_config_save: {
        level: 'admin',
        fn: async function (p = {}, post) {
            return { ok: true, config: saveDeskAiConfig(this, parseJsonBody(p, post)) };
        },
    },
});
