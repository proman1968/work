/**
 * Безопасная отправка в WebSocket-сокеты WORK: единый потолок неотправленного буфера
 * и обрыв переполненного/сорванного сокета вместо бесконечного накопления памяти сервера.
 * Используется рассылками хоста (websocket.js), ядра ($server) и дерева (folder.js) —
 * без циклов импорта между server.js и websocket.js.
 */

/** Потолок неотправленного буфера сокета (байт): медленный или мёртвый клиент не копит память сервера. */
export const WS_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/** Сокет сессии реально открыт (readyState OPEN). */
export function isWsSockOpen(sock) {
    return sock?.ws?.readyState === 1;
}

/**
 * Отправить сырую строку в сокет сессии.
 * Не открыт — false; буфер переполнен или отправка сорвалась — сокет обрывается
 * (terminate), чтобы его буфер не рос бесконечно; возвращает false.
 */
export function sendWsRaw(sock, raw) {
    const ws = sock?.ws;
    if (!ws || ws.readyState !== 1)
        return false;
    if (Number(ws.bufferedAmount || 0) > WS_MAX_BUFFERED_BYTES) {
        try { ws.terminate?.(); } catch { /* уже закрыт */ }
        return false;
    }
    try {
        ws.send(raw);
        return true;
    }
    catch {
        try { ws.terminate?.(); } catch { /* уже закрыт */ }
        return false;
    }
}
