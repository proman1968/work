/**
 * Язык выражений WORK (XPath/XQuery-подобный, собственный безопасный разбор без eval).
 *
 * Поля адресуются по стабильному id:
 *   @цена, @адрес/@город, @товары / * / @цена, ../@поле
 *   STATIC/@наценка — статическое свойство класса объекта
 *   INFO/@свойство   — результат requisitesInfoMethod в UI-контексте
 *   PARENT/@свойство — родительский узел/класс в UI-контексте
 *   for $r in @товары / * return $r/@цена * $r/@количество
 *   if (@сумма > 0) then @сумма * 0.1 else 0
 *
 * Операторы: + - * div mod, = != < <= > >=, and or not, || (склейка строк).
 * Функции: round abs num min max sum count avg coalesce concat string-length exists empty if(...)
 *          + функции вызывающего (norm, coef, unit_cost, ...).
 *
 * Краткие формы: поле без @ (sum), row.sum, тернарный a ? b : c, if(c, a, b), ==, !=, &&, !, %.
 * Деление — div (символ / в путях — разделитель шагов; между выражениями без @ работает и как деление). 
 * Семантика чисел/пустых значений сохранена: пустое в арифметике — 0, числовая строка — число,
 * деление на ноль и нечисловой результат — ошибка ExprError.
 */

export class ExprError extends Error {
    constructor(message, src, pos) {
        super(`выражение «${src}»${pos != null ? ` (позиция ${pos + 1})` : ''}: ${message}`);
        this.name = 'ExprError';
        this.pos = pos;
    }
}

const MAX_LENGTH = 4000;
const MAX_DEPTH = 64;
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const ROOTS = new Set(['STATIC', 'INFO', 'PARENT']);
const OPERATORS = ['!=', '<=', '>=', '==', '&&', '||', '..', '=', '<', '>', '+', '-', '*', '/', '%', '!', '(', ')', '[', ']', ',', '@', '?', ':', '.'];

/* ---------- лексер ---------- */

function readIdentifier(src, start) {
    const first = /^[$_\p{L}][$_\p{L}\p{N}]*/u.exec(src.slice(start));
    if (!first)
        return null;
    let name = first[0];
    let end = start + name.length;
    // Имена XPath-функций с дефисом (string-length): дефис входит в имя только если дальше идёт «(».
    if (!name.startsWith('$')) {
        let j = end;
        let candidateEnd = end;
        while (src[j] === '-' && /[\p{L}_]/u.test(src[j + 1] || '')) {
            const seg = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(src.slice(j + 1));
            if (!seg)
                break;
            j += 1 + seg[0].length;
            candidateEnd = j;
        }
        if (candidateEnd > end) {
            let k = candidateEnd;
            while (/\s/.test(src[k] || ''))
                k++;
            if (src[k] === '(') {
                name = src.slice(start, candidateEnd);
                end = candidateEnd;
            }
        }
    }
    return { name, end };
}

function tokenize(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
        const ch = src[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        const num = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i));
        if (num) {
            out.push({ t: 'num', v: Number(num[0]), pos: i });
            i += num[0].length;
            continue;
        }
        if (ch === '"' || ch === "'") {
            let j = i + 1, s = '';
            while (j < src.length && src[j] !== ch) {
                if (src[j] === '\\' && j + 1 < src.length) {
                    const e = src[j + 1];
                    s += e === 'n' ? '\n' : e === 't' ? '\t' : e;
                    j += 2;
                    continue;
                }
                s += src[j++];
            }
            if (j >= src.length)
                throw new ExprError('незакрытая строка', src, i);
            out.push({ t: 'str', v: s, pos: i });
            i = j + 1;
            continue;
        }
        const id = readIdentifier(src, i);
        if (id) {
            out.push({ t: 'id', v: id.name, pos: i });
            i = id.end;
            continue;
        }
        const op = OPERATORS.find(o => src.startsWith(o, i));
        if (!op)
            throw new ExprError(`недопустимый символ «${ch}»`, src, i);
        out.push({ t: 'op', v: op, pos: i });
        i += op.length;
    }
    out.push({ t: 'end', pos: src.length });
    return out;
}

