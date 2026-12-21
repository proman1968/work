export default {
    label: 'Админка',
    description: 'Рабочие места операторов WORK HUB: биллинг, лицензии, поддержка, маркетплейс, реестр серверов',
    icon: 'carbon:settings',
    order: 30,
    layout: 'sidebar',
    allowSave: false,
    allowUse($context) {
        return $context?.DATA?.portalRole !== true;
    },
};
