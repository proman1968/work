export default {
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
