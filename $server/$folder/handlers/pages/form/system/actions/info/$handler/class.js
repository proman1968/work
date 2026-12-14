export default {
    icon: 'bootstrap:info-square',
    label: 'Техническая информация (?info)',
    description: 'Открыть служебные метаданные узла в новой вкладке браузера',
    order: 90,
    /** Служебная страница ?info — только владелец узла. */
    roles: ['BOSS'],
    execute() {
        window.open(this.$context.short + '?info');
    },
}