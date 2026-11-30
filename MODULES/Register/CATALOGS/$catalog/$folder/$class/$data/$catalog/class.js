export default {
    icon: 'carbon:catalog',
    label: 'Справочник',
    $public: {
        form: 'objects',
    },
    METADATA: {
        FIELDS: [{
            id: 'name',
            label: 'Наименование',
            required: true,
        }],
    },
}
