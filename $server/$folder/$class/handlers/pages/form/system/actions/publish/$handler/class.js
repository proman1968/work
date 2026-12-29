/**
 * Стандартное действие босса любого собственного класса «Публиковать»:
 * Маркетплейс WORK (новая версия +1, подпись ключом узла, упаковка, веса) или выгрузка
 * проектного плагина в библиотеку сервера `/PLUGINS`.
 *
 * Без кастомного диалога: предпросмотр (`publish_preview`) → карточка подтверждения → публикация (`publish`).
 * Публиковать можно только собственный класс (создан на этом сервере, подпись происхождения ключом узла);
 * купленные и подписанные чужим ключом скрыты.
 */
const PUBLISH_MODULE_METHODS = {};

async function loadPublicationApi() {
    if (!PUBLISH_MODULE_METHODS.promise) {
        PUBLISH_MODULE_METHODS.promise = (async () => {
            const rootDir = globalThis.WORK?.real_dir || process.cwd();
            const pathMod = await import('node:path');
            const { pathToFileURL } = await import('node:url');
            return import(pathToFileURL(pathMod.join(rootDir, 'sources/modules/marketplace/index.js')).href);
        })().catch(err => {
            PUBLISH_MODULE_METHODS.promise = null;
            throw err;
        });
    }
    return PUBLISH_MODULE_METHODS.promise;
}

export default {
    icon: 'carbon:cloud-upload',
    label: 'Публиковать',
    description: 'Опубликовать собственный класс: Маркетплейс WORK (новая версия, подпись, упаковка, веса) или в библиотеку сервера',
    category: 'Маркетплейс',
    roles: ['BOSS'],
    order: 60,
    async allowUse($context, params) {
        if (!$context)
            return false;
        if (typeof process === 'undefined' || !process.versions?.node)
            return true;
        try {
            const mp = await loadPublicationApi();
            let typeChain = [];
            try { typeChain = (await $context.type_chain) || []; } catch { typeChain = []; }
            const info = mp.describePublishable($context.DATA || {}, {
                type: $context.type,
                typeChain,
                realDir: $context.real_dir || '',
                workPath: $context.path || '',
                rootDir: globalThis.WORK?.real_dir || process.cwd(),
            });
            if (!info.ok)
                return false;
        }
        catch {
            return false;
        }
        if (params?.session && typeof $context.is_real_boss === 'function')
            return await $context.is_real_boss(params).catch(() => false);
        return true;
    },
    async execute() {
        const target = await (this.$context || this.$item?.$context || this.$item);
        if (!target)
            return;
        const name = target.DATA?.label || target.label || target.id || '';
        let preview = null;
        try {
            preview = await target.fetch('publish_preview', {}, {});
        }
        catch (err) {
            const msg = String(err?.message || err);
            if (typeof ODA !== 'undefined' && typeof ODA.toast === 'function')
                ODA.toast(`Публикация невозможна: ${msg}`, { kind: 'error' });
            return;
        }
        const lines = [`Опубликовать «${name}»?`];
        const isLibrary = String(preview?.target || '') === 'library';
        lines.push(isLibrary ? `Цель: библиотека сервера${preview?.targetPath ? ' ' + preview.targetPath : ''}` : 'Цель: Маркетплейс WORK');
        lines.push(`Версия: v${preview?.version ?? ''}`);
        if (!isLibrary) {
            const price = Number(preview?.price || 0);
            const weights = Array.isArray(preview?.weights) ? preview.weights : [];
            const weightMb = weights.reduce((s, w) => s + Number(w.size || 0), 0) / 1048576;
            lines.push(`Цена: ${price > 0 ? price + ' ₽' : 'бесплатно'}`);
            lines.push(`Архив: ${preview?.archiveFilename || ''} · файлов: ${preview?.files ?? 0} · ${Math.max(1, Math.round(Number(preview?.sizeBytes || 0) / 1024))} КБ`);
            if (weights.length)
                lines.push(`Веса: файлов: ${weights.length} · ${weightMb.toFixed(1)} МБ`);
        }
        else {
            lines.push(`Файлов: ${preview?.files ?? 0} · ${Math.max(1, Math.round(Number(preview?.sizeBytes || 0) / 1024))} КБ`);
        }
        let confirmed = false;
        try {
            confirmed = await WORK.showConfirm(lines.join('\n'), {
                TITLE: { label: 'Публикация', icon: 'carbon:cloud-upload' },
                OK: { label: 'Опубликовать', icon: 'carbon:cloud-upload' },
                CANCEL: { label: 'Отмена', icon: 'icons:close' },
            });
        }
        catch {
            return;
        }
        if (!confirmed)
            return;
        try {
            const res = await target.fetch('publish', {}, {});
            const version = res?.version ?? res?.module?.version ?? preview?.version ?? '';
            const status = String(res?.module?.status || res?.status || '');
            let text;
            if (isLibrary) {
                text = `Опубликовано в библиотеку: ${res?.targetPath || preview?.targetPath || ''} (v${version})`;
            }
            else {
                const state = status === 'active' ? 'опубликована' : (status === 'rejected' ? 'отклонена модерацией' : 'отправлена на модерацию');
                text = `Версия v${version} ${state}`;
            }
            if (typeof ODA !== 'undefined' && typeof ODA.toast === 'function')
                ODA.toast(text, { kind: 'success' });
            target.reset?.();
        }
        catch (err) {
            const msg = String(err?.message || err);
            if (typeof ODA !== 'undefined' && typeof ODA.toast === 'function')
                ODA.toast(`Публикация не выполнена: ${msg}`, { kind: 'error' });
        }
    },
};
