export default{
    disabled: false,
    allowCheck: false,
    METADATA: {
        STATIC: [
            { id: 'label', label: 'Название', type: 'string', required: true },
            { id: 'disabled', label: 'Отключён', type: 'boolean' },
        ],
    },
    /**
     * Мета ролей: внешний вид. Поведение единственной встроенной роли
     * (BOSS) — в коде (sources/server/access/policy.js), данными
     * меняется только отображение. Должности объявляются в `#security.ROLES`.
     */
    ROLES: {
        BOSS: { label: 'Руководитель', icon: 'fontawesome:s-user-tie', color: 'indigo' },
    }
}
