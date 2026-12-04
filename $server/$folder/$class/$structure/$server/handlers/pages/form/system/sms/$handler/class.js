export default {
  label: 'SMS / Контакты',
  title: 'SMS-шлюз и публичный контакт администратора',
  description: 'Настройка SMS / Flash-Call провайдера для входа и приглашений по телефону, а также контакт для экрана отключённой учётной записи',
  icon: 'communication:textsms',
  order: 86,
  group: 'infra',
  roles: ['BOSS'],
  component: {
    imports: 'oda//button, oda//icon',
    template: /* html */`
        <style>
            :host {
                @apply --vertical;
                @apply --flex;
                overflow: auto;
                padding: 20px;
                gap: 16px;
                box-sizing: border-box;
                background: var(--body-background, #f6f8fb);
                color: var(--content-color, #1e293b);
            }
            .wrap {
                max-width: 820px;
                width: 100%;
                margin: 0 auto;
                display: flex;
                flex-direction: column;
                gap: 16px;
            }
            .card {
                background: var(--content-background, #ffffff);
                border: 1px solid var(--subtle-border, #e2e8f0);
                border-radius: 12px;
                padding: 18px 20px;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .card-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
            }
            .card-title {
                font-size: 16px;
                font-weight: 700;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .badge {
                padding: 4px 10px;
                border-radius: 999px;
                font-size: 12px;
                font-weight: 600;
                background: rgba(148, 163, 184, 0.16);
                color: #475569;
            }
            .badge.ok {
                background: rgba(16, 185, 129, 0.15);
                color: #059669;
            }
            .grid {
                display: grid;
                grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
                gap: 12px;
            }
            .field {
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .field label {
                font-size: 12px;
                font-weight: 600;
                color: var(--muted-color, #64748b);
            }
            .field input, .field select, .field textarea {
                padding: 8px 10px;
                border-radius: 8px;
                border: 1px solid var(--subtle-border, #cbd5e1);
                background: var(--content-background, #fff);
                color: var(--content-color, #1e293b);
                font: inherit;
                font-size: 13.5px;
                box-sizing: border-box;
                width: 100%;
            }
            .actions {
                display: flex;
                align-items: center;
                gap: 10px;
                flex-wrap: wrap;
            }
            .hint {
                font-size: 12.5px;
                color: var(--muted-color, #64748b);
                line-height: 1.45;
            }
            .msg {
                font-size: 13px;
                font-weight: 500;
                color: #059669;
            }
            .msg.err {
                color: #dc2626;
            }
        </style>
        <div class="wrap">
            <div class="card">
                <div class="card-head">
                    <div class="card-title">
                        <oda-icon icon="communication:textsms" icon-size="20"></oda-icon>
                        <span>Локальный SMS / Flash-Call шлюз</span>
                    </div>
                    <span class="badge" ~class="{ ok: connected }">{{connected ? 'Подключён' : 'Не настроен'}}</span>
                </div>
                <div class="hint">
                    Если локальный шлюз не настроен, лицензированный сервер WORK автоматически отправляет коды входа по телефону через сервер поддержки (<code>license.odant.org</code>), а для уже привязанных пользователей — через Telegram / MAX.
                </div>
                <div class="grid">
                    <div class="field">
                        <label>Провайдер</label>
                        <select ::value="form.provider">
                            <option value="none">Отключён (использовать хаб / мессенджеры)</option>
                            <option value="smsru">SMS.ru (SMS и Flash-Call)</option>
                            <option value="smsc">SMSC.ru (SMS и Flash-Call)</option>
                            <option value="webhook">Универсальный HTTP Webhook</option>
                        </select>
                    </div>
                    <div class="field" ~if="form.provider !== 'none'">
                        <label>Режим доставки</label>
                        <select ::value="form.mode">
                            <option value="sms">SMS-сообщение</option>
                            <option value="flashcall">Flash-Call (звонок-сброс, дешевле)</option>
                        </select>
                    </div>
                    <div class="field" ~if="form.provider === 'smsru'">
                        <label>API ID (SMS.ru)</label>
                        <input type="text" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" ::value="form.apiKey">
                    </div>
                    <div class="field" ~if="form.provider === 'smsc'">
                        <label>Логин (SMSC.ru)</label>
                        <input type="text" placeholder="login" ::value="form.login">
                    </div>
                    <div class="field" ~if="form.provider === 'smsc'">
                        <label>Пароль или API-ключ (SMSC.ru)</label>
                        <input type="password" placeholder="••••••••" ::value="form.password">
                    </div>
                    <div class="field" ~if="form.provider === 'webhook'">
                        <label>URL HTTP Webhook (POST JSON)</label>
                        <input type="url" placeholder="https://sms-gateway.example/send" ::value="form.webhookUrl">
                    </div>
                    <div class="field" ~if="form.provider === 'webhook'">
                        <label>Bearer-токен Webhook (необязательно)</label>
                        <input type="password" placeholder="••••••••" ::value="form.webhookToken">
                    </div>
                    <div class="field" ~if="form.provider !== 'none'">
                        <label>Имя отправителя (Sender ID, необязательно)</label>
                        <input type="text" placeholder="ODANT-WORK" ::value="form.sender">
                    </div>
                </div>
                <div class="actions" ~if="form.provider !== 'none'">
                    <input type="tel" placeholder="+79991234567" ::value="testPhone" style="padding:7px 10px;border-radius:8px;border:1px solid var(--subtle-border,#cbd5e1);font:inherit;width:190px;">
                    <oda-button icon="communication:call" label="Отправить тест" @tap="sendTest" :disabled="busy || !testPhone"></oda-button>
                </div>
            </div>

            <div class="card">
                <div class="card-head">
                    <div class="card-title">
                        <oda-icon icon="icons:contact-support" icon-size="20"></oda-icon>
                        <span>Публичный контакт администратора (экран блокировки)</span>
                    </div>
                </div>
                <div class="hint">
                    Показывается отключённым пользователям на экране входа. По умолчанию скрыт (личные адреса BOSS публично не отдаются). Заполняйте только контакты, которые можно показывать на странице входа.
                </div>
                <div class="grid">
                    <div class="field">
                        <label>Название / Имя службы</label>
                        <input type="text" placeholder="Служба поддержки ИТ" ::value="form.supportContact.label">
                    </div>
                    <div class="field">
                        <label>Публичный Email</label>
                        <input type="email" placeholder="support@company.ru" ::value="form.supportContact.email">
                    </div>
                    <div class="field">
                        <label>Публичный телефон</label>
                        <input type="tel" placeholder="+7 (495) 000-00-00" ::value="form.supportContact.phone">
                    </div>
                </div>
                <div class="field">
                    <label>Дополнительный комментарий</label>
                    <textarea rows="2" placeholder="Например: время работы поддержки Пн–Пт 9:00–18:00" ::value="form.supportContact.note"></textarea>
                </div>
                <div class="actions">
                    <oda-button primary icon="icons:save" label="Сохранить настройки" @tap="saveSettings" :disabled="busy"></oda-button>
                    <span ~if="statusMsg" class="msg" ~class="{ err: statusErr }">{{statusMsg}}</span>
                </div>
            </div>
        </div>
    `,
    $item: {
      $def: null,
      set(n) {
        if (n) this.reload();
      }
    },
    connected: false,
    busy: false,
    testPhone: '',
    statusMsg: '',
    statusErr: false,
    form: {
      provider: 'none',
      mode: 'sms',
      apiKey: '',
      login: '',
      password: '',
      sender: '',
      webhookUrl: '',
      webhookToken: '',
      supportContact: { label: '', email: '', phone: '', note: '' }
    },
    attached() {
      if (this.$item) this.reload();
    },
    async reload() {
      if (!this.$item) return;
      try {
        const res = await this.$item.fetch('sms_settings_get');
        if (res && typeof res === 'object') {
          this.connected = Boolean(res.connected);
          this.form = {
            provider: res.provider || 'none',
            mode: res.mode || 'sms',
            apiKey: res.apiKey || '',
            login: res.login || '',
            password: res.password || '',
            sender: res.sender || '',
            webhookUrl: res.webhookUrl || '',
            webhookToken: res.webhookToken || '',
            supportContact: {
              label: res.supportContact?.label || '',
              email: res.supportContact?.email || '',
              phone: res.supportContact?.phone || '',
              note: res.supportContact?.note || ''
            }
          };
        }
      } catch (err) {
        this.statusErr = true;
        this.statusMsg = err?.message || String(err);
      }
    },
    async saveSettings() {
      if (!this.$item || this.busy) return;
      this.busy = true;
      this.statusMsg = '';
      this.statusErr = false;
      try {
        const res = await this.$item.fetch('sms_settings_save', {}, this.form);
        this.connected = Boolean(res?.connected);
        this.statusMsg = 'Настройки сохранены в #system/sms.json';
      } catch (err) {
        this.statusErr = true;
        this.statusMsg = err?.message || String(err);
      } finally {
        this.busy = false;
      }
    },
    async sendTest() {
      if (!this.$item || this.busy) return;
      this.busy = true;
      this.statusMsg = '';
      this.statusErr = false;
      try {
        await this.$item.fetch('sms_settings_save', {}, this.form);
        const res = await this.$item.fetch('sms_settings_test', {}, { phone: this.testPhone });
        this.statusMsg = `Тест отправлен (${res?.provider || ''} · ${res?.mode || ''})`;
      } catch (err) {
        this.statusErr = true;
        this.statusMsg = err?.message || String(err);
      } finally {
        this.busy = false;
      }
    }
  }
};
