export default {
    METADATA: {
        STATIC: [{
            id: "publicUrl",
            label: "Публичный URL хоста",
            type: "string",
            placeholder: "https://work.example.org",
            description: "Внешний адрес сервера (origin) для WebSocket, федерации узлов сети и центра лицензирования"
        }, {
            id: "supportHubUrl",
            label: "Адрес сервера поддержки",
            type: "string",
            placeholder: "https://license.odant.org",
            description: "Канонический адрес сервера поддержки для кода входа и синхронизации лицензий клиентских потоков"
        }]
    },
    ACCESS: {
        distro_info: "read",
        export_distro: "read",
        metrics_snapshot: "read",
        metrics_log_tail: "read",
        supervisor_status: "read",
        heap_snapshot: "admin",
        heap_summary: "admin",
        heap_summary_last: "admin",
        autostart_status: "admin",
        autostart_install: "admin"
    },
    isServer: true,
    isSystem: true,
    /** Канонический адрес сервера поддержки для клиентских потоков (код входа, синхронизация).
     *  Единый источник адреса на клиенте; форма «Лицензия» и ядро читают это свойство. */
    supportHubUrl: 'https://license.odant.org',
    icon: "./odant.png",
    createBossOnly: true,
    async distro_info(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverDistroMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/distro.js')).href);
        return serverDistroMethods.distro_info.call(this, params);
      },
    async export_distro(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverDistroMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/distro.js')).href);
        return serverDistroMethods.export_distro.call(this, params);
      },
    async metrics_snapshot(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverMetricsMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/metrics.js')).href);
        return serverMetricsMethods.metrics_snapshot.call(this, params);
      },
    async metrics_log_tail(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverMetricsMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/metrics.js')).href);
        return serverMetricsMethods.metrics_log_tail.call(this, params);
      },
    async supervisor_status(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverMetricsMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/metrics.js')).href);
        return serverMetricsMethods.supervisor_status.call(this, params);
      },
    async heap_snapshot(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverMetricsMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/metrics.js')).href);
        return serverMetricsMethods.heap_snapshot.call(this, params);
      },
    async heap_summary(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverMetricsMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/metrics.js')).href);
        return serverMetricsMethods.heap_summary.call(this, params);
      },
    async heap_summary_last(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverMetricsMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/metrics.js')).href);
        return serverMetricsMethods.heap_summary_last.call(this, params);
      },
    async autostart_status(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverAutostartMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/autostart.js')).href);
        return serverAutostartMethods.autostart_status.call(this, params);
      },
    async autostart_install(params = {}) {
        const {
          pathToFileURL
        } = await import('node:url');
        const path = await import('node:path');
        const {
          serverAutostartMethods
        } = await import(pathToFileURL(path.resolve('sources/server/class/autostart.js')).href);
        return serverAutostartMethods.autostart_install.call(this, params);
      },
    users: "/USERS",
    localEnabled: true,
    enabled: true,
    version: 1
}