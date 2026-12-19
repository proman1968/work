export default {
    label: 'Клиент',
    icon: 'carbon:user-multiple',
    description: 'Роль клиента WORK HUB: личный кабинет, кошелёк, маркетплейс, поддержка и сеть NODES (только свои данные)',
    '#security': {
        USER: 'USERS',
        LINKS: [
            { id: '/PROJECTS/work_hub/licensing', access: 'read' },
            { id: '/PROJECTS/work_hub/billing', access: 'read' },
            { id: '/PROJECTS/work_hub/marketplace', access: 'read' },
            { id: '/PROJECTS/work_hub/support', access: 'read' },
            { id: '/PROJECTS/work_hub/nodes_registry', access: 'read' },
        ],
    },
};