/* ---------- парсер (рекурсивный спуск по приоритетам) ---------- */

function parse(src) {
    const tokens = tokenize(src);
    let k = 0, depth = 0;
    const peek = (offset = 0) => tokens[k + offset] || tokens[tokens.length - 1];
    const isOp = (v, offset = 0) => peek(offset).t === 'op' && peek(offset).v === v;
    const isId = (v, offset = 0) => peek(offset).t === 'id' && peek(offset).v === v;
    const isWord = (v, offset = 0) => peek(offset).t === 'id' && peek(offset).v === v;
    const expect = v => {
        if (!isOp(v))
            throw new ExprError(`ожидалось «${v}»`, src, peek().pos);
        k++;
    };
    const expectWord = v => {
        if (!isWord(v))
            throw new ExprError(`ожидалось «${v}»`, src, peek().pos);
        k++;
    };
    const enter = () => {
        if (++depth > MAX_DEPTH)
            throw new ExprError('слишком глубокая вложенность', src, peek().pos);
    };
    const leave = () => { depth--; };

    function parseAll() {
        enter();
        const node = expression();
        leave();
        if (peek().t !== 'end')
            throw new ExprError('лишний текст', src, peek().pos);
        return node;
    }

    /** выражение целиком: for / if / тернарный оператор */
    function expression() {
        if (isWord('for'))
            return parseFor();
        if (isWord('if'))
            return parseIf();
        return ternary();
    }

    function parseFor() {
        enter();
        expectWord('for');
        const v = peek();
        if (v.t !== 'id' || !v.v.startsWith('$'))
            throw new ExprError('ожидалось имя переменной вида $строка после «for»', src, v.pos);
        k++;
        expectWord('in');
        const inExpr = expression();
        expectWord('return');
        const body = expression();
        leave();
        return { t: 'for', varName: v.v, inExpr, body, pos: v.pos };
    }

    function parseIf() {
        enter();
        expectWord('if');
        expect('(');
        const first = expression();
        // новый синтаксис: if (c) then a else b; старый вызов: if(c, a, b)
        if (isOp(',')) {
            const args = [first];
            while (isOp(',')) {
                k++;
                args.push(expression());
            }
            expect(')');
            leave();
            return { t: 'call', name: 'if', args, pos: peek().pos };
        }
        if (isOp(')')) {
            k++;
            if (isWord('then')) {
                k++;
                const a = expression();
                expectWord('else');
                const b = expression();
                leave();
                return { t: 'if', c: first, a, b };
            }
        }
        throw new ExprError('после условия if ожидалось then … else …', src, peek().pos);
    }

    function ternary() {
        enter();
        const c = orExpr();
        let node = c;
        if (isOp('?')) {
            k++;
            const a = expression();
            expect(':');
            const b = expression();
            node = { t: 'if', c, a, b };
        }
        leave();
        return node;
    }

    function orExpr() {
        let a = andExpr();
        while (isWord('or') || isOp('||')) {
            const op = isOp('||') ? 'concat' : 'or';
            k++;
            const b = andExpr();
            a = { t: 'bin', op, a, b };
        }
        return a;
    }

    function andExpr() {
        let a = comparison();
        while (isWord('and') || isOp('&&')) {
            k++;
            const b = comparison();
            a = { t: 'bin', op: 'and', a, b };
        }
        return a;
    }

    function comparison() {
        let a = additive();
        while (peek().t === 'op' && ['=', '==', '!=', '<', '<=', '>', '>='].includes(peek().v)) {
            const raw = tokens[k++].v;
            const op = raw === '==' ? '=' : raw;
            const b = additive();
            a = { t: 'bin', op, a, b };
        }
        return a;
    }

    function additive() {
        let a = multiplicative();
        while (isOp('+') || isOp('-')) {
            const op = tokens[k++].v;
            const b = multiplicative();
            a = { t: 'bin', op, a, b };
        }
        return a;
    }

    function multiplicative() {
        let a = unary();
        for (;;) {
            let op = '';
            if (isOp('*'))
                op = '*';
            else if (isOp('/'))
                op = '/';
            else if (isOp('%'))
                op = '%';
            else if (isWord('div'))
                op = 'div';
            else if (isWord('mod'))
                op = 'mod';
            if (!op)
                return a;
            k++;
            const b = unary();
            const norm = op === '/' || op === 'div' ? 'div' : (op === '%' || op === 'mod' ? 'mod' : '*');
            a = { t: 'bin', op: norm, a, b };
        }
    }

    function unary() {
        if (isOp('!') || isOp('-') || isOp('+') || isWord('not')) {
            const raw = tokens[k++].v;
            const op = raw === '!' || raw === 'not' ? 'not' : raw;
            enter();
            const a = unary();
            leave();
            return { t: 'un', op, a };
        }
        return postfix();
    }

    function isPathStepStart(offset = 0) {
        const t = peek(offset);
        return t.t === 'op' && (t.v === '@' || t.v === '*' || t.v === '..');
    }

    function parseFieldName() {
        const t = peek();
        if (t.t === 'op' && t.v === '[') {
            k++;
            const key = peek();
            if (key.t !== 'str' && key.t !== 'id')
                throw new ExprError('ожидалось имя поля в скобках', src, key.pos);
            k++;
            expect(']');
            return String(key.v);
        }
        if (t.t !== 'id')
            throw new ExprError('ожидалось имя поля после «@»', src, t.pos);
        k++;
        return String(t.v);
    }

    function appendStep(node, step) {
        if (node.t === 'path') {
            node.steps.push(step);
            return node;
        }
        return { t: 'path', base: node, steps: [step] };
    }

    function postfix() {
        let node = primary();
        for (;;) {
            if (isOp('.')) {
                k++;
                const t = peek();
                if (t.t !== 'id' && t.t !== 'str')
                    throw new ExprError('ожидалось имя поля после «.»', src, t.pos);
                k++;
                node = appendStep(node, { k: 'field', name: String(t.v) });
            }
            else if (isOp('[')) {
                k++;
                const key = expression();
                expect(']');
                node = { t: 'idx', obj: node, key };
            }
            else if (isOp('/') && isPathStepStart(1)) {
                k++; // '/'
                if (isOp('..')) {
                    k++;
                    if (node.t === 'path' && node.steps.length === 0 && node.base.t === 'up')
                        node.base.levels++;
                    else
                        node = appendStep(node, { k: 'wild' }); // не используется; защита от странного пути
                }
                else if (isOp('*')) {
                    k++;
                    node = appendStep(node, { k: 'wild' });
                }
                else if (isOp('@')) {
                    k++;
                    node = appendStep(node, { k: 'field', name: parseFieldName() });
                }
            }
            else
                return node;
        }
    }

    function primary() {
        const t = peek();
        if (t.t === 'num' || t.t === 'str') {
            k++;
            return { t: 'val', v: t.v };
        }
        if (isOp('@')) {
            k++;
            return { t: 'path', base: { t: 'ctx' }, steps: [{ k: 'field', name: parseFieldName() }] };
        }
        if (isOp('..')) {
            k++;
            return { t: 'path', base: { t: 'up', levels: 1 }, steps: [] };
        }
        if (isOp('(')) {
            k++;
            const e = expression();
            expect(')');
            return e;
        }
        if (t.t === 'id') {
            if (t.v === 'true' || t.v === 'false' || t.v === 'null') {
                k++;
                return { t: 'val', v: t.v === 'true' ? true : t.v === 'false' ? false : null };
            }
            if (t.v === 'if')
                return parseIf();
            if (t.v === 'for')
                return parseFor();
            if (t.v.startsWith('$')) {
                k++;
                return { t: 'var', name: t.v };
            }
            if (ROOTS.has(t.v)) {
                k++;
                return { t: 'root', name: t.v };
            }
            k++;
            if (isOp('(')) {
                k++;
                const args = [];
                if (!isOp(')')) {
                    args.push(expression());
                    while (isOp(',')) {
                        k++;
                        args.push(expression());
                    }
                }
                expect(')');
                return { t: 'call', name: t.v, args, pos: t.pos };
            }
            // Поле без @ (совместимая краткая запись и старые выражения)
            return { t: 'path', base: { t: 'ctx' }, steps: [{ k: 'field', name: t.v }] };
        }
        throw new ExprError(t.t === 'end' ? 'неожиданный конец' : 'ожидалось значение', src, t.pos);
    }

    return parseAll();
}

