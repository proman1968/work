export default {
    hubEntity: 'servers',
    label: 'Серверы',
    icon: 'carbon:bare-metal-server',
    description: 'Привязанные экземпляры серверов WORK, отпечатки HWID и записи каталога сети',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'serverId', label: 'ID сервера', type: 'String', required: true },
            { id: 'label', label: 'Название', type: 'String' },
            { id: 'accountId', label: 'ID владельца', type: 'String' },
            { id: 'publicOrigin', label: 'URL сервера', type: 'String' },
            { id: 'nodeFingerprint', label: 'Отпечаток node-key', type: 'String' },
            { id: 'hwid', label: 'HWID', type: 'String' },
            { id: 'status', label: 'Статус', type: 'String', default: 'active' },
            { id: 'lastSeenAt', label: 'Последняя связь', type: 'String' },
        ],
    },
};
