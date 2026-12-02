export default{
    label: 'Кадры',
    icon: 'icons:assignment-ind',
    "#security": {
        ROLES: [{
            id: "head",
            label: "Руководитель кадров",
            USERS: [],
            LINKS: [
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты/Физ. лица", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники/В отпуске", access: "write" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/Кадры", access: "read", scope: "unit" },
                { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Кадры", access: "write", scope: "unit" }
            ],
            ROLES: [{
                id: "officer",
                label: "Инспектор по кадрам",
                USERS: [],
                LINKS: [
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Субъекты/Физ. лица", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/CATALOGS/Сотрудники/В отпуске", access: "write" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/REGISTER/Кадры", access: "read", scope: "unit" },
                    { id: "/PROJECTS/Маслоторг/MODULES/Учёт и процессы/Register/OPERATIONS/Кадры", access: "write", scope: "place" }
                ]
            }]
        }]
    }
}
