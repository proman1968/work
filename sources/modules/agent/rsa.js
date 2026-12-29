// @ts-check
/**
 * RSA — рекурсивная самоадаптация (канон): корневой агент WORK и агенты `$project`
 * непрерывно улучшают систему и себя циклом «находка → предложение → прогрев → BOSS →
 * применение → проверка эффекта → урок».
 *
 * Цикл: события будят сразу; пульс каждые pulseMinutes в активное окно с дешёвым gate без LLM
 * (нет событий, состояние не изменилось и нет непокрытых пунктов мандат-чеклиста → тихий выход);
 * серия пустых пульсов → backoff. Ночной глубокий аудит остаётся отдельным проходом (node-rules.js).
 *
 * Немешательство (инвариант): пользовательские задачи всегда выше фоновых (session.scheduled →
 * приоритет batch в loop.js); кап параллельности фоновых прогонов; дневной бюджет токенов на узел;
 * рубильник узла (proactivity.rsa.enabled=false). Уведомления боссу батчатся через тихую сводку.
 *
 * Границы самоадаптации: автономно — память, мандат-чеклист, безопасный autoFix (контур auditSafeOnly
 * + rsaSelfAdapt); через босса — промпты/навыки/структура/UX (прогретые предложения escalate kind=idea);
 * ядро — только предложение. Роли и `$user` — событийно (постоянный RSA только у корня и проектов).
 */
import { registerSchema, indexDb } from '../../host/index-db.js';
import { loadConfig } from './resources.js';
import { log } from './log.js';
import { collectNodeEventMarkers, nodeStateHash, isInsideAuditWindow, replayGateRecall } from './node-rules.js';

registerSchema(`
CREATE TABLE IF NOT EXISTS agent_rsa_state(
    node_path TEXT PRIMARY KEY,
    last_pulse INTEGER NOT NULL DEFAULT 0,
    last_run INTEGER NOT NULL DEFAULT 0,
    backoff_level INTEGER NOT NULL DEFAULT 0,
    empty_streak INTEGER NOT NULL DEFAULT 0,
    day_key TEXT NOT NULL DEFAULT '',
    tokens_used INTEGER NOT NULL DEFAULT 0,
    state_hash TEXT NOT NULL DEFAULT '',
    last_status TEXT NOT NULL DEFAULT '',
    state_at INTEGER NOT NULL DEFAULT 0
);
`);

let _rsaColsChecked = false;
async function ensureRsaColumns(d) {
    if (_rsaColsChecked || !d)
        return;
    _rsaColsChecked = true;
    try {
        const cols = d.prepare('PRAGMA table_info(agent_rsa_state)').all().map(c => c.name);
        if (!cols.includes('state_at'))
            d.exec('ALTER TABLE agent_rsa_state ADD COLUMN state_at INTEGER NOT NULL DEFAULT 0');
    }
    catch { /* ignore */ }
}

const DEFAULT_PULSE_MINUTES = 30;
const MAX_BACKOFF_LEVEL = 2; // 30 → 60 → 120 мин
const DEFAULT_DAY_TOKENS = 200_000;
const MAX_PARALLEL = 1; // кап параллельности фоновых RSA-прогонов (немешательство)

let active = 0;
let customRunner = null;

/** Для тестов: подменить запуск агента RSA. */
export function setRsaRunner(fn) {
    customRunner = typeof fn === 'function' ? fn : null;
}

/** Для тестов: очистить состояние RSA. */
export async function resetRsaStateForTests() {
    try {
        const d = await indexDb();
        d?.prepare('DELETE FROM agent_rsa_state').run();
    }
    catch { /* ignore */ }
}

