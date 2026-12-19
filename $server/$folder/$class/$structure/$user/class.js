export default{
    workspaceStackLabel: 'Пользователи',
    workspaceStackIcon: 'carbon:group',
    abstract: false,
    isUser: true,
    label: 'Пользователь',
    createLabel: 'пользователя',
    createKind: 'user',
    createInheritable: false,
    iconSize: 'large',
    isSystem: true,
    allowCheck: true,
    allowTypes: '',
    mainTreeChildren: [],
    computeTreeSubtitle() {
        return '';
    },
    METADATA: {
        STATIC: [
            {
                id: 'mcpRemoteAccess',
                label: 'Внешний доступ MCP (только HTTPS)',
                type: 'Boolean',
                description: 'Разрешить внешний HTTPS-доступ к /mcp для токенов с областью этого личного кабинета',
            },
            { id: 'surname', label: 'Фамилия', type: 'String' },
            { id: 'name', label: 'Имя', type: 'String' },
            { id: 'patronymic', label: 'Отчество', type: 'String' },
            { id: 'email', label: 'Email', type: 'Email', placeholder: 'user@example.com' },
            { id: 'phone', label: 'Телефон', type: 'Tel', placeholder: '+79991234567' },
        ],
    },
}