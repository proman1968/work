/**
 * Публичный API подсистемы локальных моделей Hugging Face и встроенного дообучения Unsloth (`trainer_*`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    CURATED_HF_MODELS,
    MODEL_MODALITIES,
    MODEL_CAPABILITIES,
    evaluateModelFit,
    estimateModelMemoryFromId,
    inferModalityAndCapabilities,
    searchHuggingFaceModels,
    inspectHuggingFaceRepo,
    startHuggingFaceDownload,
    computeDownloadEta,
    getHuggingFaceDownload,
    listHuggingFaceDownloads,
    pauseHuggingFaceDownload,
    discardHuggingFaceDownload,
    resumeHuggingFaceDownload,
    restartActiveHuggingFaceDownloads,
    resumeInterruptedDownloads,
    cancelHuggingFaceDownload,
    registerLocalModelNode,
    detectBrokenWeightsLayout,
    repairLocalModelWeightsIfNeeded,
    getWeightsRepairState,
    readLocalModelMetaSync,
    resolveModelIcon,
} from './huggingface.js';
import {
    buildWorkDataset,
    listWorkDatasets,
    verifyCompletion,
    scrubSecrets,
} from './dataset.js';
import {
    computeAdaptiveDefaults,
    detectHardware,
    listLocalModelsAndAdapters,
    deleteLocalModel,
    startTrainingJob,
    getTrainingJob,
    listTrainingJobs,
    stopTrainingJob,
    publishTrainedAdapter,
} from './runner.js';
import {
    localStreamChat,
    localEngine,
    getLocalEngineStatus,
    releaseLocalEngineMemory,
    touchLocalEngineActivity,
    getPythonProvisionState,
    ensurePythonForModality,
    packagesForModality,
    collectPackagesForAllInstalledModelsSync,
    isStrixHaloGfx1151Host,
    hasRocmGfx1151InVenvSync,
    getLoadedLocalModelsStatus,
    warmupLocalAiSuite,
    getLocalWarmupState,
    AMD_ROCM_GFX1151_WHL_INDEX,
    ROCM_GFX1151_TORCH_VERSION,
    _setAutoProvisionForTest,
} from './local-engine.js';
import {
    HALOGEN_DEFAULT_PORT,
    HALOGEN_DEFAULT_BASE_URL,
    HALOGEN_IMAGE_TAG,
    BUBO_WINDOWS_RELEASE,
    HALOGEN_MODELS_CATALOG,
    HALOGEN_WINDOWS_COMPANIONS,
    HALOGEN_TTS_VOICES,
    getHalogenCatalogForPlatform,
    checkWindowsHalogenPreflight,
    recordHalogenSessionHandle,
    listHalogenSessionHandles,
    releaseHalogenSessionHandle,
    normalizeHalogenTtsPayload,
    computeHalogenMemoryPlan,
    inspectWindowsHalogenEnvironment,
    prepareWindowsBuboRuntime,
    ensureWindowsBuboEngineInstalled,
    finalizeWindowsBuboModel,
    resolveBuboModelFiles,
    QWEN_FLASH_NEXT_GGUF_FILES,
    BUBO_ORIGINAL_MODEL_FILES,
    probeHalogenServer,
    readHalogenMetrics,
    computeHalogenMetricsDelta,
    parseHalogenPrometheusText,
    computeBuboLaunchSignature,
    startHalogenBackend,
    stopHalogenBackend,
    ensureHalogenBackendRunning,
    synthesizeFallbackWav,
    computeFallbackEmbeddings,
    computeFallbackRerank,
    computeFallbackDecision,
    ensureHalogenModelNodes,
    inspectHalogenCatalogWithStatus,
    downloadHalogenBundle,
    describeEngineSetup,
    readEngineSettings,
    writeEngineSettings,
    inspectEngineCapabilities,
    resolveSpeculationPlan,
    parseEngineHelpFlags,
    DEFAULT_ENGINE_SETTINGS,
} from './halogen.js';
import {
    AI_PROVIDER_PRESETS,
    findProviderPreset,
    buildProviderClassScripts,
    buildModelClassScript,
    scaffoldProviderOnDiskSync,
    evaluateAiNodeActivitySync,
    parseAiNodePath,
    readProviderPropsForNodeSync,
    getProviderStatusSync,
    saveProviderConfigSync,
    addProviderModelsSync,
    toggleAiNodeEnabledSync,
} from './providers.js';
import {
    SOURCE_PRESETS,
    THREAD_OPTIONS,
    DEFAULT_HF_ORIGIN,
    HF_MIRROR_ORIGIN,
    loadTrainerNetworkSettings,
    saveTrainerNetworkSettings,
    sanitizeTrainerNetworkForClient,
    maskProxyUrl,
    probeTrainerNetwork,
} from './downloader.js';
import {
    TRANSFER_MANIFEST_FILE,
    listStorageRoots,
    browseDirectory,
    createDirectory,
    listTransferableLocalItems,
    inspectTransferSource,
    startExportToDisk,
    startImportFromDisk,
    prepareTarExport,
    importTarFromStream,
    getTransferJob,
    listTransferJobs,
    cancelTransferJob,
} from './transfer.js';
import {
    inspectWeightsDirectorySync,
    modelWeightsDir,
    modelClassFile,
    resolveModelWeightsDirSync,
    migrateLocalModelsLayoutSync,
    LINUX_ONLY_HALOGEN_EXT_RE,
} from './paths.js';

export const halogenFallback = Object.freeze({
    normalizeHalogenTtsPayload,
    synthesizeFallbackWav,
    computeFallbackEmbeddings,
    computeFallbackRerank,
    computeFallbackDecision,
    recordHalogenSessionHandle,
    listHalogenSessionHandles,
    releaseHalogenSessionHandle,
    probeHalogenServer,
    computeHalogenMemoryPlan,
    inspectWindowsHalogenEnvironment,
    prepareWindowsBuboRuntime,
    ensureHalogenModelNodes,
    inspectHalogenCatalogWithStatus,
    downloadHalogenBundle,
});

export {
    localStreamChat,
    localEngine,
    getPythonProvisionState,
    ensurePythonForModality,
    packagesForModality,
    collectPackagesForAllInstalledModelsSync,
    isStrixHaloGfx1151Host,
    hasRocmGfx1151InVenvSync,
    getLoadedLocalModelsStatus,
    warmupLocalAiSuite,
    getLocalWarmupState,
    AMD_ROCM_GFX1151_WHL_INDEX,
    ROCM_GFX1151_TORCH_VERSION,
    _setAutoProvisionForTest,
    SOURCE_PRESETS,
    THREAD_OPTIONS,
    loadTrainerNetworkSettings,
    saveTrainerNetworkSettings,
    sanitizeTrainerNetworkForClient,
    probeTrainerNetwork,
    AI_PROVIDER_PRESETS,
    findProviderPreset,
    buildProviderClassScripts,
    buildModelClassScript,
    scaffoldProviderOnDiskSync,
    evaluateAiNodeActivitySync,
    getProviderStatusSync,
    saveProviderConfigSync,
    addProviderModelsSync,
    toggleAiNodeEnabledSync,
    HALOGEN_DEFAULT_PORT,
    HALOGEN_DEFAULT_BASE_URL,
    HALOGEN_IMAGE_TAG,
    BUBO_WINDOWS_RELEASE,
    HALOGEN_MODELS_CATALOG,
    HALOGEN_WINDOWS_COMPANIONS,
    HALOGEN_TTS_VOICES,
    getHalogenCatalogForPlatform,
    checkWindowsHalogenPreflight,
    recordHalogenSessionHandle,
    listHalogenSessionHandles,
    releaseHalogenSessionHandle,
    normalizeHalogenTtsPayload,
    computeHalogenMemoryPlan,
    inspectWindowsHalogenEnvironment,
    prepareWindowsBuboRuntime,
    ensureWindowsBuboEngineInstalled,
    finalizeWindowsBuboModel,
    resolveBuboModelFiles,
    QWEN_FLASH_NEXT_GGUF_FILES,
    BUBO_ORIGINAL_MODEL_FILES,
    probeHalogenServer,
    readHalogenMetrics,
    computeHalogenMetricsDelta,
    parseHalogenPrometheusText,
    computeBuboLaunchSignature,
    startHalogenBackend,
    stopHalogenBackend,
    ensureHalogenBackendRunning,
    synthesizeFallbackWav,
    computeFallbackEmbeddings,
    computeFallbackRerank,
    computeFallbackDecision,
    ensureHalogenModelNodes,
    inspectHalogenCatalogWithStatus,
    downloadHalogenBundle,
    describeEngineSetup,
    readEngineSettings,
    writeEngineSettings,
    inspectEngineCapabilities,
    resolveSpeculationPlan,
    parseEngineHelpFlags,
    DEFAULT_ENGINE_SETTINGS,
    CURATED_HF_MODELS,
    MODEL_MODALITIES,
    MODEL_CAPABILITIES,
    evaluateModelFit,
    estimateModelMemoryFromId,
    inferModalityAndCapabilities,
    computeAdaptiveDefaults,
    searchHuggingFaceModels,
    inspectHuggingFaceRepo,
    startHuggingFaceDownload,
    computeDownloadEta,
    getHuggingFaceDownload,
    listHuggingFaceDownloads,
    pauseHuggingFaceDownload,
    discardHuggingFaceDownload,
    resumeHuggingFaceDownload,
    restartActiveHuggingFaceDownloads,
    resumeInterruptedDownloads,
    cancelHuggingFaceDownload,
    registerLocalModelNode,
    detectBrokenWeightsLayout,
    repairLocalModelWeightsIfNeeded,
    getWeightsRepairState,
    readLocalModelMetaSync,
    buildWorkDataset,
    listWorkDatasets,
    verifyCompletion,
    scrubSecrets,
    detectHardware,
    listLocalModelsAndAdapters,
    deleteLocalModel,
    getLocalEngineStatus,
    releaseLocalEngineMemory,
    touchLocalEngineActivity,
    startTrainingJob,
    getTrainingJob,
    listTrainingJobs,
    stopTrainingJob,
    publishTrainedAdapter,
    TRANSFER_MANIFEST_FILE,
    listStorageRoots,
    browseDirectory,
    createDirectory,
    listTransferableLocalItems,
    inspectTransferSource,
    startExportToDisk,
    startImportFromDisk,
    prepareTarExport,
    importTarFromStream,
    getTransferJob,
    listTransferJobs,
    cancelTransferJob,
};

function mergeTrainerArgs(p = {}) {
    const body = (p?.post && typeof p.post === 'object' && !Buffer.isBuffer(p.post)) ? p.post : {};
    return { ...p, ...body };
}

function parseBoolArg(v, fallback = false) {
    if (v === undefined || v === null || v === '')
        return fallback;
    if (typeof v === 'boolean')
        return v;
    return v !== false && v !== 'false' && v !== '0';
}

function parseIdListArg(v) {
    if (v === undefined || v === null)
        return null;
    if (Array.isArray(v))
        return v.map(String).filter(Boolean);
    if (typeof v === 'string') {
        const s = v.trim();
        if (!s)
            return [];
        if (s.startsWith('[')) {
            try {
                const parsed = JSON.parse(s);
                return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : null;
            }
            catch { /* fallback */ }
        }
        return s.split(',').map(x => x.trim()).filter(Boolean);
    }
    return null;
}