/** Политика RSA узла (`ai/config.js` → `proactivity.rsa` и `DATA.proactivity.rsa`). */
export async function resolveRsaConfig(storage) {
    const cfg = storage ? await loadConfig(storage).catch(() => ({})) : {};
    const layerRsa = (cfg?.proactivity?.rsa && typeof cfg.proactivity.rsa === 'object') ? cfg.proactivity.rsa : {};
    const nodeRsa = (storage?.DATA?.proactivity?.rsa && typeof storage.DATA.proactivity.rsa === 'object') ? storage.DATA.proactivity.rsa : {};
    const isRoot = !storage?.path || storage.path === '/';
    const isProject = storage?.DATA?.isProject === true;
    // Постоянный RSA — только у корня и проектов (роли/пользователи событийно)
    const eligible = isRoot || isProject;
    return {
        eligible,
        enabled: eligible && (nodeRsa.enabled ?? layerRsa.enabled ?? true) !== false,
        pulseMinutes: Math.max(5, Math.min(240, Number(nodeRsa.pulseMinutes ?? layerRsa.pulseMinutes) || DEFAULT_PULSE_MINUTES)),
        activeStart: String(nodeRsa.activeStart || layerRsa.activeStart || '07:00'),
        activeEnd: String(nodeRsa.activeEnd || layerRsa.activeEnd || '20:00'),
        dayTokens: Math.max(0, Number(nodeRsa.dayTokens ?? layerRsa.dayTokens) || DEFAULT_DAY_TOKENS),
        model: String(nodeRsa.model ?? layerRsa.model ?? '').trim(),
        tz: String(nodeRsa.tz ?? layerRsa.tz ?? '').trim(),
        prompt: String(nodeRsa.prompt || layerRsa.prompt || '').trim(),
    };
}

async function readRsaState(nodePath) {
    try {
        const d = await indexDb();
        await ensureRsaColumns(d);
        return d?.prepare('SELECT * FROM agent_rsa_state WHERE node_path = ?').get(nodePath) || null;
    }
    catch {
        return null;
    }
}

async function writeRsaState(nodePath, patch) {
    try {
        const d = await indexDb();
        await ensureRsaColumns(d);
        if (!d)
            return;
        const prev = d.prepare('SELECT * FROM agent_rsa_state WHERE node_path = ?').get(nodePath) || {};
        const eff = {
            last_pulse: patch.last_pulse === undefined ? Number(prev.last_pulse || 0) : Number(patch.last_pulse) || 0,
            last_run: patch.last_run === undefined ? Number(prev.last_run || 0) : Number(patch.last_run) || 0,
            backoff_level: patch.backoff_level === undefined ? Number(prev.backoff_level || 0) : Number(patch.backoff_level) || 0,
            empty_streak: patch.empty_streak === undefined ? Number(prev.empty_streak || 0) : Number(patch.empty_streak) || 0,
            day_key: patch.day_key === undefined ? String(prev.day_key || '') : String(patch.day_key || ''),
            tokens_used: patch.tokens_used === undefined ? Number(prev.tokens_used || 0) : Number(patch.tokens_used) || 0,
            state_hash: patch.state_hash === undefined ? String(prev.state_hash || '') : String(patch.state_hash || ''),
            state_at: patch.state_at === undefined
                ? (patch.state_hash !== undefined ? Date.now() : Number(prev.state_at || 0))
                : (Number(patch.state_at) || 0),
            last_status: patch.last_status === undefined ? String(prev.last_status || '') : String(patch.last_status || ''),
        };
        d.prepare(`
            INSERT INTO agent_rsa_state(node_path, last_pulse, last_run, backoff_level, empty_streak, day_key, tokens_used, state_hash, last_status, state_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(node_path) DO UPDATE SET
                last_pulse = excluded.last_pulse, last_run = excluded.last_run,
                backoff_level = excluded.backoff_level, empty_streak = excluded.empty_streak,
                day_key = excluded.day_key, tokens_used = excluded.tokens_used,
                state_hash = excluded.state_hash, last_status = excluded.last_status,
                state_at = excluded.state_at
        `).run(nodePath, eff.last_pulse, eff.last_run, eff.backoff_level, eff.empty_streak, eff.day_key, eff.tokens_used, eff.state_hash, eff.last_status, eff.state_at);
    }
    catch { /* ignore */ }
}

/** Дневной расход токенов узла (по agent_usage, place = путь узла). */
async function nodeTokensToday(nodePath, dayKey) {
    try {
        const d = await indexDb();
        if (!d)
            return 0;
        const row = d.prepare('SELECT SUM(prompt + completion + cached) AS tokens FROM agent_usage WHERE place = ? AND day = ?').get(nodePath, dayKey);
        return Number(row?.tokens || 0);
    }
    catch {
        return 0;
    }
}

