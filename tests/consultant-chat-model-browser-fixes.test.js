/**
 * Регрессии по итогам grill-me (Q1–Q8):
 *  - Консультант: кнопка «Новый сеанс» первая, после переноса в чат панель очищается;
 *  - work-prompt-bar: нет поповера «ИИ недоступен», пилюля показывает имя модели и всегда открывает выбор;
 *  - чат-модели: LLM с vision/tools/effort без тега chat не выпадает из чата, TTS/STT/image отсекаются;
 *  - getAiAvailability не пишет «Модель не готова: Активна (API-ключ настроен)»;
 *  - web_fetch не открывает/не грузит вкладку «Браузер» автоматически;
 *  - 429 Too Many Requests даёт агенту понятную причину с Retry-After;
 *  - ODA не перезагружает iframe с относительным :src при повторном рендере.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function modelItem(id, caps, opts = {}) {
    const pathName = `/MODELS/TestProv/${id}`;
    return {
        id,
        path: pathName,
        DATA: {
            label: id,
            capabilities: caps,
            ...(opts.DATA || {}),
        },
        capabilities: caps,
        aiActive: opts.aiActive ?? true,
        aiStatusReason: opts.aiStatusReason || '',
        init: Promise.resolve(),
        streamChat: async function* () {},
    };
}

describe('Регрессии grill-me: модели, Консультант, браузер и web_fetch', () => {
    it('listAvailableChatModels / isChatCapableModel: LLM без тега chat остаётся в чате, не-чат модальности исключены', async () => {
        await import('../sources/reactor.js');
        const mod = await import('../sources/modules/agent/index.js');
        const prevWork = globalThis.WORK;
        try {
            const qwen = modelItem('Qwen3.8-27B-FP8', ['vision', 'video_input', 'tools', 'functions', 'function_calling', 'effort']);
            const asr = modelItem('Qwen3-ASR', ['stt']);
            const tts = modelItem('Qwen3-TTS', ['tts']);
            const image = modelItem('Z-Image', ['image', 'text-to-image'], { DATA: { modality: 'image' } });
            const provider = {
                id: 'TestProv',
                path: '/MODELS/TestProv',
                DATA: { label: 'TestProv' },
                init: Promise.resolve(),
                items: Promise.resolve([qwen, asr, tts, image]),
            };
            const root = {
                id: 'MODELS',
                path: '/MODELS',
                DATA: { modelsContainer: true },
                init: Promise.resolve(),
                items: Promise.resolve([provider]),
            };
            globalThis.WORK = { get_item: async p => (p === '/MODELS' ? root : null) };
            const list = await mod.listAvailableChatModels();
            assert.deepEqual(list.map(m => m.path), ['/MODELS/TestProv/Qwen3.8-27B-FP8'], 'в списке чат-моделей только LLM');
            assert.equal(list[0].active, true);
            assert.equal(mod.isChatCapableModel(qwen), true, 'LLM с vision/tools/effort без chat');
            assert.equal(mod.isChatCapableModel(asr), false, 'STT не чат-модель');
            assert.equal(mod.isChatCapableModel(tts), false, 'TTS не чат-модель');
            assert.equal(mod.isChatCapableModel(image), false, 'image-модель не чат-модель');
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });

    it('chat-task.isChatModel и node-rules: единое правило классификации (LLM без chat, не-чат модальности)', async () => {
        const { isChatModel } = await import('../$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/chat-task.js');
        assert.equal(isChatModel({ id: 'Qwen3.8 27b', DATA: { model: 'qwen', capabilities: ['vision', 'tools', 'function_calling', 'effort'] } }), true);
        assert.equal(isChatModel({ id: 'Qwen3-ASR', DATA: { capabilities: ['stt'] } }), false);
        assert.equal(isChatModel({ id: 'MusicGen', DATA: { modality: 'music', model: 'm' } }), false);
        const nodeRulesSrc = read('sources/modules/agent/node-rules.js');
        assert.ok(nodeRulesSrc.includes('isChatCapableModel'), 'node-rules использует общий классификатор чат-моделей');
        assert.equal(nodeRulesSrc.includes("caps.includes('chat')"), false, 'устаревший строгий фильтр удалён');
    });

    it('getAiAvailability: не подставляет статус «Активна» в причину «Модель не готова» и игнорирует не-чат модели', async () => {
        await import('../sources/reactor.js');
        const mod = await import('../sources/modules/agent/index.js');
        const prevWork = globalThis.WORK;
        try {
            const inactiveChat = modelItem('OffChat', ['chat'], {
                aiActive: false,
                aiStatusReason: 'Не настроен API-ключ провайдера',
            });
            const asrActive = modelItem('Qwen3-ASR', ['stt'], {
                aiActive: true,
                aiStatusReason: 'Активна (API-ключ настроен)',
            });
            const provider = {
                id: 'TestProv',
                path: '/MODELS/TestProv',
                DATA: { label: 'TestProv' },
                init: Promise.resolve(),
                items: Promise.resolve([inactiveChat, asrActive]),
            };
            const root = {
                id: 'MODELS',
                path: '/MODELS',
                DATA: { modelsContainer: true },
                init: Promise.resolve(),
                items: Promise.resolve([provider]),
            };
            globalThis.WORK = {
                items: Promise.resolve([root]),
                get_item: async p => (p === '/MODELS' ? root : null),
                constructor: { broadcastAiStatusChanged() {} },
            };
            mod.invalidateAiAvailabilityCache({ clearRuntimeError: true });

            const st = await mod.getAiAvailability({});
            assert.equal(st.available, false);
            assert.equal(st.code, 'not_configured');
            assert.match(st.reason, /Не настроен API-ключ провайдера/);
            assert.doesNotMatch(st.reason, /Активна/i, 'активная не-чат модель не должна попадать в причину');

            provider.items = Promise.resolve([asrActive]);
            const onlyNonChat = await mod.getAiAvailability({});
            assert.equal(onlyNonChat.available, false);
            assert.equal(onlyNonChat.code, 'no_models');
            assert.doesNotMatch(onlyNonChat.reason, /Активна/i);
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });

    it('formatFetchHttpError(429): сообщает Retry-After и советует агенту не повторять запросы', async () => {
        await import('../sources/reactor.js');
        const { formatFetchHttpError } = await import('../sources/modules/agent/tools/services.js');
        const err = formatFetchHttpError(429, { 'retry-after': '120' });
        assert.match(err.message, /429 Too Many Requests/);
        assert.match(err.message, /Retry-After: 120/);
        assert.match(err.message, /Не повторяй/);
        assert.match(err.message, /browser_open/);
        assert.equal(formatFetchHttpError(502, {}).message, 'HTTP 502');
    });

    it('web_fetch не шлёт browser_state и не запускает прокси-iframe автоматически', () => {
        const src = read('sources/modules/agent/tools/services.js');
        assert.equal(src.includes("field: 'browser_state'"), false, 'web_fetch больше не эмитит browser_state');
        assert.equal(src.includes('ensureProxySession'), false, 'web_fetch не поднимает прокси-сессию браузера');
        assert.ok(src.includes('ctx.entry.browserUrl'), 'ссылка «Страница» остаётся для явного открытия пользователем');
        assert.ok(src.includes('export function formatFetchHttpError'), 'есть обработка HTTP 429');
    });

    it('Консультант: «Новый сеанс» первая кнопка, после переноса в чат сбрасывает панель и голос; поповер удалён', () => {
        const consSrc = read('$server/$folder/lib/consultant/consultant.js');
        const header = consSrc.slice(consSrc.indexOf('<div class="cons-header"'), consSrc.indexOf('<div class="scroller"'));
        const addIdx = header.indexOf('title="Новый сеанс"');
        const voiceIdx = header.indexOf('class="dialog-btn"');
        const chatIdx = header.indexOf('carbon:chat');
        assert.ok(addIdx > 0 && voiceIdx > addIdx && chatIdx > voiceIdx, 'порядок кнопок: Новый сеанс → голос → чат');
        assert.ok(consSrc.includes('_resetAfterHandoff()'), 'есть сброс Консультанта после переноса задачи в чат');
        assert.ok(/openTaskInChat\(\)[\s\S]*if \(hadTask\)\s*this\._resetAfterHandoff\(\)/.test(consSrc), 'openTaskInChat вызывает сброс');
        assert.ok(/this\._voice\?\.disable\(\)[\s\S]*this\.startNewChat\(\)/.test(consSrc), 'сброс выключает голос и очищает сеанс');
        assert.equal(consSrc.includes('openAiStatusPopover'), false, 'вызов поповера удалён');
        assert.equal(consSrc.includes('ИИ недоступен'), false, 'нет текста «ИИ недоступен»');
        assert.ok(consSrc.includes('Выбранная модель недоступна'), 'тост с причиной вместо поповера');
    });

    it('work-prompt-bar: пилюля с названием модели красным и кликом в выбор, без поповера; capabilities содержат chat', () => {
        const barSrc = read('$server/$folder/lib/prompt-bar/prompt-bar.js');
        assert.equal(barSrc.includes('ai-status-popover'), false, 'поповер удалён');
        assert.equal(barSrc.includes('ИИ недоступен'), false, 'подмена текста удалена');
        assert.ok(barSrc.includes('{{modelName}}'), 'в пилюле название выбранной модели');
        assert.ok(barSrc.includes(':ai-error="aiUnavailable"'), 'недоступная модель подсвечивается красным');
        assert.ok(/onModelPillTap\(e\)\s*\{\s*this\.selectModel\(e\);/.test(barSrc), 'клик всегда открывает выборщик моделей');
        const aiClass = read('$server/$folder/$class/$ai/class.js');
        assert.match(aiClass, /list:\s*\['chat',/, 'в METADATA.capabilities добавлен chat');
        const chatSrc = read('$server/$folder/$class/$structure/handlers/pages/form/chat/$handler/class.js');
        assert.ok(chatSrc.includes('activePaths'), '_hydrateModel чата проверяет активность сохранённой модели');
        // Фолбэк чата (дефолт точки → активная/первая модель) — единая цепочка resolveEffectiveModel,
        // без параллельной реализации в чате; выбор активной модели живёт в общем хелпере.
        assert.ok(chatSrc.includes('resolveEffectiveModel'), 'чат переиспользует единую цепочку фолбэка resolveEffectiveModel');
        const modelHelperSrc = read('$server/$folder/lib/user-ai-model.js');
        assert.ok(/active\.find\(m => m\?\.default\) \|\| active\[0\]/.test(modelHelperSrc), 'хелпер выбирает активную модель по умолчанию (дефолтная среди активных → первая активная)');
    });

    it('ODA и microchat-browser: защита iframe.src от повторной перезагрузки и сохранение proxyUrl при SPA-навигации', () => {
        const odaSrc = read('oda/oda.js');
        assert.ok(odaSrc.includes('samePdpPropValue'), 'ODA сравнивает URL-свойства перед присваиванием');
        assert.ok(odaSrc.includes('new URL(next, base).href'), 'относительный URL сравнивается с абсолютным свойством DOM');
        assert.ok(/else if \(!samePdpPropValue\(target, p, value\)\)/.test(odaSrc), 'set-ловушка использует сравнение URL');
        const browserSrc = read('$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/browser.js');
        assert.ok(browserSrc.includes('work:browser-nav'), 'browser.js обрабатывает SPA-навигацию');
        assert.ok(browserSrc.includes('if (prev.proxyUrl)') && browserSrc.includes('proxyUrl: prev.proxyUrl'), 'proxyUrl сохраняется при обновлении URL и не пускает состояние без proxyUrl');
        assert.ok(read('$server/$folder/$file/$task/handlers/pages/form/file/$handler/ui/docs.js').includes('HTML-вызовы web_fetch не считаются браузером'));
    });
});
