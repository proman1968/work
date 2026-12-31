// @ts-check
/**
 * Сессия задачи (.task, версия 2) — тонкий хост ленты для цикла агента.
 *
 * Тело файла (JSON):
 *   { type:'task', version:2, name, title, created, model, effort, effortBy?:'agent'|'external', mode:'auto'|'ask'|'plan',
 *     status:'idle'|'running'|'waiting'|'needs_review'|'stopped'|'error'|'limit',
 *     items:[…лента, см. loop.js…], todos:[{content,status}], allowed:[имена инструментов],
+ *     results:[{snapshot,title,time}] — файлы-результаты, отмеченные publish для общей ленты,
 *     waiting?:{ kind:'approval'|'question', item, call } }
 *
 * Состояние выполнения — в памяти процесса по файлу: AbortController, ожидания человека,
 * замок (одна петля на файл). Лента на диске — всегда целостна (атомарная запись),
 * поэтому рестарт сервера не теряет работу: незакрытые вызовы помечаются interrupted,
 * ожидание подтверждения/ответа принимается и после рестарта.
 *
 * События в UI (session.send): chat.start / chat.done (занятость), task.state { status },
 * task.delta { item, field, token } (стрим), { path } — файл изменился (перечитать).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { log } from './log.js';
import { runLoop, maybeCompact, markInterrupted } from './loop.js';
import { createEnv, shouldEnforceAgentLicense, recordAiRuntimeError, clearAiRuntimeError } from './index.js';
import { inferInitialGroups } from './tools/tool-groups.js';
import { assertAgentSystemLicensed } from '../license/index.js';
import { genId, isAuthErrorMessage, isRateLimitError, isTransientEngineError, maskSensitiveArgs } from './util.js';
import { collectUndo, applyUndo } from './undo.js';
import { deleteShotFiles, shotPathsOf, migrateShotsToFiles } from './shots.js';
import { getItem, callAs, writeFile } from './tools/work.js';
import { resolveTargetPlace, checkTargetMoveAccess } from './scope.js';
import * as LOGS from '../../server/logs.js';
import * as CHAT from '../../server/chat-threads.js';
import * as REFS from '../../server/access/refs.js';
import * as USER_SECRETS from './user-secrets.js';
import * as USER_PERMISSIONS from './user-permissions.js';
import { DIALOG_SYSTEM, dialogContext, classifyVoiceUtterance, BACKGROUND_ACK, backgroundAnnouncement } from './voice-dialog.js';
import { costOf, recordUsage, budgetExceeded } from './cost.js';

const RUNS = new Map();
const MODES = ['auto', 'ask', 'plan'];

function stateOf(file) {
    const key = file.real_dir || file.dir || file.path;
    let s = RUNS.get(key);
    if (!s)
        RUNS.set(key, s = { key, body: null, controller: null, waiters: new Map(), running: null, writing: null, again: false });
    s.file = file;
    return s;
}

/** Нормализация тела; v1 (старый движок) → v2 одноразово.
 * @param {string | { [key: string]: any }} raw
 * @returns {TaskBody}
 */
export function normalizeBody(raw) {
    const body = raw && typeof raw === 'object' ? raw : {};
    if (body.version !== 2) {
        const legacy = Array.isArray(body.items) && body.items.length && !body.version;
        const items = legacy ? migrateLegacy(body.items) : (Array.isArray(body.items) ? body.items : []);
        for (const k of ['using_blocks', 'goal', 'skill', 'todo', 'halt', 'waiting', 'system', 'pursue'])
            delete body[k];
        body.items = items;
        body.version = 2;
        if (legacy)
            body.legacy = true;
    }
    body.type = 'task';
    body.items ??= [];
    body.todos ??= [];
    body.allowed ??= [];
    body.results ??= [];
    if (!MODES.includes(body.mode))
        body.mode = body.mode === 'build' || body.mode === 'do' ? 'auto' : 'auto';
    body.status ??= 'idle';
    return body;
}

function migrateLegacy(blocks) {
    const out = [];
    const walk = (list, depth) => {
        for (const b of list || []) {
            if (!b || b.hidden)
                continue;
            if (b.type === 'prompt' && depth === 0) {
                out.push({ id: b.id || genId(), type: 'user', time: b.time || Date.now(), content: String(b.content || '') });
                continue;
            }
            if (b.content && !b.ignore) {
                const head = b.label && depth > 0 ? '**' + b.label + '**\n\n' : '';
                out.push({ id: b.id || genId(), type: 'assistant', time: b.time || Date.now(), content: head + String(b.content), legacy: b.type, error: b.error || undefined });
            }
            if (Array.isArray(b.items))
                walk(b.items, depth + 1);
        }
    };
    walk(blocks, 0);
    return out;
}

/** Базовое активное время по уже записанным элементам ленты (оценка для задач без body.timing). */
export function seedTimingFromItems(items) {
    let activeMs = 0;
    const walk = (list) => {
        for (const it of list || []) {
            if (!it || it.type !== 'assistant')
                continue;
            activeMs += Math.max(0, Number(it.durationMs) || 0);
            for (const t of it.tools || []) {
                if (Array.isArray(t?.items) && t.items.length)
                    walk(t.items);
                else if (t)
                    activeMs += Math.max(0, Number(t.durationMs) || 0);
            }
        }
    };
    walk(items);
    return activeMs;
}

function ensureTiming(body, { resetRun = false } = {}) {
    if (!body || typeof body !== 'object')
        return null;
    if (!body.timing || typeof body.timing !== 'object') {
        body.timing = {
            activeMs: seedTimingFromItems(body.items),
            runActiveMs: 0,
            startedAt: 0,
        };
    }
    body.timing.activeMs = Math.max(0, Number(body.timing.activeMs) || 0);
    body.timing.runActiveMs = resetRun ? 0 : Math.max(0, Number(body.timing.runActiveMs) || 0);
    body.timing.startedAt = Math.max(0, Number(body.timing.startedAt) || 0);
    return body.timing;
}

export function beginActiveSegment(body, now = Date.now(), { resetRun = false } = {}) {
    const t = ensureTiming(body, { resetRun });
    if (!t)
        return;
    if (!t.startedAt)
        t.startedAt = now;
}

export function pauseActiveSegment(body, now = Date.now()) {
    const t = body?.timing;
    if (!t || !t.startedAt)
        return 0;
    const dt = Math.max(0, now - Number(t.startedAt));
    t.activeMs = (Number(t.activeMs) || 0) + dt;
    t.runActiveMs = (Number(t.runActiveMs) || 0) + dt;
    t.startedAt = 0;
    return dt;
}

export function checkpointActiveSegment(body, now = Date.now()) {
    const t = body?.timing;
    if (!t || !t.startedAt)
        return 0;
    const dt = Math.max(0, now - Number(t.startedAt));
    t.activeMs = (Number(t.activeMs) || 0) + dt;
    t.runActiveMs = (Number(t.runActiveMs) || 0) + dt;
    t.startedAt = now;
    return dt;
}

/** Тело: в работе — из памяти, иначе с диска (его могли поменять снаружи).
 * @param {any} file  элемент .task
 * @returns {Promise<TaskBody>}
 */
export async function getBody(file) {
    const s = stateOf(file);
    if ((s.running || s.writing) && s.body)
        return s.body;
    let raw = '';
    try {
        raw = String(await file.load({ encoding: 'utf-8' }) ?? '');
    }
    catch (e) { log.debug('task.load', e); /* нового файла ещё нет */ }
    // Пока шло чтение с диска, задача могла уже запуститься в памяти — не затираем живой s.body!
    if ((s.running || s.writing) && s.body)
        return s.body;
    let parsed;
    try {
        parsed = raw.trim() ? JSON.parse(raw) : {};
    }
    catch {
        parsed = { items: [{ id: genId(), type: 'error', time: Date.now(), content: 'Файл задачи повреждён (не JSON) — начата новая лента.' }] };
    }
    const next = normalizeBody(parsed);
    if (!s.running && next.timing && typeof next.timing === 'object' && Number(next.timing.startedAt) > 0)
        pauseActiveSegment(next, Math.max(Number(next.timing.startedAt) || 0, Number(next.updated) || 0));
    // Если на диске ещё пустой стартовый файл, а в памяти s.body уже содержит реплики — сохраняем память
    if (s.body?.items?.length && !next.items?.length)
        return s.body;
    s.body = next;
    return s.body;
}

/** Ленивая миграция старой задачи при открытии: скриншоты data-URL → файлы (тело облегчается до возврата
 *  клиенту) и перехват секретов из реплик в #system с уборкой их из name/title. */
export async function sanitizeTaskOnOpen(file, session = null) {
    const s = stateOf(file);
    const body = await getBody(file);
    // Ленивая миграция старых скриншотов data-URL → файлы: тело облегчается ДО возврата клиенту.
    // Накопленный base64 не едет на клиент (критично для устройств с ограниченной памятью, напр. Mac).
    // Только вне running (не гонимся с агентом); один скан за сессию состояния.
    if (!s.running && !s._shotsMigrated) {
        s._shotsMigrated = true;
        if (await migrateShotsToFiles(body, file)) {
            s.body = body;
            // ошибка записи не роняет открытие: тело в памяти уже лёгкое (его и вернём),
            // флаг сбрасываем — миграция повторится при следующем открытии.
            try { await save(s, session); }
            catch (e) { s._shotsMigrated = false; log.debug('shot.migrate.save', e?.message || e); }
        }
    }
    const uid = String(session?.uid || s.uid || '');
    if (!uid)
        return body;
    const quick = /(?:парол[ья]?|password|passwd|pwd|токен|token|api[\s_-]?key|secret|bearer|логин|login|gh[pousr]_|sk-|eyJ[A-Za-z0-9_-]{10,}\.)/i;
    const hasSecretHint = [body.title, body.name, body.prompt, ...(body.items || []).filter(i => i?.type === 'user').map(i => i?.content)]
        .some(v => typeof v === 'string' && quick.test(v));
    if (!hasSecretHint)
        return body;
    if (s._secretsUid !== uid) {
        s._secretsUid = uid;
        s.uid = uid;
        await USER_SECRETS.loadVault(uid).catch(() => {});
    }
    let changed = false;
    for (const it of body.items || []) {
        if (it?.type === 'user' && typeof it.content === 'string') {
            const prep = await USER_SECRETS.prepareMessage(uid, it.content).catch(() => null);
            if (prep?.text && prep.text !== it.content) {
                it.content = prep.text;
                changed = true;
            }
        }
    }
    if (typeof body.prompt === 'string' && body.prompt) {
        const prep = await USER_SECRETS.prepareMessage(uid, body.prompt).catch(() => null);
        if (prep?.text && prep.text !== body.prompt) {
            body.prompt = prep.text;
            changed = true;
        }
    }
    const credRe = /(?:парол[ья]?|password|passwd|pwd|логин|login|secret:)/i;
    if (credRe.test(String(body.title || '')) || credRe.test(String(body.name || ''))) {
        const rawUser = (body.items || []).find(i => i?.type === 'user' && i.content)?.content || body.prompt || '';
        const safe = USER_SECRETS.deriveSafeTaskName(rawUser, []);
        if (safe && (body.title !== safe || (body.name && body.name !== safe))) {
            body.title = safe;
            if (body.name)
                body.name = safe;
            changed = true;
        }
    }
    if (changed) {
        s.body = body;
        await save(s, session);
    }
    return body;
}

/** Атомарная запись (tmp + rename), с коалесцированием частых сохранений.
 *  На Windows при занятом целевом файле пишем напрямую без unlink, чтобы файл ни на мс не исчезал с диска.
 *  `body` — тело мутатора: пока шла асинхронная работа, фоновый idle-getBody мог перечитать диск и
 *  подменить s.body; переданное тело становится авторитетным, чтобы save не сохранил подмененное. */
async function save(s, session, body) {
    if (body)
        s.body = body;
    if (s.missingOnDisk)
        return;
    if (s.writing) {
        s.again = true;
        return s.writing;
    }
    s.writing = (async () => {
        do {
            s.again = false;
            if (s.running && !s.body?.waiting && s.body?.timing?.startedAt > 0)
                checkpointActiveSegment(s.body);
            s.body.updated = Date.now();
            const uid = session?.uid || s.uid || '';
            if (uid) {
                if (s._secretsUid !== uid) {
                    s._secretsUid = uid;
                    s.uid = uid;
                    await USER_SECRETS.loadVault(uid);
                }
                USER_SECRETS.scrubObjectSync(uid, s.body);
            }
            const text = JSON.stringify(s.body, null, 2);
            const dir = s.file.real_dir || s.file.dir;
            if (!dir || !fs.existsSync(path.dirname(dir))) {
                s.missingOnDisk = true;
                return;
            }
            const tmp = dir + '.tmp';
            try {
                await WORK.fsp.writeFile(tmp, text, 'utf-8');
                await WORK.fsp.rename(tmp, dir);
            }
            catch (e) {
                if (e?.code === 'ENOENT' || !fs.existsSync(path.dirname(dir))) {
                    s.missingOnDisk = true;
                    return;
                }
                try {
                    await WORK.fsp.writeFile(dir, text, 'utf-8');
                    await WORK.fsp.unlink(tmp).catch(() => {});
                }
                catch (e2) {
                    if (e2?.code === 'ENOENT') {
                        s.missingOnDisk = true;
                        return;
                    }
                    throw e2;
                }
            }
            try {
                s.file.reset?.(undefined, { selfOnly: true });
            }
            catch (e) { log.debug('task.reset', e); /* кэш файла */ }
        } while (s.again);
    })();
    try {
        await s.writing;
    }
    finally {
        s.writing = null;
    }
    if (!s.missingOnDisk)
        session?.send?.({ path: s.file.short });
}