/* ---------- значения ---------- */

const isEmpty = v => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

function isNumeric(v) {
    if (typeof v === 'number')
        return true;
    return typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));
}

/** Число из значения: пусто → 0, числовая строка → число, иначе ошибка. */
export function toNumber(v, fail = msg => { throw new Error(msg); }) {
    if (isEmpty(v))
        return 0;
    if (typeof v === 'number')
        return v;
    if (typeof v === 'boolean')
        return v ? 1 : 0;
    if (isNumeric(v))
        return Number(v);
    return fail(`«${typeof v === 'object' ? JSON.stringify(v) : v}» — не число`);
}

/** Коммерческое округление (половина — от нуля) без ошибок двоичной дроби. */
export function round(x, n = 0) {
    const digits = Math.max(0, Math.min(10, Math.trunc(n)));
    const sign = x < 0 ? -1 : 1;
    const r = Number(Math.round(Number(Math.abs(x) + 'e' + digits)) + 'e-' + digits);
    return sign * r || 0;
}

function effectiveBoolean(v) {
    if (Array.isArray(v))
        return v.some(item => effectiveBoolean(item));
    if (v === undefined || v === null || v === false || v === '' || v === 0)
        return false;
    if (typeof v === 'number' && Number.isNaN(v))
        return false;
    return true;
}

