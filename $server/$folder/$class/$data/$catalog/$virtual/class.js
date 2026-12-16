export default {
    workspaceGroup: { key: 'data', label: 'Данные', color: '#059669', order: 30 },
    icon: 'carbon:filter',
    iconFill: '#6d28d9',
    label: 'Виртуальный справочник',
    createLabel: 'виртуальный справочник',
    createKind: 'data',
    createInheritable: true,
    abstract: false,
    isVirtual: true,
    allowTypes: '$virtual',
    $public: {
        form: 'virtual',
        isVirtual: true,
    },
}
