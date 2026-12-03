export default {
    abstract: false,
    isProject: true,
    icon: 'carbon:rocket',
    label: 'Проект',
    allowRoles: false,
    db: true,
    mainTreeChildren: '$department $project',
    allowTypes: '$department $project $domain $module $catalog $struct $operation $register',
    METADATA: {
        STATIC: [
            { id: 'inn', label: 'ИНН', type: 'string' },
            { id: 'kpp', label: 'КПП', type: 'string' },
            { id: 'ogrn', label: 'ОГРН', type: 'string' },
            { id: 'address', label: 'Юр. адрес', type: 'string' },
            { id: 'phone', label: 'Телефон', type: 'string' },
            { id: 'email', label: 'E-mail', type: 'string' },
            { id: 'bank', label: 'Банк', type: 'string' },
            { id: 'bik', label: 'БИК', type: 'string' },
            { id: 'account', label: 'Р/с', type: 'string' },
            { id: 'corr', label: 'К/с', type: 'string' },
        ],
    },
};