/** Остановить и очистить в памяти активные задачи внутри удалённого узла. */
export function invalidateTasksUnder(nodePath) {
    const norm = String(nodePath || '').replace(/\/+$/, '');
    if (!norm || norm === '/')
        return 0;
    let count = 0;
    for (const [k, s] of RUNS.entries()) {
        const p = String(s?.file?.path || s?.body?.contextPath || '').replace(/\/+$/, '');
        if (p === norm || p.startsWith(norm + '/')) {
            count++;
            s.missingOnDisk = true;
            try { s.controller?.abort(); } catch { /* ignore */ }
            for (const resolve of s.waiters?.values?.() || []) {
                try { resolve({ accept: false, content: 'Узел удалён' }); } catch { /* ignore */ }
            }
            s.waiters?.clear?.();
            RUNS.delete(k);
        }
    }
    return count;
}

function send(s, session, event) {
    session?.send?.({ ...event, path: s.file.short });
}

function setStatus(s, session, status) {
    s.body.status = status;
    send(s, session, { type: 'task.state', status });
}

function findCall(items, callId) {
    for (const it of items || []) {
        for (const t of it.tools || []) {
            if (t.id === callId)
                return { entry: t, item: it };
            const deep = findCall(t.items, callId);
            if (deep)
                return deep;
        }
    }
    return null;
}

/** Работа короче — без push о завершении (человек, скорее всего, ещё смотрит). */
export const PUSH_DONE_MIN_MS = 20_000;

/** 9.7: кнопки «Разрешить/Отклонить» в уведомлении разрешения (обрабатывает sw.js: POST file?approve). */
const APPROVAL_ACTIONS = [
    { action: 'task-approve', title: 'Разрешить' },
    { action: 'task-reject', title: 'Отклонить' },
];

/** Обрезка строки push-сообщения по границе слова (заголовок — имя задачи, тело — состояние). */
function clipPushText(v, max) {
    const t = String(v ?? '').replace(/\s+/g, ' ').trim();
    if (t.length <= max)
        return t;
    return t.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

/** Заголовок уведомления — имя задачи: крупная строка, не смешивается с текстом разрешения. */
export const PUSH_TITLE_MAX = 80;
/** Тело уведомления — состояние и что именно ждёт/вышло (одна короткая фраза). */
export const PUSH_BODY_MAX = 180;

/** Состояние задачи словами для тела уведомления. */
function pushStateText(kind, detail) {
    if (kind === 'waiting') {
        if (detail.waitingKind === 'move')
            return 'Нужен перенос задачи';
        if (detail.waitingKind === 'approval')
            return 'Нужно ваше разрешение';
        if (detail.waitingKind === 'question')
            return 'Нужен ваш ответ';
        if (detail.waitingKind === 'connect')
            return 'Нужно подключение';
        return 'Задача ждёт вас';
    }
    return { done: 'Задача выполнена', error: 'Задача прервана ошибкой', review: 'Проверьте задачу' }[kind] || 'Задача';
}

/**
 * Push-сообщение о задаче (чистая — покрыта тестами): ЗАГОЛОВОК — имя задачи (визуально
 * отдельная крупная строка), тело — состояние («Нужно ваше разрешение: …», «Задача
 * выполнена: …»), данные для service worker (url для клика, состояние, задача).
 * Ожидающее РАЗРЕШЕНИЕ — с кнопками «Разрешить/Отклонить» (service worker подтверждает
 * через POST file?approve) и признаком approval с id вызова; вопрос и прочее — без кнопок
 * (клик открывает задачу).
 * @param {{ body?: any, file?: { path?: string } }} s состояние задачи
 * @param {'waiting'|'done'|'error'|'review'} kind
 * @param {string} [text] что ждёт / что вышло
 * @param {{ waitingKind?: string, call?: string, reason?: string }} [detail] 9.7: вид ожидания
 */
export function pushMessageOf(s, kind, text, detail = {}) {
    const title = clipPushText(s.body?.title || s.body?.name, PUSH_TITLE_MAX) || 'Задача';
    const state = pushStateText(kind, detail);
    // префикс служебного вида («разрешить: …», «подключить …») не повторяем — состояние уже в теле
    const what = clipPushText(String(text || '')
        .replace(/^\s*разрешить\s*:\s*/i, '')
        .replace(/^\s*подключить\s+/i, ''), PUSH_BODY_MAX);
    const path = String(s.file?.path || '');
    const url = encodeURI(path + '/~/handlers//form/index.html');
    const isApproval = kind === 'waiting' && detail.waitingKind === 'approval' && !!detail.call;
    return {
        type: 'task:' + path, tag: 'task:' + path, title,
        body: state + (what ? ': ' + what : ''),
        data: {
            url, kind: 'task', state: kind, task: path,
            ...(isApproval ? { approval: { call: detail.call, reason: detail.reason || '' } } : {}),
        },
        ...(isApproval ? { actions: APPROVAL_ACTIONS } : {}),
        requireInteraction: kind === 'waiting' || kind === 'review',
        renotify: kind === 'waiting' || kind === 'review',
    };
}

/**
 * Считать ли завершение хода «выполненной задачей» для отправки push/мессенджера:
 * только если работа шла не быстрее PUSH_DONE_MIN_MS И были реальные действия
 * (вызовы инструментов агента или фоновый/плановый запуск), чтобы обычный диалог
 * вроде «привет» (даже при долгом прогреве локальной модели) не слал пуши.
 */
export function shouldNotifyTaskDone(s, session, startItemCount = 0, now = Date.now()) {
    const started = Number(s?.runStartedAt || s?.startedAt || 0);
    if (!started || now - started < PUSH_DONE_MIN_MS)
        return false;
    if (session?.scheduled || session?.background || s?.body?.childAgent)
        return true;
    const from = Number.isFinite(s?.runStartItemCount) ? s.runStartItemCount : startItemCount;
    const items = Array.isArray(s?.body?.items) ? s.body.items.slice(Math.max(0, from)) : [];
    return items.some(it => Array.isArray(it?.tools) && it.tools.length > 0);
}

/**
 * Push пользователю: задача ждёт его / закончила долгую работу / упала.
 * Показывать ли — решает service worker: если эта задача уже открыта на экране (в видимой
 * вкладке — в проводнике или отдельной страницей), уведомление не показывается.
 * 9.7: ожидающее разрешение — с кнопками «Разрешить/Отклонить» прямо в уведомлении.
 */
async function pushNotify(s, session, kind, text, detail = {}) {
    const uid = session?.uid;
    if (!uid || process.env.WORK_TEST)
        return;
    let visibleOnScreen = false;
    try {
        const { isTaskVisibleToUser } = await import('../../host/websocket.js');
        visibleOnScreen = isTaskVisibleToUser(uid, s.file?.path);
    }
    catch { /* ignore */ }
    if (!visibleOnScreen) {
        try {
            const { sendPushNotification, removePushSubscription } = await import('../../host/push.js');
            await sendPushNotification({ receivers: [uid], message: pushMessageOf(s, kind, text, detail) }, removePushSubscription);
        }
        catch (e) {
            console.warn('[task push]', e.message);
        }
    }
    if (!(session?.scheduled && kind === 'done') && !visibleOnScreen) {
        try {
            const { notifyTaskEvent } = await import('../notify/index.js');
            await notifyTaskEvent({ file: s.file, uid, kind, text, detail });
        }
        catch (e) {
            console.warn('[task messenger]', e.message);
        }
    }
}

function lastAnswer(body) {
    const it = [...(body.items || [])].reverse().find(i => i.type === 'assistant' && i.content && !i.error);
    return String(it?.content || '').split('\n').find(l => l.trim()) || '';
}

/** Перезапуск: продолжать только при отсутствии исполнявшейся изменяющей операции. */
function uncertainCalls(items) {
    const out = [];
    for (const item of items || []) {
        for (const t of item.tools || []) {
            if (t.status === 'running' && !SAFE_RECOVERY_TOOLS.has(t.name))
                out.push(t);
            out.push(...uncertainCalls(t.items));
        }
    }
    return out;
}

const SAFE_RECOVERY_TOOLS = new Set([
    'ls', 'read', 'find', 'search', 'query', 'access', 'schema', 'logs', 'history',
    'read_table', 'web_search', 'web_fetch', 'connections', 'skill', 'todo_write', 'set_task_title',
]);

/** Вызывается восстановителем после рестарта; ожидающие вопросы не перезапускаются.
 * @param {any} file  элемент .task
 * @param {any} session
 * @returns {Promise<any>}
 */
export async function recover(file, session) {
    const s = stateOf(file);
    const body = await getBody(file);
    if (s.running)
        return { status: 'already-running' };
    if (body.status === 'waiting' && body.waiting) {
        const call = findCall(body.items, body.waiting.call)?.entry;
        if (call)
            return { status: 'waiting' };
        body.status = 'needs_review';
        await save(s, session);
        pushNotify(s, session, 'review', 'Не найден ожидающий вызов после перезапуска. Откройте задачу.');
        return { status: 'needs_review' };
    }
    if (body.status !== 'running')
        return { status: 'skip' };
    const uncertain = uncertainCalls(body.items);
    if (uncertain.length) {
        for (const t of uncertain)
            t.status = 'interrupted';
        body.status = 'needs_review';
        body.items.push({ id: genId(), type: 'error', time: Date.now(),
            content: 'Сервер перезапущен во время действия ' + uncertain.map(t => t.name).join(', ')
                + '. Результат неизвестен: действие НЕ повторено автоматически. Проверьте результат и продолжите задачу вручную.' });
        await save(s, session);
        pushNotify(s, session, 'review', 'Результат действия неизвестен — нужна проверка.');
        return { status: 'needs_review' };
    }
    start(s, session, file);
    return { status: 'resumed' };
}

/**
 * Задача без исполнителя после рестарта (владелец не найден ни в теле, ни среди руководителей):
 * не оставляем её вечно «running» — штатный needs_review с записью-ошибкой, как при неопределённом действии.
 */
export async function markTaskNeedsReview(file, reason) {
    const s = stateOf(file);
    const body = await getBody(file);
    if (body.status !== 'running' && body.status !== 'waiting')
        return { status: 'skip' };
    for (const t of uncertainCalls(body.items))
        t.status = 'interrupted';
    delete body.waiting;
    body.status = 'needs_review';
    body.items.push({ id: genId(), type: 'error', time: Date.now(), content: reason });
    await save(s, null);
    return { status: 'needs_review' };
}

function makeHost(s, session) {
    const body = s.body;
    return {
        get mode() { return body.mode; },
        get effort() { return body.effort; },
        setEffort: level => {
            if (['off', 'low', 'medium', 'high', 'xhigh'].includes(String(level || ''))) {
                body.effort = String(level);
                // выбор агента живёт только в текущем прогоне: откат/новый прогон сбрасывают его
                body.effortBy = 'agent';
            }
        },
        get signal() { return s.controller?.signal; },
        allowed: {
            has: n => body.allowed.includes(n),
            add: n => { if (!body.allowed.includes(n)) body.allowed.push(n); },
        },
        save: () => save(s, session),
        emit: e => send(s, session, { ...e, type: 'task.delta' }),
        setTodos: todos => { body.todos = todos; },
        getTodos: () => body.todos, // 9.5: самопроверка открытых пунктов перед завершением
        getResults: () => body.results, // ход-обещание не считается итогом, только если результатов ещё нет
        /** Очередь реплик, пришедших во время работы: цикл забирает их между ходами. */
        takeQueue: () => {
            const q = body.queue || [];
            delete body.queue;
            return q;
        },
        /** Состав контекста последнего хода (оценка): лимит модели, system, схемы инструментов, диалог. */
        noteContext: c => { body.context = { ...c, time: Date.now() }; },
        /** Учёт отброшенных неудачных попыток и страховочных ходов (length/empty/overflow/promise/plan), не остающихся в ленте items. */
        noteRetry: r => {
            if (!r || typeof r !== 'object')
                return;
            const prev = body.retries && typeof body.retries === 'object'
                ? body.retries
                : { count: 0, durationMs: 0, input: 0, output: 0 };
            body.retries = {
                count: (Number(prev.count) || 0) + 1,
                durationMs: (Number(prev.durationMs) || 0) + Math.max(0, Number(r.durationMs) || 0),
                input: (Number(prev.input) || 0) + Math.max(0, Number(r.input) || 0),
                output: (Number(prev.output) || 0) + Math.max(0, Number(r.output) || 0),
            };
        },
        wait: req => {
            pauseActiveSegment(body);
            body.waiting = {
                kind: req.kind,
                item: req.item,
                call: req.call,
                ...(req.kind === 'move' ? {
                    targetPath: req.targetPath,
                    targetLabel: req.targetLabel,
                    targetRole: req.targetRole,
                    reason: req.reason,
                } : {}),
                ...(req.kind === 'approval' ? {
                    tool: req.tool,
                    purpose: req.purpose,
                    risk: req.risk,
                    reason: req.reason,
                    noAlways: !!req.noAlways,
                    hideArgs: !!req.hideArgs,
                    approvalScope: req.approvalScope,
                    approvalLabel: req.approvalLabel,
                    alwaysLabel: req.alwaysLabel,
                    ...(req.preview ? { preview: req.preview } : {}),
                } : {}),
            };
            setStatus(s, session, 'waiting');
            send(s, session, { type: 'chat.done' });
            const p = new Promise(resolve => s.waiters.set(req.call, resolve));
            save(s, session);
            const hit = findCall(body.items, req.call)?.entry;
            // 9.7: разрешение — с кнопками «Разрешить/Отклонить» в уведомлении (reason — что именно)
            pushNotify(s, session, 'waiting', req.kind === 'question' ? req.question
                : req.kind === 'move' ? ('перенести в ' + (req.targetLabel || req.targetPath || 'WORK'))
                    : req.kind === 'connect' ? 'подключить ' + (hit?.connect?.label || hit?.connect?.provider || 'сервис')
                        : 'разрешить: ' + (req.purpose || req.reason || req.tool || ''),
                { waitingKind: req.kind, call: req.call, reason: req.purpose || req.reason || req.tool || '', purpose: req.purpose || '' });
            return p.then(res => {
                delete body.waiting;
                if (!s.controller?.signal.aborted && !s.movedAway) {
                    if (s.waiters.size === 0)
                        beginActiveSegment(body);
                    setStatus(s, session, 'running');
                    send(s, session, { type: 'chat.start' });
                }
                return res;
            });
        },
    };
}

/** Набор результатов задачи (publish): добавление, снятие, чтение. Сохраняется сразу.
 * @param {any} file  элемент .task
 * @param {{ snapshot?: string, title?: string, remove?: boolean, [key: string]: any }} res
 * @param {any} session
 * @returns {Promise<any[]>}
 */
export async function addTaskResult(file, res, session) {
    const s = stateOf(file);
    const body = await getBody(file);
    body.results ??= [];
    if (res?.remove)
        body.results = body.results.filter(r => r.snapshot !== res.snapshot);
    else if (res?.snapshot && !body.results.some(r => r.snapshot === res.snapshot))
        body.results.push({ snapshot: res.snapshot, title: res.title || null, time: Date.now() });
    await save(s, session);
    return body.results;
}

/** При успешном завершении: выбранные результаты — в includes записи задачи (все копии).
 * @param {any} file  элемент .task
 * @param {any} session
 * @returns {Promise<number>}
 */
export async function publishTaskResults(file, session) {
    const body = stateOf(file).body;
    const snaps = [...new Set((body?.results || []).map(r => r?.snapshot).filter(Boolean))];
    if (!snaps.length)
        return 0;
    const storages = [];
    const owner = file.$owner || file.$parent;
    if (owner && typeof owner.append_log_includes === 'function')
        storages.push(owner);
    const cab = session?.$user;
    if (cab && cab !== owner && typeof cab.append_log_includes === 'function')
        storages.push(cab);
    let n = 0;
    for (const st of storages) {
        try {
            if (await st.append_log_includes({ entryPath: file.path, includePaths: snaps, session }))
                n++;
        }
        catch (e) {
            console.warn('[task publish]', st.path, e.message);
        }
    }
    return n;
}

/** Найти физического владельца задач (.task): для `$role` — ближайший вверх `$project`, иначе сам узел. */
export async function resolveTaskHost(place) {
    if (!place)
        return { host: null, rolePath: '' };
    await place.init?.catch?.(() => {});
    if (place.DATA?.isRole === true) {
        for (let cur = place.$parent; cur; cur = cur.$parent) {
            await cur.init?.catch?.(() => {});
            if (cur.DATA?.isProject === true || cur.DATA?.db === true)
                return { host: cur, rolePath: place.path || '' };
        }
        return { host: place, rolePath: place.path || '' };
    }
    return { host: place, rolePath: '' };
}

/** Принадлежит ли задача `.task` указанной роли `$role` (прямо или через дочернюю `$role`). */
export function taskMatchesRole(body, rolePath) {
    const rp = String(rolePath || '').trim().replace(/\/+$/, '');
    if (!rp)
        return true;
    const taskRp = String(body?.rolePath || body?.contextPath || '').trim().replace(/\/+$/, '');
    if (!taskRp)
        return false;
    return taskRp === rp || taskRp.startsWith(rp + '/');
}

/**
 * Каскадно обновить `rolePath` (и `contextPath`) в `.task`-файлах проекта при переименовании/перемещении `$role`.
 * Если `newRolePath` пуст — отвязать задачи от удалённой роли (привязать к проекту).
 */
export async function updateTasksRolePath(projectNodeOrPath, oldRolePath, newRolePath = '') {
    const oldRp = String(oldRolePath || '').trim().replace(/\/+$/, '');
    const newRp = String(newRolePath || '').trim().replace(/\/+$/, '');
    if (!oldRp)
        return 0;
    let proj = projectNodeOrPath;
    if (typeof proj === 'string' && proj) {
        proj = await globalThis.WORK?.get_item?.(proj).catch(() => null);
        if (Array.isArray(proj))
            proj = proj.at(-1);
    }
    const metaDir = proj?.meta_folder?.real_dir || proj?.meta_folder?.dir
        || (proj?.real_dir ? path.join(proj.real_dir, proj.type || '$class') : '');
    if (!metaDir)
        return 0;
    const taskRoot = path.join(metaDir, 'task');
    if (!fs.existsSync(taskRoot))
        return 0;
    let updated = 0;
    const walk = async (dir) => {
        let entries;
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        }
        catch { return; }
        for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                await walk(full);
                continue;
            }
            if (!e.name.endsWith('.task'))
                continue;
            try {
                const raw = await fsp.readFile(full, 'utf-8');
                const body = JSON.parse(raw);
                const curRp = String(body.rolePath || '').trim().replace(/\/+$/, '');
                const curCp = String(body.contextPath || '').trim().replace(/\/+$/, '');
                let changed = false;
                if (curRp === oldRp || curRp.startsWith(oldRp + '/')) {
                    const next = newRp ? (newRp + curRp.slice(oldRp.length)) : '';
                    if (next)
                        body.rolePath = next;
                    else
                        delete body.rolePath;
                    changed = true;
                }
                if (curCp === oldRp || curCp.startsWith(oldRp + '/')) {
                    body.contextPath = newRp ? (newRp + curCp.slice(oldRp.length)) : (proj?.path || '/');
                    changed = true;
                }
                if (changed) {
                    body.updated = Date.now();
                    await fsp.writeFile(full, JSON.stringify(body, null, 2), 'utf-8');
                    updated++;
                }
            }
            catch { /* ignore malformed task */ }
        }
    };
    await walk(taskRoot);
    return updated;
}

