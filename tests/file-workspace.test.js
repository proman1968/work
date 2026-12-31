/**
 * Серверные признаки файлов для универсального редактора и группы нижних вкладок:
 * isTextFile / editorMode / workspaceGroup, канонический файл-вид и группа проекта.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
await import(pathToFileURL(path.join(ROOT, 'sources/reactor.js')).href);
const { $server } = await import(pathToFileURL(path.join(ROOT, 'sources/server/server.js')).href);
const { createDemoWorkRoot } = await import(pathToFileURL(path.join(ROOT, 'tests/helpers/demo-org.js')).href);
const tmpRoot = createDemoWorkRoot(['Маслоторг']);
const prevCwd = process.cwd();
process.chdir(tmpRoot);
globalThis.WORK = new $server();
await WORK.init;

describe('файлы: универсальный редактор и группы нижних вкладок', () => {
    it('info текстовых файлов отдаёт isTextFile, editorMode, workspaceGroup и lastModified', async () => {
        const js = await WORK.get_item('/sources/host/auto-updater.js');
        const jsInfo = await js.info({ role: 'BOSS' });
        assert.equal(jsInfo.isTextFile, true, '.js — текстовый файл');
        assert.equal(jsInfo.editorMode, 'javascript', 'для .js включается подсветка javascript');
        assert.equal(jsInfo.workspaceGroup?.key, 'files', '.js попадает в группу Файлы');
        assert.equal(jsInfo.workspaceGroup?.label, 'Файлы', 'подпись группы Файлы из метаданных');
        assert.equal(jsInfo.workspaceGroup?.icon, 'carbon:document-multiple-01', 'иконка группы Файлы из метаданных');
        assert.equal(jsInfo.workspaceGroup?.order, 50, 'группа Файлы идёт после Структуры, Данных, Плагинов и Моделей');
        assert.deepEqual(jsInfo.workspaceStack, { key: 'file:js', label: 'Файлы .js', icon: 'files-color:s-js' }, 'стек файла строго по расширению');
        assert.equal(jsInfo.opensInBottomTabs, true, 'файл открывается в нижней вкладке проводника');
        assert.equal(typeof jsInfo.lastModified, 'number', 'lastModified отдаётся для проверки конфликтов сохранения');
        assert.equal(typeof js.can_write, 'function', 'у файла есть проверка права записи can_write');

        const json = await WORK.get_item('/package.json');
        const jsonInfo = await json.info({ role: 'BOSS' });
        assert.equal(jsonInfo.isTextFile, true, '.json — текстовый файл');
        assert.equal(jsonInfo.editorMode, 'json', 'для .json включается подсветка json');
        assert.equal(jsonInfo.workspaceStack?.key, 'file:json', '.json — отдельный стек file:json');
        assert.equal(jsonInfo.workspaceStack?.label, 'Файлы .json', 'подпись стека файлов .json');

        const txt = await WORK.get_item('/scripts/dev-server.ps1');
        const txtInfo = await txt.info({ role: 'BOSS' });
        assert.equal(txtInfo.isTextFile, true, '.ps1 — текстовый файл');
        assert.equal(txtInfo.editorMode, 'text', 'неизвестный текстовый тип — режим text');
        assert.equal(txtInfo.workspaceStack?.key, 'file:ps1', '.ps1 — отдельный стек file:ps1');
    });

    it('двоичные файлы не отправляются в текстовый редактор', async () => {
        const png = await WORK.get_item('/sources/odant.png');
        const info = await png.info({ role: 'BOSS' });
        assert.equal(info.isTextFile, false, '.png — не текстовый файл');
        assert.equal(info.editorMode, '', 'режим редактора для двоичного файла пустой');
        assert.equal(info.workspaceGroup?.key, 'files', '.png всё равно в группе Файлы');
        assert.equal(info.mediaKind, 'image', 'mediaKind остаётся метаданными типа');
        assert.equal(info.workspaceStack?.key, 'file:png', 'стек файлов строится по расширению, а не по mediaKind');
        assert.equal(info.workspaceStack?.label, 'Файлы .png', 'подпись стека .png');
    });

    it('.js и .json используют единый файловый вид (edit), а проект попадает в группу structure', async () => {
        const js = await WORK.get_item('/sources/host/auto-updater.js');
        const views = await js.handlers({ path: '//form', role: 'BOSS' });
        const fileView = (views?.items || []).find(v => v.id === 'file');
        assert.ok(fileView, 'у .js есть представление file');
        assert.equal(fileView.default, true, 'представление file — основное');
        assert.match(String(fileView.label || ''), /edit \(js\)/i, 'текстовый .js помечен как редактируемый');

        const project = await WORK.get_item('/PROJECTS/Маслоторг');
        const projectInfo = await project.info({ role: 'BOSS' });
        assert.equal(projectInfo.workspaceGroup?.key, 'structure', 'проект попадает в группу Структура');
        assert.equal(projectInfo.workspaceGroup?.label, 'Структура', 'подпись группы Структура из метаданных');
        assert.equal(projectInfo.workspaceGroup?.icon, 'odant:structure', 'иконка группы Структура из метаданных');
        assert.equal(projectInfo.workspaceGroup?.order, 10, 'Структура — первая группа полосы');
        assert.equal(projectInfo.workspaceStack?.key, 'type:$project', 'стек проектов по системному типу');
        assert.equal(projectInfo.workspaceStack?.label, 'Проекты', 'подпись стека из workspaceStackLabel');
        assert.equal(projectInfo.workspaceStack?.icon, 'carbon:rocket', 'иконка стека из workspaceStackIcon, а не из иконки конкретного проекта');
    });

    it('workspaceStack: данные собираются по общему корневому $data-классу, остальные — по типу', async () => {
        const regRoot = await WORK.get_item('/PLUGINS/Accounting/REGISTER');
        const regRootInfo = await regRoot.info({ role: 'BOSS' });
        const acc51 = await WORK.get_item('/PLUGINS/Accounting/REGISTER/51');
        const acc51Info = await acc51.info({ role: 'BOSS' });
        const acc60 = await WORK.get_item('/PLUGINS/Accounting/REGISTER/60');
        const acc60Info = await acc60.info({ role: 'BOSS' });
        assert.equal(acc51Info.workspaceGroup?.key, 'data', 'счёт в группе Данные');
        assert.equal(acc51Info.workspaceGroup?.icon, 'carbon:data-table', 'иконка группы Данные из метаданных');
        assert.equal(acc51Info.workspaceGroup?.order, 20, 'Данные идут сразу после Структуры');
        assert.equal(regRootInfo.workspaceStack?.key, 'data:/PLUGINS/Accounting/REGISTER', 'корневой журнал — корень ветки данных');
        assert.equal(acc51Info.workspaceStack?.key, regRootInfo.workspaceStack?.key, 'счёт 51 наследует корень журнала');
        assert.equal(acc60Info.workspaceStack?.key, regRootInfo.workspaceStack?.key, 'счёт 60 наследует тот же корень');
        assert.equal(acc51Info.workspaceStack?.label, 'Журнал проводок', 'подпись стека — название корневого класса');
        assert.equal(acc51Info.workspaceStack?.icon, 'lineawesome:journal-whills-solid', 'иконка корневого класса');

        const nom = await WORK.get_item('/PLUGINS/Accounting/CATALOGS/Номенклатура');
        const nomInfo = await nom.info({ role: 'BOSS' });
        assert.equal(nomInfo.workspaceStack?.key, 'data:/PLUGINS/Accounting/CATALOGS', 'вложенный справочник наследует корневой CATALOGS');
        assert.equal(nomInfo.workspaceStack?.label, 'Справочники', 'подпись стека — корневой класс CATALOGS');
        const otherCatalog = await WORK.get_item('/PLUGINS/Accounting/CATALOGS');
        assert.equal((await otherCatalog.info({ role: 'BOSS' }))?.workspaceStack?.key, nomInfo.workspaceStack?.key, 'сам корневой класс и подкласс в одном стеке');

        const op = await WORK.get_item('/PLUGINS/Accounting/OPERATIONS/Поступление товара');
        const opInfo = await op.info({ role: 'BOSS' });
        assert.equal(opInfo.workspaceStack?.key, 'data:/PLUGINS/Accounting/OPERATIONS', 'операция наследует корень OPERATIONS');
        assert.equal(opInfo.workspaceStack?.label, 'Операции', 'подпись стека — корневой класс OPERATIONS');

        const role = await WORK.get_item('/PROJECTS/Маслоторг/Бухгалтерия').catch(() => null);
        const plugin = await WORK.get_item('/PLUGINS/Accounting');
        const pluginInfo = await plugin.info({ role: 'BOSS' });
        assert.equal(pluginInfo.workspaceGroup?.key, 'plugins', 'плагин попадает в группу Плагины');
        assert.equal(pluginInfo.workspaceGroup?.label, 'Плагины', 'подпись группы Плагины');
        assert.equal(pluginInfo.workspaceGroup?.icon, 'odant:module', 'иконка группы Плагины из метаданных');
        assert.equal(pluginInfo.workspaceGroup?.order, 30, 'Плагины идут после Данных');
        assert.equal(pluginInfo.workspaceStack?.key, 'type:$plugin', 'стек плагинов по системному типу');
        assert.equal(pluginInfo.workspaceStack?.label, 'Плагины', 'подпись стека плагинов');
        if (role) {
            const roleInfo = await role.info({ role: 'BOSS' });
            assert.equal(roleInfo.workspaceGroup?.key, 'structure', 'роль наследует группу Структура');
            assert.equal(roleInfo.workspaceStack?.key, 'type:$role', 'стек ролей по типу');
            assert.equal(roleInfo.workspaceStack?.label, 'Роли', 'подпись стека ролей');
        }
    });

    it('.task: label узла — title задачи; фолбэк «Задача от <дата>» без UID; не-задачи не затронуты', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const proj = await WORK.get_item('/PROJECTS/Маслоторг');
        const baseDir = proj.real_dir || proj.dir;
        const withTitle = '1793110507596.WORK.task';
        const noTitle = '1793110507597.WORK.task';
        const shot = '1793110507598.WORK.png';
        fs.writeFileSync(path.join(baseDir, withTitle), JSON.stringify({ type: 'task', version: 2, title: 'Сверка НДС за квартал', items: [], status: 'idle' }), 'utf8');
        fs.writeFileSync(path.join(baseDir, noTitle), JSON.stringify({ type: 'task', version: 2, items: [], status: 'idle' }), 'utf8');
        fs.writeFileSync(path.join(baseDir, shot), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        proj.reset?.();
        try {
            const t = await WORK.get_item('/PROJECTS/Маслоторг/' + withTitle);
            const info = await t.info({ role: 'BOSS' });
            assert.equal(info.label, 'Сверка НДС за квартал', 'label .task = title задачи');
            assert.equal(info.title, 'Сверка НДС за квартал', 'title отдаётся наружу');
            const t2 = await WORK.get_item('/PROJECTS/Маслоторг/' + noTitle);
            const info2 = await t2.info({ role: 'BOSS' });
            assert.match(info2.label, /^Задача от \d{2}\.\d{2}\.\d{4}$/, 'пустой title → «Задача от <дата>»');
            assert.ok(!info2.label.includes('WORK'), 'UID не выводится в лейбле .task');
            // Не-задача (дат-файл .png): label остаётся сырым id, .task-переопределение её не трогает.
            const s = await WORK.get_item('/PROJECTS/Маслоторг/' + shot);
            const sInfo = await s.info({ role: 'BOSS' });
            assert.equal(sInfo.label, shot, 'дат-файл не-задача не затронут (label = id, форматируется на клиенте)');
            assert.ok(!String(sInfo.label).startsWith('Задача от'), 'не-задача не получает task-фолбэк');
        }
        finally {
            for (const f of [withTitle, noTitle, shot])
                fs.rmSync(path.join(baseDir, f), { force: true });
            proj.reset?.();
        }
    });

    it('.task info(): кэш label по mtime — повторный info не читает тело; set_task_title инвалидирует кэш (D1)', async () => {
        const fs = await import('node:fs');
        const path = await import('node:path');
        const { setTaskTitle } = await import(pathToFileURL(path.join(ROOT, 'sources/modules/agent/session.js')).href);
        const proj = await WORK.get_item('/PROJECTS/Маслоторг');
        const baseDir = proj.real_dir || proj.dir;
        const fname = '1793110507600.WORK.task';
        fs.writeFileSync(path.join(baseDir, fname), JSON.stringify({ type: 'task', version: 2, title: 'Исходный заголовок', items: [], status: 'idle' }), 'utf8');
        proj.reset?.();
        try {
            const t = await WORK.get_item('/PROJECTS/Маслоторг/' + fname);
            let loads = 0;
            const origLoad = t.load.bind(t);
            t.load = async (p) => { loads++; return origLoad(p); };
            const i1 = await t.info({ role: 'BOSS' });
            assert.equal(i1.label, 'Исходный заголовок', 'первый info отдаёт title');
            assert.equal(loads, 1, 'первый info читает тело один раз');
            const i2 = await t.info({ role: 'BOSS' });
            assert.equal(i2.label, 'Исходный заголовок', 'повторный info отдаёт тот же title');
            assert.equal(loads, 1, 'повторный info берёт label из кэша — тело не читается заново');
            // set_task_title пишет тело на диск (mtime меняется) — кэш обязан инвалидироваться.
            const r = await setTaskTitle(t, 'Обновлённый заголовок', { uid: 'WORK' }, { byAgent: false, manual: true });
            assert.equal(r.ok, true, 'set_task_title выполнен');
            const i3 = await t.info({ role: 'BOSS' });
            assert.equal(i3.label, 'Обновлённый заголовок', 'после set_task_title info отдаёт свежий title');
        }
        finally {
            fs.rmSync(path.join(baseDir, fname), { force: true });
            proj.reset?.();
        }
    });
});

process.chdir(prevCwd);
