/**
 * Потоковая отдача и докачка тяжёлых пакетов (моделей с весами) без загрузки в RAM:
 * HTTP Range, Content-Range, SHA-256 потоково, докачка .part после обрыва.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Разобрать заголовок Range (`bytes=start-end`) для файла размера totalSize. */
export function parseRangeHeader(rangeHeader, totalSize) {
    const total = Number(totalSize) || 0;
    if (!rangeHeader)
        return null;
    const m = String(rangeHeader).trim().match(/^bytes=(\d*)-(\d*)$/);
    if (!m)
        throw Object.assign(new Error('Некорректный заголовок Range'), { statusCode: 416, code: 'INVALID_RANGE' });
    const [, rawStart, rawEnd] = m;
    if (!rawStart && !rawEnd)
        throw Object.assign(new Error('Пустой диапазон Range'), { statusCode: 416, code: 'INVALID_RANGE' });
    let start;
    let end;
    if (!rawStart) {
        const suffix = Number(rawEnd);
        if (!Number.isFinite(suffix) || suffix <= 0)
            throw Object.assign(new Error('Некорректный суффикс Range'), { statusCode: 416, code: 'INVALID_RANGE' });
        start = Math.max(0, total - suffix);
        end = total - 1;
    }
    else {
        start = Number(rawStart);
        end = rawEnd ? Number(rawEnd) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        throw Object.assign(new Error('Диапазон вне размера файла'), {
            statusCode: 416,
            code: 'RANGE_NOT_SATISFIABLE',
            contentRange: `bytes */${total}`,
        });
    }
    end = Math.min(end, total - 1);
    return { start, end, length: end - start + 1 };
}

/** Потоково вычислить SHA-256 файла. */
export async function hashFileSha256(filePath) {
    const hash = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(filePath), hash);
    return hash.digest('hex');
}

/**
 * Отдать файл потоково с поддержкой HTTP Range и докачки.
 * Возвращает { status, start, end, totalSize, bytesSent }.
 */
export async function streamFileWithRange(req, res, filePath, {
    contentType = 'application/octet-stream',
    downloadName = '',
    etag = '',
    cacheControl = 'public, max-age=3600',
} = {}) {
    const stat = await fs.promises.stat(filePath);
    const totalSize = stat.size;
    if (!totalSize && totalSize !== 0)
        throw new Error('Файл не найден');
    const headersBase = {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': cacheControl,
    };
    if (etag)
        headersBase.ETag = etag;
    if (downloadName) {
        const safeName = encodeURIComponent(downloadName).replace(/['()]/g, escape);
        headersBase['Content-Disposition'] = `attachment; filename*=UTF-8''${safeName}`;
    }
    const method = String(req.method || 'GET').toUpperCase();
    let range = null;
    try {
        range = parseRangeHeader(req.headers?.range, totalSize);
    }
    catch (err) {
        const headers = { ...headersBase, 'Content-Range': err.contentRange || `bytes */${totalSize}` };
        res.writeHead(err.statusCode || 416, headers);
        res.end();
        return { status: err.statusCode || 416, error: err.message, totalSize, bytesSent: 0 };
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : Math.max(0, totalSize - 1);
    const length = range ? range.length : totalSize;
    const headers = {
        ...headersBase,
        'Content-Length': String(length),
    };
    if (range)
        headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
    res.writeHead(range ? 206 : 200, headers);
    if (method === 'HEAD' || totalSize === 0) {
        res.end();
        return { status: range ? 206 : 200, start, end, totalSize, bytesSent: 0 };
    }
    const stream = fs.createReadStream(filePath, { start, end });
    await pipeline(stream, res);
    return { status: range ? 206 : 200, start, end, totalSize, bytesSent: length };
}

/**
 * Скачать файл с поддержкой докачки (Range) и проверкой SHA-256.
 * После обрыва повторный вызов продолжает с .part.
 */
export async function downloadFileWithRange({
    url,
    targetPath,
    expectedSha256 = '',
    headers = {},
    onProgress = null,
    maxRetries = 2,
    fetchImpl = globalThis.fetch,
    chunkSize = 1024 * 1024,
} = {}) {
    if (!url || !targetPath)
        throw new Error('Не указаны url и targetPath');
    if (typeof fetchImpl !== 'function')
        throw new Error('fetch недоступен');
    const partPath = `${targetPath}.part`;
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
    let attempt = 0;
    let lastErr = null;
    while (attempt <= maxRetries) {
        attempt += 1;
        try {
            let existing = 0;
            try {
                existing = (await fs.promises.stat(partPath)).size;
            }
            catch { existing = 0; }
            const reqHeaders = { ...headers };
            if (existing > 0)
                reqHeaders.Range = `bytes=${existing}-`;
            const res = await fetchImpl(url, { method: 'GET', headers: reqHeaders });
            if (res.status === 416 && existing > 0) {
                // Локальный .part уже полный — проверяем и завершаем.
                const sha = await hashFileSha256(partPath);
                if (expectedSha256 && sha !== String(expectedSha256).toLowerCase())
                    throw new Error('Контрольная сумма загруженного файла не совпадает');
                await fs.promises.rename(partPath, targetPath);
                return { ok: true, path: targetPath, bytes: existing, sha256: sha, resumed: true, status: 416 };
            }
            if (!res.ok && res.status !== 206)
                throw new Error(`HTTP ${res.status} при загрузке ${url}`);
            const resumed = res.status === 206 && existing > 0;
            const flags = resumed ? 'a' : 'w';
            if (res.body && typeof res.body.getReader === 'function') {
                const reader = res.body.getReader();
                const out = fs.createWriteStream(partPath, { flags });
                let received = 0;
                try {
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done)
                            break;
                        const buf = Buffer.from(value);
                        received += buf.length;
                        if (!out.write(buf))
                            await new Promise(resolve => out.once('drain', resolve));
                        if (typeof onProgress === 'function')
                            onProgress({ received, total: existing + received });
                    }
                    await new Promise((resolve, reject) => {
                        out.end(err => (err ? reject(err) : resolve()));
                    });
                }
                catch (err) {
                    out.destroy();
                    throw err;
                }
                existing += received;
            }
            else {
                const nodeStream = Readable.fromWeb(res.body);
                const out = fs.createWriteStream(partPath, { flags });
                await pipeline(nodeStream, out);
                existing = (await fs.promises.stat(partPath)).size;
                if (typeof onProgress === 'function')
                    onProgress({ received: existing, total: existing });
            }
            const sha = await hashFileSha256(partPath);
            if (expectedSha256 && sha !== String(expectedSha256).toLowerCase()) {
                await fs.promises.rm(partPath, { force: true });
                throw new Error(`Контрольная сумма файла не совпадает: ${sha}`);
            }
            await fs.promises.rename(partPath, targetPath);
            return { ok: true, path: targetPath, bytes: existing, sha256: sha, resumed, status: res.status };
        }
        catch (err) {
            lastErr = err;
            if (attempt > maxRetries)
                break;
        }
    }
    throw lastErr || new Error('Не удалось скачать файл');
}