/** Прочитать мандат-чеклист узла (ближний слой `~/ai/rsa-checklist.md`) и число непокрытых пунктов. */
export async function readRsaChecklist(storage) {
    try {
        const raw = await storage?.get_item?.('~/ai/rsa-checklist.md');
        const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
        const nearest = list.at(-1);
        const f = nearest?.real_source || nearest;
        if (!f || typeof f.load !== 'function')
            return { text: '', unchecked: 0 };
        const text = String(await f.load({ encoding: 'utf-8' }) ?? '');
        const unchecked = (text.match(/^\s*[-*]\s*\[\s\]/gm) || []).length;
        return { text, unchecked };
    }
    catch {
        return { text: '', unchecked: 0 };
    }
}

const ROOT_MANDATE = 'Ты — корневой агент WORK в режиме RSA (рекурсивная самоадаптация). Мандат: техническое здоровье системы — ошибки и производительность сервера, целостность дерева и канона, консистентность интерфейсов и UX/UI. Пройди мандат-чеклист (ai/rsa-checklist.md) и события узла. Автономно: память, свой чеклист, безопасный autoFix. Улучшения промптов/навыков/структуры/UX и ядра — только прогретыми предложениями боссу (escalate kind=idea с evidence/estimate/verification/rollback). Пополни чеклист по итогам находок. Если делать нечего — ответь ровно `[OK]`.';
const PROJECT_MANDATE = 'Ты — агент проекта в режиме RSA (рекурсивная самоадаптация). Мандат: условия максимально эффективного достижения целей проекта, начиная с постановки — дерево целей (цель → метрики → задачи), стагнация и блокеры, предложения по ресурсам/ролям/автоматизации/уточнению постановки. Пройди мандат-чеклист (ai/rsa-checklist.md) и события узла. Автономно: память, свой чеклист, безопасный autoFix. Остальное — только прогретыми предложениями боссу проекта (escalate kind=idea с evidence/estimate/verification/rollback). Пополни чеклист по итогам находок. Если делать нечего — ответь ровно `[OK]`.';

/**
 * Дешёвый gate RSA без LLM: есть ли работа для агента узла.
 * Работа = значимые события с последнего пульса ИЛИ изменение состояния ИЛИ непокрытые пункты чеклиста.
 * Fail-open: при сбое маркеров — работа есть (полный прогон).
 */
export async function rsaGate(storage, prevState, now = Date.now()) {
    const since = Number(prevState?.last_pulse || prevState?.last_run || 0);
    let markers;
    let hash;
    let checklist;
    try {
        // Хэш состояния считаем ДО сбора маркеров: сбор открывает БД и меняет mtime служебных файлов
        hash = await nodeStateHash(storage);
        markers = await collectNodeEventMarkers(storage, since);
        checklist = await readRsaChecklist(storage);
    }
    catch {
        return { work: true, reason: 'gate_error_fail_open' };
    }
    const prevHash = String(prevState?.state_hash || '');
    if (checklist.unchecked > 0)
        return { work: true, reason: 'checklist_items', hash, markers, unchecked: checklist.unchecked };
    if (markers.count > 0)
        return { work: true, reason: 'events_present', hash, markers };
    if (!prevHash || hash !== prevHash)
        return { work: true, reason: 'state_changed', hash, markers };
    return { work: false, reason: 'quiet', hash, markers };
}

/**
 * Офлайн-реплей recall дешёвого gate RSA для узла: то же решение gate + сверка с эталоном
 * изменений поддерева (LLM не используется). Возвращает { skipped, recall, missed, ... }.
 */
export function replayRsaGate(storage, prevState, now = Date.now(), opts = {}) {
    return replayGateRecall(storage, prevState, () => rsaGate(storage, prevState, now), now, opts);
}

/** Интервал пульса с backoff: 30 → 60 → 120 мин (потолок MAX_BACKOFF_LEVEL). */
function pulseIntervalMs(cfg, backoffLevel) {
    const level = Math.max(0, Math.min(MAX_BACKOFF_LEVEL, Number(backoffLevel) || 0));
    return cfg.pulseMinutes * 60_000 * Math.pow(2, level);
}

/**
 * Один пульс RSA узла. Возвращает { skipped, reason } либо { ok, status, taskPath, quiet }.
 */
