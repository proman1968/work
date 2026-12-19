export default {
    workspaceStackLabel: 'Серверы',
    abstract: false,
    isServer: true,
    isSystem: true,
    iconSize: 'large',
    icon: './odant.png',
    mainTreeChildren: null,
    createBossOnly: true,
    allowTypes: '',
    METADATA: {
        STATIC: [
            {
                id: 'mcpRemoteAccess',
                label: 'Внешний доступ MCP (только HTTPS)',
                type: 'Boolean',
                description: 'Разрешить внешний HTTPS-доступ к /mcp для токенов, ограниченных этим сервером или его поддеревом (по умолчанию доступ только из локальной сети)',
            },
            {
                id: 'publicUrl',
                label: 'Публичный URL хоста',
                type: 'string',
                placeholder: 'https://work.example.org',
                description: 'Внешний адрес сервера (origin) для WebSocket, федерации узлов сети и центра лицензирования',
            },
        ],
    },
    ACCESS: {
        distro_info: 'read',
        export_distro: 'read',
    },
    async computeTreeSubtitle(p = {}) {
        const path = await import('node:path');
        const { pathToFileURL } = await import('node:url');
        const { serverTreeSubtitle } = await import(pathToFileURL(path.join(process.cwd(), 'sources/server/class/tree-subtitle.js')).href);
        return serverTreeSubtitle(this, p);
    },
    async distro_info(params = {}) {
        const { pathToFileURL } = await import('node:url');
        const path = await import('node:path');
        const { serverDistroMethods } = await import(pathToFileURL(path.resolve('sources/server/class/distro.js')).href);
        return serverDistroMethods.distro_info.call(this, params);
    },
    async export_distro(params = {}) {
        const { pathToFileURL } = await import('node:url');
        const path = await import('node:path');
        const { serverDistroMethods } = await import(pathToFileURL(path.resolve('sources/server/class/distro.js')).href);
        return serverDistroMethods.export_distro.call(this, params);
    },
}
