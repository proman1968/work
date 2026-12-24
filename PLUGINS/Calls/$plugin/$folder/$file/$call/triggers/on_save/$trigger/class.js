/**
 * Триггер on_save для файлов .call (phone.call).
 *
 * Обрабатывает WebRTC-сигналинг:
 * 1. Пересылает сигнал всем подключённым сокетам получателей
 * 2. При входящем звонке (offer) отправляет push-уведомление
 */
export default {
    label: 'on_save (.call)',
    icon: 'carbon:phone',
    async execute(params = {}) {
        let receivers;
        if (typeof params.receivers === 'string') {
            receivers = params.receivers.split(',').map(s => s.trim()).filter(Boolean);
        }
        else if (Array.isArray(params.receivers)) {
            receivers = params.receivers.map(r => r.id || r);
        }
        if (!receivers?.length)
            return;
        const message_text = params.post.toString();
        const message = JSON.stringify({ type: 'phone.call', message: message_text });
        // Переслать сигнал всем сокетам всех сессий получателя (несколько вкладок/устройств)
        for (const id of receivers) {
            for (const connect of Object.values($server.sessions)) {
                if (connect?.uid !== id) continue;
                for (const socket of Object.values(connect.sockets || {})) {
                    try {
                        if (socket?.ws?.readyState === 1)
                            socket.ws.send(message);
                    }
                    catch { /* закрытый сокет не должен ломать доставку остальным */ }
                }
            }
        }

        // При offer — отправить push-уведомление (остальные сигналы — без push)
        try {
            const data = JSON.parse(params.post);
            if (data.type === 'offer') {
                params.message = {
                    type: 'plugin.push',
                    pluginId: 'calls',
                    channel: 'RTCCaller-channel',
                    readyType: 'caller-ready',
                    data: {
                        title: 'Входящий звонок',
                        tag: 'phone.call',
                        icon: '/oda/tools/icons/lib/png/favicon.png',
                        badge: '/oda/tools/icons/lib/png/favicon.png',
                        vibrate: [300, 300, 300, 100, 100, 300, 300, 300, 100],
                        actions: [
                            {
                                action: 'confirm',
                                title: 'принять',
                                url: `${data.context}/~/handlers/pages/explorer/index.html`,
                            },
                            { action: 'reject', title: 'отклонить' },
                        ],
                        payload: {
                            type: 'phone.call',
                            message: {
                                log: params.logPath,
                                context: data.context,
                                type: data.type,
                            },
                        },
                    },
                };
                WORK.send_push_notification(params);
            }
        }
        catch { /* не JSON — пропускаем push */ }
    },
};