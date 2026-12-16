/**
 * Вычисление expression/when полей редактора формы на общем движке sources/data/expr.js.
 * Чистый модуль (без ODA/DOM) — используется oda-editor-form и тестами.
 */
import { compile } from '../../../../sources/data/expr.js';

export function compileFieldExpression(expr) {
    const src = String(expr ?? '').trim();
    if (!src)
        return null;
    try {
        return compile(src);
    }
    catch {
        return null;
    }
}

export function evaluateFieldExpression(expr, { data = null, computed = null, context = null, fieldIds = [] } = {}) {
    const compiled = compileFieldExpression(expr);
    if (!compiled)
        return undefined;
    try {
        const scope = Object.create(null);
        if (data && typeof data === 'object') {
            for (const k of Object.keys(data))
                scope[k] = data[k];
        }
        if (computed && typeof computed === 'object') {
            for (const k of Object.keys(computed))
                scope[k] = computed[k];
        }
        const staticValues = context?.$static
            ?? context?.$item?.staticValues
            ?? context?.$item?.DATA?.staticValues
            ?? null;
        return compiled.run(scope, {}, {
            info: context?.$info ?? null,
            parent: context?.$parent ?? null,
            static: staticValues,
            stack: [scope],
        });
    }
    catch {
        return undefined;
    }
}
