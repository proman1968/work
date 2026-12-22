export default {
    SOURCE: { registry: '/PLUGINS/Accounting/CATALOGS/Субъекты/Физ. лица', account: '/PLUGINS/Accounting/REGISTER/Кадры', slot: 'person' },
    OVERLAY: [
        { id: 'position', label: 'Должность', type: 'link', target: '/PLUGINS/Accounting/CATALOGS/Должности' },
        { id: 'salary', label: 'Оклад', type: 'money' },
        { id: 'personnel_number', label: 'Табельный номер', type: 'string' },
        { id: 'hire_date', label: 'Дата приёма', type: 'date' },
    ],
}
