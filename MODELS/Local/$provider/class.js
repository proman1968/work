/**
 * Local — единый провайдер ($provider) локальных моделей ИИ, дообучения (LoRA / SFT / GRPO)
 * и аппаратного контура Halo (AMD Ryzen™ AI Max+ PRO 395/495 · 128–192 ГБ Unified Memory: GPU + NPU).
 *
 * В чистой поставке папка /MODELS/Local содержит только метапапку $provider — дочерние узлы моделей ($ai)
 * создаются автоматически при установке модели (веса и загрузка хранятся внутри метапапки модели $ai/#weights).
 */
export default {
    icon: 'carbon:chip',
    label: 'Local',
    isLocal: true,
    protocol: 'local',
    perModelChannel: true,
    showStructure: true,
    hideAutoConnectionTest: true,
    form: 'system',
    allowAllUsers: true,
    mainTreeChildren: ['$ai'],
    METADATA: {
        STATIC: [{
            id: 'protocol',
            label: 'Режим провайдера',
            type: 'String',
            readonly: true,
            required: false,
            list: null,
            placeholder: '',
            expression: "'Локальный движок WORK (Halogen / PyTorch)'",
        }, {
            id: 'baseUrl',
            enabled: false,
        }, {
            id: 'apiKey',
            enabled: false,
        }, {
            id: 'btn_test_connection',
            enabled: false,
        }, {
            id: 'btn_load_models',
            enabled: false,
        }, {
            id: 'btn_apply_preset',
            enabled: false,
        }],
    },
    ACCESS: {
        marketplace_model_catalog: 'read',
        marketplace_model_install: 'admin',
    },
    EFFECTS: {
        marketplace_model_catalog: 'read',
    },

    /** Витрина готовых локальных моделей Маркетплейса WORK (вид товара `model`) с отметкой «установлен». */
    async marketplace_model_catalog(params = {}) {
        const mp = await import(process.cwd() + '/sources/modules/marketplace/index.js');
        const path = await import('node:path');
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const payload = (params && typeof params === 'object' && params.post && typeof params.post === 'object') ? params.post : (params || {});
        let items = [];
        let hubUrl = '';
        let offline = false;
        let error = '';
        try {
            const res = await mp.fetchMarketplaceCatalog({ rootDir, query: payload.query || payload.q || '', kind: 'model' });
            hubUrl = mp.resolveMarketplaceHubUrl({ rootDir });
            items = Array.isArray(res?.items) ? res.items : [];
        }
        catch (e) {
            offline = true;
            error = String(e?.message || e);
            hubUrl = mp.resolveMarketplaceHubUrl({ rootDir });
        }
        let installedIds = new Set();
        try {
            const installed = await mp.listInstalledModules(path.join(rootDir, 'MODELS', 'Local'), { rootDir });
            installedIds = new Set(installed.map(m => m.moduleId));
        }
        catch { /* ignore */ }
        return {
            ok: true,
            offline,
            error,
            hubUrl,
            items: items.map(m => ({
                moduleId: m.moduleId,
                label: m.label,
                icon: m.icon || 'carbon:machine-learning-model',
                summary: m.summary || '',
                category: m.category || '',
                authorName: m.authorName || '',
                price: Number(m.price || 0),
                version: m.version || '',
                provider: m.provider || 'Local',
                installed: installedIds.has(m.moduleId),
            })),
        };
    },

    /**
     * Установка готовой модели из Маркетплейса WORK одним кликом: веса + обвязка.
     * Требует BOSS корня (матрица прав вида `model`). После распаковки и докачки весов
     * автоматически готовится среда Python, чтобы модель заработала сразу.
     */
    async marketplace_model_install(params = {}) {
        const root = globalThis.WORK;
        const target = root && typeof root.assertAccess === 'function' ? root : this;
        await target.assertAccess(params, this.constructor.ACCESS_LEVEL.BOSS);
        const mp = await import(process.cwd() + '/sources/modules/marketplace/index.js');
        const path = await import('node:path');
        const rootDir = globalThis.WORK?.real_dir || process.cwd();
        const payload = (params && typeof params === 'object' && params.post && typeof params.post === 'object') ? params.post : (params || {});
        const moduleId = String(payload.moduleId || '').trim();
        if (!moduleId)
            throw new Error('Не указан товар Маркетплейса');
        const res = await mp.buyAndInstallModule({
            moduleId,
            hubUrl: payload.hubUrl || '',
            rootDir,
            provider: 'Local',
            rootBoss: true,
            enforcePermissions: true,
            downloadWeights: true,
        });

        // Обвязка: готовим среду Python под модальность установленной модели.
        let pythonProvision = { ok: true, skipped: false };
        try {
            const metaDir = mp.findMetaDirName(res.targetDir);
            const clsObj = metaDir ? await mp.readClassObject(path.join(res.targetDir, metaDir, 'class.js')) : null;
            const { ensurePythonForModality, pythonModalityForCapabilities } = await import(process.cwd() + '/sources/modules/trainer/local-engine.js');
            const depMod = pythonModalityForCapabilities(clsObj?.capabilities, clsObj?.modality, moduleId);
            const weightsDir = path.join(res.targetDir, metaDir || '$ai', '#weights');
            const prov = await ensurePythonForModality(depMod, { weightsDir, rootDir });
            if (prov && prov.ok === false)
                pythonProvision = { ok: false, error: prov.error || 'не удалось подготовить среду Python' };
        }
        catch (e) {
            pythonProvision = { ok: false, error: String(e?.message || e) };
        }

        try {
            this.resetSubtree?.();
            this.reset?.();
        }
        catch { /* ignore */ }
        return { ...res, pythonProvision };
    },
}
