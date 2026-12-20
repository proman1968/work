export default {
    label: 'Клиент',
    icon: 'carbon:user-avatar',
    description: 'Личный кабинет клиента WORK HUB: лицензии, серверы, кошелёк, поддержка и маркетплейс',
    allowAllUsers: true,
    portalRole: true,
    '#security': {
        LINKS: [{ id: '/PROJECTS/work_hub/cabinet', access: 'read' }],
    },
};
