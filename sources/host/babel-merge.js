import parser from '@babel/parser';
import traverse from '@babel/traverse';
import generate from '@babel/generator';
import * as t from '@babel/types';

/**
 * @babel/parser прикрепляет один и тот же объект комментария одновременно к trailingComments
 * предыдущего узла и к leadingComments следующего. При раздельном t.cloneNode() это порождает
 * независимые копии, и на каждом слое наследования комментарии удваиваются (2^N).
 * Оставляем каждый комментарий ровно на одном узле:
 * - на той же строке, что конец узла → trailingComments (inline-комментарий);
 * - на новой строке (в т. ч. JSDoc /** ... *\/) → leadingComments следующего узла.
 */
function dedupeAstComments(ast) {
    if (!ast?.program)
        return;
    const leadingOwners = new Map();
    const trailingOwners = new Map();
    const visit = (node) => {
        if (!node || typeof node !== 'object')
            return;
        if (Array.isArray(node)) {
            for (const item of node) visit(item);
            return;
        }
        if (Array.isArray(node.leadingComments)) {
            for (const c of node.leadingComments) {
                if (c && !leadingOwners.has(c))
                    leadingOwners.set(c, node);
            }
        }
        if (Array.isArray(node.trailingComments)) {
            for (const c of node.trailingComments) {
                if (c && !trailingOwners.has(c))
                    trailingOwners.set(c, node);
            }
        }
        for (const key of Object.keys(node)) {
            if (key === 'loc' || key === 'start' || key === 'end' || key === 'tokens' || key === 'comments'
                || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments')
                continue;
            const val = node[key];
            if (val && typeof val === 'object')
                visit(val);
        }
    };
    visit(ast.program);

    const keep = new Map();
    for (const [c, leadNode] of leadingOwners.entries()) {
        const trailNode = trailingOwners.get(c);
        if (trailNode && c.loc?.start?.line != null && trailNode.loc?.end?.line === c.loc.start.line)
            keep.set(c, { node: trailNode, slot: 'trailing' });
        else
            keep.set(c, { node: leadNode, slot: 'leading' });
    }
    for (const [c, trailNode] of trailingOwners.entries()) {
        if (!keep.has(c))
            keep.set(c, { node: trailNode, slot: 'trailing' });
    }

    const prune = (node) => {
        if (!node || typeof node !== 'object')
            return;
        if (Array.isArray(node)) {
            for (const item of node) prune(item);
            return;
        }
        if (Array.isArray(node.leadingComments)) {
            node.leadingComments = node.leadingComments.filter(c => {
                const k = keep.get(c);
                return !k || (k.node === node && k.slot === 'leading');
            });
            if (!node.leadingComments.length)
                delete node.leadingComments;
        }
        if (Array.isArray(node.trailingComments)) {
            node.trailingComments = node.trailingComments.filter(c => {
                const k = keep.get(c);
                return !k || (k.node === node && k.slot === 'trailing');
            });
            if (!node.trailingComments.length)
                delete node.trailingComments;
        }
        for (const key of Object.keys(node)) {
            if (key === 'loc' || key === 'start' || key === 'end' || key === 'tokens' || key === 'comments'
                || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments')
                continue;
            const val = node[key];
            if (val && typeof val === 'object')
                prune(val);
        }
    };
    prune(ast.program);
}

export const MERGE =
{
    /** Разобрать `class.js` в AST и убрать дублированные комментарии (без мутации кода). */
    parseScriptAst(code) {
        const ast = parser.parse(code, { sourceType: 'module' });
        dedupeAstComments(ast);
        return ast;
    },

    /**
     * Иммутабельно слить два AST слоёв: входные AST не изменяются и могут
     * кэшироваться и переиспользоваться разными ветками наследования.
     */
    mergeAsts(ast1, ast2) {
        let exportDefault1 = null;
        let exportDefault2 = null;
        const imports1 = [];
        const imports2 = [];
        const body1 = [];
        const body2 = [];

        for (const node of ast1.program.body) {
            if (t.isExportDefaultDeclaration(node))
                exportDefault1 = node;
            else if (t.isImportDeclaration(node))
                imports1.push(node);
            else
                body1.push(node);
        }
        for (const node of ast2.program.body) {
            if (t.isExportDefaultDeclaration(node))
                exportDefault2 = node;
            else if (t.isImportDeclaration(node))
                imports2.push(node);
            else
                body2.push(node);
        }

        // Собираем имена верхнего уровня, объявленные в более сильном слое (ast2),
        // чтобы не получить SyntaxError от дублей при наследовании class.js с компонентами.
        const collectDeclaredNames = (nodes, imps) => {
            const names = new Set();
            for (const imp of imps) {
                for (const spec of imp.specifiers || []) {
                    if (spec.local?.name)
                        names.add(spec.local.name);
                }
            }
            for (const node of nodes) {
                if ((t.isFunctionDeclaration(node) || t.isClassDeclaration(node)) && node.id?.name)
                    names.add(node.id.name);
                else if (t.isVariableDeclaration(node)) {
                    for (const decl of node.declarations) {
                        if (t.isIdentifier(decl.id))
                            names.add(decl.id.name);
                        else if (t.isObjectPattern(decl.id) || t.isArrayPattern(decl.id)) {
                            const collectPat = (pat) => {
                                if (!pat) return;
                                if (t.isIdentifier(pat)) names.add(pat.name);
                                else if (t.isAssignmentPattern(pat)) collectPat(pat.left);
                                else if (t.isRestElement(pat)) collectPat(pat.argument);
                                else if (t.isObjectPattern(pat)) pat.properties.forEach(p => collectPat(t.isRestElement(p) ? p.argument : p.value));
                                else if (t.isArrayPattern(pat)) pat.elements.forEach(collectPat);
                            };
                            collectPat(decl.id);
                        }
                    }
                }
            }
            return names;
        };

        const strongerNames = collectDeclaredNames(body2, imports2);
        const strongerSideEffectImports = new Set(
            imports2.filter(n => !n.specifiers?.length).map(n => n.source?.value)
        );

        const mergedImports = [];
        for (const imp of imports1) {
            if (!imp.specifiers?.length) {
                if (!strongerSideEffectImports.has(imp.source?.value))
                    mergedImports.push(t.cloneNode(imp, true));
                continue;
            }
            const keptSpecs = imp.specifiers.filter(s => !strongerNames.has(s.local?.name));
            if (keptSpecs.length) {
                const cloned = t.cloneNode(imp, true);
                cloned.specifiers = keptSpecs.map(s => t.cloneNode(s, true));
                mergedImports.push(cloned);
            }
        }
        for (const imp of imports2)
            mergedImports.push(t.cloneNode(imp, true));

        const filteredBody1 = [];
        for (const node of body1) {
            if ((t.isFunctionDeclaration(node) || t.isClassDeclaration(node)) && node.id?.name && strongerNames.has(node.id.name))
                continue;
            if (t.isVariableDeclaration(node)) {
                const keptDecls = node.declarations.filter(d => !(t.isIdentifier(d.id) && strongerNames.has(d.id.name)));
                if (!keptDecls.length)
                    continue;
                if (keptDecls.length !== node.declarations.length) {
                    const cloned = t.cloneNode(node, true);
                    cloned.declarations = keptDecls.map(d => t.cloneNode(d, true));
                    filteredBody1.push(cloned);
                    continue;
                }
            }
            filteredBody1.push(t.cloneNode(node, true));
        }

        const mergedNodes = [
            ...mergedImports,
            ...filteredBody1,
            ...body2.map(n => t.cloneNode(n, true)),
        ];

        // Добавляем объединённый export default
        let mergedExportDefault = null;

        if (exportDefault1 && exportDefault2) {
            mergedExportDefault = MERGE.mergeExportDefaults(exportDefault1, exportDefault2);
        } else if (exportDefault1 || exportDefault2) {
            // Одиночный экспорт клонируем: AST слоя может лежать в кэше.
            mergedExportDefault = t.cloneNode(exportDefault1 || exportDefault2, true);
        }

        // export default — всегда в конец: объектный литерал вычисляется на месте,
        // и ссылки-шортхенды на const слоёв (TDZ) должны идти после их объявлений
        if (mergedExportDefault)
            mergedNodes.push(mergedExportDefault);

        return t.file(t.program(mergedNodes));
    },

    /** Сгенерировать JS-код из уже собранного AST. */
    generateAst(ast) {
        return generate.default(ast).code;
    },

    mergeScripts(code1, code2) {
        try {
            const ast1 = MERGE.parseScriptAst(code1);
            const ast2 = MERGE.parseScriptAst(code2);
            const newAST = MERGE.mergeAsts(ast1, ast2);
            return MERGE.generateAst(newAST);
        }
        catch(e) {
            console.error('Merge error:', e);
            return (code2 || code1);
        }
    },
    deepMergeArrays(props1, props2){
        const mergedArray = t.cloneNode(props1, true);
        const getElemId = (node) => {
            if (!node) return null;
            if (t.isObjectExpression(node)) {
                const idProp = node.properties?.find(p =>
                    t.isObjectProperty(p) && !p.computed
                    && ((t.isIdentifier(p.key) && p.key.name === 'id') || (t.isStringLiteral(p.key) && p.key.value === 'id'))
                );
                if (idProp && (t.isStringLiteral(idProp.value) || t.isNumericLiteral(idProp.value)))
                    return { kind: 'object', id: idProp.value.value };
                return null;
            }
            if (t.isStringLiteral(node) || t.isNumericLiteral(node) || t.isBooleanLiteral(node))
                return { kind: 'primitive', id: node.value };
            return null;
        };

        props2.value.elements.forEach(prop => {
            const key = getElemId(prop);
            if (key) {
                const existIdx = mergedArray.value.elements.findIndex(node => {
                    const k = getElemId(node);
                    return k && k.kind === key.kind && k.id === key.id;
                });
                if (existIdx === -1) {
                    mergedArray.value.elements.push(t.cloneNode(prop, true));
                }
                else if (key.kind === 'object' && t.isObjectExpression(prop)) {
                    const exist = mergedArray.value.elements[existIdx];
                    const mergedInnerProps = MERGE.deepMergeObjectExpressions(exist.properties, prop.properties);
                    mergedArray.value.elements.splice(existIdx, 1, t.objectExpression(mergedInnerProps));
                }
            } else {
                // Для объектов без id и сложных выражений — добавляем без схлопывания
                mergedArray.value.elements.push(t.cloneNode(prop, true));
            }
        });
        return mergedArray;
    },
    deepMergeObjectExpressions(props1, props2) {
        const mergedMap = new Map();

        // Нормализованное имя ключа (единое для foo:, 'foo':, get foo(), foo(){})
        const getKeyName = (prop) => {
            if (!prop?.key || prop.computed) return null;
            if (t.isIdentifier(prop.key))
                return prop.key.name;
            if (t.isStringLiteral(prop.key))
                return prop.key.value;
            if (t.isNumericLiteral(prop.key))
                return prop.key.value.toString();
            if (t.isTemplateLiteral(prop.key) && !prop.key.expressions?.length)
                return prop.key.quasis.map(q => q.value.cooked).join('');
            return null;
        };

        // Ключ слота: для get/set храним отдельные слоты name:get и name:set,
        // чтобы в одном объекте могли жить оба аксессора; обычное свойство/метод — name.
        const getSlotKey = (prop) => {
            const name = getKeyName(prop);
            if (name === null) return null;
            if (t.isObjectMethod(prop) && (prop.kind === 'get' || prop.kind === 'set'))
                return `${name}:${prop.kind}`;
            return name;
        };

        const cloneNode = (node) => t.cloneNode(node, true);

        const setProp = (prop, isSecondLayer) => {
            const name = getKeyName(prop);
            const slot = getSlotKey(prop);
            if (!slot) {
                mergedMap.set(Symbol('spread_' + mergedMap.size), cloneNode(prop));
                return;
            }
            if (!isSecondLayer) {
                mergedMap.set(slot, cloneNode(prop));
                return;
            }
            // Если второй слой задаёт обычное свойство/метод, оно перекрывает get/set предка;
            // если задаёт get или set — перекрывает обычное свойство/метод предка, сохраняя парный аксессор.
            if (t.isObjectMethod(prop) && (prop.kind === 'get' || prop.kind === 'set')) {
                mergedMap.delete(name);
                mergedMap.set(slot, cloneNode(prop));
                return;
            }
            mergedMap.delete(`${name}:get`);
            mergedMap.delete(`${name}:set`);

            const existing = mergedMap.get(slot);
            if (!existing) {
                mergedMap.set(slot, cloneNode(prop));
                return;
            }
            if (t.isObjectProperty(existing) && t.isObjectProperty(prop)) {
                if (t.isObjectExpression(existing.value) && t.isObjectExpression(prop.value)) {
                    const mergedInnerProps = MERGE.deepMergeObjectExpressions(
                        existing.value.properties,
                        prop.value.properties
                    );
                    mergedMap.set(slot, t.objectProperty(
                        cloneNode(prop.key),
                        t.objectExpression(mergedInnerProps)
                    ));
                    return;
                }
                if (t.isArrayExpression(existing.value) && t.isArrayExpression(prop.value)) {
                    mergedMap.set(slot, MERGE.deepMergeArrays(existing, prop));
                    return;
                }
            }
            mergedMap.set(slot, cloneNode(prop));
        };

        props1.forEach(prop => setProp(prop, false));
        props2.forEach(prop => setProp(prop, true));

        return Array.from(mergedMap.values());
    },

    mergeExportDefaults(exp1, exp2) {
        const declaration1 = exp1.declaration;
        const declaration2 = exp2.declaration;

        // Случай 1: Оба являются объектами
        if (t.isObjectExpression(declaration1) && t.isObjectExpression(declaration2)) {
            const mergedProps = MERGE.deepMergeObjectExpressions(
                declaration1.properties,
                declaration2.properties
            );
            return t.exportDefaultDeclaration(t.objectExpression(mergedProps));
        }

        // Случай 2: Оба являются функциями
        if (t.isFunction(declaration1) && t.isFunction(declaration2)) {
            // Создаём обёртку, которая вызывает обе функции
            const wrapperFunction = t.functionDeclaration(
                t.identifier('mergedDefault'),
                [],
                t.blockStatement([
                    t.expressionStatement(t.callExpression(t.cloneNode(declaration1, true), [])),
                    t.expressionStatement(t.callExpression(t.cloneNode(declaration2, true), [])),
                    t.returnStatement(t.nullLiteral())
                ])
            );
            return t.exportDefaultDeclaration(wrapperFunction);
        }

        // Случай 3: Оба являются классами — объединяем в объект
        if (t.isClassDeclaration(declaration1) && t.isClassDeclaration(declaration2)) {
            const classObject = t.objectExpression([
                t.objectProperty(
                    t.identifier('Class1'),
                    t.functionExpression(null, [], t.blockStatement([]))
                ),
                t.objectProperty(
                    t.identifier('Class2'),
                    t.functionExpression(null, [], t.blockStatement([]))
                )
            ]);
            return t.exportDefaultDeclaration(classObject);
        }

        // Случай 4: Разные типы — создаём объект с обеими частями
        return t.exportDefaultDeclaration(
            t.objectExpression([
                t.objectProperty(
                    t.identifier('part1'),
                    t.cloneNode(declaration1, true)
                ),
                t.objectProperty(
                    t.identifier('part2'),
                    t.cloneNode(declaration2, true)
                )
            ])
        );
    },


    mergeNamedExports(ast1, ast2) {
        const allExports = new Map();
        const exportNodes = [];

        // Функция для сбора всех экспортов с сохранением позиции
        function collectExports(ast, sourceIndex) {
            ast.program.body.forEach((node, index) => {
                if (t.isExportNamedDeclaration(node)) {
                    // Сохраняем ноду экспорта целиком
                    exportNodes.push({
                        node,
                        originalIndex: index,
                        sourceIndex
                    });

                    // Также собираем спецификаторы для проверки дубликатов
                    if (node.specifiers) {
                        node.specifiers.forEach(spec => {
                            if (t.isExportSpecifier(spec)) {
                                const key = spec.exported.name;
                                if (!allExports.has(key)) {
                                    allExports.set(key, { spec, sourceIndex });
                                }
                            }
                        });
                    }
                }
            });
        }

        collectExports(ast1, 0);
        collectExports(ast2, 1);

        return { allExports, exportNodes };
    },
    // Дополнительная функция для объединения других типов экспортов
    mergeOtherExports(ast1, ast2) {
        const namedExports1 = new Map();
        const namedExports2 = new Map();

        // Собираем именованные экспорты из первого файла
        traverse.default(ast1, {
            ExportNamedDeclaration(path) {
                if (path.node.specifiers) {
                    path.node.specifiers.forEach(spec => {
                        if (t.isExportSpecifier(spec)) {
                            namedExports1.set(spec.exported.name, spec);
                        }
                    });
                }
            }
        });

        // Собираем именованные экспорты из второго файла
        traverse.default(ast2, {
            ExportNamedDeclaration(path) {
                if (path.node.specifiers) {
                    path.node.specifiers.forEach(spec => {
                        if (t.isExportSpecifier(spec)) {
                            namedExports2.set(spec.exported.name, spec);
                        }
                    });
                }
            }
        });

        // Объединяем именованные экспорты
        const mergedNamedExports = new Map([...namedExports1, ...namedExports2]);

        // Создаём объединённый экспорт
        if (mergedNamedExports.size > 0) {
            const specifiers = Array.from(mergedNamedExports.values());
            return t.exportNamedDeclaration(null, specifiers);
        }

        return null;
    }
};
