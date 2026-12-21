/**
 * Обработка изображений, GIF и скан-PDF для vision-моделей:
 * - определение реального формата по magic bytes (не по расширению);
 * - нормализация в PNG / JPEG / WebP (то, что принимают bubo/halogen и OpenAI-совместимые vision API);
 * - статичный GIF → 1 PNG, анимированный GIF → до 6 равномерных ключевых PNG-кадров с временными метками;
 * - автосжатие картинок > 5 МБ (вместо молчаливого отбрасывания);
 * - рендер страниц скан-PDF (без текстового слоя) в PNG через unpdf + @napi-rs/canvas.
 */
import sharp from 'sharp';
import { getDocumentProxy, extractText as extractPdfViaUnpdf, renderPageAsImage } from 'unpdf';
import { log } from './log.js';
import { runtimeScheduler } from './runtime-scheduler.js';

export const IMAGE_MAX = 5 * 1024 * 1024;
export const GIF_MAX_FRAMES = 6;
export const PDF_VISION_MAX_PAGES = 5;
export const PDF_TEXT_MIN_CHARS_PER_PAGE = 80;
export const IMAGE_EXT_HINT = new Set([
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'svg', 'heic', 'heif', 'avif', 'ico',
]);
export const VISION_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const canvasImporter = () => import('@napi-rs/canvas');

/** Определить реальный MIME по magic bytes (без опоры на расширение имени). */
export function sniffMediaKind(input) {
    const buf = Buffer.isBuffer(input) ? input : (input instanceof Uint8Array ? Buffer.from(input) : null);
    if (!buf || buf.length < 4)
        return null;
    if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-')
        return 'application/pdf';
    if (buf.length >= 8
        && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a)
        return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
        return 'image/jpeg';
    if (buf.length >= 6) {
        const g = buf.subarray(0, 6).toString('ascii');
        if (g === 'GIF87a' || g === 'GIF89a')
            return 'image/gif';
    }
    if (buf.length >= 12
        && buf.subarray(0, 4).toString('ascii') === 'RIFF'
        && buf.subarray(8, 12).toString('ascii') === 'WEBP')
        return 'image/webp';
    if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 26)
        return 'image/bmp';
    if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00)
        || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a))
        return 'image/tiff';
    if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00)
        return 'image/x-icon';
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
        const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
        if (brand === 'avif' || brand === 'avis')
            return 'image/avif';
        if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand))
            return 'image/heic';
    }
    const head = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (/^<svg[\s>]/i.test(head) || (/^<\?xml/i.test(head) && /<svg[\s>]/i.test(head)))
        return 'image/svg+xml';
    return null;
}

/** Простой декодер несжатого 24/32-битного BMP (BI_RGB) → { rgba, width, height }. */
function decodeBmpToRgba(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 54)
        return null;
    if (buf[0] !== 0x42 || buf[1] !== 0x4d)
        return null;
    const pixelOffset = buf.readUInt32LE(10);
    const dibSize = buf.readUInt32LE(14);
    if (dibSize < 40 || pixelOffset >= buf.length)
        return null;
    const width = buf.readInt32LE(18);
    const heightSigned = buf.readInt32LE(22);
    const bpp = buf.readUInt16LE(28);
    const compression = buf.readUInt32LE(30);
    const height = Math.abs(heightSigned);
    if (compression !== 0 || (bpp !== 24 && bpp !== 32) || width <= 0 || height <= 0)
        return null;
    if (width * height > 25_000_000)
        return null;
    const bytesPerPixel = bpp / 8;
    const rowStride = Math.floor((width * bpp + 31) / 32) * 4;
    if (pixelOffset + rowStride * height > buf.length)
        return null;
    const topDown = heightSigned < 0;
    const rgba = Buffer.allocUnsafe(width * height * 4);
    for (let y = 0; y < height; y++) {
        const srcY = topDown ? y : (height - 1 - y);
        const srcRow = pixelOffset + srcY * rowStride;
        const dstRow = y * width * 4;
        for (let x = 0; x < width; x++) {
            const s = srcRow + x * bytesPerPixel;
            const d = dstRow + x * 4;
            rgba[d] = buf[s + 2];
            rgba[d + 1] = buf[s + 1];
            rgba[d + 2] = buf[s];
            rgba[d + 3] = bytesPerPixel === 4 ? buf[s + 3] : 255;
        }
    }
    return { rgba, width, height };
}

