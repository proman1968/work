export default{
    label: 'Логистика',
    icon: 'lineawesome:shuttle-van-solid',
    "#security": {
        ROLES: [{
            id: "head",
            label: "Руководитель логистики",
            USERS: [],
            LINKS: [
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Транспорт", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Клиенты", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Склады", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Доставка", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Реализация", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/44", access: "read", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/41", access: "read", scope: "all" }
            ],
            ROLES: [{
                id: "dispatcher",
                label: "Диспетчер",
                USERS: [],
                LINKS: [
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Транспорт", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Клиенты", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Склады", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Доставка", access: "write", scope: "place" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Реализация", access: "read", scope: "all" }
                ]
            }]
        }]
    }
}
