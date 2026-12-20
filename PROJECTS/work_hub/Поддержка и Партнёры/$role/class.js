export default {
    label: "Поддержка и Партнёры",
    icon: "carbon:headset",
    description: "Автономная служба поддержки, обработка тикетов, боты MAX/Telegram/VK и верификация партнёров в NODES",
    autonomyMode: 'hitl',
    '#security': {
        LINKS: [{"id":"/PROJECTS/work_hub/licensing","access":"write"}, {"id":"/PROJECTS/work_hub/support","access":"write"}],
    },
};