/** Привести изображение (Buffer или sharp-экземпляр) к валидному PNG/JPEG/WebP <= maxBytes и maxDim. */
export async function fitVisionBuffer(input, opts = {}) {
    return runtimeScheduler.withMediaSlot(() => fitVisionBufferInner(input, opts), { weight: 1 });
}

async function fitVisionBufferInner(input, {
    rawInfo = null,
    preferredFormat = 'png',
    forcePng = false,
    maxBytes = IMAGE_MAX,
    maxDim = 2048,
} = {}) {
    const makePipeline = () => rawInfo
        ? sharp(input, { raw: rawInfo })
        : sharp(input, { failOn: 'none' });

    let meta;
    try {
        meta = await makePipeline().metadata();
    }
    catch (err) {
        log.debug('fitVisionBuffer.metadata:', err?.message || err);
        return null;
    }

    const fmt = String(meta?.format || '').toLowerCase();
    const space = String(meta?.space || '').toLowerCase();
    const isDirectVision = forcePng ? fmt === 'png' : ['png', 'jpeg', 'webp'].includes(fmt);
    const isStandardSpace = !space || ['srgb', 'b-w', 'grey16', 'rgb'].includes(space);

    // Если исходный Buffer уже в PNG/JPEG/WebP стандартного цветового пространства,
    // укладывается в лимит байт и пикселей и не требует поворота — отдаём как есть.
    // Проверка размеров обязательна и без EXIF: сырые 4000×3000 JPEG нельзя гнать в модель как есть.
    const width = Number(meta?.width || rawInfo?.width) || 0;
    const height = Number(meta?.height || rawInfo?.height) || 0;
    const withinDim = !(Number(maxDim) > 0) || !width || !height || (width <= maxDim && height <= maxDim);
    if (!rawInfo && Buffer.isBuffer(input) && isDirectVision && isStandardSpace && input.length <= maxBytes && withinDim && !meta.orientation) {
        return { buffer: input, mime: 'image/' + fmt, resized: false };
    }

    const encodeAttempt = async (dim, targetFmt, quality) => {
        let p = makePipeline().rotate().toColorspace('srgb');
        if (dim > 0)
            p = p.resize({ width: dim, height: dim, fit: 'inside', withoutEnlargement: true });
        if (targetFmt === 'png')
            return { buffer: await p.png({ compressionLevel: 9 }).toBuffer(), mime: 'image/png' };
        if (targetFmt === 'webp')
            return { buffer: await p.webp({ quality }).toBuffer(), mime: 'image/webp' };
        return { buffer: await p.jpeg({ quality, mozjpeg: true }).toBuffer(), mime: 'image/jpeg' };
    };

    const firstFmt = forcePng
        ? 'png'
        : (isDirectVision && fmt !== 'png' ? fmt : (preferredFormat === 'jpeg' ? 'jpeg' : 'png'));
    const attempts = forcePng
        ? [
            [0, 'png', 90],
            [maxDim, 'png', 90],
            [1600, 'png', 90],
            [1280, 'png', 90],
            [960, 'png', 90],
            [720, 'png', 90],
        ]
        : [
            [0, firstFmt, 90],
            [maxDim, firstFmt, 88],
            [maxDim, 'webp', 85],
            [1600, 'jpeg', 82],
            [1280, 'jpeg', 74],
            [1024, 'jpeg', 62],
        ];
    // Для слишком тяжёлого исходника или картинки сверх maxDim пропускаем попытку без ресайза
    const needResize = !withinDim || !!meta?.orientation;
    const startIdx = (Buffer.isBuffer(input) && (input.length > maxBytes || needResize)) ? 1 : 0;
    for (let i = startIdx; i < attempts.length; i++) {
        const [dim, tfmt, q] = attempts[i];
        try {
            const out = await encodeAttempt(dim, tfmt, q);
            if (out?.buffer?.length > 0 && out.buffer.length <= maxBytes) {
                return {
                    buffer: out.buffer,
                    mime: out.mime,
                    resized: dim > 0 || tfmt !== fmt,
                };
            }
        }
        catch (err) {
            log.debug('fitVisionBuffer.attempt:', err?.message || err);
        }
    }
    return null;
}

