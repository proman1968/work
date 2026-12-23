export default {
    icon: 'lineawesome:journal-whills-solid',
    typeLabel: 'Журнал проводок',
    createLabel: 'журнал проводок',
    createKind: 'data',
    createInheritable: true,
    abstract: false,
    allowTypes: '$account $register',
    $public: {
        form: 'sheet',
    },
}
