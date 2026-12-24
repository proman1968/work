export default {
    hubEntity: 'tickets',
    label: 'Обращения',
    icon: 'carbon:headset',
    description: 'Единый реестр обращений в службу поддержки (кабинет, мессенджеры и федерация work-node/2)',
    objects: true,
    byOwner: true,
    METADATA: {
        FIELDS: [
            { id: 'ticketId', label: 'Номер обращения', type: 'String', required: true },
            { id: 'accountId', label: 'ID клиента', type: 'String' },
            { id: 'channel', label: 'Канал (work / web / telegram / max / vk)', type: 'String' },
            { id: 'subject', label: 'Тема', type: 'String' },
            { id: 'slaTier', label: 'Уровень SLA', type: 'String' },
            { id: 'status', label: 'Статус', type: 'String' },
            { id: 'engineerName', label: 'Инженер', type: 'String' },
            { id: 'createdAt', label: 'Создано', type: 'String' },
        ],
    },
};