function getField(obj, key) {
    if (FORBIDDEN.has(key) || obj === undefined || obj === null)
        return undefined;
    if (Array.isArray(obj)) {
        if (key === 'length')
            return obj.length;
        const out = [];
        for (const item of obj) {
            const v = getField(item, key);
            if (v === undefined)
                continue;
            if (Array.isArray(v))
                out.push(...v);
            else
                out.push(v);
        }
        return out;
    }
    if (typeof obj === 'object' && Object.hasOwn(obj, key))
        return obj[key];
    if (typeof obj === 'string' && key === 'length')
        return obj.length;
    return undefined;
}

function flat(args) {
    return args.flat(Infinity).filter(v => !isEmpty(v));
}

function stringValue(v) {
    if (v === undefined || v === null)
        return '';
    if (Array.isArray(v))
        return v.map(stringValue).join('');
    return String(v);
}

export function predicate(src, pos) {
    return new ExprError(String(src), src, pos);
}

/* ---------- встроенные функции ---------- */

const BUILTINS = {
    round: (x, n) => round(toNumber(x), n === undefined ? 0 : toNumber(n)),
    abs: x => Math.abs(toNumber(x)),
    num: x => toNumber(x),
    min: (...a) => {
        const v = flat(a).map(toNumber);
        return v.length ? Math.min(...v) : 0;
    },
    max: (...a) => {
        const v = flat(a).map(toNumber);
        return v.length ? Math.max(...v) : 0;
    },
    sum: (...a) => flat(a).reduce((s, v) => s + toNumber(v), 0),
    count: (...a) => flat(a).length,
    avg: (...a) => {
        const v = flat(a).map(toNumber);
        return v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
    },
    coalesce: (...a) => a.flat(Infinity).find(v => !isEmpty(v)),
    concat: (...a) => a.flat(Infinity).map(stringValue).join(''),
    'string-length': x => stringValue(x).length,
    exists: x => !isEmpty(x) && !(Array.isArray(x) && x.length === 0),
    empty: x => isEmpty(x) || (Array.isArray(x) && x.length === 0),
};

