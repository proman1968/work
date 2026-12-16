export default {
    workspaceGroup: { key: 'data', label: 'Данные', color: '#059669', order: 30 },
    icon: 'carbon:data-base',
    label: 'Счёт',
    createLabel: 'счёт',
    createKind: 'data',
    createInheritable: true,
    abstract: false,
    allowTypes: '$account',
    $public: {
        form: 'postings',
    },
}
