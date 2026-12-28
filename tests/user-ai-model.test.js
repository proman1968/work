/**
 * Эффективная чат-модель с фолбэком (ветка F, 1.0.280):
 * resolveEffectiveModel — порядок model → предпочтение пользователя → agent_default_model → активная/первая.
 * Дефект: форма задачи показывала «Модель не выбрана», хотя модель привязана к пользователю/системе.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEffectiveModel, normalizeModelPath } from '../$server/$folder/lib/user-ai-model.js';

const prevWork = globalThis.WORK;
afterEach(() => {
    if (prevWork === undefined) delete globalThis.WORK;
    else globalThis.WORK = prevWork;
});

const MODELS = [
    { path: '/MODELS/ProvA/model-x', active: true, default: true },
    { path: '/MODELS/ProvA/model-y', active: true },
    { path: '/MODELS/ProvB/model-z', active: false },
];

function mockWork({ preferred = '', defaultModel = '', chatModels = MODELS } = {}) {
    globalThis.WORK = {
        uid: 'U1',
        userSettings: { aiModel: preferred },
        async fetch(path, method) {
            if (method === 'agent_chat_models') return chatModels;
            if (method === 'agent_default_model') return defaultModel;
            return null;
        },
    };
}

describe('resolveEffectiveModel: порядок фолбэка эффективной модели', () => {
    it('явная валидная модель приоритетнее предпочтения и дефолта', async () => {
        mockWork({ preferred: '/MODELS/ProvA/model-y', defaultModel: '/MODELS/ProvA/model-x' });
        const m = await resolveEffectiveModel({ model: '/MODELS/ProvA/model-y', nodePath: '/PROJECTS/Org' });
        assert.equal(m, '/MODELS/ProvA/model-y');
    });

    it('без явной модели — предпочитаемая модель пользователя', async () => {
        mockWork({ preferred: '/MODELS/ProvA/model-y', defaultModel: '/MODELS/ProvA/model-x' });
        const m = await resolveEffectiveModel({ model: '', nodePath: '/PROJECTS/Org' });
        assert.equal(m, '/MODELS/ProvA/model-y');
    });

    it('без предпочтения — дефолт точки/системы (agent_default_model)', async () => {
        mockWork({ preferred: '', defaultModel: '/MODELS/ProvA/model-x' });
        const m = await resolveEffectiveModel({ model: '', nodePath: '/PROJECTS/Org' });
        assert.equal(m, '/MODELS/ProvA/model-x');
    });

    it('без дефолта — активная/первая чат-модель', async () => {
        mockWork({ preferred: '', defaultModel: '' });
        const m = await resolveEffectiveModel({ model: '' });
        assert.equal(m, '/MODELS/ProvA/model-x');
    });

    it('невалидная явная модель (удалена из списка) — фолбэк на предпочтение', async () => {
        mockWork({ preferred: '/MODELS/ProvA/model-y', defaultModel: '/MODELS/ProvA/model-x' });
        const m = await resolveEffectiveModel({ model: '/MODELS/ProvA/removed', nodePath: '/' });
        assert.equal(m, '/MODELS/ProvA/model-y');
    });

    it('не-чат-модель (whisper) отбрасывается и в явной модели, и в предпочтении', async () => {
        mockWork({ preferred: '/MODELS/ProvA/whisper', defaultModel: '/MODELS/ProvA/model-x' });
        const m = await resolveEffectiveModel({ model: '/MODELS/ProvA/whisper' });
        assert.equal(m, '/MODELS/ProvA/model-x');
    });

    it('совсем нет доступных моделей — пустая строка', async () => {
        mockWork({ preferred: '', defaultModel: '', chatModels: [] });
        const m = await resolveEffectiveModel({ model: '' });
        assert.equal(m, '');
    });

    it('normalizeModelPath приводит корень моделей к каноническому регистру', () => {
        assert.equal(normalizeModelPath('/models/ProvA/m'), '/MODELS/ProvA/m');
        assert.equal(normalizeModelPath(''), '');
    });
});