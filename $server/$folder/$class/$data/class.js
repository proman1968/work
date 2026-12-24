export default {
    workspaceGroup: { key: 'data', label: 'Данные', color: '#059669', icon: 'carbon:data-table', order: 20 },
    typeLabel: 'Данные',
    createLabel: 'класс данных',
    createKind: 'data',
    createInheritable: true,
    allowTypes: '$data',
    allowCheck: true,
    icon: 'carbon:data-table',
    treeOrder: 40,
    abstract: false,
    objects: true,
    byOwner: false,
    METADATA: {
        STATIC: [
            { id: 'byOwner', label: 'Только свои объекты (по владельцу)', type: 'Boolean' },
        ],
    },
}
