export default {
    workspaceGroup: { key: 'data', label: 'Данные', color: '#059669', order: 30 },
    icon: 'carbon:catalog',
    label: 'Справочник',
    createLabel: 'справочник',
    createKind: 'data',
    createInheritable: true,
    abstract: false,
    allowTypes: '$catalog $virtual',
    $public: {
        form: 'objects',
    },
}