/* ---------- вычисление ---------- */

function createEnv(scope, fns, options = {}) {
    const root = scope && typeof scope === 'object' ? scope : {};
    const stack = Array.isArray(options.stack) && options.stack.length ? options.stack : [root];
    const roots = {
        STATIC: options.static ?? (scope && typeof scope === 'object' ? scope.STATIC : undefined),
        INFO: options.info ?? (scope && typeof scope === 'object' ? scope.INFO : undefined),
        PARENT: options.parent ?? (scope && typeof scope === 'object' ? scope.PARENT : undefined),
    };
    return { stack, roots, vars: Object.create(null), fns: fns || {} };
}

function applySteps(value, steps, env, src) {
    let val = value;
    for (const step of steps) {
        if (step.k === 'field') {
            val = getField(val, step.name);
        }
        else if (step.k === 'wild') {
            if (Array.isArray(val))
                val = val.flat(1);
            else if (val && typeof val === 'object' && !Array.isArray(val))
                val = Object.values(val);
            else
                val = undefined;
        }
        else if (step.k === 'parent') {
            val = env.stack[Math.max(0, env.stack.length - 1 - 1)];
        }
        if (val === undefined)
            return undefined;
    }
    return val;
}

function evaluate(node, env, src) {
    const fail = msg => { throw new ExprError(msg, src); };
    const num = v => toNumber(v, fail);
    const ev = n => evaluate(n, env, src);
    switch (node.t) {
        case 'val':
            return node.v;
        case 'ctx':
            return env.stack[env.stack.length - 1];
        case 'up': {
            const idx = env.stack.length - 1 - node.levels;
            return idx >= 0 ? env.stack[idx] : undefined;
        }
        case 'root':
            return env.roots[node.name];
        case 'var':
            return Object.hasOwn(env.vars, node.name) ? env.vars[node.name] : undefined;
        case 'path': {
            let base;
            if (node.base.t === 'ctx')
                base = env.stack[env.stack.length - 1];
            else if (node.base.t === 'up') {
                const idx = env.stack.length - 1 - node.base.levels;
                base = idx >= 0 ? env.stack[idx] : undefined;
            }
            else if (node.base.t === 'root')
                base = env.roots[node.base.name];
            else if (node.base.t === 'var')
                base = Object.hasOwn(env.vars, node.base.name) ? env.vars[node.base.name] : undefined;
            else
                base = ev(node.base);
            return applySteps(base, node.steps, env, src);
        }
        case 'idx': {
            const obj = ev(node.obj);
            const key = ev(node.key);
            if (FORBIDDEN.has(String(key)))
                return undefined;
            if (Array.isArray(obj) && typeof key === 'number')
                return obj[key];
            return getField(obj, String(key));
        }
        case 'un': {
            const a = ev(node.a);
            if (node.op === 'not')
                return !effectiveBoolean(a);
            return node.op === '-' ? -num(a) : num(a);
        }
        case 'if':
            return effectiveBoolean(ev(node.c)) ? ev(node.a) : ev(node.b);
        case 'for': {
            const list = ev(node.inExpr);
            const items = Array.isArray(list) ? list : (list === undefined || list === null ? [] : [list]);
            const out = [];
            const hadVar = Object.hasOwn(env.vars, node.varName);
            const prevVar = env.vars[node.varName];
            for (const item of items) {
                env.stack.push(item);
                env.vars[node.varName] = item;
                const val = ev(node.body);
                env.stack.pop();
                if (Array.isArray(val))
                    out.push(...val.flat(1));
                else if (val !== undefined)
                    out.push(val);
            }
            if (hadVar)
                env.vars[node.varName] = prevVar;
            else
                delete env.vars[node.varName];
            if (!out.length)
                return [];
            return out.length === 1 ? out[0] : out;
        }
        case 'bin': {
            if (node.op === 'and') {
                const a = ev(node.a);
                return effectiveBoolean(a) ? effectiveBoolean(ev(node.b)) : false;
            }
            if (node.op === 'or') {
                const a = ev(node.a);
                return effectiveBoolean(a) ? true : effectiveBoolean(ev(node.b));
            }
            if (node.op === 'concat')
                return stringValue(ev(node.a)) + stringValue(ev(node.b));
            const a = ev(node.a), b = ev(node.b);
            switch (node.op) {
                case '+':
                    if ((typeof a === 'string' && !isNumeric(a)) || (typeof b === 'string' && !isNumeric(b)))
                        return String(a ?? '') + String(b ?? '');
                    return num(a) + num(b);
                case '-': return num(a) - num(b);
                case '*': return num(a) * num(b);
                case 'div':
                case 'mod': {
                    const d = num(b);
                    if (d === 0)
                        fail('деление на ноль');
                    return node.op === 'div' ? num(a) / d : num(a) % d;
                }
                case '=': return equal(a, b);
                case '!=': return !equal(a, b);
                default: return compare(node.op, a, b, fail);
            }
        }
        case 'call': {
            if (node.name === 'if') {
                if (node.args.length !== 3)
                    fail('if(условие, да, нет) — три аргумента');
                return effectiveBoolean(ev(node.args[0])) ? ev(node.args[1]) : ev(node.args[2]);
            }
            const args = node.args.map(ev);
            if (Object.hasOwn(BUILTINS, node.name))
                return BUILTINS[node.name](...args);
            if (env.fns && Object.hasOwn(env.fns, node.name) && typeof env.fns[node.name] === 'function')
                return env.fns[node.name](...args);
            return fail(`неизвестная функция ${node.name}()`);
        }
        default:
            return fail('внутренняя ошибка разбора');
    }
}

