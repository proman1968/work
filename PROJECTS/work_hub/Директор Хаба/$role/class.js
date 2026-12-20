export default {
    label: "Директор Хаба",
    icon: "carbon:flow",
    description: "Автономный оркестратор WORK HUB: ночной аудит, сводка, распределение задач и эскалация только критических инцидентов владельцу /",
    autonomyMode: 'hitl',
    '#security': {
        LINKS: [{"id":"/PROJECTS/work_hub/landing","access":"delete"}, {"id":"/PROJECTS/work_hub/licensing","access":"delete"}, {"id":"/PROJECTS/work_hub/billing","access":"delete"}, {"id":"/PROJECTS/work_hub/marketplace","access":"delete"}, {"id":"/PROJECTS/work_hub/support","access":"delete"}, {"id":"/PROJECTS/work_hub/nodes_registry","access":"delete"}],
    },
};