/** Извлечь кадры GIF (1 кадр для статичного, до maxFrames ключевых кадров для анимированного). */
export async function extractGifFrames(buf, {
    maxFrames = GIF_MAX_FRAMES,
    maxBytesPerFrame = Math.min(IMAGE_MAX, 1500 * 1024),
    maxDim = 1280,
    forcePng = false,
} = {}) {
    const meta = await runtimeScheduler.withMediaSlot(() => sharp(buf, { animated: true, failOn: 'none' }).metadata(), { weight: 1 });
    const pages = Math.max(1, Number(meta?.pages) || 1);
    const delays = Array.isArray(meta?.delay) ? meta.delay : [];

    if (pages <= 1) {
        const rawPng = await runtimeScheduler.withMediaSlot(() => sharp(buf, { page: 0, failOn: 'none' }).png().toBuffer(), { weight: 1 });
        const fitted = await fitVisionBuffer(rawPng, { preferredFormat: 'png', forcePng, maxBytes: maxBytesPerFrame, maxDim });
        if (!fitted)
            return [];
        return [{
            url: 'data:' + fitted.mime + ';base64,' + fitted.buffer.toString('base64'),
            buffer: fitted.buffer,
            mime: fitted.mime,
            label: 'GIF (статичный)',
        }];
    }

    const cumTimeMs = [0];
    for (let i = 0; i < pages; i++) {
        const d = Number(delays[i]) > 0 ? Number(delays[i]) : 100;
        cumTimeMs.push(cumTimeMs[i] + d);
    }

    const count = Math.min(pages, Math.max(1, maxFrames));
    const indices = [];
    for (let k = 0; k < count; k++) {
        const idx = count === 1 ? 0 : Math.round((k * (pages - 1)) / (count - 1));
        if (!indices.includes(idx))
            indices.push(idx);
    }

    const out = [];
    for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        try {
            const rawPng = await runtimeScheduler.withMediaSlot(() => sharp(buf, { page: idx, failOn: 'none' })
                .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
                .png({ compressionLevel: 9 })
                .toBuffer(), { weight: 1 });
            const fitted = await fitVisionBuffer(rawPng, { preferredFormat: 'png', forcePng, maxBytes: maxBytesPerFrame, maxDim });
            if (!fitted)
                continue;
            const sec = (cumTimeMs[idx] / 1000).toFixed(1);
            out.push({
                url: 'data:' + fitted.mime + ';base64,' + fitted.buffer.toString('base64'),
                buffer: fitted.buffer,
                mime: fitted.mime,
                label: `Кадр ${k + 1}/${indices.length} (${sec}с)`,
            });
        }
        catch (err) {
            log.debug('extractGifFrames frame', idx, err?.message || err);
        }
    }
    return out;
}

/** Разобрать строку диапазона страниц ("1-3", "2,4", "1") в 1-based индексы. */
export function parsePageRange(spec, totalPages, maxCount = 3) {
    const total = Math.max(0, Number(totalPages) || 0);
    if (!total)
        return [];
    const s = String(spec || '').trim();
    if (!s)
        return Array.from({ length: Math.min(total, maxCount) }, (_, i) => i + 1);
    const out = [];
    const seen = new Set();
    for (const part of s.split(',')) {
        const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
        if (!m)
            continue;
        const a = Math.max(1, Math.min(total, Number(m[1])));
        const b = m[2] ? Math.max(1, Math.min(total, Number(m[2]))) : a;
        const step = a <= b ? 1 : -1;
        for (let p = a; step > 0 ? p <= b : p >= b; p += step) {
            if (!seen.has(p)) {
                seen.add(p);
                out.push(p);
                if (out.length >= maxCount)
                    return out;
            }
        }
    }
    return out;
}

