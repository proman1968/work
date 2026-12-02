export default {    label: 'Нормативы',
    icon: 'carbon:calculator',
    NORMS: true,
    METADATA: {
        FIELDS: [
            {
                id: 'kind',
                label: 'Вид норматива',
                type: 'link',
                target: '/MODULES/Учёт и процессы/Register/CATALOGS/Виды нормативов',
                analytic: true,
                required: true,
            },
            { id: 'object', label: 'Объект', type: 'link', target: '/MODULES/Учёт и процессы/Register/CATALOGS', analytic: true },
        ],
    },
}
