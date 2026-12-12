export default {
    abstract: false,
    isServer: true,
    isSystem: true,
    iconSize: 'large',
    icon: './odant.png',
    mainTreeChildren: null,
    createBossOnly: true,
    aggregateChildCreateTypes: true,
    allowTypes: '',
    METADATA: {
        STATIC: [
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