/**
 * При удалении `$role` перепривязать все её задачи (и задачи дочерних `$role`)
 * к родительской роли (или к `$project`), не теряя `.task`-файлов.
 */
export async function reassignTasksOnRoleDelete(roleItem) {
    if (!roleItem)
        return 0;
    await roleItem.init?.catch?.(() => {});
    const { host } = await resolveTaskHost(roleItem);
    if (!host || host === roleItem)
        return 0;
    const parent = roleItem.$parent;
    await parent?.init?.catch?.(() => {});
    const fallbackRp = parent?.DATA?.isRole === true ? (parent.path || '') : '';
    return updateTasksRolePath(host, roleItem.path || '', fallbackRp);
}

/** Роль задачи по месту её файла: `<метапапка>/<РОЛЬ>/…/x.task` → РОЛЬ; вне зон — null.
 * @param {any} file  элемент .task
 * @returns {string | null}
 */
export function taskRole(file) {
    try {
        const point = file.$owner || file.$class;
        const area = point?.areaOf?.(file);
        if (area?.kind === 'zone')
            return area.role;
        if (file?._taskRole)
            return file._taskRole;
        if (area?.kind === 'files') {
            // Задачи в ЛК ($user / Консультант), на корневой структуре (/) и в $project
            // работают с фактическими правами пользователя, не сужая их до роли 'USER'.
            if (point?.DATA?.isUser === true || point === globalThis.WORK || point?.DATA?.isServer === true || point?.DATA?.isProject === true)
                return null;
            return 'USER';
        }
        return null;
    }
    catch {
        return null;
    }
}

/** Владелец задачи по имени файла `<время>.<uid>.task` (как создаёт UI); null — имя не этого формата. */
export function taskOwnerUid(file) {
    const m = /(\d{10,16})\.([0-9A-F]{16})\.task$/i.exec(String(file?.id || file?.path || ''));
    return m ? m[2].toUpperCase() : null;
}

/**
 * Методы .task, меняющие ход работы (реплика, подтверждение, стоп, откат, настройки, подключение),
 * — владельцу задачи или админу WORK. Чтение ленты — как обычно, по правам роли.
 */
export async function assertTaskOwner(file, params) {
    const bodyOwner = String(file?.DATA?.owner || file?.body?.owner || '').toUpperCase();
    const owner = bodyOwner || taskOwnerUid(file);
    if (!owner)
        return;
    const uid = String(params?.session?.uid || '').toUpperCase();
    if (uid === owner)
        return;
    // руководитель WORK может вмешиваться в любую задачу (роли корня; assertAccess на самом WORK всегда отказывает)
    if (await WORK.roles?.({ session: params?.session }).then(r => r?.includes?.('BOSS')).catch(() => false))
        return;
    throw new Error('Доступ запрещён: задача принадлежит ' + owner);
}

/** Запуск петли (фоном). Возвращает сразу; ход работы — событиями и сохранениями. */
function start(s, session, file, licenseOpts = {}) {
    const body = s.body;
    if (!body.owner && session?.uid)
        body.owner = String(session.uid).toUpperCase();
    s.movedAway = false;
    s.controller = new AbortController();
    s.startedAt = Date.now();
    beginActiveSegment(body, s.startedAt, { resetRun: Boolean(licenseOpts.resetRun) });
    if (!s.runStartedAt) {
        s.runStartedAt = s.startedAt;
        s.runStartItemCount = Array.isArray(body.items) ? body.items.length : 0;
    }
    setStatus(s, session, 'running');
    send(s, session, { type: 'chat.start' });
    const host = makeHost(s, session);
    s.running = (async () => {
        let restart;
        let aborted;
        let movedAway = false;
        let rawModel = '';
        try {
            if (shouldEnforceAgentLicense(licenseOpts)) {
                assertAgentSystemLicensed({ license: licenseOpts.license, systemDir: licenseOpts.systemDir });
            }
            const place = file.$class || file.$owner || null;
            // роль задачи — из тела .task (записана при сохранении) или по области файла
            body.role = body.role || taskRole(file);
            const env = await createEnv({ place, contextPath: body.contextPath, session, host, tz: body.tz, location: body.location, role: body.role, voice: !!body.voice });
            const def = body.childAgent ? env.agents.get(body.childAgent) : null;
            if (body.childAgent && !def)
                throw new Error('субагент «' + body.childAgent + '» больше не доступен в этой точке');
            const depth = Math.max(0, Number(body.childDepth) || 0);
            rawModel = body.model || def?.meta.model || await env.defaultModel();
            const tryResolveLlm = async (candidate) => {
                if (!candidate)
                    return null;
                try {
                    const resolved = await env.llmFor(candidate);
                    const it = resolved?.item;
                    if (it && (it.DATA?.disabled === true || it.DATA?.enabled === false || (it.aiActive ?? it.DATA?.aiActive) === false))
                        return null;
                    return { path: resolved.name || candidate, llm: resolved };
                }
                catch {
                    return null;
                }
            };
            let picked = await tryResolveLlm(rawModel);
            if (!picked && body.model && def?.meta.model)
                picked = await tryResolveLlm(def.meta.model);
            if (!picked && typeof env.resolveLlm === 'function') {
                try {
                    const resolved = await env.resolveLlm('');
                    if (resolved)
                        picked = { path: resolved.name || '', llm: resolved };
                }
                catch { /* ignore */ }
            }
            if (!picked) {
                const fallbackDef = await env.defaultModel().catch(() => '');
                if (fallbackDef)
                    picked = await tryResolveLlm(fallbackDef);
            }
            const model = picked?.path || rawModel;
            if (!picked && !model) {
                const err = new Error('ИИ-модель не подключена. Подключите модель в разделе «Модели».');
                err.code = 'AI_MODEL_NOT_CONFIGURED';
                throw err;
            }
            body.model = model;
            const llm = picked ? picked.llm : await env.llmFor(model); // 9.1: с запасными моделями (fallbackModels)
            body.titleTurnChanged = false;
            const lazyTools = !def;
            const initialToolGroups = lazyTools ? inferInitialGroups({ place, contextPath: body.contextPath, items: body.items }) : undefined;
            const res = await runLoop({
                llm,
                system: (activeGroups) => env.makeSystemParts(def, body.items, { lazyTools, activeGroups, taskPath: file?.path }),
                hooks: env.hooks,
                items: body.items,
                // R3 (8.31): ограничение call родителя из тела задачи (agent_start записал callRestrict)
                tools: await env.makeTools(def, depth, undefined, body.callRestrict),
                lazyTools,
                initialToolGroups,
                host,
                depth,
                ctx: { session, place, contextPath: body.contextPath, env, task: file, tz: body.tz, role: body.role },
                loadImage: env.loadImage,
                effort: body.effort || def?.meta.effort,
                maxTurns: Number(def?.meta.maxTurns || env.config.maxTurns) || undefined,
            });
            body.status = (res.status === 'done' || res.status === 'moved') ? 'idle' : res.status;
            if (body.status === 'idle')
                clearAiRuntimeError(model);
        }
        catch (e) {
            if (!e?.reported)
                body.items.push({ id: genId(), type: 'error', time: Date.now(), content: String(e?.message || e) });
            body.status = 'error';
            const errMsg = String(e?.message || e || '');
            if (!s.controller?.signal?.aborted && (
                e?.code === 'AI_MODEL_NOT_CONFIGURED'
                || isAuthErrorMessage(e) || isRateLimitError(e) || isTransientEngineError(e)
                || /не подключена|модель не найдена/i.test(errMsg)
            )) {
                recordAiRuntimeError(body.model || rawModel, errMsg);
            }
        }
        finally {
            movedAway = !!s.movedAway;
            pauseActiveSegment(body);
            s.body = body;
            delete body.waiting;
            s.waiters.clear();
            markInterrupted(body.items, 'interrupted');
            const wasInterrupted = !!s.interrupted;
            s.interrupted = false;
            aborted = !!s.controller?.signal.aborted && !wasInterrupted;
            s.controller = null;
            if (movedAway) {
                delete body.queue;
                s.running = null;
                RUNS.delete(s.key);
            }
            else {
                // реплики, пришедшие под конец (или при стопе/перебивании), не теряются: в ленту; без стопа (или при перебивании) — новый прогон
                const rest = body.queue || [];
                delete body.queue;
                for (const u of rest) {
                    if (u.voice)
                        body.voice = true;
                    body.items.push({ ...u, queued: undefined });
                }
                restart = rest.length > 0 && !aborted && body.status !== 'error';
                s.running = null;
                await save(s, session).catch(e => log.debug('task.finalSave', e));
                globalThis.WORK_RAG?.invalidate?.(s.file.real_dir || s.file.dir || s.file.path);
            }
        }
        if (movedAway)
            return;
        if (restart && !s.missingOnDisk) {
            start(s, session, file, { resetRun: true });
            return;
        }
        send(s, session, { type: 'task.state', status: body.status });
        send(s, session, { type: 'chat.done' });
        if (!aborted && body.status === 'idle') {
            scheduleRefineTaskTitle(s, session, file);
            await publishTaskResults(file, session).catch(e => console.warn('[task publish]', e?.message || e));
            if (body.source === 'escalation' && body.escalation?.status === 'open') {
                const { onEscalationTaskCompleted } = await import('./escalations.js');
                await onEscalationTaskCompleted(file, body, session).catch(e => log.debug('task.escalationNotify', e));
            }
        }
        if (!aborted && body.status === 'error')
            pushNotify(s, session, 'error', [...body.items].reverse().find(i => i.type === 'error' || i.error)?.content);
        else if (!aborted && body.status === 'idle' && shouldNotifyTaskDone(s, session))
            pushNotify(s, session, 'done', lastAnswer(body));
        s.runStartedAt = 0;
        s.runStartItemCount = undefined;
    })();
    return s.running;
}

