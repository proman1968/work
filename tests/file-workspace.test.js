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
        assert.equal(jsInfo.opensInBottomTabs, true, 'файл открывается в нижней вкладке проводника');
        assert.equal(typeof jsInfo.lastModified, 'number', 'lastModified отдаётся для проверки конфликтов сохранения');
        assert.equal(typeof js.can_write, 'function', 'у файла есть проверка права записи can_write');

        const json = await WORK.get_item('/package.json');
        const jsonInfo = await json.info({ role: 'BOSS' });
        assert.equal(jsonInfo.isTextFile, true, '.json — текстовый файл');
        assert.equal(jsonInfo.editorMode, 'json', 'для .json включается подсветка json');

        const txt = await WORK.get_item('/scripts/dev-server.ps1');
        const txtInfo = await txt.info({ role: 'BOSS' });
        assert.equal(txtInfo.isTextFile, true, '.ps1 — текстовый файл');
        assert.equal(txtInfo.editorMode, 'text', 'неизвестный текстовый тип — режим text');
    });

    it('двоичные файлы не отправляются в текстовый редактор', async () => {
        const png = await WORK.get_item('/sources/odant.png');
        const info = await png.info({ role: 'BOSS' });
        assert.equal(info.isTextFile, false, '.png — не текстовый файл');
        assert.equal(info.editorMode, '', 'режим редактора для двоичного файла пустой');
        assert.equal(info.workspaceGroup?.key, 'files', '.png всё равно в группе Файлы');
    });

    it('.js и .json используют единый файловый вид (edit), а проект попадает в группу projects', async () => {
        const js = await WORK.get_item('/sources/host/auto-updater.js');
        const views = await js.handlers({ path: '//form', role: 'BOSS' });
        const fileView = (views?.items || []).find(v => v.id === 'file');
        assert.ok(fileView, 'у .js есть представление file');
        assert.equal(fileView.default, true, 'представление file — основное');
        assert.match(String(fileView.label || ''), /edit \(js\)/i, 'текстовый .js помечен как редактируемый');

        const project = await WORK.get_item('/PROJECTS/Маслоторг');
        const projectInfo = await project.info({ role: 'BOSS' });
        assert.equal(projectInfo.workspaceGroup?.key, 'projects', 'проект попадает в группу Проекты');
        assert.equal(projectInfo.workspaceGroup?.label, 'Проекты', 'подпись группы Проекты из метаданных');
    });
});

process.chdir(prevCwd);
