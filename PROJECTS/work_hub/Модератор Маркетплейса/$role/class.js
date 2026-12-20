export default {
    label: "Модератор Маркетплейса",
    icon: "carbon:document-verified",
    description: "Автоматическая модерация товаров: подпись, сканер секретов и инъекций, AST-анализ, песочница и ИИ-ревью кода",
    autonomyMode: 'hitl',
    '#security': {
        LINKS: [{"id":"/PROJECTS/work_hub/marketplace","access":"write"}, {"id":"/PROJECTS/work_hub/licensing","access":"write"}],
    },
};