/** Быстрый диалоговый ответ без инструментов: один вызов модели с коротким контекстом (болталка). */
function startVoiceDialog(s, session, file, licenseOpts = {}) {
    const body = s.body;
    s.movedAway = false;
    s.controller = new AbortController();
    s.startedAt = Date.now();
    setStatus(s, session, 'running');
    send(s, session, { type: 'chat.start' });
    const host = makeHost(s, session);
    const asst = { id: genId(), type: 'assistant', time: Date.now(), content: '', tools: [], voiceDialog: true };
    body.items.push(asst);
    s.running = (async () => {
        let aborted = false;
        let wasInterrupted = false;
        let restart = false;
        try {
            if (shouldEnforceAgentLicense(licenseOpts))
                assertAgentSystemLicensed({ license: licenseOpts.license, systemDir: licenseOpts.systemDir });
            const place = file.$class || file.$owner || null;
            body.role = body.role || taskRole(file);
            const env = await createEnv({ place, contextPath: body.contextPath, session, host, tz: body.tz, location: body.location, role: body.role, voice: true });
            const budget = session ? await budgetExceeded({ config: env.config, uid: session.uid }).catch(() => null) : null;
            if (budget) {
                const idx = body.items.indexOf(asst);
                if (idx >= 0)
                    body.items.splice(idx, 1);
                body.items.push({ id: genId(), type: 'error', time: Date.now(), content: 'Бюджет остановил задачу: ' + budget.reason });
                body.status = 'limit';
                return;
            }
            const tryModel = async candidate => {
                if (!candidate)
                    return null;
                try {
                    const resolved = await env.llmFor(candidate);
                    const it = resolved?.item;
                    if (it && (it.DATA?.disabled === true || it.DATA?.enabled === false || (it.aiActive ?? it.DATA?.aiActive) === false))
                        return null;
                    return resolved;
                }
                catch { return null; }
            };
            let llm = await tryModel(body.model || await env.defaultModel().catch(() => ''));
            if (!llm && typeof env.resolveLlm === 'function')
                llm = await env.resolveLlm('').catch(() => null);
            if (!llm)
                throw new Error('ИИ-модель не подключена. Подключите модель в разделе «Модели».');
            const messages = [{ role: 'system', content: DIALOG_SYSTEM }, ...dialogContext(body.items.filter(i => i.id !== asst.id))];
            await save(s, session);
            let acc = '';
            let usage = null;
            for await (const ch of llm.stream({
                messages,
                maxOutput: 260,
                effort: 'off',
                priority: 'interactive',
                signal: s.controller?.signal,
            })) {
                if (s.controller?.signal?.aborted)
                    break;
                if (ch?.type === 'usage') {
                    usage = {
                        prompt: ch.prompt_tokens, completion: ch.completion_tokens, total: ch.total_tokens,
                        ...(ch.cached_tokens ? { cached: ch.cached_tokens } : {}),
                        ...(ch.cache_creation_tokens ? { cacheWrite: ch.cache_creation_tokens } : {}),
                        ...(ch.ttftMs ? { ttftMs: ch.ttftMs } : {}),
                        ...(ch.tokPerSec ? { tokPerSec: ch.tokPerSec } : {}),
                        ...(ch.promptTokPerSec ? { promptTokPerSec: ch.promptTokPerSec } : {}),
                        ...(ch.timings ? { timings: ch.timings } : {}),
                    };
                    continue;
                }
                let token = '';
                if (typeof ch === 'string')
                    token = ch;
                else if (ch?.type === 'reasoning' || ch?.type === 'finish' || ch?.type === 'tool_calls')
                    continue;
                else if (typeof ch?.content === 'string')
                    token = ch.content;
                else if (typeof ch?.text === 'string')
                    token = ch.text;
                if (!token)
                    continue;
                acc += token;
                host.emit({ type: 'delta', item: asst.id, field: 'content', token });
            }
            if (usage) {
                const cost = costOf(usage, llm.pricing);
                if (cost != null)
                    usage.cost = cost;
                asst.usage = usage;
                await recordUsage({ uid: session?.uid, place: place?.path || '/', task: file?.path, model: llm.used || llm.name, usage, cost });
            }
            asst.durationMs = Math.max(1, Date.now() - asst.time);
            if (!asst.interrupted)
                asst.content = acc.trim() || 'Слушаю вас.';
            body.status = s.controller?.signal?.aborted ? (asst.interrupted ? 'idle' : 'stopped') : 'idle';
        }
        catch (e) {
            if (!s.controller?.signal?.aborted) {
                if (!asst.content && !asst.interrupted) {
                    const idx = body.items.indexOf(asst);
                    if (idx >= 0)
                        body.items.splice(idx, 1);
                }
                body.items.push({ id: genId(), type: 'error', time: Date.now(), content: String(e?.message || e) });
                body.status = 'error';
                const errMsg = String(e?.message || e || '');
                if (e?.code === 'AI_MODEL_NOT_CONFIGURED' || isAuthErrorMessage(e) || isRateLimitError(e) || isTransientEngineError(e) || /не подключена|модель не найдена/i.test(errMsg))
                    recordAiRuntimeError(body.model || '', errMsg);
            }
            else body.status = 'stopped';
        }
        finally {
            wasInterrupted = !!s.interrupted;
            s.interrupted = false;
            aborted = !!s.controller?.signal?.aborted && !wasInterrupted;
            if (wasInterrupted)
                body.status = 'idle';
            s.body = body;
            s.controller = null;
            s.running = null;
            const rest = body.queue || [];
            delete body.queue;
            for (const u of rest) {
                if (u.voice)
                    body.voice = true;
                body.items.push({ ...u, queued: undefined });
            }
            restart = rest.length > 0 && !aborted && body.status !== 'error';
            await save(s, session).catch(err => log.debug('task.voiceDialog.save', err));
            send(s, session, { type: 'task.state', status: body.status });
            send(s, session, { type: 'chat.done' });
        }
        if (restart)
            startVoiceDialog(s, session, file, licenseOpts);
    })();
}

/** Поставить голосовое поручение в фоновую .task; итог озвучивается в исходном диалоге. */
async function startVoiceBackgroundTask(s, session, file, text, params = {}) {
    const body = s.body || {};
    const place = file?.$class || file?.$owner || null;
    if (!place || typeof place.save_file !== 'function' || body.waiting || body.status === 'needs_review')
        return null;
    const uid = String(session?.uid || session?.principal?.id || body.owner || '').toUpperCase();
    if (!uid)
        return null;
    const now = Date.now();
    const safeName = String(text || '').trim().slice(0, 80) || 'Задача';
    const bgBody = {
        type: 'task', version: 2, name: safeName, title: safeName, status: 'idle', created: now,
        prompt: text,
        items: [],
        owner: uid,
        source: 'voice-background',
        ...(body.model ? { model: body.model } : {}),
        ...(body.mode ? { mode: body.mode } : {}),
        ...(body.role ? { role: body.role } : {}),
        ...(body.contextPath ? { contextPath: body.contextPath } : {}),
        ...(body.tz ? { tz: body.tz } : {}),
        ...(body.location ? { location: body.location } : {}),
    };
    const savedLog = await place.save_file({
        filename: `${now}.${uid}.task`,
        post: JSON.stringify(bgBody, null, 2),
        session,
        skip_file_handler: true,
    });
    const path = savedLog?.logFullPath || savedLog?.path || '';
    if (!path)
        return null;
    const bgFile = await getItem(path, { session });
    if (!bgFile || Array.isArray(bgFile))
        return null;
    const bgState = stateOf(bgFile);
    const started = await prompt(bgFile, { ...params, session, prompt: text, voice: false, dialog: undefined, task: undefined, interrupt: false, spokenText: undefined });
    if (!started?.ok || started.busy || started.queued || !bgState.running) {
        // Не оставляем молчаливый «осиротевший» файл: помечаем ошибкой запуска и падаем в штатный старт в диалоге.
        try {
            const bad = await getBody(bgFile);
            if (!bad.status || bad.status === 'idle') {
                bad.status = 'error';
                bad.items.push({ id: genId(), type: 'error', time: Date.now(), content: 'Не удалось запустить фоновую задачу.' });
                await save(bgState, session);
            }
        }
        catch { /* ignore */ }
        return null;
    }
    const bgRun = bgState.running;
    void (async () => {
        try {
            await bgRun?.catch?.(() => {});
            const bgFinal = await getBody(bgFile);
            const announcement = backgroundAnnouncement(bgFinal);
            const ds = stateOf(file);
            if (ds.running)
                await ds.running.catch(() => {});
            const dlg = await getBody(file);
            dlg.items.push({ id: genId(), type: 'assistant', time: Date.now(), content: announcement, durationMs: 1, forceVoice: true, voiceBackgroundResult: true, taskPath: path });
            await save(ds, session);
            send(ds, session, { type: 'task.state', status: dlg.status || 'idle' });
            send(ds, session, { type: 'chat.done' });
        }
        catch (e) {
            log.debug('voice.backgroundAnnounce', e);
        }
    })();
    return bgFile;
}

/** Ожидание, пережившее рестарт: ответ применяется к ленте без живого waiter. */
function applyOffline(body, reply, requestedCall = '') {
    const w = body.waiting;
    if (!w)
        return false;
    if (requestedCall && w.call && requestedCall !== w.call)
        return false;
    delete body.waiting;
    const hit = findCall(body.items, w.call);
    if (!hit)
        return false;
    const { entry } = hit;
    if (w.kind === 'question') {
        entry.status = 'ok';
        if (reply.values) {
            entry.values = reply.values;
            entry.result = 'Ответ (форма):\n' + Object.entries(reply.values).map(([k, v]) => '- ' + k + ': ' + v).join('\n');
        }
        else {
            entry.answer = String(reply.content || '');
            entry.result = 'Ответ человека: ' + entry.answer;
        }
        return true;
    }
    if (reply.accept) {
        entry.status = 'approved';
        const scopeKey = entry.approvalScope || entry.name;
        if (reply.always && !entry.noAlways && !body.allowed.includes(scopeKey))
            body.allowed.push(scopeKey);
        delete entry.approvalScope;
        delete entry.approvalLabel;
        delete entry.alwaysLabel;
        delete entry.persistScope;
    }
    else {
        entry.status = 'denied';
        delete entry.moveRequest;
        delete entry.approvalScope;
        delete entry.approvalLabel;
        delete entry.alwaysLabel;
        delete entry.persistScope;
        if (reply.content)
            entry.answer = String(reply.content);
    }
    return true;
}

/**
 * Сообщение человека. Идёт работа: ответ на вопрос/отказ с комментарием на подтверждение,
 * иначе «занёт». Нет работы: реплика в ленту и запуск.
 * @param {any} file  элемент .task
 * @param {{ [key: string]: any }} params
 * @returns {Promise<any>}
 */
