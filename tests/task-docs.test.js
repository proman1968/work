/**
 * Правая панель задачи (доки): единый список файлов и использование компьютера (ui/docs.js, чистые функции).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { collectDocs, taskFiles, computerUse, browserUse, realPathOfSnapshot, activityOf } from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/docs.js';
import { toolMeta, fileUrl } from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/util.js';
import { segmentsOf } from '../$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/segments.js';

const snap = (path, day, ts, uid = 'U1') => {
    const parts = path.split('/');
    const name = parts.pop();
    return parts.join('/') + '/.' + name + '/history/' + day + '/' + ts + '.' + uid + '.' + name.split('.').pop();
};
const tool = (name, extra = {}) => ({ id: name + Math.random(), name, status: 'ok', ...extra });
const turn = (time, tools) => ({ id: 'a' + time, type: 'assistant', time, tools });

describe('taskFiles: все файлы задачи одним списком', () => {
    it('вложения человека, созданные агентом файлы и PDF — вместе, по времени', () => {
        const items = [
            { id: 'u1', type: 'user', time: 100, content: 'сделай', attachments: [{ path: snap('/USERS/U1/up/данные.xlsx', '2026-10-08', 90), name: 'данные.xlsx' }] },
            turn(200, [
                tool('write', { path: '/BASE/Отчёты/отчёт.html', snapshot: snap('/BASE/Отчёты/отчёт.html', '2026-10-08', 150) }),
                tool('export_pdf', { path: '/BASE/Отчёты/отчёт.pdf', snapshot: snap('/BASE/Отчёты/отчёт.pdf', '2026-10-08', 160) }),
            ]),
        ];
        const files = taskFiles(items);
        assert.deepEqual(files.map(f => f.title), ['данные.xlsx', 'отчёт.html', 'отчёт.pdf']);
        assert.deepEqual(files.map(f => f.source), ['user', 'agent', 'agent']);
        assert.deepEqual(files.map(f => f.ext), ['xlsx', 'html', 'pdf']);
        assert.equal(files[2].icon, 'carbon:document-pdf');
        assert.equal(files[0].icon, 'carbon:table');
        assert.equal(files[2].path, snap('/BASE/Отчёты/отчёт.pdf', '2026-10-08', 160), 'показывается снимок версии');
        assert.equal(files[2].real, '/BASE/Отчёты/отчёт.pdf');
    });

    it('PDF от export_pdf без t.path всё равно попадает в список (путь выводится из снимка)', () => {
        const items = [turn(10, [tool('export_pdf', { snapshot: snap('/X/Y/doc.pdf', '2026-10-08', 5) })])];
        const [f] = taskFiles(items);
        assert.equal(f.title, 'doc.pdf');
        assert.equal(f.real, '/X/Y/doc.pdf');
    });

    it('правки одного файла — одна плитка с последней версией; разные файлы не склеиваются', () => {
        const p = '/BASE/page.html';
        const items = [
            turn(10, [tool('write', { path: p, snapshot: snap(p, 'd', 1) })]),
            turn(20, [tool('edit', { path: p, snapshot: snap(p, 'd', 2) }), tool('write', { path: '/BASE/other.md', snapshot: snap('/BASE/other.md', 'd', 3) })]),
            turn(30, [tool('append', { path: p, snapshot: snap(p, 'd', 4) })]),
        ];
        const files = taskFiles(items);
        assert.equal(files.length, 2);
        const page = files.find(f => f.real === p);
        assert.equal(page.path, snap(p, 'd', 4));
        assert.equal(page.time, 30);
    });

    it('субагенты, выгрузка из песочницы и call → save_files', () => {
        const nested = { id: 'x', type: 'assistant', time: 40, tools: [tool('write', { path: '/BASE/sub.md', snapshot: snap('/BASE/sub.md', 'd', 9) })] };
        const items = [turn(50, [
            tool('task', { items: [{ id: 'u', type: 'user' }, nested] }),
            tool('sandbox_export', { snapshot: snap('/BASE/Документы/hello.docx', 'd', 11) }),
            tool('call', { result: JSON.stringify({ includes: [snap('/BASE/Вложения/scan.png', 'd', 12)] }) }),
        ])];
        const titles = taskFiles(items).map(f => f.title);
        assert.ok(titles.includes('sub.md'), 'файл субагента: ' + titles);
        assert.ok(titles.includes('hello.docx'), 'выгрузка из песочницы: ' + titles);
    });

    it('mediaKind из метаданных задаёт иконку медиа для вложений и инструментов', () => {
        const items = [
            { id: 'u1', type: 'user', time: 10, content: 'видео', attachments: [{ path: snap('/BASE/clip.mp4', 'd', 1), name: 'clip.mp4', mediaKind: 'video' }] },
            turn(20, [
                tool('generate_image', { path: '/BASE/pic.png', snapshot: snap('/BASE/pic.png', 'd', 2), mediaKind: 'image' }),
                tool('generate_doc', { snapshot: snap('/BASE/report.pdf', 'd', 3), mediaKind: 'document' }),
            ]),
        ];
        const files = taskFiles(items);
        const clip = files.find(f => f.real === '/BASE/clip.mp4');
        const pic = files.find(f => f.real === '/BASE/pic.png');
        const report = files.find(f => f.real === '/BASE/report.pdf');
        assert.equal(clip?.icon, 'carbon:video');
        assert.equal(clip?.mediaKind, 'video');
        assert.equal(pic?.icon, 'carbon:image');
        assert.equal(pic?.mediaKind, 'image');
        assert.equal(report?.icon, 'carbon:document-pdf');
    });

    it('ошибочные вызовы файлов не создают; опубликованные результаты помечаются и не дублируются', () => {
        const s = snap('/BASE/res.md', 'd', 7);
        const items = [turn(10, [
            tool('write', { path: '/BASE/bad.md', snapshot: snap('/BASE/bad.md', 'd', 1), status: 'error' }),
            tool('write', { path: '/BASE/res.md', snapshot: s }),
        ])];
        const files = taskFiles(items, [{ snapshot: s, title: 'Итог' }, { snapshot: snap('/BASE/only-published.pdf', 'd', 8), title: 'Опубликован', time: 99 }]);
        assert.deepEqual(files.map(f => f.real), ['/BASE/res.md', '/BASE/only-published.pdf']);
        assert.equal(files[0].published, true);
        assert.equal(files[1].published, true);
        assert.equal(files[1].title, 'Опубликован');
    });

    it('пустая лента и мусор — пустой список', () => {
        assert.deepEqual(taskFiles([]), []);
        assert.deepEqual(taskFiles(undefined, undefined), []);
        assert.deepEqual(taskFiles([{ type: 'user', attachments: [null, {}] }]), []);
    });

    it('realPathOfSnapshot: снимок → файл, обычный путь — как есть', () => {
        assert.equal(realPathOfSnapshot(snap('/A/B/c.pdf', 'd', 1)), '/A/B/c.pdf');
        assert.equal(realPathOfSnapshot('/A/B/c.pdf'), '/A/B/c.pdf');
        assert.equal(realPathOfSnapshot(''), '');
    });
});

describe('computerUse: вкладка «Монитор» нужна и после удаления компьютера', () => {
    it('любой компьютерный инструмент (в т.ч. только sandbox_*) — используется; имя — из последнего вызова с name', () => {
        assert.equal(computerUse([]).used, false);
        assert.equal(computerUse([turn(1, [tool('write')])]).used, false);
        const onlySandbox = computerUse([turn(1, [tool('sandbox_exec', { args: { command: 'ls' } })])]);
        assert.equal(onlySandbox.used, true);
        assert.equal(onlySandbox.name, 'main');
        const named = computerUse([turn(1, [tool('computer_status', { args: { name: 'work' } })]), turn(2, [tool('computer_destroy', { args: { name: 'work' } })])]);
        assert.equal(named.name, 'work');
        assert.equal(named.commands.at(-1).label, 'Сбросил песочницу');
    });

    it('скриншоты и команды собираются из ленты, включая субагентов', () => {
        const items = [
            turn(1, [tool('computer_screenshot', { images: [{ url: 'data:image/png;base64,AAA', label: 'экран 1' }] })]),
            turn(2, [tool('task', { items: [turn(3, [tool('computer_action', { args: { action: 'click', x: 10, y: 20 }, images: [{ url: 'data:image/png;base64,BBB' }] })])] })]),
            turn(4, [tool('sandbox_exec', { args: { command: 'echo привет' } })]),
        ];
        const c = computerUse(items);
        assert.equal(c.screens.length, 2);
        assert.equal(c.screens[1].label, 'экран');
        assert.equal(c.commands.length, 3);
        assert.match(c.commands.at(-1).target, /echo привет/);
    });

    it('скриншоты двух форматов: data-URL (старые) и WORK-путь (новые) рендерятся одинаково', () => {
        const shotPath = '/USERS/U1/$user/task/2026-12-27/.1790.U1.task/png/shot-1.png';
        const items = [
            turn(1, [tool('computer_screenshot', { images: [{ url: 'data:image/png;base64,AAA', label: 'старый' }] })]),
            turn(2, [tool('computer_action', { args: { action: 'click', x: 1, y: 2 }, images: [{ path: shotPath, label: 'новый' }] })]),
        ];
        const c = computerUse(items);
        assert.equal(c.screens.length, 2);
        assert.equal(c.screens[0].url, 'data:image/png;base64,AAA', 'старый формат — data-URL как есть');
        assert.equal(c.screens[1].url, fileUrl(shotPath), 'новый формат — URL файла по WORK-пути');
        assert.equal(c.screens[1].label, 'новый');
    });

    it('browserUse: отслеживает только browser_* (web_fetch не открывает браузер автоматически)', () => {
        assert.equal(browserUse([]).used, false);
        const b1 = browserUse([turn(1, [tool('web_fetch', { args: { url: 'https://example.com' }, browserUrl: 'https://example.com/' })])]);
        assert.equal(b1.used, false, 'HTML-вызов web_fetch не считается встроенным браузером');
        const b2 = browserUse([turn(1, [tool('browser_open', { args: { url: 'https://ya.ru/' } })])]);
        assert.equal(b2.used, true);
        assert.equal(b2.url, 'https://ya.ru/');
    });
});

describe('collectDocs: результаты без шума реплик', () => {
    it('collectDocs не превращает длинные ответы/вопросы ассистента в текстовые результаты', () => {
        const longReply = 'Отлично, давай разберём идею:\n\n- Вопрос 1: аудитория и формат\n- Вопрос 2: финансовые показатели\n- Вопрос 3: ключевые клиенты и сроки реализации проекта';
        const items = [
            { id: 'u1', type: 'user', time: 10, content: 'сделай презентацию' },
            { id: 'a1', type: 'assistant', time: 20, durationMs: 500, finish: 'stop', content: longReply, tools: [] },
        ];
        const docs = collectDocs(items, []);
        assert.equal(docs.some(d => String(d.key).startsWith('answer:')), false);
    });
});

describe('activityOf: живой статус при генерации аргументов tool_call', () => {
    it('показывает действие, путь и объём (КБ), даже если до вызова была вводная фраза в content', () => {
        const res = activityOf({
            status: 'running',
            items: [{ id: 'a1', type: 'assistant', content: '' }],
            streams: {
                a1: {
                    content: 'Добавляю логику игры в файл.',
                    tool: { name: 'write', target: '/$server/сапёр.html', chars: 2048 },
                },
            },
        });
        assert.equal(res?.kind, 'tool_stream');
        assert.match(res?.text || '', /Записываю.*\/\$server\/сапёр\.html.*2\.0 КБ/);
    });
});

describe('подписи действий от первого лица, субагенты и скрытие tools_enable', () => {
    it('toolMeta: настоящее время в работе, прошедшее после завершения', () => {
        assert.equal(toolMeta('browser_open', { status: 'running' }).label, 'Открываю сайт');
        assert.equal(toolMeta('browser_open', { status: 'ok' }).label, 'Открыл сайт');
        assert.equal(toolMeta('write', { status: 'pending' }).label, 'Записываю');
        assert.equal(toolMeta('write', { status: 'ok' }).label, 'Записал');
        assert.equal(toolMeta('tools_enable', { status: 'ok' }).label, 'Подключил инструменты');
    });

    it('toolMeta(task): подпись субагента из его метаданных (actionLabel/doneLabel), без английского id', () => {
        const running = { name: 'task', status: 'running', args: { agent: 'web', description: 'Найти закон' }, agentActionLabel: 'Смотрю сайт', agentDoneLabel: 'Посмотрел сайт' };
        const done = { ...running, status: 'ok' };
        assert.equal(toolMeta('task', running).label, 'Смотрю сайт');
        assert.equal(toolMeta('task', done).label, 'Посмотрел сайт');
        assert.equal(toolMeta('unknown_tool_x', { status: 'ok' }).label, 'Выполнил действие');
    });

    it('segmentsOf: tools_enable не попадает в видимую ленту; содержательные вызовы остаются', () => {
        const items = [{ id: 'a1', type: 'assistant', time: 1, content: '', tools: [
            { id: 't1', name: 'tools_enable', status: 'ok', args: { groups: ['connect'] } },
            { id: 't2', name: 'browser_open', status: 'ok', args: { url: 'https://example.com' } },
        ] }];
        const segs = segmentsOf(items);
        const tools = segs.flatMap(s => s.entries || []).map(e => e.tool.name);
        assert.deepEqual(tools, ['browser_open']);
        const onlyHidden = segmentsOf([{ id: 'a2', type: 'assistant', time: 2, content: '', tools: [{ id: 't3', name: 'tools_enable', status: 'ok' }] }]);
        assert.equal(onlyHidden.length, 0, 'пустая группа из одного tools_enable не выводится');
    });
});
