// @ts-check
/**
 * Пакетное подтверждение однотипных обратимых действий (антипаттерн approval fatigue).
 *
 * Правила (канон EFFECTS не ослабляется):
 *  - в пакет попадают только рядовые обратимые записи (`risk: 'write'`, без `noAlways`,
 *    без скрытых аргументов, не `call`, цель не в защищённых путях);
 *  - `danger`, `outbound`, `system` (защищённые зоны), вопросы и переносы задач не батчатся —
 *    подтверждаются по одной карточке каждый раз;
 *  - все карточки пакета должны быть однотипны (один инструмент и одна область разрешения);
 *  - пакет сначала целиком проверяется (владелец задачи, актуальность ожидания, однотипность),
 *    затем подтверждается по очереди штатным `approve()` — без «разрешить всегда».
 */
import { isProtectedPath, normalizeWorkPath } from './permissions.js';

const MAX_BATCH = 30;
const SAFE_ENTRY_STATUSES = new Set(['approval']);

/** Можно ли подтвердить это ожидающее действие в составе пакета однотипных. */
export function isBatchableApproval(entry) {
    if (!entry || typeof entry !== 'object')
        return false;
    if (!SAFE_ENTRY_STATUSES.has(String(entry.status || '')))
        return false;
    if (String(entry.risk || '') !== 'write')
        return false;
    // Признак outbound обязателен (loop.js проставляет его для каждого подтверждения):
    // legacy-записи без поля считаются «возможно outbound» и в пакет не попадают (консервативно).
    if (entry.outbound !== false)
        return false;
    if (entry.noAlways || entry.hideArgs)
        return false;
    if (String(entry.name || '') === 'call')
        return false;
    for (const k of ['path', 'target', 'folder', 'parent', 'file']) {
        const raw = entry.args?.[k];
        if (typeof raw !== 'string' || !raw.trim())
            continue;
        const target = normalizeWorkPath(raw);
        if (!target || isProtectedPath(target))
            return false;
    }
    return true;
}

/** Ключ однотипности: инструмент + область разрешения (например, имя инструмента). */
export function approvalBatchKey(entry) {
    return `${String(entry?.name || '')}|${String(entry?.approvalScope || '')}`;
}

function findEntry(items, callId) {
    for (const it of items || []) {
        for (const t of it?.tools || []) {
            if (t?.id === callId)
                return t;
            const deep = findEntry(t?.items, callId);
            if (deep)
                return deep;
        }
    }
    return null;
}

/**
 * Сводка ожидающего подтверждения из тела `.task` (для ленты задач и пакетного подтверждения).
 * Возвращает null, если задача не ждёт approval-карточки.
 */
export function taskApprovalSummary(body) {
    const w = body?.waiting;
    if (!w || w.kind !== 'approval' || !w.call)
        return null;
    const entry = findEntry(body.items, w.call);
    if (!entry)
        return null;
    const batchable = isBatchableApproval(entry);
    return {
        call: String(w.call),
        tool: String(entry.name || w.tool || ''),
        label: String(entry.approvalLabel || entry.name || w.tool || 'действие'),
        risk: String(w.risk || entry.risk || 'write'),
        purpose: String(w.purpose || entry.purpose || entry.args?.purpose || '').slice(0, 300),
        reason: String(w.reason || entry.reason || '').slice(0, 300),
        noAlways: Boolean(w.noAlways ?? entry.noAlways),
        outbound: Boolean(entry.outbound),
        batchable,
        batchKey: batchable ? approvalBatchKey(entry) : '',
        batchLabel: batchable ? String(entry.approvalLabel || entry.name || '') : '',
    };
}

/**
 * Подтвердить/отклонить пачку однотипных ожидающих подтверждений.
 * @param {{ items: { path: string, call: string }[], accept?: boolean, session?: any }} params
 * @returns {Promise<{ ok: boolean, key: string, accepted: boolean, results: any[] }>}
 */
export async function batchApproveTasks({ items, accept = false, session } = {}) {
    const uid = String(session?.uid || '').trim();
    if (!uid || session?.principal?.kind === 'node')
        throw new Error('пакетное подтверждение: только пользователь сервера');
    const list = (Array.isArray(items) ? items : [])
        .map(i => ({ path: normalizeWorkPath(String(i?.path || '')), call: String(i?.call || '') }))
        .filter(i => i.path && i.call);
    if (list.length < 2)
        throw new Error('пакетное подтверждение: нужно не менее двух однотипных карточек');
    if (list.length > MAX_BATCH)
        throw new Error('пакетное подтверждение: не более ' + MAX_BATCH + ' карточек за раз');
    if (new Set(list.map(i => i.path + '|' + i.call)).size !== list.length)
        throw new Error('пакетное подтверждение: повторяющиеся карточки');

    const WORK = globalThis.WORK;
    if (!WORK)
        throw new Error('дерево WORK недоступно');
    const { approve, assertTaskOwner } = await import('./session.js');

    // 1. Полная предварительная проверка: права владельца, актуальность, однотипность.
    const checks = [];
    let commonKey = '';
    for (const it of list) {
        const raw = await WORK.get_item(it.path).catch(() => null);
        const file = Array.isArray(raw) ? raw.at(-1) : raw;
        if (!file || typeof file.load !== 'function')
            throw new Error('задача не найдена: ' + it.path);
        await assertTaskOwner(file, { session });
        let parsed;
        try {
            parsed = JSON.parse(String(await file.load({ encoding: 'utf-8' }) || '{}'));
        }
        catch {
            throw new Error('тело задачи прочитано некорректно: ' + it.path);
        }
        const w = parsed?.waiting;
        if (!w || w.kind !== 'approval' || w.call !== it.call)
            throw new Error('карточка устарела: ' + it.path);
        const entry = findEntry(parsed.items, it.call);
        if (!entry || !isBatchableApproval(entry))
            throw new Error('действие не входит в пакет однотипных обратимых подтверждений: ' + it.path);
        const key = approvalBatchKey(entry);
        if (!commonKey)
            commonKey = key;
        else if (key !== commonKey)
            throw new Error('подтверждения не однотипны: ' + it.path);
        checks.push({ file, call: it.call });
    }

    // 2. Применение по очереди штатным approve() (без always/persist).
    const results = [];
    for (const c of checks) {
        try {
            const res = await approve(c.file, { call: c.call, accept: !!accept, session });
            results.push({ ok: Boolean(res?.ok), ...(res && typeof res === 'object' ? res : {}) });
        }
        catch (e) {
            results.push({ ok: false, error: String(e?.message || e) });
        }
    }
    return { ok: results.every(r => r.ok), key: commonKey, accepted: !!accept, results };
}
