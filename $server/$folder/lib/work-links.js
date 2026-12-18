/**
 * Единые WORK-ссылки (канон: docs/architecture.md).
 * Реализация — в `sources/client/work-links.js` (общая для клиентских классов и UI-компонентов),
 * здесь — точка подключения для дерева `$server/$folder/lib/`.
 *
 * В браузере модуль может прийти по слоевому адресу (`/<узел>/~/lib/work-links.js`),
 * поэтому реализация подключается корневым абсолютным URL `/sources/…` — это тот же
 * экземпляр модуля, что у `sources/client/file.js` (общие кэши label/якорей).
 * В Node-тестах относительный путь не зависит от виртуальных слоёв.
 */
let impl;
try {
    impl = await import('/sources/client/work-links.js');
}
catch {
    impl = await import('../../../sources/client/work-links.js');
}

export const {
    isWorkPath,
    splitPathAndView,
    workHref,
    parseWorkHref,
    pathOfWorkHref,
    parseWorkLinkHref,
    cleanWorkFilePath,
    workPathExt,
    workPathLabel,
    linkifyWork,
    cachedWorkLabel,
    resolveWorkLabel,
    isTechnicalWorkLabel,
    enhanceWorkLinks,
    mdBaseDir,
    normalizeWorkPath,
    isWorkPathLike,
    toWorkFormHref,
    fixWorkMdLinks,
    fixMdHistoryLinks,
    clearWorkLinkCaches,
} = impl;