function stripInventoryFiles(inv) {
    const cleanModel = m => ({
        id: m.id,
        label: m.label,
        icon: m.icon,
        modality: m.modality,
        hfRepo: m.hfRepo,
        model: m.model,
        enabled: m.enabled,
        isAdapterNode: m.isAdapterNode,
        adapterName: m.adapterName,
        filesCount: m.filesCount,
        sizeBytes: m.sizeBytes,
        sizeGb: m.sizeGb,
        ...(m.alreadyInstalled !== undefined ? { alreadyInstalled: m.alreadyInstalled } : {}),
    });
    const cleanGroup = x => ({
        id: x.id,
        label: x.label,
        baseModel: x.baseModel,
        mode: x.mode,
        filesCount: x.filesCount,
        sizeBytes: x.sizeBytes,
        sizeGb: x.sizeGb,
        ...(x.alreadyInstalled !== undefined ? { alreadyInstalled: x.alreadyInstalled } : {}),
    });
    return {
        ...inv,
        localRoot: undefined,
        models: (inv.models || []).map(cleanModel),
        adapters: (inv.adapters || []).map(cleanGroup),
        datasets: (inv.datasets || []).map(cleanGroup),
        runtime: inv.runtime ? {
            present: Boolean(inv.runtime.present),
            filesCount: inv.runtime.filesCount || 0,
            sizeBytes: inv.runtime.sizeBytes || 0,
            sizeGb: inv.runtime.sizeGb || 0,
            ...(inv.runtime.alreadyInstalled !== undefined ? { alreadyInstalled: inv.runtime.alreadyInstalled } : {}),
        } : { present: false, filesCount: 0, sizeBytes: 0, sizeGb: 0 },
    };
}

/**
 * Методы `trainer_*`, подключаемые к узлам `$class` (в `/MODELS/Local` и локальных `$ai`) и в шлюз `gateway.js`.
 */
const _lastModelSpeed = new Map();

function recordModelSpeed(ai, res) {
    if (!res?.ok)
        return;
    const keys = [String(ai?.path || '').trim(), String(ai?.id || '').trim()].filter(Boolean);
    if (!keys.length)
        return;
    const entry = {
        device: String(res.device || ''),
        ttftMs: Number(res.ttftMs) || 0,
        tokPerSec: Number(res.tokPerSec) || 0,
        promptTokPerSec: Number(res.promptTokPerSec) || 0,
        durationMs: Number(res.durationMs) || 0,
        loadMs: Number(res.loadMs) || 0,
        mtpAcceptPct: res.mtpAcceptPct ?? null,
        summary: String(res.summary || ''),
        updatedAt: Date.now(),
    };
    for (const k of keys)
        _lastModelSpeed.set(k, entry);
}

function formatSpeedSummary(m) {
    if (!m)
        return '';
    const parts = [];
    if (m.tokPerSec > 0)
        parts.push(`${m.tokPerSec} tok/s`);
    else if (m.durationMs > 0)
        parts.push(m.durationMs >= 1000 ? `${(m.durationMs / 1000).toFixed(2)} с` : `${m.durationMs} мс`);
    if (m.ttftMs > 0)
        parts.push(`TTFT ${(m.ttftMs / 1000).toFixed(2)} с`);
    if (m.mtpAcceptPct !== null && m.mtpAcceptPct !== undefined)
        parts.push(`MTP ${m.mtpAcceptPct}%`);
    return parts.join(' · ');
}

/**
 * Единый паспорт «Способ запуска» для карточки модели $ai и списка /MODELS/Local.
 */
export function buildLaunchPassport({
    id = '',
    path: itemPath = '',
    isLocal = false,
    protocol = 'local',
    modality = 'llm',
    weightFormat = '',
    sizeGb = 0,
    weightsDirAbs = '',
    active = false,
    halogenOnline = false,
    loadedStatus = null,
    rocmReady = false,
    isHaloHost = false,
    engineSetup = null,
} = {}) {
    const idLow = String(id || '').toLowerCase();
    const modLow = String(modality || 'llm').toLowerCase();
    const isSilero = idLow.includes('silero');
    const isPiper = idLow.includes('piper');
    const isHalogenGguf = protocol === 'halogen' || weightFormat === 'gguf' || weightFormat === 'bubo' || idLow === 'qwen3.8-flash-next';
    const isOnDemand = ['image', 'video', 'music'].includes(modLow) || idLow.includes('z-image');

    const last = _lastModelSpeed.get(String(itemPath || '').trim()) || _lastModelSpeed.get(String(id || '').trim()) || null;
    const normPath = p => p ? path.resolve(String(p)).replace(/\\/g, '/').toLowerCase() : '';
    const normWeights = normPath(weightsDirAbs);
    const loadedEntry = (loadedStatus?.loadedModels || []).find(x => {
        const w = normPath(x?.weightsDir);
        return normWeights && w && w === normWeights;
    }) || null;

    let engine = '';
    let computeDevice = '';
    let memoryPolicy = '';
    let memoryPolicyKind = 'always-hot';
    let loadedInMemory = false;
    let memoryStateLabel = '';

    if (!isLocal) {
        engine = `Внешний API (${protocol})`;
        computeDevice = 'Удалённый сервер';
        memoryPolicy = 'Облачный вызов';
        memoryPolicyKind = 'remote';
        loadedInMemory = Boolean(active);
        memoryStateLabel = active ? 'Подключена (API)' : 'Не настроена';
    }
    else if (isHalogenGguf) {
        const isWin = os.platform() === 'win32';
        engine = isWin ? 'Halowin Bubo (ROCm 10 + NPU)' : 'Halogen Server (ROCm + NPU)';
        const npuActive = Boolean(engineSetup?.running?.npuPrefill || engineSetup?.engine?.npuActive);
        computeDevice = npuActive
            ? 'iGPU Radeon 8060S/8065S (gfx1151) + Ryzen AI NPU'
            : 'iGPU Radeon 8060S/8065S (gfx1151)';
        memoryPolicy = 'Always-Hot (всегда в памяти, не выгружается)';
        memoryPolicyKind = 'always-hot';
        loadedInMemory = Boolean(halogenOnline);
        memoryStateLabel = loadedInMemory ? 'Загружена в памяти' : 'Не загружена';
    }
    else if (isSilero || isPiper) {
        engine = isSilero ? 'PyTorch CPU' : 'Piper ONNX CPU';
        computeDevice = 'CPU Zen 5';
        memoryPolicy = 'Always-Hot (всегда в памяти)';
        memoryPolicyKind = 'always-hot';
        loadedInMemory = Boolean(loadedEntry);
        memoryStateLabel = loadedInMemory ? 'Загружена в памяти' : 'Не загружена';
    }
    else {
        const cudaOn = Boolean(loadedStatus?.cuda || rocmReady);
        engine = cudaOn ? 'PyTorch ROCm 7.13' : (isHaloHost ? 'PyTorch (ожидает ROCm 7.13)' : 'PyTorch CPU');
        if (loadedEntry?.device)
            computeDevice = loadedEntry.device;
        else if (last?.device)
            computeDevice = last.device;
        else if (cudaOn)
            computeDevice = 'iGPU Radeon 8060S/8065S (gfx1151)';
        else
            computeDevice = isHaloHost ? 'iGPU (нужна установка ROCm 7.13)' : 'CPU';

        if (isOnDemand) {
            memoryPolicy = 'По требованию (выгрузка через 10 мин простоя)';
            memoryPolicyKind = 'on-demand';
            loadedInMemory = Boolean(loadedEntry);
            memoryStateLabel = loadedInMemory ? 'Загружена в памяти' : 'Выгружена (по требованию)';
        }
        else {
            memoryPolicy = 'Always-Hot (всегда в памяти)';
            memoryPolicyKind = 'always-hot';
            loadedInMemory = Boolean(loadedEntry);
            memoryStateLabel = loadedInMemory ? 'Загружена в памяти' : 'Не загружена';
        }
    }

    const fmtParts = [];
    if (weightFormat)
        fmtParts.push(String(weightFormat).toUpperCase());
    if (sizeGb > 0)
        fmtParts.push(`${sizeGb} ГБ`);
    const speedText = formatSpeedSummary(last);
    const formatAndSpeed = [fmtParts.join(' · '), speedText].filter(Boolean).join(' · ') || '—';
    let serverState = '';
    let speculationText = '';
    if (isLocal && isHalogenGguf) {
        const prof = engineSetup?.running?.profile || engineSetup?.settings?.profile || 'default';
        const npu = engineSetup?.running?.npuPrefill || engineSetup?.engine?.npuActive ? ' · NPU prefill' : '';
        serverState = halogenOnline
            ? `Запущен (профиль ${prof}${npu})`
            : `Автозапуск по первому запросу (профиль ${prof}${npu})`;
        const plan = engineSetup?.plan || engineSetup?.running?.speculation || null;
        if (plan?.summary)
            speculationText = plan.summary;
        else if (plan) {
            const hasMtpWeight = Boolean(engineSetup?.sidecars?.mtp);
            if (plan.enabled || plan.mode === 'explicit' || plan.mode === 'weights-only' || hasMtpWeight) {
                const parts = [
                    plan.mode === 'explicit' ? 'MTP включён' : hasMtpWeight ? 'MTP (по весам)' : 'MTP',
                    plan.promptLookup ? 'Prompt Lookup вкл.' : 'Prompt Lookup выкл.',
                ];
                speculationText = parts.filter(Boolean).join(' · ');
            }
            else {
                speculationText = 'Отключена';
            }
        }
    }

    return {
        engine,
        computeDevice,
        memoryPolicy,
        memoryPolicyKind,
        loadedInMemory,
        memoryStateLabel,
        weightFormat: String(weightFormat || ''),
        sizeGb: Number(sizeGb) || 0,
        lastSpeed: speedText,
        formatAndSpeed,
        serverState,
        speculationText,
        compactBadge: `${engine} · ${loadedInMemory ? 'В памяти' : (memoryPolicyKind === 'on-demand' ? 'По требованию' : 'Готова')}`,
    };
}

