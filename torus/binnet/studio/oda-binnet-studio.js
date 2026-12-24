// Студия BinNet v2 для открытия прямо внутри WORK (/torus/binnet/index.html):
//   1. Плейграунд .binnet (инференс в WebGPU без выныриваний на CPU, режим дополнения и чат-ассистента)
//   2. Монитор обучения metrics.jsonl (графики loss / val_int_loss / perplexity + лента эволюции ответов + памятка)
//   3. Тесты движка (встроенный <oda-binnet-tester>)

ODA({
    is: 'oda-binnet-studio',
    template: /* html */`
    <style>
        :host {
            display: flex;
            flex-direction: column;
            height: 100vh;
            box-sizing: border-box;
            background: var(--bn-bg, #f6f7fb);
            color: var(--bn-fg, #1b1f29);
            font-size: 14px;
        }
        @media (prefers-color-scheme: dark) {
            :host {
                --bn-bg: #11141b;
                --bn-card: #1a1f2b;
                --bn-border: #2b3345;
                --bn-fg: #e7ebf4;
                --bn-muted: #93a0b8;
                --bn-accent: #7c6cf6;
                --bn-accent-soft: rgba(124, 108, 246, 0.16);
                --bn-ok: #2ecc71;
                --bn-warn: #f39c12;
                --bn-input: #141822;
            }
        }
        @media (prefers-color-scheme: light) {
            :host {
                --bn-bg: #f6f7fb;
                --bn-card: #ffffff;
                --bn-border: #dde2ee;
                --bn-fg: #1b1f29;
                --bn-muted: #5c667a;
                --bn-accent: #5b3fd6;
                --bn-accent-soft: rgba(91, 63, 214, 0.10);
                --bn-ok: #1b8a4b;
                --bn-warn: #c77700;
                --bn-input: #ffffff;
            }
        }
        header {
            display: flex;
            align-items: center;
            gap: 16px;
            padding: 10px 18px;
            background: var(--bn-card);
            border-bottom: 1px solid var(--bn-border);
            flex-shrink: 0;
        }
        .brand {
            font-weight: 700;
            font-size: 15px;
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .badge {
            font-size: 11px;
            font-weight: 600;
            padding: 2px 7px;
            border-radius: 99px;
            background: var(--bn-accent-soft);
            color: var(--bn-accent);
        }
        .tabs {
            display: flex;
            gap: 6px;
            margin-left: 8px;
        }
        .tab {
            border: 1px solid transparent;
            background: transparent;
            color: var(--bn-muted);
            padding: 6px 12px;
            border-radius: 8px;
            cursor: pointer;
            font-size: 13px;
            font-weight: 500;
        }
        .tab:hover { color: var(--bn-fg); background: var(--bn-accent-soft); }
        .tab.active {
            color: var(--bn-accent);
            background: var(--bn-accent-soft);
            border-color: var(--bn-accent);
            font-weight: 600;
        }
        .gpu-pill {
            margin-left: auto;
            font-size: 12px;
            color: var(--bn-muted);
        }
        main {
            flex: 1;
            overflow: auto;
            padding: 16px 20px;
        }
        .grid-play {
            display: grid;
            grid-template-columns: 310px 1fr;
            gap: 16px;
            max-width: 1360px;
            margin: 0 auto;
            height: calc(100vh - 96px);
        }
        @media (max-width: 900px) {
            .grid-play { grid-template-columns: 1fr; height: auto; }
        }
        .card {
            background: var(--bn-card);
            border: 1px solid var(--bn-border);
            border-radius: 12px;
            padding: 14px 16px;
            box-sizing: border-box;
        }
        .card h3 {
            margin: 0 0 10px 0;
            font-size: 13px;
            text-transform: uppercase;
            letter-spacing: 0.04em;
            color: var(--bn-muted);
        }
        .btn {
            background: var(--bn-accent);
            color: #fff;
            border: none;
            border-radius: 8px;
            padding: 7px 13px;
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
        }
        .btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .btn.sec {
            background: transparent;
            color: var(--bn-fg);
            border: 1px solid var(--bn-border);
            font-weight: 500;
        }
        .btn.sec:hover:not(:disabled) { border-color: var(--bn-accent); color: var(--bn-accent); }
        .btn.danger { background: #c0392b; }
        .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
        .col { display: flex; flex-direction: column; gap: 10px; }
        .field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--bn-muted); }
        .field input[type="text"], .field select, textarea {
            background: var(--bn-input);
            color: var(--bn-fg);
            border: 1px solid var(--bn-border);
            border-radius: 8px;
            padding: 7px 10px;
            font-family: inherit;
            font-size: 13px;
        }
        .meta-kv {
            display: grid;
            grid-template-columns: auto 1fr;
            gap: 4px 10px;
            font-size: 12px;
            padding: 8px 10px;
            background: var(--bn-bg);
            border-radius: 8px;
        }
        .meta-kv .k { color: var(--bn-muted); }
        .meta-kv .v { font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
        .chat-wrap {
            display: flex;
            flex-direction: column;
            height: 100%;
            min-height: 460px;
        }
        .chat-log {
            flex: 1;
            overflow: auto;
            display: flex;
            flex-direction: column;
            gap: 10px;
            padding: 6px 2px;
        }
        .msg {
            padding: 10px 13px;
            border-radius: 10px;
            white-space: pre-wrap;
            line-height: 1.5;
            max-width: 92%;
        }
        .msg.user {
            align-self: flex-end;
            background: var(--bn-accent-soft);
            border: 1px solid var(--bn-accent);
        }
        .msg.assistant {
            align-self: flex-start;
            background: var(--bn-bg);
            border: 1px solid var(--bn-border);
        }
        .msg .role-tag {
            font-size: 11px;
            color: var(--bn-muted);
            margin-bottom: 4px;
            font-weight: 600;
        }
        .chat-input {
            display: flex;
            gap: 8px;
            padding-top: 10px;
            border-top: 1px solid var(--bn-border);
            margin-top: 10px;
        }
        .chat-input textarea {
            flex: 1;
            min-height: 56px;
            max-height: 150px;
            resize: vertical;
        }
        .status-line {
            font-size: 12px;
            color: var(--bn-muted);
            margin-top: 6px;
            display: flex;
            justify-content: space-between;
            gap: 12px;
        }
        .mon-wrap {
            max-width: 1360px;
            margin: 0 auto;
            display: flex;
            flex-direction: column;
            gap: 14px;
        }
        .kpi-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
            gap: 10px;
        }
        .kpi {
            background: var(--bn-card);
            border: 1px solid var(--bn-border);
            border-radius: 10px;
            padding: 10px 14px;
        }
        .kpi .label { font-size: 11px; color: var(--bn-muted); text-transform: uppercase; }
        .kpi .val { font-size: 20px; font-weight: 700; margin-top: 3px; font-variant-numeric: tabular-nums; }
        .kpi .sub { font-size: 11px; color: var(--bn-muted); margin-top: 2px; }
        .charts-grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 14px;
        }
        @media (max-width: 960px) { .charts-grid { grid-template-columns: 1fr; } }
        .svg-box svg { width: 100%; height: 240px; display: block; }
        .legend { display: flex; gap: 14px; font-size: 12px; margin-bottom: 6px; flex-wrap: wrap; }
        .legend span { display: inline-flex; align-items: center; gap: 5px; }
        .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
        .sample-card {
            border-top: 1px solid var(--bn-border);
            padding: 8px 0;
            font-size: 13px;
        }
        .sample-card:first-child { border-top: none; }
        .sample-step { font-size: 11px; font-weight: 700; color: var(--bn-accent); margin-bottom: 4px; }
        .sample-item { margin: 4px 0; line-height: 1.45; }
        .sample-prompt { color: var(--bn-muted); }
        .guide-list { margin: 0; padding-left: 18px; line-height: 1.6; font-size: 13px; color: var(--bn-muted); }
        .guide-list b { color: var(--bn-fg); }
        .drop-hint {
            border: 1px dashed var(--bn-border);
            border-radius: 10px;
            padding: 12px;
            text-align: center;
            color: var(--bn-muted);
            font-size: 12px;
        }
    </style>

    <header>
        <div class="brand">
            <span>BinNet v2</span>
            <span class="badge">1-bit WebGPU</span>
        </div>
        <div class="tabs">
            <button class="tab" ~class="{active: tab === 'play'}" @tap="tab = 'play'">Плейграунд .binnet</button>
            <button class="tab" ~class="{active: tab === 'monitor'}" @tap="tab = 'monitor'">Монитор обучения</button>
            <button class="tab" ~class="{active: tab === 'tests'}" @tap="tab = 'tests'">Тесты движка</button>
        </div>
        <div class="gpu-pill">{{ gpuStatus }}</div>
    </header>

    <main>
        <!-- Вкладка 1: Плейграунд .binnet -->
        <div ~if="tab === 'play'" class="grid-play">
            <div class="card col" style="overflow:auto;">
                <h3>Модель (.binnet)</h3>
                <div class="row">
                    <label class="btn" style="cursor:pointer;">
                        Загрузить .binnet
                        <input type="file" accept=".binnet" style="display:none;" @change="onPickBinnet">
                    </label>
                    <button class="btn sec" @tap="loadDemoModel" :disabled="busy">Демо (in-memory)</button>
                </div>

                <div class="field">
                    <span>Или открыть по пути в WORK:</span>
                    <div class="row">
                        <input type="text" ::value="modelUrl" style="flex:1;" placeholder="./models/poc-29m.binnet">
                        <button class="btn sec" @tap="loadModelFromUrl" :disabled="busy">Открыть</button>
                    </div>
                </div>

                <div class="meta-kv" ~if="modelInfo">
                    <span class="k">Файл</span><span class="v">{{ modelInfo.name }}</span>
                    <span class="k">Размер</span><span class="v">{{ modelInfo.sizeLabel }}</span>
                    <span class="k">Параметры</span><span class="v">{{ modelInfo.paramsLabel }}</span>
                    <span class="k">Архитектура</span><span class="v">{{ modelInfo.archLabel }}</span>
                    <span class="k">Словарь</span><span class="v">{{ modelInfo.vocabLabel }}</span>
                </div>
                <div class="drop-hint" ~if="!modelInfo">
                    Загрузите <b>best.binnet</b> после обучения на A100 или нажмите «Демо», чтобы проверить WebGPU-конвейер.
                </div>

                <h3 style="margin-top:6px;">Параметры генерации</h3>
                <div class="field">
                    <span>Режим диалога</span>
                    <select ::value="chatMode">
                        <option value="complete">Продолжение текста (Pretrain / PoC)</option>
                        <option value="chat">Чат-ассистент (SFT: im_start / im_end)</option>
                    </select>
                </div>
                <div class="field">
                    <span>Температура: <b>{{ temperature }}</b> (0 = детерминированно)</span>
                    <input type="range" min="0" max="1.5" step="0.05" ::value="temperature">
                </div>
                <div class="field">
                    <span>Штраф повторов (RepPenalty): <b>{{ repPenalty }}</b></span>
                    <input type="range" min="0" max="5" step="0.2" ::value="repPenalty">
                </div>
                <div class="field">
                    <span>Макс. токенов ответа: <b>{{ maxTokens }}</b></span>
                    <input type="range" min="16" max="512" step="16" ::value="maxTokens">
                </div>
                <div class="field">
                    <span>Чанк ComputePass (токенов без CPU): <b>{{ chunkSize }}</b></span>
                    <input type="range" min="4" max="64" step="4" ::value="chunkSize">
                </div>
                <div class="row">
                    <button class="btn sec" @tap="clearChat" :disabled="busy">Очистить и сбросить память</button>
                </div>
            </div>

            <div class="card chat-wrap">
                <h3>Генерация в WebGPU</h3>
                <div class="chat-log" ref="chatLog">
                    <div class="drop-hint" ~if="messages.length === 0">
                        Введите начало фразы (в режиме «Продолжение») или вопрос (в режиме «Чат-ассистент»).
                    </div>
                    <div ~for="messages" class="msg" ~class="$for.item.role">
                        <div class="role-tag">{{ $for.item.role === 'user' ? 'Запрос' : 'BinNet v2' }}</div>
                        <div>{{ $for.item.text }}</div>
                    </div>
                </div>
                <div class="chat-input">
                    <textarea ::value="promptText" placeholder="Например: Квантовая механика описывает..." @keydown="onPromptKey"></textarea>
                    <div class="col" style="justify-content:flex-end;">
                        <button class="btn" ~if="!generating" @tap="runGenerate" :disabled="!modelInfo || busy">Отправить</button>
                        <button class="btn danger" ~if="generating" @tap="stopGenerate">Стоп</button>
                    </div>
                </div>
                <div class="status-line">
                    <span>{{ playStatus }}</span>
                    <span>{{ speedLabel }}</span>
                </div>
            </div>
        </div>

        <!-- Вкладка 2: Монитор обучения (metrics.jsonl) -->
        <div ~if="tab === 'monitor'" class="mon-wrap">
            <div class="card row" style="justify-content:space-between;">
                <div class="row">
                    <label class="btn" style="cursor:pointer;">
                        Загрузить metrics.jsonl
                        <input type="file" accept=".jsonl,.json,.txt" style="display:none;" @change="onPickMetrics">
                    </label>
                    <button class="btn sec" @tap="loadExampleMetrics">Показать пример кривых</button>
                </div>
                <span style="font-size:12px; color:var(--bn-muted);">{{ metricsSource || 'Файл не выбран' }}</span>
            </div>

            <div class="kpi-grid" ~if="kpis">
                <div class="kpi"><div class="label">Шаг</div><div class="val">{{ kpis.step }}</div><div class="sub">LR: {{ kpis.lr }}</div></div>
                <div class="kpi"><div class="label">Train Loss</div><div class="val">{{ kpis.trainLoss }}</div><div class="sub">{{ kpis.kdSub }}</div></div>
                <div class="kpi"><div class="label">Best Val Loss (INT)</div><div class="val" style="color:var(--bn-ok);">{{ kpis.bestVal }}</div><div class="sub">STE val: {{ kpis.lastVal }}</div></div>
                <div class="kpi"><div class="label">Perplexity (INT)</div><div class="val">{{ kpis.ppl }}</div><div class="sub">Чем ниже — тем связнее</div></div>
                <div class="kpi"><div class="label">Точность (Val Acc)</div><div class="val">{{ kpis.acc }}</div><div class="sub">Скорость: {{ kpis.tps }}</div></div>
            </div>

            <div class="charts-grid" ~if="kpis">
                <div class="card svg-box">
                    <h3>Loss (ошибка предсказания)</h3>
                    <div class="legend">
                        <span><i class="dot" style="background:#4b8bff;"></i>train_loss</span>
                        <span><i class="dot" style="background:#f39c12;"></i>val_loss (STE)</span>
                        <span><i class="dot" style="background:#2ecc71;"></i>val_int_loss (WebGPU)</span>
                    </div>
                    <div ~html="lossSvg"></div>
                </div>
                <div class="card svg-box">
                    <h3>Perplexity и точность валидации</h3>
                    <div class="legend">
                        <span><i class="dot" style="background:#9b59b6;"></i>int_perplexity (лог. шкала)</span>
                        <span><i class="dot" style="background:#1abc9c;"></i>val_int_acc (%)</span>
                    </div>
                    <div ~html="pplSvg"></div>
                </div>
            </div>

            <div class="card" ~if="evalSamples.length > 0">
                <h3>Эволюция ответов модели (целочисленный int_forward = WebGPU)</h3>
                <div ~for="evalSamples" class="sample-card">
                    <div class="sample-step">Шаг {{ $for.item.step }} — INT loss: {{ $for.item.valInt }} | PPL: {{ $for.item.ppl }}</div>
                    <div ~for="$for.item.samples" class="sample-item">
                        <span class="sample-prompt">«{{ $for.item.prompt }}»</span> → <span>{{ $for.item.output }}</span>
                    </div>
                </div>
            </div>

            <div class="card">
                <h3>Как читать графики обучения (короткая шпаргалка)</h3>
                <ul class="guide-list">
                    <li><b>train_loss и val_loss падают вместе</b> — модель реально осваивает русский язык и обобщает, а не зубрила.</li>
                    <li><b>val_int_loss (зелёный) близко к val_loss (оранжевый)</b> — 1-битная квантизация стабильна, в браузере качество совпадёт с обучением на A100.</li>
                    <li><b>Perplexity (PPL)</b> — среднее число равновероятных слов-кандидатов: на старте ~16 000, при <b>PPL &lt; 60</b> появляются связные обороты, при <b>PPL &lt; 25</b> — уверенная грамотная речь.</li>
                    <li><b>train_loss падает, а val_loss пошёл вверх</b> — началось переобучение; берите автоматически сохранённый <b>best.binnet</b>.</li>
                </ul>
            </div>
        </div>

        <!-- Вкладка 3: Тесты движка -->
        <div ~if="tab === 'tests'">
            <oda-binnet-tester></oda-binnet-tester>
        </div>
    </main>
    `,
    props: {
        tab: 'play',
        gpuStatus: 'Проверка WebGPU...',
        modelUrl: './models/poc-29m.binnet',
        modelInfo: null,
        chatMode: 'complete',
        temperature: 0.7,
        repPenalty: 2.2,
        maxTokens: 96,
        chunkSize: 16,
        promptText: 'Квантовая механика описывает',
        messages: [],
        busy: false,
        generating: false,
        playStatus: 'Готово к загрузке модели',
        speedLabel: '',
        metricsSource: '',
        kpis: null,
        lossSvg: '',
        pplSvg: '',
        evalSamples: [],
    },
    attached() {
        this._checkGpu();
    },
    detached() {
        this._destroyModel();
    },
    async _checkGpu() {
        if (!navigator.gpu) {
            this.gpuStatus = 'WebGPU недоступен в этом браузере';
            return;
        }
        try {
            const adapter = await navigator.gpu.requestAdapter();
            if (!adapter) {
                this.gpuStatus = 'WebGPU-адаптер не найден';
                return;
            }
            const info = adapter.info || (await adapter.requestAdapterInfo?.()) || {};
            this.gpuStatus = `WebGPU: ${info.description || info.device || info.architecture || 'активен'}`;
        } catch (e) {
            this.gpuStatus = `WebGPU: ${e.message}`;
        }
    },
    _destroyModel() {
        try { this._abort?.abort(); } catch {}
        try { this._gpu?.destroy?.(); } catch {}
        this._gpu = null;
        this._llm = null;
    },
    async _mountBinnetBuffer(buffer, name) {
        this.busy = true;
        this.playStatus = `Загрузка ${name} в WebGPU...`;
        try {
            this._destroyModel();
            const [{ BrowserGpu }, { LLM }] = await Promise.all([
                import('../test-ui/browser-gpu.js'),
                import('../src/core/llm.js'),
            ]);
            const gpu = await BrowserGpu.create();
            const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
            const llm = await LLM.fromBinnet(u8, { gpu, folder: 'studio-mem' });
            this._gpu = gpu;
            this._llm = llm;

            const mb = (u8.byteLength / (1024 * 1024)).toFixed(2);
            const mParams = (llm.paramCount / 1e6).toFixed(2);
            this.modelInfo = {
                name,
                sizeLabel: `${mb} МБ`,
                paramsLabel: `${mParams}M бит`,
                archLabel: `${llm.layersCount}L × ${llm.dim}d (${llm.embSize}×32)`,
                vocabLabel: `${llm.vocabSize.toLocaleString('ru-RU')} (${llm.tokenizer.format})`,
            };
            this.messages = [];
            this.playStatus = `Модель ${name} готова к генерации`;
        } catch (e) {
            this.playStatus = `Ошибка загрузки: ${e.message}`;
            console.error(e);
        } finally {
            this.busy = false;
        }
    },
    async onPickBinnet(e) {
        const file = e.target?.files?.[0];
        if (!file) return;
        const buf = await file.arrayBuffer();
        await this._mountBinnetBuffer(buf, file.name);
        e.target.value = '';
    },
    async loadModelFromUrl() {
        const url = String(this.modelUrl || '').trim();
        if (!url) return;
        this.busy = true;
        this.playStatus = `Скачивание ${url}...`;
        try {
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`HTTP ${resp.status} (${url})`);
            const buf = await resp.arrayBuffer();
            const name = url.split('/').pop() || url;
            await this._mountBinnetBuffer(buf, name);
        } catch (e) {
            this.playStatus = `Не удалось открыть ${url}: ${e.message}`;
            this.busy = false;
        }
    },
    async loadDemoModel() {
        this.busy = true;
        this.playStatus = 'Сборка демо-модели (4L × 256d) в памяти WebGPU...';
        try {
            this._destroyModel();
            const [{ BrowserGpu }, { LLM }] = await Promise.all([
                import('../test-ui/browser-gpu.js'),
                import('../src/core/llm.js'),
            ]);
            const gpu = await BrowserGpu.create();
            const llm = new LLM({ gpu, folder: 'studio-demo', vocabSize: 1024, embSize: 8, layersCount: 4, ffnMult: 3 });
            await llm.load();
            const binBytes = await llm.exportBinnet();
            await this._mountBinnetBuffer(binBytes, 'demo-4L-256d (необученная)');
        } catch (e) {
            this.playStatus = `Ошибка демо: ${e.message}`;
            this.busy = false;
        }
    },
    clearChat() {
        this.messages = [];
        this._llm?.resetState();
        this.speedLabel = '';
        this.playStatus = 'Память модели сброшена';
    },
    onPromptKey(e) {
        if (e.key === 'Enter' && (e.ctrlKey || !e.shiftKey)) {
            e.preventDefault();
            if (!this.generating && this.modelInfo) this.runGenerate();
        }
    },
    stopGenerate() {
        this._abort?.abort();
    },
    async runGenerate() {
        if (!this._llm || this.generating) return;
        const raw = String(this.promptText || '').trim();
        if (!raw) return;

        const isChat = this.chatMode === 'chat';
        const fullPrompt = isChat
            ? `<|im_start|>user\n${raw}<|im_end|>\n<|im_start|>assistant\n`
            : raw;

        this.messages = [...this.messages, { role: 'user', text: raw }, { role: 'assistant', text: '…' }];
        const ansIdx = this.messages.length - 1;
        this.generating = true;
        this._abort = new AbortController();
        this.playStatus = 'Prefill + сквозной Decode в WebGPU...';

        const t0 = performance.now();
        let lastToks = 0;
        try {
            const out = await this._llm.generate(fullPrompt, Number(this.maxTokens), {
                temperature: Number(this.temperature),
                repPenalty: Number(this.repPenalty),
                chunkSize: Number(this.chunkSize),
                signal: this._abort.signal,
                onChunk: (txt, nToks) => {
                    lastToks = nToks;
                    const dt = Math.max(0.001, (performance.now() - t0) / 1000);
                    this.speedLabel = `${nToks} ток | ${(nToks / dt).toFixed(1)} ток/с`;
                    const copy = this.messages.slice();
                    copy[ansIdx] = { role: 'assistant', text: txt || '…' };
                    this.messages = copy;
                },
            });
            const dt = Math.max(0.001, (performance.now() - t0) / 1000);
            const copy = this.messages.slice();
            copy[ansIdx] = { role: 'assistant', text: out || '(пустой ответ / сразу EOS)' };
            this.messages = copy;
            this.speedLabel = `${lastToks} ток за ${dt.toFixed(2)} с (${(lastToks / dt).toFixed(1)} ток/с)`;
            this.playStatus = 'Готово';
        } catch (e) {
            this.playStatus = `Ошибка генерации: ${e.message}`;
            console.error(e);
        } finally {
            this.generating = false;
        }
    },

    // --- Монитор обучения (metrics.jsonl) ---
    async onPickMetrics(e) {
        const file = e.target?.files?.[0];
        if (!file) return;
        const text = await file.text();
        this.metricsSource = file.name;
        this._parseMetrics(text);
        e.target.value = '';
    },
    loadExampleMetrics() {
        const rows = [];
        for (let s = 50; s <= 5000; s += 50) {
            const p = s / 5000;
            const tr = 9.5 * Math.exp(-3.2 * p) + 2.9 + 0.08 * Math.sin(s * 0.03);
            const isEval = s % 500 === 0;
            const row = { step: s, train_loss: +tr.toFixed(4), ce_loss: +tr.toFixed(4), kl_loss: 0, lr: 3e-3 * (0.1 + 0.9 * 0.5 * (1 + Math.cos(Math.PI * p))), tok_per_sec: 145000 };
            if (isEval) {
                const vl = tr + 0.14;
                const vil = vl + 0.05;
                row.val_loss = +vl.toFixed(4);
                row.val_int_loss = +vil.toFixed(4);
                row.perplexity = +Math.exp(vl).toFixed(2);
                row.int_perplexity = +Math.exp(vil).toFixed(2);
                row.val_acc = +(0.12 + 0.34 * Math.pow(p, 0.7)).toFixed(4);
                row.val_int_acc = +(row.val_acc - 0.01).toFixed(4);
                row.samples = [
                    { prompt: 'Квантовая механика описывает', output: s < 1500 ? 'и в на система частицы для...' : (s < 3500 ? 'движение мелких частиц и волновые свойства материи.' : 'движение микрочастиц на атомном и субатомном уровнях, где действуют законы суперпозиции.') },
                ];
            }
            rows.push(JSON.stringify(row));
        }
        this.metricsSource = 'Демо-пример кривых обучения (poc-29m, 5000 шагов)';
        this._parseMetrics(rows.join('\n'));
    },
    _parseMetrics(text) {
        const rows = [];
        for (const line of text.split(/\r?\n/)) {
            const t = line.trim();
            if (!t) continue;
            try { rows.push(JSON.parse(t)); } catch {}
        }
        if (rows.length === 0) return;

        const trainPts = rows.filter(r => typeof r.train_loss === 'number').map(r => [r.step, r.train_loss]);
        const valPts = rows.filter(r => typeof r.val_loss === 'number').map(r => [r.step, r.val_loss]);
        const valIntPts = rows.filter(r => typeof r.val_int_loss === 'number').map(r => [r.step, r.val_int_loss]);
        const pplPts = rows.filter(r => typeof r.int_perplexity === 'number').map(r => [r.step, Math.log10(Math.max(1, r.int_perplexity))]);
        const accPts = rows.filter(r => typeof r.val_int_acc === 'number').map(r => [r.step, r.val_int_acc * 100]);

        const last = rows[rows.length - 1];
        const evalRows = rows.filter(r => typeof r.val_int_loss === 'number');
        const lastEval = evalRows[evalRows.length - 1];
        const bestEval = evalRows.reduce((best, r) => (!best || r.val_int_loss < best.val_int_loss) ? r : best, null);
        const lastSpeed = [...rows].reverse().find(r => typeof r.tok_per_sec === 'number');

        this.kpis = {
            step: last.step?.toLocaleString('ru-RU') ?? '—',
            lr: last.lr ? last.lr.toExponential(2) : '—',
            trainLoss: typeof last.train_loss === 'number' ? last.train_loss.toFixed(3) : '—',
            kdSub: last.kl_loss > 0 ? `CE ${last.ce_loss?.toFixed(2)} | KL ${last.kl_loss?.toFixed(2)}` : 'Чистый Cross-Entropy',
            bestVal: bestEval ? bestEval.val_int_loss.toFixed(3) : '—',
            lastVal: lastEval ? lastEval.val_loss.toFixed(3) : '—',
            ppl: lastEval ? lastEval.int_perplexity.toFixed(1) : '—',
            acc: lastEval ? `${(lastEval.val_int_acc * 100).toFixed(1)}%` : '—',
            tps: lastSpeed ? `${(lastSpeed.tok_per_sec / 1000).toFixed(1)}k tok/s` : '—',
        };

        this.lossSvg = this._buildSvg([
            { pts: trainPts, color: '#4b8bff', width: 1.8 },
            { pts: valPts, color: '#f39c12', width: 2.2 },
            { pts: valIntPts, color: '#2ecc71', width: 2.4 },
        ], v => v.toFixed(1));

        this.pplSvg = this._buildSvg([
            { pts: pplPts, color: '#9b59b6', width: 2.2 },
            { pts: accPts.map(([x, y]) => [x, y / 25]), color: '#1abc9c', width: 2.0 },
        ], v => `10^${v.toFixed(1)}`);

        this.evalSamples = evalRows
            .filter(r => Array.isArray(r.samples) && r.samples.length > 0)
            .slice(-8)
            .reverse()
            .map(r => ({
                step: r.step,
                valInt: r.val_int_loss.toFixed(3),
                ppl: r.int_perplexity.toFixed(1),
                samples: r.samples,
            }));
    },
    _buildSvg(series, fmtY) {
        const W = 560, H = 220, padL = 46, padR = 14, padT = 12, padB = 26;
        const all = series.flatMap(s => s.pts);
        if (all.length === 0) return '<div style="color:var(--bn-muted);font-size:12px;">Нет точек</div>';
        const minX = Math.min(...all.map(p => p[0]));
        const maxX = Math.max(...all.map(p => p[0]), minX + 1);
        const minY = Math.min(...all.map(p => p[1]));
        const maxY = Math.max(...all.map(p => p[1]), minY + 0.1);
        const sx = x => padL + ((x - minX) / (maxX - minX)) * (W - padL - padR);
        const sy = y => padT + (1 - (y - minY) / (maxY - minY)) * (H - padT - padB);

        let grid = '';
        for (let i = 0; i <= 4; i++) {
            const yv = minY + (maxY - minY) * (i / 4);
            const yp = sy(yv).toFixed(1);
            grid += `<line x1="${padL}" y1="${yp}" x2="${W - padR}" y2="${yp}" stroke="currentColor" stroke-opacity="0.12" />`;
            grid += `<text x="${padL - 6}" y="${+yp + 4}" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.6">${fmtY(yv)}</text>`;
        }
        grid += `<text x="${padL}" y="${H - 6}" font-size="10" fill="currentColor" fill-opacity="0.6">step ${minX}</text>`;
        grid += `<text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.6">step ${maxX}</text>`;

        let paths = '';
        for (const s of series) {
            if (s.pts.length < 2) continue;
            const d = s.pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`).join(' ');
            paths += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linejoin="round" />`;
        }
        return `<svg viewBox="0 0 ${W} ${H}">${grid}${paths}</svg>`;
    },
});