function equal(a, b) {
    if (isEmpty(a) && isEmpty(b))
        return true;
    if (isNumeric(a) && isNumeric(b))
        return Number(a) === Number(b);
    return a === b;
}

function compare(op, a, b, fail) {
    let x = a, y = b;
    if ((isNumeric(a) || isEmpty(a)) && (isNumeric(b) || isEmpty(b))) {
        x = toNumber(a);
        y = toNumber(b);
    }
    else if (typeof a !== 'string' || typeof b !== 'string')
        fail(`нельзя сравнить «${a}» и «${b}»`);
    switch (op) {
        case '<': return x < y;
        case '<=': return x <= y;
        case '>': return x > y;
        default: return x >= y;
    }
}

/* ---------- анализ ---------- */

function rootFieldsOf(node, out = new Set()) {
    if (!node || typeof node !== 'object')
        return out;
    if (node.t === 'path' && node.base?.t === 'ctx' && node.steps?.[0]?.k === 'field')
        out.add(node.steps[0].name);
    for (const key of ['obj', 'key', 'a', 'b', 'c', 'inExpr', 'body']) {
        if (node[key])
            rootFieldsOf(node[key], out);
    }
    for (const arg of node.args || [])
        rootFieldsOf(arg, out);
    return out;
}

function collect(node, meta, rowDepth = 0) {
    switch (node.t) {
        case 'path': {
            const base = node.base;
            const first = node.steps?.[0];
            if (first?.k === 'field') {
                if (base?.t === 'root' && base.name === 'STATIC')
                    meta.staticIds.add(first.name);
                else if (base?.t === 'ctx') {
                    if (rowDepth > 0) {
                        meta.rowIds.add(first.name);
                        meta.currentFor?.rowIds.add(first.name);
                    }
                    else
                        meta.ids.add(first.name);
                }
                else if (base?.t === 'var') {
                    meta.rowIds.add(first.name);
                    meta.currentFor?.rowIds.add(first.name);
                }
            }
            return;
        }
        case 'idx':
            collect(node.obj, meta, rowDepth);
            return collect(node.key, meta, rowDepth);
        case 'un':
            return collect(node.a, meta, rowDepth);
        case 'bin':
            collect(node.a, meta, rowDepth);
            return collect(node.b, meta, rowDepth);
        case 'if':
            collect(node.c, meta, rowDepth);
            collect(node.a, meta, rowDepth);
            return collect(node.b, meta, rowDepth);
        case 'for': {
            const scope = { sources: [...rootFieldsOf(node.inExpr)], rowIds: new Set() };
            collect(node.inExpr, meta, rowDepth);
            const prev = meta.currentFor;
            meta.currentFor = scope;
            collect(node.body, meta, rowDepth + 1);
            meta.currentFor = prev;
            meta.forScopes.push(scope);
            return;
        }
        case 'call':
            meta.calls.add(node.name);
            for (const a of node.args)
                collect(a, meta, rowDepth);
            return;
        case 'var':
        case 'root':
        case 'ctx':
        case 'up':
            return;
    }
}

