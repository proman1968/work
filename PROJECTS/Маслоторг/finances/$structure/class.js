export default{
    icon: 'icons:account-balance',
    label: 'Бухгалтерия',
    "#security": {
        ROLES: [{
            id: "head",
            label: "Главный бухгалтер",
            USERS: [],
            LINKS: [
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS", access: "read" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Договоры", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS", access: "read", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Платежи с расчётного счёта", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Поступления на расчётный счёт", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Зарплата", access: "write", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Установка норматива", access: "write", scope: "all" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Виды нормативов", access: "write" }
            ],
            ROLES: [{
                id: "accountant",
                label: "Бухгалтер",
                USERS: [],
                LINKS: [
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS", access: "read" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Договоры", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER", access: "read", scope: "all" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Платежи с расчётного счёта", access: "write", scope: "place" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Поступления на расчётный счёт", access: "write", scope: "place" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Зарплата", access: "write", scope: "place" }
                ]
            }]
        }]
    }
}