function inferTestModality(ai) {
    const d = ai?.DATA || {};
    const mod = String(ai?.modality || d.modality || '').toLowerCase();
    const rawCaps = ai?.capabilities ?? d.capabilities ?? [];
    const caps = (Array.isArray(rawCaps) ? rawCaps : String(rawCaps || '').split(/[\s,]+/))
        .map(s => String(s).trim().toLowerCase()).filter(Boolean);
    if (caps.includes('tts') || mod === 'tts' || mod === 'voice')
        return 'tts';
    if (caps.includes('stt') || caps.includes('asr') || mod === 'stt' || mod === 'asr')
        return 'stt';
    if (caps.includes('music') || mod === 'music' || /musicgen|audioldm/i.test(String(ai?.id || ai?.model || '')))
        return 'music';
    if (caps.includes('video') || caps.includes('text-to-video') || mod === 'video' || /\b(ltx(?:[-_.]?(?:video|2(?:\.\d+)?|v))?|wan2(?:\.\d+)?|hunyuan[-_.]?video|cogvideo)\b/i.test(String(ai?.id || ai?.model || d.hfRepo || '')))
        return 'video';
    if (caps.includes('image') || caps.includes('text-to-image') || mod === 'image')
        return 'image';
    if (caps.includes('rerank') || mod === 'rerank' || /rerank/i.test(String(ai?.id || ai?.model || '')))
        return 'rerank';
    if (caps.includes('embeddings') || caps.includes('rag') || mod === 'embed' || mod === 'embedding')
        return 'embed';
    return 'llm';
}

async function runSingleModelSmokeTest(ai, p = {}) {
    await ai?.init?.catch?.(() => {});
    const modality = String(p.modality || inferTestModality(ai));
    const modelFolder = String(ai?.id || '').trim();
    if (modelFolder) {
        // Раскладка весов могла быть сплющена старым загрузчиком (Qwen3-TTS, Z-Image-Turbo,
        // Qwen3-ASR, BGE-M3): сначала автоматически докачиваем недостающие конфиги/индексы
        // и внешние данные ONNX, и только потом запускаем тест.
        try {
            const layout = detectBrokenWeightsLayout(modelWeightsDir(process.cwd(), modelFolder, 'Local'));
            if (layout.broken && process.env.WORK_DISABLE_AUTO_REPAIR !== '1') {
                await repairLocalModelWeightsIfNeeded({
                    rootDir: process.cwd(),
                    folderName: modelFolder,
                    force: true,
                    waitForCompletion: true,
                });
                const st = getWeightsRepairState(modelFolder);
                if (st?.active) {
                    return {
                        ok: false,
                        modality,
                        error: `Идёт автоматическая докачка файлов модели (${Number(st.progress) || 0}%). Повторите проверку через минуту — недостающие файлы скачаются сами.`,
                        weightsRepair: st,
                    };
                }
                if (st?.status === 'failed') {
                    return {
                        ok: false,
                        modality,
                        error: `Не удалось автоматически починить файлы модели: ${st.error || 'неизвестная ошибка'}`,
                        weightsRepair: st,
                    };
                }
            }
        }
        catch { /* тест не должен падать из-за проверки раскладки */ }
    }
    const t0 = Date.now();
    try {
        if (modality === 'tts') {
            const hay = `${ai?.id || ''} ${ai?.model || ''} ${ai?.DATA?.hfRepo || ''}`.toLowerCase();
            const isKokoro = hay.includes('kokoro');
            const isSilero = hay.includes('silero');
            const text = String(p.text || p.prompt || (isKokoro
                ? 'Hello! Local Kokoro-82M speech synthesis in WORK is working smoothly.'
                : 'Привет! Проверка локального синтеза речи WORK.')).trim();
            const buf = await ai.speak({
                text,
                language: p.language,
                instructions: p.instructions,
                voice: p.voice || (isKokoro ? 'af_heart' : (isSilero ? 'xenia' : undefined)),
                seed: p.seed,
                refAudioBase64: p.refAudioBase64,
                refText: p.refText,
            });
            const totalMs = Math.max(1, Date.now() - t0);
            const loadMs = Number(buf?.loadMs) || 0;
            const durationMs = Number(buf?.genMs) || Math.max(1, totalMs - loadMs);
            return {
                ok: true,
                modality,
                device: buf?.device || '',
                loadMs,
                durationMs,
                totalMs,
                bytes: buf.length,
                audioBase64: buf.toString('base64'),
                summary: `WAV ${(buf.length / 1024).toFixed(1)} КБ за ${(durationMs / 1000).toFixed(2)} с`,
            };
        }
        if (modality === 'stt') {
            let audio = null;
            if (p.audioBase64)
                audio = Buffer.from(String(p.audioBase64), 'base64');
            else
                audio = synthesizeFallbackWav('проверка');
            const res = await ai.transcribe({ audio, language: p.language || 'Russian' });
            const totalMs = Math.max(1, Date.now() - t0);
            const loadMs = Number(res?.loadMs) || 0;
            const durationMs = Number(res?.genMs || res?.durationMs) || Math.max(1, totalMs - loadMs);
            return {
                ok: true,
                modality,
                device: res?.device || '',
                loadMs,
                durationMs,
                totalMs,
                text: res?.text || '',
                summary: res?.text ? `«${res.text.slice(0, 60)}» (${durationMs} мс)` : `Обработано за ${durationMs} мс`,
            };
        }
        if (modality === 'image') {
            const prompt = String(p.prompt || 'Минималистичная 3D-иконка офисного здания на светлом фоне').trim();
            const pic = await ai.generateImage({ prompt, size: p.size || '512x512', steps: p.steps ? Number(p.steps) : undefined });
            const totalMs = Math.max(1, Date.now() - t0);
            const loadMs = Number(pic?.loadMs) || 0;
            const durationMs = Number(pic?.genMs || pic?.durationMs) || Math.max(1, totalMs - loadMs);
            return {
                ok: true,
                modality,
                device: pic?.device || '',
                loadMs,
                durationMs,
                totalMs,
                mime: pic?.mime || 'image/png',
                base64: pic?.base64 || '',
                summary: `Картинка ${pic?.mime || 'image/png'} за ${(durationMs / 1000).toFixed(1)} с`,
            };
        }
        if (modality === 'video') {
            const prompt = String(p.prompt || 'Камера плавно облетает современный светлый офис с панорамными окнами, кинематографичный свет').trim();
            const vid = await ai.generateVideo({
                prompt,
                size: p.size,
                numFrames: p.numFrames ? Number(p.numFrames) : undefined,
                fps: p.fps ? Number(p.fps) : undefined,
                steps: p.steps ? Number(p.steps) : undefined,
            });
            const totalMs = Math.max(1, Date.now() - t0);
            const loadMs = Number(vid?.loadMs) || 0;
            const durationMs = Number(vid?.genMs || vid?.durationMs) || Math.max(1, totalMs - loadMs);
            return {
                ok: true,
                modality,
                device: vid?.device || '',
                loadMs,
                durationMs,
                totalMs,
                mime: vid?.mime || 'video/mp4',
                base64: vid?.base64 || '',
                frames: vid?.frames || 0,
                fps: vid?.fps || 16,
                summary: `Видео ${vid?.frames || 17} кадр. (${vid?.mime || 'video/mp4'}) за ${(durationMs / 1000).toFixed(1)} с`,
            };
        }
        if (modality === 'music') {
            const prompt = String(p.prompt || 'Спокойная современная корпоративная фоновая мелодия, мягкое пианино и лёгкий ритм').trim();
            const rawCaps = ai?.capabilities ?? ai?.DATA?.capabilities;
            const capList = Array.isArray(rawCaps) ? rawCaps.map(String) : String(rawCaps || '').split(/[\s,]+/).filter(Boolean);
            const patchedAi = capList.map(c => c.toLowerCase()).includes('music')
                ? ai
                : Object.assign(Object.create(Object.getPrototypeOf(ai)), ai, { capabilities: ['music'] });
            const mus = await patchedAi.generateMusic({
                prompt,
                durationSec: p.durationSec ? Number(p.durationSec) : (p.duration ? Number(p.duration) : undefined),
                seed: p.seed,
            });
            const totalMs = Math.max(1, Date.now() - t0);
            const loadMs = Number(mus?.loadMs) || 0;
            const durationMs = Number(mus?.genMs || mus?.durationMs) || Math.max(1, totalMs - loadMs);
            return {
                ok: true,
                modality,
                device: mus?.device || '',
                loadMs,
                durationMs,
                totalMs,
                mime: mus?.mime || 'audio/wav',
                audioBase64: mus?.audioBase64 || '',
                sampleRate: mus?.sampleRate || 32000,
                summary: `Аудио WAV (${Math.round((mus?.audioBase64?.length || 0) * 0.75 / 1024)} КБ) за ${(durationMs / 1000).toFixed(1)} с`,
            };
        }
        if (modality === 'embed') {
            const input = Array.isArray(p.input) && p.input.length
                ? p.input
                : String(p.prompt || 'Учётная система WORK\nОборотно-сальдовая ведомость').split(/\r?\n/).filter(Boolean);
            const res = await ai.embed({ input });
            const totalMs = Math.max(1, Date.now() - t0);
            const loadMs = Number(res?.loadMs) || 0;
            const durationMs = Number(res?.genMs || res?.durationMs) || Math.max(1, totalMs - loadMs);
            const list = res?.data || [];
            const dims = list[0]?.embedding?.length || res?.dimensions || 0;
            return {
                ok: true,
                modality,
                device: res?.device || '',
                loadMs,
                durationMs,
                totalMs,
                count: list.length,
                dimensions: dims,
                summary: `${list.length} вект. × ${dims}d за ${durationMs} мс`,
            };
        }
        if (modality === 'rerank') {
            const query = String(p.query || p.prompt || 'остатки на расчётном счёте 51').trim();
            const documents = Array.isArray(p.documents) && p.documents.length
                ? p.documents
                : ['Счёт 51 «Расчётные счета»: обороты и остатки денежных средств', 'Договор аренды офиса и коммунальные услуги'];
            const res = await ai.rerank({ query, documents, top_n: documents.length });
            const totalMs = Math.max(1, Date.now() - t0);
            const loadMs = Number(res?.loadMs) || 0;
            const durationMs = Number(res?.genMs || res?.durationMs) || Math.max(1, totalMs - loadMs);
            const top = res?.results?.[0];
            return {
                ok: true,
                modality,
                device: res?.device || '',
                loadMs,
                durationMs,
                totalMs,
                results: res?.results || [],
                summary: `Топ #${(top?.index ?? 0) + 1} (${((top?.relevance_score ?? 0) * 100).toFixed(1)}%) за ${durationMs} мс`,
            };
        }
        const prefillBenchmark = isTruthy(p.prefillBenchmark);
        let messages = Array.isArray(p.messages) && p.messages.length
            ? p.messages
            : [{ role: 'user', content: String(p.prompt || 'Привет! Представься коротко в одном предложении.') }];
        if (prefillBenchmark) {
            const nonce = Math.floor(Date.now() / 1000);
            const rows = [];
            let sum = 0;
            // ~220 строк * ~18 токенов ≈ ~4 000 токенов уникального табличного контекста без попадания в KV-кэш
            for (let i = 1; i <= 220; i++) {
                const qty = ((i * 7 + (nonce % 13)) % 40) + 1;
                const price = 100 + ((i * 31) % 900);
                const total = qty * price;
                sum += total;
                rows.push(`Строка #${nonce}-${String(i).padStart(3, '0')}: Товарная позиция А-${i}, склад Основной, количество ${qty} шт., цена ${price} руб., сумма ${total} руб.`);
            }
            messages = [{
                role: 'user',
                content: `Бенчмарк длинного контекста #${nonce} (~4000 токенов):\n${rows.join('\n')}\n\nСколько товарных строк перечислено выше и какая контрольная сумма по первой строке? Ответь одной короткой строкой без пояснений.`,
            }];
        }
        const primaryFileLow = String(ai?.primaryFile || ai?.DATA?.primaryFile || '').toLowerCase();
        const isHalo = ai?.protocol === 'halogen'
            || ai?.DATA?.protocol === 'halogen'
            || primaryFileLow.endsWith('.gguf')
            || primaryFileLow === 'bubo-package.json';
        const haloUrl = ai?.baseUrl || ai?.DATA?.baseUrl || HALOGEN_DEFAULT_BASE_URL;
        // Холодный запуск bubo.exe (загрузка 116 ГБ весов) не должен выглядеть как медленная генерация:
        // поднимаем движок заранее и замеряем это отдельно.
        let engineStartMs = 0;
        if (isHalo) {
            const pre = await probeHalogenServer(haloUrl).catch(() => null);
            if (!pre?.online) {
                const startedAt = Date.now();
                await ensureHalogenBackendRunning({ rootDir: process.cwd(), baseUrl: haloUrl, ai }).catch(() => null);
                engineStartMs = Date.now() - startedAt;
            }
        }
        const metricsBefore = isHalo ? await readHalogenMetrics(haloUrl).catch(() => null) : null;
        const genT0 = Date.now();
        const maxOut = prefillBenchmark ? 48 : (Number(p.maxOutput || p.maxTokens) || 256);
        const chatOpts = {
            messages,
            maxOutput: maxOut,
            max_tokens: maxOut,
            ...(p.effort != null && p.effort !== '' ? { effort: String(p.effort) } : {}),
        };
        let text = '';
        let reasoning = '';
        let usage = null;
        for await (const chunk of ai.streamChat(chatOpts, {})) {
            if (typeof chunk === 'string')
                text += chunk;
            else if (chunk?.type === 'reasoning')
                reasoning += String(chunk.content || '');
            else if (chunk?.type === 'usage')
                usage = chunk;
        }
        const durationMs = Math.max(1, Date.now() - genT0);
        const metricsAfter = isHalo ? await readHalogenMetrics(haloUrl).catch(() => null) : null;
        const metricsDelta = isHalo ? computeHalogenMetricsDelta(metricsBefore, metricsAfter) : null;

        const ttftMs = Number(usage?.ttftMs) || 0;
        const loadMs = Number(usage?.loadMs) || 0;
        const device = String(usage?.device || '');
        const clientTokPerSec = Number(usage?.tokPerSec) || 0;
        const serverTokPerSec = Number(metricsDelta?.serverDecodeTokPerSec) || 0;
        const tokPerSec = serverTokPerSec > 0 ? serverTokPerSec : clientTokPerSec;
        const fallbackPrefillTokSec = (Number(usage?.prompt_tokens) > 0 && ttftMs > 5)
            ? +((Number(usage.prompt_tokens) * 1000) / ttftMs).toFixed(1)
            : 0;
        const promptTokPerSec = Number(metricsDelta?.serverPrefillTokPerSec || usage?.promptTokPerSec) || fallbackPrefillTokSec;
        const mtpAcceptPct = metricsDelta?.mtpAcceptPct ?? null;
        const mtpTokensPerStep = metricsDelta?.mtpTokensPerStep ?? null;

        const outRes = {
            ok: true,
            modality: 'llm',
            text: text.trim(),
            reasoning: reasoning.trim(),
            device,
            loadMs,
            durationMs,
            ttftMs,
            tokPerSec,
            clientTokPerSec,
            serverDecodeTokPerSec: serverTokPerSec,
            promptTokPerSec,
            prefillBenchmark,
            mtpAcceptPct,
            mtpTokensPerStep,
            usage,
            engineStartMs,
            totalMs: durationMs + engineStartMs,
            summary: [
                device ? `${device}` : '',
                tokPerSec > 0 ? `${tokPerSec} tok/s` : `${durationMs} мс`,
                promptTokPerSec > 0 && prefillBenchmark ? `Prefill ${promptTokPerSec} tok/s` : '',
                ttftMs > 0 ? `TTFT ${(ttftMs / 1000).toFixed(2)} с` : '',
                mtpAcceptPct !== null
                    ? `MTP ${mtpAcceptPct}%${mtpTokensPerStep ? ` (${mtpTokensPerStep} ток/шаг)` : ''}`
                    : '',
                loadMs > 500 ? `загрузка ${(loadMs / 1000).toFixed(1)} с` : '',
                engineStartMs > 500 ? `старт движка ${(engineStartMs / 1000).toFixed(1)} с` : '',
            ].filter(Boolean).join(' · '),
        };
        recordModelSpeed(ai, outRes);
        return outRes;
    }
    catch (e) {
        const durationMs = Math.max(1, Date.now() - t0);
        return {
            ok: false,
            modality,
            durationMs,
            error: String(e?.message || e),
            ...(e?.offline ? { offline: true } : {}),
            ...(e?.pythonMissing ? { pythonMissing: true } : {}),
            ...(Array.isArray(e?.missingDeps) && e.missingDeps.length ? { missingDeps: e.missingDeps } : {}),
        };
    }
}

