export default {
    label: 'Свойства',
    icon: 'editor:mode-edit',
    order: 10,
    async allowUse($context) {
        try {
            const md = await $context?.METADATA;
            const raw = md?.STATIC?.length ? md.STATIC : md?.FIELDS;
            const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.fields) ? raw.fields : []);
            return list.length > 0;
        }
        catch {
            return false;
        }
    },
};