export async function prompt(file, params = {}) {
    params = argsOf(params);
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    const session = params.session;
    const body = await getBody(file);
    const uid = String(params.session?.uid || params.session?.principal?.id || params.uid || file?.$owner?.id || '');
    const rawText = String(params.prompt ?? params.post?.prompt ?? params.text ?? '').trim();
    const prepared = uid
        ? await USER_SECRETS.prepareMessage(uid, rawText).catch(e => { log.debug('task.secrets', e); return { text: rawText, name: USER_SECRETS.deriveSafeTaskName(rawText, []), title: '' }; })
        : { text: rawText, name: USER_SECRETS.deriveSafeTaskName(rawText, []), title: '' };
    if (uid) {
        s.uid = uid;
        s._secretsUid = uid;
    }
    const text = String(prepared.text || '').trim();
    const attachments = normAttachments(params.attachments ?? params.post?.attachments ?? params.includes ?? params.post?.includes);
    // F32: реплика из расписания (сессия с scheduled: true) не отвечает за человека:
    // ждущий вопрос/подтверждение продолжает ждать ЕГО ответа, текст встаёт в очередь
    const scheduled = params.session?.scheduled === true;
    const voice = params.voice === true || params.voice === 'true';
    const interrupt = params.interrupt === true || params.interrupt === 'true';
    const manual = params.manual === true || params.manual === 'true' || params.skipAi === true || params.skipAi === 'true';
    const spokenText = typeof params.spokenText === 'string' ? params.spokenText.trim() : undefined;
    if (params.location && typeof params.location === 'object')
        body.location = params.location;
    if (params.tz || params.location?.tz)
        body.tz = String(params.tz || params.location.tz);
    if (s.running) {
        const w = body.waiting;
        if (w && s.waiters.has(w.call) && !scheduled) {
            if (voice && w.kind === 'question')
                body.voice = true;
            const resolve = s.waiters.get(w.call);
            s.waiters.delete(w.call);
            resolve(w.kind === 'question' ? { content: text } : { accept: false, content: text });
            return { ok: true, answered: w.kind };
        }
        if (!text && !attachments.length)
            return { ok: false, busy: true, error: 'задача выполняется' };
        // Перебивание (barge-in): если нет выполняющихся изменяющих инструментов — обрываем текущий стрим
        // и сразу переключаем агента на новую реплику собеседника
        if (interrupt && !scheduled) {
            const unsafe = uncertainCalls(body.items);
            body.voice = voice;
            (body.queue ??= []).push({
                id: genId(),
                type: 'user',
                time: Date.now(),
                content: text,
                queued: true,
                ...(voice ? { voice: true } : {}),
                ...(attachments.length ? { attachments } : {}),
            });
            if (!unsafe.length && s.controller) {
                const lastAsst = [...body.items].reverse().find(i => i.type === 'assistant' && !i.error);
                if (lastAsst) {
                    if (spokenText !== undefined) {
                        lastAsst.fullContent ??= lastAsst.content;
                        lastAsst.content = spokenText;
                    }
                    lastAsst.interrupted = true;
                    lastAsst.stopped = true;
                }
                s.interrupted = true;
                s.controller.abort('barge_in');
                await save(s, session);
                return { ok: true, interrupted: true };
            }
            await save(s, session);
            return { ok: true, queued: true };
        }
        // реплика во время работы — в очередь: агент получит её между шагами
        (body.queue ??= []).push({ id: genId(), type: 'user', time: Date.now(), content: text, queued: true, ...(voice ? { voice: true } : {}), ...(attachments.length ? { attachments } : {}) });
        await save(s, session);
        return { ok: true, queued: true };
    }
    if (body.status === 'needs_review' && !text)
        return { ok: false, error: 'Сначала проверьте результат прерванного действия и напишите его в ответе; пустое «продолжить» недоступно.' };
    if (body.status === 'needs_review' && scheduled) {
        // R6 (8.34): результат прерванного изменяющего действия проверяет человек — расписание
        // не возобновляет задачу: текст в очередь, старт — только ответом владельца
        (body.queue ??= []).push({ id: genId(), type: 'user', time: Date.now(), content: text, queued: true });
        await save(s, session);
        return { ok: true, queued: true };
    }
    if (body.waiting && scheduled) {
        // F32: и на ожидании после рестарта расписание не подменяет ответ человека:
        // текст — в очередь, вопрос продолжает ждать владельца
        (body.queue ??= []).push({ id: genId(), type: 'user', time: Date.now(), content: text, queued: true });
        await save(s, session);
        return { ok: true, queued: true };
    }
    const wasOfflineWaiting = Boolean(body.waiting);
    if (body.waiting) {
        // ожидание пережило рестарт: текст — ответ на вопрос или отказ с комментарием
        const w = body.waiting;
        if (voice && w.kind === 'question')
            body.voice = true;
        applyOffline(body, w.kind === 'question' ? { content: text } : { accept: false, content: text });
    }
    else if (text || attachments.length) {
        // новый прогон задачи: уровень рассуждений, выбранный агентом в прошлом прогоне, не наследуем
        resetAgentEffort(body);
        // Если человек перебил озвучку уже после того, как стрим модели завершился — фиксируем реально услышанную часть
        if (interrupt && spokenText !== undefined) {
            const lastAsst = [...body.items].reverse().find(i => i.type === 'assistant' && !i.error);
            if (lastAsst && !lastAsst.interrupted) {
                lastAsst.fullContent ??= lastAsst.content;
                if (spokenText)
                    lastAsst.content = spokenText;
                lastAsst.interrupted = true;
            }
        }
        // voice: реплика продиктована — агент отвечает первым абзацем для озвучки (VOICE_NOTE), клиент его читает вслух
        body.voice = voice;
        body.items.push({ id: genId(), type: 'user', time: Date.now(), content: text, ...(voice ? { voice: true } : {}), ...(attachments.length ? { attachments } : {}) });
        if (!body.title || isConversationalFillerTitle(body.title)) {
            const fallbackTitle = attachments.map(a => a?.name || String(a?.path || '').split('/').pop()).filter(Boolean).join(', ');
            const firstUser = (Array.isArray(body.items) ? body.items : []).find(i => i?.type === 'user' && i.content && !isConversationalFillerTitle(i.content))?.content;
            const safeSeed = String(prepared.name || '').trim();
            const seedText = (safeSeed && safeSeed !== 'Задача' ? safeSeed : '') || (!isConversationalFillerTitle(text) ? text : '') || firstUser || text || fallbackTitle;
            const rawSlice = (String(safeSeed && safeSeed !== 'Задача' ? safeSeed : (String(seedText || '').split('\n')[0] || fallbackTitle))).slice(0, 80);
            if (rawSlice && !isConversationalFillerTitle(rawSlice))
                body.title = rawSlice;
            else if (!body.title)
                body.title = rawSlice;
            body.titleRefined = false;
            if (!manual && !process.env.NODE_TEST_CONTEXT && seedText)
                scheduleAutoTaskTitle(s, session, file, USER_SECRETS.scrubTextSync(uid, seedText), body.title);
        }
        if (body.name) {
            const safeName = uid ? USER_SECRETS.scrubTextSync(uid, body.name) : body.name;
            if (USER_SECRETS.containsSecretRef(safeName) || /парол|password/i.test(safeName))
                body.name = prepared.name && prepared.name !== 'Задача' ? prepared.name : body.name;
            else body.name = safeName;
        }
        if (body.title && uid) {
            const safeTitle = USER_SECRETS.scrubTextSync(uid, body.title);
            if (USER_SECRETS.containsSecretRef(safeTitle) || /парол|password|логин|login/i.test(safeTitle))
                body.title = prepared.name && prepared.name !== 'Задача' ? prepared.name : cleanTaskTitle(safeTitle.replace(/^(?:логин|login|e-?mail|почта|парол[ья]?|password)\b[^]*$/i, '').trim() || 'Задача');
            else body.title = safeTitle;
        }
    }
    if (params.location && typeof params.location === 'object')
        body.location = params.location;
    if (params.tz || params.location?.tz)
        body.tz = String(params.tz || params.location.tz);
    if (params.mode && MODES.includes(params.mode))
        body.mode = params.mode;
    if (params.model)
        body.model = params.model;
    s.body = body;
    await save(s, session);
    if (manual) {
        send(s, session, { type: 'task.state', status: body.status || 'idle' });
        if (s.file?.path)
            send(s, session, { path: s.file.path });
        return { ok: true, manual: true };
    }
    // Голосовая болталка: беседа — быстрый ответ без инструментов; поручение — фоновая .task.
    // Ответ на офлайн-ожидание (вопрос/подтверждение) продолжает задачу штатно, а не болталкой.
    const dialogMode = String(params.dialog || '').toLowerCase();
    if (voice && text && !wasOfflineWaiting && body.status !== 'needs_review' && ['auto', 'dialog', 'task'].includes(dialogMode)) {
        const { text: cleanText, intent } = classifyVoiceUtterance(text, { dialogMode });
        if (intent === 'task') {
            const bg = await startVoiceBackgroundTask(s, session, file, cleanText || text, params).catch(e => { log.debug('voice.background', e); return null; });
            if (bg) {
                body.items.push({ id: genId(), type: 'assistant', time: Date.now(), content: BACKGROUND_ACK, durationMs: 1, voiceBackgroundAck: true });
                body.status = 'idle';
                await save(s, session);
                send(s, session, { type: 'task.state', status: body.status });
                send(s, session, { type: 'chat.done' });
                return { ok: true, dialog: true, backgroundTask: bg.path };
            }
        }
        else if (!attachments.length) {
            startVoiceDialog(s, session, file, { enforceLicense: params.enforceLicense, license: params.license, systemDir: params.systemDir });
            return { ok: true, dialog: true };
        }
    }
    start(s, session, file, { enforceLicense: params.enforceLicense, license: params.license, systemDir: params.systemDir, resetRun: !wasOfflineWaiting });
    return { ok: true };
}

/** Сообщение продолжимому агенту: вопрос человеку не подменяем ответом другого агента.
 * @param {any} file  элемент .task
 * @param {{ [key: string]: any }} params
 * @returns {Promise<any>}
 */
export async function message(file, params = {}) {
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    const body = await getBody(file);
    const text = String(params.prompt || '').trim();
    if (!text)
        throw new Error('нужен текст сообщения');
    if (s.running || body.waiting || body.status === 'needs_review') {
        (body.queue ??= []).push({ id: genId(), type: 'user', time: Date.now(), content: text, queued: true });
        await save(s, params.session);
        return { ok: true, queued: true };
    }
    return prompt(file, params);
}

/** Аргументы HTTP: query + тело POST (JSON-строка или объект). Query побеждает. */
function argsOf(params = {}) {
    let post = params.post;
    if (typeof post === 'string' || Buffer.isBuffer?.(post)) {
        try {
            post = JSON.parse(String(post));
        }
        catch {
            post = null;
        }
    }
    const out = { ...(post && typeof post === 'object' && !Array.isArray(post) ? post : {}), ...params };
    delete out.post;
    if (typeof out.values === 'string') {
        try {
            out.values = JSON.parse(out.values);
        }
        catch (e) { log.debug('task.parse', e); /* строка */ }
    }
    return out;
}

function normAttachments(list) {
    if (!list)
        return [];
    if (typeof list === 'string') {
        try {
            list = JSON.parse(list);
        }
        catch (e) { log.debug('task.parse', e); /* одиночный путь */ }
    }
    const arr = Array.isArray(list) ? list : [list];
    return arr.map(a => typeof a === 'string' ? { path: a, name: a.split('/').pop() } : a).filter(a => a?.path);
}

/**
 * Определить, является ли перенос на текущем шаге первым шагом задачи (move)
 * или сменой темы в уже работавшей задаче (fork).
 */
export function isFirstTurnOfTask(body) {
    const items = Array.isArray(body?.items) ? body.items : [];
    let lastUserIdx = -1;
    for (let i = items.length - 1; i >= 0; i--) {
        if (items[i]?.type === 'user') {
            lastUserIdx = i;
            break;
        }
    }
    if (lastUserIdx <= 0)
        return true;
    for (let i = 0; i < lastUserIdx; i++) {
        const it = items[i];
        if (!it)
            continue;
        if (it.type === 'user' || it.type === 'summary')
            return false;
        if (it.type === 'assistant' && (String(it.content || '').trim() || (it.tools || []).some(t => t.status === 'ok')))
            return false;
    }
    return true;
}

function buildForkSummary(body, targetPath, oldPath) {
    const items = Array.isArray(body?.items) ? body.items : [];
    const lines = [`Контекст: продолжение диалога из задачи ${oldPath}.`];
    // При переносе в корень WORK (/) даём краткую выжимку предыдущего шага; при межотдельском переносе — только нейтральную ссылку
    if (targetPath === '/') {
        let lastUser = '';
        let lastAsst = '';
        for (let i = items.length - 1; i >= 0; i--) {
            const it = items[i];
            if (!lastAsst && it?.type === 'assistant' && !it.error && String(it.content || '').trim())
                lastAsst = String(it.content).replace(/\s+/g, ' ').trim().slice(0, 220);
            if (!lastUser && it?.type === 'user' && String(it.content || '').trim() && i < items.length - 1) {
                lastUser = String(it.content).replace(/\s+/g, ' ').trim().slice(0, 160);
                break;
            }
        }
        if (lastUser)
            lines.push(`Предыдущий запрос: «${lastUser}»`);
        if (lastAsst)
            lines.push(`Предыдущий результат: «${lastAsst}»`);
    }
    return lines.join('\n');
}

async function copyTaskAttachments(attachments, targetTaskItem, newTaskPath, session, { deleteSource = false } = {}) {
    if (!Array.isArray(attachments) || !attachments.length || !targetTaskItem?.save_file)
        return attachments || [];
    const moved = [];
    for (const att of attachments) {
        if (!att?.path)
            continue;
        try {
            let src = await globalThis.WORK?.get_item?.(att.path);
            if (Array.isArray(src))
                src = src[src.length - 1] || null;
            if (!src) {
                moved.push(att);
                continue;
            }
            let buf = null;
            if (src.real_dir)
                buf = await fsp.readFile(src.real_dir).catch(() => null);
            if (!buf && typeof src.load === 'function') {
                const raw = await src.load({ session });
                buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ''), 'utf-8');
            }
            if (!buf) {
                moved.push(att);
                continue;
            }
            const name = String(att.name || att.path.split('/').pop() || 'file');
            const fLog = await targetTaskItem.save_file({
                filename: name,
                post: buf,
                encoding: 'binary',
                ignore_save_logs: true,
                mainContext: newTaskPath,
                session,
            });
            const rawNew = fLog?.logFullPath || (typeof fLog?.path?.then === 'function' ? await fLog.path : fLog?.path) || '';
            const newPath = rawNew ? (rawNew.startsWith('/') ? rawNew : '/' + rawNew) : att.path;
            moved.push({ ...att, path: newPath, name });
            if (deleteSource && src.real_dir) {
                await fsp.rm(src.real_dir, { force: true }).catch(() => {});
                src.parent?.reset?.();
                await REFS.removeTarget(att.path).catch(() => {});
            }
        }
        catch (e) {
            log.debug('task.moveAttachment', e);
            moved.push(att);
        }
    }
    return moved;
}

