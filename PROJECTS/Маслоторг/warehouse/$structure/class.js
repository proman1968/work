export default {
    icon: 'icons:store',
    label: 'Склад',
    "#security": {
        ROLES: [{
            id: "head",
            label: "Заведующий складом",
            USERS: [],
            LINKS: [
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Склады", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Партии", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Поставщики", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Транспорт", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/41", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Поступление товара", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Перемещение", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Фасовка", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Естественная убыль", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Инвентаризация", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Реализация", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/20", access: "read", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/94", access: "read", scope: "unit" }
            ],
            ROLES: [{
                id: "keeper",
                label: "Кладовщик",
                USERS: [],
                LINKS: [
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Склады", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Партии", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Поставщики", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Транспорт", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/41", access: "read", scope: "all" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Поступление товара", access: "write", scope: "place" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Перемещение", access: "write", scope: "place" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Фасовка", access: "write", scope: "place" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Реализация", access: "read", scope: "all" }
                ]
            }]
        }]
    }
}
