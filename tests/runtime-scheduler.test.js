import '../sources/reactor.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeScheduler } from '../sources/modules/agent/runtime-scheduler.js';
import { isAuthErrorMessage, isTransientEngineError } from '../sources/modules/agent/util.js';
import { llmFor } from '../sources/modules/agent/index.js';

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

describe('runtime-scheduler: приоритеты и ресурсы', () => {
    it('interactive выполняется раньше subagent и batch при общей очереди', async () => {
        const s = new RuntimeScheduler({ cloudMax: 1, localSlots: 1 });
        const order = [];
        let release;
        const p1 = s.runLlm('batch', { local: false }, async () => {
            order.push('batch-start');
            await new Promise(r => { release = r; });
            order.push('batch-end');
        });
        await tick(5);
        const p2 = s.runLlm('subagent', { local: false }, async () => { order.push('subagent'); });
        const p3 = s.runLlm('interactive', { local: false }, async () => { order.push('interactive'); });
        await tick(5);
        release();
        await Promise.all([p1, p2, p3]);
        assert.deepEqual(order, ['batch-start', 'batch-end', 'interactive', 'subagent']);
    });

    it('локальный движок: слот резервируется под interactive, пакетные не занимают все KV-слоты', async () => {
        const probe = async () => ({ online: true, queued: 0, usageRatio: 0, busyRegions: 0, kvSlots: 2 });
        const s = new RuntimeScheduler({ engineProbe: probe, localSlots: 2, reserveInteractive: true });
        const meta = { local: true, origin: 'http://127.0.0.1:8731' };
        const order = [];
        let releaseBatch;
        const b1 = s.runLlm('batch', meta, async () => {
            order.push('batch1-start');
            await new Promise(r => { releaseBatch = r; });
            order.push('batch1-end');
        });
        await tick(10);
        // второй batch не стартует: один слот зарезервирован под interactive
        let secondStarted = false;
        const b2 = s.runLlm('batch', meta, async () => { secondStarted = true; order.push('batch2'); });
        await tick(10);
        assert.equal(secondStarted, false, 'batch не должен занимать зарезервированный слот');
        const inter = s.runLlm('interactive', meta, async () => { order.push('interactive'); });
        await tick(10);
        assert.deepEqual(order, ['batch1-start', 'interactive'], 'interactive проходит в зарезервированный слот');
        releaseBatch();
        await Promise.all([b1, b2, inter]);
        assert.equal(secondStarted, true);
    });

    it('batch притормаживает при занятом локальном движке и стартует после освобождения', async () => {
        let busy = true;
        const s = new RuntimeScheduler({
            engineCacheMs: 30,
            engineProbe: async () => ({ online: true, queued: busy ? 1 : 0, usageRatio: busy ? 0.95 : 0.1, busyRegions: 0, kvSlots: 2 }),
        });
        let started = false;
        const p = s.runLlm('batch', { local: true, origin: 'http://127.0.0.1:8731' }, async () => { started = true; });
        await tick(30);
        assert.equal(started, false);
        busy = false;
        await p;
        assert.equal(started, true);
    });

    it('media-limiter держит не больше 2 одновременных операций', async () => {
        const s = new RuntimeScheduler({ mediaConcurrency: 2, resourceProbe: () => ({ pressure: false }) });
        let active = 0;
        let peak = 0;
        await Promise.all(Array.from({ length: 6 }, () => s.withMediaSlot(async () => {
            active++;
            peak = Math.max(peak, active);
            await tick(15);
            active--;
        })));
        assert.equal(peak, 2);
    });

    it('ошибка авторизации не ловится на слове «подключиться», но ловит 401/неверный ключ', () => {
        assert.equal(isAuthErrorMessage('Не удалось подключиться к встроенному движку http://127.0.0.1:8731 по HTTP (read ECONNRESET).'), false);
        assert.equal(isAuthErrorMessage('Встроенный движок оборвал запрос (read ECONNRESET)'), false);
        assert.equal(isAuthErrorMessage('401 unauthorized'), true);
        assert.equal(isAuthErrorMessage('Неверный ключ API'), true);
        assert.equal(isAuthErrorMessage('virtual key required'), true);
        assert.equal(isTransientEngineError('read ECONNRESET'), true);
        assert.equal(isTransientEngineError('LLM stream error 413: payload too large'), true);
    });

    it('адаптер llmFor сохраняет local и priority в запросе к streamChat', async () => {
        let seen = null;
        const prevWork = globalThis.WORK;
        globalThis.WORK = {
            get_item: async () => ({
                init: Promise.resolve(), model: 'm', capabilities: ['chat'], DATA: {},
                async *streamChat(req) { seen = req; yield 'ok'; },
            }),
        };
        try {
            const llm = await llmFor('/MODELS/mock');
            assert.equal(llm.local, true);
            for await (const _ of llm.stream({ messages: [{ role: 'user', content: 'x' }], priority: 'batch' })) { /* collect */ }
            assert.equal(seen.priority, 'batch');
        }
        finally {
            globalThis.WORK = prevWork;
        }
    });
});
