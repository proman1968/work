export default {
    label: 'Клиент',
    icon: 'carbon:user-avatar',
    description: 'Личный кабинет клиента WORK HUB: серверы и лицензии, кошелёк и маркетплейс',
    allowAllUsers: true,
    portalRole: true,
    '#security': {
        LINKS: [
            { id: '/PROJECTS/work_hub/licensing', access: 'read' },
            { id: '/PROJECTS/work_hub/billing', access: 'read' },
            { id: '/PROJECTS/work_hub/marketplace', access: 'read' },
        ],
    },
};
