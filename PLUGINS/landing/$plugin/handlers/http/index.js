/**
 * HTTP-обработчик плагина landing.
 * Публичная страница-плагин `pages/landing` открывается как `$handler`-страница
 * на корне `$server` (и из меню pages); обработчик обслуживает только неизвестные пути виртуального хоста.
 */
export async function handleHttp(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(method === 'HEAD' ? '' : JSON.stringify({ ok: false, error: 'Ресурс landing не найден' }));
    return true;
}
