/**
 * Общие WORK-ссылки (Q8/Q12):
 *  - каноничный href /путь/~/handlers/pages/form/[?view=...];
 *  - человекочитаемый label с асинхронной подгрузкой info() и обновлением DOM;
 *  - старые документы и ссылки [/USERS/...](/USERS/...);
 *  - безопасный postMessage-мост для пользовательских .html без ослабления sandbox.
 */
import '../sources/reactor.js';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import {
    workHref,
    parseWorkHref,
    parseWorkLinkHref,
    pathOfWorkHref,
    linkifyWork,
    fixWorkMdLinks,
    fixMdHistoryLinks,
    enhanceWorkLinks,
    cachedWorkLabel,
    resolveWorkLabel,
    clearWorkLinkCaches,
    workPathLabel,
    cleanWorkFilePath,
    isWorkPath,
} from '../$server/$folder/lib/work-links.js';
import * as workLinksImpl from '../sources/client/work-links.js';
import { injectWorkLinkBridge, SANDBOX_CSP } from '../sources/host/http-server.js';

const ROOT = path.resolve(import.meta.dirname, '..');

const prevGlobals = {
    CORE: globalThis.CORE,
    WORK: globalThis.WORK,
};

afterEach(() => {
    clearWorkLinkCaches();
    if (prevGlobals.CORE === undefined)
        delete globalThis.CORE;
    else
        globalThis.CORE = prevGlobals.CORE;
    if (prevGlobals.WORK === undefined)
        delete globalThis.WORK;
    else
        globalThis.WORK = prevGlobals.WORK;
});

describe('WORK-ссылки: канонический href и разбор', () => {
    it('workHref строит каноничный адрес формы и сохраняет ?view=', () => {
        assert.equal(workHref('/PROJECTS/Org'), '/PROJECTS/Org/~/handlers/pages/form/');
        assert.equal(workHref('/PROJECTS/Org/'), '/PROJECTS/Org/~/handlers/pages/form/');
        assert.equal(workHref('/PROJECTS/Org?view=system/requisites'), '/PROJECTS/Org/~/handlers/pages/form/?view=system%2Frequisites');
        assert.equal(workHref('/PROJECTS/Org', 'system/requisites'), '/PROJECTS/Org/~/handlers/pages/form/?view=system%2Frequisites');
        assert.equal(workHref('/Документы/Отчёт.docx'), '/%D0%94%D0%BE%D0%BA%D1%83%D0%BC%D0%B5%D0%BD%D1%82%D1%8B/%D0%9E%D1%82%D1%87%D1%91%D1%82.docx/~/handlers/pages/form/');
    });

    it('parseWorkHref/parseWorkLinkHref разбирают канонические и старые ссылки, отклоняют внешние и небезопасные', () => {
        assert.deepEqual(parseWorkHref('/PROJECTS/Org/~/handlers/pages/form/?view=system%2Frequisites'), {
            path: '/PROJECTS/Org', view: 'system/requisites', nav: { view: 'system/requisites' },
        });
        assert.equal(pathOfWorkHref('/PROJECTS/Org/~/handlers/pages/form/'), '/PROJECTS/Org');
        assert.deepEqual(parseWorkLinkHref('/USERS/U1'), { path: '/USERS/U1', view: '', nav: null });
        assert.deepEqual(parseWorkLinkHref('/USERS/U1?view=profile'), { path: '/USERS/U1', view: 'profile', nav: { view: 'profile' } });
        assert.equal(parseWorkLinkHref('https://example.com/USERS/U1'), null);
        assert.equal(parseWorkLinkHref('javascript:alert(1)'), null);
        assert.equal(parseWorkLinkHref('//evil.example/USERS/U1'), null);
        assert.equal(parseWorkLinkHref('/../secret'), null);
        assert.equal(parseWorkLinkHref('просто текст'), null);
        assert.equal(isWorkPath('/USERS/U1'), true);
        assert.equal(isWorkPath('/sources/client.js', true), false);
        assert.equal(cleanWorkFilePath('/USERS/U1/.report.md/history/2026-12-18/1.report.md'), '/USERS/U1/report.md');
    });

    it('linkifyWork и fixWorkMdLinks приводят ссылки (включая старые [/USERS/...]) к каноничному href', () => {
        const old = 'См. [старый документ](/USERS/U1) и [/USERS/U1/doc.md](/USERS/U1/doc.md).';
        const fixed = fixWorkMdLinks(old, '/docs/readme.md');
        assert.ok(fixed.includes('[старый документ](/USERS/U1/~/handlers/pages/form/)'), 'ссылка на узел стала каноничной: ' + fixed);
        assert.ok(fixed.includes('[/USERS/U1/doc.md](/USERS/U1/doc.md/~/handlers/pages/form/)'), 'старая ссылка на файл стала каноничной: ' + fixed);
        assert.equal(fixWorkMdLinks('[/USERS/U1](/USERS/U1)', '/'), '[/USERS/U1](/USERS/U1/~/handlers/pages/form/)', 'старый формат [/USERS/...](/USERS/...) переписан на каноничный href');
        assert.equal(fixWorkMdLinks('[Открыть свойства](/PROJECTS/Org?view=system/requisites)', '/'), '[Открыть свойства](/PROJECTS/Org/~/handlers/pages/form/?view=system%2Frequisites)', 'fixWorkMdLinks сохраняет ?view=');
        assert.equal(fixWorkMdLinks('[Отчёт](report.md?view=system/requisites)', '/docs/readme.md'), '[Отчёт](/docs/report.md/~/handlers/pages/form/?view=system%2Frequisites)', 'относительная ссылка с ?view= сохраняет представление');
        const linked = linkifyWork('Открыть `/PROJECTS/Org` и /PROJECTS/Org?view=system');
        assert.ok(linked.includes('[`/PROJECTS/Org`](/PROJECTS/Org/~/handlers/pages/form/)'), 'путь в бэктиках — WORK-ссылка: ' + linked);
        assert.ok(linked.includes('/PROJECTS/Org/~/handlers/pages/form/?view=system'), 'голый путь с ?view= сохраняет view: ' + linked);
        assert.equal(fixWorkMdLinks('[внешняя](https://example.com/x) [файл](https://example.com/y.pdf)', '/'), '[внешняя](https://example.com/x) [файл](https://example.com/y.pdf)');
    });

    it('workPathLabel и fixMdHistoryLinks дают человекочитаемые подписи файлов и снимков', () => {
        globalThis.CORE = { $item: { ITEMS: { '/USERS/U1': { path: '/USERS/U1', DATA: { label: 'Иван Петров' } } } } };
        assert.equal(workPathLabel('/USERS/U1/doc.md'), 'Иван Петров/doc.md');
        globalThis.CORE.$file = { historyEntryLabel: p => (String(p).includes('/history/') ? 'Снимок от 18.12' : '') };
        const md = '[tech](/USERS/U1/.video.mp4/history/2026-12-18/123.mp4/~/handlers/pages/form/)';
        assert.equal(fixMdHistoryLinks(md), '[Снимок от 18.12](/USERS/U1/.video.mp4/history/2026-12-18/123.mp4/~/handlers/pages/form/)');
    });
});

