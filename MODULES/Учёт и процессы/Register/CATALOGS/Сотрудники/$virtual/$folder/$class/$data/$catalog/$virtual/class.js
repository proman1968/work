export default {
    SOURCE: { registry: '/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты/Физ. лица', account: '/MODULES/Учёт и процессы/Register/REGISTER/Кадры', slot: 'person' },
    OVERLAY: [
        { id: 'position', label: 'Должность', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS/Должности' },
        { id: 'salary', label: 'Оклад', type: 'money' },
        { id: 'personnel_number', label: 'Табельный номер', type: 'string' },
        { id: 'hire_date', label: 'Дата приёма', type: 'date' },
    ],
}
