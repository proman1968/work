export default {
    workspaceGroup: { key: 'data', label: 'Данные', color: '#059669', order: 30 },
    icon: 'carbon:task-complete',
    label: 'Операция',
    createLabel: 'операцию',
    createKind: 'data',
    createInheritable: true,
    abstract: false,
    allowTypes: '$operation',
    $public: {
        form: 'objects',
    },
}