function fieldsOfDescriptor(field) {
    if (!field || typeof field !== 'object')
        return [];
    if (Array.isArray(field.fields))
        return field.fields;
    if (Array.isArray(field.FIELDS))
        return field.FIELDS;
    if (Array.isArray(field.columns))
        return field.columns;
    return [];
}

function listOfMetadata(meta, kind) {
    const raw = meta?.[kind] ?? meta?.[kind.toLowerCase()];
    if (Array.isArray(raw))
        return raw;
    if (Array.isArray(raw?.fields))
        return raw.fields;
    if (Array.isArray(raw?.FIELDS))
        return raw.FIELDS;
    return [];
}

function collectFieldIds(list, out) {
    for (const f of list || []) {
        if (!f?.id)
            continue;
        out.add(String(f.id));
        collectFieldIds(fieldsOfDescriptor(f), out);
    }
    return out;
}

/**
 * Проверить выражения полей метаданных (METADATA.FIELDS / METADATA.STATIC):
 * синтаксис, известные функции и ссылки на поля/статические свойства.
 * @returns {Array<{ field: string, key: string, message: string }>}
 */
export function validateMetadataExpressions(metadata, { allowedNames = null, staticNames = null, skipNames = false } = {}) {
    const errors = [];
    const fieldIds = new Set(allowedNames || []);
    const staticIds = new Set(staticNames || []);
    collectFieldIds(listOfMetadata(metadata, 'FIELDS'), fieldIds);
    collectFieldIds(listOfMetadata(metadata, 'STATIC'), staticIds);
    collectFieldIds(listOfMetadata(metadata, 'STATIC'), fieldIds);
    const descriptorById = new Map();
    const indexDescriptors = (list) => {
        for (const f of list || []) {
            if (!f?.id)
                continue;
            const id = String(f.id);
            descriptorById.set(id, f);
            indexDescriptors(fieldsOfDescriptor(f));
        }
    };
    indexDescriptors(listOfMetadata(metadata, 'FIELDS'));
    indexDescriptors(listOfMetadata(metadata, 'STATIC'));
    const builtin = new Set(BUILTIN_FUNCTIONS);
    const walk = (list, where, prefix = '') => {
        for (const f of list || []) {
            if (!f?.id)
                continue;
            for (const key of ['expression', 'when', 'calc']) {
                const src = f[key];
                if (typeof src !== 'string' || !src.trim())
                    continue;
                let c;
                try {
                    c = compile(src);
                }
                catch (e) {
                    errors.push({ field: `${where}:${prefix}${f.id}`, key, message: e?.message || String(e) });
                    continue;
                }
                if (!skipNames) {
                    for (const name of c.names || []) {
                        if (!fieldIds.has(name))
                            errors.push({ field: `${where}:${prefix}${f.id}`, key, message: `неизвестное поле «${name}»` });
                    }
                    for (const name of c.rowNames || []) {
                        if (!fieldIds.has(name))
                            errors.push({ field: `${where}:${prefix}${f.id}`, key, message: `неизвестное поле строки «${name}»` });
                    }
                    for (const scope of c.forScopes || []) {
                        const sourceNames = (scope.sources || []).filter(n => descriptorById.has(n));
                        if (!sourceNames.length)
                            continue;
                        const allowed = new Set();
                        for (const source of sourceNames) {
                            const srcDesc = descriptorById.get(source);
                            collectFieldIds(fieldsOfDescriptor(srcDesc), allowed);
                        }
                        for (const name of scope.rowIds || []) {
                            if (allowed.size && !allowed.has(name))
                                errors.push({ field: `${where}:${prefix}${f.id}`, key, message: `неизвестное поле строки «${name}» для «${sourceNames.join(', ')}»` });
                        }
                    }
                    for (const name of c.staticNames || []) {
                        if (!staticIds.has(name))
                            errors.push({ field: `${where}:${prefix}${f.id}`, key, message: `неизвестное статическое свойство «${name}»` });
                    }
                }
                for (const fn of c.calls || []) {
                    if (!builtin.has(fn))
                        errors.push({ field: `${where}:${prefix}${f.id}`, key, message: `неизвестная функция ${fn}()` });
                }
            }
            walk(fieldsOfDescriptor(f), where, `${prefix}${f.id}.`);
        }
    };
    walk(listOfMetadata(metadata, 'FIELDS'), 'FIELDS');
    walk(listOfMetadata(metadata, 'STATIC'), 'STATIC');
    return errors;
}