/** Отрендерить страницы PDF в PNG (по умолчанию только если текстовый слой отсутствует/скудный). */
export async function extractPdfVisionPages(buf, {
    maxPages = PDF_VISION_MAX_PAGES,
    maxBytesPerPage = Math.min(IMAGE_MAX, 2 * 1024 * 1024),
    pageNumbers = null,
    force = false,
    forcePng = false,
    maxDim = 1600,
} = {}) {
    if (!Buffer.isBuffer(buf) || buf.length < 8)
        return { isScan: false, totalPages: 0, images: [] };
    let pdf = null;
    try {
        pdf = await getDocumentProxy(new Uint8Array(buf));
        const totalPages = Number(pdf?.numPages) || 0;
        if (!totalPages)
            return { isScan: false, totalPages: 0, images: [] };

        let isScan = false;
        if (!force) {
            let textChars = 0;
            const probePages = Math.min(totalPages, 5);
            try {
                const res = await extractPdfViaUnpdf(pdf, { mergePages: false });
                const pagesText = Array.isArray(res?.text) ? res.text.slice(0, probePages) : [String(res?.text || '')];
                textChars = pagesText.join('').replace(/\s+/g, '').length;
            }
            catch (err) {
                log.debug('extractPdfVisionPages.extractText:', err?.message || err);
            }
            const avgChars = textChars / probePages;
            isScan = avgChars < PDF_TEXT_MIN_CHARS_PER_PAGE;
            if (!isScan)
                return { isScan: false, totalPages, images: [] };
        }

        const targetPages = Array.isArray(pageNumbers) && pageNumbers.length
            ? pageNumbers.filter(p => p >= 1 && p <= totalPages).slice(0, maxPages)
            : Array.from({ length: Math.min(totalPages, maxPages) }, (_, i) => i + 1);

        const images = [];
        for (const p of targetPages) {
            try {
                const pngRaw = await runtimeScheduler.withMediaSlot(() => renderPageAsImage(pdf, p, {
                    canvasImport: canvasImporter,
                    scale: 1.5,
                    format: 'png',
                }), { weight: 1 });
                const fitted = await fitVisionBuffer(Buffer.from(pngRaw), {
                    preferredFormat: 'png',
                    forcePng,
                    maxBytes: maxBytesPerPage,
                    maxDim,
                });
                if (!fitted)
                    continue;
                images.push({
                    url: 'data:' + fitted.mime + ';base64,' + fitted.buffer.toString('base64'),
                    buffer: fitted.buffer,
                    mime: fitted.mime,
                    label: `Стр. ${p}/${totalPages}`,
                });
            }
            catch (err) {
                log.debug('extractPdfVisionPages.renderPage', p, err?.message || err);
            }
        }
        return { isScan: true, totalPages, images };
    }
    catch (err) {
        log.debug('extractPdfVisionPages:', err?.message || err);
        return { isScan: false, totalPages: 0, images: [] };
    }
    finally {
        try {
            await pdf?.destroy?.();
        }
        catch (err) {
            log.debug('extractPdfVisionPages.destroy:', err?.message || err);
        }
    }
}

/**
 * Подготовить вложение для передачи в vision-модель.
 * Возвращает:
 *   { kind: 'image'|'gif'|'pdf-scan'|'error'|'other', images: [{ url, buffer, mime, label }], note?, warning?, resized? }
 */
