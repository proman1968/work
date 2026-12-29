/** Официальный сервер поддержки и прежние адреса, подлежащие замене (миграция домена). */
const CANONICAL_HUB_URL = 'https://license.odant.org';
const PREVIOUS_HUB_URLS = ['https://work.odant.org', 'http://work.odant.org'];
/** Привести адрес сервера поддержки к каноническому: прежний домен заменяется новым. */
function normalizeHubUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  return PREVIOUS_HUB_URLS.includes(s.toLowerCase()) ? CANONICAL_HUB_URL : s;
}

/**
 * Собрать deep-link в публичный лендинг → «Мои серверы» ЛК с параметрами сервера.
 * bindCode — одноразовый код ссылки привязки (хаб после входа сам привяжет сервер к аккаунту).
 */
function buildPortalCabinetUrlFor(ctx, bindCode = '') {
  const base = String(ctx?.portalUrl || '').replace(/\/+$/, '');
  if (!base)
    return '';
  const qs = new URLSearchParams();
  qs.set('view', 'support/my-servers');
  const hwid = String(ctx?.status?.localHwid || ctx?.status?.hardware?.hwid || '').trim();
  const serverName = String(ctx?.status?.serverName || '').trim();
  if (hwid) qs.set('hwid', hwid);
  if (serverName) qs.set('serverName', serverName);
  if (bindCode) qs.set('bind', String(bindCode));
  try {
    const topLoc = (typeof window !== 'undefined') ? (window.top?.location || window.location) : null;
    if (topLoc?.origin && /^https?:\/\//i.test(topLoc.origin)) {
      const ret = `${topLoc.origin}${topLoc.pathname || '/'}#/~/handlers/pages/form`;
      qs.set('returnUrl', ret);
    }
  } catch {/* ignore */}
  return `${base}/~/handlers/pages/landing/?${qs.toString()}`;
}

