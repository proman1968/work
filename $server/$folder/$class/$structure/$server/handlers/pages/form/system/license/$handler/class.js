export default {
  label: 'Лицензия',
  title: 'Лицензирование ODANT-WORK',
  description: 'Привязка токена владельца, активные рабочие места, статус агентской ИИ-системы и период проверки обновлений',
  icon: 'carbon:certificate',
  order: 85,
  component: {
    imports: 'oda//button, oda//icon',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: auto;
                padding: 24px;
                gap: 20px;
                box-sizing: border-box;
                background: var(--body-background, #f6f8fb);
                color: var(--content-color, #1e293b);
            }
            .container {
                max-width: 920px;
                width: 100%;
                margin: 0 auto;
                display: flex;
                flex-direction: column;
                gap: 20px;
            }
            .card {
                background: var(--content-background, #fff);
                border: 1px solid var(--subtle-border, #e2e8f0);
                border-radius: 12px;
                padding: 22px 24px;
                display: flex;
                flex-direction: column;
                gap: 16px;
                box-shadow: 0 1px 3px rgba(0,0,0,.04);
            }
            .card-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                flex-wrap: wrap;
            }
            .card-title {
                font-size: 17px;
                font-weight: 700;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .badge {
                padding: 5px 12px;
                border-radius: 999px;
                font-size: 12.5px;
                font-weight: 600;
                background: rgba(16, 185, 129, 0.14);
                color: #059669;
            }
            .badge.warn {
                background: rgba(245, 158, 11, 0.16);
                color: #d97706;
            }
            .alert-box {
                padding: 16px 18px;
                border-radius: 10px;
                border: 1px solid rgba(245, 158, 11, 0.35);
                background: rgba(245, 158, 11, 0.08);
                display: flex;
                flex-direction: column;
                gap: 10px;
                font-size: 13.5px;
                line-height: 1.5;
            }
            .alert-title {
                font-weight: 700;
                font-size: 15px;
                color: #b45309;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .steps {
                margin: 0;
                padding-left: 20px;
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .steps a, .portal-link {
                color: var(--accent-color, #2563eb);
                font-weight: 600;
                text-decoration: none;
                cursor: pointer;
            }
            .steps a:hover, .portal-link:hover {
                text-decoration: underline;
            }
            .head-actions {
                display: flex;
                align-items: center;
                gap: 10px;
                flex-wrap: wrap;
            }
            .btn-portal {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 6px 12px;
                border-radius: 8px;
                border: 1px solid var(--accent-color, #2563eb);
                background: rgba(37, 99, 235, 0.08);
                color: var(--accent-color, #2563eb);
                font-weight: 600;
                font-size: 13px;
                cursor: pointer;
            }
            .btn-portal:hover {
                background: rgba(37, 99, 235, 0.14);
            }
            .summary-grid {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
                gap: 12px;
            }
            .stat-box {
                border: 1px solid var(--subtle-border, #e2e8f0);
                border-radius: 10px;
                padding: 12px 14px;
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .stat-label {
                font-size: 12px;
                color: var(--muted-color, #64748b);
            }
            .stat-val {
                font-size: 15px;
                font-weight: 700;
            }
            .stat-val.big {
                font-size: 22px;
                font-weight: 800;
                color: var(--accent-color, #2563eb);
            }
            .token-row {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 10px;
            }
            input {
                padding: 10px 12px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border, #cbd5e1);
                background: var(--content-background, #fff);
                color: inherit;
                font-size: 13.5px;
                flex: 1;
                min-width: 240px;
                font-family: monospace;
            }
            .btn-primary {
                background: var(--accent-color, #2563eb);
                color: #fff;
                border: none;
                border-radius: 8px;
                padding: 10px 18px;
                font-weight: 600;
                font-size: 13.5px;
                cursor: pointer;
            }
            .btn-secondary {
                background: transparent;
                border: 1px solid var(--subtle-border, #cbd5e1);
                border-radius: 8px;
                padding: 7px 14px;
                font-weight: 600;
                font-size: 13px;
                cursor: pointer;
                color: inherit;
            }
            .btn-secondary:hover {
                border-color: var(--accent-color, #2563eb);
            }
            .btn-danger {
                background: rgba(244, 63, 94, 0.1);
                border: 1px solid rgba(244, 63, 94, 0.35);
                color: #e11d48;
                border-radius: 8px;
                padding: 10px 18px;
                font-weight: 600;
                font-size: 13.5px;
                cursor: pointer;
            }
            .btn-danger:hover {
                background: rgba(244, 63, 94, 0.18);
            }
            input[readonly] {
                background: var(--subtle-background, #f8fafc);
                color: var(--muted-color, #475569);
            }
            input.update-input {
                flex: 0 0 120px;
                min-width: 100px;
                font-family: inherit;
                text-align: right;
            }
            .field-hint {
                font-size: 12.5px;
                color: var(--muted-color, #64748b);
                line-height: 1.45;
            }
            .lic-table {
                width: 100%;
                border-collapse: collapse;
                font-size: 13.5px;
            }
            .lic-table th, .lic-table td {
                padding: 10px 12px;
                border-bottom: 1px solid var(--subtle-border, #e2e8f0);
                text-align: left;
            }
            .lic-table th {
                font-size: 12px;
                text-transform: uppercase;
                letter-spacing: 0.04em;
                color: var(--muted-color, #64748b);
                font-weight: 600;
            }
            .empty-box {
                padding: 24px;
                text-align: center;
                color: var(--muted-color, #64748b);
                font-size: 13.5px;
                border: 1px dashed var(--subtle-border, #cbd5e1);
                border-radius: 10px;
            }
            .notice {
                padding: 12px 16px;
                border-radius: 8px;
                background: rgba(37, 99, 235, 0.08);
                font-size: 13.5px;
            }
        </style>

        <div class="container">
            <div class="card">
                <div class="card-head">
                    <span class="badge" ~class="status?.baseLicensed ? '' : 'warn'">
                        {{status?.baseLicensed ? 'Лицензия активна · ИИ-агенты включены' : 'Режим «Солопренер» · ИИ-агенты включены'}}
                    </span>
                </div>

                <div class="alert-box" ~if="!status?.baseLicensed">
                    <div class="alert-title">
                        <oda-icon icon="carbon:warning-alt" :icon-size="18"></oda-icon>
                        <span>Система работает в бесплатном режиме «Солопренер» (1 сессия BOSS, все ИИ-агенты включены на ваших ключах или локальных моделях)</span>
                    </div>
                    <div>Чтобы подключить команду (от 2+ пользователей, 10 вечных мест) и корпоративную поддержку ODANT:</div>
                    <ol class="steps">
                        <li>Откройте сайт <span class="portal-link" @tap="openPortal">{{portalUrl}} ↗</span>, войдите в Личный кабинет и приобретите базовую лицензию.</li>
                        <li>В Личном кабинете скопируйте <strong>Токен владельца</strong> (<code>owk1...</code>).</li>
                        <li>Вставьте токен в поле ниже и нажмите <strong>«Привязать токен»</strong> — система сама загрузит ваши лицензии в папку <code>#system</code>.</li>
                    </ol>
                </div>

                <div class="summary-grid">
                    <div class="stat-box">
                        <span class="stat-label">Одновременные сессии (рабочие места)</span>
                        <span class="stat-val big">{{status?.activeSeatsCount || 0}} / {{status?.totalSeats || 1}}</span>
                        <span class="stat-label">
                            {{status?.baseLicensed ? ((status?.baseSeats || 10) + ' вечных + ' + (status?.addonSeats || 0) + ' временных') : '1 сессия BOSS (режим «Солопренер»)'}}
                        </span>
                    </div>
                    <div class="stat-box">
                        <span class="stat-label">Агентская ИИ-система</span>
                        <span class="stat-val">{{status?.aiAgentsEnabled ? 'Включена' : 'Отключена'}}</span>
                        <span class="stat-label">{{status?.baseLicensed ? 'Доступны все ИИ-агенты и Консультант' : 'Режим «Солопренер» (свои ключи / локальные модели)'}}</span>
                    </div>
                    <div class="stat-box">
                        <span class="stat-label">Аккаунт владельца и портал (ЛК)</span>
                        <span class="stat-val">{{status?.tokenBinding?.email || status?.ownerEmail || 'Не привязан'}}</span>
                        <span class="stat-label portal-link" ~if="portalUrl" @tap="openPortal">{{portalCabinetUrl}} ↗</span>
                    </div>
                </div>

                <div class="token-row" ~if="isTokenBound">
                    <input type="text" :value="boundTokenValue" readonly title="Привязанный токен сервера">
                    <button type="button" class="btn-danger" @tap="unbindOwnerToken">Отвязать токен</button>
                </div>
                <div class="token-row" ~if="!isTokenBound">
                    <input type="text" ::value="ownerTokenInput" placeholder="Вставьте токен владельца (owk1...) из личного кабинета сервера поддержки">
                    <button type="button" class="btn-primary" :disabled="!String(ownerTokenInput || '').trim()" @tap="bindOwnerToken">Привязать токен</button>
                </div>

                <div class="notice" ~if="message">{{message}}</div>
            </div>

            <div class="card">
                <div class="card-head">
                    <div class="card-title">
                        <oda-icon icon="carbon:folder-details" :icon-size="20"></oda-icon>
                        <span>Установленные файлы лицензий в папке #system</span>
                    </div>
                    <div class="head-actions">
                        <button type="button" class="btn-secondary" ~if="isTokenBound" @tap="syncHub">Проверить обновления лицензий</button>
                        <span class="badge" ~class="installedLicenses.length ? '' : 'warn'">{{installedLicenses.length}} файл(ов)</span>
                    </div>
                </div>

                <div class="empty-box" ~if="!installedLicenses.length">
                    В папке <code>#system</code> нет установленных лицензий. Привяжите токен владельца выше, чтобы система автоматически скачала ваши лицензии из личного кабинета.
                </div>

                <table class="lic-table" ~if="installedLicenses.length">
                    <thead>
                        <tr>
                            <th>Тип лицензии</th>
                            <th>Файл в #system</th>
                            <th>Пользователи</th>
                            <th>Срок действия</th>
                            <th>Статус</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr ~for="installedLicenses">
                            <td style="font-weight:600;">{{$for.item.typeTitle}}</td>
                            <td style="font-family:monospace;font-size:12.5px;">{{$for.item.fileName}}</td>
                            <td style="font-weight:700;">{{$for.item.seatsText}}</td>
                            <td>{{$for.item.periodText}}</td>
                            <td><span class="badge" ~class="$for.item.active ? '' : 'warn'">{{$for.item.statusText}}</span></td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <div class="card">
                <div class="card-head">
                    <div class="card-title">
                        <oda-icon icon="carbon:update-now" :icon-size="20"></oda-icon>
                        <span>Обновления WORK</span>
                    </div>
                    <span class="badge" ~class="updater?.updateAvailable ? 'warn' : ''">
                        {{updater?.latestAvailableVersion ? ('Доступна версия ' + updater.latestAvailableVersion) : 'Проверка npm'}}
                    </span>
                </div>

                <div class="token-row">
                    <label for="work-update-interval">Период проверки обновлений, минут</label>
                    <input id="work-update-interval" class="update-input" type="number" min="1" max="1440" step="1" ::value="updateIntervalInput">
                    <button type="button" class="btn-primary" :disabled="updateSaving" @tap="saveUpdateInterval">{{updateSaving ? 'Сохранение…' : 'Сохранить'}}</button>
                </div>
                <div class="field-hint">
                    1–1440 минут (по умолчанию 10). {{updateIntervalSourceText}} Изменение применяется без перезапуска сервера.
                </div>
                <div class="notice" ~if="updateMessage">{{updateMessage}}</div>
            </div>
        </div>
    `,
    status: null,
    updater: null,
    updateIntervalInput: '',
    updateSaving: false,
    updateMessage: '',
    ownerTokenInput: '',
    localUnbound: false,
    message: '',
    get isTokenBound() {
      return Boolean(this.status?.tokenBinding?.bound && !this.localUnbound);
    },
    get boundTokenValue() {
      if (this.status?.tokenBinding?.token) return this.status.tokenBinding.token;
      try {
        const cached = localStorage.getItem('work_bound_owner_token');
        if (cached) return cached;
      } catch {/* ignore */}
      if (this.status?.tokenBinding?.bound) {
        return `owk1.${this.status.tokenBinding.tokenId || ''} (${this.status.tokenBinding.email || ''})`;
      }
      return '';
    },
    get portalUrl() {
      const rawTok = String(this.ownerTokenInput || this.boundTokenValue || '').trim();
      if (rawTok.startsWith('owk1.')) {
        try {
          const b64 = rawTok.split('.')[1]?.replace(/-/g, '+').replace(/_/g, '/');
          if (b64) {
            const parsed = JSON.parse(atob(b64));
            if (parsed?.hubUrl) return String(parsed.hubUrl).replace(/\/+$/, '');
          }
        } catch {/* ignore */}
      }
      const configured = String(this.status?.tokenBinding?.hubUrl || this.status?.hubUrl || '').trim();
      if (configured)
        return configured.replace(/\/+$/, '');
      try {
        const origin = String(globalThis.location?.origin || '').trim();
        if (/^https?:\/\//i.test(origin))
          return origin.replace(/\/+$/, '');
      } catch {/* ignore */}
      return '';
    },
    get portalCabinetUrl() {
      const base = String(this.portalUrl || '').replace(/\/+$/, '');
      return base ? `${base}/#addons` : '#addons';
    },
    get portalHost() {
      return String(this.portalUrl || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    },
    get headerActions() {
      return [{
        id: 'portal',
        icon: 'icons:open-in-new',
        label: this.portalHost ? `Личный кабинет (${this.portalHost})` : 'Личный кабинет',
        onClick: () => this.openPortal(),
      }];
    },
    openPortal() {
      if (!this.portalUrl)
        return;
      window.open(this.portalCabinetUrl, '_blank', 'noopener');
    },
    get installedLicenses() {
      const files = this.status?.licenseFiles || [];
      const now = Date.now();
      return files.map(f => {
        const isBase = f.kind === 'base' || f.perpetual;
        const exp = Number(f.expiresAt || 0);
        const active = f.signatureValid !== false && (isBase || exp > now);
        return {
          fileName: f.fileName || `${f.fileId || 'license'}.lic.json`,
          typeTitle: isBase ? 'Первичная постоянная лицензия' : `Дополнительная временная лицензия (${String(f.tier || 'business').toUpperCase()})`,
          seatsText: isBase ? `${f.seats || 10} вечных мест` : `+${f.seats || 0} конк. мест`,
          periodText: isBase ? 'Бессрочно (постоянная)' : exp ? `до ${new Date(exp).toLocaleDateString('ru-RU')} (${f.years || 1} г.)` : '—',
          active,
          statusText: f.signatureValid === false ? 'Неверная подпись' : active ? 'Активна' : 'Истекла'
        };
      });
    },
    async attached() {
      await this.reload();
    },
    get updateIntervalSourceText() {
      const source = this.updater?.checkIntervalSource;
      if (source === 'env') {
        return `Сейчас действует значение из переменной окружения WORK_UPDATE_INTERVAL_MINUTES: ${this.updater?.checkIntervalMinutes ?? '—'} мин (сохранено в файле: ${this.updater?.configuredCheckIntervalMinutes ?? '—'} мин).`;
      }
      if (source === 'state') {
        return `Сейчас действует значение из настроек: ${this.updater?.checkIntervalMinutes ?? '—'} мин.`;
      }
      return 'Сейчас действует значение по умолчанию: 10 мин.';
    },
    async reload() {
      try {
        const [status, updater] = await Promise.all([
          this.$item?.fetch('license_status'),
          this.$item?.fetch('updater_status').catch(() => null),
        ]);
        this.status = status;
        if (updater) {
          this.updater = updater;
          this.updateIntervalInput = String(updater.configuredCheckIntervalMinutes ?? updater.checkIntervalMinutes ?? 10);
        }
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', {
          detail: this.status
        }));
      } catch (err) {
        this.message = 'Ошибка чтения статуса лицензии: ' + (err?.message || err);
      }
    },
    async saveUpdateInterval() {
      const minutes = Number(this.updateIntervalInput);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440 || !Number.isInteger(minutes)) {
        this.updateMessage = 'Укажите целое число минут от 1 до 1440.';
        return;
      }
      this.updateSaving = true;
      this.updateMessage = '';
      try {
        this.updater = await this.$item?.fetch('updater_configure', { checkIntervalMinutes: minutes });
        this.updateIntervalInput = String(this.updater?.configuredCheckIntervalMinutes ?? minutes);
        this.updateMessage = `Период проверки обновлений сохранён: ${this.updater?.checkIntervalMinutes ?? minutes} мин.`;
      } catch (err) {
        this.updateMessage = 'Ошибка сохранения периода: ' + (err?.message || err);
      } finally {
        this.updateSaving = false;
      }
    },
    async bindOwnerToken() {
      const tok = String(this.ownerTokenInput || '').trim();
      if (!tok) {
        this.message = 'Вставьте токен владельца (owk1...), скопированный в личном кабинете сервера поддержки.';
        return;
      }
      try {
        this.message = 'Проверка токена и загрузка лицензий из личного кабинета…';
        this.status = await this.$item?.fetch('license_bind_token', {
          token: tok
        });
        this.localUnbound = false;
        try {
          localStorage.setItem('work_bound_owner_token', tok);
        } catch {/* ignore */}
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', {
          detail: this.status
        }));
        this.ownerTokenInput = '';
        const count = (this.status?.licenseFiles || []).length;
        this.message = count > 0 ? `Токен успешно привязан! Загружено файлов лицензий в #system: ${count}.` : 'Токен успешно привязан к личному кабинету. Оплаченных лицензий в кабинете пока нет — после покупки нажмите «Проверить обновления лицензий».';
      } catch (err) {
        this.message = 'Ошибка привязки токена: ' + (err?.message || err);
      }
    },
    async unbindOwnerToken() {
      try {
        this.message = 'Отвязка токена и очистка лицензий…';
        try {
          this.status = await this.$item?.fetch('license_unbind_token');
        } catch {
          this.localUnbound = true;
        }
        try {
          localStorage.removeItem('work_bound_owner_token');
        } catch {/* ignore */}
        this.ownerTokenInput = '';
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', {
          detail: this.status
        }));
        this.message = 'Токен отвязан. Вы можете вставить новый токен привязки.';
      } catch (err) {
        this.message = 'Ошибка отвязки токена: ' + (err?.message || err);
      }
    },
    async syncHub() {
      try {
        this.message = 'Запрос лицензий из личного кабинета…';
        this.status = await this.$item?.fetch('license_sync');
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', {
          detail: this.status
        }));
        const count = (this.status?.licenseFiles || []).length;
        this.message = count > 0 ? `Лицензии синхронизированы. Установлено файлов в #system: ${count}.` : 'Синхронизация выполнена. Активных купленных лицензий в личном кабинете пока не найдено.';
      } catch (err) {
        this.message = 'Ошибка связи с сервером поддержки: ' + (err?.message || err);
      }
    }
  }
};