/**
 * Привести значение из UI/HTTP (true, 1, '1', 'true') к булеву.
 */
const isTruthy = v => v === true || v === 1 || v === '1' || v === 'true' || v === 'yes';

/**
 * Остановить движок и дождаться освобождения порта, после чего запустить его с новыми настройками
 * (иначе `startHalogenBackend` увидит ещё живой сервер и вернёт `alreadyRunning`).
 */
async function restartHalogenEngine(settings = null, params = {}) {
    stopHalogenBackend();
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
        const probe = await probeHalogenServer().catch(() => ({ online: false }));
        if (!probe?.online)
            break;
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    return startHalogenBackend({
        ...(settings ? { settings } : {}),
        ...params,
    });
}

function resolveDefaultProjectBasePath(rootDir = process.cwd()) {
    const projectsDir = path.join(rootDir, 'PROJECTS');
    try {
        if (fs.existsSync(projectsDir)) {
            const dirs = fs.readdirSync(projectsDir, { withFileTypes: true })
                .filter(d => d.isDirectory() && !d.name.startsWith('$') && !d.name.startsWith('#') && !d.name.startsWith('.'))
                .map(d => d.name)
                .sort((a, b) => a.localeCompare(b, 'ru'));
            if (dirs.length)
                return `/PROJECTS/${dirs[0]}`;
        }
    }
    catch { /* ignore */ }
    return '';
}