/* ---------- API ---------- */

const cache = new Map();
const CACHE_MAX = 2000;

/**
 * Разобрать выражение (с кэшем).
 * @param {string|number} source Выражение; число — константа
 * @returns {{ source: string, names: Set<string>, calls: Set<string>, run: (scope?: object, fns?: object, options?: object) => any }}
 *   names — имена полей верхнего уровня (для проверки схемы), calls — имена вызываемых функций
 */
export function compile(source) {
    const src = String(source ?? '').trim();
    const hit = cache.get(src);
    if (hit)
        return hit;
    if (!src)
        throw new ExprError('пустое выражение', src);
    if (src.length > MAX_LENGTH)
        throw new ExprError(`длиннее ${MAX_LENGTH} символов`, src.slice(0, 40) + '…');
    const ast = parse(src);
    const meta = {
        ids: new Set(), rowIds: new Set(), staticIds: new Set(), calls: new Set(),
        currentFor: null, forScopes: [],
    };
    collect(ast, meta);
    const names = meta.ids;
    const calls = meta.calls;
    const compiled = {
        source: src,
        names,
        rowNames: meta.rowIds,
        staticNames: meta.staticIds,
        forScopes: meta.forScopes.map(s => ({ sources: s.sources, rowIds: [...s.rowIds] })),
        calls,
        run(scope = {}, fns = {}, options = {}) {
            const env = createEnv(scope, fns, options);
            const v = evaluate(ast, env, src);
            if (typeof v === 'number' && !Number.isFinite(v))
                throw new ExprError('результат — не конечное число', src);
            return v;
        },
    };
    if (cache.size >= CACHE_MAX)
        cache.clear();
    cache.set(src, compiled);
    return compiled;
}

/** Вычислить выражение: run(scope, fns) без явной компиляции. */
export function evaluateExpr(source, scope = {}, fns = {}, options = {}) {
    return compile(source).run(scope, fns, options);
}

/** Имена встроенных функций (для проверки правил и подсказок в редакторе). */
export const BUILTIN_FUNCTIONS = Object.freeze([...Object.keys(BUILTINS), 'if']);
