/**
 * Комплексные проверки:
 *  - П. 1: суб-форма (work-subview-container) в buildConsultantContext;
 *  - П. 2 и 3: модальная work-form не портит window.execute и openTaskInChat работает;
 *  - П. 5: дефолт 128000 токенов, словарь свойств $ai в describeClass, понятный ответ на картинку без vision,
 *          подсказка Маркетплейса (/PLUGINS) в web_search без хардкода DuckDuckGo.
 */
import '../sources/reactor.js';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { $server } from '../sources/server/server.js';
import { llmFor } from '../sources/modules/agent/index.js';
import { workTools } from '../sources/modules/agent/tools/work.js';
import { webTools } from '../sources/modules/agent/tools/services.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Консультант (суб-формы, модалки, openTaskInChat) и ускорение агента', () => {
    let tmp, prevCwd;

    function write(rel, content) {
        const full = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf-8');
    }

    before(async () => {
        prevCwd = process.cwd();
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-cons-fix-'));
        write('$server/class.js', `export default { label: 'WORK' }`);
        write('$server/$folder/class.js', `export default {}`);
        write('$server/$folder/$class/class.js', `export default {}`);
        write('$server/$folder/$file/class.js', `export default {}`);
        fs.cpSync(path.join(ROOT, '$server/$folder/$class/$ai'), path.join(tmp, '$server/$folder/$class/$ai'), { recursive: true });
        fs.cpSync(path.join(ROOT, '$server/$folder/$class/$provider'), path.join(tmp, '$server/$folder/$class/$provider'), { recursive: true });
        write('MODELS/$domain/class.js', `export default { label: 'Модели' }`);
        write('MODELS/odant/$provider/class.js', `export default { label: 'odant', protocol: 'openai', baseUrl: 'https://models.odant.org/v1/chat/completions' }`);
        write('MODELS/odant/qwen/$ai/class.js', `export default { label: 'Qwen3.8-27B-FP8', model: 'vllm/qwen' }`);
        write('USERS/U1/$user/task/2026-12-15/1.task', '{}');
        write('USERS/U1/$user/task/2026-12-15/shot.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]));
        process.chdir(tmp);
        globalThis.WORK = new $server();
    });

    after(async () => {
        process.chdir(prevCwd);
        await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    });

    it('дефолт contextTokens при пустом maxTokens равен 128000', async () => {
        const llm = await llmFor('/MODELS/odant/qwen');
        assert.equal(llm.contextTokens, 128000);
        assert.equal(llm.vision, false);
    });

    it('read на $ai отдаёт словарь допустимых значений capabilities/efforts/effort', async () => {
        const readTool = workTools.find(t => t.name === 'read');
        const out = await readTool.run({ path: '/MODELS/odant/qwen' }, { place: WORK, session: { uid: 'U1' } });
        assert.match(out, /capabilities «Возможности»/);
        assert.match(out, /допустимо: \[[^\]]*vision[^\]]*\]/);
        assert.match(out, /efforts «Уровни рассуждений»/);
        assert.match(out, /допустимо: \[[^\]]*xhigh[^\]]*\]/);
    });

    it('read картинки без vision не падает с «не удалось извлечь текст», а объясняет причину', async () => {
        const readTool = workTools.find(t => t.name === 'read');
        const out = await readTool.run(
            { path: '/USERS/U1/$user/task/2026-12-15/shot.png' },
            { place: WORK, session: { uid: 'U1' }, llm: { name: '/MODELS/odant/qwen', vision: false } }
        );
        assert.equal(typeof out, 'string');
        assert.match(out, /не имеет возможности vision/i);
    });

    it('web_search без поисковых плагинов подсказывает Маркетплейс (/PLUGINS) и browser_open без хардкода DuckDuckGo', async () => {
        const ws = webTools.find(t => t.name === 'web_search');
        await assert.rejects(
            () => ws.run({ query: 'Qwen3.8' }, { place: WORK, session: { uid: 'U1' } }),
            err => {
                assert.match(err.message, /marketplace_catalog/);
                assert.match(err.message, /browser_open/);
                assert.doesNotMatch(err.message, /DuckDuckGo/i);
                return true;
            }
        );
    });

    it('форма и консультант: subview в buildConsultantContext, защита window.execute при modal, fallback openTaskInChat', () => {
        const formSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/handlers/pages/form/$handler/class.js'), 'utf-8');
        const consSrc = fs.readFileSync(path.join(ROOT, '$server/$folder/lib/consultant/consultant.js'), 'utf-8');
        assert.match(formSrc, /work-subview-container[\s\S]*getConsultantContext\(\)/);
        assert.match(formSrc, /const viewId = \[baseViewId, \.\.\.subViews\.map\(s => s\.id\)/);
        assert.match(formSrc, /const isModal = Boolean\(this\.modal \|\| this\.hasAttribute\?\.\('modal'\)\);\s*if \(!isModal\)/);
        assert.match(consSrc, /async openTaskInChat\(\)[\s\S]*WORK\?\.DATA\?\.users/);
    });
});
