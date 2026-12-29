// @ts-check
/**
 * Политика разрешений инструментов.
 *
 * Режимы сессии (host.mode):
 *   plan — только чтение (инструменты записи модели даже не показываются);
 *   ask  — любое действие с побочным эффектом спрашивает человека;
 *   auto — запись в рабочие данные без вопросов; системные пути, код и опасные действия — с вопросом.
 *
 * Инструмент: readonly (чтение, всегда можно) | risk: 'write' | 'danger'.
 * tool.target(args) → WORK-путь цели (для проверки защищённых зон).
 * host.allowed — «разрешить всегда» в этой сессии.
 * ctx.tainted — источники внешнего содержимого в ходе (taint.js): инструмент с `outbound` (действие наружу)
 * тогда всегда спрашивает человека, не предлагая «разрешить всегда».
 */
import { isOutbound, urlCarriesData } from './taint.js';
import { isReadOnlyAction, checkSafeAutoFixAction, inspectCallAction } from './tools/work/common.js';
import { isRootUser } from './system.js';
import * as USER_PERMISSIONS from './user-permissions.js';

function uidOfCtx(ctx) {
    return String(ctx?.session?.uid || ctx?.session?.principal?.id || '');
}

function hostOfRawUrl(raw) {
    try {
        const u = new URL(String(raw || '').trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
        return u.hostname.toLowerCase().replace(/^www\./, '');
    }
    catch {
        return '';
    }
}

/** Хост внешнего запроса инструмента (если адрес абсолютный). */
export function toolHost(tool, args) {
    const a = args || {};
    if (tool?.name === 'browser_open' || tool?.name === 'web_fetch' || tool?.name === 'http_request' || tool?.name === 'a2a_call')
        return hostOfRawUrl(a.url);
    if (a.url) return hostOfRawUrl(a.url);
    return '';
}

function isSameSite(host, seen) {
    for (const h of seen || []) {
        if (USER_PERMISSIONS.sameSiteHost(h, host))
            return true;
    }
    return false;
}

/** Домены, с которыми задача уже работала (инструменты в ленте + ссылки из реплик пользователя). */
export function visitedDomains(items) {
    const out = new Set();
    const walk = list => {
        for (const it of list || []) {
            if (!it) continue;
            if (it.type === 'user' && it.content) {
                const re = /https?:\/\/[^\s<>"'`)\]]+/gi;
                let m;
                while ((m = re.exec(String(it.content)))) {
                    const h = hostOfRawUrl(m[0]);
                    if (h) out.add(h);
                }
            }
            if (it.type === 'assistant') {
                for (const t of it.tools || []) {
                    for (const raw of [t?.args?.url, t?.url, t?.browserUrl]) {
                        const h = hostOfRawUrl(raw);
                        if (h) out.add(h);
                    }
                    if (Array.isArray(t?.items))
                        walk(t.items);
                }
            }
        }
    };
    walk(items);
    return out;
}

/** Читающее/навигационное действие наружу (его можно разрешить для уже знакомого сайта). */
function isReadLikeOutbound(tool, args) {
    if (!tool) return false;
    if (tool.name === 'web_fetch' || tool.name === 'browser_open' || tool.name === 'browser_snapshot')
        return true;
    if (tool.name === 'http_request' || tool.name === 'a2a_call') {
        const m = String(args?.method || (tool.name === 'a2a_call' ? (args?.action === 'discover' ? 'GET' : 'POST') : 'GET')).toUpperCase();
        return m === 'GET' || m === 'HEAD' || m === 'OPTIONS';
    }
    return false;
}

/** Зоны самоизменения системы: правки только с подтверждением. */
export const PROTECTED_PREFIXES = ['/$server', '/sources', '/oda', '/PLUGINS', '/MODELS', '/NODES', '/torus'];

/** Канонический WORK-путь для проверок: прямые слэши, без пустых и «.» сегментов, «..» свёрнуты.
 *  null — путь вылезает выше корня (неканонизируемый): проверки обязаны считать его защищённым. */
export function normalizeWorkPath(raw) {
    const segs = [];
    for (const s of String(raw ?? '').replace(/\\/g, '/').split('/')) {
        if (!s || s === '.')
            continue;
        if (s === '..') {
            if (segs.length && segs[segs.length - 1] !== '..')
                segs.pop();
            else
                return null;
            continue;
        }
        segs.push(s);
    }
    return '/' + segs.join('/');
}

/**
 * Путь относится к коду/конфигурации системы.
 * Проверяется КАНОНИЧЕСКИЙ путь (F22): «//sources», «/./sources», «/DATA/../sources»,
 * обратные слэши и прочие маскировки не обходят распознавание — ядро нормализует их
 * при записи, и политика обязана видеть ту же цель, что ядро.
 * @param {string} path
 * @returns {boolean}
 */
export function isProtectedPath(path) {
    const p = normalizeWorkPath(path);
    if (!p)
        return true; // выше корня — недопустимая цель, считаем защищённой (fail-closed)
    const low = p.toLowerCase();
    if (PROTECTED_PREFIXES.some(pre => low === pre.toLowerCase() || low.startsWith(pre.toLowerCase() + '/')))
        return true;
    // код и конфиг классов: class.js / *.js / #security / #secret — где угодно
    if (/(^|\/)(#security|#secret|#system)(\/|$)/i.test(p))
        return true;
    if (/\.(m?js|cjs|ts)$/i.test(p))
        return true;
    return false;
}

const SHELL_DANGEROUS_RE = /(?:^|[;&|{}\n(]\s*)(?:rm|rmdir|del|erase|rd|format|diskpart|bcdedit|shutdown|restart-computer|stop-computer|stop-process|start-process|taskkill|kill|killall|pkill|mkfs|dd|fdisk|parted|remove-item|clear-content|invoke-expression|iex)\b|\breg\s+delete\b|\bnet\s+user\b|\bwsl\b[^;\n|&]*--unregister\b|\[(?:system\.)?io\.(?:directory|file|fileinfo|directoryinfo)\]::(?:delete|move|write|append|create)|\.delete\s*\(|\b(?:curl|wget|irm|iwr|invoke-webrequest|invoke-restmethod)\b[^|\n]*\|/i;

const SHELL_WRITE_RE = /(?:^|[;&|{}\n(]\s*)(?:set-content|add-content|out-file|new-item|copy-item|move-item|rename-item|set-itemproperty|new-service|start-service|stop-service|restart-service|mkdir|md|touch|cp|mv|ln|chmod|chown|tee|winget\s+(?:install|uninstall|upgrade)|choco\s+(?:install|uninstall|upgrade)|pip\d?\s+install|npm\s+(?:install|i|uninstall)|apt(?:-get)?\s+(?:install|remove|purge)|msiexec)\b/i;

const SHELL_READ_CMDS = new Set([
    'if', 'else', 'elseif', 'try', 'catch', 'finally',
    'test-path', 'get-content', 'get-item', 'get-itemproperty', 'get-childitem',
    'get-service', 'get-process', 'get-ciminstance', 'get-wmiobject', 'get-eventlog',
    'get-winevent', 'get-date', 'get-location', 'get-command', 'get-host', 'get-history',
    'select-object', 'select-string', 'where-object', 'sort-object', 'group-object',
    'measure-object', 'format-table', 'format-list', 'out-string', 'convertto-json',
    'convertfrom-json', 'write-output', 'write-host', 'echo', 'dir', 'ls', 'type',
    'cat', 'head', 'tail', 'grep', 'rg', 'findstr', 'where', 'which', 'command',
    'ps', 'df', 'free', 'uname', 'uptime', 'stat', 'wc', 'whoami', 'hostname', 'ver',
    'systeminfo', 'tasklist', 'netstat', 'pwd', 'resolve-path', 'split-path', 'join-path',
    'select', 'where', 'sort', 'ft', 'fl', 'gc', 'gci', 'gp', 'gsv', 'gps', 'sls',
]);

const SHELL_READ_SUBCMDS = {
    wsl: new Set(['--status', '-l', '--list', '--version', '-v', 'status', 'list']),
    docker: new Set(['ps', 'info', 'version', 'images', 'logs', 'inspect', 'stats']),
    sc: new Set(['query', 'qc', 'queryex']),
    winget: new Set(['list', 'show', 'search', '--version', '-v']),
    choco: new Set(['list', 'info', 'search', '--version']),
    git: new Set(['status', 'log', 'diff', 'show', 'branch', 'tag', 'rev-parse']),
};

/** Убрать безопасные кавычки (без подстановок $(...)/`...) для структурного анализа команды. */
function stripSafeQuotes(cmd) {
    return String(cmd || '')
        .replace(/'[^']*'/g, ' ')
        .replace(/"([^"\\$`]|\\.)*"/g, ' ');
}

/** Проверить наличие файловых перенаправлений записи (> / >>, кроме 2>&1, $null, /dev/null). */
function hasFileRedirectWrite(stripped) {
    const re = /(?:^|[^\w-])\d*>>?\s*([^\s;&|)]+)/g;
    let m;
    while ((m = re.exec(stripped)) !== null) {
        const target = String(m[1] || '').toLowerCase();
        if (target.startsWith('&') || target === '$null' || target === '/dev/null' || target === 'nul')
            continue;
        return true;
    }
    return false;
}

/**
 * Классификация команды `shell` для области «разрешить подобные в рамках задачи»:
 *  - `{ noAlways: true }` для разрушительных/опасных команд (каждый раз спрашивать);
 *  - `shell:read` — чтение и проверка состояния (логи, статусы, файлы без изменений);
 *  - `shell:prog:<cmd>` — запуск конкретной утилиты в рамках задачи.
 */
export function classifyShellCommand(command) {
    const raw = String(command || '').trim();
    if (!raw)
        return { key: 'shell:read', label: 'команды чтения и проверки состояния', buttonLabel: 'Разрешить подобные' };
    const stripped = stripSafeQuotes(raw);
    if (SHELL_DANGEROUS_RE.test(stripped))
        return { noAlways: true, key: 'shell:danger', label: '', buttonLabel: '' };

    const parts = stripped
        .split(/(?:\|\||&&|[;\n|{}])/)
        .map(s => s.replace(/^[(\s]+/, '').replace(/[)\s]+$/, '').trim())
        .filter(Boolean);

    const hasSubshell = /\$\(/.test(raw) || /`/.test(stripped);
    if (!hasSubshell && !SHELL_WRITE_RE.test(stripped) && !hasFileRedirectWrite(stripped) && parts.length > 0) {
        let allRead = true;
        for (const seg of parts) {
            const clean = seg.replace(/^(?:if|elseif|while)\s*\(/i, '').trim();
            if (!clean)
                continue;
            const tokens = clean.split(/\s+/).filter(Boolean);
            const head = (tokens[0] || '').replace(/^&/, '').replace(/\.exe$/i, '').toLowerCase();
            if (!head)
                continue;
            if (head.startsWith('$') || /^[a-z0-9_.-]+\s*=/i.test(clean)) {
                // присваивание переменной допустимо только если справа не видно вызова записи (проверено выше)
                continue;
            }
            if (SHELL_READ_CMDS.has(head))
                continue;
            const allowedSubs = SHELL_READ_SUBCMDS[head];
            const sub = (tokens[1] || '').toLowerCase();
            if (allowedSubs && allowedSubs.has(sub))
                continue;
            if (/^--?(?:version|help|status)$/i.test(sub) && !/^(?:powershell|pwsh|cmd|bash|sh)$/i.test(head))
                continue;
            allRead = false;
            break;
        }
        if (allRead) {
            return {
                key: 'shell:read',
                label: 'команды чтения и проверки состояния (логи, статусы, файлы без изменений)',
                buttonLabel: 'Разрешить подобные',
            };
        }
    }

    const firstTokens = (parts[0] || stripped).replace(/^(?:&|call)\s+/i, '').trim().split(/\s+/);
    const progRaw = (firstTokens[0] || 'shell').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
    const prog = /^[a-z0-9._-]{1,40}$/i.test(progRaw) ? progRaw : 'shell';
    return {
        key: 'shell:prog:' + prog,
        label: 'команды с утилитой «' + prog + '» в этой задаче',
        buttonLabel: 'Разрешить подобные',
    };
}

/**
 * Вычислить область (шаблон) общего разрешения для вызова в рамках текущей задачи.
 * Если у инструмента есть `tool.approvalScope(args, ctx)`, используется она;
 * иначе для `shell` работает `classifyShellCommand`, а для остальных — имя инструмента целиком.
 * @param {Tool} tool
 * @param {object} args
 * @param {ToolCtx} ctx
 * @returns {{ key?: string, label?: string, buttonLabel?: string, noAlways?: boolean }}
 */
export function resolveApprovalScope(tool, args, ctx) {
    if (!tool)
        return {};
    if (typeof tool.approvalScope === 'function') {
        try {
            const custom = tool.approvalScope(args || {}, ctx);
            if (custom)
                return custom;
        }
        catch { /* fallback */ }
    }
    if (tool.name === 'call')
        return { noAlways: true, key: null, label: '', buttonLabel: '' };
    if (tool.name === 'shell')
        return classifyShellCommand(args?.command);
    if (tool.risk === 'danger')
        return { noAlways: true, key: tool.name, label: '', buttonLabel: '' };
    const title = tool.label || tool.name;
    return {
        key: tool.name,
        kind: 'tool',
        resource: tool.name,
        label: 'все вызовы «' + title + '»',
        buttonLabel: 'Больше не спрашивать в этой задаче',
        persistent: true,
    };
}

function allowedMatches(host, toolName, scope) {
    if (!host?.allowed?.has)
        return false;
    if (toolName !== 'call' && host.allowed.has(toolName))
        return true;
    if (scope?.key && host.allowed.has(scope.key))
        return true;
    return false;
}

async function persistentMatches(uid, toolName, scope, targetHost) {
    if (!uid)
        return null;
    return USER_PERMISSIONS.matchingGrant(uid, {
        toolName: toolName === 'call' ? '' : toolName,
        scopeKey: scope?.key || '',
        host: targetHost || '',
    });
}

function domainScopeFor(host, reason = '') {
    const h = String(host || '').toLowerCase().replace(/^www\./, '');
    return {
        key: USER_PERMISSIONS.domainGrantKey(h),
        kind: 'domain',
        resource: h,
        label: 'доступ к сайту «' + h + '»',
        buttonLabel: 'Разрешить всегда для этого сайта',
        persistent: true,
        ...(reason ? { reason } : {}),
    };
}

/**
 * Решение политики для вызова инструмента (режим сессии, правила инструмента, защищённые зоны).
 * @param {Tool} tool
 * @param {object} args
 * @param {ToolCtx} ctx
 * @returns {Promise<Verdict>}
 */
export async function decide(tool, args, ctx) {
    if (tool.readonly)
        return { verdict: 'allow' };
    // Для call существование, доступность и права метода проверяются ДО запроса подтверждения;
    // декларативный эффект (read/probe/outbound/write) определяет характер действия.
    const callInfo = tool.name === 'call' ? await inspectCallAction(args, ctx) : null;
    let callPermission = null;
    if (tool.name === 'call' && typeof tool.permission === 'function') {
        try { callPermission = await tool.permission(args, ctx); }
        catch { callPermission = null; }
    }
    if (callInfo && !callInfo.ok) {
        return callPermission?.verdict === 'deny'
            ? callPermission
            : { verdict: 'deny', reason: callInfo.error || 'вызов недоступен' };
    }
    if (callPermission?.verdict === 'deny')
        return callPermission;
    // Обычное чтение (READ/read) доступно сразу после проверки существования и прав;
    // probe — безопасная проверка, но не обходит изолированные контуры эскалации/аудита.
    if (callInfo?.effect === 'read' && callPermission?.verdict === 'allow')
        return { verdict: 'allow' };
    if (tool.name !== 'call' && await isReadOnlyAction(tool, args, ctx))
        return { verdict: 'allow' };
    const host = ctx.host || /** @type {Host} */ ({});
    const mode = host.mode || 'auto';
    if (mode === 'plan' && !tool.planSafe)
        return { verdict: 'deny', reason: 'режим «План»: изменения запрещены — предложи план и уточни у пользователя, какие пункты выполнять' };
    const autoFixInfo = tool.name === 'call' ? await checkSafeAutoFixAction(tool, args, ctx) : { safe: false };
    if (autoFixInfo.safe && !autoFixInfo.allowed) {
        const isRootOwner = (!ctx.role || ctx.role === 'BOSS') && await isRootUser(ctx.session).catch(() => false);
        return {
            verdict: 'deny',
            reason: isRootOwner
                ? 'Недостаточно прав для авто-исправления ' + autoFixInfo.method + ' на ' + autoFixInfo.path + '; выполни вручную или проверь права доступа.'
                : 'Недостаточно прав для авто-исправления ' + autoFixInfo.method + ' на ' + autoFixInfo.path + ' — вызови escalate.',
        };
    }
    const outboundAction = isOutbound(tool, args, ctx) || callInfo?.effect === 'outbound';
    // Изолированный защитный контур обработки входящей эскалации (tainted):
    // без подтверждения человека разрешён только безопасный autoFix строго по целевому path для defect,
    // локальные не-untrusted/не-outbound planSafe и escalate (глубина цепочки ограничена maxHops).
    if (ctx.escalationGuard) {
        if ((ctx.tainted?.length && outboundAction) || tool.untrusted) {
            return {
                verdict: 'ask',
                noAlways: true,
                risk: 'outbound',
                reason: 'изолированный контур эскалации: внешние запросы и действия наружу запрещены без подтверждения человека',
            };
        }
        if (tool.name === 'escalate' || (tool.planSafe && !tool.untrusted && !outboundAction))
            return { verdict: 'allow' };
        const guardTarget = normalizeWorkPath(ctx.escalationGuard.targetPath || '');
        // Принятое боссом предложение: подтверждение снимается ТОЛЬКО с рядовых обратимых записей
        // в рамках согласованного плана на целевом узле. Опасное/необратимое (danger), защищённые пути
        // (isProtectedPath), ядро, outbound и собственный ask/deny инструмента остаются под подтверждениями
        // (канон §4.1, §4.3, инвариант 12). Решение босса не отменяет EFFECTS.
        if (ctx.escalationGuard.approved && !outboundAction && !tool.untrusted) {
            if (tool.name === 'memory')
                return { verdict: 'allow' };
            const writeTarget = normalizeWorkPath(String(args?.path || ''));
            const ordinaryWrite = tool.name !== 'call'
                && guardTarget && writeTarget
                && (guardTarget === '/' || writeTarget === guardTarget || writeTarget.startsWith(guardTarget + '/'))
                && tool.risk !== 'danger'
                && !isProtectedPath(writeTarget);
            if (ordinaryWrite) {
                const own = typeof tool.permission === 'function' ? await tool.permission(args, ctx) : null;
                if (own?.verdict === 'deny')
                    return own;
                if (own?.verdict !== 'ask')
                    return { verdict: 'allow', approvedPlan: true };
            }
        }
        if (
            autoFixInfo.safe
            && autoFixInfo.allowed
            && ctx.escalationGuard.kind === 'defect'
            && guardTarget
            && autoFixInfo.path === guardTarget
        ) {
            return { verdict: 'allow', autoFix: true };
        }
        return {
            verdict: 'ask',
            noAlways: true,
            risk: 'write',
            reason: 'изолированный контур эскалации: без подтверждения человека разрешён только безопасный autoFix по целевому узлу (' + (guardTarget || '?') + ')',
        };
    }
    // Безопасный контур ночного автономного аудита: только чтение, локальные planSafe, безопасный autoFix и escalate
    if (ctx.auditSafeOnly) {
        if ((ctx.tainted?.length && outboundAction) || tool.untrusted) {
            return {
                verdict: 'deny',
                reason: 'автономный аудит: внешние запросы и действия наружу запрещены в автономном режиме',
            };
        }
        if (tool.name === 'escalate' || (tool.planSafe && !tool.untrusted && !outboundAction))
            return { verdict: 'allow' };
        // Память агента — автономная зона (канон): компакция/уроки в ночном проходе и RSA без подтверждения
        if (tool.name === 'memory' && !outboundAction && !tool.untrusted)
            return { verdict: 'allow' };
        // RSA-самоадаптация: агент вправе автономно править свою память и мандат-чеклист (ai/rsa-checklist.md).
        // Собственный ai/rsa-checklist.md узла исключён из защищённых путей для этого контура (канон §4.3):
        // иначе чеклист корня под /$server недоступен и RSA-цикл корня вырождается. Защита кода (*.js),
        // #system/#security/#secret и ядра сохраняется (инвариант 12); цель — только ближний ai/rsa-checklist.md.
        if (ctx.rsaSelfAdapt && !outboundAction && !tool.untrusted) {
            if (tool.name === 'memory')
                return { verdict: 'allow' };
            const ownNode = normalizeWorkPath(ctx.rsaSelfAdapt.nodePath || '');
            const writeTarget = normalizeWorkPath(String(args?.path || ''));
            const ownChecklist = /(^|\/)ai\/rsa-checklist\.md$/i.test(writeTarget)
                && !/(^|\/)(#system|#security|#secret)(\/|$)/i.test(writeTarget)
                && !/\.(m?js|cjs|ts)$/i.test(writeTarget);
            const inCone = ownNode === '/' || writeTarget === ownNode || writeTarget.startsWith(ownNode + '/');
            if (ownNode && writeTarget && inCone && ownChecklist)
                return { verdict: 'allow', rsaSelfAdapt: true };
        }
        if (autoFixInfo.safe && autoFixInfo.allowed && !ctx.tainted?.length)
            return { verdict: 'allow', autoFix: true };
        return {
            verdict: 'deny',
            reason: 'автономный аудит: без подтверждения разрешены только чтение, безопасный autoFix и escalate — остальные предложения вынеси в отчёт',
        };
    }
    const uid = uidOfCtx(ctx);
    const targetHost = toolHost(tool, args);
    // Тот же сайт, с которым задача уже работала (или разрешённый пользователем), читаем без повторного вопроса
    if (targetHost && isReadLikeOutbound(tool, args)) {
        const seen = visitedDomains(ctx.items);
        if (isSameSite(targetHost, seen) || Boolean(uid && await USER_PERMISSIONS.hasDomain(uid, targetHost)))
            return { verdict: 'allow', autoAllowed: true, scopeKey: USER_PERMISSIONS.domainGrantKey(targetHost), scopeLabel: 'доступ к сайту «' + targetHost.replace(/^www\./, '') + '»' };
    }
    // в контексте внешнее содержимое (taint.js): действия «наружу» — только с подтверждением, даже в auto;
    // но тот же сайт, с которым задача уже работает (или разрешённый пользователем), читаем без повторного вопросa
    if (ctx.tainted?.length && outboundAction) {
        let own = null;
        if (!tool.planSafe && typeof tool.permission === 'function') {
            own = await tool.permission(args, ctx);
            if (own?.verdict === 'deny')
                return own;
        }
        if (targetHost && isReadLikeOutbound(tool, args)) {
            const seen = visitedDomains(ctx.items);
            const sameDomain = isSameSite(targetHost, seen) || Boolean(uid && await USER_PERMISSIONS.hasDomain(uid, targetHost));
            if (sameDomain) {
                return {
                    verdict: 'allow',
                    autoAllowed: true,
                    scopeKey: USER_PERMISSIONS.domainGrantKey(targetHost),
                    scopeLabel: 'доступ к сайту «' + targetHost.replace(/^www\./, '') + '»',
                };
            }
            if (uid) {
                // Новый сайт в заражённом контексте: только разовое подтверждение, без «разрешить всегда»
                // и без сохранения личного разрешения для домена (канон §4.1: действия наружу при tainted — каждый раз).
                return {
                    verdict: 'ask', risk: 'outbound', noAlways: true, outbound: true,
                    ...(own?.hideArgs ? { hideArgs: true } : {}),
                    reason: 'в контексте есть внешнее содержимое (' + ctx.tainted.join(', ') + '), '
                        + 'переход на сайт ' + targetHost + ' — подтвердите разовый доступ'
                        + (own?.reason ? ': ' + own.reason : ''),
                };
            }
        }
        return {
            verdict: 'ask', noAlways: true, risk: 'outbound', outbound: true,
            ...(own?.hideArgs ? { hideArgs: true } : {}),
            reason: 'в контексте есть внешнее содержимое (' + ctx.tainted.join(', ') + '), действие наружу — только с вашего подтверждения'
                + (own?.reason ? ': ' + own.reason : ''),
        };
    }
    if (tool.planSafe) {
        // planSafe-инструмент тоже может иметь собственное ограничение (например, платный облачный пакетный разбор):
        // allow по умолчанию не должен отменять явный ask/deny из permission.
        if (typeof tool.permission === 'function') {
            try {
                const own = await tool.permission(args, ctx);
                if (own?.verdict)
                    return own;
            }
            catch {
                return { verdict: 'ask', reason: 'не удалось проверить ограничения инструмента — требуется подтверждение человека' };
            }
        }
        return { verdict: 'allow' };
    }
    // Декларативный безопасный autoFix (AUTO_FIX в class.js): в режиме auto без tainted проходит без подтверждения
    if (mode === 'auto' && !ctx.tainted?.length && autoFixInfo.safe && autoFixInfo.allowed)
        return { verdict: 'allow', autoFix: true };
    // Внешний вызов (`effect: 'outbound'`): всегда с подтверждением и без «разрешить всегда»
    if (callInfo?.effect === 'outbound') {
        const own = callPermission;
        if (own?.verdict === 'deny')
            return own;
        return {
            verdict: 'ask',
            noAlways: true,
            risk: own?.risk || 'outbound',
            ...(own?.hideArgs ? { hideArgs: true } : {}),
            reason: own?.reason || 'действие наружу: данные уйдут внешнему сервису',
        };
    }
    const target = typeof tool.target === 'function' ? tool.target(args, ctx) : null;
    const targets = (Array.isArray(target) ? target : [target]).filter(Boolean);
    const hit = targets.find(isProtectedPath);
    if (hit && (!callInfo || callInfo.effect === 'write'))
        return { verdict: 'ask', noAlways: true, risk: 'system', reason: 'изменение системы: ' + hit };
    const scope = resolveApprovalScope(tool, args, ctx);
    if (typeof tool.permission === 'function') {
        const custom = tool.name === 'call' ? callPermission : await tool.permission(args, ctx);
        if (custom) {
            if (custom.verdict === 'ask') {
                const withRisk = custom.risk ? custom : { ...custom, risk: tool.risk === 'danger' ? 'danger' : 'write' };
                if (!withRisk.noAlways) {
                    if (scope?.noAlways)
                        return { ...withRisk, noAlways: true };
                    if (allowedMatches(host, tool.name, scope) || await persistentMatches(uid, tool.name, scope, targetHost))
                        return { verdict: 'allow', autoAllowed: true, scopeKey: scope?.key || tool.name, scopeLabel: scope?.label || '' };
                    return { ...withRisk, ...(scope?.key ? { scope } : {}) };
                }
                return withRisk;
            }
            return custom;
        }
    }
    if (tool.risk === 'danger')
        return { verdict: 'ask', noAlways: true, risk: 'danger', reason: 'необратимое или внешнее действие' };
    if (allowedMatches(host, tool.name, scope) || await persistentMatches(uid, tool.name, scope, targetHost))
        return { verdict: 'allow', autoAllowed: true, scopeKey: scope?.key || tool.name, scopeLabel: scope?.label || '' };
    if (mode === 'ask')
        return { verdict: 'ask', risk: 'write', reason: 'режим «Спрашивать»', ...(scope?.noAlways ? { noAlways: true } : { scope }) };
    return { verdict: 'allow' };
}