export async function prepareAttachmentMedia(buf, path, {
    maxBytes = IMAGE_MAX,
    gifMaxFrames = GIF_MAX_FRAMES,
    pdfMaxPages = PDF_VISION_MAX_PAGES,
    forcePng = false,
    maxDim = 2048,
} = {}) {
    const ext = String(path || '').split('.').pop().toLowerCase();
    const looksLikeImage = IMAGE_EXT_HINT.has(ext);
    if (!Buffer.isBuffer(buf) || !buf.length) {
        return looksLikeImage
            ? { kind: 'error', images: [], warning: 'файл пуст или недоступен' }
            : { kind: 'other', images: [] };
    }

    const sniff = sniffMediaKind(buf);
    if (sniff === 'application/pdf' || (!sniff && ext === 'pdf')) {
        const pdfRes = await extractPdfVisionPages(buf, { maxPages: pdfMaxPages, forcePng, maxDim });
        if (pdfRes.isScan && pdfRes.images.length) {
            return {
                kind: 'pdf-scan',
                images: pdfRes.images,
                note: `PDF без текстового слоя (скан): приложены стр. 1–${pdfRes.images.length} из ${pdfRes.totalPages} как изображения`,
            };
        }
        if (pdfRes.isScan) {
            return {
                kind: 'error',
                images: [],
                warning: 'PDF без текстового слоя (скан), не удалось отрендерить страницы в изображения',
            };
        }
        return { kind: 'other', images: [] };
    }

    if (sniff === 'image/gif') {
        try {
            const frames = await extractGifFrames(buf, { maxFrames: gifMaxFrames, forcePng, maxDim: Math.min(1280, maxDim) });
            if (frames.length) {
                const note = frames.length > 1
                    ? `GIF (${frames.length} ключевых кадров: ${frames.map(f => f.label).join(', ')})`
                    : 'GIF (преобразован в PNG)';
                return { kind: 'gif', images: frames, note };
            }
            return { kind: 'error', images: [], warning: 'не удалось декодировать кадры GIF' };
        }
        catch (err) {
            return { kind: 'error', images: [], warning: 'ошибка разбора GIF: ' + (err?.message || err) };
        }
    }

    if (sniff === 'image/bmp') {
        const decoded = decodeBmpToRgba(buf);
        if (!decoded)
            return { kind: 'error', images: [], warning: 'неподдерживаемый формат BMP (сжатый или повреждённый)' };
        const fitted = await fitVisionBuffer(decoded.rgba, {
            rawInfo: { width: decoded.width, height: decoded.height, channels: 4 },
            preferredFormat: 'png',
            forcePng,
            maxBytes,
            maxDim,
        });
        if (!fitted)
            return { kind: 'error', images: [], warning: 'не удалось преобразовать BMP в PNG ≤ 5 МБ' };
        return {
            kind: 'image',
            resized: fitted.resized,
            images: [{
                url: 'data:' + fitted.mime + ';base64,' + fitted.buffer.toString('base64'),
                buffer: fitted.buffer,
                mime: fitted.mime,
                label: 'BMP → ' + fitted.mime,
            }],
            note: 'BMP преобразован в ' + fitted.mime.split('/')[1].toUpperCase(),
        };
    }

    const convertible = new Set([
        'image/png', 'image/jpeg', 'image/webp', 'image/tiff', 'image/svg+xml', 'image/heic', 'image/avif',
    ]);
    if (sniff && convertible.has(sniff)) {
        const fitted = await fitVisionBuffer(buf, {
            preferredFormat: sniff === 'image/jpeg' ? 'jpeg' : 'png',
            forcePng,
            maxBytes,
            maxDim,
        });
        if (!fitted) {
            return {
                kind: 'error',
                images: [],
                warning: `изображение (${sniff}) повреждено или не сжимается до ${(maxBytes / (1024 * 1024)).toFixed(0)} МБ`,
            };
        }
        const notes = [];
        if (ext && VISION_MIMES.has(fitted.mime) && !matchesExt(ext, sniff))
            notes.push(`реальный формат ${sniff.split('/')[1].toUpperCase()} вместо .${ext}`);
        else if (!VISION_MIMES.has(sniff))
            notes.push(`преобразован из ${sniff.split('/')[1].toUpperCase()}`);
        if (fitted.resized)
            notes.push('сжато до ≤ 5 МБ');
        return {
            kind: 'image',
            resized: fitted.resized,
            images: [{
                url: 'data:' + fitted.mime + ';base64,' + fitted.buffer.toString('base64'),
                buffer: fitted.buffer,
                mime: fitted.mime,
                label: path.split('/').pop() || 'image',
            }],
            ...(notes.length ? { note: notes.join(', ') } : {}),
        };
    }

    if (sniff?.startsWith('image/') || looksLikeImage) {
        return {
            kind: 'error',
            images: [],
            warning: sniff
                ? `формат ${sniff} не поддерживается vision-моделью`
                : `файл с расширением .${ext} не является распознаваемым изображением`,
        };
    }

    return { kind: 'other', images: [] };
}

function matchesExt(ext, mime) {
    if (mime === 'image/jpeg')
        return ext === 'jpg' || ext === 'jpeg';
    if (mime === 'image/png')
        return ext === 'png';
    if (mime === 'image/webp')
        return ext === 'webp';
    return false;
}
