/**
 * HTTP-обработчик плагина landing (WORK HUB).
 * Публичная страница-плагин `handlers/pages/landing/` открывается как $handler-страница:
 * на work.odant.org/ — через маршрут http-routes.json (page: 'landing'), внутри WORK — из меню pages.
 * Обработчик обслуживает только служебные/неизвестные пути этого виртуального хоста.
 */
export async function handleHttp(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(method === 'HEAD' ? '' : JSON.stringify({ ok: false, error: 'Ресурс landing не найден' }));
    return true;
}
