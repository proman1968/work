/**
 * Автоподпись документов, подготовленных агентом:
 *  - buildDocSignature: «Подготовлено в WORK · дата · Проект / Роль · Пользователь · ИИ: модель»;
 *  - write/append/edit: .md/.html подписываются, служебные readme/ai/handlers/class не трогаются;
 *  - export_pdf/презентации/офисные файлы: подвал/метаданные/подпись слайдов.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { $server } from '../sources/server/server.js';
import { workTools } from '../sources/modules/agent/tools/work.js';
import {
    buildDocSignature, isSignableDocPath, signDocumentText, stripDocSignature,
    withPdfSignature, addSlideSignature, DOC_SIG_START, DOC_SIG_END,
} from '../sources/modules/agent/doc-signature.js';
import { buildDocumentBuffer, buildSpreadsheetBuffer, buildPresentationBuffer } from '../sources/modules/office/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const UID = 'SA000000000001';
const tool = n => workTools.find(t => t.name === n);
const as = uid => ({ session: { uid, principal: { kind: 'user', id: uid } }, place: null, entry: {} });

let tmp, prevCwd, prevWork;

before(async () => {
    prevCwd = process.cwd();
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-doc-sign-'));
    const w = (rel, text) => {
        const f = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, text, 'utf-8');
    };
    w('$server/class.js', `export default { label: 'WORK', '#security': { BOSS: '${UID}' } }`);
    for (const p of ['$server/$folder', '$server/$folder/$class', '$server/$folder/$file'])
        w(p + '/class.js', 'export default {}');
    for (const rel of ['$server/$folder/$file/$data/class.js', '$server/$folder/$file/$logs/class.js'])
        w(rel, fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
    w(`USERS/${UID}/$user/class.js`, `export default { label: 'Харитонов Юрий' }`);
    w('PROJECTS/Org/$project/class.js', `export default { label: 'МоНП', isProject: true, db: true, '#security': { BOSS: '${UID}' } }`);
    w('PROJECTS/Org/finance/$role/class.js', `export default { label: 'Финансы', isRole: true }`);
    process.chdir(tmp);
    prevWork = globalThis.WORK;
    globalThis.WORK = new $server();
});

after(async () => {
    await new Promise(r => setTimeout(r, 150));
    globalThis.WORK = prevWork;
    process.chdir(prevCwd);
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

describe('подпись документов агента', () => {
    it('buildDocSignature собирает дату, проект/роль, пользователя и модель, пропуская пустые сегменты', async () => {
        const prev = globalThis.WORK;
        globalThis.WORK = { ...prev, get_$user: async () => ({ label: 'Харитонов Юрий' }), DATA: { users: 'USERS' }, get_item: async () => null };
        try {
            const rolePlace = {
                path: '/PROJECTS/Org/finance',
                DATA: { isRole: true, label: 'Финансы' },
                $parent: { DATA: { isProject: true, label: 'МоНП' } },
            };
            const sig = await buildDocSignature({
                session: { uid: UID, principal: { kind: 'user', id: UID } },
                place: rolePlace,
                llm: { name: '/MODELS/odant/Qwen3.8-Flash-Next' },
            }, { now: new Date(2026, 11, 22, 13, 9) });
            assert.equal(sig, 'Подготовлено в WORK · 22.12.2026 13:09 · МоНП / Финансы · Харитонов Юрий · ИИ: Qwen3.8-Flash-Next');
        }
        finally {
            globalThis.WORK = prev;
        }
    });

    it('isSignableDocPath отличает документы от кода/readme/ai/служебных обработчиков', () => {
        assert.equal(isSignableDocPath('/PROJECTS/Org/report.md'), true);
        assert.equal(isSignableDocPath('/PROJECTS/Org/finance/Смета.html'), true);
        assert.equal(isSignableDocPath('/PROJECTS/Org/readme.md'), false);
        assert.equal(isSignableDocPath('/PROJECTS/Org/$role/ai/notes.md'), false);
        assert.equal(isSignableDocPath('/PROJECTS/Org/$role/handlers/page.html'), false);
        assert.equal(isSignableDocPath('/PROJECTS/Org/$role/class.js'), false);
        assert.equal(isSignableDocPath('/PLUGINS/Accounting/readme.md'), false);
    });

    it('signDocumentText подписывает md/html и заменяет прежнюю подпись без дублей', () => {
        const sig1 = 'Подготовлено в WORK · 22.12.2026 13:09 · Тест';
        const sig2 = 'Подготовлено в WORK · 22.12.2026 14:00 · Обновлено';
        const md1 = signDocumentText('# Отчёт\n\nТекст', sig1, '/doc/отчёт.md');
        assert.ok(md1.includes(sig1));
        assert.ok(md1.includes(DOC_SIG_START) && md1.includes(DOC_SIG_END));
        const md2 = signDocumentText(md1, sig2, '/doc/отчёт.md');
        assert.ok(md2.includes(sig2));
        assert.ok(!md2.includes(sig1), 'старая подпись удалена');
        assert.equal(md2.split(DOC_SIG_START).length - 1, 1, 'подпись ровно одна');
        assert.equal(stripDocSignature(md2).trim(), '# Отчёт\n\nТекст');

        const html = signDocumentText('<!DOCTYPE html><html><body><h1>Отчёт</h1></body></html>', sig1, '/doc/отчёт.html');
        assert.match(html, /<footer class="work-doc-signature"/);
        assert.ok(html.indexOf('work-doc-signature') < html.indexOf('</body>'), 'футер вставлен перед </body>');
    });

    it('withPdfSignature добавляет печатный подвал и убирает старую подпись из тела; addSlideSignature подписывает каждый слайд', () => {
        const sig = 'Подготовлено в WORK · 22.12.2026 13:09';
        const html = '<!DOCTYPE html><html><head><style>@page{size:A4}</style></head><body><p>Текст</p></body></html>';
        const out = withPdfSignature(html, sig);
        assert.match(out, /class="work-pdf-signature"/);
        assert.match(out, /@page\{margin-bottom:16mm\}/);
        assert.ok(out.includes(sig));
        const pptx = addSlideSignature({ slideWidth: 960, slideHeight: 540, slides: [{ title: 'A', elements: [] }, { title: 'B', elements: [] }] }, sig);
        assert.ok(pptx.slides.every(s => s.elements.some(e => e.id === 'work_signature' && e.text === sig)));
    });

    it('office-файлы сохраняют подпись в футере/метаданных (.docx, .xlsx, .pptx)', () => {
        const sig = 'Подготовлено в WORK · 22.12.2026 13:09 · Тест';
        const docx = new AdmZip(buildDocumentBuffer({ html: '<p>Текст</p>', signature: sig }));
        assert.equal(JSON.parse(docx.readAsText('word/work-doc.json')).signature, sig);

        const xlsx = new AdmZip(buildSpreadsheetBuffer({ sheets: [{ name: 'Лист1', rows: [['A']] }], signature: sig }, 'xlsx'));
        assert.match(xlsx.readAsText('xl/worksheets/sheet1.xml'), /headerFooter/);
        assert.equal(JSON.parse(xlsx.readAsText('xl/work-signature.json')).signature, sig);

        const pptx = new AdmZip(buildPresentationBuffer({
            ...addSlideSignature({ slideWidth: 960, slideHeight: 540, slides: [{ id: 'slide_1', title: 'Слайд', elements: [] }] }, sig),
            signature: sig,
        }));
        const slidesMeta = JSON.parse(pptx.readAsText('ppt/work-slides.json'));
        assert.equal(slidesMeta.signature, sig);
        assert.ok(slidesMeta.slides[0].elements.some(e => e.id === 'work_signature' && e.text === sig));
    });

    it('инструменты write/append/edit подписывают .md и не подписывают служебные readme/ai', async () => {
        const ctx = as(UID);
        const res = await tool('write').run({ path: '/PROJECTS/Org/finance/Отчёт.md', content: '# Итог\n\nТекст отчёта' }, ctx);
        assert.match(res, /создан/);
        const real = res.match(/ (\/[^ ]*?Отчёт\.md)/)?.[1] || ctx.entry.path;
        let text = await tool('read').run({ path: real }, as(UID));
        assert.match(text, /Подготовлено в WORK/);
        assert.match(text, /Харитонов Юрий/);
        await tool('append').run({ path: real, content: '\n\nДополнение' }, as(UID));
        text = await tool('read').run({ path: real }, as(UID));
        assert.match(text, /Дополнение/);
        assert.equal((text.match(/Подготовлено в WORK/g) || []).length, 1, 'подпись не дублируется после append');
        assert.ok(text.lastIndexOf('Подготовлено в WORK') > text.indexOf('Дополнение'), 'подпись остаётся внизу');
        await tool('edit').run({ path: real, old_string: 'Дополнение', new_string: 'Правка' }, as(UID));
        text = await tool('read').run({ path: real }, as(UID));
        assert.match(text, /Правка/);
        assert.equal((text.match(/Подготовлено в WORK/g) || []).length, 1);

        const readme = await tool('write').run({ path: '/PROJECTS/Org/finance/readme.md', content: '# Контракт\nБез подписи.' }, as(UID));
        assert.match(readme, /создан/);
        const rReal = readme.match(/ (\/[^ ]*?readme\.md)/)?.[1] || ctx.entry.path;
        const rText = await tool('read').run({ path: rReal }, as(UID));
        assert.ok(!rText.includes('Подготовлено в WORK'), 'readme.md не подписывается');
    });
});