/**
 * Выполнить перенос (1-й шаг) или ответвление (2-й+ шаг) задачи в целевой узел и продолжить её там.
 */
export async function performTaskMove({ file, s, body, session, waiting }) {
    const resolved = await resolveTargetPlace();
    const access = await checkTargetMoveAccess(resolved.node, session);
    if (!access.allowed)
        throw new Error(access.reason || 'Перенос в корень WORK доступен только фактическому владельцу (USER) корня WORK');

    const targetPlace = resolved.node;
    const targetRole = access.targetRole || '';
    const uid = String(session?.uid || taskOwnerUid(file) || 'system');
    const oldPath = file.path;
    const oldOwner = file.$class || file.$owner || file.$parent || null;
    const mode = isFirstTurnOfTask(body) ? 'move' : 'fork';
    const safeName = String(body.name || body.title || 'task')
        .replace(/[<>:"/\\|?*\n\r]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 90) || 'task';

    let nextItems = [];
    let moveAttachmentsList = [];
    if (mode === 'move') {
        nextItems = JSON.parse(JSON.stringify(body.items || []));
        // Закрываем ожидающий вызов сообщением о переносе, чтобы модель продолжила выполнение в новом узле
        const hit = waiting?.call ? findCall(nextItems, waiting.call) : null;
        if (hit?.entry) {
            delete hit.entry.moveRequest;
            hit.entry.status = 'ok';
            hit.entry.durationMs = 0;
            hit.entry.result = `Задача перенесена в узел «${resolved.label}» (${resolved.path}). Теперь ты работаешь в целевом узле — выполни исходный запрос здесь.`;
        }
    }
    else {
        // Ответвление: берём последний user turn (с его вложениями) + краткую выжимку контекста
        const origItems = body.items || [];
        let lastUser = null;
        for (let i = origItems.length - 1; i >= 0; i--) {
            if (origItems[i]?.type === 'user') {
                lastUser = origItems[i];
                break;
            }
        }
        const summary = buildForkSummary(body, resolved.path, oldPath);
        const userText = String(lastUser?.content || '').trim();
        const combinedPrompt = [summary, userText].filter(Boolean).join('\n\n');
        moveAttachmentsList = Array.isArray(lastUser?.attachments) ? lastUser.attachments : [];
        nextItems = [{
            id: genId(),
            type: 'user',
            time: Date.now(),
            content: combinedPrompt,
            ...(lastUser?.voice ? { voice: true } : {}),
            ...(moveAttachmentsList.length ? { attachments: JSON.parse(JSON.stringify(moveAttachmentsList)) } : {}),
        }];
    }

    const newBody = {
        type: 'task',
        version: 2,
        name: safeName,
        ...(body.title ? { title: body.title } : {}),
        created: mode === 'move' ? (body.created || Date.now()) : Date.now(),
        updated: Date.now(),
        ...(body.model ? { model: body.model } : {}),
        ...(body.effort ? { effort: body.effort } : {}),
        ...(body.effortBy ? { effortBy: body.effortBy } : {}),
        mode: body.mode || 'auto',
        role: targetRole,
        ...(targetPlace?.DATA?.isRole === true ? { rolePath: resolved.path } : {}),
        contextPath: resolved.path,
        ...(body.tz ? { tz: body.tz } : {}),
        ...(body.location ? { location: body.location } : {}),
        ...(body.voice ? { voice: true } : {}),
        status: 'idle',
        items: nextItems,
        todos: mode === 'move' ? (body.todos || []) : [],
        allowed: mode === 'move' ? (body.allowed || []) : [],
        ...(mode === 'move' && body.timing ? { timing: { activeMs: Math.max(0, Number(body.timing.activeMs) || 0), runActiveMs: Math.max(0, Number(body.timing.runActiveMs) || 0), startedAt: 0 } } : {}),
        results: [],
    };

    const saveLog = await targetPlace.save_file({
        filename: safeName + '.task',
        post: JSON.stringify(newBody, null, 2),
        role: targetRole,
        skip_file_handler: true,
        session,
        sender: uid,
        encoding: 'utf-8',
    });
    const rawNewPath = saveLog?.logFullPath || (typeof saveLog?.path?.then === 'function' ? await saveLog.path : saveLog?.path) || '';
    const newPath = rawNewPath ? (rawNewPath.startsWith('/') ? rawNewPath : '/' + rawNewPath) : '';
    if (!newPath)
        throw new Error('Не удалось создать задачу в целевом узле ' + resolved.path);

    let newTaskItem = await globalThis.WORK.get_item(newPath);
    if (Array.isArray(newTaskItem))
        newTaskItem = newTaskItem[newTaskItem.length - 1] || null;
    if (!newTaskItem)
        throw new Error('Перенесённая задача не найдена по пути ' + newPath);

    // Перенос / копирование вложений
    const newState = stateOf(newTaskItem);
    newState.body = normalizeBody(newBody);
    const includePaths = [];
    if (mode === 'move') {
        for (const it of newState.body.items) {
            if (it?.type === 'user' && Array.isArray(it.attachments) && it.attachments.length) {
                it.attachments = await copyTaskAttachments(it.attachments, newTaskItem, newPath, session, { deleteSource: true });
                for (const a of it.attachments)
                    if (a?.path) includePaths.push(a.path);
            }
        }
    }
    else if (moveAttachmentsList.length) {
        const copied = await copyTaskAttachments(moveAttachmentsList, newTaskItem, newPath, session, { deleteSource: false });
        if (newState.body.items[0])
            newState.body.items[0].attachments = copied;
        for (const a of copied)
            if (a?.path) includePaths.push(a.path);
    }
    await save(newState, session);
    if (includePaths.length && typeof targetPlace.append_log_includes === 'function')
        await targetPlace.append_log_includes({ entryPath: newPath, includePaths, session }).catch(() => {});

    // Регистрация сообщения в twin-чате целевого узла (как в chat.js)
    if (typeof CHAT.sendMessage === 'function') {
        const firstPromptText = String((newState.body.items.find(i => i?.type === 'user')?.content) || safeName);
        await CHAT.sendMessage(targetPlace, {
            uid,
            kind: targetPlace.type === '$user' ? 'dm' : 'twin',
            ...(targetPlace.type === '$user' ? { peerId: targetPlace.id } : {}),
            message: firstPromptText,
            taskPath: newPath,
            session,
        }).catch(() => {});
    }

    if (mode === 'move') {
        s.movedAway = true;
        delete body.waiting;
        // Полная очистка исходной задачи из исходного узла
        if (file.real_dir)
            await fsp.rm(file.real_dir, { force: true }).catch(() => {});
        file.parent?.reset?.();
        if (oldOwner) {
            await LOGS.deleteLogEntry(oldOwner, { path: oldPath }).catch(() => {});
            await CHAT.deleteTaskMessages(oldOwner, oldPath).catch(() => {});
            oldOwner.reset?.();
        }
        await REFS.removeTarget(oldPath).catch(() => {});
        await REFS.removeEntry(oldPath).catch(() => {});
    }
    else {
        // В исходной задаче закрываем перенесённый шаг ссылкой на новую задачу
        const hit = waiting?.call ? findCall(body.items, waiting.call) : null;
        if (hit?.entry) {
            delete hit.entry.moveRequest;
            hit.entry.status = 'ok';
            hit.entry.durationMs = 0;
            hit.entry.result = `Продолжено в новой задаче в «${resolved.label}»: ${newPath}`;
        }
        delete body.waiting;
        body.items.push({
            id: genId(),
            type: 'assistant',
            time: Date.now(),
            content: `Запрос перенесён в новую задачу в «${resolved.label}»: ${newPath}`,
        });
        body.status = 'idle';
        s.body = body;
        await save(s, session);
    }

    // Запускаем выполнение в целевом узле
    start(newState, session, newTaskItem);

    const moved = {
        mode,
        oldPath,
        newPath,
        targetNodePath: resolved.path,
        targetLabel: resolved.label,
        targetRole,
    };
    session?.send?.({ type: 'task.moved', path: oldPath, ...moved });
    if (uid && uid !== 'system')
        CHAT.notifyChatEvent([uid], { type: 'task.moved', path: oldPath, ...moved });
    return moved;
}

/** Подтверждение вызова / ответ формой. { call, accept, always, content, values }
 * @param {any} file  элемент .task
 * @param {{ [key: string]: any }} params
 * @returns {Promise<any>}
 */
export async function approve(file, params = {}) {
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    const p = argsOf(params);
    const fileDir = file?.real_dir || file?.dir;
    if (fileDir && !fs.existsSync(fileDir)) {
        for (const resolve of s.waiters.values()) {
            try { resolve({ accept: false, content: 'Задача или её узел уже удалены' }); } catch { /* ignore */ }
        }
        s.waiters.clear();
        return { ok: false, error: 'Задача или её узел уже удалены' };
    }
    const body = await getBody(file);
    const requestedCall = p.call ? String(p.call) : '';
    const call = requestedCall || body.waiting?.call;
    const reply = {
        accept: p.accept === true || p.accept === 'true',
        always: p.always === true || p.always === 'true',
        persist: p.persist === true || p.persist === 'true',
        content: p.content,
        values: p.values && typeof p.values === 'object' ? p.values : undefined,
    };
    // «Разрешить всегда для меня»: сохраняем долгоиграющее разрешение в личном кабинете пользователя
    if (reply.accept && reply.persist) {
        const entry = call ? findCall(body.items, call)?.entry : null;
        const scope = entry?.persistScope;
        const uid = String(p.session?.uid || s.uid || '');
        if (scope && uid && !entry?.noAlways)
            await USER_PERMISSIONS.add(uid, scope).catch(e => log.debug('permissions.add', e));
    }
    if (body.waiting?.kind === 'move' && (!requestedCall || requestedCall === body.waiting.call) && reply.accept) {
        const moved = await performTaskMove({ file, s, body, session: p.session, waiting: body.waiting });
        if (call && s.waiters.has(call)) {
            const resolve = s.waiters.get(call);
            s.waiters.delete(call);
            resolve({ accept: true, moved });
        }
        return { ok: true, moved };
    }
    if (call && s.waiters.has(call)) {
        const resolve = s.waiters.get(call);
        s.waiters.delete(call);
        resolve(reply);
        return { ok: true };
    }
    const existing = call ? findCall(body.items, call)?.entry : null;
    if (s.running) {
        if (existing && existing.status && !['approval', 'waiting', 'pending'].includes(existing.status))
            return { ok: true, alreadyHandled: true, status: existing.status };
        if (existing && (existing.status === 'approval' || existing.status === 'waiting')) {
            // Зависшая отметка без waiter в живом процессе — синхронизируем состояние
            if (body.waiting?.call === call)
                delete body.waiting;
            return { ok: false, stale: true, error: 'Ожидание уже неактивно — обновляю задачу' };
        }
        return { ok: false, stale: true, error: 'нет ожидания ' + (call || '') };
    }
    if (requestedCall && body.waiting?.call && requestedCall !== body.waiting.call) {
        if (existing && existing.status && !['approval', 'waiting', 'pending'].includes(existing.status))
            return { ok: true, alreadyHandled: true, status: existing.status };
        return { ok: false, stale: true, error: 'Карточка устарела: задача ожидает другой шаг' };
    }
    if (!applyOffline(body, reply, requestedCall)) {
        if (existing && existing.status && !['approval', 'waiting', 'pending'].includes(existing.status))
            return { ok: true, alreadyHandled: true, status: existing.status };
        if (existing && (existing.status === 'approval' || existing.status === 'waiting')) {
            existing.status = 'interrupted';
            if (body.waiting?.call === call)
                delete body.waiting;
            await save(s, p.session, body);
            return { ok: false, stale: true, error: 'Ожидание было прервано — обновляю задачу' };
        }
        return { ok: false, stale: true, error: 'нет ожидания' };
    }
    // applyOffline мутировал локальное тело; start читает s.body — возвращаем ему авторитет.
    s.body = body;
    start(s, p.session, file);
    return { ok: true, resumed: true };
}

/**
 * Кратко объяснить действие и последствия ожидающего подтверждения с помощью быстрой модели (Q5).
 * @param {any} file элемент .task
 * @param {{ call?: string, [key: string]: any }} params
 * @returns {Promise<{ ok: boolean, text?: string, model?: string, cached?: boolean, error?: string }>}
 */
export async function explainCall(file, params = {}) {
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    if (file?.dir && !fs.existsSync(file.dir))
        return { ok: false, error: 'Задача или её узел уже удалены' };
    const p = argsOf(params);
    const body = await getBody(file);
    const callId = p.call || p.post?.call || body.waiting?.call;
    const hit = callId ? findCall(body.items, callId) : null;
    if (!hit?.entry)
        return { ok: false, error: 'вызов не найден' };
    const entry = hit.entry;
    if (entry.explanation)
        return { ok: true, text: entry.explanation, cached: true };

    const place = file.$class || file.$owner || null;
    const env = await createEnv({ place, session: params.session, host: { mode: body.mode || 'auto' } });
    const fallbackPath = body.model || await env.defaultModel();
    const candidates = [];
    try {
        const fast = await env.compactLlm(fallbackPath);
        if (fast)
            candidates.push(fast);
    }
    catch { /* пробуем основную */ }
    try {
        const main = await env.llmFor(fallbackPath);
        if (main && !candidates.some(c => c.name === main.name))
            candidates.push(main);
    }
    catch { /* ignore */ }
    if (!candidates.length)
        return { ok: false, error: 'нет доступной модели для пояснения' };

    const argsPreview = entry.hideArgs
        ? '(параметры скрыты политикой безопасности)'
        : JSON.stringify(maskSensitiveArgs(entry.args || {}), null, 2).slice(0, 2500);
    const purpose = entry.purpose || entry.args?.purpose || '';
    const userPrompt = [
        'Инструмент: ' + entry.name,
        purpose ? ('Зачем (purpose): ' + purpose) : '',
        entry.risk ? ('Характер действия/риск: ' + entry.risk) : '',
        entry.reason ? ('Техническая причина запроса: ' + entry.reason) : '',
        entry.approvalLabel ? ('Область общего разрешения: ' + entry.approvalLabel) : '',
        'Параметры:\n' + argsPreview,
    ].filter(Boolean).join('\n\n');

    const system = 'Ты помощник безопасности платформы WORK. Кратко и понятно на русском языке (3–5 коротких пунктов, без воды) объясни человеку перед подтверждением:\n'
        + '1. Что именно делает это действие или команда.\n'
        + '2. Какие файлы, службы, процессы или внешние ресурсы оно затрагивает.\n'
        + '3. Какие есть риски/последствия (изменение системы, перезапуск, потеря данных) и обратимо ли оно.';

    let lastErr = '';
    for (const llm of candidates) {
        try {
            let text = '';
            for await (const ch of llm.stream({
                system,
                messages: [{ role: 'user', content: userPrompt }],
                maxTokens: 450,
                effort: 'off',
            })) {
                if (typeof ch === 'string')
                    text += ch;
            }
            const clean = text.trim();
            if (clean) {
                entry.explanation = clean;
                await save(s, params.session, body);
                return { ok: true, text: clean, model: llm.name || '' };
            }
        }
        catch (e) {
            lastErr = String(e?.message || e);
        }
    }
    return { ok: false, error: lastErr || 'модель не вернула объяснение' };
}

/** Стоп: оборвать стрим/инструмент, снять ожидания.
 * @param {any} file  элемент .task
 * @param {{ [key: string]: any }} params
 * @returns {Promise<any>}
 */
export async function stop(file, params = {}) {
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    const body = await getBody(file);
    if (s.controller) {
        s.controller.abort();
        for (const resolve of s.waiters.values())
            resolve({ stopped: true });
        s.waiters.clear();
        await s.running?.catch?.(() => {});
    }
    else if (body.waiting) {
        const hit = findCall(body.items, body.waiting.call);
        if (hit)
            hit.entry.status = 'interrupted';
        delete body.waiting;
    }
    body.status = 'stopped';
    await save(s, params.session, body);
    send(s, params.session, { type: 'task.state', status: 'stopped' });
    send(s, params.session, { type: 'chat.done' });
    return { ok: true, stopped: true };
}

/**
 * Перебивание ИИ человеком в момент начала речи (barge-in до окончания распознавания новой фразы):
 * мгновенно останавливает активный стрим генерации (если нет выполняющихся изменяющих инструментов)
 * и фиксирует реально произнесённую часть ответа (`spokenText`), оставляя задачу готовой к следующей реплике.
 * @param {any} file  элемент .task
 * @param {{ spokenText?: string, [key: string]: any }} params
 */
export async function interrupt(file, params = {}) {
    params = argsOf(params);
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    const body = await getBody(file);
    const spokenText = typeof params.spokenText === 'string' ? params.spokenText.trim() : undefined;
    const lastAsst = [...(body.items || [])].reverse().find(i => i.type === 'assistant' && !i.error);
    if (lastAsst && !lastAsst.interrupted) {
        if (spokenText !== undefined && spokenText) {
            lastAsst.fullContent ??= lastAsst.content;
            lastAsst.content = spokenText;
        }
        lastAsst.interrupted = true;
    }
    if (s.running && s.controller && !uncertainCalls(body.items).length) {
        if (lastAsst)
            lastAsst.stopped = true;
        s.controller.abort('barge_in');
        await s.running?.catch?.(() => {});
        body.status = 'idle';
    }
    await save(s, params.session, body);
    send(s, params.session, { type: 'task.state', status: body.status });
    return { ok: true, interrupted: true };
}

/**
 * Откат ленты к реплике id (она и всё после удаляются; текст — назад в поле ввода).
 *   dry: true   — ничего не менять, вернуть { files: [{path, op}], manual: [...] } — что агент изменил в этом диапазоне
 *                 (интерфейс спрашивает про файлы только если есть что откатывать);
 *   files: true — заодно вернуть файлы, изменённые агентом (undo.js): { reverted, skipped } в ответе.
 * @param {any} file  элемент .task
 * @param {{ id?: string, dry?: boolean, files?: boolean, [key: string]: any }} params
 * @returns {Promise<any>}
 */
export async function revert(file, params = {}) {
    params = argsOf(params);
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    const id = params.id ?? params.post?.id;
    if (!id)
        return { ok: false, error: 'id required' };
    const flag = v => v === true || v === 1 || /^(1|true|yes)$/i.test(String(v ?? ''));
    if (flag(params.dry)) {
        const b = await getBody(file);
        const at = b.items.findIndex(i => i.id === id);
        if (at < 0)
            return { ok: false, error: 'элемент не найден' };
        const { undo, manual } = collectUndo(b.items.slice(at));
        return { ok: true, dry: true, files: undo.map(u => ({ path: u.path, op: u.op, tool: u.tool })), manual: manual.map(m => ({ path: m.path, tool: m.tool })) };
    }
    if (s.running)
        await stop(file, params);
    const body = await getBody(file);
    const idx = body.items.findIndex(i => i.id === id);
    if (idx < 0)
        return { ok: false, error: 'элемент не найден' };
    let fileReport = null;
    if (flag(params.files)) {
        const { undo } = collectUndo(body.items.slice(idx));
        const ctx = { session: params.session, role: body.role, task: file };
        fileReport = await applyUndo(undo, {
            getItem: p => getItem(p, ctx),
            callAs: (item, method, args) => callAs(item, method, args, ctx),
            writeFile: (p, text) => writeFile(p, text, ctx),
        });
    }
    const removed = body.items.splice(idx);
    // снимки удалённых ходов — эфемерные файлы: убираем, чтобы не оставлять сирот в папке задачи
    await deleteShotFiles(shotPathsOf(removed), file);
    // сжатые элементы до точки отката снова живые, если сводка ушла
    if (removed.some(i => i.type === 'summary') && !body.items.some(i => i.type === 'summary'))
        for (const it of body.items)
            delete it.compacted;
    body.todos = lastTodos(body.items);
    // план обнулён — выбранный под него уровень рассуждений больше не действителен
    resetAgentEffort(body);
    if (body.timing) {
        body.timing = {
            activeMs: seedTimingFromItems(body.items),
            runActiveMs: 0,
            startedAt: 0,
        };
    }
    delete body.waiting;
    body.status = 'idle';
    await save(s, params.session, body);
    const first = removed[0];
    return {
        ok: true,
        prompt: first?.type === 'user' ? String(first.content || '') : '',
        attachments: first?.attachments || [],
        ...(fileReport ? { files: fileReport } : {}),
    };
}

function lastTodos(items) {
    for (let i = items.length - 1; i >= 0; i--) {
        const t = [...(items[i].tools || [])].reverse().find(x => x.name === 'todo_write' && x.status === 'ok');
        if (t)
            return (t.args?.todos || []).map(x => ({ content: String(x.content), status: x.status }));
    }
    return [];
}

/**
 * Сбросить уровень рассуждений, выбранный агентом (todo_write): он действует только в текущем прогоне.
 * Откат ленты и новый прогон задачи возвращают авто-выбор сложности; внешняя настройка (configure) сохраняется.
 * Унаследованный effort без отметки источника считаем агентским.
 */
function resetAgentEffort(body) {
    if (body?.effort && body.effortBy !== 'external') {
        delete body.effort;
        delete body.effortBy;
    }
}

/**
 * Подключение аккаунта из карточки connect_service (данные вводит человек, в ленту не пишутся):
 * { call, origin, client_id?, client_secret?, token?, base_url? } → { auth_url } (окно входа) | { ok } (токен сохранён).
 * По завершении входа (OAuth callback) ожидание вызова снимается с accept:true — агент продолжает.
 * @param {any} file  элемент .task
 * @param {{ call?: string, origin?: string, client_id?: string, client_secret?: string, token?: string, base_url?: string }} params
 * @returns {Promise<any>}
 */
export async function connectStart(file, params = {}) {
    await assertTaskOwner(file, params);
    const p = argsOf(params);
    const body = await getBody(file);
    const hit = findCall(body.items, p.call);
    const c = hit?.entry?.connect;
    if (!c || hit.entry.status !== 'waiting')
        return { ok: false, error: 'нет ожидающего подключения' };
    const C = await import('./connections.js');
    const done = () => approve(file, { call: p.call, accept: true, session: p.session }).catch(() => {});
    try {
        return await C.start({
            uid: p.session?.uid, name: c.name, provider: c.provider, scopes: c.scopes,
            base_url: p.base_url || c.base_url, token: p.token, header: p.header,
            client_id: p.client_id, client_secret: p.client_secret, origin: p.origin, onDone: done,
        });
    }
    catch (e) {
        return { ok: false, error: String(e.message || e) };
    }
}

/** Отменить реплику из очереди. { id }
 * @param {any} file  элемент .task
 * @param {{ id?: string }} params
 * @returns {Promise<any>}
 */
export async function unqueue(file, params = {}) {
    await assertTaskOwner(file, params);
    const p = argsOf(params);
    const s = stateOf(file);
    const body = await getBody(file);
    const before = (body.queue || []).length;
    body.queue = (body.queue || []).filter(u => u.id !== p.id);
    if (!body.queue.length)
        delete body.queue;
    await save(s, p.session);
    return { ok: (body.queue || []).length < before };
}

/** Настройки задачи: model / effort / mode.
 * @param {any} file  элемент .task
 * @param {{ [key: string]: any }} params
 * @returns {Promise<any>}
 */
export async function configure(file, params = {}) {
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    const p = argsOf(params);
    const body = await getBody(file);
    if (p.model)
        body.model = String(p.model);
    if (p.effort != null) {
        const level = String(p.effort);
        if (level) {
            body.effort = level;
            // внешняя настройка не сбрасывается откатом/новым прогоном (в отличие от выбора агента)
            body.effortBy = 'external';
        }
        else {
            delete body.effort;
            delete body.effortBy;
        }
    }
    if (p.mode != null) {
        if (!MODES.includes(p.mode))
            return { ok: false, error: 'mode: ' + MODES.join('|') };
        body.mode = p.mode;
    }
    await save(s, p.session);
    return { ok: true, model: body.model, effort: body.effort, mode: body.mode };
}

/** Принудительное сжатие контекста.
 * @param {any} file  элемент .task
 * @param {{ [key: string]: any }} params
 * @returns {Promise<any>}
 */
export async function compact(file, params = {}) {
    await assertTaskOwner(file, params);
    const s = stateOf(file);
    if (s.running)
        return { ok: false, error: 'задача выполняется' };
    const body = await getBody(file);
    const place = file.$class || file.$owner || null;
    const host = { mode: body.mode, signal: undefined, save: () => save(s, params.session, body) };
    const env = await createEnv({ place, session: params.session, host });
    // 9.2: compactModel — дешёвая модель для сжатия (ai/config.js или активная локальная Qwen3-4B), иначе — модель задачи
    const mainPath = body.model || await env.defaultModel();
    const mainLlm = await env.llmFor(mainPath).catch(() => null);
    const llm = await env.compactLlm(mainPath);
    const done = await maybeCompact({
        llm,
        fallbackLlm: mainLlm,
        items: body.items,
        host,
        system: await env.makeSystemParts(),
        hooks: env.hooks,
        task: file,
        force: true,
        contextTokens: mainLlm?.contextTokens || llm?.contextTokens,
    });
    return { ok: done };
}

/** Для тестов/диагностики: дождаться окончания текущей петли.
 * @param {any} file  элемент .task
 * @returns {Promise<void>}
 */
export async function idle(file) {
    const s = stateOf(file);
    while (s.running)
        await s.running.catch(() => {});
    return s.body;
}

/** Идёт ли петля задачи.
 * @param {any} file  элемент .task
 * @returns {boolean}
 */
export function isRunning(file) {
    return !!stateOf(file).running;
}

/** Снимок активных задач из памяти (RUNS) для панели задач чата. */
export function getLiveRunsSnapshot() {
    const out = new Map();
    for (const [k, s] of RUNS.entries()) {
        if (!s || s.missingOnDisk)
            continue;
        const body = s.body || {};
        const p = String(s.file?.short || s.file?.path || k || '');
        if (!p)
            continue;
        const st = s.running ? 'running' : (body.status || 'idle');
        out.set(p, {
            path: p,
            status: st,
            title: resolveTaskDisplayTitle(body, p.split('/').pop()?.replace(/\.task$/i, '') || 'Задача'),
            name: String(body.name || '').trim(),
            contextPath: String(body.contextPath || '').trim(),
            updated: Number(body.updated || body.created || 0),
        });
    }
    return out;
}

const FILLER_BODY_RE = /^(?:(?:да+|нет|ок|окей|ладно|хорошо|понял|понятно|конечно|разумеется|безусловно|без|проблем|привет|здравствуй(?:те)?|спасибо|благодарю|погнали|поехали|начинай|продолж\S*|попробую|давай(?:те)?|готов\S*|приступа\S*|может|быть|посмотрим|сделай|сделаю|помоги|помогу|вот|это|обсуждени[ея]|остановил(?:ся|ась)|дальше|ещ[её]|я|мы|сейчас|просто|начн[её]м|пожалуйста)[\s,!.:;—–-]*)+$/i;
const FILLER_REPLY_RE = /^(?:да+|ок|окей|ладно|хорошо|понял|понятно|конечно|разумеется|безусловно)[,!.:;\s]+(?:я\s+|мы\s+|давай(?:те)?\s+|вот\s+)?(?:продолж\S*|остановил\S*|приступа\S*|начн[её]м|готов\S*)(?:[\s,!.:;—–-]+(?:обсуждени[ея]|работ[уы]|разговор|диалог|дальше|сейчас))*[\s!.,:;?…😊👍]*$/i;

export function cleanTaskTitle(raw) {
    return String(raw || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/^["'«»„“]+|["'«»„“.,:;!?]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

export function isConversationalFillerTitle(title) {
    const clean = cleanTaskTitle(title).replace(/[😊👍👌🙏🤖✅❌]+/g, '').trim();
    if (!clean)
        return true;
    return FILLER_BODY_RE.test(clean) || FILLER_REPLY_RE.test(clean);
}

/**
 * Вычислить осмысленный заголовок задачи (в т.ч. для старых .task, где в title попала фраза-филлер).
 */
export function resolveTaskDisplayTitle(body, fallbackName = 'Задача') {
    if (body && typeof body === 'object') {
        const title = cleanTaskTitle(body.title || '');
        if (title && !isConversationalFillerTitle(title))
            return title;
        const name = cleanTaskTitle(body.name || '');
        if (name && !isConversationalFillerTitle(name))
            return name;
        const items = Array.isArray(body.items) ? body.items : [];
        for (const it of items) {
            if (it?.type !== 'user' || !it.content)
                continue;
            const h = heuristicTaskTitle(String(it.content));
            if (h && !isConversationalFillerTitle(h))
                return h;
        }
        if (body.prompt) {
            const h = heuristicTaskTitle(String(body.prompt));
            if (h && !isConversationalFillerTitle(h))
                return h;
        }
        if (title)
            return title;
        if (name)
            return name;
    }
    return cleanTaskTitle(fallbackName) || 'Задача';
}

function taskNodePathOf(file, body) {
    const cp = String(body?.contextPath || '').trim().replace(/\/+$/, '');
    if (cp)
        return cp || '/';
    const raw = String(file?.short || file?.path || '').trim();
    const m = raw.match(/^(.*?)\/(?:task|USER)(?:\/|$)/);
    if (m)
        return m[1] || '/';
    return '/';
}

async function notifyTaskTitleChanged(s, session, file, title) {
    const nodePath = taskNodePathOf(file, s?.body);
    send(s, session, { type: 'task.title', title, nodePath });
    try {
        const { syncTaskPinTitle } = await import('./node-rules.js');
        await syncTaskPinTitle?.(file?.short || file?.path || '', title, nodePath);
    }
    catch (err) {
        log.debug('notifyTaskTitleChanged.syncPin:', err?.message || err);
    }
}

/** Установить заголовок задачи (вызывается агентом через `set_task_title` или вручную). */
export async function setTaskTitle(file, rawTitle, session, { byAgent = true, manual = false } = {}) {
    const s = stateOf(file);
    const body = await getBody(file);
    const uid = String(session?.uid || s.uid || '');
    let safeRaw = String(rawTitle ?? '');
    if (uid) {
        if (s._secretsUid !== uid) {
            s._secretsUid = uid;
            s.uid = uid;
            await USER_SECRETS.loadVault(uid).catch(() => {});
        }
        safeRaw = USER_SECRETS.scrubTextSync(uid, safeRaw);
    }
    if (USER_SECRETS.containsSecretRef(safeRaw) || new RegExp('^(?:логин|login|e-?mail|почта|парол[ья]?|password|токен|token)\\b', 'i').test(safeRaw.trim()))
        safeRaw = USER_SECRETS.deriveSafeTaskName(safeRaw, []);
    const title = cleanTaskTitle(safeRaw);
    if (title.length < 2)
        return { ok: false, error: 'Слишком короткое название задачи' };
    if (byAgent && !manual && isConversationalFillerTitle(title))
        return { ok: false, error: 'Заголовок не должен быть разговорной фразой' };
    body.title = title;
    if (byAgent) {
        body.titleByAgent = true;
        body.titleTurnChanged = true;
        body.titleRefined = true;
    }
    if (manual) {
        body.titleManual = true;
        body.titleRefined = true;
    }
    s.body = body;
    await save(s, session);
    await notifyTaskTitleChanged(s, session, file, title);
    return { ok: true, title };
}

/** Сжать длинный промпт в аккуратный заголовок (3–6 слов), если модели недоступны. */
function heuristicTaskTitle(text) {
    const raw = String(text || '')
        .replace(/\r?\n(?:Результат|Итог)\/ход задачи:[\s\S]*$/i, '')
        .replace(/^Запрос(?:ы)? пользователя:\s*/i, '')
        .trim();
    const firstLine = raw.split(/\r?\n/)[0] || '';
    const cleaned = firstLine
        .replace(/^(?:привет|здравствуй(?:те)?|пожалуйста|слушай|можешь|помоги|нужно|надо|сделай|давай)[,!.:;\s]+/i, '')
        .replace(/[`*_#<>[\]()]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const src = cleaned || firstLine.replace(/\s+/g, ' ').trim();
    if (!src)
        return '';
    const words = src.split(' ').filter(Boolean);
    const short = words.slice(0, 6).join(' ').slice(0, 56).replace(/[.,:;!?-]+$/, '').trim();
    return short.length >= 3 && !isConversationalFillerTitle(short) ? short : '';
}

/** Сгенерировать короткий осмысленный заголовок задачи (3–6 слов) через быструю модель (`Qwen3-0.6B`), рабочую чат-модель или эвристику.
 * @param {any} env
 * @param {string} text
 * @param {{ taskModel?: string }} [opts]
 * @returns {Promise<string>}
 */
export async function generateAutoTaskTitle(env, text, opts = {}) {
    const clean = String(text || '').trim();
    if (!clean)
        return '';
    const promptText = 'Сформулируй очень короткий осмысленный заголовок (3–6 слов по сути дела, без кавычек, без точки в конце, без пояснений и без дословных фраз согласия вроде «Да, попробую» или «Хорошо, продолжайте») для задачи:\n'
        + clean.slice(0, 1000);
    if (env && typeof env.classifierModel === 'function') {
        try {
            const model = await env.classifierModel().catch(() => null);
            if (model && typeof model.streamChat === 'function') {
                let raw = '';
                for await (const chunk of model.streamChat({
                    messages: [{ role: 'user', content: promptText }],
                    max_tokens: 32,
                    maxOutput: 32,
                    temperature: 0.1,
                }, { effort: 'off' })) {
                    if (typeof chunk === 'string')
                        raw += chunk;
                }
                const title = cleanTaskTitle(raw);
                if (title.length >= 3 && !isConversationalFillerTitle(title))
                    return title;
            }
        }
        catch (err) {
            log.debug('generateAutoTaskTitle.classifier:', err?.message || err);
        }
    }
    if (env && (typeof env.resolveLlm === 'function' || typeof env.llmFor === 'function')) {
        try {
            const llm = typeof env.resolveLlm === 'function'
                ? await env.resolveLlm(opts.taskModel || '').catch(() => null)
                : await env.llmFor(opts.taskModel || await env.defaultModel?.().catch(() => '')).catch(() => null);
            if (llm && typeof llm.stream === 'function') {
                let raw = '';
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 8000);
                timer.unref?.();
                try {
                    for await (const chunk of llm.stream({
                        messages: [{ role: 'user', content: promptText }],
                        maxOutput: 40,
                        effort: 'off',
                        signal: ctrl.signal,
                    })) {
                        if (typeof chunk === 'string')
                            raw += chunk;
                        else if (chunk && typeof chunk.text === 'string')
                            raw += chunk.text;
                        if (raw.length > 200)
                            break;
                    }
                }
                finally {
                    clearTimeout(timer);
                }
                const title = cleanTaskTitle(raw);
                if (title.length >= 3 && !isConversationalFillerTitle(title))
                    return title;
            }
        }
        catch (err) {
            log.debug('generateAutoTaskTitle.llm:', err?.message || err);
        }
    }
    return heuristicTaskTitle(clean);
}

function scheduleAutoTaskTitle(s, session, file, text, expectedPrevTitle) {
    const place = file?.$class || file?.$owner || null;
    setTimeout(async () => {
        try {
            if (!s?.body || s.body.titleManual || s.body.titleByAgent)
                return;
            const env = await createEnv({ place, session });
            const rawTitle = await generateAutoTaskTitle(env, text, { taskModel: s.body.model });
            const uid = String(session?.uid || s.uid || '');
            const title = uid ? USER_SECRETS.scrubTextSync(uid, rawTitle) : rawTitle;
            if (!title || isConversationalFillerTitle(title) || !s?.body || s.body.title !== expectedPrevTitle || s.body.titleByAgent || s.body.titleManual)
                return;
            s.body.title = title;
            s.body.titleAuto = 'initial';
            s.body.titleRefined = true;
            await save(s, session);
            await notifyTaskTitleChanged(s, session, file, title);
        }
        catch (err) {
            log.debug('scheduleAutoTaskTitle:', err?.message || err);
        }
    }, 50).unref?.();
}

function scheduleRefineTaskTitle(s, session, file) {
    if (!s?.body || s.body.titleManual || s.body.titleByAgent || s.body.titleRefined || s.body.titleTurnChanged || process.env.NODE_TEST_CONTEXT)
        return;
    if (!needsTaskTitleBackfill(s.body))
        return;
    const items = Array.isArray(s.body.items) ? s.body.items : [];
    const userMsgs = items.filter(i => i?.type === 'user' && i.content).map(i => String(i.content).trim()).filter(Boolean);
    const meaningfulUsers = userMsgs.filter(m => !isConversationalFillerTitle(m));
    const userMsg = (meaningfulUsers.length ? meaningfulUsers.slice(0, 2) : userMsgs.slice(0, 2)).join(' | ') || s.body.prompt || '';
    const answer = lastAnswer(s.body);
    if (!userMsg && !answer)
        return;
    const place = file?.$class || file?.$owner || null;
    const prevTitle = s.body.title;
    const summaryInput = `Запрос пользователя: ${String(userMsg).slice(0, 450)}\nРезультат/ход задачи: ${String(answer).slice(0, 550)}`;
    setTimeout(async () => {
        try {
            if (!s?.body || s.body.titleManual || s.body.titleByAgent || s.body.titleRefined || s.body.titleTurnChanged)
                return;
            const env = await createEnv({ place, session });
            const rawTitle = await generateAutoTaskTitle(env, summaryInput, { taskModel: s.body.model });
            const uid = String(session?.uid || s.uid || '');
            const title = uid ? USER_SECRETS.scrubTextSync(uid, rawTitle) : rawTitle;
            if (!title || isConversationalFillerTitle(title) || !s?.body || s.body.titleManual || s.body.titleByAgent || s.body.titleRefined || s.body.titleTurnChanged)
                return;
            s.body.titleRefined = true;
            if (title !== prevTitle && title !== s.body.title) {
                s.body.title = title;
                await save(s, session);
                await notifyTaskTitleChanged(s, session, file, title);
            }
        }
        catch (err) {
            log.debug('scheduleRefineTaskTitle:', err?.message || err);
        }
    }, 80).unref?.();
}

/** Определить, нужно ли до-именование существующей старой задачи (заголовок = разговорная фраза или сырой промпт). */
export function needsTaskTitleBackfill(body) {
    if (!body || body.titleManual)
        return false;
    const cur = cleanTaskTitle(body.title || body.name || '');
    const items = Array.isArray(body.items) ? body.items : [];
    const hasDialog = items.some(i => i?.type === 'assistant' && String(i.content || '').trim());
    if (!hasDialog)
        return false;
    if (!cur || isConversationalFillerTitle(cur))
        return true;
    if (body.titleByAgent || body.titleRefined)
        return false;
    const firstUser = cleanTaskTitle(items.find(i => i?.type === 'user' && i.content)?.content || body.prompt || '');
    if (firstUser && cur.toLowerCase() === firstUser.toLowerCase())
        return true;
    return false;
}

/** Фоново переименовать старую задачу со странным/сырым заголовком по сути переписки. */
export async function backfillTaskTitle(file, { session = null } = {}) {
    if (!file || process.env.NODE_TEST_CONTEXT)
        return null;
    const s = stateOf(file);
    if (s.running)
        return null;
    const body = await getBody(file).catch(() => null);
    if (!needsTaskTitleBackfill(body))
        return null;
    const items = Array.isArray(body.items) ? body.items : [];
    const userMsgs = items.filter(i => i?.type === 'user' && i.content).map(i => String(i.content).trim()).filter(Boolean);
    const meaningfulUsers = userMsgs.filter(m => !isConversationalFillerTitle(m));
    const userSrc = (meaningfulUsers.length ? meaningfulUsers : userMsgs).slice(0, 3);
    const answer = lastAnswer(body);
    const summaryInput = `Запросы пользователя: ${userSrc.join(' | ').slice(0, 450)}\nИтог/ход задачи: ${String(answer).slice(0, 600)}`;
    const place = file.$class || file.$owner || null;
    const env = await createEnv({ place, session });
    const title = await generateAutoTaskTitle(env, summaryInput, { taskModel: body.model });
    if (!title || isConversationalFillerTitle(title))
        return null;
    body.title = title;
    body.titleRefined = true;
    body.titleAuto = 'backfill';
    s.body = body;
    await save(s, session);
    await notifyTaskTitleChanged(s, session, file, title);
    return title;
}

export { getReviewOptions, startReview } from './review.js';
