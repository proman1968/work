export default {
    label: "Биллинг и Лицензии",
    icon: "carbon:receipt",
    description: "Автономное ведение лицензий, счетов, кошельков, холдов роялти, продлений и выплат",
    autonomyMode: 'hitl',
    '#security': {
        LINKS: [{"id":"/PROJECTS/work_hub/billing","access":"write"}, {"id":"/PROJECTS/work_hub/licensing","access":"write"}],
    },
};