describe('WORK-ссылки: обновление текста ссылок в DOM', () => {
    it('enhanceWorkLinks канонизирует href и асинхронно подменяет технический текст на label из info()', async () => {
        const calls = [];
        globalThis.CORE = { $item: { ITEMS: {} } };
        globalThis.WORK = {
            async get_item(p, method) {
                calls.push([p, method]);
                if (p === '/USERS/U1')
                    return { path: p, DATA: { label: 'Иван Петров' } };
                return null;
            },
        };
        const { document } = parseHTML('<!doctype html><html><body><div id="root"><a href="/USERS/U1">/USERS/U1</a><a href="/USERS/U1/~/handlers/pages/form/?view=system/requisites">/USERS/U1</a><a href="https://example.com/x">внешняя</a></div></body></html>');
        const root = document.getElementById('root');
        const anchors = [...root.querySelectorAll('a')];
        enhanceWorkLinks(root);
        assert.equal(anchors[0].getAttribute('href'), '/USERS/U1/~/handlers/pages/form/', 'старый href канонизирован');
        assert.equal(anchors[1].getAttribute('href'), '/USERS/U1/~/handlers/pages/form/?view=system%2Frequisites', 'view сохранён');
        assert.equal(anchors[2].getAttribute('href'), 'https://example.com/x', 'внешняя ссылка не тронута');
        await new Promise(r => setTimeout(r, 10));
        assert.equal(anchors[0].textContent, 'Иван Петров', 'текст ссылки стал label из info()');
        assert.equal(anchors[1].textContent, 'Иван Петров', 'дубль ссылки на тот же узел тоже обновлён');
        assert.equal(anchors[2].textContent, 'внешняя');
        assert.deepEqual(calls.filter(c => c[0] === '/USERS/U1'), [['/USERS/U1', 'info']], 'info() запрошен один раз (pending dedupe)');
        assert.equal(cachedWorkLabel('/USERS/U1'), 'Иван Петров');
        assert.equal(await resolveWorkLabel('/USERS/U1'), 'Иван Петров');
    });

    it('enhanceWorkLinks берёт label из кэша без сетевого запроса и поддерживает [/USERS/...](/USERS/...)', async () => {
        let fetched = 0;
        globalThis.CORE = {
            $item: { ITEMS: { '/PROJECTS/Org': { path: '/PROJECTS/Org', DATA: { label: 'Моя организация' } } } },
        };
        globalThis.WORK = { async get_item() { fetched++; return null; } };
        const md = fixWorkMdLinks('[/USERS/U1](/PROJECTS/Org)', '/docs/readme.md');
        assert.equal(md, '[/USERS/U1](/PROJECTS/Org/~/handlers/pages/form/)');
        const { document } = parseHTML('<!doctype html><html><body><div id="root"><a href="/PROJECTS/Org/~/handlers/pages/form/">/PROJECTS/Org</a></div></body></html>');
        const root = document.getElementById('root');
        const a = root.querySelector('a');
        enhanceWorkLinks(root);
        assert.equal(a.textContent, 'Моя организация', 'подпись из кэша применена синхронно');
        assert.equal(fetched, 0, 'info() не вызывался при наличии кэша');
    });

    it('enhanceWorkLinks подменяет сырое имя файла .task на title задачи (label узла)', async () => {
        const taskPath = '/PROJECTS/Org/task/2026-12-28/1793110507596.U1.task';
        globalThis.CORE = { $item: { ITEMS: {} } };
        globalThis.WORK = {
            async get_item(p) {
                if (p === taskPath)
                    return { id: '1793110507596.U1.task', path: taskPath, ext: 'task', DATA: { label: 'Сверка НДС за квартал' } };
                return null;
            },
        };
        const { document } = parseHTML(`<!doctype html><html><body><div id="root"><a href="${taskPath}/~/handlers/pages/form/">${taskPath}</a></div></body></html>`);
        const root = document.getElementById('root');
        const a = root.querySelector('a');
        enhanceWorkLinks(root);
        await new Promise(r => setTimeout(r, 10));
        assert.equal(a.textContent, 'Сверка НДС за квартал', 'ссылка на .task показывает title задачи, а не имя файла <time>.<uid>.task');
        assert.ok(!a.textContent.includes('U1'), 'UID не выводится в подписи ссылки');
    });
});