export async function runNodeRsaPulse(nodeItem, { now = Date.now(), force = false, runner = null } = {}) {
    if (!nodeItem)
        return { skipped: true, reason: 'no_node' };
    await nodeItem.init?.catch?.(() => {});
    const nodePath = String(nodeItem.path || '/').replace(/\/+$/, '') || '/';
    const cfg = await resolveRsaConfig(nodeItem);
    if (!cfg.enabled)
        return { skipped: true, reason: 'disabled', nodePath };
    if (!force && !isInsideAuditWindow(now, { windowStart: cfg.activeStart, windowEnd: cfg.activeEnd, tz: cfg.tz }))
        return { skipped: true, reason: 'outside_active_window', nodePath };

    const prevState = await readRsaState(nodePath);
    const dayKey = new Date(now).toISOString().slice(0, 10);
    const intervalMs = pulseIntervalMs(cfg, prevState?.backoff_level);
    if (!force && prevState?.last_pulse && (now - Number(prevState.last_pulse)) < intervalMs)
        return { skipped: true, reason: 'pulse_cooldown', nodePath };

    // Дневной бюджет токенов узла: исчерпан → тихое ожидание событий до завтра
    const tokensToday = await nodeTokensToday(nodePath, dayKey);
    if (!force && cfg.dayTokens && tokensToday >= cfg.dayTokens)
        return { skipped: true, reason: 'budget_exceeded', nodePath, tokensToday };

    // Дешёвый gate без LLM
    const gate = await rsaGate(nodeItem, prevState, now);
    if (!force && !gate.work) {
        const streak = Number(prevState?.empty_streak || 0) + 1;
        const level = Math.min(MAX_BACKOFF_LEVEL, Math.floor(Math.log2(Math.max(1, streak))));
        await writeRsaState(nodePath, { last_pulse: now, empty_streak: streak, backoff_level: level, day_key: dayKey, tokens_used: tokensToday, state_hash: gate.hash || prevState?.state_hash || '', last_status: 'quiet' });
        log.info('rsa.gate', nodePath, 'тихий выход:', gate.reason, 'backoff', level);
        return { skipped: true, reason: 'quiet', nodePath, backoffLevel: level };
    }

    // Босс узла — адресат предложений и владелец контура
    const WORK = globalThis.WORK;
    let bossUid = '';
    const ownBosses = await Promise.resolve(nodeItem.bosses).catch(() => []);
    const allBosses = ownBosses?.length ? ownBosses : (await Promise.resolve(nodeItem.allBosses).catch(() => []));
    bossUid = allBosses?.[0]?.id || allBosses?.at?.(-1)?.id || '';
    if (!bossUid && WORK) {
        const rootBosses = await Promise.resolve(WORK.bosses).catch(() => []);
        bossUid = rootBosses?.[0]?.id || '';
    }
    if (!bossUid)
        return { skipped: true, reason: 'no_boss', nodePath };
    let userItem = WORK ? await (await WORK.$users)?.get_item('//' + bossUid).catch(() => null) : null;
    if (Array.isArray(userItem))
        userItem = userItem[0];
    if (!userItem)
        return { skipped: true, reason: 'no_user', nodePath };

    if (!runner && !customRunner) {
        const { getAiAvailability } = await import('./index.js');
        const ai = await getAiAvailability().catch(() => ({ available: false }));
        if (!ai.available)
            return { skipped: true, reason: 'no_ai_model', nodePath };
    }

    const effectiveSession = {
        uid: bossUid,
        principal: Object.freeze({ kind: 'user', id: bossUid }),
        scheduled: true, // немешательство: приоритет batch в очереди LLM
        rsa: true,
    };
    const isRoot = nodePath === '/';
    const mandate = cfg.prompt || (isRoot ? ROOT_MANDATE : PROJECT_MANDATE);
    const label = nodeItem.DATA?.label || nodeItem.label || nodeItem.id || (isRoot ? 'WORK' : nodePath);
    const stamp = new Date(now).toLocaleString('ru-RU', cfg.tz ? { timeZone: cfg.tz } : undefined);
    const checklist = await readRsaChecklist(nodeItem);
    const checklistBlock = checklist.text ? `\n\nМандат-чеклист (ai/rsa-checklist.md):\n${checklist.text.slice(0, 3000)}` : '';
    const eventsBlock = gate.markers?.count ? `\n\nСобытия с последнего пульса: ${JSON.stringify(gate.markers.sources)}` : '';
    const fullPrompt = `[RSA · «${label}» · ${stamp}]\n${mandate}${checklistBlock}${eventsBlock}`;

    const exec = runner || customRunner || (async o => (await import('./index.js')).runOnce(o));
    let res;
    try {
        res = await exec({
            place: nodeItem,
            session: effectiveSession,
            prompt: fullPrompt,
            model: cfg.model || undefined,
            mode: 'auto',
            auditSafeOnly: true,
            rsaSelfAdapt: { nodePath },
            signal: AbortSignal.timeout(10 * 60_000),
        });
    }
    catch (err) {
        const msg = String(err?.message || err);
        await writeRsaState(nodePath, { last_pulse: now, last_run: now, day_key: dayKey, tokens_used: tokensToday, last_status: 'error', empty_streak: 0, backoff_level: 0 });
        return { ok: false, error: msg, nodePath };
    }

    const answer = String(res?.content || '').trim();
    const quiet = /^\[?OK\]?[.!]?$/i.test(answer) && res?.status !== 'error';
    const title = `RSA: ${label}`;
    let taskPath = '';
    if (typeof nodeItem.save_file === 'function') {
        const taskBody = {
            name: title,
            title,
            status: res?.status === 'error' ? 'error' : 'done',
            source: 'rsa',
            mode: 'auto',
            model: res?.model || cfg.model || '',
            nodePath,
            created: now,
            updated: Date.now(),
            items: Array.isArray(res?.items) && res.items.length
                ? res.items
                : [
                    { id: 'u_' + now, type: 'user', time: now, content: fullPrompt },
                    { id: 'a_' + now, type: 'assistant', time: Date.now(), content: answer || '[OK]' },
                ],
        };
        const saved = await nodeItem.save_file({
            session: { ...effectiveSession, trigger: 'rsa' },
            filename: `${now}.${bossUid}.task`,
            ignore_save_logs: true,
            post: JSON.stringify(taskBody, null, 2),
        }).catch(() => null);
        taskPath = saved?.logFullPath || saved?.path || '';
    }

    let postHash = gate.hash || '';
    try {
        postHash = await nodeStateHash(nodeItem) || postHash;
    }
    catch { /* ignore */ }
    const tokensAfter = await nodeTokensToday(nodePath, dayKey);
    await writeRsaState(nodePath, {
        last_pulse: now,
        last_run: now,
        backoff_level: 0,
        empty_streak: 0,
        day_key: dayKey,
        tokens_used: tokensAfter,
        state_hash: postHash,
        last_status: quiet ? 'ok' : (res?.status === 'error' ? 'error' : 'findings'),
    });

    // Немешательство: результат RSA не шлётся в чат немедленно — находки идут прогретыми
    // предложениями (escalate), а сводка боссу батчится через runQuietDigests. Критичное — escalate severity=critical.
    return { ok: true, status: quiet ? 'ok' : 'findings', nodePath, taskPath, quiet, summary: answer };
}

