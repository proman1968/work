export default {
    SOURCE: { registry: '/PLUGINS/Register/CATALOGS/Субъекты/Физ. лица', account: '/PLUGINS/Register/REGISTER/Кадры', slot: 'person' },
    OVERLAY: [
        { id: 'position', label: 'Должность', type: 'link', target: '/PLUGINS/Register/CATALOGS/Должности' },
        { id: 'salary', label: 'Оклад', type: 'money' },
        { id: 'personnel_number', label: 'Табельный номер', type: 'string' },
        { id: 'hire_date', label: 'Дата приёма', type: 'date' },
    ],
}