describe('WORK-ссылки: безопасный postMessage-мост для пользовательских .html', () => {
    it('injectWorkLinkBridge вставляет один скрипт перед </body> и не ослабляет sandbox', () => {
        const html = injectWorkLinkBridge('<!doctype html><html><body><h1>Отчёт</h1></body></html>');
        assert.match(html, /<script data-work-link-bridge="1">/);
        assert.ok(html.toLowerCase().lastIndexOf('data-work-link-bridge') < html.toLowerCase().lastIndexOf('</body>'));
        assert.equal(injectWorkLinkBridge(html), html, 'повторная инъекция не дублирует мост');
        assert.match(SANDBOX_CSP, /^sandbox allow-scripts/);
        assert.doesNotMatch(SANDBOX_CSP, /allow-same-origin|allow-top-navigation/);
    });

    it('скрипт моста валидирует WORK-путь: шлёт work:open-link для своих ссылок и игнорирует внешние/опасные', () => {
        const html = injectWorkLinkBridge('<!doctype html><html><body><a href="/USERS/U1">U1</a></body></html>');
        const m = html.match(/<script data-work-link-bridge="1">([\s\S]*?)<\/script>/);
        assert.ok(m, 'скрипт моста извлечён');
        const listeners = {};
        const posted = [];
        const doc = {
            baseURI: 'http://localhost/PROJECTS/Org/report.html',
            addEventListener(type, fn) { listeners[type] = fn; },
        };
        const win = { parent: { postMessage(msg, origin) { posted.push({ msg, origin }); } } };
        const loc = { href: doc.baseURI };
        new Function('window', 'document', 'location', m[1])(win, doc, loc);
        assert.equal(typeof listeners.click, 'function', 'обработчик кликов зарегистрирован');

        const click = href => {
            let prevented = false;
            let stopped = false;
            const ev = {
                target: { closest: sel => (sel === 'a[href]' ? { getAttribute: name => (name === 'href' ? href : null) } : null) },
                preventDefault() { prevented = true; },
                stopPropagation() { stopped = true; },
            };
            listeners.click(ev);
            return { prevented, stopped };
        };

        let res = click('/USERS/U1');
        assert.equal(res.prevented, true);
        assert.equal(res.stopped, true);
        assert.equal(posted.length, 1);
        assert.equal(posted[0].origin, '*');
        assert.deepEqual(posted[0].msg, { type: 'work:open-link', href: '/USERS/U1', path: '/USERS/U1', view: '' });

        res = click('/USERS/U1/~/handlers/pages/form/?view=system%2Frequisites');
        assert.equal(res.prevented, true);
        assert.equal(posted.at(-1).msg.path, '/USERS/U1');
        assert.equal(posted.at(-1).msg.view, 'system/requisites');

        const before = posted.length;
        for (const bad of ['https://evil.example/USERS/U1', 'javascript:alert(1)', '/../secret', '/']) {
            res = click(bad);
            assert.equal(res.prevented, false, 'опасная/чужая ссылка не перехватывается: ' + bad);
        }
        assert.equal(posted.length, before, 'мост ничего не отправил для невалидных ссылок');
    });
});