export const TRAINER_METHODS = Object.freeze({
    trainer_status: {
        level: 'read',
        fn: async function () {
            const [hardware, local, datasets, loadedStatus] = await Promise.all([
                detectHardware(),
                listLocalModelsAndAdapters(),
                listWorkDatasets(),
                getLoadedLocalModelsStatus().catch(() => null),
            ]);
            const halogenPlan = computeHalogenMemoryPlan({
                totalRamGb: hardware?.totalRamGb >= 120 ? hardware.totalRamGb : 192,
                platform: hardware?.platform,
            });
            const platform = hardware?.platform || os.platform();
            const probe = await probeHalogenServer(HALOGEN_DEFAULT_BASE_URL).catch(() => null);
            const runtime = {
                ...getLocalEngineStatus({
                    totalRamGb: hardware?.totalRamGb,
                    halogenOnline: Boolean(probe?.online),
                }),
                warmup: getLocalWarmupState(),
                loadedModels: loadedStatus?.loadedModels || [],
            };
            const rocmReady = hasRocmGfx1151InVenvSync();
            const isHaloHost = isStrixHaloGfx1151Host();
            const engineSetup = await describeEngineSetup().catch(() => null);
            const modelsWithPassport = (local.models || []).map(m => {
                const wDirAbs = modelWeightsDir(process.cwd(), m.id || '', 'Local');
                return {
                    ...m,
                    launchPassport: buildLaunchPassport({
                        id: m.id,
                        path: m.path,
                        isLocal: true,
                        protocol: m.protocol || (m.weightFormat === 'gguf' || m.id === 'Qwen3.8-Flash-Next' ? 'halogen' : 'local'),
                        modality: m.modality || 'llm',
                        weightFormat: m.weightFormat || '',
                        sizeGb: m.sizeGb || 0,
                        weightsDirAbs: wDirAbs,
                        active: Boolean(m.active),
                        halogenOnline: Boolean(probe?.online),
                        loadedStatus,
                        rocmReady,
                        isHaloHost,
                        engineSetup,
                    }),
                };
            });
            const curatedCompatible = CURATED_HF_MODELS.filter(m =>
                (!Array.isArray(m.platforms) || !m.platforms.length || m.platforms.includes(platform))
                && !(platform === 'win32' && (m.format === 'hgn' || m.format === 'hnpw'))
            );
            return {
                hardware,
                runtime,
                models: modelsWithPassport,
                adapters: local.adapters,
                datasets,
                downloads: listHuggingFaceDownloads(),
                jobs: listTrainingJobs(),
                transfers: listTransferJobs(),
                network: sanitizeTrainerNetworkForClient(loadTrainerNetworkSettings()),
                modalities: MODEL_MODALITIES,
                capabilities: Object.values(MODEL_CAPABILITIES),
                curated: curatedCompatible,
                halogen: {
                    online: Boolean(probe?.online),
                    mode: probe?.mode || '',
                    modeLabel: probe?.modeLabel || '',
                    memoryPlan: halogenPlan,
                    catalog: inspectHalogenCatalogWithStatus(process.cwd(), { platform }),
                    handles: listHalogenSessionHandles(),
                    windowsEnv: probe?.windowsEnv || inspectWindowsHalogenEnvironment(),
                },
            };
        },
    },
    trainer_model_info: {
        level: 'read',
        fn: async function () {
            await this?.init;
            const d = this?.DATA || {};
            const itemPath = String(this?.path || this?.short || '');
            const parsedAi = parseAiNodePath(itemPath);
            const providerId = parsedAi?.providerId || 'Local';
            const isLocal = providerId === 'Local' || d.protocol === 'local' || d.protocol === 'halogen';
            if (isLocal) {
                // Миграция раскладки не должна ломать карточку модели (занятые файлы, EBUSY на Windows).
                try { migrateLocalModelsLayoutSync(process.cwd()); }
                catch { /* ignore */ }
            }
            const act = evaluateAiNodeActivitySync(this);

            let weightInfo = null;
            let halogenProbe = null;
            let sizeGb = 0;
            let needsRuntime = false;
            let resolvedWeightsRel = d.weightsDir || '';
            let resolvedPrimaryFile = d.primaryFile || '';

            if (isLocal) {
                const wDirAbs = resolveModelWeightsDirSync(process.cwd(), this?.id || '', d.weightsDir || '');
                resolvedWeightsRel = wDirAbs ? path.relative(process.cwd(), wDirAbs).replace(/\\/g, '/') : '';
                try { weightInfo = inspectWeightsDirectorySync(wDirAbs, os.platform()); }
                catch { weightInfo = null; }
                if (resolvedPrimaryFile === 'bubo-package.json' || (!resolvedPrimaryFile && weightInfo?.hasGguf)) {
                    try {
                        const resolvedGguf = resolveBuboModelFiles(wDirAbs);
                        if (resolvedGguf.mainModel)
                            resolvedPrimaryFile = path.basename(resolvedGguf.mainModel);
                    }
                    catch { /* ignore */ }
                }
                if (weightInfo?.exists) {
                    let bytes = 0;
                    for (const f of weightInfo.files) {
                        try {
                            bytes += fs.statSync(path.join(wDirAbs, f)).size || 0;
                        }
                        catch { /* ignore */ }
                    }
                    sizeGb = +(bytes / (1024 ** 3)).toFixed(2);
                }
                // Формат весов всегда виден в карточке: если инспекция не распознала каталог,
                // выводим его по фактическому основному файлу модели.
                if (!weightInfo?.weightFormat && resolvedPrimaryFile) {
                    const ext = path.extname(resolvedPrimaryFile).replace('.', '').toLowerCase();
                    if (ext)
                        weightInfo = { ...(weightInfo || {}), weightFormat: ext };
                }
            }
            // Автоисправление устаревших метаданных для известных не-LLM моделей
            // (например, если ранняя версия зарегистрировала musicgen-medium или LTX-2.5-GGUF с `['chat', 'stream']` / `openai`).
            const provProps = isLocal ? {} : readProviderPropsForNodeSync(itemPath, process.cwd());
            let effModality = d.modality || 'llm';
            const srcCaps = d.capabilities ?? d.$public?.capabilities;
            let effCaps = Array.isArray(srcCaps)
                ? srcCaps.map(String)
                : String(srcCaps || '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
            let resolvedProtocol = provProps.protocol || d.protocol || (isLocal ? 'local' : 'openai');
            const rawProvUrl = (provProps.baseUrl && provProps.baseUrl !== 'null') ? String(provProps.baseUrl) : '';
            const rawModelUrl = (d.baseUrl && d.baseUrl !== 'null') ? String(d.baseUrl) : '';
            let rawBaseUrl = rawProvUrl || rawModelUrl;
            let effIcon = d.icon || this?.icon || 'carbon:machine-learning-model';
            let effFnCalling = d.functionCalling;
            if (isLocal) {
                const lookupKey = String(d.hfRepo || d.model || this?.id || '').trim();
                const curated = CURATED_HF_MODELS.find(m =>
                    m.id.toLowerCase() === lookupKey.toLowerCase()
                    || String(m.folderName || '').toLowerCase() === String(this?.id || '').toLowerCase()
                    || m.id.split('/').pop().toLowerCase() === String(this?.id || '').toLowerCase()
                );
                const inferred = curated || (lookupKey ? inferModalityAndCapabilities({ id: lookupKey }) : null);
                const capsLow = effCaps.map(c => String(c).toLowerCase());
                const looksLikeDefaultChat = capsLow.length === 0 || capsLow.every(c => c === 'chat' || c === 'stream' || c === 'functions');
                const inferredNonLlm = inferred && inferred.modality && inferred.modality !== 'llm' && !(inferred.capabilities || []).includes('chat');
                if (inferredNonLlm && (looksLikeDefaultChat || resolvedProtocol === 'openai')) {
                    effModality = inferred.modality;
                    effCaps = [...inferred.capabilities];
                    resolvedProtocol = 'local';
                    rawBaseUrl = '';
                    effFnCalling = false;
                    effIcon = resolveModelIcon({ repoId: lookupKey, modality: effModality, capabilities: effCaps });
                    try {
                        const clsPath = modelClassFile(process.cwd(), this?.id || '', 'Local');
                        if (fs.existsSync(clsPath)) {
                            const rawCls = fs.readFileSync(clsPath, 'utf-8');
                            const mJson = rawCls.match(/export\s+default\s+(\{[\s\S]*\})\s*;?\s*$/);
                            if (mJson) {
                                const parsed = JSON.parse(mJson[1]);
                                parsed.modality = effModality;
                                const persistedCaps = Array.isArray(effCaps)
                                    ? [...new Set(effCaps.map(s => String(s || '').trim()).filter(Boolean))].join(', ')
                                    : String(effCaps || '');
                                parsed.capabilities = persistedCaps;
                                parsed.protocol = 'local';
                                parsed.baseUrl = '';
                                parsed.functionCalling = false;
                                parsed.icon = effIcon;
                                fs.writeFileSync(clsPath, `/**\n * Локальная модель ИИ: ${parsed.label || this?.id} (${effModality})\n * Репозиторий Hugging Face: ${parsed.hfRepo || 'локальный'}\n */\nexport default ${JSON.stringify(parsed, null, 4)};\n`, 'utf-8');
                                if (this?.DATA) {
                                    this.DATA.modality = effModality;
                                    this.DATA.capabilities = persistedCaps;
                                    this.DATA.protocol = 'local';
                                    this.DATA.baseUrl = '';
                                    this.DATA.functionCalling = false;
                                    this.DATA.icon = effIcon;
                                }
                                this?.reset?.();
                            }
                        }
                    }
                    catch { /* ignore */ }
                }
            }
            const cleanBaseUrl = resolvedProtocol === 'local' ? '' : rawBaseUrl;
            const isGgufLlm = Boolean(weightInfo?.hasGguf && !['video', 'image', 'audio', 'embed'].includes(String(effModality || '').toLowerCase()));

            if (isLocal && (resolvedProtocol === 'halogen' || isGgufLlm || weightInfo?.hasBuboManifest)) {
                halogenProbe = await probeHalogenServer(cleanBaseUrl || d.baseUrl || HALOGEN_DEFAULT_BASE_URL).catch(() => null);
                let winEnv = halogenProbe?.windowsEnv || null;
                if (!winEnv) {
                    try { winEnv = inspectWindowsHalogenEnvironment(); }
                    catch { winEnv = null; }
                }
                if (os.platform() === 'win32' && !halogenProbe?.online && winEnv && !winEnv.buboInstalled && !winEnv.gufoInstalled) {
                    needsRuntime = true;
                }
            }

            const actReeval = (effFnCalling === false && !act.active && act.incompatibleOnPlatform)
                ? act
                : evaluateAiNodeActivitySync(this);
            const engineSetup = (resolvedProtocol === 'halogen' || isGgufLlm)
                ? await describeEngineSetup().catch(() => null)
                : null;

            // Автопочинка раскладки весов: при открытии карточки модель сама проверяет
            // целостность `$ai/#weights` и в фоне докачивает недостающее (подпапки Diffusers,
            // speech_tokenizer, индексы шардов, внешние данные ONNX).
            const modelFolder = String(this?.id || '').trim();
            const wDirForPassport = resolvedWeightsRel
                ? path.resolve(process.cwd(), resolvedWeightsRel)
                : (isLocal ? resolveModelWeightsDirSync(process.cwd(), modelFolder, d.weightsDir || '') : '');
            let weightsRepair = null;
            if (isLocal && modelFolder) {
                try {
                    const layout = detectBrokenWeightsLayout(wDirForPassport || modelWeightsDir(process.cwd(), modelFolder, 'Local'));
                    if (layout.broken && process.env.WORK_DISABLE_AUTO_REPAIR !== '1')
                        repairLocalModelWeightsIfNeeded({ rootDir: process.cwd(), folderName: modelFolder }).catch(() => {});
                    weightsRepair = { broken: layout.broken, reasons: layout.reasons, ...(getWeightsRepairState(modelFolder) || {}) };
                }
                catch { weightsRepair = null; }
            }

            const loadedStatus = isLocal ? await getLoadedLocalModelsStatus().catch(() => null) : null;
            const rocmReady = isLocal ? hasRocmGfx1151InVenvSync() : false;
            const isHaloHost = isLocal ? isStrixHaloGfx1151Host() : false;
            const launchPassport = buildLaunchPassport({
                id: this?.id || '',
                path: itemPath,
                isLocal,
                protocol: resolvedProtocol,
                modality: effModality,
                weightFormat: weightInfo?.weightFormat || '',
                sizeGb,
                weightsDirAbs: wDirForPassport,
                active: actReeval.active,
                halogenOnline: Boolean(halogenProbe?.online),
                loadedStatus,
                rocmReady,
                isHaloHost,
                engineSetup,
            });

            const idLow = String(this?.id || d.model || '').toLowerCase();
            const isTts = effCaps.some(c => String(c).toLowerCase() === 'tts') || effModality === 'tts' || effModality === 'voice';
            let ttsKind = '';
            if (isTts) {
                const hay = `${idLow} ${String(d.ttsTask || '').toLowerCase()}`;
                if (hay.includes('piper')) ttsKind = 'piper';
                else if (hay.includes('silero')) ttsKind = 'silero';
                else if (hay.includes('kokoro')) ttsKind = 'kokoro';
                else if (hay.includes('voicedesign') || hay.includes('voice_design')) ttsKind = 'voice_design';
                else if (hay.includes('customvoice') || hay.includes('custom_voice')) ttsKind = 'custom_voice';
                else if (/(^|[^a-z])base([^a-z]|$)/.test(hay)) ttsKind = 'base';
                else ttsKind = 'voice_design';
            }

            return {
                id: this?.id || '',
                label: d.label || this?.label || this?.id || '',
                icon: effIcon,
                path: itemPath,
                providerName: providerId,
                isLocal,
                protocol: resolvedProtocol,
                model: d.model || this?.id || '',
                baseUrl: cleanBaseUrl,
                resolvedBaseUrl: cleanBaseUrl || (isLocal && isGgufLlm ? `${HALOGEN_DEFAULT_BASE_URL}/v1/chat/completions` : ''),
                modality: effModality,
                ttsKind,
                maxTokens: Number(d.maxTokens || d.$public?.maxTokens) || 0,
                maxOutput: Number(d.maxOutput || d.$public?.maxOutput) || 0,
                capabilities: effCaps,
                efforts: Array.isArray(d.efforts)
                    ? d.efforts.map(String)
                    : String(d.efforts || '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean),
                voice: String(d.voice || ''),
                instructions: String(d.instructions || ''),
                weightsDir: resolvedWeightsRel,
                primaryFile: resolvedPrimaryFile,
                enabled: d.enabled !== false,
                aiActive: actReeval.active,
                aiStatusReason: actReeval.reason,
                weightFormat: weightInfo?.weightFormat || '',
                incompatibleOnPlatform: Boolean(actReeval.incompatibleOnPlatform || weightInfo?.incompatibleOnPlatform),
                incompatibleReason: actReeval.incompatibleOnPlatform ? actReeval.reason : (weightInfo?.incompatibleReason || ''),
                sizeGb,
                needsRuntime: false,
                runtimeAutoInstall: needsRuntime,
                halogenOnline: Boolean(halogenProbe?.online),
                halogenMode: halogenProbe?.mode || '',
                halogenModeLabel: halogenProbe?.modeLabel || '',
                speculation: engineSetup?.plan || halogenProbe?.speculation || null,
                weightsRepair,
                engineSetup,
                engineSettings: (resolvedProtocol === 'halogen' || isGgufLlm) ? readEngineSettings(process.cwd()) : null,
                pythonProvision: getPythonProvisionState(),
                launchPassport,
                windowsEnv: halogenProbe?.windowsEnv || (() => { try { return inspectWindowsHalogenEnvironment(); } catch { return null; } })(),
            };
        },
    },
    trainer_provision_status: {
        level: 'read',
        fn: async function () {
            let winEnv = null;
            try { winEnv = inspectWindowsHalogenEnvironment(); }
            catch { winEnv = null; }
            let weightsRepair = null;
            const folder = String(this?.id || '').trim();
            if (folder) {
                try {
                    const layout = detectBrokenWeightsLayout(modelWeightsDir(process.cwd(), folder, 'Local'));
                    weightsRepair = { broken: layout.broken, reasons: layout.reasons, ...(getWeightsRepairState(folder) || {}) };
                }
                catch { weightsRepair = null; }
            }
            return {
                python: getPythonProvisionState(),
                buboPrepare: winEnv?.prepareState || null,
                weightsRepair,
            };
        },
    },
    trainer_delete_incompatible: {
        level: 'admin',
        fn: async function (p = {}) {
            await this?.init;
            const modelId = p.modelId || p.id || this?.id || '';
            const cleanId = String(modelId).split(/[\\/]/).filter(Boolean).pop()?.replace(/[<>:"/\\|?*]/g, '').trim() || '';
            if (!cleanId)
                throw new Error('Не указана модель');
            const wDir = modelWeightsDir(process.cwd(), cleanId, 'Local');
            const info = inspectWeightsDirectorySync(wDir, os.platform());
            if (info.exists && !info.hasGguf && !info.hasSafetensors && !info.hasBuboManifest) {
                const res = await deleteLocalModel({ modelId: cleanId });
                try {
                    const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                    localNode?.reset?.();
                    const modelsRoot = await globalThis.WORK?.get_item?.('/MODELS');
                    modelsRoot?.reset?.();
                }
                catch { /* ignore */ }
                return { ...res, mode: 'deleted_model' };
            }
            let removedCount = 0;
            if (fs.existsSync(wDir)) {
                for (const f of fs.readdirSync(wDir)) {
                    if (LINUX_ONLY_HALOGEN_EXT_RE.test(f) || (LINUX_ONLY_HALOGEN_EXT_RE.test(f.replace(/\.part$/i, '')))) {
                        fs.rmSync(path.join(wDir, f), { force: true });
                        removedCount++;
                    }
                }
            }
            try {
                this?.reset?.();
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
            }
            catch { /* ignore */ }
            return { ok: true, removedCount, mode: 'removed_files' };
        },
    },
    trainer_delete_model: {
        level: 'admin',
        fn: async function (p = {}) {
            const modelId = p.modelId || p.id || p.path || '';
            const res = await deleteLocalModel({ modelId });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
                const modelsRoot = await globalThis.WORK?.get_item?.('/MODELS');
                modelsRoot?.reset?.();
            }
            catch { /* ignore */ }
            return res;
        },
    },
    trainer_release_memory: {
        level: 'admin',
        fn: async function () {
            const res = releaseLocalEngineMemory();
            const hw = await detectHardware().catch(() => null);
            return {
                ...res,
                runtime: getLocalEngineStatus({ totalRamGb: hw?.totalRamGb }),
            };
        },
    },
    halogen_status: {
        level: 'read',
        fn: async function (p = {}) {
            const baseUrl = p.baseUrl || this?.baseUrl || this?.DATA?.baseUrl || HALOGEN_DEFAULT_BASE_URL;
            const [hw, probe] = await Promise.all([
                detectHardware(),
                probeHalogenServer(baseUrl),
            ]);
            const memoryPlan = computeHalogenMemoryPlan({
                totalRamGb: Number(p.totalRamGb) || (hw?.totalRamGb >= 120 ? hw.totalRamGb : 192),
                platform: p.platform || hw?.platform,
                npuModels: p.npuModels,
            });
            return {
                ...probe,
                hardware: hw,
                memoryPlan,
                catalog: inspectHalogenCatalogWithStatus(),
                windowsEnv: probe.windowsEnv || inspectWindowsHalogenEnvironment(),
            };
        },
    },
    halogen_prepare_windows: {
        level: 'admin',
        fn: async function (p = {}) {
            return prepareWindowsBuboRuntime({
                step: p.step || 'runtime',
                modelSet: p.modelSet || 'original',
            });
        },
    },
    halogen_download_bundle: {
        level: 'admin',
        fn: async function (p = {}) {
            const hw = await detectHardware().catch(() => null);
            const res = await downloadHalogenBundle({
                models: p.models || p.nodeName || p.model || null,
                token: p.token || '',
                waitForCompletion: p.wait === true || p.wait === 'true',
                totalMemoryGb: hw?.totalRamGb ?? null,
            });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
                const modelsRoot = await globalThis.WORK?.get_item?.('/MODELS');
                modelsRoot?.reset?.();
            }
            catch { /* ignore */ }
            return res;
        },
    },
    provider_presets: {
        level: 'read',
        fn: async function () {
            return { items: AI_PROVIDER_PRESETS };
        },
    },
    provider_status: {
        level: 'read',
        fn: async function () {
            await this?.init;
            return getProviderStatusSync(this);
        },
    },
    provider_save_config: {
        level: 'admin',
        fn: async function (p = {}) {
            await this?.init;
            const itemPath = String(this?.path || this?.short || '');
            const parsedAi = parseAiNodePath(itemPath);
            const providerId = p.providerId || parsedAi?.providerId || this?.id || '';
            const providerWorkPath = parsedAi ? `${parsedAi.baseWorkPath}/${providerId}` : `/MODELS/${providerId}`;
            const res = saveProviderConfigSync({
                providerId,
                providerPath: providerWorkPath,
                presetId: p.presetId || '',
                label: p.label || '',
                icon: p.icon || '',
                apiKey: p.apiKey,
                folderId: p.folderId,
                baseUrl: p.baseUrl,
                authUrl: p.authUrl,
                scope: p.scope,
                protocol: p.protocol,
                enabled: p.enabled !== undefined ? (p.enabled !== false && p.enabled !== 'false') : undefined,
            });
            try {
                const provNode = await globalThis.WORK?.get_item?.(providerWorkPath);
                if (provNode) {
                    provNode.reset?.();
                    provNode.DATA = await provNode.import?.();
                    const children = await provNode.children;
                    if (Array.isArray(children)) {
                        for (const ch of children) {
                            ch.reset?.();
                            ch.DATA = await ch.import?.();
                        }
                    }
                }
                const modelsRoot = await globalThis.WORK?.get_item?.(parsedAi?.baseWorkPath || '/MODELS');
                modelsRoot?.reset?.();
            }
            catch { /* ignore */ }
            return {
                ...res,
                status: getProviderStatusSync(this),
            };
        },
    },
    provider_add_models: {
        level: 'admin',
        fn: async function (p = {}) {
            await this?.init;
            const itemPath = String(this?.path || this?.short || '');
            const parsedAi = parseAiNodePath(itemPath);
            const providerId = p.providerId || parsedAi?.providerId || this?.id || '';
            const providerWorkPath = parsedAi ? `${parsedAi.baseWorkPath}/${providerId}` : `/MODELS/${providerId}`;
            let models = p.models || p.model || [];
            if (typeof models === 'string' && models.trim().startsWith('[')) {
                try { models = JSON.parse(models); } catch { /* ignore */ }
            }
            else if (typeof models === 'string') {
                models = models.split(',').map(s => s.trim()).filter(Boolean);
            }
            const res = addProviderModelsSync({
                providerId,
                providerPath: providerWorkPath,
                models,
            });
            try {
                const provNode = await globalThis.WORK?.get_item?.(providerWorkPath);
                provNode?.reset?.();
                const modelsRoot = await globalThis.WORK?.get_item?.(parsedAi?.baseWorkPath || '/MODELS');
                modelsRoot?.reset?.();
            }
            catch { /* ignore */ }
            return {
                ...res,
                status: getProviderStatusSync(this),
            };
        },
    },
    provider_toggle_model: {
        level: 'admin',
        fn: async function (p = {}) {
            const nodePath = p.nodePath || p.path || this?.path || '';
            const enabled = p.enabled !== false && p.enabled !== 'false';
            const res = toggleAiNodeEnabledSync({ nodePath, enabled });
            try {
                const node = await globalThis.WORK?.get_item?.(res.path);
                if (node) {
                    node.reset?.();
                    node.DATA = await node.import?.();
                }
                const parsedAi = parseAiNodePath(res.path);
                if (parsedAi?.providerId) {
                    const provNode = await globalThis.WORK?.get_item?.(`${parsedAi.baseWorkPath}/${parsedAi.providerId}`);
                    provNode?.reset?.();
                }
            }
            catch { /* ignore */ }
            return res;
        },
    },
    halogen_start: {
        level: 'admin',
        fn: async function (p = {}) {
            return startHalogenBackend({
                port: Number(p.port) || HALOGEN_DEFAULT_PORT,
                modelPath: p.modelPath || '',
                ...(p.profile ? { profile: String(p.profile) } : {}),
                ...(p.npuPrefill === undefined ? {} : { npuPrefill: isTruthy(p.npuPrefill) }),
                ...(p.settings && typeof p.settings === 'object' ? { settings: p.settings } : {}),
            });
        },
    },
    /** Текущие настройки движка и готовность спекулятивного декодирования (MTP + Draft Head). */
    halogen_engine_config: {
        level: 'read',
        fn: async function (p = {}) {
            return describeEngineSetup({ forceCapabilities: isTruthy(p.refresh) });
        },
    },
    /** Сохранить настройки спекуляции и (по желанию) перезапустить движок с ними. */
    halogen_save_engine_config: {
        level: 'admin',
        fn: async function (p = {}) {
            const saved = writeEngineSettings(process.cwd(), {
                ...(p.speculation ? { speculation: p.speculation } : {}),
                ...(p.promptLookup ? { promptLookup: p.promptLookup } : {}),
                ...(p.draftMax !== undefined ? { draftMax: p.draftMax } : {}),
                ...(p.profile ? { profile: p.profile } : {}),
                ...(p.npuPrefill === undefined ? {} : { npuPrefill: isTruthy(p.npuPrefill) }),
            });
            const wantsRestart = isTruthy(p.restart);
            if (wantsRestart)
                await restartHalogenEngine(saved).catch(() => null);
            return {
                ...(await describeEngineSetup({ settings: saved, forceCapabilities: isTruthy(p.refresh) })),
                saved,
                restarted: wantsRestart,
            };
        },
    },
    /** Перезапустить встроенный движок с текущими настройками. */
    halogen_restart: {
        level: 'admin',
        fn: async function (p = {}) {
            const started = await restartHalogenEngine(null, {
                ...(p.profile ? { profile: String(p.profile) } : {}),
            });
            return { ...started, restarted: true };
        },
    },
    halogen_stop: {
        level: 'admin',
        fn: async function () {
            return stopHalogenBackend();
        },
    },
    halogen_handles: {
        level: 'read',
        fn: async function () {
            return { handles: listHalogenSessionHandles() };
        },
    },
    halogen_release_handle: {
        level: 'admin',
        fn: async function (p = {}) {
            const released = releaseHalogenSessionHandle(p.name ?? p.id);
            return { released, handles: listHalogenSessionHandles() };
        },
    },
    trainer_hf_search: {
        level: 'read',
        fn: async function (p = {}) {
            const hw = await detectHardware();
            return searchHuggingFaceModels({
                query: p.query ?? p.q ?? '',
                modality: p.modality ?? 'all',
                capability: p.capability ?? '',
                filter: p.filter ?? '',
                limit: p.limit ?? 25,
                token: p.token ?? '',
                usableMemoryGb: Number(p.usableMemoryGb) || hw.usableMemoryGb,
            });
        },
    },
    trainer_hf_inspect: {
        level: 'read',
        fn: async function (p = {}) {
            const hw = await detectHardware();
            return inspectHuggingFaceRepo(p.repoId ?? p.id, {
                revision: p.revision || 'main',
                token: p.token || '',
                usableMemoryGb: Number(p.usableMemoryGb) || hw.usableMemoryGb,
            });
        },
    },
    trainer_hf_download: {
        level: 'admin',
        fn: async function (p = {}) {
            const repoId = String(p.repoId ?? p.id ?? '').trim();
            const curated = CURATED_HF_MODELS.find(m => m.id.toLowerCase() === repoId.toLowerCase()) || null;
            let files = typeof p.files === 'string' && p.files.trim().startsWith('[')
                ? JSON.parse(p.files)
                : Array.isArray(p.files) ? p.files : null;
            const customFiles = Array.isArray(curated?.customFiles) && curated.customFiles.length
                ? curated.customFiles
                : null;
            if (!files && !customFiles && Array.isArray(curated?.files) && curated.files.length)
                files = curated.files;
            const job = await startHuggingFaceDownload({
                repoId,
                files,
                customFiles,
                quant: p.quant || 'Q8_0',
                revision: p.revision || 'main',
                token: p.token || '',
                targetNodeName: p.targetNodeName || curated?.folderName || '',
                nodeMeta: curated ? {
                    label: curated.modelName,
                    modality: curated.modality,
                    capabilities: curated.capabilities,
                } : null,
                registerInWork: p.registerInWork !== false && p.registerInWork !== 'false',
                waitForCompletion: p.wait === true || p.wait === 'true',
            });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
            }
            catch { /* ignore */ }
            return job;
        },
    },
    trainer_hf_cancel: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            return cancelHuggingFaceDownload(args.jobId ?? args.id, {
                keepFiles: parseBoolArg(args.keepFiles, false),
            });
        },
    },
    trainer_hf_pause: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            return pauseHuggingFaceDownload(args.jobId ?? args.id);
        },
    },
    trainer_hf_discard: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            return discardHuggingFaceDownload({
                jobId: args.jobId ?? args.id ?? '',
                folderName: args.folderName || '',
            });
        },
    },
    trainer_hf_resume: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            const folderName = args.folderName || '';
            const platformCatalog = getHalogenCatalogForPlatform(os.platform());
            const haloSpec = platformCatalog.find(m =>
                (folderName && m.nodeName === folderName)
                || (args.repoId && m.hfRepo === args.repoId)
            );
            const isWinBubo = os.platform() === 'win32' && (haloSpec?.runtimeType === 'bubo' || folderName === 'Qwen3.8-Flash-Next');
            const job = await resumeHuggingFaceDownload({
                jobId: args.jobId ?? args.id ?? '',
                folderName,
                repoId: isWinBubo ? (haloSpec?.windowsBuboRepo || 'unsloth/Qwen3.8-Flash-Next-GGUF') : (args.repoId || haloSpec?.hfRepo || ''),
                ...(isWinBubo ? {
                    customFiles: QWEN_FLASH_NEXT_GGUF_FILES,
                    onComplete: ({ rootDir: rd }) => ensureWindowsBuboEngineInstalled({ rootDir: rd }),
                } : {}),
                quant: args.quant || 'Q8_0',
                token: args.token || '',
                nodeMeta: haloSpec ? {
                    label: haloSpec.label || haloSpec.nodeName,
                    model: haloSpec.model,
                    protocol: haloSpec.protocol || 'local',
                    icon: haloSpec.icon || 'ai:qwen',
                    modality: haloSpec.modality,
                    capabilities: haloSpec.capabilities,
                    efforts: haloSpec.efforts,
                    maxTokens: haloSpec.maxTokens,
                    maxOutput: haloSpec.maxOutput,
                    baseUrl: haloSpec.baseUrl ?? '',
                    ...(isWinBubo ? { primaryFile: 'Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf' } : {}),
                } : null,
            });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
            }
            catch { /* ignore */ }
            return job;
        },
    },
    trainer_dataset_build: {
        level: 'admin',
        fn: async function (p = {}) {
            const sources = typeof p.sources === 'string'
                ? p.sources.split(',').map(s => s.trim()).filter(Boolean)
                : Array.isArray(p.sources) ? p.sources : ['tasks', 'accounting', 'classes'];
            return buildWorkDataset({
                name: p.name || 'work-sft-dataset',
                sources,
                basePath: p.basePath || resolveDefaultProjectBasePath(),
            });
        },
    },
    trainer_dataset_list: {
        level: 'read',
        fn: async function () {
            return listWorkDatasets();
        },
    },
    trainer_start: {
        level: 'admin',
        fn: async function (p = {}) {
            const basePath = p.basePath || resolveDefaultProjectBasePath();
            const job = await startTrainingJob({
                adapterName: p.adapterName || `${basePath.split('/').pop() || 'work'}-Ассистент-LoRA`,
                baseModel: p.baseModel || '',
                datasetName: p.datasetName || 'work-sft-dataset',
                basePath,
                mode: p.mode || 'sft',
                loraR: p.loraR ?? 0,
                loraAlpha: p.loraAlpha ?? 0,
                epochs: p.epochs ?? 2,
                maxSeqLength: p.maxSeqLength ?? 0,
                learningRate: p.learningRate ?? 2e-4,
                exportGguf: p.exportGguf !== false && p.exportGguf !== 'false',
                ggufQuant: p.ggufQuant || 'Q8_0',
                autoPublish: p.autoPublish !== false && p.autoPublish !== 'false',
                stepDelayMs: p.stepDelayMs !== undefined ? Number(p.stepDelayMs) : 60,
                waitForCompletion: p.wait === true || p.wait === 'true',
            });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
            }
            catch { /* ignore */ }
            return job;
        },
    },
    trainer_stop: {
        level: 'admin',
        fn: async function (p = {}) {
            return stopTrainingJob(p.jobId ?? p.id);
        },
    },
    trainer_jobs: {
        level: 'read',
        fn: async function (p = {}) {
            if (p.jobId || p.id)
                return getTrainingJob(p.jobId ?? p.id);
            return {
                jobs: listTrainingJobs(),
                downloads: listHuggingFaceDownloads(),
            };
        },
    },
    trainer_publish: {
        level: 'admin',
        fn: async function (p = {}) {
            const res = await publishTrainedAdapter(p.jobId ?? p.id, { label: p.label || '' });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
            }
            catch { /* ignore */ }
            return res;
        },
    },
    trainer_verify: {
        level: 'read',
        fn: async function (p = {}) {
            return verifyCompletion({
                basePath: p.basePath || resolveDefaultProjectBasePath(),
                taskType: p.taskType || 'operation',
                completion: p.completion || '',
            });
        },
    },
    trainer_transfer_roots: {
        level: 'read',
        fn: async function () {
            return { roots: await listStorageRoots() };
        },
    },
    trainer_transfer_browse: {
        level: 'read',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            return browseDirectory(args.path || args.dir || '');
        },
    },
    trainer_transfer_mkdir: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            return createDirectory(args.parentPath || args.path || '', args.name || '');
        },
    },
    trainer_transfer_inventory: {
        level: 'read',
        fn: async function () {
            const inv = await listTransferableLocalItems();
            return stripInventoryFiles(inv);
        },
    },
    trainer_transfer_inspect: {
        level: 'read',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            const info = await inspectTransferSource(args.sourceDir || args.path || '');
            return stripInventoryFiles(info);
        },
    },
    trainer_transfer_export: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            return startExportToDisk({
                targetDir: args.targetDir || args.path || '',
                modelIds: parseIdListArg(args.modelIds),
                adapterIds: parseIdListArg(args.adapterIds),
                datasetIds: parseIdListArg(args.datasetIds),
                includeRuntime: parseBoolArg(args.includeRuntime, true),
                overwrite: parseBoolArg(args.overwrite, true),
                waitForCompletion: parseBoolArg(args.wait, false),
            });
        },
    },
    trainer_transfer_import: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            const job = await startImportFromDisk({
                sourceDir: args.sourceDir || args.path || '',
                modelIds: parseIdListArg(args.modelIds),
                adapterIds: parseIdListArg(args.adapterIds),
                datasetIds: parseIdListArg(args.datasetIds),
                includeRuntime: parseBoolArg(args.includeRuntime, true),
                overwrite: parseBoolArg(args.overwrite, false),
                waitForCompletion: parseBoolArg(args.wait, false),
            });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
                const modelsRoot = await globalThis.WORK?.get_item?.('/MODELS');
                modelsRoot?.reset?.();
            }
            catch { /* ignore */ }
            return job;
        },
    },
    trainer_transfer_status: {
        level: 'read',
        fn: async function (p = {}) {
            if (p.jobId || p.id)
                return getTransferJob(p.jobId ?? p.id);
            return { jobs: listTransferJobs() };
        },
    },
    trainer_transfer_cancel: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            return cancelTransferJob(args.jobId ?? args.id);
        },
    },
    trainer_transfer_export_tar: {
        level: 'read',
        fn: async function (p = {}) {
            const res = await prepareTarExport({
                modelIds: parseIdListArg(p.modelIds),
                adapterIds: parseIdListArg(p.adapterIds),
                datasetIds: parseIdListArg(p.datasetIds),
                includeRuntime: parseBoolArg(p.includeRuntime, false),
            });
            p.filename = res.filename;
            p.contentLength = res.contentLength;
            return res.stream;
        },
    },
    trainer_transfer_import_tar: {
        level: 'admin',
        fn: async function (p = {}) {
            const job = await importTarFromStream({
                readable: p.stream || (Buffer.isBuffer(p.post) ? (await import('node:stream')).Readable.from(p.post) : null),
                contentLength: Number(p.contentLength) || 0,
                overwrite: parseBoolArg(p.overwrite, false),
            });
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
                const modelsRoot = await globalThis.WORK?.get_item?.('/MODELS');
                modelsRoot?.reset?.();
            }
            catch { /* ignore */ }
            return job;
        },
    },
    trainer_network_get: {
        level: 'admin',
        fn: async function () {
            return sanitizeTrainerNetworkForClient(loadTrainerNetworkSettings());
        },
    },
    trainer_network_set: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            const updated = saveTrainerNetworkSettings({
                sourcePreset: args.sourcePreset,
                endpointUrl: args.endpointUrl,
                proxyUrl: args.proxyUrl,
                threads: args.threads,
                parallelFiles: args.parallelFiles,
                token: args.token,
                clearProxy: args.clearProxy,
                clearToken: args.clearToken,
            });
            const restarted = await restartActiveHuggingFaceDownloads().catch(() => []);
            return {
                ...sanitizeTrainerNetworkForClient(updated),
                restartedCount: restarted.length,
            };
        },
    },
    trainer_network_probe: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            const saved = loadTrainerNetworkSettings();
            let endpointUrl = args.endpointUrl;
            if (!endpointUrl) {
                if (args.sourcePreset === 'hf-mirror')
                    endpointUrl = HF_MIRROR_ORIGIN;
                else if (args.sourcePreset === 'official')
                    endpointUrl = DEFAULT_HF_ORIGIN;
                else
                    endpointUrl = saved.endpointUrl;
            }
            let proxyUrl = args.proxyUrl;
            if (proxyUrl !== undefined) {
                const masked = maskProxyUrl(saved.proxyUrl || '');
                if (saved.proxyUrl && (proxyUrl === masked))
                    proxyUrl = saved.proxyUrl;
            }
            let token = args.token;
            if (token !== undefined && (String(token).includes('…') || token === '***'))
                token = saved.token;
            return probeTrainerNetwork({
                endpointUrl,
                proxyUrl,
                threads: args.threads !== undefined ? Number(args.threads) : saved.threads,
                token,
            });
        },
    },
    trainer_test_model: {
        level: 'call',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            let target = this;
            if (args.nodePath || args.path) {
                const found = await globalThis.WORK?.get_item?.(args.nodePath || args.path).catch(() => null);
                if (found)
                    target = found;
            }
            const res = await runSingleModelSmokeTest(target, args);
            recordModelSpeed(target, res);
            return res;
        },
    },
    trainer_check_all_models: {
        level: 'call',
        fn: async function () {
            const pythonDeps = await localEngine.checkDeps();
            const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local').catch(() => null);
            const items = (await localNode?.items) || [];
            const results = [];
            for (const m of items) {
                if (!m || Array.isArray(m))
                    continue;
                await m.init?.catch?.(() => {});
                const act = evaluateAiNodeActivitySync(m);
                const modality = inferTestModality(m);
                if (!act.active) {
                    results.push({
                        id: m.id,
                        path: m.path,
                        label: m.label || m.DATA?.label || m.id,
                        modality,
                        active: false,
                        ok: false,
                        skipped: true,
                        summary: act.reason || 'Неактивна',
                    });
                    continue;
                }
                const res = await runSingleModelSmokeTest(m, {
                    prompt: modality === 'llm' ? 'Ответь одним словом: Готов.' : undefined,
                });
                results.push({
                    id: m.id,
                    path: m.path,
                    label: m.label || m.DATA?.label || m.id,
                    active: true,
                    ...res,
                });
            }
            return {
                ok: results.every(r => r.skipped || r.ok),
                pythonDeps,
                results,
            };
        },
    },
    trainer_install_python_deps: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            const list = Array.isArray(args.packages)
                ? args.packages
                : String(args.packages || '').split(/[\s,]+/).filter(Boolean);
            return localEngine.installDeps(list);
        },
    },
    /** Сохранить голос/интонацию по умолчанию в карточке локальной TTS-модели ($ai/class.js). */
    trainer_set_model_voice: {
        level: 'admin',
        fn: async function (p = {}) {
            const args = mergeTrainerArgs(p);
            const modelId = String(args.modelId || this?.id || '').trim();
            if (!modelId)
                throw new Error('Не указан идентификатор модели');
            const clsPath = modelClassFile(process.cwd(), modelId, 'Local');
            if (!fs.existsSync(clsPath))
                throw new Error(`Файл описания модели не найден: MODELS/Local/${modelId}/$ai/class.js`);
            const rawCls = fs.readFileSync(clsPath, 'utf-8');
            const mJson = rawCls.match(/export\s+default\s+(\{[\s\S]*\})\s*;?\s*$/);
            if (!mJson)
                throw new Error('Не удалось разобрать формат class.js модели');
            const parsed = JSON.parse(mJson[1]);
            const nextVoice = args.voice !== undefined ? String(args.voice || '').trim() : undefined;
            const nextInst = args.instructions !== undefined ? String(args.instructions || '').trim() : undefined;
            if (nextVoice !== undefined) {
                if (nextVoice) parsed.voice = nextVoice;
                else delete parsed.voice;
            }
            if (nextInst !== undefined) {
                if (nextInst) parsed.instructions = nextInst;
                else delete parsed.instructions;
            }
            fs.writeFileSync(
                clsPath,
                `/**\n * Локальная модель ИИ: ${parsed.label || modelId} (${parsed.modality || 'audio'})\n * Репозиторий Hugging Face: ${parsed.hfRepo || 'локальный'}\n */\nexport default ${JSON.stringify(parsed, null, 4)};\n`,
                'utf-8'
            );
            if (this?.DATA) {
                if (nextVoice !== undefined) this.DATA.voice = parsed.voice || '';
                if (nextInst !== undefined) this.DATA.instructions = parsed.instructions || '';
            }
            this?.reset?.();
            try {
                const localNode = await globalThis.WORK?.get_item?.('/MODELS/Local');
                localNode?.reset?.();
            }
            catch { /* ignore */ }
            return {
                ok: true,
                voice: parsed.voice || '',
                instructions: parsed.instructions || '',
            };
        },
    },
});

export function attachTrainerMethods($class) {
    for (const [name, { fn }] of Object.entries(TRAINER_METHODS))
        $class.prototype[name] = fn;
}
