export default {
    icon: 'carbon:data-base',
    typeLabel: 'Счёт',
    createLabel: 'счёт',
    createKind: 'data',
    createInheritable: true,
    abstract: false,
    allowTypes: '$account',
    $public: {
        form: 'postings',
    },
}
