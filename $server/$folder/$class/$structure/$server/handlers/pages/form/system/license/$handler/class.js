/** Официальный сервер поддержки и прежние адреса, подлежащие замене (миграция домена). */
const CANONICAL_HUB_URL = 'https://license.odant.org';
const PREVIOUS_HUB_URLS = ['https://work.odant.org', 'http://work.odant.org'];
/** Привести адрес сервера поддержки к каноническому: прежний домен заменяется новым. */
function normalizeHubUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  return PREVIOUS_HUB_URLS.includes(s.toLowerCase()) ? CANONICAL_HUB_URL : s;
}

export default {
  label: 'Лицензия',
  title: 'Лицензирование ODANT-WORK',
  description: 'Подключение сервера к личному кабинету и управление лицензиями',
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
                padding: 16px;
                gap: 14px;
                box-sizing: border-box;
                background: var(--body-background);
                color: var(--content-color);
            }
            .container {
                @apply --vertical;
                max-width: 820px;
                width: 100%;
                margin: 0 auto;
                gap: 12px;
                box-sizing: border-box;
            }
            .step {
                @apply --vertical;
                background: var(--content-background);
                border: 1px solid var(--subtle-border);
                border-radius: 12px;
                padding: 16px 18px;
                gap: 12px;
                box-sizing: border-box;
            }
            .step.done {
                border-color: color-mix(in oklch, var(--success-color) 35%, transparent);
            }
            .step.muted {
                opacity: 0.58;
            }
            .step-head {
                @apply --horizontal;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
            }
            .step-title-wrap {
                @apply --horizontal;
                align-items: center;
                gap: 10px;
                min-width: 0;
            }
            .step-num {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 26px;
                height: 26px;
                border-radius: 50%;
                font-size: 13px;
                font-weight: 700;
                flex-shrink: 0;
                background: var(--accent-soft);
                color: var(--accent-color);
            }
            .step.done .step-num {
                background: var(--success-soft);
                color: var(--success-color);
            }
            .step-title {
                font-size: 15px;
                font-weight: 700;
            }
            .hint {
                font-size: 13px;
                color: var(--muted-color);
                line-height: 1.45;
            }
            .row {
                @apply --horizontal;
                flex-wrap: wrap;
                align-items: center;
                gap: 10px;
            }
            input {
                padding: 9px 12px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: inherit;
                font-size: 13px;
                flex: 1 1 220px;
                min-width: 0;
                font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                box-sizing: border-box;
            }
            .btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                padding: 9px 16px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border);
                background: var(--content-background);
                color: inherit;
                font-weight: 600;
                font-size: 13px;
                cursor: pointer;
                white-space: nowrap;
            }
            .btn:hover:not(:disabled) {
                border-color: var(--accent-color);
            }
            .btn:disabled {
                opacity: 0.55;
                cursor: default;
            }
            .btn-primary {
                background: var(--accent-color);
                border-color: var(--accent-color);
                color: var(--accent-back);
            }
            .btn-danger {
                background: var(--error-soft);
                border-color: color-mix(in oklch, var(--error-color) 35%, transparent);
                color: var(--error-color);
            }
            .btn-danger:hover:not(:disabled) {
                background: color-mix(in oklch, var(--error-color) 16%, transparent);
                border-color: color-mix(in oklch, var(--error-color) 50%, transparent);
            }
            .badge {
                padding: 3px 10px;
                border-radius: 999px;
                font-size: 12px;
                font-weight: 600;
                background: var(--success-soft);
                color: var(--success-color);
                white-space: nowrap;
            }
            .badge.warn {
                background: var(--warning-soft);
                color: var(--warning-color);
            }
            .lic-grid {
                @apply --horizontal;
                flex-wrap: wrap;
                gap: 10px;
            }
            .lic-tile {
                @apply --vertical;
                flex: 1 1 240px;
                max-width: 100%;
                min-width: 0;
                border: 1px solid var(--subtle-border);
                border-radius: 10px;
                padding: 12px 14px;
                gap: 6px;
                background: var(--subtle-background);
                box-sizing: border-box;
            }
            .lic-tile-head {
                @apply --horizontal;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
            }
            .lic-name {
                font-weight: 700;
                font-size: 13.5px;
            }
            .notice {
                padding: 11px 14px;
                border-radius: 9px;
                background: var(--info-soft);
                color: inherit;
                font-size: 13px;
                line-height: 1.45;
                word-break: break-word;
            }
            .notice[error] {
                background: var(--error-soft);
                color: var(--error-color);
            }
        </style>

        <div class="container">
            <div class="notice" ~if="message" :error="messageError">{{message}}</div>

            <!-- Шаг 1: Личный кабинет -->
            <div class="step" ~class="{ done: isTokenBound }">
                <div class="step-head">
                    <div class="step-title-wrap">
                        <span class="step-num">{{isTokenBound ? '✓' : '1'}}</span>
                        <span class="step-title">Личный кабинет</span>
                    </div>
                    <button type="button" class="btn" ~class="{ 'btn-primary': !isTokenBound }" :disabled="!portalUrl" @tap="openPortal">
                        <oda-icon icon="icons:open-in-new" :icon-size="16"></oda-icon>
                        <span>{{isTokenBound ? (portalHost ? 'Личный кабинет (' + portalHost + ')' : 'Личный кабинет') : 'Открыть личный кабинет'}}</span>
                    </button>
                </div>
                <div class="hint" ~if="!isTokenBound">
                    Перейдите в личный кабинет — текущий сервер зарегистрируется по своему HWID, после чего скопируйте токен подключения (<code>owk1…</code>) или нажмите «Привязать этот сервер».
                </div>
            </div>

            <!-- Шаг 2: Привязка токена -->
            <div class="step" ~class="{ done: isTokenBound }">
                <div class="step-head">
                    <div class="step-title-wrap">
                        <span class="step-num">{{isTokenBound ? '✓' : '2'}}</span>
                        <span class="step-title">Привязка токена</span>
                    </div>
                    <div class="row" ~if="isTokenBound">
                        <span class="hint">{{boundSummary}}</span>
                        <button type="button" class="btn btn-danger" :disabled="busy" @tap="unbindOwnerToken">Отвязать токен</button>
                    </div>
                </div>
                <div class="row" ~if="!isTokenBound">
                    <input type="text" ::value="ownerTokenInput" placeholder="Вставьте токен (owk1…)" />
                    <button type="button" class="btn btn-primary" :disabled="busy || !String(ownerTokenInput || '').trim()" @tap="bindOwnerToken">Привязать токен</button>
                </div>
                <div class="row" ~if="!isTokenBound" style="margin-top:8px">
                    <input type="email" ::value="bindingEmail" placeholder="E-mail аккаунта портала (вход без токена)" />
                    <button type="button" class="btn" :disabled="busy || !String(bindingEmail || '').trim()" @tap="requestBindingCode">Отправить код</button>
                    <input type="text" ::value="bindingCode" placeholder="6-значный код из письма" />
                    <button type="button" class="btn btn-primary" :disabled="busy || !String(bindingEmail || '').trim() || !String(bindingCode || '').trim()" @tap="bindWithEmailCode">Привязать по коду</button>
                </div>
            </div>

            <!-- Шаг 3: Лицензия -->
            <div class="step" ~class="{ done: hasActiveLicense, muted: !isTokenBound }">
                <div class="step-head">
                    <div class="step-title-wrap">
                        <span class="step-num">{{hasActiveLicense ? '✓' : '3'}}</span>
                        <span class="step-title">Лицензия</span>
                    </div>
                    <span class="badge" ~if="hasActiveLicense">{{seatsSummary}}</span>
                    <span class="badge warn" ~if="isTokenBound && !hasActiveLicense">Не загружена</span>
                </div>

                <div class="hint" ~if="!isTokenBound">
                    Доступно после привязки токена на шаге 2.
                </div>

                <div class="row" ~if="isTokenBound && !hasActiveLicense">
                    <button type="button" class="btn btn-primary" :disabled="busy" @tap="syncHub">Загрузить лицензию</button>
                    <button type="button" class="btn" :disabled="!portalUrl" @tap="openPortal">Оплатить лицензию</button>
                </div>

                <div class="lic-grid" ~if="installedLicenses.length">
                    <div class="lic-tile" ~for="installedLicenses">
                        <div class="lic-tile-head">
                            <span class="lic-name">{{$for.item.typeTitle}}</span>
                            <span class="badge" ~class="{ warn: !$for.item.active }">{{$for.item.statusText}}</span>
                        </div>
                        <div class="hint">{{$for.item.seatsText}} · {{$for.item.periodText}}</div>
                    </div>
                </div>

                <div class="row" ~if="isTokenBound && hasActiveLicense">
                    <button type="button" class="btn" :disabled="busy" @tap="syncHub">Обновить лицензии</button>
                    <button type="button" class="btn" :disabled="!portalUrl" @tap="openPortal">Оплатить / Добавить места</button>
                </div>
            </div>
        </div>
    `,
    status: null,
    ownerTokenInput: '',
    bindingEmail: '',
    bindingCode: '',
    localUnbound: false,
    busy: false,
    message: '',
    messageError: false,
    get isTokenBound() {
      return Boolean(this.status?.tokenBinding?.bound && !this.localUnbound);
    },
    get hasActiveLicense() {
      return Boolean(this.status?.baseLicensed || this.installedLicenses.some(l => l.active));
    },
    get seatsSummary() {
      if (this.status?.unlimited)
        return 'Безлимит рабочих мест';
      const total = Number(this.status?.totalSeats || 0);
      return total > 0 ? `Рабочих мест: ${total}` : 'Активна';
    },
    get boundSummary() {
      const email = String(this.status?.tokenBinding?.email || this.status?.ownerEmail || '').trim();
      const host = this.portalHost;
      return [email, host].filter(Boolean).join(' · ') || 'Токен привязан';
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
    /** Адрес сервера поддержки из payload токена (owk1.…), без проверки подписи. */
    _tokenHubUrl(tok) {
      const raw = String(tok || '').trim();
      if (!raw.startsWith('owk1.')) return '';
      try {
        const b64 = raw.split('.')[1]?.replace(/-/g, '+').replace(/_/g, '/');
        if (b64) return String(JSON.parse(atob(b64))?.hubUrl || '');
      } catch {/* ignore */}
      return '';
    },
    get portalUrl() {
      // Сначала сохранённый адрес сервера поддержки (обновляется при успешном обмене),
      // затем адрес из токена; прежний домен в обоих случаях заменяется каноническим.
      const configured = normalizeHubUrl(this.status?.tokenBinding?.hubUrl || this.status?.hubUrl);
      if (configured)
        return configured;
      const fromToken = normalizeHubUrl(this._tokenHubUrl(this.ownerTokenInput || this.boundTokenValue));
      if (fromToken) return fromToken;
      // Без привязки шаг 1 ведёт на официальный сервер поддержки, а не на локальный узел.
      return normalizeHubUrl(this.$item?.DATA?.supportHubUrl || globalThis.WORK?.DATA?.supportHubUrl) || CANONICAL_HUB_URL;
    },
    get portalCabinetUrl() {
      const base = String(this.portalUrl || '').replace(/\/+$/, '');
      if (!base)
        return '';
      const qs = new URLSearchParams();
      // Переход из «Открыть личный кабинет» ведёт на публичную страницу лендинга,
      // которая после входа/проверки сессии сразу открывает «Мои серверы» в ЛК.
      qs.set('view', 'support/my-servers');
      const hwid = String(this.status?.localHwid || this.status?.hardware?.hwid || '').trim();
      const serverName = String(this.status?.serverName || '').trim();
      if (hwid) qs.set('hwid', hwid);
      if (serverName) qs.set('serverName', serverName);
      try {
        const topLoc = window.top?.location || window.location;
        if (topLoc?.origin && /^https?:\/\//i.test(topLoc.origin)) {
          const ret = `${topLoc.origin}${topLoc.pathname || '/'}#/~/handlers/pages/form`;
          qs.set('returnUrl', ret);
        }
      } catch {/* ignore */}
      return `${base}/~/handlers/pages/landing/?${qs.toString()}`;
    },
    get portalHost() {
      return String(this.portalUrl || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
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
          typeTitle: isBase ? 'Базовая лицензия' : `Дополнительная лицензия (${String(f.tier || 'business').toUpperCase()})`,
          seatsText: isBase ? `${f.seats || 10} мест` : `+${f.seats || 0} мест`,
          periodText: isBase ? 'Бессрочно' : exp ? `до ${new Date(exp).toLocaleDateString('ru-RU')}` : '—',
          active,
          statusText: f.signatureValid === false ? 'Неверная подпись' : active ? 'Активна' : 'Истекла',
        };
      });
    },
    setMessage(text, error = false) {
      this.message = String(text || '');
      this.messageError = Boolean(error);
    },
    async attached() {
      await this.reload();
      await this._checkIncomingBindToken();
    },
    async _checkIncomingBindToken() {
      try {
        const targets = [
          { loc: window.location, hist: window.history },
          ...(window.top && window.top !== window ? [{ loc: window.top.location, hist: window.top.history }] : []),
        ];
        let tok = '';
        for (const { loc, hist } of targets) {
          const h = String(loc?.hash || '');
          const m = h.match(/(?:^|[#&?])bind_token=([^&]+)/);
          if (m && m[1]) {
            tok = decodeURIComponent(m[1]).trim();
            const cleaned = h.replace(/([#&?])bind_token=[^&]+/g, '').replace(/[&?]$/, '');
            try { hist?.replaceState?.(null, '', loc.pathname + loc.search + cleaned); } catch {/* ignore */}
            break;
          }
        }
        if (tok && tok.startsWith('owk1.')) {
          this.ownerTokenInput = tok;
          this.setMessage('Токен получен из личного кабинета — нажмите «Привязать токен» на шаге 2.');
        }
      } catch {/* ignore */}
    },
    async reload() {
      try {
        this.status = await this.$item?.fetch('license_status');
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', {
          detail: this.status,
        }));
      } catch (err) {
        this.setMessage('Ошибка чтения статуса лицензии: ' + (err?.message || err), true);
      }
    },
    async bindOwnerToken() {
      const tok = String(this.ownerTokenInput || '').trim();
      if (!tok || this.busy) {
        if (!tok) this.setMessage('Вставьте токен (owk1…) из личного кабинета.', true);
        return;
      }
      this.busy = true;
      try {
        this.setMessage('Привязка токена и загрузка лицензий…');
        this.status = await this.$item?.fetch('license_bind_token', {
          token: tok,
          // Адрес берём из вставляемого токена: новый токен может указывать на другой хаб,
          // сохранённая привязка прежнего токена не должна уводить привязку на старый адрес.
          hubUrl: normalizeHubUrl(this._tokenHubUrl(tok)) || this.portalUrl || '',
        });
        this.localUnbound = false;
        try {
          localStorage.setItem('work_bound_owner_token', tok);
        } catch {/* ignore */}
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', {
          detail: this.status,
        }));
        this.ownerTokenInput = '';
        const count = (this.status?.licenseFiles || []).length;
        this.setMessage(count > 0
          ? `Токен привязан, загружено лицензий: ${count}.`
          : 'Токен привязан. Оплаченных лицензий пока нет — оплатите в личном кабинете и нажмите «Загрузить лицензию».');
      } catch (err) {
        this.setMessage('Ошибка привязки токена: ' + (err?.message || err), true);
      } finally {
        this.busy = false;
      }
    },
    async requestBindingCode() {
      const email = String(this.bindingEmail || '').trim().toLowerCase();
      if (!email || this.busy) {
        if (!email) this.setMessage('Укажите e-mail аккаунта личного кабинета портала.', true);
        return;
      }
      this.busy = true;
      try {
        const res = await this.$item?.fetch('license_request_binding_code', { email, hubUrl: this.portalUrl || '' });
        this.setMessage(res?.message || `На адрес ${email} отправлен код привязки.`);
      } catch (err) {
        this.setMessage('Ошибка запроса кода привязки: ' + (err?.message || err), true);
      } finally {
        this.busy = false;
      }
    },
    async bindWithEmailCode() {
      const email = String(this.bindingEmail || '').trim().toLowerCase();
      const code = String(this.bindingCode || '').trim();
      if (!email || !code || this.busy) {
        if (!email || !code) this.setMessage('Укажите e-mail и код из письма.', true);
        return;
      }
      this.busy = true;
      try {
        this.setMessage('Проверка кода и привязка сервера…');
        this.status = await this.$item?.fetch('license_bind_email_code', { email, code, hubUrl: this.portalUrl || '' });
        this.localUnbound = false;
        this.bindingCode = '';
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', { detail: this.status }));
        const count = (this.status?.licenseFiles || []).length;
        this.setMessage(count > 0
          ? `Сервер привязан по коду, загружено лицензий: ${count}.`
          : 'Сервер привязан по коду. Оплаченных лицензий пока нет — оплатите в личном кабинете и нажмите «Загрузить лицензию».');
      } catch (err) {
        this.setMessage('Ошибка привязки по коду: ' + (err?.message || err), true);
      } finally {
        this.busy = false;
      }
    },
    async unbindOwnerToken() {
      if (this.busy) return;
      this.busy = true;
      try {
        this.setMessage('Отвязка токена…');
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
          detail: this.status,
        }));
        this.setMessage('Токен отвязан.');
      } catch (err) {
        this.setMessage('Ошибка отвязки токена: ' + (err?.message || err), true);
      } finally {
        this.busy = false;
      }
    },
    async syncHub() {
      if (this.busy) return;
      this.busy = true;
      try {
        this.setMessage('Загрузка лицензий из личного кабинета…');
        this.status = await this.$item?.fetch('license_sync', { hubUrl: this.portalUrl || '' });
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', {
          detail: this.status,
        }));
        const count = (this.status?.licenseFiles || []).length;
        this.setMessage(count > 0
          ? `Лицензии обновлены (${count}).`
          : 'Активных оплаченных лицензий в личном кабинете не найдено — нажмите «Оплатить лицензию».');
      } catch (err) {
        this.setMessage('Ошибка загрузки лицензий: ' + (err?.message || err), true);
      } finally {
        this.busy = false;
      }
    },
  },
};