describe('WORK-ссылки: промпт Консультанта передаёт label/тип/путь раздельно', () => {
    it('форма и Консультант формируют контекст с отдельными полями label/тип/путь', () => {
        const formSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/handlers/pages/form/$handler/class.js'), 'utf-8');
        assert.match(formSrc, /label: «\$\{label\}»; тип: \$\{type \|\| 'не указан'\}; путь: \$\{path\}/);
        const consSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/consultant/consultant.js'), 'utf-8');
        assert.match(consSrc, /label: «\$\{ctx\.label \|\| ctx\.path \|\| ''\}»; тип: \$\{ctx\.type \|\| 'не указан'\}; путь: \$\{ctx\.path \|\| '\/'\}/);
    });
});

describe('WORK-ссылки: браузерные импорты работают из слоевых URL (/<узел>/~/lib/…)', () => {
    it('точка подключения lib/work-links.js реэкспортирует весь модуль sources/client/work-links.js', async () => {
        const wrapper = await import('../$server/$folder/lib/work-links.js');
        assert.deepEqual(Object.keys(wrapper).sort(), Object.keys(workLinksImpl).sort());
    });

    it('клиентские модули дерева не используют статические относительные ../ импорты к work-links/open-tab/sources', () => {
        const root = path.join(ROOT, '$server', '$folder');
        const bad = [];
        const walk = dir => {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, ent.name);
                if (ent.isDirectory()) {
                    walk(full);
                    continue;
                }
                if (!ent.name.endsWith('.js'))
                    continue;
                const rel = path.relative(ROOT, full).replace(/\\/g, '/');
                const src = fs.readFileSync(full, 'utf-8');
                const staticRe = /^\s*(?:import|export)\s+(?:[^'"]*?\bfrom\s+)?['"]([^'"]+)['"]/gm;
                for (const m of src.matchAll(staticRe)) {
                    const spec = m[1];
                    if (!spec.startsWith('../'))
                        continue;
                    if (/(?:^|\/)(?:work-links|open-tab)\.js$/.test(spec) || /(?:^|\/)sources\//.test(spec))
                        bad.push(`${rel}: ${spec}`);
                }
            }
        };
        walk(root);
        assert.deepEqual(bad, [], 'относительные импорты ломаются на ~-слоях: ' + bad.join('; '));
    });

    it('chat-item, превью .task/.md/.html и UI задачи подключают work-links абсолютным путём /~/lib/work-links.js', () => {
        for (const rel of [
            '$server/$folder/lib/chat-item/chat-item.js',
            '$server/$folder/$file/$task/handlers/preview/$handler/preview.js',
            '$server/$folder/$file/$md/handlers/preview/$handler/preview.js',
            '$server/$folder/$file/$html/handlers/preview/$handler/preview.js',
            '$server/$folder/$file/$md/handlers/pages/form/file/$handler/class.js',
            '$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/util.js',
        ]) {
            const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
            assert.ok(src.includes("'/~/lib/work-links.js'"), `${rel}: нет абсолютного импорта /~/lib/work-links.js`);
            assert.ok(!/^\s*import\s+[^\n]*from\s+['"]\.\.\//m.test(src), `${rel}: остался статический относительный ../ импорт`);
        }
    });
});
