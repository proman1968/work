export default {
    hubEntity: 'licenses',
    label: 'Лицензии',
    icon: 'carbon:certificate',
    description: 'Выпущенные постоянные и временные лицензии WORK (подпись Ed25519)',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'licenseId', label: 'ID лицензии', type: 'String', required: true },
            { id: 'accountId', label: 'ID владельца', type: 'String' },
            { id: 'sku', label: 'SKU / Тариф', type: 'String' },
            { id: 'kind', label: 'Тип (base / addon)', type: 'String' },
            { id: 'seats', label: 'Мест', type: 'Number' },
            { id: 'perpetual', label: 'Постоянная', type: 'Boolean' },
            { id: 'status', label: 'Статус', type: 'String' },
            { id: 'expiresAt', label: 'Действует до', type: 'String' },
        ],
    },
};
