export default {
    icon: 'carbon:filter',
    iconFill: '#6d28d9',
    typeLabel: 'Виртуальный справочник',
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
