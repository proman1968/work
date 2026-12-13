export default {
  label: 'Описание и тестирование',
  description: 'Параметры модели ИИ, контекстное окно, возможности и быстрая проверка',
  icon: 'carbon:machine-learning-model',
  order: 5,
  default: true,
  tag: 'system-tab-ai-model',
  component: {
    imports: 'oda//icon',
    template: /*html*/`
    <style>
        :host {
            @apply --vertical;
            @apply --flex;
            overflow-y: auto;
            background: var(--content-background, #ffffff);
            color: var(--content-color, #1e293b);
            font-size: 13px;
            padding: 16px 20px;
            gap: 14px;
            box-sizing: border-box;
        }
        .header-card {
            @apply --horizontal;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 12px 16px;
            border-radius: 8px;
            border: 1px solid var(--border-color, #cbd5e1);
            background: var(--subtle-background, #f8fafc);
            flex-wrap: wrap;
        }
        .header-left {
            @apply --horizontal;
            align-items: center;
            gap: 12px;
            min-width: 0;
        }
        .title {
            font-size: 16px;
            font-weight: 700;
        }
        .subtitle {
            font-size: 12px;
            opacity: 0.75;
            margin-top: 2px;
        }
        .toolbar {
            @apply --horizontal;
            gap: 8px;
            align-items: center;
            flex-wrap: wrap;
        }
        .badge {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 3px 10px;
            border-radius: 999px;
            font-size: 12px;
            font-weight: 600;
        }
        .badge.active {
            background: light-dark(#dcfce7, #14532d);
            color: light-dark(#166534, #bbf7d0);
            border: 1px solid light-dark(#86efac, #16a34a);
        }
        .badge.inactive {
            background: light-dark(#f1f5f9, #27272a);
            color: light-dark(#64748b, #a1a1aa);
            border: 1px solid light-dark(#cbd5e1, #3f3f46);
        }
        .dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            display: inline-block;
        }
        .dot.on { background: #22c55e; }
        .dot.off { background: #94a3b8; }
        .grid-2 {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
            gap: 14px;
        }
        .card {
            @apply --vertical;
            gap: 10px;
            padding: 14px 16px;
            border-radius: 8px;
            border: 1px solid var(--border-color, #cbd5e1);
            background: var(--content-background, #ffffff);
        }
        .section-title {
            font-weight: 700;
            font-size: 12px;
            text-transform: uppercase;
            letter-spacing: 0.04em;
            opacity: 0.75;
            border-bottom: 1px solid var(--border-color, #e2e8f0);
            padding-bottom: 6px;
        }
        .kv-row {
            @apply --horizontal;
            justify-content: space-between;
            align-items: center;
            gap: 10px;
            padding: 5px 0;
            border-bottom: 1px solid var(--border-color, #f1f5f9);
            font-size: 12.5px;
        }
        .kv-label {
            opacity: 0.75;
        }
        .kv-val {
            font-weight: 600;
            text-align: right;
        }
        .pill {
            font-size: 11px;
            padding: 2px 7px;
            border-radius: 4px;
            border: 1px solid var(--border-color, #cbd5e1);
            background: var(--subtle-background, #f8fafc);
        }
        .btn {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 14px;
            font-size: 12.5px;
            font-weight: 600;
            border-radius: 6px;
            border: 1px solid var(--border-color, #cbd5e1);
            background: var(--subtle-background, #f1f5f9);
            color: inherit;
            cursor: pointer;
        }
        .btn.primary {
            background: var(--accent-color, #2563eb);
            border-color: var(--accent-color, #2563eb);
            color: #ffffff;
        }
        .btn.danger {
            color: light-dark(#b91c1c, #fca5a5);
            border-color: light-dark(#fecaca, #7f1d1d);
        }
        textarea {
            padding: 8px 10px;
            font-size: 13px;
            font-family: inherit;
            border: 1px solid var(--border-color, #cbd5e1);
            border-radius: 6px;
            background: var(--content-background, #ffffff);
            color: inherit;
            resize: vertical;
        }
        .reply-box {
            padding: 10px 12px;
            border-radius: 6px;
            border: 1px solid var(--border-color, #cbd5e1);
            background: var(--subtle-background, #f8fafc);
            white-space: pre-wrap;
            line-height: 1.45;
            font-size: 13px;
        }
        .msg {
            padding: 8px 12px;
            border-radius: 6px;
            font-size: 12.5px;
        }
        .msg.ok {
            background: light-dark(#dcfce7, #14532d);
            color: light-dark(#166534, #bbf7d0);
        }
        .msg.err {
            background: light-dark(#fee2e2, #450a0a);
            color: light-dark(#991b1b, #fecaca);
        }
        .msg.warn {
            background: light-dark(#fef3c7, #451a03);
            color: light-dark(#92400e, #fde68a);
            border: 1px solid light-dark(#fde68a, #92400e);
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
        }
        .msg.info {
            background: light-dark(#eff6ff, #172554);
            color: light-dark(#1d4ed8, #bfdbfe);
            border: 1px solid light-dark(#bfdbfe, #1e40af);
        }
    </style>

    <div class="header-card" ~if="info" style="padding:10px 14px;">
        <span class="badge" ~class="info.aiActive ? 'active' : 'inactive'">
            <span class="dot" ~class="info.aiActive ? 'on' : 'off'"></span>
            <span>{{info.aiActive ? 'Активна' : ('Неактивна: ' + (info.aiStatusReason || 'не настроена'))}}</span>
        </span>
        <div class="toolbar">
            <label class="toolbar" style="cursor:pointer;font-weight:600;">
                <input type="checkbox" :checked="modelEnabled" @change="toggleEnabled($event.target.checked)">
                <span>Включена</span>
            </label>
            <button type="button" class="btn danger" ~if="isLocalModel" @tap="deleteModel()">Удалить с диска</button>
        </div>
    </div>

    <div class="msg warn" ~if="info?.incompatibleOnPlatform">
        <span>
            <b>Несовместимые файлы весов ({{info.sizeGb || 0}} ГБ):</b> {{info.incompatibleReason || 'Веса предназначены для другой ОС.'}}
        </span>
        <button type="button" class="btn danger" :disabled="busyAction" @tap="deleteIncompatible()">
            {{busyAction ? 'Удаление…' : 'Удалить несовместимые файлы'}}
        </button>
    </div>

    <div class="msg ok" ~if="notice">{{notice}}</div>
    <div class="msg err" ~if="error">{{error}}</div>
    <div class="msg info" ~if="provisionBanner">
        <span class="toolbar" style="gap:8px;">
            <oda-icon icon="spinners:3-dots-scale" :icon-size="18"></oda-icon>
            <span>{{provisionBanner}}</span>
        </span>
    </div>
    <div class="msg warn" ~if="weightsRepairLine">{{weightsRepairLine}}</div>

    <div class="card" ~if="info?.launchPassport">
        <div class="section-title">Способ запуска</div>
        <div class="grid-2" style="gap:8px 24px;">
            <div class="kv-row">
                <span class="kv-label">Движок:</span>
                <span class="kv-val"><code>{{info.launchPassport.engine}}</code></span>
            </div>
            <div class="kv-row">
                <span class="kv-label">Вычислитель:</span>
                <span class="kv-val">{{info.launchPassport.computeDevice}}</span>
            </div>
            <div class="kv-row">
                <span class="kv-label">Память и статус:</span>
                <span class="kv-val">
                    <span class="badge" ~class="info.launchPassport.loadedInMemory ? 'active' : 'inactive'" style="margin-right:6px;">
                        <span class="dot" ~class="info.launchPassport.loadedInMemory ? 'on' : 'off'"></span>
                        <span>{{info.launchPassport.memoryStateLabel}}</span>
                    </span>
                    <span style="font-weight:500;opacity:0.8;">{{info.launchPassport.memoryPolicy}}</span>
                </span>
            </div>
            <div class="kv-row">
                <span class="kv-label">Формат и скорость:</span>
                <span class="kv-val">{{info.launchPassport.formatAndSpeed}}</span>
            </div>
        </div>
    </div>

    <div class="grid-2" ~if="info">
        <div class="card">
            <div class="horizontal" style="align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
                <div class="section-title" style="margin:0;">Параметры модели</div>
                <button type="button" class="btn" ~if="!isLocalModel" :disabled="busyAction" @tap="refreshFromProvider()" title="Запросить актуальные параметры модели с API провайдера">
                    {{busyAction ? 'Обновляю…' : 'Обновить с провайдера'}}
                </button>
            </div>
            <div class="kv-row">
                <span class="kv-label">Идентификатор модели (API):</span>
                <span class="kv-val"><code>{{resolvedModelId}}</code></span>
            </div>
            <div class="kv-row">
                <span class="kv-label">Протокол:</span>
                <span class="kv-val">{{resolvedProtocol}}</span>
            </div>
            <div class="kv-row" ~if="info.weightFormat">
                <span class="kv-label">Формат весов:</span>
                <span class="kv-val"><code>{{info.weightFormat}}</code><span ~if="info.sizeGb"> ({{info.sizeGb}} ГБ)</span></span>
            </div>
            <div class="kv-row" ~if="resolvedProtocol === 'halogen'">
                <span class="kv-label">Встроенный сервер (:8731):</span>
                <span class="kv-val">{{halogenServerLine}}</span>
            </div>
            <div class="kv-row" ~if="resolvedProtocol === 'halogen' && halogenNpuLine">
                <span class="kv-label">NPU (Ryzen AI):</span>
                <span class="kv-val">{{halogenNpuLine}}</span>
            </div>
            <div class="kv-row" ~if="resolvedProtocol === 'halogen' && halogenSpeculationLine">
                <span class="kv-label">Спекуляция (MTP):</span>
                <span class="kv-val">{{halogenSpeculationLine}}</span>
            </div>
            <div class="kv-row">
                <span class="kv-label">Размер контекста (maxTokens):</span>
                <span class="kv-val">{{resolvedMaxTokens ? (resolvedMaxTokens + ' токенов') : '—'}}</span>
            </div>
            <div class="kv-row">
                <span class="kv-label">Макс. длина ответа (maxOutput):</span>
                <span class="kv-val">{{resolvedMaxOutput ? (resolvedMaxOutput + ' токенов') : '—'}}</span>
            </div>
            <div class="kv-row" ~if="resolvedBaseUrl">
                <span class="kv-label">Адрес API (Base URL):</span>
                <span class="kv-val" style="word-break:break-all;"><code>{{resolvedBaseUrl}}</code></span>
            </div>
            <div class="kv-row">
                <span class="kv-label">Возможности:</span>
                <div class="toolbar" style="justify-content:flex-end;">
                    <span class="pill" ~for="capabilities">{{$for.item}}</span>
                    <span ~if="!capabilities.length" style="opacity:0.65;">—</span>
                </div>
            </div>
        </div>

        <div class="card">
            <div class="section-title">Быстрая проверка ({{testModalityLabel}})</div>
            <div class="vertical" style="gap:8px;" ~if="testModality === 'llm'">
                <textarea rows="3" :value="testPrompt" placeholder="Введите тестовый вопрос к модели…" @input="testPrompt = $this.value"></textarea>
            </div>
            <div class="vertical" style="gap:8px;" ~if="testModality === 'tts'">
                <textarea rows="2" :value="testTtsText" placeholder="Текст для озвучивания…" @input="testTtsText = $this.value"></textarea>
                <div class="chips" style="gap:6px;" ~if="ttsKind === 'piper'">
                    <button type="button" class="btn" ~for="piperVoicePresets"
                        :style="testPiperVoice === $for.item.speaker ? 'border-color:var(--accent-color,#4f46e5);color:var(--accent-color,#4f46e5);' : ''"
                        @tap="testPiperVoice = $for.item.speaker">
                        {{$for.item.label}}
                    </button>
                </div>
                <div class="chips" style="gap:6px;" ~if="ttsKind === 'silero'">
                    <button type="button" class="btn" ~for="sileroVoicePresets"
                        :style="testSileroVoice === $for.item.speaker ? 'border-color:var(--accent-color,#4f46e5);color:var(--accent-color,#4f46e5);' : ''"
                        @tap="testSileroVoice = $for.item.speaker">
                        {{$for.item.label}}
                    </button>
                </div>
                <div ~if="ttsKind === 'silero'" style="font-size:12px;opacity:0.8;">Silero v5.6 RU поддерживает автоударения, омографы, вопросы и ручную пометку ударения знаком <code>+</code> перед гласной (например: «зам+ок», «г+отов»).</div>
                <div class="chips" style="gap:6px;" ~if="ttsKind === 'kokoro'">
                    <button type="button" class="btn" ~for="kokoroVoicePresets"
                        :style="testKokoroVoice === $for.item.speaker ? 'border-color:var(--accent-color,#4f46e5);color:var(--accent-color,#4f46e5);' : ''"
                        @tap="testKokoroVoice = $for.item.speaker">
                        {{$for.item.label}}
                    </button>
                </div>
                <div ~if="ttsKind === 'kokoro'" style="font-size:12px;opacity:0.8;">Kokoro-82M работает с EN/FR/ES/IT/PT/JA/ZH (для русского языка используйте Silero TTS RU, Piper TTS RU или Qwen3-TTS).</div>
                <div class="chips" style="gap:6px;" ~if="ttsKind !== 'base' && ttsKind !== 'piper' && ttsKind !== 'kokoro' && ttsKind !== 'silero'">
                    <button type="button" class="btn" ~for="ttsVoicePresets"
                        :style="(isCustomVoice06B ? testTtsVoice === $for.item.speaker : testTtsInstructions === $for.item.value) ? 'border-color:var(--accent-color,#4f46e5);color:var(--accent-color,#4f46e5);' : ''"
                        @tap="selectTtsPreset($for.item)">
                        {{$for.item.label}}
                    </button>
                </div>
                <textarea ~if="ttsKind === 'voice_design' || (ttsKind === 'custom_voice' && !isCustomVoice06B)" rows="2" :value="testTtsInstructions" placeholder="Описание голоса и манеры (instruct): например «Мужской баритон, спокойная деловая интонация»…" @input="testTtsInstructions = $this.value"></textarea>
                <input ~if="ttsKind === 'custom_voice'" :value="testTtsVoice" placeholder="Голос (speaker): Ryan, Aiden, Dylan, Serena, Vivian…" @input="testTtsVoice = $this.value">
                <div ~if="ttsKind === 'base'" style="font-size:12px;opacity:0.8;">Модель Base клонирует голос: для синтеза нужна эталонная запись (WAV) и её текст. Без эталона используйте VoiceDesign, CustomVoice или Piper.</div>
            </div>
            <div class="vertical" style="gap:8px;" ~if="testModality === 'stt'">
                <div style="font-size:12px;opacity:0.8;">Можно загрузить WAV-файл или запустить автоматическую проверку встроенным тестовым аудиосигналом.</div>
                <input type="file" accept="audio/wav,.wav" @change="onSttFileChange($event)">
            </div>
            <div class="vertical" style="gap:8px;" ~if="testModality === 'image'">
                <textarea rows="2" :value="testImagePrompt" placeholder="Опишите изображение…" @input="testImagePrompt = $this.value"></textarea>
            </div>
            <div class="vertical" style="gap:8px;" ~if="testModality === 'video'">
                <textarea rows="2" :value="testVideoPrompt" placeholder="Опишите видеоролик…" @input="testVideoPrompt = $this.value"></textarea>
                <div class="toolbar" style="font-size:12px;">
                    <span style="opacity:0.75;">Длительность:</span>
                    <select @change="testVideoFrames = Number($this.value)" style="padding:4px 8px;border-radius:6px;border:1px solid var(--border-color,#cbd5e1);background:var(--content-background,#fff);color:inherit;">
                        <option value="17" :selected="testVideoFrames === 17">Быстрый тест (17 кадров, ~1 с)</option>
                        <option value="33" :selected="testVideoFrames === 33">Средний ролик (33 кадра, ~2 с)</option>
                        <option value="49" :selected="testVideoFrames === 49">Длинный ролик (49 кадров, ~3 с)</option>
                    </select>
                </div>
            </div>
            <div class="vertical" style="gap:8px;" ~if="testModality === 'music'">
                <textarea rows="2" :value="testMusicPrompt" placeholder="Опишите мелодию или звуковой эффект (лучше на английском)…" @input="testMusicPrompt = $this.value"></textarea>
                <div class="toolbar" style="font-size:12px;">
                    <span style="opacity:0.75;">Длительность:</span>
                    <select @change="testMusicDuration = Number($this.value)" style="padding:4px 8px;border-radius:6px;border:1px solid var(--border-color,#cbd5e1);background:var(--content-background,#fff);color:inherit;">
                        <option value="4" :selected="testMusicDuration === 4">Короткий фрагмент (4 с)</option>
                        <option value="8" :selected="testMusicDuration === 8">Стандартный фрагмент (8 с)</option>
                        <option value="12" :selected="testMusicDuration === 12">Длинный фрагмент (12 с)</option>
                    </select>
                </div>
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
                <button type="button" class="btn" ~if="testModality === 'tts' && isLocalModel && ttsKind !== 'base'" :disabled="busyAction" @tap="saveDefaultModelVoice()">
                    Сделать голосом по умолчанию
                </button>
                <label class="toolbar" ~if="testModality === 'llm' && hasEffortCap" style="cursor:pointer;font-size:12px;opacity:0.85;">
                    <input type="checkbox" :checked="testNoThinking" @change="testNoThinking = $event.target.checked">
                    <span>Без рассуждений (чистый замер скорости)</span>
                </label>
                <label class="toolbar" ~if="testModality === 'llm'" style="cursor:pointer;font-size:12px;opacity:0.85;">
                    <input type="checkbox" :checked="testPrefill4k" @change="testPrefill4k = $event.target.checked">
                    <span>Замер длинного Prefill (4K токенов)</span>
                </label>
            </div>
            <div class="toolbar" ~if="testMetricsLine" style="font-size:12px;opacity:0.9;">
                <span class="pill">{{testMetricsLine}}</span>
            </div>
            <div class="reply-box" ~if="testReply">{{testReply}}</div>
            <audio controls ~if="testAudioUrl" :src="testAudioUrl" style="width:100%;"></audio>
            <img ~if="testImageUrl" :src="testImageUrl" style="max-width:100%;max-height:360px;object-fit:contain;border-radius:6px;border:1px solid var(--border-color, #cbd5e1);">
            <video controls autoplay loop muted ~if="testVideoUrl && !testVideoIsGif" :src="testVideoUrl" style="max-width:100%;max-height:360px;border-radius:6px;border:1px solid var(--border-color, #cbd5e1);background:#000;"></video>
            <img ~if="testVideoUrl && testVideoIsGif" :src="testVideoUrl" style="max-width:100%;max-height:360px;object-fit:contain;border-radius:6px;border:1px solid var(--border-color, #cbd5e1);">
        </div>
    </div>
    `,
    $item: {
      $def: null,
      set(n, o) {
        if (o && this._onChanged)
          o.unlisten?.('changed', this._onChanged);
        if (n) {
          this._onChanged ??= () => this._handleExternalChanged();
          n.listen?.('changed', this._onChanged);
          this.reload();
        }
      }
    },
    info: null,
    modelEnabled: true,
    testNoThinking: true,
    testPrefill4k: false,
    provisionBanner: '',
    weightsRepair: null,
    testPrompt: 'Привет! Коротко в 3–4 предложениях расскажи, чем ты умеешь помогать в работе с документами, таблицами и кодом.',
    testTtsText: 'Привет! Локальный синтез речи платформы WORK работает.',
    testTtsInstructions: 'Мужской баритон, спокойная деловая интонация',
    testTtsVoice: 'Ryan',
    testPiperVoice: 'dmitri',
    piperVoicePresets: [{
      label: 'Мужской (Дмитрий)',
      speaker: 'dmitri'
    }, {
      label: 'Женский (Ирина)',
      speaker: 'irina'
    }],
    testSileroVoice: 'xenia',
    sileroVoicePresets: [{
      label: 'Женский (Ксения · xenia)',
      speaker: 'xenia'
    }, {
      label: 'Женский мягкий (Бая · baya)',
      speaker: 'baya'
    }, {
      label: 'Женский чёткий (Ксения · kseniya)',
      speaker: 'kseniya'
    }, {
      label: 'Мужской (Айдар · aidar)',
      speaker: 'aidar'
    }, {
      label: 'Мужской (Евгений · eugene)',
      speaker: 'eugene'
    }],
    testKokoroVoice: 'af_heart',
    kokoroVoicePresets: [{
      label: 'EN Женский (Heart)',
      speaker: 'af_heart'
    }, {
      label: 'EN Женский (Bella)',
      speaker: 'af_bella'
    }, {
      label: 'EN Мужской (Adam)',
      speaker: 'am_adam'
    }, {
      label: 'EN Мужской (Michael)',
      speaker: 'am_michael'
    }, {
      label: 'UK Женский (Emma)',
      speaker: 'bf_emma'
    }, {
      label: 'UK Мужской (George)',
      speaker: 'bm_george'
    }],
    ttsVoicePresets: [{
      label: 'Мужской баритон',
      value: 'Мужской баритон, спокойная деловая интонация',
      speaker: 'Ryan'
    }, {
      label: 'Мужской диктор',
      value: 'Мужской дикторский голос, глубокий уверенный тембр, чёткая дикция',
      speaker: 'Aiden'
    }, {
      label: 'Женский спокойный',
      value: 'Женский спокойный тёплый голос, мягкая естественная интонация',
      speaker: 'Serena'
    }, {
      label: 'Женский живой',
      value: 'Женский живой энергичный голос, доброжелательная выразительная подача',
      speaker: 'Vivian'
    }],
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
    testAudioUrl: '',
    testImageUrl: '',
    testVideoUrl: '',
    testVideoIsGif: false,
    testMetricsLine: '',
    testing: false,
    busyAction: false,
    notice: '',
    error: '',
    get hasEffortCap() {
      const caps = (this.capabilities || []).map(c => String(c).toLowerCase());
      return caps.includes('effort') || caps.includes('thinking');
    },
    get testModality() {
      const mod = String(this.info?.modality || this.info?.DATA?.modality || '').toLowerCase();
      const caps = (this.capabilities || []).map(c => String(c).toLowerCase());
      const id = String(this.info?.id || this.resolvedModelId || '').toLowerCase();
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
      const id = String(this.info?.id || this.resolvedModelId || '').toLowerCase();
      const task = String(this.info?.DATA?.ttsTask || this.info?.ttsTask || '').toLowerCase();
      const hay = `${id} ${task}`;
      if (hay.includes('piper')) return 'piper';
      if (hay.includes('silero')) return 'silero';
      if (hay.includes('kokoro')) return 'kokoro';
      if (hay.includes('voicedesign') || hay.includes('voice_design')) return 'voice_design';
      if (hay.includes('customvoice') || hay.includes('custom_voice')) return 'custom_voice';
      if (/(^|[^a-z])base([^a-z]|$)/.test(hay)) return 'base';
      return 'voice_design';
    },
    get isCustomVoice06B() {
      if (this.ttsKind !== 'custom_voice') return false;
      const id = String(this.info?.id || this.resolvedModelId || '').toLowerCase();
      return id.includes('0.6b');
    },
    selectTtsPreset(p) {
      if (!p) return;
      this.testTtsInstructions = p.value || '';
      if (p.speaker) this.testTtsVoice = p.speaker;
    },
    get headerIcon() {
      return this.info?.icon || 'carbon:machine-learning-model';
    },
    get headerTitle() {
      return this.info?.label || this.info?.id || 'Описание и тестирование';
    },
    get headerDescription() {
      return this.info ? `Провайдер: ${this.providerName} · Путь: ${this.info.path}` : '';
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
        rerank: 'Реранкинг (RAG)'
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
        rerank: 'Проверить реранкинг'
      };
      return map[this.testModality] || 'Проверить';
    },
    get providerName() {
      const parts = String(this.info?.path || this.$item?.path || '').split('/').filter(Boolean);
      const mIdx = parts.indexOf('Модели');
      if (mIdx >= 0 && parts[mIdx + 1]) return parts[mIdx + 1];
      if (parts.length >= 2 && parts[0].toUpperCase() === 'MODELS') return parts[1];
      return parts.length >= 2 ? parts[parts.length - 2] : 'Local';
    },
    get isLocalModel() {
      return String(this.info?.path || this.$item?.path || '').startsWith('/MODELS/Local/');
    },
    get resolvedModelId() {
      return this.info?.model || this.info?.DATA?.model || this.info?.id || '';
    },
    get resolvedProtocol() {
      return this.info?.protocol || this.info?.DATA?.protocol || (this.isLocalModel ? 'local' : 'openai');
    },
    get resolvedBaseUrl() {
      if (this.resolvedProtocol === 'local') return '';
      const raw = this.info?.baseUrl ?? this.info?.DATA?.baseUrl ?? '';
      if (!raw || raw === 'null' || raw === 'undefined') return '';
      return String(raw);
    },
    get resolvedMaxTokens() {
      const n = Number(this.info?.maxTokens ?? this.info?.DATA?.maxTokens ?? 0);
      return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
    },
    get resolvedMaxOutput() {
      const n = Number(this.info?.maxOutput ?? this.info?.DATA?.maxOutput ?? 0);
      return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
    },
    get capabilities() {
      const c = this.info?.capabilities ?? this.info?.DATA?.capabilities ?? [];
      return Array.isArray(c) ? c.filter(Boolean) : String(c || '').split(/[\s,]+/).filter(Boolean);
    },
    get halogenServerLine() {
      const setup = this.info?.engineSetup;
      const prof = setup?.running?.profile || setup?.settings?.profile || 'default';
      const npu = setup?.running?.npuPrefill || setup?.engine?.npuActive ? ' · NPU prefill' : '';
      if (this.info?.halogenOnline) return `Запущен (профиль ${prof}${npu})`;
      return `Автозапуск по первому запросу (профиль ${prof}${npu})`;
    },
    get halogenNpuLine() {
      const setup = this.info?.engineSetup;
      return setup?.engine?.npuStatusText || '';
    },
    get weightsRepairLine() {
      const r = this.weightsRepair || this.info?.weightsRepair;
      if (!r) return '';
      const reasons = Array.isArray(r.reasons) && r.reasons.length ? ` (${r.reasons.join('; ')})` : '';
      if (r.active) return `Автоматическая докачка недостающих файлов модели: ${Number(r.progress) || 0}%${reasons}`;
      if (r.broken && r.status !== 'repaired') return `Нарушена структура файлов модели${reasons}. Починка выполняется автоматически при первом обращении.`;
      return '';
    },
    get halogenSpeculationLine() {
      const setup = this.info?.engineSetup;
      const plan = setup?.plan || setup?.running?.speculation || this.info?.speculation;
      if (!plan) return '';
      if (plan.summary) return plan.summary;
      const hasMtpWeight = Boolean(setup?.sidecars?.mtp);
      if (plan.enabled || plan.mode === 'explicit' || plan.mode === 'weights-only' || hasMtpWeight) {
        const parts = [plan.mode === 'explicit' ? 'MTP включён' : hasMtpWeight ? 'MTP (по весам)' : 'MTP', plan.promptLookup ? 'Prompt Lookup вкл.' : 'Prompt Lookup выкл.'];
        return parts.filter(Boolean).join(' · ');
      }
      return 'Отключена';
    },
    async attached() {
      if (this.$item) {
        this._onChanged ??= () => this._handleExternalChanged();
        this.$item.unlisten?.('changed', this._onChanged);
        this.$item.listen?.('changed', this._onChanged);
      }
      await this.reload();
    },
    detached() {
      if (this._externalReloadTimer) {
        clearTimeout(this._externalReloadTimer);
        this._externalReloadTimer = null;
      }
      if (this.$item && this._onChanged)
        this.$item.unlisten?.('changed', this._onChanged);
    },
    _handleExternalChanged() {
      if (this.busyAction || this.testing || !this.$item)
        return;
      if (this._externalReloadTimer)
        clearTimeout(this._externalReloadTimer);
      this._externalReloadTimer = setTimeout(() => {
        this._externalReloadTimer = null;
        if (!this.busyAction && !this.testing && this.$item)
          this.reload().catch(() => {});
      }, 80);
    },
    async reload() {
      if (!this.$item) return;
      try {
        let inf = null;
        try {
          inf = await this.$item.fetch('trainer_model_info');
        } catch {
          inf = await this.$item.fetch('info');
        }
        if (inf && typeof inf === 'object' && inf.DATA && !inf.engineSetup && !inf.weightFormat && (inf.DATA.engineSetup || inf.DATA.weightFormat || inf.DATA.speculation)) {
          inf = {
            ...inf.DATA,
            id: inf.id || inf.DATA.id,
            label: inf.label || inf.DATA.label,
            path: inf.path || inf.DATA.path
          };
        }
        this.info = inf;
        const savedVoice = String(inf?.voice || inf?.DATA?.voice || '').trim();
        const savedInst = String(inf?.instructions || inf?.DATA?.instructions || '').trim();
        if (savedVoice) {
          if (this.ttsKind === 'silero') this.testSileroVoice = savedVoice;else if (this.ttsKind === 'piper') this.testPiperVoice = savedVoice;else if (this.ttsKind === 'kokoro') this.testKokoroVoice = savedVoice;else if (this.ttsKind === 'custom_voice') this.testTtsVoice = savedVoice;
        }
        if (savedInst && this.ttsKind === 'voice_design') this.testTtsInstructions = savedInst;
        if (this.ttsKind === 'kokoro' && this.testTtsText === 'Привет! Локальный синтез речи платформы WORK работает.') {
          this.testTtsText = 'Hello! Local Kokoro-82M text-to-speech in WORK is working smoothly.';
        }
        if (inf?.weightsRepair) this.weightsRepair = inf.weightsRepair;
        this.modelEnabled = inf?.enabled !== false && inf?.DATA?.enabled !== false;
        if (inf?.pythonProvision?.active && inf.pythonProvision.stage) {
          this.provisionBanner = inf.pythonProvision.stage + ' (выполняется один раз автоматически)';
        }
      } catch (e) {
        this.error = String(e?.message || e);
      }
    },
    async refreshFromProvider() {
      if (!this.$item || this.isLocalModel || this.busyAction) return;
      this.busyAction = true;
      this.error = '';
      this.notice = '';
      try {
        const res = await this.$item.fetch('refresh_from_provider');
        if (res?.error) {
          this.error = String(res.error);
          return;
        }
        const keys = res?.updated && typeof res.updated === 'object' ? Object.keys(res.updated) : [];
        if (keys.length) {
          this.notice = `Параметры модели обновлены с провайдера: ${keys.join(', ')}.`;
          this._refreshTree();
          await this.reload().catch(() => {});
        } else {
          this.notice = res?.note || 'API провайдера не вернул дополнительных параметров для этой модели.';
        }
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.busyAction = false;
      }
    },
    async deleteIncompatible() {
      if (!this.$item || !this.isLocalModel) return;
      this.busyAction = true;
      this.error = '';
      this.notice = '';
      try {
        const res = await this.$item.fetch('trainer_delete_incompatible', {
          modelId: this.$item.id
        });
        this._refreshTree();
        await this.reload().catch(() => {});
        this.notice = res?.mode === 'deleted_model' ? 'Несовместимая модель и её файлы удалены с диска. Откройте /MODELS/Local для установки Windows-версии.' : 'Несовместимые файлы (.hgn/.hnpw) удалены с диска.';
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.busyAction = false;
      }
    },
    async saveDefaultModelVoice() {
      if (!this.$item || !this.isLocalModel) return;
      this.busyAction = true;
      this.error = '';
      this.notice = '';
      try {
        const voice = this.ttsKind === 'silero' ? this.testSileroVoice || 'xenia' : this.ttsKind === 'piper' ? this.testPiperVoice || 'dmitri' : this.ttsKind === 'kokoro' ? this.testKokoroVoice || 'af_heart' : this.ttsKind === 'custom_voice' ? this.testTtsVoice || 'Serena' : '';
        const instructions = this.ttsKind === 'voice_design' || this.ttsKind === 'custom_voice' && !this.isCustomVoice06B ? (this.testTtsInstructions || '').trim() : undefined;
        const res = await this.$item.fetch('trainer_set_model_voice', {}, {
          modelId: this.$item.id,
          voice,
          ...(instructions !== undefined ? {
            instructions
          } : {})
        });
        if (res?.ok) {
          this.notice = `Голос модели по умолчанию сохранён: ${res.voice || res.instructions || 'обновлён'}.`;
          await this.reload().catch(() => {});
        }
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.busyAction = false;
      }
    },
    _refreshTree() {
      for (const w of [window, window.parent, window.top]) {
        try {
          const wk = w?.WORK;
          if (!wk?.items) continue;
          for (const k of Object.keys(wk.items)) {
            if (k === '/MODELS' || k.startsWith('/MODELS/')) {
              const node = wk.items[k];
              if (node?.[w.R]?.cache) delete node[w.R].cache.items;
              node?.reset?.();
            }
          }
        } catch {/* ignore */}
      }
    },
    async toggleEnabled(checked) {
      this.error = '';
      this.notice = '';
      if (!this.$item) return;
      try {
        await this.$item.fetch('provider_toggle_model', {
          nodePath: this.$item.path,
          enabled: checked
        });
        await this.reload();
        this._refreshTree();
        this.notice = checked ? 'Модель включена.' : 'Модель отключена.';
      } catch (e) {
        this.error = String(e?.message || e);
      }
    },
    async deleteModel() {
      if (!this.$item || !this.isLocalModel) return;
      this.error = '';
      try {
        await this.$item.fetch('trainer_delete_model', {
          modelId: this.$item.id
        });
        this._refreshTree();
        this.notice = 'Модель и её веса удалены с диска.';
      } catch (e) {
        this.error = String(e?.message || e);
      }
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
      this.notice = '';
      this.testReply = '';
      this.testAudioUrl = '';
      this.testImageUrl = '';
      this.testVideoUrl = '';
      this.testVideoIsGif = false;
      this.testMetricsLine = '';
      this.provisionBanner = '';
      const pollTimer = setInterval(async () => {
        try {
          const st = await this.$item?.fetch?.('trainer_provision_status');
          if (st?.python?.active && st.python.stage) {
            this.provisionBanner = st.python.stage + ' (первичная подготовка среды, выполняется автоматически один раз)';
          } else if (st?.buboPrepare?.status === 'running' && st.buboPrepare.message) {
            this.provisionBanner = st.buboPrepare.message;
          }
          if (st?.weightsRepair) this.weightsRepair = st.weightsRepair;
        } catch {/* ignore */}
      }, 1200);
      try {
        const body = {
          modality: m
        };
        if (m === 'llm') {
          body.messages = [{
            role: 'user',
            content: this.testPrompt.trim()
          }];
          body.maxOutput = this.testPrefill4k ? 48 : 256;
          if (this.testPrefill4k) body.prefillBenchmark = true;
          if (this.hasEffortCap && this.testNoThinking) body.effort = 'off';
        } else if (m === 'tts') {
          body.text = this.testTtsText.trim();
          if (this.ttsKind === 'piper') {
            body.voice = this.testPiperVoice || 'dmitri';
          } else if (this.ttsKind === 'silero') {
            body.voice = this.testSileroVoice || 'xenia';
          } else if (this.ttsKind === 'kokoro') {
            body.voice = this.testKokoroVoice || 'af_heart';
          } else {
            if (!this.isCustomVoice06B && this.testTtsInstructions.trim()) body.instructions = this.testTtsInstructions.trim();
            if (this.ttsKind === 'custom_voice' && this.testTtsVoice.trim()) body.voice = this.testTtsVoice.trim();
          }
        } else if (m === 'stt' && this.testSttBase64) body.audioBase64 = this.testSttBase64;else if (m === 'image') body.prompt = this.testImagePrompt.trim();else if (m === 'video') {
          body.prompt = this.testVideoPrompt.trim();
          body.numFrames = Number(this.testVideoFrames) || 17;
        } else if (m === 'music') {
          body.prompt = this.testMusicPrompt.trim();
          body.durationSec = Number(this.testMusicDuration) || 6;
        } else if (m === 'embed') body.input = this.testEmbedInput.split(/\r?\n/).map(s => s.trim()).filter(Boolean);else if (m === 'rerank') {
          body.query = this.testRerankQuery.trim();
          body.documents = this.testRerankDocs.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        }
        const res = await this.$item.fetch('trainer_test_model', {}, body);
        if (!res?.ok) {
          this.error = res?.error || 'Ошибка проверки модели.';
          return;
        }
        this.weightsRepair = null;
        if (this.info?.weightsRepair) this.info = {
          ...this.info,
          weightsRepair: null
        };
        const parts = [];
        if (res.device) parts.push(`Вычислитель: ${res.device}`);
        if (res.engineStartMs > 500) parts.push(`Старт движка: ${(res.engineStartMs / 1000).toFixed(1)} с`);
        if (res.loadMs > 500) parts.push(`Загрузка модели: ${(res.loadMs / 1000).toFixed(1)} с`);
        if (res.durationMs) {
          const label = res.engineStartMs > 500 || res.loadMs > 500 ? m === 'tts' ? 'Синтез' : 'Генерация' : 'Время';
          parts.push(`${label}: ${(res.durationMs / 1000).toFixed(2)} с`);
        }
        if (res.ttftMs) parts.push(`TTFT: ${(res.ttftMs / 1000).toFixed(2)} с`);
        if (res.tokPerSec) parts.push(`Скорость: ${res.tokPerSec} tok/s`);
        if (res.promptTokPerSec) parts.push(`Prefill: ${res.promptTokPerSec} tok/s`);
        if (res.mtpAcceptPct != null) {
          parts.push(`MTP: ${res.mtpAcceptPct}%` + (res.mtpTokensPerStep ? ` (${res.mtpTokensPerStep} ток/шаг)` : ''));
        }
        if (res.usage?.completion_tokens) parts.push(`Токенов: ${res.usage.prompt_tokens || 0} → ${res.usage.completion_tokens}`);
        if (res.summary && m !== 'llm') parts.push(res.summary);
        this.testMetricsLine = parts.join(' · ');
        if ((m === 'tts' || m === 'music') && res.audioBase64) {
          this.testAudioUrl = 'data:audio/wav;base64,' + res.audioBase64;
        } else if (m === 'image' && res.base64) {
          this.testImageUrl = `data:${res.mime || 'image/png'};base64,${res.base64}`;
        } else if (m === 'video' && res.base64) {
          this.testVideoIsGif = String(res.mime || '').includes('gif');
          this.testVideoUrl = `data:${res.mime || 'video/mp4'};base64,${res.base64}`;
        } else if (m === 'embed') {
          this.testReply = `Получено векторов: ${res.count}, размерность: ${res.dimensions}`;
        } else if (m === 'rerank') {
          this.testReply = (res.results || []).map((r, i) => `${i + 1}. [${((r.relevance_score ?? 0) * 100).toFixed(1)}%] ${r.document || ''}`).join('\n');
        } else {
          this.testReply = String(res.text ?? '');
        }
        await this.reload().catch(() => {});
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        clearInterval(pollTimer);
        this.provisionBanner = '';
        this.testing = false;
      }
    }
  }
};
