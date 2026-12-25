export default {
  label: 'Почта',
  title: 'Почтовый сервер (SMTP) системы WORK',
  description: 'Привязка SMTP для кодов входа и служебных писем; без своего SMTP коды отправляются через сервер поддержки',
  icon: 'communication:email',
  order: 87,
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
            .field input {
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
            .check {
                display: flex;
                align-items: center;
                gap: 8px;
                font-size: 13px;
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
                        <oda-icon icon="communication:email" icon-size="20"></oda-icon>
                        <span>Почтовый сервер (SMTP)</span>
                    </div>
                    <span class="badge" ~class="{ ok: configured }">{{configured ? 'Настроен' : 'Не настроен'}}</span>
                </div>
                <div class="hint">
                    Локальный SMTP используется для кодов входа, приглашений и служебных писем. Если он не настроен, коды входа отправляются через сервер поддержки ({{hubHost}}) — в том числе до привязки лицензии, с ограничением частоты.
                </div>
                <div class="grid">
                    <div class="field">
                        <label>Хост SMTP</label>
                        <input type="text" placeholder="smtp.example.com" ::value="form.host">
                    </div>
                    <div class="field">
                        <label>Порт</label>
                        <input type="number" placeholder="465" ::value="form.port">
                    </div>
                    <div class="field">
                        <label>Логин (адрес отправителя)</label>
                        <input type="text" placeholder="noreply@example.com" ::value="form.user">
                    </div>
                    <div class="field">
                        <label>Пароль</label>
                        <input type="password" :placeholder="form.passSet ? '•••••••• (не менять)' : 'Пароль SMTP'" ::value="form.pass">
                    </div>
                </div>
                <label class="check">
                    <input type="checkbox" ::checked="form.secure">
                    <span>Защищённое соединение (SSL/TLS, обычно порт 465)</span>
                </label>
                <div class="actions">
                    <oda-button primary icon="icons:save" label="Сохранить настройки" @tap="saveSettings" :disabled="busy"></oda-button>
                    <input type="email" placeholder="owner@example.com" ::value="testTo" style="padding:7px 10px;border-radius:8px;border:1px solid var(--subtle-border,#cbd5e1);font:inherit;width:220px;">
                    <oda-button icon="communication:email" label="Тестовое письмо" @tap="sendTest" :disabled="busy || !testTo"></oda-button>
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
    configured: false,
    busy: false,
    testTo: '',
    statusMsg: '',
    statusErr: false,
    form: {
      host: '',
      port: 465,
      secure: true,
      user: '',
      pass: '',
      passSet: false,
    },
    attached() {
      if (this.$item) this.reload();
    },
    get hubHost() {
      const raw = String(this.$item?.DATA?.supportHubUrl || globalThis.WORK?.DATA?.supportHubUrl || 'https://license.odant.org')
        .replace(/^https?:\/\/work\.odant\.org/i, 'https://license.odant.org');
      return raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    },
    async reload() {
      if (!this.$item) return;
      try {
        const res = await this.$item.fetch('mail_settings_get');
        if (res && typeof res === 'object') {
          this.form = {
            host: res.host || '',
            port: Number(res.port || 465),
            secure: res.secure !== false,
            user: res.user || '',
            pass: '',
            passSet: Boolean(res.passSet),
          };
          this.configured = Boolean(res.host && res.user && res.passSet);
        }
      } catch (err) {
        this.statusMsg = 'Ошибка чтения настроек почты: ' + (err?.message || err);
        this.statusErr = true;
      }
    },
    async saveSettings() {
      if (this.busy || !this.$item) return;
      this.busy = true;
      this.statusMsg = '';
      this.statusErr = false;
      try {
        const res = await this.$item.fetch('mail_settings_save', {
          host: this.form.host,
          port: Number(this.form.port || 465),
          secure: Boolean(this.form.secure),
          user: this.form.user,
          pass: this.form.pass || '',
        });
        this.form.pass = '';
        this.form.passSet = Boolean(res?.passSet);
        this.configured = Boolean(res?.host && res?.user && res?.passSet);
        this.statusMsg = 'Настройки почты сохранены.';
      } catch (err) {
        this.statusMsg = 'Ошибка сохранения: ' + (err?.message || err);
        this.statusErr = true;
      } finally {
        this.busy = false;
      }
    },
    async sendTest() {
      if (this.busy || !this.$item || !this.testTo) return;
      this.busy = true;
      this.statusMsg = '';
      this.statusErr = false;
      try {
        const res = await this.$item.fetch('mail_settings_test', { to: this.testTo });
        this.statusMsg = res?.message || 'Тестовое письмо отправлено.';
      } catch (err) {
        this.statusMsg = 'Ошибка отправки: ' + (err?.message || err);
        this.statusErr = true;
      } finally {
        this.busy = false;
      }
    },
  },
};
