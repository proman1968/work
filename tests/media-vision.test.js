import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {
    sniffMediaKind,
    fitVisionBuffer,
    extractGifFrames,
    extractPdfVisionPages,
    parsePageRange,
    prepareAttachmentMedia,
} from '../sources/modules/agent/media.js';
import { runLoop } from '../sources/modules/agent/loop.js';

/** Собрать минимальный валидный несжатый 24-битный BMP (width×height). */
function makeBmp24(width, height, r = 200, g = 80, b = 40) {
    const rowStride = Math.floor((width * 24 + 31) / 32) * 4;
    const pixelSize = rowStride * height;
    const fileSize = 54 + pixelSize;
    const buf = Buffer.alloc(fileSize);
    buf.write('BM', 0, 'ascii');
    buf.writeUInt32LE(fileSize, 2);
    buf.writeUInt32LE(54, 10);
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(width, 18);
    buf.writeInt32LE(height, 22);
    buf.writeUInt16LE(1, 26);
    buf.writeUInt16LE(24, 28);
    buf.writeUInt32LE(0, 30);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const off = 54 + y * rowStride + x * 3;
            buf[off] = b;
            buf[off + 1] = g;
            buf[off + 2] = r;
        }
    }
    return buf;
}

/** Собрать минимальный валидный анимированный GIF (2 кадра разного цвета). */
async function makeAnimatedGif() {
    const w = 16;
    const h = 16;
    const raw = Buffer.alloc(w * h * 2 * 4);
    for (let i = 0; i < w * h; i++) {
        raw[i * 4] = 255; raw[i * 4 + 1] = 0; raw[i * 4 + 2] = 0; raw[i * 4 + 3] = 255;
    }
    for (let i = w * h; i < w * h * 2; i++) {
        raw[i * 4] = 0; raw[i * 4 + 1] = 0; raw[i * 4 + 2] = 255; raw[i * 4 + 3] = 255;
    }
    return sharp(raw, { raw: { width: w, height: h * 2, channels: 4, pageHeight: h } })
        .gif({ delay: [120, 180] })
        .toBuffer();
}

/** Собрать минимальный 1-страничный PDF без текстового слоя (пустой векторный лист). */
function makeBlankPdf() {
    const objs = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>\nendobj\n',
        '4 0 obj\n<< /Length 28 >>\nstream\n0.2 0.4 0.8 rg 20 20 160 160 re f\nendstream\nendobj\n',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const o of objs) {
        offsets.push(Buffer.byteLength(pdf, 'ascii'));
        pdf += o;
    }
    const xrefPos = Buffer.byteLength(pdf, 'ascii');
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objs.length; i++)
        pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    return Buffer.from(pdf, 'ascii');
}

