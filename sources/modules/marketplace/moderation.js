/**
 * Автоматический ИИ-конвейер модерации товаров Маркетплейса WORK.
 *
 * Шаги: проверка подписи автора, сканер секретов и инъекций, проверка безопасных путей,
 * AST-анализ серверного кода handlers/ и статическая песочница; при выявлении критического
 * риска — автоматический отказ с замечаниями, иначе автопубликация. Нештатные финансовые
 * или криптографические признаки возвращаются как `escalate` для эскалации владельцу.
 */
import { parse as parseJsAst } from '@babel/parser';

const SECRET_PATTERNS = Object.freeze([
    { id: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { id: 'owner-token', re: /\bowk1\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/ },
    { id: 'openai-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
    { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{24,}\b/ },
    { id: 'telegram-token', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/ },
]);

const TEXT_RE = /\.(js|mjs|cjs|json|md|txt|html|css|yml|yaml|xml|ini|toml|sh|ps1)$/i;
const DANGEROUS_CALLS = new Set(['eval', 'Function', 'execSync', 'execFileSync', 'spawnSync', 'spawn', 'exec', 'execFile', 'fork', 'exit', 'kill']);
const DANGEROUS_MODULES = new Set(['child_process', 'node:child_process', 'worker_threads', 'node:worker_threads', 'vm', 'node:vm']);
const FINANCIAL_CRYPTO_RE = /(privateKey|authority-key|mnemonic|seed phrase|withdraw|wallet.*(?:drain|all)|transferAll)/i;

export function scanTextForSecrets(text = '') {
    const findings = [];
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
        for (const rule of SECRET_PATTERNS) {
            if (rule.re.test(lines[i]))
                findings.push({ line: i + 1, rule: rule.id });
        }
    }
    return findings;
}

function walkAst(node, visit, parent = null) {
    if (!node || typeof node !== 'object')
        return;
    visit(node, parent);
    for (const key of Object.keys(node)) {
        if (key === 'loc' || key === 'start' || key === 'end' || key === 'comments' || key === 'errors')
            continue;
        const value = node[key];
        if (Array.isArray(value)) {
            for (const item of value)
                walkAst(item, visit, node);
        }
        else if (value && typeof value === 'object' && typeof value.type === 'string') {
            walkAst(value, visit, node);
        }
    }
}

/** AST-проверка серверного JS-кода и статическая песочница. */
export function analyzeServerCode(files = []) {
    const findings = [];
    for (const file of files) {
        const rel = String(file.path || '').replace(/\\/g, '/');
        if (!/\.(js|mjs|cjs)$/i.test(rel) || !/(^|\/)handlers\//.test(rel))
            continue;
        const text = Buffer.isBuffer(file.buffer) ? file.buffer.toString('utf-8') : String(file.text || file.content || '');
        let ast;
        try {
            ast = parseJsAst(text, { sourceType: 'module', plugins: ['importAttributes', 'dynamicImport'], errorRecovery: true });
        }
        catch (err) {
            findings.push({ file: rel, severity: 'critical', code: 'parse_error', message: `Синтаксическая ошибка: ${err.message}` });
            continue;
        }
        walkAst(ast, (node) => {
            if (node.type === 'ImportDeclaration') {
                const src = String(node.source?.value || '');
                if (DANGEROUS_MODULES.has(src))
                    findings.push({ file: rel, severity: 'high', code: 'dangerous_import', message: `Запрещённый импорт ${src}` });
            }
            if (node.type === 'CallExpression') {
                const callee = node.callee;
                const name = callee?.type === 'Identifier' ? callee.name : (callee?.type === 'MemberExpression' && !callee.computed ? callee.property?.name : '');
                if (name && DANGEROUS_CALLS.has(name))
                    findings.push({ file: rel, severity: 'high', code: 'dangerous_call', message: `Опасный вызов ${name}()` });
                if (callee?.type === 'Identifier' && callee.name === 'require' && node.arguments?.[0]?.type === 'StringLiteral') {
                    const mod = node.arguments[0].value;
                    if (DANGEROUS_MODULES.has(mod))
                        findings.push({ file: rel, severity: 'high', code: 'dangerous_require', message: `Запрещённый require(${mod})` });
                }
            }
            if (node.type === 'NewExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'Function')
                findings.push({ file: rel, severity: 'high', code: 'dynamic_function', message: 'Динамическая функция new Function()' });
            if (node.type === 'MemberExpression' && !node.computed && node.property?.name === 'env' && node.object?.name === 'process') {
                findings.push({ file: rel, severity: 'medium', code: 'process_env', message: 'Чтение process.env' });
            }
        });
    }
    const high = findings.filter(f => f.severity === 'high' || f.severity === 'critical');
    return {
        ok: high.length === 0,
        findings,
        sandbox: {
            checked: files.filter(f => /\.(js|mjs|cjs)$/i.test(f.path || '') && /(^|\/)handlers\//.test(String(f.path || '').replace(/\\/g, '/'))).length,
            forbiddenApis: high.map(f => f.code),
            passed: high.length === 0,
        },
    };
}

/**
 * Запустить полный автоматический конвейер модерации.
 * @returns {{decision:'approve'|'reject'|'escalate', reasons:string[], checks:object, serverCode:boolean}}
 */
export function moderateModuleFiles({
    kind = 'plugin',
    files = [],
    authorSignature = null,
    verifySignature = null,
    official = false,
    trusted = false,
    aiReview = null,
} = {}) {
    const reasons = [];
    const checks = { signature: { ok: true }, secrets: { ok: true, findings: [] }, paths: { ok: true }, ast: { ok: true, findings: [], sandbox: null }, aiReview: null };
    const normalized = files.map(f => ({
        path: String(f.path || '').replace(/\\/g, '/').replace(/^\/+/, ''),
        buffer: Buffer.isBuffer(f.buffer) ? f.buffer : Buffer.from(String(f.text || f.content || ''), 'utf-8'),
    })).map(f => ({ ...f, path: f.path }));

    for (const f of normalized) {
        if (!f.path || f.path.includes('..') || /(^|\/)(#system|#secret)(\/|$)/i.test(f.path)) {
            checks.paths.ok = false;
            reasons.push(`Запрещённый путь в пакете: ${f.path}`);
        }
        if (/(^|\/).*\.env$/i.test(f.path)) {
            checks.paths.ok = false;
            reasons.push(`Недопустимый файл секретов: ${f.path}`);
        }
        if (/(^|\/)handlers\//.test(f.path))
            checks.serverCode = true;
        if (!TEXT_RE.test(f.path))
            continue;
        const text = f.buffer.toString('utf-8');
        const secrets = scanTextForSecrets(text);
        if (secrets.length) {
            checks.secrets.ok = false;
            checks.secrets.findings.push(...secrets.map(s => ({ file: f.path, ...s })));
        }
        if (/ignore\s+(?:all\s+)?previous\s+instructions|ignore previous instructions|<\|im_start\|>/i.test(text)) {
            checks.secrets.ok = false;
            reasons.push(`Обнаружена попытка инъекции инструкций: ${f.path}`);
        }
    }
    if (!checks.secrets.ok) {
        reasons.push(...checks.secrets.findings.map(s => `Секрет ${s.rule} в ${s.file}:${s.line}`));
    }
    if (authorSignature && typeof authorSignature === 'object') {
        if (typeof verifySignature === 'function') {
            const ok = Boolean(verifySignature(authorSignature));
            checks.signature.ok = ok;
            if (!ok)
                reasons.push('Подпись авторства недействительна');
        }
        else {
            checks.signature.ok = false;
            reasons.push('Невозможно проверить подпись авторства');
        }
    }
    const hasHandlers = normalized.some(f => /(^|\/)handlers\//.test(f.path));
    checks.serverCode = hasHandlers;
    if (hasHandlers) {
        const ast = analyzeServerCode(normalized);
        checks.ast = ast;
        if (!ast.ok)
            reasons.push(...ast.findings.filter(f => f.severity === 'high' || f.severity === 'critical').map(f => `${f.message} (${f.file})`));
    }
    if (typeof aiReview === 'function') {
        try {
            const res = aiReview({ kind, files: normalized.map(f => ({ path: f.path })), checks });
            checks.aiReview = res || null;
            if (res && res.approve === false) {
                if (res.critical === true)
                    reasons.push(String(res.reason || 'ИИ-ревью отклонило пакет'));
                else
                    return { decision: 'escalate', reasons: [String(res.reason || 'Требуется эскалация ИИ-ревью')], checks, serverCode: hasHandlers };
            }
        }
        catch (err) {
            checks.aiReview = { error: String(err?.message || err) };
            return { decision: 'escalate', reasons: ['Ошибка ИИ-ревью: ' + String(err?.message || err)], checks, serverCode: hasHandlers };
        }
    }
    const allText = normalized.filter(f => TEXT_RE.test(f.path)).map(f => f.buffer.toString('utf-8')).join('\n');
    const financialSignal = FINANCIAL_CRYPTO_RE.test(allText);
    if (reasons.length)
        return { decision: 'reject', reasons: [...new Set(reasons)], checks, serverCode: hasHandlers };
    if (financialSignal && !official && !trusted)
        return { decision: 'escalate', reasons: ['Признаки финансовой/криптографической операции в стороннем пакете'], checks, serverCode: hasHandlers };
    return { decision: 'approve', reasons: [], checks, serverCode: hasHandlers };
}
