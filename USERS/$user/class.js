export default {
    label: 'Пользователи',
    icon: 'carbon:group',
    iconSize: 'small',
    rootSection: true,
    showTreeCount: true,
    allowTypes: '$user $plugin $data',
    usersContainer: true,
    createBossOnly: true,
    mainTreeChildren: ['$user'],
};
