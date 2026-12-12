export default {
    abstract: false,
    isRole: true,
    color: 'blue',
    label: 'Роль',
    createLabel: 'роль',
    createKind: 'role',
    createInheritable: true,
    icon: 'odant:structure',
    iconSize: 'medium',
    treeOrder: 20,
    allowTypes: '$role',
    mainTreeChildren: ['$role'],
};
