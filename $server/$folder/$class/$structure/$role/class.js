export default {
    workspaceGroup: { key: 'roles', label: 'Роли', color: '#0891b2', order: 20 },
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
    async computeTreeSubtitle(p = {}) {
        const path = await import('node:path');
        const { pathToFileURL } = await import('node:url');
        const { roleTreeSubtitle } = await import(pathToFileURL(path.join(process.cwd(), 'sources/server/class/tree-subtitle.js')).href);
        return roleTreeSubtitle(this, p);
    },
};
