/**
 * $virtual — виртуальный справочник: представление объектов реестра-источника,
 * состав на дату — ненулевое сальдо счёта-источника по слоту аналитики (docs/architecture-v2.md, Р7).
 * SOURCE: { registry, account, slot? } — slot не нужен, если у счёта одна аналитика по реестру.
 * Своих объектов нет; собственные поля — OVERLAY, значения — записи-расширения (ext_of) с версиями.
 * Состав — db_members, выбор ссылки — db_choices (учётное ядро, sources/data).
 */
export default {
    icon: 'carbon:filter',
    label: 'Виртуальный справочник',
    $public: {
        form: 'virtual',
    },
    METADATA: {
        FIELDS: [{ id: 'name', removed: true }],
    },
}