/**
 * Пройти корень WORK и все `$project` (постоянный RSA периметр) и запустить пульс RSA.
 * Не более MAX_PARALLEL одновременных прогонов и не более 1 узла за тик (немешательство).
 */
export async function runRsaPulses({ now = Date.now(), nodes = null, force = false, runner = null } = {}) {
    const WORK = globalThis.WORK;
    if (!WORK && !Array.isArray(nodes))
        return [];
    const list = Array.isArray(nodes) ? [...nodes] : [WORK];
    if (!Array.isArray(nodes) && WORK) {
        const collectProjects = async (node, depth = 0) => {
            if (!node || depth > 5)
                return;
            const sub = (await Promise.resolve(node.items).catch(() => [])) || [];
            for (const ch of sub) {
                if (!ch || ch.id?.[0] === '$')
                    continue;
                await ch.init?.catch?.(() => {});
                if (ch.DATA?.isProject) {
                    list.push(ch);
                    await collectProjects(ch, depth + 1);
                }
            }
        };
        for (const topItem of (await Promise.resolve(WORK.items).catch(() => [])) || []) {
            if (!topItem || topItem.id?.[0] === '$')
                continue;
            await topItem.init?.catch?.(() => {});
            if (topItem.DATA?.archiveType)
                await collectProjects(topItem, 0);
        }
    }

    const results = [];
    let executed = 0;
    for (const nodeItem of list) {
        if (!force && executed >= 1)
            break;
        if (active >= MAX_PARALLEL)
            break;
        active++;
        try {
            const r = await runNodeRsaPulse(nodeItem, { now, force, runner }).catch(e => ({ ok: false, error: e?.message || String(e) }));
            results.push(r);
            if (!r?.skipped)
                executed++;
        }
        finally {
            active--;
        }
    }
    return results;
}
