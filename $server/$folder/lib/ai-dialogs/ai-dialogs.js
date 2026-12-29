/**
 * Диалоговые компоненты для форм свойств ИИ-провайдеров и моделей (`~/lib/ai-dialogs/ai-dialogs.js`).
 * Подключаются декларативно через `dialogImports` / `dialogComponent` у полей `type: 'Button'` в `METADATA.STATIC`.
 */

const COMMON_STYLE = /* css */`
    :host {
        @apply --vertical;
        gap: 10px;
        padding: 14px 16px;
        min-width: min(520px, 88vw);
        max-width: min(680px, 94vw);
        box-sizing: border-box;
        font-size: 13px;
        color: var(--content-color);
        background: var(--content-background);
    }
    .toolbar {
        @apply --horizontal;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
    }
    .btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        font-size: 12.5px;
        font-weight: 600;
        border-radius: 6px;
        border: 1px solid var(--border-color);
        background: var(--subtle-background);
        color: inherit;
        cursor: pointer;
    }
    .btn[disabled] {
        opacity: 0.55;
        cursor: not-allowed;
    }
    .btn.primary {
        background: var(--accent-color);
        border-color: var(--accent-color);
        color: var(--accent-back);
    }
    .pill {
        font-size: 11px;
        padding: 2px 8px;
        border-radius: 4px;
        border: 1px solid var(--border-color);
        background: var(--subtle-background);
    }
    textarea, input, select {
        padding: 7px 10px;
        font-size: 13px;
        font-family: inherit;
        border: 1px solid var(--border-color);
        border-radius: 6px;
        background: var(--content-background);
        color: inherit;
        box-sizing: border-box;
    }
    textarea { resize: vertical; width: 100%; }
    details.reasoning summary {
        cursor: pointer;
        font-size: 12px;
        color: var(--muted-color);
        user-select: none;
    }
    details.reasoning .reply-box {
        margin-top: 6px;
        color: var(--muted-color);
        font-size: 12px;
    }
    .reply-box {
        padding: 10px 12px;
        border-radius: 6px;
        background: var(--subtle-background);
        border: 1px solid var(--border-color);
        white-space: pre-wrap;
        line-height: 1.45;
        max-height: 300px;
        overflow: auto;
    }
    .msg {
        padding: 8px 12px;
        border-radius: 6px;
        font-size: 12.5px;
    }
    .msg.ok {
        background: var(--success-background);
        color: var(--success-color);
    }
    .msg.err {
        background: var(--error-background);
        color: var(--error-color);
    }
    .msg.info {
        background: var(--info-background);
        color: var(--info-color);
    }
    .hint {
        font-size: 12px;
        color: var(--muted-color);
    }
`;

function resetTreeBranchFor(item) {
    const targetPath = String(item?.short || item?.path || '').replace(/\/+$/, '');
    const parentPath = targetPath.split('/').slice(0, -1).join('/') || '/';
    const rootPrefix = '/' + (targetPath.split('/').filter(Boolean)[0] || '');
    for (const w of [window, window.parent, window.top]) {
        try {
            const wk = w?.WORK;
            if (!wk?.items)
                continue;
            for (const k of Object.keys(wk.items)) {
                if (k === targetPath || k === parentPath || (rootPrefix !== '/' && (k === rootPrefix || k.startsWith(rootPrefix + '/')))) {
                    const node = wk.items[k];
                    if (node?.[w.R]?.cache) {
                        delete node[w.R].cache.items;
                        delete node[w.R].cache.info;
                    }
                    node?.reset?.();
                }
            }
        }
        catch { /* ignore */ }
    }
}