export default {
  label: 'Лицензии',
  title: 'Лицензирование ODANT-WORK',
  description: 'Подключение сервера к личному кабинету и управление лицензиями',
  icon: 'carbon:certificate',
  order: 85,
  component: {
    imports: 'oda//button, oda//icon, ~/lib//node, ~/lib//tree',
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
            .tree-wrap {
                border: 1px solid var(--subtle-border);
                border-radius: 10px;
                overflow: auto;
                max-height: 380px;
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

            <div class="hint" ~if="localHwid">
                HWID этого сервера: <code>{{localHwid}}</code><span ~if="localServerId"> · serverId <code>{{localServerId}}</code></span> — по нему сервер находится в профиле на хабе (раздел «Серверы»).
            </div>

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
                    Перейдите в личный кабинет и войдите — после входа сервер привяжется к аккаунту автоматически (по одноразовому коду ссылки) и браузер вернётся на сервер. Токен подключения (<code>owk1…</code>) можно также вставить вручную ниже.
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
                    <span class="badge warn" ~if="isTokenBound && !hasActiveLicense">Не активирована</span>
                </div>

                <div class="hint" ~if="!isTokenBound">
                    Доступно после привязки токена на шаге 2.
                </div>

                <div class="hint" ~if="isTokenBound && !hasActiveLicense">
                    Сервер привязан к аккаунту, но базовая лицензия ещё не активирована — поэтому действует базовый режим (1 пользователь) и виден красный баннер «ЛИЦЕНЗИЯ НЕ УСТАНОВЛЕНА». Оплатите лицензию в личном кабинете (или попросите BOSS хаба активировать базу) и нажмите «Загрузить лицензию».
                </div>

                <div class="row" ~if="isTokenBound && !hasActiveLicense">
                    <button type="button" class="btn btn-primary" :disabled="busy" @tap="syncHub">Загрузить лицензию</button>
                    <button type="button" class="btn" :disabled="!portalUrl" @tap="openPortal">Оплатить лицензию</button>
                </div>

                <div class="tree-wrap" ~if="loadedFilesRoot && loadedFilesRoot.items.length">
                    <item-tree :$item="loadedFilesRoot" :columns="licenseColumns" show-header :hide-tops="1" :hide-roots="1" :restore-state="false" :auto-run="false" :prefetch-deep="0" :expand-depth="2"></item-tree>
                </div>
                <div class="hint" ~if="!loadedFilesRoot || !loadedFilesRoot.items.length">
                    Файлов лицензий в WORK пока нет — они появятся после привязки к личному кабинету, покупки в Маркетплейсе или загрузки файла .lic.json.
                </div>

                <div class="row" ~if="isTokenBound && hasActiveLicense">
                    <button type="button" class="btn" :disabled="busy" @tap="syncHub">Обновить лицензии</button>
                    <button type="button" class="btn" :disabled="!portalUrl" @tap="openPortal">Оплатить / Добавить места</button>
                </div>
            </div>

            <!-- Шаг 4: Загрузка файлов лицензий -->
            <div class="step">
                <div class="step-head">
                    <div class="step-title-wrap">
                        <span class="step-num">4</span>
                        <span class="step-title">Загрузка файлов лицензий (.lic.json)</span>
                    </div>
                </div>
                <div class="row">
                    <input type="file" accept=".json,application/json" multiple @change="onPickLicenseFiles($event)" />
                    <span class="hint">Файлы лицензий (.lic.json), можно несколько: накапливаются, свежий файл заменяет старый по id. Загруженные лицензии видны в таблице выше.</span>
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
      return buildPortalCabinetUrlFor(this, '');
    },
    get portalHost() {
      return String(this.portalUrl || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    },
    get localHwid() {
      return String(this.status?.localHwid || this.status?.hardware?.hwid || '').trim();
    },
    get localServerId() {
      return String(this.status?.hardware?.serverId || '').trim();
    },
    async openPortal() {
      if (!this.portalUrl)
        return;
      // Окно открываем синхронно (иначе блокировщик всплывающих окон режет переход после await).
      let win = null;
      try {
        win = window.open('about:blank', '_blank');
        if (win) {
          try { win.opener = null; } catch {/* ignore */}
        }
      } catch {/* ignore */}
      let bindCode = '';
      if (!this.isTokenBound) {
        try {
          const link = await this.$item?.fetch('license_create_binding_link', { hubUrl: this.portalUrl || '' });
          bindCode = String(link?.code || '');
        } catch (err) {
          this.setMessage('Автопривязка недоступна (' + (err?.message || err) + ') — открываем кабинет без кода.', false);
        }
      }
      const url = buildPortalCabinetUrlFor(this, bindCode);
      try {
        if (win) win.location.href = url;
        else window.location.href = url;
      } catch {/* ignore */}
    },
    get licenseColumns() {
      return [{ id: 'Места' }, { id: 'Срок' }, { id: 'Поддержка' }, { id: 'Статус' }];
    },
    _unitLabel(unit) {
      const u = String(unit || '').toLowerCase();
      if (u === 'per_project' || u === 'project' || u === 'projects') return 'проектов';
      if (u === 'per_user' || u === 'user' || u === 'users') return 'пользователей';
      if (u === 'per_server' || u === 'server' || u === 'servers') return 'серверов';
      return String(unit || '');
    },
    _fileNode(fileName, cols, kind) {
      const icon = kind === 'module' ? 'carbon:plug' : (kind === 'base' ? 'carbon:certificate' : 'carbon:document');
      return {
        id: fileName,
        label: fileName,
        icon,
        type: '$file',
        path: `/${fileName}`,
        short: `/${fileName}`,
        DATA: { icon },
        items: [],
        ...cols,
      };
    },
    /** Плоское дерево-таблица всех загруженных файлов лицензий (#system): base/addon + plugin. */
    get loadedFilesRoot() {
      const now = Date.now();
      const fmt = (ts) => ts ? new Date(Number(ts)).toLocaleDateString('ru-RU') : '';
      const items = [];
      for (const f of (this.status?.licenseFiles || [])) {
        const isBase = f.kind === 'base' || f.perpetual === true;
        const exp = Number(f.expiresAt || 0);
        const revoked = f.revoked === true;
        const invalid = f.signatureValid === false;
        const active = !invalid && !revoked && (isBase || exp > now);
        const statusText = invalid ? 'Неверная подпись' : revoked ? 'Отозвана' : active ? 'Активна' : 'Истекла';
        const fileName = String(f.fileName || (isBase
          ? `license-base-${f.licenseId || 'license'}.lic.json`
          : `license-addon-${f.fileId || f.licenseId || 'addon'}.lic.json`));
        items.push(this._fileNode(fileName, {
          'Места': isBase ? String(f.seats || 10) : `+${f.seats || 0}`,
          'Срок': isBase ? 'бессрочно' : (exp ? `до ${fmt(exp)}` : '—'),
          'Поддержка': isBase ? String(f.tier || '—') : '—',
          'Статус': statusText,
        }, isBase ? 'base' : 'addon'));
      }
      for (const m of (this.status?.moduleLicenses || [])) {
        const exp = Number(m.expiresAt || 0);
        const trial = Number(m.trialUntil || 0);
        const graceUntil = Number(m.graceUntil || 0);
        const status = String(m.status || '');
        let statusText = 'Активна';
        if (status === 'invalid_signature') statusText = 'Неверная подпись';
        else if (status === 'trial') statusText = 'Пробный (trial)';
        else if (status === 'trial_expired') statusText = 'Пробный истёк';
        else if (status === 'grace') statusText = `grace до ${fmt(graceUntil || exp)}`;
        else if (status === 'expired' || m.active === false) statusText = 'Истекла';
        const max = Number(m.maxProjects || 0);
        const units = max > 0 ? `${max} ${this._unitLabel(m.unit)}` : (m.unit ? this._unitLabel(m.unit) : '—');
        const fileName = String(m.fileName || `license-plugin-${m.moduleId || 'unknown'}.lic.json`);
        const term = (m.perpetual || !exp) ? (trial ? `trial до ${fmt(trial)}` : 'бессрочно') : `до ${fmt(exp)}`;
        items.push(this._fileNode(fileName, {
          'Места': units,
          'Срок': term,
          'Поддержка': '—',
          'Статус': statusText,
        }, 'module'));
      }
      return {
        id: 'licenses-root',
        label: 'Лицензии',
        icon: 'carbon:folder',
        type: '$folder',
        path: '/',
        short: '/',
        DATA: { icon: 'carbon:folder' },
        items,
      };
    },
    get installedLicenses() {
      const files = this.status?.licenseFiles || [];
      const now = Date.now();
      return files.map(f => {
        const isBase = f.kind === 'base' || f.perpetual;
        const exp = Number(f.expiresAt || 0);
        const revoked = f.revoked === true;
        const active = f.signatureValid !== false && !revoked && (isBase || exp > now);
        return {
          typeTitle: isBase ? 'Базовая лицензия' : `Дополнительная лицензия (${String(f.tier || 'business').toUpperCase()})`,
          seatsText: isBase ? `${f.seats || 10} мест` : `+${f.seats || 0} мест`,
          periodText: isBase ? 'Бессрочно' : exp ? `до ${new Date(exp).toLocaleDateString('ru-RU')}` : '—',
          active,
          statusText: f.signatureValid === false ? 'Неверная подпись' : revoked ? 'Отозвана' : active ? 'Активна' : 'Истекла',
        };
      });
    },
    async onPickLicenseFiles(e) {
      const input = e?.target;
      const files = Array.from(input?.files || []);
      if (!files.length || this.busy)
        return;
      this.busy = true;
      let ok = 0;
      const errors = [];
      try {
        for (const file of files) {
          try {
            const content = await file.text();
            const cert = JSON.parse(content);
            this.status = await this.$item?.fetch('license_install', { certificate: cert });
            ok += 1;
          }
          catch (err) {
            errors.push(`${file.name || 'файл'}: ${err?.message || err}`);
          }
        }
      }
      finally {
        try { input.value = ''; } catch {/* ignore */}
        this.busy = false;
      }
      window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', { detail: this.status }));
      if (errors.length)
        this.setMessage(`Загружено файлов: ${ok}. Ошибки: ${errors.join('; ')}`, ok === 0);
      else
        this.setMessage(`Загружено файлов лицензий: ${ok}.`);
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
        // 1. Одноразовый код ссылки привязки (bind=bl1.…): привязка выполняется автоматически,
        //    подтверждение владения узлом обеспечивает подпись ключа узла — без кнопок и без токена в URL.
        for (const { loc, hist } of targets) {
          const h = String(loc?.hash || '');
          const m = h.match(/(?:^|[#&?])bind=(bl1\.[^&]+)/);
          if (m && m[1]) {
            const code = decodeURIComponent(m[1]).trim();
            const cleaned = h.replace(/([#&?])bind(?:_state)?=[^&]+/g, '').replace(/[&?]$/, '');
            try { hist?.replaceState?.(null, '', loc.pathname + loc.search + cleaned); } catch {/* ignore */}
            await this._autoBindWithCode(code);
            return;
          }
        }
        // 2. Прежний bind_token (долгоживущий токен в URL): только предзаполнение поля, без автоприменения.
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
    async _autoBindWithCode(code) {
      if (!code || this.busy)
        return;
      this._bindPollCancelled = false;
      this.busy = true;
      try {
        this.setMessage('Автоматическая привязка сервера…');
        let res = null;
        // Пока пользователь входит в ЛК, хаб отвечает pending (202): опрашиваем код до 3 минут (TTL кода 5 минут).
        for (let attempt = 0; attempt < 60; attempt++) {
          res = await this.$item?.fetch('license_bind_with_code', { code, hubUrl: this.portalUrl || '' });
          if (!res?.pending)
            break;
          if (attempt === 0)
            this.setMessage('Войдите в личный кабинет в открывшемся окне — сервер привяжется автоматически…');
          await new Promise(r => setTimeout(r, 3000));
          if (this._bindPollCancelled)
            return;
        }
        if (res?.pending) {
          this.setMessage('Привязка не завершена: войдите в личный кабинет и нажмите «Получить лицензию» ещё раз.', true);
          return;
        }
        this.status = res;
        this.localUnbound = false;
        window.top?.dispatchEvent?.(new CustomEvent('work:license-changed', { detail: this.status }));
        const count = (this.status?.licenseFiles || []).length;
        this.setMessage(count > 0
          ? `Сервер привязан, лицензий загружено: ${count}.`
          : 'Сервер привязан. Оплаченных лицензий пока нет — оплатите в личном кабинете.');
      } catch (err) {
        // Код мог быть уже обменян (например, после возврата из ЛК в другой вкладке) — показываем фактический статус.
        try { await this.reload(); } catch {/* ignore */}
        if (this.status?.tokenBinding?.bound) {
          this.localUnbound = false;
          this.setMessage('Сервер уже привязан.');
        }
        else {
          this.setMessage('Ошибка автопривязки: ' + (err?.message || err), true);
        }
      } finally {
        this.busy = false;
      }
    },
    detached() {
      this._bindPollCancelled = true;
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