describe('media-vision: распознавание по magic bytes, GIF, сжатие и скан-PDF', () => {
    it('sniffMediaKind определяет реальный формат по заголовку байтов', async () => {
        const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#ff0000' } }).png().toBuffer();
        const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00ff00' } }).jpeg().toBuffer();
        const webp = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#0000ff' } }).webp().toBuffer();
        const gif = await makeAnimatedGif();
        const bmp = makeBmp24(8, 8);
        const pdf = makeBlankPdf();

        assert.equal(sniffMediaKind(png), 'image/png');
        assert.equal(sniffMediaKind(jpg), 'image/jpeg');
        assert.equal(sniffMediaKind(webp), 'image/webp');
        assert.equal(sniffMediaKind(gif), 'image/gif');
        assert.equal(sniffMediaKind(bmp), 'image/bmp');
        assert.equal(sniffMediaKind(pdf), 'application/pdf');
        assert.equal(sniffMediaKind(Buffer.from('<svg width="10" height="10"></svg>')), 'image/svg+xml');
        assert.equal(sniffMediaKind(Buffer.from('not an image')), null);
    });

    it('prepareAttachmentMedia исправляет неверный MIME при расхождении с расширением (MK.jpeg с байтами PNG)', async () => {
        const pngBytes = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#112233' } }).png().toBuffer();
        const res = await prepareAttachmentMedia(pngBytes, '/PROJECTS/Test/MK.jpeg');
        assert.equal(res.kind, 'image');
        assert.equal(res.images.length, 1);
        assert.ok(res.images[0].url.startsWith('data:image/png;base64,'), 'должен быть реальный image/png, а не image/jpeg');
        assert.match(res.note || '', /PNG/);
    });

    it('extractGifFrames и prepareAttachmentMedia конвертируют статичный и анимированный GIF в PNG-кадры', async () => {
        const staticGif = await sharp({ create: { width: 12, height: 12, channels: 4, background: '#22aa44' } }).gif().toBuffer();
        const statRes = await prepareAttachmentMedia(staticGif, '/a/pic.gif');
        assert.equal(statRes.kind, 'gif');
        assert.equal(statRes.images.length, 1);
        assert.ok(statRes.images[0].url.startsWith('data:image/png;base64,'));

        const animGif = await makeAnimatedGif();
        const frames = await extractGifFrames(animGif, { maxFrames: 6 });
        assert.equal(frames.length, 2);
        assert.ok(frames.every(f => f.url.startsWith('data:image/png;base64,')));
        assert.match(frames[0].label, /Кадр 1\/2/);
        assert.match(frames[1].label, /Кадр 2\/2/);
    });

    it('prepareAttachmentMedia конвертирует 24-битный BMP в PNG и безопасно отбрасывает битый файл', async () => {
        const bmp = makeBmp24(10, 10);
        const bmpRes = await prepareAttachmentMedia(bmp, '/a/scan.bmp');
        assert.equal(bmpRes.kind, 'image');
        assert.ok(bmpRes.images[0].url.startsWith('data:image/png;base64,'));

        const badRes = await prepareAttachmentMedia(Buffer.from('corrupt-bytes'), '/a/broken.jpeg');
        assert.equal(badRes.kind, 'error');
        assert.equal(badRes.images.length, 0);
        assert.ok(badRes.warning);
    });

    it('fitVisionBuffer автоматически сжимает слишком тяжёлые изображения под maxBytes', async () => {
        // Шумная картинка (randomBytes) гарантированно занимает > 100 КБ в PNG без сжатия
        const w = 320;
        const h = 320;
        const raw = crypto.randomBytes(w * h * 3);
        const bigPng = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
        assert.ok(bigPng.length > 100_000);

        const fitted = await fitVisionBuffer(bigPng, { maxBytes: 50_000, maxDim: 200 });
        assert.ok(fitted, 'должно сжаться под лимит 50 КБ');
        assert.ok(fitted.buffer.length <= 50_000);
        assert.equal(fitted.resized, true);
        assert.ok(['image/png', 'image/jpeg', 'image/webp'].includes(fitted.mime));
    });

    it('extractPdfVisionPages рендерит скан-PDF без текстового слоя и parsePageRange разбирает диапазон', async () => {
        assert.deepEqual(parsePageRange('1-3, 5', 10, 5), [1, 2, 3, 5]);
        assert.deepEqual(parsePageRange('2', 10, 3), [2]);

        const blankPdf = makeBlankPdf();
        const pdfRes = await extractPdfVisionPages(blankPdf, { maxPages: 3 });
        assert.equal(pdfRes.isScan, true);
        assert.equal(pdfRes.totalPages, 1);
        assert.equal(pdfRes.images.length, 1);
        assert.ok(pdfRes.images[0].url.startsWith('data:image/png;base64,'));

        const attRes = await prepareAttachmentMedia(blankPdf, '/docs/scan.pdf');
        assert.equal(attRes.kind, 'pdf-scan');
        assert.equal(attRes.images.length, 1);
    });

    it('runLoop изолирует битые вложения в истории, конвертирует GIF и пересылает только валидные image_url', async () => {
        const animGif = await makeAnimatedGif();
        const pngNamedJpeg = await sharp({ create: { width: 12, height: 12, channels: 4, background: '#334455' } }).png().toBuffer();
        const files = new Map([
            ['/USERS/u/broken.jpeg', Buffer.from('not-a-jpeg')],
            ['/USERS/u/demo.gif', animGif],
            ['/USERS/u/MK.jpeg', pngNamedJpeg],
        ]);
        const sentRequests = [];
        const llm = {
            name: 'test-vlm',
            vision: true,
            async *stream(req) {
                sentRequests.push(req.messages);
                yield 'Вижу кадры GIF и PNG.';
            },
        };
        const items = [
            {
                id: 'u1',
                type: 'user',
                time: 1000,
                content: 'Посмотри старый файл',
                attachments: [{ path: '/USERS/u/broken.jpeg', name: 'broken.jpeg' }],
            },
            { id: 'a1', type: 'assistant', time: 1001, content: 'ОК' },
            {
                id: 'u2',
                type: 'user',
                time: 2000,
                content: 'Сравни GIF и картинку',
                attachments: [
                    { path: '/USERS/u/demo.gif', name: 'demo.gif' },
                    { path: '/USERS/u/MK.jpeg', name: 'MK.jpeg' },
                ],
            },
        ];
        const res = await runLoop({
            llm,
            system: 'SYS',
            items,
            tools: [],
            host: { mode: 'auto', save: async () => {}, emit: () => {} },
            loadImage: async (p) => files.get(p) || null,
        });
        assert.equal(res.status, 'done');
        assert.equal(sentRequests.length, 1);
        const msgs = sentRequests[0];
        const u1 = msgs.find(m => m.role === 'user' && String(m.content).includes('broken.jpeg'));
        assert.equal(typeof u1.content, 'string', 'битый файл не должен отправлять image_url');
        assert.match(u1.content, /предупреждение:/);

        const u2 = msgs.find(m => m.role === 'user' && Array.isArray(m.content));
        assert.ok(u2, 'второе сообщение должно содержать image_url части');
        const imgParts = u2.content.filter(p => p.type === 'image_url');
        assert.equal(imgParts.length, 3, '2 кадра из GIF + 1 MK.jpeg (реальный PNG)');
        assert.ok(imgParts.every(p => p.image_url.url.startsWith('data:image/png;base64,')));
    });
});