ODA({
    is: 'work-ai-test-dialog',
    imports: 'oda//icon',
    template: /* html */`
        <style>${COMMON_STYLE}</style>
        <div class="toolbar" style="justify-content:space-between;">
            <span class="hint">Режим проверки: <b>{{testModalityLabel}}</b></span>
            <span class="pill" ~if="testMetricsLine">{{testMetricsLine}}</span>
        </div>
        <div class="msg err" ~if="error">{{error}}</div>
        <div class="msg info" ~if="testing">
            <span class="toolbar">
                <oda-icon icon="spinners:3-dots-bounce" :icon-size="18"></oda-icon>
                <span>Проверяю{{testElapsedSec ? ' · ' + testElapsedSec + ' с' : ''}}…</span>
            </span>
        </div>
        <div class="msg info" ~if="provisionBanner">
            <span class="toolbar">
                <oda-icon icon="spinners:3-dots-bounce" :icon-size="18"></oda-icon>
                <span>{{provisionBanner}}</span>
            </span>
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'llm'">
            <textarea rows="3" :value="testPrompt" placeholder="Введите тестовый вопрос к модели…" @input="testPrompt = $this.value"></textarea>
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'tts'">
            <textarea rows="2" :value="testTtsText" placeholder="Текст для озвучивания…" @input="testTtsText = $this.value"></textarea>
            <div class="toolbar" ~if="ttsKind === 'piper'">
                <button type="button" class="btn" ~for="piperVoicePresets"
                    :style="testPiperVoice === $for.item.speaker ? 'border-color:var(--accent-color);color:var(--accent-color);' : ''"
                    @tap="testPiperVoice = $for.item.speaker">{{$for.item.label}}</button>
            </div>
            <div class="toolbar" ~if="ttsKind === 'silero'">
                <button type="button" class="btn" ~for="sileroVoicePresets"
                    :style="testSileroVoice === $for.item.speaker ? 'border-color:var(--accent-color);color:var(--accent-color);' : ''"
                    @tap="testSileroVoice = $for.item.speaker">{{$for.item.label}}</button>
            </div>
            <div class="toolbar" ~if="ttsKind === 'kokoro'">
                <button type="button" class="btn" ~for="kokoroVoicePresets"
                    :style="testKokoroVoice === $for.item.speaker ? 'border-color:var(--accent-color);color:var(--accent-color);' : ''"
                    @tap="testKokoroVoice = $for.item.speaker">{{$for.item.label}}</button>
            </div>
            <div class="toolbar" ~if="ttsKind !== 'base' && ttsKind !== 'piper' && ttsKind !== 'kokoro' && ttsKind !== 'silero'">
                <button type="button" class="btn" ~for="ttsVoicePresets"
                    :style="(isCustomVoice06B ? testTtsVoice === $for.item.speaker : testTtsInstructions === $for.item.value) ? 'border-color:var(--accent-color);color:var(--accent-color);' : ''"
                    @tap="selectTtsPreset($for.item)">{{$for.item.label}}</button>
            </div>
            <textarea ~if="ttsKind === 'voice_design' || (ttsKind === 'custom_voice' && !isCustomVoice06B)" rows="2" :value="testTtsInstructions" placeholder="Описание голоса и манеры (instruct)…" @input="testTtsInstructions = $this.value"></textarea>
            <input ~if="ttsKind === 'custom_voice'" :value="testTtsVoice" placeholder="Голос (speaker): Ryan, Aiden, Dylan, Serena, Vivian…" @input="testTtsVoice = $this.value">
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'stt'">
            <div class="hint">Загрузите WAV-файл или запустите проверку встроенным тестовым аудиосигналом.</div>
            <input type="file" accept="audio/wav,.wav" @change="onSttFileChange($event)">
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'image'">
            <textarea rows="2" :value="testImagePrompt" placeholder="Опишите изображение…" @input="testImagePrompt = $this.value"></textarea>
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'video'">
            <textarea rows="2" :value="testVideoPrompt" placeholder="Опишите видеоролик…" @input="testVideoPrompt = $this.value"></textarea>
            <select @change="testVideoFrames = Number($this.value)">
                <option value="17" :selected="testVideoFrames === 17">Быстрый тест (17 кадров, ~1 с)</option>
                <option value="33" :selected="testVideoFrames === 33">Средний ролик (33 кадра, ~2 с)</option>
                <option value="49" :selected="testVideoFrames === 49">Длинный ролик (49 кадров, ~3 с)</option>
            </select>
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'music'">
            <textarea rows="2" :value="testMusicPrompt" placeholder="Опишите мелодию или звуковой эффект…" @input="testMusicPrompt = $this.value"></textarea>
            <select @change="testMusicDuration = Number($this.value)">
                <option value="4" :selected="testMusicDuration === 4">Короткий фрагмент (4 с)</option>
                <option value="8" :selected="testMusicDuration === 8">Стандартный фрагмент (8 с)</option>
                <option value="12" :selected="testMusicDuration === 12">Длинный фрагмент (12 с)</option>
            </select>
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'embed'">
            <textarea rows="3" :value="testEmbedInput" placeholder="Строки для векторизации (по одной в строке)…" @input="testEmbedInput = $this.value"></textarea>
        </div>
        <div class="vertical" style="gap:8px;" ~if="testModality === 'rerank'">
            <textarea rows="2" :value="testRerankQuery" placeholder="Поисковый запрос…" @input="testRerankQuery = $this.value"></textarea>
            <textarea rows="3" :value="testRerankDocs" placeholder="Документы (по одному в строке)…" @input="testRerankDocs = $this.value"></textarea>
        </div>
        <div class="toolbar">
            <button type="button" class="btn primary" :disabled="testing" @tap="runTestPrompt()">
                {{testing ? 'Выполняю…' : testButtonLabel}}
            </button>
            <label class="toolbar" ~if="testModality === 'llm' && hasEffortCap" style="cursor:pointer;font-size:12px;">
                <input type="checkbox" :checked="testNoThinking" @change="testNoThinking = $event.target.checked">
                <span>Без рассуждений</span>
            </label>
            <label class="toolbar" ~if="testModality === 'llm'" style="cursor:pointer;font-size:12px;">
                <input type="checkbox" :checked="testPrefill4k" @change="testPrefill4k = $event.target.checked">
                <span>Замер 4K Prefill</span>
            </label>
        </div>
        <details class="reasoning" ~if="testReasoning">
            <summary>Рассуждения модели ({{testReasoning.length}} симв.)</summary>
            <div class="reply-box">{{testReasoning}}</div>
        </details>
        <div class="reply-box" ~if="testReply">{{testReply}}</div>
        <audio controls ~if="testAudioUrl" :src="testAudioUrl" style="width:100%;"></audio>
        <img ~if="testImageUrl" :src="testImageUrl" style="max-width:100%;max-height:320px;object-fit:contain;border-radius:6px;border:1px solid var(--border-color);">
        <video controls autoplay loop muted ~if="testVideoUrl && !testVideoIsGif" :src="testVideoUrl" style="max-width:100%;max-height:320px;border-radius:6px;background:#000;"></video>
        <img ~if="testVideoUrl && testVideoIsGif" :src="testVideoUrl" style="max-width:100%;max-height:320px;object-fit:contain;border-radius:6px;">
    `,
    $item: null,
    $formView: null,
    info: null,
    testing: false,
    error: '',
    provisionBanner: '',
    testStartedAt: 0,
    testElapsedSec: 0,
    testNoThinking: true,
    testPrefill4k: false,
    testPrompt: 'Привет! Коротко в 3–4 предложениях расскажи, чем ты умеешь помогать в работе с документами, таблицами и кодом.',
    testTtsText: 'Привет! Локальный синтез речи платформы WORK работает.',
    testTtsInstructions: 'Мужской баритон, спокойная деловая интонация',
    testTtsVoice: 'Ryan',
    testPiperVoice: 'dmitri',
    testSileroVoice: 'xenia',
    testKokoroVoice: 'af_heart',
    piperVoicePresets: [
        { label: 'Мужской (Дмитрий)', speaker: 'dmitri' },
        { label: 'Женский (Ирина)', speaker: 'irina' },
    ],
    sileroV5VoicePresets: [
        { label: 'Женский (Ксения · xenia)', speaker: 'xenia' },
        { label: 'Женский мягкий (Бая · baya)', speaker: 'baya' },
        { label: 'Женский чёткий (kseniya)', speaker: 'kseniya' },
        { label: 'Мужской (Айдар · aidar)', speaker: 'aidar' },
        { label: 'Мужской (Евгений · eugene)', speaker: 'eugene' },
    ],
    sileroCisVoicePresets: [
        { label: 'Женский (Жадыра · ru_zhadyra)', speaker: 'ru_zhadyra' },
        { label: 'Женский (Екатерина · ru_ekaterina)', speaker: 'ru_ekaterina' },
        { label: 'Женский (Альбина · ru_albina)', speaker: 'ru_albina' },
        { label: 'Мужской (Дмитрий · ru_dmitriy)', speaker: 'ru_dmitriy' },
        { label: 'Мужской (Александр · ru_alexandr)', speaker: 'ru_alexandr' },
        { label: 'Мужской (Игорь · ru_igor)', speaker: 'ru_igor' },
    ],
    kokoroVoicePresets: [
        { label: 'EN Женский (Heart)', speaker: 'af_heart' },
        { label: 'EN Женский (Bella)', speaker: 'af_bella' },
        { label: 'EN Мужской (Adam)', speaker: 'am_adam' },
        { label: 'EN Мужской (Michael)', speaker: 'am_michael' },
    ],
    ttsVoicePresets: [
        { label: 'Мужской баритон', value: 'Мужской баритон, спокойная деловая интонация', speaker: 'Ryan' },
        { label: 'Мужской диктор', value: 'Мужской дикторский голос, глубокий уверенный тембр', speaker: 'Aiden' },
        { label: 'Женский спокойный', value: 'Женский спокойный тёплый голос, мягкая интонация', speaker: 'Serena' },
        { label: 'Женский живой', value: 'Женский живой энергичный голос', speaker: 'Vivian' },
    ],
    testImagePrompt: 'Минималистичная светлая 3D-иконка офисного здания в стиле современного UI',
    testVideoPrompt: 'Камера плавно облетает современный светлый офис с панорамными окнами, мягкий утренний свет',
    testVideoFrames: 17,
    testMusicPrompt: 'Calm modern corporate background music, warm acoustic piano and soft electronic rhythm',
    testMusicDuration: 6,
    testEmbedInput: 'Учётная система WORK\nОборотно-сальдовая ведомость',
    testRerankQuery: 'остатки на расчётном счёте 51',
    testRerankDocs: 'Счёт 51 «Расчётные счета»: обороты и остатки денежных средств\nДоговор аренды офиса и коммунальные услуги',
    testSttBase64: '',
    testReply: '',
    testReasoning: '',
    testAudioUrl: '',
    testImageUrl: '',
    testVideoUrl: '',
    testVideoIsGif: false,
    testMetricsLine: '',
    async attached() {
        const ctxInfo = this.$formView?.formContext?.$info;
        if (ctxInfo)
            this.info = ctxInfo;
        else if (this.$item?.fetch)
            this.info = await this.$item.fetch('trainer_model_info').catch(() => null);
        if (this.info?.voice) {
            this.testTtsVoice = this.info.voice;
            this.testPiperVoice = this.info.voice;
            this.testSileroVoice = this.info.voice;
            this.testKokoroVoice = this.info.voice;
        }
        if (this.info?.instructions)
            this.testTtsInstructions = this.info.instructions;
        if (this.ttsKind === 'kokoro' && this.testTtsText.includes('WORK работает'))
            this.testTtsText = 'Hello! Local Kokoro-82M text-to-speech in WORK is working smoothly.';
    },
    get capabilities() {
        const c = this.info?.capabilities ?? this.$item?.DATA?.capabilities ?? [];
        return Array.isArray(c) ? c.filter(Boolean) : String(c || '').split(/[\s,]+/).filter(Boolean);
    },
    get hasEffortCap() {
        const caps = this.capabilities.map(c => String(c).toLowerCase());
        if (caps.includes('effort'))
            return true;
        // `thinking` без списка `efforts` — только признак; управлять уровнем нельзя.
        const rawEfforts = this.info?.efforts ?? this.$item?.DATA?.efforts ?? '';
        return caps.includes('thinking') && String(rawEfforts || '').split(/[\s,]+/).filter(Boolean).length > 0;
    },
    get testModality() {
        const mod = String(this.info?.modality || this.$item?.DATA?.modality || '').toLowerCase();
        const caps = this.capabilities.map(c => String(c).toLowerCase());
        const id = String(this.info?.id || this.$item?.id || '').toLowerCase();
        if (caps.includes('tts') || mod === 'tts' || mod === 'voice') return 'tts';
        if (caps.includes('stt') || caps.includes('asr') || mod === 'stt' || mod === 'asr') return 'stt';
        if (caps.includes('music') || mod === 'music' || id.includes('musicgen') || id.includes('audioldm')) return 'music';
        if (caps.includes('video') || caps.includes('text-to-video') || mod === 'video') return 'video';
        if (caps.includes('image') || caps.includes('text-to-image') || mod === 'image') return 'image';
        if (caps.includes('rerank') || mod === 'rerank' || id.includes('rerank')) return 'rerank';
        if (caps.includes('embeddings') || caps.includes('rag') || mod === 'embed' || mod === 'embedding') return 'embed';
        return 'llm';
    },
    get ttsKind() {
        return String(this.info?.ttsKind || '').toLowerCase() || 'voice_design';
    },
    get sileroVoicePresets() {
        const pf = String(this.info?.primaryFile || this.$item?.DATA?.primaryFile || '').toLowerCase();
        return pf.includes('cis_base') ? this.sileroCisVoicePresets : this.sileroV5VoicePresets;
    },
    get isCustomVoice06B() {
        return this.ttsKind === 'custom_voice' && String(this.info?.id || '').toLowerCase().includes('0.6b');
    },
    get testModalityLabel() {
        const map = {
            llm: 'Чат / LLM',
            tts: 'Синтез речи (TTS)',
            stt: 'Распознавание речи (STT)',
            image: 'Генерация изображений',
            video: 'Генерация видео',
            music: 'Генерация музыки и звука',
            embed: 'Эмбеддинги (RAG)',
            rerank: 'Реранкинг (RAG)',
        };
        return map[this.testModality] || 'Модель';
    },
    get testButtonLabel() {
        const map = {
            llm: 'Отправить запрос',
            tts: 'Озвучить фразу',
            stt: 'Проверить распознавание',
            image: 'Сгенерировать картинку',
            video: 'Сгенерировать видео',
            music: 'Сгенерировать музыку',
            embed: 'Проверить эмбеддинги',
            rerank: 'Проверить реранкинг',
        };
        return map[this.testModality] || 'Проверить';
    },
    selectTtsPreset(p) {
        if (!p) return;
        this.testTtsInstructions = p.value || '';
        if (p.speaker) this.testTtsVoice = p.speaker;
    },
    onSttFileChange(e) {
        const f = e?.target?.files?.[0];
        if (!f) {
            this.testSttBase64 = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const res = String(reader.result || '');
            this.testSttBase64 = res.includes(',') ? res.split(',')[1] : '';
        };
        reader.readAsDataURL(f);
    },
    async runTestPrompt() {
        if (!this.$item) return;
        const m = this.testModality;
        if (m === 'llm' && !this.testPrefill4k && !this.testPrompt.trim()) return;
        this.testing = true;
        this.error = '';
        this.testReply = '';
        this.testReasoning = '';
        this.testAudioUrl = '';
        this.testImageUrl = '';
        this.testVideoUrl = '';
        this.testMetricsLine = '';
        this.provisionBanner = '';
        this.testStartedAt = Date.now();
        this.testElapsedSec = 0;
        const elapsedTimer = setInterval(() => {
            if (!this.testing)
                return;
            this.testElapsedSec = Math.max(0, Math.round((Date.now() - this.testStartedAt) / 1000));
        }, 250);
        const pollTimer = setInterval(async () => {
            try {
                const st = await this.$item?.fetch?.('trainer_provision_status');
                if (st?.python?.active && st.python.stage)
                    this.provisionBanner = st.python.stage;
                else if (st?.buboPrepare?.status === 'running' && st.buboPrepare.message)
                    this.provisionBanner = st.buboPrepare.message;
            }
            catch { /* ignore */ }
        }, 1200);
        try {
            const body = { modality: m };
            if (m === 'llm') {
                body.messages = [{ role: 'user', content: this.testPrompt.trim() }];
                body.maxOutput = this.testPrefill4k ? 48 : 256;
                if (this.testPrefill4k) body.prefillBenchmark = true;
                if (this.hasEffortCap && this.testNoThinking) body.effort = 'off';
            }
            else if (m === 'tts') {
                body.text = this.testTtsText.trim();
                if (this.ttsKind === 'piper') body.voice = this.testPiperVoice || 'dmitri';
                else if (this.ttsKind === 'silero') body.voice = this.testSileroVoice || this.sileroVoicePresets[0]?.speaker || 'xenia';
                else if (this.ttsKind === 'kokoro') body.voice = this.testKokoroVoice || 'af_heart';
                else {
                    if (!this.isCustomVoice06B && this.testTtsInstructions.trim()) body.instructions = this.testTtsInstructions.trim();
                    if (this.ttsKind === 'custom_voice' && this.testTtsVoice.trim()) body.voice = this.testTtsVoice.trim();
                }
            }
            else if (m === 'stt' && this.testSttBase64) body.audioBase64 = this.testSttBase64;
            else if (m === 'image') body.prompt = this.testImagePrompt.trim();
            else if (m === 'video') {
                body.prompt = this.testVideoPrompt.trim();
                body.numFrames = Number(this.testVideoFrames) || 17;
            }
            else if (m === 'music') {
                body.prompt = this.testMusicPrompt.trim();
                body.durationSec = Number(this.testMusicDuration) || 6;
            }
            else if (m === 'embed') body.input = this.testEmbedInput.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            else if (m === 'rerank') {
                body.query = this.testRerankQuery.trim();
                body.documents = this.testRerankDocs.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            }
            const res = await this.$item.fetch('trainer_test_model', {}, body);
            if (!res?.ok) {
                this.error = res?.error || 'Ошибка проверки модели.';
                return;
            }
            if (res.audioBase64) {
                this.testAudioUrl = `data:${res.mime || 'audio/wav'};base64,${res.audioBase64}`;
                this.testMetricsLine = `Синтез речи: ${(res.durationMs / 1000).toFixed(2)} с`;
            }
            else if (res.imageBase64) {
                this.testImageUrl = `data:${res.mime || 'image/png'};base64,${res.imageBase64}`;
                this.testMetricsLine = `Изображение: ${(res.durationMs / 1000).toFixed(2)} с`;
            }
            else if (res.videoBase64) {
                this.testVideoUrl = `data:${res.mime || 'video/mp4'};base64,${res.videoBase64}`;
                this.testVideoIsGif = Boolean(res.isGif || String(res.mime || '').includes('gif'));
                this.testMetricsLine = `Видео: ${(res.durationMs / 1000).toFixed(2)} с`;
            }
            else if (res.modality === 'stt') {
                this.testReply = res.text || '(пустая расшифровка)';
                this.testMetricsLine = `Распознавание: ${(res.durationMs / 1000).toFixed(2)} с`;
            }
            else if (res.modality === 'embed') {
                this.testReply = `Векторов: ${res.count}, размерность: ${res.dims}`;
                this.testMetricsLine = `Векторизация: ${res.durationMs} мс`;
            }
            else if (res.modality === 'rerank') {
                this.testReply = (res.results || []).map((r, i) => `#${i + 1} (${Number(r.score || 0).toFixed(4)}): ${r.document}`).join('\n');
                this.testMetricsLine = `Реранкинг: ${res.durationMs} мс`;
            }
            else {
                this.testReasoning = String(res.reasoning || '').trim();
                this.testReply = String(res.text || '').trim()
                    || (this.testReasoning ? '(модель вернула только рассуждения — ответ не успел сформироваться)' : '(пустой ответ)');
                const sec = res.durationMs ? (res.durationMs / 1000).toFixed(2) : '';
                const ttft = Number(res.ttftMs) > 0 ? (Number(res.ttftMs) / 1000).toFixed(2) : '';
                const parts = [
                    sec ? `Время: ${sec} с` : '',
                    ttft ? `TTFT: ${ttft} с` : '',
                    res.tokPerSec ? `Скорость: ${res.tokPerSec} tok/s` : '',
                    res.promptTokPerSec ? `Prefill: ${res.promptTokPerSec} tok/s` : '',
                ].filter(Boolean);
                this.testMetricsLine = parts.join(' · ');
            }
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
        finally {
            clearInterval(pollTimer);
            clearInterval(elapsedTimer);
            this.provisionBanner = '';
            this.testing = false;
            this.testElapsedSec = Math.max(0, Math.round((Date.now() - this.testStartedAt) / 1000));
        }
    },
});

ODA({
    is: 'work-ai-voice-dialog',
    template: /* html */`
        <style>${COMMON_STYLE}</style>
        <div class="msg ok" ~if="notice">{{notice}}</div>
        <div class="msg err" ~if="error">{{error}}</div>
        <div class="hint">Выберите голос по умолчанию для модели <b>{{modelLabel}}</b>:</div>
        <div class="toolbar" ~if="presets.length">
            <button type="button" class="btn" ~for="presets"
                :style="(isCustomVoice06B ? voice === $for.item.speaker : (voice === $for.item.speaker || instructions === $for.item.value)) ? 'border-color:var(--accent-color);color:var(--accent-color);' : ''"
                @tap="pickPreset($for.item)">{{$for.item.label}}</button>
        </div>
        <input ~if="needsSpeakerInput" :value="voice" placeholder="Голос (speaker)" @input="voice = $this.value">
        <textarea ~if="needsInstructionsInput" rows="2" :value="instructions" placeholder="Описание голоса (instruct)" @input="instructions = $this.value"></textarea>
        <div class="toolbar">
            <button type="button" class="btn primary" :disabled="busy" @tap="saveVoice()">{{busy ? 'Сохранение…' : 'Сохранить голос по умолчанию'}}</button>
        </div>
    `,
    $item: null,
    $formView: null,
    info: null,
    voice: '',
    instructions: '',
    busy: false,
    notice: '',
    error: '',
    async attached() {
        const ctxInfo = this.$formView?.formContext?.$info;
        this.info = ctxInfo || await this.$item?.fetch?.('trainer_model_info').catch(() => null);
        this.voice = String(this.info?.voice || (this.ttsKind === 'piper' ? 'dmitri' : this.ttsKind === 'silero' ? 'xenia' : this.ttsKind === 'kokoro' ? 'af_heart' : 'Ryan'));
        this.instructions = String(this.info?.instructions || 'Мужской баритон, спокойная деловая интонация');
    },
    get modelLabel() {
        return this.info?.label || this.$item?.label || this.$item?.id || '';
    },
    get ttsKind() {
        return String(this.info?.ttsKind || '').toLowerCase() || 'voice_design';
    },
    get isCustomVoice06B() {
        return this.ttsKind === 'custom_voice' && String(this.info?.id || '').toLowerCase().includes('0.6b');
    },
    get needsSpeakerInput() {
        return ['piper', 'silero', 'kokoro', 'custom_voice'].includes(this.ttsKind);
    },
    get needsInstructionsInput() {
        return this.ttsKind === 'voice_design' || (this.ttsKind === 'custom_voice' && !this.isCustomVoice06B);
    },
    get presets() {
        if (this.ttsKind === 'piper')
            return [{ label: 'Мужской (Дмитрий)', speaker: 'dmitri' }, { label: 'Женский (Ирина)', speaker: 'irina' }];
        if (this.ttsKind === 'silero') {
            const pf = String(this.info?.primaryFile || this.$item?.DATA?.primaryFile || '').toLowerCase();
            if (pf.includes('cis_base'))
                return [{ label: 'Жадыра (ru_zhadyra)', speaker: 'ru_zhadyra' }, { label: 'Екатерина (ru_ekaterina)', speaker: 'ru_ekaterina' }, { label: 'Альбина (ru_albina)', speaker: 'ru_albina' }, { label: 'Дмитрий (ru_dmitriy)', speaker: 'ru_dmitriy' }, { label: 'Александр (ru_alexandr)', speaker: 'ru_alexandr' }, { label: 'Игорь (ru_igor)', speaker: 'ru_igor' }];
            return [{ label: 'Ксения (xenia)', speaker: 'xenia' }, { label: 'Бая (baya)', speaker: 'baya' }, { label: 'Айдар (aidar)', speaker: 'aidar' }, { label: 'Евгений (eugene)', speaker: 'eugene' }];
        }
        if (this.ttsKind === 'kokoro')
            return [{ label: 'Heart (af_heart)', speaker: 'af_heart' }, { label: 'Bella (af_bella)', speaker: 'af_bella' }, { label: 'Adam (am_adam)', speaker: 'am_adam' }];
        return [
            { label: 'Мужской баритон', value: 'Мужской баритон, спокойная деловая интонация', speaker: 'Ryan' },
            { label: 'Мужской диктор', value: 'Мужской дикторский голос, глубокий уверенный тембр', speaker: 'Aiden' },
            { label: 'Женский спокойный', value: 'Женский спокойный тёплый голос, мягкая интонация', speaker: 'Serena' },
            { label: 'Женский живой', value: 'Женский живой энергичный голос', speaker: 'Vivian' },
        ];
    },
    pickPreset(p) {
        if (p.speaker) this.voice = p.speaker;
        if (p.value) this.instructions = p.value;
    },
    async saveVoice() {
        if (!this.$item || this.busy) return;
        this.busy = true;
        this.error = '';
        this.notice = '';
        try {
            const res = await this.$item.fetch('trainer_set_model_voice', {}, {
                modelId: this.$item.id,
                voice: this.voice,
                ...(this.needsInstructionsInput ? { instructions: this.instructions.trim() } : {}),
            });
            if (res?.ok) {
                this.notice = `Голос по умолчанию сохранён: ${res.voice || res.instructions || 'обновлён'}.`;
                await this.$formView?._syncRequisites?.(this.$item, { preserveUi: true }).catch(() => {});
            }
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
        finally {
            this.busy = false;
        }
    },
});

ODA({
    is: 'work-provider-models-dialog',
    template: /* html */`
        <style>${COMMON_STYLE}</style>
        <div class="toolbar">
            <button type="button" class="btn primary" :disabled="loading" @tap="fetchRemoteModels()">
                {{loading ? 'Загрузка…' : 'Запросить список с API'}}
            </button>
            <span class="hint">Провайдер: <b>{{state?.label || $item?.label || $item?.id}}</b></span>
        </div>
        <div class="msg ok" ~if="notice">{{notice}}</div>
        <div class="msg err" ~if="error">{{error}}</div>
        <div class="toolbar" ~if="missingPresetModels.length">
            <span class="hint" style="font-weight:600;">Из каталога провайдера:</span>
            <button type="button" class="btn" ~for="missingPresetModels" @tap="addPresetModel($for.item)">+ {{$for.item.label}}</button>
        </div>
        <div ~if="missingRemoteModels.length">
            <div class="hint" style="font-weight:600;margin-bottom:6px;">Доступные модели с сервера API ({{missingRemoteModels.length}}):</div>
            <div class="toolbar" style="max-height:240px;overflow:auto;padding:2px;">
                <button type="button" class="btn" ~for="missingRemoteModels" @tap="addRemoteModel($for.item)">+ {{$for.item}}</button>
            </div>
        </div>
        <div class="hint" ~if="remoteModels.length && !missingRemoteModels.length">
            Все модели с сервера API ({{remoteModels.length}}) уже добавлены.
        </div>
        <div class="toolbar" style="border-top:1px solid var(--subtle-border);padding-top:10px;">
            <input style="flex:1;min-width:160px;" :value="customModelId" placeholder="ID модели на API (напр. gpt-4.1)…" @input="customModelId = $this.value">
            <input style="flex:1;min-width:140px;" :value="customModelLabel" placeholder="Название (опц.)" @input="customModelLabel = $this.value">
            <button type="button" class="btn primary" @tap="addCustomModel()">+ Добавить</button>
        </div>
    `,
    $item: null,
    $formView: null,
    state: null,
    remoteModels: [],
    customModelId: '',
    customModelLabel: '',
    loading: false,
    notice: '',
    error: '',
    async attached() {
        await this.reload();
        await this.fetchRemoteModels();
    },
    async reload() {
        if (!this.$item) return;
        this.state = await this.$item.fetch('provider_status').catch(() => null);
    },
    get missingPresetModels() {
        const installed = new Set((this.state?.installedModels || []).map(m => String(m.model || '').toLowerCase()));
        return (this.state?.presetModels || []).filter(m => !installed.has(String(m.model || '').toLowerCase()));
    },
    get missingRemoteModels() {
        const installed = new Set();
        for (const m of (this.state?.installedModels || [])) {
            if (m.model) installed.add(String(m.model).toLowerCase());
            if (m.id) installed.add(String(m.id).toLowerCase());
        }
        return (this.remoteModels || []).filter(rawId => {
            const low = String(rawId || '').trim().toLowerCase();
            const shortLow = low.includes('/') ? low.split('/').filter(Boolean).pop() : low;
            return low && !installed.has(low) && !installed.has(shortLow);
        });
    },
    async fetchRemoteModels() {
        if (!this.$item || this.loading) return;
        this.loading = true;
        this.error = '';
        this.notice = '';
        try {
            const res = await this.$item.fetch('list_remote');
            if (res?.error) {
                this.error = res.error + (res.tried?.length ? ' (' + res.tried.join('; ') + ')' : '');
                return;
            }
            this.remoteModels = Array.isArray(res?.models) ? res.models : [];
            this.notice = `Доступно моделей на сервере: ${this.remoteModels.length}.`;
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
        finally {
            this.loading = false;
        }
    },
    async addRemoteModel(modelId) {
        await this._addModels([{ id: modelId, label: modelId, model: modelId }], modelId);
    },
    async addPresetModel(spec) {
        await this._addModels([spec], spec.label);
    },
    async addCustomModel() {
        const model = this.customModelId.trim();
        if (!model) return;
        const label = this.customModelLabel.trim() || model;
        await this._addModels([{ id: label, label, model }], label);
        this.customModelId = '';
        this.customModelLabel = '';
    },
    async _addModels(models, title) {
        if (!this.$item) return;
        this.error = '';
        try {
            const res = await this.$item.fetch('provider_add_models', { models });
            this.state = res?.status || await this.$item.fetch('provider_status');
            this.notice = `Модель «${title}» добавлена в структуру провайдера.`;
            resetTreeBranchFor(this.$item);
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
    },
});

ODA({
    is: 'work-provider-preset-dialog',
    template: /* html */`
        <style>${COMMON_STYLE}</style>
        <div class="hint">Выберите готовый шаблон провайдера. Подставятся протокол, адрес API и список типовых моделей.</div>
        <div class="msg ok" ~if="notice">{{notice}}</div>
        <div class="msg err" ~if="error">{{error}}</div>
        <div class="toolbar">
            <select style="flex:1;min-width:240px;" :value="selectedPresetId" @change="selectedPresetId = $event.target.value">
                <option value="">Выберите шаблон провайдера…</option>
                <option ~for="presets" :value="$for.item.id">{{$for.item.label}} ({{$for.item.protocol}})</option>
            </select>
            <button type="button" class="btn primary" :disabled="!selectedPresetId || busy" @tap="applyPreset()">
                {{busy ? 'Применение…' : 'Применить шаблон'}}
            </button>
        </div>
    `,
    $item: null,
    $formView: null,
    presets: [],
    selectedPresetId: '',
    busy: false,
    notice: '',
    error: '',
    async attached() {
        const st = await this.$item?.fetch?.('provider_status').catch(() => null);
        this.presets = Array.isArray(st?.presets) ? st.presets : [];
    },
    async applyPreset() {
        const preset = this.presets.find(p => p.id === this.selectedPresetId);
        if (!preset || !this.$item || this.busy) return;
        this.busy = true;
        this.error = '';
        this.notice = '';
        try {
            await this.$item.fetch('provider_save_config', {
                presetId: preset.id,
                protocol: preset.protocol,
                baseUrl: preset.baseUrl,
                authUrl: preset.authUrl || '',
                scope: preset.scope || '',
            });
            this.notice = `Шаблон «${preset.label}» применён (${preset.protocol}: ${preset.baseUrl}).`;
            resetTreeBranchFor(this.$item);
            await this.$formView?._syncRequisites?.(this.$item, { preserveUi: false }).catch(() => {});
        }
        catch (e) {
            this.error = String(e?.message || e);
        }
        finally {
            this.busy = false;
        }
    },
});
