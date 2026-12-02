export default {
    icon: 'carbon:shopping-bag',
    label: 'Закупки',
    "#security": {
        ROLES: [{
            id: "head",
            label: "Руководитель закупок",
            USERS: [],
            LINKS: [
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Поставщики", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Партии", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Договоры", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Склады", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Поступление товара", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Платежи с расчётного счёта/Поставщику", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Поступления на расчётный счёт/Возврат от поставщика", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Коммуникации", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/60", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/19", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/41", access: "read", scope: "all" }
            ],
            ROLES: [{
                id: "buyer",
                label: "Менеджер по закупкам",
                USERS: [],
                LINKS: [
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Поставщики", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Номенклатура", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Партии", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Договоры", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Склады", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Коммуникации", access: "write", scope: "own" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Поступление товара", access: "read", scope: "all" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/60", access: "read", scope: "all" }
                ]
            }]
        }]
    }
}
