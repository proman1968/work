export default {
    label: 'Дообучение',
    description: 'Сборка обучающих наборов из проектов и дообучение локальных моделей LoRA',
    icon: 'carbon:education',
    order: 10,
    tag: 'system-tab-ai-local-training',
    consultantHint: 'Поясни доступные модели ИИ, режим работы встроенного сервера ИИ, установку моделей в 1 клик и шаги дообучения.',
    component: {
        imports: 'oda//icon',
        template: /* html */`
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
                .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; }
                .card {
                    @apply --vertical;
                    gap: 10px;
                    padding: 14px 16px;
                    border-radius: 8px;
                    border: 1px solid var(--border-color, #cbd5e1);
                    background: var(--content-background, #ffffff);
                }
                .section-title {
                    font-weight: 700; font-size: 14px; padding-bottom: 6px;
                    border-bottom: 1px solid var(--border-color, #e2e8f0);
                }
                .field { @apply --vertical; gap: 4px; }
                .field label { font-size: 12px; font-weight: 600; opacity: 0.85; }
                .field input, .field select {
                    font: inherit; font-size: 13px; padding: 7px 10px; border-radius: 6px;
                    border: 1px solid var(--border-color, #cbd5e1);
                    background: var(--content-background, #ffffff); color: inherit; box-sizing: border-box;
                }
                .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
                .btn {
                    border: 1px solid var(--border-color, #cbd5e1); background: var(--content-background, #ffffff);
                    color: inherit; padding: 7px 13px; border-radius: 6px; font-size: 12px; font-weight: 600;
                    cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
                }
                .btn.primary { background: var(--accent-color, #2563eb); color: #ffffff; border-color: transparent; }
                .btn.danger { color: #dc2626; border-color: rgba(220,38,38,0.4); }
                .msg { padding: 10px 14px; border-radius: 8px; font-size: 13px; }
                .msg.ok { background: rgba(16,185,129,0.12); color: #047857; }
                .msg.err { background: rgba(239,68,68,0.12); color: #b91c1c; }
                .model-row { display: flex; flex-direction: column; gap: 6px; padding: 8px 0; border-bottom: 1px solid var(--border-color, #f1f5f9); }
                .model-main { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
                .model-name { font-weight: 600; font-size: 13px; }
                .model-desc { font-size: 12px; opacity: 0.75; }
                .progress-track { height: 6px; border-radius: 999px; background: rgba(148,163,184,0.25); overflow: hidden; }
                .progress-fill { height: 100%; background: var(--accent-color, #2563eb); transition: width 0.25s ease; }
            </style>

            <div class="msg ok" ~if="notice">{{notice}}</div>
            <div class="msg err" ~if="error">{{error}}</div>

            <div class="grid-2">
                <div class="card">
                    <div class="section-title">Шаг 1. Собрать обучающий набор из проекта</div>
                    <div class="field">
                        <label>Проект ($project)</label>
                        <input :value="datasetBasePath" placeholder="/PROJECTS/Мой проект" @input="datasetBasePath = $event.target.value">
                    </div>
                    <div class="field">
                        <label>Имя обучающего набора (.jsonl)</label>
                        <input :value="datasetName" @input="datasetName = $event.target.value">
                    </div>
                    <div class="vertical" style="gap:6px;margin-top:2px;">
                        <label class="toolbar" style="cursor:pointer;"><input type="checkbox" :checked="srcTasks" @change="srcTasks = $event.target.checked"> <span>Диалоги и решённые задачи ИИ (*.task)</span></label>
                        <label class="toolbar" style="cursor:pointer;"><input type="checkbox" :checked="srcAccounting" @change="srcAccounting = $event.target.checked"> <span>Учётные операции, проводки и ведомости (work.db)</span></label>
                        <label class="toolbar" style="cursor:pointer;"><input type="checkbox" :checked="srcClasses" @change="srcClasses = $event.target.checked"> <span>Структура классов и справочников (/MODULES)</span></label>
                    </div>
                    <div class="toolbar" style="margin-top:4px;">
                        <button type="button" class="btn primary" @tap="buildDataset()">Собрать обучающий набор</button>
                    </div>

                    <div class="section-title" ~if="datasets.length" style="margin-top:8px;">Готовые наборы ({{datasets.length}})</div>
                    <div class="model-row" ~for="datasets">
                        <div class="model-main">
                            <div>
                                <div class="model-name">{{$for.item.name}}</div>
                                <div class="model-desc">Примеров: {{$for.item.totalExamples}} · ~{{$for.item.estimatedTokens}} токенов</div>
                            </div>
                            <button type="button" class="btn" @tap="trainDatasetName = $for.item.name">Выбрать</button>
                        </div>
                    </div>
                </div>

                <div class="card">
                    <div class="section-title">Шаг 2. Дообучить модель (LoRA)</div>
                    <div class="field">
                        <label>Название новой обученной модели</label>
                        <input :value="trainAdapterName" @input="trainAdapterName = $event.target.value">
                    </div>
                    <div class="field">
                        <label>Базовая модель (рекомендована под вашу память: {{hardware?.recommendedBaseModel || 'Qwen/Qwen3-8B'}})</label>
                        <input :value="trainBaseModel" @input="trainBaseModel = $event.target.value">
                    </div>
                    <div class="field">
                        <label>Обучающий набор (.jsonl)</label>
                        <input :value="trainDatasetName" @input="trainDatasetName = $event.target.value">
                    </div>
                    <div class="field">
                        <label>Режим обучения</label>
                        <select @change="trainMode = $event.target.value">
                            <option value="sft" :selected="trainMode === 'sft'">Обучение на примерах проекта (SFT)</option>
                            <option value="grpo" :selected="trainMode === 'grpo'">Обучение с проверкой учётных проводок (GRPO)</option>
                        </select>
                    </div>
                    <div class="toolbar" style="margin-top:4px;">
                        <button type="button" class="btn primary" @tap="startTraining()">Запустить дообучение</button>
                        <button type="button" class="btn" @tap="reloadAll()">↻ Обновить</button>
                    </div>

                    <div class="section-title" ~if="jobs.length" style="margin-top:8px;">Задачи обучения ({{jobs.length}})</div>
                    <div class="model-row" ~for="jobs">
                        <div class="model-main">
                            <div>
                                <div class="model-name">{{$for.item.adapterName}} ({{$for.item.mode?.toUpperCase()}})</div>
                                <div class="model-desc">
                                    Шаг {{$for.item.step}} / {{$for.item.totalSteps}} · Loss: {{$for.item.loss}}
                                    <span ~if="$for.item.publishedPath"> · Готова: <code>{{$for.item.publishedPath}}</code></span>
                                </div>
                            </div>
                            <button type="button" class="btn danger" ~if="$for.item.status === 'running'" @tap="stopTraining($for.item.id)">Остановить</button>
                        </div>
                        <div class="progress-track">
                            <div class="progress-fill" ~style="{width: Math.round(($for.item.step / ($for.item.totalSteps || 1)) * 100) + '%'}"></div>
                        </div>
                    </div>

                    <div class="section-title" ~if="adapters.length" style="margin-top:8px;">Обученные адаптеры LoRA ({{adapters.length}})</div>
                    <div class="model-row" ~for="adapters">
                        <div class="model-main">
                            <div>
                                <div class="model-name">{{$for.item.name || $for.item.id}}</div>
                                <div class="model-desc">{{$for.item.baseModel || ''}} {{$for.item.sizeGb ? ('· ' + $for.item.sizeGb + ' ГБ') : ''}}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `,
        $item: {
            $def: null,
            set(n) {
                if (n) this.reloadAll();
            },
        },
        hardware: null,
        datasets: [],
        adapters: [],
        jobs: [],
        datasetName: 'work-project-sft',
        datasetBasePath: '',
        srcTasks: true,
        srcAccounting: true,
        srcClasses: true,
        trainAdapterName: 'work-project-lora',
        trainBaseModel: 'Qwen/Qwen3-8B',
        trainDatasetName: 'work-project-sft.jsonl',
        trainMode: 'sft',
        trainLoraR: 16,
        trainMaxSeq: 8192,
        notice: '',
        error: '',
        _pollTimer: null,
        detached() {
            if (this._pollTimer) {
                clearInterval(this._pollTimer);
                this._pollTimer = null;
            }
        },
        async _call(method, params = {}) {
            this.error = '';
            try {
                const target = this.$item || await WORK.get_item('/MODULES/Модели/Local');
                return await target.fetch(method, params);
            }
            catch (e) {
                this.error = String(e?.message || e);
                return null;
            }
        },
        async reloadAll() {
            const st = await this._call('trainer_status');
            if (!st) return;
            this.hardware = st.hardware || null;
            this.datasets = Array.isArray(st.datasets) ? st.datasets : [];
            this.adapters = Array.isArray(st.adapters) ? st.adapters : [];
            this.jobs = Array.isArray(st.jobs) ? st.jobs : [];
            if (this.hardware?.recommendedBaseModel && this.trainBaseModel === 'Qwen/Qwen3-8B')
                this.trainBaseModel = this.hardware.recommendedBaseModel;
            const hasRunning = this.jobs.some(j => j.status === 'running');
            if (hasRunning && !this._pollTimer)
                this._pollTimer = setInterval(() => this.reloadAll(), 3000);
            else if (!hasRunning && this._pollTimer) {
                clearInterval(this._pollTimer);
                this._pollTimer = null;
            }
        },
        async buildDataset() {
            const sources = [];
            if (this.srcTasks) sources.push('tasks');
            if (this.srcAccounting) sources.push('accounting');
            if (this.srcClasses) sources.push('classes');
            const ds = await this._call('trainer_dataset_build', {
                name: this.datasetName,
                basePath: this.datasetBasePath,
                sources: sources.join(','),
            });
            if (ds) {
                this.trainDatasetName = `${ds.name}.jsonl`;
                this.notice = `Обучающий набор «${ds.name}» собран (${ds.totalExamples} примеров).`;
                await this.reloadAll();
            }
        },
        async startTraining() {
            const job = await this._call('trainer_start', {
                adapterName: this.trainAdapterName,
                baseModel: this.trainBaseModel,
                datasetName: this.trainDatasetName,
                mode: this.trainMode,
                loraR: this.trainLoraR,
                maxSeqLength: this.trainMaxSeq,
                basePath: this.datasetBasePath,
            });
            if (job) {
                this.notice = `Запущено дообучение модели «${this.trainAdapterName}»…`;
                await this.reloadAll();
            }
        },
        async stopTraining(jobId) {
            await this._call('trainer_stop', { jobId });
            await this.reloadAll();
        },
    },
};
