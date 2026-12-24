export default {
    label: 'Админка',
    description: 'Рабочие места операторов сервера поддержки: биллинг, лицензии, поддержка, маркетплейс, реестр серверов, шлюз туннелей',
    icon: 'carbon:settings',
    order: 30,
    layout: 'sidebar',
    allowSave: false,
    async allowUse($context, params = {}) {
        if ($context?.DATA?.isServer !== true)
            return false;
        return Boolean(await globalThis.WORK?._isWorkBoss?.(params).catch(() => false));
    },
};
