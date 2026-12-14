export default {
  label: 'Движок и настройка',
  description: 'Параметры локального инференс-рантайма (Python venv, GPU, порты и кэш)',
  icon: 'icons:settings',
  order: 8,
  allowSave: true,
  component: {
    imports: 'oda//icon, oda//button',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                padding: 16px 20px;
                gap: 14px;
                overflow-y: auto;
                box-sizing: border-box;
                background: var(--body-background, #f6f8fb);
                color: var(--content-color);
                font-size: 13px;
            }
            .card {
                background: var(--content-background);
                border: 1px solid var(--subtle-border, var(--border-color));
                border-radius: 10px;
                padding: 14px 16px;
                display: flex;
                flex-direction: column;
                gap: 10px;
            }
            .card-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
                font-weight: 700;
                font-size: 14px;
            }
            .row {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 8px;
            }
            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
                gap: 10px 14px;
            }
            .field {
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .field label {
                font-size: 12px;
                font-weight: 600;
                opacity: 0.85;
            }
            .field input[type="text"],
            .field input[type="number"],
            .field select {
                padding: 7px 10px;
                border-radius: 7px;
                border: 1px solid var(--border-color, #cbd5e1);
                background: var(--content-background);
                color: var(--content-color);
                font: inherit;
                box-sizing: border-box;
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
            .badge.on {
                background: light-dark(#dcfce7, #14532d);
                color: light-dark(#15803d, #86efac);
            }
            .badge.off {
                background: light-dark(#f1f5f9, #1e293b);
                color: light-dark(#475569, #cbd5e1);
            }
            .dot {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: currentColor;
            }
            .kv {
                display: grid;
                grid-template-columns: minmax(150px, 210px) 1fr;
                gap: 5px 12px;
                font-size: 12.5px;
                align-items: baseline;
            }
            .kv-k {
                opacity: 0.72;
            }
            .kv-v {
                font-family: ui-monospace, monospace;
                word-break: break-all;
            }
            .btn {
                padding: 6px 12px;
                border-radius: 7px;
                border: 1px solid var(--border-color, #cbd5e1);
                background: var(--content-background);
                color: var(--content-color);
                font: inherit;
                font-size: 12.5px;
                font-weight: 600;
                cursor: pointer;
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }
            .btn:hover:not(:disabled) {
                border-color: var(--accent-color);
                color: var(--accent-color);
            }
            .btn.primary {
                background: var(--accent-color, #2563eb);
                border-color: var(--accent-color, #2563eb);
                color: #fff;
            }
            .btn.danger {
                border-color: #ef4444;
                color: #dc2626;
            }
            .btn:disabled {
                opacity: 0.55;
                cursor: default;
            }
            .msg {
                padding: 8px 12px;
                border-radius: 8px;
                font-size: 12.5px;
            }
            .msg.ok {
                background: light-dark(#dcfce7, #14532d);
                color: light-dark(#15803d, #86efac);
            }
            .msg.err {
                background: light-dark(#fee2e2, #7f1d1d);
                color: light-dark(#b91c1c, #fecaca);
            }
            .muted {
                opacity: 0.75;
                font-size: 12px;
            }
        </style>

        <div class="msg ok" ~if="notice">{{notice}}</div>
        <div class="msg err" ~if="error">{{error}}</div>

        <!-- 1. Состояние движка и управление процессом -->
        <div class="card">
            <div class="card-head">
                <div class="row">
                    <oda-icon icon="carbon:chip" icon-size="18"></oda-icon>
                    <span>Локальный движок (Halowin Bubo / Gufo / ROCm)</span>
                    <span class="badge" ~class="status?.online ? 'on' : 'off'">
                        <span class="dot"></span>
                        <span>{{status?.online ? ('Запущен · ' + (status?.modeLabel || status?.mode || 'online')) : 'Остановлен'}}</span>
                    </span>
                </div>
                <div class="row">
                    <button type="button" class="btn primary" :disabled="busy" @tap="startEngine()">{{status?.online ? 'Проверить / Запустить' : 'Запустить движок'}}</button>
                    <button type="button" class="btn" :disabled="busy" @tap="restartEngine()">Перезапустить</button>
                    <button type="button" class="btn danger" :disabled="busy || !status?.online" @tap="stopEngine()">Остановить</button>
                    <button type="button" class="btn" :disabled="busy" @tap="reload(true)">Обновить</button>
                </div>
            </div>

            <div class="kv" ~if="status">
                <span class="kv-k">Оборудование</span>
                <span class="kv-v">{{hardwareLine}}</span>
                <span class="kv-k">Статус NPU (Ryzen AI)</span>
                <span class="kv-v">{{engine?.npuStatusText || '—'}}</span>
                <span class="kv-k">Исполняемый файл</span>
                <span class="kv-v">{{winEnv?.buboExePath || winEnv?.gufoExePath || 'Не найден (используйте подготовку или вкладку «Установка моделей»)'}}</span>
                <span class="kv-k" ~if="winEnv?.rocmRuntimeDir">ROCm Runtime</span>
                <span class="kv-v" ~if="winEnv?.rocmRuntimeDir">{{winEnv.rocmRuntimeDir}}</span>
                <span class="kv-k">Основная GGUF-модель</span>
                <span class="kv-v">{{engine?.mainModel ? (engine.mainModel.name + ' (' + engine.mainModel.sizeGb + ' ГБ)') : 'Не найдена'}}</span>
                <span class="kv-k" ~if="sidecarSummary">Спекуляция / Sidecars</span>
                <span class="kv-v" ~if="sidecarSummary">{{sidecarSummary}}</span>
            </div>

            <div class="row" ~if="isWindows" style="padding-top:4px;border-top:1px dashed var(--subtle-border);">
                <button type="button" class="btn" :disabled="busy" @tap="prepareWindows()">Подготовить Windows Runtime (Bubo / ROCm 10.0)</button>
                <span class="muted" ~if="winEnv?.prepareState?.active">Подготовка выполняется: {{winEnv.prepareState.stage || '…'}}</span>
            </div>
        </div>

        <!-- 2. Параметры запуска и спекулятивного декодирования (сохраняются общей кнопкой Save в шапке) -->
        <div class="card">
            <div class="card-head">
                <div class="row">
                    <oda-icon icon="icons:tune" icon-size="18"></oda-icon>
                    <span>Настройки движка</span>
                </div>
                <span class="muted">Изменения сохраняются кнопкой «Сохранить» в шапке формы</span>
            </div>

            <div class="grid">
                <div class="field">
                    <label>Профиль запуска</label>
                    <select @change="profile = $this.value; _notifyForm()">
                        <option value="default" :selected="profile === 'default'">default (основной + NPU prefill)</option>
                        <option value="subagents" :selected="profile === 'subagents'">subagents (многослотовый для субагентов)</option>
                        <option value="exact" :selected="profile === 'exact'">exact (без оптимизаций, точный)</option>
                        <option value="stock" :selected="profile === 'stock'">stock</option>
                    </select>
                </div>

                <div class="field">
                    <label>Спекулятивное декодирование</label>
                    <select @change="speculation = $this.value; _notifyForm()">
                        <option value="auto" :selected="speculation === 'auto'">auto (выбирать лучшее доступное)</option>
                        <option value="mtp" :selected="speculation === 'mtp'">mtp (Multi-Token Prediction)</option>
                        <option value="twin" :selected="speculation === 'twin'">twin (драфт-модель)</option>
                        <option value="draft" :selected="speculation === 'draft'">draft (Draft Head)</option>
                        <option value="off" :selected="speculation === 'off'">off (выключено)</option>
                    </select>
                </div>

                <div class="field">
                    <label>Prompt Lookup (кэш совпадений промпта)</label>
                    <select @change="promptLookup = $this.value; _notifyForm()">
                        <option value="auto" :selected="promptLookup === 'auto'">auto</option>
                        <option value="on" :selected="promptLookup === 'on'">on</option>
                        <option value="off" :selected="promptLookup === 'off'">off</option>
                    </select>
                </div>

                <div class="field">
                    <label>Макс. токенов драфта (draftMax)</label>
                    <input type="number" min="0" max="64" :value="draftMax" @input="draftMax = Number($this.value) || 0; _notifyForm()">
                </div>
            </div>

            <div class="row" style="gap:18px;margin-top:2px;">
                <label class="row" style="cursor:pointer;">
                    <input type="checkbox" :checked="npuPrefill" @change="npuPrefill = $event.target.checked; _notifyForm()">
                    <span>NPU Prefill (--npu-prefill on, AMD Ryzen AI XRT)</span>
                </label>
                <label class="row" style="cursor:pointer;">
                    <input type="checkbox" :checked="restartOnSave" @change="restartOnSave = $event.target.checked">
                    <span>Перезапускать движок после сохранения</span>
                </label>
            </div>
        </div>
    `,
    $form: null,
    $item: {
      $def: null,
      set(n) {
        if (n && !this._reloading) this.reload(false);
      }
    },
    status: null,
    engine: null,
    busy: false,
    notice: '',
    error: '',
    profile: 'default',
    speculation: 'auto',
    promptLookup: 'auto',
    draftMax: 8,
    npuPrefill: true,
    restartOnSave: true,
    _savedSnap: '',
    get isWindows() {
      return String(this.status?.hardware?.platform || navigator?.platform || '').toLowerCase().includes('win');
    },
    get winEnv() {
      return this.engine?.windowsEnv || this.status?.windowsEnv || null;
    },
    get hardwareLine() {
      const hw = this.status?.hardware;
      if (!hw) return '—';
      const parts = [];
      if (hw.cpuModel) parts.push(hw.cpuModel);
      if (hw.totalRamGb) parts.push(`${hw.totalRamGb} ГБ RAM`);
      if (hw.gpuName) parts.push(hw.gpuName);
      if (hw.platform) parts.push(hw.platform);
      return parts.join(' · ') || '—';
    },
    get sidecarSummary() {
      const s = this.engine?.sidecars;
      if (!s) return '';
      const out = [];
      if (s.mtp) out.push(`MTP: ${s.mtp.name}`);
      if (s.twin) out.push(`Twin: ${s.twin.name}`);
      if (s.draftHead) out.push(`DraftHead: ${s.draftHead.name}`);
      if (s.mmproj) out.push(`Vision mmproj: ${s.mmproj.name}`);
      return out.join(' · ');
    },
    _currentSnap() {
      return JSON.stringify({
        profile: this.profile || 'default',
        speculation: this.speculation || 'auto',
        promptLookup: this.promptLookup || 'auto',
        draftMax: Number(this.draftMax) || 0,
        npuPrefill: Boolean(this.npuPrefill),
      });
    },
    get isChanged() {
      if (!this._savedSnap) return false;
      return this._currentSnap() !== this._savedSnap;
    },
    isDirty() {
      return this.isChanged;
    },
    _notifyForm() {
      this.$form?.syncFromView?.(this);
    },
    async attached() {
      if (this.$item && !this._reloading && !this.status) await this.reload(false);
    },
    async _target() {
      return this.$item || await WORK.get_item('/MODELS/Local');
    },
    async reload(refreshCaps = false) {
      if (this._reloading) return;
      this._reloading = true;
      this.error = '';
      try {
        const target = await this._target();
        const [st, eng] = await Promise.all([
          target.fetch('halogen_status'),
          target.fetch('halogen_engine_config', refreshCaps ? { refresh: true } : {}),
        ]);
        this.status = st || null;
        this.engine = eng || null;
        const cfg = eng?.settings || {};
        this.profile = cfg.profile || 'default';
        this.speculation = cfg.speculation || 'auto';
        this.promptLookup = cfg.promptLookup || 'auto';
        this.draftMax = cfg.draftMax !== undefined ? Number(cfg.draftMax) : 8;
        this.npuPrefill = cfg.npuPrefill !== false;
        this._savedSnap = this._currentSnap();
        this._notifyForm();
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this._reloading = false;
      }
    },
    async save() {
      this.error = '';
      this.notice = '';
      this.busy = true;
      try {
        const target = await this._target();
        const res = await target.fetch('halogen_save_engine_config', {
          profile: this.profile,
          speculation: this.speculation,
          promptLookup: this.promptLookup,
          draftMax: Number(this.draftMax) || 0,
          npuPrefill: Boolean(this.npuPrefill),
          restart: Boolean(this.restartOnSave && this.status?.online),
        });
        this.engine = res || this.engine;
        this._savedSnap = this._currentSnap();
        this.notice = res?.restarted
          ? 'Настройки движка сохранены, движок перезапущен.'
          : 'Настройки движка сохранены.';
        await this.reload(false);
      } catch (e) {
        this.error = String(e?.message || e);
        throw e;
      } finally {
        this.busy = false;
        this._notifyForm();
      }
    },
    async startEngine() {
      this.error = '';
      this.notice = '';
      this.busy = true;
      try {
        const target = await this._target();
        const res = await target.fetch('halogen_start', {
          profile: this.profile,
          npuPrefill: Boolean(this.npuPrefill),
        });
        this.notice = res?.note || (res?.started ? `Движок запущен (режим: ${res.mode || 'ok'}).` : 'Запуск выполнен.');
        await this.reload(false);
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.busy = false;
      }
    },
    async restartEngine() {
      this.error = '';
      this.notice = '';
      this.busy = true;
      try {
        const target = await this._target();
        await target.fetch('halogen_restart', { profile: this.profile });
        this.notice = 'Движок перезапущен.';
        await this.reload(false);
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.busy = false;
      }
    },
    async stopEngine() {
      this.error = '';
      this.notice = '';
      this.busy = true;
      try {
        const target = await this._target();
        await target.fetch('halogen_stop');
        this.notice = 'Движок остановлен.';
        await this.reload(false);
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.busy = false;
      }
    },
    async prepareWindows() {
      this.error = '';
      this.notice = '';
      this.busy = true;
      try {
        const target = await this._target();
        const res = await target.fetch('halogen_prepare_windows', { step: 'runtime' });
        this.notice = res?.note || (res?.ok ? 'Windows runtime (Bubo / ROCm) подготовлен.' : 'Подготовка завершена.');
        await this.reload(true);
      } catch (e) {
        this.error = String(e?.message || e);
      } finally {
        this.busy = false;
      }
    },
  }
};
