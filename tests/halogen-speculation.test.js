/**
 * Спекулятивное декодирование Halowin Bubo (v0.1.2) и автоподготовка локальных сред:
 *  - профиль `default` + `--mtp-draft-vocab auto` (для кириллицы и кода);
 *  - штатные флаги и переменные `GUFO_DENSE_TWIN_MODEL` / `GUFO_DRAFT_OUT_MODEL` без тихого отключения MTP;
 *  - сигнатура запуска `#runtime/engine-state.json` и парсинг Prometheus-счётчиков `:8731/metrics`;
 *  - автоматический подбор пакетов Python/ONNX по модальности и обновление системных UI-хендлеров.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {
    parseEngineHelpFlags,
    resolveSpeculationPlan,
    readEngineSettings,
    writeEngineSettings,
    startHalogenBackend,
    stopHalogenBackend,
    parseHalogenPrometheusText,
    computeHalogenMetricsDelta,
    computeBuboLaunchSignature,
    packagesForModality,
    DEFAULT_ENGINE_SETTINGS,
} from '../sources/modules/trainer/index.js';
import { isCoreEnginePath } from '../sources/host/auto-updater.js';

const BUBO_HELP_TEXT = `
Usage: bubo serve llm [options]

Options:
  --host <addr>                 Bind address (default 127.0.0.1)
  --port <num>                  Listen port
  --model <path>                Main GGUF model
  --mtp-model <path>            MTP predictor weights
  --twin-model <path>           Dense twin weights
  --draft-head-model <path>     Draft head weights
  --speculative <mode>          Speculative draft backend: mtp | off | dflash2 | dspark
  --mtp-draft-vocab <mode>      MTP draft head vocabulary: auto | latin | full
  --draft-tokens <n>            Maximum speculative draft length (default 7)
  --prompt-lookup               Propose tokens from earlier conversation match
  --no-prompt-lookup            Turn off prompt lookup proposals
  --no-mtp                      Turn off MTP defaults and speculative decode
  --no-twin                     Omit default dense twin
  --no-draft-head               Omit default Q4_K draft head
  --npu-prefill <on|off>        Ryzen AI NPU prefill
  --profile <name>              default | subagents | exact | stock
`;

const SIDECARS = {
    mtpModel: 'C:/w/mtp.gguf',
    twinModel: 'C:/w/twin.gguf',
    draftHeadModel: 'C:/w/draft.gguf',
    mmprojModel: 'C:/w/mmproj.gguf',
};

function capsFromHelp(text = BUBO_HELP_TEXT) {
    const flags = parseEngineHelpFlags(text);
    return {
        flags,
        known: flags.length > 0,
        speculative: flags.includes('--speculative'),
        mtpDraftVocabFlag: flags.includes('--mtp-draft-vocab'),
        draftTokensFlag: flags.includes('--draft-tokens'),
        promptLookupFlag: flags.includes('--prompt-lookup'),
        noPromptLookupFlag: flags.includes('--no-prompt-lookup'),
        draftMaxFlag: flags.includes('--draft-tokens'),
        lookupFlag: flags.includes('--prompt-lookup') ? '--prompt-lookup' : '',
    };
}

describe('Спекулятивное декодирование Halowin Bubo v0.1.2 и автоподготовка сред', () => {
    it('1. По умолчанию выбран профиль default и словарь черновика auto (без latin-просадки на русском тексте)', () => {
        assert.equal(DEFAULT_ENGINE_SETTINGS.profile, 'default');
        assert.equal(DEFAULT_ENGINE_SETTINGS.mtpDraftVocab, 'auto');
        assert.equal(DEFAULT_ENGINE_SETTINGS.draftMax, 7);
    });

    it('2. Разбор флагов Bubo из --help и сборка полного плана спекуляции с GUFO_DENSE_TWIN_MODEL / GUFO_DRAFT_OUT_MODEL', () => {
        const flags = parseEngineHelpFlags(BUBO_HELP_TEXT);
        assert.ok(flags.includes('--speculative'));
        assert.ok(flags.includes('--mtp-draft-vocab'));
        assert.ok(flags.includes('--draft-tokens'));

        const plan = resolveSpeculationPlan({
            settings: { speculation: 'auto', promptLookup: 'auto' },
            capabilities: capsFromHelp(),
            sidecars: SIDECARS,
        });
        assert.equal(plan.mode, 'explicit');
        assert.equal(plan.enabled, true);
        assert.equal(plan.promptLookup, true);
        assert.equal(plan.args[plan.args.indexOf('--speculative') + 1], 'mtp');
        assert.equal(plan.args[plan.args.indexOf('--mtp-draft-vocab') + 1], 'auto');
        assert.equal(plan.envVars.GUFO_DENSE_TWIN_MODEL, SIDECARS.twinModel);
        assert.equal(plan.envVars.GUFO_DRAFT_OUT_MODEL, SIDECARS.draftHeadModel);
        assert.ok(!plan.args.includes('--lookup-cache-dynamic'), 'чужой флаг llama.cpp не передаётся в Bubo');
    });

    it('3. Полное выключение спекуляции передаёт --no-mtp / --no-twin / --no-draft-head без подключения sidecar-весов', () => {
        const plan = resolveSpeculationPlan({
            settings: { speculation: 'off', promptLookup: 'off' },
            capabilities: capsFromHelp(),
            sidecars: SIDECARS,
        });
        assert.equal(plan.mode, 'off');
        assert.equal(plan.enabled, false);
        assert.ok(plan.args.includes('--no-mtp'));
        assert.ok(!plan.args.includes('--mtp-model'));
        assert.deepEqual(plan.envVars, {});
    });

    it('4. Без MTP-весов спекуляция помечается недоступной', () => {
        const plan = resolveSpeculationPlan({
            settings: { speculation: 'auto' },
            capabilities: capsFromHelp(),
            sidecars: { mmprojModel: SIDECARS.mmprojModel },
        });
        assert.equal(plan.mode, 'unavailable');
        assert.equal(plan.enabled, false);
        assert.deepEqual(plan.args, []);
    });

    it('5. Режим «Включено» передаёт штатный флаг Bubo --draft-tokens и --no-prompt-lookup при отключении кэша подсказок', () => {
        const plan = resolveSpeculationPlan({
            settings: { speculation: 'on', draftMax: 10, promptLookup: 'off' },
            capabilities: capsFromHelp(),
            sidecars: SIDECARS,
        });
        assert.equal(plan.enabled, true);
        assert.equal(plan.args[plan.args.indexOf('--draft-tokens') + 1], '10');
        assert.ok(plan.args.includes('--no-prompt-lookup'));
    });

    it('6. Настройки движка: автообновление старого неявного subagents → default и сохранение явного профиля', async () => {
        const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-engine-settings-'));
        try {
            // Имитируем старый engine.json от 1.0.42 без profileExplicit
            const rtDir = path.join(root, 'MODELS', 'Local', '$provider', '#runtime');
            await fsp.mkdir(rtDir, { recursive: true });
            await fsp.writeFile(path.join(rtDir, 'engine.json'), JSON.stringify({ profile: 'subagents', speculation: 'auto' }), 'utf8');
            assert.equal(readEngineSettings(root).profile, 'default', 'неявный старый subagents автоматически обновляется до default');

            const saved = writeEngineSettings(root, { profile: 'subagents', draftMax: 99, npuPrefill: false });
            assert.equal(saved.profile, 'subagents', 'явно выбранный профиль сохраняется');
            assert.equal(saved.draftMax, 32);
            assert.equal(saved.npuPrefill, false);
        }
        finally {
            await fsp.rm(root, { recursive: true, force: true });
        }
    });

    it('7. startHalogenBackend запускает bubo.exe с --profile default, --mtp-draft-vocab auto, env GUFO_* и НЕ отключает MTP тихо при выходе', async () => {
        const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-bubo-spec-'));
        try {
            const binDir = path.join(root, 'MODELS', 'Local', '$provider', '#runtime', 'bubo', 'bin');
            const rocmDir = path.join(root, 'MODELS', 'Local', '$provider', '#runtime', 'bubo', 'runtime', 'rocm-10.0.0-gfx1151');
            const weightsDir = path.join(root, 'MODELS', 'Local', 'Qwen3.8-Flash-Next', '$ai', '#weights');
            await fsp.mkdir(binDir, { recursive: true });
            await fsp.mkdir(rocmDir, { recursive: true });
            for (const sub of ['mtp', 'mmproj', 'twin', 'draft_head'])
                await fsp.mkdir(path.join(weightsDir, sub), { recursive: true });

            await fsp.writeFile(path.join(binDir, 'bubo.exe'), 'MZ_FAKE');
            const files = {
                main: path.join(weightsDir, 'Qwen3.8-Flash-Next-UD-Q4_K_XL-00001-of-00004.gguf'),
                mtp: path.join(weightsDir, 'mtp', 'mtp-Qwen3.8-Flash-Next-shared-Q8_0.gguf'),
                mmproj: path.join(weightsDir, 'mmproj', 'mmproj-Qwen3.8-Flash-Next-BF16.gguf'),
                twin: path.join(weightsDir, 'twin', 'iq4-nofullattn-nohc.gguf'),
                draft: path.join(weightsDir, 'draft_head', 'draft-out-q4k.gguf'),
            };
            for (const p of Object.values(files))
                await fsp.writeFile(p, 'GGUF');

            const spawned = [];
            const mockSpawn = (cmd, args, opts) => {
                const listeners = {};
                const proc = {
                    pid: 6150 + spawned.length,
                    stdout: { on: () => {} },
                    stderr: { on: () => {} },
                    on(ev, cb) { listeners[ev] = cb; },
                    unref: () => {},
                    kill: () => {},
                    emitExit(code) { listeners.exit?.(code, null); },
                };
                spawned.push({ cmd, args, opts, proc });
                return proc;
            };

            const started = await startHalogenBackend({
                rootDir: root,
                port: 59971,
                spawnImpl: mockSpawn,
                capabilities: capsFromHelp(),
            });
            assert.equal(started.mode, 'bubo-windows');
            assert.equal(started.speculation.enabled, true);
            assert.ok(started.signature?.length >= 12);
            assert.equal(spawned.length, 1);

            const { args, opts } = spawned[0];
            assert.equal(args[args.indexOf('--profile') + 1], 'default');
            assert.equal(args[args.indexOf('--speculative') + 1], 'mtp');
            assert.equal(args[args.indexOf('--mtp-draft-vocab') + 1], 'auto');
            assert.equal(opts.env.GUFO_DENSE_TWIN_MODEL, files.twin);
            assert.equal(opts.env.GUFO_DRAFT_OUT_MODEL, files.draft);

            // При раннем выходе процесс НЕ перезапускается тихо без MTP (что маскировало бы ошибку скоростью 40 tok/s)
            spawned[0].proc.emitExit(2);
            await new Promise(r => setTimeout(r, 400));
            assert.equal(spawned.length, 1, 'тихий перезапуск без MTP отключён');

            const sigDefault = computeBuboLaunchSignature({ profile: 'default', mtpDraftVocab: 'auto' });
            const sigSub = computeBuboLaunchSignature({ profile: 'subagents', mtpDraftVocab: 'latin' });
            assert.notEqual(sigDefault, sigSub);
        }
        finally {
            stopHalogenBackend();
            await fsp.rm(root, { recursive: true, force: true });
        }
    });

    it('8. Парсинг счётчиков :8731/metrics считает чистый серверный tok/s и КПД спекуляции MTP', () => {
        const before = parseHalogenPrometheusText(`
llamacpp:tokens_predicted_total 100
llamacpp:tokens_predicted_seconds_total 1.5
llamacpp:prompt_tokens_total 500
llamacpp:prompt_seconds_total 0.5
llamacpp:spec_decode_num_drafts_total 25
llamacpp:spec_decode_num_draft_tokens_total 150
llamacpp:spec_decode_num_accepted_tokens_total 110
`);
        const after = parseHalogenPrometheusText(`
llamacpp:tokens_predicted_total 240
llamacpp:tokens_predicted_seconds_total 3.5
llamacpp:prompt_tokens_total 1900
llamacpp:prompt_seconds_total 1.5
llamacpp:spec_decode_num_drafts_total 60
llamacpp:spec_decode_num_draft_tokens_total 350
llamacpp:spec_decode_num_accepted_tokens_total 266
`);
        const delta = computeHalogenMetricsDelta(before, after);
        assert.equal(delta.decodeTokens, 140);
        assert.equal(delta.serverDecodeTokPerSec, 70);
        assert.equal(delta.serverPrefillTokPerSec, 1400);
        assert.equal(delta.mtpAcceptPct, 78);
        assert.ok(delta.mtpTokensPerStep > 5);
    });

    it('9. Пакеты Python по модальности (единый PyTorch без DirectML для embed/rerank) и автообновление системных UI-хендлеров', async () => {
        const tmpWeights = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-onnx-mod-'));
        try {
            assert.deepEqual(packagesForModality('rerank', tmpWeights), ['torch', 'transformers', 'safetensors', 'accelerate']);
            await fsp.writeFile(path.join(tmpWeights, 'model.onnx'), 'ONNX');
            const rerankPkgs = packagesForModality('rerank', tmpWeights);
            assert.deepEqual(rerankPkgs, ['torch', 'transformers', 'safetensors', 'accelerate'], 'даже при наличии .onnx используется единый PyTorch ROCm без onnxruntime-directml');
        }
        finally {
            await fsp.rm(tmpWeights, { recursive: true, force: true });
        }

        assert.equal(isCoreEnginePath('$server/$folder/handlers/pages/form/$handler/class.js'), true);
        assert.equal(isCoreEnginePath('$server/$folder/class.js'), false, 'пользовательский class.js корня остаётся защищённым');
    });

    it('10. local_infer_worker.py без установленного torch не падает на @torch.inference_mode() и отдаёт missingDeps', async () => {
        const { spawnSync } = await import('node:child_process');
        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const pyRunner = [
            'import sys, runpy',
            "sys.modules['torch'] = None",
            "sys.modules['torch.nn'] = None",
            "sys.modules['torch.nn.functional'] = None",
            `runpy.run_path(${JSON.stringify(workerPath)}, run_name='__main__')`,
        ].join('; ');
        const res = spawnSync('python', ['-c', pyRunner], {
            input: '{"id":"t1","op":"check_deps"}\n{"id":"t2","weightsDir":".","inputIds":[1,2]}\n',
            encoding: 'utf8',
            timeout: 15000,
        });
        assert.equal(res.status, 0, 'воркер завершается штатно без AttributeError: ' + (res.stderr || ''));
        const events = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
        assert.equal(events[0]?.event, 'ready');
        assert.equal(events[1]?.id, 't1');
        assert.equal(events[1]?.data?.packages?.torch, false);
        assert.equal(events[2]?.id, 't2');
        assert.equal(events[2]?.event, 'error');
        assert.deepEqual(events[2]?.missingDeps, ['torch']);
    });

    it('11. Неполный ONNX-граф (без *.onnx_data) не выбирается воркером — прозрачный фоллбэк на PyTorch', async () => {
        const { spawnSync } = await import('node:child_process');
        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const tmpWeights = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-onnx-broken-'));
        try {
            await fsp.writeFile(path.join(tmpWeights, 'config.json'), '{"model_type":"xlm-roberta"}');
            await fsp.writeFile(path.join(tmpWeights, 'model.onnx'), 'tiny-graph-without-external-data');
            const pyRunner = [
                'import sys, runpy',
                "sys.modules['torch'] = None",
                "sys.modules['torch.nn'] = None",
                "sys.modules['torch.nn.functional'] = None",
                `runpy.run_path(${JSON.stringify(workerPath)}, run_name='__main__')`,
            ].join('; ');
            const req = JSON.stringify({ id: 'e1', op: 'embed', weightsDir: tmpWeights, input: ['x'] });
            const res = spawnSync('python', ['-c', pyRunner], {
                input: `${req}\n`,
                encoding: 'utf8',
                timeout: 15000,
            });
            assert.equal(res.status, 0, res.stderr || '');
            const events = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
            const err = events.find(e => e.id === 'e1');
            assert.equal(err?.event, 'error');
            assert.deepEqual(err?.missingDeps, ['torch', 'transformers'], 'ONNX без внешних данных не считается рабочим');
        }
        finally {
            await fsp.rm(tmpWeights, { recursive: true, force: true });
        }
    });

    it('12. TTS: метод синтеза выбирается по tts_model_type (VoiceDesign / CustomVoice / Base), а не по наличию метода', async () => {
        const { spawnSync } = await import('node:child_process');
        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const py = `
import json, os, runpy, tempfile
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

class FakeTTS:
    def __init__(self, instruct_raises=False):
        self.calls = []
        self.instruct_raises = instruct_raises
    def get_supported_speakers(self):
        return ['Vivian', 'Serena', 'Ryan']
    def generate_voice_design(self, text, language, instruct):
        self.calls.append(['voice_design', instruct])
        return ([[0.1, -0.2, 0.3]], 24000)
    def generate_custom_voice(self, text, language, speaker, instruct=None):
        self.calls.append(['custom_voice', speaker, instruct])
        if instruct is not None and self.instruct_raises:
            raise ValueError('this model does not support instruct')
        return ([[0.1, -0.2]], 24000)

def run(kind, extra=None, instruct_raises=False):
    d = tempfile.mkdtemp()
    with open(os.path.join(d, 'config.json'), 'w', encoding='utf-8') as fh:
        json.dump({'tts_model_type': kind}, fh)
    with open(os.path.join(d, 'model.safetensors'), 'w') as fh:
        fh.write('w')
    m = FakeTTS(instruct_raises)
    req = {'weightsDir': d, 'text': 'Привет', 'language': 'Russian'}
    req.update(extra or {})
    try:
        res = ns['handle_tts'](req, {('tts', d): m})
        return {'ok': True, 'calls': m.calls, 'kind': res.get('ttsKind'), 'audio': bool(res.get('audioBase64'))}
    except RuntimeError as e:
        try:
            msg = json.loads(str(e)).get('error', str(e))
        except Exception:
            msg = str(e)
        return {'ok': False, 'error': msg, 'calls': m.calls}

print(json.dumps([
    run('voice_design'),
    run('custom_voice', {'voice': 'serena'}),
    run('base'),
    run('custom_voice', {'voice': 'SERENA', 'instructions': 'angry tone'}, True),
]))
`;
        const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 30000 });
        assert.equal(res.status, 0, res.stderr || '');
        const [vd, cv, base, cvNoInstruct] = JSON.parse(String(res.stdout || '').trim());
        assert.equal(vd.ok, true, vd.error || '');
        assert.equal(vd.kind, 'voice_design');
        assert.equal(vd.calls[0][0], 'voice_design', 'VoiceDesign не должен вызывать generate_custom_voice');
        assert.ok(vd.calls[0][1], 'без описания голоса подставляется дефолтный instruct');
        assert.equal(vd.audio, true);
        assert.equal(cv.ok, true, cv.error || '');
        assert.equal(cv.kind, 'custom_voice');
        assert.equal(cv.calls[0][1], 'Serena', 'имя спикера сопоставляется с регистром модели');
        assert.equal(base.ok, false);
        assert.match(base.error, /эталон/i, 'Base без эталонной записи даёт честную ошибку');
        assert.equal(cvNoInstruct.ok, true, cvNoInstruct.error || '');
        assert.equal(cvNoInstruct.calls.length, 2, 'при отказе instruct повторяем без него');
        assert.equal(cvNoInstruct.calls[1][2], null);
    });

    it('13. TTS/ASR: русские описания голоса переводятся в английский профиль с мужским баритоном по умолчанию, а язык Ru нормализуется в Russian', async () => {
        const { spawnSync } = await import('node:child_process');
        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const py = `
import base64, json, os, runpy, tempfile
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

norm_voice = ns['_normalize_voice_design_instruct']
norm_asr = ns['_asr_language']

class StrictASR:
    SUPPORTED = set(ns['SUPPORTED_ASR_LANGUAGES'].values())
    def __init__(self):
        self.calls = []
    def transcribe(self, audio, language=None):
        self.calls.append(language)
        if language is not None and language not in self.SUPPORTED:
            raise ValueError(f"Unsupported language: {language}")
        return [type('R', (), {'text': 'проверка распознана'})()]

d = tempfile.mkdtemp()
asr_model = StrictASR()
res_ru = ns['handle_stt']({
    'weightsDir': d,
    'audioBase64': base64.b64encode(b'RIFF....WAVE').decode('ascii'),
    'language': 'Ru',
}, {('stt', d): ('qwen_asr', asr_model)})

res_unknown = ns['handle_stt']({
    'weightsDir': d,
    'audioBase64': base64.b64encode(b'RIFF....WAVE').decode('ascii'),
    'language': 'klingon',
}, {('stt', d): ('qwen_asr', asr_model)})

print(json.dumps({
    'defaultVoice': norm_voice(''),
    'maleVoice': norm_voice('мужской голос'),
    'femaleVoice': norm_voice('женский спокойный голос'),
    'announcerVoice': norm_voice('мужской диктор, бас'),
    'asrRu': norm_asr('Ru'),
    'asrRusWord': norm_asr('русский'),
    'asrAuto': norm_asr('auto'),
    'asrUnknown': norm_asr('xx-YY'),
    'sttCalls': asr_model.calls,
    'sttText': res_ru.get('text'),
    'sttLang': res_ru.get('language'),
    'sttUnknownLang': res_unknown.get('language'),
}))
`;
        const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 30000 });
        assert.equal(res.status, 0, res.stderr || '');
        const out = JSON.parse(String(res.stdout || '').trim());
        assert.match(out.defaultVoice, /^Male,.*baritone/i, 'голос по умолчанию — мужской баритон');
        assert.match(out.maleVoice, /^Male,.*baritone/i, '«мужской голос» переведён в английский профиль Male baritone');
        assert.match(out.femaleVoice, /^Female,.*female voice/i, '«женский спокойный голос» переведён в Female');
        assert.match(out.announcerVoice, /^Male,.*bass-baritone.*announcer/i, '«мужской диктор, бас» переведён в bass-baritone announcer');
        assert.equal(out.asrRu, 'Russian');
        assert.equal(out.asrRusWord, 'Russian');
        assert.equal(out.asrAuto, null);
        assert.equal(out.asrUnknown, null);
        assert.deepEqual(out.sttCalls, ['Russian', null]);
        assert.equal(out.sttText, 'проверка распознана');
        assert.equal(out.sttLang, 'Russian');
        assert.equal(out.sttUnknownLang, 'Auto');

        // Шаблоны ODA используют ~for="items" + $for.item (а не JS-синтаксис `p of items`)
        for (const rel of [
            '$server/$folder/lib/ai-dialogs/ai-dialogs.js',
            '$server/$folder/$class/handlers/pages/form/system/requisites/$handler/class.js',
        ]) {
            const src = await fsp.readFile(path.resolve(process.cwd(), rel), 'utf8');
            assert.ok(!/~for="[^"]+\b(of|in)\b/.test(src), `${rel} не должен содержать ~for="... of/in ..."`);
        }
    });

    it('14. Ускорение Qwen3-TTS: прямой 15-шаговый цикл _install_fast_qwen_tts_code_predictor и детектор ROCm gfx1151', async () => {
        const { spawnSync } = await import('node:child_process');
        const {
            isStrixHaloGfx1151Host,
            hasRocmGfx1151InVenvSync,
            AMD_ROCM_GFX1151_WHL_INDEX,
            ROCM_GFX1151_TORCH_VERSION,
        } = await import('../sources/modules/trainer/index.js');

        assert.equal(AMD_ROCM_GFX1151_WHL_INDEX, 'https://repo.amd.com/rocm/whl/gfx1151/');
        assert.match(ROCM_GFX1151_TORCH_VERSION, /\+rocm7\.\d+/);

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-rocm-venv-'));
        try {
            assert.equal(hasRocmGfx1151InVenvSync(tmp), false);
            const venvDir = path.join(tmp, 'MODELS', 'Local', '$provider', '#runtime', 'venv');
            await fsp.mkdir(venvDir, { recursive: true });
            await fsp.writeFile(path.join(venvDir, '.rocm-gfx1151-ok'), ROCM_GFX1151_TORCH_VERSION);
            assert.equal(hasRocmGfx1151InVenvSync(tmp), true);
            assert.equal(typeof isStrixHaloGfx1151Host, 'function');
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }

        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const py = `
import json, runpy
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

class DummyModel:
    def __init__(self):
        class CP:
            class cfg:
                num_code_groups = 16
            config = cfg()
            def generate(self, **kw):
                return 'orig_called'
        class Talker:
            code_predictor = CP()
        class M:
            talker = Talker()
        self.model = M()

m = DummyModel()
ns['_install_fast_qwen_tts_code_predictor'](m)
cp = m.model.talker.code_predictor
print(json.dumps({
    'patched': bool(getattr(cp, '_work_fast_patched', False)),
    'fallbackNone': cp.generate(inputs_embeds=None),
}))
`;
        const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
        assert.equal(res.status, 0, res.stderr || '');
        const out = JSON.parse(String(res.stdout || '').trim());
        assert.equal(out.patched, true);
        assert.equal(out.fallbackNone, 'orig_called');
    });

    it('15. Прозрачный перехват miopenStatusInternalError на GPU ROCm и сбор пакетов под все установленные модели', async () => {
        const { spawnSync } = await import('node:child_process');
        const { collectPackagesForAllInstalledModelsSync } = await import('../sources/modules/trainer/index.js');

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-all-pkgs-'));
        try {
            for (const [name, cap] of [
                ['Qwen3-TTS-12Hz-1.7B-VoiceDesign', 'tts'],
                ['Qwen3-ASR-1.7B', 'stt'],
                ['Z-Image-Turbo', 'image'],
            ]) {
                const aiDir = path.join(tmp, 'MODELS', 'Local', name, '$ai');
                const wDir = path.join(aiDir, '#weights');
                await fsp.mkdir(wDir, { recursive: true });
                await fsp.writeFile(path.join(aiDir, 'class.js'), `export default { capabilities: ["${cap}"] };\n`);
                await fsp.writeFile(path.join(wDir, 'model.safetensors'), 'w');
            }
            const pkgs = collectPackagesForAllInstalledModelsSync(tmp);
            for (const expected of ['torch', 'qwen-tts', 'qwen-asr', 'diffusers', 'pillow', 'soundfile', 'accelerate', 'transformers', 'safetensors']) {
                assert.ok(pkgs.includes(expected), `пакет ${expected} включён в единый проход подготовки`);
            }
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }

        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const py = `
import json, runpy
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

class FakeTensor:
    def __init__(self, device='cuda:0', dtype='bfloat16', val=1):
        self.device = device
        self.dtype = dtype
        self.val = val
    @property
    def is_cuda(self):
        return str(self.device).startswith('cuda')
    def to(self, device=None, dtype=None):
        return FakeTensor(device or self.device, dtype or self.dtype, self.val)

class FakeTorch:
    Tensor = FakeTensor
    float16 = 'float16'
    float32 = 'float32'
    class backends:
        class cudnn:
            benchmark = True

class FakeF:
    gpu_attempts = 0
    cpu_attempts = 0
    @classmethod
    def conv2d(cls, x, w, b=None):
        if x.is_cuda:
            cls.gpu_attempts += 1
            raise RuntimeError('miopenStatusInternalError')
        cls.cpu_attempts += 1
        return FakeTensor('cpu', x.dtype, x.val + w.val)

ns['_install_rocm_miopen_fallback'](FakeF, FakeTorch)
out1 = FakeF.conv2d(FakeTensor('cuda:0', 'bfloat16', 10), FakeTensor('cuda:0', 'bfloat16', 5))
out2 = FakeF.conv2d(FakeTensor('cuda:0', 'bfloat16', 20), FakeTensor('cuda:0', 'bfloat16', 7))
print(json.dumps({
    'wrapped': bool(getattr(FakeF, '_work_miopen_wrapped', False)),
    'out1Device': out1.device,
    'out1Val': out1.val,
    'out2Device': out2.device,
    'out2Val': out2.val,
    'gpuAttempts': FakeF.gpu_attempts,
    'cpuAttempts': FakeF.cpu_attempts,
}))
`;
        const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
        assert.equal(res.status, 0, res.stderr || '');
        const out = JSON.parse(String(res.stdout || '').trim());
        assert.equal(out.wrapped, true);
        assert.equal(out.out1Device, 'cuda:0', 'результат свёртки возвращается обратно на GPU');
        assert.equal(out.out1Val, 15);
        assert.equal(out.out2Device, 'cuda:0');
        assert.equal(out.out2Val, 27);
        assert.equal(out.gpuAttempts, 1, 'после первого сбоя MIOpen повторные свёртки того же типа не тратят время на падающий вызов');
        assert.equal(out.cpuAttempts, 2);
    });

    it('16. Перенос вокодера Qwen3-TTS на CPU и умная выгрузка тяжёлой диффузии по простою', async () => {
        const { spawnSync } = await import('node:child_process');
        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const py = `
import json, runpy, time
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

class FakeDecoder:
    def __init__(self):
        self.device = 'cuda:0'
        self.dtype = 'bfloat16'
        self.called_with = None
    def to(self, device=None, dtype=None):
        self.device = device or self.device
        self.dtype = dtype or self.dtype
        return self
    def forward(self, codes):
        self.called_with = codes
        return 'wav_ok'

class FakeInner:
    def __init__(self):
        self.decoder = FakeDecoder()

class FakeSpeechTok:
    def __init__(self):
        self.model = FakeInner()

class FakeTTS:
    def __init__(self):
        class M:
            pass
        self.model = M()
        self.model.speech_tokenizer = FakeSpeechTok()

m = FakeTTS()
moved = ns['_move_qwen_tts_vocoder_to_cpu'](m)
res_dec = m.model.speech_tokenizer.model.decoder.forward('codes_sample')

# Проверяем выгрузку тяжёлой диффузии (image) при простое >= 600 с при сохранении TTS/embed/LLM
# Имитируем нормальный запас свободной памяти (64 ГБ), а затем критический (5 ГБ)
evict_fn = ns['_evict_memory_if_needed']
evict_fn.__globals__['_get_free_ram_gb'] = lambda: 64.0
mod_cache = {
    ('image', '/tmp/z'): ('pipe_obj', 'cuda:0'),
    ('tts', '/tmp/tts'): ('tts_obj', 'cuda:0'),
    ('embed', '/tmp/bge'): ('embed_obj', 'ort'),
}
now = 10000.0
mod_last = {
    ('image', '/tmp/z'): now - 650.0,
    ('tts', '/tmp/tts'): now - 650.0,
    ('embed', '/tmp/bge'): now - 650.0,
}
models = {'/tmp/qwen4b': 'llm_obj'}
llm_last = {'/tmp/qwen4b': now - 650.0}
evicted = evict_fn(mod_cache, mod_last, models, llm_last, now_ts=now)

# При критическом падении памяти (<10 ГБ) выгружаются и старые лёгкие кэши по LRU
evict_fn.__globals__['_get_free_ram_gb'] = lambda: 5.0
crit_evicted = evict_fn(mod_cache, mod_last, models, llm_last, now_ts=now, keep_llm_key='/tmp/qwen4b')

print(json.dumps({
    'moved': moved,
    'decDevice': m.model.speech_tokenizer.model.decoder.device,
    'resDec': res_dec,
    'evicted': [list(x) for x in evicted],
    'hasImage': ('image', '/tmp/z') in mod_cache,
    'critEvictedCount': len(crit_evicted),
    'keptActiveLlm': '/tmp/qwen4b' in models,
}))
`;
        const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
        assert.equal(res.status, 0, res.stderr || '');
        const out = JSON.parse(String(res.stdout || '').trim());
        assert.equal(out.moved, true);
        assert.equal(out.decDevice, 'cpu');
        assert.equal(out.resDec, 'wav_ok');
        assert.equal(out.hasImage, false, 'тяжёлая диффузия image выгружается после 10 мин простоя');
        assert.ok(out.evicted.some(x => x[0] === 'image') && out.evicted.length === 1, 'при 64 ГБ свободной RAM выгружается только image, лёгкие модели не трогаются');
        assert.ok(out.critEvictedCount >= 1, 'при падении памяти <10 ГБ включается LRU-выгрузка неактивных моделей');
        assert.equal(out.keptActiveLlm, true, 'активная модель остаётся в памяти');
    });

    it('17. Авто-заголовок задачи через classifierModel (Qwen3-0.6B) и точная диагностика NPU', async () => {
        await import('../sources/reactor.js');
        const { generateAutoTaskTitle } = await import('../sources/modules/agent/session.js');
        const { describeEngineSetup } = await import('../sources/modules/trainer/index.js');

        const fakeEnv = {
            classifierModel: async () => ({
                async *streamChat() {
                    yield '<think>размышления</think>"Сверка остатков по счёту 51".';
                },
            }),
        };
        const title = await generateAutoTaskTitle(fakeEnv, 'Проведи сверку оборотов и конечного сальдо по расчётному счёту 51 за октябрь');
        assert.equal(title, 'Сверка остатков по счёту 51');

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-npu-diag-'));
        try {
            const setup = await describeEngineSetup({ rootDir: tmp });
            assert.equal(typeof setup.engine.npuStatusText, 'string');
            assert.ok(setup.engine.npuStatusText.length > 5, 'npuStatusText содержит пояснение статуса NPU');
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });

    it('18. trainer_model_info не подменяется WORK.__bind на $class и сохраняет engineSetup/weightFormat/MTP', async () => {
        await import('../sources/reactor.js');
        const { $folder } = await import('../sources/client/folder.js');
        const prevWork = globalThis.WORK;
        const prevLoc = globalThis.location;
        let boundCalled = 0;
        const rawDto = {
            id: 'Qwen3.8-Flash-Next',
            path: '/MODELS/Local/Qwen3.8-Flash-Next',
            weightFormat: 'gguf',
            sizeGb: 108.6,
            halogenOnline: true,
            speculation: { enabled: true, mode: 'explicit', summary: 'MTP + Twin + Draft Head (vocab: auto) · Prompt Lookup вкл.' },
            engineSetup: {
                plan: { enabled: true, mode: 'explicit', summary: 'MTP + Twin + Draft Head (vocab: auto) · Prompt Lookup вкл.' },
                engine: { npuStatusText: 'Не включён: не найден драйвер AMD XRT NPU' },
            },
        };
        globalThis.location = { origin: 'http://127.0.0.1:8001' };
        globalThis.WORK = {
            fetch: async () => rawDto,
            __bind: (x) => {
                boundCalled++;
                return { wrappedByBind: true, DATA: x };
            },
        };
        try {
            const folder = new $folder({ id: 'Qwen3.8-Flash-Next', path: '/MODELS/Local/Qwen3.8-Flash-Next', type: '$ai' });
            const res = await folder.fetch('trainer_model_info');
            assert.equal(boundCalled, 0, 'trainer_* не должен прогоняться через WORK.__bind');
            assert.equal(res.weightFormat, 'gguf');
            assert.equal(res.halogenOnline, true);
            assert.equal(res.engineSetup.engine.npuStatusText, 'Не включён: не найден драйвер AMD XRT NPU');
            assert.equal(res.speculation.summary, 'MTP + Twin + Draft Head (vocab: auto) · Prompt Lookup вкл.');

            // А обычные методы вроде 'info' по-прежнему проходят через WORK.__bind
            const infoRes = await folder.fetch('info');
            assert.equal(boundCalled, 1);
            assert.equal(infoRes.wrappedByBind, true);
        }
        finally {
            globalThis.WORK = prevWork;
            globalThis.location = prevLoc;
        }
    });

    it('19. Piper TTS (RU) ONNX без PyTorch и генерация видео с выгрузкой по простою', async () => {
        const { spawnSync } = await import('node:child_process');
        const { CURATED_HF_MODELS, detectBrokenWeightsLayout } = await import('../sources/modules/trainer/huggingface.js');
        const { inspectWeightsDirectorySync } = await import('../sources/modules/trainer/paths.js');
        const { packagesForModality } = await import('../sources/modules/trainer/local-engine.js');

        const piperCard = CURATED_HF_MODELS.find(m => m.id === 'rhasspy/piper-voices');
        assert.ok(piperCard, 'карточка Piper TTS RU присутствует в каталоге');
        assert.equal(piperCard.folderName, 'Piper-TTS-RU');
        assert.equal(piperCard.files?.length, 4, 'скачиваются только 2 русских голоса (4 файла), а не весь репозиторий');

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-piper-video-'));
        try {
            const dmitriDir = path.join(tmp, 'ru', 'ru_RU', 'dmitri', 'medium');
            const irinaDir = path.join(tmp, 'ru', 'ru_RU', 'irina', 'medium');
            await fsp.mkdir(dmitriDir, { recursive: true });
            await fsp.mkdir(irinaDir, { recursive: true });
            await fsp.writeFile(path.join(dmitriDir, 'ru_RU-dmitri-medium.onnx'), Buffer.alloc(1024, 1));
            await fsp.writeFile(path.join(dmitriDir, 'ru_RU-dmitri-medium.onnx.json'), '{}');
            await fsp.writeFile(path.join(irinaDir, 'ru_RU-irina-medium.onnx'), Buffer.alloc(1024, 2));
            await fsp.writeFile(path.join(irinaDir, 'ru_RU-irina-medium.onnx.json'), '{}');

            const wInfo = inspectWeightsDirectorySync(tmp);
            assert.equal(wInfo.hasReadyWeights, true);
            assert.equal(wInfo.weightFormat, 'other');
            const broken = detectBrokenWeightsLayout(tmp);
            assert.equal(broken.broken, false, 'Piper ONNX + .onnx.json не считается сломанной без .onnx_data');

            const piperPkgs = packagesForModality('tts', tmp);
            assert.deepEqual(piperPkgs, ['piper-tts', 'onnxruntime']);

            const videoPkgs = packagesForModality('video', tmp);
            assert.ok(videoPkgs.includes('diffusers') && videoPkgs.includes('imageio') && videoPkgs.includes('imageio-ffmpeg'));

            const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
            const py = `
import json, runpy
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')
found = ns['_find_piper_onnx_files'](${JSON.stringify(tmp)})
picked_irina = ns['_pick_piper_voice_file'](found, 'Женский (Ирина)')[0]
picked_dmitri = ns['_pick_piper_voice_file'](found, 'dmitri')[0]

evict_fn = ns['_evict_memory_if_needed']
evict_fn.__globals__['_get_free_ram_gb'] = lambda: 64.0
now = 20000.0
mod_cache = {('video', '/tmp/ltx'): ('v_pipe', 'cuda:0'), ('tts_piper', picked_dmitri): ('p_obj', 'cpu')}
mod_last = {('video', '/tmp/ltx'): now - 700.0, ('tts_piper', picked_dmitri): now - 700.0}
evicted = evict_fn(mod_cache, mod_last, {}, {}, now_ts=now)

print(json.dumps({
    'count': len(found),
    'irina': 'irina' in picked_irina.lower(),
    'dmitri': 'dmitri' in picked_dmitri.lower(),
    'videoEvicted': ('video', '/tmp/ltx') not in mod_cache,
    'piperKept': ('tts_piper', picked_dmitri) in mod_cache,
    'evictedLen': len(evicted),
}))
`;
            const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
            assert.equal(res.status, 0, res.stderr || '');
            const out = JSON.parse(String(res.stdout || '').trim());
            assert.equal(out.count, 2);
            assert.equal(out.irina, true);
            assert.equal(out.dmitri, true);
            assert.equal(out.videoEvicted, true, 'тяжёлая видео-диффузия выгружается по простою');
            assert.equal(out.piperKept, true, 'лёгкий Piper ONNX остаётся горячим в памяти');
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });

    it('20. MusicGen (.bin): генерация музыки, честные ошибки чата и неизвестный fit без фейковых 4 ГБ', async () => {
        const { spawnSync } = await import('node:child_process');
        const { evaluateModelFit, estimateModelMemoryFromId } = await import('../sources/modules/trainer/huggingface.js');
        const { packagesForModality, localStreamChat } = await import('../sources/modules/trainer/local-engine.js');
        const { TRAINER_METHODS } = await import('../sources/modules/trainer/index.js');

        // 1. Модели без числа параметров в имени (MiniMax-H3, LTX-2.5) дают fit='unknown' и null размер
        const est = estimateModelMemoryFromId('MiniMaxAI/MiniMax-H3', 'safetensors');
        assert.equal(est.ramRequiredGb, null);
        const fitUnk = evaluateModelFit({ ramRequiredGb: est.ramRequiredGb }, 160);
        assert.equal(fitUnk.fit, 'unknown');

        // 2. Пакеты для music и честная ошибка localStreamChat при наличии .bin весов на диске
        const musicPkgs = packagesForModality('music', '');
        assert.ok(musicPkgs.includes('transformers') && musicPkgs.includes('soundfile'));

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-musicgen-'));
        try {
            await fsp.writeFile(path.join(tmp, 'pytorch_model.bin'), Buffer.alloc(1024, 3));
            await fsp.writeFile(path.join(tmp, 'config.json'), '{"model_type":"musicgen"}');

            let chatErr = '';
            try {
                const it = localStreamChat({
                    id: 'musicgen-medium',
                    protocol: 'local',
                    weightsDir: tmp,
                    capabilities: ['chat', 'stream'],
                }, { messages: [{ role: 'user', content: 'hi' }] });
                await it.next();
            }
            catch (e) {
                chatErr = String(e?.message || e);
            }
            assert.ok(chatErr, 'должна вернуться ошибка при попытке чата на .bin');
            assert.ok(!chatErr.includes('ещё не скачаны'), `не должно врать что веса не скачаны: ${chatErr}`);
            assert.ok(chatErr.includes('уже скачаны'), `должно подтверждать наличие весов: ${chatErr}`);

            // 3. trainer_model_info автоматически чинит устаревшие chat/stream у musicgen-medium
            const infoRes = await TRAINER_METHODS.trainer_model_info.fn.call({
                id: 'musicgen-medium',
                path: '/MODELS/Local/musicgen-medium',
                DATA: {
                    protocol: 'local',
                    hfRepo: 'facebook/musicgen-medium',
                    model: 'facebook/musicgen-medium',
                    weightsDir: tmp,
                    capabilities: ['chat', 'stream'],
                    modality: 'llm',
                },
            });
            assert.equal(infoRes.modality, 'audio');
            assert.deepEqual(infoRes.capabilities, ['music']);
            assert.equal(infoRes.weightFormat, 'other');

            // 4. Воркер выгружает тяжёлый ('music', ...) по простою так же, как image/video
            const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
            const py = `
import json, runpy
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')
evict_fn = ns['_evict_memory_if_needed']
evict_fn.__globals__['_get_free_ram_gb'] = lambda: 64.0
now = 30000.0
mod_cache = {('music', '/tmp/musicgen'): ('m', 'p', 'cuda:0')}
mod_last = {('music', '/tmp/musicgen'): now - 700.0}
evicted = evict_fn(mod_cache, mod_last, {}, {}, now_ts=now)
print(json.dumps({'musicEvicted': ('music', '/tmp/musicgen') not in mod_cache, 'evictedLen': len(evicted)}))
`;
            const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
            assert.equal(res.status, 0, res.stderr || '');
            const out = JSON.parse(String(res.stdout || '').trim());
            assert.equal(out.musicEvicted, true);
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });

    it('21. LTX-2.5-GGUF и FLUX.2-klein-4b-fp8: авто-исправление видео/ComfyUI single-file без запуска bubo.exe', async () => {
        const {
            inferModalityAndCapabilities,
            assessDiffusionRepoCompatibility,
            registerLocalModelNode,
        } = await import('../sources/modules/trainer/huggingface.js');
        const { evaluateAiNodeActivitySync } = await import('../sources/modules/trainer/providers.js');
        const { localStreamChat, localGenerateImage } = await import('../sources/modules/trainer/local-engine.js');
        const { TRAINER_METHODS } = await import('../sources/modules/trainer/index.js');

        // 1. LTX-2.5-GGUF распознаётся как video (а не llm), но помечается как несовместимый single-file/ComfyUI
        const ltxInf = inferModalityAndCapabilities({ id: 'unsloth/LTX-2.5-GGUF' });
        assert.equal(ltxInf.modality, 'video');
        assert.deepEqual(ltxInf.capabilities, ['video']);

        const ltxCompat = assessDiffusionRepoCompatibility({
            id: 'unsloth/LTX-2.5-GGUF',
            modality: 'video',
            format: 'gguf',
            tags: ['gguf', 'comfyui', 'ltx-2.5'],
        });
        assert.equal(ltxCompat.diffusersCompatible, false);

        const fluxCompat = assessDiffusionRepoCompatibility({
            id: 'black-forest-labs/FLUX.2-klein-4b-fp8',
            modality: 'image',
            format: 'safetensors',
            library_name: 'diffusion-single-file',
            tags: ['diffusion-single-file', 'flux'],
            files: [{ name: 'flux-2-klein-4b-fp8.safetensors', kind: 'safetensors', size: 3790000000 }],
        });
        assert.equal(fluxCompat.diffusersCompatible, false);

        const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-singlefile-'));
        const prevCwd = process.cwd();
        try {
            // 2. registerLocalModelNode для видео-GGUF не ставит openai / :8731
            const reg = await registerLocalModelNode({
                rootDir: tmpRoot,
                folderName: 'LTX-2.5-GGUF-Q8_0',
                label: 'LTX-2.5-GGUF (Q8_0)',
                repoId: 'unsloth/LTX-2.5-GGUF',
                modality: 'video',
                capabilities: ['video'],
                primaryFile: 'ltx-2.5-22b-dev-Q8_0.gguf',
            });
            assert.equal(reg.meta.protocol, 'local');
            assert.equal(reg.meta.baseUrl, '');
            assert.equal(reg.meta.icon, 'av:videocam');

            // 3. Уже зарегистрированный по-старому LTX-2.5-GGUF (openai + chat,stream) чинится в trainer_model_info
            const ltxWeights = path.join(tmpRoot, 'MODELS', 'Local', 'LTX-2.5-GGUF-Q8_0', '$ai', '#weights');
            await fsp.mkdir(ltxWeights, { recursive: true });
            await fsp.writeFile(path.join(ltxWeights, 'ltx-2.5-22b-dev-Q8_0.gguf'), Buffer.alloc(64, 7));

            const ltxCls = path.join(tmpRoot, 'MODELS', 'Local', 'LTX-2.5-GGUF-Q8_0', '$ai', 'class.js');
            await fsp.writeFile(ltxCls, `export default ${JSON.stringify({
                label: 'LTX-2.5-GGUF (Q8_0)',
                icon: 'ai:ollama',
                protocol: 'openai',
                baseUrl: 'http://127.0.0.1:8731/v1/chat/completions',
                model: 'unsloth/LTX-2.5-GGUF',
                hfRepo: 'unsloth/LTX-2.5-GGUF',
                modality: 'llm',
                capabilities: ['chat', 'stream'],
                weightsDir: 'MODELS/Local/LTX-2.5-GGUF-Q8_0/$ai/#weights',
                primaryFile: 'ltx-2.5-22b-dev-Q8_0.gguf',
            }, null, 4)};\n`, 'utf8');

            process.chdir(tmpRoot);
            const infoLtx = await TRAINER_METHODS.trainer_model_info.fn.call({
                type: '$ai',
                id: 'LTX-2.5-GGUF-Q8_0',
                path: '/MODELS/Local/LTX-2.5-GGUF-Q8_0',
                DATA: {
                    protocol: 'openai',
                    baseUrl: 'http://127.0.0.1:8731/v1/chat/completions',
                    hfRepo: 'unsloth/LTX-2.5-GGUF',
                    model: 'unsloth/LTX-2.5-GGUF',
                    modality: 'llm',
                    capabilities: ['chat', 'stream'],
                    weightsDir: 'MODELS/Local/LTX-2.5-GGUF-Q8_0/$ai/#weights',
                    primaryFile: 'ltx-2.5-22b-dev-Q8_0.gguf',
                },
            });
            assert.equal(infoLtx.modality, 'video');
            assert.equal(infoLtx.protocol, 'local');
            assert.equal(infoLtx.baseUrl, '');
            assert.equal(infoLtx.icon, 'av:videocam');
            assert.deepEqual(infoLtx.capabilities, ['video']);
            assert.equal(infoLtx.engineSetup, null);
            assert.equal(infoLtx.incompatibleOnPlatform, true);
            assert.match(infoLtx.incompatibleReason, /model_index\.json/i);

            // 4. localStreamChat сразу отклоняет видео-GGUF без попытки запуска bubo.exe
            let chatErr = '';
            try {
                const it = localStreamChat({
                    id: 'LTX-2.5-GGUF-Q8_0',
                    protocol: 'local',
                    modality: 'video',
                    capabilities: ['video'],
                    weightsDir: ltxWeights,
                }, { messages: [{ role: 'user', content: 'hi' }] });
                await it.next();
            }
            catch (e) {
                chatErr = String(e?.message || e);
            }
            assert.match(chatErr, /не предназначена для текстового чата/i);

            // 5. FLUX.2-klein-4b-fp8 без model_index.json: неактивна + честная ошибка при generateImage
            const fluxWeights = path.join(tmpRoot, 'MODELS', 'Local', 'FLUX.2-klein-4b-fp8', '$ai', '#weights');
            await fsp.mkdir(fluxWeights, { recursive: true });
            await fsp.writeFile(path.join(fluxWeights, 'flux-2-klein-4b-fp8.safetensors'), Buffer.alloc(64, 5));

            const fluxAct = evaluateAiNodeActivitySync({
                type: '$ai',
                id: 'FLUX.2-klein-4b-fp8',
                path: '/MODELS/Local/FLUX.2-klein-4b-fp8',
                DATA: {
                    protocol: 'local',
                    hfRepo: 'black-forest-labs/FLUX.2-klein-4b-fp8',
                    model: 'black-forest-labs/FLUX.2-klein-4b-fp8',
                    modality: 'image',
                    capabilities: ['image', 'lora'],
                    weightsDir: fluxWeights,
                },
            }, tmpRoot);
            assert.equal(fluxAct.active, false);
            assert.equal(fluxAct.incompatibleOnPlatform, true);
            assert.match(fluxAct.reason, /model_index\.json/i);

            let imgErr = '';
            try {
                await localGenerateImage({
                    id: 'FLUX.2-klein-4b-fp8',
                    protocol: 'local',
                    modality: 'image',
                    weightsDir: fluxWeights,
                }, { prompt: 'office building' });
            }
            catch (e) {
                imgErr = String(e?.message || e);
            }
            assert.match(imgErr, /model_index\.json/i);
        }
        finally {
            process.chdir(prevCwd);
            await fsp.rm(tmpRoot, { recursive: true, force: true });
        }
    });

    it('22. Kokoro-82M: пакеты kokoro + синтез речи из локальных kokoro-v1_0.pth + voices/*.pt без сети', async () => {
        const { spawnSync } = await import('node:child_process');
        const { packagesForModality } = await import('../sources/modules/trainer/local-engine.js');

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-kokoro-'));
        try {
            await fsp.mkdir(path.join(tmp, 'voices'), { recursive: true });
            await fsp.writeFile(path.join(tmp, 'config.json'), JSON.stringify({ istftnet: {}, plbert: {} }));
            await fsp.writeFile(path.join(tmp, 'kokoro-v1_0.pth'), Buffer.from('stub-pth'));
            await fsp.writeFile(path.join(tmp, 'voices', 'af_heart.pt'), Buffer.from('stub-voice'));

            const pkgs = packagesForModality('tts', tmp);
            assert.deepEqual(pkgs, ['torch', 'kokoro', 'soundfile']);

            const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
            const py = `
import base64, json, runpy, sys, types
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

# Мокаем kokoro, torch и numpy чтобы проверить оффлайн-ветку _handle_tts_kokoro без реальных весов
class FakeArr:
    def __init__(self, vals):
        self._vals = list(vals)
    def detach(self):
        return self
    def cpu(self):
        return self
    def float(self):
        return self
    def numpy(self):
        return self
    def flatten(self):
        return self
    def tolist(self):
        return self._vals

fake_np = types.SimpleNamespace(concatenate=lambda parts: FakeArr([x for p in parts for x in p._vals]))
sys.modules['numpy'] = fake_np

calls = []
class FakeKModel:
    def __init__(self, **kw):
        calls.append(('KModel', kw))
    def to(self, dev):
        return self
    def eval(self):
        return self

class FakeKPipeline:
    def __init__(self, **kw):
        calls.append(('KPipeline', kw))
    def __call__(self, text, voice=None, speed=1.0):
        calls.append(('synth', text, type(voice).__name__, speed))
        yield ('gs', 'ps', FakeArr([0.0, 0.25, -0.25, 0.1]))

sys.modules['kokoro'] = types.SimpleNamespace(KModel=FakeKModel, KPipeline=FakeKPipeline)

fn = ns['handle_tts']
class NoGrad:
    def __enter__(self): return None
    def __exit__(self, *a): return False
fake_torch = types.SimpleNamespace(
    load=lambda p, map_location='cpu', weights_only=True: {'voice_path': p},
    inference_mode=lambda: NoGrad(),
    cuda=types.SimpleNamespace(is_available=lambda: False),
)
fn.__globals__['torch'] = fake_torch
ns['_handle_tts_kokoro'].__globals__['torch'] = fake_torch
ns['_handle_tts_kokoro'].__globals__['_best_device_and_dtype'] = lambda: ('cpu', 'float32')

cache = {}
res = fn({'weightsDir': ${JSON.stringify(tmp)}, 'text': 'Hello WORK!', 'voice': 'af_heart'}, cache)
wav = base64.b64decode(res['audioBase64'])
print(json.dumps({
    'ttsKind': res['ttsKind'],
    'voiceUsed': res['voiceUsed'],
    'sampleRate': res['sampleRate'],
    'isWav': wav[:4] == b'RIFF',
    'calls': calls,
}, default=str))
`;
            const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
            assert.equal(res.status, 0, res.stderr || '');
            const out = JSON.parse(String(res.stdout || '').trim());
            assert.equal(out.ttsKind, 'kokoro');
            assert.equal(out.voiceUsed, 'af_heart');
            assert.equal(out.sampleRate, 24000);
            assert.equal(out.isWav, true);
            assert.equal(out.calls[0][0], 'KModel');
            assert.equal(out.calls[1][0], 'KPipeline');
            assert.equal(out.calls[1][1].lang_code, 'a');
            assert.equal(out.calls[2][0], 'synth');
            assert.equal(out.calls[2][2], 'dict');
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });

    it('23. Silero TTS v5.6 RU: курируемая карточка, пакеты [torch] и оффлайн-синтез через torch.package', async () => {
        const { spawnSync } = await import('node:child_process');
        const { searchHuggingFaceModels, CURATED_HF_MODELS } = await import('../sources/modules/trainer/huggingface.js');
        const { packagesForModality } = await import('../sources/modules/trainer/local-engine.js');

        const silero = CURATED_HF_MODELS.find(m => m.id === 'snakers4/silero-models');
        assert.ok(silero, 'Silero-TTS-RU должен быть в CURATED_HF_MODELS');
        assert.equal(silero.folderName, 'Silero-TTS-RU');
        assert.ok(Array.isArray(silero.customFiles) && silero.customFiles[0].url.includes('v5_6_ru.pt'));

        const list = await searchHuggingFaceModels({ modality: 'audio', capability: 'tts', fetchImpl: null });
        assert.ok(list.items.some(m => m.id === 'snakers4/silero-models'));

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-silero-'));
        try {
            await fsp.writeFile(path.join(tmp, 'v5_6_ru.pt'), Buffer.from('stub-torch-package'));
            const pkgs = packagesForModality('tts', tmp);
            assert.deepEqual(pkgs, ['torch']);

            const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
            const py = `
import base64, json, runpy, types
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

calls = []
class FakeTensor:
    def __init__(self, vals):
        self._vals = list(vals)
    def detach(self): return self
    def cpu(self): return self
    def float(self): return self
    def flatten(self): return self
    def tolist(self): return self._vals

class FakeModel:
    def to(self, dev):
        calls.append(('to', str(dev)))
        return self
    def apply_tts(self, text='', speaker='', sample_rate=48000, put_accent=False, put_yo=False):
        calls.append(('apply_tts', text, speaker, sample_rate, put_accent, put_yo))
        return FakeTensor([0.0, 0.2, -0.2, 0.1])

class FakeImporter:
    def __init__(self, p):
        calls.append(('PackageImporter', p))
    def load_pickle(self, pkg, name):
        calls.append(('load_pickle', pkg, name))
        return FakeModel()

class NoGrad:
    def __enter__(self): return None
    def __exit__(self, *a): return False

fake_torch = types.SimpleNamespace(
    device=lambda s: s,
    set_num_threads=lambda n: calls.append(('threads', n)),
    package=types.SimpleNamespace(PackageImporter=FakeImporter),
    inference_mode=lambda: NoGrad(),
    cat=lambda parts: FakeTensor([x for p in parts for x in p._vals]),
    cuda=types.SimpleNamespace(is_available=lambda: False),
)

fn = ns['handle_tts']
fn.__globals__['torch'] = fake_torch
ns['_handle_tts_silero'].__globals__['torch'] = fake_torch

cache = {}
long_text = ('Привет! Проверка чистой русской речи. ' * 25).strip()
res = fn({'weightsDir': ${JSON.stringify(tmp)}, 'text': long_text, 'voice': 'xenia'}, cache)
wav = base64.b64decode(res['audioBase64'])
print(json.dumps({
    'ttsKind': res['ttsKind'],
    'voiceUsed': res['voiceUsed'],
    'sampleRate': res['sampleRate'],
    'device': res['device'],
    'isWav': wav[:4] == b'RIFF',
    'chunkCount': sum(1 for c in calls if c[0] == 'apply_tts'),
    'firstCall': next((c for c in calls if c[0] == 'apply_tts'), None),
}))
`;
            const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
            assert.equal(res.status, 0, res.stderr || '');
            const out = JSON.parse(String(res.stdout || '').trim());
            assert.equal(out.ttsKind, 'silero');
            assert.equal(out.voiceUsed, 'xenia');
            assert.equal(out.sampleRate, 48000);
            assert.equal(out.device, 'CPU (Zen 5 · Silero v5)');
            assert.equal(out.isWav, true);
            assert.ok(out.chunkCount >= 2, 'длинный текст разбивается на чанки <= 650 символов');
            assert.equal(out.firstCall[2], 'xenia');
            assert.equal(out.firstCall[3], 48000);
            assert.equal(out.firstCall[4], true);
            assert.equal(out.firstCall[5], true);
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });

    it('24. Голос диалога: персональный выбор Silero/Piper + дефолт модели + проброс voice в voice_speak', async () => {
        await import('../sources/reactor.js');
        const { voice } = await import('../sources/modules/agent/index.js');
        const { TRAINER_METHODS } = await import('../sources/modules/trainer/index.js');
        const { MEMBERS } = await import('../sources/server/access/gateway.js');

        assert.equal(MEMBERS.voice_set_prefs, 'user');

        const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-voice-prefs-'));
        const prevCwd = process.cwd();
        const prevWork = globalThis.WORK;
        const speakCalls = [];

        try {
            process.chdir(tmpRoot);
            await fsp.mkdir(path.join(tmpRoot, 'USERS', 'U1', '$user'), { recursive: true });
            await fsp.mkdir(path.join(tmpRoot, 'MODELS', 'Local', 'Silero-TTS-RU', '$ai'), { recursive: true });
            await fsp.writeFile(
                path.join(tmpRoot, 'MODELS', 'Local', 'Silero-TTS-RU', '$ai', 'class.js'),
                `export default ${JSON.stringify({
                    label: 'Silero TTS v5.6 RU',
                    modality: 'audio',
                    capabilities: ['tts', 'voice'],
                    protocol: 'local',
                }, null, 4)};\n`,
                'utf8'
            );

            // 1. Сохранение голоса модели по умолчанию через trainer_set_model_voice
            const defRes = await TRAINER_METHODS.trainer_set_model_voice.fn.call(
                { id: 'Silero-TTS-RU', DATA: {} },
                { voice: 'baya' }
            );
            assert.equal(defRes.ok, true);
            assert.equal(defRes.voice, 'baya');
            const clsSaved = fs.readFileSync(path.join(tmpRoot, 'MODELS', 'Local', 'Silero-TTS-RU', '$ai', 'class.js'), 'utf8');
            assert.match(clsSaved, /"voice":\s*"baya"/);

            // Мок WORK с двумя локальными TTS-моделями (Silero и Piper)
            const sileroItem = {
                id: 'Silero-TTS-RU',
                path: '/MODELS/Local/Silero-TTS-RU',
                label: 'Silero TTS v5.6 RU',
                capabilities: ['tts', 'voice'],
                voice: 'baya',
                DATA: { enabled: true, aiActive: true, voice: 'baya', protocol: 'local' },
                async speak(p) {
                    speakCalls.push({ model: 'silero', ...p });
                    return Buffer.from('RIFF' + '0'.repeat(64));
                },
            };
            const piperItem = {
                id: 'Piper-TTS-RU',
                path: '/MODELS/Local/Piper-TTS-RU',
                label: 'Piper TTS RU',
                capabilities: ['tts', 'voice'],
                DATA: { enabled: true, aiActive: true, protocol: 'local' },
                async speak(p) {
                    speakCalls.push({ model: 'piper', ...p });
                    return Buffer.from('RIFF' + '1'.repeat(64));
                },
            };
            const localProv = {
                id: 'Local',
                DATA: { enabled: true },
                items: Promise.resolve([sileroItem, piperItem]),
            };
            const modelsRoot = {
                id: 'MODELS',
                items: Promise.resolve([localProv]),
            };
            const map = new Map([
                ['/MODELS', modelsRoot],
                ['/MODELS/Local', localProv],
                ['/MODELS/Local/Silero-TTS-RU', sileroItem],
                ['/MODELS/Local/Piper-TTS-RU', piperItem],
            ]);
            globalThis.WORK = {
                async get_item(p) {
                    const hit = map.get(String(p || ''));
                    if (!hit) throw new Error('not found: ' + p);
                    return hit;
                },
            };
            voice.resetVoiceProbes();
            voice.resetVoiceRate();
            voice.resetVoicePrefsCache();

            const place = { path: '/PROJECTS/Demo', load_config: async () => ({}) };

            // 2. Без персонального выбора берётся Silero с дефолтом модели ('baya')
            const cfg1 = await voice.voiceConfig(place, { uid: 'U1' });
            assert.equal(cfg1.tts, true);
            assert.equal(cfg1.ttsModel, '/MODELS/Local/Silero-TTS-RU');
            assert.equal(cfg1.ttsVoice, 'baya');
            assert.equal(cfg1.ttsModels.length, 2);
            assert.equal(cfg1.ttsModels[0].voices.length, 5);

            // 3. Пользователь U1 выбирает мужской голос 'aidar' — сохраняется в USERS/U1/$user/#system/voice-prefs.json
            const saved = voice.setUserVoicePrefs({ uid: 'U1', ttsModel: '/MODELS/Local/Silero-TTS-RU', ttsVoice: 'aidar' });
            assert.equal(saved.ok, true);
            assert.equal(saved.persisted, true);
            assert.ok(fs.existsSync(path.join(tmpRoot, 'USERS', 'U1', '$user', '#system', 'voice-prefs.json')));

            await voice.speak(place, { text: 'Привет!', uid: 'U1' });
            assert.equal(speakCalls.at(-1).model, 'silero');
            assert.equal(speakCalls.at(-1).voice, 'aidar');

            // 4. Явное переключение "на лету" на 'eugene' перекрывает сохранённое
            await voice.speak(place, { text: 'Проверка Евгения.', voice: 'eugene', uid: 'U1' });
            assert.equal(speakCalls.at(-1).model, 'silero');
            assert.equal(speakCalls.at(-1).voice, 'eugene');

            // 5. Переключение на Piper с несовместимым для Piper голосом ('aidar') откатывает на голос Piper ('dmitri')
            await voice.speak(place, { text: 'Проверка Пайпера.', ttsModel: '/MODELS/Local/Piper-TTS-RU', uid: 'U1' });
            assert.equal(speakCalls.at(-1).model, 'piper');
            assert.equal(speakCalls.at(-1).voice, 'dmitri');

            // 6. Невалидный путь ttsModel вне /MODELS безопасно игнорируется (откат к дефолту)
            await voice.speak(place, { text: 'Проверка защиты.', ttsModel: '/PROJECTS/Secret', uid: 'U1' });
            assert.equal(speakCalls.at(-1).model, 'silero');
        }
        finally {
            globalThis.WORK = prevWork;
            voice.resetVoicePrefsCache();
            process.chdir(prevCwd);
            await fsp.rm(tmpRoot, { recursive: true, force: true });
        }
    });

    it('25. Единый стек gfx1151: запрет тихого отката Z-Image-Turbo на CPU, статус/warmup в воркере и паспорт запуска', async () => {
        const { spawnSync } = await import('node:child_process');
        const { buildLaunchPassport } = await import('../sources/modules/trainer/index.js');

        // 1. Проверка паспорта «Способ запуска» для всех 4 классов моделей конечного набора
        const flashPass = buildLaunchPassport({
            id: 'Qwen3.8-Flash-Next',
            path: '/MODELS/Local/Qwen3.8-Flash-Next',
            isLocal: true,
            protocol: 'halogen',
            modality: 'llm',
            weightFormat: 'gguf',
            sizeGb: 108.6,
            active: true,
            halogenOnline: true,
            engineSetup: { running: { npuPrefill: true } },
        });
        assert.match(flashPass.engine, /Halowin Bubo|Halogen Server/);
        assert.match(flashPass.computeDevice, /gfx1151.*NPU/);
        assert.equal(flashPass.memoryPolicyKind, 'always-hot');
        assert.equal(flashPass.loadedInMemory, true);

        const zImgPass = buildLaunchPassport({
            id: 'Z-Image-Turbo',
            path: '/MODELS/Local/Z-Image-Turbo',
            isLocal: true,
            protocol: 'local',
            modality: 'image',
            weightFormat: 'safetensors',
            sizeGb: 32.8,
            weightsDirAbs: '/tmp/z-image',
            active: true,
            rocmReady: true,
            isHaloHost: true,
            loadedStatus: { cuda: true, loadedModels: [] },
        });
        assert.equal(zImgPass.engine, 'PyTorch ROCm 7.13');
        assert.equal(zImgPass.memoryPolicyKind, 'on-demand');
        assert.equal(zImgPass.loadedInMemory, false);

        const sileroPass = buildLaunchPassport({
            id: 'Silero-TTS-RU',
            path: '/MODELS/Local/Silero-TTS-RU',
            isLocal: true,
            protocol: 'local',
            modality: 'audio',
            weightFormat: 'pt',
            sizeGb: 0.14,
            weightsDirAbs: '/tmp/silero',
            active: true,
            rocmReady: true,
            loadedStatus: { cuda: true, loadedModels: [{ op: 'tts', weightsDir: '/tmp/silero', device: 'CPU (Zen 5 · Silero v5)' }] },
        });
        assert.equal(sileroPass.engine, 'PyTorch CPU');
        assert.equal(sileroPass.computeDevice, 'CPU Zen 5');
        assert.equal(sileroPass.loadedInMemory, true);

        const bgePass = buildLaunchPassport({
            id: 'bge-m3',
            path: '/MODELS/Local/bge-m3',
            isLocal: true,
            protocol: 'local',
            modality: 'embed',
            weightFormat: 'safetensors',
            sizeGb: 2.1,
            weightsDirAbs: '/tmp/bge',
            active: true,
            rocmReady: true,
            loadedStatus: { cuda: true, loadedModels: [{ op: 'embed', weightsDir: '/tmp/bge', device: 'iGPU (Radeon 8065S)' }] },
        });
        assert.equal(bgePass.engine, 'PyTorch ROCm 7.13');
        assert.equal(bgePass.memoryPolicyKind, 'always-hot');
        assert.equal(bgePass.loadedInMemory, true);

        // 2. В Python-воркере при доступной GPU (cuda:0) Z-Image-Turbo НЕ откатывается на CPU при ошибке GPU, а честно падает с ошибкой
        const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
        const tmpImg = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-zimg-strict-'));
        try {
            await fsp.writeFile(path.join(tmpImg, 'model_index.json'), '{}');
            const py = `
import json, runpy, sys, types
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

class FakeTorch:
    bfloat16 = 'bf16'
    float16 = 'f16'
    float32 = 'f32'
    class cuda:
        @staticmethod
        def is_available(): return True
        @staticmethod
        def empty_cache(): pass
        @staticmethod
        def get_device_name(i): return 'AMD Radeon 8065S'
    class Generator:
        def __init__(self, device='cpu'):
            self.device = device
        def manual_seed(self, s):
            return self
    class inference_mode:
        def __enter__(self): return None
        def __exit__(self, *a): return False

class FailingPipe:
    def __init__(self):
        self.devices = []
    def to(self, dev):
        self.devices.append(dev)
        if str(dev).startswith('cuda'):
            raise RuntimeError('hip out of memory')
        return self
    def enable_vae_slicing(self): pass

sys.modules['diffusers'] = types.SimpleNamespace(
    ZImagePipeline=types.SimpleNamespace(from_pretrained=lambda *a, **kw: FailingPipe()),
    AutoPipelineForText2Image=types.SimpleNamespace(from_pretrained=lambda *a, **kw: FailingPipe()),
)
sys.modules['accelerate'] = types.SimpleNamespace()
sys.modules['PIL'] = types.SimpleNamespace(Image=object)

ns['_load_image_pipeline'].__globals__['torch'] = FakeTorch
ns['_load_image_pipeline'].__globals__['HAS_TORCH'] = True
ns['_best_device_and_dtype'].__globals__['torch'] = FakeTorch
ns['_best_device_and_dtype'].__globals__['HAS_TORCH'] = True

cache = {}
err_msg = ''
try:
    ns['_load_image_pipeline'](${JSON.stringify(tmpImg)}, cache)
except Exception as e:
    try:
        err_msg = json.loads(str(e)).get('error', str(e))
    except Exception:
        err_msg = str(e)

# Проверяем handle_status и handle_warmup (image пропускается, llm/embed учитываются)
st = ns['handle_status']({('embed', '/tmp/bge'): ('torch', None, None, 'cuda:0')}, {('embed', '/tmp/bge'): 123.0}, {}, {})
wu_img = ns['handle_warmup']({'modality': 'image', 'weightsDir': ${JSON.stringify(tmpImg)}}, {}, {}, {}, {})

print(json.dumps({
    'errMsg': err_msg,
    'cacheLen': len(cache),
    'statusCount': len(st['loadedModels']),
    'statusOp': st['loadedModels'][0]['op'] if st['loadedModels'] else '',
    'wuImgSkipped': bool(wu_img.get('skipped')),
}))
`;
            const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
            assert.equal(res.status, 0, res.stderr || '');
            const out = JSON.parse(String(res.stdout || '').trim());
            assert.match(out.errMsg, /тихий откат на CPU отключён/i, 'ошибка GPU не должна прятаться в CPU-фоллбэк');
            assert.equal(out.cacheLen, 0, 'сбойный пайплайн не кэшируется на CPU');
            assert.equal(out.statusCount, 1);
            assert.equal(out.statusOp, 'embed');
            assert.equal(out.wuImgSkipped, true, 'Z-Image-Turbo не прогревается заранее как always-hot');
        }
        finally {
            await fsp.rm(tmpImg, { recursive: true, force: true });
        }
    });

    it('26. Silero MIT v5_cis_base_nostress: детект файла, дикторы ru_*, дефолт из сигнатуры и приоритет primaryFile', async () => {
        const { spawnSync } = await import('node:child_process');
        const { packagesForModality } = await import('../sources/modules/trainer/local-engine.js');

        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'work-silero-mit-'));
        try {
            // Только MIT-веса: пакеты для TTS — [torch]
            await fsp.writeFile(path.join(tmp, 'v5_cis_base_nostress.pt'), Buffer.from('stub-mit-package'));
            assert.deepEqual(packagesForModality('tts', tmp), ['torch']);

            // Оба файла в папке: primaryFile карточки выбирает MIT, а не алфавитный v5_6_ru
            await fsp.writeFile(path.join(tmp, 'v5_6_ru.pt'), Buffer.from('stub-nc-package'));
            const workerPath = path.resolve(process.cwd(), 'sources/modules/trainer/worker/local_infer_worker.py');
            const py = `
import base64, json, runpy, types
ns = runpy.run_path(${JSON.stringify(workerPath)}, run_name='worker_under_test')

calls = []
class FakeTensor:
    def __init__(self, vals): self._vals = list(vals)
    def detach(self): return self
    def cpu(self): return self
    def float(self): return self
    def flatten(self): return self
    def tolist(self): return self._vals

class FakeModel:
    speakers = ['bak_aigul', 'ru_aigul', 'ru_zhadyra', 'ru_dmitriy']
    def to(self, dev): return self
    def apply_tts(self, text='', speaker='ru_zhadyra', sample_rate=48000, put_accent=False, put_yo=False):
        calls.append(('apply_tts', speaker, sample_rate))
        return FakeTensor([0.0, 0.2, -0.2, 0.1])

class FakeImporter:
    def __init__(self, p): calls.append(('PackageImporter', p))
    def load_pickle(self, pkg, name): return FakeModel()

class NoGrad:
    def __enter__(self): return None
    def __exit__(self, *a): return False

fake_torch = types.SimpleNamespace(
    device=lambda s: s,
    set_num_threads=lambda n: None,
    package=types.SimpleNamespace(PackageImporter=FakeImporter),
    inference_mode=lambda: NoGrad(),
    cat=lambda parts: FakeTensor([x for p in parts for x in p._vals]),
    cuda=types.SimpleNamespace(is_available=lambda: False),
)
ns['handle_tts'].__globals__['torch'] = fake_torch
ns['_handle_tts_silero'].__globals__['torch'] = fake_torch

# приоритет primaryFile
find = ns['_find_silero_tts_file']
picked = find(${JSON.stringify(tmp)}, 'v5_cis_base_nostress.pt')
picked_default = find(${JSON.stringify(tmp)}, '')

cache = {}
res_req = ns['handle_tts']({'weightsDir': ${JSON.stringify(tmp)}, 'text': 'Привет', 'voice': 'ru_dmitriy', 'primaryFile': 'v5_cis_base_nostress.pt'}, cache)
cache2 = {}
res_def = ns['handle_tts']({'weightsDir': ${JSON.stringify(tmp)}, 'text': 'Привет', 'voice': '', 'primaryFile': 'v5_cis_base_nostress.pt'}, cache2)
print(json.dumps({
    'picked': picked.replace('\\\\', '/').split('/')[-1],
    'picked_default': picked_default.replace('\\\\', '/').split('/')[-1],
    'reqVoice': res_req['voiceUsed'],
    'defVoice': res_def['voiceUsed'],
    'ttsKind': res_req['ttsKind'],
}))
`;
            const res = spawnSync('python', ['-c', py], { encoding: 'utf8', timeout: 15000 });
            assert.equal(res.status, 0, res.stderr || '');
            const out = JSON.parse(String(res.stdout || '').trim());
            assert.equal(out.picked, 'v5_cis_base_nostress.pt', 'primaryFile выбирает MIT-веса');
            assert.equal(out.picked_default, 'v5_6_ru.pt', 'без primaryFile — алфавитный порядок (v5_6 раньше v5_cis)');
            assert.equal(out.reqVoice, 'ru_dmitriy', 'запрошенный ru-диктор используется');
            assert.equal(out.defVoice, 'ru_zhadyra', 'дефолт берётся из сигнатуры apply_tts модели');
            assert.equal(out.ttsKind, 'silero');
        }
        finally {
            await fsp.rm(tmp, { recursive: true, force: true });
        }
    });
});
